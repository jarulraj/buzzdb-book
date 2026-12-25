# Chapter 12: Selection and Predicate Evaluation

A predicate turns a row into a yes or a no. BuzzDB's selection operator uses that answer to decide which rows its caller gets to see.

## The Need to Filter: Introducing Predicates

Fifty entries in a library catalog of ten million are by Virginia Woolf. We'd like to put those fifty on the screen. A `ScanOperator` over `books` will supply them all, along with 9,999,950 entries we'll have to throw away.

We could put the test `author = 'Virginia Woolf'` in the application. Moving it just inside the database saves us sending almost the whole catalog across the interface, even if the scan still has to read every page.

The test itself needs a representation. BuzzDB starts with a `Predicate` that can compare two values, neither of which, as yet, comes from a book.

#### `Predicate` in `36-buzzdb.cpp:707-757` <a id="ch12-predicate-707-757"></a>

The first version of the Predicate class. It can only compare two constant Field values, establishing the basic idea of a boolean condition.

```cpp {716-719,746-753}
707	class Predicate {
708	public:
709	    std::unique_ptr<Field> left_field;
710	    std::unique_ptr<Field> right_field;
711	    PredicateType predicate_type;
712	
713	    Predicate(std::unique_ptr<Field> left, std::unique_ptr<Field> right, PredicateType type)
714	        : left_field(std::move(left)), right_field(std::move(right)), predicate_type(type) {}
715	
716	    bool checkPredicate() const {
717	        if (left_field->getType() != right_field->getType()) {
718	            std::cerr << "Error: Comparing fields of different types.\n";
719	            return false;
720	        }
721	
722	        switch (left_field->getType()) {
723	            case INT: {
724	                int left_val = left_field->asInt();
725	                int right_val = right_field->asInt();
726	                return compare(left_val, right_val);
727	            }
    ...
746	    bool compare(const T& left_val, const T& right_val) const {
747	        switch (predicate_type) {
748	            case PredicateType::EQ: return left_val == right_val;
749	            case PredicateType::NE: return left_val != right_val;
750	            case PredicateType::GT: return left_val > right_val;
751	            case PredicateType::GE: return left_val >= right_val;
752	            case PredicateType::LT: return left_val < right_val;
753	            case PredicateType::LE: return left_val <= right_val;
754	            default: std::cerr << "Invalid predicate type\n"; return false;
755	        }
756	    }
757	};
```

#### `main` in `36-buzzdb.cpp:915-920` <a id="ch12-main-915-920"></a>

The test driver in main() for the v036 Predicate class, showing its standalone nature before being integrated into the query engine.

```cpp {917,919}
915	    std::unique_ptr<Field> left = std::make_unique<Field>(10);
916	    std::unique_ptr<Field> right = std::make_unique<Field>(20);
917	    Predicate predicate(std::move(left), std::move(right), PredicateType::GT);
918	
919	    bool result = predicate.checkPredicate();
920	    std::cout << "Predicate result: " << std::boolalpha << result << std::endl;
```

#### `ScanOperator` in `39-buzzdb.cpp:641-664` <a id="ch12-scanoperator-641-664"></a>

The ScanOperator, which serves as the leaf node of our query plans. It provides the stream of tuples that the SelectOperator will filter.

```cpp {656,662-663}
641	class ScanOperator : public Operator {
642	private:
643	    BufferManager& bufferManager;
644	    size_t currentPageIndex = 0;
645	    std::unique_ptr<SlottedPage> currentPage;
646	    size_t currentSlotIndex = 0;
647	    std::unique_ptr<Tuple> currentTuple;
648	    size_t tuple_count = 0;
649	
650	public:
651	    ScanOperator(BufferManager& manager) : bufferManager(manager) {}
652	
653	    void open() override {
654	        currentPageIndex = 0;
655	        currentSlotIndex = 0;
656	        loadNextTuple();
657	    }
658	
659	    bool next() override {
660	        if (!currentPage) return false; // No more pages
661	
662	        loadNextTuple();
663	        return currentTuple != nullptr;
664	    }
```

To build a high-performance database, we must make our data access smarter. We need a mechanism to discard irrelevant data as early as possible, ideally right as it comes off the disk and before it consumes CPU cycles or network bandwidth further up the query processing chain. This filtering mechanism is the database equivalent of a quality control inspector on an assembly line, who pulls faulty parts before they are installed in the final product. In database terminology, this filtering logic is encapsulated in a **predicate**.

### The Problem with Scanning Everything

In our journey building BuzzDB, we have already created the foundational operator for reading data: the `ScanOperator`. Its job is simple and honest: read every tuple from a table, in no particular order. It is the entry point for data into our query engine.

The `ScanOperator` works by iterating through the pages of a table file, and for each page, iterating through its slots to find and deserialize every stored tuple. Its internal logic, particularly in the [`loadNextTuple` (lines 682-712)](#ch12-scanoperator-682-715) method, reveals its brute-force nature.

Notice that there is no `if` condition in this loop related to the *content* of the tuple. The operator's contract is to produce the next available tuple, whatever it may be. If we were to visualize the flow of data, it would look like this:

```
+-------------+     +----------------+     +-----------------+
| Disk Pages  | --> | ScanOperator   | --> | Application     |
| (books.db)  |     | (reads every   |     | (receives every |
|             |     | tuple)         |     | tuple)          |
+-------------+     +----------------+     +-----------------+
```

This is a "pull" model, where the application repeatedly calls `next()` on the operator, and the operator pulls the next tuple from the buffer manager. For our "Virginia Woolf" query, the application would have to call `next()` 10 million times.

The cost of a query is often measured by the number of I/O operations it performs. If our `books` table spans 100,000 pages on disk, a full table scan will incur 100,000 page reads. This cost is fixed, regardless of whether our query should return one tuple or one million. This lack of selectivity is a performance bottleneck. We need to push the filtering logic down into the database engine, creating a new operator that sits on top of the `ScanOperator` and acts as a gatekeeper. This new operator will use a predicate to decide which tuples get to pass through and which are discarded on the spot.

### A First Attempt: A Simple Comparison Class

Before we can build a filtering *operator*, we first need a way to represent the filtering *condition* itself. A condition like `author = 'Virginia Woolf'` or `publication_year > 1920` is a boolean expression; for any given tuple, it evaluates to either true or false. In BuzzDB, we will represent this logic with a `Predicate` class.

Our first version of this class, from an early stage of BuzzDB's development, is a simple but essential starting point. It captures the three core components of a basic comparison: a left-hand value, a right-hand value, and the comparison operator that connects them (see [`Predicate`, lines 707-716](#ch12-predicate-707-757)).

The structure is straightforward:
*   `left_field` and `right_field`: These are smart pointers to `Field` objects. A `Field` is our variant type that can hold an integer, a float, or a string.
*   `predicate_type`: This is an enumeration that holds the type of comparison, such as `EQ` (equals), `GT` (greater than), `LE` (less than or equal to), and so on.

This structure directly mirrors the formal concept of selection in relational algebra. The selection operator, denoted by the Greek letter sigma (σ), is used to filter a relation (a table). Its syntax is σ<sub>condition</sub>(R), where R is the relation and the subscript is the condition to be met. Our `Predicate` class is the first step toward implementing that `condition`.

Let's map the concepts from a typical query to our new C++ class.

| Concept | SQL Syntax | Relational Algebra | BuzzDB v036 Component |
| :--- | :--- | :--- | :--- |
| **Filtering Rows** | `WHERE` clause | Selection (σ) | *(Future Goal: `SelectOperator`)* |
| **The Condition** | `year > 1920` | `year > 1920` | `Predicate` class |
| **Left-hand side** | `year` (a column) | `year` (an attribute) | `left_field` (a constant `Field` for now) |
| **Operator** | `>` | `>` | `predicate_type` (e.g., `PredicateType::GT`) |
| **Right-hand side** | `1920` (a literal) | `1920` (a constant) | `right_field` (a constant `Field`) |

An important distinction is visible in the table: in SQL and relational algebra, the left-hand side is typically a column name, referring to a value that changes with each tuple. In our initial `Predicate` class, both `left_field` and `right_field` are just constant `Field` objects. This means our first implementation can evaluate a condition like `10 > 20` but cannot yet evaluate `tuple.year > 1920`. This is an intentional simplification. By building a class that can compare two constants, we can perfect the core comparison logic before tackling the more complex problem of integrating it with the tuple data stream.

The heart of the `Predicate` class is the [`checkPredicate` (lines 716-726)](#ch12-predicate-707-757) method, which performs the actual evaluation.

The method first enforces a critical rule: the types of the two fields being compared must be identical. You cannot, for instance, compare the integer `10` with the string `"hello"`. This strong typing prevents ambiguous or undefined behavior.

After the type check, a `switch` statement dispatches to type-specific code. It extracts the native C++ values (e.g., `int`, `float`, `std::string`) from the `Field` objects and passes them to a private helper method named [`compare` (lines 713-754)](#ch12-predicate-707-757). This helper uses a C++ template to avoid writing redundant code for each comparison operator.

This elegant design separates the concerns of type-dispatching (`checkPredicate`) from the actual comparison logic (`compare`). The `compare` method takes two values of the same type `T` and, based on the `predicate_type` stored in the object, returns `true` or `false`. This small, focused class now correctly encapsulates the logic of a simple boolean condition.

### Testing the Logic in Isolation

Good software engineering practice encourages building and testing components in isolation before integrating them into a larger system. The `Predicate` class is a perfect candidate for this approach. Before we try to wire it into our query execution engine—a complex system involving buffer managers, page layouts, and operator trees—we can write a simple, self-contained test to verify that its core logic is sound.

The `main` function in this early version of BuzzDB serves as exactly this kind of test harness. It doesn't connect to a database file or execute a query plan. Instead, it directly constructs a `Predicate` object and calls its [`checkPredicate` (lines 915-920)](#ch12-main-915-920) method to see if it works as expected.

Let's trace this small block of code to understand what's happening at runtime:

1.  `std::unique_ptr<Field> left = std::make_unique<Field>(10);`
    A `Field` object containing the integer `10` is created on the heap. A `std::unique_ptr` named `left` takes ownership of this object. This is modern C++ for safe memory management; the memory for the `Field` will be automatically reclaimed when `left` goes out of scope or its ownership is transferred. A second `Field` containing `20` is created for `right`.

2.  `Predicate predicate(std::move(left), std::move(right), PredicateType::GT);`
    A `Predicate` object is constructed on the stack. The constructor takes three arguments: the two fields and the comparison type. The use of `std::move` is significant: it transfers ownership of the `Field` objects from the `left` and `right` unique pointers in `main` to the `left_field` and `right_field` members of the `predicate` object. After this line, `predicate` owns the fields, and the `left` and `right` pointers in `main` are null. The predicate type is set to `GT`, for "greater than."

3.  `bool result = predicate.checkPredicate();`
    The `checkPredicate` method is called on our `predicate` object.
    *   Inside the method, it first checks if the types of `left_field` and `right_field` match. They are both `INT`, so the check passes.
    *   The `switch` statement on the type hits the `INT` case.
    *   `left_field->asInt()` is called, returning the C++ `int` value `10`.
    *   `right_field->asInt()` is called, returning `20`.
    *   The templated `compare(10, 20)` method is called.
    *   Inside `compare`, the `switch` statement on `predicate_type` hits the `PredicateType::GT` case.
    *   The expression `left_val > right_val` (i.e., `10 > 20`) is evaluated. It is `false`.
    *   The boolean value `false` is returned up the call stack.

4.  `std::cout << "Predicate result: " << std::boolalpha << result << std::endl;`
    The program prints the final result. The `std::boolalpha` manipulator ensures that the boolean `false` is printed as the word "false" instead of the number 0. The output is:
    ```
    Predicate result: false
    ```

This simple test confirms that our `Predicate` class correctly evaluates a greater-than comparison between two integer constants. We could easily write similar tests for strings, floats, and all the other comparison types to gain confidence in our component.

While successful, this test also highlights the component's isolation. The `Predicate` knows nothing of tuples, tables, or scans. It is a pure, stateless calculator for boolean logic. We have built and validated a crucial gear, but the next challenge is to fit this gear into the larger machine of the query engine, creating a `SelectOperator` that can use the predicate to filter the real stream of tuples coming from the `ScanOperator`.

---

#### Check Your Understanding

1.  **String Comparison:** Modify the `main` function test code to check the condition `"buzz" <= "db"`. What is the expected output and why?

2.  **Type Coercion:** The current `Predicate` class returns an error if you compare an `INT` and a `FLOAT`. In many database systems (and languages like Python), comparing `10 > 9.5` is a valid operation that evaluates to `true`. This is called type coercion or promotion. How would you modify the `checkPredicate` method to support comparisons between integers and floats? What potential pitfalls might you need to consider?

3.  **Complex Predicates:** A common SQL query might look like `SELECT * FROM students WHERE gpa > 3.5 AND status = 'active'`. This involves two conditions joined by a logical `AND`. How does our simple `Predicate` class fall short of representing this more complex condition? Sketch out a design for C++ classes that could represent a tree of conditions (e.g., `AND`, `OR`, `NOT`).

## Making Predicates Data-Aware

In our initial design, we built a `Predicate` class capable of representing a simple boolean condition, such as `10 > 20` or `'hello' == 'world'`. This was a crucial first step, establishing the core components of a comparison: a left-hand side, a right-hand side, and an operator. When evaluated, this predicate correctly returns `false` for the first example and `false` for the second. While logically sound, this tool has a severe limitation when applied to a database. It is entirely self-contained. It can only evaluate the constant values it was constructed with.

A database, however, is not interested in evaluating constant expressions. Its purpose is to answer questions *about its data*. We don't want to ask if `10` is greater than `20`; we want to ask if a student's GPA is greater than `3.5`, or if a product's inventory count is less than `10`. The value of the GPA or the inventory count changes with every record we examine. Our predicate, as it stands, has no way to refer to this changing data. It is "data-unaware."

The `checkPredicate` method in our first implementation takes no arguments. It can only look inward at its own members. To become a useful filtering tool, it needs a way to look outward—to receive a tuple from the database and evaluate its condition against the values within that tuple. The fundamental challenge is to change the predicate from a static, self-contained calculator into a dynamic template that can be applied to any tuple that flows through it. This requires a new way to represent the sides of a comparison, distinguishing between a value that is fixed and a value that must be fetched from the data itself.

See [`Predicate` (lines 707-721)](#ch12-predicate-707-757).

#### `Predicate` in `37-buzzdb.cpp:707-743` <a id="ch12-predicate-707-743"></a>

The refactored Predicate class from v037. It introduces the key concept of Operands (DIRECT vs. INDIRECT) to allow comparisons between tuple fields and constant values.

```cpp {711-717,731-741}
707	class Predicate {
708	public:
709	    enum OperandType { DIRECT, INDIRECT };
710	
711	    struct Operand {
712	        std::unique_ptr<Field> directValue;
713	        size_t index;
714	        OperandType type;
715	
716	        Operand(std::unique_ptr<Field> value) : directValue(std::move(value)), index(0), type(DIRECT) {}
717	        Operand(size_t idx) : index(idx), type(INDIRECT) {}
718	    };
719	
720	    Operand left_operand;
721	    Operand right_operand;
722	    PredicateType predicate_type;
723	
724	    Predicate(Operand left, Operand right, PredicateType type)
725	        : left_operand(std::move(left)), right_operand(std::move(right)), predicate_type(type) {}
726	
727	    bool checkPredicate(const std::vector<std::unique_ptr<Field>>& tupleFields) const {
728	        const Field* leftField = nullptr;
729	        const Field* rightField = nullptr;
730	
731	        if (left_operand.type == DIRECT) {
732	            leftField = left_operand.directValue.get();
733	        } else if (left_operand.type == INDIRECT) {
734	            leftField = tupleFields[left_operand.index].get();
735	        }
736	
737	        if (right_operand.type == DIRECT) {
738	            rightField = right_operand.directValue.get();
739	        } else if (right_operand.type == INDIRECT) {
740	            rightField = tupleFields[right_operand.index].get();
741	        }
742	
743	        if (leftField == nullptr || rightField == nullptr) {
```

### The Missing Link: Connecting Predicates to Tuples

Let's look closely at the initial `Predicate` class from BuzzDB v036. Its structure is direct and simple: it stores two [`Field` (lines 707-716)](#ch12-predicate-707-757) objects and a comparison type.

To create a predicate representing `price > 50.0`, we would have to instantiate it with two fully-formed `Field` objects. But what would we put for the `price`? If we are scanning a table of a million products, the price is different for each one. The v036 design forces us to pick a single, constant value. The predicate `Predicate(make_unique<FloatField>(100.0), make_unique<FloatField>(50.0), PredicateType::GT)` correctly evaluates to `true`, but it only tells us about the number `100.0`, not about any of the products in our table.

The signature of the evaluation method, `bool checkPredicate() const`, confirms this limitation. It has no parameters, which means it has no way to receive external information at evaluation time. It's a closed system. To break out of this box, the predicate needs two things:

1.  A way to represent a "placeholder" for a value that will come from a tuple.
2.  An evaluation method that accepts a tuple as an argument, so it can fill in that placeholder with a concrete value before performing the comparison.

This is not just a minor tweak; it's a fundamental shift in the predicate's responsibility. It moves from simply *being* a comparison to *describing* a comparison that can be executed repeatedly on different data.

### Direct vs. Indirect Operands

BuzzDB v037 introduces a powerful abstraction to solve this problem: the `Operand`. The core idea is to recognize that each side of a predicate isn't necessarily a value, but rather an instruction for *how to find* a value. An operand can be one of two kinds: `DIRECT`, meaning it contains a constant value, or `INDIRECT`, meaning it refers to a column within a tuple.

This change is reflected directly in the structure of the `Predicate` class.

**Before: The `Predicate` in v036**
The `Predicate` directly owned two [`Field` (lines 707-711)](#ch12-predicate-707-757) objects. It was responsible for both the logic of comparison and the storage of the values.

**After: The `Predicate` in v037**
The `Predicate` now owns two `Operand` objects. The responsibility for storing or referencing values is delegated to the [`Operand` (lines 707-722)](#ch12-predicate-707-743) struct itself.

Let's break down the new `Operand` struct. It's a small but conceptually dense piece of code. An `Operand` object has a `type` that tells us whether it's `DIRECT` or `INDIRECT`.
- If the type is `DIRECT`, the relevant data is `directValue`, a `unique_ptr` to a `Field` holding a constant value. This is how we represent literals like `10` or `'hello'`.
- If the type is `INDIRECT`, the relevant data is `index`, a `size_t` that specifies the column number (e.g., 0 for the first column, 1 for the second) within a tuple. This is our placeholder.

The two constructors provide a clean interface for creating these different kinds of operands. To create an operand for the constant integer `10`, you would call `Operand(std::make_unique<IntField>(10))`. To create an operand that refers to the first column of a tuple, you would simply call `Operand(0)`.

This design elegantly separates the description of the operand from the data itself. The predicate for `tuple[0] > 10` can now be constructed before we've even seen a single tuple. The left operand is an `INDIRECT` reference to column 0, and the right operand is a `DIRECT` value of 10.

The following diagram illustrates how these two operand types relate to a tuple being evaluated.

```
An incoming tuple from a table scan:
+----+---------+
| 15 | 'Woolf' |  (Tuple with an INT at index 0, STRING at index 1)
+----+---------+
  ^
  |
  | This is the data source for INDIRECT operands.
  |
+--------------------------------+
| Predicate: tuple[0] > 10       |
|--------------------------------|
| left_operand:  Operand(0)      |
|   - type:  INDIRECT            |
|   - index: 0  -----------------+ (Points to the tuple's 0-th field)
|                                |
| right_operand: Operand(...)    |
|   - type:  DIRECT              |
|   - directValue: unique_ptr ---+
+--------------------------------+
                                 |
                                 v
                              +-------------+
                              | Field (INT) |
                              | value: 10   | (A self-contained constant)
                              +-------------+
```

The `INDIRECT` operand acts as a pointer, telling the evaluation engine where to look in the provided tuple. The `DIRECT` operand is self-contained, carrying its value with it. This distinction is the key that unlocks data-aware predicate evaluation.

### Evaluating a Predicate on a Tuple

With the `Operand` structure in place, the final piece of the puzzle is to update the evaluation logic. The `checkPredicate` method in v037 now accepts the crucial context it was missing: the tuple to be evaluated.

Its new signature is `bool checkPredicate(const std::vector<std::unique_ptr<Field>>& tupleFields) const`. The `tupleFields` parameter is a vector of `Field` pointers representing a single row of data.

The method's first job is to "resolve" its operands into concrete `Field` pointers. It needs to translate the instructions contained in `left_operand` and `right_operand` into actual values it can compare. It does this by declaring two local pointers, `leftField` and [`rightField` (lines 727-740)](#ch12-predicate-707-743), and then populating them based on the operand types.

This resolution logic is the heart of the new system.
- When an operand's type is `DIRECT`, the code simply gets the raw pointer from the `unique_ptr` stored inside the operand. The value is constant and known ahead of time.
- When an operand's type is `INDIRECT`, the code performs the critical lookup: it uses the operand's `index` as an index into the `tupleFields` vector passed into the function. This is the moment the predicate connects with the data. `leftField` is set to point to a field *from the tuple*.

Once `leftField` and `rightField` both point to valid `Field` objects—regardless of whether they came from a direct constant or an indirect tuple lookup—the rest of the function proceeds much as it did before. It checks that the fields have compatible types, extracts their underlying C++ values (`int`, `float`, or `std::string`), and passes them to the `compare` template function to get the final boolean result.

#### A Worked Example

Let's trace the execution for the predicate `tuple[0] > 10`. This would be constructed as:
- `left_operand`: `Operand(0)` (INDIRECT)
- `right_operand`: `Operand(std::make_unique<IntField>(10))` (DIRECT)
- `predicate_type`: `PredicateType::GT`

We will evaluate this predicate against two different tuples.

**Case 1: Input Tuple is `[ 15, 'Woolf' ]`**

| Step | Action | State |
| :--- | :--- | :--- |
| 1. Resolve `left_operand` | `left_operand.type` is `INDIRECT`. The code executes `leftField = tupleFields[0].get()`. | `leftField` now points to the `IntField` containing `15`. |
| 2. Resolve `right_operand` | `right_operand.type` is `DIRECT`. The code executes `rightField = right_operand.directValue.get()`. | `rightField` now points to the `IntField` containing `10`. |
| 3. Check Types | The code compares `leftField->getType()` and `rightField->getType()`. | Both are `INT`. The check passes. |
| 4. Extract Values | The code calls `asInt()` on both field pointers. | `left_val` becomes `15`. `right_val` becomes `10`. |
| 5. Compare | The `compare` function is called for the `GT` type. It evaluates `15 > 10`. | The expression is true. |
| **Result** | `checkPredicate` returns **`true`**. | The tuple satisfies the condition. |

**Case 2: Input Tuple is `[ 5, 'Joyce' ]`**

| Step | Action | State |
| :--- | :--- | :--- |
| 1. Resolve `left_operand` | `left_operand.type` is `INDIRECT`. The code executes `leftField = tupleFields[0].get()`. | `leftField` now points to the `IntField` containing `5`. |
| 2. Resolve `right_operand` | `right_operand.type` is `DIRECT`. The code executes `rightField = right_operand.directValue.get()`. | `rightField` now points to the `IntField` containing `10`. |
| 3. Check Types | The code compares `leftField->getType()` and `rightField->getType()`. | Both are `INT`. The check passes. |
| 4. Extract Values | The code calls `asInt()` on both field pointers. | `left_val` becomes `5`. `right_val` becomes `10`. |
| 5. Compare | The `compare` function is called for the `GT` type. It evaluates `5 > 10`. | The expression is false. |
| **Result** | `checkPredicate` returns **`false`**. | The tuple does not satisfy the condition. |

This new design successfully transforms the `Predicate` into a reusable, data-aware filter. We can construct a single `Predicate` object and then call its `checkPredicate` method for every tuple in a table, getting a `true` or `false` result for each one, allowing us to select only the rows that match our criteria.

> #### Check Your Understanding
>
> 1.  **Tracing:** Imagine you have a predicate that represents the condition `tuple[1] == "Woolf"`. The left operand is `Operand(1)` and the right operand is `Operand(std::make_unique<StringField>("Woolf"))`. Trace the evaluation of this predicate against the tuple `[ 15, "Woolf" ]`. What are the values of `leftField` and `rightField` after the resolution step? What is the final result?
>
> 2.  **Design:** The current `INDIRECT` operand uses a `size_t` to identify a column by its numerical index. An alternative would be to identify columns by name (e.g., a `std::string` like `"author"`). What are the advantages and disadvantages of using an index versus a name? If you were to implement name-based lookups, what other information would the `checkPredicate` method need to receive as a parameter?

By evolving our `Predicate` to be aware of the data it is evaluating, we have built a foundational tool for database selection. We can now express simple conditions that filter rows based on their content. The next challenge is to handle more complex queries that involve multiple conditions, such as finding books published after 1925 *and* written by Virginia Woolf. This will require a way to combine our simple predicates into more powerful logical expressions.

## The Select Operator: Filtering in the Pipeline

In the previous section, we engineered a `Predicate` class that could evaluate a condition against a single, isolated tuple. Given a tuple representing a student record and a predicate for `major == 'CS'`, our `checkPredicate` method correctly returns `true` or `false`. This is a powerful building block, but it's only half the story. A database doesn't just check one tuple; it sifts through millions. The real challenge is not in evaluating the condition, but in efficiently applying that condition to an entire stream of data flowing from disk.

Imagine we need to find all students with a GPA greater than 3.5. A simple, yet profoundly inefficient, approach would be to first load the entire `students` table into a massive list in memory. Then, we could iterate through this list, calling our `checkPredicate` method on each student tuple and adding the matching ones to a separate result list. This strategy is called **materialization**. It works for small tables, but it collapses under the weight of real-world data. If the `students` table is larger than the available RAM, the program will either crash or slow to a crawl as the operating system desperately swaps memory pages to and from disk.

Our engine's design, centered on the iterator model, offers a more elegant and scalable solution: **pipelining**. Instead of materializing an entire intermediate result (the full table), we can process data one tuple at a time. Data flows like water through a pipe, from a source operator (like one that reads from disk), through a series of processing operators, and finally to the consumer. Each operator in the pipeline pulls a tuple from its "upstream" child, does its work, and then presents the result to its "downstream" parent. This one-tuple-at-a-time model keeps memory usage low and constant, regardless of the total data size.

Source excerpts:

#### `SelectOperator` in `38-buzzdb.cpp:804-837` <a id="ch12-selectoperator-804-837"></a>

The introduction of the SelectOperator, which integrates predicate evaluation into the iterator model. It wraps an input operator and filters tuples on the fly.

```cpp {821-823,831}
804	class SelectOperator : public UnaryOperator {
805	private:
806	    Predicate predicate;
807	    bool has_next;
808	    std::vector<std::unique_ptr<Field>> currentOutput; // Store the current output here
809	
810	public:
811	    SelectOperator(Operator& input, Predicate predicate)
812	        : UnaryOperator(input), predicate(std::move(predicate)), has_next(false) {}
813	
814	    void open() override {
815	        input->open();
816	        has_next = false;
817	        currentOutput.clear(); // Ensure currentOutput is cleared at the beginning
818	    }
819	
820	    bool next() override {
821	        while (input->next()) {
822	            const auto& output = input->getOutput(); // Temporarily hold the output
823	            if (predicate.checkPredicate(output)) {
824	                // If the predicate is satisfied, store the output in the member variable
825	                currentOutput.clear(); // Clear previous output
826	                for (const auto& field : output) {
827	                    // Assuming Field class has a clone method or copy constructor to duplicate fields
828	                    currentOutput.push_back(field->clone());
829	                }
830	                has_next = true;
831	                return true;
832	            }
833	        }
834	        has_next = false;
835	        currentOutput.clear(); // Clear output if no more tuples satisfy the predicate
836	        return false;
837	    }
```

#### `BuzzDB::executeQuery` in `38-buzzdb.cpp:966-988` <a id="ch12-buzzdb-executequery-966-988"></a>

The first implementation of executeQuery that builds a real, two-stage query plan: a SelectOperator filtering the output of a ScanOperator.

```cpp {974-976,979-980}
966	    void executeQuery() {
967	        ScanOperator scanOperator(buffer_manager);
968	        
969	        // Predicate: first field > 2 
970	        // Indirect reference to the first field of a tuple
971	        auto leftOperand = Predicate::Operand(0); 
972	        // Direct reference with value 2
973	        auto rightOperand = Predicate::Operand(std::make_unique<Field>(2)); 
974	        Predicate predicate(std::move(leftOperand), std::move(rightOperand), PredicateType::GT);
975	
976	        SelectOperator selectOperator(scanOperator, std::move(predicate));
977	
978	        selectOperator.open();
979	        while (selectOperator.next()) {
980	            const auto& fields = selectOperator.getOutput();
981	            for (const auto& field_ptr : fields) {
982	                field_ptr->print();
983	                std::cout << " ";
984	            }
985	            std::cout << "\n";
986	        }
987	        selectOperator.close();
988	    }
```

#### `ScanOperator::close, ScanOperator::getOutput` in `39-buzzdb.cpp:666-678` <a id="ch12-scanoperator-close-scanoperator-666-678"></a>

Here the scan releases the current page and tuple in `close()`. In `getOutput()`, it hands the tuple's fields to its caller.

```cpp {668-669,675}
666	    void close() override {
667	        std::cout << "Scan Operator tuple_count: " << tuple_count << "\n";
668	        currentPage.reset();
669	        currentTuple.reset();
670	    }
671	
672	    std::vector<std::unique_ptr<Field>> getOutput() override {
673	        if (currentTuple) {
674	            // Move the vector of fields out of the currentTuple
675	            return std::move(currentTuple->fields);
676	        }
677	        return {}; // Return an empty vector if no tuple is available
678	    }
```

To integrate our predicate logic into this pipeline, we can't just have a loose function call. We need to encapsulate the act of filtering within an operator that speaks the common language of our system: `open()`, `next()`, and `close()`. This new operator's job will be to sit in the middle of a pipeline, pulling tuples from its child, applying a predicate, and only passing along those that satisfy the condition. This is the motivation for the `SelectOperator`, the physical implementation of the relational algebra's selection operation (σ).

### From a Standalone Check to a Pipeline Component

The `SelectOperator` acts as a conditional gate in our data pipeline. It is a `UnaryOperator`, meaning it has exactly one child from which it draws tuples. It doesn't produce data on its own; it only filters data produced by another operator, such as the `ScanOperator` we developed to read tuples from the buffer pool.

This design choice—creating a separate `SelectOperator` rather than adding filtering logic directly to the `ScanOperator`—is fundamental to building a flexible query engine. By keeping the responsibilities of scanning (reading from disk) and selecting (filtering) separate, we create modular, composable components. A `ScanOperator` is concerned with the physical layout of data on pages. A `SelectOperator` is concerned with the logical properties of the data itself. This separation allows us to stack a `SelectOperator` on top of any other data-producing operator, whether it's a table scan, an index scan, or even the result of a complex join. This composability is the superpower of the iterator model.

Let's examine how the [`SelectOperator` (lines 804-812)](#ch12-selectoperator-804-837) is constructed in BuzzDB.

The constructor is straightforward: it takes a reference to its child `input` operator and a `Predicate` object. It stores the predicate and initializes its internal state. The `has_next` boolean tracks whether the operator currently holds a valid output tuple, and `currentOutput` is a buffer to store that tuple. These two members are crucial for managing the operator's state between calls from its parent. The parent will call `next()` to find a matching tuple, and if it returns `true`, the parent will then call `getOutput()` to retrieve it. `currentOutput` bridges these two calls.

The `open()` and `close()` methods follow the classic iterator pattern of delegating to their children.

```cpp
void open() override {
    input->open();
    has_next = false;
    currentOutput.clear();
}

void close() override {
    input->close();
    currentOutput.clear();
}
```

When `open()` is called on a `SelectOperator`, it immediately calls `open()` on its child `input`. This ensures that the entire pipeline is prepared for execution, from the bottom up. The `ScanOperator` at the leaf of the plan will position itself at the beginning of the table, and any other operators would perform their own setup. The `SelectOperator` then resets its own state. Symmetrically, `close()` tells the child to release its resources before cleaning up its own. This recursive delegation is what makes the `open/close` protocol so effective for managing the lifecycle of an entire query plan.

### Anatomy of the `SelectOperator`

The heart of the `SelectOperator` is its `next()` method. This is where the filtering logic is executed. The implementation reveals the "pull" nature of the pipeline: the [`SelectOperator` (lines 820-836)](#ch12-selectoperator-804-837) actively pulls tuples from its child until it finds one that satisfies its predicate.

Let's trace the logic flow within this method.

```
+----------------------+
| SelectOperator::next() |
+----------------------+
           |
           v
+----------------------+
|  call input->next()  |
+----------------------+
           |
           +-----> No more tuples? --(yes)--> set has_next=false, return false
           |
         (no)
           |
           v
+----------------------+
|    get tuple from    |
|        input         |
+----------------------+
           |
           v
+----------------------+
| check predicate on   |
|        tuple         |
+----------------------+
           |
           +-----> Predicate true? --(yes)--> store tuple, set has_next=true, return true
           |
         (no)
           |
           +--------------------------------+
           |                                |
           +<---- (loop back to top) -------+
```

The method is built around a `while` loop that drives the entire process.

1.  **`while (input->next())`**: The `SelectOperator` first asks its child if it has a tuple. If the `ScanOperator` (our child in this case) finds a tuple on its current page, its `next()` will return `true`. If the `ScanOperator` reaches the end of the table, its `next()` will return `false`, the loop will terminate, and the `SelectOperator` will in turn return `false` to its parent, signaling the end of the filtered stream.

2.  **`const auto& output = input->getOutput()`**: If the child has a tuple, the `SelectOperator` retrieves it.

3.  **`if (predicate.checkPredicate(output))`**: This is the moment of truth. The operator invokes the `checkPredicate` method on the retrieved tuple. If the tuple's values satisfy the condition (e.g., `GPA > 3.5`), the method returns `true`.

4.  **If the Predicate is `false`**: The `if` block is skipped. The `while` loop's condition is checked again, causing the `SelectOperator` to pull the *next* tuple from its child. This loop continues, consuming and discarding tuples, until a match is found or the input stream is exhausted.

5.  **If the Predicate is `true`**: The `SelectOperator` has found a tuple it needs to pass up to its parent.
    *   It first clears its internal `currentOutput` buffer.
    *   It then iterates through the fields of the matching tuple and `clone()`s each one into its buffer. This deep copy is critical. The child operator owns the memory for the tuple it produced. On a subsequent call to `input->next()`, the child is free to overwrite that memory. By making a clone, the `SelectOperator` takes ownership of the matching tuple's data, ensuring it remains valid until the parent is ready to consume it.
    *   It sets `has_next = true` to record that its `currentOutput` buffer now holds a valid tuple.
    *   Finally, it `return true;`, signaling success to its parent. The `next()` method's job is done for now; it has found one matching tuple and is paused, waiting for the next call.

The `getOutput()` method completes the contract with the parent.

```cpp
std::vector<std::unique_ptr<Field>> getOutput() override {
    if (has_next) {
        std::vector<std::unique_ptr<Field>> outputCopy;
        for (const auto& field : currentOutput) {
            outputCopy.push_back(field->clone());
        }
        return outputCopy;
    } else {
        return {};
    }
}
```

After `next()` returns `true`, the parent calls `getOutput()` to retrieve the data. This method checks the `has_next` flag and, if true, returns another deep copy of the tuple stored in `currentOutput`. This second clone ensures that the parent receives its own copy of the data, protecting it from any future state changes within the `SelectOperator`. This careful management of data ownership is essential for preventing subtle bugs in a pipelined engine.

### Plugging It In: The First Real Query Plan

With the `ScanOperator` to read data and the `SelectOperator` to filter it, we can now construct our first meaningful, multi-stage query plan. The `executeQuery` method in BuzzDB demonstrates how these two operators are composed to execute the query "find all tuples where the first field is greater than 2." See [`executeQuery` (lines 966-987)](#ch12-buzzdb-executequery-966-988).

The code first instantiates the `ScanOperator`, which will serve as the leaf of our query plan, responsible for producing a raw stream of all tuples from the table. It then constructs the `Predicate` object representing the condition `field_0 > 2`.

The most important line is `SelectOperator selectOperator(scanOperator, std::move(predicate));`. Here, the query plan is assembled. The `selectOperator` becomes the root of the plan, wrapping the `scanOperator` as its child. We can visualize this simple two-level plan as a tree:

```
      (Client)
         |
+------------------+
| SelectOperator   |
| (field_0 > 2)    |
+------------------+
         |
+------------------+
|  ScanOperator    |
|   (reads table)  |
+------------------+
```

The execution flow is driven by the client loop, which pulls data from the root of the plan, the `selectOperator`. Let's trace the precise sequence of calls required to produce the very first output tuple. Assume the table has a single page containing the following tuples, in order: `(1, 'a')`, `(0, 'b')`, `(5, 'c')`, `(2, 'd')`.

1.  **`main` calls `selectOperator.open()`**:
    *   `SelectOperator::open()` immediately calls `scanOperator.open()`.
    *   `ScanOperator::open()` resets its cursors and preloads `(1, 'a')` in v038.

2.  **`main` calls `selectOperator.next()`**:
    *   The `SelectOperator` enters its `while` loop and calls `scanOperator.next()` for the first time.
    *   The scan advances again, replacing the buffered tuple with `(0, 'b')`, and returns `true`.
    *   The first comparison the selection actually makes is `0 > 2`. It's false.
    *   The loop continues. The second call to `scanOperator.next()` brings us `(5, 'c')`.
    *   The `SelectOperator` evaluates the predicate: `5 > 2` is `true`!
    *   The `if` block is executed. The `SelectOperator` makes a deep copy of `(5, 'c')` into its `currentOutput` buffer, sets `has_next = true`, and returns `true` to `main`.

3.  **`main` receives `true`**:
    *   The `while (selectOperator.next())` condition is met.
    *   `main` calls `selectOperator.getOutput()`.
    *   The `SelectOperator` returns a fresh copy of the tuple `(5, 'c')`.
    *   `main` prints the tuple.

The loop in `main` will then call `selectOperator.next()` again, and the process will repeat. The `SelectOperator` will resume its internal loop, pulling the tuple `(2, 'd')` from the `ScanOperator`, finding that `2 > 2` is false, and continuing until it either finds another matching tuple or the `ScanOperator` reports that it has reached the end of the table.

We got the right first answer, but for a rather lucky reason. The skipped row would have failed the predicate anyway. Change `(1, 'a')` to `(8, 'a')` and the mistake becomes visible. The selection can test only the rows its child hands it. Here it made two comparisons instead of three, without ever materializing a list of input tuples.

> #### Check Your Understanding
>
> When `main` has printed `(5, 'c')`, which row will the scan visit next? Has it read that row yet? Distinguish the slot cursor from the fields already handed to the selection.

## Building Complexity: Composable Predicates

In the previous section, we engineered a `Predicate` class that could evaluate a condition against a single, isolated tuple. Given a tuple representing a student record and a predicate for `major == 'CS'`, our `checkPredicate` method correctly returns `true` or `false`. This is a powerful building block, but it's only half the story. Real-world database queries are rarely so simple. They often involve multiple conditions connected by logical operators, forming the heart of the SQL `WHERE` clause.

Consider a common request: find all students who are close to graduating with honors. In SQL, this might look like:

```sql
SELECT *
FROM students
WHERE credits_completed > 90 AND gpa > 3.7;
```

How would our system handle this? Our first-generation `Predicate` class was designed to represent a single condition, like `credits_completed > 90`. It has no built-in way to represent a second condition, let alone the logical `AND` that connects them. We could try to extend the `SelectOperator` to accept a list of predicates, but this quickly becomes unwieldy. What if the logic was `OR` instead of `AND`? What about more complex, nested expressions like `(major = 'CS' AND gpa > 3.7) OR (major = 'EE' AND gpa > 3.8)`?

Source excerpts:

#### `IPredicate` in `39-buzzdb.cpp:717-721` <a id="ch12-ipredicate-717-721"></a>

The abstract base class for all predicates, defining the polymorphic `check` method. This interface is the key to making predicates composable.

```cpp {720}
717	class IPredicate {
718	public:
719	    virtual ~IPredicate() = default;
720	    virtual bool check(const std::vector<std::unique_ptr<Field>>& tupleFields) const = 0;
721	};
```

#### `SimplePredicate` in `39-buzzdb.cpp:732-778` <a id="ch12-simplepredicate-732-778"></a>

The concrete predicate class for single comparisons, refactored from the previous Predicate class to implement the IPredicate interface.

```cpp {753,757-767}
732	class SimplePredicate: public IPredicate {
733	public:
734	    enum OperandType { DIRECT, INDIRECT };
735	    enum ComparisonOperator { EQ, NE, GT, GE, LT, LE }; // Renamed from PredicateType
736	
737	    struct Operand {
738	        std::unique_ptr<Field> directValue;
739	        size_t index;
740	        OperandType type;
741	
742	        Operand(std::unique_ptr<Field> value) : directValue(std::move(value)), type(DIRECT) {}
743	        Operand(size_t idx) : index(idx), type(INDIRECT) {}
744	    };
745	
746	    Operand left_operand;
747	    Operand right_operand;
748	    ComparisonOperator comparison_operator;
749	
750	    SimplePredicate(Operand left, Operand right, ComparisonOperator op)
751	        : left_operand(std::move(left)), right_operand(std::move(right)), comparison_operator(op) {}
752	
753	    bool check(const std::vector<std::unique_ptr<Field>>& tupleFields) const {
    ...
757	        if (left_operand.type == DIRECT) {
758	            leftField = left_operand.directValue.get();
759	        } else if (left_operand.type == INDIRECT) {
760	            leftField = tupleFields[left_operand.index].get();
761	        }
762	
763	        if (right_operand.type == DIRECT) {
764	            rightField = right_operand.directValue.get();
765	        } else if (right_operand.type == INDIRECT) {
766	            rightField = tupleFields[right_operand.index].get();
767	        }
768	
769	        if (leftField == nullptr || rightField == nullptr) {
770	            std::cerr << "Error: Invalid field reference.\n";
771	            return false;
772	        }
773	
774	        if (leftField->getType() != rightField->getType()) {
775	            std::cerr << "Error: Comparing fields of different types.\n";
776	            return false;
777	        }
778	
```

#### `ComplexPredicate` in `39-buzzdb.cpp:820-856` <a id="ch12-complexpredicate-820-856"></a>

A new predicate class that implements the Composite pattern. It holds a vector of other IPredicates and combines their results with AND or OR logic.

```cpp {837-840,844-847}
820	class ComplexPredicate : public IPredicate {
821	public:
822	    enum LogicOperator { AND, OR };
823	
824	private:
825	    std::vector<std::unique_ptr<IPredicate>> predicates;
826	    LogicOperator logic_operator;
827	
828	public:
829	    ComplexPredicate(LogicOperator op) : logic_operator(op) {}
830	
831	    void addPredicate(std::unique_ptr<IPredicate> predicate) {
832	        predicates.push_back(std::move(predicate));
833	    }
834	
835	    bool check(const std::vector<std::unique_ptr<Field>>& tupleFields) const {
836	        
837	        if (logic_operator == AND) {
838	            for (const auto& pred : predicates) {
839	                if (!pred->check(tupleFields)) {
840	                    return false; // If any predicate fails, the AND condition fails
841	                }
842	            }
843	            return true; // All predicates passed
844	        } else if (logic_operator == OR) {
845	            for (const auto& pred : predicates) {
846	                if (pred->check(tupleFields)) {
847	                    return true; // If any predicate passes, the OR condition passes
848	                }
849	            }
850	            return false; // No predicates passed
851	        }
852	        return false;
853	    }
854	
855	
856	};
```

#### `SelectOperator` in `39-buzzdb.cpp:859-892` <a id="ch12-selectoperator-859-892"></a>

The updated SelectOperator, which now accepts a `std::unique_ptr<IPredicate>`, allowing it to evaluate simple or complex predicates polymorphically.

```cpp {861,878}
859	class SelectOperator : public UnaryOperator {
860	private:
861	    std::unique_ptr<IPredicate> predicate;
862	    bool has_next;
863	    std::vector<std::unique_ptr<Field>> currentOutput; // Store the current output here
864	
865	public:
866	    SelectOperator(Operator& input, std::unique_ptr<IPredicate> predicate)
867	        : UnaryOperator(input), predicate(std::move(predicate)), has_next(false) {}
868	
869	    void open() override {
870	        input->open();
871	        has_next = false;
872	        currentOutput.clear(); // Ensure currentOutput is cleared at the beginning
873	    }
874	
875	    bool next() override {
876	        while (input->next()) {
877	            const auto& output = input->getOutput(); // Temporarily hold the output
878	            if (predicate->check(output)) {
879	                // If the predicate is satisfied, store the output in the member variable
880	                currentOutput.clear(); // Clear previous output
881	                for (const auto& field : output) {
882	                    // Assuming Field class has a clone method or copy constructor to duplicate fields
883	                    currentOutput.push_back(field->clone());
884	                }
885	                has_next = true;
886	                return true;
887	            }
888	        }
889	        has_next = false;
890	        currentOutput.clear(); // Clear output if no more tuples satisfy the predicate
891	        return false;
892	    }
```

#### `BuzzDB::executeQuery` in `39-buzzdb.cpp:1024-1058` <a id="ch12-buzzdb-executequery-1024-1058"></a>

The final executeQuery method, demonstrating how to build a complex predicate (key > 2 AND key < 7) and pass it to the SelectOperator.

```cpp {1041-1043,1046}
1024	    void executeQuery() {
1025	        ScanOperator scanOperator(buffer_manager);
1026	
1027	        // Create simple predicates with comparison operators
1028	        auto greaterThanTwo = std::make_unique<SimplePredicate>(
1029	            SimplePredicate::Operand(0),
1030	            SimplePredicate::Operand(std::make_unique<Field>(2)),
1031	            SimplePredicate::ComparisonOperator::GT
1032	        );
1033	
1034	        auto lessThanSix = std::make_unique<SimplePredicate>(
1035	            SimplePredicate::Operand(0),
1036	            SimplePredicate::Operand(std::make_unique<Field>(7)),
1037	            SimplePredicate::ComparisonOperator::LT
1038	        );
1039	
1040	        // Combine simple predicates into a complex predicate with logical AND operator
1041	        auto complexPredicate = std::make_unique<ComplexPredicate>(ComplexPredicate::LogicOperator::AND);
1042	        complexPredicate->addPredicate(std::move(greaterThanTwo));
1043	        complexPredicate->addPredicate(std::move(lessThanSix));
1044	
1045	        // Use ComplexPredicate with SelectOperator
1046	        SelectOperator selectOperator(scanOperator, std::move(complexPredicate));
1047	
1048	        selectOperator.open();
1049	        while (selectOperator.next()) {
1050	            const auto& fields = selectOperator.getOutput();
1051	            for (const auto& field_ptr : fields) {
1052	                field_ptr->print();
1053	                std::cout << " ";
1054	            }
1055	            std::cout << "\n";
1056	        }
1057	        selectOperator.close();
1058	    }
```

Each new combination of logical operators would require special-casing the logic inside the `SelectOperator`. The operator would need to know how to iterate through a list of predicates, applying the correct boolean logic between them. This approach is brittle; it tightly couples the `SelectOperator` to the structure of the query's `WHERE` clause. Every time we wanted to support a new logical structure, we would have to modify the core of the operator itself. This is a clear signal that our initial design, while a good first step, has reached its limit. We need a way to represent predicate logic that is flexible, extensible, and, most importantly, that the `SelectOperator` can handle without knowing the details of its internal complexity.

### An Interface for Evaluation: `IPredicate`

The solution to this complexity problem lies in a powerful programming principle: separating an interface from its implementation. Instead of thinking about what a predicate *is* (a comparison of two operands), we should think about what a predicate *does*: it evaluates a tuple and returns `true` or `false`. This is the core contract of any predicate, simple or complex. If we can capture this contract in an abstract interface, then any object that fulfills the contract can be treated as a predicate, regardless of its internal workings.

BuzzDB introduces exactly this abstraction with the [`IPredicate` (lines 717-720)](#ch12-ipredicate-717-721) class, an abstract base class that defines the universal behavior of a predicate.

Let's dissect this short but crucial piece of code.
-   **`class IPredicate`**: The `I` prefix is a common convention to denote an interface.
-   **`virtual bool check(...) const = 0;`**: This is the heart of the interface. It declares a *pure virtual function*. The `virtual` keyword signals that derived classes can override this function. The `= 0` syntax makes it "pure," meaning this class provides no implementation for `check`. Any class that inherits from `IPredicate` *must* provide its own implementation of the `check` method. This enforces the contract: to be a predicate, you must know how to check a tuple.
-   **`virtual ~IPredicate() = default;`**: This declares a virtual destructor. When working with polymorphism (i.e., holding a pointer to a base class like `IPredicate` that actually points to a derived class object), a virtual destructor is essential. It ensures that when the object is deleted through the base class pointer, the correct destructor for the derived class is called, preventing memory leaks.

This interface is a game-changer for the `SelectOperator`. The operator no longer needs to know about specific predicate types. It can be written to work with a pointer or reference to an `IPredicate`. When it needs to filter a tuple, it simply calls the `check` method through that pointer. The C++ runtime, through a mechanism called dynamic dispatch (often implemented with virtual tables or "v-tables"), ensures that the correct version of `check`—the one belonging to the actual, concrete object—is executed. Whether that object represents a simple `gpa > 3.7` or a labyrinthine nested expression, the `SelectOperator`'s code remains the same: `predicate->check(tuple)`. This decoupling is the key to building a robust and extensible query execution engine.

### Leaves and Composites: `SimplePredicate` and `ComplexPredicate`

With the `IPredicate` interface in place, we can now build a family of concrete classes that implement it. This is where BuzzDB adopts the **Composite design pattern**, a structural pattern that lets you compose objects into tree structures to represent part-whole hierarchies. The pattern's brilliance is that it allows clients (like our `SelectOperator`) to treat individual objects (leaves) and compositions of objects (composites) uniformly.

In our system, the "leaves" are the individual comparison conditions, and the "composites" are the logical groupings (`AND`, `OR`) that combine them.

#### The Leaf: `SimplePredicate`

The first concrete implementation is the `SimplePredicate`. This class is a direct refactoring of our original [`Predicate` (lines 732-753)](#ch12-simplepredicate-732-778) class, now adapted to fit the new interface. It represents a single, atomic condition, such as `key > 2` or `major = 'CS'`.

The declaration `class SimplePredicate: public IPredicate` establishes the "is-a" relationship: a `SimplePredicate` is a type of `IPredicate`. It fulfills the contract by providing a concrete implementation for the `check` method. The logic inside this method is nearly identical to our previous version; it resolves its left and right operands (which can be either a column from the tuple or a literal value) and performs the specified comparison (`EQ`, `GT`, `LT`, etc.). This is the leaf of our predicate tree—an indivisible unit of logic.

#### The Composite: `ComplexPredicate`

The true power of the pattern comes from the composite class. In BuzzDB, this is the `ComplexPredicate`. Like `SimplePredicate`, it also inherits from [`IPredicate` (lines 820-835)](#ch12-complexpredicate-820-856), so it too can be handled polymorphically. However, its internal structure and behavior are fundamentally different.

Instead of operands and a comparison operator, a `ComplexPredicate` holds two things:
1.  A `LogicOperator`, which is either `AND` or `OR`.
2.  A `std::vector<std::unique_ptr<IPredicate>> predicates`. This is the crucial part. A `ComplexPredicate` doesn't evaluate a condition directly; it holds a collection of *other* `IPredicate` objects and combines their results.

Because the vector holds `IPredicate` pointers, it can contain *any* kind of predicate—`SimplePredicate`s or even other `ComplexPredicate`s. This recursive composition is what allows us to build predicate trees of arbitrary depth and complexity.

The `check` method of `ComplexPredicate` implements the boolean logic. If its `logic_operator` is [`AND` (lines 837-843)](#ch12-complexpredicate-820-856), it iterates through its child predicates.

This implementation is not only correct but also efficient. It employs **short-circuit evaluation**. For an `AND` condition, as soon as any child predicate returns `false`, the overall result must be `false`, so the loop terminates immediately without checking the remaining predicates.

Similarly, for an `OR` condition, the loop terminates as soon as any child predicate returns [`true` (lines 844-850)](#ch12-complexpredicate-820-856).

This structure allows us to represent the SQL condition `WHERE key > 2 AND key < 7` as a tree.

```
        ComplexPredicate (AND)
              /       \
             /         \
  SimplePredicate     SimplePredicate
   (key > 2)           (key < 7)
```

The `SelectOperator` would be given a pointer to the root `ComplexPredicate`. When it calls `check()`, the `ComplexPredicate` in turn calls `check()` on its two `SimplePredicate` children, combining their boolean results to produce the final answer. The operator remains completely unaware of this internal delegation.

This design is also highly extensible. We could represent a more complex condition like `(credits_completed > 90 AND gpa > 3.7) OR major = 'Music'` with a slightly deeper tree:

```
              ComplexPredicate (OR)
                    /       \
                   /         \
    ComplexPredicate (AND)     SimplePredicate
          /     \             (major = 'Music')
         /       \
SimplePredicate   SimplePredicate
(credits > 90)      (gpa > 3.7)
```

The beauty of the Composite pattern is that no matter how deep or complex this tree gets, the `SelectOperator` interacts with it in exactly the same way: by calling the `check` method on the root node.

### A Smarter `SelectOperator`

The payoff for refactoring our predicates into an `IPredicate` hierarchy is a cleaner, more powerful, and more stable `SelectOperator`. The operator is the primary "client" of the predicate system, and its implementation is now dramatically simplified.

Let's look at the operator's constructor and its core `next` method in BuzzDB.

The constructor signature reveals the change immediately (see [`SelectOperator`, lines 859-867](#ch12-selectoperator-859-892)).

Instead of taking a concrete `Predicate` type, the constructor now accepts a `std::unique_ptr<IPredicate>`. This is the polymorphic entry point. The code that constructs the `SelectOperator` is responsible for building the predicate tree (simple or complex) and handing off ownership of the root node to the operator. From that point on, the `SelectOperator` only knows that it owns *some kind* of `IPredicate`.

This design elegance carries through to the [`next` (lines 875-891)](#ch12-selectoperator-859-892) method, which contains the main loop for filtering tuples.

The critical line is `if (predicate->check(output))`. This is where the magic happens. The `SelectOperator` doesn't have `if/else` blocks to handle different kinds of predicates. It doesn't have a loop to process a list of conditions. It makes a single, virtual function call. The C++ runtime directs this call to the appropriate `check` method based on the actual type of the object that `predicate` points to.

-   If `predicate` points to a `SimplePredicate`, `SimplePredicate::check` is invoked.
-   If `predicate` points to a `ComplexPredicate`, `ComplexPredicate::check` is invoked, which in turn will recursively call `check` on its children.

This design adheres to the **Open/Closed Principle**, which states that software entities should be open for extension but closed for modification. Our `SelectOperator` is now closed for modification; we don't need to change its code to support new predicate structures. At the same time, the system is open for extension; we can introduce new types of `IPredicate`s (for example, a `NotPredicate` or a `LikePredicate` for string matching) and, as long as they implement the `check` method, the existing `SelectOperator` will work with them seamlessly.

### Building a `WHERE` Clause in Code

We've seen the abstract structure and the benefits it provides to the `SelectOperator`. Now, let's trace how a query execution engine would actually construct and use this predicate tree. The `executeQuery` method in BuzzDB provides a clear, concrete example of building the predicate for `key > 2 AND key < 7`.

The process happens in three stages: creating the leaves, creating the composite root, and passing the completed tree to the operator.

**1. Create the Leaf Predicates**

First, we instantiate the individual conditions as `SimplePredicate` objects (see [`executeQuery` (lines 1028-1037)](#ch12-buzzdb-executequery-1024-1058)). Despite its name, `lessThanSix` compares against `7`.

Here, two `std::unique_ptr`s, `greaterThanTwo` and `lessThanSix`, are created. Each points to a `SimplePredicate` object representing one piece of the `WHERE` clause. These are the leaves of our tree.

**2. Create the Composite and Build the Tree**

Next, we create the composite node that will join the leaves together (see [`executeQuery`, lines 1041-1043](#ch12-buzzdb-executequery-1024-1058)).

A `ComplexPredicate` is instantiated and configured to use `AND` logic. Then, its `addPredicate` method is called to build the tree structure. The `std::move` call is significant here. It efficiently transfers ownership of the `SimplePredicate` objects from the local variables (`greaterThanTwo`, `lessThanSix`) into the `ComplexPredicate`'s internal vector. After these calls, the local unique pointers are null, and the `ComplexPredicate` is the sole owner of the leaf nodes. Our tree is now fully assembled in memory.

**3. Pass the Tree to the Operator**

Finally, the completed predicate tree is handed off to the [`SelectOperator` (line 1046)](#ch12-buzzdb-executequery-1024-1058) during its construction.

Again, `std::move` is used to transfer ownership of the entire tree (via the pointer to its root) to the `SelectOperator`. The `selectOperator` now holds the complete, ready-to-use filtering logic. When its `next()` method is called, it will start pulling tuples from the `scanOperator` and evaluate them against this composite predicate, just as we discussed.

This step-by-step construction process, moving from leaves to root, is typical of how a query planner or parser would translate a declarative SQL `WHERE` clause into an executable object hierarchy for the database engine to run.

---

#### Check Your Understanding

1.  **Implementing `NOT`:** The current `ComplexPredicate` supports `AND` and `OR`, which typically take two or more operands. The logical `NOT` operator is unary; it applies to a single predicate. How would you modify the `IPredicate` system to support a `NOT` operator? Would you add a `NOT` case to the `ComplexPredicate::LogicOperator` enum, or would you create a new `NotPredicate` class? Justify your design choice.

2.  **Evaluation Cost:** Consider the `check` method in `ComplexPredicate`. For a tuple that fails the condition `key > 2 AND key < 7` because its key is `1`, how many comparisons are performed inside the `check` methods? What if the key is `9`? What if the key is `5`? Explain how short-circuiting affects the performance.

---

By embracing polymorphism and the Composite pattern, we have transformed our predicate system from a rigid, single-purpose tool into a flexible and powerful framework. This new architecture can represent arbitrarily complex logical conditions without requiring any changes to the operators that use it. This is a foundational step toward building an engine capable of executing the rich variety of queries demanded by real-world applications.

## Selections and Access Paths: Beyond the Scan

In the previous section, we engineered a `Predicate` class that could evaluate a condition against a single, isolated tuple. This is a powerful building block, but it's only half the story. A predicate is like a single, perfect key. The much larger problem is finding the one lock it opens in a warehouse filled with millions of doors.

Imagine a university registrar searching for a single student, "Ada Lovelace," in a database of 50,000 students. They have the perfect tool for checking if a given student record is the one they want—our `Predicate` class. But how do they get the records to check in the first place? The most straightforward, almost brute-force, approach is to start at the beginning of the student file, read the first record, check it, then read the second, check it, and so on, until they either find Ada or have read all 50,000 records.

This linear, exhaustive search is simple to implement and guaranteed to work. It requires no special organization of the data; the student records can be in any order. In database terminology, this strategy of reading every single tuple in a relation is called a **file scan** or a **table scan**. It is the foundational method for accessing data, the baseline against which all more clever strategies are measured.

Source excerpts:

#### `ScanOperator` in `39-buzzdb.cpp:682-715` <a id="ch12-scanoperator-682-715"></a>

The ScanOperator, which serves as the leaf node of our query plans. It provides the stream of tuples that the SelectOperator will filter.

```cpp {683-686,693-694}
682	    void loadNextTuple() {
683	        while (currentPageIndex < bufferManager.getNumPages()) {
684	            // Load the current page if not already loaded or if moving to a new page
685	            if (!currentPage || currentSlotIndex >= MAX_SLOTS) {
686	                currentPage.reset(bufferManager.getPage(currentPageIndex).release());
687	                currentSlotIndex = 0; // Reset slot index when moving to a new page
688	            }
689	
690	            char* page_buffer = currentPage->page_data.get();
691	            Slot* slot_array = reinterpret_cast<Slot*>(page_buffer);
692	
693	            while (currentSlotIndex < MAX_SLOTS) {
694	                if (!slot_array[currentSlotIndex].empty) {
695	                    assert(slot_array[currentSlotIndex].offset != INVALID_VALUE);
696	                    const char* tuple_data = page_buffer + slot_array[currentSlotIndex].offset;
697	                    std::istringstream iss(std::string(tuple_data, slot_array[currentSlotIndex].length)); // Ensure correct string construction
698	                    currentTuple = Tuple::deserialize(iss);
699	                    currentSlotIndex++; // Move to the next slot for the next call
700	                    tuple_count++;
701	                    return; // Tuple loaded successfully
702	                }
703	                currentSlotIndex++;
704	            }
705	
706	            // Increment page index after exhausting current page
707	            currentPageIndex++;
708	            // Note: currentPage will be updated at the start of the loop when needed
709	        }
710	
711	        // No more tuples are available
712	        currentTuple.reset();
713	    }
714	
715	};
```

See [`SelectOperator` (lines 875-892)](#ch12-selectoperator-859-892).

Our BuzzDB query execution engine embodies this exact strategy. When a query asks for tuples that satisfy a certain condition, like `SELECT * FROM students WHERE name = 'Ada Lovelace'`, the `SelectOperator` is responsible for applying the filter. But the `SelectOperator` itself doesn't read from the disk. Instead, it pulls tuples, one by one, from an input operator. For a simple selection on a base table, that input is a `ScanOperator`. The `ScanOperator`'s job is to perform the file scan, providing a stream of every tuple in the table for the `SelectOperator` to inspect. This division of labor is a cornerstone of the Volcano-style iterator model we are building: the `SelectOperator` knows *what* to look for (the predicate), while the `ScanOperator` knows *how* to get the raw data.

### The Cost of Finding Data: File Scans vs. Index Scans

The `ScanOperator` in BuzzDB is the workhorse that reads raw data from the disk. Its [`loadNextTuple` (lines 682-712)](#ch12-scanoperator-682-715) method contains the core logic that defines it as a file scan.

The nested loop structure is the classic signature of a file scan. The outer loop iterates through every page in the file (`while (currentPageIndex < ...)`), and the inner loop iterates through every slot on the current page (`while (currentSlotIndex < ...)`). The operator makes no attempt to skip pages or slots; it dutifully visits every single one to find all stored tuples.

This operator is then plugged into our [`SelectOperator` (lines 875-891)](#ch12-selectoperator-859-892), which consumes the stream of tuples and applies the filter.

The `SelectOperator`'s `next()` method repeatedly calls `input->next()`, which in this case is `ScanOperator::next()`. For each tuple the `ScanOperator` provides, the `SelectOperator` applies its predicate. If the predicate returns `true`, the `SelectOperator` stops, holds onto the matching tuple, and returns `true` to its own caller. If the predicate is `false`, it loops, asking the `ScanOperator` for the next tuple in the file. This continues until a match is found or the `ScanOperator` runs out of tuples.

This combination of `SelectOperator` and `ScanOperator` is one way to find data that satisfies a predicate. In database systems, a strategy for retrieving data is called an **access path**. A file scan is the most basic access path.

But is it the best one? Let's return to our registrar searching for Ada Lovelace. Reading 50,000 records is slow and inefficient, especially if Ada's record happens to be the very last one. The registrar would much rather use an index, like the card catalog in a library or the index at the back of a textbook. If they had an alphabetical index of student names, they could jump directly to the "L" section, find "Lovelace, Ada," and get a pointer to her full record, perhaps page 5, record 3. This would involve reading only a few index entries and then one data record, a vast improvement over reading all 50,000.

This second strategy is also an access path, known as an **index scan**. An index is a separate data structure that maintains a sorted list of key values (like student names) and pointers to the full tuples that contain those values. When a query has a predicate on an indexed column (e.g., `WHERE name = 'Ada Lovelace'`), the database can use the index to find the matching tuples directly, without scanning the entire table.

The choice between a file scan and an index scan is a fundamental decision in query processing. A file scan is always possible, but an index scan can be orders of magnitude faster *if* an appropriate index exists and the query's filter is selective enough.

Currently, in BuzzDB v039, the choice is simple because there is no choice. Our system only has one access path for selections: the file scan, implemented by the `ScanOperator`. We have not yet built an `IndexScanOperator` or the underlying index structures (like B+ Trees, which we will cover in a later chapter). Therefore, every selection query, no matter how specific, will result in the engine reading every single tuple from the table. This is a key limitation of our current system and a major motivation for the query optimization components we will build later.

### Measuring a Filter's Power: Selectivity

The decision to use an index isn't always a clear win. Consider two different queries against our `students` table:

1.  `SELECT * FROM students WHERE student_id = 1138;`
2.  `SELECT * FROM students WHERE major = 'History';`

The first query uses a primary key and will, by definition, match exactly one student. The second query might match hundreds or even thousands of students at a large university. An index on `student_id` would be incredibly effective for the first query. The database could use the index to locate the single matching record almost instantly.

For the second query, an index on `major` is less obviously useful. If 10% of the 50,000 students are History majors, that's 5,000 students. Using the index would involve finding the first History major in the index and then reading 5,000 pointers, leading to 5,000 separate disk reads to fetch the full student records. These reads could be scattered all over the disk, making them very slow. In this scenario, it might actually be faster to just perform a file scan and read the entire table sequentially from disk, which is often more efficient than many small, random reads.

To make this decision, a query optimizer needs a way to quantify how "powerful" a filter is. The metric for this is **selectivity**. The selectivity of a predicate is the fraction of tuples in a relation that are expected to satisfy it.

> **Selectivity** = (Number of tuples satisfying predicate) / (Total number of tuples)

Selectivity is a value between 0 and 1.
-   A selectivity close to 0 means the predicate is very "selective" or "pointy"—it filters out almost everything and keeps very few tuples. The query `WHERE student_id = 1138` has a selectivity of 1/50,000 = 0.00002.
-   A selectivity close to 1 means the predicate is not very selective—it keeps almost all of the tuples. A query like `WHERE gpa > 0.0` would have a selectivity very close to 1.0.

Let's formalize the cost trade-off. A simplified cost model might count the number of pages read from disk. Let's assume our `students` table has *N* tuples and is stored on *P* pages.

-   **Cost of a File Scan:** The cost is straightforward. We must read every page.
    *Cost<sub>FileScan</sub>* = *P* pages

-   **Cost of an Index Scan:** This is more complex. It involves reading some number of index pages (*I*) to find the pointers, and then reading one data page for each matching tuple (*T<sub>match</sub>*). In the worst case, each matching tuple is on a different page.
    *Cost<sub>IndexScan</sub>* = *I* + *T<sub>match</sub>* pages

The number of matching tuples, *T<sub>match</sub>*, is directly related to selectivity (*sel*):
*T<sub>match</sub>* = *N* × *sel*

So, the index scan cost becomes:
*Cost<sub>IndexScan</sub>* ≈ *I* + (*N* × *sel*)

An optimizer would choose an index scan if *Cost<sub>IndexScan</sub>* < *Cost<sub>FileScan</sub>*.

Let's plug in some numbers for our `major = 'History'` query.
-   Total students, *N* = 50,000
-   Students per page = 50, so total data pages, *P* = 50,000 / 50 = 1,000
-   History majors = 5,000, so selectivity, *sel* = 5,000 / 50,000 = 0.1
-   Let's assume the index is small and takes *I* = 10 pages to traverse.

*Cost<sub>FileScan</sub>* = 1,000 page reads
*Cost<sub>IndexScan</sub>* ≈ 10 + (50,000 × 0.1) = 10 + 5,000 = 5,010 page reads

In this case, the file scan is about five times cheaper! The optimizer, if it had these statistics, would correctly choose the file scan.

Now consider the `student_id = 1138` query.
-   *N* = 50,000, *P* = 1,000, *I* = 10
-   Matching students = 1, so selectivity, *sel* = 1 / 50,000 = 0.00002

*Cost<sub>FileScan</sub>* = 1,000 page reads
*Cost<sub>IndexScan</sub>* ≈ 10 + (50,000 × 0.00002) = 10 + 1 = 11 page reads

Here, the index scan is dramatically better.

This concept of selectivity is the cornerstone of cost-based query optimization. Real optimizers don't know the exact number of matching tuples beforehand. Instead, they use statistics stored in the database catalog—histograms, most common values, number of distinct values—to *estimate* the selectivity of predicates. These estimates drive the choice of access paths and the overall shape of the query plan.

For BuzzDB, while we don't yet have a cost-based optimizer or even indexes, understanding selectivity is crucial. It explains *why* we would want to build alternative access paths in the first place. It's the economic principle that justifies the engineering complexity of indexes and optimizers.

> #### Check Your Understanding
>
> 1.  A `products` table contains 10 million rows and is stored on 100,000 disk pages. An index on `category` exists. You want to run the query `SELECT * FROM products WHERE category = 'Electronics'`. The database statistics indicate that 2 million products are in the 'Electronics' category. Would a file scan or an index scan likely be cheaper? Explain your reasoning using the simplified cost model.
> 2.  How might a database estimate the selectivity for a predicate like `price > 500` without knowing the exact data distribution?

### The Golden Rule: Predicate Pushdown

So far, we've focused on how to execute a single selection on a single table. But real queries are rarely so simple. They often involve combining data from multiple tables, filtering, grouping, and sorting. The order in which these operations are performed can have a colossal impact on performance. This brings us to one of the most important and universally applied heuristics in query optimization: **predicate pushdown**.

The rule is simple: perform selections as early as possible.

Imagine a query to find the names of all Computer Science students enrolled in "Advanced Databases". This requires information from two tables: `students` and `enrollments`. A database would process this using a **join** operation, which combines rows from two tables based on a matching condition (e.g., where `students.id` equals `enrollments.student_id`).

A naive way to execute this query would be:
1.  Join the *entire* `students` table with the *entire* `enrollments` table. This could create a massive intermediate table of every student paired with every course they've ever taken.
2.  From this huge result, select the rows where `students.major = 'CS'`.
3.  From that smaller result, select the rows where `enrollments.course_name = 'Advanced Databases'`.

This is incredibly wasteful. If there are 50,000 students and 500,000 enrollment records, the intermediate join result could have half a million rows, most of which will be thrown away by the filters.

Predicate pushdown flips this logic on its head. An optimizer would rewrite the plan to apply the filters *before* the expensive join:
1.  Scan the `students` table and select only the rows where `major = 'CS'`. Let's say this yields 1,000 students.
2.  Scan the `enrollments` table and select only the rows where `course_name = 'Advanced Databases'`. Let's say this yields 50 enrollments.
3.  Join the 1,000 CS students with the 50 "Advanced Databases" enrollments. The join now operates on vastly smaller inputs, making it dramatically faster.

We can visualize this transformation using query plan trees, where data flows from the leaves (tables) up to the root (final result).

```
      Initial, Naive Plan                  Optimized Plan
      ====================                  ==============

           SELECT (course)                      JOIN
                |                             /      \
           SELECT (major)                SELECT      SELECT
                |                         (major)     (course)
               JOIN                         |           |
             /      \                     students   enrollments
        students   enrollments
```

In the language of relational algebra, we are "pushing" the selection operator (`σ`) down the tree, past the join operator (`⨝`).

Initial Plan: `σ_course(σ_major(students ⨝ enrollments))`
Optimized Plan: `(σ_major(students)) ⨝ (σ_course(enrollments))`

The join now sees 1,000 CS students on one side and 50 enrollments on the other. We could move each test because the major is in the student row and the course is in the enrollment row. Neither test needs a joined pair.

The registrar can have the first name on the list as soon as we find a match. The count at the bottom of the list will have to wait.

## Key Terms

### Deciding whether a tuple passes

**Predicate.** A condition tested against a row. A [simple predicate](#ch12-simplepredicate-732-778) can compare a field with a literal; a [compound predicate](#ch12-complexpredicate-820-856) combines the outcomes of other tests.

**Selection.** Keeping the tuples for which a predicate succeeds. The [selection operator](#ch12-selectoperator-859-892) can consume several child rows to satisfy one request from its parent.

**Projection.** Choosing the output fields. A field omitted from the final result may still be needed to evaluate a predicate.

### Deciding when to test

**Short-circuit evaluation.** Stopping a conjunction at the first false result or a disjunction at the first true one. The skipped tests do no work.

**Selectivity.** The fraction of input rows that qualify. A predicate with selectivity 0.01 passes one row in a hundred on average.

**Predicate pushdown.** Moving a test closer to the data source when the move preserves the result. It can save downstream work even if the scan still visits every page.

## Exercises

### The first qualifying parcel

A child supplies weights `4, 9, 3, 12, 8`, then reports exhaustion. A selection keeps weights strictly above 8. Each successful child call supplies exactly one weight; opening the child consumes none.

1. For each parent request through the first failure, list all child calls, including the unsuccessful one.
2. A replacement implementation returns false on the first nonmatch. Which part of the parent's contract has it broken?

### The price of a signature

An AND predicate tests 1,000 parcels. A route check costs 1 unit and passes 300. A signature check costs 9 units and passes 100. Both are deterministic and have no side effects. Evaluate left to right with [short-circuiting](#ch12-complexpredicate-820-856).

1. Calculate the total work for both orders. Do you need to know how many parcels pass both tests?
2. For an OR instead, recompute the costs. Explain why using the more selective predicate first is an unreliable rule.

### The missing column

A report displays only a parcel ID. It accepts a row when either its route is local and its weight is below 5, or its priority is urgent. There are no nulls.

1. Draw a predicate tree. Give a row that distinguishes it from requiring every accepted parcel to be local.
2. Which fields must the scan supply? Place the earliest safe projection to ID alone, assuming the scan itself evaluates no tests.

## Recommended Papers

### When a filter should wait

[Predicate Migration: Optimizing Queries with Expensive Predicates](https://doi.org/10.1145/170035.170078)

Joseph M. Hellerstein and Michael Stonebraker. *SIGMOD*, 1993.

A cheap join discards most parcels. Where might the signature check belong, and why might pushing it all the way down waste work?

### Charging for the predicate itself

[Optimization of Queries with User-Defined Predicates](https://www.vldb.org/conf/1996/P087.PDF)

Surajit Chaudhuri and Kyuseok Shim. *VLDB*, 1996.

What measurements would you want for a user-defined test before choosing its position in a plan? Relate each measurement to the parcel example.
