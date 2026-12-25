# Chapter 30: Cascades Optimizer

Cascades keeps equivalent plans together and asks what it would cost each group to deliver a particular result, in a particular order if necessary.

## Beyond Fixed Recipes: The Need for a Modern Optimizer

The cheapest way to read `customer` has left the rows in no particular order. That suited our index probes. A merge join on customer ID would have a rather different opinion of the same scan.

For the merge we can pay to sort the customers, or pay a little more to read them in ID order in the first place. If we save just the cheapest way to read the table, the second choice disappears before we even get around to pricing the join.

System R's optimizer made room for these *interesting orders* in its dynamic programming tables. To see where we'd need to make room in BuzzDB, look at what survives a round of `chooseBushyJoinOrder`.

#### `QueryOptimizer::chooseBushyJoinOrder` in `99-buzzdb.cpp:5792-5888` <a id="ch30-queryoptimizer-choosebushyjoinor-5792-5888"></a>

In v99, `chooseBushyJoinOrder` works from smaller subsets to larger ones. Each split competes for the same entry in `best`.

```cpp {5828-5830,5837,5881-5883}
5792	    BushyJoinOrderResult chooseBushyJoinOrder(
5793	            const QueryComponents& components,
5794	            const std::map<TableId, TableStats>& stats,
5795	            const IndexManager* index_manager = nullptr) {
    ...
5826	        size_t candidates_considered = 0;
5827	        size_t cross_products_pruned = 0;
5828	        for (size_t level = 2; level <= components.table_refs.size(); level++) {
5829	            for (std::uint64_t mask = 1; mask <= full_mask; mask++) {
5830	                if (__builtin_popcountll(mask) != static_cast<int>(level)) {
5831	                    continue;
5832	                }
5833	
5834	                for (std::uint64_t left_mask = (mask - 1ULL) & mask;
5835	                     left_mask != 0;
5836	                     left_mask = (left_mask - 1ULL) & mask) {
5837	                    std::uint64_t right_mask = mask ^ left_mask;
5838	                    if (right_mask == 0 || left_mask > right_mask ||
5839	                        !best[left_mask] || !best[right_mask]) {
5840	                        continue;
5841	                    }
5842	
5843	                    auto edge = joinEdgeBetweenPlans(
5844	                        *best[left_mask]->plan_root,
5845	                        *best[right_mask]->plan_root,
5846	                        edges
5847	                    );
    ...
5881	                    if (!best[mask] ||
5882	                        betterBushyState(candidate, *best[mask])) {
5883	                        best[mask] = std::move(candidate);
5884	                    }
5885	                    candidates_considered++;
5886	                }
5887	            }
5888	        }
```

This methodical, bottom-up construction is a powerful and intuitive algorithm. As we saw in the previous chapter, BuzzDB's own `QueryOptimizer` implements this very strategy. It's a robust workhorse that has powered countless database systems. But as database systems have evolved, the rigidity of this fixed recipe has begun to show its age. The very structure that makes the algorithm easy to understand also makes it difficult to extend and adapt to new challenges.

### The Rigidity of a Fixed Search Strategy

The System R-style optimizer is fundamentally a procedural algorithm. It follows a predetermined sequence of steps: first, enumerate join orderings; second, select physical operators for that chosen logical structure. This fixed pipeline is efficient for a known set of operators and transformations, but it creates significant friction when we want to teach the optimizer new tricks.

Imagine we want to introduce a new physical join operator, say a "sort-merge-broadcast" join designed for a distributed environment. In a classic bottom-up optimizer like the one in BuzzDB, this isn't a simple addition. We would need to modify the core dynamic programming loop itself, adding new logic to consider this operator at the appropriate stage. The search logic and the set of available physical operations are tightly coupled. Adding a new logical transformation, such as one that rewrites a subquery into a join, is even more disruptive. These transformations don't fit neatly into the bottom-up join enumeration. Consequently, they are often relegated to a separate, heuristic-based preprocessing step that runs *before* the main cost-based optimization begins. The optimizer can't reason about the cost trade-offs of applying the transformation; it either applies it or it doesn't.

This separation of logical transformation from physical plan selection is a critical limitation. The best logical arrangement of operators can depend on the physical properties of the data and the specific algorithms available. For example, pushing a predicate down through a join is usually a good idea, but if it disables a particularly efficient index-based join, it might be a net loss. A fixed-pipeline optimizer struggles to explore these interdependencies.

Furthermore, the search strategy itself often imposes artificial constraints on the shape of the final plan. Many System R-style optimizers, for simplicity and to control the combinatorial explosion of possibilities, restrict their search to "left-deep" join trees. In a left-deep tree, the right-hand input to every join is always a base table, never the result of another join. While BuzzDB's `chooseBushyJoinOrder` is more sophisticated and can explore "bushy" trees—where either input to a join can be the result of another join—the distinction highlights how the search algorithm's design choices can prune the search space before cost is even considered.

Consider a four-table join between `A`, `B`, `C`, and `D`. A left-deep plan has a characteristic shape, while a bushy plan is more balanced.

```text
      Left-Deep Tree                  Bushy Tree

         JOIN                        JOIN
        /    \                      /    \
      JOIN      D                 JOIN    JOIN
     /    \                      /  \    /  \
   JOIN      C                   A    B  C    D
  /    \
 A      B
```

A left-deep tree can be efficient if the joins progressively reduce the number of intermediate rows. However, a bushy tree might allow for parallel execution of its sub-branches (e.g., `A JOIN B` can be computed at the same time as `C JOIN D`), which can be a huge performance win in modern multi-core systems. By restricting the search to only one of these shapes, an optimizer might miss the best possible plan entirely, not because it costed it out and found it too expensive, but because its internal logic was never designed to consider it.

The core issue is that the search strategy—the "how"—is inextricably woven into the fabric of the optimizer. To change what the optimizer can do, you have to perform open-heart surgery on its central algorithm. This makes innovation slow and costly.

### The Promise of a Declarative, Rule-Based Framework

What if we could separate the "what" from the "how"? What if, instead of a single monolithic procedure, we could provide the optimizer with a catalog of possible transformations—a set of rules—and a generic search engine to apply them? This is the central idea behind modern, extensible optimizers like Cascades, the framework we will build in this chapter.

In a rule-based system, we express every possible query transformation as an independent rule. For example:

*   **Join Commutativity:** `A JOIN B` is equivalent to `B JOIN A`.
*   **Join Associativity:** `(A JOIN B) JOIN C` is equivalent to `A JOIN (B JOIN C)`.
*   **Predicate Pushdown:** `SELECT(A JOIN B) WHERE A.x = 5` is equivalent to `(SELECT(A) WHERE A.x = 5) JOIN B`.
*   **Implementation Rule:** A logical `JOIN` operator can be implemented by a physical `HashJoin` operator.
*   **Implementation Rule:** A logical `JOIN` operator can be implemented by a physical `NestedLoopJoin` operator.

The optimizer's job is no longer to execute a fixed multi-stage algorithm. Instead, it becomes a search engine that starts with the initial query and intelligently applies these rules to explore the vast space of logically equivalent plans and their physical implementations. The search engine's goal is to find the sequence of rule applications that results in the lowest-cost physical plan.

This declarative approach fundamentally changes the nature of the optimizer. The search algorithm is now generic; it knows nothing about joins or predicates, only how to manage a search space and apply rules. The database-specific knowledge is encapsulated entirely within the rules themselves.

This decoupling is incredibly powerful. To add our new "sort-merge-broadcast" join, we don't touch the search engine. We simply add a new implementation rule to the catalog: `LogicalJoin -> SortMergeBroadcastJoin`. The engine will automatically discover and cost plans that use this new operator. To experiment with a new logical rewrite, we add a new equivalence rule. The optimizer becomes an extensible framework, not a rigid procedure.

The following table summarizes the philosophical shift from the classic System R model to the Cascades framework.

| Dimension           | System R-Style (e.g., BuzzDB's previous optimizer) | Cascades-Style (Rule-Based)                                  |
| ------------------- | -------------------------------------------------- | ------------------------------------------------------------ |
| **Search Strategy** | Procedural, bottom-up dynamic programming.         | Goal-directed search driven by applying transformation rules. |
| **Extensibility**   | Low. Adding new operators requires changing core logic. | High. New operators or rewrites are added as new, isolated rules. |
| **Key Data Structure** | A DP table mapping sets of relations to the best plan. | A compact graph (the MEMO structure) storing all equivalent plans. |
| **Coupling**        | Logical and physical planning are often separate phases. | Logical and physical transformations are unified in one search. |
| **Search Space**    | Often constrained by the algorithm (e.g., to left-deep trees). | Can explore a much larger and more diverse space of plans. |

This shift is not without its own complexities. The search space is now potentially much larger, and controlling this combinatorial explosion requires sophisticated techniques for memoization and cost-based pruning, which we will explore in detail. However, the payoff is a query optimizer that is more powerful, more adaptable, and better equipped to handle the demands of modern data systems.

By moving from a fixed recipe to a flexible framework, we empower the optimizer to discover creative and highly efficient execution strategies that a more rigid system would never even consider. The rest of this chapter will be dedicated to building this framework from the ground up.

---

#### Check Your Understanding

1.  **Extensibility:** Suppose you invent a new physical operator, the "Magic Join," which is extremely fast but only works if one of its inputs is pre-sorted and the other has a specific type of index. How would the process of adding this operator to a System R-style optimizer differ from adding it to a rule-based optimizer like Cascades? Which approach seems more modular?
2.  **Search Space:** The ASCII figure showed a left-deep and a bushy join tree. Can you draw a third valid join tree for the four-table join `A JOIN B JOIN C JOIN D` that is neither fully left-deep nor fully bushy? (This is often called a "right-deep" or "zig-zag" tree.) Why is it important for an optimizer to be able to consider all of these shapes?
3.  **Phases vs. Rules:** A classic optimizer might have a distinct phase where it applies heuristic rules (e.g., "always push predicates down") before starting the cost-based join ordering. In the Cascades model, this heuristic becomes just another transformation rule. What is the advantage of allowing the search engine to decide whether to apply the "predicate pushdown" rule based on cost, rather than applying it universally beforehand?

## The MEMO: A Compact Forest of Plans

A query optimizer's fundamental task is to explore a vast space of possible execution plans to find one with the lowest estimated cost. As we saw with the simple addition of join commutativity, even a three-table join can be executed in multiple ways. When we consider more tables and a richer set of equivalences—like reordering filters, pushing predicates down the plan tree, or choosing different physical algorithms for each operation—the number of valid plans explodes. An optimizer that tried to generate and store every single one of these plans as a separate tree in memory would quickly exhaust all available resources.

Consider the problem of join ordering alone. For a query that joins *N* tables, how many different ways can we arrange the join operations? If we restrict ourselves to "left-deep" trees, where the right-hand side of every join is a base table, there are *N*! (N factorial) permutations. For a 10-table join, that's 3,628,800 possible orderings. If we allow "bushy" trees, where the inputs to a join can themselves be the results of other joins, the number grows even more dramatically. The number of distinct binary tree structures for joining *N* tables is given by the (N-1)th Catalan number, a sequence that appears frequently in combinatorial problems.

The Nth Catalan number is given by the formula:

Source excerpts:

#### `Memo, MemoGroup, MemoExpression` in `100-buzzdb.cpp:4416-4454` <a id="ch30-memo-memogroup-memoexpression-4416-4454"></a>

The initial introduction of the core MEMO data structures. This shows how logical plans are represented as a graph of groups and expressions, forming the foundation of the Cascades architecture.

```cpp {4419,4426,4447}
4416	struct MemoExpression {
4417	    ExpressionId id = 0;
4418	    MemoOpKind op = MemoOpKind::LogicalScan;
4419	    std::vector<GroupId> inputs;
4420	    std::string label;
4421	};
4422	
4423	struct MemoGroup {
4424	    GroupId id = INVALID_GROUP_ID;
4425	    std::set<TableRefId> table_refs;
4426	    std::vector<MemoExpression> expressions;
4427	};
4428	
4429	class Memo {
4430	private:
4431	    std::vector<MemoGroup> groups;
4432	    ExpressionId next_expression_id = 1;
4433	    GroupId final_group_id = INVALID_GROUP_ID;
4434	
4435	public:
4436	    GroupId addGroup(std::set<TableRefId> table_refs,
4437	                     MemoOpKind op,
4438	                     std::vector<GroupId> inputs,
4439	                     std::string label) {
4440	        GroupId group_id = static_cast<GroupId>(groups.size() + 1);
4441	        MemoExpression expression{
4442	            next_expression_id++,
4443	            op,
4444	            std::move(inputs),
4445	            std::move(label)
4446	        };
4447	        groups.push_back({
4448	            group_id,
4449	            std::move(table_refs),
4450	            {std::move(expression)}
4451	        });
4452	        return group_id;
4453	    }
4454	
```

#### `QueryOptimizer::buildInitialMemo` in `100-buzzdb.cpp:5900-5972` <a id="ch30-queryoptimizer-buildinitialmemo-5900-5972"></a>

The function that translates a parsed query into the initial MEMO structure. This demonstrates the first step of optimization: creating a canonical logical representation of the query.

```cpp {5906,5915,5942,5964-5966}
5900	    Memo buildInitialMemo(const QueryComponents& components) {
5901	        Memo memo;
5902	        std::map<TableRefId, GroupId> table_groups;
5903	
5904	        for (const auto& table_ref : components.table_refs) {
5905	            std::set<TableRefId> table_refs{table_ref.id};
5906	            GroupId scan_group = memo.addGroup(
5907	                table_refs,
5908	                MemoOpKind::LogicalScan,
5909	                {},
5910	                table_ref.alias + " : " + table_ref.table_name
5911	            );
5912	
5913	            auto filters = tableFilterLabels(components, table_ref.id);
5914	            if (!filters.empty()) {
5915	                table_groups[table_ref.id] = memo.addGroup(
5916	                    table_refs,
5917	                    MemoOpKind::LogicalSelect,
5918	                    {scan_group},
5919	                    joinLabels(filters, " AND ")
5920	                );
5921	            } else {
5922	                table_groups[table_ref.id] = scan_group;
5923	            }
5924	        }
    ...
5941	            output_table_refs.insert(join.input_table_ref_id);
5942	            current_group = memo.addGroup(
5943	                output_table_refs,
5944	                MemoOpKind::LogicalEquiJoin,
5945	                {current_group, input_group->second},
5946	                joinClauseLabel(components, join)
5947	            );
5948	            joined_table_refs = std::move(output_table_refs);
5949	        }
    ...
5964	        current_group = memo.addGroup(
5965	            joined_table_refs,
5966	            MemoOpKind::LogicalProject,
5967	            {current_group},
5968	            projectionLabel(components)
5969	        );
5970	        memo.setFinalGroupId(current_group);
5971	        return memo;
5972	    }
```

#### `runImdbLogicalMemo` in `100-buzzdb.cpp:7488-7500` <a id="ch30-runimdblogicalmemo-7488-7500"></a>

The driver code that builds and prints the initial MEMO. This provides a concrete example of the data structure's contents for a real query, showing how groups represent logical equivalences.

```cpp {7492-7494}
7488	void runImdbLogicalMemo() {
7489	    BuzzDB db;
7490	    ensureImdbDatasetLoaded(db);
7491	
7492	    auto components = db.parseSelectStatement(imdb_join_query);
7493	    auto memo = db.buildInitialMemo(components);
7494	    db.printMemo(components, memo);
7495	
7496	    std::cout << "\nTakeaway: the memo is a compact logical expression graph."
7497	              << " This version records one written-order expression per"
7498	              << " group. It stops before Volcano-style rule expansion,"
7499	              << " physical implementations, and winner selection.\n";
7500	}
```

C<sub>n</sub> = (1 / (n + 1)) * (<sup>2n</sup>C<sub>n</sub>) = (2n)! / ((n + 1)! * n!)

Let's see how quickly this grows for the number of join tree shapes:

| Tables (N) | Joins (N-1) | Catalan Number C<sub>N-1</sub> | Bushy Join Orderings |
| :--------- | :---------- | :----------------------------- | :------------------- |
| 3          | 2           | C<sub>2</sub> = 2              | 12                   |
| 4          | 3           | C<sub>3</sub> = 5              | 120                  |
| 5          | 4           | C<sub>4</sub> = 14             | 1,680                |
| 10         | 9           | C<sub>9</sub> = 4,862          | > 2.4 billion        |
| 15         | 14          | C<sub>14</sub> = 9,694,845     | > 1.2 x 10<sup>15</sup> |

The final column, which accounts for assigning specific tables to the leaves of these trees, shows the true scale of the problem. A brute-force enumeration is not just inefficient; it's computationally impossible for anything beyond a trivial query. This combinatorial explosion is the central challenge that modern query optimizers must overcome. They need a data structure that can represent this immense search space compactly, avoiding redundant work and sharing common sub-structures. This is the role of the **MEMO**.

### Memoization: Dynamic Programming Revisited

The term "memoization" was coined in 1968 by Donald Michie to describe a simple but powerful optimization technique: caching the results of expensive function calls and returning the cached result when the same inputs occur again. It's a way to trade space for time. If you've ever written a function to compute Fibonacci numbers, you've likely encountered the classic example. A naive recursive implementation, `fib(n) = fib(n-1) + fib(n-2)`, recomputes the same values over and over. By storing the result for each `n` in a map or array after computing it once, we can transform an exponential-time algorithm into a linear-time one.

This is a form of dynamic programming. We solve a complex problem by breaking it down into simpler, overlapping subproblems. We solve each subproblem just once, store its solution, and build upon these stored solutions to solve progressively larger problems. In query optimization, a subproblem is "what is the best way to execute this part of the query?" For example, in a query joining tables A, B, C, and D, finding the best plan for `(A ⋈ B)` is a subproblem. When we later evaluate a larger plan like `(A ⋈ B) ⋈ (C ⋈ D)`, we don't need to re-optimize the `(A ⋈ B)` part; we can simply look up its optimal plan and cost.

The MEMO data structure is the query optimizer's cache. It's a highly specialized graph designed to store the results of optimizing subproblems. However, it's more sophisticated than a simple key-value store. Instead of just storing the single best plan for a subproblem, the MEMO stores *all* logically equivalent plans that the optimizer has discovered so far. This is crucial because a sub-plan that is locally more expensive might enable a much cheaper operation later on (for example, by producing data in a specific sorted order). By keeping multiple options open for as long as possible, the optimizer gives itself the best chance of finding a globally optimal plan. The MEMO achieves this by cleverly sharing common sub-expressions, representing a vast "forest" of plan trees in a compact, non-redundant graph structure.

### Anatomy of the MEMO: Groups and Expressions

The power of the MEMO lies in its two fundamental building blocks: **groups** and **expressions**. In BuzzDB, these concepts are captured by the `MemoGroup` and `MemoExpression` structs, which are orchestrated by the [`Memo` (lines 4416-4431)](#ch30-memo-memogroup-memoexpression-4416-4454) class. Let's examine their definitions to understand how they work together.

A `MemoExpression` represents a single operation in a query plan, like a join, a scan, or a projection. It's analogous to a single node in a traditional plan tree. It has an operator type (`op`) and a list of inputs. The critical design choice is that its `inputs` are not pointers to other expressions, but a `std::vector<GroupId>`. An expression's children are entire groups.

A `MemoGroup` represents a set of logically equivalent expressions. Every expression within a single group produces the exact same data, just potentially in a different way. For example, a group might contain expressions for `(A ⋈ B)` and `(B ⋈ A)`. Both produce the same set of joined tuples. The group serves as a canonical representation for a specific logical sub-result. The `table_refs` set within the group tracks the set of base tables that contribute to this result, which is useful for indexing and quickly finding relevant subproblems.

This separation of expressions and groups is what enables the compact representation. Any plan that needs the result of joining tables A and B doesn't point to a specific plan tree for that join; it points to the *group* that represents the logical result of `A ⋈ B`. That group may contain many different ways to perform the join (hash join, merge join, different orderings), but from the outside, it's just a single entity. This massive sharing of sub-plans is how the MEMO avoids the combinatorial explosion.

This graph-based, declarative structure is a significant departure from the procedural dynamic programming approach used in earlier optimizers, including the one from the previous chapter in BuzzDB. That older style, often called System R-style optimization, typically builds a table (or a map) of optimal plans. The keys to this table are sets of tables, and the values are the best plans found so far for joining those tables. The process is rigidly bottom-up:
1.  Find the best access paths for all single tables (size 1).
2.  Find the best plans for joining all pairs of tables (size 2), using the results from step 1.
3.  Find the best plans for all sets of three tables (size 3), using the results from steps 1 and 2.
4.  Continue until a plan for the full set of tables is found.

While effective, this approach has a key limitation: it usually discards all but the cheapest sub-plan at each stage. By storing only the "winner" for each subproblem, it can suffer from a lack of foresight, pruning a plan that, while locally more expensive, might have properties (like an interesting physical sort order) that would make subsequent operations dramatically cheaper.

The MEMO structure, in contrast, is not built in a strict bottom-up fashion. It is a declarative canvas. An initial plan is inserted, and then a rule engine applies transformations that add new, equivalent expressions to existing groups. It naturally stores *all* discovered plans, deferring the decision of which one is "best" until the very end. This allows for a more flexible and powerful optimization process, which is the hallmark of the Cascades framework.

### Building the Initial MEMO

The optimization process begins by translating the parsed SQL query into an initial MEMO structure. This first version of the MEMO is not optimized; it is a direct, canonical representation of the query as written by the user. It serves as the seed from which the optimizer will generate a multitude of alternative plans. In BuzzDB, this translation is handled by the `QueryOptimizer::buildInitialMemo` function.

Let's trace its logic to see how a query is deconstructed into the group-and-expression graph.

```cpp
Memo buildInitialMemo(const QueryComponents& components) {
    Memo memo;
    std::map<TableRefId, GroupId> table_groups;

    // 1. Create groups for each base table (scans and local filters)
    for (const auto& table_ref : components.table_refs) {
        // ... create LogicalScan in a new group ...
        // ... if filters exist, create LogicalSelect in another new group ...
        table_groups[table_ref.id] = /* final group id for this table */;
    }

    // 2. Chain the joins in the order they were written
    GroupId current_group = /* group for the first table in the FROM clause */;
    for (const auto& join : components.joins) {
        // ... find the group for the table being joined ...
        current_group = memo.addGroup(
            /* new set of table refs */,
            MemoOpKind::LogicalEquiJoin,
            {current_group, /* input table's group */},
            /* join condition label */
        );
    }

    // 3. Add final operators (e.g., remaining WHERE clauses, projection)
    // ... add LogicalSelect if needed ...
    current_group = memo.addGroup(
        /* same table refs */,
        MemoOpKind::LogicalProject,
        {current_group},
        /* projection list label */
    );
    memo.setFinalGroupId(current_group);
    return memo;
}
```

The process unfolds in three main phases:

1.  **Base Table Groups (Lines 5904-5924):** The function first iterates over every table in the `FROM` clause. For each table, it creates a `LogicalScan` expression inside a new group. This represents the act of reading the raw data from the table. If the `WHERE` clause contains predicates that apply to this single table (e.g., `movies.year > 1990`), it creates a `LogicalSelect` expression whose input is the scan group. This new select expression is placed in yet another new group. A map, `table_groups`, keeps track of the final group ID for each fully-filtered base table.

2.  **Left-Deep Join Chain (Lines 5926-5949):** Next, the function constructs the joins. It starts with the group for the first table specified in the `FROM` clause and then iterates through the `JOIN` clauses in the exact order they appear in the SQL statement. For each join, it creates a `LogicalEquiJoin` expression. The inputs to this join are the `current_group` (which holds the result of all previous joins) and the group of the new table being joined. This new join expression is placed in a new group, and `current_group` is updated to this new group's ID. This effectively builds a single, left-deep join tree that mirrors the query's syntax.

3.  **Final Operators (Lines 5951-5970):** Finally, any remaining query-wide operations are added on top of the join tree. This typically includes a `LogicalSelect` for any `WHERE` clause predicates that involve multiple tables and couldn't be pushed down. The very last operator added is always a `LogicalProject`, which corresponds to the `SELECT` list and determines the final output columns of the query. The group containing this final projection is marked as the MEMO's `final_group_id`.

Let's visualize the result for a simple three-table join query: `SELECT ... FROM A JOIN B ON ... JOIN C ON ...`. The `buildInitialMemo` function would produce the following structure:

```
    Final Group (6)
    +---------------------------------+
    | LogicalProject(inputs: {5})     |
    +---------------------------------+
                 |
                 v
    Group 5: {A, B, C}
    +---------------------------------+
    | LogicalEquiJoin(inputs: {4, 3}) |
    +---------------------------------+
                 |        |
                 |        +---------------------> Group 3: {C}
                 |                              +-------------------+
                 |                              | LogicalScan('C')  |
                 v                              +-------------------+
    Group 4: {A, B}
    +---------------------------------+
    | LogicalEquiJoin(inputs: {1, 2}) |
    +---------------------------------+
                 |        |
                 |        +---------------------> Group 2: {B}
                 |                              +-------------------+
                 |                              | LogicalScan('B')  |
                 v                              +-------------------+
    Group 1: {A}
    +-------------------+
    | LogicalScan('A')  |
    +-------------------+
```

This diagram clearly shows the core principles. Each box is a `MemoGroup`, identified by its ID and the set of tables it depends on. Inside each group is a single `MemoExpression` representing one way to compute that group's result. The arrows show how expressions reference other groups as their inputs, forming a directed acyclic graph. Group 4, for instance, represents the logical result of joining A and B. Group 5 represents the result of taking that `(A ⋈ B)` result and joining it with C.

The `runImdbLogicalMemo` test function in BuzzDB demonstrates this perfectly. It parses a complex join query from the IMDB dataset and prints the initial MEMO. The output shows a chain of groups, each with a single expression, representing the query exactly as it was written. This initial structure is the starting point. It is correct, but almost certainly not optimal. The optimizer's real work, which we will explore next, is to populate this MEMO with new expressions and new groups by applying transformation rules, fleshing out the search space of equivalent plans.

#### Check Your Understanding

1.  **Combinatorics:** For a query with 6 tables, how many different bushy join tree *shapes* are possible? (You will need the Catalan number formula.) If we also account for assigning the 6 specific tables to the leaves of these trees, will the number of plans be larger or smaller?
2.  **MEMO Structure:** In the ASCII figure above, suppose the optimizer applies the join commutativity rule to the join in Group 4. It discovers that joining B with A is also a valid plan. How would the MEMO structure be modified to represent this new alternative? Would a new group be created?
3.  **Implementation:** In the `MemoExpression` struct, why is the `inputs` member a `std::vector<GroupId>` instead of a `std::vector<MemoExpression*>`? What key feature of the MEMO does this design choice enable?

## Volcano-Style Optimization: Expanding the Search Space

The MEMO structure provides a compact and efficient way to store a multitude of logically equivalent query plans. However, at the start of optimization, it contains only a single, canonical representation of the query. This initial plan, derived directly from the parsed SQL, is just one of many possible ways to compute the result. To find a truly optimal plan, the optimizer must systematically explore the vast universe of alternatives. How does it discover these alternatives? How does it navigate the trade-offs between different join orders, or decide whether a hash join is better than a nested-loop join for a specific subproblem?

The answer lies in a rule-based engine. In a Volcano-style optimizer, this process is typically divided into two distinct phases. First, a set of rules is applied exhaustively to expand the search space, populating the MEMO with every plausible alternative the optimizer knows about. This is a phase of pure exploration, where the goal is to generate possibilities without yet making judgments about their quality. Second, once the search space is fully mapped out, a separate costing and pruning phase begins. This phase works backward from the desired final result, calculating the estimated cost of each alternative and selecting the cheapest option at every step.

This separation of concerns—exploration first, optimization second—is a hallmark of the Volcano approach. The expansion phase itself relies on two fundamentally different kinds of rules. **Transformation rules** operate on logical operators, rearranging the structure of the query tree to create new, logically equivalent plans. Think of these as algebraic rewrites, like `(A ⋈ B) ⋈ C` becoming `A ⋈ (B ⋈ C)`. **Implementation rules**, on the other hand, translate a logical operator into one or more physical operators that can actually be executed. They don't change the logical structure, but instead provide the concrete algorithms for realizing it, such as translating a `LogicalJoin` into a `HashJoin` or a `NestedLoopJoin`. Together, these two types of rules empower the optimizer to first imagine all the ways a query *could* be structured, and then to consider all the ways each of those structures *could* be executed.

Source excerpts:

#### `QueryOptimizer::applyMemoRules` in `101-buzzdb.cpp:6234-6292` <a id="ch30-queryoptimizer-applymemorules-6234-6292"></a>

The Volcano-style rule application engine. This function systematically expands the MEMO by adding logical join alternatives (transformation rules) and physical operator choices (implementation rules), demonstrating the second phase of optimization.

```cpp {6234,6266,6273,6286}
6234	                    } else if (memo.addExpressionToGroup(
6235	                                   output_group->second,
6236	                                   MemoOpKind::LogicalEquiJoin,
6237	                                   {left_group->second, right_group->second},
6238	                                   label)) {
6239	                        stats.logical_join_alternatives++;
6240	                    }
    ...
6246	        for (GroupId group_id = 1; group_id <= group_count; group_id++) {
6247	            auto expressions = memo.groupFor(group_id).expressions;
6248	            for (const auto& expression : expressions) {
    ...
6260	                if (expression.op != MemoOpKind::LogicalEquiJoin) {
6261	                    continue;
6262	                }
6263	
6264	                if (memo.addExpressionToGroup(
6265	                        group_id,
6266	                        MemoOpKind::NestedLoopJoin,
6267	                        expression.inputs,
6268	                        expression.label)) {
6269	                    stats.join_implementations++;
6270	                }
6271	                if (memo.addExpressionToGroup(
6272	                        group_id,
6273	                        MemoOpKind::HashJoin,
6274	                        expression.inputs,
6275	                        expression.label)) {
6276	                    stats.join_implementations++;
6277	                }
6278	                if (memoInputsCanUseIndex(
6279	                        components,
6280	                        memo,
6281	                        expression,
6282	                        edges,
6283	                        index_manager) &&
6284	                    memo.addExpressionToGroup(
6285	                        group_id,
6286	                        MemoOpKind::IndexNestedLoopJoin,
6287	                        expression.inputs,
6288	                        expression.label)) {
6289	                    stats.join_implementations++;
6290	                }
6291	            }
6292	        }
```

#### `QueryOptimizer::chooseMemoGroupPlan` in `101-buzzdb.cpp:6299-6426` <a id="ch30-queryoptimizer-choosememogrouppl-6299-6426"></a>

The bottom-up costing and plan selection phase of the Volcano-style optimizer. This shows how, after rule expansion, the optimizer finds the cheapest physical plan for each group recursively.

```cpp {6308-6310,6415-6417,6423}
6299	    std::optional<MemoPlanChoice> chooseMemoGroupPlan(
6300	            const Memo& memo,
6301	            GroupId group_id,
6302	            const QueryComponents& components,
6303	            const std::map<TableRefId, RelationStats>& base_relations,
6304	            const std::vector<JoinClause>& edges,
6305	            const IndexManager* index_manager,
6306	            std::map<GroupId, MemoPlanChoice>& winners,
6307	            MemoRuleStats& stats) {
6308	        auto existing = winners.find(group_id);
6309	        if (existing != winners.end()) {
6310	            return existing->second;
6311	        }
6312	
6313	        std::optional<MemoPlanChoice> best;
6314	        const auto& group = memo.groupFor(group_id);
6315	        for (const auto& expression : group.expressions) {
6316	            std::optional<MemoPlanChoice> candidate;
    ...
6400	
6401	                auto plan = makePhysicalJoinNode(
6402	                    left->plan_root,
6403	                    right->plan_root,
6404	                    *edge,
6405	                    *step
6406	                );
6407	                candidate = MemoPlanChoice{
6408	                    plan,
6409	                    plan->relation,
6410	                    plan->table_refs,
6411	                    plan->cost
6412	                };
6413	            }
6414	
6415	            if (candidate &&
6416	                (!best || betterMemoPlanChoice(*candidate, *best))) {
6417	                best = std::move(candidate);
6418	            }
6419	        }
6420	
6421	        if (best) {
6422	            stats.winner_candidates++;
6423	            winners[group_id] = *best;
6424	        }
6425	        return best;
6426	    }
```

### Transformation vs. Implementation Rules

At the heart of any rule-based optimizer is the concept of an equivalence. A transformation rule is a formal declaration of such an equivalence, stating that one logical expression can be replaced by another without changing the query's result. The most common and impactful transformation rules in a relational database involve joins.

For example, the associative property of joins allows the optimizer to re-group the order of operations in a multi-table join:

`(R ⋈ S) ⋈ T  ≡  R ⋈ (S ⋈ T)`

This rule is powerful because the performance of these two join orders can differ by orders of magnitude. If the result of `(R ⋈ S)` is very large but the result of `(S ⋈ T)` is very small, the right-hand plan is likely to be far more efficient. By applying this transformation, the optimizer adds a new logical possibility to the MEMO, expanding the search space. Similarly, the commutative property of inner joins, `R ⋈ S ≡ S ⋈ R`, provides another axis for exploration, allowing the system to consider which table should be the "outer" or "build" side and which should be the "inner" or "probe" side in a physical join algorithm.

In contrast, implementation rules do not propose a new logical structure. Instead, they bridge the gap between the abstract, declarative world of logical operators and the concrete, procedural world of the execution engine. A `LogicalJoin` operator is a placeholder; it represents the *idea* of joining two relations. An implementation rule provides the *how*. For a single `LogicalJoin` expression, the optimizer might apply several implementation rules:

-   `LogicalJoin(A, B)` → `HashJoin(A, B)`
-   `LogicalJoin(A, B)` → `NestedLoopJoin(A, B)`
-   `LogicalJoin(A, B)` → `IndexNestedLoopJoin(A, B)` (if a suitable index exists)

Each of these physical operators represents a different algorithm with its own performance characteristics, data access patterns, and memory requirements. The following table summarizes this crucial distinction:

| Rule Type | Input | Output | Purpose | Example in MEMO |
| :--- | :--- | :--- | :--- | :--- |
| **Transformation** | Logical Expression | Logical Expression | Explore alternative query structures | Adding `LogicalJoin(A, LogicalJoin(B, C))` to a group that already contains `LogicalJoin(LogicalJoin(A, B), C)`. |
| **Implementation** | Logical Expression | Physical Expression | Provide concrete execution algorithms | Adding `HashJoin(G1, G2)` and `NestedLoopJoin(G1, G2)` to a group containing `LogicalJoin(G1, G2)`. |

The goal of the optimizer is to produce the cheapest *physical* plan. Transformation rules create a rich tapestry of logical pathways, while implementation rules ensure that for every one of those pathways, the optimizer has a full menu of algorithmic choices to cost and compare. This two-tiered approach allows the system to reason about high-level structural changes separately from low-level algorithmic decisions, making the complex problem of optimization more manageable.

### A Systematic Expansion: The `applyMemoRules` Engine

BuzzDB's `applyMemoRules` function is a concrete implementation of this Volcano-style expansion phase. It takes a MEMO containing an initial, unoptimized query plan and systematically applies a series of hard-coded transformation and implementation rules to fill it with alternatives. The function's logic neatly divides into two parts, mirroring the conceptual split we just discussed.

The first part of the function is dedicated to applying a powerful transformation rule: join reordering. For a query involving N tables, the optimizer must consider all valid ways to order the joins. BuzzDB uses a classic dynamic programming approach, iterating through subsets of tables of increasing size. This is managed using bitmasks, where each bit in a 64-bit integer corresponds to a table in the query. A mask with the `i`-th bit set represents a plan that has processed the `i`-th table.

The core of this logic resides in a nested loop structure:

```cpp
// 101-buzzdb.cpp:6188
for (size_t level = 2; level <= components.table_refs.size(); level++) {
    for (std::uint64_t mask = 1; mask <= full_mask; mask++) {
        if (__builtin_popcountll(mask) != static_cast<int>(level)) {
            continue;
        }

        for (std::uint64_t left_mask = (mask - 1ULL) & mask;
             left_mask != 0;
             left_mask = (left_mask - 1ULL) & mask) {
            std::uint64_t right_mask = mask ^ left_mask;
            // ...
        }
    }
}
```

The outer loop, `for (size_t level = 2; ...)` iterates from plans involving two tables up to the full N-table plan. The inner loops work together to take a set of tables represented by `mask` and split it in every possible way into two non-empty subsets, `left_mask` and `right_mask`. For each valid split, the optimizer checks if a join condition exists between the two subsets. If it does, it creates a new `LogicalEquiJoin` expression whose children are the MEMO groups corresponding to the sub-plans for `left_mask` and `right_mask`. This new expression is then added to the MEMO group for the combined `mask`.

Let's trace this process for a three-table join on tables `R`, `S`, and `T`. We can assign them bit positions 0, 1, and 2, respectively.
-   `R`: mask `001` (1)
-   `S`: mask `010` (2)
-   `T`: mask `100` (4)

The initial MEMO has three groups, one for each base table scan.

**`level = 2` (Processing pairs of tables):**
1.  The code considers `mask = 011` (tables `R` and `S`).
    -   It splits this into `left_mask = 001` (`R`) and `right_mask = 010` (`S`).
    -   Assuming a join condition `R.a = S.b` exists, it creates a new expression: `LogicalEquiJoin(Group(R), Group(S))`.
    -   This expression is added to a new MEMO group, say `Group 4`, which represents the logical result of `R ⋈ S`.
2.  The code considers `mask = 101` (tables `R` and `T`).
    -   It splits this into `left_mask = 001` (`R`) and `right_mask = 100` (`T`).
    -   Assuming `R.c = T.d` exists, it creates `LogicalEquiJoin(Group(R), Group(T))` and adds it to a new `Group 5`.
3.  The code considers `mask = 110` (tables `S` and `T`).
    -   It splits this into `left_mask = 010` (`S`) and `right_mask = 100` (`T`).
    -   Assuming `S.e = T.f` exists, it creates `LogicalEquiJoin(Group(S), Group(T))` and adds it to a new `Group 6`.

After `level = 2`, the MEMO contains groups for all valid two-table joins.

**`level = 3` (Processing all three tables):**
1.  The code considers `mask = 111` (tables `R`, `S`, and `T`). It will explore all ways to build this from a 2-table group and a 1-table group.
    -   **Split 1:** `left_mask = 011` (`R ⋈ S`) and `right_mask = 100` (`T`).
        -   This corresponds to the join tree `(R ⋈ S) ⋈ T`.
        -   The optimizer creates the expression `LogicalEquiJoin(Group 4, Group(T))`.
        -   It adds this to a new group, `Group 7`, which represents the final query result.
    -   **Split 2:** `left_mask = 101` (`R ⋈ T`) and `right_mask = 010` (`S`).
        -   This corresponds to the join tree `(R ⋈ T) ⋈ S`.
        -   The optimizer creates `LogicalEquiJoin(Group 5, Group(S))`.
        -   This expression is *also* added to `Group 7`, since it produces the same set of columns and rows.
    -   **Split 3:** `left_mask = 110` (`S ⋈ T`) and `right_mask = 001` (`R`).
        -   This corresponds to the join tree `R ⋈ (S ⋈ T)`.
        -   The optimizer creates `LogicalEquiJoin(Group(R), Group 6)`.
        -   This third logical alternative is also added to `Group 7`.

At the end of this process, `Group 7` contains three distinct logical join expressions, representing all the valid associative and commutative reorderings of the three-table join. This systematic enumeration ensures that no valid join order is missed.

After all logical transformations are complete, `applyMemoRules` moves to its second phase: applying implementation rules.

```cpp
// 101-buzzdb.cpp:6245
size_t group_count = memo.groupCount();
for (GroupId group_id = 1; group_id <= group_count; group_id++) {
    auto expressions = memo.groupFor(group_id).expressions;
    for (const auto& expression : expressions) {
        if (expression.op == MemoOpKind::LogicalScan) {
            // ... add TableScan ...
        }
        if (expression.op != MemoOpKind::LogicalEquiJoin) {
            continue;
        }
        // ... add NestedLoopJoin ...
        // ... add HashJoin ...
        // ... add IndexNestedLoopJoin if applicable ...
    }
}
```

This code is much simpler. It iterates through every group and every expression that was just created. For each logical operator, it adds the corresponding physical operators to the same group. For a `LogicalScan`, it adds a `TableScan`. For every `LogicalEquiJoin` expression in our `Group 7` from the example above, it will add a `NestedLoopJoin`, a `HashJoin`, and potentially an `IndexNestedLoopJoin`.

By the time `applyMemoRules` returns, the MEMO is fully populated. It contains a compact representation of a vast search space, including all logical join orderings and, for each, all available physical algorithm choices. The stage is set for the final act: costing these alternatives to find the winner.

### Bottom-Up Costing and Winner Selection

With the MEMO fully expanded, the optimizer's task shifts from exploration to evaluation. The `chooseMemoGroupPlan` function is responsible for this critical phase. Its goal is to find the single cheapest physical execution plan for a given MEMO group. It does this using a recursive, bottom-up strategy that is memoized to avoid redundant computation.

The function signature itself reveals the approach (see [`chooseMemoGroupPlan`, lines 6299-6306](#ch30-queryoptimizer-choosememogrouppl-6299-6426)).

The function operates on a single `group_id` and uses a `winners` map to store the best plan found for any group it has already processed. This map is the key to the algorithm's efficiency. When the function is called for a group, it first checks if the winner is already in the map. If so, it returns the cached result immediately.

If the winner is not yet known, the function iterates through all the physical expressions within that group. For each candidate expression, it computes a total cost. The way it computes this cost is the essence of the bottom-up approach. Consider a `HashJoin` expression with two input groups, `left_group` and `right_group`. To find the cost of this specific `HashJoin` plan, the optimizer must first know the cost of the best way to produce its inputs. It determines this by making recursive calls:

```cpp
// 101-buzzdb.cpp:6351
auto left = chooseMemoGroupPlan(memo, expression.inputs[0], ...);
auto right = chooseMemoGroupPlan(memo, expression.inputs[1], ...);
```

This recursion continues until it reaches the leaf groups, which typically contain `TableScan` operators. A `TableScan` has no inputs, so its cost can be calculated directly from catalog statistics (e.g., number of pages in the table). This forms the base case for the recursion.

Once the recursive calls return the winning plans (and their costs) for the input groups, the function can calculate the cost of the current operator. For a join, this involves combining the costs of its children with the local cost of executing the join algorithm itself (e.g., the CPU cost of building a hash table and probing it, plus the I/O cost of writing intermediate results).

Let's trace this for a group representing `R ⋈ S`, which contains two physical alternatives: `HashJoin(Group(R), Group(S))` and `NestedLoopJoin(Group(R), Group(S))`.

1.  `chooseMemoGroupPlan` is called on `Group(R ⋈ S)`. The winner is not in the `winners` map.
2.  It first considers `HashJoin(Group(R), Group(S))`.
    -   It recursively calls `chooseMemoGroupPlan(Group(R))`. This group's winner is a `TableScan(R)`. Let's say its cost is 100. This result is stored in `winners[Group(R)]`.
    -   It recursively calls `chooseMemoGroupPlan(Group(S))`. This group's winner is a `TableScan(S)`. Let's say its cost is 500. This is stored in `winners[Group(S)]`.
    -   The cost of the `HashJoin` is calculated: `Cost(HashJoin) = Cost(winner(R)) + Cost(winner(S)) + LocalCost(Hash)`. Suppose this is `100 + 500 + 1000 = 1600`.
3.  It then considers `NestedLoopJoin(Group(R), Group(S))`.
    -   It needs the winners for `Group(R)` and `Group(S)`. It calls `chooseMemoGroupPlan` for them, but this time, the results are found instantly in the `winners` map.
    -   The cost of the `NestedLoopJoin` is calculated: `Cost(NLJ) = Cost(winner(R)) + Cardinality(R) * Cost(winner(S))`. Suppose this is `100 + 10000 * 500 = 5,000,100`.
4.  The function compares the costs of the candidates within the group: `1600` for `HashJoin` vs. `5,000,100` for `NestedLoopJoin`.
5.  The `HashJoin` plan is selected as the `best` candidate.
6.  After checking all expressions, the winning `HashJoin` plan and its cost of `1600` are stored in `winners[Group(R ⋈ S)]` and returned.

This process unwinds up the entire MEMO structure. The cost of a three-way join is determined by considering its alternatives, each of which is costed using the pre-computed winning plans for its two-way join inputs. When the initial call on the root group finally returns, it holds the single, cheapest physical plan for the entire query, constructed from the winning sub-plans at every level.

This elegant, two-phase process of expansion followed by a memoized, bottom-up search allows the optimizer to navigate an exponentially large search space with remarkable efficiency. It guarantees that, according to its cost model and available rules, the chosen plan is the best one it can find.

---

#### Check Your Understanding

1.  **Bitmask Logic:** In `applyMemoRules`, the bitmask `mask` represents a set of tables being joined. The inner loop iterates through `left_mask = (mask - 1ULL) & mask`. What is the purpose of this specific bit-twiddling expression? Why not simply iterate from `1` to `mask - 1`?
2.  **Memoization:** The `winners` map in `chooseMemoGroupPlan` is critical for performance. Imagine it was removed, and the function simply performed the recursive calls every time. For a 4-table join (`A ⋈ B ⋈ C ⋈ D`), how many times would `chooseMemoGroupPlan` be called to compute the cost of the base `TableScan(A)`?
3.  **Rule Application:** Consider a simple query `SELECT * FROM R, S WHERE R.id = S.id;`. After `applyMemoRules` completes, describe the contents of the MEMO group that represents the final join. What logical and physical expressions would it contain, assuming BuzzDB supports `HashJoin` and `NestedLoopJoin`?

## The Cascades Search: Top-Down and Goal-Oriented

The Volcano-style optimizer, with its phased approach of logical transformation followed by physical implementation, represents a major step forward in systematic query optimization. It explores a vast search space of equivalent plans, all neatly stored in the MEMO structure. However, this bottom-up expansion has a certain rigidity. It builds plans from the leaves of the query tree (the base tables) upwards, often without a clear picture of the final goal until the very end. This can lead to wasted effort. For example, if a query ends with `ORDER BY registration_date`, the optimizer might spend considerable time generating and costing plans that produce unsorted data, only to attach an expensive final sorting step to each one.

What if we could invert the process? Instead of building from the bottom up, what if we started at the top with the final goal and worked our way down? This is the central idea behind the Cascades optimization framework. The search becomes *goal-oriented*. The initial goal isn't just "compute the result of this query," but more precisely, "compute the result of this query and deliver it with a specific set of physical properties," such as being sorted on a particular column.

This top-down approach allows the optimizer to be more strategic. If it knows from the outset that a sorted result is required, it can prioritize transformations and implementations that naturally produce sorted data, such as an index scan on the sort key. It can prune entire branches of the search space that are guaranteed not to meet the required properties, or that can only meet them at a very high cost. This integration of logical exploration, physical implementation, and property enforcement into a single, unified search is what gives Cascades its power and flexibility. Instead of a series of distinct phases, optimization becomes a guided exploration, driven by a series of tasks aimed at fulfilling the top-level goal.

Source excerpts:

#### `CascadesTask` in `103-buzzdb.cpp:4936-5012` <a id="ch30-cascadestask-4936-5012"></a>

The definition of the `CascadesTask` struct and its kinds (`OptimizeGroup`, `ApplyRule`, `OptimizeInput`). This is the core abstraction for the top-down, task-driven search.

```cpp {4937-4939,4969-4973}
4936	enum class CascadesTaskKind {
4937	    OptimizeGroup,
4938	    ApplyRule,
4939	    OptimizeInput
4940	};
    ...
4968	struct CascadesTask {
4969	    CascadesTaskKind kind = CascadesTaskKind::OptimizeGroup;
4970	    GroupId group_id = INVALID_GROUP_ID;
4971	    size_t expression_index = 0;
4972	    MemoRuleKind rule_kind = MemoRuleKind::EvaluateExpression;
4973	    std::optional<ColumnRef> required_order;
4974	
4975	    static CascadesTask optimizeGroup(
4976	            GroupId group_id,
4977	            std::optional<ColumnRef> required_order = std::nullopt) {
4978	        return {
4979	            CascadesTaskKind::OptimizeGroup,
4980	            group_id,
4981	            0,
4982	            MemoRuleKind::EvaluateExpression,
4983	            required_order
4984	        };
4985	    }
    ...
4987	    static CascadesTask applyRule(
4988	            GroupId group_id,
4989	            size_t expression_index,
    ...
5001	    static CascadesTask optimizeInput(
5002	            GroupId group_id,
5003	            std::optional<ColumnRef> required_order = std::nullopt) {
    ...
5012	};
```

#### `QueryOptimizer::optimizeWithCascadesQueue` in `103-buzzdb.cpp:7520-7637` <a id="ch30-queryoptimizer-optimizewithcasca-7520-7637"></a>

The main Cascades search loop. It shows the task queue, the processing of different task types, and the overall top-down, goal-oriented control flow that distinguishes Cascades from earlier optimizers.

```cpp {7520,7534,7539-7541,7544,7567,7601,7609,7637}
7520	        std::map<WinnerKey, MemoPlanChoice> winners;
    ...
7524	        GroupId root_group_id = physicalRootGroupId(memo);
7525	        auto root_required_order = components.order_by_column;
    ...
7534	        task_queue.push_back(CascadesTask::optimizeGroup(
7535	            root_group_id,
7536	            root_required_order
7537	        ));
7538	
7539	        while (!task_queue.empty()) {
7540	            auto task = task_queue.front();
7541	            task_queue.pop_front();
7542	            rule_stats.tasks_executed++;
7543	
7544	            if (task.kind == CascadesTaskKind::OptimizeGroup) {
7545	                rule_stats.optimize_group_tasks++;
7546	                WinnerKey task_key{
7547	                    task.group_id,
7548	                    orderPropertyKey(task.required_order)
7549	                };
7550	                if (!optimized_groups.insert(task_key).second) {
7551	                    continue;
7552	                }
7553	
    ...
7567	            } else if (task.kind == CascadesTaskKind::ApplyRule) {
    ...
7601	            } else if (task.kind == CascadesTaskKind::OptimizeInput) {
    ...
7607	                if (winners.find(task_key) == winners.end() &&
7608	                    optimized_groups.find(task_key) == optimized_groups.end()) {
7609	                    task_queue.push_front(
7610	                        CascadesTask::optimizeGroup(
7611	                            task.group_id,
7612	                            task.required_order
7613	                        )
7614	                    );
7615	                }
    ...
7631	        }
7632	
7633	        WinnerKey final_key{
7634	            root_group_id,
7635	            orderPropertyKey(root_required_order)
7636	        };
7637	        auto final_choice = winners.find(final_key);
```

### From Bottom-Up to Top-Down

The fundamental shift from Volcano to Cascades is the move from a data-driven, bottom-up process to a goal-driven, top-down one. In a bottom-up system, the optimizer first enumerates all ways to access single tables. Then, it combines these to find all ways to join pairs of tables. It continues this process, generating larger and larger intermediate results until it has a complete plan. Costing and pruning happen at each stage, but the overall direction is fixed: from small components to the final product.

Cascades turns this on its head. The search begins with a single, top-level goal: find the cheapest plan for the root group of the query that satisfies the final required properties (like the sort order from an `ORDER BY` clause). To achieve this goal, the optimizer recursively creates sub-goals. For instance, to find the best plan for a `Join` operator, it first must solve the sub-goals of finding the best plans for its two inputs. This recursive decomposition continues until it reaches the leaves of the query tree—the base table scans.

This process is not strictly recursive in its implementation. Deep recursion can lead to stack overflow errors and can be difficult to manage. Instead, modern optimizers, including BuzzDB's, manage this process iteratively using an explicit task queue. The initial, top-level goal is formulated as a task and placed in the queue. The optimizer then enters a loop: pull a task, process it, and in doing so, potentially add new, more specific sub-tasks back into the queue. The search is complete when the queue is empty.

This task-driven model provides fine-grained control over the search strategy. By deciding which tasks to add and where to add them (front or back of the queue), the optimizer can dictate the shape of its search, blending depth-first and breadth-first exploration to balance finding a good plan quickly with the exhaustive search required to prove its optimality.

In BuzzDB, the search is initiated by creating a single task to optimize the query's root group, respecting any final ordering requirements (see [`optimizeWithCascadesQueue`, lines 7524-7537](#ch30-queryoptimizer-optimizewithcasca-7520-7637)).

This single `optimizeGroup` task kicks off the entire optimization process. The `root_required_order` parameter, derived directly from the SQL query's `ORDER BY` clause, is not an afterthought; it is a core part of the initial goal that will guide the search from the very beginning.

### The Optimization Task Queue

The heart of the Cascades search engine is the task queue and the tasks that populate it. A task is a small, well-defined unit of work that drives the optimization process forward. By breaking the monumental job of "optimizing a query" into thousands of these tiny tasks, the optimizer can maintain state, manage dependencies, and explore the search space in a controlled manner.

BuzzDB defines the structure of a task in the [`CascadesTask` (lines 4936-5012)](#ch30-cascadestask-4936-5012) struct, which can represent one of three fundamental actions.

Let's examine the role of each task kind:

1.  **`OptimizeGroup`**: This is the highest-level task. It represents the goal of finding the best possible plan for a specific group in the MEMO that satisfies a given physical property (like a sort order). When the optimizer processes an `OptimizeGroup` task, it doesn't produce a plan directly. Instead, its job is to look at all the logical and physical expressions currently in that group and schedule `ApplyRule` tasks for each of them. It effectively says, "My goal is to optimize this group. To do that, I must explore all the possibilities within it."

2.  **`ApplyRule`**: This is the workhorse task. It represents the action of applying a specific transformation or implementation rule to a specific expression. For example, an `ApplyRule` task might take a logical `Join` expression and apply the `ImplementHashJoin` rule to it. This action could result in a new physical `HashJoin` expression being added to the MEMO. This is how the search space of alternative plans is expanded. After a rule generates a new plan, it needs to know the cost of its inputs to determine its own cost. To ensure this, an `ApplyRule` task will schedule `OptimizeInput` tasks for its children.

3.  **`OptimizeInput`**: This task asks whether we need to start searching for a child's plan under a particular ordering requirement. If there's neither a winner nor a search already under way, it schedules an `OptimizeGroup` task.

To see how these tasks interact, consider the optimization of a simple join between tables `A` and `B`. The initial MEMO might look like this: `G3: [LogicalJoin(G1, G2)]`, `G2: [LogicalScan(B)]`, `G1: [LogicalScan(A)]`. The search proceeds as follows:

```
Initial State:
  Queue: [ OptimizeGroup(G3) ]

---
Step 1: Pop OptimizeGroup(G3)
  - This task inspects G3, finds the LogicalJoin expression.
  - It schedules rules for this expression, such as implementing it as a Hash Join or a Nested Loop Join.
  - Action: Add ApplyRule tasks for the join.

  Queue: [ ApplyRule(G3, HashJoin), ApplyRule(G3, NLJ) ]

---
Step 2: Pop ApplyRule(G3, HashJoin)
  - This task will attempt to create and cost a HashJoin(G1, G2) plan.
  - To do so, it needs the optimal plans and costs for its inputs, G1 and G2.
  - Action: Add OptimizeInput tasks for G1 and G2.

  Queue: [ OptimizeInput(G1), OptimizeInput(G2), ApplyRule(G3, NLJ) ]

---
Step 3: Pop OptimizeInput(G1)
  - This task checks if G1 has been optimized. Assume it has not.
  - The optimizer must now solve this sub-problem.
  - Action: Add an OptimizeGroup(G1) task to the *front* of the queue.

  Queue: [ OptimizeGroup(G1), OptimizeInput(G2), ApplyRule(G3, NLJ) ]

---
Step 4: Pop OptimizeGroup(G1)
  - This task inspects G1, finds the LogicalScan(A) expression.
  - It schedules implementation rules, like ImplementScan (for a table scan) or ImplementIndexScan (if an index is available).
  - Action: Add ApplyRule tasks for the scan.

  Queue: [ ApplyRule(G1, Scan), OptimizeInput(G2), ApplyRule(G3, NLJ) ]
```

This trace illustrates the top-down, goal-oriented flow. The initial goal to optimize the join (`G3`) is decomposed into a sub-goal of implementing it as a hash join, which in turn is decomposed into the sub-goal of optimizing its first input (`G1`). The use of the task queue, particularly adding sub-problems to the front, turns the recursive logic of the search into a concrete, iterative process.

### The Search Loop in Action

The conceptual flow of tasks is implemented in BuzzDB's `optimizeWithCascadesQueue` function. The core of this function is a simple [`while` (lines 7539-7601)](#ch30-queryoptimizer-optimizewithcasca-7520-7637) loop that drives the entire search. As long as there are tasks in the queue, the optimizer has more work to do.

Inside the loop, a task is removed from the front of the queue and a `if/else if` block directs it to the appropriate handler based on its `kind`.

**Handling `OptimizeGroup`**

When an `OptimizeGroup` task is processed, the first thing the optimizer does is check if this exact goal—optimizing this specific group for this specific property—has already been accomplished (see [`optimizeWithCascadesQueue`, lines 7546-7552](#ch30-queryoptimizer-optimizewithcasca-7520-7637)).

Read `optimized_groups` as a sign on the door: *work started*. The optimizer inserts the key **before** it schedules rules for the group's expressions. If another task asks about the same group and property, we needn't launch the same search twice. We haven't promised that the work is finished, or even that we've found a plan. The `winners` table answers a different question: what's the best plan we've seen so far?

**Handling `ApplyRule`**

This is where the MEMO is expanded. The handler calls functions like `fireCascadesRule` or `applyCascadesExpression`. These functions contain the logic for the transformation and implementation rules. For example, a rule might transform a `Filter` on top of a `Join` into a `Join` with the filter condition pushed down. Another rule might take a logical `Scan` and create a physical `TableScan` or `IndexScan` expression. This is the generative part of the process, where new alternative plans are created and added to the MEMO.

**Handling `OptimizeInput`**

A parent may need an input in a particular order. How do we get the search for that input moving without filling the queue with duplicate requests (see [`optimizeWithCascadesQueue`, lines 7607-7615](#ch30-queryoptimizer-optimizewithcasca-7520-7637))?

This logic is critical. It checks two conditions for the input group:
1.  `winners.find(task_key) == winners.end()`: Are we still missing a plan for this group and property?
2.  `optimized_groups.find(task_key) == optimized_groups.end()`: Has nobody started the search yet?

If both tests succeed, `push_front` puts the new `OptimizeGroup` task at the head of the queue. It gets the next turn. That isn't the same thing as running the whole child search to completion. A winner can still improve as more tasks run.

### Cost-Based Pruning

Exploring every possible plan, even with the compact MEMO structure, is computationally infeasible for all but the simplest queries. The search space is simply too vast. To make the search tractable, the optimizer must aggressively prune branches that are unlikely to lead to an optimal solution. This technique, known as branch-and-bound, is seamlessly integrated into the Cascades search loop.

The key is the [`winners` (line 7520)](#ch30-queryoptimizer-optimizewithcasca-7520-7637) map, which tracks the best plan found *so far* for each optimization goal.

A `WinnerKey` is a pair consisting of a `GroupId` and a required physical property (like a sort order). The `MemoPlanChoice` stores the best physical plan found for that goal, along with its estimated cost and resulting data properties.

Pruning happens continuously during the `ApplyRule` tasks. When a rule generates a new physical plan—say, a `HashJoin` for group `G3`—the following steps occur:

1.  **Cost Calculation**: The cost of the new `HashJoin` plan is calculated. This cost is not a fixed value; it is a function of the costs of its inputs. The cost model will request the optimal plans for the input groups (`G1` and `G2`) that satisfy any properties required by the hash join (e.g., one input might need to be unsorted). It retrieves these plans and their costs from the `winners` map.
2.  **Comparison**: The total cost of the new `HashJoin` plan is compared against the cost of the current winning plan for `G3` (if one exists).
3.  **Update or Prune**:
    *   If the new plan is cheaper than the current winner, it becomes the new winner. The `winners` map is updated with this new, better plan and its lower cost.
    *   If the new plan is more expensive than or equal to the current winner, it is immediately discarded. The optimizer does not add it to the MEMO and does not spend any more time exploring plans that would use this sub-optimal `HashJoin`. This is the "pruning" step.

This simple mechanism is incredibly powerful. Every time a plan is costed, it is measured against the current champion for its group. By keeping only the leanest, most efficient plan for each sub-problem, the optimizer ensures that these costs don't propagate upwards into even more expensive parent plans. It bounds the search by the best cost found so far and relentlessly prunes anything that exceeds that bound. Without this constant, cost-based pruning, the top-down search would drown in a combinatorial explosion of possibilities. Instead, it becomes a focused and efficient hunt for the optimal query plan.

---

### Check Your Understanding

1.  **Search Strategy**: The `OptimizeInput` task handler pushes new `OptimizeGroup` tasks to the *front* of the queue. What is the effect of this on the search strategy, and why is it necessary for costing plans correctly?
2.  **Goal-Oriented Search**: A query `SELECT * FROM users ORDER BY last_name` is run. The `users` table has a B-Tree index on the `last_name` column. How would the top-down, goal-oriented search in Cascades likely leverage this index more effectively than a rigid bottom-up optimizer?
3.  **Pruning in Action**: During optimization, the search engine is exploring plans for a group `G5`. It first generates and costs a physical plan `P1` with a cost of 5,000 units, making it the current "winner" for `G5`. Later, an `ApplyRule` task generates a new plan `P2` for `G5` with a calculated cost of 5,500. What happens to plan `P2`? What if a third plan, `P3`, is generated with a cost of 4,200?

## Enforcing Physical Properties

So far, our exploration of the Cascades optimizer has focused on a single, simple goal: find the query plan with the lowest estimated cost. This is a powerful concept, and it allows the optimizer to navigate a vast search space of logically equivalent plans, from different join orders to different physical join algorithms. But SQL is richer than just producing the right set of rows. The `ORDER BY` clause, for instance, doesn't change *which* rows are in the result, but it places a strict requirement on the *presentation* of those rows. This is not a logical property; it's a physical one. The final stream of tuples delivered to the client must be in a specific sequence.

How can an optimizer handle such a requirement? A simple, post-processing approach is always possible. The optimizer could first find the cheapest plan to produce the correct set of rows, execute it, and then sort the entire result set as a final step. This is correct, but it might be terribly inefficient. What if one of the operators deep inside the query plan could produce a sorted result for free, or at least for a much lower cost than sorting the entire final result? For example, a B+ Tree index scan can retrieve rows in key-sorted order. A Sort-Merge Join, as its name implies, requires its inputs to be sorted and produces an output that preserves the order of the outer join key.

A truly powerful optimizer must be able to exploit these opportunities. It needs to treat physical properties not as an afterthought, but as an integral part of the optimization goal itself. The search must be able to answer questions like, "What is the cheapest plan for this sub-problem that also happens to produce rows sorted by `customer.id`?" This is one of the defining features of the Cascades framework: its ability to weave physical property requirements into the fabric of its top-down, goal-oriented search.

Source excerpts:

#### `orderPropertyKey, WinnerKey` in `103-buzzdb.cpp:4918-4934` <a id="ch30-orderpropertykey-winnerkey-4918-4934"></a>

The data structures that make the search property-aware. `WinnerKey` includes the required order, showing that the MEMO now stores the best plan for each group *and* each required physical property.

```cpp {4927-4928,4931-4932}
4918	std::string orderPropertyKey(const std::optional<ColumnRef>& required_order) {
4919	    if (!required_order) {
4920	        return "";
4921	    }
4922	    return std::to_string(required_order->table_ref_id) + ":" +
4923	           std::to_string(required_order->column_index);
4924	}
4925	
4926	struct WinnerKey {
4927	    GroupId group_id = INVALID_GROUP_ID;
4928	    std::string required_order_key;
4929	
4930	    bool operator<(const WinnerKey& other) const {
4931	        return std::tie(group_id, required_order_key) <
4932	               std::tie(other.group_id, other.required_order_key);
4933	    }
4934	};
```

#### `fireCascadesRule (EnforceSort)` in `103-buzzdb.cpp:6920-6938` <a id="ch30-firecascadesrule-enforcesort-6920-6938"></a>

The implementation of an enforcer rule. This code shows how, when a sort order is required, the optimizer can add a `Sort` operator to the MEMO group to satisfy that property, costing it as a valid alternative.

```cpp {6927-6929,6935}
6920	        if (rule_kind == MemoRuleKind::EnforceSort) {
6921	            if (!required_order) {
6922	                return;
6923	            }
6924	            if (addMemoExpressionAndSchedule(
6925	                    memo,
6926	                    group_id,
6927	                    MemoOpKind::Sort,
6928	                    {group_id},
6929	                    orderPropertyKey(required_order),
6930	                    components,
6931	                    edges,
6932	                    index_manager,
6933	                    task_queue,
6934	                    required_order) != std::numeric_limits<size_t>::max()) {
6935	                stats.sort_enforcers++;
6936	            }
6937	            return;
6938	        }
```

#### `applyCascadesExpression (SortMergeJoin)` in `103-buzzdb.cpp:7330-7336` <a id="ch30-applycascadesexpression-sortmerg-7330-7336"></a>

The logic for costing a Sort-Merge Join. This demonstrates how a physical operator can place property requirements on its inputs, driving the goal-oriented search to find or create sorted sub-plans.

```cpp {7332,7334-7335}
7330	        std::optional<ColumnRef> left_required_order;
7331	        std::optional<ColumnRef> right_required_order;
7332	        if (*join_kind == PhysicalJoinKind::SortMergeJoin) {
7333	            auto columns = joinedAndInputColumns(*edge, left_group.table_refs);
7334	            left_required_order = columns.first;
7335	            right_required_order = columns.second;
7336	        }
```

#### `runImdbPhysicalProperties` in `103-buzzdb.cpp:9162-9193` <a id="ch30-runimdbphysicalproperties-9162-9193"></a>

The main driver that orchestrates the full Cascades optimization process for a complex query. It shows the setup, the call to the optimizer, and the printing of intermediate snapshots and the final winning plan.

```cpp {9170,9181-9182,9185}
9162	              << db.describeOrderProperty(
9163	                     components,
9164	                     components.order_by_column
9165	                 )
9166	              << std::endl;
9167	
9168	    auto indexes = imdbIndexSpecs();
9169	    db.buildIndexes(indexes);
9170	    auto search = db.optimizeWithCascadesQueue(components);
9171	
9172	    std::cout << "\nCascades queue work:" << std::endl;
9173	    printMemoRuleStats("with index implementations", search.rule_stats);
9174	
9175	    std::cout << "\nCascades winner:" << std::endl;
9176	    std::cout << "  cost="
9177	              << formatEstimate(search.estimated_cost)
9178	              << ", final_est="
9179	              << formatEstimate(search.final_estimate)
9180	              << ", index_joins=" << search.index_joins
9181	              << ", sort_merge_joins=" << search.sort_merge_joins
9182	              << ", sort_enforcers=" << search.sort_enforcers
9183	              << std::endl;
9184	
9185	    db.printPhysicalPlanTree(
9186	        "Cascades winner",
9187	        search.components,
9188	        search.plan_root
9189	    );
9190	
9191	    auto executed = executeTimedPlan(
9192	        db,
9193	        search.components,
```

### When Order Matters: The `ORDER BY` Problem

Let's return to the IMDB query in v103. It brings together nine table references, including two visits to `info_type`: one to identify ratings and another to identify release dates. We're looking at movies and their U.S. production companies. What interests us here is the very last clause, `ORDER BY cn.id`. Whichever way we assemble those rows, they have to come out in company ID order.

The `runImdbPhysicalProperties` driver function in BuzzDB sets up this exact scenario. It parses the query and immediately identifies the ordering requirement:

```cpp
    std::cout << "\nRequired physical property: "
              << db.describeOrderProperty(
                     components,
                     components.order_by_column
                 )
              << std::endl;
```

This signals to the optimizer that the top-level goal is not just to find the cheapest plan for the root group in the MEMO structure, but to find the cheapest plan that also satisfies the `ORDER BY cn.id` property.

This seemingly small change has profound implications for the search process. Consider the two main join algorithms we've implemented: Hash Join and Sort-Merge Join.

*   **Hash Join**: This algorithm makes no promises about the output order. It builds a hash table on one input (the build side) and probes it with rows from the other (the probe side). The output order depends on the hashing function and the internal layout of the hash table—it's effectively random from the user's perspective.
*   **Sort-Merge Join**: This algorithm, by contrast, is all about order. It requires both of its inputs to be sorted on their respective join keys. It then iterates through them in a synchronized "merge" process. A key benefit is that if the `ORDER BY` column is the same as the outer table's join key, the output of the join will already be sorted correctly.

An optimizer that is unaware of physical properties would be blind to this opportunity. It might choose a series of Hash Joins because they appear cheaper individually, only to be forced into a massive, expensive sort of millions of rows at the very end. A property-aware optimizer, however, can reason about the trade-offs. It can recognize that paying a little more for a Sort-Merge Join might be worth it if it avoids the final, larger sort. The goal is to find the globally optimal plan, and that means allowing the `ORDER BY` requirement to influence decisions made deep inside the plan tree.

### Property-Aware Optimization

To make the search property-aware, we must first change the fundamental question the optimizer asks. The original goal was, "What is the winner for Group `G`?" where the winner is simply the expression with the lowest cumulative cost. The new, more nuanced goal is, "What is the winner for Group `G` *given that we require physical property `P`*?"

This means a single group in the MEMO can no longer have just one winner. It might have several, each corresponding to a different property requirement.
*   The cheapest plan overall (with no required properties).
*   The cheapest plan that produces data sorted on Column A.
*   The cheapest plan that produces data sorted on Column B.
*   ...and so on.

This is the key architectural change that enables property-based optimization. The MEMO's `winners` table, which stores the best-known plan for each group, must be keyed not just by the group ID, but by the combination of the group ID and the required property.

BuzzDB implements this with a simple but effective [`WinnerKey` (lines 4926-4932)](#ch30-orderpropertykey-winnerkey-4918-4934) struct.

The key is no longer just a `GroupId`. It's a pair: the `group_id` and a `required_order_key`. This `required_order_key` is a string representation of the sort column, generated by a helper function `orderPropertyKey`. If no order is required, the key is an empty string. This allows the `winners` map to store, for example, the best plan for `(Group 5, "")` separately from the best plan for `(Group 5, "sorted on table 2, column 3")`.

This change propagates throughout the search. When a parent operator needs to find the best plan for one of its children, it specifies the properties it requires. For instance, when the optimizer costs a `SortMergeJoin` expression, it doesn't just ask for the cheapest inputs. It creates new optimization tasks for its child groups with a specific sort requirement.

The `applyCascadesExpression` logic for [`SortMergeJoin` (lines 7330-7335)](#ch30-applycascadesexpression-sortmerg-7330-7336) shows this in action.

Here, the optimizer determines the required sort order for the left and right inputs based on the join condition. It then uses these `left_required_order` and `right_required_order` values when recursively calling the optimization function for the child groups. This is the top-down, goal-oriented search at its best. The parent's need for a physical property becomes the child's optimization goal. The search is now actively looking for plans that can provide sorted data, because an operator upstream needs it.

### Enforcer Rules and The `Sort` Operator

The mechanism of propagating property requirements down the tree is powerful, but it leads to a new question: what happens if a group is asked to produce a sorted plan, but none of its existing expressions (like `TableScan` or `HashJoin`) can do it? Does the search just fail for that path?

This is where the concept of **enforcers** comes in. An enforcer is a physical operator that takes the output of an arbitrary sub-plan and imposes a physical property on it. The most common enforcer is the `Sort` operator. It's a simple, brute-force tool: it consumes a stream of tuples, buffers them, sorts them, and produces a new stream that is guaranteed to have the desired order.

In the Cascades framework, enforcers are introduced into the MEMO by a special kind of rule. These aren't transformation rules (which create logically equivalent expressions) or implementation rules (which create physical implementations of logical operators). They are **enforcement rules**.

An enforcement rule fires when the optimizer is trying to find a winner for a group `G` with a required property `P`, but can't find a suitable plan among the existing expressions. The rule then says, "Fine. Find the cheapest plan in this group that satisfies *no* properties, and I will add an enforcer on top of it."

BuzzDB's `fireCascadesRule` function contains the [`EnforceSort` (lines 6920-6937)](#ch30-firecascadesrule-enforcesort-6920-6938) rule, which does exactly this for sort properties.

Let's dissect this logic.
1.  The rule only applies if a `required_order` is actually specified for the current optimization task.
2.  The core action is `addMemoExpressionAndSchedule`. This function adds a new physical plan operator to the current `group_id`.
3.  The new operator is `MemoOpKind::Sort`.
4.  The input to this `Sort` operator is specified as `{group_id}`. This is a critical and elegant detail. The `Sort` operator's input is its *own group*.

This creates a recursive-looking definition, but it's well-defined within the cost-based framework. When the optimizer costs this new `Sort` expression, its cost will be:

*Cost(Sort(G)) = Cost_of_Sorting(G) + Cost(Winner(G, no_properties))*

In other words, the cost of the enforced-sort plan is the cost of the sorting algorithm itself plus the cost of the cheapest *unordered* plan from the same group. This new `Sort` expression is now a valid candidate in Group `G`. If its total cost is lower than any other plan in the group that happens to produce the same sort order naturally (e.g., from a Sort-Merge Join or an index scan), then this `Sort` enforcer plan will become the winner for the `(G, required_order)` goal.

This mechanism ensures that the optimizer can *always* satisfy a sort property requirement, as long as it's willing to pay the price of a sort. The choice is now economic. The optimizer will compare the cost of satisfying the property "naturally" versus "by force" and pick the cheaper option.

### Putting It All Together: The Final Plan

We can now trace the entire process for the IMDB query. The initial task, kicked off by `runImdbPhysicalProperties`, is to optimize the root group with the required property of being sorted on `cn.id`.

The optimizer begins its top-down search.
1.  **Task Created**: `OptimizeGroup(G_root, sorted_on_cn.id)` is pushed onto the task queue.
2.  **Exploration**: The optimizer explores implementations for the top-level join.
    *   **Path A: Sort-Merge Join**: It applies the implementation rule for `SortMergeJoin`. This operator can produce sorted output. To cost this plan, it generates new sub-tasks for its children, requiring them to be sorted on the join keys. This process continues recursively down the tree.
    *   **Path B: Hash Join**: It applies the implementation rule for `HashJoin`. This operator has no input property requirements, so it generates sub-tasks for its children asking for the cheapest *unordered* plans. The resulting `HashJoin` plan in `G_root` will not have the `sorted_on_cn.id` property.
3.  **Enforcement**: Because the top-level goal for `G_root` requires a sort order, and the `HashJoin` plan (Path B) doesn't provide it, the `EnforceSort` rule becomes applicable. The optimizer fires this rule, creating a new expression in `G_root`: a `Sort` operator whose child is the cheapest unordered plan in `G_root` (which is the `HashJoin` tree).
4.  **Cost Comparison**: The optimizer now has at least two complete, valid plans in `G_root` that satisfy the `sorted_on_cn.id` requirement:
    *   The plan rooted in a `SortMergeJoin` (Path A). Its cost is the sum of the join and its recursively optimized, sorted inputs.
    *   The plan rooted in a `Sort` enforcer (Path B). Its cost is the sum of the final sort plus the cost of the entire unordered `HashJoin` tree beneath it.

The optimizer compares the total estimated cost of these two competing plans and declares the cheaper one the winner. The final output from the BuzzDB run reveals the outcome:

```
Cascades winner:
  cost=1.11B, final_est=1.11B, index_joins=0, sort_merge_joins=0, sort_enforcers=1
```

`sort_merge_joins=0` and `sort_enforcers=1` tell us where the winning plan paid for `ORDER BY`: once, at the top of the tree. The driver also tells us something the winning plan alone can't:

```cpp
    std::cout << "\nTakeaway: physical properties are requirements on plan"
              << " output, not logical SQL semantics. This run generates"
              << " SortMergeJoin alternatives, but the cheaper winner is"
              << " an unordered join tree plus a Sort enforcer for ORDER BY.\n";
```

The sort-merge alternatives got a hearing. For these estimates, it was cheaper to let the joins produce rows in whatever order came naturally and sort the result once.

That last sort is priced by the number of rows we expect to send it. By the time we know the exact number, we've already done the joins.

---

#### Check Your Understanding

Suppose a B+ Tree index exists on the `cn.id` column of the `company_name` table. This index could potentially provide the required `ORDER BY` sorting for "free" by simply scanning the index.

1.  **New Rule**: How would you add a new implementation rule for `LogicalScan` that produces a plan satisfying the `ORDER BY` property without an explicit sort? Describe the logical operator it would match and the physical operator it would produce.
2.  **Properties and Cost**: What physical property would this new operator provide? How would you model its cost compared to a full `TableScan`?
3.  **Impact**: How could the existence of this new, low-cost, sorted plan in the `company_name` group potentially change the optimizer's choice for the final query plan?

## Key Terms

### Representing alternatives

**Memo.** A shared representation of equivalent expressions explored by the optimizer. Multiple parents can refer to the same [memo group](#ch30-memo-memogroup-memoexpression-4416-4454) instead of storing copies of each subtree.

**Group expression.** An operator with references to its input groups. Changing an input group changes the expression even if the operator name stays the same.

**Transformation rule.** A way to derive a logically equivalent expression. Swapping the inputs of an inner join can expose a different build side without changing the matching pairs.

**Implementation rule.** A choice of executable algorithm for a logical operation. The [rule engine](#ch30-queryoptimizer-applymemorules-6234-6292) can explore implementations without enumerating every complete physical plan first.

### Asking for a particular result

**Required property.** A condition a parent imposes on its input, such as ordering by a particular column. Two parents of one group can have different requirements.

**Enforcer.** An operator added to supply a missing property. [EnforceSort](#ch30-firecascadesrule-enforcesort-6920-6938) adds work to obtain order while preserving the rows.

**Winner.** The cheapest qualifying alternative found for a group under a given requirement. The [winner key](#ch30-orderpropertykey-winnerkey-4918-4934) includes that requirement so an unordered answer can't silently replace an ordered one.

## Exercises

### Four attempts to fill a group

A group G represents references A, B, and C. Its available child groups are A, B, C, AB, and BC. Try to insert these inner joins into an empty G in order: `(AB, C)`, `(AB, C)`, `(C, AB)`, `(AB, BC)`.

1. Require disjoint child references covering G. Treat the ordered pair of child groups as part of expression identity. Classify each attempt as new, duplicate, or invalid.
2. Explain why finding a valid expression with the children swapped doesn't require creating a new group for the result.

### One result, three customers

A group offers an unordered scan costing 12, a scan ordered by K costing 17, and a scan ordered by J costing 24. Sorting any result by one requested key adds 8. Neither order implies the other.

1. Give the winning plan and total cost for three requests: no order, K, and J. Include the [sort alternative](#ch30-firecascadesrule-enforcesort-6920-6938).
2. What goes wrong if a cache keyed only by group ID answers the K request with the first winner? Would always sorting that winner be optimal?

### Returning to a suspended parent

A search starts with only the winner for (G, no order) cached. In order it requests (G, K), (H, K), (G, K), (G, no order), (H, J). Every miss completes and caches the requested child before retrying its parent once.

1. How many distinct child optimizations run? Count parent evaluations including the original requests and retries.
2. Trace the same requests with the order left out of [`WinnerKey`](#ch30-orderpropertykey-winnerkey-4918-4934). Which apparent savings come from answering the wrong question?

## Recommended Papers

### Separating the rules from the search

[The Volcano Optimizer Generator: Extensibility and Efficient Search](https://doi.org/10.1109/ICDE.1993.344061)

Goetz Graefe and William J. McKenna. *ICDE*, 1993.

Which information would an implementer supply to add a new join algorithm? Which work should the optimizer generator already know how to do?

### Returning to an unfinished task

[The Cascades Framework for Query Optimization](https://dblp.org/rec/journals/debu/Graefe95a.html)

Goetz Graefe. *IEEE Data Engineering Bulletin*, 1995.

Follow a parent waiting for a child winner through the Cascades task machinery. What can already be shared if another parent asks for the same child under a different order?
