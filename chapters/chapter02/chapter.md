# Chapter 2: Data Models and Physical Representation

A row has several useful representations. The application sees named fields, C++ works with objects, and the file holds a sequence of bytes.

## Starting Simple: The Limits of a Hardcoded Schema

A third column has turned up in the sales file. The store has opened a second branch, and each sale now carries a branch number. The daily report still adds up sales by product, regardless of which branch sold them.

Our old reader takes two integers at a time. On a line like `1 100 7`, it reads product 1 and an amount of 100, leaving the 7 to become the next product number. The report will happily print totals for products we may never have sold.

The original `Tuple` fixes the number and types of its fields when we compile the program. The version below lets us choose them when we build a row.

See [`Tuple` (Chapter 1, lines 12-16)](../chapter01/chapter.md#ch1-tuple-12-16).

#### `Tuple` in `07-buzzdb.cpp:78-94` <a id="ch2-tuple-78-94"></a>

The redesigned Tuple class in v007, which now holds a vector of Fields. This demonstrates the composition of a logical row from individual, typed values, moving away from the fixed struct.

```cpp {79,83-85}
78	class Tuple {
79	    std::vector<std::unique_ptr<Field>> fields;
80	
81	public:
82	
83	    void addField(std::unique_ptr<Field> field) {
84	        fields.push_back(std::move(field));
85	    }
86	
87	    void print() const {
88	        for (const auto& field : fields) {
89	            field->print();
90	            std::cout << " ";
91	        }
92	        std::cout << "\n";
93	    }
94	};
```

### A Row of Data as a Simple Struct

In its earliest form, BuzzDB represents a tuple with a plain C++ class that acts as a simple data aggregate. It contains exactly two fields, both of which are integers (see [`Tuple`, Chapter 1, lines 12-15](../chapter01/chapter.md#ch1-tuple-12-16)).

This design is a direct translation of our key-value requirement into C++. A `Tuple` object is, in essence, a container for two 4-byte integers (assuming a typical 32-bit `int`). The memory layout is contiguous and predictable. When you create a `Tuple` object, the system allocates 8 bytes of memory to hold its two members, one right after the other.

| Offset | Size (bytes) | Member | C++ Type |
| :----- | :----------- | :----- | :------- |
| +0     | 4            | `key`  | `int`    |
| +4     | 4            | `value`| `int`    |

This fixed layout is a performance advantage. Accessing `my_tuple.key` compiles down to a simple memory offset calculation from the base address of the `my_tuple` object. There is no overhead, no indirection, and no complex logic. The compiler enforces the types, so you can't accidentally assign a string to `key`. The names of the "columns"—`key` and `value`—are baked directly into the source code. In database terms, the **schema** is hardcoded.

For a dedicated key-value store that will *only* ever handle integer pairs, this design is not just adequate; it's optimal. It minimizes memory usage and maximizes access speed. But a general-purpose database system cannot make such a restrictive assumption. Users expect to be able to define their own tables with different numbers of columns, different column names, and a variety of data types. This is where the simplicity of the initial `Tuple` struct becomes a critical bottleneck.

### Why This Doesn't Scale

The hardcoded schema breaks down as soon as we introduce new requirements. Let's say we want to use our database for a different application: storing user profiles. A typical user profile table might need to store a unique user ID (an integer), a username (a string), and the date the account was created (a timestamp). Or consider an e-commerce application that needs a products table with a product ID (integer), a name (string), a price (floating-point number), and a stock count (integer).

With the v003 `Tuple` struct, neither of these schemas is possible.
-   **Type Mismatch:** The struct only has members of type `int`. There is no place to store a `std::string` for a username or a `double` for a price.
-   **Column Mismatch:** The struct has exactly two members, `key` and `value`. There is no way to represent a table with three, four, or ten columns.
-   **Inflexibility:** To support a new table structure, a developer would have to modify the C++ source code of the `Tuple` class itself, changing member names and types, and then recompile the entire database system.

This final point is the most damning. A database system where the user must ask a programmer to rewrite and recompile the core engine just to create a new table is not a database system at all; it's a custom-built application. The fundamental purpose of a DBMS is to separate the definition of the data (the schema) from the engine that manages it. A user should be able to issue a command like `CREATE TABLE` at runtime, defining a new schema that the database adapts to immediately, without any code changes.

The v003 design violates this core principle. The logical schema is fused with the physical implementation.

| Desired User Schema | BuzzDB v003 Reality |
| :--- | :--- |
| `user_id` (Integer) | `key` (Integer) |
| `username` (String) | `value` (Integer) |
| `signup_date` (Date) | *(Not possible)* |

To escape this limitation, the very concept of a tuple within the database must change. It can no longer be a static C++ struct with a fixed set of members. It must become a more dynamic object that can hold a variable number of values of different, arbitrary types.

### From Fixed Struct to Flexible Object

The evolution from BuzzDB v003 to v007 shows exactly this transition. The simple, fixed `Tuple` struct is replaced by a more sophisticated class that treats a tuple as a container of individual field values. This change is the cornerstone of building a system that can handle user-defined schemas.

Let's compare the two implementations directly.

**BuzzDB v003: The Hardcoded Struct** ([Chapter 1, lines 12-15](../chapter01/chapter.md#ch1-tuple-12-16)).

**BuzzDB v007: The Dynamic Object** ([lines 78-87](#ch2-tuple-78-94)).

The difference is profound. The new `Tuple` class no longer has named members like `key` and `value`. Instead, it has a single private member: `fields`, which is a `std::vector` of smart pointers to `Field` objects. Let's break down what this new structure enables:

1.  **Variable Number of Columns:** Because the fields are stored in a `std::vector`, a tuple can now contain any number of columns. A tuple for a two-column table will have a vector with two elements; a tuple for a ten-column table will have a vector with ten elements. The number of columns is no longer fixed at compile time.

2.  **Variable Data Types:** The vector holds `std::unique_ptr<Field>`. This use of a base class pointer, `Field`, is a classic object-oriented pattern for polymorphism. It implies that there can be different *kinds* of `Field` objects that all share a common interface. For example, we can have an `IntegerField`, a `StringField`, and a `FloatField`, all of which inherit from `Field`. A single `Tuple`'s `fields` vector can now hold a pointer to an `IntegerField` in the first position and a `StringField` in the second, allowing for mixed-type rows.

This new design successfully decouples the tuple's structure from the C++ source code. The schema is no longer defined by the member variables of the `Tuple` class. Instead, it is defined by the sequence of `Field` objects that are added to a `Tuple` instance at runtime.

Of course, this flexibility comes with trade-offs. The new design introduces levels of indirection that were not present in the simple struct.

-   **Memory Overhead:** The v003 `Tuple` was a compact 8 bytes. The v007 `Tuple` contains a `std::vector`, which has its own internal pointers and size/capacity counters (often 24 bytes). Furthermore, each `Field` object is now allocated individually on the heap, and each `unique_ptr` in the vector stores a pointer to that allocation. This means a tuple's data is no longer in one contiguous block of memory, a property known as **data locality**. Poor data locality can lead to more cache misses and slower performance.

-   **Access Overhead:** To access the first field in the old struct, the CPU simply calculated an offset from the object's starting address (`my_tuple.key`). To access the first field in the new class, the program must first access the `vector`, then perform a bounds check, then get the `unique_ptr` at index 0, and finally dereference that pointer to reach the actual `Field` object and its data. This is significantly more work.

Despite these costs, the change is non-negotiable for a general-purpose DBMS. The performance penalty of this flexible, pointer-based representation is the price we must pay to support arbitrary, user-defined schemas. The rest of this chapter will build upon this foundation, exploring how we define the `Field` hierarchy to represent different SQL types and how we manage schema information for an entire table.

---

#### Check Your Understanding

1.  Imagine you were tasked with creating a hardcoded C++ struct to represent a row in a `products` table with three columns: `product_id` (integer), `price` (double-precision float), and `in_stock` (boolean). Write the C++ `struct` definition. Why would this struct be insufficient for storing data for a `users` table?

2.  The v007 `Tuple` design introduces runtime flexibility at the cost of performance. Describe two specific sources of performance overhead in the v007 design compared to the v003 design.

## A Flexible Data Model: Fields and Tuples

Imagine a simple university database. Initially, we might only need to store a student's ID and their name. A C++ `struct` with an `int` and a `std::string` would be perfect. But what happens next semester when the registrar decides they also need to store each student's GPA? And the semester after that, their major? And then their enrollment status? With a hardcoded `struct`, each of these changes requires a programmer to modify the source code, recompile the entire database system, and potentially run a complex migration script to update all existing data. This is slow, error-prone, and completely impractical for a general-purpose database.

A real database system cannot know in advance what data its users will want to store. The data model—the system's way of representing information—must be flexible. It needs to handle tables with few or many columns, and columns containing integers, floating-point numbers, strings of varying lengths, dates, and more. The schema, which defines the structure of a table, should be something the database *manages*, not something it *is*.

To achieve this flexibility, we must move away from compile-time structures and toward a runtime representation of data. Instead of a C++ `struct` defining a row, we need a more general-purpose container. And instead of native C++ types like `int` and `float` being the fundamental units, we need an abstraction that can represent *any* single value, carrying its type information along with it. This is the core challenge: how do you represent a piece of data when you don't know its type until the program is already running?

Source excerpts:

#### `Field` in `07-buzzdb.cpp:16-40` <a id="ch2-field-16-40"></a>

The introduction of the Field class in v007. It acts as a variant type, capable of storing integers, floats, or strings, and tracks its own type and data length. This is the core abstraction for flexible, self-describing data values.

```cpp {18-21,36-40}
16	class Field {
17	public:
18	    FieldType type;
19	
20	    std::unique_ptr<char[]> data;
21	    size_t data_length;
22	
23	public:
24	    Field(int i) : type(INT) { 
25	        data_length = sizeof(int);
26	        data = std::make_unique<char[]>(data_length);
27	        std::memcpy(data.get(), &i, data_length);
28	    }
29	
30	    Field(float f) : type(FLOAT) { 
31	        data_length = sizeof(float);
32	        data = std::make_unique<char[]>(data_length);
33	        std::memcpy(data.get(), &f, data_length);
34	    }
35	
36	    Field(const std::string& s) : type(STRING) {
37	        data_length = s.size() + 1;  // include null-terminator
38	        data = std::make_unique<char[]>(data_length);
39	        std::memcpy(data.get(), s.c_str(), data_length);
40	    }
```

See [`Tuple` (lines 78-85)](#ch2-tuple-78-94).

#### `BuzzDB::insert` in `07-buzzdb.cpp:108-126` <a id="ch2-buzzdb-insert-108-126"></a>

The insert method in v007, which constructs a multi-typed Tuple by creating and adding individual Field objects. This shows the practical application of the new data model.

```cpp {117-120}
108	    void insert(int key, int value) {
109	        auto newTuple = std::make_unique<Tuple>();
110	
111	        auto key_field = std::make_unique<Field>(key);
112	        auto value_field = std::make_unique<Field>(value);
113	        float float_val = 132.04;
114	        auto float_field = std::make_unique<Field>(float_val);
115	        auto string_field = std::make_unique<Field>("buzzdb");
116	
117	        newTuple->addField(std::move(key_field));
118	        newTuple->addField(std::move(value_field));
119	        newTuple->addField(std::move(float_field));
120	        newTuple->addField(std::move(string_field));
121	
122	        //newTuple->print();
123	
124	        table.push_back(std::move(newTuple));
125	        index[key].push_back(value);
126	    }
```

BuzzDB's solution is to break down the problem into two parts. First, it creates a universal container for a single data value, called a `Field`. A `Field` object can hold an integer, a string, or any other supported type. Crucially, it also keeps track of what type it's holding. Second, it defines a `Tuple` as a simple collection of these `Field` objects. By composing `Tuple`s out of `Field`s, BuzzDB can construct rows of any shape and size at runtime, finally breaking free from the rigid constraints of a hardcoded schema.

### The `Field`: A Self-Describing Value

At the heart of BuzzDB's flexible data model is the `Field` class. It is the atomic unit of data, the smallest piece of information the database can handle. Think of it as a smart container. Unlike a raw `int` or `std::string`, which only holds a value, a `Field` holds both a value and a description of that value. It is self-contained and self-describing. This design is the foundation for building a system that can manage data without having its schema baked into the source code.

Let's examine the structure of the [`Field` (lines 16-21)](#ch2-field-16-40) class to see how it achieves this.

The class has three member variables, and each plays a critical role:

1.  `FieldType type`: This is the "what." It's an enumeration that acts as a tag, identifying the type of data stored in the `Field`. The `FieldType` enum might define values like `INT`, `FLOAT`, and `STRING`. When the database engine needs to operate on a `Field`—for example, to compare it with another `Field` or print it to the screen—it first checks the `type` member to know how to interpret the raw data. Without this tag, the bytes stored in the `Field` would be meaningless.

2.  `std::unique_ptr<char[]> data`: This is the "where." It points to a block of memory on the heap that holds the actual value as a sequence of raw bytes. Using `char[]` is a deliberate choice. A `char` in C++ is a single byte, so a `char` array is simply a generic byte buffer. This allows the `Field` to store the binary representation of *any* data type, whether it's a 4-byte integer, an 8-byte double, or a 50-byte string. The `std::unique_ptr` is a modern C++ smart pointer that manages this memory automatically. When a `Field` object is created, it allocates this buffer; when the `Field` object is destroyed, the `unique_ptr` ensures the memory is automatically deallocated, preventing memory leaks.

3.  `size_t data_length`: This is the "how much." It stores the size of the `data` buffer in bytes. This is essential for two reasons. First, it's needed to allocate the correct amount of memory for the `data` buffer. Second, and more importantly, it's necessary for handling variable-length data types like strings. An integer always occupies a fixed number of bytes (usually 4), but a string can be any length. The `data_length` member tells the system exactly how many bytes to read from the `data` buffer to reconstruct the original value.

Together, these three members create a complete, self-contained description of a single piece of data. A `Field` object doesn't just store the bytes `0x41`, `0x42`, `0x43`, `0x00`. It stores those bytes along with the information that they represent a `STRING` and have a length of 4. This combination of value, type, and length is what makes the `Field` a powerful building block for a dynamic data model.

### Representing Different Data Types

A self-describing value is only useful if it can actually represent the different kinds of data a user might want to store. The `Field` class accomplishes this through a set of specialized constructors, each one tailored to handle a specific C++ type and convert it into the generic `(type, length, data)` format.

Let's look at how a [`Field` (lines 24-27)](#ch2-field-16-40) is constructed for a fixed-length type like an integer.

When a programmer writes `Field(42)`, this constructor is called. The process is straightforward:
1.  `type(INT)`: The `type` member is immediately set to `INT`. The `Field` is now tagged as an integer container.
2.  `data_length = sizeof(int)`: The length is set to the size of an `int` on the current system, which is typically 4 bytes. This is a compile-time constant, reflecting the fixed-size nature of integers.
3.  `data = std::make_unique<char[]>(data_length)`: A new byte buffer of size 4 is allocated on the heap, and the `data` smart pointer is set to manage it.
4.  `std::memcpy(data.get(), &i, data_length)`: This is the key step. `memcpy` is a low-level C function that copies a block of memory byte by byte. Here, it copies the 4 bytes that represent the integer `i` from its location on the stack into the newly allocated `data` buffer on the heap.

The constructor for `float` is nearly identical, simply using `FLOAT` as the type and `sizeof(float)` as the length. For fixed-size types, the pattern is the same: tag the type, determine the fixed size, allocate a buffer of that size, and copy the raw bytes of the value into it.

Representing a variable-length string is more interesting (see [`Field`, lines 36-39](#ch2-field-16-40)).

When `Field("buzzdb")` is called, a similar process unfolds, but with a crucial difference in how the length is determined.
1.  `type(STRING)`: The `type` is tagged as `STRING`.
2.  `data_length = s.size() + 1`: Unlike an `int`, the size of a string is not known at compile time. The constructor calculates it at runtime based on the input string `s`. BuzzDB adopts the C-style convention of storing strings with a null terminator (`\0`) at the end, so it allocates space for the string's characters plus one extra byte for this terminator. For "buzzdb", which has 6 characters, `data_length` will be 7.
3.  `data = std::make_unique<char[]>(data_length)`: A 7-byte buffer is allocated.
4.  `std::memcpy(data.get(), s.c_str(), data_length)`: The `c_str()` method of `std::string` returns a pointer to a null-terminated character array. `memcpy` copies these 7 bytes (b, u, z, z, d, b, \0) into the `data` buffer.

The following table summarizes the in-memory representation of a `Field` containing the integer `101` versus one containing the string `"hi"`.

| Member        | `INT` Field (value: 101)                               | `STRING` Field (value: "hi")                               |
|---------------|--------------------------------------------------------|------------------------------------------------------------|
| `type`        | `INT`                                                  | `STRING`                                                   |
| `data_length` | `4`                                                    | `3`                                                        |
| `data` points to | `[0x65, 0x00, 0x00, 0x00]` (on a little-endian system) | `[0x68, 0x69, 0x00]` (ASCII for 'h', 'i', null)             |

#### Getting Data Back Out

Storing data is only half the battle; we also need to retrieve it in its original form. The `Field` class provides a set of "accessor" methods like `asInt()`, `asFloat()`, and `asString()` for this purpose.

```cpp
int asInt() const { 
    return *reinterpret_cast<int*>(data.get());
}

std::string asString() const { 
    return std::string(data.get());
}
```

The `asInt()` method performs the inverse operation of the constructor. `data.get()` returns a raw `char*` pointer to the start of the byte buffer. `reinterpret_cast<int*>` tells the C++ compiler: "I know this looks like a pointer to a character, but I want you to treat it as a pointer to an integer." This is a powerful but potentially unsafe operation. It only works correctly if the bytes in the buffer actually represent a valid integer. The dereference operator (`*`) then reads the 4 bytes at that memory location and interprets them as an `int`.

The `asString()` method is simpler because the `std::string` class has a constructor that accepts a `char*` and reads characters until it finds a null terminator. Since our `STRING` `Field` constructor was careful to store that null terminator, this conversion works perfectly.

The safety of these operations hinges on the caller knowing the correct type of the `Field`. Calling `asInt()` on a `Field` that stores a string would lead to undefined behavior, likely crashing the program. This is why the `type` member is so important. The correct way to use a `Field` is to first check its type and then call the corresponding accessor, as seen in the `print()` method:

```cpp
void print() const {
    switch(getType()) {
        case INT:    std::cout << asInt();    break;
        case FLOAT:  std::cout << asFloat();  break;
        case STRING: std::cout << asString(); break;
    }
}
```
This `switch` statement is a pattern that will appear throughout the database engine. Whenever code needs to operate on a `Field`, it must first inspect the `type` tag and then dispatch to the appropriate logic for handling that type.

### Composing Tuples from Fields

With the `Field` class, we have a robust way to represent any single, typed value. The next logical step is to group these individual values into a record, or what the relational model calls a **tuple**. In our previous hardcoded version, a C++ `struct` served this purpose. In our new flexible model, we need a container that can hold a variable number of `Field` objects.

BuzzDB's v007 [`Tuple` (lines 78-84)](#ch2-tuple-78-94) class is a masterclass in simplicity, achieving this goal with just a few lines of code.

The entire state of a `Tuple` is stored in a single member variable: `fields`, which is a `std::vector` of `std::unique_ptr<Field>`. Let's break down this choice.

-   `std::vector`: A vector is a dynamic array from the C++ Standard Library. It can grow and shrink at runtime, making it the perfect container for a tuple that might have three columns today and five tomorrow. It directly implements the logical idea that a tuple is an *ordered sequence* of attribute values. The first `Field` pushed into the vector corresponds to the first column of the table, the second `Field` to the second column, and so on.

-   `std::unique_ptr<Field>`: This indicates that the vector doesn't store the `Field` objects themselves, but rather *pointers* to `Field` objects that have been allocated on the heap. This is a common and efficient design pattern. Storing large objects directly in a vector can lead to expensive copying when the vector needs to resize. Storing pointers is cheap, as only the pointer (typically 8 bytes) is copied. The `unique_ptr` part is crucial for memory management. It establishes a clear ownership model: the `Tuple` *owns* the `Field`s it contains. When a `Tuple` object is destroyed, its destructor will automatically trigger the destructors of all the `unique_ptr`s in its vector. Each `unique_ptr`, in turn, will deallocate the memory for the `Field` object it points to. This elegant mechanism completely prevents memory leaks without requiring any manual `delete` calls.

The `addField` method shows this ownership model in action. Its parameter is `std::unique_ptr<Field> field`, meaning it accepts an owning pointer to a `Field`. The line `fields.push_back(std::move(field))` then *moves* this ownership from the `field` parameter into the `fields` vector. After this call, the original `field` pointer that was passed in becomes null; the `Tuple` is now the sole owner of that `Field` object. This use of C++ move semantics is highly efficient, as it avoids any memory allocation or copying, simply transferring the responsibility for an existing memory block.

This design is profoundly flexible. A `Tuple` object has no built-in knowledge of any particular schema. It is simply a generic container for `Field`s. It can represent a row from a `students` table with an integer, a string, and a float, or a row from a `products` table with five strings and two integers. The structure of the data is not defined by the `Tuple` class itself, but by the sequence of `Field`s that are added to it at runtime.

### Building a Tuple in Practice

The `Field` and `Tuple` classes provide the necessary building blocks, but it's instructive to see how they are used together to perform a fundamental database operation: inserting a new row. The `BuzzDB::insert` method from v007 provides a perfect, self-contained example of how a tuple is constructed and added to a table at runtime.

Let's trace the execution when a user wants to insert a new record. For this example, the [`insert` (lines 108-124)](#ch2-buzzdb-insert-108-126) method is hardcoded to create a specific four-column tuple, but the principle applies to any tuple structure.

The process unfolds in three distinct phases:

**Phase 1: Create an Empty Tuple** ([line 109](#ch2-buzzdb-insert-108-126)).

The first step is to create a new, empty `Tuple` object on the heap. `std::make_unique` allocates memory for the `Tuple` and constructs it, returning a `std::unique_ptr` that manages its lifetime. At this point, `newTuple` points to a valid `Tuple` object, but its internal `fields` vector is empty.

**Phase 2: Create Individual Fields**

```cpp
auto key_field = std::make_unique<Field>(key);
auto value_field = std::make_unique<Field>(value);
auto float_field = std::make_unique<Field>(132.04f);
auto string_field = std::make_unique<Field>("buzzdb");
```

Next, the code constructs the individual values that will make up the tuple. Four separate `Field` objects are created on the heap, again using `std::make_unique`. Each call invokes a different `Field` constructor:
-   `key_field` becomes a `Field` of type `INT`.
-   `value_field` also becomes a `Field` of type `INT`.
-   `float_field` becomes a `Field` of type `FLOAT`.
-   `string_field` becomes a `Field` of type `STRING`.

At the end of this phase, we have five distinct objects on the heap: one empty `Tuple` and four fully-formed, self-describing `Field`s. We also have five smart pointers (`newTuple`, `key_field`, etc.) that each own one of these objects.

**Phase 3: Compose the Tuple** ([lines 117-120](#ch2-buzzdb-insert-108-126)).

This is where the composition happens. The code calls `addField` four times, once for each `Field` created in the previous step. As we saw earlier, the `std::move` operation transfers ownership of each `Field` object from its local smart pointer (`key_field`, etc.) to the `Tuple`'s internal `fields` vector.

Let's trace the first call, `newTuple->addField(std::move(key_field))`:
1.  `std::move(key_field)` casts the `key_field` smart pointer into a form that can be "moved from."
2.  The `addField` method's `push_back` call takes ownership of the `Field` object that `key_field` was pointing to.
3.  The `Tuple`'s `fields` vector now contains one element: a `unique_ptr` pointing to the integer `Field`.
4.  The `key_field` smart pointer in the `insert` method is now null; it has given up ownership.

After all four calls, the `newTuple` object is fully populated. It now owns four `Field` objects, arranged in a specific order within its vector, representing a complete row: `(INT, INT, FLOAT, STRING)`.

Finally, the line `table.push_back(std::move(newTuple))` performs one last ownership transfer, moving the entire completed `Tuple` into the database's main `table` storage (which is likely a `std::vector<std::unique_ptr<Tuple>>`).

This step-by-step process demonstrates the power of the new model. The `insert` method dynamically assembles a record from heterogeneous data types without relying on any fixed `struct`. The same `Tuple` class could just as easily be used to construct a two-field tuple or a ten-field tuple. The logic of the data model is no longer tied to the physical layout of a C++ class, paving the way for a truly general-purpose database engine.

#### Check Your Understanding

1.  **Extending the Model:** Suppose you wanted to add support for a `BOOLEAN` data type to BuzzDB. What specific changes would you need to make to the `Field` class? List the methods you would add or modify.
2.  **Memory Layout:** Why is the `data_length` member essential for the `STRING` type but merely a convenience for the `INT` type? Could the system function for integers without it?
3.  **Ownership:** In the `BuzzDB::insert` method, after the line `newTuple->addField(std::move(key_field));` is executed, what is the state of the `key_field` variable? Is it safe to use it, for example, by calling `key_field->print()`? Why or why not?
4.  **Design Trade-offs:** Storing `Field`s via `std::unique_ptr` (on the heap) is flexible but introduces some overhead (memory for the pointer, potential for slower access due to cache misses). What might be an alternative design for storing `Field`s within a `Tuple` that could be more memory-efficient, especially for small, fixed-size types? What would be the disadvantages of that alternative?

With this flexible in-memory representation, BuzzDB can now model complex schemas. However, all this data currently exists only in RAM. If the program terminates, everything is lost. The next critical challenge is to devise a way to store these variable-length tuples persistently on disk, which requires a system for organizing bytes on a storage page.

## Physical Representation: Organizing Tuples into Pages

In the last section, we established a flexible, in-memory data model for our database. We can create `Tuple` objects, each containing a collection of `Field` objects, to represent any record we might need—a student, a course, or a department. This is a crucial first step, but it only addresses half of the problem. A database that forgets everything when the power goes out isn't very useful. The primary purpose of a database management system is to provide *persistent* storage, meaning the data must survive program restarts and system reboots.

This brings us to a fundamental challenge: how do we move our neat, in-memory `Tuple` objects onto a physical storage device like a solid-state drive (SSD) or a hard-disk drive (HDD)? The most naive approach would be to write each tuple to a file, one after another, as soon as it's created. If we create a tuple for a student named 'Alice', we could open a file, write her data, and close it. Then, when 'Bob' enrolls, we could append his data to the same file.

While simple, this approach would be catastrophically slow. Modern storage devices are marvels of engineering, but they have a physical nature that imposes significant performance penalties. The most expensive operation, by far, is not transferring data but *initiating* the transfer. For an HDD, this involves physically moving a read/write head to the correct track on a spinning platter—an operation called a "seek" that can take several milliseconds. For an SSD, there's no physical movement, but there is still latency associated with locating and preparing a block of flash memory for a read or write. A millisecond may not sound like much, but a modern CPU can execute millions of instructions in that time. Performing a separate disk operation for every single tuple would mean our database would spend almost all its time waiting for the disk, able to process only a few hundred records per second.

Source excerpts:

#### `Page` in `10-buzzdb.cpp:147-171` <a id="ch2-page-147-171"></a>

An excerpt from the Page class from v010. It introduces the concept of a fixed-size (PAGE_SIZE) container for tuples, representing the fundamental unit of storage and I/O.

```cpp {150-151,162,168-169}
147	// Page class
148	class Page {
149	public:
150	    size_t used_size = 0;
151	    std::vector<std::unique_ptr<Tuple>> tuples;
152	
153	    // Add a tuple, returns true if it fits, false otherwise.
154	    bool addTuple(std::unique_ptr<Tuple> tuple) {
155	        // Calculate the size of tuple
156	        size_t tuple_size = 0;
157	        for (const auto& field : tuple->fields) {
158	            tuple_size += field->data_length;
159	        }
160	
161	        // If there is still not enough space, reject the operation
162	        if (used_size + tuple_size > PAGE_SIZE) {
163	            std::cout << "Page is full. Cannot add more tuples. ";
164	            std::cout << "Page contains: " << tuples.size() << " tuples. \n";
165	            return false;
166	        }
167	
168	        tuples.push_back(std::move(tuple));
169	        used_size += tuple_size;
170	        return true;
171	    }
```

This is the central tension of database storage management: the vast difference in speed between the CPU and main memory (which operate in nanoseconds) and persistent storage (which operates in microseconds or milliseconds). To build a high-performance database, we must design a system that minimizes the number of interactions with the disk.

### The Problem: Why Databases Think in Blocks

Fortunately, we are not the first to encounter this problem. Both the storage hardware itself and the operating system that manages it have long been designed to mitigate the high latency of I/O operations. They do this by reading and writing data in fixed-size chunks, or **blocks**.

When your program asks the operating system to read a single byte from a file, the OS doesn't just fetch that one byte. It will likely read a much larger, contiguous block of data—typically 4 kilobytes (KB) or more—from the disk into a memory buffer. It then returns your requested byte from that in-memory buffer. If you then ask for the *next* byte in the file, the OS can serve it directly from memory, avoiding another costly disk access. This strategy, known as buffering, amortizes the high fixed cost of a single disk I/O over a larger amount of data. The initial read is expensive, but subsequent reads of nearby data are nearly free.

Database systems embrace this principle and take it one step further. Instead of relying solely on the operating system's generic block size and caching strategy, a DBMS defines its own logical block, which is almost universally called a **page**. A page is the fundamental unit of storage and I/O in the database. The entire system is architected around the movement of pages between disk and a region of main memory managed by the database called the buffer pool.

When the query processor needs to read a specific tuple, the storage manager doesn't fetch just that tuple. It identifies which page on disk contains the tuple, loads that *entire page* into memory, and then provides the tuple to the query processor. Similarly, when a new tuple is inserted, the system finds a page with enough free space, adds the tuple to the in-memory copy of that page, and marks the page as "dirty." At a later time, the database's buffer manager will write the entire modified page back to disk in a single, efficient operation.

The size of a page is one of the most important configuration parameters in a database system, typically set to a multiple of the operating system's block size, such as 4 KB, 8 KB, or 16 KB. This choice represents a critical trade-off.
*   **Larger pages** are better for "scan-heavy" workloads, where queries need to read many consecutive tuples. Reading a 16 KB page is only marginally more expensive than reading a 4 KB page, but it yields four times the data, making sequential scans much faster.
*   **Smaller pages** can be more efficient for "lookup-heavy" workloads, where queries access only a single, small tuple at a time. Reading a large 16 KB page just to access a 50-byte record wastes memory, network bandwidth (in a distributed system), and I/O throughput.

By grouping tuples into pages, the database ensures that every expensive trip to the disk is as productive as possible, fetching not just one record but dozens or even hundreds of its neighbors at the same time. This single architectural decision is a cornerstone of high-performance database design.

### The `Page` Abstraction in BuzzDB

With this motivation in mind, let's examine how BuzzDB v010 models this fundamental concept. The implementation introduces a [`Page` (lines 148-151)](#ch2-page-147-171) class, which serves as the in-memory container for a collection of tuples that belong together on a single unit of disk storage.

The structure is straightforward but powerful. It contains two key members:
1.  `tuples`: A `std::vector` of `std::unique_ptr<Tuple>`. This is the core of the page's data. It holds all the tuple objects that currently reside on this page. The use of `std::unique_ptr` is significant; it indicates that the `Page` object has exclusive ownership of the `Tuple` objects. When a `Page` is destroyed, all the tuples it contains are automatically deallocated.
2.  `used_size`: A `size_t` counter that tracks the total number of bytes occupied by the tuple data on the page. This simple integer is the basis for the page's space management logic.

The `Page` class acts as an in-memory representation of an on-disk block. The database will create `Page` objects in memory, fill them with tuples, and eventually write their contents to a file. The `write` and `deserialize` methods in the class hint at this lifecycle. A `Page` can be "serialized" into a persistent format on disk and later "deserialized" back into a `Page` object in memory.

A critical, though implicit, element of this design is a system-wide constant: `PAGE_SIZE`. While not defined inside the `Page` class itself, its existence is clear from its use in the `addTuple` method. This constant defines the capacity of every page in the system. For our discussion, we will assume a typical page size of 4096 bytes (4 KB). Every `Page` object, therefore, represents a container that can hold at most 4096 bytes of tuple data. The `used_size` member tracks how close the page is to this limit.

### Managing Space on a Page

Once we have a fixed-size container, the immediate next problem is managing the space within it. When a user issues an `INSERT` command, the database must find a page with enough free space to accommodate the new tuple. The logic for this decision resides in the `Page::addTuple` method in BuzzDB.

Let's trace the process of adding a new tuple to a page (see [`Page`, lines 154-170](#ch2-page-147-171)).

The implementation follows three clear steps:

**Step 1: Calculate Tuple Size.** The method first determines how much space the new tuple requires. It iterates through each `Field` within the `Tuple` and sums their `data_length` values. This approach naturally handles tuples with variable-sized fields, such as strings. A tuple representing a user with a short name like "Jo" will consume less space than one for a user named "Maximilian," and this calculation correctly captures that difference.

**Step 2: Check for Space.** This is the gatekeeper logic. The core of the decision is the simple but crucial condition: `used_size + tuple_size > PAGE_SIZE`. The method checks if the currently occupied space (`used_size`) plus the size of the new tuple (`tuple_size`) would exceed the page's capacity. If it would, the operation is rejected, the method returns `false`, and the page remains unchanged.

**Step 3: Add and Update.** If the tuple fits, it is moved into the page's `tuples` vector. The `std::move` is an efficiency detail, transferring ownership of the tuple object into the vector without a costly copy. Immediately after, the `used_size` counter is increased by `tuple_size`, ensuring the page's metadata accurately reflects its new state. The method then returns `true` to signal success.

There's a small trap in that name, `used_size`. It's a running total, not a byte offset. In v010, the `std::vector` holds a row of `unique_ptr`s. The pointers sit next to one another in memory, but the tuples they point to need not even be on speaking terms.

So what does our 4096-byte page look like with a 42-byte tuple and an 80-byte tuple? Let's draw the objects and the arithmetic separately.

```
tuples:      [ pointer ] [ pointer ]
                  |           |
                  v           v
                Tuple 1     Tuple 2

used_size:   42 + 80 = 122 bytes
remaining:   4096 - 122 = 3974 bytes
```

If a new 50-byte tuple arrives, `addTuple` checks `122 + 50 <= 4096`. In it goes, and `used_size` becomes 172. We haven't counted the pointers, the C++ objects, or the extra characters we'll write when we serialize the page. We're keeping a budget for field data.

Now delete Tuple 1. `deleteTuple` subtracts 42 and erases the first pointer. The other pointers slide over to close the gap, so what used to be tuple number 1 is now tuple number 0. Imagine having to tell every index in the database about that little move. In a later chapter, we'll see how a slot directory lets us keep the numbers stable.

### Calculating Page Capacity

The efficiency of our database is directly tied to how densely we can pack information onto pages. Denser packing means that each I/O operation from disk brings more useful data into memory, reducing the total number of I/Os required to answer a query. Therefore, being able to estimate how many tuples fit on a page is a vital skill for database designers and administrators.

The calculation is based on a simple relationship between the page size and the average size of a tuple.

`Number of Tuples per Page ≈ PAGE_SIZE / Average Tuple Size`

The "approximately" symbol is important here. This formula provides a good first-order estimate, but it ignores a few sources of overhead that consume space on the page:

1.  **Page Header:** Every page needs some metadata to manage its contents. In BuzzDB, this is just the `used_size` counter, but in commercial systems, the page header can be much larger, containing information like transaction IDs, log sequence numbers, and pointers for organizing pages into a larger data structure (like a B-Tree). This header space is unavailable for storing tuples.
2.  **Tuple Overhead:** Each tuple may also have its own metadata, such as a null bitmap (to track which fields are `NULL`) or offsets to variable-length fields. BuzzDB's current model is simple, but this overhead is common in practice.
3.  **Internal Fragmentation:** This occurs when the remaining free space on a page is smaller than the size of any new tuple that needs to be inserted. For example, if a page has 30 bytes of free space left, but the smallest possible tuple for the table is 40 bytes, that 30-byte sliver is effectively wasted.

Let's apply this to a practical example.

#### Worked Example: User Profiles

A BuzzDB table stores user profiles with the following schema:
*   `user_id`: 4-byte integer
*   `username`: 30-byte string
*   `created_at`: 8-byte floating-point number (representing a timestamp)

Our system is configured with a `PAGE_SIZE` of 4096 bytes. For this first calculation, we will ignore all header overhead, just as the simple `addTuple` implementation in v010 does.

First, we calculate the size of a single user profile tuple:
`Tuple Size = size(user_id) + size(username) + size(created_at)`
`Tuple Size = 4 bytes + 30 bytes + 8 bytes = 42 bytes`

Next, we can determine how many of these 42-byte tuples can fit into a 4096-byte page:
`Number of Tuples = floor(PAGE_SIZE / Tuple Size)`
`Number of Tuples = floor(4096 / 42) = floor(97.523...) = 97`

So, a single page can hold 97 user profile tuples. After 97 tuples have been inserted, the page will be full. Let's see how much space is used:
`Used Space = 97 tuples * 42 bytes/tuple = 4074 bytes`

The remaining space on the page is:
`Wasted Space = 4096 bytes - 4074 bytes = 22 bytes`

This 22-byte remnant is an example of internal fragmentation. It's too small to hold another 42-byte tuple, so it goes unused.

Now, let's make the scenario more realistic by introducing a 24-byte page header. This header space is reserved at the beginning of each page and cannot be used for tuple data. The available space for tuples is now `4096 - 24 = 4072` bytes.

Recalculating with this overhead:
`Number of Tuples = floor(Available Space / Tuple Size)`
`Number of Tuples = floor(4072 / 42) = floor(96.952...) = 96`

The small 24-byte header reduced the page's capacity by one full tuple. This illustrates how even minor overhead, when repeated on every page, can have a measurable impact on the overall storage density of the database. Understanding these calculations is key to predicting storage needs and tuning performance.

> #### Check Your Understanding
>
> 1.  A `products` table stores an 8-byte integer `product_id`, a 120-byte string `name`, and a 4-byte float `price`. Your BuzzDB instance is configured with a `PAGE_SIZE` of 8192 bytes and uses a 32-byte page header for its own metadata. How many complete product tuples can fit on a single page?
> 2.  After the page from the previous question is completely full, how much space is wasted due to internal fragmentation?
> 3.  If the `name` field were changed to be a variable-length string with an *average* length of 40 bytes instead of a fixed 120 bytes, how would that affect your capacity calculation? What new challenges does this variability introduce for the database system?

By organizing tuples into pages, we have taken the first and most important step in bridging the gap between our logical data model and the physical realities of storage hardware. This page-oriented architecture allows BuzzDB to manage disk I/O efficiently, which is the foundation upon which all other performance-critical database components are built. The next challenge will be to organize these pages into a larger structure that allows us to find the data we need without having to scan every single page.

## Persistence: Turning In-Memory Objects into Storable Bytes

In the last section, we established a flexible, in-memory data model for our database. We can create `Tuple` objects, each containing a collection of `Field` objects, to represent any record we might need—a student, a course, or a department. These tuples are then grouped together into `Page` objects, our fundamental unit of storage. This is a crucial first step, but it only addresses half of the problem.

Imagine you've just finished a long data entry session, carefully crafting hundreds of `Tuple` objects and organizing them into pages. Your program holds this beautifully structured data in the computer's main memory (RAM). Then, a power outage hits. When the power returns and you restart your program, what happens to your data? It's gone. Every last object, every carefully entered value, has vanished.

This is the fundamental challenge of *volatility*. Main memory is fast and essential for active computation, but it requires constant power to maintain its state. A database that only exists in memory is little more than a temporary scratchpad. To be useful, a database management system must provide *persistence*—the guarantee that data will survive program termination, crashes, and power failures.

Source excerpts:

#### `Field::serialize, Field::deserialize` in `10-buzzdb.cpp:68-93` <a id="ch2-field-serialize-field-deserializ-68-93"></a>

The serialization and deserialization methods for the Field class. They show how a typed, in-memory value is converted to and from a simple text-based on-disk format.

```cpp {69,80-81}
68	    void serialize(std::ofstream& out) {
69	        out << type << ' ' << data_length << ' ';
70	        if (type == STRING) {
71	            out << data.get() << ' ';
72	        } else if (type == INT) {
73	            out << *reinterpret_cast<int*>(data.get()) << ' ';
74	        } else if (type == FLOAT) {
75	            out << *reinterpret_cast<float*>(data.get()) << ' ';
76	        }
77	    }
78	
79	    static std::unique_ptr<Field> deserialize(std::ifstream& in) {
80	        int type; in >> type;
81	        size_t length; in >> length;
82	        if (type == STRING) {
83	            std::string val; in >> val;
84	            return std::make_unique<Field>(val);
85	        } else if (type == INT) {
86	            int val; in >> val;
87	            return std::make_unique<Field>(val);
88	        } else if (type == FLOAT) {
89	            float val; in >> val;
90	            return std::make_unique<Field>(val);
91	        }
92	        return nullptr;
93	    }
```

#### `Tuple::serialize, Tuple::deserialize` in `10-buzzdb.cpp:120-134` <a id="ch2-tuple-serialize-tuple-deserializ-120-134"></a>

The serialization and deserialization methods for the Tuple class, which orchestrate the process for all fields within the tuple.

```cpp {121-123,129-131}
120	    void serialize(std::ofstream& out) {
121	        out << fields.size() << ' ';
122	        for (auto& field : fields) {
123	            field->serialize(out);
124	        }
125	    }
126	
127	    static std::unique_ptr<Tuple> deserialize(std::ifstream& in) {
128	        auto tuple = std::make_unique<Tuple>();
129	        size_t fieldCount; in >> fieldCount;
130	        for (size_t i = 0; i < fieldCount; ++i) {
131	            tuple->addField(Field::deserialize(in));
132	        }
133	        return tuple;
134	    }
```

#### `Page::write, Page::deserialize` in `10-buzzdb.cpp:190-219` <a id="ch2-page-write-page-deserialize-190-219"></a>

The top-level I/O methods for the Page class, demonstrating how an entire page of tuples is written to and read from a file.

```cpp {193-197,211-215}
190	    void write(const std::string& filename) const {
191	        std::ofstream out(filename);
192	        // First write the number of tuples.
193	        out << tuples.size() << '\n';
194	        // Then write each tuple.
195	        for (auto& tuple : tuples) {
196	            tuple->serialize(out);
197	            out << '\n';
198	        }
199	        out.close();
200	    }
201	
202	    // Read this page from a file.
203	    static std::unique_ptr<Page> deserialize(const std::string& filename) {
204	        std::ifstream in(filename);
205	        auto page = std::make_unique<Page>();
206	
207	        // First read the number of tuples.
208	        size_t tupleCount; in >> tupleCount;
209	        std::cout << "Num Tuples: " << tupleCount << "\n";
210	        // Then read each tuple.
211	        for (size_t i = 0; i < tupleCount; ++i) {
212	            auto loadedTuple = Tuple::deserialize(in);
213	            std::cout << "Tuple " << (i+1) << " :: ";
214	            loadedTuple->print();
215	            page->addTuple(std::move(loadedTuple));
216	        }
217	        in.close();
218	        return page;
219	    }
```

#### `main` in `10-buzzdb.cpp:299-312` <a id="ch2-main-299-312"></a>

The block in the main function of v010 that orchestrates the serialization and deserialization of a page, highlighting the disconnect between in-memory changes (deletions) and the persisted state.

```cpp {302,305}
299	    std::string filename = "page.dat";
300	
301	    // Serialize to disk
302	    db.page.write(filename);
303	
304	    // Deserialize from disk
305	    auto loadedPage = Page::deserialize(filename);
306	
307	    // PROBLEM: Deletion only in memory, not on disk
308	    loadedPage->deleteTuple(0);
309	
310	    // Deserialize again from disk -- page unchanged
311	    auto loadedPage2 = Page::deserialize(filename);
312	
```

The bridge between the volatile, structured world of in-memory objects and the persistent, linear world of a disk file is a process called **serialization**. Serialization (sometimes called marshalling) is the process of converting an object's state—its member variables and their relationships—into a format that can be stored or transmitted. This format is typically a sequence of bytes. The reverse process, reading that sequence of bytes and reconstructing the original object in memory, is called **deserialization** (or unmarshalling). Every time you save a document, download an image, or send a message, some form of serialization and deserialization is happening behind the scenes. For a database, this process is not just a feature; it is its foundational contract with the user.

### BuzzDB's Text-Based Serialization Format

There are many ways to serialize data. A high-performance system might use a compact binary format, where an integer is stored using its native four-byte representation and strings are encoded in a specific, space-efficient manner. This approach is fast to read and write and minimizes disk space, but the resulting file is opaque to human inspection. You can't simply open it in a text editor and understand its contents.

For BuzzDB, a system designed for learning, the implementation prioritizes clarity and debuggability over raw performance. It employs a simple, human-readable, text-based format. Let's dissect this process by starting with the smallest unit of data, the `Field`, and working our way up to the `Page`.

The [`Field::serialize` (lines 68-75)](#ch2-field-serialize-field-deserializ-68-93) method is responsible for converting a single typed value into a string representation.

When called, this method writes three pieces of information to the output stream `out`, separated by spaces:
1.  `type`: An integer representing the data type (`INT`, `STRING`, or `FLOAT`).
2.  `data_length`: The size of the data in bytes.
3.  The value itself, converted to a textual representation.

The `reinterpret_cast` might look intimidating, but its purpose here is straightforward. The `data` member of a `Field` is a `unique_ptr<char[]>`, a generic pointer to a block of bytes. The cast `reinterpret_cast<int*>(data.get())` tells the compiler, "Trust me, I know that the bytes at this location actually represent an integer." The `*` then dereferences that pointer, reading the integer value so it can be streamed to the output as text.

With the ability to serialize a single `Field`, serializing a `Tuple` becomes a matter of orchestration. The [`Tuple::serialize` (lines 120-123)](#ch2-tuple-serialize-tuple-deserializ-120-134) method doesn't need to know the details of how to write an integer or a string; it just needs to manage its collection of fields.

The logic is beautifully recursive. A `Tuple` serializes itself by first writing out the number of fields it contains, followed by a space. Then, it iterates through its `fields` vector and calls the `serialize` method on each `Field` object. Each field, in turn, writes its type, length, and value. The result is a single, continuous line of text that completely describes the tuple.

Finally, the `Page::write` method scales this pattern up one more level. A page is a collection of tuples, so its on-disk format consists of the number of tuples followed by the serialized representation of each tuple, one per line ([lines 190-199](#ch2-page-write-page-deserialize-190-219)).

The use of a newline character (`\n`) after each tuple is a thoughtful touch. While not strictly necessary for the deserialization logic to work, it makes the resulting data file much easier for a human to read and debug.

#### A Worked Example: From Object to String

To make this concrete, let's trace the serialization of a single tuple representing a student record. Suppose we have an in-memory `Tuple` object with three fields: an integer for the student ID, a string for their name, and a float for their GPA.

*   `Field 1`: An `INT` with value `42`.
*   `Field 2`: A `STRING` with value `"Zoe"`.
*   `Field 3`: A `FLOAT` with value `3.9`.

Let's assume our internal type enums are `INT = 1`, `STRING = 2`, and `FLOAT = 3`. When we call `serialize` on this `Tuple` object, the following sequence of writes occurs:

1.  **`Tuple::serialize` starts:** It first writes the number of fields, which is 3.
    *   Output stream: `3 `
2.  **Loop begins, first field:** It calls `serialize` on the `INT` field.
    *   `Field::serialize` writes the type (`1`), the length (size of an int, typically `4`), and the value (`42`).
    *   Output stream: `3 1 4 42 `
3.  **Second field:** It calls `serialize` on the `STRING` field.
    *   `Field::serialize` writes the type (`2`), the length (the string "Zoe" has 3 characters, so `3`), and the value (`Zoe`).
    *   Output stream: `3 1 4 42 2 3 Zoe `
4.  **Third field:** It calls `serialize` on the `FLOAT` field.
    *   `Field::serialize` writes the type (`3`), the length (size of a float, typically `4`), and the value (`3.9`).
    *   Output stream: `3 1 4 42 2 3 Zoe 3 4 3.9 `

This final string is the complete, self-contained representation of our `Tuple` object. If this tuple were part of a page with, say, 100 total tuples, the `page.dat` file would start with the number `100`, and this string would appear on one of the subsequent 100 lines.

This text-based approach is a classic engineering tradeoff. We sacrifice storage space and parsing speed for simplicity and transparency. Storing the integer `42` as text takes two bytes ('4', '2'), whereas its binary representation would take four bytes. However, storing the integer `123456789` takes nine bytes as text but still only four in binary. The overhead of converting numbers to and from text at runtime is also significant compared to simply copying a block of four bytes from a file into an integer variable. For a production database handling millions of transactions per second, these inefficiencies would be unacceptable. For BuzzDB, they are a small price to pay for a format we can easily inspect and understand.

### Reconstructing Objects via Deserialization

Saving data is only useful if we can read it back. The process of deserialization reverses the steps we just examined, parsing the text stream to reconstruct the original object hierarchy in memory. This logic is encapsulated in a series of `static` `deserialize` methods.

A `static` method is one that belongs to the class itself, not to a specific instance of the class. This is a perfect fit for deserialization. We don't have an object yet; the purpose of the `deserialize` method is to *create* an object by reading data from a file. It acts as a factory for new objects.

The entry point is [`Page::deserialize` (lines 203-218)](#ch2-page-write-page-deserialize-190-219), which takes a filename as input.

The logic mirrors `Page::write`. It opens the file, creates a new, empty `Page` object, and reads the first number it finds—the tuple count. It then enters a loop, running exactly `tupleCount` times. In each iteration, it calls `Tuple::deserialize` to read one line from the file and construct a complete `Tuple` object, which is then added to the new page.

The [`Tuple::deserialize` (lines 127-133)](#ch2-tuple-serialize-tuple-deserializ-120-134) method continues this delegation.

It creates an empty `Tuple`, reads the field count from the stream, and then loops that many times. Inside the loop, it calls `Field::deserialize` to create each field, adding the result to its `fields` vector.

Finally, [`Field::deserialize` (lines 79-92)](#ch2-field-serialize-field-deserializ-68-93) does the low-level work of parsing the type, length, and value for a single field.

This method reads the type identifier first. Based on that integer, it knows what kind of data to expect next. If `type` is `INT`, it reads the next whitespace-separated token from the input stream into an integer variable `val`. If it's `STRING`, it reads into a `std::string`. Once it has the value, it creates a new `Field` object of the correct type and returns a smart pointer to it.

Let's trace this process using the string we generated in our earlier example: `3 1 4 42 2 3 Zoe 3 4 3.9 `.

1.  **`Tuple::deserialize` is called.** It reads the first number, `3`, into `fieldCount`. It now knows it needs to read three fields.
2.  **Loop 1: `Field::deserialize` is called.**
    *   Reads `1` into `type`. It knows it's looking for an `INT`.
    *   Reads `4` into `length`. (In this implementation, `length` isn't used during text deserialization, but it's part of the format).
    *   The `if (type == INT)` branch is taken. It reads `42` into an integer `val`.
    *   A new `Field` containing the integer `42` is created and returned. The `Tuple` adds this to its list of fields.
3.  **Loop 2: `Field::deserialize` is called again.**
    *   The input stream is now positioned just after `42 `. It reads `2` into `type`, identifying a `STRING`.
    *   Reads `3` into `length`.
    *   The `if (type == STRING)` branch is taken. It reads `Zoe` into a string `val`.
    *   A new `Field` containing the string `"Zoe"` is created and returned.
4.  **Loop 3: `Field::deserialize` is called a final time.**
    *   Reads `3` into `type`, identifying a `FLOAT`.
    *   Reads `4` into `length`.
    *   The `if (type == FLOAT)` branch is taken. It reads `3.9` into a float `val`.
    *   A new `Field` containing the float `3.9` is created and returned.

The loop in `Tuple::deserialize` now finishes. It returns the newly populated `Tuple` object, a perfect in-memory replica of the one we originally saved.

### A Critical Lesson in `main`: Persistence Isn't Automatic

We have now established the mechanisms for moving data between memory and disk. A common misconception for newcomers to database implementation is to assume that once these mechanisms exist, persistence becomes an automatic property of the data. The `main` function in this version of BuzzDB provides a stark and important lesson that this is not the case.

Follow the calls in [`main` (lines 299-311)](#ch2-main-299-312).

Let's trace the state of our system, both in memory and on disk, as this code executes.

1.  **`db.page.write(filename);`**
    *   **In Memory:** We have an object named `db.page` that contains some number of tuples.
    *   **On Disk:** The `write` method is called. The entire state of the `db.page` object is serialized into our text format and written to the file `page.dat`. The file is now a persistent snapshot of `db.page` at this exact moment in time.

2.  **`auto loadedPage = Page::deserialize(filename);`**
    *   **In Memory:** A *new* `Page` object is created on the stack, named `loadedPage`. The `deserialize` function reads `page.dat` and populates this new object. We now have two separate `Page` objects in memory: `db.page` and `loadedPage`. They happen to contain identical data, but they are distinct entities at different memory addresses.
    *   **On Disk:** The `page.dat` file is unchanged. It was only read from.

3.  **`loadedPage->deleteTuple(0);`**
    *   **In Memory:** The `deleteTuple` method is called on the `loadedPage` object. This modifies its internal `tuples` vector, removing the first element. The `loadedPage` object is now different from the `db.page` object.
    *   **On Disk:** The `page.dat` file is completely unaffected. This operation was purely an in-memory modification. The disk has no awareness that the object it represents has been changed in the program.

4.  **`auto loadedPage2 = Page::deserialize(filename);`**
    *   **In Memory:** We create yet another `Page` object, `loadedPage2`. The `deserialize` function is called again.
    *   **On Disk:** The function reads from `page.dat`. Since the file was never updated after the initial write, it still contains the original data, including the tuple we just "deleted" from `loadedPage`.
    *   **Result:** The new `loadedPage2` object will be a copy of the original page, *not* the modified `loadedPage`. It will contain the tuple at index 0 that we thought we had removed.

This example reveals the fundamental separation between an application's working memory and persistent storage. Changes to in-memory data structures are not automatically reflected on disk. Persistence is an explicit act. To save the deletion, the programmer would need to explicitly call `loadedPage->write(filename);` after the deletion occurs.

This explicit management is the domain of a more sophisticated component in a DBMS called the **buffer manager**, which we will explore in a later chapter. The buffer manager is responsible for caching pages in memory, tracking which ones have been modified (so-called "dirty" pages), and deciding when to write them back to disk to make changes durable. In BuzzDB's current form, this responsibility falls entirely on the application code. This simple model forces us to confront the core problem directly: memory is volatile, disk is persistent, and the bridge between them must be crossed deliberately.

---

#### Check Your Understanding

1.  **Making Changes Stick:** What single line of code could you add after line 308 (`loadedPage->deleteTuple(0);`) to ensure that the `loadedPage2` object is created without the deleted tuple?

2.  **Object Independence:** Suppose that after line 302, we added the line `db.page.deleteTuple(1);`. Would the `loadedPage` object created on line 305 reflect this deletion? Why or why not?

3.  **Format Design:** BuzzDB's text format writes the length of each field (e.g., `4` for an `int`) but the `deserialize` function doesn't seem to use it. Why might it be a good idea to include it in the format anyway? What kind of `Field` type would absolutely require a length prefix to be deserialized correctly?

## Connecting to the Big Picture: Schemas and Data Independence

In the last section, we built a crucial bridge between our database's in-memory world of C++ objects and the persistent, on-disk world of files. We can now create `Tuple` and `Field` objects, group them into a `Page`, and use our `serialize` and `deserialize` methods to save and load them. This is a major step forward. We have a working, albeit simple, storage manager.

However, in building this bridge, we have also created a separation. The code that calculates the average grade for a course works with `Tuple` objects, accessing their fields through a clean, object-oriented interface. It doesn't know or care that these tuples are eventually written to a file as a sequence of space-separated text values. Conversely, the code that writes the page to disk knows nothing about course averages; its only job is to translate the in-memory representation into a stream of bytes.

This separation is not an accident; it is one of the most fundamental design principles in database systems. It allows different parts of the system to evolve independently. We can optimize the on-disk format for speed or size without forcing the application programmers to rewrite their queries. This principle, known as **data independence**, is what elevates a mere collection of files into a true database management system. In this section, we will formalize this idea by exploring the different levels of data abstraction and see how BuzzDB's design provides a foundation for this powerful concept.

See [`Tuple` (Chapter 1, lines 12-16)](../chapter01/chapter.md#ch1-tuple-12-16).

#### `Page::deleteTuple` in `10-buzzdb.cpp:174-187` <a id="ch2-page-deletetuple-174-187"></a>

Deletion frees space in the page's byte budget and removes the tuple from the vector.

```cpp {181-182,185-186}
174	    void deleteTuple(size_t index) {
175	        if (index >= tuples.size()) {
176	            std::cout << "Tuple index out of range. " << index << " not within " << tuples.size() << " tuples. \n";
177	            return;
178	        }
179	
180	        // Update used_size
181	        auto& tuple = tuples[index];
182	        used_size -= tuple->getSize();
183	
184	        // Remove tuple from page
185	        auto it = tuples.begin();
186	        tuples.erase(it + index);
187	    }
```

See [`Page` (lines 190-219)](#ch2-page-write-page-deserialize-190-219).

### The Three Levels of Abstraction

Database designers often think about a system's architecture in three layers of abstraction, each providing a different view of the data. This is sometimes called the "three-schema architecture."

1.  **The Physical Level:** This is the lowest level, describing *how* the data is actually stored. It deals with files, byte ordering, record layouts on a disk page, and the data structures used to manage storage. In BuzzDB, our physical model is defined by the `Page` class and its serialization format. When `Page::write` creates a text file with a tuple count on the first line followed by newline-separated records, it is implementing a specific physical schema. The choice of `PAGE_SIZE`, the decision to use text instead of a binary format, and the file naming convention are all physical-level concerns.

2.  **The Logical Level:** This level sits above the physical level and describes *what* data is stored in the database and what relationships exist among that data. It abstracts away the messy details of file pointers and byte layouts. Instead, it presents the data in terms of a well-defined *data model*, such as the relational model (tables, columns, and rows), a graph model, or a document model. For BuzzDB, our logical model is composed of the `Tuple` and `Field` classes. A programmer writing a query operates at this level, thinking about a collection of `Tuple` objects, each with a set of `Field`s of a certain type, without needing to know how those objects are packed into a `Page` or written to disk.

3.  **The View Level (or Conceptual Level):** This is the highest level of abstraction, which describes only a part of the entire database, tailored to the needs of a specific user or application. For example, a university registrar might see a view of student data that includes financial information, while a professor sees a view with only names, IDs, and grades. The view level provides security by hiding sensitive data and simplifies interaction by presenting a customized version of the database. BuzzDB does not yet have a mechanism for creating views, but it's a key feature of mature database systems.

The relationship between these levels in BuzzDB can be visualized as a stack. Application code sits at the top, interacting with the logical model, which is in turn supported by the physical model that handles the storage.

```
      Application Code (e.g., selectGroupBySum)
                   |
                   v
  +------------------------------------------+
  | Logical Model (The "What")               |  <-- Works with in-memory objects:
  | - A "student" is a Tuple.                |      `Tuple`, `Field`
  | - It has an integer ID and a text name.  |
  +------------------------------------------+
                   |
                   v
  +------------------------------------------+
  | Physical Model (The "How")               |  <-- Works with on-disk representation:
  | - 4 KB budget for tuple payloads.        |      `Page`, `page.dat` file format
  | - Space-separated fields, one row/line.  |
  +------------------------------------------+
                   |
                   v
            page.dat (On Disk)
```

This separation is the key to managing complexity. The application developer can focus on the logic of their task, trusting the database to handle the efficient and correct storage of the data. The database developer, in turn, can tune and refactor the physical storage layer without breaking existing applications.

### BuzzDB's Implicit Relational Model

The logical level is defined by a data model. While we didn't explicitly set out to build one, BuzzDB's design naturally implements a simplified version of the **relational model**, the most dominant data model for the last several decades. Let's formally map the concepts from the relational model to the C++ classes we've built.

-   **Relation:** In the formal model, a relation is a set of tuples. In practice, we call this a **table**. In BuzzDB, a table is represented by a collection of `Page` objects on disk. When loaded into memory, the data from a page is available as a `std::vector<std::unique_ptr<Tuple>>`. This vector is our in-memory representation of a (part of a) relation.

-   **Tuple:** This is a single record, or **row**, in a table. This maps directly to our `Tuple` class, which acts as a container for a set of related values.

-   **Attribute:** This is a named **column** of a relation. Each attribute has a specific data type, or **domain**. In BuzzDB, an attribute is represented by a `Field` object within a `Tuple`. The domain is enforced by our `FieldType` enum, which currently allows for `INTEGER` and `TEXT` fields.

-   **Schema:** The schema of a relation is its name, along with the name and domain of each of its attributes. For example, a `Students` relation might have the schema `(student_id: INTEGER, student_name: TEXT, gpa: REAL)`.

Here is where BuzzDB reveals its simplicity. It has no formal, declarative way to define a schema. Consider the very first version of our [`Tuple` (Chapter 1, lines 12-15)](../chapter01/chapter.md#ch1-tuple-12-16) class.

In this early implementation, the schema was hardcoded directly into the C++ `struct` definition. Every tuple in the entire database was forced to have exactly two integer fields named `key` and `value`. This is extremely rigid. If we wanted to store student names, we would have had to change the C++ code and recompile the entire database system.

Our current, more flexible design using a `std::vector` of `Field` objects is a significant improvement. We can now construct tuples with varying numbers and types of fields at runtime. However, the schema is still *implicit*. It is defined by the application code that happens to create the tuples. For example, one part of our program might create student tuples like this:

```cpp
// Code that creates a "student" tuple
auto student_tuple = std::make_unique<Tuple>();
student_tuple->addField(std::make_unique<IntField>(101));
student_tuple->addField(std::make_unique<TextField>("Alice"));
page.addTuple(std::move(student_tuple));
```

This code implicitly defines the student schema as `(INTEGER, TEXT)`. The database itself doesn't know that this is a "student" table or that the first field is an "ID" and the second is a "name". It just stores the tuples it is given. This puts the burden of consistency entirely on the application developer. A mature database system uses a Data Definition Language (DDL), like SQL's `CREATE TABLE` command, to store the schema in a central **system catalog**, making it an explicit, persistent part of the database itself.

The following table summarizes the mapping between the formal relational model and our current implementation.

| Relational Model Term | BuzzDB Implementation                               |
|-----------------------|-----------------------------------------------------|
| Relation (Table)      | A collection of `Page` objects holding `Tuple`s     |
| Tuple (Row)           | `class Tuple`                                       |
| Attribute (Column)    | `class Field` (within a `Tuple`)                    |
| Domain (Type)         | `enum FieldType` (`INTEGER`, `TEXT`)                |
| Schema                | Implicitly defined by application code construction |

### Achieving Physical Data Independence

The most immediate and practical benefit of separating the logical and physical levels is **physical data independence**. This is a core property of a database system that allows the physical schema to be changed without requiring changes to the applications that use the database.

Let's see how BuzzDB achieves a basic form of this. `Page::write` in v010 starts with the tuple count. Each tuple then writes its field count, followed by the type, length, and value of each field, separated by spaces. With four-byte integers, our two students look like this on disk:

```
2
2 0 4 101 2 6 Alice
2 0 4 102 2 4 Bob
```

Where did the 6 in front of Alice come from? The string field counts the terminating zero in memory, though the stream only prints the five letters. This format is human-readable and easy to debug, but it has drawbacks. It can be inefficient in terms of space, especially for numbers (the integer `101` takes three bytes as text, but would take four bytes in a standard binary representation, while a much larger number like `1234567890` takes ten bytes as text but still only four as a binary integer). Parsing text can also be slower than reading a fixed-size binary format.

Suppose our performance analysis shows that text serialization is a bottleneck. We decide to switch to a more compact binary format. The new `Page::write` method might do the following:
1.  Write the number of tuples as a 4-byte binary integer.
2.  For each tuple:
    a. Write the number of fields as a 2-byte binary integer.
    b. For each field:
        i. Write a 1-byte type code (`0` for `INTEGER`, `1` for `TEXT`).
        ii. For an integer, write the 4-byte value.
        iii. For text, write the length as a 4-byte integer, followed by the raw character data.

The representation has changed completely, but we can keep the change inside the serialization routines. Here's where the page code currently calls into the tuple code (see [`Page`, lines 190-218](#ch2-page-write-page-deserialize-190-219)).

We could put the binary encoding in these two methods or keep delegating the details to `Tuple` and `Field`. Either way, `Page::deserialize` still returns a `std::unique_ptr<Page>` whose `tuples` vector holds pointers to tuples. We'd also need to convert existing files or teach the reader to recognize their old format.

Now, consider an application function that uses this data, like one that finds the student with the highest ID. It would take a `Page` object as input and iterate through its `tuples` vector. This function's code would not change at all. It doesn't know or care how the `Page` object was populated—whether from a text file, a binary file, or a network stream. It operates purely on the logical model (`Tuple` and `Field` objects). Because we can change the physical storage without breaking the application, we have achieved physical data independence. The `Page` class serves as a powerful abstraction barrier between the two levels.

#### Check Your Understanding

1.  Suppose you are tasked with changing BuzzDB's on-disk format from space-separated text to JSON. For example, a tuple `(101, "Alice")` would be stored as `{"fields": [{"type": "INTEGER", "value": 101}, {"type": "TEXT", "value": "Alice"}]}`. Which specific C++ methods would you need to modify? Would a function that calculates the sum of all integer fields in a page need to be changed? Explain your reasoning in terms of data independence.
2.  Imagine you want to add compression to your page storage. When `Page::write` is called, it should first serialize the page's content to an in-memory buffer (using the existing text format) and then use a library like zlib to compress that buffer before writing it to the file. `Page::deserialize` would do the reverse. Is this change an example of modifying the physical or logical schema? Why?

### What's Still Missing?

The three-schema architecture gives us a way to say exactly what our little database can and can't do. We can change how a page is encoded without changing a report. We still rely on the people writing applications to agree on what each field means.

**A Declarative Schema and System Catalog:** As we noted, BuzzDB's schema is implicit and enforced only by convention in the application code. This is fragile. A real database needs a way to formally declare the schema using a Data Definition Language (DDL). A command like `CREATE TABLE Students (id INTEGER, name TEXT)` would not just be a comment; it would be an instruction to the database to store this definition in a special set of internal tables called the **system catalog** (or data dictionary). The catalog is data about the data (metadata). The database would then use the catalog to validate all incoming data. If an application tried to insert a student tuple with three fields, the database would reject it as a schema violation.

**Integrity Constraints:** The relational model is not just about structure; it's also about integrity. A schema can include constraints, such as declaring a column to be a **primary key**, which enforces that its value must be unique and not null for every tuple in the relation. Another crucial constraint is a **foreign key**, which enforces referential integrity between two tables (e.g., ensuring that every `course_id` in an `Enrollments` table corresponds to a valid `id` in the `Courses` table). BuzzDB currently has no mechanisms for defining or enforcing these critical rules.

**More Complete Data Independence:** While we have physical data independence, we have very little **logical data independence**. This is the ability to change the logical schema without breaking applications. For example, what if we wanted to split the `Students` table into two new tables, `StudentInfo` and `StudentGrades`? In a mature DBMS, we could create a `VIEW` named `Students` that joins these two tables back together, making the change transparent to old applications that still expect the original schema. BuzzDB lacks any such view mechanism.

**Storage and Buffer Management:** For the moment our whole table fits on one page. `Page::write` can save it and `Page::deserialize` can bring it back. The first time a tuple won't fit, we'll need another page, and we'll have to be able to find either one again. A storage manager keeps track of pages in a file. A **buffer manager** keeps a selection of them in memory.

There's a nice division of labor here. We can change the spelling of a string on disk, or even compress the whole page, without changing the addition in our sales report. We'd like that addition to survive the move from one page to a million just as quietly.

## Key Terms

### From a schema to a row

**Schema.** The names, types, and constraints that describe a collection of rows. A row can satisfy the schema without using the same number of bytes as its neighbor.

**Field.** One typed value. BuzzDB's [`Field`](#ch2-field-16-40) carries enough information to distinguish the string `42` from the integer 42.

**Tuple.** An ordered collection of fields. Swapping two fields of the same type can change the meaning of a tuple without causing a type error.

**Physical data independence.** The freedom to change how rows are stored without changing the logical interface that applications use.

### Crossing the process boundary

**Serialization.** Encoding a value as a sequence of bytes. [`Tuple::serialize`](#ch2-tuple-serialize-tuple-deserializ-120-134) delegates the representation of each value to the field.

**Round trip.** Writing a value and reading it back. A successful round trip preserves the intended value and type, even if the new object lives at a different address.

**Ownership.** Responsibility for keeping an object alive and eventually releasing it. A pointer can transfer ownership inside one process; its numerical address is no recipe for rebuilding a row tomorrow.

## Exercises

### A name with a space

Send the string `North Hall` followed by the integer 7 through [the field writer and reader](#ch2-field-serialize-field-deserializ-68-93). Assume ordinary whitespace-delimited stream extraction.

1. What string does the reader construct? Which token does the next attempt to read a type encounter?
2. The writer already emits a length. Describe a reader that uses a byte count, including how it handles the separator and whether the count includes a terminator.

### An identifier that looks numeric

The registrar imports room codes `007` and `7` as integers. A second file has a separate row for each code.

1. Can adding leading zeros at display time recover the distinction? Give two inputs that prove your answer.
2. Specify a schema and two round-trip tests that preserve the registrar's meaning. Include a test that would pass for integers but miss this bug.

### An extra field on Tuesday

On Monday a stored tuple has an ID and a name. On Tuesday the application adds an optional office number. Old tuples must remain readable, and office zero is valid.

1. Using [the tuple format](#ch2-tuple-serialize-tuple-deserializ-120-134), describe how a reader could distinguish a missing last field from a present zero without rewriting Monday's rows.
2. Would the same rule work if the new field went between the old ones? Say what the reader would need to know.

## Recommended Papers

### A room is more than its code

[The Entity-Relationship Model: Toward a Unified View of Data](https://doi.org/10.1145/320434.320440)

Peter P. Chen. *ACM Transactions on Database Systems*, 1976.

Two buildings can each have room 007. What identifies the room, and which facts belong to the building rather than to each room?

### Taking a tuple apart

[A Decomposition Storage Model](https://doi.org/10.1145/318898.318923)

George P. Copeland and Setrag Khoshafian. *SIGMOD*, 1985.

Follow one student ID and name through a layout that stores attributes separately. What lets the reader put the right values back together?
