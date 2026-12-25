# Chapter 1: What a Database System Does

BuzzDB begins as a short C++ program that adds up sales. Even a report this small gives us a reason to separate the data from the program that uses it.

## Introduction: The Problem with Plain Files

On the first day of business, our store made seven sales. Two were for product 1, one for product 2, three for product 3, and one for product 4. We'd like a report with one line per product showing how much it earned.

Here's the entire sales department at work inside `main`.

#### `main` in `01-buzzdb.cpp:43-57` <a id="ch1-main-43-57"></a>

The two arguments to `insert` are the product number and the amount of the sale. Product 1 should bring in 300.

```cpp {46-52}
43	int main() {
44	    BuzzDB db;
45	
46	    db.insert(1, 100);
47	    db.insert(1, 200);
48	    db.insert(2, 50);
49	    db.insert(3, 200);
50	    db.insert(3, 200);
51	    db.insert(3, 100);
52	    db.insert(4, 500);
53	    
54	    db.selectGroupBySum();
55	
56	    return 0;
57	}
```

The report has one peculiar requirement. To enter the eighth sale, the cashier needs a C++ compiler.

We can spare the cashier some trouble by putting the sales in a text file, one pair of numbers per line. The file will still be there when the program finishes, and tomorrow we can run the same program on a different day's sales. That's a modest but useful form of **persistence**.

In the second version of BuzzDB, the seven calls to `insert` have given way to a loop over `output.txt`.

#### `main` in `02-buzzdb.cpp:45-63` <a id="ch1-main-45-63"></a>

In v002, `main` reads a pair of integers from `output.txt` and calls `db.insert` once for each pair. The loop stays the same whether we have seven sales or seven million.

```cpp {55-58}
45	int main() {
46	    BuzzDB db;
47	
48	    std::ifstream inputFile("output.txt");
49	
50	    if (!inputFile) {
51	        std::cerr << "Unable to open file" << std::endl;
52	        return 1;
53	    }
54	
55	    int field1, field2;
56	    while (inputFile >> field1 >> field2) {
57	        db.insert(field1, field2);
58	    }
59	    
60	    db.selectGroupBySum();
61	
62	    return 0;
63	}
```

This is a significant improvement. Now, the same compiled program can analyze any number of different datasets. We just need to provide a different `output.txt` file. We can share the data file with colleagues, back it up, or generate it with a different tool. We have successfully decoupled our logic from our data. This seems like a complete solution. But as we will see, this simple, intuitive step of moving data into a plain file opens a Pandora's box of difficult new problems. The application has solved the persistence problem only to inherit a host of new, complex responsibilities that have little to do with its original goal of analyzing sales data.

### From a Program's Memory to a File

Let's look more closely at the transition from BuzzDB v001 to v002. The first version is a hermetically sealed unit. The data's lifecycle is tied completely to a single run of the `main` function. When the program starts, the `BuzzDB` object `db` is created. A series of `insert` calls populate it with data that exists only in the computer's RAM. The `selectGroupBySum` function runs, prints its output, and then the `main` function returns. At that moment, the `db` object is destroyed, and all the data it held is gone forever.

The key takeaway is that the program and the data are one and the same. To change the data is to change the program.

BuzzDB v002 breaks this seal. The line `std::ifstream inputFile("output.txt");` is the critical change. The program now has a dependency on an external resource managed by the operating system. It reaches out, opens a named file, and begins reading. The `while (inputFile >> field1 >> field2)` loop is a simple parser. It assumes that the file contains pairs of integers separated by whitespace. For each pair it successfully reads, it calls `db.insert(field1, field2)`, populating the in-memory `db` object just as the first version did.

The logic inside the `BuzzDB` class itself hasn't changed at all. The `insert` and `selectGroupBySum` methods are identical. The only difference is the *source* of the data. This is a powerful idea. We've created a clean separation of concerns: the `BuzzDB` class is responsible for data structures and algorithms for analysis, while the `main` function is responsible for I/O—getting the data from the outside world into the `BuzzDB` object.

This change makes the tool vastly more flexible. We can now prepare our sales data in a simple text file:

```text
# output.txt
1 100
1 200
2 50
3 200
3 200
3 100
4 500
```

We can run our analysis program, and it will correctly load this data and produce a result. If we get a new batch of sales, we can simply replace the contents of `output.txt` and run the exact same program again to get an updated analysis.

This file-based approach is common. Many command-line tools, scripts, and simple applications work this way. Configuration files, logs, and data files like CSVs (Comma-Separated Values) are fixtures of modern computing. For single-user, single-task scenarios, this can be a perfectly adequate solution.

However, the moment the context gets more complicated, this simple approach begins to break down in subtle and catastrophic ways. What happens when the data is not just for one person's analysis, but is a shared, central resource for a team or a company? What happens when multiple programs—or multiple copies of the same program—need to read and *write* to the same file at the same time? The application developer, who just wanted to analyze some data, is now faced with the daunting task of defending their simple text file from chaos.

### What Could Go Wrong?

By moving data into a shared file like `output.txt`, we've made the file a shared resource. And when multiple independent processes try to access a shared resource without coordination, things inevitably go wrong. Let's imagine our simple sales analysis tool becomes popular within our small company. Two employees, Alice and Bob, both need to use it. The `output.txt` file is placed on a shared network drive so they can both access the latest sales data.

Suddenly, a host of potential disasters appear.

**Concurrency and Data Corruption**

What happens if Alice runs the program to generate a sales report at the exact same moment Bob's data-entry script is running to add a new sale to `output.txt`?

Let's say a single record in our file is a line of text like `4 500\n`. Writing this line to the file is not an instantaneous, atomic event. The operating system may write it in smaller chunks. It might first write `4 `, then get interrupted to give Bob's process some CPU time, and only later resume to write `500\n`.

Now, imagine Alice's analysis program is reading the file at that exact moment. It might read the `4 ` from the partially written line, but before it can read the next number, Bob's script runs and writes a completely new line, say `5 150\n`. When Alice's program resumes, it might see the `5` from Bob's line. Her program would then try to process a nonsensical record of `4 5`, leading to incorrect results or a crash. This is a classic **race condition**, where the outcome of an operation depends on the unpredictable timing of concurrent events.

The situation is even worse if both processes are trying to write. Imagine a "lost update" scenario. Let's say our program has a feature to update a record.
1.  Alice's program reads the entire `output.txt` file into memory.
2.  Bob's program also reads the entire `output.txt` file into memory.
3.  Alice's program updates the record for product `3` in its memory and writes the *entire file* back to disk.
4.  A moment later, Bob's program, which is still working with the *original* data it read in step 2, updates the record for product `4` in its memory and writes the entire file back to disk.

Bob's write operation has just completely overwritten Alice's change. Alice's update is lost forever, and she has no idea it happened.

**Data Integrity and Consistency**

The file-based approach also forces every application to be its own gatekeeper for data quality. Suppose a user types `1 20O` into `output.txt`, with the letter 'O' in place of the last zero. What does BuzzDB v002 insert? The rather plausible-looking pair `(1, 20)`. Integer extraction stops at the `O`, leaving it in the stream. The *next* attempt to read `field1` fails, and the loop quietly ends. We've managed to get one sale wrong and lose the rest of the day's sales in a single keystroke.

To make the program robust, the developer must add defensive code to validate every single piece of data read from the file.
- Is the line in the correct format?
- Does it contain the right number of fields?
- Are the fields of the correct type (e.g., integers, not strings)?

Furthermore, applications often have business rules, or **integrity constraints**, that the data must follow. For example, the first number might be a Product ID that must correspond to an actual product in our inventory. The second number might be a quantity sold, which cannot be negative.

A plain text file has no way to enforce these rules. The rules only exist in the minds of the developers. Every single program that interacts with `output.txt` must re-implement the same validation logic. If a developer on a new project forgets to check for negative quantities and their program writes `-50` to the file, they have now corrupted the data for every other program that uses it. The data is no longer a reliable source of truth.

**Crash Recovery**

Programs crash. Power outages happen. What happens if our application is in the middle of writing a new, updated version of `output.txt` and the server it's running on loses power? It's very likely that the file on disk will be left in a corrupted, half-written state. The original version is gone, and the new version is incomplete. The next time any program tries to read it, it will fail. There is no simple way to ensure that a multi-step update to a file is **atomic**—that it either completes entirely or has no effect at all.

This collection of problems—uncontrolled concurrency, lack of integrity enforcement, and vulnerability to crashes—demonstrates that a raw file on disk is a fragile foundation for reliable data management. The simple act of sharing a file creates a complex coordination problem. We can visualize the chaos like this:

```
   Application A        Application B        Application C
 (Sales Reporting)    (Data Entry Script)   (Inventory Check)
         \                   |                   /
          \                  |                  /
           \                 |                 /
            v                v                v
          +---------------------------------------+
          |              output.txt               |
          +---------------------------------------+
              ^                               ^
              |                               |
      Race Conditions!                 Lost Updates!
      Inconsistent Reads!              Corrupted Writes!
```

Each application directly manipulates the shared file, leading to a tangle of uncoordinated interactions. The solution is not to make each application smarter and more defensive. That would lead to a massive duplication of complex, error-prone logic. The solution is to introduce a new component, a trustworthy intermediary that stands between the applications and the data.

> #### Check Your Understanding
>
> Imagine the `output.txt` file used by BuzzDB v002 is placed on a shared network drive for a small company. List and describe three distinct data-corruption scenarios that could occur if two employees run a program that both reads from and writes to this file at nearly the same time.

### The Database as a System

The problems of concurrency, integrity, and recovery are not unique to our sales data scenario; they are fundamental challenges in almost any situation involving shared, persistent data. Solving them correctly is incredibly difficult. For decades, computer scientists and engineers have worked to build a comprehensive solution, and the result of that work is the **Database Management System (DBMS)**.

A DBMS is not just a library for reading and writing files, nor is it a specific file format. It is a **system**: a dedicated, long-running server process whose sole purpose is to manage data on behalf of other applications.

This architectural shift is the key. Instead of applications opening and manipulating data files directly, they communicate with the DBMS, typically over a network connection. They send requests, such as "insert this new record" or "retrieve all sales for product 4," and the DBMS handles the request. The applications themselves are never allowed to touch the underlying files where the data is stored. The DBMS becomes the exclusive, authoritative guardian of the data.

This architecture neatly solves the problems we identified:

*   **Concurrency Control:** Since all requests must go through the DBMS, it can act as a traffic cop. It can intelligently schedule and interleave operations from multiple applications to prevent race conditions and lost updates. It can make it appear as if each application has its own private, exclusive copy of the data, even when hundreds of programs are accessing it simultaneously. This property is called **isolation**.
*   **Data Integrity:** The rules about what the data should look like (e.g., a quantity must be a positive integer) are no longer scattered across application code. Instead, they are defined once and stored within the database itself as **constraints**. The DBMS then enforces these rules for *every* write operation from *every* application. Any attempt to insert invalid data is rejected, guaranteeing the quality of the data for everyone.
*   **Crash Recovery:** A DBMS uses sophisticated techniques, such as logging and careful ordering of disk writes, to ensure that operations are **atomic** and **durable**. An atomic operation is an all-or-nothing affair. A classic example is transferring money from a savings to a checking account, which involves two steps: a debit and a credit. The DBMS guarantees that either both steps complete successfully or, if a crash happens midway, neither step has any lasting effect. Durability guarantees that once the DBMS reports that a change is complete, that change will survive any subsequent system crash or power failure.

By centralizing control, the DBMS provides a powerful abstraction. It hides the messy, complex details of file manipulation, concurrency, and recovery from the application developer. The developer can now focus on their application's logic, trusting the DBMS to keep the data safe, consistent, and available.

The chaotic diagram from before is transformed into one of order and control:

```
   Application A        Application B        Application C
 (Sales Reporting)    (Data Entry Script)   (Inventory Check)
         |                   |                   |
         v                   v                   v
      +-----------------------------------------------+
      |                                               |
      |           Database Management System          |
      | (Enforces Concurrency, Integrity, Recovery)   |
      |                                               |
      +-----------------------------------------------+
                           |
                           v
                 +---------------------+
                 |   Protected Data    |
                 |       (Files)       |
                 +---------------------+
```

If BuzzDB were to continue its evolution, its next major step would not be to add more features to the `main` function. The next step would be to split it in two. The core data structures and file management logic would be moved into a server process that runs continuously. The `main` function would become a client application that connects to this server to insert and query data.

This transition from a program that manipulates files to a client that communicates with a data server is the conceptual leap that defines a database system. Having established *why* such systems are necessary, the following chapters will begin to explore *how* they are built, starting with the fundamental question of how a DBMS organizes data on disk to provide access that is not only safe but also efficient.

## Anatomy of a Tiny Database

Imagine we're building that sales-tracking application. Storing data in a simple text file, with one sale per line, seems easy at first. Maybe we use commas to separate the product ID from the sale amount. But this approach quickly becomes fragile. What if a product description contains a comma? How do we ensure every line has exactly two values? How do we enforce that the product ID and sale amount are always numbers? The file itself has no rules; the burden of interpreting the data correctly falls entirely on every piece of of code that reads it. This is a recipe for bugs and maintenance headaches.

A database system's first job is to bring order to this chaos. Instead of treating data as a loose collection of strings or bytes, it imposes a structure. It provides a way to declare, "Every record in this collection will have these specific named fields, and each field will hold a certain type of data." This declaration is called a **schema**. The schema acts as a contract, a blueprint for the data. By enforcing this contract, the database guarantees that the data is consistent and predictable, freeing the application developer from the tedious and error-prone task of parsing and validating raw text on every read.

Our first tiny database, BuzzDB, introduces this fundamental concept of structured data right away. It doesn't store raw strings in a file; it defines a precise C++ structure for each and every record it will manage. This is our first step up the ladder of abstraction, moving from a formless sea of bytes to a well-defined collection of information.

Source excerpts:

#### `Tuple` in `03-buzzdb.cpp:12-16` <a id="ch1-tuple-12-16"></a>

A `Tuple` gives each sale two fields: a product key and a value.

```cpp {14-15}
12	class Tuple {
13	public:
14	    int key;
15	    int value;
16	};
```

#### `BuzzDB` in `03-buzzdb.cpp:18-44` <a id="ch1-buzzdb-18-44"></a>

Follow a sale through `insert()`. We build a `Tuple`, append it to the table, and add its value to the list for that key.

```cpp {28-32,35-40}
18	class BuzzDB {
19	private:
20	    // a map is an ordered key-value container
21	    std::map<int, std::vector<int>> index;
22	
23	public:
24	    // a vector of Tuple structs acting as a table
25	    std::vector<Tuple> table; 
26	
27	    // insert function
28	    void insert(int key, int value) {
29	        Tuple newTuple = {key, value};
30	        table.push_back(newTuple);
31	        index[key].push_back(value);
32	    }
33	
34	    // perform a SELECT ... GROUP BY ... SUM query
35	    void selectGroupBySum() {
36	        for (auto const& pair : index) { // for each unique key
37	            int sum = 0;
38	            for (auto const& value : pair.second) {
39	                sum += value; // sum all values for the key
40	            }
41	            std::cout << "key: " << pair.first << ", sum: " << sum << '\n';
42	        }
43	    }
44	};
```

### The `Tuple`: A Structured Record

The smallest unit of structured data in BuzzDB is the `Tuple`. The name "tuple" is a formal term from mathematics and relational database theory for an ordered list of elements. In database terms, you can think of a tuple as a single **row** or **record**.

Let's look at [`Tuple` (lines 12-16)](#ch1-tuple-12-16).

This simple C++ class is our schema. It's a blueprint that dictates the structure for every single record we'll store. It makes two important declarations:

1.  **Fields (or Attributes):** Every `Tuple` will have exactly two parts: one named `key` and another named `value`. In a more general database, these would be called columns or attributes. For our sales-tracking example, `key` could represent a product ID, and `value` could represent the quantity sold in a single transaction.
2.  **Data Types:** Both `key` and `value` are declared as `int`, meaning they must be integers. The system will not allow us to store a product ID of `"apple"` or a sales quantity of `3.14`. This type enforcement is a critical feature of a database, preventing a whole class of data corruption errors.

When we create an object from this class, we get an **instance** of the schema—a concrete record holding actual data. For example, a record representing the sale of 5 units of product #101 would be a `Tuple` object in memory where `key` is `101` and `value` is `5`.

| C++ Construct | Database Concept | Sales Example |
| :--- | :--- | :--- |
| `class Tuple { ... }` | Schema / Row Type | The definition of a sales record |
| `int key;` | Attribute / Column | Product ID |
| `int value;` | Attribute / Column | Quantity Sold |
| `Tuple t = {101, 5};` | Record / Row / Tuple | A specific sale of 5 units of product 101 |

This structure is a massive improvement over a comma-separated string like `"101,5"`. With the `Tuple` class, the meaning of the data is attached to the data itself. Any part of the program that receives a `Tuple` object can access `my_tuple.key` and `my_tuple.value` without ambiguity. There's no need to parse strings, split by commas, or convert text to integers. The C++ type system, guided by our schema, handles that for us. This is the first, most fundamental layer of data abstraction a database provides.

### The `table`: A Collection of Records

A single record is useful, but a database needs to manage a *collection* of records. In the relational model, the primary container for data is the **table**. A table is simply a collection of tuples (rows) that all share the same schema. If our `Tuple` class defines the shape of a single sales record, then a table would hold all the sales records for our store.

BuzzDB implements its table with a familiar C++ data structure: a standard library vector. Inside the `BuzzDB` class, we find this declaration (see [`table`, line 25](#ch1-buzzdb-18-44)).

This line says that the `table` member is a `std::vector`, and every element inside that vector must be a `Tuple` object. This single line of code elegantly enforces the core rule of a table: homogeneity. You cannot add an integer, a string, or any other kind of object to this vector. Every single element must conform to the `Tuple` schema we defined earlier.

Let's trace how data gets into this table. The `BuzzDB` class has an [`insert` (lines 28-30)](#ch1-buzzdb-18-44) method.

When a user calls `db.insert(101, 5)`, the method first creates a `newTuple` that conforms to our schema. Then, `table.push_back(newTuple)` appends this new, structured record to the end of the vector.

If we were to execute a series of insertions, our in-memory `table` would grow. Let's visualize the state of the `table` vector after a few calls:

1.  `db.insert(101, 5);`
2.  `db.insert(205, 2);`
3.  `db.insert(101, 10);`

The `table` vector would look like this in memory:

```
table (std::vector<Tuple>)
+-------+
| index | Tuple Content
+-------+------------------+
|   0   | { key: 101, value: 5  } |
|   1   | { key: 205, value: 2  } |
|   2   | { key: 101, value: 10 } |
+-------+------------------+
```

This structure represents a database table containing three rows. Each row has the same two columns, `key` and `value`, as dictated by the `Tuple` schema. The collection of all these rows, stored in the `std::vector`, is the **instance** of the table—the actual data present at a given moment, as opposed to the schema, which is the blueprint.

By using `std::vector`, BuzzDB gets a simple, contiguous-in-memory storage layout for its table. This is a common starting point for in-memory database systems. However, as we'll see in later chapters, scanning a vector from beginning to end to find a specific record can be very slow for large tables. This performance challenge is precisely why database systems develop more sophisticated storage structures and indexes, a topic we'll get a sneak peek at next.

### The `BuzzDB` Class: An In-Memory DBMS

We've seen the building blocks: the `Tuple` for individual records and the `std::vector` for the table. But what ties them all together? What component actually *is* the database management system (DBMS)? In our tiny system, that role is played by the [`BuzzDB` (lines 18-44)](#ch1-buzzdb-18-44) class.

The `BuzzDB` class is the engine. It encapsulates the data structures that store the data and provides a public set of methods for users to interact with that data. This is a crucial design principle known as **data abstraction**. The user of the `BuzzDB` class doesn't need to know *how* the data is stored or *how* a query is executed. They only need to know about the public interface:

-   To add data, they call `insert(key, value)`.
-   To run a specific analysis, they call `selectGroupBySum()`.

The user doesn't directly manipulate the `table` vector or the `index` map. They interact with the database through its defined API. This separation is powerful. It means we could completely change the internal implementation of BuzzDB without breaking the user's code. For example, we could replace the `std::vector` with a more complex disk-based data structure, and as long as the `insert` and `selectGroupBySum` methods still work as advertised, the user's application would be unaffected.

#### The Public Interface and the Hidden Internals

Let's look closer at the components of the `BuzzDB` class.

The `public` section defines the contract with the outside world. In this version of BuzzDB, the `table` itself is public, which is a bit of a leaky abstraction—a more mature system would likely make it private and provide a `select` method to retrieve data. However, the methods `insert` and `selectGroupBySum` are classic examples of an API. They provide services: data insertion and data aggregation.

The `private` section contains the implementation details that the user doesn't and shouldn't need to worry about. Here we find an [`index` (line 21)](#ch1-buzzdb-18-44).

An **index** is a supplemental data structure that a database uses to speed up data retrieval. In this case, `std::map` provides a fast way to look up all the `value`s associated with a given `key`. Notice how the [`selectGroupBySum` (lines 35-41)](#ch1-buzzdb-18-44) method uses this index directly.

Instead of scanning the entire `table` vector, which could be very large, this function iterates through the `index`. The `index` has already pre-grouped all the values by their key. This makes calculating the sum for each group much more efficient. If we had 1 million sales records but only 100 unique products, this query would iterate through just 100 entries in the map, rather than 1 million tuples in the vector.

The [`insert` (lines 28-31)](#ch1-buzzdb-18-44) method is responsible for keeping both the table and the index in sync.

This is a perfect example of encapsulation. The complexity of maintaining the index is hidden inside the `insert` method. The user just calls `insert`, and the `BuzzDB` object handles the messy details of ensuring all internal data structures are consistent. We will dedicate entire chapters to the theory and implementation of indexing, but for now, it's enough to see it as a hidden performance optimization managed by the DBMS engine.

The `BuzzDB` class, even in this minimal form, demonstrates the core anatomy of a database system:
-   It defines a **schema** for its data (`Tuple`).
-   It organizes records conforming to that schema into a **table**.
-   It **encapsulates** the data and the logic for manipulating it, providing a clean public API and hiding the complex internal details, like indexes.

This structure—a central engine class managing collections of structured records—is the foundation upon which all database systems are built.

### Check Your Understanding

1.  **Schema Modification:** Suppose you wanted to add a `timestamp` to every record in BuzzDB to track when a sale occurred. What specific lines of code in the `Tuple` and `BuzzDB` classes would you need to change?
2.  **Data Abstraction:** The current `BuzzDB` class declares its `table` member as `public`. What is one potential problem with allowing users to directly access and modify the `table` vector? How would making it `private` and adding a `select` method improve the design?
3.  **Query Execution:** Imagine the `selectGroupBySum` method was implemented by scanning the `table` vector instead of using the `index`. Write a few sentences or a small code snippet describing how that alternative implementation would work. For a table with *N* rows and *K* unique keys (where *K* is much smaller than *N*), which approach would be faster and why?

## Telling the Database What, Not How

Let's return to our sales-tracking application. We've been diligently recording every transaction, and our tiny database is growing. Each time a customer buys a product, we add a new entry: the product's unique identifier and the amount of the sale. After a few weeks, we have thousands of these entries. The raw data is useful for record-keeping, but it doesn't give us much insight. Staring at a long list of individual sales doesn't tell us which products are our bestsellers or which ones are underperforming.

To run the business, we need to ask higher-level questions. A critical one might be: "What is the total revenue generated by each product?" We don't want to see every single sale for product #42; we want to see the *sum* of all sales for product #42. And we want this summary for every product we sell. This is not a request to retrieve a specific piece of stored data; it's a request for a new piece of information, a calculation derived from the raw data.

How would we get this answer? If we were managing the data in a simple file or a basic array in our program, we would have to write a specific piece of code to compute it. We'd need to invent an algorithm: create a temporary data structure, loop through all the sales records, and carefully accumulate the totals for each product. We would be telling the computer precisely *how* to arrive at the answer.

Look at [`selectGroupBySum` (lines 35-43)](#ch1-buzzdb-18-44). The outer loop visits each product key. The inner loop adds up the sales for that product.

A database system offers a profoundly different approach. Instead of writing a detailed recipe, we can simply state our request. We tell the database *what* we want—a summary of sales grouped by product—and trust it to figure out the best way to produce the result. This distinction between specifying the "what" versus the "how" is one of the most powerful ideas in data management, and it's the foundation upon which modern analytics and applications are built.

### The Query: A Request for Insight

In our BuzzDB system, the request for a product sales summary is handled by a single method call: `selectGroupBySum()`. From the perspective of the application developer using the database, this is a simple, high-level operation. It's a black box. We don't need to know what gears are turning inside; we just need to know what question it answers.

Let's imagine our `table` inside BuzzDB contains the following sales data after a few transactions:

| Key (Product ID) | Value (Sale Amount) |
| :--------------- | :------------------ |
| 101              | 50                  |
| 102              | 20                  |
| 101              | 30                  |
| 103              | 100                 |
| 102              | 15                  |
| 101              | 12                  |

This table represents the raw, unprocessed facts. To get our summary, the application code would simply create a BuzzDB object, insert this data, and then make the call:

```cpp
// Application code using BuzzDB
BuzzDB db;
db.insert(101, 50);
db.insert(102, 20);
db.insert(101, 30);
db.insert(103, 100);
db.insert(102, 15);
db.insert(101, 12);

// Ask the database for the summary
db.selectGroupBySum();
```

When this code runs, we expect to see a result that aggregates the data, like this:

```
key: 101, sum: 92
key: 102, sum: 35
key: 103, sum: 100
```

This output directly answers our business question. We can see that product 101 is our top earner so far, followed by 103, and then 102. The application developer got this insight without writing any loops, creating any temporary variables to hold sums, or managing any complex data structures. They simply made a request. They *declared* their need for a grouped summation. The name of the method, `selectGroupBySum`, perfectly captures this declarative spirit. It describes the logical operation we want to perform on our data, abstracting away the mechanical steps required to actually compute it.

This is the "what." It's a clean, conceptual request. The developer's focus remains on the application's goals (e.g., "display a sales report") rather than on the low-level details of data manipulation.

### The Implementation: A Procedural Recipe

Now, let's open the black box. While the application developer enjoys the simplicity of a single method call, the database programmer who wrote BuzzDB had to provide a concrete implementation. They had to write the step-by-step recipe—the *procedure*—for calculating the result. This is the "how."

Inside BuzzDB, the [`selectGroupBySum` (lines 35-43)](#ch1-buzzdb-18-44) method contains a specific algorithm that operates on the system's internal data structures. Let's examine the code closely.

This code is not a high-level description of a result; it's a detailed set of instructions for the CPU to follow. Let's trace its execution with our sample data to see how it produces the summary.

Recall that BuzzDB maintains an `index` which is a `std::map<int, std::vector<int>>`. After our six `insert` calls, the `index` looks like this:

```
{
  101: [50, 30, 12],
  102: [20, 15],
  103: [100]
}
```
A `std::map` in C++ keeps its keys sorted, so the iteration will proceed in the order of keys 101, 102, and then 103.

1.  **Outer Loop Begins:** The `for` loop on line 36 starts iterating through the `index`. The first element is the key-value pair for product 101. The variable `pair` now holds `{key: 101, value: [50, 30, 12]}`.

2.  **Initialize Accumulator:** On line 37, a local variable `sum` is created and initialized to `0`. This variable will accumulate the total for the current key, 101.

3.  **Inner Loop Begins:** The code enters the nested `for` loop on line 38. This loop iterates through the vector associated with the current key: `[50, 30, 12]`.
    *   First iteration: `value` is `50`. On line 39, `sum` becomes `0 + 50 = 50`.
    *   Second iteration: `value` is `30`. `sum` becomes `50 + 30 = 80`.
    *   Third iteration: `value` is `12`. `sum` becomes `80 + 12 = 92`.

4.  **Inner Loop Ends:** The vector has been fully processed.

5.  **Print Result:** On line 41, the code prints the final result for the current group: `key: 101, sum: 92`.

6.  **Outer Loop Continues:** The outer loop moves to the next element in the `index`. The variable `pair` now holds `{key: 102, value: [20, 15]}`.
    *   Line 37: A *new* `sum` variable is created and initialized to `0`.
    *   Line 38: The inner loop begins for the vector `[20, 15]`.
        *   First iteration: `sum` becomes `0 + 20 = 20`.
        *   Second iteration: `sum` becomes `20 + 15 = 35`.
    *   Line 41: The code prints the result: `key: 102, sum: 35`.

7.  **Outer Loop's Final Iteration:** The loop proceeds to the last element, `{key: 103, value: [100]}`.
    *   Line 37: `sum` is reset to `0`.
    *   Line 38: The inner loop runs once. `sum` becomes `0 + 100 = 100`.
    *   Line 41: The code prints the final line: `key: 103, sum: 100`.

8.  **Method Ends:** The outer loop has processed all the unique keys in the index, and the method finishes.

This detailed trace reveals the procedural heart of the operation. The programmer who wrote this function made several explicit algorithmic choices:
*   **Iteration Strategy:** To iterate through the `index` map first, and then the value vectors.
*   **State Management:** To use a local variable `sum` that is reset for each group.
*   **Data Structure Dependency:** The algorithm is tightly coupled to the specific structure of the `std::map` and `std::vector`. If the data were stored differently, the entire procedure would have to be rewritten.

This is the "how." It's a specific, rigid, and carefully coded recipe for turning the raw data into the desired summary.

### The Power of Abstraction

We have now seen two sides of the same coin. The application developer sees a simple, declarative request: `selectGroupBySum()`. The database system executes a complex, procedural algorithm involving nested loops and state management. The separation between these two views is the central value proposition of a database management system.

This separation is formalized in languages like SQL (Structured Query Language), the standard for interacting with relational databases. In SQL, our request for a product sales summary would be written as a single, clear statement:

```sql
SELECT key, SUM(value)
FROM sales_table
GROUP BY key;
```

Let's break down how this SQL query maps to the "what" we described earlier.

*   `SELECT key, SUM(value)`: This clause specifies *what* we want to see in our result. We want the `key` column and a new, calculated column representing the sum of the `value` column.
*   `FROM sales_table`: This tells the database *where* to find the source data.
*   `GROUP BY key`: This is the crucial instruction. It tells the database to organize the rows into groups based on unique values in the `key` column and then perform the aggregation (`SUM`) on each group.

Notice what's missing. The SQL query contains no loops, no mention of maps or vectors, no variable initializations, and no instructions for how to print the output. It is purely declarative. It is a logical description of the desired result, not an algorithm for computing it.

The contrast with the C++ implementation is stark.

| Aspect | Procedural (BuzzDB C++) | Declarative (SQL) |
| :--- | :--- | :--- |
| **Focus** | **How** to compute the result | **What** result is desired |
| **Code Snippet** | `for (auto...){ int sum=0; for(...){...} }` | `SELECT ..., SUM(...) ... GROUP BY ...;` |
| **Level of Detail** | Specifies exact execution steps, data structures, and state management. | Specifies logical properties of the result set. |
| **Flexibility** | The implementation is fixed. To change the algorithm, the C++ code must be rewritten. | The database is free to choose the best algorithm. The query remains the same. |

This last point—flexibility—is the secret superpower that this abstraction unlocks. Because the user only declares *what* they want, the database system is free to choose the most efficient *how*. The C++ code in BuzzDB is just one possible way to calculate a grouped sum. Is it the best way?

Maybe. For a small amount of data that fits in memory, this nested loop approach is simple and effective. But what if our `sales_table` had billions of rows and didn't fit in memory? What if the database was running on a machine with 64 CPU cores?

A sophisticated database system could analyze the SQL query and the state of the data and choose a completely different execution plan:
*   **Parallelism:** It could split the data into 64 chunks and have each CPU core calculate partial sums for its chunk simultaneously. A final step would combine these partial sums into the final result.
*   **Disk-Based Algorithms:** If the data is too large for memory, it could use external sorting or hashing algorithms that spill intermediate results to disk, ensuring the query can complete without running out of RAM.
*   **Different Indexing:** It might use a different type of index that is more efficient for aggregation, and the query planner would be smart enough to choose it.

Crucially, the user's SQL query—`SELECT key, SUM(value) ...`—would not change at all. The application developer can remain blissfully unaware of these complex, low-level implementation details. The database's internal query optimizer is responsible for finding an efficient procedural plan to satisfy the user's declarative request. This frees the application developer to focus on business logic and allows the database system to evolve and improve its internal algorithms, making everyone's queries faster without requiring a single line of application code to be rewritten.

This is the fundamental contract of a database system: you tell me what you want, and I'll handle how to get it for you, and I promise to do it as efficiently as I can. The journey from a simple, hard-coded method like BuzzDB's `selectGroupBySum` to a full-fledged query optimizer that can generate plans for any SQL query is a long one, which we will explore in the chapters to come. But the core principle—the separation of what from how—is present even in our tiny system.

---

#### Check Your Understanding

1.  **Procedural Thinking:** Following the pattern in `selectGroupBySum`, write a brief, C++-like pseudocode description for a new BuzzDB method, `selectGroupMax()`, that finds the maximum sale amount for each product key.

2.  **Declarative Thinking:** Write the equivalent declarative SQL query for the task in the previous question (finding the maximum value per key).

3.  **Implementation Details:** The `std::map` in C++ keeps its keys sorted. This means BuzzDB's `selectGroupBySum` will always print its results in ascending order of the key (101, 102, 103).
    *   If we replaced the `std::map` with a `std::unordered_map` (which does not guarantee order), would the *correctness* of the sums change?
    *   How might the output appear different to the user?
    *   Why is the concept of "output order" completely absent from the SQL query you wrote? What would you need to add to your SQL query to guarantee the results are sorted by key?

## The Need for Speed and Structure

As our sales-tracking application grows, so does our data. What begins as a handful of records quickly becomes thousands, then millions. A user might ask a simple question: "What were the total sales for each product last quarter?" For a small dataset, almost any program that arrives at the correct answer is good enough. But when the dataset is massive, "good enough" is no longer sufficient. A program that takes three hours to generate a daily report is a program that fails to meet the needs of the business. The difference between a query that runs in a fraction of a second and one that runs for hours often comes down to the way the data is organized.

This is one of the central challenges in database system design: how do we store data not just for correctness, but for speed? The answer is rarely to just dump all the records into a simple list and search through it every time a question is asked. Instead, database systems use specialized data structures to arrange data in ways that make common queries incredibly fast. These structures are often invisible to the end-user, who simply writes a declarative query and expects a fast response. But under the hood, they are the engines of performance.

In our evolving `BuzzDB` implementation, we can see the first hint of this principle at work. If we look closely at the `BuzzDB` class, a curious detail emerges. It doesn't store our data in just one place; it stores it in two.

Watch the two calls to `push_back` in [`insert` (lines 28-32)](#ch1-buzzdb-18-44). One adds a row to the table. The other adds the sale amount to the list for that product.

There is a `std::vector` named `table` and a `std::map` named `index`. Both seem to hold the same information about keys and values. This appears redundant. Why would we use precious memory to store the same data twice in two different ways? This duplication isn't a mistake; it's a deliberate design choice that reveals a fundamental concept in database performance: the index.

### Why Store the Data Twice?

The duplication of data in `BuzzDB`'s `table` and `index` members is the key to its efficiency. These two structures serve distinct and complementary purposes. The `table` vector is the primary storage, the system's source of truth. The `index` map is an *auxiliary* data structure, a carefully organized copy of some of the data, designed to accelerate specific types of queries.

Think of the `table` vector like the main text of a book. It contains all the information, stored sequentially in the order it was written, or in our case, inserted. When a new tuple arrives, our [`insert` (lines 28-31)](#ch1-buzzdb-18-44) method simply appends it to the end of the vector.

This `push_back` operation is very fast. The `table` acts like a simple log or a heap file in a large-scale database system, where new data is efficiently added to the end without needing to rearrange existing data. It faithfully records the history of transactions in the order they occurred.

The `index` map, on the other hand, is like the index at the back of that same book. The book's index is redundant; every topic listed in it also appears in the main text. But its value is immense. If you want to find every page that mentions "query optimization," you don't read the entire book from cover to cover. You go to the index, find the entry for "query optimization," and are given a pre-compiled list of page numbers. The index provides a shortcut, a faster path to the information you need.

Our `BuzzDB::index` does the same thing. It is a `std::map` where each entry's key is a product ID from our sales data, and its value is a `std::vector` of all sales amounts for that product. As each new tuple is inserted, we don't just append it to the `table`; we also update the [`index` (lines 28-31)](#ch1-buzzdb-18-44).

The line `index[key].push_back(value)` is where the magic happens. If `key` is new, the map creates a new entry for it. If `key` already exists, it finds the existing entry and appends the new `value` to the associated vector. This means that at any given moment, the `index` contains our data pre-sorted and pre-grouped by key.

This organization comes at a cost. Every `insert` operation now does twice the work: it writes to the `table` *and* to the `index`. This small upfront cost during data insertion is an investment. The spectacular return on that investment comes when it's time to ask questions of our data.

### An Index for Fast Grouping

The payoff for maintaining our `index` becomes clear when we need to run an aggregate query, such as calculating the total sales for every product. In SQL, this query would look something like `SELECT SUM(value) ... GROUP BY key`. Our `BuzzDB` has a method for exactly this purpose: `selectGroupBySum`.

Look at [`selectGroupBySum` (lines 35-43)](#ch1-buzzdb-18-44).

The code is remarkably simple and efficient. The outer loop iterates directly over the `index` map. Because a map only stores unique keys, this loop executes exactly once for each distinct product ID in our dataset. For each `pair` in the map, `pair.first` is the product key, and `pair.second` is the `std::vector` containing every sale value associated with that key. The inner loop then walks through this vector and calculates the sum.

The crucial insight here is that the expensive work of "grouping"—finding and collecting all records for a given key—was already completed during the `insert` operations. The query doesn't need to hunt through a massive list of tuples to find the ones it needs. The `index` serves them up on a silver platter, already bundled together.

To appreciate how significant this is, let's compare this indexed approach to a naive implementation that only uses the `table` vector. If we didn't have our `index`, how would we calculate the sum for each group?

A common approach would be a nested loop algorithm:
1.  First, find the set of all unique keys. We could do this by iterating through the entire `table` once and inserting each key we see into a `std::set` or similar structure.
2.  Then, for *each* of those unique keys, iterate through the *entire* `table` a second time. In this inner loop, we would check if the current tuple's key matches the unique key we're currently processing. If it does, we add its value to a running total for that key.

This nested-loop approach gets the right answer, but it is catastrophically slow on large datasets. Let's quantify the difference with a concrete example.

Imagine our sales database contains 10,000,000 transaction records (`N = 10,000,000`). These transactions are for 5,000 different products, so we have 5,000 unique keys (`K = 5,000`).

**Scenario 1: The Indexed Query (BuzzDB's `selectGroupBySum`)**

The query iterates through the `index` map. The map has `K` (5,000) entries. For each entry, it sums the values in the associated vector. The total number of values across all vectors is `N` (10,000,000). So, the total work is roughly proportional to iterating through all the values once. The number of primary operations is on the order of `N`.

*   **Work Done:** ~10,000,000 value additions.

**Scenario 2: The Naive Scan (No Index)**

1.  **Find Unique Keys:** We scan the `table` once. This takes `N` (10,000,000) operations.
2.  **Sum for Each Key:** We now loop `K` (5,000) times. Inside this loop, we perform a full scan of the `table`, which has `N` (10,000,000) tuples.
    *   Total work for this step = `K * N` = `5,000 * 10,000,000` = `50,000,000,000`.

The total work is dominated by the second step. The number of primary operations is on the order of `K * N`.

*   **Work Done:** ~50,000,000,000 tuple comparisons and additions.

The difference is staggering. The indexed approach performs work proportional to the number of records, while the naive scan performs work proportional to the number of records *times* the number of unique groups.

| Approach | Strategy | Algorithmic Complexity | Operations for our Example |
| :--- | :--- | :--- | :--- |
| **Indexed Query** | Iterate over pre-grouped map | O(N) | ~10 million |
| **Naive Scan** | Nested loop over raw table | O(K * N) | ~50 billion |

The indexed query is roughly 5,000 times faster than the naive scan in this scenario. A query that takes one second with an index could take over an hour and a half without one. This is not a minor optimization; it is the difference between a usable system and an unusable one. This is why database systems are built around the concept of indexes.

### If You Can't Measure It, You Can't Improve It

The performance difference we just calculated is not merely a theoretical exercise. It has a direct and measurable impact on the system's runtime. Recognizing this, the latest version of our `BuzzDB` program introduces a new and critical feature: a stopwatch.

#### `main` in `03-buzzdb.cpp:46-74` <a id="ch1-main-46-74"></a>

What, exactly, are we timing? Find the two calls to `now()` in `main`. Loading the sales and printing the totals both happen between them.

```cpp {48,59-61,67,70-71}
46	int main() {
47	    // Get the start time
48	    auto start = std::chrono::high_resolution_clock::now();
49	
50	    BuzzDB db;
51	
52	    std::ifstream inputFile("output.txt");
53	
54	    if (!inputFile) {
55	        std::cerr << "Unable to open file" << std::endl;
56	        return 1;
57	    }
58	
59	    int field1, field2;
60	    while (inputFile >> field1 >> field2) {
61	        db.insert(field1, field2);
62	    }
63	    
64	    db.selectGroupBySum();
65	
66	    // Get the end time
67	    auto end = std::chrono::high_resolution_clock::now();
68	
69	    // Calculate and print the elapsed time
70	    std::chrono::duration<double> elapsed = end - start;
71	    std::cout << "Elapsed time: " << elapsed.count() << " seconds" << std::endl;
72	
73	    return 0;
74	}
```

This code uses C++'s `<chrono>` library to capture a high-resolution timestamp before the work begins and another after it completes. By subtracting the start time from the end time, it calculates the total duration of the loading and querying process and prints it to the screen.

This addition marks a pivotal moment in the development of our database. It signals a shift in focus from just correctness to correctness *and* performance. Performance in a database system is not a luxury; it is a core requirement. The ability to benchmark—to measure the execution time of our operations—is the first and most essential step toward engineering a high-performance system.

Without this timer, our discussion of O(N) versus O(K\*N) would remain abstract. But with it, we can *prove* the value of our indexed design. If we were to write the naive O(K\*N) version of `selectGroupBySum` and run both versions against a large input file, the timer would give us concrete evidence of the index's power. We would see one version complete in milliseconds and the other take many seconds or even minutes.

This practice of benchmarking is fundamental to database development. System designers constantly experiment with different data structures, algorithms, and implementation techniques. Every choice is validated by measuring its impact on performance across a wide range of workloads. Does adding a new index slow down insertions too much? Does a new query algorithm perform well when data is distributed unevenly? These questions can only be answered through rigorous measurement.

The simple timer in `BuzzDB` is our first tool for this kind of analysis. It empowers us to treat performance as a feature we can design, build, and test, just like any other. As we move forward, we will see how this focus on measurement guides the development of more sophisticated database components. For now, it provides the definitive justification for the `index` that sits at the heart of our system, transforming `BuzzDB` from a simple data container into a genuinely efficient query-processing engine.

---

#### Check Your Understanding

1.  **The Cost of Indexing.** The `index` in `BuzzDB` makes the `selectGroupBySum` query much faster, but it adds extra work to every `insert` call. Describe a hypothetical workload (i.e., a mix of `insert` and `selectGroupBySum` calls) where this trade-off might be a bad one, causing the overall application to run slower than it would without the index.

2.  **Designing a New Index.** Suppose you need to add a new query method to `BuzzDB`: `void selectKeysByValue(int v)`, which should quickly find and print all keys that have at least one associated sale of amount `v`.
    *   Would the existing `std::map<int, std::vector<int>> index` be helpful for making this query fast? Why or why not?
    *   Propose a new auxiliary data structure you could add to the `BuzzDB` class to accelerate this specific query. Describe its type and explain how you would modify the `insert` method to maintain it.

## The Full DBMS Promise: Beyond BuzzDB v003

Our current version of BuzzDB is a significant step forward. By reading data from a file into memory and building an index, it can perform a `GROUP BY` aggregation much faster than a simple script could. For its specific, single-shot task, it is both correct and efficient. But what happens when we move beyond a simple script and try to build a real-world application that must be reliable day in and day out?

The real world, with its power outages, concurrent users, and evolving business requirements, is a harsh environment for simple programs. The current design of BuzzDB, while effective in a controlled setting, is incredibly fragile when exposed to these pressures. This fragility reveals the vast gap between a data-processing script and a true database management system (DBMS). A DBMS doesn't just store and retrieve data; it makes a set of powerful promises about the safety, consistency, and accessibility of that data. Let's explore these promises by subjecting BuzzDB v003 to a few "what if" scenarios that any real application must handle.

### What if the System Crashes?

See [`main` (lines 50-62)](#ch1-main-46-74).

The `db` object, with its `table` and `index`, lives entirely in the computer's main memory. When the program eventually exits or the server is rebooted for maintenance, that memory is wiped clean. The next time the program starts, it re-reads the original `output.txt`, and any new sales that were inserted into the `db` object are gone forever. This is a catastrophic failure for a real business.

This scenario highlights the need for the first core promise of a DBMS: **durability**. A durable system guarantees that once an operation or set of operations (called a *transaction*) has been *committed*—meaning the system has acknowledged it as successful—the resulting data will survive any subsequent system failure, be it a software crash, an operating system reboot, or a power outage. To achieve this, a DBMS must write data to persistent storage, like a solid-state drive or hard disk, in a very careful way. BuzzDB, by keeping all its state in memory, offers zero durability.

There is a second, more subtle problem related to crashes. Consider [`insert` (lines 28-32)](#ch1-buzzdb-18-44).

This single logical operation—inserting a new sales record—is actually two separate modifications to our in-memory data structures. Line 30 adds the new tuple to the main `table` vector. Line 31 adds the new value to the list associated with the key in our `index` map. What would happen if the power cord were pulled from the wall right after line 30 executed but before line 31 could begin?

If our data were being written to persistent storage, we would be left in a dangerously inconsistent state. The new record would exist in the main table data, but it would be missing from the index. A query that scanned the whole table might see the record, but our fast, index-based `selectGroupBySum` query would not. It would produce the wrong sum, silently failing to include the partial insert.

| State Before `insert(101, 50)` | State After Crash (mid-insert) | Correct Final State |
| :--- | :--- | :--- |
| **`table`**: `[{101, 25}]` | **`table`**: `[{101, 25}, {101, 50}]` | **`table`**: `[{101, 25}, {101, 50}]` |
| **`index`**: `{101: [25]}` | **`index`**: `{101: [25]}` | **`index`**: `{101: [25, 50]}` |
| *Consistent* | *Inconsistent!* | *Consistent* |

This "all-or-nothing" requirement is the second core promise of a DBMS: **atomicity**. An atomic operation, or a transaction composed of many operations, is treated as a single, indivisible unit of work. It either completes in its entirety, or it has no effect on the database at all. A DBMS guarantees that even in the face of crashes, it will never leave the database in a half-finished, inconsistent state. It uses sophisticated logging and recovery techniques, which we will explore in later chapters, to either roll back the effects of an incomplete transaction or ensure it finishes completely upon restart.

### What if Multiple Users Connect?

Our `main` function simulates a single user operating on the database. A real DBMS must handle requests from hundreds or thousands of users and application threads simultaneously. Let's imagine two cashier terminals at a store, both connected to a central BuzzDB server. At the exact same moment, one cashier records a sale of a product (ID 101) for $50, while the other records a sale of the same product for $75.

In our system, this would correspond to two different threads of execution both calling `db.insert()` at nearly the same time.

*   Thread A: `db.insert(101, 50);`
*   Thread B: `db.insert(101, 75);`

The standard C++ data structures we use, `std::vector` and `std::map`, are not designed for this kind of concurrent access. They are not *thread-safe*. When multiple threads try to read and write to the same container without coordination, chaos can ensue. This is known as a *race condition*.

Let's trace a possible, and disastrous, execution of the line `index[key].push_back(value)`:

1.  **Thread A** executes `index[101]`. It finds the existing `std::vector` for product 101 and gets a reference to it.
2.  **Thread B** executes `index[101]`. It also finds the *exact same* `std::vector` in memory and gets its own reference to it.
3.  **Thread A** calls `push_back(50)` on the vector. To add the new element, the vector might discover it doesn't have enough capacity. It allocates a completely new, larger chunk of memory, copies all the old elements over, adds the new element `50`, and then deallocates the old memory.
4.  **Thread B** now calls `push_back(75)`. Its reference, however, still points to the old, deallocated memory location that Thread A just abandoned. Writing to this location is undefined behavior; it might corrupt other data, cause an immediate program crash, or, worst of all, appear to succeed while silently losing the update from Thread A.

The final state of the index could be wrong, containing only one of the two new sales, or the entire data structure could be corrupted, leading to future crashes. This is unacceptable.

This brings us to the third core promise of a DBMS: **isolation**. Isolation guarantees that even when multiple transactions are executing concurrently, they do not interfere with one another. From the perspective of any single transaction, it appears as if it is the only transaction running on the entire system. The DBMS creates this powerful illusion by using concurrency control protocols, such as locking, to carefully manage access to data. The result is that the final state of the database is guaranteed to be the same as if the transactions had run one after another in some serial order.

Together, Atomicity, Isolation, and Durability form three of the four foundational guarantees of any transactional database system. The full set is known by the acronym **ACID**.

The final letter, C, stands for **Consistency**. This property ensures that a transaction brings the database from one valid state to another. Consistency is a shared responsibility. The application developer defines what a "valid state" means through business rules (e.g., "a product's inventory count can never be negative," or "an order's total must equal the sum of its line items"). The DBMS enforces these rules using features like data types, `NOT NULL` requirements, and check constraints. If a transaction attempts an operation that would violate a rule, the DBMS rejects the entire transaction, preserving the database's consistency. BuzzDB has no such features; it would happily let you `insert` a sale with a negative value.

| Property | Guarantee | BuzzDB v003 Status |
| :--- | :--- | :--- |
| **A**tomicity | Transactions are treated as a single, all-or-nothing unit of work. | **No.** A crash during `insert` can leave the `table` and `index` inconsistent. |
| **C**onsistency | A transaction brings the database from one valid state to another. | **No.** There is no mechanism to define or enforce data integrity rules. |
| **I**solation | Concurrent transactions do not interfere with each other. | **No.** The use of standard, non-thread-safe containers would lead to data corruption. |
| **D**urability | The effects of a committed transaction survive system failures. | **No.** All data is stored in volatile memory and is lost when the program ends. |

### What if the Schema Changes?

Let's consider one final "what if" scenario, one that deals not with crashes or concurrency, but with the simple, inevitable reality of change. Our sales-tracking application has been successful, and the marketing team now has a new request: they want to analyze sales trends over time. To do this, we need to store the timestamp of each sale in addition to the product ID and sale amount.

How would we update BuzzDB v003 to accommodate this new requirement? The changes would ripple through our entire program.

1.  **Data Structure:** The `Tuple` struct, which defines the physical layout of our records, must be modified.
    ```cpp
    // Old version
    struct Tuple { int key; int value; };
    // New version
    struct Tuple { int key; int value; long timestamp; };
    ```
2.  **File Format:** The format of our input file, `output.txt`, must change. Each line now needs a third column for the timestamp.
3.  **Parsing Logic:** The file-reading loop in `main` must be updated to parse this third value.
    ```cpp
    // Old version
    while (inputFile >> field1 >> field2) { /* ... */ }
    // New version
    while (inputFile >> field1 >> field2 >> field3) { /* ... */ }
    ```
4.  **API:** The `insert` method's signature must change to accept the new data.
    ```cpp
    // Old version
    void insert(int key, int value);
    // New version
    void insert(int key, int value, long timestamp);
    ```

Every part of our system—from the way data is stored on disk to the in-memory data structures to the application logic—is tightly coupled. A simple change to the business requirements forces a cascade of breaking changes across the entire codebase.

A real DBMS is designed to prevent this. It provides a crucial abstraction called **data independence**. This is the principle of separating the application's view of the data (the *logical schema*) from the way that data is physically organized on disk (the *physical schema*).

**Physical data independence** lets us change how the database stores a sale without touching the report. Adding an index ought to be the database administrator's business. In BuzzDB, `selectGroupBySum` knows it's working with a `std::map`, so replacing that map may send us back into the reporting code.

**Logical data independence** goes a step further. Even the definition of a sale can change in ways that leave the report alone. We ought to be able to add a `timestamp` and let an older application keep asking for just `key` and `value`.

### The Road Ahead

At the beginning of the chapter, entering a sale meant editing `main`. The text file took care of that. We can even feed the program a million sales now, provided every one of them consists of two integers in the right order.

That proviso is easy to overlook. We moved the sales out of the source code, but the definition of a sale is still in there, in a little C++ struct named `Tuple`.

---

#### Check Your Understanding

1.  **Atomicity vs. Durability.** A bank transfer involves two steps: debiting account A and crediting account B. Describe a system crash scenario that would violate atomicity, leaving the bank's books unbalanced. Then, describe a different scenario where a transaction completes successfully but a subsequent crash violates durability, causing the transfer to be lost.
2.  **Data Independence.** Your company's `products` table is currently stored in a simple text file. A database administrator decides to migrate it to a new, compressed, binary file format to save disk space. If the application that reads this table has physical data independence, what changes, if any, do the application developers need to make to their code? Why?
3.  **Isolation.** Two users try to book the last available seat on a flight at the same time. User A's transaction reads the seat count (1), and User B's transaction also reads the seat count (1). User A's transaction then updates the count to 0 and confirms the booking. User B's transaction does the same. What is the final seat count, and what is the real-world problem for the airline? How does the principle of isolation prevent this?

## Key Terms

### A sale in two places

**Database management system (DBMS).** The software that manages a shared collection of data. The database is the collection itself; two applications can use the same DBMS to read it.

**Tuple.** One row. The first [`Tuple`](#ch1-tuple-12-16) gives a sale two integer fields, a key and a value. Nothing in that declaration says the key occurs only once.

**Index.** An auxiliary way to find data. In [`BuzzDB::insert`](#ch1-buzzdb-18-44) the map stores a list of amounts for each key, so a sale contributes to both the table and the map.

### What the client can count on

**Declarative query.** A description of the desired result. Asking for a total per store leaves open whether the engine sorts, hashes, or walks a map.

**Aggregation.** Reducing a collection of values to a result. `selectGroupBySum` computes a separate sum for each key, including every occurrence of a repeated amount.

**Atomicity.** All the effects of a transaction take place or none do. Two consecutive C++ statements don't acquire this property by being in the same function.

**Durability.** Once a commit succeeds, its effects must survive a crash. Reopening yesterday's input file won't recover sales recorded only in today's process.

## Exercises

### The refund on the receipt

The register sends `(7, 12), (3, 8), (7, 12), (7, -5)`. Each pair is a separate sale or refund. Start with an empty [BuzzDB table and index](#ch1-buzzdb-18-44).

1. Draw the vector and the map after the four inserts. In what order does the program print the groups?
2. A colleague replaces each list of amounts with a set. Which total changes, and what information has the set lost?

### A repair that makes things worse

A clerk corrects the second sale from 8 to 18 by changing the tuple in the vector. The map is left alone. The next report still says 8.

1. Explain the discrepancy using the loop in `selectGroupBySum`. Would calling `insert(3, 18)` instead implement a correction?
2. Write a consistency check that would catch the mistake even if two errors happened to cancel in the sum.

### Closing time

A shop wants today's total every minute and an itemized receipt for any sale returned next month. Its proposed database keeps only a running total per store.

1. Give two different sales histories that this design cannot distinguish. Which request can it still answer?
2. Design a record for the shop to retain. If the cashier gets a success message just before a power failure, what must the reopened database be able to show?

## Recommended Papers

### A question that outlives its storage

[A Relational Model of Data for Large Shared Data Banks](https://doi.org/10.1145/362384.362685)

E. F. Codd. *Communications of the ACM*, 1970.

Suppose we sort the sales file by amount instead of by store. Which parts of the clerk's request should have to change?

### Following a request through a DBMS

[Architecture of a Database System](https://doi.org/10.1561/1900000002)

Joseph M. Hellerstein, Michael Stonebraker, and James Hamilton. *Foundations and Trends in Databases*, 2007.

Trace the corrected sale from a client request to stable storage. Which jobs fall outside the little class we built?
