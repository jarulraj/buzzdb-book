# Chapter 3: Storage Hierarchy, Blocks, and I/O Cost

BuzzDB reads and writes pages. Counting those transfers gives us a way to compare two algorithms before we implement either one.

## Why Databases Live on Disk: The Storage Hierarchy

A terabyte of sales records fits on a fairly ordinary drive. That's more than thirty times the memory of a server with 32 GB of RAM. Loading the whole table to look up one order is out of the question.

Most of the file can stay where it is. If we know which page holds the order, we need room in memory for that page and a way to fetch it. The disk copy also gives us **persistence**: when the program exits and its C++ objects disappear, we can still open the file tomorrow.

The first few lines of BuzzDB's `StorageManager` show how the two copies are related.

#### `StorageManager` in `14-buzzdb.cpp:287-323` <a id="ch3-storagemanager-287-323"></a>

An excerpt from the `StorageManager` class, which encapsulates all disk I/O operations like loading, flushing, and extending the database file.

```cpp {306-307,317-319}
287	class StorageManager {
288	public:    
289	    std::fstream fileStream;
290	    size_t num_pages = 0;
291	
292	    // a vector of Slotted Pages acting as a table
293	    std::vector<std::unique_ptr<SlottedPage>> pages;
294	
295	public:
296	    StorageManager(){
297	        fileStream.open(database_filename, std::ios::in | std::ios::out);
298	        if (!fileStream) {
299	            // If file does not exist, create it
300	            fileStream.clear(); // Reset the state
301	            fileStream.open(database_filename, std::ios::binary | std::ios::out);
302	        }        
303	        fileStream.close(); 
304	        fileStream.open(database_filename, std::ios::in | std::ios::out); 
305	
306	        fileStream.seekg(0, std::ios::end);
307	        num_pages = fileStream.tellg() / PAGE_SIZE;
308	
309	        std::cout << "Num pages: " << num_pages << "\n";
310	
311	        if(num_pages == 0){
312	            extend();
313	        }
314	        else{
315	            std::cout << "Loading " << num_pages << " pages \n";
316	
317	            for (size_t page_itr = 0; page_itr < num_pages; page_itr++) {
318	                auto page(load(page_itr));
319	                pages.push_back(std::move(page));
320	            }
321	        }
322	
323	    }
```

These two fundamental pressures—the need for persistence and the need to manage data at scale—are why database management systems exist. They are engineered from the ground up to solve these problems, and the solution begins with the recognition that data cannot, and should not, live exclusively in a computer's main memory. Instead, a DBMS must carefully manage data across a spectrum of storage technologies, a concept known as the storage hierarchy.

### The Layers of the Storage Ladder

A modern computer doesn't have just one type of storage. Instead, it employs a whole team of different storage media, each with its own strengths and weaknesses. This arrangement, called the **storage hierarchy**, is a deliberate trade-off between speed, capacity, and cost. Think of it like a ladder: the rungs at the top are the fastest to reach but are small and expensive, while the rungs at the bottom are vast and cheap but take much longer to access.

At the very top of the hierarchy, closest to the CPU, are the **CPU registers** and **caches (L1, L2, L3)**. These are built directly into the processor chip and are made of extremely fast, expensive static RAM (SRAM). They hold the handful of bytes the CPU is actively working on *right now*. Access times are measured in nanoseconds or fractions of a nanosecond. Their capacity is tiny, measured in kilobytes or megabytes.

One step down is **main memory**, also known as Random Access Memory (RAM). This is the computer's primary workspace, holding the operating system, running applications, and the data they are actively manipulating. It's much larger than the CPU caches—measured in gigabytes—and significantly cheaper. However, it's also slower, with access times in the tens to hundreds of nanoseconds. Crucially, like the CPU caches, RAM is **volatile**. When the power goes off, its contents vanish.

Below main memory lies **secondary storage**. This is where data lives persistently. This layer includes Solid-State Drives (SSDs) and Hard-Disk Drives (HDDs). These devices are **non-volatile**, meaning they retain data even without power. Their capacity is enormous, often measured in terabytes, and their cost per gigabyte is orders of magnitude lower than RAM. The trade-off is a dramatic drop in speed. Accessing data from an SSD takes microseconds, while a mechanical HDD can take milliseconds—thousands or even millions of times slower than accessing RAM.

At the very bottom is **tertiary storage**, such as magnetic tapes or cloud archival services. This layer is used for backups and long-term archiving of massive datasets. It is incredibly cheap and can store petabytes of data, but accessing it can take seconds, minutes, or even hours.

We can visualize this hierarchy as a pyramid. The fastest, most expensive, and lowest-capacity media are at the narrow peak, while the slowest, cheapest, and highest-capacity media form the broad base.

```text
          ^  Faster, More Expensive per Byte, Volatile
          |
      +----------+
      | CPU Cache|
      +----------+
      |   Main   |
      |  Memory  |  <-- Volatile
      +----------+
      | Secondary|
      | Storage  |  <-- Non-Volatile (Persistent)
      | (SSD/HDD)|
      +----------+
      | Tertiary |
      | Storage  |
      |  (Tape)  |
      +----------+
          |
          v  Slower, Cheaper per Byte, Persistent
```

The performance and cost characteristics of these layers differ by orders of magnitude. The following table provides typical values to illustrate the stark trade-offs a system designer faces.

| Storage Type  | Typical Access Time | Typical Cost/GB (2023) | Typical Capacity | Volatility   |
|---------------|---------------------|------------------------|------------------|--------------|
| CPU Cache     | 1-10 ns             | > $1,000               | MBs              | Volatile     |
| Main Memory   | 50-100 ns           | $5 - $10               | GBs              | Volatile     |
| SSD           | 50-150 µs           | $0.10 - $0.20          | TBs              | Non-Volatile |
| HDD           | 5-10 ms             | $0.02 - $0.03          | TBs              | Non-Volatile |
| Magnetic Tape | seconds - minutes   | < $0.01                | PBs              | Non-Volatile |

*(Note: `ns` = nanosecond, `µs` = microsecond, `ms` = millisecond. 1 ms = 1,000 µs = 1,000,000 ns)*

Looking at this table, the core challenge for a database system becomes clear. The data must ultimately reside in the cheap, capacious, and persistent secondary storage layer to satisfy the needs of scale and durability. However, the CPU can only operate on data that has been brought into the volatile, expensive, but lightning-fast upper layers (main memory and caches). Therefore, the database system must become an expert traffic cop, managing the constant flow of data between these disparate layers.

### The Memory/Disk Boundary: The DBMS's Main Concern

The most critical performance gap in the entire storage hierarchy is the chasm between main memory and secondary storage. The jump from nanoseconds (RAM) to microseconds or milliseconds (SSD/HDD) is not just a quantitative increase; it's a fundamental shift in the time scale of computation. An operation that takes 100 nanoseconds in RAM might take 10 milliseconds (10,000,000 nanoseconds) on an HDD. That's a 100,000x slowdown.

To put this in human terms, if a CPU cycle were one second, accessing RAM would be like grabbing a book off your desk (a few minutes). Accessing an SSD would be like running to your car and driving to the local library (a few days). Accessing an HDD would be like flying to a library in another country (several months). A database system that ignores this gap will perform abysmally.

This movement of data between main memory and secondary storage is called **Input/Output**, or **I/O**. Because each I/O operation is so expensive compared to in-memory computation, a primary design goal of any database management system is to **minimize I/O**. This principle influences everything from how data is laid out on disk to how queries are processed.

BuzzDB provides a clear, tangible implementation of this principle in its `StorageManager` class. This component is BuzzDB's sole gateway to the persistent database file on disk. It is responsible for bridging the memory/disk boundary.

The key pieces are in [`StorageManager` (lines 287-293)](#ch3-storagemanager-287-323).

Here, `fileStream` is a C++ file stream object that directly represents the connection to the database file on secondary storage (the disk). The `pages` vector, on the other hand, is an in-memory data structure. It holds `SlottedPage` objects, which are the in-memory representation of the data blocks read from the file. This class literally holds both sides of the memory/disk boundary in its member variables.

The methods of `StorageManager` are explicit I/O operations. The [`load` (lines 332-343)](#ch3-storagemanager-load-storagemanag-332-354) method is responsible for reading data *from* disk *into* memory.

When `load` is called, it first calculates the byte offset in the disk file using `page_id * PAGE_SIZE`. The call to `fileStream.seekg` moves the file pointer to that location—this is the "seek" part of a disk access, which can be very slow on a mechanical HDD. Then, `fileStream.read` pulls a `PAGE_SIZE` chunk of bytes from the disk and copies it into the memory allocated for the new `SlottedPage` object. This single method call triggers a costly I/O operation, the "trip to the library" we discussed.

Conversely, the [`flush` (lines 347-353)](#ch3-storagemanager-load-storagemanag-332-354) method writes data *from* memory back *to* disk, making changes persistent.

This method seeks to the correct position in the file and calls `fileStream.write`, copying the contents of the in-memory page (`pages[page_id]`) out to the disk file. The final `fileStream.flush()` requests that the operating system write the data to the physical device immediately, ensuring the change is durable. This is another expensive I/O operation.

The constructor of BuzzDB's [`StorageManager` (lines 296-319)](#ch3-storagemanager-287-323) reveals a key simplifying assumption in its design.

Upon startup, the `StorageManager` checks the size of the database file on disk. If it contains pages, it enters a loop and calls `load` for *every single page*, reading the entire database from disk into the `pages` vector in memory. This strategy is simple and effective for small databases that can comfortably fit in RAM. The initial startup may be slow as it performs many I/O operations, but once the data is loaded, all subsequent operations are as fast as main memory.

However, this design directly confronts the problem of scale. If the database file grew to be larger than the available RAM, this constructor would fail. The program would crash after running out of memory. This highlights the core challenge for industrial-strength database systems. They cannot assume the entire dataset fits in memory. Instead, they use a more sophisticated component, typically called a **buffer pool manager**, which manages a fixed-size cache of pages in memory. The buffer manager brings pages from disk into memory on demand and evicts less-recently-used pages to make room for new ones. The `StorageManager` in BuzzDB is a direct precursor to this idea, demonstrating the fundamental I/O operations (`load` and `flush`) that a buffer manager would use to shuttle data across the memory/disk boundary.

Understanding this boundary and the overwhelming cost of crossing it is the first step to understanding database system architecture. The solutions to the problems of persistence and scale all begin here, with the explicit management of data movement between volatile, fast memory and persistent, slow disk.

---

#### Check Your Understanding

1.  **Quantitative Cost:** Using the "Typical Access Time" values from the table, how many main memory accesses could you perform in the time it takes to complete a single random read from an HDD? (Assume 100 ns for RAM and 10 ms for HDD). What does this ratio tell you about the importance of avoiding disk I/O?

2.  **Design Trade-offs:** The BuzzDB `StorageManager` loads the entire database into memory at startup.
    *   What is the main performance advantage of this design *after* the database has been loaded?
    *   What are two major disadvantages of this design? Under what specific conditions would this approach be completely unusable?

3.  **System Behavior:** If you were to run a program using BuzzDB's `StorageManager` to insert 1,000 records, and then you immediately shut the program down by pulling the power cord, would the records be saved? Why or why not? Refer to the `StorageManager`'s methods in your explanation.

## The Unit of I/O: Pages and Blocks

The storage manager can now find a page by number. Let's make the request smaller. A customer has returned one item, and we need to change a single integer in the sales file. If the integer takes four bytes, how many bytes will we read?

The answer depends on who's asking. The C++ assignment concerns four bytes. BuzzDB's `load` method asks the file for `PAGE_SIZE` bytes. If the page is already cached, the storage device might see no read at all.

This difference in units matters. A **page** is the fixed-size block the database moves between its file and memory. The device underneath has blocks of its own. We'll keep the two straight by following one request down the stack.

Source excerpts:

#### `BuzzDB::table` in `07-buzzdb.cpp:104-105` <a id="ch3-buzzdb-table-104-105"></a>

Shows the 'before' state where the database table is just an in-memory vector of tuples, with no concept of pages or disk I/O.

```cpp {105}
104	    // a vector of Tuple unique pointers acting as a table
105	    std::vector<std::unique_ptr<Tuple>> table;
```

See [`Page` (Chapter 2, lines 147-171)](../chapter02/chapter.md#ch2-page-147-171).

#### `BuzzDB::page` in `10-buzzdb.cpp:236-256` <a id="ch3-buzzdb-page-236-256"></a>

Shows the 'after' state where the `BuzzDB` class replaces its in-memory vector with a `Page` object, fundamentally changing how it stores data.

```cpp {236,256}
236	    Page page;
237	
238	    // insert function
239	    void insert(int key, int value) {
240	        tuple_insertion_attempt_counter += 1;
241	        auto newTuple = std::make_unique<Tuple>();
242	
243	        auto key_field = std::make_unique<Field>(key);
244	        auto value_field = std::make_unique<Field>(value);
245	        float float_val = 132.04;
246	        auto float_field = std::make_unique<Field>(float_val);
247	        auto string_field = std::make_unique<Field>("buzzdb");
248	
249	        newTuple->addField(std::move(key_field));
250	        newTuple->addField(std::move(value_field));
251	        newTuple->addField(std::move(float_field));
252	        newTuple->addField(std::move(string_field));
253	
254	        //newTuple->print();
255	
256	        page.addTuple(std::move(newTuple));
```

#### `PAGE_SIZE` in `14-buzzdb.cpp:162-162` <a id="ch3-page-size-162-162"></a>

The constant that defines the size of a page in BuzzDB. This fixed size is the fundamental unit of transfer between memory and disk.

```cpp {162}
162	static constexpr size_t PAGE_SIZE = 1024;  // Fixed page size
```

### From a Vector of Tuples to a Page

In its earliest, purely in-memory incarnation, BuzzDB managed its data in the most straightforward way possible: a standard C++ vector. Each record, or `Tuple`, was stored in a [`std::vector` (line 105)](#ch3-buzzdb-table-104-105), a flexible, dynamically-sized array that lives entirely in main memory.

This design is elegant in its simplicity. Adding a new tuple is a single `push_back` operation. The vector handles memory allocation automatically, growing as needed to accommodate more data. For a small, memory-resident dataset, this is a perfectly reasonable approach.

However, this design is fundamentally unsuited for a persistent, disk-based database. A `std::vector` is a complex in-memory object. It contains pointers to heap-allocated memory, and its internal capacity and size can change with every insertion or deletion. Simply writing the raw bytes of the `std::vector` object to a file would be meaningless; the pointers would be invalid the next time the program runs. Furthermore, if the dataset grew to be larger than available RAM, the program would crash.

To solve this, BuzzDB evolves. It introduces a new abstraction that is explicitly designed to be the unit of storage and transfer: the [`Page` (lines 236-256)](#ch3-buzzdb-page-236-256).

This change from `std::vector<...> table` to `Page page` is more than just a renaming. It represents a profound shift in the system's architecture. The `Page` class is not just a container; it is a self-aware block of data with a strict size limit and the built-in ability to persist itself. Let's examine its structure to see how it achieves this.

```cpp
// From 10-buzzdb.cpp
class Page {
public:
    size_t used_size = 0;
    std::vector<std::unique_ptr<Tuple>> tuples;

    bool addTuple(std::unique_ptr<Tuple> tuple) {
        // ... calculate tuple_size ...
        if (used_size + tuple_size > PAGE_SIZE) {
            // Page is full.
            return false;
        }
        tuples.push_back(std::move(tuple));
        used_size += tuple_size;
        return true;
    }

    void write(const std::string& filename) const {
        std::ofstream out(filename);
        out << tuples.size() << '\n';
        for (auto& tuple : tuples) {
            tuple->serialize(out);
            out << '\n';
        }
        out.close();
    }

    static std::unique_ptr<Page> deserialize(const std::string& filename) {
        // ... reads from file to reconstruct the page ...
    }
};
```

The `Page` class introduces three critical concepts that the simple `std::vector` lacked:

1.  **Bounded Size:** The `addTuple` method explicitly checks if adding a new tuple would exceed a predefined `PAGE_SIZE`. This is the first step toward managing a large dataset. Instead of a single, ever-growing container, the database will eventually be composed of many fixed-size pages.
2.  **Physical Representation:** The `Page` knows how to convert its in-memory contents into a persistent, on-disk format. The `write` method (and its counterpart, `deserialize`) defines a clear, portable serialization format. It writes the number of tuples followed by the data for each tuple. This file can be read back later by any instance of the program to perfectly reconstruct the page in memory.
3.  **The Unit of I/O:** The `Page` is now the quantum of data that the system moves between memory and disk. When the database needs data, it won't ask the operating system for a specific tuple; it will ask for an entire page. When it wants to save changes, it will write out the entire modified page. This decision to work with fixed-size blocks of data is not arbitrary; it is a direct consequence of how storage hardware and operating systems are designed.

### Why Fixed-Size Pages?

The introduction of a `PAGE_SIZE` constant might seem like an artificial constraint. Why limit a page to a specific size? Why not let it grow to fit the data it contains? The answer lies in the physics of storage devices and the layers of abstraction built on top of them.

Whether it's a spinning hard disk drive (HDD) or a modern solid-state drive (SSD), storage is not byte-addressable in the way that RAM is. You cannot efficiently read or write a single byte from the middle of a file. Instead, these devices are **block-oriented**. They are optimized to read and write data in fixed-size chunks, typically called blocks or sectors. For an HDD, this is because the read/write head must be physically positioned over the correct track (a slow "seek" operation), after which it reads a contiguous chunk of data as the platter spins. For an SSD, the internal flash memory is organized into pages and blocks, with programming done in pages and erasure in larger blocks. The controller hides those details behind a block interface.

The operating system builds on this hardware reality. It manages the file system and virtual memory using its own fixed-size unit, also commonly called a page (often 4 KB or 8 KB). When a program requests to read 100 bytes from a file, the OS file system cache will likely read the entire 4 KB block containing those bytes from the disk into memory. It does this on the assumption that if you need some data, you will probably need the data located near it soon (a principle known as spatial locality).

Suppose we ask for a 38-byte tuple and miss in the cache. We might fetch an entire 4 KB page to get it. Ask for the tuple next door and we may already have it in memory. Ask for a tuple on the other side of the file and we may pay for a second page. The bill depends on where the tuples live, not just how many we want.

A DBMS groups records into pages so it can request a whole neighborhood of records at once. The operating system and the device may split or combine those requests. The unit we choose for the database needn't be the device's own block size. Here's the choice BuzzDB makes in v014 (see [`PAGE_SIZE`, line 162](#ch3-page-size-162-162)).

That's a 1 KB page. The number is a design choice, and it changes as BuzzDB evolves. To see how a page fills up, let's go back to the simpler `Page` in v010, where `PAGE_SIZE` is still 4096 bytes.

#### Worked Example: Tuples per Page

Let's calculate the storage capacity of a single page in the version of BuzzDB from `10-buzzdb.cpp`. The `insert` method in this version creates tuples with a fixed structure: two integers, one float, and the string "buzzdb".

**Calculate tuple size.** Let's assume a four-byte `int` and a four-byte `float`.

| Field | What we count | Bytes |
| :--- | :--- | ---: |
| Key | One integer | 4 |
| Value | One integer | 4 |
| Floating-point value | One float | 4 |
| String | Six letters in `buzzdb` and a terminating zero | 7 |
| **Total payload** | | **19** |

**Determine usable page space.** In v010, `addTuple` charges only the fields' `data_length` values against the 4096-byte budget. The vector and its pointers don't enter into this calculation.

**Calculate capacity.** Divide the budget by the payload and round down. We can't put half a tuple on the page.

*Records per page = floor(4096 / 19) = 215*

After 215 insertions, `used_size` is `215 * 19 = 4085`. The 216th tuple would bring us to 4104, so `addTuple` returns `false`. That's how many tuples this particular check admits. It's a different question from how many bytes the text representation will occupy on disk.

What about the last 11 bytes? They're ours, all right. We just can't fit another 19-byte tuple into them. Space that's left unused *inside* an allocated unit like this is called **internal fragmentation**. A shorter tuple might still fit.

### Addressing Records on Pages

Organizing data into pages solves the I/O efficiency problem, but it introduces a new challenge: addressing. When the data was in a `std::vector`, we could refer to a tuple by its index. `table[5]` would give us the sixth tuple. This worked because the entire vector was in memory, and its indices provided a simple, direct way to access elements.

Now, the data lives in a file on disk, potentially spanning hundreds or thousands of pages. A simple integer index is no longer sufficient. We need an address that can uniquely identify any tuple in the entire database. This address must be persistent—it can't be a memory pointer, which would become invalid as soon as the page is written to disk or the program restarts.

The standard solution in database systems is the **Record ID**, or **rid**. An rid is a persistent address that uniquely identifies a record. It is typically composed of two parts:

`rid = (page_id, slot_id)`

1.  **Page ID:** An integer that identifies which page in the database file contains the record. To fetch the record, the DBMS uses the `page_id` to calculate the offset in the file (e.g., `offset = page_id * PAGE_SIZE`) and reads the corresponding page into memory.
2.  **Slot ID (or Slot Number):** An integer that identifies the record's location *within* that page.

The `page_id` is straightforward, but the `slot_id` requires careful design. A naive approach would be to use the record's index within the page, just like with a vector. For example, `(page_id=10, slot_id=5)` would mean "the sixth record on page 10." The `Page` class in `10-buzzdb.cpp` uses this implicit indexing model, as seen in its `deleteTuple` method, which takes a `size_t index`.

However, this naive approach has a critical flaw. What happens if we delete the record at `slot_id=2`? If we pack the remaining records to fill the empty space, then the records previously at slots 3, 4, and 5 will now be at slots 2, 3, and 4. Their addresses have all changed! Any other part of the database that was holding an rid pointing to these records (like an index, which we will discuss in a later chapter) would now be pointing to the wrong data. This is often called the "shifting records" problem.

To solve this, modern databases use a level of indirection within the page, a technique known as a **slotted page**. The page is organized into three main sections: a header, a slot array, and the tuple data itself.

```
            A Slotted Page Layout
+-------------------------------------------------+
| Page Header (e.g., num_slots, free_space_ptr)   |
+-------------------------------------------------+<-- Start of Page
|                                                 |
|                  Free Space                     |
|                                                 |
+-------------------------------------------------+<-- Free Space Pointer
| Tuple 3 | Tuple 2 | Tuple 1 (data grows "down") |
+-------------------------------------------------+
| Slot 1 | Slot 2 | Slot 3 (slot array grows "up")|
+-------------------------------------------------+<-- End of Page
```

Here's how it works:

*   **Page Header:** Contains metadata about the page, such as the number of slots currently in use and a pointer to the start of the free space.
*   **Tuple Data:** The actual tuple data is packed at the end of the page, growing backward toward the header.
*   **Slot Array (or Slot Directory):** A fixed-size array of "slots" grows forward from the beginning of the page (just after the header). The `slot_id` from the rid is a direct index into this array. Each slot contains two pieces of information: the offset of the corresponding tuple within the page and its length.

Now, the rid `(page_id, slot_id=2)` no longer means "the third tuple." It means "go to page `page_id`, look at the third entry in its slot array, and use the offset stored there to find the actual tuple data."

This indirection elegantly solves the shifting records problem. If we want to delete the tuple corresponding to slot 2, we can simply mark that slot as empty (e.g., by setting its offset to null). The actual tuple data can be left in place or garbage collected later. If we need to move a tuple within the page to compact free space, we can do so freely. The only thing we need to update is the single offset value in its corresponding slot. The rid `(page_id, slot_id)` remains constant and valid throughout the life of the record, providing a stable, persistent address that higher-level database structures can rely on.

The transition from a simple vector to a paged structure is the first and most crucial step in building a real database system. The page becomes the fundamental unit of concurrency, recovery, and buffer management. By understanding how data is organized into pages and how records are addressed within them, we have laid the groundwork for exploring the more complex components of the database engine.

---

#### Check Your Understanding

1.  **The `rid`:** Why is an address like `(page_id, memory_pointer)` a poor design for a record ID in a disk-based database?
2.  **Page Capacity:** Assume a future version of BuzzDB implements a slotted page layout. The page header takes up 16 bytes. Each slot in the slot array is 8 bytes (4 for offset, 4 for length). Assuming each record now occupies exactly 19 bytes on disk, what is the maximum number of tuples that can now fit on a single 1024-byte page? (Hint: The space used by a tuple and its corresponding slot must both be accounted for).
3.  **Design Trade-offs:** When a tuple is deleted from a slotted page, its slot is freed up. What are the pros and cons of (a) immediately reusing that slot for the next inserted tuple versus (b) only ever appending new slots to the end of the slot array?

## Managing Pages: The Storage Manager

When building a database system from the ground up, initial versions often mix different responsibilities into a single, monolithic class. It's a natural starting point: you need to open a file, read some data, process a query, and write the results back. It seems simplest to put all that logic in one place. This approach works for a prototype, but as the system grows, this entanglement of concerns becomes a significant liability. Code that handles high-level query logic, like parsing SQL or managing an index, becomes cluttered with low-level details about file handles, byte offsets, and I/O buffering.

This creates a maintenance nightmare. If you want to change how the system reads from disk—perhaps to add better error handling or switch to a more efficient I/O library—you have to hunt through query processing code to find all the places where the file is touched. Conversely, if you want to improve a query algorithm, you have to navigate a minefield of file management code. This tight coupling makes the system brittle, difficult to test, and hard for new developers to understand. The solution is a core principle of software engineering: separation of concerns. We can dramatically improve the system's design by isolating all disk and file management logic into a dedicated component. In a database system, this component is typically called the **storage manager** or disk manager. Its sole job is to provide an abstraction over the physical storage, presenting the rest of the database with a clean, simple API for interacting with pages on disk.

Source excerpts:

#### `BuzzDB` in `13-buzzdb.cpp:313-352` <a id="ch3-buzzdb-313-352"></a>

Demonstrates the 'before' state where the main `BuzzDB` class is responsible for all file management, page loading, and extending the database file, mixing application logic with storage concerns.

```cpp {319,336-338,346-348}
313	class BuzzDB {
314	private:
315	    // a map is an ordered key-value container
316	    std::map<int, std::vector<int>> index;
317	
318	    // database file
319	    std::fstream file;
320	
321	public:
322	    size_t max_number_of_tuples = 5000;
323	    size_t tuple_insertion_attempt_counter = 0;
324	
325	    // a vector of Slotted Pages acting as a table
326	    std::vector<std::unique_ptr<SlottedPage>> pages;
327	    size_t num_pages = 0;
328	
329	    BuzzDB(){
330	        // Create file if needed
331	        std::ifstream infile(database_filename);
332	        if(infile.good() == false){
333	            std::ofstream outfile(database_filename);
334	        }
335	
336	        file.open(database_filename, std::ios::in | std::ios::out);
337	        file.seekg(0, std::ios::end);
338	        num_pages = file.tellg() / PAGE_SIZE;
339	
340	        if(num_pages == 0){
341	            extendDatabaseFile();
342	        }
343	        else{
344	            std::cout << "Loading " << num_pages << " pages \n";
345	
346	            for (size_t page_itr = 0; page_itr < num_pages; page_itr++) {
347	                std::unique_ptr<SlottedPage> loadedPage(SlottedPage::deserialize(file, page_itr));
348	                pages.push_back(std::move(loadedPage));
349	            }
350	        }
351	
352	    }
```

#### `BuzzDB` in `14-buzzdb.cpp:383-397` <a id="ch3-buzzdb-383-397"></a>

Shows the 'after' state where the `BuzzDB` class is simplified, delegating all storage operations to its `StorageManager` member, creating a clean separation of concerns.

```cpp {389}
383	class BuzzDB {
384	public:
385	    // a map is an ordered key-value container
386	    std::map<int, std::vector<int>> index;
387	
388	    // Storage manager
389	    StorageManager sm;
390	
391	public:
392	    size_t max_number_of_tuples = 5000;
393	    size_t tuple_insertion_attempt_counter = 0;
394	
395	    BuzzDB(){
396	        // Storage Manager automatically created
397	    }
```

#### `StorageManager::load, StorageManager::flush` in `14-buzzdb.cpp:332-354` <a id="ch3-storagemanager-load-storagemanag-332-354"></a>

The core I/O methods of the `StorageManager`, responsible for moving a page between disk and memory. These represent a single logical I/O operation.

```cpp {333,336,348,351-353}
332	    std::unique_ptr<SlottedPage> load(uint16_t page_id) {
333	        fileStream.seekg(page_id * PAGE_SIZE, std::ios::beg);
334	        auto page = std::make_unique<SlottedPage>();
335	        // Read the content of the file into the page
336	        if(fileStream.read(page->page_data.get(), PAGE_SIZE)){
337	            //std::cout << "Page read successfully from file." << std::endl;
338	        }
339	        else{
340	            std::cerr << "Error: Unable to read data from the file. \n";
341	            exit(-1);
342	        }
343	        return page;
344	    }
345	
346	    // Write a page to disk
347	    void flush(uint16_t page_id) {
348	        size_t page_offset = page_id * PAGE_SIZE;        
349	
350	        // Move the write pointer
351	        fileStream.seekp(page_offset, std::ios::beg);
352	        fileStream.write(pages[page_id]->page_data.get(), PAGE_SIZE);        
353	        fileStream.flush();
354	    }
```

#### `StorageManager::extend` in `14-buzzdb.cpp:357-379` <a id="ch3-storagemanager-extend-357-379"></a>

The method for allocating a new, empty page on disk and adding it to the database, demonstrating how the file grows.

```cpp {364-368,371}
357	    void extend() {
358	        //std::cout << "Extending database file \n";
359	
360	        // Create a slotted page
361	        auto empty_slotted_page = std::make_unique<SlottedPage>();
362	
363	        // Move the write pointer
364	        fileStream.seekp(0, std::ios::end);
365	
366	        // Write the page to the file, extending it
367	        fileStream.write(empty_slotted_page->page_data.get(), PAGE_SIZE);
368	        fileStream.flush();
369	
370	        // Update number of pages
371	        num_pages += 1;
372	
373	        std::cout << "Loading page \n";
374	
375	        // Load page into memory
376	        auto page_itr = num_pages - 1;
377	        auto page(load(page_itr));
378	        pages.push_back(std::move(page));
379	    }
```

### The Problem with Mixed Concerns

Let's examine an early version of BuzzDB to see this problem in practice. In this version, the main `BuzzDB` class is responsible for everything. It manages an in-memory index, holds the collection of pages, and directly manipulates the database file on disk.

Consider the definition and constructor of the `BuzzDB` class before the storage manager was introduced:

```cpp
// Before: BuzzDB manages I/O directly
class BuzzDB {
private:
    std::map<int, std::vector<int>> index;
    std::fstream file; // Direct file handle

public:
    std::vector<std::unique_ptr<SlottedPage>> pages;
    size_t num_pages = 0;

    BuzzDB() {
        // Create file if needed
        std::ifstream infile(database_filename);
        if (infile.good() == false) {
            std::ofstream outfile(database_filename);
        }

        file.open(database_filename, std::ios::in | std::ios::out);
        file.seekg(0, std::ios::end);
        num_pages = file.tellg() / PAGE_SIZE;

        if (num_pages == 0) {
            extendDatabaseFile();
        } else {
            std::cout << "Loading " << num_pages << " pages \n";
            for (size_t page_itr = 0; page_itr < num_pages; page_itr++) {
                auto loadedPage = SlottedPage::deserialize(file, page_itr);
                pages.push_back(std::move(loadedPage));
            }
        }
    }

    void extendDatabaseFile() {
        // ... logic to write an empty page to the file ...
    }
    // ... other methods for queries, insertions, etc. ...
};
```

The `BuzzDB` class has a `std::fstream file` member, giving it direct control over the database file. The constructor is a complex block of logic that checks if the file exists, creates it if not, opens it, calculates the number of pages based on the file size, and then proceeds to load every single page from disk into the `pages` vector. It even calls a helper method, `extendDatabaseFile`, to grow the file if it's empty.

This design tangles several distinct responsibilities:
1.  **Application Logic:** Managing the `index`.
2.  **Buffer Management:** Holding the collection of in-memory `pages`.
3.  **File Management:** Owning and manipulating the `file` handle.
4.  **I/O Operations:** Reading pages from disk (`SlottedPage::deserialize`) and writing new pages (`extendDatabaseFile`).

Now, let's look at the same `BuzzDB` class after a crucial refactoring that introduced a [`StorageManager` (lines 383-395)](#ch3-buzzdb-383-397).

The transformation is dramatic. The `BuzzDB` class no longer has a file handle, a `pages` vector, or a `num_pages` counter. All of that has been moved. The constructor is now trivial. The class simply declares a `StorageManager sm;` member. All the complex logic for file creation, opening, sizing, and loading is now encapsulated within the `StorageManager`'s own constructor.

This new design is far superior. The `BuzzDB` class can now focus on its primary responsibilities: managing the index and executing queries. When it needs a page, it doesn't perform the I/O itself. Instead, it makes a simple request to its `sm` member, like `sm.load(page_id)`. The `StorageManager` handles the messy details of seeking to the right byte offset and reading the data. This clean separation of concerns makes the code easier to read, test, and evolve.

### Anatomy of the Storage Manager

The `StorageManager` acts as a gatekeeper for the database file. It is the only component in the system that is allowed to directly read from or write to the file. This centralization of I/O logic is the key to its power. By creating this abstraction, we establish a contract: the rest of the database system interacts with *pages*, while the storage manager is responsible for translating those page-level requests into byte-level operations on a file.

Let's look at the structure of the `StorageManager` in BuzzDB. It contains the state that was previously scattered inside the `BuzzDB` class.

```cpp
class StorageManager {
private:
    const std::string database_filename = "buzz.db";
    std::fstream fileStream;

public:
    std::vector<std::unique_ptr<SlottedPage>> pages;
    size_t num_pages = 0;

    StorageManager() {
        // ... constructor logic to open file and load pages ...
    }

    // ... methods like load, flush, extend ...
};
```

The key members are:
*   `fileStream`: An `std::fstream` object that holds the open connection to the database file on disk. This is kept private to ensure that no outside component can bypass the storage manager's API.
*   `num_pages`: A counter that tracks the total number of pages in the database file. This is the authoritative source for the database's size.
*   `pages`: A `std::vector` of `SlottedPage` pointers. In this version of BuzzDB, this vector acts as a simple in-memory cache, or **buffer pool**. At startup, it loads every page from the database file into this vector, and all subsequent operations work on these in-memory copies.

The relationship between the main `BuzzDB` engine and the `StorageManager` can be visualized as a clear hierarchy of responsibility.

```
+-----------------+
|     BuzzDB      |
|-----------------|
| - index         |
| - sm            | --owns--> +--------------------+
+-----------------+           |   StorageManager   |
      |                       |--------------------|
      | requests page         | - fileStream       | (private)
      '---------------------> | - num_pages        |
        (e.g., sm.load(5))    | - pages (vector)   |
                              +--------------------+
                                        |
                                        | interacts with
                                        v
                               +------------------+
                               | buzz.db (file)   |
                               +------------------+
```

When a `BuzzDB` instance is created, its `sm` member is automatically constructed. The `StorageManager`'s constructor then performs the startup sequence: it opens `buzz.db`, determines how many pages it contains, and populates its `pages` vector by reading the entire file. From that point on, the `BuzzDB` object can operate on the data by asking the `StorageManager` for the pages it needs.

### Core I/O Primitives: `load` and `flush`

At the heart of the storage manager are two fundamental operations that move data between the disk and main memory: `load` and `flush`. These methods represent the smallest unit of I/O in the database. Every time the system needs to read a page that isn't already in memory or write a modified page back to disk to make it durable, one of these methods will be called.

#### Loading a Page from Disk

The [`load` (lines 332-343)](#ch3-storagemanager-load-storagemanag-332-354) method is responsible for reading a single page from the database file into a newly allocated block of memory.

Let's break down this critical operation step-by-step:

1.  **Calculate the Offset:** The first line, `fileStream.seekg(page_id * PAGE_SIZE, std::ios::beg)`, is the most important. It tells the file stream where to start reading. The database file is treated as a contiguous array of pages. To find the starting position of any given page, we use the simple formula:

    `offset = page_id * PAGE_SIZE`

    The `seekg` function ("seek get") moves the file's read pointer to this calculated byte offset, measured from the beginning of the file (`std::ios::beg`).

2.  **Allocate Memory:** `auto page = std::make_unique<SlottedPage>();` creates a new `SlottedPage` object on the heap. This object contains a buffer of `PAGE_SIZE` bytes, ready to receive the data from the disk.

3.  **Perform the Read:** `fileStream.read(page->page_data.get(), PAGE_SIZE)` executes the actual I/O. It reads exactly `PAGE_SIZE` bytes from the current position in the file (which we set with `seekg`) and copies them directly into the memory buffer of the `SlottedPage` object. This is a single, blocking I/O call.

4.  **Return the Page:** The method returns the `std::unique_ptr<SlottedPage>`, transferring ownership of the newly loaded page to the caller.

Let's trace a concrete example. Suppose `PAGE_SIZE` is 4096 bytes and the query processor needs to access data on page 3. It would call `sm.load(3)`.

| Step | Action | Calculation/Result |
| :--- | :--- | :--- |
| 1 | Calculate offset | `3 * 4096 = 12288` |
| 2 | Seek file pointer | `fileStream.seekg(12288, ...)` |
| 3 | Allocate buffer | A new 4096-byte buffer is created in memory. |
| 4 | Read from disk | 4096 bytes are read starting from byte 12288 of `buzz.db`. |
| 5 | Return result | A pointer to the in-memory page is returned. |

This `load` primitive is the foundation for all data retrieval. Any time the database needs to access a tuple, it must first identify the `page_id` where that tuple resides and then use `load` to bring that page into memory.

#### Flushing a Page to Disk

The `flush` method is the inverse of `load`. It takes an in-memory page that has been modified and writes its contents back to the corresponding location in the database file, making the changes permanent ([lines 347-353](#ch3-storagemanager-load-storagemanag-332-354)).

The process is symmetric to loading:

1.  **Calculate the Offset:** `size_t page_offset = page_id * PAGE_SIZE;` uses the same formula to determine where the page lives in the file.

2.  **Seek the Write Pointer:** `fileStream.seekp(page_offset, std::ios::beg)` moves the file's *write* pointer (`seekp` for "seek put") to the correct location. It's important that operating systems maintain separate read and write pointers for a file, and here we are explicitly setting the location for the next write.

3.  **Perform the Write:** `fileStream.write(pages[page_id]->page_data.get(), PAGE_SIZE)` executes the I/O. It finds the in-memory copy of the page in the `pages` vector, gets a pointer to its raw byte buffer, and writes `PAGE_SIZE` bytes from that buffer to the file. This overwrites the old version of the page on disk.

4.  **Force to Disk:** `fileStream.flush()` is a crucial final step. Modern operating systems heavily buffer file writes in memory for performance. A call to `write` may only copy the data to an OS buffer, not to the physical disk itself. If the system were to crash before the OS buffer is written, the change would be lost. `fileStream.flush()` requests that the operating system write its buffers for this file to the underlying storage device immediately, providing a guarantee of durability.

Together, `load` and `flush` form a clean and simple API for moving data. The rest of the database system no longer needs to know about file offsets or I/O buffering; it can simply think in terms of page IDs.

### Growing the Database: The `extend` Method

A database is not a static file; it must be able to grow as new data is inserted. When all existing pages are full, the system needs to allocate a new, empty page. The `StorageManager` is responsible for this process through its [`extend` (lines 357-378)](#ch3-storagemanager-extend-357-379) method.

This method orchestrates the allocation of a new page on disk and integrates it into the storage manager's in-memory state.

1.  **Create an Empty Page:** First, an `empty_slotted_page` is created in memory. This is a `SlottedPage` that has been initialized to a valid but empty state, with its header set up correctly.

2.  **Seek to the End:** The call `fileStream.seekp(0, std::ios::end)` is the key to growing the file. It moves the write pointer not to a calculated offset, but to the very end of the file.

3.  **Append the Page:** The `fileStream.write(...)` call now appends the `PAGE_SIZE` bytes of the empty page to the end of the file, increasing its total size. The `flush()` call ensures this extension is durable.

4.  **Update Metadata:** The storage manager increments its internal `num_pages` counter. This is critical; the manager's view of the database size must remain consistent with the physical file's size.

5.  **Load into Buffer Pool:** Finally, the newly created page is loaded into the `pages` vector. This ensures that BuzzDB's simple buffer pool, which expects to hold all pages, is kept up-to-date. The new page is now available for use, and the system can begin inserting tuples into it.

By centralizing file growth logic in the `extend` method, the `StorageManager` maintains its role as the sole authority on the physical layout of the database. This prevents a scenario where one part of the system tries to write to a page that another part doesn't even know exists. This abstraction is the first step toward building a robust and scalable database storage layer.

---

#### Check Your Understanding

1.  **Refactoring for Flexibility:** Suppose you need to change the `PAGE_SIZE` from 4096 to 8192 bytes. In the "after" design with the `StorageManager`, which files and functions would you need to examine and potentially change? How does this compare to the "before" design?

2.  **Scalability Limits:** The current `StorageManager` constructor loads every page from the database file into its `pages` vector at startup. Describe two major problems with this approach for a database that is 100 GB in size.

3.  **Offset Calculation:** If `PAGE_SIZE` is 4096 bytes, what byte offset would `flush(100)` seek to before writing?

4.  **Durability:** A developer proposes removing the `fileStream.flush()` call from the `flush` method to improve performance, arguing that the operating system will eventually write the data anyway. Explain the risk of this change in the context of a database transaction that a user expects to be permanent once it completes.

## The Cost of I/O: A Simple Performance Model

Imagine you've built the first version of a database system. It can store data, and it can retrieve it. You run a simple query to find a single customer record in a file containing a million customers. You hit "enter," and you wait. And wait. The CPU meter on your machine is barely moving, but the hard drive activity light is blinking furiously. Seconds, maybe even minutes, tick by before the result appears. Why is it so slow? The computer's processor can execute billions of instructions per second, yet this seemingly simple task brings the system to a crawl.

The bottleneck isn't the speed of the processor or the amount of memory. The bottleneck is the enormous time gap between the electronic speed of the CPU and the mechanical slowness of the storage device. To process data, it must first be moved from persistent storage (like a hard disk drive or solid-state drive) into main memory. This journey, called an I/O (Input/Output) operation, is often the most expensive part of any database query. The processor spends most of its time waiting for the data to arrive.

To build efficient database systems, we cannot treat all operations as equal. We must understand the physical realities of data storage and develop a way to measure and compare the performance of our algorithms in terms_of their I/O cost. This section introduces a simple but powerful performance model based on one central idea: in a database, the most important resource to manage is not CPU cycles, but disk access. By learning to count and minimize I/O, we can design systems that are orders of magnitude faster.

Source excerpts:

#### `BuzzDB::scanTableToBuildIndex` in `14-buzzdb.cpp:453-475` <a id="ch3-buzzdb-scantabletobuildindex-453-475"></a>

A concrete example of a sequential scan, where the system iterates through all pages to process their contents. This is a fundamental operation to analyze with an I/O cost model.

```cpp {457-461}
453	    void scanTableToBuildIndex(){
454	
455	        std::cout << "Scanning table to build index \n";
456	
457	        for (size_t page_itr = 0; page_itr < sm.num_pages; page_itr++) {
458	            char* page_buffer = sm.pages[page_itr]->page_data.get();
459	            Slot* slot_array = reinterpret_cast<Slot*>(page_buffer);
460	            for (size_t slot_itr = 0; slot_itr < MAX_SLOTS; slot_itr++) {
461	                if (slot_array[slot_itr].empty == false){
462	                    assert(slot_array[slot_itr].offset != INVALID_VALUE);
463	                    const char* tuple_data = page_buffer + slot_array[slot_itr].offset;
464	                    std::istringstream iss(tuple_data);
465	                    auto loadedTuple = Tuple::deserialize(iss);
466	                    int key = loadedTuple->fields[0]->asInt();
467	                    int value = loadedTuple->fields[1]->asInt();
468	
469	                    // Build index
470	                    index[key].push_back(value);
471	                }
472	            }
473	        }
474	
475	    }
```

See [`StorageManager` (lines 332-354)](#ch3-storagemanager-load-storagemanag-332-354).

### The Physics of Disk Access

To understand why I/O is so expensive, we need to look inside a traditional Hard Disk Drive (HDD), which for decades was the primary storage medium for databases. While Solid-State Drives (SSDs) are now common, the design principles developed for HDDs remain profoundly influential, and HDDs are still widely used for cost-effective bulk storage.

An HDD is a mechanical device. It stores data on a set of spinning platters coated with a magnetic material. A read/write head, attached to an actuator arm, moves across the surface of the platters to access the data. Think of it like a sophisticated record player, but with multiple platters and heads, and spinning at thousands of revolutions per minute (RPM).

When the database requests a page of data from a specific location on the disk, the HDD must perform three distinct steps to fulfill the request:

1.  **Seek Time:** The actuator arm must physically move the read/write head from its current position to the correct circular track on the platter. This is a mechanical movement, like a robotic arm swinging into place. It is the slowest part of the process, typically taking several milliseconds (ms).
2.  **Rotational Latency (or Rotational Delay):** Once the head is over the correct track, it must wait for the platter to spin around until the desired data block (or sector) is directly underneath it. On average, this takes half a revolution. For a disk spinning at 7,200 RPM, a full rotation takes about 8.3ms, so the average rotational latency is around 4.15ms. This is another mechanical delay.
3.  **Transfer Time:** Once the head is positioned and the data is spinning underneath it, the data can be read from the magnetic surface and transferred to the system's memory. This part is electronic and is very fast compared to the mechanical delays. The transfer rate depends on the density of the data on the platter and the speed of the connection, but it's typically measured in megabytes per second (MB/s).

The total time to read a single, randomly located page from disk is the sum of these three components:

*Time<sub>I/O</sub> = Seek Time + Rotational Latency + Transfer Time*

The crucial insight is that for a single small read, the first two components—the mechanical delays—completely dominate the total time. Reading a 4KB page from a disk with a 100 MB/s transfer rate takes only 0.04ms. If the seek time is 8ms and the rotational latency is 4ms, the total time is `8ms + 4ms + 0.04ms = 12.04ms`. The actual data transfer accounts for less than 0.4% of the total time! The other 99.6% is spent just getting the head to the right place.

We can visualize the breakdown of a single random I/O operation on a timeline:

```
A Single Random I/O Request (e.g., 12.04 ms total)
|--------------------------------| Seek Time (e.g., 8 ms)
                                 |----------------| Rotational Latency (e.g., 4 ms)
                                                  |·| Transfer Time (e.g., 0.04 ms)
|-------------------------------------------------|>
0 ms                                              ~12 ms
```

This diagram makes the disparity clear. The vast majority of the time is spent on mechanical positioning. This physical reality has a profound implication for how we design database software: the number of times we ask the disk to move its head to a new, random location is the primary driver of performance.

### The Crucial Difference: Random vs. Sequential I/O

The analysis above explains the cost of reading one page from a random location. But what if we need to read many pages? This is where the distinction between *random I/O* and *sequential I/O* becomes the single most important concept for understanding storage performance.

*   **Random I/O** occurs when we access pages that are scattered across different locations on the disk. To read 100 different pages stored at 100 random locations, the disk must perform 100 separate seek and rotational delay operations. The total time is roughly 100 times the cost of a single random I/O.

*   **Sequential I/O** occurs when we access pages that are stored contiguously on the disk, one after the other on the same track (or adjacent tracks). To read 100 sequential pages, the disk pays the price of one seek and one rotational delay to get to the *first* page. After that, the remaining 99 pages can be read as they spin under the head, with no additional mechanical delay. The head just stays put and reads a long, continuous stream of data.

Let's quantify this difference with a worked example. Suppose we have a system with the following typical HDD performance characteristics:

*   Average Seek Time: 8 ms
*   Average Rotational Latency: 4 ms
*   Transfer Rate: 100 MB/s
*   Page Size: 4 KB (0.004 MB)

First, let's calculate the transfer time for a single 4 KB page:

*Transfer Time<sub>1 page</sub> = Page Size / Transfer Rate = 0.004 MB / 100 MB/s = 0.00004 s = 0.04 ms*

Now, let's calculate the total time to read 100 pages under two different scenarios.

**Case A: Random I/O**

The 100 pages are located at random positions on the disk. We must perform a full seek and wait for rotational latency for each and every page.

The general formula is:

*Time<sub>Random</sub>(N) = N × (Seek Time + Rotational Latency + Transfer Time<sub>1 page</sub>)*

Plugging in our values for N=100:

*Time<sub>Random</sub>(100) = 100 × (8 ms + 4 ms + 0.04 ms)*
*Time<sub>Random</sub>(100) = 100 × (12.04 ms)*
*Time<sub>Random</sub>(100) = 1204 ms ≈ **1.2 seconds**

**Case B: Sequential I/O**

The 100 pages are stored contiguously. We perform only one seek and one rotational delay for the entire block of pages.

The general formula is:

*Time<sub>Sequential</sub>(N) = (Seek Time + Rotational Latency) + N × (Transfer Time<sub>1 page</sub>)*

Plugging in our values for N=100:

*Time<sub>Sequential</sub>(100) = (8 ms + 4 ms) + 100 × (0.04 ms)*
*Time<sub>Sequential</sub>(100) = 12 ms + 4 ms*
*Time<sub>Sequential</sub>(100) = **16 ms**

The performance difference is staggering.

| I/O Pattern | Calculation                               | Total Time |
| :---------- | :---------------------------------------- | :--------- |
| Random      | 100 × (8ms + 4ms + 0.04ms)                | 1,204 ms   |
| Sequential  | (8ms + 4ms) + (100 × 0.04ms)              | 16 ms      |
| **Ratio**   | **Random is ~75 times slower**            |            |

Reading the same amount of data sequentially is about 75 times faster than reading it randomly. This isn't a small optimization; it's a fundamental architectural principle. Database systems are designed from the ground up to convert random access patterns into sequential ones whenever possible. This is why we have techniques like indexing, clustering, and careful data placement.

What about SSDs? Solid-State Drives have no moving parts. There are no spinning platters or actuator arms, so seek time and rotational latency are effectively zero. Does this mean the distinction between random and sequential I/O is irrelevant? Not entirely. While the penalty for random access is dramatically lower on an SSD, sequential access is still faster. This is due to the internal architecture of SSDs, which read data in larger blocks, and efficiencies in the operating system's I/O scheduling and device drivers. The performance gap is much smaller than on an HDD, but a well-designed algorithm that favors sequential I/O will still outperform one that doesn't, even on modern hardware.

### The I/O Cost Model: Counting Pages

The worked example above shows that we can, in principle, calculate the time for any database operation by modeling the underlying hardware. However, this is cumbersome. The exact values for seek time, latency, and transfer rate vary between devices and change over time. A model that depends on specific hardware parameters is brittle and not very useful for comparing the fundamental efficiency of different algorithms.

We need a simpler, more abstract model. Given that the mechanical delays of seek and latency are the dominant factors in I/O cost on HDDs, and that even on SSDs the number of I/O requests matters, we can make a powerful simplification: **we will estimate the performance of an algorithm by counting the number of pages it transfers to or from the disk.**

This is the **I/O Cost Model**. Instead of measuring time in milliseconds, we measure cost in units of "pages read" and "pages written."

The model's core assumptions are:
1.  The primary bottleneck is I/O. CPU processing time is considered negligible in comparison.
2.  All page transfers (I/Os) have roughly the same cost.

This model is an abstraction, and it has limitations. It doesn't inherently distinguish between the cost of a random I/O and a sequential I/O. A scan of 100 sequential pages and 100 random page reads are both counted as "100 I/Os." However, when we use the model, we are typically aware of the access pattern. We might analyze the cost of a table scan as *B* sequential I/Os, and the cost of a B-Tree index lookup as *H* random I/Os (where *B* is the number of pages in the table and *H* is the height of the tree). We know the sequential I/Os are cheaper in reality, but the model still allows us to compare the raw number of pages touched, which is an excellent proxy for performance.

The great strength of the I/O cost model is its simplicity and predictive power. If Algorithm A requires 10,000 I/Os to answer a query and Algorithm B requires only 100 I/Os, we can be very confident that Algorithm B will be substantially faster on any storage device, without needing to know anything about the hardware. It allows us to reason about the performance of our designs at a high level and make architectural decisions that will stand the test of time.

> #### Check Your Understanding
>
> A university database contains a `Students` table with 10 million records. The data is stored in 8 KB pages, and 50 student records fit on each page.
>
> 1.  What is the total number of pages required to store the table?
> 2.  Using the I/O cost model, what is the cost of finding a specific student's record if the only way to do so is to scan the entire table from beginning to end?
> 3.  Suppose we have an index that allows us to find the student's record by performing just 3 I/Os. Which approach is better, and by what factor?
>
> **Answer:**
>
> 1.  Total pages = Total Records / Records per Page = 10,000,000 / 50 = 200,000 pages.
> 2.  The cost of a full table scan is the number of pages in the table. The I/O cost is **200,000 I/Os**. This would be a sequential read.
> 3.  The index approach costs **3 I/Os**. These would likely be random reads. Even so, comparing the raw counts, the index is vastly superior. The scan is 200,000 / 3 ≈ 66,667 times more expensive in terms of page accesses. This is the difference between a query that runs in milliseconds and one that takes many minutes.

### Analyzing BuzzDB Operations

In BuzzDB we count transfers at the `StorageManager`. One `load(page_id)` costs **one read I/O**. The `seekg` positions the stream and `read` transfers the page. Going the other way, [`flush` (lines 332-353)](#ch3-storagemanager-load-storagemanag-332-354) costs **one write I/O**.

The outer loop in [`scanTableToBuildIndex` (lines 453-458)](#ch3-buzzdb-scantabletobuildindex-453-475) visits pages 0 through `sm.num_pages - 1`. Starting with an empty cache, that's **`sm.num_pages` read I/Os**. In this version the cost comes when we populate `sm.pages`; iterating over the vector doesn't read the file a second time.

A scan reads the pages in order. On a contiguous file that gives the device a chance to read ahead. The same number of reads scattered across the file can take considerably longer.

For an insert we may need to read the target page first. If we then write it back, that's two transfers, or just one if the page was already in memory. Several inserts into the same page can share that write. Whether the data has reached stable storage is a separate question; here we're counting calls to `load` and `flush`.

Once the file exists, the cost of scanning it is right there in `sm.num_pages`. The person about to load a million rows would like that number a little earlier.

## Key Terms

### Addressing a database file

**Page.** A fixed-size unit of database storage in the [page-addressed file](#ch3-storagemanager-load-storagemanag-332-354). A page may hold several records, or part of a larger object in a design that supports overflow.

**Block.** A unit exposed by a storage layer. A database page can span several device blocks; the two sizes need not agree.

**Page ID.** A logical page number. In a dense, headerless file numbered from zero, multiplying it by the page size gives a byte offset.

**Storage manager.** The component that translates page requests into file operations. [`StorageManager::extend`](#ch3-storagemanager-extend-357-379) grows the file without asking each caller to lay out a new page.

### Paying for a read

**Latency.** The delay before a requested transfer can proceed. A thousand scattered requests can pay that delay a thousand times.

**Bandwidth.** Bytes transferred per unit time once data is flowing. Doubling bandwidth need not halve the elapsed time of a one-page read.

**Sequential access.** Visiting adjacent locations in order. The [index rebuild scan](#ch3-buzzdb-scantabletobuildindex-453-475) has an opportunity to read ahead that a sequence of unrelated lookups may lack.

## Exercises

### A file with a preamble

A new format puts a 512-byte file header before zero-based 4,096-byte pages. The file is 25,088 bytes long. Byte offsets start at zero.

1. Which page contains byte 8,704? Give the offset within that page and the ID of the last complete page.
2. Find the arithmetic in [`load` and `flush`](#ch3-storagemanager-load-storagemanag-332-354) that must change together. Describe what happens to the header if only the reader changes and the writer flushes page zero.

### One request or sixteen?

A controller charges 0.4 ms per request plus 0.01 ms per 4 KiB transferred. Requests run serially with no cache. A scan needs sixteen adjacent 4 KiB pages.

1. Compare sixteen single-page requests with one request for the whole run. Separate startup and transfer time.
2. Now the caller needs only the first and last pages. Is reading the whole run still faster? How much extra data does it move?

### A slow first answer

On startup a fresh process reads every page to rebuild an in-memory index. Its first lookup then takes only a few microseconds.

1. Design two timings that separate the cost of opening the database from the cost of using the index. Where would you count page requests?
2. Predict how each measurement should change if the file doubles but the sought key still occurs once. State one reason the number of device reads could differ from the request count.

## Recommended Papers

### Buying memory or buying reads

[The 5 Minute Rule for Trading Memory for Disc Accesses and the 10 Byte Rule for Trading Memory for CPU Time](https://pages.cs.wisc.edu/~yxy/cs764-f20/papers/5-minute-rule.pdf)

Jim Gray and Franco Putzolu. *SIGMOD*, 1987.

Apply the paper's break-even argument to a page read once per minute and a page read once per week. Which quantities would you need to price again today?

### What lies below a page request

[A Case for Redundant Arrays of Inexpensive Disks (RAID)](https://doi.org/10.1145/50202.50214)

David A. Patterson, Garth Gibson, and Randy H. Katz. *SIGMOD*, 1988.

Track one small logical write through a parity-protected array. Which extra device operations are invisible to the storage manager?
