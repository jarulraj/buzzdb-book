# Chapter 2: Data Models and Physical Representation

Adding a branch number to a sale ought not to change the sum of the amounts sold. In our first program it generally does.

To account for this peculiarity we must distinguish a sale from its representation. We shall give BuzzDB a way of describing the fields of a record, put several records on a page, and see what information is required to reconstruct them when the page is read back.

> #### What changed in BuzzDB?
>
> The two integers in a sale used to be members of [a C++ structure](../chapter01/chapter.md#ch1-tuple-12-16). In v007 a tuple owns a sequence of [fields](#ch2-field-16-40), each with its own type and length. In v010 the tuples are collected on a [page](#ch2-page-147-171). The compiler no longer tells us how many bytes to charge for a record.

## A Schema Fixed at Compilation

Suppose the store opens a second branch. The cash registers now supply three integers for each sale: product, amount and branch. The owner still wants the total for each product, without regard to branch.

Give the reader of Chapter 1 the two lines `1 100 7` and `2 50 8`. It records three sales: `(1, 100)`, `(7, 2)` and `(50, 8)`. All six integers have been read successfully. The reader and the writer disagree about where a sale ends.

The original `Tuple` fixes the number and types of its fields when we compile the program. The version below lets us choose them when we build a row.

See [`Tuple` (Chapter 1, lines 12-16)](../chapter01/chapter.md#ch1-tuple-12-16).

#### `Tuple` in `07-buzzdb.cpp:78-94` <a id="ch2-tuple-78-94"></a>

Count the places in this declaration that depend on the number of columns. Adding a third field requires another call to `addField` and no change to `Tuple`.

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

### The Layout of an Integer Pair

In the [first representation](../chapter01/chapter.md#ch1-tuple-12-16) the compiler knows the type and offset of each member. On a machine with four-byte integers and no intervening padding the two members occupy eight consecutive bytes.

| Offset | Size (bytes) | Member | C++ Type |
| :----- | :----------- | :----- | :------- |
| +0     | 4            | `key`  | `int`    |
| +4     | 4            | `value`| `int`    |

The same instruction can fetch the amount from any row. No code has to inquire how many fields precede it or how large they are. We should have a good reason for giving up this convenience.

### A Second Record Type

A million rows of the same kind present no particular difficulty for the declaration. Two kinds of row do. Suppose the same program must keep user profiles, each consisting of an integer, a name and a date. Which of the two integers in `Tuple` shall we use for the name?

We could of course define a second C++ class. We could also write a template that works on both. These are reasonable solutions if the programmer knows at compilation time which tables will be needed. They leave unanswered the request to define a table after the program has started.

| Field in a profile | Available member in the original row |
| :--- | :--- |
| `user_id` (Integer) | `key` (Integer) |
| `username` (String) | No string member |
| `signup_date` (Date) | No third member |

The point of a schema supplied as data is that the same program can consult a different description for each table. It does not follow that every record must carry a copy of the description.

### A Vector of Fields

Compare the [two integer members in v003](../chapter01/chapter.md#ch1-tuple-12-16) with the [vector in v007](#ch2-tuple-78-94). Every element of the vector has the same C++ type, `std::unique_ptr<Field>`. What varies from one element to the next is the tag inside the object to which it points.

The vector settles the question of how many fields there are. A tag tells us how to interpret a particular field. Neither tells us whether the third field of a sale ought to be a branch number. For that we still need the schema.

The representation incurs two costs.

- **Memory Overhead:** The v003 `Tuple` was a compact 8 bytes. The v007 `Tuple` contains a `std::vector`, which has its own internal pointers and size/capacity counters (often 24 bytes). Furthermore, each `Field` object is now allocated individually on the heap, and each `unique_ptr` in the vector stores a pointer to that allocation. This means a tuple's data is no longer in one contiguous block of memory, a property known as **data locality**. Poor data locality can lead to more cache misses and slower performance.

- **Access Overhead:** To access the first field in the old struct, the CPU simply calculated an offset from the object's starting address (`my_tuple.key`). To access the first field in the new class, the program must first access the `vector`, then perform a bounds check, then get the `unique_ptr` at index 0, and finally dereference that pointer to reach the actual `Field` object and its data. This is significantly more work.

There is a third possibility. Keep offsets and types in one description per table and pack the fields of each row together. It is useful to distinguish the decision to accept schemas at run time from the decision to allocate each field separately.

---

#### Check Your Understanding

1. Imagine you were tasked with creating a hardcoded C++ struct to represent a row in a `products` table with three columns: `product_id` (integer), `price` (double-precision float), and `in_stock` (boolean). Write the C++ `struct` definition. Why would this struct be insufficient for storing data for a `users` table?

2. The v007 `Tuple` design introduces runtime flexibility at the cost of performance. Describe two specific sources of performance overhead in the v007 design compared to the v003 design.

## Fields and Tuples

The integer `42` and the string `"42"` may look alike when printed. Adding one to the first has an agreed meaning. Adding one to the second needs an explanation. If the compiler sees only a `Field`, where is the distinction recorded?

#### `Field` in `07-buzzdb.cpp:16-40` <a id="ch2-field-16-40"></a>

Each constructor records a type and a byte count before copying the value. The string constructor counts one more byte than there are characters in `s`.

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

Only the first two values come from the caller. The order of the four calls on lines 117 through 120 determines the order of the columns.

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

The procedure still knows which columns to supply. The class that holds them no longer needs this information in advance.

### Tagged Values

The declaration of [`Field`](#ch2-field-16-40) answers three questions about a value.

1. `type` tells the reader whether the bytes represent an integer, a floating-point number or a string.
2. `data` owns the array of bytes. The address is useful within this process; it would be of little use in a file opened tomorrow.
3. `data_length` gives the size of that array. Neither the number of digits printed for an integer nor the size of the pointer gives this length.

This is enough to print a value without knowing which table it came from. It is not enough to say whether 42 is an age or a product number.

### Integers, Floats, and Strings

Consider [the constructor for `Field(42)`](#ch2-field-16-40). In order, it performs the following operations:
1. `type(INT)`: The `type` member is immediately set to `INT`. The `Field` is now tagged as an integer container.
2. `data_length = sizeof(int)`: The length is set to the size of an `int` on the current system, which is typically 4 bytes. This is a compile-time constant, reflecting the fixed-size nature of integers.
3. `data = std::make_unique<char[]>(data_length)`: A new byte buffer of size 4 is allocated on the heap, and the `data` smart pointer is set to manage it.
4. `std::memcpy(data.get(), &i, data_length)` copies the object representation of the integer. On an ordinary four-byte little-endian machine the first byte for 42 is `0x2a`. The characters `4` and `2` occur nowhere in this representation.

The constructor for `float` is nearly identical, simply using `FLOAT` as the type and `sizeof(float)` as the length. For fixed-size types, the pattern is the same: tag the type, determine the fixed size, allocate a buffer of that size, and copy the raw bytes of the value into it.

Representing a variable-length string is more interesting (see [`Field`, lines 36-39](#ch2-field-16-40)).

For `Field("buzzdb")` the same operations take the following form:
1. `type(STRING)`: The `type` is tagged as `STRING`.
2. `data_length = s.size() + 1`: Unlike an `int`, the size of a string is not known at compile time. The constructor calculates it at runtime based on the input string `s`. BuzzDB adopts the C-style convention of storing strings with a null terminator (`\0`) at the end, so it allocates space for the string's characters plus one extra byte for this terminator. For "buzzdb", which has 6 characters, `data_length` will be 7.
3. `data = std::make_unique<char[]>(data_length)`: A 7-byte buffer is allocated.
4. `std::memcpy(data.get(), s.c_str(), data_length)`: The `c_str()` method of `std::string` returns a pointer to a null-terminated character array. `memcpy` copies these 7 bytes (b, u, z, z, d, b, \0) into the `data` buffer.

The following table summarizes the in-memory representation of a `Field` containing the integer `101` versus one containing the string `"hi"`.

| Member        | `INT` Field (value: 101)                               | `STRING` Field (value: "hi")                               |
|---------------|--------------------------------------------------------|------------------------------------------------------------|
| `type`        | `INT`                                                  | `STRING`                                                   |
| `data_length` | `4`                                                    | `3`                                                        |
| `data` points to | `[0x65, 0x00, 0x00, 0x00]` (on a little-endian system) | `[0x68, 0x69, 0x00]` (ASCII for 'h', 'i', null)             |

#### Reading a Field

The accessors interpret the stored bytes. A caller that already knows the type can select the corresponding accessor.

```cpp
int asInt() const { 
    return *reinterpret_cast<int*>(data.get());
}

std::string asString() const { 
    return std::string(data.get());
}
```

The `asInt()` method performs the inverse operation of the constructor. `data.get()` returns a raw `char*` pointer to the start of the byte buffer. `reinterpret_cast<int*>` tells the C++ compiler: "I know this looks like a pointer to a character, but I want you to treat it as a pointer to an integer." This is a powerful but potentially unsafe operation. It only works correctly if the bytes in the buffer actually represent a valid integer. The dereference operator (`*`) then reads the 4 bytes at that memory location and interprets them as an `int`.

`asString()` reads up to the first zero byte. Thus a string containing an embedded zero can be copied into the buffer in its entirety and still come back truncated. The stored length would allow a different implementation to avoid this error.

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
The switch makes the choice explicitly. If we add a fourth type, the compiler need not find every place where the programmer assumed there were three.

> #### True or false?
>
> The v007 string field constructed from `"42"` has length 3.
>
> **True.** The two characters occupy two bytes. The constructor also copies the terminating zero and counts it.

### Ownership of Fields

A row is now a sequence of owned fields. In [`Tuple`](#ch2-tuple-78-94) each part of the declaration `std::vector<std::unique_ptr<Field>>` has a separate purpose.

- `std::vector`: A vector is a dynamic array from the C++ Standard Library. It can grow and shrink at runtime, making it the perfect container for a tuple that might have three columns today and five tomorrow. It directly implements the logical idea that a tuple is an *ordered sequence* of attribute values. The first `Field` pushed into the vector corresponds to the first column of the table, the second `Field` to the second column, and so on.

- `std::unique_ptr<Field>`: This indicates that the vector doesn't store the `Field` objects themselves, but rather *pointers* to `Field` objects that have been allocated on the heap. This is a common and efficient design pattern. Storing large objects directly in a vector can lead to expensive copying when the vector needs to resize. Storing pointers is cheap, as only the pointer (typically 8 bytes) is copied. The `unique_ptr` part is crucial for memory management. It establishes a clear ownership model: the `Tuple` *owns* the `Field`s it contains. When a `Tuple` object is destroyed, its destructor will automatically trigger the destructors of all the `unique_ptr`s in its vector. Each `unique_ptr`, in turn, will deallocate the memory for the `Field` object it points to. This mechanism completely prevents memory leaks without requiring any manual `delete` calls.

The `addField` method shows this ownership model in action. Its parameter is `std::unique_ptr<Field> field`, meaning it accepts an owning pointer to a `Field`. The line `fields.push_back(std::move(field))` then *moves* this ownership from the `field` parameter into the `fields` vector. After this call, the original `field` pointer that was passed in becomes null; the `Tuple` is now the sole owner of that `Field` object. This use of C++ move semantics is highly efficient, as it avoids any memory allocation or copying, simply transferring the responsibility for an existing memory block.

We can permute the columns by permuting the calls to `addField`. A client that looks up the amount by position must be told of the change.

### Construction of a Tuple

The [`insert` procedure](#ch2-buzzdb-insert-108-126) accepts two integers and constructs a row of four fields. Two of them have the same values on every call. Follow the ownership of the row and its fields separately.

On [line 109](#ch2-buzzdb-insert-108-126), `newTuple` owns an empty tuple.

The next four allocations supply its fields:

```cpp
auto key_field = std::make_unique<Field>(key);
auto value_field = std::make_unique<Field>(value);
auto float_field = std::make_unique<Field>(132.04f);
auto string_field = std::make_unique<Field>("buzzdb");
```

Next, the code constructs the individual values that will make up the tuple. Four separate `Field` objects are created on the heap, again using `std::make_unique`. Each call invokes a different `Field` constructor:
- `key_field` becomes a `Field` of type `INT`.
- `value_field` also becomes a `Field` of type `INT`.
- `float_field` becomes a `Field` of type `FLOAT`.
- `string_field` becomes a `Field` of type `STRING`.

At this point none of the four fields belongs to the tuple. There are also four byte arrays, one owned by each field.

Consider the first of the [four transfers](#ch2-buzzdb-insert-108-126), `newTuple->addField(std::move(key_field))`.
1. `std::move(key_field)` casts the `key_field` smart pointer into a form that can be "moved from."
2. The `addField` method's `push_back` call takes ownership of the `Field` object that `key_field` was pointing to.
3. The `Tuple`'s `fields` vector now contains one element: a `unique_ptr` pointing to the integer `Field`.
4. The `key_field` smart pointer in the `insert` method is now null; it has given up ownership.

After all four calls, the `newTuple` object is fully populated. It now owns four `Field` objects, arranged in a specific order within its vector, representing a complete row: `(INT, INT, FLOAT, STRING)`.

Finally, the line `table.push_back(std::move(newTuple))` performs one last ownership transfer, moving the entire completed `Tuple` into the database's main `table` storage (which is likely a `std::vector<std::unique_ptr<Tuple>>`).

The table now owns the tuple. The index on line 125 still takes just the original two integers. A change in the representation of a row need not affect an index on a subset of its fields.

#### Check Your Understanding

1. **Extending the Model:** Suppose you wanted to add support for a `BOOLEAN` data type to BuzzDB. What specific changes would you need to make to the `Field` class? List the methods you would add or modify.
2. **Memory Layout:** Why is the `data_length` member essential for the `STRING` type but merely a convenience for the `INT` type? Could the system function for integers without it?
3. **Ownership:** In the `BuzzDB::insert` method, after the line `newTuple->addField(std::move(key_field));` is executed, what is the state of the `key_field` variable? Is it safe to use it, for example, by calling `key_field->print()`? Why or why not?
4. **Design Trade-offs:** Storing `Field`s via `std::unique_ptr` (on the heap) is flexible but introduces some overhead (memory for the pointer, potential for slower access due to cache misses). What might be an alternative design for storing `Field`s within a `Tuple` that could be more memory-efficient, especially for small, fixed-size types? What would be the disadvantages of that alternative?

It is possible to count the bytes in the four values without knowing how much memory the entire object occupies. The distinction matters in the next calculation.

## Records and Pages

Suppose we give each page a budget of 4,096 bytes. To decide whether a row fits, we must first say which bytes we propose to count. In particular, `sizeof(Tuple)` can be the same for a tuple containing a two-letter name and one containing a hundred-letter name.

#### `Page` in `10-buzzdb.cpp:147-171` <a id="ch2-page-147-171"></a>

`addTuple` sums the field lengths. It does not count the vector, the pointers, the separate allocations or the characters needed to print the row.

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

The page constrains the amount of data we propose to handle as a unit. The representation in memory and the representation used for transfer need not occupy the same number of bytes.

### The Unit of Transfer

An application may request one byte. A file system can satisfy the request from memory or arrange a transfer that brings in many more bytes. If the next request is for a neighbor, those extra bytes may be useful. If the next request is for a different file, we may have paid to read bytes we shall never examine.

A DBMS chooses its own unit of transfer, the **page**. On a miss it normally obtains a page containing the wanted record and retains the page in a buffer. Neither a call to read one record nor a call to read one page implies exactly one device operation.

The size of a page is one of the most important configuration parameters in a database system, typically set to a multiple of the operating system's block size, such as 4 KB, 8 KB, or 16 KB. This choice represents a trade-off.
* **Larger pages** are better for "scan-heavy" workloads, where queries need to read many consecutive tuples. Reading a 16 KB page is only marginally more expensive than reading a 4 KB page, but it yields four times the data, making sequential scans much faster.
* **Smaller pages** can be more efficient for "lookup-heavy" workloads, where queries access only a single, small tuple at a time. Reading a large 16 KB page just to access a 50-byte record wastes memory, network bandwidth (in a distributed system), and I/O throughput.

An argument for a particular page size therefore has to say something about which records will be wanted together.

### Page Capacity in BuzzDB

The [declaration in v010](#ch2-page-147-171) keeps two pieces of state:
1. `tuples`: A `std::vector` of `std::unique_ptr<Tuple>`. This is the core of the page's data. It holds all the tuple objects that currently reside on this page. The use of `std::unique_ptr` is significant; it indicates that the `Page` object has exclusive ownership of the `Tuple` objects. When a `Page` is destroyed, all the tuples it contains are automatically deallocated.
2. `used_size`: A `size_t` counter that tracks the total number of bytes occupied by the tuple data on the page. This simple integer is the basis for the page's space management logic.

The limit `PAGE_SIZE` is 4,096 bytes here. The program compares this limit with its account of field data. It does not allocate a contiguous 4,096-byte region for the page.

### Admission of a Tuple

The [test in `addTuple`](#ch2-page-147-171) precedes the transfer of ownership.

**Step 1: Calculate Tuple Size.** The method first determines how much space the new tuple requires. It iterates through each `Field` within the `Tuple` and sums their `data_length` values. This approach naturally handles tuples with variable-sized fields, such as strings. A tuple representing a user with a short name like "Jo" will consume less space than one for a user named "Maximilian," and this calculation correctly captures that difference.

**Step 2: Check for Space.** This is the gatekeeper logic. The core of the decision is the simple but crucial condition: `used_size + tuple_size > PAGE_SIZE`. The method checks if the currently occupied space (`used_size`) plus the size of the new tuple (`tuple_size`) would exceed the page's capacity. If it would, the operation is rejected, the method returns `false`, and the page remains unchanged.

**Step 3: Add and Update.** If the tuple fits, it is moved into the page's `tuples` vector. The `std::move` is an efficiency detail, transferring ownership of the tuple object into the vector without a costly copy. Immediately after, the `used_size` counter is increased by `tuple_size`, ensuring the page's metadata accurately reflects its new state. The method then returns `true` to signal success.

The vector holds pointers. The object to which a pointer refers need not be next to the object referred to by its neighbor. In particular, `used_size` is a sum, not the address at which to put the next tuple.

Suppose that A accounts for 42 bytes and B for 80.

```lab tuples 2
Page of tuple pointers
Vector index | 0 | 1 | 2
Points to | [A] | [B] | -
Payload bytes | 42 | 80 | -
Used: 122 bytes
Available: 3974 bytes
```

There are 3,974 bytes left in the budget. A tuple of exactly this size would be admitted, since the test rejects a sum greater than 4,096, not one equal to it. Let C account for 50 bytes instead. Inserting C and then deleting A leaves the following page.

```lab tuples 4
Page of tuple pointers
Vector index | 0 | 1 | 2
Points to | [B] | [C] | -
Payload bytes | 80 | 50 | -
Used: 130 bytes
Available: 3966 bytes
```

B has changed its index from 1 to 0 without changing its address. A reference to position 1 now designates C. Chapter 3 takes up the problem of naming a record independently of its position in a vector.

> #### True or false?
>
> If the fields of a tuple bring `used_size` to exactly `PAGE_SIZE`, v010 rejects the tuple.
>
> **False.** The test rejects a sum greater than the limit. Equality leaves no room for another byte, which is permissible.

### Estimating the Number of Records

For records of a fixed size the capacity is the integer quotient of the usable space and the record size. If we know only the mean size, we can estimate the capacity:

`Number of Tuples per Page ≈ PAGE_SIZE / Average Tuple Size`

The "approximately" symbol is important here. This formula provides a good first-order estimate, but it ignores a few sources of overhead that consume space on the page:

1. **Page Header:** Every page needs some metadata to manage its contents. In BuzzDB, this is just the `used_size` counter, but in commercial systems, the page header can be much larger, containing information like transaction IDs, log sequence numbers, and pointers for organizing pages into a larger data structure (like a B-Tree). This header space is unavailable for storing tuples.
2. **Tuple Overhead:** Each tuple may also have its own metadata, such as a null bitmap (to track which fields are `NULL`) or offsets to variable-length fields. BuzzDB's current model is simple, but this overhead is common in practice.
3. **Internal Fragmentation:** This occurs when the remaining free space on a page is smaller than the size of any new tuple that needs to be inserted. For example, if a page has 30 bytes of free space left, but the smallest possible tuple for the table is 40 bytes, that 30-byte sliver is effectively wasted.

Apply this to a practical example.

#### A Page of User Profiles

A BuzzDB table stores user profiles with the following schema:
* `user_id`: 4-byte integer
* `username`: 30-byte string
* `created_at`: 8-byte floating-point number (representing a timestamp)

Our system is configured with a `PAGE_SIZE` of 4096 bytes. For this first calculation, we will ignore all header overhead, just as the simple `addTuple` implementation in v010 does.

First, we calculate the size of a single user profile tuple:
`Tuple Size = size(user_id) + size(username) + size(created_at)`
`Tuple Size = 4 bytes + 30 bytes + 8 bytes = 42 bytes`

Next, we can determine how many of these 42-byte tuples can fit into a 4096-byte page:
`Number of Tuples = floor(PAGE_SIZE / Tuple Size)`
`Number of Tuples = floor(4096 / 42) = floor(97.523...) = 97`

So, a single page can hold 97 user profile tuples. After 97 tuples have been inserted, the page will be full. Consider how much space is used:
`Used Space = 97 tuples * 42 bytes/tuple = 4074 bytes`

The remaining space on the page is:
`Wasted Space = 4096 bytes - 4074 bytes = 22 bytes`

This 22-byte remnant is an example of internal fragmentation. It's too small to hold another 42-byte tuple, so it goes unused.

Make the scenario more realistic by introducing a 24-byte page header. This header space is reserved at the beginning of each page and cannot be used for tuple data. The available space for tuples is now `4096 - 24 = 4072` bytes.

Recalculating with this overhead:
`Number of Tuples = floor(Available Space / Tuple Size)`
`Number of Tuples = floor(4072 / 42) = floor(96.952...) = 96`

The header took 24 bytes. There were already 22 bytes left over, so a header of 22 bytes would have cost no records at all. A header of 23 would have cost one.

> #### Check Your Understanding
>
> 1.  A `products` table stores an 8-byte integer `product_id`, a 120-byte string `name`, and a 4-byte float `price`. Your BuzzDB instance is configured with a `PAGE_SIZE` of 8192 bytes and uses a 32-byte page header for its own metadata. How many complete product tuples can fit on a single page?
> 2.  After the page from the previous question is completely full, how much space is wasted due to internal fragmentation?
> 3.  If the `name` field were changed to be a variable-length string with an *average* length of 40 bytes instead of a fixed 120 bytes, how would that affect your capacity calculation? What new challenges does this variability introduce for the database system?

So far we have estimated capacity. To find the length of the file written by this particular program we must examine the writer.

## Serialization

Writing the bytes occupied by `Tuple` would preserve a vector's bookkeeping, including addresses in the current process. A reader in another process has no reason to find the fields at those addresses. **Serialization** specifies what the writer must put in the file so that the reader can construct a new object with the intended values.

#### `Field::serialize, Field::deserialize` in `10-buzzdb.cpp:68-93` <a id="ch2-field-serialize-field-deserializ-68-93"></a>

The writer supplies a tag, a length and a value. The reader takes the length from the stream but never uses it to delimit the value.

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

The field count tells the reader how often to call `Field::deserialize`.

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

The page starts with a tuple count. Each tuple in turn supplies its own field count.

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

There are two reads but only one write. The deletion on line 308 changes the result of the first read.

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

We can determine the format by following the output operations, without making any assumptions about where the C++ objects reside.

### The Text Format

For example, a four-byte integer with value 7 takes one digit to print. The integer 70000 takes five. The length written for each is four.

The [`Field::serialize` (lines 68-75)](#ch2-field-serialize-field-deserializ-68-93) method is responsible for converting a single typed value into a string representation.

When called, this method writes three pieces of information to the output stream `out`, separated by spaces:
1. `type`: An integer representing the data type (`INT`, `STRING`, or `FLOAT`).
2. `data_length`: The size of the data in bytes.
3. The value itself, converted to a textual representation.

The casts recover numeric values for formatted output. The stream receives digits, not copies of the numeric buffers.

[`Tuple::serialize`](#ch2-tuple-serialize-tuple-deserializ-120-134) writes the field count followed by these descriptions.

Given valid fields we need no special marker for the last one. We have the count.

Finally, the `Page::write` method scales this pattern up one more level. A page is a collection of tuples, so its on-disk format consists of the number of tuples followed by the serialized representation of each tuple, one per line ([lines 190-199](#ch2-page-write-page-deserialize-190-219)).

The newline after a tuple is convenient for a person inspecting the file. Formatted extraction treats it like a space.

#### Encoding a Student Record

Take a row containing student number 42, the name `Zoe` and a grade average of 3.9. In `10-buzzdb.cpp` the declaration `enum FieldType { INT, FLOAT, STRING };` assigns the codes 0, 1 and 2 in that order. Assume four-byte integers and floats.

| Item | Text written | Reason |
| :--- | :--- | :--- |
| Field count | `3` | Three values follow |
| Student number | `0 4 42` | Four bytes in memory, two digits in the file |
| Name | `2 4 Zoe` | Three characters and a terminating zero in memory |
| Grade average | `1 4 3.9` | Formatted output of a float |

The tuple reads `3 0 4 42 2 4 Zoe 1 4 3.9`. The three lengths happen to be equal. This tells us very little about where one printed field ends and the next begins.

### Reconstruction of a Tuple

A `static` member function can construct an object without being given one to start with. The three readers use this convention.

The entry point is [`Page::deserialize` (lines 203-218)](#ch2-page-write-page-deserialize-190-219), which takes a filename as input.

The logic mirrors `Page::write`. It opens the file, creates a new, empty `Page` object, and reads the first number it finds—the tuple count. It then enters a loop, running exactly `tupleCount` times. In each iteration, it calls `Tuple::deserialize` to read one line from the file and construct a complete `Tuple` object, which is then added to the new page.

The [`Tuple::deserialize` (lines 127-133)](#ch2-tuple-serialize-tuple-deserializ-120-134) method continues this delegation.

It creates an empty `Tuple`, reads the field count from the stream, and then loops that many times. Inside the loop, it calls `Field::deserialize` to create each field, adding the result to its `fields` vector.

Finally, [`Field::deserialize` (lines 79-92)](#ch2-field-serialize-field-deserializ-68-93) does the low-level work of parsing the type, length, and value for a single field.

In the example the first `3` directs the tuple reader to call the field reader three times. The first call reads the tag 0 and the length 4. It then reads 42 as an integer. The second call reads 2, 4 and the word `Zoe`. The third reads 1, 4 and the floating-point value 3.9. Each constructor computes a fresh length from the value supplied to it.

Change `Zoe` to `Zoe Lin`. The writer now supplies the length 8. The reader still stops at the first space. On the third call the reader expects an integer tag and finds `Lin`. We have supplied enough information to locate the end of the name and chosen an operation that disregards it.

A different agreement would be to write a byte count for the encoded string, consume exactly one separator, and read exactly that many bytes. The writer and reader must agree on whether the terminating zero is included. Floating-point output presents a separate issue: the default number of printed digits need not distinguish two neighboring values.

### Two Copies of a Page

In [`main`](#ch2-main-299-312) let the original page contain three tuples, A, B and C. Assume each can be read back correctly.

| Line | Operation | Contents of `page.dat` | Result in memory |
| :--- | :--- | :--- | :--- |
| 302 | Write `db.page` | A, B, C | `db.page`: A, B, C |
| 305 | Read into `loadedPage` | A, B, C | A, B, C |
| 308 | Delete tuple 0 from `loadedPage` | A, B, C | B, C |
| 311 | Read into `loadedPage2` | A, B, C | A, B, C |

All three objects can exist at the same time. No two need agree after a change to one of them. If we wish to retain the deletion, the page to write is `loadedPage`. Writing `db.page` again, though it has the right filename, will faithfully restore A.

The buffer manager of Chapter 5 has to keep track of which copy is current. The additional question of which changes should survive a crash belongs to recovery.

---

#### Check Your Understanding

1. **Making Changes Stick:** What single line of code could you add after line 308 (`loadedPage->deleteTuple(0);`) to ensure that the `loadedPage2` object is created without the deleted tuple?

2. **Object Independence:** Suppose that after line 302, we added the line `db.page.deleteTuple(1);`. Would the `loadedPage` object created on line 305 reflect this deletion? Why or why not?

3. **Format Design:** BuzzDB's text format writes the length of each field (e.g., `4` for an `int`) but the `deserialize` function doesn't seem to use it. Why might it be a good idea to include it in the format anyway? What kind of `Field` type would absolutely require a length prefix to be deserialized correctly?

## Schemas and Data Independence

A user asks for the student with the highest grade average. A change from text to binary ought not to alter the answer. A change in the rule for computing a grade average quite possibly should. We need to distinguish two kinds of change.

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

### Physical, Logical, and External Schemas

Database designers often think about a system's architecture in three layers of abstraction, each providing a different view of the data. This is sometimes called the "three-schema architecture."

1. **The Physical Level:** This is the lowest level, describing *how* the data is actually stored. It deals with files, byte ordering, record layouts on a disk page, and the data structures used to manage storage. In BuzzDB, our physical model is defined by the `Page` class and its serialization format. When `Page::write` creates a text file with a tuple count on the first line followed by newline-separated records, it is implementing a specific physical schema. The choice of `PAGE_SIZE`, the decision to use text instead of a binary format, and the file naming convention are all physical-level concerns.

2. **The Logical Level:** This level sits above the physical level and describes *what* data is stored in the database and what relationships exist among that data. It abstracts away the messy details of file pointers and byte layouts. Instead, it presents the data in terms of a well-defined *data model*, such as the relational model (tables, columns, and rows), a graph model, or a document model. For BuzzDB, our logical model is composed of the `Tuple` and `Field` classes. A programmer writing a query operates at this level, thinking about a collection of `Tuple` objects, each with a set of `Field`s of a certain type, without needing to know how those objects are packed into a `Page` or written to disk.

3. **External level.** A particular application may see only a student's name and course registrations. The registrar may see grades as well. The two views need not correspond to separate stored copies.

An application may ask for a student's name without specifying either a field offset or a file. The following three descriptions of the request belong to different levels.

```scheme route
Application | Tuple | File
Student name | String field | Text in page.dat
```

Changing the file format need not change the request. Changing the meaning of the name may do so.

### Relations and Their Representation

The relational model gives names to several distinctions that the C++ declarations leave implicit.

- **Relation:** In the formal model, a relation is a set of tuples. In practice, we call this a **table**. In BuzzDB, a table is represented by a collection of `Page` objects on disk. When loaded into memory, the data from a page is available as a `std::vector<std::unique_ptr<Tuple>>`. This vector is our in-memory representation of a (part of a) relation.

- **Tuple:** This is a single record, or **row**, in a table. This maps directly to our `Tuple` class, which acts as a container for a set of related values.

- **Attribute:** This is a named **column** of a relation. Each attribute has a specific data type, or **domain**. In BuzzDB, an attribute is represented by a `Field` object within a `Tuple`. The domain is enforced by our `FieldType` enum, which currently allows for `INTEGER` and `TEXT` fields.

- **Schema:** The schema of a relation is its name, along with the name and domain of each of its attributes. For example, a `Students` relation might have the schema `(student_id: INTEGER, student_name: TEXT, gpa: REAL)`.

Here is where BuzzDB reveals its simplicity. It has no formal, declarative way to define a schema. Consider the very first version of our [`Tuple` (Chapter 1, lines 12-15)](../chapter01/chapter.md#ch1-tuple-12-16) class.

In this early implementation, the schema was hardcoded directly into the C++ `struct` definition. Every tuple in the entire database was forced to have exactly two integer fields named `key` and `value`. This is extremely rigid. If we wanted to store student names, we would have had to change the C++ code and recompile the entire database system.

The later vector removes the restriction on the number of fields. The following code constructs one student row.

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
| Domain (Type) | `FieldType` supplies storage types (`INT`, `FLOAT`, `STRING`); a domain may be more restrictive |
| Schema                | Implicitly defined by application code construction |

### Physical Data Independence

The most immediate and practical benefit of separating the logical and physical levels is **physical data independence**. This is a core property of a database system that allows the physical schema to be changed without requiring changes to the applications that use the database.

Consider how BuzzDB achieves a basic form of this. `Page::write` in v010 starts with the tuple count. Each tuple then writes its field count, followed by the type, length, and value of each field, separated by spaces. With four-byte integers, our two students look like this on disk:

```
2
2 0 4 101 2 6 Alice
2 0 4 102 2 4 Bob
```

The 6 preceding `Alice` includes the terminating zero in memory. Only five letters are printed. There is a space after the last field and a line feed after each tuple. With single-byte characters and line feeds, the [text writer](#ch2-page-write-page-deserialize-190-219) uses 42 bytes for this page.

For comparison, consider a binary format with an eight-byte tuple count, an eight-byte field count per tuple, and a four-byte type and eight-byte length per field. Store the payloads, including the terminating zeros, without padding.

```lab encode 2
Two fields per student
Integer | 101 | 102
String | Alice | Bob
String bytes | 6 | 4
Payload: 18 bytes
v010 text: 42 bytes
Binary format: 90 bytes
```

The payloads require `4 + 6 + 4 + 4 = 18` bytes. The binary representation adds `8 + 2 * 8 + 4 * 12 = 72` bytes. Changing 101 to 100001 increases the text by three bytes but leaves both other counts alone. Binary notation by itself is no guarantee of economy.

The binary format is an alternative, not the one used in v010. To adopt it we would have to change both writer and reader and make provision for existing files. A procedure that computes the largest student number from the reconstructed tuples requires no change. This is an instance of **physical data independence**.

#### Check Your Understanding

1. Suppose you are tasked with changing BuzzDB's on-disk format from space-separated text to JSON. For example, a tuple `(101, "Alice")` would be stored as `{"fields": [{"type": "INTEGER", "value": 101}, {"type": "TEXT", "value": "Alice"}]}`. Which specific C++ methods would you need to modify? Would a function that calculates the sum of all integer fields in a page need to be changed? Explain your reasoning in terms of data independence.
2. Imagine you want to add compression to your page storage. When `Page::write` is called, it should first serialize the page's content to an in-memory buffer (using the existing text format) and then use a library like zlib to compress that buffer before writing it to the file. `Page::deserialize` would do the reverse. Is this change an example of modifying the physical or logical schema? Why?

### The Role of the Catalog

There is a limit to the independence obtained so far. BuzzDB can read the type of the third field in a particular row. It cannot consult a table definition to find out whether the row should have a third field.

**A Declarative Schema and System Catalog:** As we noted, BuzzDB's schema is implicit and enforced only by convention in the application code. This is fragile. A real database needs a way to formally declare the schema using a Data Definition Language (DDL). A command like `CREATE TABLE Students (id INTEGER, name TEXT)` would not just be a comment; it would be an instruction to the database to store this definition in a special set of internal tables called the **system catalog** (or data dictionary). The catalog is data about the data (metadata). The database would then use the catalog to validate all incoming data. If an application tried to insert a student tuple with three fields, the database would reject it as a schema violation.

**Integrity Constraints:** The relational model is not just about structure; it's also about integrity. A schema can include constraints, such as declaring a column to be a **primary key**, which enforces that its value must be unique and not null for every tuple in the relation. Another crucial constraint is a **foreign key**, which enforces referential integrity between two tables (e.g., ensuring that every `course_id` in an `Enrollments` table corresponds to a valid `id` in the `Courses` table). BuzzDB currently has no mechanisms for defining or enforcing these rules.

**More Complete Data Independence:** While we have physical data independence, we have very little **logical data independence**. This is the ability to change the logical schema without breaking applications. For example, what if we wanted to split the `Students` table into two new tables, `StudentInfo` and `StudentGrades`? In a mature DBMS, we could create a `VIEW` named `Students` that joins these two tables back together, making the change transparent to old applications that still expect the original schema. BuzzDB lacks any such view mechanism.

**Storage and Buffer Management:** For the moment our whole table fits on one page. `Page::write` can save it and `Page::deserialize` can bring it back. The first time a tuple won't fit, we'll need another page, and we'll have to be able to find either one again. A storage manager keeps track of pages in a file. A **buffer manager** keeps a selection of them in memory.

The file of v010 contains one page. If it held a thousand pages in this format, finding the last one would require us to parse the first 999 or to have saved their lengths or positions. Chapter 3 considers the cost of this apparently minor omission.

## Key Terms

### Schemas and Types

**Schema.** The names, types, and constraints that describe a collection of rows. A row can satisfy the schema without using the same number of bytes as its neighbor.

**Field.** One typed value. BuzzDB's [`Field`](#ch2-field-16-40) carries enough information to distinguish the string `42` from the integer 42.

**Tuple.** An ordered collection of fields. Swapping two fields of the same type can change the meaning of a tuple without causing a type error.

**Physical data independence.** The freedom to change how rows are stored without changing the logical interface that applications use.

### Serialization and Persistence

**Serialization.** Encoding a value as a sequence of bytes. [`Tuple::serialize`](#ch2-tuple-serialize-tuple-deserializ-120-134) delegates the representation of each value to the field.

**Round trip.** Writing a value and reading it back. A successful round trip preserves the intended value and type, even if the new object lives at a different address.

**Ownership.** Responsibility for keeping an object alive and eventually releasing it. A pointer can transfer ownership inside one process; its numerical address is no recipe for rebuilding a row tomorrow.

## Exercises

### Spaces in a Field

Send the string `North Hall` followed by the integer 7 through [the field writer and reader](#ch2-field-serialize-field-deserializ-68-93). Assume ordinary whitespace-delimited stream extraction.

1. What string does the reader construct? Which token does the next attempt to read a type encounter?
2. The writer already emits a length. Describe a reader that uses a byte count, including how it handles the separator and whether the count includes a terminator.

### Room Numbers as Strings

The registrar imports room codes `007` and `7` as integers. A second file has a separate row for each code.

1. Can adding leading zeros at display time recover the distinction? Give two inputs that prove your answer.
2. Specify a schema and two round-trip tests that preserve the registrar's meaning. Include a test that would pass for integers but miss this bug.

### Adding a Column

On Monday a stored tuple has an ID and a name. On Tuesday the application adds an optional office number. Old tuples must remain readable, and office zero is valid.

1. Using [the tuple format](#ch2-tuple-serialize-tuple-deserializ-120-134), describe how a reader could distinguish a missing last field from a present zero without rewriting Monday's rows.
2. Would the same rule work if the new field went between the old ones? Say what the reader would need to know.

### Cumulative Problem: Product numbers with leading zeros

A store distinguishes products `07` and `7`. It sends a sale of each to the program of Chapter 1.

1. Trace the two keys from integer input to the printed totals. Identify the first operation that loses the distinction.
2. Specify a representation for the input, the tuple and the index that preserves it. Give a test that would detect a loss on writing and reading a page.

## Recommended Papers

### Chen on Entities and Relationships

[The Entity-Relationship Model: Toward a Unified View of Data](https://doi.org/10.1145/320434.320440)

Peter P. Chen. *ACM Transactions on Database Systems*, 1976.

Two buildings may each have a room 007. The pair consisting of a building and a room number identifies a room. Its street address ordinarily belongs to the building. This distinction affects which facts must be changed when the street is renamed.

### Storage by Attribute

[A Decomposition Storage Model](https://doi.org/10.1145/318898.318923)

George P. Copeland and Setrag Khoshafian. *SIGMOD*, 1985.

A decomposition can store the student numbers separately from the names. It must preserve their correspondence. Sorting one column alone preserves every value and can change every answer.
