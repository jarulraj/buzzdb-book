# Chapter 13: Aggregation and Set-Oriented Execution

Aggregation gives a query a memory. A running sum remembers one number; a grouped sum needs a place to keep a number for each group.

## Beyond One Tuple at a Time

The first two sales from the North region are for $12 and $8. On an itemized report we can print each sale as it comes in. On a regional summary the $20 is just a pencil mark until we've seen the rest of the sales.

There's room for that total in a single variable. The more interesting question is where the variable lives. Our query executor has been able to forget each row as soon as it prints it.

See [`executeQuery` (Chapter 12, lines 1048-1058)](../chapter12/chapter.md#ch12-buzzdb-executequery-1024-1058).

### The Limits of Pipelined Filtering

In the [`while` loop (Chapter 12, lines 1048-1057)](../chapter12/chapter.md#ch12-buzzdb-executequery-1024-1058), `selectOperator.next()` pulls as many rows from the scanner as it takes to find a match. The body of the loop prints the fields of that row. Nothing in the body survives into the next iteration.

That's a perfectly good arrangement for requests like these:
- "Find all employees earning over $100,000."
- "List all products in the 'Electronics' category."
- "Show me all user comments containing the word 'database'."

For the North's total we could keep a sum just outside the loop. For a report covering every region we'd have to look up the right sum on each iteration. If a sale from the South comes between two sales from the North, we need to have both totals handy.

### Summarizing Data with Aggregates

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
1.  Go through the `Sales` table.
2.  For each row, look at the value in the `region` column.
3.  Place all rows with the same region into the same bucket or group.
4.  For each group, calculate the `SUM()` of the `amount` column.
5.  Return one result row for each group, containing the region name and its calculated sum.

Let's trace this with a small example `Sales` table.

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

Only after processing all input can it finalize the calculation: `60.00 / 3 = 20.00`. This need to accumulate state for an unknown number of groups is what makes aggregation a more complex and memory-intensive operation than simple filtering. It breaks the one-tuple-at-a-time model and forces us to design operators that can handle entire sets of data at once.

> #### Check Your Understanding
>
> 1.  **State Management:** To compute `AVG(column)`, an aggregate operator needs to maintain a `sum` and a `count` for each group. What state would an operator need to maintain to compute `MIN(column)` and `MAX(column)` for each group?
> 2.  **Query Writing:** You are given a table `Employees(employee_id, name, department, salary)`. Write a SQL query to find the number of employees and the average salary for each department.
> 3.  **Conceptual:** In your own words, explain why an operator that implements `GROUP BY` is considered a "blocking" operator, while a `Select` (or `WHERE` clause) operator is a "non-blocking" or "streaming" operator.

Having established the need for aggregation, we now turn to the challenge of implementing it. How can we build an operator in BuzzDB that efficiently groups tuples and computes these summary statistics, moving beyond the simple pipeline we saw earlier?

## Implementing Aggregation with a Hash Table

Executing a SQL query with a `GROUP BY` clause presents a fundamental challenge for a database system. The operator responsible for this task receives a stream of individual tuples from its child in the query plan—perhaps from a table scan or a filter. Its job is to collect these tuples into groups based on the specified keys and then compute an aggregate function, like `SUM` or `COUNT`, over each group. How can it do this efficiently?

Imagine a simple `employees` table with columns for `department` and `salary`. To calculate the total salary for each department, the system must process every employee record. A naive approach might involve scanning the entire input, storing all tuples, and then sorting them by department. Once sorted, all tuples for a given department would be contiguous, making it easy to iterate through them and sum their salaries. However, this "sort-and-aggregate" strategy requires reading the entire dataset into memory or spilling it to disk to perform the sort, which can be prohibitively slow for large tables. The sorting step itself is computationally expensive, often taking O(N log N) time.

A more direct approach would avoid the costly sorting phase altogether. What if we could process each tuple as it arrives and immediately place it into the correct "bucket" for its group? If we could maintain a running calculation for each bucket—the current sum, the current count, and so on—we could build up the final result in a single pass over the data. This is the core idea behind hash aggregation. By using the grouping columns as a key into an in-memory hash table, we can achieve aggregation in linear time, O(N), assuming the hash table provides constant-time average lookups. This is precisely the strategy BuzzDB employs with its `HashAggregationOperator`.

Source excerpts:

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

The custom hasher required to use a vector of Field objects as a key in an std::unordered_map, demonstrating a key implementation detail for grouping.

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

### Anatomy of the Aggregation Operator

The `HashAggregationOperator` is the workhorse for `GROUP BY` queries in BuzzDB. When the query planner builds an execution tree, it places this operator at a point where it can consume a stream of tuples and emit a new, smaller stream of aggregated results. To do its job, the operator needs to be configured with two key pieces of information: which columns define the groups, and what calculations to perform on each group.

This configuration is provided when the operator is created. The grouping columns are specified as a list of attribute indexes, and the aggregation tasks are defined using a simple C++ struct, [`AggrFunc` (lines 929-933)](#ch13-aggrfunctype-aggrfunc-929-934).

This small structure elegantly captures the semantics of a SQL aggregate function. For a query like `SELECT department, SUM(salary) FROM employees GROUP BY department`, the planner would configure the `HashAggregationOperator` with:
- **Grouping Attributes**: An index pointing to the `department` column.
- **Aggregation Functions**: A list containing one `AggrFunc` where `func` is `AggrFuncType::SUM` and `attr_index` points to the `salary` column.

The central component of the `HashAggregationOperator`'s internal state is its hash table. In BuzzDB, this is an `std::unordered_map`. The map's key represents the grouping key, and its value holds the running state of all aggregate computations for that group. For a query grouping by one or more columns, the key is a `std::vector<Field>`, allowing for composite keys like `GROUP BY department, job_title`. The value is also a `std::vector<Field>`, where each element corresponds to the intermediate state of one of the requested aggregate functions. For example, if the query is `SELECT department, COUNT(*), SUM(salary) ...`, the value vector for the "Engineering" group might look like `{ Field(25), Field(2750000) }`, representing a count of 25 employees and a total salary of $2.75M so far.

This design—a hash table mapping grouping keys to a vector of aggregate states—is both flexible and efficient. It allows the operator to handle arbitrary grouping keys and multiple aggregate functions within a single pass over the input data.

### The Core Logic: Grouping with a Hash Table

The fundamental algorithm of the `HashAggregationOperator` is a classic example of stream processing. The operator pulls tuples one by one from its child operator and uses them to build its internal hash table. It doesn't produce any output tuples until its entire input has been consumed. Once the input stream is exhausted, the operator switches modes: subsequent calls to its `next()` method will iterate over the completed hash table and yield the final aggregated rows one at a time.

Let's trace this process with a concrete example. Consider the following query on a small `employees` table:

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
1.  **Extract Grouping Key**: From the current tuple, construct the key for the hash table. In this case, the key is the value of the `department` column.
2.  **Probe Hash Table**: Look up this key in the internal hash table.
3.  **Update State**:
    *   If the key is **not found**, this is the first tuple for this group. A new entry is inserted into the hash table. The key is the department name, and the initial value is derived from this first tuple. For `COUNT(*)`, the initial state is `1`. For `SUM(salary)`, it's the salary from this tuple.
    *   If the key **is found**, the operator retrieves the existing aggregate state (the vector of running values) and updates it using the data from the new tuple. The count is incremented, and the new salary is added to the running sum.

The following figure illustrates how the hash table evolves as each tuple is processed.

**After processing `(Alice, Engineering, 90000)`:**
The "Engineering" key is new. An entry is created with an initial count of 1 and a sum of 90000.

```
          Hash Table
+----------------------------------+
| Key         | Value (count, sum) |
+==================================+
| Engineering | (1, 90000)         |
+----------------------------------+
```

**After processing `(Bob, Sales, 75000)`:**
The "Sales" key is new. A second entry is created.

```
          Hash Table
+----------------------------------+
| Key         | Value (count, sum) |
+==================================+
| Engineering | (1, 90000)         |
| Sales       | (1, 75000)         |
+----------------------------------+
```

**After processing `(Charlie, Engineering, 110000)`:**
The "Engineering" key already exists. The operator retrieves its current value, `(1, 90000)`, and updates it. The new count is `1 + 1 = 2`, and the new sum is `90000 + 110000 = 200000`.

```
          Hash Table
+----------------------------------+
| Key         | Value (count, sum) |
+==================================+
| Engineering | (2, 200000)        |
| Sales       | (1, 75000)         |
+----------------------------------+
```

This process continues until all input tuples are consumed. The final state of the hash table will contain the complete, correct aggregate values for every group. At this point, the operator is ready to produce its output by simply iterating through the key-value pairs in the table.

### Hashing Complex Keys

The core of hash aggregation relies on the O(1) average-time performance of hash table lookups. This performance, however, is not guaranteed. It depends entirely on the quality of the hash function—the algorithm used to convert a key into an integer index for the hash table's underlying array. A poor hash function can lead to many "collisions," where different keys map to the same index, forcing the hash table to fall back to a slower linear search.

In BuzzDB, the hash table key is a `std::vector<Field>`, which represents a composite grouping key (e.g., `GROUP BY department, region`). The C++ standard library does not provide a built-in hash function for `std::vector`, let alone a vector of a custom `Field` type. Therefore, BuzzDB must supply its own. This is the role of the [`FieldVectorHasher` (lines 943-977)](#ch13-hashaggregationoperator-fieldvec-943-979), a custom functor passed to the `std::unordered_map` to tell it how to handle our specific key type.

The `operator()` method implements the hashing logic. It iterates through each `Field` in the key vector and performs two main steps:
1.  **Hash Individual Fields**: It first computes a hash for the individual field. The implementation uses a simple but effective strategy: it converts numeric types like `INT` and `FLOAT` to their string representation and then uses the standard library's string hasher. For `STRING` fields, it hashes the content directly. This approach provides a uniform way to get a hash value regardless of the field's underlying type.

2.  **Combine Hashes**: Simply adding the individual field hashes (`hash += fieldHash`) would be a poor combination strategy. For example, the keys `{'Sales', 'Q1'}` and `{'Q1', 'Sales'}` would produce the same final hash, leading to an incorrect collision. To avoid this, the hasher uses a more sophisticated formula to combine the accumulated hash (`hash`) with the hash of the current field ([`fieldHash` (line 975)](#ch13-hashaggregationoperator-fieldvec-943-979)).

    This line is a well-known pattern for combining hash values, similar to the one used in Boost's `hash_combine` function. It uses bitwise operations (XOR `^`, left shift `<<`, right shift `>>`) and a large prime constant (`0x9e3779b9`, derived from the golden ratio) to thoroughly mix the bits of the new hash into the existing one. This ensures that the order of fields significantly impacts the final hash value, dramatically reducing the probability of collisions and helping maintain the hash table's excellent performance.

### Updating Aggregate State

Once the operator has used the grouping key to find the correct entry in its hash table, it must update the aggregate state. This logic is encapsulated in the `updateAggregate` helper function. This function is called for each aggregate function specified in the query (e.g., one call for `COUNT(*)`, another for `SUM(salary)`) every time a tuple for an existing group is processed.

The function's signature clearly defines its role (see [`updateAggregate`, line 1068](#ch13-hashaggregationoperator-updateag-1068-1114)).

It takes the definition of the aggregation (`aggrFunc`), the current running state for that aggregate (`currentAggr`), and the new value from the tuple being processed (`newValue`). It returns a new `Field` object containing the updated state.

The implementation is a [`switch` (lines 1073-1085)](#ch13-hashaggregationoperator-updateag-1068-1114) statement that handles each type of aggregation.

Let's trace its execution for the `SUM(salary)` on the "Engineering" group.
-   **Initial State**: The hash table holds `(2, 200000)` for "Engineering". The `currentAggr` for the `SUM` is `Field(200000)`.
-   **New Tuple**: The tuple `(Eve, Engineering, 95000)` arrives. The `newValue` is `Field(95000)`.
-   **Function Call**: `updateAggregate` is called. Inside, the `SUM` case is triggered.
-   **Calculation**: It executes `currentAggr.asInt() + newValue.asInt()`, which is `200000 + 95000`.
-   **Return Value**: The function returns a new `Field(295000)`.

This returned `Field` replaces the old sum for Engineering. `COUNT` just adds one, but there's a catch in v041. Before we even reach the `switch`, `updateAggregate` checks that the input and the running value have the same type. Even a count can trip that check if we hand it a string and an integer counter.

This clean separation of concerns—with `FieldVectorHasher` handling key creation and `updateAggregate` handling value updates—makes the core loop of the `HashAggregationOperator` clear and maintainable. It focuses on the high-level algorithm of probing and updating the hash table, delegating the complex details to these specialized helper components.

#### Check Your Understanding

1.  **Hash Function Quality**: What would happen to the performance of the `HashAggregationOperator` if the `FieldVectorHasher` simply summed the integer values of all fields? Consider a `GROUP BY` on two integer columns, `(colA, colB)`, where the input contains keys like `(10, 20)` and `(20, 10)`.
2.  **Initial State**: The `updateAggregate` function for `COUNT` increments the current value. What should the *initial* value be for a `COUNT` aggregate when a new group is seen for the first time? How does this differ from the initial value for `SUM`?
3.  **Memory Limitations**: BuzzDB's `HashAggregationOperator` builds its entire hash table in memory before producing any output. Describe a scenario (e.g., in terms of data size or the number of distinct groups) where this in-memory approach would fail. What might be an alternative strategy for a database to handle such a case?

## The Pipeline Breaker: A Blocking Operator

Imagine a simple assembly line. A worker at the first station places a widget on a conveyor belt. The next worker inspects it for defects and, if it passes, sends it along. The final worker packages the approved widget. In this system, a finished product can roll off the line moments after the first widget is placed on it. The work is continuous, and the stations operate in parallel on different widgets. This is the essence of pipelining in a database query engine. Operators like filters (`WHERE`) and projections (`SELECT`) can often work this way. A `SelectOperator` can receive a tuple from a table scan, check if it matches a condition, and immediately pass it up to the next operator in the query plan if it does. It doesn't need to see all the other tuples in the table to decide about the current one.

Now, imagine the final station's task is different. Instead of packaging each widget, the worker's job is to find the single heaviest widget that came down the line all day. To do this, they can't just package the first one they see. They must wait for every single widget to arrive, weigh each one, and keep track of the heaviest one found so far. Only when the conveyor belt is empty and all widgets have been inspected can they confidently point to the heaviest one and send it to shipping. The flow has been stopped. The entire input must be consumed before a single output can be produced.

This second scenario is precisely what happens with certain database operations, most notably aggregation. An operator tasked with calculating `COUNT(*)` or `SUM(salary)` for different groups cannot produce the final count for the 'Sales' department after seeing only the first 'Sales' employee. It must process every single employee in the input to ensure no more 'Sales' staff are waiting to be counted. This requirement fundamentally changes the execution model. The operator must block the flow of data, consuming its entire input before producing its first result. For this reason, such operators are known as **blocking operators**, or more evocatively, **pipeline breakers**. They introduce a point in the query plan where the smooth, tuple-at-a-time flow of data is forced to halt and collect, a process known as materialization.

Source excerpts:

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

### Pipelined vs. Blocking Execution

To visualize the difference, let's consider two query plans. A query plan is a tree of operators that the database executes to produce a result. Data flows upwards from the leaves (like table scans) to the root (the final output).

A simple, pipelined query like `SELECT name FROM employees WHERE salary > 100000` might have a plan that looks like this:

```
      [Output]
         ^
         |
  [Project(name)]
         ^
         |
 [Select(salary > 100k)]
         ^
         |
   [Scan(employees)]
```

In this model, the `Scan` operator can fetch a single tuple for an employee. The `Select` operator immediately evaluates the `salary` and, if it's greater than 100,000, passes the tuple up to the `Project` operator. The `Project` operator extracts the `name` and sends it to the output. A result can appear almost as soon as the first matching employee is found. The data flows smoothly, like water through a pipe.

Now, consider a query with aggregation: `SELECT department, AVG(salary) FROM employees GROUP BY department`. This query requires a blocking operator.

```
      [Output]
         ^
         |
[HashAggregate(AVG(salary))]
         ^
         |
        ---  <-- Pipeline Break
         |
   [Scan(employees)]
```

The `HashAggregate` operator acts like a dam. The `Scan` operator begins sending employee tuples upwards, one by one. However, the `HashAggregate` operator does not immediately pass anything on. Instead, it consumes each tuple and uses it to build an internal data structure—in BuzzDB's case, a hash table—that tracks the running aggregate values for each department. It continues this process until the `Scan` operator signals that there are no more tuples. Only after the *entire* `employees` table has been processed can the `HashAggregate` operator begin to produce its output, sending the final `(department, average_salary)` tuples upwards.

This distinction is not merely academic; it has profound performance implications.
1.  **Latency to First Result**: In a pipelined plan, the user can start seeing results almost immediately. For a blocking operator, there is a potentially long delay between starting the query and seeing the first output tuple, as the operator must first process its entire input.
2.  **Memory Consumption**: A pipelined `Select` operator needs very little memory—just enough to hold the single tuple it's currently evaluating. A blocking `HashAggregationOperator`, however, must store the intermediate state for every group it has encountered. If a `GROUP BY` is performed on a column with high cardinality (many unique values), the internal hash table can grow very large, consuming significant memory. If this state exceeds available RAM, the system may need to spill intermediate data to disk, incurring a severe performance penalty.

The iterator model, with its `open()`, `next()`, and `close()` methods, provides a uniform interface for all operators, but its implementation for blocking operators is fundamentally different from that of pipelined ones. For a pipelined operator, `open()` performs minimal setup, and each call to `next()` pulls one tuple from its child, processes it, and yields a result. For a blocking operator, the division of labor is skewed: the `open()` method does almost all the work, and `next()` becomes a simple cursor over a pre-computed result set.

### Code Deep Dive: The `open()` Method

The heart of a blocking operator's implementation is its `open()` method. This is where the pipeline is broken and the input is fully materialized. Let's examine the `HashAggregationOperator::open` method in BuzzDB to see exactly how this is accomplished. When a parent operator calls `open()` on the `HashAggregationOperator`, it doesn't just get back a ready-to-go iterator; it triggers a complete computation.

The method begins with standard setup (see [`open`, lines 986-989](#ch13-hashaggregationoperator-open-986-1031)).

Line 987 is a standard part of the iterator model, recursively opening the child operator. Lines 988 and 989 prepare the operator's internal state for the results that will be generated. The real work starts with the declaration of the hash table ([line 992](#ch13-hashaggregationoperator-open-986-1031)).

This `hash_table` is the core data structure. It will store the intermediate aggregate results. The key is a `std::vector<Field>`, representing the values of the `GROUP BY` columns for a given group (e.g., `{'Sales'}`). The value is another `std::vector<Field>`, which will hold the running state of the aggregate functions (e.g., `COUNT` and `SUM`).

The next block of code is the most critical part of the operator. It is the engine that consumes the input and builds the aggregate state (see [`open`, lines 994-1015](#ch13-hashaggregationoperator-open-986-1031)).

The `while (input->next())` loop on line 994 is the pipeline break made manifest. This loop will not terminate until the child operator (`input`) has exhausted its entire result set. The call to `open()` will not return to its parent until this loop is finished. Inside the loop, for each tuple that arrives:
1.  **Key Extraction**: Lines 998-1001 construct the `group_keys` vector from the current tuple. This key will be used to look up the group in the `hash_table`.
2.  **Group Initialization**: When we meet a new group, we put a `Field(0)` in *every* accumulator. Zero is a fine starting point for an integer sum. Now try `MIN` on 3 and 5. Our answer is 0, a number no employee ever handed us. `MAX` on -3 and -5 has the same problem, and a floating-point input fails the type check against the integer seed. For an extremum, start with the first value in the group. For a sum, choose a zero of the right type.
3.  **Group Update**: Lines 1011-1014 handle the core aggregation logic. The code retrieves the current aggregate values for the group and calls `updateAggregate` for each aggregate function. This function takes the old value, the new value from the current tuple, and computes the updated aggregate value.

Let's trace `SELECT department, COUNT(*) FROM employees GROUP BY department`. We'll show names to keep track of the people. For v041's counter, imagine feeding it an integer 1 for each employee, not the employee's name.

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

### Producing the Final Result

After the monumental effort within `open()`, the jobs of `next()` and `getOutput()` are remarkably simple. They no longer need to perform complex calculations or even interact with the child operator. Their role shifts from active computation to passively serving up the pre-computed results. This two-phase process—a "build" phase in `open()` and a "drain" phase in `next()`—is a classic pattern for implementing blocking operators within the iterator model.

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

1.  **Memory Pressure:** The `HashAggregationOperator` builds its `hash_table` in memory. What are the potential consequences if the query involves grouping by a column with very high cardinality (e.g., a `user_id` column in a table with millions of unique users)? How might a production database system handle a situation where the hash table exceeds available RAM?
2.  **Extending Aggregates:** The provided code initializes aggregate values with `Field(0)`. This works for an integer `SUM` and a count of integer inputs. How would you need to change the state stored in the `hash_table`'s value (the `std::vector<Field>`) to correctly compute `AVG(salary)`? What information would the `updateAggregate` function need to maintain for each group?
3.  **Alternative Strategies:** Hash aggregation is not the only way to implement a `GROUP BY` clause. Another common strategy is sort-based aggregation, where the data is first sorted on the grouping keys. Once sorted, all tuples for a given group are contiguous, and aggregates can be computed with a single pass over the sorted data. Is a sort-based aggregation operator also a blocking operator? Why or why not?

## Assembling an Aggregation Query Plan

In our journey so far, we have built a simple but effective query execution engine. Using a `ScanOperator` to read data from disk and a `SelectOperator` to filter it, we can answer basic questions that inspect individual records. For example, we can find all employees hired after a certain date or all sales transactions over a certain value. The operators work together in a clean, pipelined fashion: the `ScanOperator` produces a tuple, the `SelectOperator` consumes and evaluates it, and if it passes the filter, the tuple is immediately available as an output. This process repeats, one tuple at a time, until the data source is exhausted.

This tuple-at-a-time model is elegant and efficient for filtering, but it has a fundamental limitation. It cannot answer questions about the dataset as a whole. We can find *which* sales were large, but we cannot easily find the *total* sales for each product. We can list the employees in each department, but we cannot *count* how many there are. These operations—`SUM`, `COUNT`, `AVG`, `MIN`, `MAX`—are known as aggregate functions. They don't operate on a single tuple in isolation; they operate on groups of tuples, summarizing them into a single result.

To support aggregation, we need a new kind of operator, one that can consume many tuples and produce just a few. This operator must gather and hold onto information from all relevant input tuples before it can produce its final summary. In the previous section, we designed and built the `HashAggregationOperator` for this exact purpose. Now, we will see how this powerful new component fits into BuzzDB’s execution engine. By composing it with our existing operators, we can construct a query plan that goes beyond simple filtering to perform sophisticated, set-oriented analysis.

Source excerpts:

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

### From Filtering to Aggregation

The beauty of the iterator model is its composability. A well-designed operator doesn't need to know the specific implementation of its children or its parent; it only needs to rely on the standard `open()`, `next()`, and `close()` interface. This allows us to "stack" operators to build increasingly complex query plans without rewriting the components.

Let's see this principle in action by comparing the query execution logic in BuzzDB before and after the introduction of the `HashAggregationOperator`.

#### The Plan Before: A Simple Filter

In an earlier version of BuzzDB, the `executeQuery` method implemented a straightforward scan-and-filter plan. Its goal was to read all tuples from a table, apply a predicate to filter out unwanted ones, and print the survivors.

The core of the execution logic looked like this (see [`executeQuery`, Chapter 12, lines 1048-1057](../chapter12/chapter.md#ch12-buzzdb-executequery-1024-1058)).

This code is a direct implementation of the pipelined iterator model. The `SelectOperator` sits at the top of this simple plan. The `while` loop repeatedly calls `next()` on it, pulling one tuple at a time up through the operator tree. The `SelectOperator`, in turn, calls `next()` on its child, the `ScanOperator`, to get raw tuples from the disk. The flow is simple, memory usage is low (we only need to hold one tuple at a time), and results can be produced as soon as the first matching tuple is found.

#### The Plan After: Adding Aggregation

Now, let's look at how `executeQuery` changes to support a `GROUP BY` query. The goal is no longer to print individual filtered tuples, but to group them by a specific attribute (e.g., a department ID) and compute an aggregate (e.g., the sum of salaries) for each group.

The new execution logic constructs a three-layer operator tree: `Scan -> Select -> Aggregate` (see [`executeQuery`, lines 1259-1277](#ch13-buzzdb-executequery-1235-1279)).

Comparing the two versions reveals the power of composition. The `ScanOperator` and `SelectOperator` remain completely unchanged. We simply introduce the `HashAggregationOperator` as a new parent, wrapping the `selectOperator`.

Notice the key structural change in the execution loop. The client code—the `while` loop—no longer interacts with `selectOperator`. Instead, it treats `hashAggregationOperator` as the root of the plan. It calls `open()`, `next()`, and `close()` on this new top-level operator. The `HashAggregationOperator` is now responsible for driving the execution of its children. The `selectOperator` is still doing the exact same work as before, but now it serves tuples to the aggregation operator instead of directly to the client. This plug-and-play capability is the hallmark of a flexible, extensible query execution engine.

### Tracing the Data Flow

While the *interface* for all operators is the same, the internal *behavior* of the `HashAggregationOperator` creates a profoundly different data flow. The `Scan` and `Select` operators are pure "pipelining" operators; they process tuples one by one without needing to see the entire dataset. The `HashAggregationOperator`, however, is a **blocking operator**, also known as a **pipeline breaker**. It must consume its *entire* input before it can produce its first row of output. To calculate the total sum for a group, it must first see every single member of that group.

This blocking nature divides the query execution into two distinct phases: a materialization phase where the operator builds its internal state, and an output phase where it emits the final results.

Let's trace the execution of our `Scan -> Select -> Aggregate` plan to see how this works. Imagine our query is analyzing a small `sales` table to find the total quantity sold for each product ID, but only for sales where the product ID is between 2 and 7.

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

```ascii
      [executeQuery loop]
              |
              v
+---------------------------+
| HashAggregationOperator   |  (Groups by product_id, SUMs quantity)
+---------------------------+
              ^
              |
+---------------------------+
|      SelectOperator       |  (Filters for product_id > 2 AND < 7)
+---------------------------+
              ^
              |
+---------------------------+
|       ScanOperator        |  (Reads from the 'sales' table)
+---------------------------+
```

#### Phase 1: Materialization

This phase is triggered by a single call: `hashAggregationOperator.open()`. Although it's just one line of code from the client's perspective, it sets off a chain reaction that consumes the entire input dataset.

1.  **`executeQuery` calls `hashAggregationOperator.open()`.**
2.  The `HashAggregationOperator` must prepare to receive data. As part of its own `open()` logic, it first calls `open()` on its child, the `selectOperator`.
3.  The `SelectOperator` does the same, calling `open()` on its child, the `scanOperator`. The `ScanOperator` prepares to read the first page of the `sales` table from disk. The pipeline is now initialized.
4.  Now, the crucial step occurs inside `hashAggregationOperator.open()`. It enters an internal `while` loop that repeatedly calls `selectOperator.next()`. This is the "pull" that drives the materialization.
5.  Let's trace the first tuple. `hashAggregationOperator` calls `selectOperator.next()`.
    *   `selectOperator` calls `scanOperator.next()`, which reads the first tuple: `{1, 10}`.
    *   `selectOperator` applies its predicate (`product_id > 2 AND < 7`). The tuple `{1, 10}` fails this test. The `selectOperator` loops, calling `scanOperator.next()` again.
6.  The `scanOperator` reads the second tuple: `{3, 5}`.
    *   This tuple passes the `selectOperator`'s filter. The `selectOperator` returns `true`, and its output buffer now holds `{3, 5}`.
7.  Control returns to the `hashAggregationOperator`'s internal loop. It receives the tuple `{3, 5}`.
    *   It extracts the group key, `product_id = 3`.
    *   It looks up `3` in its internal hash table. It's not there, so it creates a new entry: `3 -> {sum: 5}`.
8.  The `hashAggregationOperator`'s loop continues, calling `selectOperator.next()` again. This process repeats for the entire table:
    *   `{5, 20}` is read and passed by `Select`. The hash table is updated: `5 -> {sum: 20}`.
    *   `{3, 15}` is read and passed by `Select`. The hash table entry for key `3` is found and updated: `3 -> {sum: 5 + 15 = 20}`.
    *   `{8, 100}` is read but rejected by `Select`.
    *   `{5, 30}` is read and passed by `Select`. The hash table entry for key `5` is updated: `5 -> {sum: 20 + 30 = 50}`.
9.  Finally, the `scanOperator` reaches the end of the table and its `next()` method returns `false`. This `false` propagates up to the `selectOperator`, which in turn returns `false` to the `hashAggregationOperator`.
10. The internal `while` loop inside `hashAggregationOperator.open()` terminates. The materialization phase is complete. The operator's internal state now contains the final, aggregated results.

**`HashAggregationOperator` Internal State (after `open()`):**

| Key (product_id) | Aggregate State (SUM) |
| :--------------- | :-------------------- |
| 3                | 20                    |
| 5                | 50                    |

Only now, after all this work, does the `hashAggregationOperator.open()` method finally return control to the `executeQuery` function.

#### Phase 2: Output

With the aggregates fully computed and stored in memory, the [`executeQuery` (line 1268)](#ch13-buzzdb-executequery-1235-1279) function's main loop can begin.

This phase is much simpler. The `HashAggregationOperator` has already done the hard work. It now acts like a simple iterator over its materialized results.

1.  **First call to `hashAggregationOperator.next()`:**
    *   The operator consults its internal hash table iterator. Let's say it points to the entry for key `3`.
    *   It constructs an output tuple from the key and the final aggregate value: `{3, 20}`.
    *   It advances its internal iterator to the next entry (key `5`).
    *   It returns `true`.
    *   The `executeQuery` loop then calls `getOutput()` to retrieve `{3, 20}` and prints it.

2.  **Second call to `hashAggregationOperator.next()`:**
    *   The operator's internal iterator is already pointing at the entry for key `5`.
    *   It constructs the output tuple `{5, 50}`.
    *   It advances its iterator. The iterator now reaches the end of the hash table's contents.
    *   It returns `true`.
    *   The loop retrieves and prints `{5, 50}`.

3.  **Third call to `hashAggregationOperator.next()`:**
    *   The operator's internal iterator has already reached the end.
    *   It returns `false`.

The `while` loop in `executeQuery` terminates. The query is complete. The final step is the call to `hashAggregationOperator.close()`, which cascades down the tree, allowing each operator to release any resources it holds.

This two-phase process—materialize then iterate—is the defining characteristic of a query plan with a blocking operator. It's a powerful pattern but comes with an important trade-off: the blocking operator may require a significant amount of memory to store its intermediate state (the hash table, in this case). If the number of distinct groups is very large, this could become a performance bottleneck, a challenge that more advanced database systems address with techniques we will explore in later chapters.

By adding just one new, composable operator, we have dramatically expanded the capabilities of BuzzDB, transforming it from a simple filter into an analytical engine.

> #### Check Your Understanding
>
> 1.  **Average Calculation:** Suppose you were implementing the `AVG` aggregate function. Why would this still require a blocking operator? What two pieces of information would the operator need to store for each group in its hash table to compute the final average?
> 2.  **Plan Execution:** In the v041 `executeQuery` code, what would happen if the `while` loop mistakenly called `selectOperator.next()` instead of `hashAggregationOperator.next()`? What would the output look like for our example `sales` table?
> 3.  **Memory Usage:** Consider a query that calculates `COUNT(*)` for a table with 1 billion rows and 100 million unique groups. What is the primary memory pressure created by the `HashAggregationOperator` in this scenario?

## Broader Context and Alternative Strategies

In the previous section, we dissected BuzzDB’s `HashAggregationOperator`. It is an elegant and effective implementation of a core database feature. The logic is straightforward: as it pulls tuples from its child operator, it uses an in-memory hash table to collect them into groups. For each tuple, it extracts the `GROUP BY` key, hashes it, finds the corresponding entry in the table, and updates the running aggregate values. Once the entire input has been consumed, the operator iterates through the hash table and transforms the completed groups into output tuples.

This design is a perfect example of a *blocking operator*. The call to `open()` does all the work, reading every single input tuple before the first call to `next()` can return a result. You can see this clearly in the implementation: the `while (input->next())` loop on line 994 must complete and populate the `hash_table` before the operator can even begin to prepare its `output_tuples`.

This approach works wonderfully as long as one critical assumption holds: the hash table, which contains one entry for every distinct group, must fit entirely in main memory. For a query like `SELECT country, COUNT(*) FROM users GROUP BY country`, this is a safe bet. There are fewer than 200 countries in the world; the hash table will be trivially small. But what about a query like `SELECT user_id, COUNT(*) FROM web_logs GROUP BY user_id` on a table with billions of rows and millions of unique users? The `hash_table` could easily grow to consume gigabytes of RAM, potentially exhausting available memory and causing the entire query to fail.

Source excerpts:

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

### Alternative: Sorting-Based Aggregation

Instead of using a hash table to logically bring tuples with the same key together, a sorting-based approach physically rearranges the data. If we sort the entire dataset by the `GROUP BY` key(s), all tuples belonging to the same group will become adjacent to one another in the sorted output. This simple fact allows us to compute aggregates with a single, efficient scan over the sorted data.

The algorithm works like a state machine. It reads one tuple at a time from the sorted input, keeping track of the "current" group's key and its running aggregate values. When it encounters a tuple whose key is different from the current group's key, it knows that the previous group is complete. At that moment, it can emit the final aggregate result for the completed group and then initialize a new group using the data from the tuple it just read.

Let's trace this process with a concrete example. Imagine we have an `Employees` table and we want to run the following query:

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

1.  **Initialize:** `current_department` is `NULL`, `current_count` is `0`.
2.  **Read Row 1:** `(101, Alice, Engineering)`. The department 'Engineering' is different from `current_department`. This marks the start of a new group.
    *   Set `current_department = 'Engineering'`.
    *   Set `current_count = 1`.
3.  **Read Row 2:** `(103, Charlie, Engineering)`. The department 'Engineering' matches `current_department`. We are still in the same group.
    *   Increment `current_count` to `2`.
4.  **Read Row 3:** `(106, Frank, Engineering)`. The department 'Engineering' still matches.
    *   Increment `current_count` to `3`.
5.  **Read Row 4:** `(104, Diana, HR)`. The department 'HR' is different from `current_department` ('Engineering'). This signals the end of the 'Engineering' group.
    *   **Emit Output Row: `('Engineering', 3)`**.
    *   Start a new group for 'HR'. Set `current_department = 'HR'` and `current_count = 1`.
6.  **Read Row 5:** `(102, Bob, Sales)`. The department 'Sales' is different from `current_department` ('HR'). The 'HR' group is finished.
    *   **Emit Output Row: `('HR', 1)`**.
    *   Start a new group for 'Sales'. Set `current_department = 'Sales'` and `current_count = 1`.
7.  **Read Row 6:** `(105, Eve, Sales)`. The department 'Sales' matches `current_department`.
    *   Increment `current_count` to `2`.
8.  **End of Input:** There are no more rows to read. The last group we were processing ('Sales') is now complete.
    *   **Emit Output Row: `('Sales', 2)`**.

This scan-based approach requires very little memory for the aggregation step itself—just enough to hold the state for a single group. The main cost is the initial sort. Crucially, database systems are not limited to in-memory sorting. They employ a technique called *external merge sort* to sort datasets that are far too large to fit in RAM. This algorithm works by making multiple passes over the data, creating smaller, sorted chunks (called "runs") on disk and then progressively merging them into a single sorted output. While a full discussion of external sorting is a topic for another chapter, its existence is what makes sorting-based aggregation a robust and scalable strategy, unlike the simple in-memory hash aggregation in BuzzDB, which fails when memory is exhausted.

### Hashing vs. Sorting: The Trade-offs

We now have two fundamentally different algorithms for aggregation. BuzzDB uses hashing, while many industrial-strength systems can use either hashing or sorting, letting the query optimizer choose the best strategy based on the query, the data, and the system's state. The choice is a classic engineering trade-off, balancing memory usage, I/O patterns, and other performance characteristics.

**Memory Usage**

The most significant difference lies in how the two algorithms use memory.

*   **Hashing:** As we've seen in BuzzDB's `HashAggregationOperator`, memory consumption is directly proportional to the number of distinct groups. The `std::unordered_map<..., FieldVectorHasher> hash_table` on line 992 stores one key-value pair for each unique `GROUP BY` key. This is highly efficient for low-cardinality keys (e.g., `GROUP BY status`, where status is one of a few fixed values) but becomes a liability for high-cardinality keys (e.g., `GROUP BY session_id`).
*   **Sorting:** The memory required for the final aggregation *scan* is constant and minimal. The main memory consumer is the sort operation itself. A fully in-memory sort would require enough RAM to hold the entire dataset. However, an external sort can operate with a fixed-size memory buffer, using it to create and merge runs on disk. Its memory footprint is therefore determined by the buffer size allocated by the system, not by the cardinality of the data.

**I/O and CPU Patterns**

*   **Hashing:** A simple in-memory hash aggregation performs a single pass over the input data. Its access pattern within the hash table is random, which is fast for in-memory operations. However, if the hash table grows so large that the operating system begins to page it to virtual memory on disk, this random access pattern becomes catastrophically slow, a phenomenon known as thrashing. The CPU cost is dominated by computing hashes for each key and managing the hash table data structure.
*   **Sorting:** An external sort performs multiple passes over the data, but its I/O is almost entirely sequential—reading unsorted data, writing sorted runs, and reading runs to merge them. Sequential I/O is orders of magnitude faster than random I/O, especially on traditional spinning disks. The final aggregation is also a single sequential scan. The CPU cost is dominated by the comparisons required to sort the data.

**Output Order**

A subtle but important side effect is the order of the results.

*   **Hashing:** The output of a hash-based aggregation is inherently unordered. The final loop in BuzzDB's `open()` method (lines 1018-1030) iterates over the `hash_table`'s elements. The C++ standard provides no guarantee on the iteration order of `std::unordered_map`. If a user submits a query like `SELECT department, COUNT(*) ... GROUP BY department ORDER BY department`, the database must perform the aggregation and then add a completely separate `SortOperator` to the query plan to order the results.
*   **Sorting:** A sorting-based aggregation produces results that are naturally sorted by the `GROUP BY` key. This is a powerful synergy. For the same query, the database can use a single sort operation to satisfy both the `GROUP BY` and the `ORDER BY` clauses. The aggregation scan is performed on the sorted data, and the results are already in the desired order, eliminating the need for a second, costly sort.

The following table summarizes these trade-offs:

| Feature | Hashing-Based Aggregation (e.g., BuzzDB) | Sorting-Based Aggregation |
| :--- | :--- | :--- |
| **Memory Usage** | Proportional to the number of distinct groups. Excellent for low-cardinality keys. | Requires memory for sorting (can be a fixed-size buffer for external sort). Independent of group cardinality. |
| **I/O Pattern** | One pass over the data. Random memory access. Can be slow if hash table pages to disk. | Multiple sequential passes for external sort. Final aggregation is one sequential scan. |
| **Output Order** | Unordered. Requires a separate sort step for `ORDER BY`. | Naturally ordered by the `GROUP BY` key(s). |
| **Handling Data > Memory** | Simple in-memory versions (like BuzzDB's) fail. Requires complex "spilling" logic (e.g., partitioned hashing). | Handled gracefully by external sorting algorithms. |
| **CPU Cost** | Dominated by hash computations and hash table lookups/insertions. | Dominated by tuple comparisons during the sort phase. |

For a simple educational database like BuzzDB, implementing hash aggregation first is a sensible choice. It's conceptually clean and performs very well on smaller datasets with low-cardinality groups. But for a system to be robust, it must be prepared for the worst-case scenario. Sorting-based aggregation provides that robustness, ensuring that queries can complete successfully even when the data is much larger than memory.

### Beyond Aggregation: Duplicate Elimination

The algorithmic patterns of hashing and sorting are not limited to `GROUP BY` queries. They are fundamental tools for any set-oriented operation. The most common of these is duplicate elimination, as requested by the `SELECT DISTINCT` clause in SQL.

Consider the query `SELECT DISTINCT department, manager FROM Employees`. The goal is to produce a list of unique `(department, manager)` pairs. This problem is structurally identical to aggregation. We can think of it as grouping the data by *all* the selected columns and then, for each group, returning just one representative row. In other words, `SELECT DISTINCT c1, c2` is semantically equivalent to `SELECT c1, c2 ... GROUP BY c1, c2` with no aggregate functions.

Because the problems are the same, the solutions are the same:

1.  **Hashing-Based Duplicate Elimination:** The operator maintains an in-memory hash set. For each input tuple, it attempts to insert it into the set. If the insertion succeeds, the tuple is a new, unique value, and it is passed along as output. If the tuple is already in the set, the insertion fails, and the input tuple is discarded as a duplicate.
2.  **Sorting-Based Duplicate Elimination:** The operator first sorts the entire input stream based on all the relevant columns. Then, it performs a linear scan. It keeps track of the last unique tuple it emitted. If the current input tuple is identical to the last one, it's a duplicate and is discarded. If it's different, it's a new unique value, so it is emitted, and the operator updates its state to remember it as the "last seen" tuple.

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

### When results are ready

**Hash aggregation.** Looking up a group's state in a hash table for each input row. Its memory needs depend on how many different keys it sees.

**Blocking operator.** An operator that must finish consuming its input before producing its first result. BuzzDB's [hash aggregation](#ch13-hashaggregationoperator-open-986-1031) does that work in `open`.

**Streaming aggregation.** Completing a group as soon as its last row is known. Input ordered by the grouping key supplies that guarantee at a key change.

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

A file has 100 groups of 50 rows each. A streaming aggregator receives the groups in key order and needs one row of lookahead to notice a key change. Compare it with [BuzzDB's blocking operator](#ch13-hashaggregationoperator-open-986-1031) on the same input.

1. After how many successful child pulls can each offer its first final total?
2. The client now wants only the largest total. Can it safely stop after the first group? Give a counterexample and distinguish early output from early termination.

## Recommended Papers

### When a sort can shrink its input

[Efficient Sorting, Duplicate Removal, Grouping, and Aggregation](https://doi.org/10.1145/3568027)

Thanh Do, Goetz Graefe, and Jeffrey F. Naughton. *ACM Transactions on Database Systems*, 2022.

Find where duplicate removal or grouping can take place during a sort. What happens to the temporary runs if almost all parcels belong to one depot?

### The shape of an intermediate result

[Query Evaluation Techniques for Large Databases](https://doi.org/10.1145/152610.152611)

Goetz Graefe. *ACM Computing Surveys*, 1993.

Compare hash partitioning and sorting when the next operator also wants depot order. Which work might that operator inherit for free?
