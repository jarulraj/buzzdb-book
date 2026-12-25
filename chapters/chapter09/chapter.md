# Chapter 9: B+ Trees

A B+ tree keeps its entries in key order. A search can stop at one entry or continue along the leaves to read a whole interval.

## Why Hash Indexes Fall Short

The payroll office wants the employees with IDs from 1000 through 1050. A hash index gives us one way to oblige. We can ask for employee 1000, then 1001, and so on. Fifty-one lookups are hardly a hardship.

The same trick wears thin when we want all the sales between noon and one o'clock. At microsecond resolution there are 3.6 billion possible timestamps in that hour. The store may have made six sales.

For a **range query** we'd like to find the first entry at or above `lowerBound` and read consecutive entries until we pass `upperBound`. Here's what `rangeQuery` has to do in the absence of that ordering.

#### `HashIndex::rangeQuery` in `33-buzzdb.cpp:566-576` <a id="ch9-hashindex-rangequery-566-576"></a>

Shows the inefficient implementation of a range query in a hash index, which must scan the entire data structure. This motivates the need for an ordered index like a B+ Tree.

```cpp {568-572}
566	    std::vector<int> rangeQuery(int lowerBound, int upperBound) const {
567	        std::vector<int> values;
568	        for (size_t i = 0; i < capacity; ++i) {
569	            if (hashTable[i].exists && hashTable[i].key >= lowerBound && hashTable[i].key <= upperBound) {
570	                std::cout << "Key: " << hashTable[i].key << 
571	                ", Value: " << hashTable[i].value << std::endl;
572	                values.push_back(hashTable[i].value);
573	            }
574	        }
575	        return values;
576	    }
```

#### `main` in `33-buzzdb.cpp:978-982` <a id="ch9-main-978-982"></a>

The driver code that executes and times range queries on both the hash index and the ordered B+ Tree index, providing a concrete performance comparison that motivates the chapter.

```cpp {980,982}
978	    int lowerBound = 2;
979	    int upperBound = 7;
980	    db.performRangeQueryWithHashIndex(lowerBound, upperBound);
981	
982	    db.performRangeQueryWithOrderedIndex(lowerBound, upperBound);
```

#### `BuzzDB` in `31-buzzdb.cpp:587-595` <a id="ch9-buzzdb-587-595"></a>

Shows the BuzzDB class from a previous version which only contained a HashIndex. This serves as a point of contrast to motivate the introduction of an ordered index.

```cpp {589}
587	class BuzzDB {
588	public:
589	    HashIndex index;
590	
591	    BufferManager buffer_manager;
592	
593	public:
594	    size_t max_number_of_tuples = 5000;
595	    size_t tuple_insertion_attempt_counter = 0;
```

### The Achilles' Heel: Unordered Data

The core purpose of a hash function is to create a "random but deterministic" mapping. It takes a key as input and produces a bucket index as output. A good hash function ensures that different keys are spread out across the available buckets to minimize collisions. For example, let's imagine a simple hash function `hash(key) = key % 10` for a table with 10 buckets.

Consider inserting keys that are sequential: 50, 51, and 52.
- `hash(50) = 50 % 10 = 0`
- `hash(51) = 51 % 10 = 1`
- `hash(52) = 52 % 10 = 2`

In this case, the keys are placed in adjacent buckets. It seems orderly. But now consider another set of sequential keys: 9, 10, and 11.
- `hash(9) = 9 % 10 = 9`
- `hash(10) = 10 % 10 = 0`
- `hash(11) = 11 % 10 = 1`

Here, the keys 9 and 10, which are right next to each other numerically, are placed at opposite ends of the hash table. The key 10 is placed in the same bucket as 50, and 11 is placed in the same bucket as 51. The inherent order of the keys is completely lost.

This scrambling of key order is not a bug; it is the defining feature that enables O(1) lookups. The database can instantly compute a key's location without needing to know anything about the keys that come before or after it. However, this means that to find all keys within the range `[9, 11]`, we can't just start at bucket 9 and look at the next few buckets. We have no idea where the keys in that range might be. The only possible strategy is to check *every single bucket* in the entire hash table.

This is precisely the strategy we see in BuzzDB's `HashIndex`. In an earlier version of the system, the `HashIndex` was the only indexing structure available. The [`BuzzDB` (lines 587-589)](#ch9-buzzdb-587-595) class looked like this.

With this as the sole indexing tool, every query that wasn't a direct key lookup had to contend with the limitations of hashing. Let's examine the implementation of its [`rangeQuery` (lines 566-575)](#ch9-hashindex-rangequery-566-576) method to see the consequences.

The logic is starkly revealing. The method begins by initializing an empty vector to hold the results. Then, it immediately enters a `for` loop that iterates from `i = 0` all the way to `capacity`. The `capacity` variable represents the total number of slots in the hash table's underlying array, not just the number of items currently stored. This is a full table scan.

Inside the loop, for every single slot in the table, it performs a check:
1.  `hashTable[i].exists`: Is there even an entry in this slot?
2.  `hashTable[i].key >= lowerBound`: If so, is its key within our desired range?
3.  `hashTable[i].key <= upperBound`: And does it satisfy the upper bound?

If and only if an entry exists and its key falls within the range `[lowerBound, upperBound]` is its value added to the results. The cost of this operation is directly proportional to the size of the hash table. If the table has a capacity of one million slots, this loop will run one million times, even if we are only looking for five records, or if the database contains only a few thousand records in total. This is a linear scan, an O(N) operation where N is the capacity of the index, which is the worst-case scenario for a database index.

### A Tale of Two Indexes: A Performance Benchmark

The inefficiency of the hash index for range queries is not just a theoretical problem. It's a performance bottleneck so severe that it prompted a fundamental evolution in BuzzDB's design. The system introduced a new type of index, an `OrderedIndex`, specifically to solve this problem. The [`main` (lines 978-982)](#ch9-main-978-982) driver function in BuzzDB now includes a direct, head-to-head comparison to demonstrate the difference.

This code block serves as our chapter's central motivating experiment. It defines a small integer range and then executes the exact same logical query on both the old `HashIndex` and the new `OrderedIndex`, timing each one. The results are dramatic. While the hash index chugs along, inspecting every slot in its table, the ordered index returns the result almost instantly.

This raises the crucial question: how does the `OrderedIndex` achieve this? It must be storing the data in a way that preserves the natural key order, allowing it to efficiently seek to the start of a range and scan only the relevant entries. This is the promise of the B+ Tree, the data structure we will spend this chapter building.

To fully appreciate the trade-offs, let's compare the theoretical performance characteristics of these two index types.

| Operation | Hash Index (Average Case) | Ordered Index (B+ Tree) | Rationale |
| :--- | :--- | :--- | :--- |
| **Point Query** (Find key `k`) | O(1) | O(log N) | Hashing computes a location directly. An ordered index must traverse a tree-like structure. |
| **Range Query** (Find keys `[k1, k2]`) | O(N) | O(log N + K) | The hash index must scan its entire capacity (N). The ordered index seeks to the start of the range (log N) and then scans only the K matching items. |
| **Insertion** (Insert key `k`) | O(1) | O(log N) | Hashing is a simple computation and array write. An ordered index must find the correct location and potentially restructure itself to maintain order. |

Let's break down the notation in this table:
- **N**: The total number of items stored in the index.
- **K**: The number of items that fall within the requested range.

The table reveals a fascinating set of trade-offs. For point queries and insertions, the hash index remains the theoretical champion with its O(1) average-case performance. The ordered index's O(log N) cost, while exceptionally fast, is technically slower. For a billion-item index, a point query might take around 30 steps in an ordered index (since log₂(10⁹) ≈ 30), whereas a hash index would ideally take just one.

However, for range queries, the situation is completely reversed. The hash index's O(N) performance is catastrophic. As the database grows, the time to answer a range query grows linearly with it. In contrast, the ordered index's performance is O(log N + K). This means the time it takes is the sum of finding the *start* of the range (the O(log N) part) and then collecting the *results* (the O(K) part). This is an astronomical improvement. If our billion-item index contains 100 records in the desired range, the query takes roughly 30 + 100 = 130 steps, not one billion.

This is the core challenge of database index design. No single data structure is perfect for all workloads. The `HashIndex` is optimized for one crucial access pattern at the expense of another. The introduction of the `OrderedIndex` in BuzzDB is a direct acknowledgment of this reality. The goal is not to replace the hash index, but to provide a new tool designed specifically for the workloads where the hash index fails.

Our task in this chapter is to unravel the mystery of the `OrderedIndex`. How can we build a data structure that keeps its elements sorted, allowing for lightning-fast range scans, yet can also accommodate new insertions and deletions efficiently without requiring a costly resort of the entire dataset each time? The answer lies in a balanced tree structure that is optimized for disk-based storage: the B+ Tree.

---

#### Check Your Understanding

1.  **The Cost of Capacity:** In the `HashIndex::rangeQuery` implementation, the loop iterates up to `capacity`. Why is this different from iterating up to the number of elements actually stored in the index? What is the performance implication of this design, especially for a hash table that is mostly empty?

2.  **Choosing the Right Index:** Imagine you are designing the database for a social media platform. For each of the following queries, would you recommend a hash index or an ordered index on the relevant column? Justify your choice.
    a.  Looking up a user's profile by their unique, non-sequential `username`.
    b.  Generating a feed of all posts created between 9:00 AM and 10:00 AM today.
    c.  Finding all users whose last name is "Smith".

3.  **The Price of Order:** The comparison table shows that an ordered index has an O(log N) cost for insertions, compared to the hash index's O(1). Briefly explain, at a conceptual level, why maintaining sorted order during an insertion is inherently more complex than simply placing an element in a hash bucket.

## Anatomy of a B+ Tree

In the last section, we saw that while hash indexes provide exceptional speed for point queries—finding a single record by its key—they are poorly suited for retrieving a range of records. Asking a hash index for "all sales between 10:00 AM and 10:05 AM" is no more efficient than asking for each sale individually. The structure simply doesn't understand the concept of order. To solve this, and to build an index that performs well on block-based storage like SSDs and hard drives, database designers turned to a different data structure: the B+ Tree.

Imagine you're in a vast library, searching for a book. A binary search tree is like a librarian who can only give you one instruction at a time: "Go left," or "Go right." If the library has a million books, you might have to ask for directions twenty times to find your book. Now, imagine a different kind of librarian. You ask for your book, and they point to a large directory on the wall. This directory has hundreds of entries, each pointing to a specific aisle. With one lookup, you've narrowed your search from a million books down to a few thousand. At the end of the aisle, another, more detailed directory points you to the exact shelf. In just two or three steps, you've found your book.

This is the core principle of the B+ Tree. It's a search tree, but it's not a binary tree. It is a wide, shallow tree designed to minimize the number of "steps" required to find data. In a database, each "step" isn't a walk down an aisle; it's a disk read—an operation that can be thousands of times slower than accessing data already in memory. By making each node in the tree large enough to hold hundreds or even thousands of pointers, the B+ Tree ensures that the path from the top of the tree (the "root") to the data at the bottom (the "leaves") is incredibly short. This structure dramatically reduces the number of I/O operations needed for any lookup, making it the workhorse index for nearly all modern relational databases.

Source excerpts:

#### `BPlusTree::Node` in `33-buzzdb.cpp:592-600` <a id="ch9-bplustree-node-592-600"></a>

Defines the structure of a B+ Tree node, showing the distinction between keys, values (in leaves), children (in internal nodes), and the crucial 'next' pointer for the sequence set.

```cpp {593-596}
592	    struct Node {
593	        std::vector<Key> keys;
594	        std::vector<Value> values; // Only used in leaf nodes
595	        std::vector<std::shared_ptr<Node>> children; // Only used in internal nodes
596	        std::shared_ptr<Node> next = nullptr; // Next leaf node
597	        bool isLeaf = false;
598	
599	        Node(bool leaf) : isLeaf(leaf) {}
600	    };
```

#### `BPlusTree::rangeQuery` in `33-buzzdb.cpp:621-647` <a id="ch9-bplustree-rangequery-621-647"></a>

Demonstrates an efficient range query. The code first traverses the tree to find the starting leaf, then scans horizontally using the 'next' pointers (the sequence set).

```cpp {626-631,637-640,643}
621	    std::vector<Value> rangeQuery(const Key& lowerBound, const Key& upperBound) const {
622	        std::vector<Value> result;
623	        auto node = root;
624	
625	        // Traverse to the leaf node containing the lowerBound
626	        while (node && !node->isLeaf) {
627	            size_t i = 0;
628	            while (i < node->keys.size() && lowerBound > node->keys[i]) {
629	                ++i;
630	            }
631	            node = node->children[i];
632	        }
633	
634	        // Perform leaf-level traversal using `next`
635	        while (node) {
636	            for (size_t i = 0; i < node->keys.size(); ++i) {
637	                if (node->keys[i] > upperBound) return result;
638	                if (node->keys[i] >= lowerBound) {
639	                    std::cout << node->values[i] << " ";
640	                    result.push_back(node->values[i]);
641	                }
642	            }
643	            node = node->next;
644	        }
645	
646	        return result;
647	    }
```

#### `main` in `z-btree.cpp:305-320` <a id="ch9-main-305-320"></a>

A clean, standalone example from the experimental file showing a full scan of all keys by traversing the leaf-level sequence set using the 'next' pointers.

```cpp {308-309,318}
305	    // Now, traverse the leaf nodes using the `next` pointer and print the keys
306	    auto node = tree.getRoot(); // Assuming getRoot() provides access to the root node
307	    // Traverse down to the first leaf
308	    while (node && !node->isLeaf) {
309	        node = node->children.front();
310	    }
311	
312	    // Now traverse through the leaf nodes using the next pointer
313	    std::cout << "Traversing leaf nodes: ";
314	    while (node != nullptr) {
315	        for (const auto& key : node->keys) {
316	            std::cout << key << " ";
317	        }
318	        node = node->next;
319	    }
320	    std::cout << std::endl;
```

### A Search Tree Designed for Disk

The fundamental challenge of building a database index is the vast difference in speed between main memory (RAM) and persistent storage (like an SSD). Accessing a location in RAM is measured in nanoseconds, while reading a block of data from an SSD is measured in microseconds—a thousand-fold difference. A traditional hard drive is slower still. An index structure that requires many separate, random disk reads will be unacceptably slow.

A classic binary search tree, if stored on disk, would be a performance disaster. For a table with a billion rows, a balanced binary tree would have a height of about 30 (`log₂(10⁹) ≈ 30`). A single lookup could require 30 separate disk reads, as the database follows pointers from one node to the next. Each read fetches a tiny node containing just one key and two pointers, wasting the opportunity to load more useful information.

The B+ Tree solves this by inverting the design. Instead of small nodes and a deep tree, it uses large nodes and a very shallow tree. Each node is designed to be the size of a disk page, a standard unit of I/O for the operating system (typically 4KB, 8KB, or 16KB). When the database needs to read a node, it issues a single I/O request to fetch the entire page. That page doesn't contain one key and two pointers; it contains hundreds of keys and pointers. This high "fan-out"—the number of children per node—is the B+ Tree's defining characteristic. Because each step down the tree narrows the search space by a factor of hundreds, not by a factor of two, the total height of the tree remains remarkably small, even for billions of records.

### Internal Nodes vs. Leaf Nodes

A B+ Tree is not made of one uniform type of node. It has a strict hierarchy of two distinct kinds: internal nodes, which act as signposts, and leaf nodes, which hold the actual data. This separation is a key optimization that keeps the navigational part of the tree as compact as possible.

In BuzzDB, this distinction is captured elegantly in the [`BPlusTree::Node` (lines 592-599)](#ch9-bplustree-node-592-600) struct. Let's examine its definition.

The `isLeaf` boolean flag is the critical piece of state that determines the node's role.

**Internal Nodes (`isLeaf == false`)**

An internal node is a sparse directory. Its purpose is to guide a search toward the correct child node. It contains a sorted list of keys and a list of pointers to child nodes.

*   `keys`: This vector holds "separator keys." A key at index `i`, `keys[i]`, acts as a signpost. All keys in the subtree pointed to by `children[i]` are less than `keys[i]`, while all keys in the subtree pointed to by `children[i+1]` are greater than or equal to `keys[i]`.
*   `children`: This vector holds pointers to the next level of nodes in the tree. An internal node with *k* keys will always have *k+1* children.
*   `values`: In an internal node, this vector is unused and empty. The internal nodes are purely for navigation; they don't store the actual record data (or pointers to it). This keeps them lean, allowing more key/pointer pairs to fit into a single disk page, which in turn increases the fan-out and keeps the tree shallow.

**Leaf Nodes (`isLeaf == true`)**

A leaf node is where the search ends and the data is found. All data entries reside exclusively in the leaf nodes.

*   `keys`: This vector contains the actual index keys, sorted in ascending order.
*   `values`: This vector contains the values associated with the keys. In a primary key index, the value might be the entire row of data. In a secondary index, the value is typically a pointer or identifier (like a row ID) that allows the database to locate the full row in the main table heap.
*   `children`: In a leaf node, this vector is unused and empty. Leaves are the bottom level of the tree; they have no children.
*   `next`: This pointer is special. It points to the *next leaf node* in the sequence, forming a linked list at the bottom level of the tree. We will explore its profound importance shortly.

The overall structure forms a balanced, multi-level index. The top-level node is the root. The root points to a level of internal nodes, which may point to another level of internal nodes, and so on, until the final level, which consists entirely of leaf nodes.

Let's visualize a simple B+ Tree of height 3.

```
                               +------------------+
                               |      [ 100 ]     |  <-- Root (Internal Node)
                               +--------|---------+
                               /        |          \
                              /         |           \
                             /          |            \
                            v           v             v
            +---------------v-+      +--v--------------+      +---------------v-+
            |   [ 25 | 50 ]   |      |  [ 125 | 150 ]  |      |  [ 200 | 250 ]  | <-- Internal Nodes
            +-----|---|-------+      +----|----|-------+      +-----|---|-------+
           /      |    \            /     |     \            /      |    \
          v       v     v          v      v      v          v       v     v
      +-------+ +-------+ +-------+ +-------+ +-------+ +-------+ +-------+ +-------+
Leaf->| 1,5,7 |>|25,30..| |50,60..| |100,110| |125,130| |150,175| |200,210| |250,300|
      +-------+ +-------+ +-------+ +-------+ +-------+ +-------+ +-------+ +-------+
```

To search for the key `60` in this tree:
1.  **Start at the Root:** The root contains the separator key `100`. Since `60 < 100`, we follow the leftmost child pointer.
2.  **Descend to the Next Internal Node:** We arrive at the internal node containing keys `[25 | 50]`.
    *   `60` is not less than `25`.
    *   `60` is not less than `50`.
    *   Since `60` is greater than the last key (`50`), we follow the rightmost child pointer (the one after the key `50`).
3.  **Arrive at a Leaf Node:** We land on the leaf node that begins with key `50`. We scan the keys within this node and find `60`, retrieving its associated value.

The entire search required just three node accesses—one for the root, one for the intermediate internal node, and one for the final leaf node.

### The Sequence Set: The Key to Fast Range Scans

The true genius of the B+ Tree's design, and the feature that makes it so dominant for database indexing, is not just its shallow height but the linked list that connects its leaves. This linked list is often called the **sequence set**.

Look again at the [`Node` (line 596)](#ch9-bplustree-node-592-600) struct in BuzzDB.

This simple pointer, present in every node but only used in the leaves, is the mechanism for the sequence set. Each leaf node holds a pointer to the next leaf node in key order. This creates a sorted, singly linked list of all the data-bearing nodes at the bottom of the tree.

Why is this so powerful? It transforms range queries from a complex tree traversal into a simple, linear scan. Consider a query like `SELECT * FROM sales WHERE sale_time BETWEEN '10:00' AND '10:05'`. A B+ Tree index on `sale_time` would execute this with remarkable efficiency.

The [`BPlusTree::rangeQuery` (lines 621-646)](#ch9-bplustree-rangequery-621-647) method in BuzzDB provides a perfect illustration of this two-stage process: a vertical search followed by a horizontal scan.

The logic is straightforward and highly optimized for how storage systems work:

1.  **Vertical Search:** The first `while` loop performs a standard B+ Tree search, just like our lookup for key `60`. It navigates from the root down to the leaf node that *should* contain the `lowerBound` of our query range. This requires a small number of I/Os, equal to the height of the tree.
2.  **Horizontal Scan:** Once the starting leaf is found, the second `while` loop takes over. It iterates through the key-value pairs in the current leaf node, collecting all those that fall within the query's range. When it reaches the end of the node, it doesn't need to go back up the tree. It simply follows the `node = node->next;` pointer to the next leaf in the sequence. This process continues, hopping from one leaf to the next, until it finds a key that is greater than the `upperBound`.

This horizontal scan is incredibly fast. On a disk-based system, the database can often pre-fetch the next few leaf nodes, anticipating that the scan will continue. The I/O pattern becomes largely sequential, which is the most efficient way to read from any storage device. We have completely avoided the expensive process of repeatedly traversing the tree from the root for each key in the range.

A full table scan can be seen as a special case of a range query where the range covers all possible keys. The experimental `z-btree.cpp` file contains a clean example of traversing the entire sequence set to print all keys in sorted order (see [`main`, lines 308-318](#ch9-main-305-320)).

This code first navigates to the leftmost leaf (the one containing the smallest keys) and then walks the `next` pointers until it has visited every single leaf node. This demonstrates the power and simplicity of the sequence set for any operation that requires processing keys in sorted order.

### Quantifying the Structure: Fan-out and Height

We've established that B+ Trees are "wide" and "shallow," but we can be much more precise. By analyzing the size of the nodes and the data they contain, we can calculate the fan-out and predict the tree's height, proving mathematically why this structure is so effective.

Let's define a few variables for our analysis:
*   `P`: The size of a node in bytes (equivalent to the page size).
*   `K_size`: The size of a key in bytes.
*   `Ptr_size`: The size of a node pointer in bytes.

An internal node needs to store its keys and its child pointers within a single page of size `P`. If an internal node has a fan-out of `F`, it means it has `F` pointers to child nodes. To separate these `F` children, it needs `F-1` separator keys.

The total space occupied by an internal node can be expressed as:

`Space_Internal = (F - 1) * K_size + F * Ptr_size`

To maximize the fan-out, we want this to be as large as possible without exceeding the page size `P`:

`(F - 1) * K_size + F * Ptr_size ≤ P`

Solving for `F`, we get:

`F * K_size - K_size + F * Ptr_size ≤ P`
`F * (K_size + Ptr_size) ≤ P + K_size`
`F ≤ (P + K_size) / (K_size + Ptr_size)`

The maximum fan-out, `F_max`, is the floor of this value:

`F_max = floor( (P + K_size) / (K_size + Ptr_size) )`

#### Worked Example: Calculating Fan-out

Let's calculate the fan-out for a realistic scenario. Assume we are building an index for a table with 100 million records.
*   **Page Size (`P`)**: 4096 bytes (a common 4KB page).
*   **Key Size (`K_size`)**: 8 bytes (for a 64-bit integer like a `BIGINT`).
*   **Pointer Size (`Ptr_size`)**: 8 bytes (for a 64-bit memory address or page ID).

Plugging these values into our formula:

`F_max = floor( (4096 + 8) / (8 + 8) )`
`F_max = floor( 4104 / 16 )`
`F_max = floor( 256.5 )`
`F_max = 256`

The maximum fan-out for our internal nodes is 256. This means every internal node can point to up to 256 child nodes. Each step down the tree reduces the search space by a factor of 256.

Now, let's consider the capacity of the leaf nodes. A leaf node stores key-value pairs. Let's assume the value is also an 8-byte record identifier.
*   **Value Size (`V_size`)**: 8 bytes.

The space used by a leaf node with `L` entries is `L * (K_size + V_size)`.
`L * (8 + 8) ≤ 4096`
`L * 16 ≤ 4096`
`L ≤ 256`

So, each leaf node can hold up to 256 key-value pairs.

#### Calculating Tree Height

With a fan-out of 256, how tall would a B+ Tree need to be to store 100 million records?

The height `H` of the tree is the number of levels from the root to a leaf.
*   **Level 0 (Root):** 1 node
*   **Level 1:** `F` nodes
*   **Level 2:** `F²` nodes
*   **Level H-1 (Leaves):** `F^(H-1)` nodes

The total number of entries `N` is the number of leaf nodes multiplied by the capacity of each leaf. A simplified but effective approximation for the height `H` is given by the logarithm of the number of entries `N` with the fan-out `F` as the base:

`H ≈ ceil( log_F(N) )`

Let's calculate this for our 100 million records (`N = 10⁸`) and a fan-out of 256.

`H ≈ ceil( log₂₅₆(100,000,000) )`

To solve this, we can use the change of base formula for logarithms: `log_b(x) = log_c(x) / log_c(b)`.

`log₂₅₆(10⁸) = log₁₀(10⁸) / log₁₀(256)`
`log₂₅₆(10⁸) = 8 / 2.408`
`log₂₅₆(10⁸) ≈ 3.32`

Since the height must be an integer, we take the ceiling of this value, which is 4.

The result is astounding. A B+ Tree indexing 100 million records would have a height of only 4. This means that any point lookup, from the root to the leaf, would require at most 4 disk reads. A range query would require these 4 initial reads, followed by a highly efficient sequential scan across the leaf nodes. This is the mathematical proof of the B+ Tree's power: its logarithmic height, combined with a massive base, keeps it incredibly flat, minimizing the most expensive operation in any database system—disk I/O.

---

#### Check Your Understanding

1.  **Impact of Key Size:** Recalculate the maximum fan-out (`F_max`) and the approximate tree height (`H`) for the same 100 million records and 4KB page size, but this time assume the keys are 32-byte strings (e.g., a username or a short title) instead of 8-byte integers. How does a larger key size affect the tree's structure and potential performance?
2.  **Role Reversal:** In the `BPlusTree::Node` struct, why is it a performance advantage for internal nodes to *not* store values, and for leaf nodes to *not* store child pointers? Describe a potential problem if internal nodes also stored values.
3.  **Range Query Edge Case:** Looking at the `rangeQuery` implementation, what happens if a user provides a `lowerBound` that is greater than any key stored in the tree? Trace the code's execution path.

## How a B+ Tree Stays Balanced: Insertion and Splitting

The B+ Tree's promise of logarithmic performance for searches, insertions, and range scans hinges on one critical property: balance. No matter how many records are added or removed, the path from the root to any leaf node is always the same length. This guarantee prevents the tree from degenerating into a lopsided, inefficient structure, which would be no better than a linked list for lookups. But this balance is not a static feature; it is an emergent property of the tree's dynamic maintenance algorithms.

How does the tree maintain this perfect equilibrium as new data floods in? The answer lies in a simple yet powerful mechanism: when a node becomes too full, it splits into two. This split propagates changes upward through the tree, sometimes causing parent nodes to split as well. In rare but crucial cases, the root node itself splits, causing the entire tree to grow taller by one level, uniformly and symmetrically. This process ensures that the tree grows wide before it grows tall, keeping the path to the data short.

In this section, we will dissect the core algorithms that give the B+ Tree its power. We will begin with the fundamental search operation, tracing the path from the root to a leaf. Then, we will explore the insertion process, focusing on the overflow condition that triggers a node split. By examining the distinct rules for splitting leaf nodes versus internal nodes, and the special case of splitting the root, we will see precisely how BuzzDB's implementation maintains the tree's elegant balance, one insertion at a time.

Source excerpts:

#### `BPlusTree::getValue` in `33-buzzdb.cpp:602-619` <a id="ch9-bplustree-getvalue-602-619"></a>

Implements the search algorithm, demonstrating the top-down traversal from the root through internal nodes to find the correct leaf node.

```cpp {606-609,613-615}
602	     int getValue(const Key& key) const {
603	        auto node = root;
604	        while (node != nullptr) {
605	            if (node->isLeaf) {
606	                auto it = std::lower_bound(node->keys.begin(), node->keys.end(), key);
607	                if (it != node->keys.end() && *it == key) { // Key found in leaf
608	                    auto index = std::distance(node->keys.begin(), it);
609	                    return node->values[index];
610	                }
611	                break; // Key not found
612	            } else {
613	                auto it = std::upper_bound(node->keys.begin(), node->keys.end(), key);
614	                node = (it == node->keys.begin()) ? node->children[0] :
615	                    node->children[std::distance(node->keys.begin(), it)];
616	            }
617	        }
618	        return -1; // Indicate key not found
619	    }
```

#### `BPlusTree::insertOrUpdate` in `33-buzzdb.cpp:684-721` <a id="ch9-bplustree-insertorupdate-684-721"></a>

The main insertion logic. It finds the correct leaf node for the new key and then calls splitNode if the leaf is full, showing how the tree grows.

```cpp {691-693,713-714,717-719}
684	    void insertOrUpdate(const Key& key, const Value& value) {
685	        auto node = root;
686	        std::vector<std::shared_ptr<Node>> path; // Track the path for backtracking
687	
688	        // Traverse to find the correct leaf node for the key
689	        while (!node->isLeaf) {
690	            path.push_back(node);
691	            auto it = std::upper_bound(node->keys.begin(), node->keys.end(), key);
692	            size_t index = it - node->keys.begin();
693	            node = node->children[index];
694	        }
695	
696	        // Attempt to find the key in the leaf node
697	        auto it = std::lower_bound(node->keys.begin(), node->keys.end(), key);
698	        if (it != node->keys.end() && *it == key) {
699	            // Key found, update its value
700	            size_t pos = std::distance(node->keys.begin(), it);
701	            node->values[pos] += value;
702	            std::cout << "Updating key " << key << " in node with first key " << node->keys.front() << std::endl;
703	        } else {
704	            // Key not found, insert new key-value pair
705	            size_t pos = it - node->keys.begin();
706	            std::cout << "Inserting key " << key << " into node with first key ";
707	            if (node->keys.empty()) {
708	                std::cout << "N/A (empty node)";
709	            } else {
710	                std::cout << node->keys.front();
711	            }
712	            std::cout << std::endl;
713	            node->keys.insert(node->keys.begin() + pos, key);
714	            node->values.insert(node->values.begin() + pos, value);
715	
716	            // Check for node overflow and split if necessary
717	            if (node->keys.size() > maxKeys) {
718	                splitNode(path, node);
719	            }
720	        }
721	    }
```

#### `BPlusTree::splitNode` in `33-buzzdb.cpp:744-794` <a id="ch9-bplustree-splitnode-744-794"></a>

The core mechanism for maintaining balance. This function handles splitting both leaf and internal nodes, creating a new root if necessary, and demonstrates the 'copy-up' and 'push-up' logic.

```cpp {755-756,775-778,789-790}
744	    void splitNode(std::vector<std::shared_ptr<Node>> path, std::shared_ptr<Node> node) {
745	        auto newNode = std::make_shared<Node>(node->isLeaf);
746	        size_t mid = node->keys.size() / 2;
747	        Key midKey = node->keys[mid];
748	
749	        if (node->isLeaf) {
750	            // Move second half of keys and values to the new node
751	            std::move(node->keys.begin() + mid, node->keys.end(), std::back_inserter(newNode->keys));
752	            std::move(node->values.begin() + mid, node->values.end(), std::back_inserter(newNode->values));
753	
754	            // Update next pointers to maintain the linked list of leaf nodes
755	            newNode->next = node->next;
756	            node->next = newNode;
757	
758	            // Trim original node's keys and values to reflect the split
759	            node->keys.resize(mid);
760	            node->values.resize(mid);
    ...
772	        if (path.empty()) {
773	            // Create a new root if necessary
774	            auto newRoot = std::make_shared<Node>(false);
775	            newRoot->keys.push_back(midKey);
776	            newRoot->children.push_back(node);
777	            newRoot->children.push_back(newNode);
778	            root = newRoot;
779	        } else {
780	            auto parent = path.back();
781	            path.pop_back(); // Remove the last element as we're going to handle it
782	
783	            // Position to insert the new child in the parent node
784	            size_t pos = std::distance(parent->keys.begin(), std::lower_bound(parent->keys.begin(), parent->keys.end(), midKey));
785	            parent->keys.insert(parent->keys.begin() + pos, midKey);
786	            parent->children.insert(parent->children.begin() + pos + 1, newNode);
787	
788	            // Check if the parent node needs to be split
789	            if (parent->keys.size() > maxKeys) {
790	                splitNode(path, parent);
791	            }
792	        }
793	
794	    }
```

### Searching the Tree

Before we can insert a new key-value pair, we must first find where it belongs. The search algorithm is the backbone of all B+ Tree operations. It is a guided descent from the wide, general signposts of the root down to the specific, detailed data in a single leaf node. The goal is to efficiently navigate the tree's hierarchy to locate either an existing key or the correct leaf for a new one.

BuzzDB's [`BPlusTree::getValue` (lines 603-604)](#ch9-bplustree-getvalue-602-619) method provides a clear implementation of this top-down traversal. The search always begins at the root.

At each level, the algorithm must make a decision: which of the current node's children should it visit next? The answer depends on whether the current node is an internal node or a leaf node.

If the node is an internal node, its keys act as signposts. In v033's point lookup, a separator `k` sends keys strictly less than `k` to the left and keys greater than or equal to `k` to the right. So we want the first signpost *greater* than the search key and the child just before that signpost. If we've walked past every signpost, take the rightmost child.

BuzzDB accomplishes this with `std::upper_bound`. This standard library function is highly efficient for sorted ranges. Given a search key, it finds the first element in the node's key list that is strictly greater than the search key (see [`getValue`, lines 613-615](#ch9-bplustree-getvalue-602-619)).

Let's trace this logic. Imagine we are at an internal node with keys `[50, 100]` and we are searching for the key `75`.
1.  `std::upper_bound` searches `[50, 100]` for `75`.
2.  It finds `100`, as it's the first key strictly greater than `75`.
3.  The iterator `it` now points to `100`.
4.  `std::distance` calculates the index of `100`, which is `1`.
5.  The code selects `node->children[1]`, which is the pointer located between `50` and `100`, guiding the search down the correct path for keys between 50 and 100.

What if we were searching for key `25`? `upper_bound` would return an iterator to `50`, the first element. The code checks for this special case (`it == node->keys.begin()`) and correctly chooses `node->children[0]`, the leftmost child pointer.

And `50` itself? The first separator greater than `50` is `100`, so we take child 1, just as we did for `75`. It's worth trying a search for the signpost itself whenever you write one of these routines.

This process repeats, descending level by level, until the search arrives at a leaf node. Once at a leaf, the strategy changes. Leaf nodes contain the actual keys and their corresponding values. Here, we are no longer looking for a path to follow but for the key itself (see [`getValue`, lines 605-611](#ch9-bplustree-getvalue-602-619)).

In the leaf, BuzzDB uses `std::lower_bound`. This function finds the first element that is *not less than* the search key. This means it will find the key if it exists, or the position where the key *should* be inserted if it doesn't. The code then checks if the found element is indeed an exact match. If it is, the corresponding value is retrieved from the `values` vector and returned. If there's no match, the loop terminates, and the function returns `-1` to signal that the key was not found.

This two-phase search—using `upper_bound` to navigate internal nodes and `lower_bound` to locate the key in a leaf—is a simple, elegant, and efficient way to pinpoint data within the vast, shallow structure of a B+ Tree.

### Insertion and Node Overflow

Adding new data to a B+ Tree begins, just like a search, with a traversal from the root to the appropriate leaf node. The `insertOrUpdate` method in BuzzDB first navigates the tree to find the single leaf where the new key belongs. During this traversal, it records the sequence of nodes it visits. This record, stored in a `std::vector` named [`path` (lines 685-693)](#ch9-bplustree-insertorupdate-684-721), is crucial. It acts as a trail of breadcrumbs, allowing the algorithm to backtrack and modify parent nodes if a split occurs lower down in the tree.

The traversal logic here is identical to the one used in `getValue`. Once the correct leaf `node` is identified, the algorithm must determine whether the key already exists. If it does, BuzzDB performs an update. In this specific implementation, it adds the new [`value` (lines 697-701)](#ch9-bplustree-insertorupdate-684-721) to the existing one, a behavior useful for operations like counting or aggregation.

If the key is not found, it must be inserted. The iterator `it` returned by `lower_bound` conveniently points to the exact position in the sorted `keys` vector where the new key should be placed to maintain order. The new key and its associated value are inserted into the leaf's `keys` and [`values` (lines 703-714)](#ch9-bplustree-insertorupdate-684-721) vectors.

This is the moment of truth for the B+ Tree's balance. After the insertion, the algorithm immediately checks if the node has exceeded its capacity. Each node in the tree has a maximum number of keys it can hold, a parameter we call the *order* of the tree. In BuzzDB, this is represented by the [`maxKeys` (lines 717-718)](#ch9-bplustree-insertorupdate-684-721) member variable.

If the number of keys in the leaf now exceeds `maxKeys`, the node is in a state of *overflow*. It can no longer hold all its data. This is not an error; it is the fundamental trigger for the tree's self-balancing mechanism. The `splitNode` function is called, passing in the overflowed node and the `path` vector that leads back to the root. This function contains the core logic for splitting the node, propagating changes upward, and ensuring the tree remains perfectly balanced.

### Leaf Splits and the 'Copy-Up' Rule

When a leaf node overflows, the `splitNode` function is tasked with resolving the situation. The strategy is straightforward: the overfull node is split into two separate nodes, and the data is distributed between them. This process, however, requires a careful update to the parent node to ensure the new node is correctly integrated into the tree's structure.

Let's examine the logic within [`splitNode` (lines 749-760)](#ch9-bplustree-splitnode-744-794) when it operates on a leaf.

First, a new leaf node (`newNode`) is created. The algorithm calculates a `mid` point, which determines how the keys are divided. All keys and values from the midpoint to the end of the original node are moved into the `newNode`. The original node is then truncated to contain only the first half of the keys.

A critical step for leaf nodes is updating the sibling pointers (`node->next`). These pointers form a linked list at the leaf level, which is essential for efficient range scans. The new node is spliced into this list immediately after the original node.

The most important part of the leaf split is how the parent is notified of the new node. The key that was at the `mid` position—which is now the *first* key in the `newNode`—is sent up to the parent. This key will be inserted into the parent's key list to serve as a new signpost. This is known as the **copy-up** rule. The key is "copied" because it now exists in two places: it remains in the new leaf node as the first data entry, and a copy is placed in the parent node to direct searches.

Let's visualize this with an example. Consider a B+ Tree with `maxKeys = 3`. We have a leaf node that is already full:

```
Leaf Node: [10, 20, 30]
```

Now, we insert the key `25`. The leaf temporarily overflows:

```
Temporary State: [10, 20, 25, 30]  (size = 4, which is > maxKeys)
```

This triggers a call to `splitNode`.
1.  A `newNode` is created.
2.  The midpoint `mid` is `4 / 2 = 2`. The key at this index is `25`. This is the key that will be copied up.
3.  The second half of the keys (`[25, 30]`) are moved to `newNode`.
4.  The original node is trimmed to the first half (`[10, 20]`).
5.  The key `25` is inserted into the parent node.

The resulting state is two balanced leaf nodes, correctly indexed by the parent.

**Before Split:**

```
      ... [Parent Node] ...
               |
      +-----------------+
      |  10 | 20 | 30   |
      +-----------------+
```

**After Splitting and Copying Up `25`:**

```
      ... [Parent Node, now with 25] ...
             /         \
+--------------+      +--------------+
|  10 | 20    |----->|  25 | 30    |
+--------------+      +--------------+
 (Original Node)        (New Node)
```

The key `25` now serves as the separator in the parent. Any search for a key less than `25` will be directed to the left child, while a search for a key greater than or equal to `25` will be directed to the right child. The copy-up rule is essential for leaves because every key must reside at the leaf level to be found. By copying the separator key instead of moving it, we ensure it remains part of the dataset while also fulfilling its role as a navigational guide in the parent.

### Internal Node Splits and the 'Push-Up' Rule

The splitting process can cascade. When a leaf node splits, it sends a key up to its parent. This insertion might cause the parent—an internal node—to overflow as well. Splitting an internal node is conceptually similar to splitting a leaf, but it follows a slightly different and crucial rule.

An internal node contains not only keys but also child pointers. When it splits, both its keys and its pointers must be distributed between the original node and a new sibling. Let's look at the `else` block in BuzzDB's `splitNode` function, which handles this case.

```cpp
// BPlusTree::splitNode, internal node logic
} else {
    // For internal nodes, distribute keys and children to the new node
    Key midKey = node->keys[mid]; // The key to be pushed up
    std::move(node->keys.begin() + mid + 1, node->keys.end(), std::back_inserter(newNode->keys));
    std::move(node->children.begin() + mid + 1, node->children.end(), std::back_inserter(newNode->children));

    // Trim original node's keys and children
    node->keys.resize(mid);
    node->children.resize(mid + 1);
}
```

As before, a `newNode` is created and a `mid` point is calculated. However, the distribution of keys is different. The key at the `mid` index, `midKey`, is special. It is not moved to the `newNode`. Instead, all keys *after* `midKey` are moved to the `newNode`. Similarly, all child pointers *after* the one corresponding to `midKey` are also moved. The original node is then trimmed.

The `midKey` itself is then inserted into the parent node (or grandparent, in the case of a cascading split). This is known as the **push-up** rule. Unlike the copy-up rule for leaves, the middle key is *removed* from the lower level and "pushed" exclusively into the parent. It no longer exists in the child nodes; its sole purpose is now to act as a separator one level higher in the tree.

This distinction is logical. Keys in internal nodes are purely for navigation. The actual data resides only in the leaves. Therefore, there is no need to keep a copy of `midKey` at the child level. Promoting it entirely to the parent is sufficient to route searches correctly.

Let's illustrate with another example, again with `maxKeys = 3`. An internal node has become overfull after a split below it caused the key `50` to be sent up.

```
Temporary State: [20, 40, 50, 60]  (size = 4, > maxKeys)
Children:       /   |   |   |   \
              C0  C1  C2  C3  C4
```

This triggers a split of the internal node.
1.  A `newNode` is created.
2.  The midpoint `mid` is `4 / 2 = 2`. The key at this index is `50`. This is the key that will be pushed up.
3.  The key `50` is set aside. Keys *after* it (`[60]`) are moved to `newNode`.
4.  Child pointers *after* the one corresponding to `50` (`C3`, `C4`) are moved to `newNode`.
5.  The original node is trimmed to contain keys before `50` (`[20, 40]`) and their corresponding children (`C0`, `C1`, `C2`).
6.  The key `50` is inserted into the parent node.

**Before Split:**

```
      ... [Parent Node] ...
               |
+---------------------------------+
|  20  |  40  |  50  |  60         |
+---------------------------------+
  |      |      |      |      |
 C0     C1     C2     C3     C4
```

**After Splitting and Pushing Up `50`:**

```
      ... [Parent Node, now with 50] ...
             /           \
+----------------+      +-----------+
|  20  |  40    |      |    60     |
+----------------+      +-----------+
  |      |      |        |      |
 C0     C1     C2       C3     C4
(Original Node)         (New Node)
```

The key `50` now resides exclusively in the parent, cleanly separating the key ranges. All keys less than `50` are in the left subtree, and all keys greater than `50` are in the right. The push-up rule for internal nodes, combined with the copy-up rule for leaves, forms the complete mechanism for propagating splits and maintaining the tree's structural integrity.

### How the Tree Grows Taller

We have seen how splits propagate upwards from leaves to internal nodes. But what happens when a split continues all the way to the top? What if the root node itself becomes overfull and needs to split? This is a special and fundamental case: it is the only way a B+ Tree increases in height.

The `splitNode` function in BuzzDB anticipates this scenario by checking the [`path` (lines 772-779)](#ch9-bplustree-splitnode-744-794) vector, which contains the trail of nodes from the root to the node being split. If the root itself is split, this path will be empty.

When `path.empty()` is true, the algorithm knows it must create a new level at the top of the tree. The process is as follows:
1.  A `newRoot` node is created. It is, by definition, an internal node.
2.  The `midKey` that was either copied up (from a leaf root) or pushed up (from an internal root) is placed as the first and only key in this `newRoot`.
3.  The two nodes that resulted from the split—the original root (`node`) and its new sibling (`newNode`)—become the two children of the `newRoot`.
4.  The tree's main `root` pointer is updated to point to this `newRoot`.

This single operation adds a new layer to the hierarchy, increasing the height of the tree by one. Crucially, because the old root was split into two children of the new root, all leaves in the tree are now one level deeper than they were before. The invariant that all leaves exist at the same depth is perfectly maintained. The tree has grown taller symmetrically, without compromising its balance.

This mechanism ensures that the tree grows in a controlled, logarithmic fashion. The tree will become very wide before it is forced to become taller, which is the key to its efficiency. For a tree with a high order (e.g., hundreds of keys per node), a massive number of insertions can be accommodated with only a few levels, keeping search paths incredibly short.

### Worked Example: Building a Tree from Scratch

To see how these rules—search, insertion, copy-up, push-up, and root splitting—work together, let's trace the construction of a B+ Tree from an empty state. We will use a tree with a small order where the maximum number of keys per node is 3 (`maxKeys = 3`). We will insert the integers 1 through 10.

**Initial State:** The tree is empty. The `root` is a single, empty leaf node.

**1. Insert 1, 2, 3**
-   The keys are inserted into the root leaf. The node is now full.
-   **Tree State:**
    ```
    Root (Leaf): [1, 2, 3]
    ```

**2. Insert 4**
-   The key `4` is to be inserted into the root leaf, causing it to overflow: `[1, 2, 3, 4]`.
-   A split is triggered. Since it's a leaf, we use the **copy-up** rule.
-   `mid` index is `4 / 2 = 2`. The key at this index is `3`.
-   The leaf splits into `[1, 2]` and `[3, 4]`.
-   The key `3` is copied up. Since the root is splitting, a new root must be created.
-   **Tree State:**
    ```
          Root (Internal): [3]
                         /   \
         Leaf: [1, 2] ----> Leaf: [3, 4]
    ```
    The tree is now height 2.

**3. Insert 5**
-   Search for `5`: `5 >= 3`, so we traverse to the right leaf.
-   Insert `5` into the leaf `[3, 4]`. The leaf is now full.
-   **Tree State:**
    ```
          Root (Internal): [3]
                         /   \
         Leaf: [1, 2] ----> Leaf: [3, 4, 5]
    ```

**4. Insert 6**
-   Search for `6`: `6 >= 3`, traverse right.
-   Insert `6` into leaf `[3, 4, 5]`, causing overflow: `[3, 4, 5, 6]`.
-   Split the leaf. `mid` key is `5`. **Copy-up** `5`.
-   The leaf splits into `[3, 4]` and `[5, 6]`.
-   The key `5` is inserted into the parent (the root).
-   **Tree State:**
    ```
          Root (Internal): [3, 5]
                         /   |   \
         Leaf: [1, 2] --/-> [3, 4] -> [5, 6]
    ```

**5. Insert 7**
-   Search for `7`: `7 >= 5`, traverse to the rightmost child.
-   Insert `7` into leaf `[5, 6]`. The leaf is now full.
-   **Tree State:**
    ```
          Root (Internal): [3, 5]
                         /   |   \
         Leaf: [1, 2] --/-> [3, 4] -> [5, 6, 7]
    ```

**6. Insert 8**
-   Search for `8`: `8 >= 5`, traverse rightmost.
-   Insert `8` into leaf `[5, 6, 7]`, causing overflow: `[5, 6, 7, 8]`.
-   Split the leaf. `mid` key is `7`. **Copy-up** `7`.
-   The leaf splits into `[5, 6]` and `[7, 8]`.
-   The key `7` is inserted into the parent (the root). The root is now full.
-   **Tree State:**
    ```
          Root (Internal): [3, 5, 7]
                       /   |    |   \
         Leaf: [1, 2]-/->[3, 4]->[5, 6]->[7, 8]
    ```

**7. Insert 9**
-   Search for `9`: `9 >= 7`, traverse rightmost.
-   Insert `9` into leaf `[7, 8]`. The leaf is now full.
-   **Tree State:**
    ```
          Root (Internal): [3, 5, 7]
                       /   |    |   \
         Leaf: [1, 2]-/->[3, 4]->[5, 6]->[7, 8, 9]
    ```

**8. Insert 10**
-   Search for `10`: `10 >= 7`, traverse rightmost.
-   Insert `10` into leaf `[7, 8, 9]`, causing overflow: `[7, 8, 9, 10]`.
-   **Step 8a: Leaf Split**
    -   Split the leaf. `mid` key is `9`. **Copy-up** `9`.
    -   The leaf splits into `[7, 8]` and `[9, 10]`.
    -   The key `9` is sent up to the parent (the root).
-   **Step 8b: Internal Node (Root) Split**
    -   The root receives key `9`, causing it to overflow: `[3, 5, 7, 9]`.
    -   A split is triggered on the root. Since it's an internal node, we use the **push-up** rule.
    -   `mid` index is `4 / 2 = 2`. The key at this index is `7`.
    -   The key `7` is pushed up to form a new root.
    -   The old root splits into two internal nodes: `[3, 5]` and `[9]`.
    -   The children must be redistributed. The original children were pointers to leaves `[1,2]`, `[3,4]`, `[5,6]`, and the newly split `[7,8]` and `[9,10]`.
    -   The new internal node `[3, 5]` gets the children for keys `< 7`. These are the leaves `[1,2]`, `[3,4]`, and `[5,6]`.
    -   The new internal node `[9]` gets the children for keys `>= 7`. These are the leaves `[7,8]` and `[9,10]`.
-   **Final Tree State:**
    ```
                      Root (Internal): [7]
                                     /   \
                 Internal: [3, 5]           Internal: [9]
                 /      |      \            /     \
    Leaf: [1, 2] -> [3, 4] -> [5, 6] -> [7, 8] -> [9, 10]
    ```
The tree is now height 3, perfectly balanced, with all leaves at the same depth and all nodes satisfying the B+ Tree invariants. This step-by-step growth, driven by a few consistent rules, demonstrates the resilience and elegance of the B+ Tree structure.

> #### Check Your Understanding
>
> 1.  **Rule Distinction:** Explain in your own words why the 'copy-up' rule is necessary for leaf splits, while the 'push-up' rule is sufficient for internal node splits. What would go wrong if you used the push-up rule on a leaf?
> 2.  **Tree Height:** In the worked example with `maxKeys = 3`, the tree grew to height 3 after inserting 10 keys. If `maxKeys` were 100, approximately how many keys would you need to insert before the tree is forced to grow to height 3? (A rough, order-of-magnitude estimate is fine).
> 3.  **Code Modification:** In BuzzDB's `insertOrUpdate`, the `path` vector is built during the initial descent. An alternative design could be to not store the path, but instead give each node a `parent` pointer. What are the potential trade-offs (in terms of performance, memory usage, and code complexity) between these two approaches for handling splits?

## Beyond the Implementation: Deletion and Practical Concerns

So far, our exploration of the B+ Tree has focused on its growth. We've seen how searching finds a key's proper place and how insertion adds new data, gracefully splitting nodes to maintain perfect balance as the tree expands. This covers a significant portion of what an index does, but it's only half the story. Data in a real database is not just added; it is also removed. A robust index must shrink as gracefully as it grows, preserving its performance guarantees along the way.

Furthermore, building an index is not always an incremental process. When a database administrator decides to add an index to a table that already contains millions or billions of rows, inserting each entry one by one is prohibitively slow. Production-grade database systems employ a highly optimized "bulk-loading" procedure to construct the entire index in one efficient pass.

This section bridges the gap between our BuzzDB implementation and the realities of a production environment. We will first explore the logic of deletion, the conceptual counterpart to insertion and splitting. Then, we will clarify the crucial distinction between the B+ Tree and its predecessor, the B-Tree, to understand why modern databases almost universally prefer the former. Finally, we will examine the efficient algorithm for bulk-loading an index, a critical feature for managing large-scale data. While BuzzDB's implementation omits these features for educational clarity, understanding them is essential for a complete picture of how database indexes work in the wild.

See [`Node` (lines 592-600)](#ch9-bplustree-node-592-600).

### Deletion: The Other Side of the Coin

Just as insertion can cause a node to overfill and split, deletion can cause a node to become too empty, or "under-full." The B+ Tree's structural integrity relies on a minimum occupancy guarantee for each node (typically, that a node must be at least half-full). If a deletion causes a node to drop below this threshold, the tree must be rebalanced to maintain its logarithmic search properties.

The process begins, much like an insertion, with a search for the key to be deleted. We traverse the tree from the root down to the appropriate leaf node where the key and its associated value reside. Once found, the key-value pair is removed from the leaf.

At this point, we must check the state of the leaf node.
1.  **If the node is still at least half-full:** The operation is complete. The key was removed, and the tree's invariants are still satisfied. If the deleted key also happened to appear as a separator in an ancestor node, it can remain; it will still correctly route searches to the leaf where the *next* key now resides.
2.  **If the node has dropped below the minimum occupancy:** The tree is now in an invalid state and must be repaired. This is the B+ Tree equivalent of a structural problem that needs fixing, and it triggers the rebalancing logic we will discuss next.

It is important to note that BuzzDB's `BPlusTree` class does not provide a `delete` method. This is a common simplification in educational implementations, as the logic for handling under-full nodes adds significant complexity. However, the core `Node` struct contains all the necessary components—keys, values, children, and sibling pointers—that a full implementation would rely on.

### Maintaining Occupancy: Redistribution and Merging

When a deletion causes a node to become under-full, the database has two primary strategies to restore the B+ Tree's occupancy invariant: redistribution and merging. The system will always attempt the simpler strategy, redistribution, before resorting to the more complex one, merging.

#### Redistribution (Borrowing)

The first place to look for help is next door. An under-full node can "borrow" an entry from an immediate sibling (a node at the same level, adjacent to it under the same parent). This is only possible if the sibling has more than the minimum number of entries to spare.

Let's imagine a leaf node `L1` becomes under-full. The system checks its right sibling, `L2`. If `L2` has extra entries, the following occurs:
1.  The first entry from `L2` is moved to the end of `L1`.
2.  The parent node's separator key that points to `L2` must be updated. The new separator key will be the new first key in `L2`.

This operation is relatively cheap. It involves modifying only three nodes: the under-full node, its generous sibling, and their common parent. The height of the tree does not change, and the fix is localized. If the right sibling is at minimum occupancy, the system can check the left sibling and perform a similar operation, borrowing its largest entry.

#### Merging

If neither of the immediate siblings has an entry to spare, the under-full node must be merged with one of them. A merge is the inverse of a split. Two adjacent, half-empty nodes are combined into a single, legal node.

What do we do with the separator in the parent? That depends on what we're merging. In an internal node, we need a key to separate the last child of the left node from the first child of the right. Down comes the parent's separator. At the leaf level, though, we already have all the data entries.

For example, consider two adjacent leaves, `L1` (at minimum occupancy) and `L2` (under-full), with a common parent `P`.
1.  All entries from `L2` are moved into `L1`.
2.  Link `L1` to the next leaf after `L2`, repairing the backward link as well if there is one.
3.  Remove the separator and the pointer to `L2` from `P`. We can now reclaim `L2`.

The following diagram illustrates a leaf node merge. Suppose our B+ Tree has an order that requires each leaf to hold at least two entries. After deleting `24` from the middle leaf `{24, 28}`, it becomes under-full with only one entry (`{28}`). Its left sibling is at the minimum occupancy (`{19, 22}`). Since the sibling cannot spare an entry, a merge is required.

**Before Merge:**
```
                   [ 24 | 35 ]
                  /     |     \
                 /      |      \
          [19, 22] -> [28] -> [35, 40]
```

The middle leaf has just one entry to contribute: `28`. The `24` upstairs was a signpost. If we copied it into the leaf, we'd have performed a rather remarkable deletion, one that puts the key right back into the database.

**After Merge:**
```
                   [ 35 ]
                  /      \
          [19, 22, 28] -> [35, 40]
```

The most significant consequence of a merge is that a key is removed from the parent node. This can cause the parent to become under-full, in which case the rebalancing process—redistribution or merging—is recursively applied up the tree. In the worst-case scenario, a merge can propagate all the way to the root. If the root's last two children are merged, the root itself is deleted, and the newly merged node becomes the new root, causing the height of the entire tree to decrease by one. This is the mechanism by which a B+ Tree shrinks and remains perfectly balanced.

### B-Trees vs. B+ Trees: A Common Point of Confusion

The B+ Tree is so dominant in modern database systems that its predecessor, the B-Tree, is often a point of confusion. The two structures are related, but a key design difference makes the B+ Tree far more suitable for database workloads. The distinction lies in where the data records (or pointers to them) are stored.

In a **B-Tree**, data pointers are stored in *all* nodes, both internal and leaf. Each key in an internal node is paired with a pointer to the actual data record, just as it is in a leaf node.

In a **B+ Tree**, data pointers are stored *exclusively* in the leaf nodes. The internal nodes contain only separator keys used for routing searches. Their sole purpose is to guide a search to the correct leaf.

This might seem like a minor architectural detail, but it has profound performance implications. Let's look at BuzzDB's [`Node` (lines 592-597)](#ch9-bplustree-node-592-600) struct to see the B+ Tree design in action.

Notice the comments: `values` are only used in leaf nodes, and `children` are only used in internal nodes. This directly implements the B+ Tree philosophy. An internal node is packed only with keys and pointers to child nodes, nothing more. Because data values are not stored in internal nodes, the keys are smaller, and more of them can fit into a single node (or disk page). This increases the fanout (the number of children per node) of the tree, making it "shorter and wider." A wider tree means that a search needs to traverse fewer levels to reach the leaves, reducing the number of disk I/Os required for a lookup.

The second, and arguably more important, advantage is evident in the `next` pointer. This pointer links every leaf node to its right sibling, forming a sorted linked list of all the data at the bottom level of the tree. This structure is often called the **sequence set**.

Why is this so critical? Database queries rarely ask for a single record. More often, they request a *range* of records, such as "find all employees hired between May and July" or "list all products with a price between $50 and $100." With a B+ Tree, a range scan is incredibly efficient:
1.  Perform a search to find the leaf node containing the start of the range.
2.  Scan sequentially through that leaf node's entries.
3.  When the end of the leaf is reached, simply follow the `next` pointer to the adjacent leaf and continue scanning.

This process continues until the end of the range is found. The entire scan happens at one level of the tree, traversing a simple linked list. In a B-Tree, which lacks a sequence set, a range scan is a clumsy and expensive operation. To get from one record to the next in sorted order, the query would have to repeatedly traverse up and down the tree's internal nodes, incurring far more random I/O.

The following table summarizes the key differences:

| Feature | B-Tree | B+ Tree |
| :--- | :--- | :--- |
| **Data Location** | Keys and data pointers in all nodes. | Data pointers exclusively in leaf nodes. |
| **Internal Nodes** | Store keys and data pointers. | Store only separator keys for routing. |
| **Fanout** | Lower (nodes are larger due to data). | Higher (nodes are smaller, more keys fit). |
| **Range Scan** | Inefficient. Requires traversing up and down the tree. | Highly efficient. A simple linked-list traversal at the leaf level. |
| **BuzzDB Evidence** | N/A | `values` only in leaves; `next` pointer creates sequence set. |

For the vast majority of database workloads, where range queries are common and I/O efficiency is paramount, the B+ Tree's design is the clear winner.

### Building an Index Efficiently: Bulk-Loading

We have focused on building a B+ Tree one insertion at a time. This is perfect for handling the `INSERT` statements that trickle into a database during normal operation. But what happens when you need to index a table that already contains a billion rows? Executing a billion individual `insert` operations would be disastrously slow. Each insertion requires a root-to-leaf traversal, and the constant node splitting leads to pages that are, on average, only about 69% full. The process would generate a huge amount of random disk I/O and result in a bloated, inefficiently-spaced index.

To solve this, database systems use a specialized algorithm called **bulk-loading**. Instead of building the tree from the top down, bulk-loading builds it from the bottom up.

The algorithm proceeds in two main phases:

1.  **Data Preparation and Sorting:**
    First, all the key-value pairs that need to be indexed are extracted from the table. This large collection of entries is then sorted based on the index key. This is typically done using an efficient external sorting algorithm that can handle datasets larger than main memory.

2.  **Bottom-Up Tree Construction:**
    Once the data is sorted, building the tree is straightforward and requires no top-down traversals or splits.
    -   **Create the Leaf Level:** The sorted entries are scanned in order. They are packed sequentially into leaf nodes, filling each node to its maximum capacity (e.g., 100% full). As each leaf node is filled, it is written to disk, and its `next` pointer is set to point to the next leaf node that will be created. This pass creates the entire sequence set in one go.
    -   **Build the Internal Levels:** After the leaf level is complete, we need to build the parent level above it. To do this, we take the first key from each leaf page (except the very first one) and use these keys as the separator keys for the parent level. These separator keys are themselves packed into internal nodes, again filling them to capacity. This process is repeated, building the tree level by level, until all separator keys can be contained within a single root node.

After the sort, the bulk loader writes whole pages in order. It needn't descend from the root for each entry, and it can choose how full to make the leaves. Packing them tightly saves space for a read-only file. If we expect a steady stream of inserts, a little empty space now can save us a good many splits later.

Either way, the loader has made one lasting decision for us: which keys will be neighbors. For a payroll file ordered by employee ID, we know exactly what that means.

> #### Check Your Understanding
>
> **System Design Question:** You are tasked with adding deletion support to BuzzDB's `BPlusTree`. You cannot change the public interface of the `BPlusTree` class, but you can modify its private members and the `Node` struct.
>
> 1.  What, if any, new member variables would you need to add to the `BPlusTree::Node` struct to support deletion, redistribution, and merging? Explain your reasoning.
> 2.  Outline the high-level logic for a private helper method, say `rebalance(Node* node)`, that would be called after a key is removed from a leaf. Describe the steps it would take to check for underflow and decide whether to perform a redistribution or a merge. You should consider how it would find siblings and interact with the parent node.

## Key Terms

### Finding the first match

**Fanout.** The number of children of an internal node. A node with five separator keys and one pointer per interval has six children.

**Separator.** A boundary between child key ranges. The choice of which child owns equality has to agree with the split and lookup rules.

**Leaf chain.** The ordered links between leaves. [`rangeQuery`](#ch9-bplustree-rangequery-621-647) uses them to continue a scan without descending from the root for every key.

### Keeping the tree balanced

**Leaf split.** Dividing a full leaf's entries between two leaves and advertising a new boundary to the parent. The data entries remain at the leaf level.

**Split propagation.** A new child reference can overflow the parent in turn. A root split adds a level to every search path.

**Redistribution.** Restoring occupancy by moving entries between siblings and correcting the parent boundary, without removing a child.

**Bulk loading.** Building from sorted input, filling leaves and then constructing the levels above them. Leaving space in the leaves trades a larger tree today for room to grow.

## Exercises

### When the lower bound equals a separator

A root contains separator 30. Its leaves, in order, are `[10, 20]` and `[30, 40, 50]`. Each key's value is the key itself. Use the exact comparison and stopping tests in [`rangeQuery`](#ch9-bplustree-rangequery-621-647).

1. For the inclusive range 30 through 40, which leaf is visited first? Which keys are returned, and which key stops the scan?
2. If the first leaf's next link is broken, which result changes? Explain why testing only lower bounds strictly greater than 30 could miss this defect.

### A split reaches the root

Consider a B+ tree with at most three keys per leaf and three children per internal node. The root points to `[1, 3, 5]`, `[8, 10, 12]`, and `[16, 20]`. Each separator is the smallest key in its right child.

1. Insert 9. Split a four-entry leaf evenly and a four-child internal node into two pairs. Draw every level and the leaf links.
2. Which key appears both at a leaf and in the new root? Explain why the leaf still needs it.

### Leaving space for Friday

A bulk loader receives distinct keys 1 through 24 in order. Leaves hold four entries. Compare filling each leaf with four entries against stopping at three. Internal nodes hold at most four children.

1. How many leaves and how many internal nodes does each layout need if internal levels use the fewest nodes possible?
2. Insert 5.5 and then 5.75 into each tree. On overflow, leave the smallest two keys in the old leaf and move the other three to a new leaf. Which insertion triggers a split in each layout?

## Recommended Papers

### Keeping every search path short

[Organization and Maintenance of Large Ordered Indexes](https://doi.org/10.1007/BF00288683)

Rudolf Bayer and Edward M. McCreight. *Acta Informatica*, 1972.

Compare the placement of data in the original B-tree with the chapter's leaf-oriented design. Where can a successful point search stop?

### Searching during a split

[Efficient Locking for Concurrent Operations on B-Trees](https://doi.org/10.1145/319628.319663)

Philip L. Lehman and S. Bing Yao. *ACM Transactions on Database Systems*, 1981.

If a parent still directs a search to the old node, what information lets a reader discover that the desired key moved right?
