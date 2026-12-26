# Chapter 13: Aggregation and Set-Oriented Execution

Consider a program for totaling sales by region. Once it has added the amount of a sale to the proper sum it can forget the sale altogether. When can it forget the sum?

The answer depends on the order in which the sales arrive. We shall compare keeping a table of unfinished sums with arranging the input so that we can finish one group at a time. Much the same consideration arises in eliminating duplicates.

> #### What changed in BuzzDB?
>
> In [v024](../chapter07/chapter.md#ch7-hashindex-488-515) we obtained sums as we built the index. The [aggregate operator in v041](#ch13-hashaggregationoperator-open-986-1031) takes its records from another operator. Put a selection between it and the scan and we obtain sums for any subset the selection can describe.

## Aggregates and groups

The first two sales from the North region are for $12 and $8. On an itemized report we can print each sale as it comes in. On a regional summary the $20 is just a pencil mark until we've seen the rest of the sales.

There's room for that total in a single variable. The more interesting question is where the variable lives. Our query executor has been able to forget each row as soon as it prints it.

See [`executeQuery` (Chapter 12, lines 1048-1058)](../chapter12/chapter.md#ch12-buzzdb-executequery-1024-1058).

### What a selection can return

In the [`while` loop (Chapter 12, lines 1048-1057)](../chapter12/chapter.md#ch12-buzzdb-executequery-1024-1058), `selectOperator.next()` pulls as many rows from the scanner as it takes to find a match. The body of the loop prints the fields of that row. Nothing in the body survives into the next iteration.

That's a perfectly good arrangement for requests like these:
- "Find all employees earning over $100,000."
- "List all products in the 'Electronics' category."
- "Show me all user comments containing the word 'database'."

For the North's total we could keep a sum just outside the loop. For a report covering every region we'd have to look up the right sum on each iteration. If a sale from the South comes between two sales from the North, we need to have both totals handy.

### Aggregate functions

Totals, averages, and counts are examples of **aggregation**. An aggregate function takes a collection of values and returns a single result. Some familiar SQL aggregates are:

- `COUNT()`: Counts the number of rows.
- `SUM()`: Calculates the sum of values in a numeric column.
- `AVG()`: Calculates the average of values in a numeric column.
- `MIN()`: Finds the minimum value in a column.
- `MAX()`: Finds the maximum value in a column.

Using an aggregate function, we can answer the question "What is the total sales revenue for the North region?" with a straightforward SQL query:

```sql
SELECT SUM(amount)
FROM Sales
WHERE region = 'North';
```

This is a start, but it still only gives us one number. The real power comes when we combine aggregate functions with the `GROUP BY` clause. The `GROUP BY` clause instructs the database to first partition the rows of a table into groups based on the values in one or more columns, and then apply the aggregate function to each group independently.

This is the key to answering our analyst's most challenging question: "What is the total sales revenue for each region?"

```sql
SELECT region, SUM(amount)
FROM Sales
GROUP BY region;
```

This query tells the database:
1. Go through the `Sales` table.
2. For each row, look at the value in the `region` column.
3. Place all rows with the same region into the same bucket or group.
4. For each group, calculate the `SUM()` of the `amount` column.
5. Return one result row for each group, containing the region name and its calculated sum.

Trace this with a small example `Sales` table.

| product_id | region | amount |
| :--- | :--- | :--- |
| 101 | North | 150.00 |
| 102 | North | 200.00 |
| 101 | South | 120.00 |
| 103 | West | 300.00 |
| 102 | South | 250.00 |
| 101 | North | 100.00 |

Conceptually, the `GROUP BY region` clause partitions this data:

**Group: 'North'**
| product_id | region | amount |
| :--- | :--- | :--- |
| 101 | North | 150.00 |
| 102 | North | 200.00 |
| 101 | North | 100.00 |

**Group: 'South'**
| product_id | region | amount |
| :--- | :--- | :--- |
| 101 | South | 120.00 |
| 102 | South | 250.00 |

**Group: 'West'**
| product_id | region | amount |
| :--- | :--- | :--- |
| 103 | West | 300.00 |

Once the groups are formed, the `SUM(amount)` function is applied to each one.
- For 'North': `150.00 + 200.00 + 100.00 = 450.00`
- For 'South': `120.00 + 250.00 = 370.00`
- For 'West': `300.00`

The final result is a concise summary table, far more informative than a raw list of sales.

| region | SUM(amount) |
| :--- | :--- |
| North | 450.00 |
| South | 370.00 |
| West | 300.00 |

This process requires a fundamentally different kind of operator than `Scan` or `Select`. An aggregation operator cannot be a simple pipeline component that handles one tuple at a time. It must be a **blocking operator**. It needs to consume all of its input tuples to ensure it has formed the complete groups before it can produce its output. To do this, it must maintain state. For our `SUM` example, the operator might use an in-memory hash table where the keys are the region names ('North', 'South', 'West') and the values are the running totals.

Consider another example. Given a `Products` table, we want to find the average price for each product category.

**`Products` Table**
| product_id | category | price |
| :--- | :--- | :--- |
| 1 | Books | 15.00 |
| 2 | Books | 25.00 |
| 3 | Music | 12.50 |
| 4 | Tech | 499.99 |
| 5 | Music | 10.00 |
| 6 | Tech | 899.99 |
| 7 | Books | 20.00 |

The query `SELECT category, AVG(price) FROM Products GROUP BY category;` would produce the following result:

**Result**
| category | AVG(price) |
| :--- | :--- |
| Books | 20.00 |
| Music | 11.25 |
| Tech | 699.995 |

To compute an average, the aggregation operator needs to maintain *two* pieces of information for each group: a running sum and a running count. For the 'Books' category, as the operator processes the input, it would update its internal state:
1. Sees `(1, 'Books', 15.00)` -> State for 'Books': `{ sum: 15.00, count: 1 }`
2. Sees `(2, 'Books', 25.00)` -> State for 'Books': `{ sum: 40.00, count: 2 }`
3. Sees `(7, 'Books', 20.00)` -> State for 'Books': `{ sum: 60.00, count: 3 }`

The average is now `60.00 / 3 = 20.00`. For each unfinished group we keep the sum and the count. The number of such pairs depends on the number of groups, not on the number of rows already added.

> #### Check Your Understanding
>
> 1.  **State Management:** To compute `AVG(column)`, an aggregate operator needs to maintain a `sum` and a `count` for each group. What state would an operator need to maintain to compute `MIN(column)` and `MAX(column)` for each group?
> 2.  **Query Writing:** You are given a table `Employees(employee_id, name, department, salary)`. Write a SQL query to find the number of employees and the average salary for each department.
> 3.  **Conceptual:** In your own words, explain why an operator that implements `GROUP BY` is considered a "blocking" operator, while a `Select` (or `WHERE` clause) operator is a "non-blocking" or "streaming" operator.

Having established the need for aggregation, we now turn to the challenge of implementing it. How can we build an operator in BuzzDB that efficiently groups tuples and computes these summary statistics, moving beyond the simple pipeline we saw earlier?

## Hash aggregation

Consider the sum of `salary` for each `department` in `employees`. After reading any part of the file we require the following to be true: the entry for each department encountered so far is the sum of the salaries so far encountered for it.

An employee in a new department requires a new entry. Otherwise we add the salary to an old entry. Thus we have reduced grouping to a sequence of searches and occasional insertions. BuzzDB uses a hash table for the purpose.

#### `AggrFuncType, AggrFunc` in `41-buzzdb.cpp:929-934` <a id="ch13-aggrfunctype-aggrfunc-929-934"></a>

The enum and struct that define an aggregation operation, specifying the function (e.g., SUM) and the target attribute.

```cpp {929,932-933}
929	enum class AggrFuncType { COUNT, MAX, MIN, SUM };
930	
931	struct AggrFunc {
932	    AggrFuncType func;
933	    size_t attr_index; // Index of the attribute to aggregate
934	};
```

#### `HashAggregationOperator::FieldVectorHasher` in `41-buzzdb.cpp:943-979` <a id="ch13-hashaggregationoperator-fieldvec-943-979"></a>

The hash function for a grouping key consisting of a vector of `Field` objects in `std::unordered_map`.

```cpp {946,975,977}
943	    struct FieldVectorHasher {
944	        std::size_t operator()(const std::vector<Field>& fields) const {
945	            std::size_t hash = 0;
946	            for (const auto& field : fields) {
947	                std::hash<std::string> hasher;
948	                std::size_t fieldHash = 0;
949	
950	                // Depending on the type, hash the corresponding data
951	                switch (field.type) {
952	                    case INT: {
953	                        // Convert integer data to string and hash
954	                        int value = *reinterpret_cast<const int*>(field.data.get());
955	                        fieldHash = hasher(std::to_string(value));
956	                        break;
957	                    }
958	                    case FLOAT: {
959	                        // Convert float data to string and hash
960	                        float value = *reinterpret_cast<const float*>(field.data.get());
961	                        fieldHash = hasher(std::to_string(value));
962	                        break;
963	                    }
964	                    case STRING: {
965	                        // Directly hash the string data
966	                        std::string value(field.data.get(), field.data_length - 1); // Exclude null-terminator
967	                        fieldHash = hasher(value);
968	                        break;
969	                    }
970	                    default:
971	                        throw std::runtime_error("Unsupported field type for hashing.");
972	                }
973	
974	                // Combine the hash of the current field with the hash so far
975	                hash ^= fieldHash + 0x9e3779b9 + (hash << 6) + (hash >> 2);
976	            }
977	            return hash;
978	        }
979	    };
```

#### `HashAggregationOperator::updateAggregate` in `41-buzzdb.cpp:1068-1114` <a id="ch13-hashaggregationoperator-updateag-1068-1114"></a>

The helper function that applies an incoming tuple's value to the running aggregate state for a group, handling functions like SUM, MAX, MIN, and COUNT.

```cpp {1069-1070,1077,1084}
1068	    Field updateAggregate(const AggrFunc& aggrFunc, const Field& currentAggr, const Field& newValue) {
1069	        if (currentAggr.getType() != newValue.getType()) {
1070	            throw std::runtime_error("Mismatched Field types in aggregation.");
1071	        }
1072	
1073	        switch (aggrFunc.func) {
1074	            case AggrFuncType::COUNT: {
1075	                if (currentAggr.getType() == FieldType::INT) {
1076	                    // For COUNT, simply increment the integer value
1077	                    int count = currentAggr.asInt() + 1;
1078	                    return Field(count);
1079	                }
1080	                break;
1081	            }
1082	            case AggrFuncType::SUM: {
1083	                if (currentAggr.getType() == FieldType::INT) {
1084	                    int sum = currentAggr.asInt() + newValue.asInt();
1085	                    return Field(sum);
1086	                } else if (currentAggr.getType() == FieldType::FLOAT) {
1087	                    float sum = currentAggr.asFloat() + newValue.asFloat();
1088	                    return Field(sum);
1089	                }
1090	                break;
1091	            }
    ...
1102	            case AggrFuncType::MIN: {
1103	                if (currentAggr.getType() == FieldType::INT) {
1104	                    int min = std::min(currentAggr.asInt(), newValue.asInt());
1105	                    return Field(min);
1106	                } else if (currentAggr.getType() == FieldType::FLOAT) {
1107	                    float min = std::min(currentAggr.asFloat(), newValue.asFloat());
1108	                    return Field(min);
1109	                }
1110	                break;
1111	            }
1112	            default:
1113	                throw std::runtime_error("Unsupported aggregation function.");
1114	        }
```

### The aggregation operator

The `HashAggregationOperator` is the workhorse for `GROUP BY` queries in BuzzDB. When the query planner builds an execution tree, it places this operator at a point where it can consume a stream of tuples and emit a new, smaller stream of aggregated results. To do its job, the operator needs to be configured with two key pieces of information: which columns define the groups, and what calculations to perform on each group.

This configuration is provided when the operator is created. The grouping columns are specified as a list of attribute indexes, and the aggregation tasks are defined using a simple C++ struct, [`AggrFunc` (lines 929-933)](#ch13-aggrfunctype-aggrfunc-929-934).

This small structure captures the semantics of a SQL aggregate function. For a query like `SELECT department, SUM(salary) FROM employees GROUP BY department`, the planner would configure the `HashAggregationOperator` with:
- **Grouping Attributes**: An index pointing to the `department` column.
- **Aggregation Functions**: A list containing one `AggrFunc` where `func` is `AggrFuncType::SUM` and `attr_index` points to the `salary` column.

The central component of the `HashAggregationOperator`'s internal state is its hash table. In BuzzDB, this is an `std::unordered_map`. The map's key represents the grouping key, and its value holds the running state of all aggregate computations for that group. For a query grouping by one or more columns, the key is a `std::vector<Field>`, allowing for composite keys like `GROUP BY department, job_title`. The value is also a `std::vector<Field>`, where each element corresponds to the intermediate state of one of the requested aggregate functions. For example, if the query is `SELECT department, COUNT(*), SUM(salary) ...`, the value vector for the "Engineering" group might look like `{ Field(25), Field(2750000) }`, representing a count of 25 employees and a total salary of $2.75M so far.

This design—a hash table mapping grouping keys to a vector of aggregate states—is both flexible and efficient. It allows the operator to handle arbitrary grouping keys and multiple aggregate functions within a single pass over the input data.

### Locating the state of a group

The fundamental algorithm of the `HashAggregationOperator` is an example of stream processing. The operator pulls tuples one by one from its child operator and uses them to build its internal hash table. It doesn't produce any output tuples until its entire input has been consumed. Once the input stream is exhausted, the operator switches modes: subsequent calls to its `next()` method will iterate over the completed hash table and yield the final aggregated rows one at a time.

Trace this process with a concrete example. Consider the following query on a small `employees` table:

```sql
SELECT
    department,
    COUNT(*),
    SUM(salary)
FROM employees
GROUP BY department;
```

The input tuples stream into the `HashAggregationOperator` as follows:

| name    | department  | salary |
|---------|-------------|--------|
| Alice   | Engineering | 90000  |
| Bob     | Sales       | 75000  |
| Charlie | Engineering | 110000 |
| Diana   | Sales       | 85000  |
| Eve     | Engineering | 95000  |

The operator's logic for each incoming tuple follows these steps:
1. **Extract Grouping Key**: From the current tuple, construct the key for the hash table. In this case, the key is the value of the `department` column.
2. **Probe Hash Table**: Look up this key in the internal hash table.
3. **Update State**:
    * If the key is **not found**, this is the first tuple for this group. A new entry is inserted into the hash table. The key is the department name, and the initial value is derived from this first tuple. For `COUNT(*)`, the initial state is `1`. For `SUM(salary)`, it's the salary from this tuple.
    * If the key **is found**, the operator retrieves the existing aggregate state (the vector of running values) and updates it using the data from the new tuple. The count is incremented, and the new salary is added to the running sum.

The following figure illustrates how the hash table evolves as each tuple is processed.

**After processing `(Alice, Engineering, 90000)`:**
The "Engineering" key is new. An entry is created with an initial count of 1 and a sum of 90000.

```lab salary 1
Hash table after 1 input row
Department | Engineering | Sales
Count | 1 | -
Sum | [90000] | -
Sum / count | 90000 | -
```

**After processing `(Bob, Sales, 75000)`:**
The "Sales" key is new. A second entry is created.

```lab salary 2
Hash table after 2 input rows
Department | Engineering | Sales
Count | 1 | 1
Sum | 90000 | [75000]
Sum / count | 90000 | 75000
```

**After processing `(Charlie, Engineering, 110000)`:**
The "Engineering" key already exists. The operator retrieves its current value, `(1, 90000)`, and updates it. The new count is `1 + 1 = 2`, and the new sum is `90000 + 110000 = 200000`.

```lab salary 3
Hash table after 3 input rows
Department | Engineering | Sales
Count | 2 | 1
Sum | [200000] | 75000
Sum / count | 100000 | 75000
```

After Diana and Eve the state is as follows.

```lab salary 5
Hash table after 5 input rows
Department | Engineering | Sales
Count | 3 | 2
Sum | [295000] | 160000
Sum / count | 98333.33 | 80000
```

The two counts are different. The average salary of all five employees is the sum of the two sums divided by five, not the mean of the two departmental averages. The displayed quotients are derived; the operator need only retain count and sum.

### Hashing a composite key

The core of hash aggregation relies on the O(1) average-time performance of hash table lookups. This performance, however, is not guaranteed. It depends entirely on the quality of the hash function—the algorithm used to convert a key into an integer index for the hash table's underlying array. A poor hash function can lead to many "collisions," where different keys map to the same index, forcing the hash table to fall back to a slower linear search.

In BuzzDB, the hash table key is a `std::vector<Field>`, which represents a composite grouping key (e.g., `GROUP BY department, region`). The C++ standard library does not provide a built-in hash function for `std::vector`, let alone a vector of a custom `Field` type. Therefore, BuzzDB must supply its own. This is the role of the [`FieldVectorHasher` (lines 943-977)](#ch13-hashaggregationoperator-fieldvec-943-979), a custom functor passed to the `std::unordered_map` to tell it how to handle our specific key type.

The `operator()` method implements the hashing logic. It iterates through each `Field` in the key vector and performs two main steps:
1. **Hash Individual Fields**: It first computes a hash for the individual field. The implementation uses a simple but effective strategy: it converts numeric types like `INT` and `FLOAT` to their string representation and then uses the standard library's string hasher. For `STRING` fields, it hashes the content directly. This approach provides a uniform way to get a hash value regardless of the field's underlying type.

2. **Combine Hashes**: Simply adding the individual field hashes (`hash += fieldHash`) would be a poor combination strategy. For example, the keys `{'Sales', 'Q1'}` and `{'Q1', 'Sales'}` would produce the same final hash, leading to an incorrect collision. To avoid this, the hasher uses a more sophisticated formula to combine the accumulated hash (`hash`) with the hash of the current field ([`fieldHash` (line 975)](#ch13-hashaggregationoperator-fieldvec-943-979)).

    This line is a well-known pattern for combining hash values, similar to the one used in Boost's `hash_combine` function. It uses bitwise operations (XOR `^`, left shift `<<`, right shift `>>`) and a large prime constant (`0x9e3779b9`, derived from the golden ratio) to thoroughly mix the bits of the new hash into the existing one. This ensures that the order of fields significantly impacts the final hash value, dramatically reducing the probability of collisions and helping maintain the hash table's excellent performance.

> #### True or false?
>
> Two different pairs of grouping fields that have the same hash value must contribute to the same sum.
>
> **False.** The hash chooses where to look. Equality of the grouping fields decides which accumulator to use.

### Updating Aggregate State

Once the operator has used the grouping key to find the correct entry in its hash table, it must update the aggregate state. This logic is encapsulated in the `updateAggregate` helper function. This function is called for each aggregate function specified in the query (e.g., one call for `COUNT(*)`, another for `SUM(salary)`) every time a tuple for an existing group is processed.

The function's signature clearly defines its role (see [`updateAggregate`, line 1068](#ch13-hashaggregationoperator-updateag-1068-1114)).

It takes the definition of the aggregation (`aggrFunc`), the current running state for that aggregate (`currentAggr`), and the new value from the tuple being processed (`newValue`). It returns a new `Field` object containing the updated state.

The implementation is a [`switch` (lines 1073-1085)](#ch13-hashaggregationoperator-updateag-1068-1114) statement that handles each type of aggregation.

Trace its execution for the `SUM(salary)` on the "Engineering" group.
- **Initial State**: The hash table holds `(2, 200000)` for "Engineering". The `currentAggr` for the `SUM` is `Field(200000)`.
- **New Tuple**: The tuple `(Eve, Engineering, 95000)` arrives. The `newValue` is `Field(95000)`.
- **Function Call**: `updateAggregate` is called. Inside, the `SUM` case is triggered.
- **Calculation**: It executes `currentAggr.asInt() + newValue.asInt()`, which is `200000 + 95000`.
- **Return Value**: The function returns a new `Field(295000)`.

This returned `Field` replaces the old sum for Engineering. `COUNT` just adds one, but there's a catch in v041. Before we even reach the `switch`, `updateAggregate` checks that the input and the running value have the same type. Even a count can trip that check if we hand it a string and an integer counter.

This clean separation of concerns—with `FieldVectorHasher` handling key creation and `updateAggregate` handling value updates—makes the core loop of the `HashAggregationOperator` clear and maintainable. It focuses on the high-level algorithm of probing and updating the hash table, delegating the complex details to these specialized helper components.

#### Check Your Understanding

1. **Hash Function Quality**: What would happen to the performance of the `HashAggregationOperator` if the `FieldVectorHasher` simply summed the integer values of all fields? Consider a `GROUP BY` on two integer columns, `(colA, colB)`, where the input contains keys like `(10, 20)` and `(20, 10)`.
2. **Initial State**: The `updateAggregate` function for `COUNT` increments the current value. What should the *initial* value be for a `COUNT` aggregate when a new group is seen for the first time? How does this differ from the initial value for `SUM`?
3. **Memory Limitations**: BuzzDB's `HashAggregationOperator` builds its entire hash table in memory before producing any output. Describe a scenario (e.g., in terms of data size or the number of distinct groups) where this in-memory approach would fail. What might be an alternative strategy for a database to handle such a case?

## When is a group complete?

Suppose all the sales read so far are from the North. Can we return the total for the North when the first sale from the South appears?

If the file is ordered by region, we can. Otherwise a sale from the North may be the last record in the file. No inspection of the running total will settle the matter. BuzzDB's hash aggregation assumes no such order and finishes reading its input before returning a group.

#### `HashAggregationOperator::open` in `41-buzzdb.cpp:986-1031` <a id="ch13-hashaggregationoperator-open-986-1031"></a>

The open() method, which contains the core logic of the blocking operator. It consumes the entire input to build the hash table before any output can be produced.

```cpp {994-995,1006-1007,1013,1018}
986	    void open() override {
987	        input->open(); // Ensure the input operator is opened
988	        output_tuples_index = 0;
989	        output_tuples.clear();
990	
991	        // Assume a hash map to aggregate tuples based on group_by_attrs
992	        std::unordered_map<std::vector<Field>, std::vector<Field>, FieldVectorHasher> hash_table;
993	
994	        while (input->next()) {
995	            const auto& tuple = input->getOutput(); // Assume getOutput returns a reference to the current tuple
996	
997	            // Extract group keys and initialize aggregation values
998	            std::vector<Field> group_keys;
999	            for (auto& index : group_by_attrs) {
1000	                group_keys.push_back(*tuple[index]); // Deep copy the Field object for group key
1001	            }
1002	
1003	            // Process aggregation functions
1004	            if (!hash_table.count(group_keys)) {
1005	                // Initialize aggregate values for a new group
1006	                std::vector<Field> aggr_values(aggr_funcs.size(), Field(0)); // Assuming Field(int) initializes an integer Field
1007	                hash_table[group_keys] = aggr_values;
1008	            }
1009	
1010	            // Update aggregate values
1011	            auto& aggr_values = hash_table[group_keys];
1012	            for (size_t i = 0; i < aggr_funcs.size(); ++i) {
1013	                aggr_values[i] = updateAggregate(aggr_funcs[i], aggr_values[i], *tuple[aggr_funcs[i].attr_index]);
1014	            }
1015	        }
1016	
1017	        // Prepare output tuples from the hash table
1018	        for (const auto& entry : hash_table) {
1019	            const auto& group_keys = entry.first;
1020	            const auto& aggr_values = entry.second;
1021	            Tuple output_tuple;
    ...
1029	            output_tuples.push_back(std::move(output_tuple));
1030	        }
1031	    }
```

### Streaming and blocking operators

To visualize the difference, let's consider two query plans. A query plan is a tree of operators that the database executes to produce a result. Data flows upwards from the leaves (like table scans) to the root (the final output).

A simple, pipelined query like `SELECT name FROM employees WHERE salary > 100000` might have a plan that looks like this:

```scheme route
Scan employees | Select | Project
One row | Salary > 100000 | Name
```

In this model, the `Scan` operator can fetch a single tuple for an employee. The `Select` operator immediately evaluates the `salary` and, if it's greater than 100,000, passes the tuple up to the `Project` operator. The `Project` operator extracts the `name` and sends it to the output. A result can appear almost as soon as the first matching employee is found. The data flows smoothly, like water through a pipe.

Now, consider a query with aggregation: `SELECT department, AVG(salary) FROM employees GROUP BY department`. This query requires a blocking operator.

```scheme route
Scan employees | Build groups | Return averages
One row | All input required | One per department
```

In BuzzDB, `HashAggregationOperator` builds its table of departmental totals in `open()`. The calls of `next()` then enumerate the entries. Moving the construction to the first call of `next()` would change which call took longest, but not when the caller obtained the first total.

Two costs should be distinguished:

1. **Delay before the first answer.** A selection may succeed on its first input. Hash aggregation on unordered input must allow for a final record belonging to any group.
2. **Space.** A selection can discard each rejected record. The hash table retains state for every group. A system that cannot fit the table in memory needs a further method, such as partitioning the input on disk.

### Work done by `open()`

The heart of a blocking operator's implementation is its `open()` method. This is where the pipeline is broken and the input is fully materialized. Consider the `HashAggregationOperator::open` method in BuzzDB to see exactly how this is accomplished. When a parent operator calls `open()` on the `HashAggregationOperator`, it doesn't just get back a ready-to-go iterator; it triggers a complete computation.

The method begins with standard setup (see [`open`, lines 986-989](#ch13-hashaggregationoperator-open-986-1031)).

Line 987 is a standard part of the iterator model, recursively opening the child operator. Lines 988 and 989 prepare the operator's internal state for the results that will be generated. The real work starts with the declaration of the hash table ([line 992](#ch13-hashaggregationoperator-open-986-1031)).

This `hash_table` is the core data structure. It will store the intermediate aggregate results. The key is a `std::vector<Field>`, representing the values of the `GROUP BY` columns for a given group (e.g., `{'Sales'}`). The value is another `std::vector<Field>`, which will hold the running state of the aggregate functions (e.g., `COUNT` and `SUM`).

The next block of code is the part of the operator. It is the engine that consumes the input and builds the aggregate state (see [`open`, lines 994-1015](#ch13-hashaggregationoperator-open-986-1031)).

The `while (input->next())` loop on line 994 is the pipeline break made manifest. This loop will not terminate until the child operator (`input`) has exhausted its entire result set. The call to `open()` will not return to its parent until this loop is finished. Inside the loop, for each tuple that arrives:
1. **Key Extraction**: Lines 998-1001 construct the `group_keys` vector from the current tuple. This key will be used to look up the group in the `hash_table`.
2. **Group Initialization**: When we meet a new group, we put a `Field(0)` in *every* accumulator. Zero is a fine starting point for an integer sum. Now try `MIN` on 3 and 5. Our answer is 0, a number no employee ever handed us. `MAX` on -3 and -5 has the same problem, and a floating-point input fails the type check against the integer seed. For an extremum, start with the first value in the group. For a sum, choose a zero of the right type.
3. **Group Update**: Lines 1011-1014 handle the core aggregation logic. The code retrieves the current aggregate values for the group and calls `updateAggregate` for each aggregate function. This function takes the old value, the new value from the current tuple, and computes the updated aggregate value.

Trace `SELECT department, COUNT(*) FROM employees GROUP BY department`. We'll show names to keep track of the people. For v041's counter, imagine feeding it an integer 1 for each employee, not the employee's name.

| Input Tuple | `group_keys` | `hash_table` State After Processing |
| :--- | :--- | :--- |
| `('Alice', 'Sales')` | `{'Sales'}` | `{'Sales': [1]}` (New group, count initialized to 1) |
| `('Bob', 'Eng')` | `{'Eng'}` | `{'Sales': [1], 'Eng': [1]}` (New group) |
| `('Carol', 'Sales')` | `{'Sales'}` | `{'Sales': [2], 'Eng': [1]}` (Existing group, count incremented) |
| `('Dave', 'Eng')` | `{'Eng'}` | `{'Sales': [2], 'Eng': [2]}` (Existing group, count incremented) |
| `('Eve', 'HR')` | `{'HR'}` | `{'Sales': [2], 'Eng': [2], 'HR': [1]}` (New group) |

This process continues until `input->next()` returns `false`. At that point, the `hash_table` contains the complete, final aggregate values for every group in the entire dataset. The operator has successfully materialized the aggregation result in memory.

The final step within [`open()` (lines 1018-1029)](#ch13-hashaggregationoperator-open-986-1031) is to transform this internal representation into the standard tuple format that the parent operator expects.

This loop iterates over every key-value pair in the completed `hash_table`. For each entry, it constructs a final `Tuple` containing the group keys and the final aggregate values and adds it to the `output_tuples` member variable.

When the `open()` method finally returns control to its caller, the `output_tuples` vector holds the entire result set of the aggregation. The blocking work is complete.

> #### True or false?
>
> If the client asks for only one group, the v041 hash aggregate can leave its input partly unread when `open` returns.
>
> **False.** The loop in `open` consumes the input. Even its last tuple might change the first sum printed.

### Enumerating the groups

After the monumental effort within `open()`, the jobs of `next()` and `getOutput()` are simple. They no longer need to perform complex calculations or even interact with the child operator. Their role shifts from active computation to passively serving up the pre-computed results. This two-phase process—a "build" phase in `open()` and a "drain" phase in `next()`—is a pattern for implementing blocking operators within the iterator model.

You can see just how little work remains in [`HashAggregationOperator::next` (lines 1033-1039)](#ch13-hashaggregationoperator-next-1033-1039).

Each time the parent operator calls `next()`, the method simply checks if the `output_tuples_index` is still within the bounds of the `output_tuples` vector. If it is, it increments the index and returns `true`, signaling that a valid tuple is available. If the index has reached the end of the vector, it returns `false`, indicating that all results have been produced.

Similarly, the `getOutput()` method becomes a trivial lookup:
```cpp
// Hypothetical implementation
const Tuple& getOutput() const override {
    // Assumes next() was called and returned true
    return output_tuples[output_tuples_index - 1];
}
```
It simply returns a reference to the tuple at the current position in the `output_tuples` vector.

This separation of concerns is elegant. The complexity of aggregation is entirely encapsulated within the `open()` method. The `next()` and `getOutput()` methods adhere to the simple, non-blocking contract that the parent operator expects, even though the operator as a whole is blocking. The parent operator can pull tuples one at a time, unaware of the massive computation that occurred just to enable the first call to `next()` to succeed.

This design highlights the power and flexibility of the iterator model. It provides a uniform interface that can accommodate both streaming, pipelined operators and complex, blocking, materializing operators. Understanding this pattern is key to understanding how a database can compose simple building blocks into a powerful engine capable of executing complex analytical queries. The pipeline breaker, while disruptive to the flow of data, is an essential and powerful tool for set-oriented operations that are the foundation of relational query processing.

---

#### Check Your Understanding

1. **Memory Pressure:** The `HashAggregationOperator` builds its `hash_table` in memory. What are the potential consequences if the query involves grouping by a column with high cardinality (e.g., a `user_id` column in a table with millions of unique users)? How might a production database system handle a situation where the hash table exceeds available RAM?
2. **Extending Aggregates:** The provided code initializes aggregate values with `Field(0)`. This works for an integer `SUM` and a count of integer inputs. How would you need to change the state stored in the `hash_table`'s value (the `std::vector<Field>`) to correctly compute `AVG(salary)`? What information would the `updateAggregate` function need to maintain for each group?
3. **Alternative Strategies:** Hash aggregation is not the only way to implement a `GROUP BY` clause. Another common strategy is sort-based aggregation, where the data is first sorted on the grouping keys. Once sorted, all tuples for a given group are contiguous, and aggregates can be computed with a single pass over the sorted data. Is a sort-based aggregation operator also a blocking operator? Why or why not?

## Aggregation following selection

To total the sales of each product over $100 we must first say what the $100 qualifies. Discarding individual sales of $100 or less and discarding products whose total is $100 or less give different answers. Two sales of $60 suffice to show the difference.

In the first computation the input to the aggregation is a selection. In the second the input to the selection is an aggregation. We shall examine the first arrangement.

#### `BuzzDB::executeQuery` in `41-buzzdb.cpp:1235-1279` <a id="ch13-buzzdb-executequery-1235-1279"></a>

The final query plan in v041, showing how the Scan, Select, and HashAggregation operators are composed to execute a `SELECT ... GROUP BY ... SUM` query.

```cpp {1257,1259-1260,1265}
1235	    void executeQuery() {
1236	        ScanOperator scanOperator(buffer_manager);
1237	
    ...
1257	        SelectOperator selectOperator(scanOperator, std::move(complexPredicate));
1258	
1259	        std::vector<AggrFunc> aggrFuncs{
1260	            {AggrFuncType::SUM, 1}, // Summing the values of the second attribute
1261	        };
1262	
1263	        std::vector<size_t> groupByAttrs{0}; // Group by the first attribute
1264	
1265	        HashAggregationOperator hashAggregationOperator(selectOperator, groupByAttrs, aggrFuncs);
1266	
1267	        hashAggregationOperator.open(); // Prepare the operator, perform aggregations
1268	        while (hashAggregationOperator.next()) {
1269	            const auto& aggregatedFields = hashAggregationOperator.getOutput(); // Get aggregated results
1270	
1271	            std::cout << "Key: ";
1272	            aggregatedFields[0]->print();
1273	            std::cout << ", Value: ";
1274	            aggregatedFields[1]->print();
1275	            std::cout << "\n";
1276	        }
1277	        hashAggregationOperator.close(); // Cleanup
1278	
1279	    }
```

See [`executeQuery` (Chapter 12, lines 1048-1058)](../chapter12/chapter.md#ch12-buzzdb-executequery-1024-1058).

### Two versions of `executeQuery`

The same selection can supply a printer or an aggregation. Compare the two uses of its output.

#### Printing the qualifying tuples

In an earlier version of BuzzDB, the `executeQuery` method implemented a straightforward scan-and-filter plan. Its goal was to read all tuples from a table, apply a predicate to filter out unwanted ones, and print the survivors.

The core of the execution logic looked like this (see [`executeQuery`, Chapter 12, lines 1048-1057](../chapter12/chapter.md#ch12-buzzdb-executequery-1024-1058)).

This code is a direct implementation of the pipelined iterator model. The `SelectOperator` sits at the top of this simple plan. The `while` loop repeatedly calls `next()` on it, pulling one tuple at a time up through the operator tree. The `SelectOperator`, in turn, calls `next()` on its child, the `ScanOperator`, to get raw tuples from the disk. The flow is simple, memory usage is low (we only need to hold one tuple at a time), and results can be produced as soon as the first matching tuple is found.

#### Combining the qualifying tuples

Consider how `executeQuery` changes to support a `GROUP BY` query. The goal is no longer to print individual filtered tuples, but to group them by a specific attribute (e.g., a department ID) and compute an aggregate (e.g., the sum of salaries) for each group.

The new execution logic constructs a three-layer operator tree: `Scan -> Select -> Aggregate` (see [`executeQuery`, lines 1259-1277](#ch13-buzzdb-executequery-1235-1279)).

The scan and selection require no change. The aggregation becomes the selection's caller.

Notice the key structural change in the execution loop. The client code—the `while` loop—no longer interacts with `selectOperator`. Instead, it treats `hashAggregationOperator` as the root of the plan. It calls `open()`, `next()`, and `close()` on this new top-level operator. The `HashAggregationOperator` is now responsible for driving the execution of its children. The `selectOperator` is still doing the exact same work as before, but now it serves tuples to the aggregation operator instead of directly to the client. This plug-and-play capability is the hallmark of a flexible, extensible query execution engine.

### A trace of the three operators

The first part of the trace takes place in `open()`, before the driver requests a single group. This is why `HashAggregationOperator` is called a **blocking operator** or **pipeline breaker**.

This blocking nature divides the query execution into two distinct phases: a materialization phase where the operator builds its internal state, and an output phase where it emits the final results.

Trace the execution of our `Scan -> Select -> Aggregate` plan to see how this works. Suppose our query is analyzing a small `sales` table to find the total quantity sold for each product ID, but only for sales where the product ID is between 2 and 7.

**`sales` table:**

| product_id | quantity |
| :--------- | :------- |
| 1          | 10       |
| 3          | 5        |
| 5          | 20       |
| 3          | 15       |
| 8          | 100      |
| 5          | 30       |

The query plan can be visualized as a stack of operators. The client at the top only interacts with the root of the tree.

```scheme route
Scan sales | Select | Hash aggregate | Client
Input rows | 2 < product < 7 | Sum by product | Read groups
```

#### Construction of the group table

This phase is triggered by a single call: `hashAggregationOperator.open()`. Although it's just one line of code from the client's perspective, it sets off a chain reaction that consumes the entire input dataset.

1. **`executeQuery` calls `hashAggregationOperator.open()`.**
2. The `HashAggregationOperator` must prepare to receive data. As part of its own `open()` logic, it first calls `open()` on its child, the `selectOperator`.
3. The `SelectOperator` does the same, calling `open()` on its child, the `scanOperator`. The `ScanOperator` prepares to read the first page of the `sales` table from disk. The pipeline is now initialized.
4. Now, the step occurs inside `hashAggregationOperator.open()`. It enters an internal `while` loop that repeatedly calls `selectOperator.next()`. This is the "pull" that drives the materialization.
5. Let's trace the first tuple. `hashAggregationOperator` calls `selectOperator.next()`.
    * `selectOperator` calls `scanOperator.next()`, which reads the first tuple: `{1, 10}`.
    * `selectOperator` applies its predicate (`product_id > 2 AND < 7`). The tuple `{1, 10}` fails this test. The `selectOperator` loops, calling `scanOperator.next()` again.
6. The `scanOperator` reads the second tuple: `{3, 5}`.
    * This tuple passes the `selectOperator`'s filter. The `selectOperator` returns `true`, and its output buffer now holds `{3, 5}`.
7. Control returns to the `hashAggregationOperator`'s internal loop. It receives the tuple `{3, 5}`.
    * It extracts the group key, `product_id = 3`.
    * It looks up `3` in its internal hash table. It's not there, so it creates a new entry: `3 -> {sum: 5}`.
8. The `hashAggregationOperator`'s loop continues, calling `selectOperator.next()` again. This process repeats for the entire table:
    * `{5, 20}` is read and passed by `Select`. The hash table is updated: `5 -> {sum: 20}`.
    * `{3, 15}` is read and passed by `Select`. The hash table entry for key `3` is found and updated: `3 -> {sum: 5 + 15 = 20}`.
    * `{8, 100}` is read but rejected by `Select`.
    * `{5, 30}` is read and passed by `Select`. The hash table entry for key `5` is updated: `5 -> {sum: 20 + 30 = 50}`.
9. Finally, the `scanOperator` reaches the end of the table and its `next()` method returns `false`. This `false` propagates up to the `selectOperator`, which in turn returns `false` to the `hashAggregationOperator`.
10. The internal `while` loop inside `hashAggregationOperator.open()` terminates. The materialization phase is complete. The operator's internal state now contains the final, aggregated results.

**`HashAggregationOperator` Internal State (after `open()`):**

| Key (product_id) | Aggregate State (SUM) |
| :--------------- | :-------------------- |
| 3                | 20                    |
| 5                | 50                    |

Only now, after all this work, does the `hashAggregationOperator.open()` method finally return control to the `executeQuery` function.

#### Enumeration of results

With the aggregates fully computed and stored in memory, the [`executeQuery` (line 1268)](#ch13-buzzdb-executequery-1235-1279) function's main loop can begin.

This phase is much simpler. The `HashAggregationOperator` has already done the hard work. It now acts like a simple iterator over its materialized results.

1. **First call to `hashAggregationOperator.next()`:**
    * The operator consults its internal hash table iterator. Suppose it points to the entry for key `3`.
    * It constructs an output tuple from the key and the final aggregate value: `{3, 20}`.
    * It advances its internal iterator to the next entry (key `5`).
    * It returns `true`.
    * The `executeQuery` loop then calls `getOutput()` to retrieve `{3, 20}` and prints it.

2. **Second call to `hashAggregationOperator.next()`:**
    * The operator's internal iterator is already pointing at the entry for key `5`.
    * It constructs the output tuple `{5, 50}`.
    * It advances its iterator. The iterator now reaches the end of the hash table's contents.
    * It returns `true`.
    * The loop retrieves and prints `{5, 50}`.

3. **Third call to `hashAggregationOperator.next()`:**
    * The operator's internal iterator has already reached the end.
    * It returns `false`.

The `while` loop in `executeQuery` terminates. The query is complete. The final step is the call to `hashAggregationOperator.close()`, which cascades down the tree, allowing each operator to release any resources it holds.

This two-phase process—materialize then iterate—is the defining characteristic of a query plan with a blocking operator. It's a pattern but comes with a trade-off: the blocking operator may require a significant amount of memory to store its intermediate state (the hash table, in this case). If the number of distinct groups is large, this could become a performance bottleneck, a challenge that more advanced database systems address with techniques we will explore in later chapters.

By adding just one new, composable operator, we have dramatically expanded the capabilities of BuzzDB, transforming it from a simple filter into an analytical engine.

> #### Check Your Understanding
>
> 1.  **Average Calculation:** Suppose you were implementing the `AVG` aggregate function. Why would this still require a blocking operator? What two pieces of information would the operator need to store for each group in its hash table to compute the final average?
> 2.  **Plan Execution:** In the v041 `executeQuery` code, what would happen if the `while` loop mistakenly called `selectOperator.next()` instead of `hashAggregationOperator.next()`? What would the output look like for our example `sales` table?
> 3.  **Memory Usage:** Consider a query that calculates `COUNT(*)` for a table with 1 billion rows and 100 million unique groups. What is the primary memory pressure created by the `HashAggregationOperator` in this scenario?

## Other ways of forming groups

A billion sales need not require a large hash table. If there are ten regions and we want a sum for each, ten entries suffice. Grouping the same sales by receipt number may require nearly a billion entries.

The loop in `open()` assumes that the entries fit in memory. We can dispense with that assumption if we can arrange to finish one group before starting the next. The cost of obtaining such an order must be charged to the method.

#### `HashAggregationOperator::next` in `41-buzzdb.cpp:1033-1039` <a id="ch13-hashaggregationoperator-next-1033-1039"></a>

Once `open()` has built the groups, `next()` just steps through the output.

```cpp {1034-1036}
1033	    bool next() override {
1034	        if (output_tuples_index < output_tuples.size()) {
1035	            output_tuples_index++;
1036	            return true;
1037	        }
1038	        return false;
1039	    }
```

This pressure—the need to process datasets that are larger than main memory—is one of the defining challenges in database system design. It forces us to look beyond simple in-memory data structures and consider algorithms that can gracefully "spill" to disk. For aggregation, the most important alternative to hashing is an approach based on sorting.

### Aggregation of sorted input

Instead of using a hash table to logically bring tuples with the same key together, a sorting-based approach physically rearranges the data. If we sort the entire dataset by the `GROUP BY` key(s), all tuples belonging to the same group will become adjacent to one another in the sorted output. This simple fact allows us to compute aggregates with a single, efficient scan over the sorted data.

The algorithm works like a state machine. It reads one tuple at a time from the sorted input, keeping track of the "current" group's key and its running aggregate values. When it encounters a tuple whose key is different from the current group's key, it knows that the previous group is complete. At that moment, it can emit the final aggregate result for the completed group and then initialize a new group using the data from the tuple it just read.

Trace this process with a concrete example. Suppose we have an `Employees` table and we want to run the following query:

```sql
SELECT department, COUNT(*)
FROM Employees
GROUP BY department;
```

Suppose our `Employees` table contains the following unsorted data:

| EmpID | Name | Department |
| :--- | :--- | :--- |
| 101 | Alice | Engineering |
| 102 | Bob | Sales |
| 103 | Charlie | Engineering |
| 104 | Diana | HR |
| 105 | Eve | Sales |
| 106 | Frank | Engineering |

**Step 1: Sort the Data**

The first step is to sort the entire table based on the `GROUP BY` key, which is `department`. The result is a new, temporary arrangement of the data where all employees in the same department are contiguous.

| EmpID | Name | Department |
| :--- | :--- | :--- |
| 101 | Alice | Engineering |
| 103 | Charlie | Engineering |
| 106 | Frank | Engineering |
| 104 | Diana | HR |
| 102 | Bob | Sales |
| 105 | Eve | Sales |

**Step 2: Scan and Aggregate**

Now, the aggregation operator can scan this sorted run. It only needs to maintain two pieces of state: the key of the group it's currently processing (`current_department`) and the running aggregate value (`current_count`).

1. **Initialize:** `current_department` is `NULL`, `current_count` is `0`.
2. **Read Row 1:** `(101, Alice, Engineering)`. The department 'Engineering' is different from `current_department`. This marks the start of a new group.
    * Set `current_department = 'Engineering'`.
    * Set `current_count = 1`.
3. **Read Row 2:** `(103, Charlie, Engineering)`. The department 'Engineering' matches `current_department`. We are still in the same group.
    * Increment `current_count` to `2`.
4. **Read Row 3:** `(106, Frank, Engineering)`. The department 'Engineering' still matches.
    * Increment `current_count` to `3`.
5. **Read Row 4:** `(104, Diana, HR)`. The department 'HR' is different from `current_department` ('Engineering'). This signals the end of the 'Engineering' group.
    * **Emit Output Row: `('Engineering', 3)`**.
    * Start a new group for 'HR'. Set `current_department = 'HR'` and `current_count = 1`.
6. **Read Row 5:** `(102, Bob, Sales)`. The department 'Sales' is different from `current_department` ('HR'). The 'HR' group is finished.
    * **Emit Output Row: `('HR', 1)`**.
    * Start a new group for 'Sales'. Set `current_department = 'Sales'` and `current_count = 1`.
7. **Read Row 6:** `(105, Eve, Sales)`. The department 'Sales' matches `current_department`.
    * Increment `current_count` to `2`.
8. **End of Input:** There are no more rows to read. The last group we were processing ('Sales') is now complete.
    * **Emit Output Row: `('Sales', 2)`**.

This scan-based approach requires very little memory for the aggregation step itself—just enough to hold the state for a single group. The main cost is the initial sort. Database systems are not limited to in-memory sorting. They employ a technique called *external merge sort* to sort datasets that are far too large to fit in RAM. This algorithm works by making multiple passes over the data, creating smaller, sorted chunks (called "runs") on disk and then progressively merging them into a single sorted output. While a full discussion of external sorting is a topic for another chapter, its existence is what makes sorting-based aggregation a robust and scalable strategy, unlike the simple in-memory hash aggregation in BuzzDB, which fails when memory is exhausted.

### Space and ordering requirements

We now have two fundamentally different algorithms for aggregation. BuzzDB uses hashing, while many industrial-strength systems can use either hashing or sorting, letting the query optimizer choose the best strategy based on the query, the data, and the system's state. The choice is a classic engineering trade-off, balancing memory usage, I/O patterns, and other performance characteristics.

**Memory Usage**

The most significant difference lies in how the two algorithms use memory.

* **Hashing:** As we've seen in BuzzDB's `HashAggregationOperator`, memory consumption is directly proportional to the number of distinct groups. The `std::unordered_map<..., FieldVectorHasher> hash_table` on line 992 stores one key-value pair for each unique `GROUP BY` key. This is highly efficient for low-cardinality keys (e.g., `GROUP BY status`, where status is one of a few fixed values) but becomes a liability for high-cardinality keys (e.g., `GROUP BY session_id`).
* **Sorting:** The memory required for the final aggregation *scan* is constant and minimal. The main memory consumer is the sort operation itself. A fully in-memory sort would require enough RAM to hold the entire dataset. However, an external sort can operate with a fixed-size memory buffer, using it to create and merge runs on disk. Its memory footprint is therefore determined by the buffer size allocated by the system, not by the cardinality of the data.

**I/O and CPU Patterns**

* **Hashing:** A simple in-memory hash aggregation performs a single pass over the input data. Its access pattern within the hash table is random, which is fast for in-memory operations. However, if the hash table grows so large that the operating system begins to page it to virtual memory on disk, this random access pattern becomes catastrophically slow, a phenomenon known as thrashing. The CPU cost is dominated by computing hashes for each key and managing the hash table data structure.
* **Sorting:** An external sort performs multiple passes over the data, but its I/O is almost entirely sequential—reading unsorted data, writing sorted runs, and reading runs to merge them. Sequential I/O is orders of magnitude faster than random I/O, especially on traditional spinning disks. The final aggregation is also a single sequential scan. The CPU cost is dominated by the comparisons required to sort the data.

**Output Order**

A subtle but important side effect is the order of the results.

* **Hashing:** The output of a hash-based aggregation is inherently unordered. The final loop in BuzzDB's `open()` method (lines 1018-1030) iterates over the `hash_table`'s elements. The C++ standard provides no guarantee on the iteration order of `std::unordered_map`. If a user submits a query like `SELECT department, COUNT(*) ... GROUP BY department ORDER BY department`, the database must perform the aggregation and then add a completely separate `SortOperator` to the query plan to order the results.
* **Sorting:** A sorting-based aggregation produces results that are naturally sorted by the `GROUP BY` key. This is a powerful synergy. For the same query, the database can use a single sort operation to satisfy both the `GROUP BY` and the `ORDER BY` clauses. The aggregation scan is performed on the sorted data, and the results are already in the desired order, eliminating the need for a second, costly sort.

The following table summarizes these trade-offs:

| Feature | Hashing-Based Aggregation (e.g., BuzzDB) | Sorting-Based Aggregation |
| :--- | :--- | :--- |
| **Memory Usage** | Proportional to the number of distinct groups. Excellent for low-cardinality keys. | Requires memory for sorting (can be a fixed-size buffer for external sort). Independent of group cardinality. |
| **I/O Pattern** | One pass over the data. Random memory access. Can be slow if hash table pages to disk. | Multiple sequential passes for external sort. Final aggregation is one sequential scan. |
| **Output Order** | Unordered. Requires a separate sort step for `ORDER BY`. | Naturally ordered by the `GROUP BY` key(s). |
| **Handling Data > Memory** | Simple in-memory versions (like BuzzDB's) fail. Requires complex "spilling" logic (e.g., partitioned hashing). | Handled gracefully by external sorting algorithms. |
| **CPU Cost** | Dominated by hash computations and hash table lookups/insertions. | Dominated by tuple comparisons during the sort phase. |

For a simple educational database like BuzzDB, implementing hash aggregation first is a sensible choice. It's conceptually clean and performs very well on smaller datasets with low-cardinality groups. But for a system to be robust, it must be prepared for the worst-case scenario. Sorting-based aggregation provides that robustness, ensuring that queries can complete successfully even when the data is much larger than memory.

### Duplicate elimination

The algorithmic patterns of hashing and sorting are not limited to `GROUP BY` queries. They are fundamental tools for any set-oriented operation. The most common of these is duplicate elimination, as requested by the `SELECT DISTINCT` clause in SQL.

Consider the query `SELECT DISTINCT department, manager FROM Employees`. The goal is to produce a list of unique `(department, manager)` pairs. This problem is structurally identical to aggregation. We can think of it as grouping the data by *all* the selected columns and then, for each group, returning just one representative row. In other words, `SELECT DISTINCT c1, c2` is semantically equivalent to `SELECT c1, c2 ... GROUP BY c1, c2` with no aggregate functions.

Because the problems are the same, the solutions are the same:

1. **Hashing-Based Duplicate Elimination:** The operator maintains an in-memory hash set. For each input tuple, it attempts to insert it into the set. If the insertion succeeds, the tuple is a new, unique value, and it is passed along as output. If the tuple is already in the set, the insertion fails, and the input tuple is discarded as a duplicate.
2. **Sorting-Based Duplicate Elimination:** The operator first sorts the entire input stream based on all the relevant columns. Then, it performs a linear scan. It keeps track of the last unique tuple it emitted. If the current input tuple is identical to the last one, it's a duplicate and is discarded. If it's different, it's a new unique value, so it is emitted, and the operator updates its state to remember it as the "last seen" tuple.

`UNION ALL` passes through the rows of both inputs, duplicates included. `UNION` owes us only one copy of each row. A hash set lets us emit the first copy immediately, but we must remember it in case another turns up much later. Sorting puts copies side by side at the cost of waiting for the sort to finish.

> #### Check Your Understanding
>
> A colleague is writing a query to combine sales data from 2022 and 2023. They know for a fact that there are no overlapping records between the two years because the primary key includes the transaction date. They write the following query:
>
> ```sql
> (SELECT * FROM sales_2022)
> UNION
> (SELECT * FROM sales_2023);
> ```
>
> You suggest changing `UNION` to `UNION ALL`. Explain, in terms of query execution operators and their costs, why your suggestion will likely make the query run much faster.

The regional report has much the same choice. We can keep a hash table of running totals, or arrange the sales by region and finish one total at a time. There's no mention of either algorithm in `GROUP BY region`. So far, the person writing the C++ has made that decision for every query.

## Key Terms

### State per group

**Grouping key.** The fields that decide which rows contribute to the same result. A key can contain several fields; [the hasher](#ch13-hashaggregationoperator-fieldvec-943-979) helps find a candidate entry, and equality distinguishes colliding keys.

**Accumulator.** The state carried from one matching row to the next. A running minimum needs a value and a way to distinguish the first observation from an initialized minimum.

**Partial aggregate.** A summary of part of the input that can be combined with another summary. A sum and a count together are enough to combine averages correctly.

### Conditions for returning a result

**Hash aggregation.** Looking up a group's state in a hash table for each input row. Its memory needs depend on how many different keys it sees.

**Blocking operator.** An operator that must finish consuming its input before producing its first result. BuzzDB's [hash aggregation](#ch13-hashaggregationoperator-open-986-1031) does that work in `open`.

**Streaming aggregation.** Completing a group as soon as its last row is known. Input ordered by the grouping key supplies that guarantee at a change.

## Exercises

### The average of two averages

The morning shift ships parcels weighing 2 and 8 kilograms. The afternoon shift ships one parcel weighing 20 kilograms. Both shifts serve the same depot.

1. Compare the unweighted mean of the two shift averages with the mean over parcels. What state should each shift send to headquarters?
2. Specify a merge rule that also handles a shift with no parcels. At what point is it safe to divide?

### A collision at the depot

Rows arrive as `(east, 4), (west, 6), (east, -2), (west, 6)`. Both names hash to the same bucket. Maintain a sum and count for each depot.

1. Show the state after each row. What mistake would make these two depots look like one?
2. Use [`updateAggregate`](#ch13-hashaggregationoperator-updateag-1068-1114) to explain what happens if the current count is an integer but the incoming field passed to that helper is a float. How might a caller count rows without relying on the amount's type?

### Waiting for the first total

A file has 100 groups of 50 rows each. A streaming aggregator receives the groups in key order and needs one row of lookahead to notice a change. Compare it with [BuzzDB's blocking operator](#ch13-hashaggregationoperator-open-986-1031) on the same input.

1. After how many successful child pulls can each offer its first final total?
2. The client now wants only the largest total. Can it safely stop after the first group? Give a counterexample and distinguish early output from early termination.

### Cumulative Problem: A correction to the report

A clerk asks for totals by product for sales strictly greater than 10 dollars. The file contains `(A, 6), (A, 6), (B, 13), (B, 4)`.

1. Compute the result of selecting before grouping. Compute the result of grouping first and keeping totals over 10. Which result can the v024 index supply by itself?
2. Suppose the amount 13 is corrected to 9. Specify how a stored copy of the requested report must change. What extra fact about a group would let us decide when to remove its entry?

## Recommended Papers

### Combining groups during a sort

[Efficient Sorting, Duplicate Removal, Grouping, and Aggregation](https://doi.org/10.1145/3568027)

Thanh Do, Goetz Graefe, and Jeffrey F. Naughton. *ACM Transactions on Database Systems*, 2022.

If an intermediate run contains several records for one group, their partial sums can be combined before the next merge. No such combination is justified if the caller wants the original records.

### Intermediate results in a query plan

[Query Evaluation Techniques for Large Databases](https://doi.org/10.1145/152610.152611)

Goetz Graefe. *ACM Computing Surveys*, 1993.

A request for the groups in key order may require a sort after hashing. Sorting the input instead can provide the order for grouping and for the subsequent operation.
