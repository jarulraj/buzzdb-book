# Chapter 4: Pages, Records, and File Organization

A page has to hold the records, leave room for changes, and keep enough information to find each record again.

## From In--Memory Vectors to On-Disk Pages

At 100 records per page, a million rows occupy 10,000 pages. At 99 they spill onto page 10,102. A few bytes of bookkeeping per record can easily account for the difference.

It's tempting to pack the rows end to end and dispense with the bookkeeping. Deleting the first row exposes the catch. If we slide the others over to close the gap, a perfectly good address for the third row may now lead us to the fourth.

BuzzDB's first `Page` leaves the job of keeping the rows together to a `std::vector`.

See [`Page` (Chapter 2, lines 148-171)](../chapter02/chapter.md#ch2-page-147-171) and [`main` (Chapter 2, lines 304-311)](../chapter02/chapter.md#ch2-main-299-312).

It's worth looking at the two operations that change the length of the vector. One hardly disturbs the other records at all.

### The Problem with a Simple List of Tuples

The vector holds pointers to [`Tuple` objects (Chapter 2, lines 148-151)](../chapter02/chapter.md#ch2-page-147-171). For an insertion, `addTuple` checks the new tuple's size against the space left on the page, calls `tuples.push_back()` if it fits, and updates `used_size`.

The trouble begins when we need to delete a record. The `deleteTuple` method takes the index of the tuple to be removed and performs the deletion in two steps: it updates the [`used_size` (Chapter 2, lines 174-186)](../chapter02/chapter.md#ch2-page-deletetuple-174-187) and then erases the element from the vector.

The line `tuples.erase(it + index)` hides a significant amount of work. A `std::vector` is implemented as a contiguous block of memory. When an element is removed from the middle, the vector must maintain this contiguity. To do so, it shifts every single element that came after the deleted one to the left, filling the gap.

Deleting the first of 100 tuples moves 99 pointers. The tuples themselves can stay where they are in memory, but anyone who saved a vector index now has a problem.

Here's the same operation on a smaller page, this time deleting `T1`. The entries `T0` through `T4` stand for pointers:

```
Initial State (deleting T1 at index 1):
Index:    0    1    2    3    4
        +----+----+----+----+----+
Vector: | T0 | T1 | T2 | T3 | T4 |
        +----+----+----+----+----+
```

Calling `deleteTuple(1)` triggers `tuples.erase(tuples.begin() + 1)`. The vector performs the following work:

1.  Destroys the object at index 1 (`T1`).
2.  Copies the element from index 2 to index 1.
3.  Copies the element from index 3 to index 2.
4.  Copies the element from index 4 to index 3.
5.  Updates its internal size from 5 to 4.

```
Final State:
Index:    0    1    2    3
        +----+----+----+----+
Vector: | T0 | T2 | T3 | T4 |
        +----+----+----+----+
```

This shifting is expensive, but it's only half the problem. The real issue is that this entire model is disconnected from the on-disk reality. The `std::vector` is a purely in-memory abstraction. To make the deletion permanent, the entire, modified page must be written back to the file. The `write` method in this version of BuzzDB does exactly that: it iterates through the *current* state of the in-memory vector and serializes each tuple to a file.

This design forces a costly choice: either our deletions are not durable, or every single deletion requires rewriting an entire 4 KB or 8 KB page to disk, even to remove a tiny 10-byte record.

A more disk-friendly approach avoids physically moving data. Instead of `erase`, we could simply mark the record as invalid. We could add a small header to each record on the page that contains a "valid" bit. A deletion would then become an O(1) operation: find the record and flip its bit from 1 to 0. The data remains in place, but the system knows to ignore it. The space it occupies can be reclaimed later, perhaps when a new record of a similar size needs to be inserted. This "tombstone" approach is far more suitable for page-based storage, as it minimizes the amount of I/O needed to perform small modifications.

### The Durability Dilemma

The conceptual inefficiency of the `std::vector` design leads to a critical, show-stopping bug related to durability. Because the in-memory representation is so different from a format that can be efficiently modified on disk, the v010 BuzzDB implementation doesn't even try to persist changes. The `deleteTuple` method modifies the in-memory `Page` object, but it never writes those changes back to the file.

The [`main` (Chapter 2, lines 304-311)](../chapter02/chapter.md#ch2-main-299-312) function of the program demonstrates this failure perfectly.

Let's walk through what happens at runtime:

1.  **Line 305**: `Page::deserialize` is called. It opens the file, reads the number of tuples, and then reads each tuple's data, constructing a new `Page` object in memory. Let's say the file contains three tuples: (Alice, 100), (Bob, 200), (Charlie, 300). The `loadedPage->tuples` vector now holds these three records.
2.  **Line 308**: `loadedPage->deleteTuple(0)` is called. The code finds the first tuple, (Alice, 100), and removes it from the in-memory vector. The `loadedPage->tuples` vector now contains only two records: (Bob, 200) and (Charlie, 300). The on-disk file, however, has not been touched. It still contains all three original records.
3.  **Line 311**: `Page::deserialize` is called *again*. It opens the very same file, which is still in its original state. It reads the tuple count (three) and proceeds to load (Alice, 100), (Bob, 200), and (Charlie, 300) into a *second* `Page` object, `loadedPage2`.

From the program's perspective, the tuple for Alice has magically reappeared. The deletion was an illusion, a temporary change to a local, in-memory copy of the data. This violates the core promise of a database.

To fix this, one might be tempted to add a call to `page->write()` at the end of `deleteTuple`. While this would make the deletion durable, it would do so at an enormous performance cost. As we saw, `write` serializes the entire vector. Deleting one tuple would mean rewriting the whole page to disk. If you deleted 100 separate tuples, you would rewrite the entire page 100 times!

This dilemma reveals a foundational principle of database storage design: the in-memory format of a page must closely mirror its on-disk layout. The page should be treated as a block of bytes that can be read from disk into a memory buffer, modified directly in that buffer, and then written back to disk. An abstraction like `std::vector`, which hides the byte-level layout and encourages expensive, whole-object rewrites, is fundamentally at odds with this principle.

### Goals for a Page Format

The failures of the simple vector-based approach teach us what a robust on-disk page format must achieve. We can distill our observations into a set of clear design goals that will guide us toward a better solution.

| Feature | Pros (v010 `std::vector` approach) | Cons (v010 `std::vector` approach) |
| :--- | :--- | :--- |
| **Simplicity** | Easy to implement and understand using standard library components. | Hides the complexity of on-disk layout, leading to incorrect assumptions about performance and durability. |
| **Deletion** | — | Inefficient in-memory operation (O(N) data shifting). Requires rewriting the entire page to persist. |
| **Insertion** | Efficient for appends (`push_back`). | Requires rewriting the entire page to persist any change. |
| **Space Mgmt** | Handled automatically in memory by the vector. | Poor on-disk space reuse after deletions. Leads to fragmentation unless the entire page is rewritten. |
| **Durability** | — | Not durable by default. Operations are in-memory only. Persisting changes is inefficient (full page rewrite). |

Based on these shortcomings, we can define the goals for a professional-grade page format:

1.  **Efficient Record Operations:** Inserts, updates, and especially deletes of records should be fast. A deletion should not require shifting large amounts of data within the page. It should be an O(1) operation in terms of page modification, though finding the record might take longer.
2.  **Good Space Utilization:** The format must be able to reclaim the space freed by deleted records. When a new record is inserted, the page should be able to use any available free space "holes" to avoid growing the file unnecessarily. This minimizes wasted space, or *internal fragmentation*.
3.  **Support for Variable-Length Data:** Real-world data is rarely fixed-size. A page format must elegantly handle records of different lengths without creating large pockets of unusable space or requiring expensive reorganization.
4.  **Direct On-Disk Mapping:** The in-memory data structure for a page should be a direct reflection of its on-disk byte layout. This allows the database to read a page from disk into a memory buffer, operate on the bytes in that buffer, and write the buffer back to disk with minimal translation overhead.

These goals point toward a structure that is more deliberate and lower-level than a generic container like `std::vector`. We need to manage the bytes within the page ourselves, keeping track of where records are, where the free space is, and how many records we have. In the next section, we will examine the **slotted page** architecture, a classic and widely-used design that directly addresses all of these goals.

> #### Check Your Understanding
>
> 1.  **Performance Cost:** Suppose a page is 4096 bytes. It is currently holding 200 tuples, each of which is 20 bytes long. Using the v010 `Page` implementation, you call `deleteTuple(0)`. Approximately how many bytes of tuple data must be shifted within the in-memory `std::vector` to fill the gap? What if you called `deleteTuple(199)` (the last tuple) instead?
>
> 2.  **Design Fix:** How would you modify the v010 `Page` class to fix the durability bug where deletions are not saved to disk? Write down the one or two lines of code you would add and identify which method they would go in. What is the primary performance drawback of your fix?

## The Slotted Page: A Flexible Page Layout

In our initial, simplified database, we treated a page of data much like an in-memory `std::vector`. This was a convenient starting point, allowing us to `push_back` new records and manage them with familiar tools. However, this convenience hides significant problems that arise the moment we move from a transient, in-memory model to a persistent, on-disk one. A database must be able to store records of varying sizes—think of a user profile with a short username versus one with a long bio—and it must handle insertions and deletions efficiently, even in the middle of a massive file.

The `std::vector` approach fails on both counts. First, to handle variable-sized records, our `vector` stored pointers (`std::unique_ptr<Tuple>`), but memory addresses are meaningless once the program terminates and the data is written to disk. We need a way to manage raw bytes directly. Second, deleting an element from the middle of a vector is notoriously inefficient. An operation like `vector::erase` requires shifting every subsequent element to close the gap, an operation that translates into a cascade of expensive disk I/O. Imagine deleting a single 100-byte record and having to rewrite the next 4 kilobytes of data just to keep the array contiguous.

To build a robust storage manager, we need a page format designed from the ground up for on-disk life. It must be able to manage variable-sized records within a fixed-size page and support fast, localized deletions without catastrophic performance penalties. The industry-standard solution to this challenge is a page layout known as the **slotted page**. This design introduces a small amount of overhead in the form of a directory, but in return, it provides the flexibility and performance necessary for a real database system.

Source excerpts:

#### `SlottedPage` in `14-buzzdb.cpp:166-186` <a id="ch4-slottedpage-166-186"></a>

The definitions for the `Slot` struct and the `SlottedPage` class, including its constructor which initializes the slot directory.

```cpp {167-169,175-176}
166	struct Slot {
167	    bool empty = true;                 // Is the slot empty?    
168	    uint16_t offset = INVALID_VALUE;    // Offset of the slot within the page
169	    uint16_t length = INVALID_VALUE;    // Length of the slot
170	};
171	
172	// Slotted Page class
173	class SlottedPage {
174	public:
175	    std::unique_ptr<char[]> page_data = std::make_unique<char[]>(PAGE_SIZE);
176	    size_t metadata_size = sizeof(Slot) * MAX_SLOTS;
177	
178	    SlottedPage(){
179	        // Empty page -> initialize slot array inside page
180	        Slot* slot_array = reinterpret_cast<Slot*>(page_data.get());
181	        for (size_t slot_itr = 0; slot_itr < MAX_SLOTS; slot_itr++) {
182	            slot_array[slot_itr].empty = true;
183	            slot_array[slot_itr].offset = INVALID_VALUE;
184	            slot_array[slot_itr].length = INVALID_VALUE;
185	        }
186	    }
```

#### `SlottedPage::addTuple` in `14-buzzdb.cpp:188-252` <a id="ch4-slottedpage-addtuple-188-252"></a>

The implementation of tuple insertion in a slotted page, showing how it finds an empty slot and copies serialized data into the page buffer.

```cpp {196,201-205,242-244,247-249}
188	    // Add a tuple, returns true if it fits, false otherwise.
189	    bool addTuple(std::unique_ptr<Tuple> tuple) {
190	
191	        // Serialize the tuple into a char array
192	        auto serializedTuple = tuple->serialize();
193	        size_t tuple_size = serializedTuple.size();
194	
195	        //std::cout << "Tuple size: " << tuple_size << " bytes\n";
196	        assert(tuple_size == 38);
197	
198	        // Check for first slot with enough space
199	        size_t slot_itr = 0;
200	        Slot* slot_array = reinterpret_cast<Slot*>(page_data.get());        
201	        for (; slot_itr < MAX_SLOTS; slot_itr++) {
202	            if (slot_array[slot_itr].empty == true and 
203	                slot_array[slot_itr].length >= tuple_size) {
204	                break;
205	            }
206	        }
207	        if (slot_itr == MAX_SLOTS){
208	            //std::cout << "Page does not contain an empty slot with sufficient space to store the tuple.";
209	            return false;
210	        }
    ...
232	        if(offset + tuple_size >= PAGE_SIZE){
233	            slot_array[slot_itr].empty = true;
234	            slot_array[slot_itr].offset = INVALID_VALUE;
235	            return false;
236	        }
237	
238	        assert(offset != INVALID_VALUE);
239	        assert(offset >= metadata_size);
240	        assert(offset + tuple_size < PAGE_SIZE);
241	
242	        if (slot_array[slot_itr].length == INVALID_VALUE){
243	            slot_array[slot_itr].length = tuple_size;
244	        }
245	
246	        // Copy serialized data into the page
247	        std::memcpy(page_data.get() + offset, 
248	                    serializedTuple.c_str(), 
249	                    tuple_size);
250	
251	        return true;
252	    }
```

#### `SlottedPage::deleteTuple` in `14-buzzdb.cpp:254-266` <a id="ch4-slottedpage-deletetuple-254-266"></a>

The implementation of tuple deletion, which simply marks a slot as empty. This is a key contrast to the inefficient vector-based deletion in v010.

```cpp {258-261}
254	    void deleteTuple(size_t index) {
255	        Slot* slot_array = reinterpret_cast<Slot*>(page_data.get());
256	        size_t slot_itr = 0;
257	        for (; slot_itr < MAX_SLOTS; slot_itr++) {
258	            if(slot_itr == index and
259	               slot_array[slot_itr].empty == false){
260	                slot_array[slot_itr].empty = true;
261	                break;
262	               }
263	        }
264	
265	        //std::this_thread::sleep_for(std::chrono::milliseconds(100));
266	    }
```

See [`deleteTuple` (Chapter 2, lines 174-187)](../chapter02/chapter.md#ch2-page-deletetuple-174-187).

### Anatomy of a Slotted Page

A slotted page, at its core, is still just a fixed-size block of bytes, typically 4KB, 8KB, or 16KB. The magic lies in how we organize the contents of that block. Instead of just packing record data back-to-back, we divide the page into three distinct regions: a header containing metadata, a slot directory (or slot array) that acts as an index for the records on the page, and a data area where the actual record bytes are stored.

The canonical layout for a slotted page arranges these components to manage free space efficiently. The header and slot directory are placed at the beginning of the page, growing forward. The record data is placed at the end of the page, growing backward. The space between them is the contiguous free space available for new records.

```
  Page Start                                                     Page End
  +---------------------------------------------------------------------+
  | Header | Slot Array --> | <-- Free Space --> | <-- Record Data      |
  +---------------------------------------------------------------------+
```

This classic design has a clever property: the page is full only when the slot array and the record data "meet in the middle." This ensures that all available space can be used, regardless of whether the pressure comes from adding many small records (growing the slot array) or a few very large ones (consuming the data area).

Let's see how BuzzDB implements this fundamental structure. In version v014, the simple `std::vector`-based `Page` is replaced with a `SlottedPage` class. This class manages a raw byte buffer, [`page_data` (lines 173-175)](#ch4-slottedpage-166-186), which is our fixed-size block of memory.

Within this `page_data` buffer, BuzzDB establishes the slot directory. The directory is an array of `Slot` structs, placed right at the beginning of the page. The [`Slot` (lines 166-169)](#ch4-slottedpage-166-186) struct is the heart of the indirection mechanism.

Each `Slot` acts as a "pointer" to a record on the page. It contains three crucial pieces of information:
1.  `empty`: A simple boolean flag that tells us if this slot is currently in use or is available for a new record.
2.  `offset`: The byte offset from the beginning of the page where the actual record data starts. This is our indirection layer. Instead of a memory pointer, we have a stable page-relative offset.
3.  `length`: The size, in bytes, of the record data. This is essential for handling variable-sized records.

When a `SlottedPage` is first created, its constructor immediately lays down the structure for this directory. It treats the beginning of the `page_data` buffer as an array of [`Slot` (lines 178-184)](#ch4-slottedpage-166-186)s and initializes each one to a default "empty" state.

This `reinterpret_cast` is a powerful C++ feature that tells the compiler, "Treat this block of raw `char` bytes as if it were an array of `Slot` structs." This is how the logical structure of the slot directory is imposed onto the physical byte buffer of the page. The total space reserved for this directory is `sizeof(Slot) * MAX_SLOTS`, which BuzzDB stores in the `metadata_size` member.

One small deviation in BuzzDB's implementation from the classic diagram is how it grows the data area. Instead of growing backward from the end of the page, BuzzDB's records are packed sequentially starting right after the slot directory. While this simplifies offset calculation, it means that free space is always at the end of the page rather than in a central, contiguous block. This is a perfectly valid design choice with its own set of trade-offs, which we will explore as we examine insertions and deletions.

### Inserting a Record

With the page structure in place, let's trace the process of adding a new record. The `SlottedPage::addTuple` method orchestrates this entire operation, from finding space to copying the data. We can break its logic down into a few key steps.

**A Worked Example**

To make this concrete, let's assume the following parameters for our BuzzDB page:
*   `PAGE_SIZE`: 1024 bytes
*   `MAX_SLOTS`: 10
*   `sizeof(Slot)`: 6 bytes (a reasonable assumption for two `uint16_t` and one `bool` with padding)

This means the `metadata_size` for the slot directory is `10 * 6 = 60` bytes. Our brand-new, empty page looks like this in memory:

```
Bytes 0-59:   [ Slot 0 ] [ Slot 1 ] ... [ Slot 9 ] (all marked 'empty')
Bytes 60-1023: [ Free Space (964 bytes) ]
```

Let's insert **T1**, a record that serializes to 38 bytes. That number is more than a convenient example. In v014, `addTuple` actually asserts that `tuple_size == 38`. The slot has room to describe a variety of lengths, but the code we're running expects just one.

**Step 1: Serialize the Tuple**
The first thing `addTuple` does is convert the logical [`Tuple` (lines 192-193)](#ch4-slottedpage-addtuple-188-252) object into a flat sequence of bytes.

This serialized form is what will actually be stored on the page.

**Step 2: Find an Available Slot**
The method then scans the slot directory from the beginning, looking for the first entry where `empty` is [`true` (lines 201-204)](#ch4-slottedpage-addtuple-188-252).

For our first insert, this is trivial: `slot_itr` will be 0. The second part of the condition, `length >= tuple_size`, is more relevant when we reuse space from deleted records, as we'll see later.

**Step 3: Calculate the Data Offset**
Next, the code determines where in the `page_data` buffer to place the 38 bytes of T1. Since this is the first record ever inserted into this page, its slot's `offset` is `INVALID_VALUE`. The logic handles this case specifically:
```cpp
if (slot_array[slot_itr].offset == INVALID_VALUE){
    if(slot_itr != 0){
        // ... logic for subsequent tuples
    }
    else{
        offset = metadata_size; // offset = 60
    }
    slot_array[slot_itr].offset = offset;
}
```
For slot 0, the offset is simply `metadata_size`. The data for T1 will start at byte 60, immediately following the slot directory.

**Step 4: Copy the Data**
Before copying, the method performs a final sanity check to ensure the record actually fits on the page. `if(offset + tuple_size >= PAGE_SIZE)` checks if writing 38 bytes at offset 60 would overflow our 1024-byte page. It won't, so we proceed. The slot's metadata is updated, and [`std::memcpy` (lines 233-249)](#ch4-slottedpage-addtuple-188-252) performs the crucial byte-level copy.

After this first insertion, our page state has changed significantly.

| Action | Slot 0 State (`empty`, `offset`, `length`) | Slot 1 State (`empty`, `offset`, `length`) | `page_data` Layout |
| :--- | :--- | :--- | :--- |
| Initial State | (true, INV, INV) | (true, INV, INV) | `[Slots (60B)] [Free Space (964B)]` |
| Insert T1 (38B) | (false, 60, 38) | (true, INV, INV) | `[Slots (60B)] [T1 (38B)] [Free Space (926B)]` |

Now let's insert **T2**, another record of the same size.
1.  **Serialize:** `tuple_size` is 38.
2.  **Find Slot:** The loop scans past slot 0 (which is no longer empty) and finds the next available slot at index 1.
3.  **Calculate Offset:** This time, `slot_itr` is 1, so the `else` branch is skipped. The code calculates the new offset based on the previous slot's position and size.
    ```cpp
    auto prev_slot_offset = slot_array[slot_itr - 1].offset; // 60
    auto prev_slot_length = slot_array[slot_itr - 1].length; // 38
    offset = prev_slot_offset + prev_slot_length;           // offset = 98
    ```
    T2 will be placed at byte 98, immediately following T1.
4.  **Copy Data:** The space check passes (`98 + 38 < 1024`), the slot metadata is updated, and `memcpy` copies the 38 bytes of T2 into the page.

Our trace table now looks like this:

| Action | Slot 0 State (`empty`, `offset`, `length`) | Slot 1 State (`empty`, `offset`, `length`) | `page_data` Layout |
| :--- | :--- | :--- | :--- |
| Initial State | (true, INV, INV) | (true, INV, INV) | `[Slots (60B)] [Free Space (964B)]` |
| Insert T1 (38B) | (false, 60, 38) | (true, INV, INV) | `[Slots (60B)] [T1 (38B)] [Free Space (926B)]` |
| Insert T2 (38B) | (false, 60, 38) | (false, 98, 38) | `[Slots (60B)] [T1 (38B)] [T2 (38B)] [Free Space (888B)]` |

This process of appending records continues until either all slots are filled or there is no more room at the end of the page for the next record. This append-only strategy for new records is simple and efficient.

### Deleting a Record and Internal Fragmentation

The true elegance of the slotted page design becomes apparent when we consider deletions. In our earlier `std::vector`-based page from BuzzDB v010, deleting a tuple was a costly affair (see [`deleteTuple`, Chapter 2, lines 174-186](../chapter02/chapter.md#ch2-page-deletetuple-174-187)).

The call to `tuples.erase()` would trigger a ripple effect. If we deleted the first of 100 tuples, the remaining 99 would have to be shifted one position to the left to fill the gap. On disk, this translates to reading and rewriting a potentially large amount of data, turning a conceptually simple operation into a performance bottleneck.

The slotted page architecture solves this problem with remarkable efficiency. Let's look at the implementation in [`SlottedPage::deleteTuple` (lines 254-261)](#ch4-slottedpage-deletetuple-254-266) from v014.

The difference is stark. Instead of moving any record data, the method simply finds the corresponding slot and flips its `empty` flag from `false` to `true`. That's it. The 38 bytes of data for T1 are still physically present on the page at offset 60, but the slot directory now marks them as garbage. This operation is extremely fast—it modifies only a single bit in the page's metadata region.

This speed, however, comes with a trade-off. By not moving data, we create a "hole" in the data area. This unused space within the allocated bounds of a page is known as **internal fragmentation**.

Let's continue our worked example. Suppose we now delete T1 (at slot 0). The `deleteTuple(0)` call sets `slot_array[0].empty = true`. The page state becomes:

| Action | Slot 0 State (`empty`, `offset`, `length`) | Slot 1 State (`empty`, `offset`, `length`) | `page_data` Layout |
| :--- | :--- | :--- | :--- |
| ... | ... | ... | ... |
| Delete T1 | (true, 60, 38) | (false, 98, 38) | `[Slots (60B)] [HOLE (38B)] [T2 (38B)] [Free Space (888B)]` |

Notice that the `offset` and `length` in slot 0 survive the deletion. Along comes **T3**, another 38-byte record. Slot 0 is empty, `38 >= 38`, and we already know exactly where to put the bytes:

```cpp
else{
    offset = slot_array[slot_itr].offset; // offset = 60
}
```
T3 overwrites T1's 38 bytes. Slot 0 is live again, T2 hasn't moved an inch, and the 888 bytes at the end of the page are still available.

What if we wanted to store a 30-byte record instead? With assertions enabled, v014 stops us before we even get to the loop. Simply removing the assertion wouldn't quite do the job, either. The code sets `length` only for a fresh slot, so the reused slot would still report 38 bytes. A variable-length implementation has to decide what to do with those eight spare bytes. A 40-byte record presents the opposite problem: we'd have to look elsewhere, leaving the hole behind.

### Record IDs: Stable Pointers to Data

The slot directory does more than just enable efficient deletions; it provides a critical level of indirection that allows the rest of the database to refer to records in a stable and persistent way.

Consider an index, such as a B-Tree, which we will cover in a later chapter. An index's primary job is to store key values (e.g., a user ID) and pointers to the full records that contain those keys. What should that "pointer" look like? A raw byte offset is a poor choice. As we'll see, a database sometimes needs to reorganize a page to clean up fragmented space. This process, called compaction, involves moving records around, which would change their byte offsets and invalidate any external pointers.

The slotted page provides the perfect solution: the **Record ID**, or **RID**. An RID is a logical address that uniquely identifies a record within the entire database. It is typically composed of two parts:

`RID = (page_id, slot_id)`

1.  **`page_id`**: The number of the page within the file where the record resides.
2.  **`slot_id`**: The index of the slot in that page's slot directory that points to the record.

This two-part address is exceptionally stable. An index can store the RID `(23, 4)` to refer to a specific record. To fetch that record, the database system performs a two-step lookup:
1.  Use the `page_id` (23) to read the correct page from disk into memory.
2.  Use the `slot_id` (4) as an index into that page's slot array to find the `offset` and `length` of the record's data.
3.  Use the offset and length to access the record data within the page buffer.

The beauty of this scheme is that even if we move the record's data to a different offset within page 23, the RID `(23, 4)` remains valid. We only need to update the `offset` value stored inside `slot_array[4]` on that single page. All external references from indexes and other database structures remain correct. This indirection is a cornerstone of modern database architecture, providing the flexibility to manage physical storage without breaking logical references.

> #### Check Your Understanding
>
> 1.  A BuzzDB table file consists of 4KB pages, numbered 0 to 99. Each page is configured with `MAX_SLOTS = 128`. How would you represent the RID for the 10th record on page 42? (Assume both page and slot numbers are 0-indexed).
> 2.  Why is an RID a more robust pointer than a direct file offset (e.g., byte 174,080 in the table file)?

### The Compaction Trade-off

We've established that fast deletions lead to internal fragmentation, where a page can be riddled with unused holes. While BuzzDB's `addTuple` logic can reuse these holes if a new record is small enough, this is not a complete solution. Over time, a page might have plenty of total free space, but it's all in small, non-contiguous chunks, preventing the insertion of a larger new record.

The solution to this problem is **page compaction** (also called reorganization). Compaction is the process of tidying up a page by eliminating all the holes and making the free space contiguous again. The algorithm is straightforward:
1.  Iterate through the slot directory.
2.  Keep track of a "high water mark" for where the next compacted record should be placed.
3.  For each active (non-empty) slot, move its data from its current fragmented location to the high water mark.
4.  Update the `offset` in that slot to point to the new, compacted location.
5.  Advance the high water mark by the length of the record just moved.

After sliding all the records together, the page's data area is once again neatly packed at the beginning, and all the free space is consolidated into a single, contiguous block at the end, ready to accommodate new insertions of any size.

While effective, compaction is not a free operation. It requires reading the entire page, moving potentially large amounts of data within the memory buffer, and then writing the entire modified page back to disk. This incurs both CPU and I/O costs. This presents a classic engineering trade-off: do you pay the price of compaction to reclaim space, or do you accept a certain level of fragmentation to maintain high performance for deletions?

BuzzDB v014, in its current form, **does not implement compaction**. Its `deleteTuple` method only marks a slot as empty. This is a pragmatic choice, common in many systems. The cost of fragmentation is often acceptable, and compaction is treated as a maintenance task to be run periodically or only when a page's free space drops below a critical threshold. By omitting compaction, the core logic remains simpler and the performance of individual `delete` operations is maximized. This design choice highlights that building a database is a constant balancing act between performance, space efficiency, and implementation complexity.

> #### Check Your Understanding
>
> 1.  Describe a scenario where a page could be unable to accept a new 100-byte record, even though the sum of all its free "holes" is over 500 bytes.
> 2.  Database administrators often have to decide on a compaction policy. When might it be a good idea for a DBMS to trigger page compaction? Consider different triggers (e.g., during idle periods, when an insertion fails due to fragmentation, when a page's fragmentation level exceeds 20%). What are the performance implications of each policy?

## Record Formats: From Tuples to Bytes

The slotted page architecture from the previous section gives us a powerful mechanism for managing space on a page. It tells us *where* to find a record's data, providing a stable `(page_id, slot_id)` pointer that survives deletions and data movement within the page. However, the slot directory only points to a starting byte and tells us the record's length. It offers no opinion on what the sequence of bytes at that location actually *means*. A record is, from the page's perspective, just an opaque blob of data.

How do we transform a logical concept—like a student's ID, name, and GPA—into that blob of bytes? And, crucially, how do we reverse the process to reconstruct the logical tuple when we read it back from the disk? This is the fundamental problem of record formatting. The process of converting an in-memory data structure into a format suitable for storage is called **serialization**, and the reverse process is **deserialization**.

Imagine we have a simple `students` table with three columns: `id` (an integer), `name` (a string), and `gpa` (a floating-point number). A single row, or tuple, might be `(101, 'Alice', 3.8)`. A naive approach to serialization might be to simply copy the raw binary representations of these values into a contiguous block of memory. But this immediately creates ambiguity. An integer might take 4 bytes and a double might take 8, but how long is the string 'Alice'? Without a clear rule for where one field ends and the next begins, the data is unparsable. The record format must encode not just the data values, but also enough structural information to resolve these ambiguities.

Source excerpts:

#### `Tuple::serialize` in `14-buzzdb.cpp:130-151` <a id="ch4-tuple-serialize-130-151"></a>

The serialization logic for a Tuple, which converts the in-memory object into a string representation suitable for storing on a page.

```cpp {132-135,146-148}
130	    std::string serialize() {
131	        std::stringstream buffer;
132	        buffer << fields.size() << ' ';
133	        for (const auto& field : fields) {
134	            buffer << field->serialize();
135	        }
136	        return buffer.str();
137	    }
138	
139	    void serialize(std::ofstream& out) {
140	        std::string serializedData = this->serialize();
141	        out << serializedData;
142	    }
143	
144	    static std::unique_ptr<Tuple> deserialize(std::istream& in) {
145	        auto tuple = std::make_unique<Tuple>();
146	        size_t fieldCount; in >> fieldCount;
147	        for (size_t i = 0; i < fieldCount; ++i) {
148	            tuple->addField(Field::deserialize(in));
149	        }
150	        return tuple;
151	    }
```

Every database system must define a serialization format for its records. This choice is a core design decision, creating a trade-off between storage efficiency, parsing speed, and implementation simplicity. In this section, we will examine BuzzDB's straightforward, text-based approach to this challenge and contrast it with the more complex and performant binary formats used in production database systems.

### BuzzDB's Serialization Strategy

BuzzDB opts for a simple and human-readable serialization format. Instead of packing data into a dense binary structure, it converts every tuple into a plain string. This approach prioritizes ease of implementation and debugging over raw performance, which is a common and sensible trade-off for a teaching system.

The logic for this conversion is found in the [`Tuple::serialize` (lines 130-136)](#ch4-tuple-serialize-130-151) method. Let's look at its implementation.

The process is compositional. The `Tuple` object doesn't need to know the intricate details of how to serialize every possible data type. Instead, it follows a simple two-step recipe:
1.  It first writes the total number of fields in the tuple, followed by a space delimiter. This acts as a header for the serialized record, telling the deserializer how many fields to expect.
2.  It then iterates through its collection of `Field` objects and delegates the serialization task to each one, appending the result to the buffer.

The real work of converting individual values happens within the `Field::serialize` method (not shown here). To understand the complete output, let's assume a plausible implementation for `Field::serialize` that matches BuzzDB's text-based philosophy. A common pattern is to encode each field as a type identifier character, a space, the value converted to a string, and a final trailing space.

-   An `IntegerField` with value `101` would serialize to the string `"i 101 "`.
-   A `StringField` with value `"buzz"` would serialize to `"s buzz "`.
-   A `DoubleField` with value `12.34` would serialize to `"f 12.34 "`.

With this assumption, we can trace the serialization of a sample tuple representing `(101, 'buzz', 12.34)`.

| Step                               | Buffer Content                  | Explanation                                         |
| ---------------------------------- | ------------------------------- | --------------------------------------------------- |
| 1. `buffer << fields.size()`       | `"3"`                           | The tuple has three fields.                         |
| 2. `buffer << ' '`                 | `"3 "`                          | Add a space delimiter.                              |
| 3. `buffer << field1->serialize()` | `"3 i 101 "`                    | Serialize the integer field.                        |
| 4. `buffer << field2->serialize()` | `"3 i 101 s buzz "`             | Serialize the string field.                         |
| 5. `buffer << field3->serialize()` | `"3 i 101 s buzz f 12.34 "`      | Serialize the double field.                         |
| 6. `return buffer.str()`           | `"3 i 101 s buzz f 12.34 "`      | The final string is returned.                       |

This resulting string is what gets stored as the record's data on a slotted page.

This text-based format has two significant advantages. First, it is **simple to implement**. The logic relies on standard C++ stream operations, which handle the conversion of numbers to text automatically. Second, it is **highly debuggable**. If you were to inspect the raw bytes of a BuzzDB data page, you could immediately read the content of the records without needing special tools. This transparency is invaluable for learning and troubleshooting.

However, these advantages come at a steep price in performance and efficiency.
-   **Space Overhead:** Storing data as text is often wasteful. A four-byte integer like `101` is stored as the three-character string `"101"`, which takes 3 bytes. This seems efficient, but a larger integer like `2000000000` takes 10 bytes as a string, whereas its native binary representation is still only 4 bytes. Furthermore, the type identifiers (`i`, `s`, `f`) and the space delimiters add bytes to every single field in every single record. For a table with billions of rows, this overhead adds up substantially.
-   **Parsing Cost:** The CPU cost of deserialization is high. To reconstruct the tuple, the system must parse the string, identify the type characters, and then call expensive string-to-number conversion functions (like `std::stod` or `std::stoi`) for each numeric field. A binary format, by contrast, allows the system to simply copy bytes from the record into memory and interpret them directly, which is orders of magnitude faster.

For these reasons, production database systems almost universally use compact binary record formats. BuzzDB's choice is a deliberate simplification for pedagogical clarity, highlighting the core problem of serialization without getting bogged down in the complexities of binary data packing.

### Handling Variable-Length Data

The slotted page architecture elegantly handles variable-length *records*. A small record and a large record can coexist on the same page because the slot directory tracks the size of each one individually. But within a single record, we face a similar problem at a smaller scale: how does the record format handle variable-length *fields*?

A tuple like `(101, 'Databases', 3.9)` contains an integer, a floating-point number, and a string. The integer and float have a fixed size in memory (e.g., 4 and 8 bytes, respectively). The string, however, has a variable size. The record format must be able to accommodate the string `'SQL'` (3 bytes) just as easily as `'Introduction to Modern Database Systems'` (38 bytes).

BuzzDB's text-based serialization handles this naturally. Because the entire record is just a stream of characters, a longer string simply results in a longer stream. The space character acts as a delimiter, signaling the end of the string value. This works for simple strings, but it has a critical weakness: what if the string itself contains a space? The current format would incorrectly parse `"hello world"` as two separate fields. Production text formats like CSV (Comma-Separated Values) solve this with quoting rules (e.g., enclosing the string in double quotes), but BuzzDB's simple implementation does not.

High-performance database systems take a different, more robust approach using a binary, offset-based layout. In this model, a record is divided into a header and a data area. The fixed-length fields are typically stored first, followed by the variable-length data. The header contains an array of offsets, or pointers, that indicate where each variable-length field begins within the record's data area.

Consider a record for a tuple `(101, 'CompSci', 5)` with the schema `(id INT, name VARCHAR, dept_id INT)`. Here, `id` and `dept_id` are fixed-size (4 bytes), while `name` is variable. A common binary layout would place all fixed-size data together at the beginning of the record to ensure predictable alignment and access patterns. The variable-size data is appended at the end.

The record structure might look like this:

```
A typical binary record layout for (101, 'CompSci', 5)

       +===============+================+================+
Bytes  |    0 - 3      |     4 - 7      |     8 - 11     |
       +===============+================+================+
Field  | Header:       | id (INT)       | dept_id (INT)  |
Value  | Offset to name | 101            | 5              |
       | (value = 12)   | (binary)       | (binary)       |
       +===============+================+================+
       |                  12 - 18                       |
       +================================================+
Field  | name (VARCHAR)                                 |
Value  | 'C' 'o' 'm' 'p' 'S' 'c' 'i'                    |
       +================================================+
```

To parse this record, the system would:
1.  Read the fixed-size fields `id` and `dept_id` directly from their known offsets (byte 4 and byte 8).
2.  Read the header at byte 0 to find the offset for the `name` field. The header contains the value `12`.
3.  Jump to byte 12 in the record to start reading the string `'CompSci'`. The length of the string can be determined by subtracting its start offset from the start offset of the *next* variable-length field, or from the total record length if it's the last one.

This offset-based approach has two major advantages over BuzzDB's delimited text format:
1.  **Direct Access:** To access the 10th field in a record, you don't need to scan and parse the first nine. If the field is fixed-length, its position can be calculated from the schema. If it's variable-length, its position can be found with a single lookup in the record's offset array. This is dramatically faster for records with many columns.
2.  **Data Independence:** The format is not dependent on special delimiter characters. A string can contain any sequence of bytes (except perhaps a null terminator, depending on the specific string implementation), providing much more flexibility.

The trade-off is increased complexity. The logic for building and parsing these binary structures is more intricate than simply writing to a string stream. Once again, BuzzDB chooses simplicity to make the core concepts clear.

### The Role of the System Catalog

We've seen two ways to encode a record's structure: BuzzDB's method of embedding type information into every record (`"i 101 s buzz"`), and the binary method of using a schema to interpret raw data. This raises a critical question for the binary format: how does the database know the schema? When the query processor requests a record from the `students` table, how does it know that the first four bytes are an integer `id` and the next eight are a double `gpa`?

Storing this metadata in every single record would be incredibly wasteful. If a table has a billion rows, you would be storing the names and types of the columns a billion times. The solution is to store the schema once per table in a special set of tables called the **system catalog** (also known as the data dictionary).

The system catalog is the database's database. It contains metadata about all the objects in the database: tables, columns, indexes, users, permissions, and more. When you execute a query like `SELECT name FROM students WHERE id = 101;`, the database engine first consults the system catalog. It looks up the `students` table and finds information like:
-   It has three columns: `id`, `name`, `gpa`.
-   The `id` column is of type `INTEGER`.
-   The `name` column is of type `VARCHAR`.
-   The `gpa` column is of type `DOUBLE`.
-   An index exists on the `id` column.

Armed with this schema information, the engine can correctly interpret the raw bytes of a student record fetched from a page. The catalog provides the map; the record provides the territory. This separation of metadata (schema) from data is a cornerstone of database architecture, enabling efficiency and flexibility.

So, where is BuzzDB's system catalog? It doesn't have one. In our simple system, the schema is defined implicitly by the C++ code that creates and manipulates the tuples. The logic for interpreting a serialized record is hardcoded in the deserialization functions. Let's examine [`Tuple::deserialize` (lines 144-150)](#ch4-tuple-serialize-130-151).

This code reads the field count and then loops, calling `Field::deserialize` repeatedly. The `Field::deserialize` function is responsible for reading the type character (`i`, `s`, or `f`) from the stream and then calling the appropriate logic to parse the following value. In effect, the `if/else` or `switch` statement inside `Field::deserialize` is acting as a miniature, hardcoded query processor that uses the embedded type information in place of a system catalog lookup.

> #### Boundary Note
>
> BuzzDB's lack of a system catalog is a significant simplification. A full-featured DBMS would never embed type information directly into every record in this manner. Instead, the `deserialize` logic would be driven by the schema information retrieved from the catalog for the given table. The parser would receive a block of bytes and a schema definition, and its job would be to use the latter to interpret the former. BuzzDB's self-describing record format conflates these two distinct concepts—data and metadata—for the sake of a simpler implementation.

Understanding how a tuple is physically laid out in bytes is the final piece of the puzzle for on-disk storage at the record level. We now see how the logical world of tables and rows connects to the physical world of pages and byte sequences. Now that we understand how individual records are stored on a page, we can zoom back out to consider how pages themselves are organized into files and how the database manages collections of tables on disk.

---

#### Check Your Understanding

1.  **Serialization Practice:** Using the serialization format assumed in this section (`type_char value `), what would be the exact serialized string for a tuple representing `(5, 'db', 99.9)`?

2.  **Storage Comparison:** Calculate the approximate storage size in bytes for the tuple from question 1 using BuzzDB's text format. Then, calculate the size for a typical binary format assuming a 4-byte header, a 4-byte integer, an 8-byte double, and a variable-length string `'db'` that requires 2 bytes for its data and 2 bytes for its offset in the header. Which is more compact?

3.  **Format Limitations:** Suppose a string field in BuzzDB needed to store the text `"i 101"`. What problem would this cause for the `deserialize` logic as we've described it? Propose a simple modification to the text-based serialization format (like quoting) to handle this case correctly.

4.  **Design Rationale:** Why is an offset-based binary format generally preferred over a delimited text format for high-performance database systems? List at least two reasons related to CPU performance and one related to storage efficiency.

## File Organization: From Pages to Tables

In the previous section, we dissected the internal structure of a single page. The slotted page architecture provides a robust way to manage variable-sized records within a fixed-size, 4KB block of memory. It gives us a stable addressing scheme—the `(page_id, slot_id)` pair, or Record ID—that allows us to find a record's data even if it gets moved around inside the page to compact free space. This is a crucial piece of the storage puzzle, but it only solves the problem at a microscopic level. A real database table might contain millions or billions of records, far too many to fit on a single page.

A complete table is therefore stored as a collection of many pages, organized together in a single file on disk. This raises a new set of questions. How are these pages arranged within the file? When a new record needs to be inserted, which page does it go into? When we need to find a specific record, how do we know which page to look at? The set of rules a database uses to answer these questions is called its **file organization**.

Just as there are many ways to organize books in a library—by author, by subject, by date of acquisition—there are many ways to organize pages in a database file. The chosen organization has profound consequences for the performance of every operation, from inserting a new customer record to searching for all orders placed last month. In this section, we will zoom out from the single-page view to the file level. We will explore the simplest and most fundamental file organization, the heap file, and see how BuzzDB uses it to manage its tables. We will also examine the critical software abstraction, the Storage Manager, that separates the logical concept of a "collection of pages" from the messy details of reading and writing bytes to a file.

See [`extend` (Chapter 3, lines 357-379)](../chapter03/chapter.md#ch3-storagemanager-extend-357-379).

#### `BuzzDB::insert` in `14-buzzdb.cpp:399-442` <a id="ch4-buzzdb-insert-399-442"></a>

The main insertion logic, which demonstrates the heap file strategy: iterate through pages to find space, and extend the file if no page can accommodate the new tuple.

```cpp {401,416-420,435-441}
399	    bool try_to_insert(int key, int value){
400	        bool status = false;
401	        for (size_t page_itr = 0; page_itr < sm.num_pages; page_itr++) {
402	
403	            auto newTuple = std::make_unique<Tuple>();
    ...
416	            status = sm.pages[page_itr]->addTuple(std::move(newTuple));
417	            if (status == true){
418	                //std::cout << "Inserted into page: " << page_itr << "\n";
419	                sm.flush(page_itr);
420	                break;
421	            }
422	        }
423	
424	        return status;
425	    }
    ...
428	    void insert(int key, int value) {
429	        tuple_insertion_attempt_counter += 1;
430	
431	        if(tuple_insertion_attempt_counter >= max_number_of_tuples){
432	            return;
433	        }
434	
435	        bool status = try_to_insert(key, value);
436	
437	        // Try again after extending the database file
438	        if(status == false){
439	            sm.extend();
440	            bool status2 = try_to_insert(key, value);
441	            assert(status2 == true);
442	        }
```

See [`scanTableToBuildIndex` (Chapter 3, lines 453-475)](../chapter03/chapter.md#ch3-buzzdb-scantabletobuildindex-453-475).

### Heap Files: A Pile of Pages

Imagine you have a large box and a stack of index cards, where each card represents a record. The simplest way to "store" the cards is to just toss them into the box. When you get a new card, you drop it on top of the pile. There is no ordering, no system—just a heap of cards. This is the core idea behind a **heap file**. It is the most basic file organization, where records are placed in no particular order. Pages are filled with records as they arrive, and new pages are added to the end of the file as existing ones run out of space.

This lack of ordering is both a weakness and a strength. The weakness is obvious: finding a specific card in our box requires dumping everything out and checking each one. The strength is its simplicity and speed for insertions. There's no need to maintain a sorted order or complex structure; we just need to find *any* available space and put the new record there.

BuzzDB implements exactly this strategy. A BuzzDB table is a single file on disk, treated as a contiguous sequence of pages. When a request to insert a new tuple arrives, the database doesn't try to place it in a specific location based on its key. Instead, it performs a simple, linear search for the first page that has enough free space to accommodate the new tuple.

This logic is clearly visible in the [`BuzzDB::try_to_insert` (lines 399-424)](#ch4-buzzdb-insert-399-442) method. This function is the heart of BuzzDB's insertion process.

Let's trace the execution. The method begins a `for` loop that iterates through every page the `StorageManager` (`sm`) knows about, from page 0 to the last page. Inside the loop, it attempts to add the new tuple to the current page using `sm.pages[page_itr]->addTuple(...)`. As we saw in the previous section, the `addTuple` method will return `true` if it successfully finds enough contiguous free space on the page and `false` otherwise.

If the insertion succeeds (`status == true`), two things happen. First, the database immediately calls `sm.flush(page_itr)` to ensure the modified page is written from memory back to the disk, making the change durable. Second, the `break` statement exits the loop. The job is done; there's no need to check any other pages. If the insertion fails, the loop continues to the next page, hoping to find space there.

But what happens if the loop finishes without finding any space? This means every single page in the file is full. In this case, `try_to_insert` returns `false`. The calling function, [`BuzzDB::insert` (lines 428-441)](#ch4-buzzdb-insert-399-442), handles this scenario.

If the first attempt fails, the code calls `sm.extend()`, a method that appends a brand new, empty page to the end of the database file. With this new space guaranteed to be available, it calls `try_to_insert` a second time. This second attempt is guaranteed to succeed (a fact confirmed by the `assert(status2 == true)` statement), as it will find the new empty page and place the tuple there.

This two-step process—scan for space, and extend if none is found—is the defining characteristic of insertion into a heap file. It's straightforward and efficient for writes, but as we'll see later, it creates significant challenges for reading data.

### The Storage Manager Abstraction

In the insertion logic, you may have noticed that all interactions with the database file are mediated by an object named `sm`. The `BuzzDB` class itself doesn't directly open files, seek to byte offsets, or read raw data. Instead, it delegates these tasks to its `StorageManager` instance. This is not an accident; it's a critical software engineering design pattern known as **abstraction**.

The `StorageManager` encapsulates all the low-level, physical details of file I/O. Its purpose is to provide the rest of the database system with a clean, conceptual API for interacting with the on-disk data. Instead of thinking in terms of file handles and byte arrays, other components can think in terms of pages. They can ask the `StorageManager` to "load page 5," "flush page 10," or "add a new page to the file," without needing to know how those operations are actually implemented.

Let's look at the structure of the `StorageManager` class in BuzzDB:

```cpp
class StorageManager {
public:    
    std::fstream fileStream;
    size_t num_pages = 0;

    // a vector of Slotted Pages acting as a table
    std::vector<std::unique_ptr<SlottedPage>> pages;

public:
    StorageManager(){ /* ... */ }
    ~StorageManager() { /* ... */ }

    std::unique_ptr<SlottedPage> load(uint16_t page_id);
    void flush(uint16_t page_id);
    void extend();
};
```

The class has three key members:
1.  `fileStream`: An `std::fstream` object that holds the actual handle to the database file on the operating system. This is the gateway to the disk.
2.  `num_pages`: A counter that keeps track of how many pages currently exist in the file.
3.  `pages`: A `std::vector` of `SlottedPage` objects. In this version of BuzzDB, the `StorageManager` loads the *entire* database file into this vector in memory upon startup. This acts as a simple, in-memory cache of the whole table.

The public interface exposes the three fundamental operations needed to manage a collection of pages:
*   `load(page_id)`: Reads a specific page from the disk file into a memory buffer.
*   `flush(page_id)`: Writes a specific page from its in-memory buffer back to its correct location in the disk file.
*   `extend()`: Appends a new, empty page to the end of the disk file.

Without this abstraction, the logic for file manipulation would be scattered throughout the codebase. The `insert` method, for example, would need to contain code to calculate byte offsets, seek within the file, and handle read/write errors. The `scan` method would need to duplicate much of that same logic. This would make the code harder to read, maintain, and evolve. What if we wanted to change how pages are cached in memory? Without a `StorageManager`, we would have to modify every single function that touches the database file. With the `StorageManager`, we only need to change its internal implementation; the clean, page-oriented API presented to the rest of the system remains the same. This centralization of responsibility is a cornerstone of robust system design.

### Reading, Writing, and Growing Files

The `StorageManager`'s public methods provide a simple API, but their implementations contain the essential logic for mapping the logical concept of a `page_id` to a physical location on disk. A database file is just a sequence of bytes. The file organization imposes a structure on it by treating it as a series of fixed-size chunks.

The location of any given page within the file can be found with a simple calculation. If pages are numbered starting from 0, the starting byte of a page is its ID multiplied by the size of each page.

`byte_offset = page_id * PAGE_SIZE`

This formula is the key that unlocks random access to any page in the file. If we want to read Page 100, we don't have to read the 99 pages before it. We can calculate its offset, tell the operating system to jump directly to that byte, and begin reading. Let's see how BuzzDB's `StorageManager` uses this principle.

#### Loading a Page

The [`load` (Chapter 3, lines 332-343)](../chapter03/chapter.md#ch3-storagemanager-load-storagemanag-332-354) method is responsible for bringing a page from disk into memory.

The first line of the function, `fileStream.seekg(page_id * PAGE_SIZE, std::ios::beg)`, is a direct implementation of our offset formula. It instructs the file stream to "seek" its "get" (or read) pointer to the calculated offset, measured from the beginning (`std::ios::beg`) of the file.

The following diagram illustrates this for a `PAGE_SIZE` of 4096 bytes.

```
File on Disk:
+-------------+-------------+-------------+ ... +-------------+
|   Page 0    |   Page 1    |   Page 2    |     | Page 'p'    |
+-------------+-------------+-------------+ ... +-------------+
^             ^             ^                   ^
Byte 0        Byte 4096     Byte 8192           Byte p * 4096
```

To load Page 2, `load(2)` calculates the offset `2 * 4096 = 8192`. The `seekg` call moves the file system's read cursor to that position. The subsequent `fileStream.read()` call then copies exactly `PAGE_SIZE` bytes from that location on disk into the `page_data` buffer of a newly created `SlottedPage` object in memory.

#### Flushing a Page

Flushing a page is the inverse of loading: it takes an in-memory page and writes its contents back to the corresponding location on disk. This is how changes are made permanent (see [`flush`, Chapter 3, lines 347-353](../chapter03/chapter.md#ch3-storagemanager-load-storagemanag-332-354)).

The logic is nearly identical to `load`. It first calculates the same `page_offset`. The key difference is the use of `seekp` instead of `seekg`. The 'p' stands for "put," signaling that we are positioning the "put" (or write) pointer. After seeking, `fileStream.write()` copies `PAGE_SIZE` bytes from the in-memory `SlottedPage` (stored in the `pages` vector) to the file.

The final call, `fileStream.flush()`, is subtle but important. Modern operating systems heavily buffer disk writes for performance. A call to `write()` may only copy data to an in-memory OS buffer, not to the physical disk itself. The OS will write it out to the hardware later at its convenience. The `flush()` command forces the OS to write its buffers to disk immediately. This is essential for guaranteeing **durability**, a core property of database systems. When `sm.flush()` returns, we have a much stronger guarantee that the data is safe, even if the system crashes moments later.

#### Extending the File

The [`extend` (Chapter 3, lines 357-378)](../chapter03/chapter.md#ch3-storagemanager-extend-357-379) method handles the case where all existing pages are full and a new one is needed.

Instead of seeking to a calculated offset, `extend` seeks to the end of the file with `fileStream.seekp(0, std::ios::end)`. It then writes the bytes of a brand-new, empty `SlottedPage`. This action appends the data to the file, increasing its total size by `PAGE_SIZE`. After flushing the write to disk, it updates its internal `num_pages` counter and, crucially, calls `load` to read the newly created page back into its in-memory `pages` vector. This ensures the in-memory cache remains a consistent reflection of the on-disk file.

> #### Check Your Understanding
>
> 1.  A BuzzDB database file uses a `PAGE_SIZE` of 8192 bytes and currently contains 250 pages (numbered 0 to 249). What is the byte offset of the start of Page 120? What is the total size of the file in kilobytes (KB)?
> 2.  In the `StorageManager` constructor, the code determines the number of pages by reading the file's total size and dividing by `PAGE_SIZE`. Why is this a reliable method for a heap file organization? Would it still be reliable if pages could be different sizes?
> 3.  The `extend` method writes a new page to disk and then immediately calls `load` to read it back into memory. This might seem redundant. Why is this `load` call necessary for the `StorageManager` to function correctly as designed in BuzzDB?

### Life of a Query: The Full Table Scan

We've established that heap files are simple and fast for insertions. Now we must confront their primary weakness: reading. Because records are not stored in any particular order, there are no shortcuts to finding a specific tuple. If a user asks for the record where `key = 12345`, the database has no idea which page it might be on. It could be on the first page, the last page, or anywhere in between. The only way to be sure is to look at every single record on every single page. This operation is called a **full table scan**.

A full table scan is the "brute force" method of data retrieval. It is often the most expensive operation a database can perform, as it may require reading the entire table from disk into memory. In BuzzDB, the `scanTableToBuildIndex` method provides a perfect example of this process. Although its goal is to build an in-memory index (a topic for a later chapter), the way it accesses the data is a pure table scan ([Chapter 3, lines 453-463](../chapter03/chapter.md#ch3-buzzdb-scantabletobuildindex-453-475)).

The code's structure is a pair of nested loops that systematically visit every potential record location in the file.
1.  **The Outer Loop (`for page_itr ...`)**: This loop iterates through every page in the database, from `page_itr = 0` to the final page. This is the "table" part of the scan. In a system with a buffer pool, each iteration of this loop would likely trigger a disk read to bring the page into memory. In BuzzDB's current design, it simply iterates over the pre-loaded `pages` vector.
2.  **The Inner Loop (`for slot_itr ...`)**: For each page, this loop iterates through every slot in the page's slot directory, from `slot_itr = 0` to `MAX_SLOTS - 1`. This is the "page" part of the scan.
3.  **The Check (`if (slot_array[slot_itr].empty == false)`)**: Inside the inner loop, it checks the `empty` flag of the current slot. This is essential. It doesn't just blindly read data; it first consults the slot directory to see if a valid record actually exists at this slot. If the slot is marked as empty (perhaps because a record was deleted), it is skipped.
4.  **Processing**: If the slot is valid, the code uses the slot's offset to locate the tuple's raw byte data within the page, deserializes it back into a `Tuple` object, and processes its fields.

The performance cost of this operation is directly proportional to the size of the table. If the table has *N* pages, the scan must visit all *N* pages. The runtime complexity is therefore O(N). For a small table, this is perfectly acceptable. But for a large table with millions of pages, a full table scan can be prohibitively slow, potentially taking minutes or even hours. This performance characteristic is the single biggest drawback of the heap file organization and the primary motivation for more advanced data structures.

### Alternative File Organizations

The heap file's trade-off is clear: fast writes, slow reads. This might be a good fit for some applications, like a system that logs events and rarely queries them. But for most typical database workloads, which involve a mix of reads and writes, we need a better balance. This has led to the development of many alternative file organizations.

One of the simplest alternatives is a **sorted file** (or sequential file). In this organization, records are physically stored in the file sorted by the value of a specific field, called the **sort key**. For example, an `employees` table might be sorted by `employee_id`. All records for employees 1-100 would appear on the first few pages, followed by records for employees 101-200, and so on.

This simple change completely reverses the performance trade-offs of the heap file.

| Operation | Heap File | Sorted File (on search key) | Rationale |
| :--- | :--- | :--- | :--- |
| **Insertion** | **Fast**. Find any empty slot and place the record there. The cost is amortized O(1) if we keep track of pages with free space. | **Very Slow**. Must find the correct page and position to maintain sort order. This often requires shifting all subsequent records, which is extremely expensive in terms of disk I/O. Cost is O(N). |
| **Deletion** | **Fast**. Find the record (requires a scan), then simply mark its slot as empty. | **Slow**. Find the record, then must shift subsequent records to fill the gap to maintain physical contiguity. Cost is O(N). |
| **Point Query** | **Slow**. Must perform a full table scan (O(N)) to find a record by its key. | **Very Fast**. Can perform a binary search on the pages to find the page containing the key, then search within the page. Cost is O(log N). |
| **Range Query** | **Slow**. Must perform a full table scan (O(N)) and check every record to see if it falls within the range. | **Fast**. Use binary search to find the start of the range, then scan sequentially until the end of the range is reached. Cost is O(log N + K), where K is the number of records in the range. |

Employee 150 belongs between 149 and 151 in the sorted file. If their page is full, making room can disturb records on several other pages. In a heap file we can put the new employee in the first available slot.

The sorted file earns its keep on the way back. If the middle page starts at employee 5000, a search for 150 can immediately rule out half the file. Later we'll see how a separate **index** can give a heap file much the same advantage.

There's another saving to be had even if we leave both files exactly as they are. A hundred binary searches of the sorted file all start on the same middle page. It would be a shame to read it from disk a hundred times.

## Key Terms

### Finding the right bytes

**Slotted page.** A page with a [directory of slots](#ch4-slottedpage-166-186) that tells the reader where each record begins and how long it is. A record can move within the page while its slot stays put.

**Record identifier (RID).** A page ID paired with a slot number. It identifies a record for its lifetime; reusing the slot after deletion can give the same pair a new occupant.

**Offset.** A distance in bytes from an agreed origin. Unlike a memory address, an offset relative to the page survives a trip to disk.

### Making room

**Fragmentation.** Free space split into pieces. An insertion can fail even when the pieces add up to more bytes than the record needs.

**Compaction.** Moving live records together to make a contiguous gap. Every moved record needs an updated directory entry.

**Heap file.** A collection of pages with no required ordering by search key. Finding space for an insert can itself become expensive, as the [insertion loop](#ch4-buzzdb-insert-399-442) illustrates.

## Exercises

### The address on the index card

An index stores the RID `(8, 2)`. On page 8, slot 2 points to a 36-byte record at offset 180. Compaction moves the record to offset 92.

1. What must change in the directory and in the index? Contrast this with an index storing byte offsets.
2. Now [delete the record](#ch4-slottedpage-deletetuple-254-266) and reuse its slot. Describe a lookup that returns a plausible but wrong answer if the index wasn't maintained.

### Enough bytes, nowhere to put them

A 512-byte page reserves bytes 0 through 63 for a fixed directory with a spare slot. Live records occupy bytes 64 through 183, 216 through 335, and 376 through 479. All endpoints are inclusive.

1. Can a contiguous 80-byte record be inserted without moving a live record? Draw one layout after compaction and calculate the space left after insertion.
2. Which assertion in [`addTuple`](#ch4-slottedpage-addtuple-188-252) would you have to revisit before testing this example with the chapter's code?

### A directory worth reading

A heap has 100 data pages. Only page 73, counting from one, has a contiguous 90-byte gap. A separate one-page directory records the largest gap on each page. Every page has a spare slot.

1. Count cold page reads to place a 90-byte record by a linear search and by the directory. Include the target page, but no writes.
2. After the insert the directory still advertises 90 bytes. What should the next insertion verify before copying anything?

## Recommended Papers

### Grouping fields inside a page

[Weaving Relations for Cache Performance](https://www.vldb.org/conf/2001/P169.pdf)

Anastassia Ailamaki, David J. DeWitt, Mark D. Hill, and Marios Skounakis. *VLDB*, 2001.

In PAX, where would you look for the first attribute of the third row? Compare the bytes touched with a scan of slotted records.

### Keeping old records around

[The Design of the POSTGRES Storage System](https://www.vldb.org/conf/1987/P289.PDF)

Michael Stonebraker. *VLDB*, 1987.

What would a slot's empty flag have to mean if a reader could ask about the database as it stood yesterday?
