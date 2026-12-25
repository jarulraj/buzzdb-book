# Chapter 14: From Logical Operators to Physical Execution

A query plan specifies how to compute a result. BuzzDB can execute a plan by calling operators one at a time; we can also write a single loop specialized to the same job.

## The Query Translation Problem

There's a small discrepancy in the listing below. The name `lessThanSix` suggests one upper bound. The constructor a couple of lines down says `7`. A row with a 6 in its first field will settle the matter: the comparison uses 7, so the row passes.

Even the constants in this query are part of the C++ program. To change the upper bound we have to edit the code that builds the filter, nestled between the code for the scan and the code for the aggregate.

What we'd like to keep is the ability to fit those operators together. What we'd like to give up is a trip to the compiler every time somebody wants a different report. The arrangement of operators we choose for a request is its **query plan**.

#### `BuzzDB::executeQuery` in `42-buzzdb.cpp:1262-1316` <a id="ch14-buzzdb-executequery-1262-1316"></a>

Shows a manually constructed, hardcoded query plan from a previous version. This motivates the need for a dynamic planner that can respond to different queries.

```cpp {1263,1294,1302,1305}
1262	    void executeQuery() {
1263	        ScanOperator scanOperator(buffer_manager);
1264	
1265	        CreateIndexOperator createIndexOperator(scanOperator, 0); // Assuming we want to index on the first attribute
    ...
1276	        auto greaterThanTwo = std::make_unique<SimplePredicate>(
1277	            SimplePredicate::Operand(0),
1278	            SimplePredicate::Operand(std::make_unique<Field>(2)),
1279	            SimplePredicate::ComparisonOperator::GT
1280	        );
1281	
1282	        auto lessThanSix = std::make_unique<SimplePredicate>(
1283	            SimplePredicate::Operand(0),
1284	            SimplePredicate::Operand(std::make_unique<Field>(7)),
1285	            SimplePredicate::ComparisonOperator::LT
1286	        );
    ...
1289	        auto complexPredicate = std::make_unique<ComplexPredicate>(ComplexPredicate::LogicOperator::AND);
1290	        complexPredicate->addPredicate(std::move(greaterThanTwo));
1291	        complexPredicate->addPredicate(std::move(lessThanSix));
1292	
1293	        // Use ComplexPredicate with SelectOperator
1294	        SelectOperator selectOperator(scanOperator, std::move(complexPredicate));
1295	
1296	        std::vector<AggrFunc> aggrFuncs{
1297	            {AggrFuncType::SUM, 1}, // Summing the values of the second attribute
1298	        };
1299	
1300	        std::vector<size_t> groupByAttrs{0}; // Group by the first attribute
1301	
1302	        HashAggregationOperator hashAggregationOperator(selectOperator, groupByAttrs, aggrFuncs);
1303	
1304	        hashAggregationOperator.open(); // Prepare the operator, perform aggregations
1305	        while (hashAggregationOperator.next()) {
1306	            const auto& aggregatedFields = hashAggregationOperator.getOutput(); // Get aggregated results
    ...
1315	
1316	    }
```

### From 'What' to 'How'

The registrar has a simpler request than the one we saw earlier: the names of all Computer Science majors. The university keeps a million records in `students`, each with a `student_id`, a `name`, and a `major`. Here's the whole request in SQL:

```sql
SELECT name FROM students WHERE major = 'CS';
```

This SQL statement is declarative. It describes the properties of the desired result set—records from the `students` table where the `major` field is 'CS'—but it prescribes no specific algorithm for finding them. The database system is free to fulfill this request in any way it sees fit.

Consider two possible strategies, or execution plans, the system could devise.

**Plan A: The Full Table Scan**

The most straightforward approach is to simply read every single record in the table and check if it meets the criteria. This is called a **full table scan**. The procedural steps would look something like this:

1.  Start at the beginning of the `students` table file.
2.  For each record in the table:
    a. Read the record into memory.
    b. Examine the value in the `major` column.
    c. If the value is 'CS', copy the `name` column into the result buffer.
    d. If not, discard the record.
3.  Continue until the last record has been processed.
4.  Return the result buffer to the user.

This plan is simple and guaranteed to be correct. Its primary drawback is that its performance is directly proportional to the size of the entire table. To find the few students majoring in 'CS', it must read the data for all one million students, regardless of their major.

**Plan B: The Index Scan**

Now, suppose the database maintains an **index** on the `major` column. An index is a specialized data structure, often a B+ Tree, that maps column values to the specific locations of the records containing those values. With this index in place, the database can formulate a much more efficient plan:

1.  Access the index on the `major` column.
2.  Search the index for the key 'CS'.
3.  The index will provide a list of all record identifiers (TIDs) for students majoring in 'CS'.
4.  For each record identifier in this list:
    a. Use the identifier to directly fetch the corresponding record from the table file.
    b. Copy the `name` column from the fetched record into the result buffer.
5.  Return the result buffer to the user.

This **index scan** plan avoids reading the entire table. It uses the index to precisely locate only the records that are relevant to the query.

**Comparing the Costs**

The performance difference between these two plans comes down to the amount of data they must read from storage, a metric often measured in I/O operations (or page reads). Let's assume our one million student records are stored across 10,000 disk pages and that 1,000 students are 'CS' majors.

| Plan                  | Description                                                              | Estimated I/O Cost (Page Reads) |
| --------------------- | ------------------------------------------------------------------------ | ------------------------------- |
| **Full Table Scan**   | Reads every page of the table to check each record.                      | 10,000                          |
| **Index Scan**        | Reads a few index pages, then one data page for each matching record.    | ~3 (index) + 1,000 (data) = 1,003 |

In this scenario, the index scan requires an order of magnitude fewer I/O operations. If each page read takes 10 milliseconds, the table scan would take 100 seconds, while the index scan would take about 10 seconds. For a user waiting for an interactive response, this is the difference between a usable system and an unusable one.

This simple example highlights the core of the query translation problem. The database must not only generate a correct procedural plan from a declarative query, but it must also be able to choose an *efficient* plan from a set of valid alternatives. A system that can only execute one fixed plan for a given operation is fundamentally limited.

### The Limits of a Hardcoded Plan

When building a database from the ground up, it's often practical to first implement the core execution components—operators for scanning, filtering, joining, and aggregating data—and test them in isolation. A common way to do this is to write a test harness that manually wires these components together to execute a single, specific query. This is an excellent development tool, but it also serves as a powerful illustration of what a database *cannot* be: a static program that only knows how to answer one question.

An earlier version of BuzzDB contained exactly such a mechanism. The `executeQuery` function did not accept a SQL string as input. Instead, the logic of a query was hardcoded directly into the C++ source.

Let's examine how this function constructs and executes a plan. The query it performs is conceptually equivalent to something like this in SQL:

```sql
SELECT attr_0, SUM(attr_1)
FROM some_table
WHERE attr_0 > 2 AND attr_0 < 7
GROUP BY attr_0;
```

The C++ code to execute this query builds a tree of **operator** objects, where each operator performs one piece of the work. Data flows from the bottom of the tree upwards.

The process begins at the source of the data, the [`ScanOperator` (lines 1262-1263)](#ch14-buzzdb-executequery-1262-1316).

This `scanOperator` is the implementation of our "Full Table Scan" plan. When asked for a record, it will read the next available record from the underlying table, proceeding sequentially from beginning to end. It forms the foundation of the operator tree.

Next, the code defines the filtering logic, which corresponds to the `WHERE` clause. It builds two [`SimplePredicate` (lines 1276-1286)](#ch14-buzzdb-executequery-1262-1316) objects, one for `attr_0 > 2` and another for `attr_0 < 7`.

Notice how every detail is fixed in the code: the column to check (attribute `0`), the comparison operators (`GT` and `LT`), and the literal values to compare against (`2` and `7`). These predicates are then combined and fed into a [`SelectOperator` (line 1294)](#ch14-buzzdb-executequery-1262-1316), which sits on top of the `ScanOperator` in our plan tree.

The `selectOperator`'s job is to pull records from its child (`scanOperator`), apply the predicate to each one, and only pass along the records that satisfy the condition.

Finally, the plan specifies an aggregation. A `HashAggregationOperator` is constructed to handle the `GROUP BY` and [`SUM()` (lines 1296-1302)](#ch14-buzzdb-executequery-1262-1316) operations.

This operator is configured to group records based on the value of attribute `0` and to compute the `SUM` of attribute `1` for each group. It pulls its input from the `selectOperator`.

The final structure is an operator tree that looks like this:

```
      HashAggregationOperator (GROUP BY attr_0, SUM(attr_1))
               |
        SelectOperator (WHERE attr_0 > 2 AND attr_0 < 7)
               |
          ScanOperator (FROM some_table)
```

The query is executed by pulling data from the top of the tree. The `while (hashAggregationOperator.next())` loop repeatedly asks the aggregation operator for the next result tuple until there are no more. In response, the `HashAggregationOperator` pulls all tuples from the `SelectOperator`, which in turn pulls all tuples from the `ScanOperator`, filtering them along the way.

This hardcoded plan is a perfect example of a procedural "how." It is a concrete, executable recipe. But its rigidity is its fatal flaw. To answer a different question—for example, to calculate the `AVG` instead of the `SUM`, or to filter on `attr_0 = 10`—a developer would need to modify the C++ source code and recompile the entire database system. This is untenable for a general-purpose database, which must be ready to answer any valid query a user can formulate, at any time.

This early version of BuzzDB demonstrates *what* an execution plan is, but it lacks the critical component that can *create* such a plan on the fly in response to a user's request.

### The Role of the Query Optimizer

The component responsible for solving the translation problem is the **query optimizer**. It is the heart of a modern relational database's query processor, acting as a bridge between the declarative world of SQL and the procedural world of execution operators. Its primary goal is to find a correct and highly efficient execution plan for any given query.

The optimization process is a sophisticated pipeline that typically involves several stages:

1.  **Parsing and Semantic Analysis:** The optimizer first receives the raw SQL query string from the user. A parser converts this string into a structured representation, often an abstract syntax tree (AST). This tree is then analyzed to ensure the query is semantically valid: do the referenced tables and columns exist? Are the data types compatible for the operations being performed?

2.  **Logical Plan Generation:** The valid AST is then converted into a **logical query plan**. This is an algebraic representation of the query, often expressed using relational algebra operators like selection (σ), projection (π), and join (⨝). A logical plan describes the necessary operations but does not commit to specific algorithms. For example, it might specify that two tables must be joined, but not *how* they should be joined (e.g., via a hash join or a nested-loop join).

3.  **Physical Plan Generation and Costing:** This is where the optimizer explores the vast search space of possible execution plans. It transforms the logical plan into one or more **physical query plans**. Each physical plan is a tree of concrete operators, much like the one we saw hardcoded in BuzzDB's `executeQuery`. For each logical operator, the optimizer considers several physical implementations. A logical join might become a physical `HashJoinOperator` or a `SortMergeJoinOperator`. The optimizer then uses a **cost model** to estimate the resource consumption (typically I/O, CPU, and memory) of each potential physical plan. This model relies on statistics about the data, such as table sizes and value distributions, to make its predictions.

4.  **Plan Selection:** Finally, the optimizer selects the physical plan with the lowest estimated cost. This chosen plan is then handed off to the database's execution engine, which carries out the steps by calling `next()` on the root operator, just as our hardcoded loop did.

The journey we will take in the following sections is to build a simplified version of this pipeline for BuzzDB. We will replace the rigid, hardcoded `executeQuery` function with a dynamic query processor. We will start by building a parser to transform SQL strings into a structured format. Then, we will write a planner that can walk this structure and generate a physical operator tree, ready for execution. While we will initially focus on generating just one correct plan, this foundation is the first and most crucial step toward the ultimate goal of a cost-based optimizer that can intelligently choose the best plan among many.

> #### Check Your Understanding
>
> 1.  Consider the query `SELECT AVG(salary) FROM employees WHERE department = 'Sales';`. Describe two possible physical execution plans, similar to the table scan and index scan plans discussed. What specific information about the `employees` table would you need to decide which plan is likely to be more efficient?
>
> 2.  Looking at the hardcoded `executeQuery` function from the earlier BuzzDB version, what specific lines of C++ code would you need to change to compute the `COUNT` of all records where `attr_0` is equal to `10`? (You can ignore the `GROUP BY` for this question).

## From Query String to Logical Plan

A database receives a user's request as a simple string of text. For a human, the query `SELECT name FROM students WHERE major = 'CS'` is immediately understandable. For a computer, it is just a sequence of characters, devoid of inherent meaning. The database's first and most fundamental task is to translate this string into a structured, internal representation that captures the user's intent. This process, known as parsing, transforms the "what" of the user's request from a textual format into a logical one that the query engine can understand and act upon.

This initial representation is called a **logical plan**. It is "logical" because it describes the query's semantics—the operations to be performed (like filtering, grouping, and aggregating) and the data they apply to—without committing to any specific implementation strategy. It is a blueprint, not the finished building. The logical plan for finding computer science majors is the same whether the database ultimately decides to scan the entire student table or use a highly efficient index on the `major` column. Those implementation decisions come later, during query optimization and physical plan generation.

In a full-featured database system, parsing SQL involves complex tools that understand the language's formal grammar, building a detailed structure called an abstract syntax tree. For BuzzDB, we can explore the core principles of this translation using a much simpler query language and a more direct parsing technique. This lets us focus on the conceptual journey from text to logic without getting lost in the intricacies of SQL's syntax. The goal remains the same: to convert a flat string into a structured plan that the rest of the system can use to produce an answer.

Source excerpts:

#### `parseQuery` in `44-buzzdb.cpp:1133-1183` <a id="ch14-parsequery-1133-1183"></a>

The simple, regex-based parser that translates a query string into the logical QueryComponents struct.

```cpp {1152-1154,1168-1169,1171-1172}
1133	QueryComponents parseQuery(const std::string& query) {
1134	    QueryComponents components;
1135	
1136	    // Parse selected attributes
1137	    std::regex selectRegex("\\{(\\d+)\\}(, \\{(\\d+)\\})?");
    ...
1150	    std::regex sumRegex("SUM\\{(\\d+)\\}");
1151	    std::smatch sumMatches;
1152	    if (std::regex_search(query, sumMatches, sumRegex)) {
1153	        components.sumOperation = true;
1154	        components.sumAttributeIndex = std::stoi(sumMatches[1]) - 1;
1155	    }
1156	
1157	    // Check for GROUP BY clause
1158	    std::regex groupByRegex("GROUP BY \\{(\\d+)\\}");
1159	    std::smatch groupByMatches;
1160	    if (std::regex_search(query, groupByMatches, groupByRegex)) {
1161	        components.groupBy = true;
1162	        components.groupByAttributeIndex = std::stoi(groupByMatches[1]) - 1;
1163	    }
1164	
1165	    // Extract WHERE conditions more accurately
1166	    std::regex whereRegex("\\{(\\d+)\\} > (\\d+) and \\{(\\d+)\\} < (\\d+)");
1167	    std::smatch whereMatches;
1168	    if (std::regex_search(query, whereMatches, whereRegex)) {
1169	        components.whereCondition = true;
1170	        // Correctly identify the attribute index for the WHERE condition
1171	        components.whereAttributeIndex = std::stoi(whereMatches[1]) - 1;
1172	        components.lowerBound = std::stoi(whereMatches[2]);
1173	        // Ensure the same attribute is used for both conditions
1174	        if (std::stoi(whereMatches[3]) - 1 == components.whereAttributeIndex) {
1175	            components.upperBound = std::stoi(whereMatches[4]);
1176	        } else {
1177	            std::cerr << "Error: WHERE clause conditions apply to different attributes." << std::endl;
1178	            // Handle error or set components.whereCondition = false;
1179	        }
1180	    }
1181	
1182	    return components;
1183	}
```

#### `QueryComponents` in `44-buzzdb.cpp:1121-1131` <a id="ch14-querycomponents-1121-1131"></a>

Defines the struct that holds the parsed, logical components of a query. This serves as BuzzDB's simple logical plan representation.

```cpp {1123-1128}
1121	struct QueryComponents {
1122	    std::vector<int> selectAttributes;
1123	    bool sumOperation = false;
1124	    int sumAttributeIndex = -1;
1125	    bool groupBy = false;
1126	    int groupByAttributeIndex = -1;
1127	    bool whereCondition = false;
1128	    int whereAttributeIndex = -1;
1129	    int lowerBound = std::numeric_limits<int>::min();
1130	    int upperBound = std::numeric_limits<int>::max();
1131	};
```

### A Simple Language for Queries

Instead of full SQL, BuzzDB uses a compact, custom query language designed to express a few key database operations: filtering, grouping, and aggregation. This language is not meant for end-users but serves as a clear and simple input for our query processor, allowing us to study its internal workings.

Let's consider a typical query in BuzzDB's language:

`SUM{1} GROUP BY {1} WHERE {1} > 2 and {1} < 6`

At first glance, this looks like a stripped-down version of SQL. Each part of the string corresponds to a familiar database concept:

*   **`SUM{1}`**: This is an aggregation clause. It instructs the database to compute the sum of the values in an attribute. The `{1}` is a placeholder for the attribute's position. In BuzzDB's convention, this refers to the *first* attribute of the table (a 1-based index).
*   **`GROUP BY {1}`**: This is a grouping clause. It tells the database to partition the rows into groups based on the unique values in the specified attribute, which is again the first attribute (`{1}`). The `SUM` operation will then be applied to each of these groups individually.
*   **`WHERE {1} > 2 and {1} < 6`**: This is a filtering clause, or a predicate. It directs the database to consider only those rows where the value of the first attribute (`{1}`) is greater than 2 and less than 6.

To make this concrete, imagine a simple table named `ProductSales` with two attributes: `(ProductID, QuantitySold)`.

| ProductID | QuantitySold |
| :-------- | :----------- |
| 1         | 10           |
| 3         | 5            |
| 4         | 8            |
| 3         | 12           |
| 5         | 20           |
| 7         | 15           |

The query `SUM{2} GROUP BY {1} WHERE {1} > 2 and {1} < 6` would be interpreted as: "For each `ProductID`, calculate the total `QuantitySold`, but only consider products whose `ProductID` is between 3 and 5 (exclusive of 2, inclusive of 3, 4, 5)."

The processing would conceptually follow these steps:
1.  **Filter (WHERE):** Keep only the rows where `ProductID` is greater than 2 and less than 6.
    | ProductID | QuantitySold |
    | :-------- | :----------- |
    | 3         | 5            |
    | 4         | 8            |
    | 3         | 12           |
    | 5         | 20           |
2.  **Group (GROUP BY):** Partition the filtered rows by `ProductID`.
    *   Group `ProductID = 3`: `(3, 5)`, `(3, 12)`
    *   Group `ProductID = 4`: `(4, 8)`
    *   Group `ProductID = 5`: `(5, 20)`
3.  **Aggregate (SUM):** For each group, sum the `QuantitySold`.
    *   Group 3: `5 + 12 = 17`
    *   Group 4: `8 = 8`
    *   Group 5: `20 = 20`

The final result would be a set of key-value pairs: `(3, 17)`, `(4, 8)`, and `(5, 20)`.

This simple language, while limited, contains all the essential components—selection, aggregation, and grouping—that form the basis of analytical queries. By parsing this string, BuzzDB can begin the process of turning this declarative request into an executable procedure.

### Parsing with Regular Expressions

The first step in understanding the query string is to break it apart and extract its meaningful components. BuzzDB accomplishes this with its `parseQuery` function, which uses a series of regular expressions to find and dissect the different clauses. A regular expression, or regex, is a powerful tool for pattern matching in text. While a full SQL parser requires a more sophisticated approach, regex is perfectly suited for the rigid structure of BuzzDB's mini-language.

The `parseQuery` function begins by initializing an empty [`QueryComponents` (lines 1133-1182)](#ch14-parsequery-1133-1183) struct. This struct will hold the parsed information, acting as the structured logical plan.

The function then applies a sequence of regular expressions, one for each potential part of the query.

#### Parsing Aggregations and Grouping

The logic for parsing the `SUM` and `GROUP BY` clauses is straightforward. Let's look at the [`SUM` (lines 1150-1154)](#ch14-parsequery-1133-1183) parser.

The regular expression `SUM\\{(\\d+)\\}` is designed to find the literal string `SUM` followed by an opening brace `{`, one or more digits `(\\d+)`, and a closing brace `}`. The parentheses around `\\d+` create a "capture group," which saves the matched digits.

When `std::regex_search` finds a match in the query string, the details are stored in `sumMatches`. `sumMatches[0]` contains the entire matched string (e.g., `SUM{1}`), while `sumMatches[1]` contains the content of the first capture group—the digits themselves (e.g., `"1"`).

The code then does two things:
1.  It sets `components.sumOperation = true`, flagging that an aggregation is requested.
2.  It converts the captured string of digits to an integer using `std::stoi` and subtracts 1. This is a crucial detail: it translates the 1-based attribute index from the user-facing query language to the 0-based index used internally in C++ arrays and vectors. So, `{1}` becomes index `0`.

The parsing logic for the `GROUP BY` clause is nearly identical, using the regex `GROUP BY \\{(\\d+)\\}` to find its corresponding pattern and populate the `groupBy` and `groupByAttributeIndex` fields in the `components` struct.

#### Parsing the WHERE Clause

The [`WHERE` (lines 1166-1177)](#ch14-parsequery-1133-1183) clause parser is slightly more complex, as it needs to extract an attribute index and two literal values for a range comparison.

The regex `\\{(\\d+)\\} > (\\d+) and \\{(\\d+)\\} < (\\d+)` is highly specific. It looks for exactly this pattern: `{attr1} > val1 and {attr2} < val2`. It has four capture groups:
1.  `whereMatches[1]`: The attribute index for the `>` comparison.
2.  `whereMatches[2]`: The literal value for the lower bound.
3.  `whereMatches[3]`: The attribute index for the `<` comparison.
4.  `whereMatches[4]`: The literal value for the upper bound.

After extracting the attribute index and lower bound from the first part of the condition, the parser performs a small but important semantic check: `if (std::stoi(whereMatches[3]) - 1 == components.whereAttributeIndex)`. This line verifies that the attribute used in the less-than comparison is the *same* as the one used in the greater-than comparison. BuzzDB's simple query processor is only designed to handle range predicates on a single attribute. If this check fails, it prints an error, acknowledging a query it cannot handle.

This regex-based approach is effective for BuzzDB's simple language, but it also highlights the limitations of the technique. The parser is brittle; it would fail if the query used `WHERE {1} < 6 and {1} > 2` because the order of the conditions is hardcoded into the regular expression. It also cannot handle other operators (like `=`, `<=`, or `OR`), different data types, or more complex expressions. For a language as rich and flexible as SQL, this approach would be untenable. Real-world systems use parser generators like ANTLR or Yacc/Bison, which build a complete parse tree based on a formal grammar of the language, providing a much more robust and flexible foundation for query processing.

### Representing the Query's Logic

After `parseQuery` has successfully run, the raw query string has been transformed into a `QueryComponents` struct. This struct is BuzzDB's version of a logical plan. It is a clean, language-independent representation of the query's intent.

Let's examine the structure that holds this plan (see [`QueryComponents`, lines 1121-1130](#ch14-querycomponents-1121-1131)).

Each field in this struct directly corresponds to a semantic component of the query. The boolean flags (`sumOperation`, `groupBy`, `whereCondition`) indicate which clauses were present. The integer fields store the necessary details: which attribute to sum, which to group by, which to filter on, and the bounds for that filter.

The default values are chosen carefully. Boolean flags default to `false`, and attribute indices default to `-1`, an invalid value that clearly indicates the corresponding clause was not found. The `lowerBound` and `upperBound` default to the minimum and maximum possible integer values, respectively. This is a clever design choice: if no `WHERE` clause is present, a tuple's value will always fall between `INT_MIN` and `INT_MAX`, effectively making the filter a no-op. The execution engine can apply the filter logic unconditionally, and it will behave correctly whether a `WHERE` clause was parsed or not.

Let's trace the state of the `QueryComponents` struct as our example query, `SUM{1} GROUP BY {1} WHERE {1} > 2 and {1} < 6`, is parsed.

| `QueryComponents` Field   | Initial Value                 | Value After Parsing               | Origin in Query String                  |
| ------------------------- | ----------------------------- | --------------------------------- | --------------------------------------- |
| `sumOperation`            | `false`                       | `true`                            | `SUM{1}`                                |
| `sumAttributeIndex`       | `-1`                          | `0`                               | `{1}` in `SUM` clause                   |
| `groupBy`                 | `false`                       | `true`                            | `GROUP BY {1}`                          |
| `groupByAttributeIndex`   | `-1`                          | `0`                               | `{1}` in `GROUP BY` clause              |
| `whereCondition`          | `false`                       | `true`                            | `WHERE {1} > 2 and {1} < 6`             |
| `whereAttributeIndex`     | `-1`                          | `0`                               | `{1}` in `WHERE` clause                 |
| `lowerBound`              | `std::numeric_limits<int>::min()` | `2`                               | `> 2`                                   |
| `upperBound`              | `std::numeric_limits<int>::max()` | `6`                               | `< 6`                                   |

*(Note: The `selectAttributes` field is populated by a general-purpose regex in BuzzDB that matches any `{d}` pattern. For this specific query, it would contain multiple entries, but the more specific `SUM`, `GROUP BY`, and `WHERE` parsers correctly extract the attributes relevant to their operations.)*

This populated struct is the final output of the parsing stage. The ambiguity and messiness of the raw text are gone. In its place is a canonical, structured representation that the next component of the database, the query executor, can interpret. The executor no longer needs to know about regular expressions or string manipulation; it can simply check `if (components.whereCondition)` and, if true, use the `whereAttributeIndex`, `lowerBound`, and `upperBound` to filter tuples. This separation of concerns—parsing from execution—is a cornerstone of database architecture.

### Broader Context: Relational Algebra

BuzzDB's `QueryComponents` struct is a simple, practical implementation of a logical plan. In the broader field of database systems, logical plans are formally described using **relational algebra**, a mathematical framework for manipulating relations (tables). Relational algebra provides a set of operators that form the building blocks of any query.

A full-featured DBMS parser would translate an SQL query into a tree of these operators. Let's see how our BuzzDB query maps to this formal model. The three main operations in our query correspond to three fundamental relational algebra operators:

1.  **Selection (σ)**: This operator filters rows from a relation based on a predicate. It corresponds to the `WHERE` clause. The expression `σ_{predicate}(R)` represents the set of all tuples in relation `R` that satisfy the `predicate`. For our query, the predicate is `attr1 > 2 AND attr1 < 6`.

2.  **Grouping and Aggregation (γ)**: This operator groups tuples based on a set of attributes and then computes an aggregate function over each group. It corresponds to the `GROUP BY` and `SUM` clauses. The expression `γ_{grouping_attrs, aggregate_functions}(R)` represents the result of this operation. For our query, this would be `γ_{attr1, SUM(attr1)}`.

3.  **Projection (π)**: This operator selects a subset of columns from a relation, discarding the rest. It corresponds to the `SELECT` clause. While our example query focuses on aggregation, a query like `SELECT name, major FROM students` would use projection: `π_{name, major}(students)`.

Using these operators, we can express our query as a single relational algebra expression. The operations are composed, with the output of one serving as the input to the next. Data flows from the bottom up: we start with the base table, filter it, and then perform the grouping and aggregation.

`γ_{attr1, SUM(attr1)}(σ_{attr1 > 2 AND attr1 < 6}(ProductSales))`

This expression is the formal logical plan. It is often visualized as an operator tree, which makes the flow of data explicit:

```
      γ_{attr1, SUM(attr1)}
             |
    σ_{attr1 > 2 AND attr1 < 6}
             |
       ProductSales
```

This tree structure is more than just a visualization; it is a data structure that the query optimizer can manipulate. For example, in a query involving a join and a selection, the optimizer might "push down" the selection operator, performing the filter *before* the expensive join to reduce the amount of data being joined.

BuzzDB's `QueryComponents` struct is essentially a flattened, specialized version of this tree. It doesn't have the nested structure that would allow for complex optimizations, but it perfectly captures the sequence of operations for its limited query language: first filter, then group and aggregate. It is a direct and efficient representation for the task at hand.

By parsing a query string into this logical plan, BuzzDB has taken the first critical step in query processing. It has translated a user's declarative request into a precise, unambiguous set of logical operations. The next challenge is to translate this logical plan into a physical plan—a concrete algorithm that can be executed against the data stored on disk.

---

#### Check Your Understanding

1.  **Parsing a Different Query:** Given the query string `SUM{2} GROUP BY {1}`, what would be the final state of the `sumAttributeIndex`, `groupByAttributeIndex`, and `whereCondition` fields in the `QueryComponents` struct after `parseQuery` completes?

2.  **Parser Limitations:** The `whereRegex` in `parseQuery` fails to parse the clause `WHERE {1} > 5 OR {2} < 10`. Identify at least two reasons for this failure. What do these limitations reveal about the trade-offs of using a simple regex-based parser versus a full grammatical parser?

3.  **Relational Algebra:** Consider a `Students` table with attributes `(student_id, major, gpa)`. Write the relational algebra expression and draw the operator tree for a query that finds the average `gpa` for each `major`, but only for students with a `gpa` greater than 3.0. (Use `AVG` as the aggregate function).

## Assembling a Physical Execution Plan

A logical query plan is a declaration of *what* data we want, but it says nothing about *how* to get it. It's like an architect's blueprint: it shows the final structure—a kitchen here, a living room there—but doesn't specify the order of construction, the tools to use, or the techniques for pouring the foundation. To turn the blueprint into a building, a general contractor must create a construction schedule, assigning specific tasks to concrete-pourers, framers, and electricians.

In a database system, this translation from blueprint to construction plan is the job of the query planner. The planner takes the logical representation of the query and produces a physical execution plan. This physical plan is a tree of concrete algorithms, called physical operators, that will actually perform the work of retrieving, filtering, and transforming data. Each logical operation, like "filter rows" or "group data," can often be implemented by several different physical algorithms. For example, a join could be performed with a hash join, a merge join, or a nested loop join. The planner's job is to choose the best physical operator for each logical step and assemble them into an efficient pipeline.

While sophisticated database systems use complex, cost-based optimizers to choose between many alternative physical plans, the core principle remains the same: translating a declarative request into an executable procedure. BuzzDB employs a much simpler but highly illustrative approach. It uses a straightforward, rule-based planner that directly translates the components of the logical plan into a corresponding tree of physical operators. By examining this process, we can see the fundamental mechanics of query execution in action and appreciate the elegant software architecture that makes it possible.

Source excerpts:

#### `executeQuery` in `44-buzzdb.cpp:1206-1270` <a id="ch14-executequery-1206-1270"></a>

The core of the query planner. It takes the logical QueryComponents and dynamically assembles a physical plan by stacking operator instances.

```cpp {1212,1239-1240,1254-1255,1259-1260}
1206	void executeQuery(const QueryComponents& components, 
1207	                  BufferManager& buffer_manager) {
1208	    // Stack allocation of ScanOperator
1209	    ScanOperator scanOp(buffer_manager);
1210	
1211	    // Using a pointer to Operator to handle polymorphism
1212	    Operator* rootOp = &scanOp;
1213	
1214	    // Buffer for optional operators to ensure lifetime
1215	    std::optional<SelectOperator> selectOpBuffer;
1216	    std::optional<HashAggregationOperator> hashAggOpBuffer;
1217	
1218	    // Apply WHERE conditions
1219	    if (components.whereAttributeIndex != -1) {
    ...
1234	        auto complexPredicate = std::make_unique<ComplexPredicate>(ComplexPredicate::LogicOperator::AND);
1235	        complexPredicate->addPredicate(std::move(predicate1));
1236	        complexPredicate->addPredicate(std::move(predicate2));
1237	
1238	        // Using std::optional to manage the lifetime of SelectOperator
1239	        selectOpBuffer.emplace(*rootOp, std::move(complexPredicate));
1240	        rootOp = &*selectOpBuffer;
1241	    }
1242	
1243	    // Apply SUM or GROUP BY operation
1244	    if (components.sumOperation || components.groupBy) {
    ...
1253	        // Using std::optional to manage the lifetime of HashAggregationOperator
1254	        hashAggOpBuffer.emplace(*rootOp, groupByAttrs, aggrFuncs);
1255	        rootOp = &*hashAggOpBuffer;
1256	    }
1257	
1258	    // Execute the Root Operator
1259	    rootOp->open();
1260	    while (rootOp->next()) {
1261	        // Retrieve and print the current tuple
1262	        const auto& output = rootOp->getOutput();
    ...
1268	    }
1269	    rootOp->close();
1270	}
```

#### `Operator, UnaryOperator, BinaryOperator` in `44-buzzdb.cpp:616-656` <a id="ch14-operator-unaryoperator-binaryope-616-656"></a>

The abstract base classes that define the iterator model interface, enabling the composition of different operators into a single query plan.

```cpp {621,625,628,633}
616	class Operator {
617	    public:
618	    virtual ~Operator() = default;
619	
620	    /// Initializes the operator.
621	    virtual void open() = 0;
622	
623	    /// Tries to generate the next tuple. Return true when a new tuple is
624	    /// available.
625	    virtual bool next() = 0;
626	
627	    /// Destroys the operator.
628	    virtual void close() = 0;
629	
630	    /// This returns the pointers to the Fields of the generated tuple. When
631	    /// `next()` returns true, the Fields will contain the values for the
632	    /// next tuple. Each `Field` pointer in the vector stands for one attribute of the tuple.
633	    virtual std::vector<std::unique_ptr<Field>> getOutput() = 0;
634	};
635	
636	class UnaryOperator : public Operator {
637	    protected:
638	    Operator* input;
639	
640	    public:
641	    explicit UnaryOperator(Operator& input) : input(&input) {}
642	
643	    ~UnaryOperator() override = default;
644	};
645	
646	class BinaryOperator : public Operator {
647	    protected:
648	    Operator* input_left;
649	    Operator* input_right;
650	
651	    public:
652	    explicit BinaryOperator(Operator& input_left, Operator& input_right)
653	        : input_left(&input_left), input_right(&input_right) {}
654	
655	    ~BinaryOperator() override = default;
656	};
```

### The Building Blocks: Physical Operators

The "workers" in our construction analogy are the physical operators. In BuzzDB, these are C++ classes like `ScanOperator`, `SelectOperator`, and `HashAggregationOperator`. Each of these classes implements a specific data-processing algorithm. A `ScanOperator` knows how to read tuples sequentially from a table on disk. A `SelectOperator` knows how to apply a predicate to a stream of tuples, discarding those that don't match. A `HashAggregationOperator` knows how to consume tuples and group them into a hash table to compute an aggregate like `SUM`.

While each operator performs a different task, they all share a common interface. This is the key to making them work together. This common contract is defined by the [`Operator` (lines 616-633)](#ch14-operator-unaryoperator-binaryope-616-656) abstract base class, which embodies the iterator model we've seen before.

Every physical operator in BuzzDB must provide implementations for these four pure virtual functions:
-   `open()`: Prepares the operator for execution. This might involve allocating memory (like a hash table for aggregation), opening a file, or initializing internal state.
-   `next()`: This is the heart of the iterator model. When called, the operator produces one output tuple. It returns `true` if a tuple was successfully produced and `false` if there is no more data to output. The caller can then use `getOutput()` to access the tuple's contents.
-   `getOutput()`: Returns the most recent tuple produced by `next()`. The data is owned by the operator and is typically valid only until the next call to `next()`.
-   `close()`: Cleans up any resources the operator acquired during its lifetime. This is called after the last tuple has been processed.

This uniform interface is a powerful abstraction. It means that any operator can be "plugged into" any other operator without either one needing to know the concrete type or internal workings of the other. An operator that needs to process data simply treats its input as a generic `Operator` and pulls tuples from it by calling `next()`. This concept is further formalized by helper classes like [`UnaryOperator` (lines 636-641)](#ch14-operator-unaryoperator-binaryope-616-656), which represents any operator that has a single child in the plan tree.

A `SelectOperator`, for example, inherits from `UnaryOperator`. Its `next()` method will, in a loop, call `input->next()` to get a tuple from its child, check if the tuple satisfies the selection predicate, and if it does, return `true`. If not, it loops and pulls the next tuple, continuing until it either finds a matching tuple or its input runs out of data. The `SelectOperator` doesn't care if its `input` is a `ScanOperator` reading from a table or another `SelectOperator` performing a different filter. It only cares that the input object respects the `Operator` contract.

### A Rule-Based Planner

With our set of physical operator building blocks, we now need a "general contractor" to assemble them into a valid plan. In BuzzDB, this role is played by the `executeQuery` function. It acts as a simple, direct planner. It doesn't weigh the costs of different alternatives; instead, it follows a fixed set of rules based on the structure of the `QueryComponents` object it receives.

Let's walk through its logic. The function's goal is to build a tree of operators and return a pointer to the root of that tree—the final operator in the pipeline from which the client will pull results (see [`executeQuery`, lines 1206-1212](#ch14-executequery-1206-1270)).

Execution planning begins at the bottom of the tree. Since every query in our simple system must read from the base table, the plan always starts with a `ScanOperator`. The `scanOp` object is created on the stack, and a pointer, `rootOp`, is initialized to point to it. This `rootOp` pointer is dynamic; it will always point to the current top-most operator in the plan as we build it upwards.

The function then inspects the `QueryComponents` to decide which other operators, if any, are needed. This is where the "rules" come in.

**Rule 1: Apply a Filter for a `WHERE` Clause**

The first rule checks if the query has a `WHERE` clause. In the `QueryComponents` struct, this is indicated by [`whereAttributeIndex` (lines 1215-1240)](#ch14-executequery-1206-1270) being a valid index (not -1).

If this condition is true, the planner decides a `SelectOperator` is needed. It first constructs the predicate logic based on the bounds specified in the query. Then, it creates the `SelectOperator` instance. Notice the constructor call: `selectOpBuffer.emplace(*rootOp, ...)`. The first argument, `*rootOp`, is the *current* root of the plan (which at this point is the `ScanOperator`). This wires the new `SelectOperator`'s input to the `ScanOperator`.

The new `SelectOperator` is then placed at the top of the plan. The line `rootOp = &*selectOpBuffer;` updates the `rootOp` pointer to point to this newly created `SelectOperator`. The plan, which was just a single `ScanOperator`, has now become a two-level tree with `SelectOperator` as the new root.

A quick note on the C++ implementation: The use of `std::optional` is a clever technique for managing the lifetime of the operators. The `SelectOperator` and `HashAggregationOperator` are only needed for certain queries. Instead of allocating them on the heap with `new`, which would require manual memory management with `delete`, they are stored in `std::optional` wrappers. These wrappers are allocated on the stack. If the `if` condition is met, `emplace` constructs the operator object *in-place* within the optional's storage. The object then exists for the entire duration of the `executeQuery` function's scope, and is automatically destroyed when the function returns. This provides the necessary lifetime for the `rootOp` pointer to remain valid without the complexity of heap allocation.

**Rule 2: Apply Aggregation for `SUM` or `GROUP BY`**

The next rule checks for aggregation (see [`executeQuery`, lines 1216-1255](#ch14-executequery-1206-1270)).

If the `QueryComponents` indicate a `SUM` or `GROUP BY` operation, the planner adds a `HashAggregationOperator` to the plan. The logic is identical to the `SelectOperator` case. The `HashAggregationOperator` is constructed, taking the *current* `rootOp` as its input. This `rootOp` could be the `ScanOperator` (if there was no `WHERE` clause) or the `SelectOperator` (if there was). The `rootOp` pointer is then updated again to point to the new `HashAggregationOperator`, making it the new root of the plan.

After these rules have been applied, [`rootOp` (lines 1259-1269)](#ch14-executequery-1206-1270) points to the final operator in the pipeline. The function then executes the plan using the standard iterator protocol.

The beauty of this design is that the execution loop is completely generic. It doesn't know or care whether `rootOp` points to a `ScanOperator`, a `SelectOperator`, or a `HashAggregationOperator`. It simply calls `open`, `next`, and `close`, trusting the polymorphic nature of C++ and the uniform `Operator` interface to do the right thing.

### Visualizing the Plan

The process of stacking operators in `executeQuery` builds an execution plan tree. Data flows up the tree from the leaves (scans) to the root, while control (calls to `next()`) flows down. Let's visualize the plans generated for a few different queries.

**Query 1: Simple Table Scan**

Consider the query `SELECT * FROM students;`.

The `QueryComponents` for this query would have `whereAttributeIndex` set to -1 and both `sumOperation` and `groupBy` set to false.

Inside `executeQuery`:
1.  A `ScanOperator` is created. `rootOp` points to it.
2.  The `if` condition for the `WHERE` clause is false.
3.  The `if` condition for aggregation is false.
4.  The final `rootOp` points directly to the `ScanOperator`.

The resulting physical plan is a single-node tree:

```
      [ rootOp ]
          |
          v
+------------------+
|   ScanOperator   |
+------------------+
| (reads from disk)|
+------------------+
```

When the execution loop calls `rootOp->next()`, it is directly calling `ScanOperator::next()`, which fetches the next tuple from the buffer manager and presents it as output.

**Query 2: Scan with a Filter**

Now consider `SELECT * FROM students WHERE gpa > 3.5 AND gpa < 4.0;`.

The `QueryComponents` would now have a valid `whereAttributeIndex`.

Inside `executeQuery`:
1.  A `ScanOperator` is created. `rootOp` points to it.
2.  The `if` condition for the `WHERE` clause is **true**.
3.  A `SelectOperator` is created. Its input is set to the `ScanOperator`.
4.  `rootOp` is updated to point to the new `SelectOperator`.
5.  The `if` condition for aggregation is false.
6.  The final `rootOp` points to the `SelectOperator`.

The physical plan is now a two-level tree:

```
        [ rootOp ]
            |
            v
+---------------------+
|   SelectOperator    |
| (gpa > 3.5 AND < 4.0) |
+---------------------+
            |
            | [input]
            v
+---------------------+
|    ScanOperator     |
| (reads from disk)   |
+---------------------+
```

The data flow for this plan is more interesting. When the execution loop calls `rootOp->next()` (which is `SelectOperator::next()`), the `SelectOperator` in turn needs a tuple to evaluate. It calls `input->next()`, which invokes `ScanOperator::next()`. The `ScanOperator` reads a tuple from disk and passes it up. The `SelectOperator` receives the tuple, applies its predicate (`gpa > 3.5 AND gpa < 4.0`), and if the tuple passes, it returns the tuple as its own output. If the tuple fails the predicate, the `SelectOperator` immediately loops, calls `input->next()` again to get the *next* tuple from the scan, and repeats the process until it finds a matching tuple or the scan runs out of data.

**Query 3: Scan, Filter, and Aggregate**

Finally, let's look at a query with all three components: `SELECT SUM(credits) FROM students WHERE gpa > 3.5 AND gpa < 4.0;`.

The `QueryComponents` will have both a `whereAttributeIndex` and `sumOperation` set to true.

Inside `executeQuery`:
1.  A `ScanOperator` is created. `rootOp` points to it.
2.  The `if` for `WHERE` is true. A `SelectOperator` is created, wrapping the `ScanOperator`. `rootOp` now points to the `SelectOperator`.
3.  The `if` for aggregation is **true**.
4.  A `HashAggregationOperator` is created. Its input is set to the current `rootOp` (the `SelectOperator`).
5.  `rootOp` is updated one last time to point to the new `HashAggregationOperator`.
6.  The final `rootOp` points to the `HashAggregationOperator`.

This produces a three-level execution tree:

```
            [ rootOp ]
                |
                v
+-------------------------------+
|   HashAggregationOperator   |
|          (SUM(credits))       |
+-------------------------------+
                |
                | [input]
                v
+-------------------------------+
|       SelectOperator          |
|   (gpa > 3.5 AND gpa < 4.0)   |
+-------------------------------+
                |
                | [input]
                v
+-------------------------------+
|         ScanOperator          |
|       (reads from disk)       |
+-------------------------------+
```

Here the chain reaction starts in `open()`. A `HashAggregationOperator` can't tell us a group's final sum while there might still be another row for that group. It keeps calling `next()` on the selection, which in turn pulls rows from the scan. By the time `open()` returns, the aggregate has consumed its input. Calls to its own `next()` now walk the results, one group at a time.

### The Power of Composition

The simple, rule-based planner in `executeQuery` reveals one of the most powerful design patterns in database systems: the composability of physical operators. The entire system works because each operator conforms to the same simple `open-next-close` contract.

This architecture has several profound benefits:
1.  **Modularity:** Each operator is a self-contained unit of execution. The `HashAggregationOperator`'s logic for hashing and summing is completely independent of the `SelectOperator`'s logic for evaluating predicates. We can develop, test, and debug each operator in isolation.
2.  **Extensibility:** The system is easy to extend. As we will see in later chapters, adding a new physical operator, such as one for sorting (`SortOperator`) or joining tables (`HashJoinOperator`), does not require changing any of the existing operators. We would simply implement the new operator according to the `Operator` interface and then add a new rule to the planner to incorporate it into the plan when needed.
3.  **Flexibility:** Because the operators are composable, a small number of operator types can be combined to execute a vast number of different and complex queries. The planner acts like a child with a set of LEGO bricks—by stacking them in different orders, it can build countless structures. A more advanced optimizer's job is to find the most efficient way to stack these bricks for any given query.

The BuzzDB planner is a direct translator, not an optimizer. It always builds the plan in the same order: scan, then select, then aggregate. For some queries, other orderings might be more efficient (for example, performing a projection to discard unused columns as early as possible). But the underlying mechanism—a tree of interchangeable operators that pull data from one another—is the foundation upon which even the most complex query optimizers are built. This elegant separation of *what* an operator does from *how* it gets its input is a cornerstone of modern database architecture.

> #### Check Your Understanding
>
> **System Design Question:** Suppose you wanted to add support for projection to BuzzDB. A projection operation discards columns that are not requested in the `SELECT` list. For example, in `SELECT name, gpa FROM students`, the projection would discard all columns other than `name` and `gpa`.
>
> You are tasked with creating a `ProjectionOperator`.
>
> 1.  Like `SelectOperator`, your `ProjectionOperator` would inherit from `UnaryOperator`. Briefly describe what its `next()` method would need to do.
> 2.  How would you modify the `executeQuery` function to incorporate this new operator into the physical plan? Describe where you would add a new rule (an `if` block) and what logic it would contain. Consider the `QueryComponents` struct, which contains a `selectAttributes` field that lists the columns to be returned.
> 3.  In a query like `SELECT SUM(credits) FROM students WHERE gpa > 3.0`, does the order of the projection and aggregation matter for correctness? What about for performance? (Hint: Think about the amount of data each operator has to process).

## Execution: Interpretation vs. Compilation

Once the query planner has chosen a physical plan, the database's work is far from over. A plan is just a blueprint; the execution engine is the construction crew that brings it to life. The engine's fundamental job is to process torrents of data according to the plan's instructions, and its design choices have a staggering impact on performance. A well-chosen plan executed by a naive engine can be slower than a mediocre plan run by a highly optimized one.

Imagine our physical operator tree is a recipe for baking a cake. The recipe has steps: "mix dry ingredients," "cream butter and sugar," "combine wet and dry." How do we execute this recipe? One approach is to be a meticulous, literal-minded baker. You read the first step, "mix dry ingredients." You find the flour, sugar, and salt, get a bowl, mix them, and set it aside. Then you read the next step, "cream butter and sugar," get a new bowl, and do that. You proceed step-by-step, treating each instruction as a self-contained unit. This is safe, flexible, and easy to follow.

But an experienced baker works differently. They read the whole recipe and see the underlying structure. They realize they can use the same large bowl for everything. They might measure out the dry ingredients, and while the mixer is creaming the butter and sugar, they'll crack the eggs for the next step. They fuse operations, eliminate redundant steps (like washing extra bowls), and pipeline their work. The end result is the same cake, but it's produced much faster and more efficiently.

Source excerpts:

#### `BuzzDB::queryInterpretation` in `44-buzzdb.cpp:1344-1356` <a id="ch14-buzzdb-queryinterpretation-1344-1356"></a>

The driver function for the interpretive approach, which builds and executes a plan using the general-purpose operator pipeline.

```cpp {1351,1353}
1344	    void queryInterpretation() {
1345	
1346	        std::vector<std::string> test_queries = {
1347	            "SUM{1} GROUP BY {1} WHERE {1} > 2 and {1} < 6"
1348	        };
1349	
1350	        for (const auto& query : test_queries) {
1351	            auto components = parseQuery(query);
1352	            //prettyPrint(components);
1353	            executeQuery(components, buffer_manager);
1354	        }
1355	
1356	    }
```

#### `BuzzDB::queryCompilation` in `44-buzzdb.cpp:1358-1420` <a id="ch14-buzzdb-querycompilation-1358-1420"></a>

A hand-coded, monolithic function that implements the same query logic as the interpreted plan. This serves as a concrete example of a 'compiled' query for performance comparison.

```cpp {1375-1376,1401-1402}
1358	    void queryCompilation() {
1359	        size_t currentPageIndex = 0;
1360	        size_t currentSlotIndex = 0;
1361	        std::unique_ptr<Tuple> currentTuple;
1362	
1363	        // Maps to store the sum and count for each group
1364	        std::unordered_map<int, int> groupSums;
1365	
1366	        while (currentPageIndex < buffer_manager.getNumPages()) {
1367	            auto& currentPage = buffer_manager.getPage(currentPageIndex);
1368	            if (!currentPage || currentSlotIndex >= MAX_SLOTS) {
1369	                currentSlotIndex = 0; // Reset slot index when moving to a new page
1370	            }
1371	
1372	            char* page_buffer = currentPage->page_data.get();
1373	            Slot* slot_array = reinterpret_cast<Slot*>(page_buffer);
1374	
1375	            while (currentSlotIndex < MAX_SLOTS) {
1376	                if (!slot_array[currentSlotIndex].empty) {
1377	                    const char* tuple_data = page_buffer + slot_array[currentSlotIndex].offset;
1378	
    ...
1398	                    int fieldValue = std::stoi(integerField);
1399	
1400	                    // Apply WHERE condition
1401	                    if (fieldValue > 2 && fieldValue < 6) {
1402	                        groupSums[fieldValue] += fieldValue;
1403	                    }
1404	
1405	                    currentSlotIndex++; // Move to the next slot for the next call
    ...
1416	        for (const auto& group : groupSums) {
1417	            std::cout << "KEY " << group.first;
1418	            std::cout << ", SUM: " << groupSums[group.first] << std::endl;
1419	        }
1420	    }
```

#### `main` in `44-buzzdb.cpp:1441-1462` <a id="ch14-main-1441-1462"></a>

The main driver block that times and compares the performance of the interpretive and compiled query execution strategies, providing the chapter's key empirical result.

```cpp {1443,1455}
1441	    auto start = std::chrono::high_resolution_clock::now();
1442	
1443	    db.queryInterpretation();
1444	
1445	    auto end = std::chrono::high_resolution_clock::now();
1446	
1447	    // Calculate and print the elapsed time
1448	    std::chrono::duration<double> elapsed = end - start;
1449	    std::cout << "Query Intepretation:: Elapsed time: " << 
1450	    std::chrono::duration_cast<std::chrono::microseconds>(elapsed).count() 
1451	          << " microseconds" << std::endl;
1452	
1453	    start = std::chrono::high_resolution_clock::now();
1454	
1455	    db.queryCompilation();
1456	
1457	    end = std::chrono::high_resolution_clock::now();
1458	
1459	    elapsed = end - start;
1460	    std::cout << "Query Compilation:: Elapsed time: " <<
1461	    std::chrono::duration_cast<std::chrono::microseconds>(elapsed).count() 
1462	          << " microseconds" << std::endl;
```

These two approaches mirror the fundamental choice in query execution engine design: interpretation versus compilation. An interpreter is the meticulous, step-by-step baker. It walks the operator tree, executing each node's logic independently. A compiler is the experienced baker. It looks at the entire query plan and generates a single, highly optimized, custom routine to produce the final result. BuzzDB contains simple, clear implementations of both strategies for the exact same query, giving us a perfect laboratory to explore one of the most critical performance trade-offs in database systems.

### The Interpreter: Flexible but Slow

The most common and intuitive way to execute a query plan is with an interpreter. This approach, often called the "Volcano" or "iterator" model, treats the physical operator tree as a demand-driven pipeline. The client asks the root of the tree for a result tuple by calling a method, conventionally named `next()`. The root operator, in order to produce its own output, must first get data from its children. So, it calls `next()` on them. This process repeats recursively down the tree until it reaches the leaf operators, which are typically scan operators that read data from storage. A tuple is then produced at the leaf and flows *up* the tree, being processed by each operator in turn until it emerges at the root.

In BuzzDB, the `queryInterpretation` function kicks off this process. It's a simple driver that parses a query string and passes the components to [`executeQuery` (lines 1344-1353)](#ch14-buzzdb-queryinterpretation-1344-1356), which assembles the operator tree and runs the pipeline.

Let's trace the execution flow for this query. The `executeQuery` function would build a tree that looks like this:

```
      [AggregateOperator] (SUM, GROUP BY)
              |
      [FilterOperator] (WHERE {1} > 2 AND {1} < 6)
              |
        [ScanOperator] (Reads from table)
```

To get the first result, the system calls `next()` on the `AggregateOperator`. The `AggregateOperator` needs tuples to aggregate, so it enters a loop and calls `next()` on its child, the `FilterOperator`. The `FilterOperator`, in turn, needs a tuple to test against its predicate, so it calls `next()` on its child, the `ScanOperator`.

The `ScanOperator` does the first real work: it fetches a page from the buffer manager, finds the next valid tuple, deserializes it from its raw byte format into a `Tuple` object, and returns it. The `Tuple` object is passed up to the `FilterOperator`. The filter checks if the tuple's first field satisfies the condition `> 2 AND < 6`. If it doesn't, the filter discards the tuple and immediately calls `next()` on the `ScanOperator` again to ask for another one. If the tuple *does* pass the filter, the `FilterOperator` returns it to its parent, the `AggregateOperator`. The `AggregateOperator` takes the tuple, updates its internal hash table with the sum and group, and then immediately calls `next()` on the `FilterOperator` to ask for the next one. This entire "tuple-at-a-time" process repeats until the `ScanOperator` reports that it has no more data.

This design is wonderfully modular and extensible. Each operator is a self-contained C++ class that implements a common interface. To add a new feature, like a `SortOperator`, you simply write a new class that consumes tuples from a child and produces sorted tuples. You can then plug this operator anywhere in the tree. This flexibility is why the iterator model has been a dominant paradigm in database systems for decades.

However, this flexibility comes at a steep performance cost. The overhead is not in the logic of any single operator, but in the "glue" that holds them together.

1.  **Virtual Function Call Overhead:** In C++, when you call a method on a pointer to a base class (e.g., `Operator* op = new FilterOperator(); op->next();`), the call goes through a virtual function table, or vtable, to find the correct implementation at runtime. This "virtual dispatch" is more expensive than a direct function call. It involves an extra memory lookup and prevents the compiler from performing optimizations like inlining. When you are processing millions or billions of tuples, each one triggering a cascade of virtual `next()` calls down the tree, this overhead becomes a dominant performance bottleneck. For every single tuple that passes the filter, our three-operator tree makes at least three virtual function calls.

2.  **Data Copying and Cache Inefficiency:** The interpreter materializes a full `Tuple` object at the bottom of the tree and passes it from operator to operator. Even if we are just passing pointers, the control flow of the CPU is constantly jumping between the code and data for the `ScanOperator`, then the `FilterOperator`, then the `AggregateOperator`. These objects may live in different parts of memory. This "pointer chasing" is hostile to modern CPU caches. The CPU wants to work on data that is located close together in memory (spatial locality) and that it will need again soon (temporal locality). The interpretive model breaks this locality, leading to frequent cache misses, where the CPU must stall and wait for data to be fetched from slower main memory.

3.  **General-Purpose Logic:** Each operator is written to be general. The `FilterOperator` contains a loop and conditional logic that can evaluate any predicate. The `ScanOperator` must be able to read any tuple from any page. This generality means the code is full of branches and indirect accesses that are, again, difficult for the CPU to predict and optimize.

The interpreter's strength is its generality. It can execute any plan you can build from its library of operators. Its weakness is that it pays a small "abstraction penalty" for every single tuple it processes. When the number of tuples is massive, these small penalties add up to a death by a thousand cuts.

### The Compiler: Fast but Rigid

If the interpreter is a general-purpose machine for executing any recipe, what is the alternative? It's a custom-built machine designed to execute *one specific recipe* with maximum efficiency. This is the essence of query compilation. Instead of walking a generic data structure of operators, the database generates a specialized function tailored to the exact query being executed.

BuzzDB doesn't have a true, on-the-fly query compiler. Instead, the `queryCompilation` function serves as a perfect stand-in. It is a single, hand-written C++ function that implements the exact same logic as our three-operator interpretive plan, but it does so in a monolithic, fused style. It is what an ideal query compiler *would* generate for our specific query.

Let's dissect this function to see where the performance comes from.

```cpp
void queryCompilation() {
    size_t currentPageIndex = 0;
    size_t currentSlotIndex = 0;
    std::unordered_map<int, int> groupSums;

    while (currentPageIndex < buffer_manager.getNumPages()) {
        auto& currentPage = buffer_manager.getPage(currentPageIndex);
        // ... error checking ...
        char* page_buffer = currentPage->page_data.get();
        Slot* slot_array = reinterpret_cast<Slot*>(page_buffer);

        while (currentSlotIndex < MAX_SLOTS) {
            if (!slot_array[currentSlotIndex].empty) {
                const char* tuple_data = page_buffer + slot_array[currentSlotIndex].offset;

                // [OPTIMIZATION 1: Specialized Deserialization]
                std::string integerField;
                // ... manual parsing logic to extract the first integer ...
                int fieldValue = std::stoi(integerField);

                // [OPTIMIZATION 2: Fused Operations]
                // Apply WHERE condition
                if (fieldValue > 2 && fieldValue < 6) {
                    // Apply AGGREGATION
                    groupSums[fieldValue] += fieldValue;
                }
            }
            currentSlotIndex++;
        }
        currentPageIndex++;
    }
    // ... output results ...
}
```

The structure is immediately different. Instead of a tree of objects, we have two nested loops: one iterating through pages and one iterating through slots on a page. This is the entire execution engine. All the logic of scanning, filtering, and aggregating is "fused" together inside the innermost loop.

Let's examine the key optimizations that this structure enables.

**1. Fused Operations and Inlined Logic:**
There are no virtual function calls here. The logic to get the data (scan), the logic to test it (`if (fieldValue > 2 && ...)`), and the logic to process it (`groupSums[fieldValue] += ...`) are all in the same block of code. The CPU's instruction pointer moves smoothly through this sequence without needing to jump to different parts of memory to execute different operators' methods. This dramatically improves instruction cache locality. The C++ compiler can see this entire loop and apply powerful optimizations. It can keep `fieldValue`, pointers to `page_buffer`, and the `groupSums` hash table in CPU registers, the fastest memory available, avoiding repeated loads and stores to main memory.

**2. Specialized, Minimal Deserialization:**
This is perhaps the most subtle but powerful optimization. The `ScanOperator` in the interpretive model is general-purpose. It doesn't know what fields the upstream operators will need, so its `next()` method must parse the entire raw tuple string and materialize a full `Tuple` object with all its fields.

The compiled version, however, knows *exactly* what the query needs. It only requires the first integer field for both the `WHERE` clause and the `GROUP BY` key. Look closely at the parsing logic:

```cpp
// "4 0 4 2 0 4 231 1 4 132.04 2 7 buzzdb"
std::string integerField;
int character_count = 0;
int current_count = 0;
int required_count = 4; // to retrieve 2 (first field)
while(current_count < required_count){
    // ... code to parse one space-separated value ...
}
int fieldValue = std::stoi(integerField);
```

This code is hardcoded to skip the first four values in the text representation to get to the fifth, which is the first integer data field. It doesn't waste a single CPU cycle parsing the string, float, or other integer fields that follow. It does the absolute minimum work required. This principle of "late materialization"—only turning raw data into structured types when absolutely necessary—is a cornerstone of high-performance analytical databases.

The compiled function is the epitome of a specialist. It is incredibly fast at its one job, but it is completely inflexible. If the query changed to `WHERE {2} > 100`, this entire function would be useless. A new one would have to be written. The interpreter, by contrast, would handle such a change without any modification to its operator code; only the parameters passed to the `FilterOperator`'s constructor would change.

### The Performance Showdown

Talk is cheap; the real test is to measure. The [`main` (lines 1441-1457)](#ch14-main-1441-1462) function in BuzzDB does exactly this, timing both execution strategies on the same data.

Before we reach for the stopwatch, let's try a table with just one occupied slot. Put a 3 in the first field. It passes `> 2` and `< 6`, so we should see a group for 3 with a sum of 3. The specialized loop visits that slot. In v044 the interpreted scan loads the row in `open()` and advances again in `next()`. With no second row, the selection never sees the 3.

A missing group makes for a very fast sum. Compare the keys and sums first, ignoring the order in which the hash tables print them. Once the results agree, time both paths on the same input under comparable cache conditions. What costs might we expect to differ?

| Characteristic | Interpretation (Iterator Model) | Compilation (Fused Model) |
| :--- | :--- | :--- |
| **Flexibility** | **High.** Operators are reusable components that can be dynamically assembled to execute any query. | **Low.** The generated code is brittle and specific to a single query plan. A small change in the SQL query requires generating entirely new code. |
| **Performance** | **Lower.** Performance is fundamentally limited by the "per-tuple" overhead of virtual function calls, data movement between operators, and poor CPU cache utilization. | **High.** By eliminating function call overhead and fusing logic into a tight loop, this model maximizes CPU cache efficiency and enables powerful compiler optimizations. |
| **Code Complexity** | **High (for the engine).** Each operator is a non-trivial class that must manage its own state and interact with its children. The overall engine is a complex piece of software. | **Low (for the generated code).** The resulting code for a single query is often a simple, flat loop, making it easy for the CPU and the compiler to reason about. |
| **Reusability** | **High.** The `FilterOperator`, `ScanOperator`, etc., are used in almost every query. | **None.** The generated code is single-purpose and discarded after the query finishes. |

The cost we're trying to isolate is **abstraction cost**. The iterator pays for calls across operator boundaries and for constructing and passing tuples. The hand-specialized loop in v044 shows which of those costs we might remove. It doesn't tell us how long a compiler would take to generate that loop, or how much we'd save on a workload dominated by disk reads.

### The Modern DBMS Trade-off

The BuzzDB example presents a stark choice: the elegant, flexible, but slow interpreter versus the rigid, specialized, but blazing-fast compiled function. For decades, database developers faced this same dilemma. Early relational systems were largely interpretive because the flexibility was paramount. Writing a custom C program for every ad-hoc query was not a viable option.

Modern systems, however, have found a way to get the best of both worlds using **Just-In-Time (JIT) Compilation**.

A JIT-enabled database engine works as follows:
1.  The query is parsed, optimized, and a physical plan is created, just like in the interpretive model.
2.  However, instead of immediately executing the plan, the engine passes the physical operator tree to an internal *query compiler*.
3.  This compiler, often leveraging a powerful framework like LLVM, treats the operator tree as a specification. It walks the tree and generates highly-optimized, native machine code—or a portable intermediate bytecode—that implements the logic of the entire plan. The result is a function that looks remarkably like BuzzDB's hand-written `queryCompilation`.
4.  The engine then simply calls this newly generated function to execute the query.

Compiling a query takes time of its own. For a lookup that returns three rows, the interpreter may be finished before the compiler has got going. Across a hundred million rows, even a small saving on each trip through the loop can pay for compilation.

One thing the compiler can't do much about is the distance in memory from one price to the next. We settled that when we wrote the file.

> #### Check Your Understanding
>
> **Qualitative Question:** `queryCompilation` extracts just the integer field it needs. What work does that save compared with deserializing the whole tuple in `ScanOperator`? Does it also save us the cost of reading the other fields from disk? Keep that distinction in mind when we get to columnar storage.

## Key Terms

### Describing the request

**Parsing.** Recognizing the structure in the query text. BuzzDB's [`parseQuery`](#ch14-parsequery-1133-1183) extracts a small set of patterns; matching a fragment doesn't validate every word of the request.

**Binding.** Resolving references against available attributes. Even a well-formed reference to field six is useless on a row with only five fields.

**Logical plan.** A description of the operations and their dependencies. [`QueryComponents`](#ch14-querycomponents-1121-1131) records the choices available in this small query language.

### Carrying it out

**Physical plan.** Concrete algorithms wired together to produce the requested result. A filter may test each scanned row or exploit an available access path.

**Interpretation.** Executing a plan through general-purpose operator code. The [operator interface](#ch14-operator-unaryoperator-binaryope-616-656) lets different plan shapes share the same driver.

**Compilation.** Producing specialized code for a particular plan. The time spent preparing the code matters if the query only runs once.

## Exercises

### Counting from the other end

A report on rows `(depot, weight, price)` includes `SUM{3}`, `GROUP BY {1}`, and the filter `{2} > 5 and {2} < 9`. Use the numbering convention in [the parser](#ch14-parsequery-1133-1183).

1. Fill in the three attribute indexes and two bounds in `QueryComponents`. Which rows qualify at weights 5, 6, and 9?
2. Change only the second reference in the filter to `{3}`. Trace the error branch. Which fields were set before the check, and why is printing a diagnostic insufficient?

### The disappearing weight

A plan scans `(depot, weight, price)`, filters by weight, groups by depot, and sums price. A rewrite moves a projection retaining only depot and price immediately above the scan.

1. Give two one-row inputs indistinguishable after this projection but with different correct answers for weights above 5.
2. Repair the plan. If the projection rearranges columns, which parent references need to be rebound?

### Paying for one more run

An interpreted plan takes 14 ms per run. A specialized loop takes 48 ms to prepare once and 6 ms per run. Assume the same inputs and no other costs.

1. Find the first whole number of runs for which compilation is strictly faster. What happens one run earlier?
2. Now the bound changes on every run. Compare a loop with the bound embedded as a constant to a reusable loop taking it as a parameter. What would you measure before choosing?

## Recommended Papers

### From language to machinery

[System R: Relational Approach to Database Management](https://doi.org/10.1145/320455.320457)

Morton M. Astrahan et al. *ACM Transactions on Database Systems*, 1976.

Follow one predicate from its appearance in a request to the access method. Where does System R make a decision that BuzzDB leaves fixed?

### A loop instead of a call chain

[Efficiently Compiling Efficient Query Plans for Modern Hardware](https://doi.org/10.14778/2002938.2002940)

Thomas Neumann. *Proceedings of the VLDB Endowment*, 2011.

Sketch the generated loop for the depot report. Which intermediate tuples can stay in registers, and where does the group state have to live?
