# Chapter 11: Iterator Model and Operator Interfaces

BuzzDB gives query operators a common interface. A scan, a filter, and a join can all supply rows to the same piece of code, though the wait for the first row may vary considerably.

## The Problem with Monolithic Queries

Counting cars within two miles of the station ought to take one counter. In a large city we might get the qualifying cars from a spatial index. In a town with a dozen cars we could check them all in less time than it takes to build the index. The counter works the same way in either town.

It's surprisingly easy to lose that little economy in C++. Put `++count` inside the loop that visits the leaves of the spatial index and we'll need another copy inside the loop that scans the table. By the time we also want the average wait for a car, we have four combinations to look after.

Early BuzzDB has much the same difficulty. We can see it in the names of the methods on `BuzzDB` itself.

#### `BuzzDB class structure (before)` in `34-buzzdb.cpp:589-598` <a id="ch11-buzzdb-class-structure-before-589-598"></a>

Shows the BuzzDB class structure in v034 before the iterator model. Query logic is embedded in monolithic methods, motivating the need for a more flexible architecture.

```cpp {591,593}
589	class BuzzDB {
590	public:
591	    HashIndex hash_index;
592	
593	    BufferManager buffer_manager;
594	
595	public:
596	    size_t max_number_of_tuples = 5000;
597	    size_t tuple_insertion_attempt_counter = 0;
598	
```

### Anatomy of a Hardcoded Query

To understand the limitations of this approach, let's examine the structure of BuzzDB before the introduction of a formal query execution model. The core [`BuzzDB` (lines 589-593)](#ch11-buzzdb-class-structure-before-589-598) class was responsible for holding the system's main components, like the buffer manager and any indexes.

A query function written for this version of the database would be a method within this class, giving it direct access to these components. Let's sketch out what a function to count all tuples in a table, which we'll call `count_all_tuples()`, would have to do.

First, it would need to access the data. Since data lives on pages on disk, the function's primary loop would be responsible for iterating through every page belonging to the target table. For each page, it would have to ask the `buffer_manager` to fetch it from disk and provide a pointer to it in memory. This is the **data access** layer of the query.

Second, once the function has a memory-resident page, it must understand the page's internal layout. It would loop through the page's slot directory or record array, locating each valid tuple. For each tuple, it would perform the core work of the query. In our `count_all_tuples()` example, this work is simple: increment a local counter variable. This is the **processing** or **aggregation** layer.

The pseudocode for such a function would look something like this:

```cpp
// A hypothetical monolithic method in an early BuzzDB
int BuzzDB::count_all_tuples(Table& table) {
    int count = 0;
    // 1. Data Access Logic
    for (page_id_t pid : table.get_all_page_ids()) {
        Page* page = buffer_manager.fix_page(pid, /* exclusive= */ false);

        // 2. Processing Logic (within the access loop)
        for (Tuple& tuple : page->get_all_tuples()) {
            count++; // The "aggregation"
        }

        buffer_manager.unfix_page(page, /* is_dirty= */ false);
    }
    return count;
}
```

Notice how the concerns are tangled together. The loop that iterates through pages is inextricably linked to the `count++` operation. The logic for requesting pages from the buffer manager is woven directly into the logic for counting. There is no clean separation between "getting the next piece of data" and "doing something with that piece ofdata."

Now, let's add a simple filter. Suppose we want to count only tuples where the first integer field is equal to 42. The new function, `count_tuples_where_col1_is_42()`, would be a near-exact copy of the first one, with one small addition:

```cpp
// Another hypothetical monolithic method
int BuzzDB::count_tuples_where_col1_is_42(Table& table) {
    int count = 0;
    for (page_id_t pid : table.get_all_page_ids()) {
        Page* page = buffer_manager.fix_page(pid, false);

        for (Tuple& tuple : page->get_all_tuples()) {
            // 3. Filtering Logic (added inside the loops)
            if (tuple.get_int_field(0) == 42) {
                count++;
            }
        }

        buffer_manager.unfix_page(page, false);
    }
    return count;
}
```

We have now duplicated the entire data access framework—the page iteration and buffer manager calls—just to add a simple `if` statement. This tight coupling is the central weakness of the monolithic design. The function that scans the table also knows the filter condition (`col1 == 42`) and the aggregation logic (`count++`). This single unit of code is responsible for three distinct jobs:
1.  **Accessing Data:** Interacting with the buffer manager to scan table pages.
2.  **Filtering Data:** Evaluating a predicate to decide which tuples to consider.
3.  **Processing Data:** Aggregating the results (e.g., counting or summing).

In contrast, later versions of BuzzDB, which use the iterator model, cleanly separate these concerns. A dedicated `ScanOperator` is responsible *only* for the first job: accessing data. It knows how to iterate through a table's pages and produce a stream of tuples, but it knows nothing about filtering or aggregation. Other operators, like `FilterOperator` or `AggregateOperator`, handle those jobs. The query execution engine becomes a pipeline of specialized tools rather than a single, inflexible machine.

### The Composability Crisis

The problem of code duplication escalates quickly as the variety of supported queries grows. Imagine the product manager for our database comes to us with a list of new, essential query features:

*   Users want to calculate sums, not just counts.
*   Users want to apply different filters (e.g., `col2 < 100`, `col3 = 'hello'`).
*   Users want to retrieve the raw tuple data, not just an aggregate.
*   Users want to read data using an index instead of a full table scan for better performance.

In a monolithic system, each combination of these requirements demands a new, handwritten function. A request for `SUM(col2) WHERE col1 = 42` would require a `sum_tuples_where_col1_is_42()` function. This function would share its data access and filtering logic with our previous counting function, but its aggregation logic would be different. A request for `SELECT * FROM table WHERE col1 = 42` would require yet another function that shares the access and filtering logic but has no aggregation at all; it simply collects the matching tuples.

This leads to a combinatorial explosion of functions, where the amount of code to write and maintain is a product of the number of features.

| Access Method | Filter Predicate | Processing Step | Required Monolithic Function |
| :--- | :--- | :--- | :--- |
| Table Scan | None | Count | `count_all_tuples()` |
| Table Scan | `col1 = 42` | Count | `count_tuples_where_col1_is_42()` |
| Table Scan | None | Sum `col2` | `sum_col2_all_tuples()` |
| Table Scan | `col1 = 42` | Sum `col2` | `sum_col2_where_col1_is_42()` |
| Index Scan | `col1 = 42` | Count | `count_tuples_by_index_where_col1_is_42()` |
| Index Scan | `col1 = 42` | Sum `col2` | `sum_col2_by_index_where_col1_is_42()` |

As the table shows, the core logic for scanning a table is duplicated in the first four functions. The logic for filtering on `col1 = 42` is duplicated in four functions. The logic for using an index is duplicated across the last two. This is a "composability crisis": we have the fundamental building blocks of query execution (scanning, filtering, aggregating), but no way to combine and reuse them freely. The only tool we have is copy-and-paste, which is a recipe for bugs, bloated code, and slow development.

The solution is to break the monolithic function apart into interchangeable components, often called **operators**. Each operator specializes in a single task and conforms to a standard interface.

**Monolithic Approach**
```
+------------------------------------------+
| sum_col2_where_col1_is_42()              |
|------------------------------------------|
| sum = 0                                  |
| loop over pages in table {               |  <- Data Access
|   loop over tuples in page {             |
|     if (tuple.get_int_field(0) == 42) {  |  <- Filtering
|       sum += tuple.get_int_field(1);     |  <- Aggregation
|     }                                    |
|   }                                      |
| }                                        |
| return sum;                              |
+------------------------------------------+
```

**Iterator Model (Operator) Approach**
```
+------------------+
| Table on Disk    |
+------------------+
         |
         | Tuples
         v
+------------------+
|   TableScanOp    |  // Produces all tuples from the table.
+------------------+
         |
         | Tuples
         v
+------------------+
| FilterOp(col1=42)|  // Consumes tuples, only passes matching ones.
+------------------+
         |
         | Tuples where col1=42
         v
+------------------+
| AggregateOp(SUM) |  // Consumes tuples, produces one final sum.
+------------------+
         |
         | Final Result
         v
+------------------+
|      Output      |
+------------------+
```

In this new model, we can build a query plan like a pipeline. The `TableScanOp` doesn't need to know what happens to the tuples it produces. The `FilterOp` doesn't care if its input comes from a table scan or an index scan. The `AggregateOp` can compute a sum on any stream of tuples it receives. By defining a standard way for operators to request data from one another, we can finally compose them to answer any query, rather than being limited to the ones we hardcoded in advance.

This vision of a flexible, composable query engine is powerful. But to make it a reality, we need a standardized contract—an interface—that allows these independent operators to connect and pass data to one another. That contract is the heart of the iterator model, which we will explore next.

---

#### Check Your Understanding

1.  **Design Trade-offs:** The monolithic approach is clearly inflexible. Can you think of any potential advantages it might have over an operator-based model, especially in a very simple database with only a few fixed query types? (Hint: think about function call overhead and code optimization.)
2.  **Extensibility:** Suppose you need to add a `SORT` capability to your database to handle `ORDER BY` clauses. In the monolithic model, how would you implement a query to fetch all tuples with `col1 > 100`, sorted by `col2`? How does this new requirement interact with the combinatorial explosion problem?
3.  **State Management:** In the `count_all_tuples()` pseudocode, the `count` variable is a simple local variable. In the operator model, which operator would be responsible for maintaining the running total for a `COUNT` aggregation? Where would that state be stored?

## The Iterator Model: A New Architecture for Execution

In the previous section, we explored the challenges of building a query execution system using monolithic, single-purpose functions. This approach quickly becomes unmanageable. A function to count all records is distinct from one that counts records matching a specific condition. Adding a projection, an ordering, or an aggregation requires yet another bespoke function. The number of required functions explodes combinatorially with the number of query features. This is not a sustainable path for building a flexible, powerful database system.

The core problem is that these monolithic functions tightly couple the "what" of a query (the logical operations like filtering, counting, and projecting) with the "how" of its execution (the specific loops and data access methods). To build a scalable system, we must break these queries apart into fundamental, reusable building blocks. We need a way to represent operations like "scan the table," "filter out rows that don't match this condition," and "extract these specific columns" as independent components that can be chained together in any logical order.

This is the motivation for a new architecture, one that has become the standard for modern database systems: the **iterator model**. Instead of a single, complex function, a query is transformed into a tree of simple objects called **operators**. Each operator is responsible for a single task. A `TableScan` operator reads tuples from a table. A `Select` operator filters tuples based on a predicate. A `Project` operator transforms tuples by selecting a subset of their columns.

Source excerpts:

#### `Operator` in `35-buzzdb.cpp:589-607` <a id="ch11-operator-589-607"></a>

The new abstract base class `Operator` defines the core iterator interface: `open()`, `next()`, `close()`, and `getOutput()`. This is the central abstraction of the chapter.

```cpp {594,598,601,606}
589	class Operator {
590	    public:
591	    virtual ~Operator() = default;
592	
593	    /// Initializes the operator.
594	    virtual void open() = 0;
595	
596	    /// Tries to generate the next tuple. Return true when a new tuple is
597	    /// available.
598	    virtual bool next() = 0;
599	
600	    /// Destroys the operator.
601	    virtual void close() = 0;
602	
603	    /// This returns the pointers to the Fields of the generated tuple. When
604	    /// `next()` returns true, the Fields will contain the values for the
605	    /// next tuple. Each `Field` pointer in the vector stands for one attribute of the tuple.
606	    virtual std::vector<std::unique_ptr<Field>> getOutput() = 0;
607	};
```

#### `UnaryOperator, BinaryOperator` in `35-buzzdb.cpp:609-629` <a id="ch11-unaryoperator-binaryoperator-609-629"></a>

These helper classes build on the `Operator` interface to establish a pattern for operators that consume one or two streams of input tuples, demonstrating the model's composability.

```cpp {611,621-622}
609	class UnaryOperator : public Operator {
610	    protected:
611	    Operator* input;
612	
613	    public:
614	    explicit UnaryOperator(Operator& input) : input(&input) {}
615	
616	    ~UnaryOperator() override = default;
617	};
618	
619	class BinaryOperator : public Operator {
620	    protected:
621	    Operator* input_left;
622	    Operator* input_right;
623	
624	    public:
625	    explicit BinaryOperator(Operator& input_left, Operator& input_right)
626	        : input_left(&input_left), input_right(&input_right) {}
627	
628	    ~BinaryOperator() override = default;
629	};
```

The magic of this model lies in how these operators are connected. They are not just a static data structure; they form an active pipeline. The system requests a single tuple from the top of the tree, and this request propagates down through the operators until a tuple is produced at the bottom and passed back up, one operator at a time. This demand-driven, tuple-at-a-time processing is the heart of the iterator model, providing efficiency and flexibility that a monolithic design can never achieve.

### A Standard Interface for Everything

For a collection of different operators to work together seamlessly, they must all speak the same language. They need to conform to a standard contract, or interface, that dictates how they are initialized, how they produce data, and how they are cleaned up. This allows us to compose them in arbitrary ways; a `Project` operator shouldn't need to know or care whether it's receiving tuples from a `TableScan`, a `Select`, or a complex `Join`. It only needs to know that its input source is something that can produce tuples on demand.

In BuzzDB, this contract is defined by the `Operator` abstract base class. An abstract class is one that cannot be instantiated on its own; it exists only to define a common interface for other concrete classes to implement. Every single operator in our execution engine, from the simplest table scan to the most complex join algorithm, will inherit from this class and provide implementations for its methods ([lines 589-606](#ch11-operator-589-607)).

This interface defines the complete lifecycle of an operator through four key methods:

1.  **`open()`**: This is the setup method. Before any tuples can be processed, the query executor calls `open()` on the root operator of the query plan, which in turn calls `open()` on its children, and so on down the tree. This method is responsible for any one-time initialization tasks. For a table scan operator, this might involve opening the table file on disk and allocating a buffer to read pages into. For a selection operator, it might involve parsing the filter predicate. It is called exactly once before any calls to `next()`.

2.  **`next()`**: This is the workhorse of the iterator model. A call to `next()` is a simple request: "please produce your next tuple." The operator performs the minimum amount of work necessary to satisfy this request. For a table scan, this means reading the next record from its input file. For a selection operator, it means asking its own input for tuples until it finds one that satisfies its predicate. The method returns a `bool`: `true` if a tuple was successfully produced, and `false` if there are no more tuples to be found (i.e., the end of the stream has been reached).

3.  **`getOutput()`**: If `next()` returns `true`, it's a signal that a valid output tuple is ready. The `getOutput()` method provides access to that tuple's data. You might wonder why this is a separate method from `next()`. This design is a subtle but important performance optimization. It allows the operator to manage the memory for its output tuple. Instead of allocating a new tuple object for every single call, an operator can allocate its output buffer once in `open()` and simply overwrite its contents each time `next()` is called. The caller receives a vector of pointers to the fields of this internal buffer. This avoids a significant amount of memory allocation overhead, which can be substantial in a query that processes millions of tuples.

4.  **`close()`**: This is the teardown method. After the executor is done pulling tuples (usually because `next()` returned `false`), it calls `close()` on the operator tree, starting from the root. This method is responsible for releasing any resources acquired in `open()`. The table scan operator would close its file handle, and other operators might deallocate memory or clean up other state. It is called exactly once at the very end of execution.

Together, these four methods create a powerful and universal abstraction. Any data-processing task can be wrapped in a class that implements this interface, turning it into a standardized "LEGO brick" for building query plans.

### Pulling Data Through the Pipeline

With a standard interface defined, we can now visualize how a query plan executes. The iterator model is a **pull-based** or **demand-driven** system. This means that no work is done and no data is produced until it is explicitly requested from the top. This contrasts with a "push-based" model, where data sources would actively push tuples up through the operator tree as soon as they were available.

Let's trace the execution of a simple SQL query to see how this works:

```sql
SELECT name, major FROM students WHERE gpa > 3.5;
```

This query can be represented as a tree of three operators: a `TableScan` at the bottom to read the `students` table, a `Select` operator in the middle to filter for high-performing students, and a `Project` operator at the top to pick out the desired columns.

The execution flow involves two distinct paths through this tree: the flow of **control** and the flow of **data**.

1.  **Control Flow (The "Pull")**: Control flows *down* the tree. It begins when the database's client-facing layer wants the first result row. It calls `next()` on the root operator, `Project`. The `Project` operator can't produce a result until it has a tuple to work with, so it calls `next()` on its child, the `Select` operator. The `Select` operator, in turn, needs a tuple to filter, so it calls `next()` on its child, the `TableScan` operator. This chain of `next()` calls continues all the way to the leaves of the tree.

2.  **Data Flow (The "Result")**: Data flows *up* the tree. The `TableScan` operator, having received a `next()` call, reads the first physical record from the `students` table file, deserializes it into a tuple format, and makes it available via its `getOutput()` method. It then returns `true`. The `Select` operator gets this tuple, inspects the `gpa` field, and applies its predicate (`gpa > 3.5`). Let's say the first student has a GPA of 3.2. The predicate fails. The `Select` operator discards this tuple and immediately calls `next()` on `TableScan` again, asking for the next one. This loop continues until `TableScan` provides a tuple that satisfies the predicate (e.g., a student with a GPA of 3.9). At this point, the `Select` operator's own `next()` call can finally succeed. It returns `true` to its parent, `Project`. Now, the `Project` operator gets the filtered tuple, creates a *new* tuple containing only the `name` and `major` fields, and returns `true` to the original caller.

This entire sequence—a cascade of `next()` calls down and the return of a single tuple up—produces just one row of the final result set. To get the second row, the client calls `next()` on the `Project` operator again, and the whole process repeats. This continues until, eventually, the `TableScan` operator runs out of records in the file. At that point, its `next()` method will return `false`. This `false` signal propagates up the tree, and the query is complete.

We can visualize this flow:

```
      Client
        ^
        | Data (Tuples)
        |
+-----------------+
|     Project     |  (name, major)
| (root operator) |
+-----------------+
        |
        | Control (next() calls)
        v
+-----------------+
|      Select     |  (gpa > 3.5)
+-----------------+
        |
        | Control (next() calls)
        v
+-----------------+
|    TableScan    |  (students)
| (leaf operator) |
+-----------------+
        ^
        |
      Disk
```

This tuple-at-a-time processing model is called **pipelining**. Tuples flow smoothly through the operators as if on an assembly line. Each operator is a station on the line, performing its small task before passing the tuple on to the next station. Crucially, no operator needs to see the entire dataset at once. It only needs to handle one tuple at a time, making the memory footprint of the query extremely low.

### Materialization vs. Pipelining

The elegance of pipelined execution becomes clear when we contrast it with the most straightforward alternative: **materialization**. In a materialization-based approach, each operator executes to completion, writing its entire result set to a temporary buffer (either in memory or on disk) before the next operator in the plan can begin.

Let's reconsider our example query (`SELECT name, major FROM students WHERE gpa > 3.5;`) under a materialization model:

1.  **Step 1:** The `TableScan` operator is executed. It reads *every single row* from the `students` table and writes them all to a temporary file, `temp1.dat`.
2.  **Step 2:** Once the `TableScan` is completely finished, the `Select` operator begins. It reads `temp1.dat` from start to finish. For each tuple it reads, it checks if `gpa > 3.5`. If it is, it writes the tuple to a *second* temporary file, `temp2.dat`.
3.  **Step 3:** After the `Select` operator has processed all of `temp1.dat`, the `Project` operator starts. It reads the entirety of `temp2.dat`, and for each tuple, it creates a new tuple with only the `name` and `major` fields, which it then sends to the client.

While conceptually simple, this approach has severe performance drawbacks compared to pipelining. The differences are stark across several key metrics.

| Metric                  | Materialization Model                                                                                             | Pipelining (Iterator) Model                                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **I/O Cost**            | Very high. Intermediate results are written to disk and then read back by the next operator. This can double the I/O for each step. | Minimal. Data is read from the source tables once and flows directly between operators in memory. No intermediate I/O. |
| **Memory Usage**        | Potentially very high. If intermediate results are buffered in memory instead of on disk, they may consume huge amounts of RAM. | Very low. Each operator typically only needs enough memory to hold a single tuple at a time.                               |
| **Latency to First Tuple** | High. The client receives no results until the *entire* query plan has run to completion, step by step. This can take a long time. | Very low. The first result tuple is returned as soon as it makes its way up the pipeline, often almost instantly.         |
| **Implementation Complexity** | Simpler for individual operators, as each one can be thought of as a standalone program that reads a file and writes a file. | More complex control flow. Requires careful state management within each operator to "resume" work on each `next()` call. |

The most significant advantage of pipelining is the dramatic reduction in I/O and the low latency to the first tuple. For an interactive user running a query from a command line, seeing the first few rows appear immediately is a huge usability win, and it confirms that the query is working as expected. For applications, it allows them to start processing data without waiting for the full result set.

However, it's important to note that pure pipelining is not always possible. Some SQL operations are inherently **blocking** or **pipeline-breaking**. For example, an `ORDER BY` clause requires the `Sort` operator to consume its *entire* input and sort it before it can produce its *first* output tuple. Similarly, aggregations like `SUM()` or `AVG()` with a `GROUP BY` clause must see all rows in a group before they can compute the final aggregate value. In these cases, operators are forced to materialize their input internally. A well-designed query executor uses pipelining wherever possible and resorts to materialization only when the semantics of an operation demand it.

### Designing for Composition: Unary and Binary Operators

The power of the iterator model comes from its composability, which is a direct result of the standard `Operator` interface. The design of BuzzDB anticipates this by providing helper classes that formalize the common patterns of composition.

Most operators in a query plan consume the output of one other operator (like `Select` and `Project`) or two other operators (like a `Join`). BuzzDB captures these patterns with the `UnaryOperator` and [`BinaryOperator` (lines 609-628)](#ch11-unaryoperator-binaryoperator-609-629) abstract classes.

These classes don't implement the `open()`, `next()`, `close()`, or `getOutput()` methods themselves; they are still abstract. Their purpose is to handle the management of the child operator(s).

A `UnaryOperator` is for any operator that has a single child in the query tree. Its constructor takes a reference to another `Operator` and stores a pointer to it in a protected member variable named `input`. Any concrete class that inherits from `UnaryOperator` (like `Select` or `Project` would) now has a convenient `this->input` pointer to call `next()` on to get its input tuples.

Similarly, a `BinaryOperator` is for operators with two children, such as a join that combines tuples from two different tables or subqueries. It holds two pointers, `input_left` and `input_right`, allowing the join operator to pull tuples from both of its input streams.

The crucial detail here is the type of the pointers: `Operator*`. This is the embodiment of polymorphism in our system. A `Select` operator, by inheriting from `UnaryOperator`, gets an `input` pointer of type `Operator*`. It does not know or care what the concrete type of that input operator is. It could be a `TableScan`, an `IndexScan`, another `Select`, a `Join`, or any other operator we might invent in the future. As long as that input object conforms to the `Operator` interface, the `Select` operator can work with it.

This design makes the query execution engine extraordinarily modular and extensible. To add a new feature, we simply write a new `Operator` subclass. This new operator can be seamlessly integrated into any query plan, consuming the output of any existing operator and producing output for any other existing operator. This is the "LEGO brick" principle in action, and it is the foundation that allows a simple database core to evolve into a rich, feature-complete query processing system.

---

### Check Your Understanding

1.  **Tracing a Query:** Consider the query `SELECT gpa FROM students WHERE major = 'CS';`. Draw the operator tree. If the `students` table has five rows, trace the sequence of `open()`, `next()`, and `getOutput()` calls required to produce the first result tuple. Assume the third student is the first CS major.

2.  **Designing a New Operator:** Imagine you are implementing a `LIMIT` operator, which passes through the first N tuples from its input and then stops. For `LIMIT 10`, how would you implement its `open()`, `next()`, and `close()` methods? What internal state (i.e., member variables) would your `LimitOperator` class need to maintain?

3.  **Pipeline Breakers:** The `ORDER BY` clause in SQL requires sorting the data. Why is a `Sort` operator a "pipeline breaker"? Describe what its `open()`, `next()`, and `close()` methods would have to do, and explain why it cannot produce its first output tuple immediately after consuming its first input tuple.

## Implementing a Leaf Operator: The Table Scan

The iterator model provides an elegant architectural blueprint for a query processor. It defines a simple, uniform interface—`open`, `next`, `close`—that allows us to compose complex query plans from simple, interchangeable building blocks called operators. This abstraction is powerful, but it can feel distant from the messy reality of bytes on a page. How does an operator actually manage its state between calls to `next()`? How does it navigate the physical layout of a table to produce one tuple at a time?

To make these concepts concrete, we will dissect the simplest and most fundamental operator in any database system: the table scan. A table scan is the starting point for any query that needs to read from a base table. It is a "leaf" operator in the query plan tree, meaning it has no children and produces its data directly from storage, rather than from other operators. Its job is to visit every single tuple in a table, in no particular order, and feed them upwards to its parent operator in the query plan.

In BuzzDB, this functionality is encapsulated in the `ScanOperator`. It is our first concrete implementation of the `Operator` interface, and it perfectly illustrates the core mechanics of the iterator model. The `ScanOperator` must maintain a "cursor" or a "bookmark" that remembers its precise position within the table's pages and slots. Each call to `next()` advances this cursor to the next valid record, fetches it from the buffer pool, and prepares it for consumption. By examining its implementation, we can see exactly how the abstract `open/next/close` contract is translated into the practical work of page management and tuple deserialization.

Source excerpts:

#### `ScanOperator` in `35-buzzdb.cpp:642-695` <a id="ch11-scanoperator-642-695"></a>

The first concrete implementation of the `Operator` interface. It shows how a leaf operator manages its state (current page, current slot) to produce tuples one at a time.

```cpp {645,651,671-672,689-690}
642	    void open() override {
643	        currentPageIndex = 0;
644	        currentSlotIndex = 0;
645	        loadNextTuple();
646	    }
647	
648	    bool next() override {
649	        if (!currentPage) return false; // No more pages
650	
651	        loadNextTuple();
652	        return currentTuple != nullptr;
653	    }
    ...
669	    void loadNextTuple() {
670	        while (currentPageIndex < bufferManager.getNumPages()) {
671	            if (!currentPage) {
672	                currentPage.reset(bufferManager.getPage(currentPageIndex).release());
673	            }
674	            Slot* slot_array = reinterpret_cast<Slot*>(currentPage->page_data.get());
675	
676	            while (currentSlotIndex < MAX_SLOTS) {
677	                if (!slot_array[currentSlotIndex].empty) {
678	                    assert(slot_array[currentSlotIndex].offset != INVALID_VALUE);
679	                    const char* tuple_data = currentPage->page_data.get() + slot_array[currentSlotIndex].offset;
680	                    std::istringstream iss(std::string(tuple_data, slot_array[currentSlotIndex].length));
681	                    currentTuple = Tuple::deserialize(iss);
682	                    currentSlotIndex++;
683	                    return; // Tuple loaded successfully
684	                }
685	                currentSlotIndex++;
686	            }
687	
688	            // If we've reached here, it means we've exhausted slots in the current page
689	            currentPageIndex++;
690	            currentSlotIndex = 0;
691	        }
692	
693	        // If we've reached here, no more tuples are available
694	        currentTuple.reset();
695	    }
```

### Initialization: Preparing to Scan with `open()`

Before an operator can produce any tuples, it must be initialized. This is the responsibility of the `open()` method. Think of `open()` as the "on" switch for an operator. It's called once, at the very beginning of query execution, to prepare the operator's internal state. For a `ScanOperator`, this means setting its internal cursor to the very beginning of the table, ensuring that every execution of the scan starts from a clean, predictable state.

Let's look at the state managed by the `ScanOperator` and how `open()` initializes it.

```cpp
class ScanOperator : public Operator {
private:
    BufferManager& bufferManager;
    size_t currentPageIndex = 0;
    std::unique_ptr<SlottedPage> currentPage;
    size_t currentSlotIndex = 0;
    std::unique_ptr<Tuple> currentTuple;
```

The `ScanOperator` holds five private members that constitute its state. `bufferManager` is a reference to the system's buffer manager, which the operator uses to request pages. The other four members represent the operator's cursor:
-   `currentPageIndex`: The number of the page the scan intends to visit.
-   `currentPage`: The `unique_ptr` that owns the page the scan is actually reading. We'll see why the word *actually* matters when we turn the page.
- `currentSlotIndex`: The index of the slot within the `currentPage` that the operator will examine next.
-   `currentTuple`: A smart pointer to the most recently decoded tuple. It's the one `getOutput()` will use if we call it now.

With this state in mind, the [`open()` (lines 642-645)](#ch11-scanoperator-642-695) method is straightforward.

The first two assignments put the cursor at page 0, slot 0. On a fresh scan we don't yet have a page in hand. Setting two counters to zero is easy. Keeping them in step with the objects they refer to takes a little more care.

The third line, `loadNextTuple()`, primes the pump. By the time `open()` returns, the first tuple may already be sitting in `currentTuple`. Read-ahead is a perfectly good strategy, provided the first call to `next()` delivers what we've just read. Let's see whether it does.

### Producing Tuples: The Heartbeat of `next()`

The `next()` method is the engine of the iterator model. It is designed to be called in a loop by a parent operator, and with each call, it performs just enough work to produce the next single tuple. This incremental, one-tuple-at-a-time processing is what allows the database to handle massive datasets with a small, fixed amount of memory. The `ScanOperator`'s `next()` method embodies this principle by advancing its internal page and slot cursor just far enough to find the next valid record.

The public [`next()` (lines 648-652)](#ch11-scanoperator-642-695) method itself is deceptively simple.

If we don't have a page, `next()` returns `false`. Otherwise it calls `loadNextTuple()` and tests the *new* value of `currentTuple`. Notice what's missing: nobody handed the waiting tuple to the caller. We've advanced twice, once in `open()` and once in `next()`, to answer a single request.

#### Inside `loadNextTuple()`

The `loadNextTuple()` method contains the core logic for navigating the physical storage of the table. It is a nested loop structure that iterates through pages and then through the slots within each page (see [`ScanOperator`, lines 669-694](#ch11-scanoperator-642-695)).

Let's break down this process step-by-step:

1.  **Outer Loop (Iterating Pages):** The `while (currentPageIndex < bufferManager.getNumPages())` loop drives the scan across all pages in the table. The `currentPageIndex` acts as the high-level cursor.

2.  **Fetching a Page:** On the first call, `currentPage` is null. The expression `bufferManager.getPage(currentPageIndex).release()` hands the raw pointer to the scan, and `reset` takes ownership. This isn't a pin. The manager's `unique_ptr` is now empty, and the scan is responsible for destroying the page.

3.  **Inner Loop (Iterating Slots):** The `while (currentSlotIndex < MAX_SLOTS)` loop iterates through the slot array at the beginning of the current page. The `currentSlotIndex` is the low-level cursor.

4.  **Finding a Valid Tuple:** Inside the inner loop, `if (!slot_array[currentSlotIndex].empty)` checks if the current slot is occupied. Empty slots are simply skipped by incrementing `currentSlotIndex` and continuing the loop.

5.  **Deserialization:** If a slot is not empty, we have found a live tuple. The code retrieves the tuple's location and size from the slot (`offset` and `length`). It then creates an in-memory stream (`std::istringstream`) from the raw byte data on the page and calls `Tuple::deserialize(iss)`. This static method parses the byte stream and reconstructs a `Tuple` object, which is then stored in the `currentTuple` member.

6.  **Success and Return:** After successfully loading a tuple, the operator increments `currentSlotIndex` to ensure the *next* call to `loadNextTuple` will start its search from the following slot. It then immediately `return`s. This is critical: `loadNextTuple` stops as soon as it finds one tuple. It does not continue searching.

7.  **Crossing a Page Boundary:** At the end of the slot array, the code increments `currentPageIndex` and resets `currentSlotIndex` to zero. What about `currentPage`? It's still pointing to the old page. The next time around the outer loop, `if (!currentPage)` is false, and we start at slot zero of the page we just finished.

8.  **End of Scan:** Once the page index reaches the page count, `currentTuple.reset()` clears the result. We've reached the end of the *counter*. Have we reached the end of the table?

#### A Worked Example: Tracing the Scan

To see how these state transitions work in practice, let's trace the execution of a `ScanOperator` on a small, two-page table. Assume `MAX_SLOTS` is 4.

**Table State:**

-   **Page 0:**
    -   Slot 0: `(Tuple A)`
    -   Slot 1: `(Empty)`
    -   Slot 2: `(Tuple B)`
    -   Slot 3: `(Empty)`
-   **Page 1:**
    -   Slot 0: `(Empty)`
    -   Slot 1: `(Tuple C)`
    -   Slot 2: `(Empty)`
    -   Slot 3: `(Tuple D)`

The following table shows the state of the `ScanOperator`'s cursor (`currentPageIndex`, `currentSlotIndex`) and its buffered tuple (`currentTuple`) as the client calls its methods.

| Call | Cursor before | What the scan does | Cursor after | Buffered tuple | Return |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `open()` | (0, 0) | Loads A from slot 0. | (0, 1) | A | `void` |
| `next()` | (0, 1) | Skips slot 1 and loads B. | (0, 3) | B | `true` |
| `next()` | (0, 3) | Increments the page index but reads page 0 again. | (1, 1) | A | `true` |
| `next()` | (1, 1) | Finds B again on page 0. | (1, 3) | B | `true` |
| `next()` | (1, 3) | Reaches the page count and clears the result. | (2, 0) | None | `false` |

If we print a tuple each time `next()` returns `true`, we get **B, A, B**. Poor C and D never even got a visit. The first B replaced the prefetched A. The second A and B came from turning the page number without turning the page.

A working scan needs two small agreements. Either let `next()` fetch the first tuple or let it deliver the one `open()` found, but don't do both. And when the page number changes, release the old page and fetch the new one before looking at slot zero.

### Accessing the Result: The Role of `getOutput()`

The `next()` method signals that a tuple is available, but it doesn't return the tuple's data. A separate method, `getOutput()`, is responsible for this. This separation of concerns is intentional: it allows the system to check for the existence of a next tuple (`next()`) without paying the cost of transferring its data until it's actually needed.

The contract is simple: after `next()` returns `true`, the caller can invoke `getOutput()` to retrieve the fields of the tuple that was just found.

```cpp
std::vector<std::unique_ptr<Field>> getOutput() override {
    if (currentTuple) {
        // Move the vector of fields out of the currentTuple
        return std::move(currentTuple->fields);
    }
    return {}; // Return an empty vector if no tuple is available
}
```

The implementation is guarded by an `if (currentTuple)` check for safety, but the most significant detail is the use of `std::move`. A tuple's data, especially if it contains variable-length strings, can be large. In a complex query, this data will pass through many operators on its way to the client. If each operator made a deep copy of the tuple data, the performance overhead would be enormous due to repeated memory allocations and copies.

`std::move` avoids this entirely. Instead of copying the vector of fields, it performs a *move*, which efficiently transfers ownership of the vector and its contents from the `ScanOperator`'s `currentTuple` to the caller. This operation is typically as fast as copying a few pointers, regardless of the size of the data itself. After the move, the `currentTuple->fields` vector inside the `ScanOperator` is left in a valid but empty or indeterminate state. This is perfectly acceptable, as the operator will overwrite `currentTuple` with a completely new `Tuple` object on the next successful call to `next()`.

This use of move semantics is a cornerstone of efficient, modern C++ query engines. It allows tuple data to flow "up" the query plan tree from the leaves to the root with minimal overhead, ensuring that the iterator model is not just an elegant abstraction but also a high-performance one.

### Tidying Up: The `close()` Method

The final method in the operator lifecycle is `close()`. Just as `open()` prepares an operator for use, `close()` is responsible for releasing any resources the operator acquired during its lifetime. This is crucial for preventing resource leaks, such as unreleased memory, open file handles, or network connections. A well-behaved operator always cleans up after itself.

For the `ScanOperator`, the resources it holds are the memory for the current page and the current tuple. The `close()` method is correspondingly simple:

```cpp
void close() override {
    currentPage.reset();
    currentTuple.reset();
}
```

This code calls the `reset()` method on the two `std::unique_ptr` members. This has two effects:
1.  It deallocates the `SlottedPage` object pointed to by `currentPage`, releasing its memory. In a more complete system, this would also "un-pin" the page in the buffer pool, signaling that the operator is no longer using it and it can be evicted from the cache if needed.
2.  It deallocates the `Tuple` object pointed to by `currentTuple`, freeing the memory used to hold the last-fetched tuple.

While smart pointers would automatically release this memory when the `ScanOperator` object itself is destroyed, the `close()` method provides a deterministic cleanup point. The query execution engine can call `close()` on all operators as soon as a query finishes or is aborted, ensuring that resources are released promptly rather than waiting for destructors to run at some later, less predictable time. This establishes a consistent and robust pattern for resource management that is essential for the stability of the entire database system.

The scan has given us a useful way to test an iterator. Count the rows that come out, but check their identities too. A repeated row can hide a missing one. Now let's see what the rest of the engine should be able to assume about an operator.

---

### Check Your Understanding

1.  **Priming the Pump:** Suppose we remove `loadNextTuple()` from `open()` but leave `if (!currentPage) return false;` at the top of `next()`. What happens on the very first call? How would you distinguish a scan that hasn't started from one that's finished?

2.  **Optimization for Aggregates:** Consider a query like `SELECT COUNT(*) FROM my_table;`. This query only needs to know that tuples exist; it never needs to inspect their contents. The current `ScanOperator` will fully deserialize each tuple into a `Tuple` object, which is wasteful for this query. How might you modify the `Operator` interface and the `ScanOperator` to avoid this deserialization cost? (Hint: Think about what `next()` could do instead of just returning `true`/`false`).

3.  **Move vs. Copy:** Explain the performance implications if `getOutput()` were changed to return a *copy* of `currentTuple->fields` instead of *moving* it. In a query plan with a `ScanOperator` at the bottom and four other operators stacked on top (e.g., `Filter` -> `Project` -> `Sort` -> `Limit`), how many times would the data for a single tuple be copied before it is delivered to the client?

## Assembling and Running a Query Plan

In the previous section, we constructed our first query operator, the `ScanOperator`. This component is a powerful building block, capable of iterating through every tuple in a table, one page at a time. It elegantly hides the complexities of buffer management, page layouts, and record parsing behind the simple `open`, `next`, and `close` interface.

However, an operator on its own does nothing. Like a single gear in a complex machine, it needs a driver to set it in motion. Something must instantiate the operator, call its methods in the correct sequence, and consume the data it produces. In a complete database system, this role is filled by a sophisticated query execution engine, which in turn is guided by a query optimizer. The optimizer's job is to translate a declarative SQL query (what the user wants) into an efficient, procedural query plan (how the system will get it).

For now, we will act as both the optimizer and the execution engine. By manually assembling and driving a simple query plan, we can gain a clear, mechanical understanding of how the iterator model works from the client's perspective. This process reveals the fundamental loop at the heart of nearly all database query processing and sets the stage for building more complex, multi-operator plans.

Source excerpts:

#### `BuzzDB::executeQuery` in `35-buzzdb.cpp:804-815` <a id="ch11-buzzdb-executequery-804-815"></a>

This new method demonstrates how to use an operator. It manually constructs a simple query plan (just a scan), drives the execution with a `while(next())` loop, and manages the operator's lifecycle.

```cpp {807-809,814}
804	    void executeQuery() {
805	        ScanOperator scanOperator(buffer_manager);
806	
807	        scanOperator.open();
808	        while (scanOperator.next()) {
809	            auto fields = scanOperator.getOutput();
810	            for (const auto& field_ptr : fields) {
811	                field_ptr->print();
812	            }
813	        }
814	        scanOperator.close();
815	    }
```

#### `main call to executeQuery` in `35-buzzdb.cpp:852-852` <a id="ch11-main-call-to-executequery-852-852"></a>

The final piece showing how the new query execution pathway is invoked from the main application logic, replacing direct calls to specialized query methods.

```cpp {852}
852	    db.executeQuery();
```

### The Simplest Query Plan

A query plan is a tree of operators that describes the flow of data from the storage layer up to the client. Each node in the tree is an operator that consumes tuples from its children, processes them, and produces a new stream of tuples for its parent. The leaves of this tree are always operators that access stored data, such as a table scan or an index scan. The root of the tree is the final operator whose output is returned to the client.

In BuzzDB, the `BuzzDB::executeQuery` method serves as our initial, simplified query driver. It is responsible for constructing and executing a query plan. Let's examine its implementation to see how this works in practice ([lines 804-814](#ch11-buzzdb-executequery-804-815)).

The first line, `ScanOperator scanOperator(buffer_manager);`, is the entire "query planning" phase for this simple query. We are manually constructing a query plan that consists of a single node: a `ScanOperator`.

```
  Query Plan
      |
      v
[ ScanOperator ]
```

This is the most basic query plan possible: it simply reads every tuple from a table in storage order. In a real system, a query like `SELECT * FROM employees;` would be parsed and optimized, and the optimizer would generate this exact plan. By instantiating the operator directly, we are short-circuiting that process to focus on the execution mechanics. Notice that we pass the `buffer_manager` to the operator's constructor. This is a critical step; the operator needs access to the buffer manager to request pages from disk. This dependency injection is a common pattern in database engines, allowing operators to remain focused on their logic while accessing shared system resources.

With the plan "built," the `executeQuery` method transitions to its second role: the execution engine. It must now drive the operator to produce results.

### Driving the Engine

The core of query execution is a simple, disciplined protocol defined by the iterator interface. The client, in this case `executeQuery`, must adhere to a strict `open-next-close` sequence. This contract ensures that the operator has a chance to initialize its state, produce all its results, and then clean up any resources it acquired.

Let's trace the execution flow through this protocol, imagining a small table with three tuples spread across two pages.

**1. Initialization: `open()`**

First, `scanOperator.open();` prepares the operator. From the client's point of view, the important thing is that it returns no data. The first row belongs to the first successful `next()`, regardless of how much work the operator did to get ready.

**2. Iteration: The `while(next())` Loop**

The heart of the execution is the `while (scanOperator.next())` loop. This is the "pull" in the pull-based iterator model. The `executeQuery` method repeatedly "pulls" tuples from the operator by calling `next()`.

The `next()` method does two things:
1.  It advances the operator's internal cursor to the next valid tuple in its input. For a `ScanOperator`, this means finding the next record on the current page or, if the page is exhausted, fetching the next data page from the buffer manager and starting from its first record.
2.  It returns a boolean value indicating whether a tuple was successfully found. It returns `true` if it was able to advance to a new tuple, and `false` if there is no more data to be read.

This `true`/`false` return value makes it a perfect fit for a `while` loop condition. The loop continues as long as the operator has more tuples to produce.

**3. Data Retrieval: `getOutput()`**

When `next()` returns `true`, it is a guarantee that the operator has a valid tuple ready for consumption. The client can then retrieve this tuple by calling `scanOperator.getOutput()`. This method returns the actual data of the current tuple, which in BuzzDB is represented as a vector of `Field` pointers.

It is crucial to understand the relationship between `next()` and `getOutput()`. The `next()` call advances the cursor and prepares the data, while `getOutput()` retrieves it. Calling `getOutput()` without a preceding successful call to `next()` would result in undefined behavior. Inside our loop, we retrieve the fields and simply print them to the console. In a more complex query plan, the output of this `ScanOperator` would be fed into a parent operator for further processing, such as filtering or projection.

**4. Cleanup: `close()`**

Finally, once `next()` returns `false`, the client calls `scanOperator.close();`. In v035 that destroys the page and tuple the scan owns. A scan that borrows pinned pages instead must return its last pin. Either way, the client has one job: give the operator a chance to clean up.

#### A Concrete Trace

This time let's trace the *contract* the driver expects, with the cursor problems we just found corrected and a buffer manager that supports pinning. Alice (101), Bob (102), and Charlie (103) form our table. The first two records are on page 1 and the third is on page 2.

| Method Call               | `ScanOperator` Internal State                               | Return Value                  | Console Output      |
| :------------------------ | :---------------------------------------------------------- | :---------------------------- | :------------------ |
| `scanOperator.open()`     | `page_id` set to table's first page (1), `slot_id` is 0.    | `void`                        | (none)              |
| `scanOperator.next()`     | Page 1 is fetched. Cursor points to slot 0. Record `(101, 'Alice')` is loaded. | `true`                        |                     |
| `scanOperator.getOutput()`| (state unchanged)                                           | `[Field(101), Field('Alice')]`|                     |
| (loop prints)             |                                                             |                               | `101 Alice`         |
| `scanOperator.next()`     | Cursor advances to slot 1 on page 1. Record `(102, 'Bob')` is loaded. | `true`                        |                     |
| `scanOperator.getOutput()`| (state unchanged)                                           | `[Field(102), Field('Bob')]`  |                     |
| (loop prints)             |                                                             |                               | `102 Bob`           |
| `scanOperator.next()`     | End of page 1. Page 1 is unpinned. Page 2 is fetched. Cursor points to slot 0. Record `(103, 'Charlie')` is loaded. | `true`                        |                     |
| `scanOperator.getOutput()`| (state unchanged)                                           | `[Field(103), Field('Charlie')]`|                     |
| (loop prints)             |                                                             |                               | `103 Charlie`       |
| `scanOperator.next()`     | End of page 2. No more pages in the table.                  | `false`                       |                     |
| (loop terminates)         |                                                             |                               |                     |
| `scanOperator.close()`    | Page 2 is unpinned. All resources are released.             | `void`                        | (none)              |

This trace demonstrates the tight, predictable interaction between the query driver and the operator. The `executeQuery` function is simple, yet it correctly manages the operator's entire lifecycle, pulling all the data from the table without needing to know any details about pages, slots, or buffer management. This separation of concerns is the primary architectural benefit of the iterator model.

With this foundation in place, we can see a clear path forward. The `executeQuery` function provides the template for running any query plan. The real power will be unlocked when we create more operators and begin composing them into trees, replacing the simple `for` loop that prints fields with a parent operator that performs a more interesting transformation.

---

#### Check Your Understanding

1.  **Resource Management:** What is the primary resource that the `ScanOperator` must release in its `close()` method? What would be the consequence for the rest of the database system if a programmer forgot to call `close()` after using the operator?
2.  **Interface Design:** The BuzzDB iterator model uses two separate methods: `next()` to advance and `getOutput()` to retrieve data. An alternative design could be a single method, like `std::optional<Tuple> next()`, which returns the next tuple if one exists or an empty optional otherwise. What are the potential advantages and disadvantages of this alternative design compared to BuzzDB's approach?
3.  **Query Plans:** The `executeQuery` method currently hard-codes a plan with a single `ScanOperator`. Imagine you need to implement the query `SELECT * FROM my_table WHERE id = 42;`. Sketch out what a more complex, two-operator query plan might look like in ASCII art. Which operator would be the child and which would be the parent?

## Looking Ahead: From a Single Operator to a Pipeline

In the previous section, we constructed our first query operator, the `ScanOperator`. This component is a powerful building block, capable of iterating through every tuple in a table, one page at a time. It elegantly hides the complexities of buffer management, page layouts, and record parsing behind the simple `open`, `next`, and `close` interface. This is a significant achievement, but it only solves part of the problem. A `ScanOperator` can read an entire table, but real-world queries rarely need the whole dataset. They need to filter, combine, and transform data.

A query like `SELECT name, gpa FROM students WHERE major = 'CS';` doesn't just scan the `students` table; it applies a condition (`major = 'CS'`) and then projects a subset of the columns (`name`, `gpa`). How can we support these more complex operations using our iterator model? The answer lies not in creating a monolithic operator for every possible query, but in composing simple, single-purpose operators into a more complex query plan.

The power of the `open`/`next`/`close` interface is that it is universal. If a `ScanOperator` can produce tuples through this interface, another operator can *consume* tuples using the very same interface. This allows us to build a "pipeline" or, more accurately, a tree of operators. At the leaves of this tree are operators like `ScanOperator` that read from base tables. The internal nodes are operators that transform the data, such as filtering or joining. The root of the tree is the final operator that produces the query's result set, one tuple at a time, to the client. This "pull-based" model, where the client repeatedly calls `next()` on the root operator, which in turn calls `next()` on its children, is the core execution paradigm for most modern database systems.

See [`Operator` (lines 589-607)](#ch11-operator-589-607) and [`UnaryOperator` (lines 609-629)](#ch11-unaryoperator-binaryoperator-609-629).

### Stacking Operators

To make the idea of composition concrete, BuzzDB provides two small but essential helper classes that build upon the base [`Operator` (lines 609-626)](#ch11-unaryoperator-binaryoperator-609-629) interface.

These classes establish a clear pattern. A `UnaryOperator` is an operator that takes a single stream of tuples as its input—it has one child. A `BinaryOperator` takes two streams—it has two children. These structures form the building blocks of a query tree. A `ScanOperator` has no inputs, so it's a leaf. An operator that filters tuples would be a `UnaryOperator`, taking the `ScanOperator` as its child. An operator that joins two tables would be a `BinaryOperator`, taking two children (likely two `ScanOperator`s) as its inputs.

Let's design a new operator, `SelectionOperator`, to see how this works in practice. Its job is to apply a predicate, or filter condition, to an input stream of tuples, passing through only those that match. This operator would naturally inherit from `UnaryOperator`, taking another operator (its `input`) in its constructor.

The core logic resides in its `next()` method. When `next()` is called on a `SelectionOperator`, it doesn't go to the disk itself. Instead, it turns around and calls `next()` on its child operator to get the next tuple from the source. Once it has a tuple, it evaluates its predicate against it. If the tuple satisfies the predicate, the `SelectionOperator` has found its result. It copies the tuple's data into its own output buffer and returns `true`. If the tuple *does not* satisfy the predicate, it's discarded, and the `SelectionOperator` immediately loops to call `next()` on its child again, continuing this process until it either finds a matching tuple or its child runs out of data.

Consider the control flow for a query plan that is a `SelectionOperator` stacked on top of a `ScanOperator`.

1.  The database client calls `next()` on the `SelectionOperator`.
2.  The `SelectionOperator` calls `next()` on its child, the `ScanOperator`.
3.  The `ScanOperator` reads from its buffer, potentially fetching a new page from disk, and produces the next tuple from the table. It returns `true`.
4.  The `SelectionOperator` receives the `true` signal, calls `getOutput()` on the `ScanOperator` to retrieve the tuple fields.
5.  It applies its predicate (e.g., `major = 'CS'`) to the tuple.
6.  **Case A: The predicate is false.** The tuple is rejected. The `SelectionOperator` loops, returning to step 2 to ask the `ScanOperator` for the *next* tuple.
7.  **Case B: The predicate is true.** The `SelectionOperator` has found a result. It makes the tuple's fields available via its own `getOutput()` method and returns `true` to the client.

This continues until the `ScanOperator` eventually returns `false` from its `next()` call, indicating it has reached the end of the table. The `SelectionOperator` then propagates this `false` signal up to the client, and the query is complete. Notice that at no point does the `SelectionOperator` need to know how the `ScanOperator` works; it only relies on the standard `Operator` interface. This powerful abstraction is what allows us to build complex query plans from simple, interchangeable parts.

> #### Check Your Understanding
>
> Imagine you are implementing a `SelectionOperator` in BuzzDB. It will filter tuples from a table where the first attribute is an integer.
>
> 1.  Write the C++ class definition for `SelectionOperator`. It should inherit from `UnaryOperator` and have a constructor that accepts its input operator and an integer value for the filter.
> 2.  Write pseudocode for the `next()` method. The method should implement the logic to filter for tuples where the first field's integer value is greater than the value provided to the constructor. You can assume the existence of a `Predicate` class or simply write the logic inline.

### Pipeline Breakers: Blocking vs. Non-Blocking Operators

The `SelectionOperator` we just designed exhibits a highly desirable property: it is a **non-blocking**, or **pipelining**, operator. As soon as its child operator produces a single tuple that satisfies the predicate, the `SelectionOperator` can immediately produce that tuple as its own output. It processes data in a tuple-at-a-time fashion, never needing to see the entire input stream before generating output. This allows data to flow smoothly through the pipeline of operators, from the disk up to the client, with minimal memory overhead. The `ScanOperator` and a `ProjectionOperator` (which selects columns) are also non-blocking.

However, not all database operations can be implemented this way. Consider an `ORDER BY` clause in SQL, which requires sorting the data. To implement a `SortOperator`, could we use the same tuple-at-a-time approach? To produce the *first* tuple in a sorted sequence (e.g., the student with the lowest GPA), the operator must first have seen *every single tuple* from its input. There is no way to know which tuple is the absolute minimum without examining all of them.

This requirement fundamentally changes the execution flow. A `SortOperator` is a **blocking operator**, also known as a **pipeline breaker**. Its implementation of `next()` is radically different. The first time `next()` is called, the `SortOperator` must enter a loop, repeatedly calling `next()` on its child and storing every tuple it receives in an internal buffer (perhaps an in-memory vector or, for larger-than-memory datasets, an external sorting algorithm that spills to disk). Only after its child operator returns `false`, indicating the input is exhausted, can the `SortOperator` sort its internal buffer. Then, on subsequent calls to `next()`, it can finally start returning the sorted tuples one by one from its buffer.

This forced materialization of the entire input is what "breaks the pipeline." It creates a hard synchronization point in the query plan. The operators below the `SortOperator` must run to completion before the operators above it can even begin to process a single tuple. This can have significant performance implications, as it may require large amounts of memory or disk I/O to store the intermediate results.

The distinction between blocking and non-blocking operators is critical for understanding query execution performance. A query plan is effectively a series of pipelines separated by blocking operators.

| Operator | Classification | Rationale |
| :--- | :--- | :--- |
| **Selection** | Non-blocking | Can evaluate its predicate on a tuple-by-tuple basis. |
| **Projection** | Non-blocking | Can transform columns from one tuple at a time. |
| **Sort** | Blocking | Must consume all input to find the first element of the sorted output. |
| **Aggregation** (`SUM`, `COUNT`) | Blocking | Must see all input rows to compute a final aggregate value. |
| **Hash Join** | Partially Blocking | Blocks on its first (build) input to construct the hash table. It can then stream its second (probe) input, producing matches as they are found. |
| **Nested Loop Join** | Non-blocking | Can stream tuples from the outer input and, for each one, scan the entire inner input, producing matches incrementally. |

A hash join is a useful reminder that a single operator can do both. It has to finish building its hash table before it can produce a match. Once that's done it can pass matches along as it reads the probe input.

There's quite a bit of freedom behind that small `next()` interface. One call might consume an entire input. A scan can often answer it with a single row. In between is a common case: an operator that reads just far enough to find a row worth passing on.

## Key Terms

### The pull interface

**Operator.** One step in a query plan. The [`Operator` interface](#ch11-operator-589-607) lets a parent consume a scan or a more elaborate subtree through the same calls.

**Iterator.** A stateful producer that can pause after yielding a row and resume on request. In this interface, `next` reports success and `getOutput` hands over the fields.

**Leaf operator.** A source with no child operators. [`ScanOperator`](#ch11-scanoperator-642-695) turns pages and slots into a stream of tuples.

### Between calls

**Cursor.** The state that remembers where to resume. A scan can have a current output tuple while its slot index already points past that tuple.

**Pipelining.** Passing a result directly to the next operator without first storing an entire intermediate relation.

**Materialization.** Saving an intermediate result for later use. A second consumer can read the saved rows without making the original scan run again.

## Exercises

### The one-row test

In [the scan listing](#ch11-scanoperator-642-695), use a single page with just one live tuple, A, in slot zero. The client calls `open`, then calls `getOutput` only after a successful `next`.

1. Track `currentTuple` and the return value of the first `next`. Which call found A? Did the client see it?
2. Suggest a repair that accounts for the early `currentPage` check as well as the priming call. Test your contract on an empty input.

### Crossing the page boundary

A fresh scan sees two pages with two slots each. Page zero holds A and an empty slot. Page one holds B and C. Trace successive calls to `loadNextTuple` itself, beginning at page zero, slot zero.

1. After the first call, which page object remains in `currentPage`? When the page index advances, what condition would load the next object?
2. Write down the first three outputs a correct helper should produce. What extra assertion would catch reading the wrong page even if the two pages held identical values?

### Two customers for one stream

A report consumes a row's fields and passes them to a second calculation. The implementation of `getOutput` moves the vector out of the tuple.

1. Why can't the report rely on calling `getOutput` twice for the same row? Sketch a loop that reads it once and lets both calculations inspect it.
2. One calculation now needs the rows in reverse order. Which state must outlive the scan, and when can the scan safely close?

## Recommended Papers

### Where a pipeline can change

[Volcano: An Extensible and Parallel Query Evaluation System](https://doi.org/10.1109/69.273032)

Goetz Graefe. *IEEE Transactions on Knowledge and Data Engineering*, 1994.

Find the point at which Volcano introduces parallel execution. What does the parent operator still see when it asks for another row?

### More than one row per call

[MonetDB/X100: Hyper-Pipelining Query Execution](https://www.cidrdb.org/cidr2005/papers/P19.pdf)

Peter Boncz, Marcin Zukowski, and Niels Nes. *CIDR*, 2005.

Redesign the scan to return a batch. Which cursor state must survive when a batch ends in the middle of a page?
