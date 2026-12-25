# Chapter 31: Adaptive Query Processing and UDF-Aware Optimization

BuzzDB can discard rows during execution using information from a later join. It can also expose a lookup hidden inside a function early enough for the optimizer to plan the join itself.

## Beyond Static Optimization

A join can tell us something useful well before it produces its first row. Suppose we're compiling the credits for films made by a small studio. Once we've read the studio's list of movie IDs, we know enough to rule out most of the cast list.

Our chosen plan may join the studio's list to the credits quite late. We can still send a compact filter built from those IDs ahead to the scan. A definite miss lets us discard a cast entry on the spot. A possible match still has to go through the join.

BuzzDB times the same join order with and without this shortcut, then repeats the comparison with the plan Cascades chose.

#### `runImdbLookaheadInfoPassing` in `104-buzzdb.cpp:8915-8953` <a id="ch31-runimdblookaheadinfopassing-8915-8953"></a>

The main driver that runs experiments comparing a fixed-order plan and an optimized plan, both with and without LIP, demonstrating LIP's ability to improve bad plans.

```cpp {8915,8928,8935,8948}
8915	    auto written_without_lip = executeTimedJoinOrder(
8916	        db,
8917	        components,
8918	        written_join_kinds
8919	    );
8920	
8921	    LookaheadInfoPassingManager written_lip_manager;
8922	    auto written_filter_start = std::chrono::steady_clock::now();
8923	    db.buildLookaheadFilters(written_lip_manager, components);
8924	    auto written_filter_end = std::chrono::steady_clock::now();
8925	    std::chrono::duration<double> written_filter_elapsed =
8926	        written_filter_end - written_filter_start;
8927	
8928	    auto written_with_lip = executeTimedJoinOrder(
8929	        db,
8930	        components,
8931	        written_join_kinds,
8932	        &written_lip_manager
8933	    );
8934	
8935	    auto cascades_without_lip = executeTimedPlan(
8936	        db,
8937	        search.components,
8938	        search.plan_root
8939	    );
8940	
8941	    LookaheadInfoPassingManager cascades_lip_manager;
8942	    auto cascades_filter_start = std::chrono::steady_clock::now();
8943	    db.buildLookaheadFilters(cascades_lip_manager, search.components);
8944	    auto cascades_filter_end = std::chrono::steady_clock::now();
8945	    std::chrono::duration<double> cascades_filter_elapsed =
8946	        cascades_filter_end - cascades_filter_start;
8947	
8948	    auto cascades_with_lip = executeTimedPlan(
8949	        db,
8950	        search.components,
8951	        search.plan_root,
8952	        &cascades_lip_manager
8953	    );
```

#### `runImdbScalarUdfInlining` in `105-buzzdb.cpp:9110-9164` <a id="ch31-runimdbscalarudfinlining-9110-9164"></a>

The driver times the opaque predicate, inlines the lookup and optimizes the rewritten query before running it again.

```cpp {9111,9129,9139,9159}
9110	    OpaqueUdfExecutionStats opaque_udf_stats;
9111	    auto opaque_executed = executeTimedPlan(
9112	        db,
9113	        opaque_search.components,
9114	        opaque_search.plan_root,
9115	        0,
9116	        &opaque_udf_stats
9117	    );
    ...
9129	    auto inlined = db.inlineScalarUdfs(cloneQueryComponents(original));
9130	
9131	    std::cout << "\nFroid-style rewrite:" << std::endl;
9132	    std::cout << "  added JOIN info_type AS it_udf"
9133	              << " ON mi.info_type_id = it_udf.id" << std::endl;
9134	    std::cout << "  added filter it_udf.info = release_dates" << std::endl;
9135	    std::cout << "  tables after inlining=" << inlined.table_refs.size()
9136	              << ", scalar UDF predicates="
9137	              << inlined.udf_predicates.size() << std::endl;
9138	
9139	    auto search = db.optimizeWithCascadesQueue(inlined);
    ...
9153	    db.printPhysicalPlanTree(
9154	        "Optimized inlined plan",
9155	        search.components,
9156	        search.plan_root
9157	    );
9158	
9159	    auto executed = executeTimedPlan(
9160	        db,
9161	        search.components,
9162	        search.plan_root,
9163	        0
9164	    );
```

The optimizer worked from statistics collected before we ran the query. The filter gets to use keys from the inputs we're joining today. That difference matters when the distribution of the data has changed.

### When Good Plans Go Bad

For a report on high-value shipments to California, we could start with California customers and look up their orders, or start with expensive orders and check the delivery state. If only a few customers live in California, the first plan looks attractive.

Now put a successful California promotion between the last collection of statistics and the day the report runs. The handful of customers the optimizer was counting on may have grown into a crowd.

In the experiment above, the fixed order in the query stands in for a poor choice of plan. Comparing the two runs of that order tells us how much work the filters save without changing a single join.

The problem is even worse when the query contains user-defined functions (UDFs). A predicate like `WHERE is_frequent_flyer(customer_id)` is a black box to the optimizer. It has no idea what code runs inside the function or how many rows will pass the filter. Does it return true for 1% of customers or 90%? The optimizer is forced to guess, often using a fixed, arbitrary selectivity estimate. If the guess is wrong, the resulting plan will be flawed. The UDF hides crucial information, preventing the optimizer from making an informed, cost-based decision.

### Two Paths to Robustness

When faced with the reality of imperfect information, database systems have developed two main strategies to make query execution more robust. The first accepts that the initial plan might be flawed and seeks to correct its course during execution. The second strategy tries to improve the information available to the optimizer *before* planning begins, so it can make a better choice from the start. This chapter will explore both of these approaches as they are implemented in BuzzDB.

The first path is **Adaptive Query Processing (AQP)**. The core idea is to treat the initial query plan not as a rigid command, but as a flexible template. As the query executes, the system gathers real-time information about intermediate data sizes and distributions. This observed information can then be used to adjust the remainder of the execution on the fly.

BuzzDB implements a form of this with a technique called Lookahead Information Passing (LIP). In the `runImdbLookaheadInfoPassing` experiment, we see a suboptimal "written-order" plan being executed. Without any adaptation, it performs poorly. However, when LIP is enabled, BuzzDB first calls `db.buildLookaheadFilters`. This step runs a "lookahead" probe on the inner tables of the joins to build compact data structures, like Bloom filters, that summarize the join key values that will be needed. These filters are then passed to the operators scanning the outer tables ([lines 8923-8932](#ch31-runimdblookaheadinfopassing-8915-8953)).

During execution, the table scan can use these filters to discard rows that have no possibility of finding a join partner, dramatically reducing the amount of data that flows through the query pipeline. The `written_lip_manager.rejectedTuples()` counter tracks how many rows were pruned. This runtime intervention doesn't change the join order, but it mitigates the damage caused by a bad one, making the execution robust to the optimizer's initial mistake.

The second path is **UDF-Aware Optimization**. Rather than fixing a bad plan at runtime, this approach aims to prevent the optimizer from making a bad choice in the first place. It does this by making opaque parts of the query transparent. User-defined functions are a prime target.

The `runImdbScalarUdfInlining` experiment in BuzzDB provides a clear example. An initial query contains a UDF that hides a table lookup. The optimizer, unable to see inside this function, generates a plan that must call the UDF for every single row flowing into it. This is inefficient, involving repeated function call overhead and missed optimization opportunities.

The solution is to rewrite the query before optimization. BuzzDB's [`db.inlineScalarUdfs` (line 9129)](#ch31-runimdbscalarudfinlining-9110-9164) method analyzes the UDF's body and replaces the function call with the underlying SQL it performs.

This transformation exposes the hidden table access as a standard `JOIN` clause. Now, the Cascades optimizer can see the complete query structure. It can apply its full arsenal of techniques: costing the new join, reordering it relative to other tables, and using indexes to perform the lookup efficiently. As the experiment's takeaway notes, this allows the optimizer to use an index on `movie_info.info_type_id` instead of scanning the table and calling the function for every row. The result is a new, globally optimal plan that is often orders of magnitude faster than the one generated from the opaque query.

These two strategies—adapting at runtime versus improving information at compile time—represent a fundamental shift beyond purely static optimization. The following sections will delve deeper into the mechanisms and trade-offs of each approach.

---
#### Check Your Understanding

1.  **Scenario Analysis:** Consider a query that joins three tables: `Sales`, `Products`, and `Stores`. The query has a filter on `Stores.region = 'Northeast'`. Suppose the number of stores in the Northeast region fluctuates unpredictably day-to-day. Which strategy, AQP or UDF-aware optimization, would be more suitable for ensuring robust query performance, and why?
2.  **Design Trade-offs:** UDF inlining can dramatically improve performance by exposing hidden logic to the optimizer. What might be a potential downside of automatically inlining every UDF in a complex query? Consider the effect on the optimizer's search space and overall planning time.

## Adaptive Query Processing: Correcting Mistakes at Runtime

Imagine you've submitted a complex analytical query to a database system. Behind the scenes, the query optimizer, a sophisticated piece of software we've discussed in previous chapters, springs into action. It analyzes your SQL, consults its catalog of statistics about the data, and explores thousands, perhaps millions, of possible execution plans. It estimates the cost of each—a combination of I/O, CPU, and memory usage—and finally selects the one it believes is the cheapest. This chosen plan is then compiled and executed. For decades, this "optimize-then-execute" model has been the bedrock of database performance.

But what if the optimizer is wrong? The statistics it relies on can be stale, the data distribution might be skewed in ways the statistics don't capture, or the query's predicates might be too complex for the cost model to understand. When the optimizer makes a poor choice, the consequences can be severe. A query that should take seconds might run for hours, consuming vast system resources. The chosen plan might decide to join a billion-row table with a million-row table, creating a ten-trillion-row intermediate result set (in the worst case), only to discover later that a third table in the join would have filtered the billion-row table down to just a few thousand rows. The system is locked into this suboptimal plan, forced to carry out its expensive, ill-advised instructions to the bitter end.

This is the fundamental brittleness of static, ahead-of-time optimization. It makes a single, binding decision based on potentially flawed estimates. What if the system could learn from its mistakes *as the query runs*? What if it could observe the actual flow of data through the pipeline and adjust its strategy on the fly? This is the central promise of **Adaptive Query Processing (AQP)**. Instead of treating the execution plan as a rigid, unchangeable blueprint, AQP techniques view it as a starting point that can be refined and corrected at runtime based on real, observed properties of the data.

Source excerpts:

#### `BloomFilter` in `104-buzzdb.cpp:4595-4624` <a id="ch31-bloomfilter-4595-4624"></a>

The BloomFilter class, a probabilistic data structure used to implement runtime filters for Lookahead Information Passing (LIP).

```cpp {4602,4617-4618,4621}
4595	    void add(const Field& field) {
4596	        size_t primary = hashField(field, 0x243f6a8885a308d3ULL);
4597	        size_t secondary = hashField(field, 0x13198a2e03707344ULL);
4598	        if (secondary == 0) {
4599	            secondary = 1;
4600	        }
4601	        for (size_t i = 0; i < hash_count; i++) {
4602	            setBit((primary + i * secondary) % bitCount());
4603	        }
4604	        inserted_keys++;
4605	    }
4606	
4607	    bool mayContain(const Field& field) const {
4608	        if (inserted_keys == 0) {
4609	            return false;
4610	        }
4611	        size_t primary = hashField(field, 0x243f6a8885a308d3ULL);
4612	        size_t secondary = hashField(field, 0x13198a2e03707344ULL);
4613	        if (secondary == 0) {
4614	            secondary = 1;
4615	        }
4616	        for (size_t i = 0; i < hash_count; i++) {
4617	            if (!bitIsSet((primary + i * secondary) % bitCount())) {
4618	                return false;
4619	            }
4620	        }
4621	        return true;
4622	    }
4623	
4624	};
```

#### `LookaheadInfoPassingManager::mayPass` in `104-buzzdb.cpp:4708-4733` <a id="ch31-lookaheadinfopassingmanager-mayp-4708-4733"></a>

The filters built from the dimension tables meet a probe tuple in `mayPass`. One definite miss is enough to reject the tuple.

```cpp {4708,4717-4718,4726-4729}
4708	    bool mayPass(TableRefId table_ref_id,
4709	                 const std::vector<std::unique_ptr<Field>>& tuple_fields) {
4710	        auto it = filters_by_target.find(table_ref_id);
4711	        if (it == filters_by_target.end()) {
4712	            return true;
4713	        }
4714	
4715	        size_t& target_probes = target_probe_counts[table_ref_id];
4716	        target_probes++;
4717	        if ((target_probes & (target_probes - 1)) == 0) {
4718	            adaptFilterOrder(it->second);
4719	        }
4720	        for (auto& filter : it->second) {
4721	            if (filter.target_column.column_index >= tuple_fields.size()) {
4722	                throw std::runtime_error("LIP target column is out of range.");
4723	            }
4724	
4725	            filter.probes++;
4726	            if (!filter.filter.mayContain(
4727	                    *tuple_fields[filter.target_column.column_index])) {
4728	                filter.rejected++;
4729	                return false;
4730	            }
4731	        }
4732	        return true;
4733	    }
```

#### `LookaheadInfoPassingManager::adaptFilterOrder` in `104-buzzdb.cpp:4772-4788` <a id="ch31-lookaheadinfopassingmanager-adap-4772-4788"></a>

Demonstrates the adaptive part of AQP, where the system monitors filter effectiveness at runtime and reorders them to apply the most selective ones first.

```cpp {4781,4783-4784}
4772	    void adaptFilterOrder(std::vector<LipRuntimeFilter>& filters) {
4773	        if (filters.size() < 2) {
4774	            return;
4775	        }
4776	
4777	        std::vector<ColumnRef> old_order;
4778	        for (const auto& filter : filters) {
4779	            old_order.push_back(filter.source_column);
4780	        }
4781	        orderFilters(filters);
4782	        for (size_t i = 0; i < filters.size(); i++) {
4783	            if (!sameColumnRef(old_order[i], filters[i].source_column)) {
4784	                adaptive_reorders++;
4785	                return;
4786	            }
4787	        }
4788	    }
```

#### `RuntimeFilterScanOperator` in `104-buzzdb.cpp:4845-4872` <a id="ch31-runtimefilterscanoperator-4845-4872"></a>

A query operator that wraps a scan and applies the LIP runtime filters, discarding tuples that cannot possibly join before they enter the main join pipeline.

```cpp {4862-4863,4867}
4845	public:
4846	    RuntimeFilterScanOperator(Operator& input,
4847	                              TableRefId table_ref_id,
4848	                              LookaheadInfoPassingManager& lip_manager)
4849	        : UnaryOperator(input),
4850	          table_ref_id(table_ref_id),
4851	          lip_manager(lip_manager) {}
4852	
4853	    void open() override {
4854	        input->open();
4855	        current_output.clear();
4856	        has_next = false;
4857	    }
4858	
4859	    bool next() override {
4860	        while (input->next()) {
4861	            auto tuple = input->getOutput();
4862	            if (!lip_manager.mayPass(table_ref_id, tuple)) {
4863	                continue;
4864	            }
4865	            current_output = std::move(tuple);
4866	            has_next = true;
4867	            return true;
4868	        }
4869	        current_output.clear();
4870	        has_next = false;
4871	        return false;
4872	    }
```

Compare [`runImdbLookaheadInfoPassing` (lines 8935-8953)](#ch31-runimdblookaheadinfopassing-8915-8953) with [`runImdbLookaheadInfoPassing` (lines 8969-8981)](#ch31-runimdblookaheadinfopassing-8955-8988) to see how many tuples the filters reject before the join.

In this section, we will explore one of the most powerful and widely implemented AQP techniques: **Lookahead Information Passing (LIP)**. We will see how BuzzDB uses this technique to dynamically build and apply filters during query execution. This allows the system to "pass" information about selective joins from one part of the plan to another, effectively reordering operations to prune useless data as early as possible. By doing so, LIP can salvage poorly optimized plans, making query performance more robust and predictable, even when the optimizer's initial estimates are far from perfect.

### The Strategy: Filter Before You Join with LIP

To understand the problem LIP solves, let's consider a three-table example small enough to sketch on the board. Imagine an analyst wants to find the number of movie roles for actors born in 1964 who appeared in movies released in the year 2000. The schema involves a large fact table, `roles`, and two smaller dimension tables, `actors` and `movies`.

The query might look something like this:

```sql
SELECT COUNT(*)
FROM roles r
JOIN actors a ON r.actor_id = a.id
JOIN movies m ON r.movie_id = m.id
WHERE a.birth_year = 1964
  AND m.year = 2000;
```

The `roles` table is massive, containing hundreds of millions of entries. The `actors` and `movies` tables are much smaller. The predicates `a.birth_year = 1964` and `m.year = 2000` are quite selective; only a small fraction of actors were born in that specific year, and only a fraction of movies were released in that year.

A savvy query optimizer would recognize this structure. It would generate a "small-to-large" join plan:

1.  **Scan `actors`** and apply the filter `birth_year = 1964`. This produces a very small set of actor IDs.
2.  **Scan `movies`** and apply the filter `year = 2000`. This also produces a relatively small set of movie IDs.
3.  **Join these two small, filtered results** with the enormous `roles` table. Because the inputs from `actors` and `movies` are so small, the joins will be fast. For example, it might build a hash table on the filtered actor IDs and probe the `roles` table, or better yet, use an index on `roles.actor_id` to directly look up the matching roles.

This plan is efficient because it applies the most powerful filters first, dramatically reducing the amount of data that needs to be processed by the expensive joins.

Now, consider what happens if the optimizer makes a mistake. Perhaps its statistics are out of date, and it believes the `WHERE` clauses are not very selective. It might generate a "large-to-small" plan, following the order written in the query:

1.  **Scan the entire `roles` table** (hundreds of millions of rows).
2.  **Join it with the `actors` table**. This involves building a hash table on all actor IDs and probing it with every single row from `roles`. The intermediate result is still huge.
3.  **Join that massive intermediate result with the `movies` table**.
4.  **Finally, apply the `WHERE` clause filters** to the result of all the joins.

This plan is disastrously inefficient. It performs two massive joins before getting to the filters that would have eliminated over 99% of the data. The system wastes an enormous amount of CPU and memory processing `roles` tuples that could never possibly be part of the final result, because their `actor_id` or `movie_id` doesn't correspond to an actor from 1964 or a movie from 2000.

Lookahead Information Passing is designed to rescue the system from exactly this kind of bad plan. The core idea is simple but profound: before executing the main part of the plan, perform a quick "lookahead" phase. In this phase, the system scans the small, filtered dimension tables (`actors` and `movies`) and collects all the `id` values that satisfy the `WHERE` clauses. It then summarizes these sets of valid IDs into a compact, probabilistic data structure.

Then, as the main execution begins and the system starts its full scan of the huge `roles` table, it first checks each `roles` tuple against these compact summaries.
- For a given `roles` tuple, is its `actor_id` in the set of IDs for actors born in 1964?
- Is its `movie_id` in the set of IDs for movies released in 2000?

If the answer to *either* question is "no," the system can immediately discard that `roles` tuple. It doesn't need to be sent to the hash join operator or processed any further, because we know it can never join successfully. This pre-filtering step acts as a runtime guard, inserted just after the table scan, that prunes away the vast majority of useless rows. The disastrously large-to-small plan is transformed, at runtime, into something that behaves much more like the efficient small-to-large plan. The information about the selective filters has been "passed" from the dimension tables to the scan of the fact table, ahead of the actual join.

### The Mechanism: Probabilistic Filtering with Bloom Filters

To implement this lookahead strategy, the system needs a way to represent the set of valid join keys (e.g., the IDs of all actors born in 1964) in a format that is both space-efficient and allows for very fast membership testing. We could use a hash set, but for millions of keys, a hash set can consume a significant amount of memory. A more compact solution is a **Bloom filter**, a probabilistic data structure that is perfectly suited for this task.

A Bloom filter represents a set of elements using a bit array of size `m` and `k` different hash functions. Initially, all `m` bits in the array are set to 0.

**To add an element** to the filter, you hash it `k` times. Each of the `k` hash functions produces an index into the bit array. You then set the bits at each of these `k` indices to 1.

**To check if an element is in the set**, you again hash it `k` times to get `k` indices. You then check the bits at these `k` positions. If *any* of the bits is 0, the element is definitively **not** in the set. If it were, all of its corresponding bits would have been set to 1 during the add operation. If *all* of the bits are 1, the element **may be** in the set.

This "may be" is the probabilistic part. It's possible that the bits for a new element were all set to 1 by collisions from other elements that were added to the filter. This is called a **false positive**. The Bloom filter might report that an element is in the set when it actually isn't. However, a Bloom filter can **never have a false negative**; it will never report that an element is not in the set when it actually is.

This property is crucial for Lookahead Information Passing. A false positive is harmless for query correctness. If the Bloom filter for `actor_id`s incorrectly says a certain `roles` tuple *might* match, that tuple is simply passed on to the real hash join operator. The hash join, being an exact operator, will then discover that there is no match and discard the tuple. We've wasted a little bit of CPU, but the final query result remains correct. A false negative, on the other hand, would be catastrophic. If the filter incorrectly said a `roles` tuple could *not* match when it actually could, we would discard it prematurely, leading to an incorrect, incomplete query result. Since Bloom filters don't have false negatives, they are a safe and effective tool for this optimization.

Let's visualize how this works. Suppose we have a small Bloom filter with `m=16` bits and `k=3` hash functions. We want to add the key `101`.

1.  `hash1(101) % 16 = 2`
2.  `hash2(101) % 16 = 9`
3.  `hash3(101) % 16 = 12`

We set the bits at indices 2, 9, and 12.

```
Initial: [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]
         ↑   ↑       ↑
Indices: 0   2       9       12

After:   [0,0,1,0,0,0,0,0,0,1,0,0,1,0,0,0]
```

Now, let's check for membership of key `250`.

1.  `hash1(250) % 16 = 5`
2.  `hash2(250) % 16 = 9`
3.  `hash3(250) % 16 = 14`

We check the bits at indices 5, 9, and 14. The bit at index 5 is 0. We can immediately conclude that `250` was never added to the filter. We don't even need to check the other bits.

Finally, let's consider a potential false positive. Suppose we add another key, `315`, which hashes to indices 1, 5, and 7. The filter becomes:

```
         [0,1,1,0,0,1,0,1,0,1,0,0,1,0,0,0]
```

Now, we test a new key, `422`, which has never been added. Suppose it happens to hash to indices 1, 5, and 12.

1.  `hash1(422) % 16 = 1` -> Bit is 1 (from key 315)
2.  `hash2(422) % 16 = 5` -> Bit is 1 (from key 315)
3.  `hash3(422) % 16 = 12` -> Bit is 1 (from key 101)

Since all three bits are 1, the filter reports that `422` *may be* in the set. This is a false positive. The key will be passed on to the next operator in the query plan.

The probability of a false positive depends on the filter's parameters: `m` (the number of bits), `n` (the number of keys inserted), and `k` (the number of hash functions). The approximate formula is:

`p ≈ (1 - e^(-kn/m))^k`

There is a trade-off. A larger bit array (`m`) reduces the chance of collisions and lowers the false positive rate, but consumes more memory. For a fixed `m` and `n`, there is an optimal number of hash functions `k` that minimizes `p`. BuzzDB's `BloomFilter` class allows these parameters to be configured in its constructor:

```cpp
explicit BloomFilter(size_t expected_keys = 4096,
                     size_t bits_per_key = 12,
                     size_t hashes = 4)
    : words((std::max<size_t>(1024, expected_keys * bits_per_key) + 63) / 64),
      hash_count(hashes) {}
```

Here, `bits_per_key` is the ratio `m/n`. The default of 12 bits per key with 4 hash functions provides a reasonably low false positive rate while keeping the filter's memory footprint small. The implementation uses a `std::vector<std::uint64_t>` to store the bits, packing 64 bits into each `uint64_t` word.

The hashing logic in BuzzDB is also worth noting. Generating `k` independent, high-quality hash functions can be complex. A common and effective technique, used here, is to compute two primary hashes and then combine them to generate `k` different hashes (see [`BloomFilter`, lines 4595-4604](#ch31-bloomfilter-4595-4624)).

The `add` method computes a `primary` and `secondary` hash using different salt values. Then, inside the loop, it generates the `i`-th hash by computing `primary + i * secondary`. This approach, known as double hashing or enhanced double hashing, provides a good distribution of hash values at a low computational cost. The `mayContain` method performs the exact same calculation to find the `k` bit indices to check.

### Building and Applying Runtime Filters

With the Bloom filter as our core mechanism, let's trace how BuzzDB orchestrates the process of building these filters and then using them to prune tuples during query execution. The logic is managed by the `LookaheadInfoPassingManager` class.

The process begins with a "build" phase, encapsulated in the `LookaheadInfoPassingManager::build` method. This method is called once before the main query plan starts executing. Its job is to identify potential filtering opportunities and construct a Bloom filter for each one.

1.  **Identify Filter Specifications:** The process starts in `deriveFilterSpecs`. This helper function inspects the query's join conditions. For a join like `a.id = r.actor_id`, it generates two potential filter specifications: one where `a` is the source and `r` is the target, and another where `r` is the source and `a` is the target. This is because information could, in theory, flow in either direction.

2.  **Scan the Source and Populate the Filter:** Back in the `build` method, the manager iterates through these specifications. For a given spec, say from `actors` to `roles`, it sets up a temporary query plan to scan the source table (`actors`).

    ```cpp
    // In LookaheadInfoPassingManager::build
    TableHeap source_heap(source_metadata, page_manager);
    ScanOperator source_scan(source_heap);
    auto source_predicate = makeTableFilterPredicate(
        components,
        spec.source_column.table_ref_id
    );
    // ... set up optional SelectOperator if predicate exists ...
    ```

    Crucially, this temporary plan includes any `WHERE` clause predicates that apply to the source table. In our example, when building the filter from the `actors` table, the predicate `a.birth_year = 1964` would be applied. This ensures that only the keys that can actually satisfy the query's conditions are added to the filter.

3.  **Add Keys to the Filter:** The manager then executes this small plan, iterating through the qualifying rows from the source table and adding the relevant join key from each row to a new `BloomFilter`.

    ```cpp
    // In LookaheadInfoPassingManager::build
    source_op->open();
    while (source_op->next()) {
        auto tuple = source_op->getOutput();
        // ...
        runtime_filter.filter.add(
            *tuple[spec.source_column.column_index]
        );
    }
    source_op->close();
    ```

4.  **Store the Filter:** Once populated, the `LipRuntimeFilter` (which contains the Bloom filter and metadata) is stored in a map, keyed by the *target* table's ID. This organizes all the filters that should be applied to a particular table scan. For our example, two filters would be created and associated with the `roles` table: one containing `actor_id`s and one containing `movie_id`s.

After the `build` phase is complete, the main query execution begins. To apply the filters, the plan is modified to wrap the scan of the target table (e.g., `roles`) with a special `RuntimeFilterScanOperator`. This operator acts as a gatekeeper.

The core logic resides in its [`next()` (lines 4859-4871)](#ch31-runtimefilterscanoperator-4845-4872) method.

For every tuple produced by the underlying table scan (`input->next()`), the operator calls `lip_manager.mayPass()`. This method looks up all the filters associated with the current table ([`table_ref_id` (lines 4708-4732)](#ch31-lookaheadinfopassingmanager-mayp-4708-4733)) and checks the tuple against each one.

The `mayPass` method iterates through the list of filters. For each one, it extracts the relevant field from the tuple and calls the Bloom filter's `mayContain` method. If `mayContain` returns `false` for *any* of the filters, it means this tuple is guaranteed not to join. The manager immediately increments a `rejected` counter for that filter and returns `false`. Back in the `RuntimeFilterScanOperator`, this causes the `continue` statement to execute, discarding the current tuple and looping to fetch the next one from the underlying scan.

If the tuple passes the checks for all associated Bloom filters, `mayPass` returns `true`, and the `RuntimeFilterScanOperator` emits the tuple to the next operator in the plan (e.g., the hash join). This two-phase process—a one-time build phase followed by a per-tuple application phase—allows LIP to inject runtime knowledge into a statically-defined plan without fundamentally changing its structure.

### The 'Adaptive' Advantage: Learning at Runtime

So far, the mechanism we've described is a powerful pre-filtering technique. It uses information gathered at the start of the query to avoid work during the main execution. But the truly "adaptive" part of AQP comes from the ability to learn and change behavior *during* execution. BuzzDB's LIP implementation includes a subtle but important feature that does just this: it adapts the order in which filters are applied.

Consider our running example where the `roles` table has two filters applied to it: one for `actor_id` and one for `movie_id`. Let's assume the `a.birth_year = 1964` predicate is extremely selective, eliminating 99.9% of actors. In contrast, the `m.year = 2000` predicate is only moderately selective, eliminating 80% of movies.

Which filter should we check first? If the two probes cost about the same, we'd like to start with the filter that rejects more *roles*. That's a different question from how many actors survived. One busy actor can appear in hundreds of roles. And a Bloom filter lets some nonmembers through. We can do better than guessing: let's count.

The problem is, the static optimizer doesn't always know which filter will be more selective at runtime. Its cardinality estimates might be wrong. BuzzDB's solution is to monitor the actual effectiveness of each filter and reorder them periodically. This logic is found in `LookaheadInfoPassingManager::adaptFilterOrder`.

The `mayPass` method keeps track of how many tuples are checked against the filters for a given target table. This count is stored in `target_probe_counts`. Periodically—specifically, when the number of probes is a power of two, which can be checked efficiently with the bitwise trick `(target_probes & (target_probes - 1)) == 0`—it calls [`adaptFilterOrder` (lines 4715-4718)](#ch31-lookaheadinfopassingmanager-mayp-4708-4733).

The `adaptFilterOrder` function is the heart of the adaptation. It sorts the vector of `LipRuntimeFilter` objects based on their observed rejection rate.

```cpp
// In LookaheadInfoPassingManager::adaptFilterOrder
void adaptFilterOrder(std::vector<LipRuntimeFilter>& filters) {
    if (filters.size() < 2) {
        return;
    }
    // ... save old order ...
    orderFilters(filters);
    // ... check if order changed ...
}

// The comparison function used for sorting
static bool betterFilterOrder(const LipRuntimeFilter& left,
                              const LipRuntimeFilter& right) {
    // ... handle cases with zero probes ...
    if (left.rejectRate() != right.rejectRate()) {
        return left.rejectRate() > right.rejectRate();
    }
    // ... stable sort tie-breaking ...
}
```

Each `LipRuntimeFilter` object tracks `probes` (how many times it was checked) and `rejected` (how many times it returned false). The `rejectRate()` is simply `rejected / probes`. The `betterFilterOrder` comparator function sorts the filters in descending order of their rejection rate.

Let's trace how this works with a simple example. Suppose we have two filters, F1 (from `actors`) and F2 (from `movies`), applied to the `roles` table. Initially, they are in the arbitrary order [F1, F2].

Let's give the first few rows a chance to vote. The counters below are cumulative, and each fraction shows rejections divided by the number of times that filter was actually consulted.

| Before target row | F1 so far | F2 so far | Order for this row |
| ---: | :--- | :--- | :--- |
| 1 | No probes | No probes | F1, F2 |
| 2 | 0/1 | 1/1 | F2, F1 |
| 4 | 0/2 | 2/3 | F2, F1 |

Row 1 passes F1 and fails F2. Before we even touch row 2, F2 moves to the front. Suppose it rejects row 2 outright. F1 never sees that row. Row 3 passes both filters. By the time row 4 arrives, F2 has seen three rows and F1 only two.

The next chances to reorder come just before rows 8, 16, 32, and so on. At row 1024 we have evidence from the first 1023 rows, not a freshly completed batch of 1024. As the stream gets longer, we spend less and less of our time rearranging the furniture.

### The Payoff: Achieving Plan Robustness

Our three-table example has done its job. Let's put it aside and look at the larger query in `runImdbLookaheadInfoPassing`. In v104, the rows we're looking for involve U.S. production companies, movies, ratings, and release dates. The query refers to nine tables counting both aliases of `info_type`. There isn't an `actors` table hiding in the plan.

The driver lets us run two little races:

1.  **Written order, without and with LIP.** Keep the join order fixed. How much work can a Bloom filter save us before the rows reach a join?
2.  **Cascades, without and with LIP.** Let the optimizer choose a plan first. If an index already keeps most of the unwanted rows out, how much is left for a filter to do?

Compare `rows` across all four runs. Rejecting a million candidates early would be a poor bargain if we lost a single answer. Next, look at `early_rejections`. That's a count of work avoided, not a time saving. The driver reports `filter_build` separately, so include it with `elapsed` when deciding whether the filters paid for themselves.

This is what we mean by **plan robustness**. If a poor join order leaves a lot of unnecessary work on the table, LIP can rescue some of it without changing the order. If the plan was already doing very little unnecessary work, we may have just paid to build a very handsome collection of Bloom filters.

---

#### Check Your Understanding

**Problem:**

You are running a star-join query on a data warehouse. The fact table, `sales`, has 1 billion (10⁹) rows. You are joining it with two dimension tables: `products` and `stores`.

- The `WHERE` clause on the `products` table is highly selective and is expected to match only 1% of the products.
- The `WHERE` clause on the `stores` table is less selective and is expected to match 50% of the stores.

The query optimizer, due to bad statistics, chooses a plan that scans the entire `sales` table first before joining with the dimension tables. Assume that Lookahead Information Passing is enabled and that the Bloom filters it creates are perfect (i.e., they have a 0% false positive rate). Assume sales are spread uniformly over the product and store keys, and the two tests are independent.

1.  Without LIP, how many rows will be fed from the `sales` table scan into the first join operator?
2.  With LIP enabled, and assuming the system has adapted to apply the most selective filter first, how many rows will be fed from the `sales` table scan into the first join operator?
3.  By what factor did LIP reduce the number of rows processed by the join?

**Solution:**

1.  Without LIP, the plan executes a full table scan on `sales`. The entire table is read and sent to the join operator.
    -   Rows processed: **1,000,000,000**

2.  With LIP, two Bloom filters are created. The `products` filter has a selectivity of 1% (it passes 1% of rows), and the `stores` filter has a selectivity of 50%. The adaptive mechanism will apply the more selective `products` filter first.
    -   Rows after `products` filter: `1,000,000,000 * 0.01 = 10,000,000`
    -   These 10 million rows are then checked against the `stores` filter.
    -   Rows after `stores` filter: `10,000,000 * 0.50 = 5,000,000`
    -   Total rows passed to the join operator: **5,000,000**

3.  The reduction factor is the ratio of the rows processed without LIP to the rows processed with LIP.
    -   Factor = `1,000,000,000 / 5,000,000 = 200`
    -   LIP reduced the amount of data entering the expensive join pipeline by a factor of **200**. Reversing the filters would send the same five million rows to the join. What changes is how many rows need a second probe: ten million with products first, five hundred million with stores first.

## UDF-Aware Optimization: Seeing Inside the Black Box

Database systems are not just for storing and retrieving data; they are powerful platforms for computation. One of the most flexible features for extending this computational power is the User-Defined Function, or UDF. UDFs allow developers to encapsulate complex business logic, custom calculations, or data transformations directly within the database, making them callable from any SQL query. Imagine a function `calculate_sales_tax(state, amount)` or `is_premium_customer(customer_id)`. These functions hide complexity and promote code reuse, which are hallmarks of good software engineering.

This convenience, however, has historically come at a steep price. To the query optimizer, a UDF is a complete mystery—an opaque black box. When the optimizer encounters a predicate like `WHERE is_premium_customer(c.id)`, it has no insight into what that function actually *does*. How expensive is it to run? Will it return `true` for 1% of customers or 99% of them? Does it read from other tables? Does it launch nuclear missiles? The optimizer has no way to know.

A cost-based optimizer can still use a default estimate for an unfamiliar function. It might even move the test closer to the scan if it knows that doing so is safe. What it cannot see inside an opaque lookup is the other table involved. How can we ask it to choose a join order for a table it doesn't know is there?

Source excerpts:

#### `UdfPredicateClause` in `105-buzzdb.cpp:4081-4085` <a id="ch31-udfpredicateclause-4081-4085"></a>

The struct used by the parser to represent a UDF call in a WHERE clause before it is rewritten by the optimizer.

```cpp {4082-4083}
4081	struct UdfPredicateClause {
4082	    std::string function_name;
4083	    ColumnRef argument;
4084	    std::string value_text;
4085	};
```

#### `QueryRewriter` in `105-buzzdb.cpp:4577-4616` <a id="ch31-queryrewriter-4577-4616"></a>

The `inlineScalarUdfs` method shows how a UDF predicate is rewritten into an equivalent set of standard JOIN and FILTER clauses, making it transparent to the optimizer.

```cpp {4587,4601,4606,4614}
4577	public:
4578	    explicit QueryRewriter(Catalog& catalog) : catalog(catalog) {}
4579	
4580	    QueryComponents inlineScalarUdfs(QueryComponents components) {
4581	        for (const auto& predicate : components.udf_predicates) {
4582	            auto udf = udf_catalog.lookup(predicate.function_name);
4583	            const auto& lookup_table = catalog.getTable(udf.lookup_table);
4584	
4585	            std::string alias = freshAlias(components, udf.default_alias);
4586	            TableRefId lookup_ref_id = nextTableRefId(components);
4587	            components.table_refs.push_back({
4588	                lookup_ref_id,
4589	                lookup_table.table_id,
4590	                udf.lookup_table,
4591	                alias
4592	            });
4593	
4594	            size_t lookup_key_column = static_cast<size_t>(
4595	                lookup_table.schema.getColumnIndex(udf.lookup_key_column)
4596	            );
4597	            size_t return_column = static_cast<size_t>(
4598	                lookup_table.schema.getColumnIndex(udf.return_column)
4599	            );
4600	
4601	            components.joins.push_back({
4602	                lookup_ref_id,
4603	                predicate.argument,
4604	                {lookup_ref_id, lookup_key_column}
4605	            });
4606	            components.filters.push_back({
4607	                {lookup_ref_id, return_column},
4608	                FieldParser::parseValue(
4609	                    lookup_table.schema.columns[return_column].type,
4610	                    predicate.value_text
4611	                )
4612	            });
4613	        }
4614	        components.udf_predicates.clear();
4615	        return components;
4616	    }
```

#### `OpaqueScalarUdfPredicate` in `105-buzzdb.cpp:4787-4818` <a id="ch31-opaquescalarudfpredicate-4787-4818"></a>

The implementation of the 'black box' UDF execution path. This operator calls the UDF for every row, demonstrating the non-optimized, tuple-at-a-time approach.

```cpp {4804,4810-4812}
4787	class OpaqueScalarUdfPredicate : public IPredicate {
4788	private:
4789	    const OpaqueScalarUdfEvaluator& evaluator;
4790	    std::vector<OpaqueUdfPredicateBinding> bindings;
4791	    OpaqueUdfExecutionStats& stats;
4792	
4793	public:
4794	    OpaqueScalarUdfPredicate(
4795	            const OpaqueScalarUdfEvaluator& evaluator,
4796	            std::vector<OpaqueUdfPredicateBinding> bindings,
4797	            OpaqueUdfExecutionStats& stats)
4798	        : evaluator(evaluator),
4799	          bindings(std::move(bindings)),
4800	          stats(stats) {}
4801	
4802	    bool check(const std::vector<std::unique_ptr<Field>>& tupleFields) const override {
4803	        stats.candidate_rows++;
4804	        for (const auto& binding : bindings) {
4805	            if (binding.argument_offset >= tupleFields.size()) {
4806	                throw std::runtime_error(
4807	                    "Opaque scalar UDF argument offset out of range."
4808	                );
4809	            }
4810	            if (!evaluator.matches(binding,
4811	                                   *tupleFields[binding.argument_offset])) {
4812	                return false;
4813	            }
4814	        }
4815	        stats.passed_rows++;
4816	        return true;
4817	    }
4818	};
```

The optimizer gets another chance after inlining ([`runImdbScalarUdfInlining` (lines 9129-9164)](#ch31-runimdbscalarudfinlining-9110-9164)). Compare the two row counts in [`runImdbScalarUdfInlining` (lines 9123-9177)](#ch31-runimdbscalarudfinlining-9119-9184).

#### `imdb_udf_query` in `105-buzzdb.cpp:8997-9013` <a id="ch31-imdb-udf-query-8997-9013"></a>

The example IMDB query that uses the `info_type_name` scalar UDF, which serves as the basis for the UDF inlining demonstration.

```cpp {9006}
8997	const std::string imdb_udf_query =
8998	    "PROJECT {mc.company_id}, {miidx.info}, {mi.info}, {t.title} "
8999	    "FROM info_type AS it "
9000	    "JOIN movie_info_idx AS miidx ON {it.id} = {miidx.info_type_id} "
9001	    "JOIN movie_companies AS mc ON {miidx.movie_id} = {mc.movie_id} "
9002	    "JOIN movie_info AS mi ON {mc.movie_id} = {mi.movie_id} "
9003	    "JOIN title AS t ON {mi.movie_id} = {t.id} "
9004	    "JOIN kind_type AS kt ON {t.kind_id} = {kt.id} "
9005	    "JOIN company_type AS ct ON {mc.company_type_id} = {ct.id} "
9006	    "WHERE info_type_name({mi.info_type_id}) = release_dates "
9007	    "AND {ct.kind} = production_companies "
9008	    "AND {it.info} = rating "
9009	    "AND {kt.kind} = movie "
9010	    "AND {mi.movie_id} = {miidx.movie_id} "
9011	    "AND {mi.movie_id} = {mc.movie_id} "
9012	    "AND {miidx.movie_id} = {mc.movie_id} "
9013	    "ORDER BY {t.id}";
```

This section explores how a modern database system can overcome this limitation. We will see how BuzzDB's query rewriter can peer inside certain types of UDFs, understand their logic, and transform them into standard relational algebra. This process, sometimes called "algebrization" or "UDF inlining," converts the optimizer's blind spot into a clear window of opportunity. By replacing the opaque function call with equivalent joins and filters, the rewriter makes the UDF's logic a first-class citizen that the main Cascades optimizer can reason about, reorder, and aggressively optimize, often leading to performance improvements of several orders of magnitude.

### The Problem: The Optimizer's Blind Spot

Let's consider a concrete example from the IMDB dataset used throughout this book. Suppose we want to find information about movies, but we need to filter them based on a specific type of metadata, such as their release dates. The `movie_info` table stores metadata, and it has a column `info_type_id` that is a foreign key to the `info_type` table. The `info_type` table maps these integer IDs to human-readable strings like 'rating', 'plot', or 'release dates'.

To make queries more readable, a database administrator might define a UDF, `info_type_name(id)`, which takes an `info_type_id` and returns the corresponding name. A query could then use a very intuitive predicate:

```sql
...
WHERE info_type_name(mi.info_type_id) = 'release_dates'
...
```

This is clean and expresses the user's intent perfectly. But for the optimizer, it's a nightmare. The `imdb_udf_query` in BuzzDB contains exactly this kind of predicate. When the parser processes this query, it represents the UDF call in a dedicated structure, [`UdfPredicateClause` (lines 4081-4084)](#ch31-udfpredicateclause-4081-4085).

This struct captures the essential information: the function's name (`info_type_name`), its argument (a reference to the `mi.info_type_id` column), and the value it's being compared against (`release_dates`). Notice what's missing: there is no information here about *how* the function works. It's just a name and some parameters. This is the "black box" materialized in a data structure.

Because the optimizer cannot see inside this box, it must make the most conservative assumptions possible.

1.  **Cost:** The optimizer has no idea how expensive the function is. It might be a simple arithmetic operation, or it might be a complex simulation that takes seconds to run. Lacking information, most systems assign a fixed, arbitrary high cost to UDFs to discourage plans that call them frequently.
2.  **Selectivity:** The optimizer cannot guess what percentage of rows will satisfy the predicate. A good guess is crucial for choosing the right join algorithms and ordering for the rest of the query. Is `info_type_name(...) = 'release_dates'` a very selective filter that will eliminate 99.9% of rows, or is it a common value that will let most rows pass? Without knowing the function's logic or the data distribution of its output, the optimizer is forced to use a default, often inaccurate, heuristic—a magic number like 10% or 33%.
3.  **Reordering:** Since the function's behavior is unknown, the optimizer cannot safely reorder it. It can't push the predicate down the plan tree to filter rows earlier, because the function might depend on columns that are only available after a join. It can't use an index to satisfy the predicate, because an index on `mi.info_type_id` stores integer IDs, and the optimizer has no way of knowing which ID corresponds to the string `'release_dates'`.

The result is a rigid and inefficient execution strategy. The optimizer will construct a plan that computes the full join result leading up to the filter, and then, for every single tuple produced, it will invoke the UDF. This tuple-at-a-time execution model is one of the slowest ways to process data in a database system.

### The Slow Path: Opaque, Per-Row Execution

When BuzzDB's optimizer is configured to treat UDFs as opaque, it generates a physical plan that includes an `OpaqueScalarUdfPredicate`. This operator is the embodiment of the "slow path." It sits in the plan tree like a toll booth, stopping every row that comes its way to execute the UDF and check the result. Let's examine its implementation to understand the performance consequences.

The core logic resides in the [`check` (lines 4787-4816)](#ch31-opaquescalarudfpredicate-4787-4818) method, which is called by the query executor for each input row.

The behavior is simple and direct. For each tuple represented by `tupleFields`:

1.  `stats.candidate_rows++`: A counter is incremented. This tells us exactly how many rows are being fed into the UDF filter.
2.  `evaluator.matches(...)`: The `evaluator` object is called. This is the component that contains the actual logic for the UDF. It extracts the argument value from the current tuple (e.g., the integer value of `mi.info_type_id`) and executes the function. If the function's return value does not match the required value (e.g., `'release_dates'`), `matches` returns `false`.
3.  `return false`: If the UDF predicate is not satisfied, the `check` method immediately returns `false`, and the current row is discarded.
4.  `stats.passed_rows++`: If the loop completes (meaning all UDF predicates on this tuple passed), another counter is incremented.
5.  `return true`: The method returns `true`, and the row is allowed to continue to the next operator in the plan.

There's a useful distinction hiding in the counters printed by `runImdbScalarUdfInlining`. Suppose a hundred rows reach a single UDF predicate and only six pass. We've made a hundred function calls, but we haven't scanned `info_type` a hundred times. The evaluator in v105 builds a lookup cache on first use. The remaining calls probe that cache.

Why bother optimizing a cached lookup? Because the fastest way to handle the other 94 rows might be to avoid fetching them in the first place.

### The Solution: Rewriting UDFs as Joins

BuzzDB knows something quite specific about `info_type_name`: it's a lookup in a table. The `QueryRewriter` can expose that table to the optimizer before the search begins. This is a small, concrete example of UDF inlining, not a general compiler for arbitrary function bodies.

The `QueryRewriter::inlineScalarUdfs` method is the engine of this transformation. It takes the initial `QueryComponents` struct, which contains the parsed representation of the query, and returns a new, modified version. Let's trace its execution for our `info_type_name` UDF.

The method begins by iterating over all `UdfPredicateClause` instances found by the parser (see [`QueryRewriter`, lines 4580-4615](#ch31-queryrewriter-4577-4616)).

Inside the loop, the rewriter performs a series of surgical modifications to the `QueryComponents`.

**Step 1: Look Up the UDF Definition** ([lines 4582-4583](#ch31-queryrewriter-4577-4616)).

The first step is to consult a special `ScalarUdfCatalog`. This catalog stores metadata about UDFs that are known to be "inlinable." For `info_type_name`, the catalog contains the crucial information the optimizer was missing: this function is not arbitrary code, but a simple key-value lookup. It's equivalent to a `SELECT info FROM info_type WHERE id = ?`. The catalog entry for `info_type_name` would specify:
*   `lookup_table`: `info_type`
*   `lookup_key_column`: `id`
*   `return_column`: `info`
*   `default_alias`: `it_udf`

There's a promise behind that word *key*. Suppose two rows in `info_type` have the same `id`, and both say `release_dates`. The scalar cache stores one value per ID, with a later entry replacing an earlier one. A join would produce two matches for the same movie row. We've just doubled part of the answer. For this rewrite we need unique lookup keys and matching behavior when a key is absent. Here a cache miss makes the predicate false, just as an inner join with no match drops the row.

With this metadata, the rewriter now knows everything it needs to translate the function call into a join.

**Step 2: Add the Lookup Table to the Query**

The UDF's logic involves reading from the `info_type` table. To make this explicit, the rewriter must add `info_type` to the query's `FROM` clause (see [`QueryRewriter`, lines 4585-4591](#ch31-queryrewriter-4577-4616)).

This code block generates a new, unique alias for the table (e.g., `it_udf`) to prevent conflicts with other tables in the query. It then adds a new `TableRef` to the `components.table_refs` vector. The query now logically contains `... FROM movie_info mi, ..., info_type AS it_udf`.

**Step 3: Add a Join Clause**

Adding a table to the `FROM` clause creates a cross product unless we specify how it connects to the other tables. The rewriter must now add a join condition that links the UDF's argument to the lookup table's key (see [`QueryRewriter`, lines 4601-4604](#ch31-queryrewriter-4577-4616)).

This creates a new `JoinClause`. It connects the original UDF argument (`predicate.argument`, which refers to `mi.info_type_id`) with the key column of the newly added table (`lookup_key_column`, which is `it_udf.id`). This single struct is the relational equivalent of passing an argument to the function. The query now effectively contains `... JOIN info_type AS it_udf ON mi.info_type_id = it_udf.id`.

**Step 4: Add a Filter Clause**

The original predicate was not just a function call; it was a comparison: `info_type_name(...) = 'release_dates'`. The rewriter translates this comparison into a standard `WHERE` clause on the lookup table's return column (see [`QueryRewriter`, lines 4606-4610](#ch31-queryrewriter-4577-4616)).

This code adds a new `FilterClause` to the `components.filters` vector. The filter applies to the `return_column` (`it_udf.info`) and compares it to the value from the original predicate (`'release_dates'`). The query now contains the final piece of the puzzle: `... WHERE it_udf.info = 'release_dates'`.

**Step 5: Remove the Original UDF Predicate**

Finally, the rewriter cleans up by removing the original, opaque UDF predicate (see [`QueryRewriter`, line 4614](#ch31-queryrewriter-4577-4616)).

The black box is gone, completely replaced by standard, transparent relational clauses.

Let's visualize the transformation of the `QueryComponents` struct.

**Before Inlining:**
*   `table_refs`: Contains `movie_info AS mi`, `title AS t`, etc. Does **not** contain a second reference to `info_type`.
*   `joins`: Contains the original joins from the query.
*   `filters`: Contains filters like `{ct.kind} = production_companies`.
*   `udf_predicates`: Contains one entry: `{ function_name: "info_type_name", argument: "mi.info_type_id", value_text: "release_dates" }`.

**After Inlining:**
*   `table_refs`: Now also contains `{ id: ..., table_name: "info_type", alias: "it_udf" }`.
*   `joins`: Now also contains a join between `mi.info_type_id` and `it_udf.id`.
*   `filters`: Now also contains a filter where `it_udf.info` must equal `'release_dates'`.
*   `udf_predicates`: Is now **empty**.

The `runImdbScalarUdfInlining` test confirms this transformation:

```text
Froid-style rewrite:
  added JOIN info_type AS it_udf ON mi.info_type_id = it_udf.id
  added filter it_udf.info = release_dates
  tables after inlining=8, scalar UDF predicates=0
```

With that key constraint in place, we've expressed the same test in a language Cascades understands: tables, joins, and filters.

### Unlocking the Optimizer's Power

The query rewriter's work is done, but the real magic is about to begin. The transformed `QueryComponents` are now fed to the main Cascades optimizer, which can finally bring its full power to bear on the logic that was previously hidden inside the UDF.

The new join and filter are no different from any others in the query. This means the optimizer can:

1.  **Estimate Costs and Selectivities:** The optimizer can now consult the system catalog for statistics on the `info_type` table. It can ask questions like:
    *   How many rows are in `info_type`? (It's a very small table).
    *   What is the data distribution of the `info` column? How many distinct values are there?
    *   Specifically, what is the frequency of the value `'release_dates'`?

    The catalog will report that `'release_dates'` is just one of many possible info types, making the new filter `it_udf.info = 'release_dates'` highly selective. The optimizer now knows that this condition will eliminate a vast majority of the rows from `info_type`, a critical piece of information for cost-based optimization.

2.  **Explore Join Orders:** The original query involved a complex multi-way join. With the opaque UDF, the lookup table wasn't available for join ordering. Now, the join with `it_udf` and its associated filter is just another participant in the join-ordering problem. The optimizer's search algorithm will explore dozens or hundreds of different join permutations. It might discover that the most efficient plan is to start with the `info_type` table, apply the highly selective filter for `'release_dates'` (which immediately reduces the data to a single row), and then use that single row to probe the other, much larger tables. Pushing a selective filter to be executed as early as possible is one of the most fundamental heuristics in query optimization.

3.  **Choose Physical Implementations:** Most importantly, the optimizer can now consider using indexes to satisfy the new join and filter. The `movie_info` table in the IMDB schema has an index on the `info_type_id` column. Before, this index was useless for the UDF predicate. Now, it's a gold mine. The optimizer can generate a plan that uses a fast index lookup.

Let's contrast the abstract shape of the execution plans before and after inlining.

**Before Inlining (Opaque UDF):**

Here's one possible shape. The opaque predicate can run as soon as its argument is available, but it can't supply a lookup key for an index probe into `movie_info`.

```
          HashJoin(...)
           /         \
         ...        Filter(info_type_name(...) = 'release_dates')
                       |
                    Scan(movie_info)
```

**After Inlining (Optimized Plan):**

The optimizer has the freedom to find a much better plan. It can use the new filter on `info_type` to drive the entire query, using an index to efficiently find the matching `movie_info` rows.

```
          IndexNestedLoopJoin
             /             \
   Filter(info =            Index probe on
     'release_dates')       movie_info.info_type_id
          |
   Scan(info_type AS it_udf)
```

Now the little table can go first. Each matching `info_type` row gives us an ID to probe in `movie_info`. Whether that's cheaper than a scan depends on how many movie rows we fetch and where they live.

### The Payoff: From Black Box to First-Class Citizen

The `runImdbScalarUdfInlining` driver gives us two plans for the same question. Before comparing their prices, read the line near the end of the output labeled `row-count check`. A mismatch ends the experiment right there. A match is encouraging, but two answers of the same length needn't contain the same rows. For a stronger check, compare the projected rows, including duplicates.

Now read the output in three passes:

| Question | Where to look |
| :--- | :--- |
| What did the optimizer expect? | Compare estimated costs and the access paths in the two plan trees. |
| What work disappeared? | Compare candidate rows and function calls in the opaque plan with the join and filter in the rewritten plan. |
| Did we save time? | Compare the two execution times on the same data, repeating the runs under comparable cache conditions. |

The inlined plan reports zero UDF calls. Wonderful! Have we made the lookup free? Of course not. The join still has to establish which IDs mean `release_dates`. The gain is that we can now do that work *before* we visit the movies, and the optimizer gets to decide whether that's a good idea.

---

#### Check Your Understanding

1.  **Problem:** A company's product database has a UDF `get_category_name(cat_id)` that is defined as `SELECT name FROM categories WHERE id = cat_id`. An analyst writes the following query to find all electronic products:
    ```sql
    SELECT p.name, p.price
    FROM products AS p
    WHERE get_category_name(p.category_id) = 'Electronics';
    ```
    Assuming `categories.id` is unique and a missing category fails the test, rewrite the query to inline the UDF. What would change if two categories shared an ID?

2.  **Design Question:** The UDF inlining mechanism in BuzzDB relies on a `ScalarUdfCatalog` that stores metadata about which UDFs are simple table lookups. What are the advantages and disadvantages of this catalog-based approach compared to a system that tries to parse and analyze the SQL or procedural code inside *any* UDF to determine if it can be inlined?

## Conclusion: The Evolving Optimizer

A classic cost-based optimizer operates like a fortune teller, gazing into a crystal ball of table statistics to predict the cheapest path through a vast universe of possible query plans. It makes its best guess before a single row is ever processed. For decades, this model of static, ahead-of-time optimization has been the bedrock of relational database performance. When the statistics are accurate and the query patterns are predictable, it works remarkably well.

But what happens when the crystal ball is cloudy? Cardinality estimates, which are the foundation of cost models, can be notoriously inaccurate. They might be stale, or they might fail to capture complex correlations between data columns. Furthermore, modern applications increasingly push complex logic into the database using User-Defined Functions (UDFs), effectively hiding crucial details from the optimizer behind an opaque interface. A query plan built on faulty assumptions can lead to disastrous performance, turning a sub-second query into one that runs for hours.

To deliver robust performance on complex, real-world analytical workloads, modern database systems have evolved beyond purely static optimization. They employ techniques that either expand the optimizer's knowledge at compile-time or adapt to reality at runtime. This chapter explored two such approaches implemented in BuzzDB: UDF-aware optimization through inlining and adaptive query processing through Lookahead Information Passing.

Source excerpts:

#### `runImdbLookaheadInfoPassing` in `104-buzzdb.cpp:8955-8988` <a id="ch31-runimdblookaheadinfopassing-8955-8988"></a>

The driver reports the cost of building the filters alongside execution time and the number of early rejections for each plan.

```cpp {8964,8968,8977,8981}
8955	    std::cout << "\nExecuted plans:" << std::endl;
8956	    std::cout << "  written order, without LIP: rows="
8957	              << written_without_lip.result.row_count
8958	              << ", elapsed="
8959	              << formatEstimate(written_without_lip.elapsed_seconds)
8960	              << " seconds" << std::endl;
8961	    std::cout << "  written order, with LIP:    rows="
8962	              << written_with_lip.result.row_count
8963	              << ", filter_build="
8964	              << formatEstimate(written_filter_elapsed.count())
8965	              << " seconds, elapsed="
8966	              << formatEstimate(written_with_lip.elapsed_seconds)
8967	              << " seconds, early_rejections="
8968	              << written_lip_manager.rejectedTuples() << std::endl;
8969	    std::cout << "  Cascades, without LIP:      rows="
8970	              << cascades_without_lip.result.row_count
8971	              << ", elapsed="
8972	              << formatEstimate(cascades_without_lip.elapsed_seconds)
8973	              << " seconds" << std::endl;
8974	    std::cout << "  Cascades, with LIP:         rows="
8975	              << cascades_with_lip.result.row_count
8976	              << ", filter_build="
8977	              << formatEstimate(cascades_filter_elapsed.count())
8978	              << " seconds, elapsed="
8979	              << formatEstimate(cascades_with_lip.elapsed_seconds)
8980	              << " seconds, early_rejections="
8981	              << cascades_lip_manager.rejectedTuples() << std::endl;
8982	
8983	    std::cout << "\nTakeaway: Lookahead Information Passing adds runtime"
8984	              << " Bloom filters to an existing physical plan. It helps most"
8985	              << " when the chosen order would otherwise scan many tuples"
8986	              << " before reaching selective joins. An indexed Cascades plan"
8987	              << " may already avoid much of that work.\n";
8988	}
```

#### `runImdbScalarUdfInlining` in `105-buzzdb.cpp:9119-9184` <a id="ch31-runimdbscalarudfinlining-9119-9184"></a>

The driver reports how many rows reached the opaque function and how often it was called. The rewrite removes those per-row calls.

```cpp {9124,9170,9174}
9119	    std::cout << "\nExecuted opaque UDF plan:" << std::endl;
9120	    std::cout << "  rows=" << opaque_executed.result.row_count
9121	              << ", elapsed=" << formatEstimate(opaque_executed.elapsed_seconds)
9122	              << " seconds" << std::endl;
9123	    std::cout << "  UDF candidate rows=" << opaque_udf_stats.candidate_rows
9124	              << ", function calls=" << opaque_udf_stats.function_calls
9125	              << ", rows after UDF=" << opaque_udf_stats.passed_rows
9126	              << ", cached lookup rows=" << opaque_udf_stats.cache_entries
9127	              << std::endl;
    ...
9166	    std::cout << "\nExecuted inlined plan:" << std::endl;
9167	    std::cout << "  rows=" << executed.result.row_count
9168	              << ", elapsed=" << formatEstimate(executed.elapsed_seconds)
9169	              << " seconds" << std::endl;
9170	    std::cout << "  UDF function calls=0" << std::endl;
9171	    std::cout << "  row-count check: opaque="
9172	              << opaque_executed.result.row_count
9173	              << ", inlined=" << executed.result.row_count
9174	              << (opaque_executed.result.row_count == executed.result.row_count
9175	                      ? " (match)"
9176	                      : " (DIFFER)")
9177	              << std::endl;
9178	
9179	    std::cout << "\nTakeaway: the scalar UDF is no longer a black-box"
9180	              << " per-row function call. Inlining exposes info_type as"
9181	              << " a normal table, so Cascades can cost it, reorder it, and"
9182	              << " use the movie_info.info_type_id index instead of scanning"
9183	              << " movie_info and calling the function for every row.\n";
9184	}
```

### Reacting vs. Expanding: Two Paths to Robustness

The experiments differ in when we learn enough to avoid a lookup.

With Lookahead Information Passing, BuzzDB builds Bloom filters from the data at hand. It can change the order of the checks as rows go by. The join order stays put.

With UDF inlining, the useful discovery comes earlier. Given a unique lookup key, `inlineScalarUdfs` can turn the lookup hidden in `info_type_name` into a join with `info_type` and a filter. Cascades can then consider starting with the dictionary and probing the index on `movie_info.info_type_id`. Caching the function's answers wouldn't have made that plan visible.

| Feature | Adaptive Query Processing (LIP) | UDF-Aware Optimization (Inlining) |
| :--- | :--- | :--- |
| **When it acts** | During query execution | During query compilation/optimization |
| **Primary Goal** | Discard rows that cannot match a later join | Make more plans available to the optimizer |
| **Mechanism** | Test keys against Bloom filters at runtime | Rewrite the logical query to expose the lookup |
| **What stays the same** | The chosen join order | The result of the original expression |

### The Future of Optimization

An executor that counts the rows leaving a join could ask the optimizer to plan the remaining joins again. The value of that count depends on when it arrives. Halfway through a long query it might save us minutes. After the last expensive join it's mostly useful for the next run.

> **Check Your Understanding**
>
> 1.  Consider a query where the optimizer's cardinality estimates are perfect, and it produces the true optimal join order. Would you expect Lookahead Information Passing (LIP) to provide a significant performance boost? Why or why not?
> 2.  Imagine a UDF that performs a complex, non-SQL-expressible calculation (e.g., a machine learning model inference) without accessing any other database tables. Would UDF inlining, as implemented in BuzzDB, be applicable or effective? Explain.

Our first sales report would be a poor candidate for all this machinery. Seven sales, four products. By the time we'd gathered enough statistics to choose a plan, we could have printed the totals.

Product 1 came to 300, as you may remember. If the eighth sale is another 25 for product 1, the next report ought to say 325. We can get that answer by scanning a file, looking up a running total in a hash table, or adding a column of figures a batch at a time.

In Chapter 1, entering that eighth sale meant editing `main`. By now we can change our minds about how to run the whole report without troubling the cashier again.

## Key Terms

### Learning during execution

**Adaptive query processing.** Revising execution decisions using observations from the running query. Changing filter order can change the amount of work while preserving every output row.

**Lookahead information passing (LIP).** Using information from a join's other inputs to reject candidates early. [`mayPass`](#ch31-lookaheadinfopassingmanager-mayp-4708-4733) can stop at the first definite miss.

**Bloom filter.** A compact membership test. With all build keys inserted and the same hashes on both sides, a negative rules a key out; a positive still needs verification.

**Observed rejection rate.** Rejections divided by probes of that filter. A filter late in [the order](#ch31-lookaheadinfopassingmanager-adap-4772-4788) sees only the rows earlier filters admitted.

### Looking inside a function

**User-defined function (UDF).** Application code called by a query. An [opaque function](#ch31-opaquescalarudfpredicate-4787-4818) can hide both the cost of its work and the data it reads.

**Inlining.** Exposing a function's computation to the optimizer. A [rewrite](#ch31-queryrewriter-4577-4616) can make a hidden lookup visible, but must preserve its handling of missing and repeated keys.

**Bag semantics.** The number of copies of each result matters. A rewrite can return all the right distinct values and still return the wrong answer.

## Exercises

### A false positive at the cinema

Use an eight-bit filter with just one hash, the remainder modulo eight. Insert build keys `[2, 10, 10, 5]`. Probe with `[2, 18, 5, 7, 10]`. An exact equality join follows the filter and retains duplicates.

1. List the set bits, the admitted probe keys, and the false positives. How many joined pairs survive the exact test?
2. If exact verification compares each admitted key with every build row, how many comparisons did the filter save? Why can't a bit tell us how many copies of 10 to emit?

### Changing the order midstream

Filters A and B start in that order. For eight rows their outcomes (A, B) are `(1,0), (1,0), (0,1), (1,1), (1,0), (0,1), (1,0), (1,1)`. Zero rejects the row immediately. Before rows 1, 2, 4, and 8, rank by cumulative rejection fraction among actual probes, highest first. Untested filters go last; break ties in favor of A.

1. Trace the tests made on each row. Compare the number of probes with fixed order A then B. Which rows survive?
2. If A costs one unit and B costs five, reprice both traces. What is missing from a policy that ranks filters only by rejection rate?

### A function that returns one answer

A scalar lookup builds a dictionary from `(7, drama), (7, comedy), (9, comedy)` in that order. The last entry for each ID wins. A missing ID fails the test. The input IDs are `[7, 9, 7, 8]`.

1. Compare filtering for drama with joining to every matching dictionary row and keeping drama. List both output bags. Repeat for comedy.
2. Give a constraint on the dictionary that makes the rewrite safe for this equality test. If duplicates are legal, what ordering information would the rewrite need?

## Recommended Papers

### Changing a route while rows are in flight

[Eddies: Continuously Adaptive Query Processing](https://doi.org/10.1145/342009.335420)

Ron Avnur and Joseph M. Hellerstein. *SIGMOD*, 2000.

Compare choosing the next operator for a tuple with BuzzDB's periodic filter reordering. What information can one decision use that the other lacks?

### The work behind a scalar call

[Froid: Optimization of Imperative Programs in a Relational Database](https://www.vldb.org/pvldb/vol11/p432-ramachandra.pdf)

Karthik Ramachandra et al. *Proceedings of the VLDB Endowment*, 2017.

Find a function whose translation exposes relational work. Which assumptions would you check before applying a similar translation to the movie dictionary?
