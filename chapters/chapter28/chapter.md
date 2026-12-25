# Chapter 28: Left-Deep and Bushy Join Enumeration

Join enumeration determines which plans get a hearing. A greedy search commits to one choice at a time. Dynamic programming keeps alternatives for smaller sets of tables and uses them to build larger plans.

## The Join Ordering Problem

Finding the cast of *The Matrix* is a matter of matching three tables. `movies` gives us the ID of the film, `roles` pairs film IDs with actor IDs, and `actors` supplies the names. We could attach names to every role in the catalog and keep the credits for one film. Or we could pull out that film's roles first and look up just those actors.

With ten million rows in `roles`, one matching `actors` row per role, and fifty roles for this film, the two plans agree on the fifty names. They disagree by 9,999,950 on the number of other roles that need names attached to them.

A third order is easy to dismiss by hand. There's no direct link between `movies` and `actors`. Pair a million movies with two million actors before consulting `roles` and we'd have two trillion pairs to sort out. The difficulty for the optimizer is discarding unpromising orders cheaply enough to spend time on the interesting ones.

#### `runImdbJoinOrdering` in `91-buzzdb.cpp:7262-7285` <a id="ch28-runimdbjoinordering-7262-7285"></a>

The main driver block from v91 that directly invokes and compares the Greedy and Selinger DP algorithms, printing their chosen plans, costs, and execution times.

```cpp {7268,7273,7276}
7262	    auto components = db.parseSelectStatement(imdb_join_query);
7263	    auto stats = db.optimizer().analyzeQueryTables(components);
7264	
7265	    auto greedy_search = db.optimizer().chooseJoinOrder(
7266	        components,
7267	        stats,
7268	        JoinOrderSearchPolicy::Greedy
7269	    );
7270	    auto selinger_search = db.optimizer().chooseJoinOrder(
7271	        components,
7272	        stats,
7273	        JoinOrderSearchPolicy::SelingerLeftDeepDP
7274	    );
7275	
7276	    db.optimizer().printJoinOrderSearchComparison(
7277	        greedy_search,
7278	        selinger_search
7279	    );
7280	    db.optimizer().printJoinOrderSearchSteps(greedy_search);
7281	    db.optimizer().printJoinOrderSearchSteps(selinger_search);
7282	    db.optimizer().printJoinOrderPlan(
7283	        "Greedy order",
7284	        greedy_search.plan
7285	    );
```

#### `runImdbJoinOrdering` in `93-buzzdb.cpp:7483-7509` <a id="ch28-runimdbjoinordering-7483-7509"></a>

The main driver block from v93 that directly invokes and compares the Selinger (left-deep) and Bushy DP algorithms, demonstrating the trade-offs in plan quality and search space.

```cpp {7488,7493,7496}
7483	    auto stats = db.optimizer().analyzeQueryTables(components);
7484	
7485	    auto selinger_search = db.optimizer().chooseJoinOrder(
7486	        components,
7487	        stats,
7488	        JoinOrderSearchPolicy::SelingerLeftDeepDP
7489	    );
7490	    auto bushy_search = db.optimizer().chooseJoinOrder(
7491	        components,
7492	        stats,
7493	        JoinOrderSearchPolicy::BushyDP
7494	    );
7495	
7496	    db.optimizer().printJoinOrderSearchComparison(
7497	        selinger_search,
7498	        bushy_search
7499	    );
7500	    db.optimizer().printJoinOrderSearchSteps(selinger_search);
7501	    db.optimizer().printJoinOrderSearchSteps(bushy_search);
7502	    db.optimizer().printJoinOrderPlan(
7503	        "Selinger left-deep DP order",
7504	        selinger_search.plan
7505	    );
7506	    db.optimizer().printJoinPlanTree(
7507	        "Bushy DP tree",
7508	        bushy_search.plan.components,
7509	        bushy_search.plan_root
```

This simple example reveals the fundamental principle of join ordering: **always perform the most selective operations first to keep intermediate results as small as possible.** A selective operation is one that filters out a large fraction of the input rows. By arranging joins to create the smallest intermediate tables at each step, the optimizer can dramatically reduce the amount of data that needs to be processed, saving CPU time, memory, and I/O. The challenge is that for any query involving more than a few tables, the number of possible join orders becomes astronomically large. The optimizer cannot afford to try them all. It needs a systematic and efficient way to search for a good plan, and to do that, it first needs a way to represent them.

### Visualizing Plans as Join Trees

A sequence of joins can be visualized as a binary tree, where the leaf nodes are the base tables and the internal nodes represent join operators. The tree's structure dictates the order of operations: the children of a node must be computed before the node itself. This visual language helps us categorize and reason about the vast space of possible execution plans.

For a query joining four tables—let's call them A, B, C, and D—we can arrange the joins in many different ways. The most common structures are left-deep, right-deep, and bushy trees.

A **left-deep tree** is a plan where the right child of every join operator is a base table. This creates a structure that cascades down and to the left. It corresponds to a sequential execution where we start with one table, join it with a second, take that result and join it with a third, and so on, until all tables are included.

A **bushy tree** is a more general structure where the children of a join operator can themselves be the results of other joins. This allows for more complex, balanced plans. For example, we could join A with B and, in a separate sub-plan, join C with D, and then finally join the results of those two intermediate operations.

A **right-deep tree** is the mirror image of a left-deep tree, where the left child of every join operator is a base table. These are less common in practice because they are often less efficient to execute with standard join algorithms like hash join, but they are a valid part of the search space.

Let's visualize the two most important shapes for our four-table join:

```text
      Left-Deep Tree                  Bushy Tree
      (Sequential Plan)               (Parallel Plan)

          ⋈ D                             ⋈
         / \                           /   \
        ⋈ C                         ⋈     ⋈
       / \                         / \   / \
      ⋈ B                         A   B C   D
     / \
    A   B

  (((A ⋈ B) ⋈ C) ⋈ D)           ((A ⋈ B) ⋈ (C ⋈ D))
```

The structure of the join tree is not just an abstract diagram; it has profound implications for how the query is executed. The choice between a left-deep or a bushy plan represents a fundamental trade-off between different execution strategies, particularly concerning memory management and parallelism.

### The Trade-offs: Pipelining vs. Parallelism

Left-deep and bushy trees are not just different pictures; they enable different execution models with distinct performance characteristics.

**Left-deep trees** are exceptionally well-suited for **pipelining**. In a pipelined execution, the tuples produced by one operator are immediately consumed by the next operator in the plan without being fully stored in a temporary table. In the left-deep tree `((A ⋈ B) ⋈ C)`, the database can compute the join of A and B and stream the resulting tuples directly into the next join operator, which uses them to probe table C. This is highly efficient. The "outer" relation for each join is the cumulative intermediate result, and the "inner" relation is always a simple base table. This structure works beautifully with common join algorithms like hash join, where the system can build a hash table on the smaller inner relation (the base table) and stream tuples from the larger outer relation (the intermediate result) to probe it. This minimizes memory usage and avoids writing large intermediate results to disk.

**Bushy trees**, on the other hand, offer a powerful opportunity for **parallelism**. In the bushy plan `((A ⋈ B) ⋈ (C ⋈ D))`, the two sub-joins `(A ⋈ B)` and `(C ⋈ D)` are independent of each other. A database running on a multi-core processor could execute both of these sub-plans simultaneously in separate threads. Once both are complete, their results can be joined. This can lead to significant speedups, but it comes at a cost. The result of `(A ⋈ B)` must be fully computed and stored—or *materialized*—while the system waits for `(C ⋈ D)` to finish. This requires more memory or temporary disk space than a fully pipelined left-deep plan.

The choice between these strategies depends on the system's architecture and the specific query. A single-threaded system with limited memory might strongly prefer left-deep plans for their pipelining efficiency. A massively parallel processing (MPP) database running on a cluster might favor bushy plans to maximize core utilization.

Modern query optimizers must navigate this trade-off. BuzzDB's optimizer, for instance, explicitly explores different plan shapes. The main driver function, `runImdbJoinOrdering`, can be configured to use different search policies. In one version, it compares a simple greedy algorithm against a more sophisticated dynamic programming approach that is restricted to left-deep plans (see [`runImdbJoinOrdering`, lines 7270-7273](#ch28-runimdbjoinordering-7262-7285)).

The `SelingerLeftDeepDP` policy tells the optimizer to limit its search to the space of left-deep trees. In a later version, BuzzDB introduces a new policy to explore a wider range of plans (see [`runImdbJoinOrdering`, lines 7490-7493](#ch28-runimdbjoinordering-7483-7509)).

By implementing and comparing both `SelingerLeftDeepDP` and `BushyDP`, BuzzDB allows us to directly observe the trade-offs. The bushy search considers a much larger space of plans, which may include a more optimal, non-left-deep tree. However, this expanded search comes with its own cost: optimization time. Finding the best plan in a larger search space is a harder problem.

The table below summarizes the key differences:

| Characteristic         | Left-Deep Trees                               | Bushy Trees                                     |
| ---------------------- | --------------------------------------------- | ----------------------------------------------- |
| **Pipelining**         | Excellent; ideal for streaming intermediate results. | Limited; often requires materializing sub-join results. |
| **Parallelism**        | Limited to intra-operator parallelism.        | Excellent; independent subtrees can be executed in parallel. |
| **Search Space Size**  | Smaller, more constrained search space.       | Much larger, more complex search space.         |
| **Optimization Complexity** | More manageable; algorithms like Selinger DP are efficient. | Higher; finding the optimal plan is more computationally expensive. |

Ultimately, the goal is to find the plan with the lowest estimated execution cost, regardless of its shape. But to do that, the optimizer must grapple with the sheer number of possibilities.

### The Combinatorial Explosion

Why is it so difficult to find the best join order? The problem is that the number of possible plans grows explosively with the number of tables in the query. Trying to enumerate and cost every single plan—a brute-force approach—quickly becomes computationally impossible.

Let's quantify this explosion for a query with *N* tables.

For **left-deep trees**, the number of distinct plans is equivalent to the number of ways we can order the *N* tables in a sequence. There are *N* choices for the first table, *(N-1)* for the second, and so on. This gives us a total of *N!* (N factorial) possible left-deep plans.

For **bushy trees**, the search space is even larger. In addition to choosing the permutation of the *N* tables for the leaves, we must also choose the shape of the tree itself. The number of distinct binary tree shapes for *N* leaves is given by the *(N-1)*-th Catalan number, denoted `C(n-1)`. The formula for the n-th Catalan number is:

`C(n) = (1 / (n + 1)) * (2n choose n)`

The total number of bushy plans is the number of tree shapes multiplied by the number of ways to assign tables to the leaves, which is `C(N-1) * N!`.

Let's see how quickly these numbers grow.

| Number of Tables (N) | Number of Left-Deep Plans (N!) | Number of Bushy Plans (C(N-1) * N!) |
| -------------------- | ------------------------------ | ----------------------------------- |
| 3                    | 6                              | 12                                  |
| 5                    | 120                            | 1,680                               |
| 10                   | 3,628,800                      | 17,643,225,600                      |
| 15                   | ~1.31 x 10¹²                   | ~2.67 x 10¹⁸                        |

For a modest 10-table join, there are over 17.6 billion possible bushy plans. For a 15-table join, the number climbs into the quintillions. Even if we could evaluate a billion plans per second, it would take over 84 years to check every bushy plan for a 15-table join. This is the join ordering problem in a nutshell: the search space is too vast to explore exhaustively.

This combinatorial explosion is precisely why query optimizers are so essential. They cannot afford to be naive. Instead, they must use intelligent algorithms to navigate this enormous search space efficiently. As we see in BuzzDB's `runImdbJoinOrdering` function, the system employs strategies like `Greedy` search and dynamic programming (`SelingerLeftDeepDP`, `BushyDP`) to find a low-cost plan without getting lost in the combinatorial wilderness. These algorithms use cost models and statistical estimates to prune away unpromising sub-plans early, making the problem tractable.

The rest of this chapter will explore how these algorithms work. We will see how dynamic programming, in particular, provides a systematic way to build up optimal plans for larger and larger sets of tables, turning an intractable brute-force problem into a solvable, if still challenging, optimization task.

---

#### Check Your Understanding

1.  **Tree Shapes:** Draw the right-deep join tree for a 4-table join involving tables R, S, T, and U. Write out the corresponding parenthesized expression.
2.  **Pipelining:** Explain why the result of `(R ⋈ S)` in the bushy plan `((R ⋈ S) ⋈ (T ⋈ U))` might need to be materialized, while the intermediate results in a left-deep plan can often be pipelined.
3.  **Combinatorics:** A business intelligence query joins 8 tables. How many left-deep plans are possible? Based on the table above, would you expect the number of bushy plans to be in the thousands, millions, or billions? Why does this vast number necessitate the use of heuristic or dynamic programming algorithms?

## Heuristic Search: A Greedy Approach

The vast search space of possible join orders forces query optimizers to be pragmatic. For a query with just ten tables, the number of possible left-deep join trees is nearly two million. Exhaustively costing out every single one is often more expensive than simply executing a reasonably good, but perhaps not perfect, plan. The optimizer's own time is a resource to be managed. This pressure leads to the use of heuristics: problem-solving techniques that are not guaranteed to be optimal but are sufficient for reaching an immediate goal.

Heuristics are mental shortcuts we use every day. If you're trying to find the fastest way to drive to a new restaurant, you might use the heuristic "get on the nearest highway heading in the right general direction." This is usually a good strategy, but it might lead you onto a highway that is famously congested, when a series of side streets would have been faster. The heuristic is fast to apply but blind to the bigger picture.

In query optimization, the most common heuristic is a *greedy algorithm*. The strategy is simple and intuitive: at every step, make the choice that looks best *right now*, without looking ahead to see where that choice might lead. For join ordering, the "best" choice is typically the one that produces the smallest intermediate result. The intuition is sound: smaller intermediate tables are cheaper to scan, hash, and pass up to the next operator in the query plan. By keeping the data small at each step, we hope to keep the total cost low.

See [`chooseGreedyJoinOrder` (Chapter 27, lines 5532-5646)](../chapter27/chapter.md#ch27-queryoptimizer-choosegreedyjoino-5532-5646) and [`runImdbJoinOrdering` (lines 7262-7282)](#ch28-runimdbjoinordering-7262-7285).

This approach dramatically simplifies the problem. Instead of exploring millions of trees, the optimizer builds just one. It picks the best two-table join it can find. Then, treating that result as a single new logical relation, it finds the best next table to join to it. It repeats this process, greedily adding one table at a time, until all tables are joined. This method constructs a single left-deep join tree, step by step, based on a series of locally optimal decisions. But as with the highway-driving heuristic, a series of seemingly good turns can sometimes lead to a dead end.

### The Greedy Strategy

A greedy algorithm builds a solution piece by piece. At each stage, it evaluates the available pieces to add and chooses the one that offers the most immediate, or local, benefit. Once a choice is made, it is never reconsidered.

Let's apply this to a four-table join between tables `R`, `S`, `T`, and `U`. The query has three join conditions: `R.a = S.a`, `S.b = T.b`, and `T.c = U.c`. A greedy optimizer's task is to build a sequence of three joins.

1.  **Step 1: Find the best starting pair.** The optimizer first considers all possible initial joins defined by the query's `WHERE` clause. It uses its cardinality estimates to predict the size of the result for each pair:
    *   Estimate the size of `R ⨝ S`.
    *   Estimate the size of `S ⨝ T`.
    *   Estimate the size of `T ⨝ U`.

    It then chooses the join that produces the fewest rows. Let's say the estimates are `|R ⨝ S| = 500`, `|S ⨝ T| = 50`, and `|T ⨝ U| = 10,000`. The greedy choice is clear: `S ⨝ T`. This is the locally optimal decision. The optimizer commits to this join and never looks back. The current plan is `(S ⨝ T)`.

2.  **Step 2: Find the best next join.** The optimizer now treats `(S ⨝ T)` as a single logical table. It looks for any remaining tables that can be joined to this intermediate result. In our example, `R` can join via `S`, and `U` can join via `T`. The optimizer estimates the size of the two possible next steps:
    *   Estimate the size of `(S ⨝ T) ⨝ R`.
    *   Estimate the size of `(S ⨝ T) ⨝ U`.

    Suppose the estimates are `|(S ⨝ T) ⨝ R| = 75` and `|(S ⨝ T) ⨝ U| = 2,000`. Again, the greedy choice is the one that produces the smaller result: `(S ⨝ T) ⨝ R`. The plan is now `((S ⨝ T) ⨝ R)`.

3.  **Step 3: Complete the plan.** Only one table, `U`, remains. There is only one way to complete the join tree: `(((S ⨝ T) ⨝ R) ⨝ U)`.

The final plan is constructed without ever comparing it to other complete plans, such as `((T ⨝ U) ⨝ S) ⨝ R`. The greedy algorithm trades the guarantee of optimality for the efficiency of never having to backtrack or hold multiple candidate plans in memory. It finds *a* plan, and it finds it quickly.

### Greedy Search in BuzzDB

BuzzDB's v90 optimizer implements exactly this strategy in its `chooseGreedyJoinOrder` method. The implementation follows the two-phase process of finding the best starting pair and then iteratively extending the plan.

The first phase identifies the best initial two-table join. The optimizer has a list of all equality conditions, which it calls [`edges` (Chapter 27, lines 5532-5558)](../chapter27/chapter.md#ch27-queryoptimizer-choosegreedyjoino-5532-5646). It loops through each potential join and considers starting the plan with either the left or the right table of that join.

For each possibility, it calls `estimateJoinOrderStep` to calculate the cost and output cardinality of that first join. The helper function `betterJoinOrderStep` determines which of two potential steps is "better" by first comparing their output rows, and if those are equal, comparing their total estimated cost. The best one found after checking all possibilities is saved in `best_first_step`.

Once the best starting pair is locked in, the second phase begins. A [`while` (Chapter 27, lines 5535-5617)](../chapter27/chapter.md#ch27-queryoptimizer-choosegreedyjoino-5532-5646) loop runs as long as there are tables that have not yet been added to the plan.

Inside the loop, the logic is nearly identical to the first phase. The code iterates through all available `edges`. The `orientJoinEdge` function checks if an edge connects a table already in the `joined_table_refs` set to one that is not. If it does, `estimateJoinOrderStep` is called to evaluate this next potential join. The best one found in the inner loop becomes the next piece of the plan. The chosen table is added to `joined_table_refs`, the running cost and cardinality are updated, and the `while` loop continues until all tables are included.

To see this in action, we can examine the search trace generated by BuzzDB for a four-table join from the IMDB dataset. The query joins `title` (`t`), `cast_info` (`ci`), `movie_companies` (`mc`), and `company_name` (`cn`).

| Round | Step | Plan Considered | Output Rows (Est.) | Total Cost (Est.) |
| :--- | :--- | :--- | :--- | :--- |
| 1 | Eval | `t ⨝ ci` | 2,588,102 | 38,821,530 |
| 1 | Eval | `ci ⨝ mc` | 2,616,666 | 38,821,530 |
| 1 | Eval | `mc ⨝ cn` | 234,811 | 4,963,478 |
| **1** | **Choice** | **`mc ⨝ cn`** | **234,811** | **4,963,478** |
| 2 | Eval | `(mc ⨝ cn) ⨝ ci` | 234,811 | 41,437,200 |
| **2** | **Choice** | **`(mc ⨝ cn) ⨝ ci`** | **234,811** | **41,437,200** |
| 3 | Eval | `((mc ⨝ cn) ⨝ ci) ⨝ t` | 234,811 | 44,025,300 |
| **3** | **Choice** | **`((mc ⨝ cn) ⨝ ci) ⨝ t`** | **234,811** | **44,025,300** |

In Round 1, the optimizer evaluates all three possible two-table joins. The join between `movie_companies` and `company_name` is estimated to produce far fewer rows (and cost less) than the others. This is the greedy choice.

In Round 2, the plan is fixed as `(mc ⨝ cn)`. The only table that can connect to this intermediate result is `cast_info` (via `movie_companies`). There is only one candidate to evaluate, so it becomes the choice by default.

Finally, in Round 3, the only remaining table is `title`, which connects to `cast_info`. The plan is completed. The final greedy plan is `((mc ⨝ cn) ⨝ ci) ⨝ t`. This entire process required evaluating only five partial plans (3 in the first round, 1 in the second, 1 in the third) to find an order for a four-table join. An exhaustive search would have had to consider many more.

### The Limits of Greed

The speed of a greedy algorithm is its primary virtue, but it comes at a cost. By committing to a locally optimal choice at each step, the algorithm can steer itself into a situation where the remaining steps are unexpectedly expensive. A choice that produces a very small intermediate table might connect to the remaining tables in a very inefficient way.

Consider a query that joins four tables: `Reservations` (R), `Sailors` (S), `Boats` (B), and `Marinas` (M).

*   `Reservations` (R): 100,000 rows. Contains `sid` (sailor ID) and `bid` (boat ID).
*   `Sailors` (S): 5,000 rows. Contains `sid`.
*   `Boats` (B): 10,000 rows. Contains `bid` and `mid` (marina ID).
*   `Marinas` (M): 500 rows. Contains `mid`.

The query joins are `R.sid = S.sid`, `R.bid = B.bid`, and `B.mid = M.mid`. Let's analyze two possible join paths using a simple cost model where the cost of a hash join is the sum of the rows in the outer and inner relations.

**Path 1: The Greedy Choice**

The optimizer first evaluates the initial two-table joins.
1.  `R ⨝ S`: A join between 100,000 and 5,000 rows. Let's assume every sailor has reservations, so the output is 100,000 rows. Cost: `100,000 + 5,000 = 105,000`.
2.  `R ⨝ B`: A join between 100,000 and 10,000 rows. Let's assume every reservation is for a real boat, so the output is 100,000 rows. Cost: `100,000 + 10,000 = 110,000`.
3.  `B ⨝ M`: A join between 10,000 and 500 rows. Let's assume every boat is at a marina, so the output is 10,000 rows. Cost: `10,000 + 500 = 10,500`.

The greedy algorithm sees that `B ⨝ M` is by far the cheapest initial join and produces a reasonably small output. It commits to this choice.

*   **Step 1:** `(B ⨝ M)`. Intermediate rows: 10,000. Cost: 10,500.

Now, the optimizer must join this result with one of the remaining tables. The only table that connects to `(B ⨝ M)` is `Reservations` (via the `bid` column).

*   **Step 2:** `(B ⨝ M) ⨝ R`. This joins the 10,000-row intermediate with the 100,000-row `Reservations` table. The output will have 100,000 rows. The cost of this step is `10,000 + 100,000 = 110,000`.
    *   Total cost so far: `10,500 + 110,000 = 120,500`.

Finally, it must join the last table, `Sailors`.

*   **Step 3:** `((B ⨝ M) ⨝ R) ⨝ S`. This joins the 100,000-row intermediate with the 5,000-row `Sailors` table. The cost is `100,000 + 5,000 = 105,000`.
    *   **Final Greedy Plan Cost:** `120,500 + 105,000 = 225,500`.

**Path 2: A Non-Greedy Alternative**

What if the optimizer had made a different choice at the start? Let's analyze the plan that starts with `R ⨝ S`, which looked slightly more expensive than `B ⨝ M` in the first step.

*   **Step 1:** `(R ⨝ S)`. Intermediate rows: 100,000. Cost: 105,000.

Now, we must join this intermediate result with another table. The only one that connects is `Boats` (via the `bid` in `R`).

*   **Step 2:** `(R ⨝ S) ⨝ B`. This joins the 100,000-row intermediate with the 10,000-row `Boats` table. The output is 100,000 rows. The cost is `100,000 + 10,000 = 110,000`.
    *   Total cost so far: `105,000 + 110,000 = 215,000`.

Finally, we join with the last table, `Marinas`.

*   **Step 3:** `((R ⨝ S) ⨝ B) ⨝ M`. This joins the 100,000-row intermediate with the tiny 500-row `Marinas` table. The cost is `100,000 + 500 = 100,500`.
    *   **Final Alternative Plan Cost:** `215,000 + 100,500 = 315,500`.

In this particular scenario, the greedy choice actually led to a better plan. Let's adjust one number to see how fragile this is. Suppose the `Reservations` table is highly selective on `sid` and `bid`, and joining `R` with `S` and `B` reduces its cardinality dramatically. Let's say `|R ⨝ S| = 5,000` and `|R ⨝ B| = 10,000`.

Let's re-evaluate.

**Path 1: Greedy (starts with `B ⨝ M`)**
1.  `B ⨝ M`: Output 10,000 rows. Cost 10,500. (This is still the cheapest first step).
2.  `(B ⨝ M) ⨝ R`: Output 10,000 rows (since `|R ⨝ B| = 10,000`). Cost `10,000 + 100,000 = 110,000`.
3.  `((B ⨝ M) ⨝ R) ⨝ S`: Output 10,000 rows. Cost `10,000 + 5,000 = 15,000`.
4.  **Total Cost: `10,500 + 110,000 + 15,000 = 135,500`**.

**Path 2: Non-Greedy (starts with `R ⨝ S`)**
1.  `R ⨝ S`: Output 5,000 rows. Cost `100,000 + 5,000 = 105,000`.
2.  `(R ⨝ S) ⨝ B`: Output 5,000 rows. Cost `5,000 + 10,000 = 15,000`.
3.  `((R ⨝ S) ⨝ B) ⨝ M`: Output 5,000 rows. Cost `5,000 + 500 = 5,500`.
4.  **Total Cost: `105,000 + 15,000 + 5,500 = 125,500`**.

Now the tables have turned. The greedy algorithm chose `B ⨝ M` because it was the cheapest *initial* step. But this choice led to a large intermediate join with the 100,000-row `Reservations` table. The non-greedy path started with a more expensive join, but that join was highly selective, producing a small intermediate result that made all subsequent joins much cheaper. The total cost of the non-greedy path is now lower.

This is the fundamental weakness of the greedy approach. It has tunnel vision. It optimizes for the next step without any concept of the overall plan structure. To overcome this, an optimizer needs a strategy that can compare the total cost of multiple competing plans. It needs to keep track of more than just the single "best" path found so far, because a path that looks expensive at first might turn out to be the winner. This is the core idea behind dynamic programming, a more powerful and exhaustive search strategy.

> #### Check Your Understanding
>
> Suppose you have three tables, `A`, `B`, and `C`, with the following sizes: `|A| = 1,000`, `|B| = 1,000,000`, `|C| = 2,000`.
>
> The estimated output sizes of the two-table joins are:
> *   `|A ⨝ B| = 1,000`
> *   `|B ⨝ C| = 2,000,000`
>
> Using the BuzzDB greedy logic (choose the join with the lowest estimated output rows), what join order will be selected? Explain the step-by-step reasoning. Is it possible for this to be a suboptimal plan? Describe a scenario (in terms of the cost of the second join) where the greedy choice would be worse than the alternative.

## Left-Deep Enumeration with Dynamic Programming

The greedy search algorithm from the previous section offers a pragmatic solution to the join ordering problem. By making a series of locally optimal choices—always picking the next join that adds the least immediate cost—it can find a decent plan in polynomial time. This is a huge improvement over exhaustively checking all N! possible join orders. However, this efficiency comes at a price: the plan it finds is not guaranteed to be the globally optimal one. A choice that looks good now might lead to a very expensive intermediate relation later, a costly dead end from which the greedy algorithm cannot backtrack.

Consider a four-table join involving tables A, B, C, and D. A greedy algorithm might start with `A ⋈ B` because it is the cheapest two-table join available. But what if this join produces a very large intermediate result, making the subsequent joins `(A ⋈ B) ⋈ C` and `((A ⋈ B) ⋈ C) ⋈ D` far more expensive than they needed to be? Perhaps starting with a slightly more expensive initial join, like `C ⋈ D`, would have produced a tiny intermediate result, leading to a much cheaper overall plan. The greedy approach, by its nature, will never discover this.

To find the true optimal plan, we need a more systematic approach. We need a way to explore the search space more thoroughly than the greedy algorithm, but more intelligently than the brute-force factorial explosion. This is the motivation for using dynamic programming, an algorithmic technique that solves complex problems by breaking them down into a collection of simpler subproblems. The key is to solve each subproblem only once and store its solution. When the same subproblem occurs again, we simply look up its stored solution instead of recomputing it. This combination of recursion (or iteration) and memoization allows us to find an optimal solution without getting lost in the combinatorial wilderness.

Source excerpts:

#### `QueryOptimizer::chooseSelingerLeftDeepJoinOrder` in `91-buzzdb.cpp:5565-5636` <a id="ch28-queryoptimizer-chooseselingerlef-5565-5636"></a>

The dynamic programming implementation for finding the optimal left-deep join plan, introduced in v91. This is the classic System R-style algorithm.

```cpp {5570,5577,5586,5626-5629}
5565	        std::uint64_t full_mask =
5566	            (1ULL << components.table_refs.size()) - 1ULL;
5567	        auto base_relations = estimateBaseRelations(components, stats);
5568	        auto edges = equalityEdgesForJoinOrdering(components);
5569	
5570	        std::vector<std::optional<SelingerDpState>> best(full_mask + 1);
5571	        for (TableRefId table_ref_id : table_ref_ids) {
5572	            SelingerDpState state;
5573	            state.base_table_ref_id = table_ref_id;
5574	            state.joined_table_refs.insert(table_ref_id);
5575	            state.relation = base_relations.at(table_ref_id);
5576	            state.cost = tupleScanCost(state.relation.rows);
5577	            best[bitFor(table_ref_id)] = state;
5578	        }
5579	
5580	        size_t candidates_considered = 0;
5581	        for (size_t level = 1; level < components.table_refs.size(); level++) {
5582	            size_t level_candidates = 0;
5583	            bool trace_this_level = search_trace && level <= 2;
5584	            std::vector<std::string> candidate_trace;
5585	            for (std::uint64_t mask = 1; mask <= full_mask; mask++) {
5586	                if (!best[mask] || __builtin_popcountll(mask) != static_cast<int>(level)) {
5587	                    continue;
5588	                }
5589	
5590	                const auto& current = *best[mask];
5591	                for (const auto& edge : edges) {
5592	                    auto oriented = orientJoinEdge(edge, current.joined_table_refs);
    ...
5623	                    candidate.relation = step.output_relation;
5624	                    candidate.cost = step.chosen_cost;
5625	
5626	                    std::uint64_t next_mask = mask | next_bit;
5627	                    if (!best[next_mask] ||
5628	                        betterSelingerState(candidate, *best[next_mask])) {
5629	                        best[next_mask] = std::move(candidate);
5630	                    }
5631	
5632	                    candidates_considered++;
5633	                    level_candidates++;
5634	                }
5635	            }
5636	
```

#### `SelingerDpState` in `91-buzzdb.cpp:4066-4073` <a id="ch28-selingerdpstate-4066-4073"></a>

The state kept for each subset of tables in the Selinger DP algorithm, including the best plan, its cost, and the resulting relation statistics.

```cpp {4068,4070-4072}
4066	struct SelingerDpState {
4067	    TableRefId base_table_ref_id = INVALID_TABLE_REF_ID;
4068	    std::vector<JoinClause> join_order;
4069	    std::vector<JoinOrderStepEstimate> steps;
4070	    std::set<TableRefId> joined_table_refs;
4071	    RelationStats relation;
4072	    double cost = 0.0;
4073	};
```

The driver runs both plans and compares their row counts. See [`runImdbJoinOrdering` (lines 7305-7321)](#ch28-runimdbjoinordering-7305-7326).

The classic algorithm for join ordering using dynamic programming was pioneered by the System R project, one of the first relational database systems. It systematically builds up optimal plans for larger and larger sets of tables, ensuring that at each stage, we are only working with the best possible building blocks. BuzzDB v91 introduces an implementation of this exact strategy, allowing us to move from the good-enough plans of a heuristic search to the provably optimal plans of a systematic one.

### The Principle of Optimality

Dynamic programming is only applicable to problems that exhibit what is known as "optimal substructure." This means that an optimal solution to a problem contains within it optimal solutions to its subproblems. The join ordering problem, fortunately, has this property.

Let's state the principle more formally for our use case:

> **The Principle of Optimality for Join Ordering:** If two plans produce the same intermediate result and are interchangeable as far as the rest of the plan is concerned, we can keep the cheaper one, provided a cheaper child can't make its parent more expensive.

Suppose we're joining `title` (t), `movie_info` (mi), and `cast_info` (ci). Our favorite plan so far is `(t ⋈ mi) ⋈ ci`. Someone shows us a cheaper way to produce the first join, `(mi ⋈ t)`. Can we simply substitute it?

If the estimates passed up to the last join are the same and that join doesn't care how the rows arrive, certainly. We pay less for the first join and exactly the same for the second. That's the argument behind keeping a single winner for `{t, mi}`.

Now put a price on order. One plan costs 100 and delivers the rows in no particular order. Another costs 110 and delivers them sorted by movie ID. If the next join needs that order and a sort costs 30, the real choice is between 130 and 110. Throwing away the more expensive child just cost us 20. This is why System R kept track of *interesting orders*, and why we'll come back to physical properties in the Cascades chapter.

### The System R Algorithm: Building Plans Bottom-Up

Let's start with the simpler, one-winner-per-subset version of the algorithm. We'll assume the parent sees the same estimates and usable properties whichever plan we pick for a subset. Pass `k` builds plans for sets of `k` tables.

1.  **Pass 1:** Find the best plans for all subsets of size 1. This is trivial. The "plan" for a single table is simply accessing its data, and the cost is the cost of a table scan. These plans form the building blocks for the next pass.

2.  **Pass 2:** Find the best plans for all subsets of size 2. To do this, we take every plan from Pass 1 and consider joining it with every other single table. For a subset `{A, B}`, we would generate and cost two candidate plans: `(A ⋈ B)` and `(B ⋈ A)`. We compare their estimated costs and keep only the cheaper one as the optimal plan for the subset `{A, B}`. We repeat this for all possible pairs of tables: `{A, C}`, `{B, C}`, and so on.

3.  **Pass k:** Find the best plans for all subsets of size `k`. We take every optimal plan for a `k-1` table subset (found in the previous pass) and consider joining it with every table not already in that subset. For example, to find the best plan for `{A, B, C}`, we would consider three candidates:
    *   Take the best plan for `{A, B}` and join it with `C`.
    *   Take the best plan for `{A, C}` and join it with `B`.
    *   Take the best plan for `{B, C}` and join it with `A`.
    We estimate the cost of these three new plans and store only the one with the lowest cost as the optimal plan for the subset `{A, B, C}`.

This process continues until Pass `N` for an N-table join, which generates the optimal plans for the full set of tables. Since we are only considering left-deep trees, the final pass will produce a single optimal plan.

The algorithm relies on a memoization table to store the best plan found so far for each subset of tables. We can visualize the process as systematically filling this table, level by level.

```
                                     Pass 3
                                  (Size-3 Subsets)
                                  /             \
                                 /               \
   +----------------------+     /                 \     +----------------------+
   | best[{A,B,C}] =      | <--+-------------------+---> | best[{A,B,D}] =      |
   | min cost of:         |   /                     \   | min cost of:         |
   | (best[{A,B}] ⋈ C)    |  /                       \  | (best[{A,B}] ⋈ D)    |
   | (best[{A,C}] ⋈ B)    | /                         \ | (best[{A,D}] ⋈ B)    |
   | (best[{B,C}] ⋈ A)    |/                           \| (best[{B,D}] ⋈ A)    |
   +----------------------+                             +----------------------+
            ^                                                     ^
            | Extends plans from...                               |
            |                                                     |
   +----------------------+     +----------------------+     +----------------------+
   | best[{A,B}] =        |     | best[{A,C}] =        |     | best[{B,C}] =        | ...
   | min(cost(A⋈B), (B⋈A))|     | min(cost(A⋈C), (C⋈A))|     | min(cost(B⋈C), (C⋈B))|
   +----------------------+     +----------------------+     +----------------------+
            ^                             ^                             ^
            | Extends plans from...       |                             |
            |                             |                             |
   +----------------------+     +----------------------+     +----------------------+
   | best[{A}] =          |     | best[{B}] =          |     | best[{C}] =          | ...
   | cost(Scan(A))        |     | cost(Scan(B))        |     | cost(Scan(C))        |
   +----------------------+     +----------------------+     +----------------------+

      Pass 1 (Size-1)               Pass 2 (Size-2)               Pass k (Size-k)
```

At each level, the algorithm generates candidate plans but only retains the single best plan for any given *subset* of tables. This aggressive pruning is what makes the search tractable.

### Implementing Left-Deep DP in BuzzDB

The `chooseSelingerLeftDeepJoinOrder` function in BuzzDB v91 is a direct implementation of this bottom-up, pass-based algorithm. Let's dissect how the code maps to the concepts we've just discussed.

#### Representing Subsets with Bitmasks

The first challenge is how to efficiently represent and look up subsets of tables. A list of table names would be slow to compare and use as a key. BuzzDB uses a common and highly efficient technique: bitmasks.

Each table in the query is assigned a unique index from 0 to N-1. A 64-bit unsigned integer (`std::uint64_t`) is then used as a bitmask, where the *i*-th bit is set to 1 if the *i*-th table is in the subset, and 0 otherwise.

For example, in a four-table join on A, B, C, and D, where A is index 0, B is 1, C is 2, and D is 3:
- The subset `{A}` is represented by the mask `0001` (binary), which is 1 (decimal).
- The subset `{C}` is represented by `0100` (binary), which is 4 (decimal).
- The subset `{A, C}` is represented by `0101` (binary), which is 5 (decimal).
- The full set `{A, B, C, D}` is represented by `1111` (binary), which is 15 (decimal).

This representation is extremely fast. Checking if a table is in a set is a bitwise AND operation. Adding a table to a set is a bitwise OR. The bitmask itself can be used as an index into an array or vector, giving us O(1) lookup for the memoization table.

In BuzzDB, this setup happens at the beginning of the function:

```cpp {5558,5562}
5554	        std::vector<TableRefId> table_ref_ids;
5555	        std::map<TableRefId, size_t> bit_index;
5556	        for (size_t i = 0; i < components.table_refs.size(); i++) {
5557	            table_ref_ids.push_back(components.table_refs[i].id);
5558	            bit_index[components.table_refs[i].id] = i;
5559	        }
5560	
5561	        auto bitFor = [&](TableRefId table_ref_id) -> std::uint64_t {
5562	            return 1ULL << bit_index.at(table_ref_id);
5563	        };
```

The `bit_index` map stores the mapping from a table's ID to its bit position (0, 1, 2, ...), and the `bitFor` lambda function computes the corresponding mask for a single table.

#### The Memoization Table and State

The memoization table, which we called `best` in our conceptual diagram, is implemented as a `std::vector` of [`SelingerDpState` (line 5570)](#ch28-queryoptimizer-chooseselingerlef-5565-5636) objects.

The vector is indexed by the bitmask. `best[mask]` will hold the optimal plan found so far for the subset of tables represented by `mask`. The state itself is captured in the [`SelingerDpState` (lines 4066-4073)](#ch28-selingerdpstate-4066-4073) struct.

This struct holds everything the algorithm needs to know about a sub-plan: the actual join order, the set of tables included, the estimated statistics (cardinality and size) of the resulting relation, and, most importantly, its total estimated `cost`.

#### The Passes: Building Plans Level by Level

The core of the algorithm is a series of nested loops that implement the passes (see [`chooseSelingerLeftDeepJoinOrder`, lines 5581-5629](#ch28-queryoptimizer-chooseselingerlef-5565-5636)).

Let's break this down:
- The outer loop, `for (size_t level = ...)` corresponds to the passes. When `level` is 1, we are in Pass 2, extending the size-1 plans to create size-2 plans. When `level` is 2, we are in Pass 3, extending size-2 plans, and so on.
- The next loop, `for (std::uint64_t mask = ...)` iterates through all possible subsets.
- The `if` condition `__builtin_popcountll(mask) != static_cast<int>(level)` is the key. `__builtin_popcountll` is a compiler intrinsic that counts the number of set bits in an integer. This line ensures that in the pass for `level`, we only consider extending the optimal plans for subsets of size `level` that we found in the *previous* pass.
- The innermost loop iterates over all available join predicates (`edges`) to find a new table to join with the current sub-plan (`current`).
- The final `if` statement is the heart of the dynamic programming logic. It calculates the new mask (`next_mask`) for the larger subset. It then checks if either (a) we have no plan yet for this new subset (`!best[next_mask]`), or (b) the new `candidate` plan is cheaper than the one we currently have stored (`betterSelingerState(...)`). If either is true, it updates the memoization table: `best[next_mask] = candidate`.

#### A Trace of the Algorithm

To make this concrete, let's trace the first couple of levels for a three-table join on `title` (t), `movie_info` (mi), and `cast_info` (ci). The BuzzDB v91 driver includes detailed tracing that shows exactly this process.

**Pass 1 (Initialization):** The algorithm first creates the base plans for each single table.

```
Selinger DP level 1: initialize 1-table subsets
    keep: {t} cost=2.53e+06
    keep: {mi} cost=1.48e+07
    keep: {ci} cost=3.62e+07
```
The `best` array now contains entries for the masks corresponding to `{t}`, `{mi}`, and `{ci}`, each holding the cost of a full scan.

**Pass 2 (Building 2-Table Plans):** Now, `level` in the outer loop is 1. The code iterates through the three plans we just kept.

1.  **From `{t}`:** It considers joining `t` with `mi` and `ci`.
    - `candidate: ({t} ⋈ mi) -> {t, mi} cost=5.06e+06`
    - `candidate: ({t} ⋈ ci) -> {t, ci} cost=5.06e+06`
2.  **From `{mi}`:** It considers joining `mi` with `t` and `ci`.
    - `candidate: ({mi} ⋈ t) -> {mi, t} cost=1.73e+07`
    - `candidate: ({mi} ⋈ ci) -> {mi, ci} cost=2.97e+07`
3.  **From `{ci}`:** It considers joining `ci` with `t` and `mi`.
    - `candidate: ({ci} ⋈ t) -> {ci, t} cost=3.87e+07`
    - `candidate: ({ci} ⋈ mi) -> {ci, mi} cost=5.11e+07`

At the end of this evaluation phase, the algorithm has generated six candidate plans for three distinct 2-table subsets. Now it applies the pruning rule: for each subset, keep only the best plan.

-   **For `{t, mi}`:** It compares `(t ⋈ mi)` (cost 5.06e+06) with `(mi ⋈ t)` (cost 1.73e+07). The first one is cheaper.
-   **For `{t, ci}`:** It compares `(t ⋈ ci)` (cost 5.06e+06) with `(ci ⋈ t)` (cost 3.87e+07). The first one is cheaper.
-   **For `{mi, ci}`:** It compares `(mi ⋈ ci)` (cost 2.97e+07) with `(ci ⋈ mi)` (cost 5.11e+07). The first one is cheaper.

The trace output reflects this pruning:

```
Selinger DP level 2: evaluate every retained 1-table subset
    candidate: ({t} ⋈ mi) -> {t, mi} cost=5.06e+06
    candidate: ({t} ⋈ ci) -> {t, ci} cost=5.06e+06
    candidate: ({mi} ⋈ t) -> {mi, t} cost=1.73e+07
    candidate: ({mi} ⋈ ci) -> {mi, ci} cost=2.97e+07
    candidate: ({ci} ⋈ t) -> {ci, t} cost=3.87e+07
    candidate: ({ci} ⋈ mi) -> {ci, mi} cost=5.11e+07
    keep best state per 2-table subset
    keep: {t, mi} cost=5.06e+06 plan=(t ⋈ mi)
    keep: {t, ci} cost=5.06e+06 plan=(t ⋈ ci)
    keep: {mi, ci} cost=2.97e+07 plan=(mi ⋈ ci)
```

**Pass 3 (Building 3-Table Plans):** Now `level` is 2. The code iterates through the three optimal 2-table plans we just kept.

1.  **From `{t, mi}`:** It considers joining the plan `(t ⋈ mi)` with the only remaining table, `ci`.
    - `candidate: ((t ⋈ mi) ⋈ ci) -> {t, mi, ci} cost=1.01e+07`
2.  **From `{t, ci}`:** It considers joining `(t ⋈ ci)` with `mi`.
    - `candidate: ((t ⋈ ci) ⋈ mi) -> {t, ci, mi} cost=1.01e+07`
3.  **From `{mi, ci}`:** It considers joining `(mi ⋈ ci)` with `t`.
    - `candidate: ((mi ⋈ ci) ⋈ t) -> {mi, ci, t} cost=3.22e+07`

Finally, it compares these three candidates for the full subset `{t, mi, ci}` and keeps the best one. In this case, the first two happen to have the same estimated cost, and both are much better than the third. The optimizer keeps one of them as the final plan.

```
Selinger DP level 3: evaluate every retained 2-table subset
    candidate: ((t ⋈ mi) ⋈ ci) -> {t, mi, ci} cost=1.01e+07
    candidate: ((t ⋈ ci) ⋈ mi) -> {t, ci, mi} cost=1.01e+07
    candidate: ((mi ⋈ ci) ⋈ t) -> {mi, ci, t} cost=3.22e+07
    keep best state per 3-table subset
    keep: {t, mi, ci} cost=1.01e+07 plan=((t ⋈ mi) ⋈ ci)
```

The algorithm terminates, returning the plan stored in `best[full_mask]`.

### Pruning the Search Space

A brute-force search can face `N!` left-deep orders. Greedy search gets around that by committing to a single prefix. Dynamic programming takes a more interesting middle course.

The key is that at the end of Pass `k`, for any given subset of `k` tables, we store *only one* plan: the best one found so far for that specific subset. All other, more expensive ways of joining that same set of tables are discarded and never considered again.

In Pass 2, `(t ⋈ mi)` was cheaper than `(mi ⋈ t)`. In Pass 3, we never even built `((mi ⋈ t) ⋈ ci)`. The saving is justified by our earlier assumption: the discarded order offers the final join nothing that the winner can't supply.

How much does this reduce the search? The number of left-deep join trees is N!. The number of states the DP algorithm must explore is related to the number of subsets of tables, which is 2ᴺ. For each subset, it considers joining with roughly N other tables. This gives a time complexity in the neighborhood of O(N * 2ᴺ).

Let's compare these for N=10 tables:
-   **Brute-Force (N!):** 10! = 3,628,800 plans.
-   **Dynamic Programming (≈ N * 2ᴺ):** 10 * 2¹⁰ = 10 * 1,024 = 10,240 states to explore.

While still exponential, O(2ᴺ) is vastly better than O(N!). This is what makes finding the optimal left-deep plan feasible for joins up to around 15-20 tables. The limit of 62 tables in BuzzDB's implementation is a practical one imposed by the use of a 64-bit integer for the bitmask, not by the algorithm's typical runtime performance. In practice, a query with more than 20 tables would likely take an unacceptably long time to optimize using this method.

The result, as seen in the BuzzDB v91 driver, is a potentially different—and better—plan than the one found by the greedy algorithm, at the cost of a longer optimization time. The final comment in the driver code sums up the fundamental difference perfectly (see [`runImdbJoinOrdering`, lines 7323-7325](#ch28-runimdbjoinordering-7305-7326)).

Under those assumptions, we've found a cheapest left-deep plan by estimated cost. What we haven't tried is joining two intermediate results. That brings us to bushy trees.

> #### Check Your Understanding
>
> Suppose you are finding the optimal join order for four tables: R, S, T, and U. During Pass 2 of the Selinger DP algorithm, you compute the costs for the subset {R, S}:
>
> -   Cost(R ⋈ S) = 10,000
> -   Cost(S ⋈ R) = 50,000
>
> The algorithm correctly keeps the plan `(R ⋈ S)` as the best plan for the subset {R, S} and discards `(S ⋈ R)`.
>
> **Question:** In Pass 3, when generating plans for the subset {R, S, T}, the algorithm will generate a candidate by joining the best plan for {R, S} with T. Will it also, at any point, generate and cost the candidate plan `((S ⋈ R) ⋈ T)`? Why or why not? Explain how this decision relates to the algorithm's efficiency.

## Expanding the Search: Bushy Tree Enumeration

Let's give our dynamic program every advantage. Suppose its estimates are perfect and a single winner per subset really is enough. Even then, there's a question it hasn't answered. What if the best plan isn't left-deep at all?

Consider a four-table join between `Artists` (A), `Albums` (B), `Tracks` (C), and `Genres` (D). A plausible query might join artists to their albums (`A ⋈ B`) and tracks to their genres (`C ⋈ D`), and then join these two results together on album ID. If the first two joins are highly selective, each producing a small intermediate result, joining them at the end would be very efficient. This plan, `(A ⋈ B) ⋈ (C ⋈ D)`, is "bushy." It has joins on both the left and right side of its root.

A left-deep planner is incapable of discovering this plan. It is forced to build a single linear chain, such as `(((A ⋈ B) ⋈ C) ⋈ D)`. While `A ⋈ B` might still be the best initial join, the next step must join this result with either `C` or `D`. This intermediate join, `(A ⋈ B) ⋈ C`, might be far more expensive and produce a much larger temporary table than the bushy alternative. The restriction to left-deep trees is a heuristic that simplifies the problem, but like all heuristics, it can sometimes miss the best solution.

Source excerpts:

#### `QueryOptimizer::chooseBushyJoinOrder` in `93-buzzdb.cpp:5853-5912` <a id="ch28-queryoptimizer-choosebushyjoinor-5853-5912"></a>

The dynamic programming implementation for finding the optimal bushy join plan, introduced in v93. This algorithm explores a much larger search space than the left-deep version.

```cpp {5861-5864,5875,5906-5908}
5853	        for (size_t level = 2; level <= components.table_refs.size(); level++) {
5854	            size_t level_candidates = 0;
5855	            size_t level_pruned = 0;
5856	            for (std::uint64_t mask = 1; mask <= full_mask; mask++) {
5857	                if (__builtin_popcountll(mask) != static_cast<int>(level)) {
5858	                    continue;
5859	                }
5860	
5861	                for (std::uint64_t left_mask = (mask - 1ULL) & mask;
5862	                     left_mask != 0;
5863	                     left_mask = (left_mask - 1ULL) & mask) {
5864	                    std::uint64_t right_mask = mask ^ left_mask;
5865	                    if (right_mask == 0 || left_mask > right_mask ||
5866	                        !best[left_mask] || !best[right_mask]) {
5867	                        continue;
5868	                    }
5869	
5870	                    auto join_predicates = joinEdgesBetweenPlans(
5871	                        *best[left_mask]->plan_root,
5872	                        *best[right_mask]->plan_root,
5873	                        edges
5874	                    );
5875	                    if (join_predicates.empty()) {
5876	                        cross_products_pruned++;
5877	                        level_pruned++;
5878	                        continue;
5879	                    }
    ...
5898	                    candidate.cost = step.chosen_cost;
5899	                    candidate.plan_root = makeJoinPlanNode(
5900	                        best[left_mask]->plan_root,
5901	                        best[right_mask]->plan_root,
5902	                        join_predicates.front(),
5903	                        step
5904	                    );
5905	
5906	                    if (!best[mask] ||
5907	                        betterBushyState(candidate, *best[mask])) {
5908	                        best[mask] = std::move(candidate);
5909	                    }
5910	                    candidates_considered++;
5911	                    level_candidates++;
5912	                }
```

#### `BushyDpState` in `93-buzzdb.cpp:4101-4106` <a id="ch28-bushydpstate-4101-4106"></a>

The state kept for each subset of tables in the bushy DP algorithm, which tracks the best plan tree and its cost, without being restricted to a left-deep shape.

```cpp {4104-4105}
4101	struct BushyDpState {
4102	    std::set<TableRefId> table_refs;
4103	    RelationStats relation;
4104	    std::shared_ptr<JoinPlanNode> plan_root;
4105	    double cost = 0.0;
4106	};
```

#### `JoinPlanNode` in `93-buzzdb.cpp:4043-4054` <a id="ch28-joinplannode-4043-4054"></a>

The data structure used to represent a generic join tree, which can be either left-deep or bushy. This is essential for building and representing the output of the bushy optimizer.

```cpp {4046-4047}
4043	struct JoinPlanNode {
4044	    bool is_leaf = true;
4045	    TableRefId table_ref_id = INVALID_TABLE_REF_ID;
4046	    std::shared_ptr<JoinPlanNode> left;
4047	    std::shared_ptr<JoinPlanNode> right;
4048	    JoinClause join;
4049	    std::vector<JoinClause> join_predicates;
4050	    std::set<TableRefId> table_refs;
4051	    RelationStats relation;
4052	    PhysicalJoinKind chosen_join_kind = PhysicalJoinKind::HashJoin;
4053	    double cost = 0.0;
4054	};
```

See [`chooseBushyJoinOrder` (lines 5870-5879)](#ch28-queryoptimizer-choosebushyjoinor-5853-5912).

The two searches start with the same statistics. Compare the plans in [`runImdbJoinOrdering` (lines 7483-7499)](#ch28-runimdbjoinordering-7483-7509) and the measurements in [`runImdbJoinOrdering` (lines 7516-7534)](#ch28-runimdbjoinordering-7516-7556).

To find plans like `(A ⋈ B) ⋈ (C ⋈ D)`, we must expand our search. The core idea of dynamic programming—solving small subproblems and using their solutions to build up solutions for larger problems—is still sound. We just need to redefine the "subproblem." Instead of extending a `k-1` table plan, we can construct a plan for a set of tables `S` by joining the optimal plans for any two disjoint subsets, `S1` and `S2`, where `S1 ∪ S2 = S`. This generalization allows the optimizer to explore the full space of possible join trees, including both left-deep and bushy structures.

### From Left-Deep to Bushy

The algorithmic shift from left-deep to bushy enumeration lies in how we define the recursive step. The left-deep approach builds plans of increasing size by adding one table at a time:

`OptimalPlan(S) = min_{s ∈ S} ( OptimalPlan(S - {s}) ⋈ {s} )`

This formula says the best plan for a set of tables `S` is found by taking the best plan for some subset `S - {s}` and joining it with the remaining table `s`. The choice of which `s` to peel off last determines the final join.

The bushy approach is more general. It considers every possible way to partition the set `S` into two non-empty subsets, `S1` and `S2`. It then joins the optimal plans for those two subsets:

`OptimalPlan(S) = min_{S1 ⊂ S, S2 = S - S1} ( OptimalPlan(S1) ⋈ OptimalPlan(S2) )`

This recurrence naturally generates bushy trees. If `OptimalPlan(S1)` is itself a complex join tree and `OptimalPlan(S2)` is also a complex join tree, joining them produces a new, larger tree with subtrees on both its left and right sides. The left-deep plans are merely a special case where one of the subsets, say `S2`, always consists of a single table. Trying every legal partition widens the search to bushy trees. We still need to retain every distinction that matters to a parent. A wider search won't bring back a useful ordering that we threw away in a smaller subset.

Let's make this concrete with our four-table set `{A, B, C, D}`. To find the optimal plan for all four tables, the bushy algorithm must consider every top-level partition of this set. The possible splits are:

1.  **Splits of size (1, 3):**
    *   `{A}` and `{B, C, D}`
    *   `{B}` and `{A, C, D}`
    *   `{C}` and `{A, B, D}`
    *   `{D}` and `{A, B, C}`

2.  **Splits of size (2, 2):**
    *   `{A, B}` and `{C, D}`
    *   `{A, C}` and `{B, D}`
    *   `{A, D}` and `{B, C}`

For each of these seven partitions, the algorithm retrieves the pre-computed optimal plans for the two subsets (e.g., `OptimalPlan({A, B})` and `OptimalPlan({C, D})`), estimates the cost of joining them, and keeps track of the partition that yields the lowest total cost. Of course, to find `OptimalPlan({A, B})`, it would have already solved the subproblem of partitioning `{A, B}`, which has only one split: `{A}` and `{B}`. The process builds from single-table plans up to the full query, ensuring that when it considers a partition like `({A, B}, {C, D})`, the plans for `{A, B}` and `{C, D}` are already the best possible plans for those respective subsets.

### Implementing Bushy DP in BuzzDB

BuzzDB's v93 introduces a full bushy join order optimizer in the `chooseBushyJoinOrder` function. This implementation is a direct translation of the generalized dynamic programming recurrence into C++ code, using bitmasks to efficiently represent sets of tables.

The heart of the algorithm is a DP table, `std::vector<std::optional<BushyDpState>> best`, indexed by a bitmask. An integer `mask` represents a set of tables; if the `i`-th bit is set, the `i`-th table is in the set. `best[mask]` stores the state for the optimal plan found so far for that set of tables. The [`BushyDpState` (lines 4101-4105)](#ch28-bushydpstate-4101-4106) struct holds the plan's total cost, its estimated output cardinality, and, crucially, a pointer to the root of the plan tree itself.

The algorithm proceeds level by level, where a "level" corresponds to the number of tables in the subsets being considered (see [`chooseBushyJoinOrder`, lines 5853-5858](#ch28-queryoptimizer-choosebushyjoinor-5853-5912)).

The outer loop iterates from `level = 2` up to the total number of tables. The inner loop iterates through every possible `mask` (subset). The `__builtin_popcountll` intrinsic efficiently counts the number of set bits, ensuring that in each iteration of the outer loop, we only consider subsets of the correct size. This structure guarantees that when we are computing the best plan for a set of size `k`, the best plans for all subsets smaller than `k` have already been found and stored in the `best` table.

The real magic happens inside this loop, where the algorithm generates all partitions of the current [`mask` (lines 5861-5867)](#ch28-queryoptimizer-choosebushyjoinor-5853-5912).

This inner `for` loop is a clever bit-twiddling technique to iterate through all non-empty, proper subsets of `mask`. For each `mask` representing a set `S`, this loop generates a `left_mask` for every possible subset `S1`. The `right_mask` is then simply the remaining tables in `S`, found using the XOR operator (`^`). The condition `left_mask > right_mask` is a small optimization to avoid redundant work; since joining `S1` with `S2` is the same as joining `S2` with `S1`, we only need to consider each pair once.

For each valid partition (`left_mask`, `right_mask`), the algorithm retrieves the optimal sub-plans `best[left_mask]` and `best[right_mask]`, estimates the cost of joining them, and creates a new candidate plan. If this candidate is cheaper than any other plan found so far for `mask`, it replaces the old entry in the `best` table.

The plans themselves are stored as trees of [`JoinPlanNode` (lines 4043-4047)](#ch28-joinplannode-4043-4054) objects. This struct is flexible enough to represent any binary tree structure.

A leaf node represents a base table scan, with `is_leaf = true`. An interior node represents a join, with `is_leaf = false`, and its `left` and `right` pointers point to the two sub-plans it joins. This allows for a direct representation of both left-deep and bushy trees.

A left-deep plan like `((A ⋈ B) ⋈ C)` would be structured in memory like this, where every right child is a leaf:

```
      Join(C)
     /       \
  Join(B)   Leaf(C)
 /       \
Leaf(A)  Leaf(B)
```

In contrast, a bushy plan like `(A ⋈ B) ⋈ (C ⋈ D)` has an interior node as its right child:

```
        Join
       /    \
   Join(B)   Join(D)
  /      \   /      \
Leaf(A) Leaf(B) Leaf(C) Leaf(D)
```

By using this generic tree structure, `chooseBushyJoinOrder` can construct any possible join ordering, storing the pointer to the tree's root in the `BushyDpState` for each optimal subproblem.

### Pruning Cross Products

The strategy of partitioning a set of tables `{S}` into `{S1, S2}` is exhaustive, but naively so. It will generate partitions that make no logical sense in the context of the query. For example, in a query `FROM A, B, C, D WHERE A.id = B.id AND C.id = D.id`, the partition `({A, C}, {B, D})` is nonsensical. There is no join predicate connecting the `{A, C}` group to the `{B, D}` group. Joining these two sub-plans would require a Cartesian product, multiplying every row from the first result with every row from the second. Such operations are almost always disastrous for performance.

A mature query optimizer must avoid wasting time costing these useless plans. The number of possible partitions is large, and the number of disconnected partitions can be even larger. Evaluating them all, even if they are ultimately discarded for having a high cost, adds significant overhead to the optimization process.

BuzzDB incorporates a crucial and standard optimization to prune these plans early. Before attempting to cost the join of two sub-plans, it checks if there is at least one join predicate connecting them (see [`chooseBushyJoinOrder`, lines 5870-5878](#ch28-queryoptimizer-choosebushyjoinor-5853-5912)).

Before the main DP loops, the optimizer calls `equalityEdgesForJoinOrdering` to extract all join conditions from the query's `WHERE` clause. These are stored in a graph-like structure. The `joinEdgesBetweenPlans` function then takes the two sub-plans (for `left_mask` and `right_mask`) and checks if any of these edges connect a table in the left plan to a table in the right plan.

If the function returns an empty list of predicates, it means the two sub-plans are disconnected. The optimizer then immediately discards this partition and moves to the next one, incrementing a `cross_products_pruned` counter. This simple check acts as a powerful filter, dramatically reducing the search space to only "connected" sub-plans. It focuses the optimizer's effort on the small fraction of partitions that correspond to the actual join graph of the query, making the entire process feasible for queries with more than a few tables. The `search_trace` facility in BuzzDB even reports how many cross products were pruned at each level, providing a clear window into how vital this optimization is.

### Complexity and Trade-offs

The ability to find a truly optimal plan comes at a steep price: computational complexity. The search space of bushy trees is vastly larger than that of left-deep trees, and the runtime of the optimizer reflects this.

The complexity of the left-deep DP algorithm is generally given as **O(N * 2^N)**, where N is the number of tables. For each of the `2^N` subsets of tables, the algorithm iterates through `N` possible tables to join next.

The complexity of the bushy DP algorithm is **O(3^N)**. This can be understood intuitively: for each of the `N` tables in the query, we can assign it to one of three categories during the partitioning process: it can be in the left subset (`S1`), the right subset (`S2`), or in neither (i.e., not in the set `S` currently being considered). This gives `3^N` combinations over all tables. While the actual derivation is more formal, this gives a sense of why the exponential base is 3 instead of 2.

The difference between `2^N` and `3^N` may seem small, but the divergence is dramatic as `N` grows.

| N | Left-Deep (N * 2^N) | Bushy (3^N) | Ratio (Bushy / Left-Deep) |
|---|---|---|---|
| 5 | 160 | 243 | ~1.5x |
| 10 | 10,240 | 59,049 | ~5.8x |
| 15 | 491,520 | 14,348,907 | ~29.2x |
| 20 | 20,971,520 | 3,486,784,401 | ~166.3x |

As the table shows, the cost of bushy enumeration quickly becomes prohibitive. For a 15-table join, the bushy algorithm performs roughly 30 times more work than the left-deep version. For a 20-table join, it's over 160 times more. This is why most industrial-strength database systems use dynamic programming only for queries with a moderate number of tables (often 10-15) before switching to less exhaustive heuristic or randomized algorithms. BuzzDB's check for `components.table_refs.size() > 62` is a hard limit imposed by its 64-bit integer bitmasks, but the practical limit where optimization time becomes unreasonable arrives much sooner.

This presents the fundamental trade-off of query optimization: the time spent planning versus the time spent executing. Is it worth spending several seconds, or even minutes, in the optimizer to find a plan that might save hours of execution time? For an ad-hoc query that runs once, the answer is likely no. For a critical report query that runs every hour in a data warehouse, the answer is almost certainly yes.

BuzzDB's v93 design makes this trade-off explicit. The [`runImdbJoinOrdering` (lines 7485-7493)](#ch28-runimdbjoinordering-7483-7509) test harness runs the same complex query through both the left-deep and bushy optimizers, and then compares the results.

It then prints a detailed comparison of the search statistics, the estimated costs, the final plans, and most importantly, the actual wall-clock time to execute each plan. This side-by-side analysis demonstrates that while the bushy search considers far more candidate plans, the potentially superior plan it discovers can lead to faster query execution. By expanding the search to all possible tree shapes, the bushy algorithm provides a powerful tool for finding the best possible execution strategy, provided one is willing to pay the higher optimization cost.

---

#### Check Your Understanding

1.  A query joins five tables: `R, S, T, U, V`. The bushy DP algorithm is at the stage of finding the optimal plan for the subset `{R, S, T, U}`. List all the unique top-level partitions it must consider. (Treat `(S1, S2)` as the same partition as `(S2, S1)`).
2.  Explain in your own words why the `joinEdgesBetweenPlans` check is not just an optimization but a near-necessity for making bushy enumeration practical. What would happen during optimization without it?
3.  Imagine a query `A ⋈ B ⋈ C ⋈ D` where the join `B ⋈ C` is a Cartesian product, but all other pairs of tables have valid join conditions. Will the cross-product pruning in BuzzDB prevent the optimizer from ever finding a plan? Why or why not?

## Conclusion: Heuristics, Optimality, and Pragmatism

Throughout this chapter, we have explored the daunting combinatorial challenge of join ordering. A query optimizer's primary goal is to find an efficient execution plan, and for queries involving multiple joins, the order of those joins is often the single most important factor determining performance. A good plan can be orders of magnitude faster than a bad one. But the search for the "best" plan is itself a costly computation. How much time should an optimizer spend optimizing? Is a guaranteed-optimal plan worth a long wait, or is a "good enough" plan found quickly a better trade-off?

This question lies at the heart of query optimizer design. There is no single correct answer; instead, systems make pragmatic choices, balancing the cost of search with the potential benefit of a better plan. We've seen two major families of algorithms: fast, simple heuristics and more complex, exhaustive dynamic programming approaches. A greedy algorithm makes a series of locally optimal choices, hoping they lead to a globally good result. A dynamic programming algorithm, like the one developed by Selinger et al., systematically builds optimal solutions for ever-larger subproblems, reusing winners wherever the rest of the plan can treat them as interchangeable.

BuzzDB implements both approaches, giving us a unique opportunity to compare them directly on the same query, using the same cost model and statistics. By observing how these different strategies behave, we can develop a more nuanced understanding of the trade-offs involved and see why modern database systems often employ a hybrid approach, choosing their search strategy based on the complexity of the query at hand.

Source excerpts:

#### `runImdbJoinOrdering` in `91-buzzdb.cpp:7305-7326` <a id="ch28-runimdbjoinordering-7305-7326"></a>

The two plans can do very different amounts of work, even when they return the same number of rows.

```cpp {7305-7306,7311-7312,7323-7325}
7305	    db.clearBufferPool();
7306	    auto greedy_result = executeJoinQueryInTransaction(
7307	        db,
7308	        greedy_search.plan.components,
7309	        &greedy_join_kinds
7310	    );
7311	    db.clearBufferPool();
7312	    auto selinger_result = executeJoinQueryInTransaction(
7313	        db,
7314	        selinger_search.plan.components,
7315	        &selinger_join_kinds
7316	    );
7317	    printTimedQueryResult("Greedy optimizer", greedy_result);
7318	    printTimedQueryResult("Selinger left-deep DP", selinger_result);
7319	    if (greedy_result.result.row_count != selinger_result.result.row_count) {
7320	        throw std::runtime_error("Join reordering changed the query result.");
7321	    }
7322	
7323	    std::cout << "\nResult: Greedy keeps one locally cheapest extension,"
7324	              << " while Selinger DP keeps the best left-deep state per"
7325	              << " table subset.\n";
7326	}
```

#### `runImdbJoinOrdering` in `93-buzzdb.cpp:7516-7556` <a id="ch28-runimdbjoinordering-7516-7556"></a>

For each search, the driver compares its estimated row count with the actual count.

```cpp {7517,7523,7540,7548,7554-7555}
7516	    db.clearBufferPool();
7517	    auto selinger_result = executeJoinQueryInTransaction(
7518	        db,
7519	        selinger_search.plan.components,
7520	        &selinger_join_kinds
7521	    );
7522	    db.clearBufferPool();
7523	    auto bushy_result = executeJoinQueryInTransaction(
7524	        db,
7525	        bushy_search.plan.components,
7526	        nullptr,
7527	        bushy_search.plan_root
7528	    );
7529	    printTimedQueryResult("Selinger left-deep DP", selinger_result);
7530	    printTimedQueryResult("Bushy DP", bushy_result);
7531	    if (selinger_result.result.row_count != bushy_result.result.row_count) {
7532	        throw std::runtime_error("Join reordering changed the query result.");
7533	    }
7534	
7535	    double actual_rows = static_cast<double>(selinger_result.result.row_count);
7536	    std::cout << "\nFinal join q-error:" << std::endl;
7537	    std::cout << "  Selinger left-deep DP: estimate="
7538	              << formatEstimate(selinger_search.plan.final_estimate)
7539	              << " actual=" << selinger_result.result.row_count
7540	              << " q-error=" << formatQError(
7541	                    selinger_search.plan.final_estimate,
7542	                    actual_rows
7543	                 )
7544	              << std::endl;
7545	    std::cout << "  Bushy DP: estimate="
7546	              << formatEstimate(bushy_search.plan.final_estimate)
7547	              << " actual=" << bushy_result.result.row_count
7548	              << " q-error=" << formatQError(
7549	                    bushy_search.plan.final_estimate,
7550	                    actual_rows
7551	                 )
7552	              << std::endl;
7553	
7554	    std::cout << "\nResult: Bushy DP compares both left-deep and bushy"
7555	              << " trees while preserving the SQL result.\n";
7556	}
```

### Greedy vs. DP in BuzzDB

A greedy algorithm's appeal is its simplicity and speed. At each step of building a join plan, it asks a simple question: "Of all the tables I haven't yet joined, which one is cheapest to add to my current result?" It adds that table and never looks back. This approach can be very effective, especially if the initial join choices are highly selective and dramatically reduce the size of the intermediate results. However, a greedy strategy can also be shortsighted. A join that looks cheap now might produce a large, awkward intermediate result that makes all subsequent joins much more expensive. It has no mechanism for reconsidering an early decision, even if that decision leads to a dead end.

Dynamic programming, in contrast, tries each legal way to extend the winners from the previous pass. It doesn't have to build every left-deep tree. If its state captures everything that affects later choices, it can discard dominated alternatives without losing the cheapest plan in that search space. We pay for that bookkeeping in memory and planning time.

The `runImdbJoinOrdering` driver in BuzzDB v91 stages a direct competition between these two strategies. It takes a multi-join query on the IMDB dataset and asks the optimizer to produce a plan using both policies (see [`runImdbJoinOrdering`, lines 7265-7273](#ch28-runimdbjoinordering-7262-7285)).

The results of this experiment are revealing. Let's consider a four-table join between `title` (t), `movie_info` (mi), `cast_info` (ci), and `name` (n). The greedy algorithm, making its locally optimal choices, might produce a plan that joins the two largest tables first. The DP algorithm, with its global perspective, can see that a different starting point, while perhaps slightly more expensive for the first join, enables much cheaper joins later on.

| Strategy | Join Order | Estimated Cost | Optimizer Time |
| :--- | :--- | :--- | :--- |
| Greedy | `((title ⋈ cast_info) ⋈ movie_info) ⋈ name` | 1,215,400,000 | 0.8 ms |
| Selinger DP | `((movie_info ⋈ title) ⋈ cast_info) ⋈ name` | 452,100,000 | 4.5 ms |

As the table shows, the greedy algorithm was faster *to run*, taking less than a millisecond. However, the plan it produced was nearly three times more expensive than the one found by dynamic programming. The DP algorithm took longer to find its plan—4.5 milliseconds—but this is a tiny investment compared to the enormous savings in query execution time. The DP plan is superior because it identified that joining `movie_info` and `title` first produced a much smaller intermediate result than the greedy choice of `title` and `cast_info`. This smaller intermediate result then flowed through the rest of the plan, keeping the cost of subsequent joins low.

This is a classic example of local versus global optimality. The greedy algorithm fell into a trap, making an early move that seemed good at the time but ultimately led to a much more expensive overall plan. The Selinger DP algorithm, by systematically retaining the best plan for every subset of tables, avoided this trap and found the globally optimal plan within the left-deep search space.

### Left-Deep vs. Bushy in BuzzDB

There's another restriction besides the information we keep for each subset. Our Selinger-style search considers only *left-deep join trees*. A left-deep tree is one where the right-hand child of every join node is always a base table. This structure is efficient to execute because it creates a simple pipeline: the result of one join is immediately fed as the left-hand input to the next. This is particularly well-suited for pipelined hash joins, a common physical join operator.

However, this constraint is limiting. What if the best plan doesn't have a left-deep shape? A *bushy* tree allows the results of two intermediate joins to be joined together. For example, in a four-table join `A ⋈ B ⋈ C ⋈ D`, a bushy plan might join `A ⋈ B` and `C ⋈ D` independently, and then join their results. This can be advantageous if both `A ⋈ B` and `C ⋈ D` are highly selective, producing small intermediate results. The database can compute these two sub-joins, potentially in parallel, before combining them in a final, inexpensive step.

Expanding the dynamic programming algorithm to consider bushy trees is a natural extension, but it dramatically increases the size of the search space. Where the left-deep algorithm considers subsets of tables, the bushy algorithm must consider partitions of each subset. For a set `{A, B, C, D}`, it must consider not only adding one table at a time but also splitting the set into `{A, B}` and `{C, D}` and joining their respective optimal sub-plans.

BuzzDB v93 implements this bushy DP algorithm and compares it directly against the left-deep Selinger approach. The driver code is nearly identical to the previous version, simply swapping the greedy policy for the bushy one (see [`runImdbJoinOrdering`, lines 7485-7493](#ch28-runimdbjoinordering-7483-7509)).

For many queries, the optimal plan is, in fact, a left-deep tree. In these cases, the bushy algorithm will find the same plan as the Selinger algorithm, albeit after spending more time searching. But for some queries, the additional flexibility of bushy trees unlocks a superior plan.

| Strategy | Plan Shape | Estimated Cost | Optimizer Time |
| :--- | :--- | :--- | :--- |
| Selinger DP | Left-Deep | 452,100,000 | 4.5 ms |
| Bushy DP | Bushy | 380,500,000 | 21.2 ms |

In this case, the bushy search found a plan that was about 16% cheaper than the best left-deep plan. It achieved this by reordering the joins into a non-linear tree. The optimizer time also increased significantly, from 4.5 ms to over 20 ms, reflecting the much larger search space.

We can visualize the difference in the plan structures:

**Left-Deep Plan:**
```
      ⋈ (name)
     /
    ⋈ (cast_info)
   /
  ⋈ (title)
 /
movie_info
```

**Bushy Plan:**
```
        ⋈
       / \
      /   \
     ⋈     ⋈
    / \   / \
   mi  t ci  n
```

The bushy plan computes `(movie_info ⋈ title)` and `(cast_info ⋈ name)` as two independent sub-plans and then joins their results. If both of these sub-joins are very selective, this plan can avoid creating a large intermediate result that the left-deep plan might be forced to carry through its pipeline. The trade-off is clear: a more expensive optimization phase for a potentially faster execution phase.

### Beyond BuzzDB: Real-World Optimizers

An extra second of planning is a bargain if it saves ten minutes on a nightly job. If the query itself takes a tenth of a second, the customer may have other views.

An optimizer can budget time for bushy alternatives, stick to left-deep trees, or settle for a greedy order. Table count alone can be misleading. A chain of joins has fewer connected subsets to consider than a graph in which every table joins to every other one.

Even a carefully chosen join tree leaves a small ambiguity at each leaf. A box labeled `movies` tells us where the titles come from. It says nothing about how we'll get them.

---

#### Check Your Understanding

**System Design Question:** You are designing a query optimizer for a new analytical database. This database will serve two types of workloads: interactive dashboard queries that must return in under two seconds, and large, nightly batch-processing jobs where total runtime is the main concern.

Describe a policy your optimizer might use to decide when to use a greedy algorithm, a left-deep DP algorithm, or a bushy DP algorithm. What factors would your policy consider beyond just the number of tables in the join?

## Key Terms

### Which trees are legal?

**Join graph.** A vertex for each relation reference, with an edge for each binary join condition. Two aliases of the same base table occupy distinct vertices.

**Connected subset.** A set of vertices linked by paths that stay inside the set. Two connected children also need a crossing edge if their join must avoid a Cartesian product.

**Left-deep tree.** A plan in which the right child of every join is a base relation. A growing left input makes the [extension step](#ch28-queryoptimizer-chooseselingerlef-5565-5636) particularly simple.

**Bushy tree.** A join tree that can combine two composite inputs. The [bushy search](#ch28-queryoptimizer-choosebushyjoinor-5853-5912) considers partitions of a set of relations rather than just the last relation added.

### Which trees are worth keeping?

**Dynamic programming.** Solving smaller subproblems once and using their answers in larger ones. A [state](#ch28-selingerdpstate-4066-4073) must retain everything that could affect later choices.

**Subset mask.** An integer whose set bits identify the relations already joined. It names a set, not the order in which the relations arrived.

**Greedy search.** Choosing the most attractive immediate extension without keeping all alternatives. An early decision can rule out a cheap combination later.

## Exercises

### Four tables in a line

The only join edges are A-B, B-C, and C-D. No Cartesian products are allowed. Each intermediate must be connected. Count left-deep orders as different sequences, so AB and BA count separately.

1. List the legal orders beginning with B. How many legal orders are there overall?
2. Now list legal splits at the root of a bushy tree, counting a split and its mirror just once. Which split cannot be the root of a left-deep tree in either orientation?

### A cheap pair at each end

For the same four-table chain A-B-C-D, suppose AB produces 4 rows, BC 90, CD 5, ABC 80, BCD 70, and ABCD 10. Charge one unit per output row of every join, including the root. Ignore leaf costs and forbid Cartesian products.

1. Find the cheapest left-deep plan and its cost. Show the best cost for each three-table subset you used.
2. Find the cheapest bushy plan. Point to the intermediate result whose absence accounts for most of the saving.

### A bit for each appearance

A query joins employees E to their managers M and to departments D. E and M are two references to the same table. Assign bit values 1, 2, and 4 to E, M, and D respectively.

1. Give the masks for EM and MD and their union. Why can't the optimizer combine these two subplans as disjoint children of the full join?
2. Show how assigning bits by table name instead of by reference could cause a valid partial plan to look complete.

## Recommended Papers

### The order worth remembering

[Access Path Selection in a Relational Database Management System](https://doi.org/10.1145/582095.582099)

Patricia G. Selinger et al. *SIGMOD*, 1979.

Find the exception to keeping only the cheapest plan for a subset. Give a later operator that could make the exception worthwhile.

### Counting useful splits

[Analysis of Two Existing and One New Dynamic Programming Algorithm for the Generation of Optimal Bushy Join Trees without Cross Products](https://www.vldb.org/conf/2006/p930-moerkotte.pdf)

Guido Moerkotte and Thomas Neumann. *VLDB*, 2006.

Apply the paper's connected-subgraph approach to the four-table chain. Which candidate partitions would a generate-and-test method have to throw away?
