# Chapter 4: Pages, Records, and File Organization

We have allowed ourselves to refer to a record by its address. We should now like to move the record.

There is no contradiction provided we distinguish the address we give out from the position of the record on its page. A directory of slots makes the distinction possible. We shall calculate what the directory costs in space, examine what happens to an address on deletion, and compare ordered and unordered files.

> #### What changed in BuzzDB?
>
> Keep the file and the page numbers of v014. It is the address within a page that concerns us now. In v010 [deleting a tuple](../chapter02/chapter.md#ch2-page-deletetuple-174-187) shortened a vector. The [slot directory](#ch4-slottedpage-166-186) in v014 permits us to delete the tuple in slot 2 without renumbering slot 3.

## Requirements for a Page Format

At 100 records per page a million rows occupy 10,000 pages. At 99 records per page they occupy 10,102. A few bytes spent locating each record can account for the difference. What do we get for the 102 pages?

It's tempting to pack the rows end to end and dispense with the bookkeeping. Deleting the first row exposes the catch. If we slide the others over to close the gap, a perfectly good address for the third row may now lead us to the fourth.

BuzzDB's first `Page` leaves the job of keeping the rows together to a `std::vector`.

See [`Page` (Chapter 2, lines 148-171)](../chapter02/chapter.md#ch2-page-147-171) and [`main` (Chapter 2, lines 304-311)](../chapter02/chapter.md#ch2-main-299-312).

It's worth looking at the two operations that change the length of the vector. One hardly disturbs the other records at all.

### Deletion from a Vector

The vector holds pointers to [`Tuple` objects (Chapter 2, lines 148-151)](../chapter02/chapter.md#ch2-page-147-171). For an insertion, `addTuple` checks the new tuple's size against the space left on the page, calls `tuples.push_back()` if it fits, and updates `used_size`.

The trouble begins when we need to delete a record. The `deleteTuple` method takes the index of the tuple to be removed and performs the deletion in two steps: it updates the [`used_size` (Chapter 2, lines 174-186)](../chapter02/chapter.md#ch2-page-deletetuple-174-187) and then erases the element from the vector.

The line `tuples.erase(it + index)` hides a significant amount of work. A `std::vector` is implemented as a contiguous block of memory. When an element is removed from the middle, the vector must maintain this contiguity. To do so, it shifts every single element that came after the deleted one to the left, filling the gap.

Deleting the first of 100 tuples moves 99 pointers. The tuples themselves can stay where they are in memory, but anyone who saved a vector index now has a problem.

Here's the same operation on a smaller page, this time deleting `T1`. The entries `T0` through `T4` stand for pointers:

```layout vector
Index 0 | Index 1 | Index 2 | Index 3 | Index 4
T0 | T1 | T2 | T3 | T4
Unchanged | Delete | Move left | Move left | Move left
```

Calling `deleteTuple(1)` triggers `tuples.erase(tuples.begin() + 1)`. The vector performs the following work:

1. Destroys the object at index 1 (`T1`).
2. Copies the element from index 2 to index 1.
3. Copies the element from index 3 to index 2.
4. Copies the element from index 4 to index 3.
5. Updates its internal size from 5 to 4.

```layout vector
Index 0 | Index 1 | Index 2 | Index 3
T0 | T2 | T3 | T4
Unchanged | From index 2 | From index 3 | From index 4
```

Erasing T1 changes the vector. What has it done to the file? Nothing. In v010 [`Page::write`](../chapter02/chapter.md#ch2-page-write-page-deserialize-190-219) writes the tuple count followed by the tuples still in the vector. To record the deletion by this means we have to serialize T0, T2, T3 and T4 again.

Suppose instead that we give each record an entry containing its position and a bit saying whether it is in use. Given the entry, we can delete the record by clearing the bit. T2 need not move. We may still have to write a page, but we need not reconstruct its contents to do so.

> #### True or false?
>
> After v010 erases the first entry from a vector of four tuple pointers, the former second tuple must occupy a new address in memory.
>
> **False.** Its pointer moves from position 1 to position 0. The tuple to which it points need not move.

### Pointers in a Persistent Record

In v010 we needn't interrupt the program to lose a deletion. It suffices to let it run to completion. Consider the two reads in [`main` (Chapter 2, lines 304-311)](../chapter02/chapter.md#ch2-main-299-312).

1. **Line 305**: `Page::deserialize` is called. It opens the file, reads the number of tuples, and then reads each tuple's data, constructing a new `Page` object in memory. Suppose the file contains three tuples: (Alice, 100), (Bob, 200), (Charlie, 300). The `loadedPage->tuples` vector now holds these three records.
2. **Line 308**: `loadedPage->deleteTuple(0)` is called. The code finds the first tuple, (Alice, 100), and removes it from the in-memory vector. The `loadedPage->tuples` vector now contains only two records: (Bob, 200) and (Charlie, 300). The on-disk file, however, has not been touched. It still contains all three original records.
3. **Line 311**: `Page::deserialize` is called *again*. It opens the very same file, which is still in its original state. It reads the tuple count (three) and proceeds to load (Alice, 100), (Bob, 200), and (Charlie, 300) into a *second* `Page` object, `loadedPage2`.

Alice's tuple is present in the file throughout. The deletion changed one copy in memory. Reading the file again is a rather expensive way of undoing it.

A call to `loadedPage->write(filename)` after the deletion would give the second reader the right answer. If we do this after each of a hundred deletions, however, we serialize the successive contents of the page a hundred times.

There are two separate economies to be made here. A page laid out in memory as it is in the file can be written without serializing each tuple. A page kept in memory through several changes can be written once for all of them. We take up the first matter here and the second in Chapter 5.

### Space and Addressing Requirements

The failures of the simple vector-based approach teach us what a robust on-disk page format must achieve. We can distill our observations into a set of clear design goals that will guide us toward a better solution.

| Feature | Pros (v010 `std::vector` approach) | Cons (v010 `std::vector` approach) |
| :--- | :--- | :--- |
| **Simplicity** | Easy to implement and understand using standard library components. | Hides the complexity of on-disk layout, leading to incorrect assumptions about performance and durability. |
| **Deletion** | — | Inefficient in-memory operation (O(N) data shifting). Requires rewriting the entire page to persist. |
| **Insertion** | Efficient for appends (`push_back`). | Requires rewriting the entire page to persist any change. |
| **Space Mgmt** | Handled automatically in memory by the vector. | Poor on-disk space reuse after deletions. Leads to fragmentation unless the entire page is rewritten. |
| **Persistence** | No file access is needed to change the vector. | A later read of the file will miss the change unless the page is written back. |

Based on these shortcomings, we can define the goals for a professional-grade page format:

1. **Efficient Record Operations:** Inserts, updates, and especially deletes of records should be fast. A deletion should not require shifting large amounts of data within the page. It should be an O(1) operation in terms of page modification, though finding the record might take longer.
2. **Good Space Utilization:** The format must be able to reclaim the space freed by deleted records. When a new record is inserted, the page should be able to use any available free space "holes" to avoid growing the file unnecessarily. This minimizes wasted space, or *internal fragmentation*.
3. **Support for Variable-Length Data:** Real-world data is rarely fixed-size. A page format must handle records of different lengths without creating large pockets of unusable space or requiring expensive reorganization.
4. **Direct On-Disk Mapping:** The in-memory data structure for a page should be a direct reflection of its on-disk byte layout. This allows the database to read a page from disk into a memory buffer, operate on the bytes in that buffer, and write the buffer back to disk with minimal translation overhead.

These goals point toward a structure that is more deliberate and lower-level than a generic container like `std::vector`. We need to manage the bytes within the page ourselves, keeping track of where records are, where the free space is, and how many records we have. In the next section, we will examine the **slotted page** architecture, a classic and widely-used design that directly addresses all of these goals.

> #### Check Your Understanding
>
> 1.  **Performance Cost:** Suppose a page is 4096 bytes. It is currently holding 200 tuples, each of which is 20 bytes long. Using the v010 `Page` implementation, you call `deleteTuple(0)`. Approximately how many bytes of tuple data must be shifted within the in-memory `std::vector` to fill the gap? What if you called `deleteTuple(199)` (the last tuple) instead?
>
> 2.  **Design Fix:** Where in v010's `main` would you write the changed page so that the second read omits Alice? How many times would Bob's tuple be serialized if we wrote the page after every deletion of another tuple?

## Slotted Pages

One solution is to put the address of the record in a directory on its own page, and give the index the number of the directory entry. The extra reference seems perverse. We had the address and have taken some trouble to put it elsewhere.

Suppose, however, that a record occurs in six indexes. When we move its bytes within the page, which is preferable: to find and correct six entries in six trees or to change one entry on the page already in hand?

The directory entry is called a **slot**. Its number can remain fixed even though its contents change. We must therefore distinguish three quantities: the number of the page, the number of the slot, and the byte offset currently stored in the slot.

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

### The Slot Directory

A **slotted page** occupies a fixed number of bytes, for example 4, 8 or 16 KiB. We distinguish three parts of the page:

The canonical layout for a slotted page arranges these components to manage free space efficiently. The header and slot directory are placed at the beginning of the page, growing forward. The record data is placed at the end of the page, growing backward. The space between them is the contiguous free space available for new records.

```layout page
Header | Slot directory | Free space | Record data
Page start | Grows right | | Grows left
```

The slot array and the record area draw on the same free interval. An insertion must leave room for both the record and any new slot it needs. A gap of twenty bytes is of little use for a thirty-byte record, even though the two areas have yet to meet.

Consider how BuzzDB implements this fundamental structure. In version v014, the simple `std::vector`-based `Page` is replaced with a `SlottedPage` class. This class manages a raw byte buffer, [`page_data` (lines 173-175)](#ch4-slottedpage-166-186), which is our fixed-size block of memory.

Within this `page_data` buffer, BuzzDB establishes the slot directory. The directory is an array of `Slot` structs, placed right at the beginning of the page. The [`Slot` (lines 166-169)](#ch4-slottedpage-166-186) struct is the heart of the indirection mechanism.

Each `Slot` acts as a "pointer" to a record on the page. It contains three crucial pieces of information:
1. `empty`: A simple boolean flag that tells us if this slot is currently in use or is available for a new record.
2. `offset`: The byte offset from the beginning of the page where the actual record data starts. This is our indirection layer. Instead of a memory pointer, we have a stable page-relative offset.
3. `length`: The size, in bytes, of the record data. This is essential for handling variable-sized records.

When a `SlottedPage` is first created, its constructor immediately lays down the structure for this directory. It treats the beginning of the `page_data` buffer as an array of [`Slot` (lines 178-184)](#ch4-slottedpage-166-186)s and initializes each one to a default "empty" state.

This `reinterpret_cast` is a powerful C++ feature that tells the compiler, "Treat this block of raw `char` bytes as if it were an array of `Slot` structs." This is how the logical structure of the slot directory is imposed onto the physical byte buffer of the page. The total space reserved for this directory is `sizeof(Slot) * MAX_SLOTS`, which BuzzDB stores in the `metadata_size` member.

BuzzDB v014 reserves the whole directory at once. On a 1,024-byte page, 100 six-byte slots occupy bytes 0 through 599. The first record starts at byte 600, the second at 638. The unused tail shrinks as records are added.

```slotted reuse 2
Directory: 100 slots, 600 bytes
Slot 0: T1 live, offset 600, length 38
Slot 1: T2 live, offset 638, length 38
Free tail: 348 bytes
```

### Insertion

With the page structure in place, let's trace the process of adding a new record. The `SlottedPage::addTuple` method orchestrates this entire operation, from finding space to copying the data. We can break its logic down into a few key steps.

**A Worked Example**

For the worked example, reduce `MAX_SLOTS` to 10. The insertion rule is unchanged, but the first record now starts at byte 60.
* `PAGE_SIZE`: 1024 bytes
* `MAX_SLOTS`: 10
* `sizeof(Slot)`: 6 bytes (a reasonable assumption for two `uint16_t` and one `bool` with padding)

This means the `metadata_size` for the slot directory is `10 * 6 = 60` bytes. Our brand-new, empty page looks like this in memory:

```slotted worked 0
Directory: 10 slots, 60 bytes
Free tail: 964 bytes
```

Insert **T1**, a record that serializes to 38 bytes. That number is more than a convenient example. In v014, `addTuple` actually asserts that `tuple_size == 38`. The slot has room to describe a variety of lengths, but the code we're running expects just one.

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

```slotted worked 1
Directory: 10 slots, 60 bytes
Slot 0: T1 live, offset 60, length 38
Free tail: 926 bytes
```

Now let's insert **T2**, another record of the same size.
1. **Serialize:** `tuple_size` is 38.
2. **Find Slot:** The loop scans past slot 0 (which is no longer empty) and finds the next available slot at index 1.
3. **Calculate Offset:** This time, `slot_itr` is 1, so the `else` branch is skipped. The code calculates the new offset based on the previous slot's position and size.
    ```cpp
    auto prev_slot_offset = slot_array[slot_itr - 1].offset; // 60
    auto prev_slot_length = slot_array[slot_itr - 1].length; // 38
    offset = prev_slot_offset + prev_slot_length;           // offset = 98
    ```
    T2 will be placed at byte 98, immediately following T1.
4. **Copy Data:** The space check passes (`98 + 38 < 1024`), the slot metadata is updated, and `memcpy` copies the 38 bytes of T2 into the page.

```slotted worked 2
Directory: 10 slots, 60 bytes
Slot 0: T1 live, offset 60, length 38
Slot 1: T2 live, offset 98, length 38
Free tail: 888 bytes
```

This process of appending records continues until either all slots are filled or there is no more room at the end of the page for the next record. This append-only strategy for new records is simple and efficient.

### Deletion and Fragmentation

Compare deletion from the [vector in Chapter 2](../chapter02/chapter.md#ch2-page-deletetuple-174-187) with deletion from a slot directory.

The call to `tuples.erase()` would trigger a ripple effect. If we deleted the first of 100 tuples, the remaining 99 would have to be shifted one position to the left to fill the gap. On disk, this translates to reading and rewriting a potentially large amount of data, turning a conceptually simple operation into a performance bottleneck.

In v014 [`SlottedPage::deleteTuple`](#ch4-slottedpage-deletetuple-254-266) changes the slot instead.

The difference is stark. Instead of moving any record data, the method simply finds the corresponding slot and flips its `empty` flag from `false` to `true`. That's it. The 38 bytes of data for T1 are still physically present on the page at offset 60, but the slot directory now marks them as garbage. This operation is fast—it modifies only a single bit in the page's metadata region.

This speed, however, comes with a trade-off. By not moving data, we create a "hole" in the data area. This unused space within the allocated bounds of a page is known as **internal fragmentation**.

Continue our worked example. Suppose we now delete T1 (at slot 0). The `deleteTuple(0)` call sets `slot_array[0].empty = true`. The page state becomes:

```slotted worked 3
Directory: 10 slots, 60 bytes
Slot 0: T1 deleted, offset 60, length 38
Slot 1: T2 live, offset 98, length 38
Free tail: 888 bytes
```

The `offset` and `length` in slot 0 survive the deletion. Along comes **T3**, another 38-byte record. Slot 0 is empty, `38 >= 38`, and we already know exactly where to put the bytes:

```cpp
else{
    offset = slot_array[slot_itr].offset; // offset = 60
}
```
T3 overwrites T1's 38 bytes. Slot 0 is live again, T2 hasn't moved an inch, and the 888 bytes at the end of the page are still available.

```slotted worked 4
Directory: 10 slots, 60 bytes
Slot 0: T3 live, offset 60, length 38
Slot 1: T2 live, offset 98, length 38
Free tail: 888 bytes
```

What if we wanted to store a 30-byte record instead? With assertions enabled, v014 stops us before we even get to the loop. Simply removing the assertion wouldn't quite do the job, either. The code sets `length` only for a fresh slot, so the reused slot would still report 38 bytes. A variable-length implementation has to decide what to do with those eight spare bytes. A 40-byte record presents the opposite problem: we'd have to look elsewhere, leaving the hole behind.

> #### True or false?
>
> On the ten-slot page just described, replacing T1 by T3 leaves the offset of T2 equal to 98.
>
> **True.** Slot 0 reuses the 38 bytes beginning at 60. The insertion changes neither the contents nor the position of T2.

### Record Identifiers

Suppose the index identifies a record by page 8 and slot 3. The entry for slot 3 says that the record starts at byte 970. After compaction it says 830. A subsequent lookup by the same index entry now leads to byte 830.

This is the extent of the guarantee. Deleting the record and reusing slot 3 for a different one is another matter. An old reference would be well formed and wrong. Before reusing a slot the system must either remove outstanding references or provide a means of detecting stale ones.

A **record identifier** (RID) in a single file commonly has two components:

`RID = (page_id, slot_id)`

1. **`page_id`**: The number of the page within the file where the record resides.
2. **`slot_id`**: The index of the slot in that page's slot directory that points to the record.

This two-part address is exceptionally stable. An index can store the RID `(23, 4)` to refer to a specific record. To fetch that record, the database system performs a two-step lookup:
1. Use the `page_id` (23) to read the correct page from disk into memory.
2. Use the `slot_id` (4) as an index into that page's slot array to find the `offset` and `length` of the record's data.
3. Use the offset and length to access the record data within the page buffer.

Move the record on page 23 without changing its slot number. We have to correct the offset in `slot_array[4]`. We need not find, let alone correct, any of the index entries containing the RID `(23, 4)`.

> #### Check Your Understanding
>
> 1.  A BuzzDB table file consists of 4KB pages, numbered 0 to 99. Each page is configured with `MAX_SLOTS = 128`. How would you represent the RID for the 10th record on page 42? (Assume both page and slot numbers are 0-indexed).
> 2.  Why is an RID a more robust pointer than a direct file offset (e.g., byte 174,080 in the table file)?

### Compaction

We've established that fast deletions lead to internal fragmentation, where a page can be riddled with unused holes. While BuzzDB's `addTuple` logic can reuse these holes if a new record is small enough, this is not a complete solution. Over time, a page might have plenty of total free space, but it's all in small, non-contiguous chunks, preventing the insertion of a larger new record.

The solution to this problem is **page compaction** (also called reorganization). Compaction is the process of tidying up a page by eliminating all the holes and making the free space contiguous again. The algorithm is straightforward:
1. Iterate through the slot directory.
2. Keep track of a "high water mark" for where the next compacted record should be placed.
3. For each active (non-empty) slot, move its data from its current fragmented location to the high water mark.
4. Update the `offset` in that slot to point to the new, compacted location.
5. Advance the high water mark by the length of the record just moved.

After sliding all the records together, the page's data area is once again neatly packed at the beginning, and all the free space is consolidated into a single, contiguous block at the end, ready to accommodate new insertions of any size.

While effective, compaction is not a free operation. It requires reading the entire page, moving potentially large amounts of data within the memory buffer, and then writing the entire modified page back to disk. This incurs both CPU and I/O costs. This presents a classic engineering trade-off: do you pay the price of compaction to reclaim space, or do you accept a certain level of fragmentation to maintain high performance for deletions?

BuzzDB v014, in its current form, **does not implement compaction**. Its `deleteTuple` method only marks a slot as empty. This is a pragmatic choice, common in many systems. The cost of fragmentation is often acceptable, and compaction is treated as a maintenance task to be run periodically or only when a page's free space drops below a critical threshold. By omitting compaction, the core logic remains simpler and the performance of individual `delete` operations is maximized. This design choice highlights that building a database is a constant balancing act between performance, space efficiency, and implementation complexity.

> #### Check Your Understanding
>
> 1.  Describe a scenario where a page could be unable to accept a new 100-byte record, even though the sum of all its free "holes" is over 500 bytes.
> 2.  Database administrators often have to decide on a compaction policy. When might it be a good idea for a DBMS to trigger page compaction? Consider different triggers (e.g., during idle periods, when an insertion fails due to fragmentation, when a page's fragmentation level exceeds 20%). What are the performance implications of each policy?

## Record Formats

The slot gives a position and a length. That suffices to copy a record without knowing what any of its fields mean. It does not suffice to find the third field. To do that we need a second convention, this time for the bytes within a record.

Suppose we have a simple `students` table with three columns: `id` (an integer), `name` (a string), and `gpa` (a floating-point number). A single row, or tuple, might be `(101, 'Alice', 3.8)`. A naive approach to serialization might be to copy the raw binary representations of these values into a contiguous block of memory. But this immediately creates ambiguity. An integer might take 4 bytes and a double might take 8, but how long is the string 'Alice'? Without a clear rule for where one field ends and the next begins, the data is unparsable. The record format must encode not just the data values, but also enough structural information to resolve these ambiguities.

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

### Encoding a Tuple in BuzzDB

BuzzDB opts for a simple and human-readable serialization format. Instead of packing data into a dense binary structure, it converts every tuple into a plain string. This approach prioritizes ease of implementation and debugging over raw performance, which is a common and sensible trade-off for a teaching system.

The logic for this conversion is found in the [`Tuple::serialize` (lines 130-136)](#ch4-tuple-serialize-130-151) method. Consider its implementation.

The process is compositional. The `Tuple` object doesn't need to know the intricate details of how to serialize every possible data type. Instead, it follows a simple two-step recipe:
1. It first writes the total number of fields in the tuple, followed by a space delimiter. This acts as a header for the serialized record, telling the deserializer how many fields to expect.
2. It then iterates through its collection of `Field` objects and delegates the serialization task to each one, appending the result to the buffer.

The real work of converting individual values happens within the `Field::serialize` method (not shown here). To understand the complete output, let's assume a plausible implementation for `Field::serialize` that matches BuzzDB's text-based philosophy. A common pattern is to encode each field as a type identifier character, a space, the value converted to a string, and a final trailing space.

- An `IntegerField` with value `101` would serialize to the string `"i 101 "`.
- A `StringField` with value `"buzz"` would serialize to `"s buzz "`.
- A `DoubleField` with value `12.34` would serialize to `"f 12.34 "`.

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
- **Space Overhead:** Storing data as text is often wasteful. A four-byte integer like `101` is stored as the three-character string `"101"`, which takes 3 bytes. This seems efficient, but a larger integer like `2000000000` takes 10 bytes as a string, whereas its native binary representation is still only 4 bytes. Furthermore, the type identifiers (`i`, `s`, `f`) and the space delimiters add bytes to every single field in every single record. For a table with billions of rows, this overhead adds up substantially.
- **Parsing Cost:** The CPU cost of deserialization is high. To reconstruct the tuple, the system must parse the string, identify the type characters, and then call expensive string-to-number conversion functions (like `std::stod` or `std::stoi`) for each numeric field. A binary format, by contrast, allows the system to copy bytes from the record into memory and interpret them directly, which is orders of magnitude faster.

For these reasons, production database systems almost universally use compact binary record formats. BuzzDB's choice is a deliberate simplification for pedagogical clarity, highlighting the core problem of serialization without getting bogged down in the complexities of binary data packing.

### Variable-Length Fields

The slotted page architecture handles variable-length *records*. A small record and a large record can coexist on the same page because the slot directory tracks the size of each one individually. But within a single record, we face a similar problem at a smaller scale: how does the record format handle variable-length *fields*?

A tuple like `(101, 'Databases', 3.9)` contains an integer, a floating-point number, and a string. The integer and float have a fixed size in memory (e.g., 4 and 8 bytes, respectively). The string, however, has a variable size. The record format must be able to accommodate the string `'SQL'` (3 bytes) just as easily as `'Introduction to Modern Database Systems'` (38 bytes).

BuzzDB's text-based serialization handles this naturally. Because the entire record is just a stream of characters, a longer string simply results in a longer stream. The space character acts as a delimiter, signaling the end of the string value. This works for simple strings, but it has a critical weakness: what if the string itself contains a space? The current format would incorrectly parse `"hello world"` as two separate fields. Production text formats like CSV (Comma-Separated Values) solve this with quoting rules (e.g., enclosing the string in double quotes), but BuzzDB's simple implementation does not.

High-performance database systems take a different, more robust approach using a binary, offset-based layout. In this model, a record is divided into a header and a data area. The fixed-length fields are typically stored first, followed by the variable-length data. The header contains an array of offsets, or pointers, that indicate where each variable-length field begins within the record's data area.

Consider a record for a tuple `(101, 'CompSci', 5)` with the schema `(id INT, name VARCHAR, dept_id INT)`. Here, `id` and `dept_id` are fixed-size (4 bytes), while `name` is variable. A common binary layout would place all fixed-size data together at the beginning of the record to ensure predictable alignment and access patterns. The variable-size data is appended at the end.

The record structure might look like this:

```layout record
Bytes 0-3 | Bytes 4-7 | Bytes 8-11 | Bytes 12-18
Offset to name | id (INT) | dept_id (INT) | name (VARCHAR)
12 | 101 | 5 | CompSci
```

To parse this record, the system would:
1. Read the fixed-size fields `id` and `dept_id` directly from their known offsets (byte 4 and byte 8).
2. Read the header at byte 0 to find the offset for the `name` field. The header contains the value `12`.
3. Jump to byte 12 in the record to start reading the string `'CompSci'`. The length of the string can be determined by subtracting its start offset from the start offset of the *next* variable-length field, or from the total record length if it's the last one.

This offset-based approach has two major advantages over BuzzDB's delimited text format:
1. **Direct Access:** To access the 10th field in a record, you don't need to scan and parse the first nine. If the field is fixed-length, its position can be calculated from the schema. If it's variable-length, its position can be found with a single lookup in the record's offset array. This is faster for records with many columns.
2. **Data Independence:** The format is not dependent on special delimiter characters. A string can contain any sequence of bytes (except perhaps a null terminator, depending on the specific string implementation), providing much more flexibility.

The trade-off is increased complexity. The logic for building and parsing these binary structures is more intricate than simply writing to a string stream. Once again, BuzzDB chooses simplicity to make the core concepts clear.

### The System Catalog

We've seen two ways to encode a record's structure: BuzzDB's method of embedding type information into every record (`"i 101 s buzz"`), and the binary method of using a schema to interpret raw data. This raises a question for the binary format: how does the database know the schema? When the query processor requests a record from the `students` table, how does it know that the first four bytes are an integer `id` and the next eight are a double `gpa`?

Storing this metadata in every single record would be incredibly wasteful. If a table has a billion rows, you would be storing the names and types of the columns a billion times. The solution is to store the schema once per table in a special set of tables called the **system catalog** (also known as the data dictionary).

The system catalog is the database's database. It contains metadata about all the objects in the database: tables, columns, indexes, users, permissions, and more. When you execute a query like `SELECT name FROM students WHERE id = 101;`, the database engine first consults the system catalog. It looks up the `students` table and finds information like:
- It has three columns: `id`, `name`, `gpa`.
- The `id` column is of type `INTEGER`.
- The `name` column is of type `VARCHAR`.
- The `gpa` column is of type `DOUBLE`.
- An index exists on the `id` column.

Armed with this schema information, the engine can correctly interpret the raw bytes of a student record fetched from a page. The catalog provides the map; the record provides the territory. This separation of metadata (schema) from data is a cornerstone of database architecture, enabling efficiency and flexibility.

So, where is BuzzDB's system catalog? It doesn't have one. In our simple system, the schema is defined implicitly by the C++ code that creates and manipulates the tuples. The logic for interpreting a serialized record is hardcoded in the deserialization functions. Consider [`Tuple::deserialize` (lines 144-150)](#ch4-tuple-serialize-130-151).

This code reads the field count and then loops, calling `Field::deserialize` repeatedly. The `Field::deserialize` function is responsible for reading the type character (`i`, `s`, or `f`) from the stream and then calling the appropriate logic to parse the following value. In effect, the `if/else` or `switch` statement inside `Field::deserialize` is acting as a miniature, hardcoded query processor that uses the embedded type information in place of a system catalog lookup.

> #### Boundary Note
>
> BuzzDB's lack of a system catalog is a simplification. A full-featured DBMS would never embed type information directly into every record in this manner. Instead, the `deserialize` logic would be driven by the schema information retrieved from the catalog for the given table. The parser would receive a block of bytes and a schema definition, and its job would be to use the latter to interpret the former. BuzzDB's self-describing record format conflates these two distinct concepts—data and metadata—for the sake of a simpler implementation.

A catalog can tell us which bytes to interpret once we have a record. It remains to find the page containing the record.

---

#### Check Your Understanding

1. **Serialization Practice:** Using the serialization format assumed in this section (`type_char value `), what would be the exact serialized string for a tuple representing `(5, 'db', 99.9)`?

2. **Storage Comparison:** Calculate the approximate storage size in bytes for the tuple from question 1 using BuzzDB's text format. Then, calculate the size for a typical binary format assuming a 4-byte header, a 4-byte integer, an 8-byte double, and a variable-length string `'db'` that requires 2 bytes for its data and 2 bytes for its offset in the header. Which is more compact?

3. **Format Limitations:** Suppose a string field in BuzzDB needed to store the text `"i 101"`. What problem would this cause for the `deserialize` logic as we've described it? Propose a simple modification to the text-based serialization format (like quoting) to handle this case correctly.

4. **Design Rationale:** Why is an offset-based binary format generally preferred over a delimited text format for high-performance database systems? List at least two reasons related to CPU performance and one related to storage efficiency.

## File Organization

A lookup by record identifier supplies both a page and a slot. An insertion supplies neither. Before using the page insertion routine the system has to find a page on which it can succeed.

A trial on every page is a possible method. A directory containing an estimate of the space available on each page is another. The first saves the cost of maintaining the directory. In a nearly full file it can cost almost a scan for each insertion. A choice of **file organization** specifies, among other things, how to make this search.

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

### Heap Files

Suppose you have a large box and a stack of index cards, where each card represents a record. The simplest way to "store" the cards is to just toss them into the box. When you get a new card, you drop it on top of the pile. There is no ordering, no system—just a heap of cards. This is the core idea behind a **heap file**. It is the most basic file organization, where records are placed in no particular order. Pages are filled with records as they arrive, and new pages are added to the end of the file as existing ones run out of space.

This lack of ordering is both a weakness and a strength. The weakness is obvious: finding a specific card in our box requires dumping everything out and checking each one. The strength is its simplicity and speed for insertions. There's no need to maintain a sorted order or complex structure; we just need to find *any* available space and put the new record there.

BuzzDB implements exactly this strategy. A BuzzDB table is a single file on disk, treated as a contiguous sequence of pages. When a request to insert a new tuple arrives, the database doesn't try to place it in a specific location based on its key. Instead, it performs a simple, linear search for the first page that has enough free space to accommodate the new tuple.

This logic is clearly visible in the [`BuzzDB::try_to_insert` (lines 399-424)](#ch4-buzzdb-insert-399-442) method. This function is the heart of BuzzDB's insertion process.

The method begins a `for` loop that iterates through every page the `StorageManager` (`sm`) knows about, from page 0 to the last page. Inside the loop, it attempts to add the new tuple to the current page using `sm.pages[page_itr]->addTuple(...)`. As we saw in the previous section, the `addTuple` method will return `true` if it successfully finds enough contiguous free space on the page and `false` otherwise.

On the first success BuzzDB calls `sm.flush(page_itr)` and leaves the loop. The call writes the changed page to the file. A failed attempt leaves the page alone, and the loop tries the next page.

But what happens if the loop finishes without finding any space? This means every single page in the file is full. In this case, `try_to_insert` returns `false`. The calling function, [`BuzzDB::insert` (lines 428-441)](#ch4-buzzdb-insert-399-442), handles this scenario.

If the first attempt fails, the code calls `sm.extend()`, a method that appends a brand new, empty page to the end of the database file. With this new space guaranteed to be available, it calls `try_to_insert` a second time. This second attempt is guaranteed to succeed (a fact confirmed by the `assert(status2 == true)` statement), as it will find the new empty page and place the tuple there.

This two-step process—scan for space, and extend if none is found—is the defining characteristic of insertion into a heap file. It's straightforward and efficient for writes, but as we'll see later, it creates significant challenges for reading data.

### The Storage Manager

In the insertion logic, you may have noticed that all interactions with the database file are mediated by an object named `sm`. The `BuzzDB` class itself doesn't directly open files, seek to byte offsets, or read raw data. Instead, it delegates these tasks to its `StorageManager` instance. This is not an accident; it's a critical software engineering design pattern known as **abstraction**.

The `StorageManager` encapsulates all the low-level, physical details of file I/O. Its purpose is to provide the rest of the database system with a clean, conceptual API for interacting with the on-disk data. Instead of thinking in terms of file handles and byte arrays, other components can think in terms of pages. They can ask the `StorageManager` to "load page 5," "flush page 10," or "add a new page to the file," without needing to know how those operations are actually implemented.

Consider the structure of the `StorageManager` class in BuzzDB:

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
1. `fileStream`: An `std::fstream` object that holds the actual handle to the database file on the operating system. This is the gateway to the disk.
2. `num_pages`: A counter that keeps track of how many pages currently exist in the file.
3. `pages`: A `std::vector` of `SlottedPage` objects. In this version of BuzzDB, the `StorageManager` loads the *entire* database file into this vector in memory upon startup. This acts as a simple, in-memory cache of the whole table.

The public interface exposes the three fundamental operations needed to manage a collection of pages:
* `load(page_id)`: Reads a specific page from the disk file into a memory buffer.
* `flush(page_id)`: Writes a specific page from its in-memory buffer back to its correct location in the disk file.
* `extend()`: Appends a new, empty page to the end of the disk file.

Without this abstraction, the logic for file manipulation would be scattered throughout the codebase. The `insert` method, for example, would need to contain code to calculate byte offsets, seek within the file, and handle read/write errors. The `scan` method would need to duplicate much of that same logic. This would make the code harder to read, maintain, and evolve. What if we wanted to change how pages are cached in memory? Without a `StorageManager`, we would have to modify every single function that touches the database file. With the `StorageManager`, we only need to change its internal implementation; the clean, page-oriented API presented to the rest of the system remains the same. This centralization of responsibility is a cornerstone of robust system design.

### Operations on a Page File

The `StorageManager`'s public methods provide a simple API, but their implementations contain the essential logic for mapping the logical concept of a `page_id` to a physical location on disk. A database file is just a sequence of bytes. The file organization imposes a structure on it by treating it as a series of fixed-size chunks.

The location of any given page within the file can be found with a simple calculation. If pages are numbered starting from 0, the starting byte of a page is its ID multiplied by the size of each page.

`byte_offset = page_id * PAGE_SIZE`

Thus we can find page 100 without reading pages 0 through 99. We need only know the page size and where the first page begins.

#### Reading a Page

The [`load` (Chapter 3, lines 332-343)](../chapter03/chapter.md#ch3-storagemanager-load-storagemanag-332-354) method is responsible for bringing a page from disk into memory.

In v014 the first page begins at byte zero and [`PAGE_SIZE` is 1024](../chapter03/chapter.md#ch3-page-size-162-162). The argument to `seekg` is a byte offset.

```layout file
Page 0 | Page 1 | Page 2 | ... | Page p
Byte 0 | Byte 1024 | Byte 2048 | | Byte p * 1024
```

Thus `load(2)` starts at byte 2048. It reads through byte 3071 into the `page_data` array of a new `SlottedPage`. Byte 3072 belongs to page 3.

#### Writing a Page

[`flush(2)` (Chapter 3, lines 347-353)](../chapter03/chapter.md#ch3-storagemanager-load-storagemanag-332-354) uses `seekp` to position the stream for output at byte 2048. It writes the 1024 bytes of `pages[2]->page_data`. The adjacent pages have no part in the operation.

One might reasonably ask why a deletion that changes a single bit should require a write of 1024 bytes. The answer is in the interface. We tell the storage manager which page has changed. We don't tell it which bit. The final `fileStream.flush()` empties the stream buffer; the operating system may still have the write pending.

#### Extending a File

The [`extend` (Chapter 3, lines 357-378)](../chapter03/chapter.md#ch3-storagemanager-extend-357-379) method handles the case where all existing pages are full and a new one is needed.

The call `fileStream.seekp(0, std::ios::end)` positions the stream just past the last byte of the file. The manager appends an empty `SlottedPage`, flushes the stream, and increments `num_pages`. It then calls `load(num_pages - 1)` and adds the result to `pages`.

> #### Check Your Understanding
>
> 1.  A BuzzDB database file uses a `PAGE_SIZE` of 8192 bytes and currently contains 250 pages (numbered 0 to 249). What is the byte offset of the start of Page 120? What is the total size of the file in kilobytes (KB)?
> 2.  In the `StorageManager` constructor, the code determines the number of pages by reading the file's total size and dividing by `PAGE_SIZE`. Why is this a reliable method for a heap file organization? Would it still be reliable if pages could be different sizes?
> 3.  The `extend` method writes a new page to disk and then immediately calls `load` to read it back into memory. This might seem redundant. Why is this `load` call necessary for the `StorageManager` to function correctly as designed in BuzzDB?

### A Table Scan

We've established that heap files are simple and fast for insertions. Now we must confront their primary weakness: reading. Because records are not stored in any particular order, there are no shortcuts to finding a specific tuple. If a user asks for the record where `key = 12345`, the database has no idea which page it might be on. It could be on the first page, the last page, or anywhere in between. The only way to be sure is to look at every single record on every single page. This operation is called a **full table scan**.

A full table scan is the "brute force" method of data retrieval. It is often the most expensive operation a database can perform, as it may require reading the entire table from disk into memory. In BuzzDB, the `scanTableToBuildIndex` method provides a perfect example of this process. Although its goal is to build an in-memory index (a topic for a later chapter), the way it accesses the data is a pure table scan ([Chapter 3, lines 453-463](../chapter03/chapter.md#ch3-buzzdb-scantabletobuildindex-453-475)).

The code's structure is a pair of nested loops that systematically visit every potential record location in the file.
1. **The Outer Loop (`for page_itr ...`)**: This loop iterates through every page in the database, from `page_itr = 0` to the final page. This is the "table" part of the scan. In a system with a buffer pool, each iteration of this loop would likely trigger a disk read to bring the page into memory. In BuzzDB's current design, it iterates over the pre-loaded `pages` vector.
2. **The Inner Loop (`for slot_itr ...`)**: For each page, this loop iterates through every slot in the page's slot directory, from `slot_itr = 0` to `MAX_SLOTS - 1`. This is the "page" part of the scan.
3. **The Check (`if (slot_array[slot_itr].empty == false)`)**: Inside the inner loop, it checks the `empty` flag of the current slot. This is essential. It doesn't just blindly read data; it first consults the slot directory to see if a valid record actually exists at this slot. If the slot is marked as empty (perhaps because a record was deleted), it is skipped.
4. **Processing**: If the slot is valid, the code uses the slot's offset to locate the tuple's raw byte data within the page, deserializes it back into a `Tuple` object, and processes its fields.

The performance cost of this operation is directly proportional to the size of the table. If the table has *N* pages, the scan must visit all *N* pages. The runtime complexity is therefore O(N). For a small table, this is perfectly acceptable. But for a large table with millions of pages, a full table scan can be prohibitively slow, potentially taking minutes or even hours. This performance characteristic is the single biggest drawback of the heap file organization and the primary motivation for more advanced data structures.

### Ordered and Unordered Files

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

There is one saving available without changing the organization of either file. A hundred binary searches on the same sorted file all start on the same middle page. The algorithm makes a hundred requests for it. How many reads should we charge?

## Key Terms

### Records and Addresses

**Slotted page.** A page with a [directory of slots](#ch4-slottedpage-166-186) that tells the reader where each record begins and how long it is. A record can move within the page while its slot stays put.

**Record identifier (RID).** A page ID paired with a slot number. It identifies a record for its lifetime; reusing the slot after deletion can give the same pair a new occupant.

**Offset.** A distance in bytes from an agreed origin. Unlike a memory address, an offset relative to the page survives a trip to disk.

### Space Allocation

**Fragmentation.** Free space split into pieces. An insertion can fail even when the pieces add up to more bytes than the record needs.

**Compaction.** Moving live records together to make a contiguous gap. Every moved record needs an updated directory entry.

**Heap file.** A collection of pages with no required ordering by search key. Finding space for an insert can itself become expensive, as the [insertion loop](#ch4-buzzdb-insert-399-442) illustrates.

## Exercises

### A Record Moved Within a Page

An index stores the RID `(8, 2)`. On page 8, slot 2 points to a 36-byte record at offset 180. Compaction moves the record to offset 92.

1. What must change in the directory and in the index? Contrast this with an index storing byte offsets.
2. Now [delete the record](#ch4-slottedpage-deletetuple-254-266) and reuse its slot. Describe a lookup that returns a plausible but wrong answer if the index wasn't maintained.

### Contiguous Free Space

A 512-byte page reserves bytes 0 through 63 for a fixed directory with a spare slot. Live records occupy bytes 64 through 183, 216 through 335, and 376 through 479. All endpoints are inclusive.

1. Can a contiguous 80-byte record be inserted without moving a live record? Draw one layout after compaction and calculate the space left after insertion.
2. Which assertion in [`addTuple`](#ch4-slottedpage-addtuple-188-252) would you have to revisit before testing this example with the chapter's code?

### The Cost of a Free-Space Directory

A heap has 100 data pages. Only page 73, counting from one, has a contiguous 90-byte gap. A separate one-page directory records the largest gap on each page. Every page has a spare slot.

1. Count cold page reads to place a 90-byte record by a linear search and by the directory. Include the target page, but no writes.
2. After the insert the directory still advertises 90 bytes. What should the next insertion verify before copying anything?

### Cumulative Problem: A delayed correction

The sales index of Chapter 1 now stores page and slot numbers. A clerk notes a sale's address, goes to lunch and returns to correct it. Meanwhile a second clerk deletes the sale and inserts another of the same size.

1. Give a sequence of slot changes in v014 for which the first clerk corrects the wrong sale. Distinguish this case from moving the original sale within its page.
2. Propose a test for a stale address that does not require scanning the table. State what must be written to the file if the test is to work after a restart.

## Recommended Papers

### Attribute Groups and Cache Behavior

[Weaving Relations for Cache Performance](https://www.vldb.org/conf/2001/P169.pdf)

Anastassia Ailamaki, David J. DeWitt, Mark D. Hill, and Marios Skounakis. *VLDB*, 2001.

Suppose we sum the salaries on a page. In a page of complete records, successive salaries are separated by the other attributes of the employees. PAX puts the salaries together on the same page. The number of pages read can remain the same while the number of cache lines needed for the sum decreases.

### Version Storage in POSTGRES

[The Design of the POSTGRES Storage System](https://www.vldb.org/conf/1987/P289.PDF)

Michael Stonebraker. *VLDB*, 1987.

Suppose a record is inserted on Monday and deleted on Tuesday. A query about the state of the database on Monday must still find the record. In BuzzDB, deletion permits the slot to be reused. In a system that retains earlier versions, deleting a record and reclaiming its storage are separate operations.
