# Chapter 9: B+ Trees

The successor of an employee number is easy to compute. The next employee number actually in the file may be quite another matter.

A B+ tree keeps the entries in order. We shall use the tree in BuzzDB to find the first entry in an interval, obtain the rest without repeating the search, and follow an insertion that splits a node. Two further questions are how to repair a tree after a deletion and how to build one when the keys are already in order.

> #### What changed in BuzzDB?
>
> The [hash index in v033](#ch9-hashindex-rangequery-566-576) still examines every slot in a range search, as it did in [v031](../chapter08/chapter.md#ch8-hashindex-rangequery-563-574). With the new B+ tree we can descend to a leaf and follow [links between leaves](#ch9-bplustree-rangequery-621-647) until we find a key past the upper limit or run out of leaves.

## Interval Searches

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

### The Cost of Unordered Keys

The core purpose of a hash function is to create a "random but deterministic" mapping. It takes a key as input and produces a bucket index as output. A good hash function ensures that different keys are spread out across the available buckets to minimize collisions. Suppose a simple hash function `hash(key) = key % 10` for a table with 10 buckets.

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

With this as the sole indexing tool, every query that wasn't a direct key lookup had to contend with the limitations of hashing. Consider the implementation of its [`rangeQuery` (lines 566-575)](#ch9-hashindex-rangequery-566-576) method to see the consequences.

The logic is starkly revealing. The method begins by initializing an empty vector to hold the results. Then, it immediately enters a `for` loop that iterates from `i = 0` all the way to `capacity`. The `capacity` variable represents the total number of slots in the hash table's underlying array, not just the number of items currently stored. This is a full table scan.

Inside the loop, for every single slot in the table, it performs a check:
1. `hashTable[i].exists`: Is there even an entry in this slot?
2. `hashTable[i].key >= lowerBound`: If so, is its key within our desired range?
3. `hashTable[i].key <= upperBound`: And does it satisfy the upper bound?

If and only if an entry exists and its key falls within the range `[lowerBound, upperBound]` is its value added to the results. The cost of this operation is directly proportional to the size of the hash table. If the table has a capacity of one million slots, this loop will run one million times, even if we are only looking for five records, or if the database contains only a few thousand records in total. This is a linear scan, an O(N) operation where N is the capacity of the index, which is the worst-case scenario for a database index.

### Comparing Range Searches

The inefficiency of the hash index for range queries is not just a theoretical problem. It's a performance bottleneck so severe that it prompted a fundamental evolution in BuzzDB's design. The system introduced a new type of index, an `OrderedIndex`, specifically to solve this problem. The [`main` (lines 978-982)](#ch9-main-978-982) driver function in BuzzDB now includes a direct, head-to-head comparison to demonstrate the difference.

Both procedures answer the same range query. Count the slots examined by the hash procedure and the entries visited by the ordered one. An elapsed time for a single short interval is less informative unless we also know the capacity of the hash table, the number of matches and the cost of printing them.

This raises the question: how does the `OrderedIndex` achieve this? It must be storing the data in a way that preserves the natural key order, allowing it to efficiently seek to the start of a range and scan only the relevant entries. This is the promise of the B+ Tree, the data structure we will spend this chapter building.

To fully appreciate the trade-offs, let's compare the theoretical performance characteristics of these two index types.

| Operation | Hash Index (Average Case) | Ordered Index (B+ Tree) | Rationale |
| :--- | :--- | :--- | :--- |
| **Point Query** (Find key `k`) | O(1) | O(log N) | Hashing computes a location directly. An ordered index must traverse a tree-like structure. |
| **Range Query** (Find keys `[k1, k2]`) | O(N) | O(log N + K) | The hash index must scan its entire capacity (N). The ordered index seeks to the start of the range (log N) and then scans only the K matching items. |
| **Insertion** (Insert key `k`) | O(1) | O(log N) | Hashing is a simple computation and array write. An ordered index must find the correct location and potentially restructure itself to maintain order. |

Consider the notation in this table:
- **N**: The total number of items stored in the index.
- **K**: The number of items that fall within the requested range.

The table reveals a fascinating set of trade-offs. For point queries and insertions, the hash index remains the theoretical champion with its O(1) average-case performance. The ordered index's O(log N) cost, while exceptionally fast, is technically slower. For a billion-item index, a point query might take around 30 steps in an ordered index (since log₂(10⁹) ≈ 30), whereas a hash index would ideally take just one.

A scan of a hash table pays for the capacity of the array. An ordered search first locates the lower bound and then visits the qualifying entries. With `N` entries and `K` matches, a balanced search tree permits `O(log N + K)` work in this model. If nearly all entries qualify, both procedures may do work proportional to the file size.

This is the core challenge of database index design. No single data structure is perfect for all workloads. The `HashIndex` is optimized for one crucial access pattern at the expense of another. The introduction of the `OrderedIndex` in BuzzDB is a direct acknowledgment of this reality. The goal is not to replace the hash index, but to provide a new tool designed specifically for the workloads where the hash index fails.

Our task in this chapter is to unravel the mystery of the `OrderedIndex`. How can we build a data structure that keeps its elements sorted, allowing for lightning-fast range scans, yet can also accommodate new insertions and deletions efficiently without requiring a costly resort of the entire dataset each time? The answer lies in a balanced tree structure that is optimized for disk-based storage: the B+ Tree.

---

#### Check Your Understanding

1. **The Cost of Capacity:** In the `HashIndex::rangeQuery` implementation, the loop iterates up to `capacity`. Why is this different from iterating up to the number of elements actually stored in the index? What is the performance implication of this design, especially for a hash table that is mostly empty?

2. **Choosing the Right Index:** Imagine you are designing the database for a social media platform. For each of the following queries, would you recommend a hash index or an ordered index on the relevant column? Justify your choice.
    a.  Looking up a user's profile by their unique, non-sequential `username`.
    b.  Generating a feed of all posts created between 9:00 AM and 10:00 AM today.
    c.  Finding all users whose last name is "Smith".

3. **The Price of Order:** The comparison table shows that an ordered index has an O(log N) cost for insertions, compared to the hash index's O(1). Briefly explain, at a conceptual level, why maintaining sorted order during an insertion is more complex than simply placing an element in a hash bucket.

## B+ Tree Organization

Suppose we put the keys in order on a sequence of pages and keep the first key of each page in a directory. A lookup in the directory tells us which page to read. If the directory itself occupies many pages, we can apply exactly the same construction to the directory.

The resulting tree has a useful asymmetry. The entries at the bottom supply the answers. Entries at higher levels need only distinguish the key intervals of their children. In particular, a copy of a key in the directory is no evidence of a second sale.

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

### Nodes as Pages

The challenge of building a database index is the vast difference in speed between main memory (RAM) and persistent storage (like an SSD). Accessing a location in RAM is measured in nanoseconds, while reading a block of data from an SSD is measured in microseconds—a thousand-fold difference. A traditional hard drive is slower still. An index structure that requires many separate, random disk reads will be unacceptably slow.

A classic binary search tree, if stored on disk, would be a performance disaster. For a table with a billion rows, a balanced binary tree would have a height of about 30 (`log₂(10⁹) ≈ 30`). A single lookup could require 30 separate disk reads, as the database follows pointers from one node to the next. Each read fetches a tiny node containing just one key and two pointers, wasting the opportunity to load more useful information.

The B+ Tree solves this by inverting the design. Instead of small nodes and a deep tree, it uses large nodes and a very shallow tree. Each node is designed to be the size of a disk page, a standard unit of I/O for the operating system (typically 4KB, 8KB, or 16KB). When the database needs to read a node, it issues a single I/O request to fetch the entire page. That page doesn't contain one key and two pointers; it contains hundreds of keys and pointers. This high "fan-out"—the number of children per node—is the B+ Tree's defining characteristic. Because each step down the tree narrows the search space by a factor of hundreds, not by a factor of two, the total height of the tree remains small, even for billions of records.

### Separators and Leaf Entries

A B+ Tree is not made of one uniform type of node. It has a strict hierarchy of two distinct kinds: internal nodes, which act as signposts, and leaf nodes, which hold the actual data. This separation is an optimization that keeps the navigational part of the tree as compact as possible.

In BuzzDB, this distinction is captured elegantly in the [`BPlusTree::Node` (lines 592-599)](#ch9-bplustree-node-592-600) struct. Consider its definition.

The `isLeaf` boolean flag is the critical piece of state that determines the node's role.

**Internal Nodes (`isLeaf == false`)**

An internal node is a sparse directory. Its purpose is to guide a search toward the correct child node. It contains a sorted list of keys and a list of pointers to child nodes.

* `keys`: This vector holds "separator keys." A key at index `i`, `keys[i]`, acts as a signpost. All keys in the subtree pointed to by `children[i]` are less than `keys[i]`, while all keys in the subtree pointed to by `children[i+1]` are greater than or equal to `keys[i]`.
* `children`: This vector holds pointers to the next level of nodes in the tree. An internal node with *k* keys will always have *k+1* children.
* `values`: In an internal node, this vector is unused and empty. The internal nodes are purely for navigation; they don't store the actual record data (or pointers to it). This keeps them lean, allowing more key/pointer pairs to fit into a single disk page, which in turn increases the fan-out and keeps the tree shallow.

**Leaf Nodes (`isLeaf == true`)**

A leaf node is where the search ends and the data is found. All data entries reside exclusively in the leaf nodes.

* `keys`: This vector contains the actual index keys, sorted in ascending order.
* `values`: This vector contains the values associated with the keys. In a primary key index, the value might be the entire row of data. In a secondary index, the value is typically a pointer or identifier (like a row ID) that allows the database to locate the full row in the main table heap.
* `children`: In a leaf node, this vector is unused and empty. Leaves are the bottom level of the tree; they have no children.
* `next` points to the succeeding leaf in key order, if there is one. A scan reaching the last entry of a leaf can therefore continue without a new search from the root.

The overall structure forms a balanced, multi-level index. The top-level node is the root. The root points to a level of internal nodes, which may point to another level of internal nodes, and so on, until the final level, which consists entirely of leaf nodes.

Consider a simple B+ Tree of height 3.

```bplus lookup 17
Root: [100, 200]
Internal: [25, 50] [125, 150] [250]
Leaves: [1, 5, 7] -> [25, 30] -> [50, 60] -> [100, 110] -> [125, 130] -> [150, 175] -> [200, 210] -> [250, 300]
Lookup: 60
```

To search for the key `60` in this tree:
1. **Start at the Root:** The root contains the separators `100` and `200`. Since `60 < 100`, we follow the leftmost child pointer.
2. **Descend to the Next Internal Node:** We arrive at the internal node containing keys `[25 | 50]`.
    * `60` is not less than `25`.
    * `60` is not less than `50`.
    * Since `60` is greater than the last key (`50`), we follow the rightmost child pointer (the one after the key `50`).
3. **Arrive at a Leaf Node:** We land on the leaf node that begins with key `50`. We scan the keys within this node and find `60`, retrieving its associated value.

The entire search required just three node accesses—one for the root, one for the intermediate internal node, and one for the final leaf node.

### Links Between Leaves

The true genius of the B+ Tree's design, and the feature that makes it so dominant for database indexing, is not just its shallow height but the linked list that connects its leaves. This linked list is often called the **sequence set**.

Look again at the [`Node` (line 596)](#ch9-bplustree-node-592-600) struct in BuzzDB.

This simple pointer, present in every node but only used in the leaves, is the mechanism for the sequence set. Each leaf node holds a pointer to the next leaf node in key order. This creates a sorted, singly linked list of all the data-bearing nodes at the bottom of the tree.

Suppose we require the sales from 10:00 through 10:05. Given a B+ tree on `sale_time`, we can proceed as follows:

The [`BPlusTree::rangeQuery` (lines 621-646)](#ch9-bplustree-rangequery-621-647) method in BuzzDB provides a perfect illustration of this two-stage process: a vertical search followed by a horizontal scan.

The logic is straightforward and highly optimized for how storage systems work:

1. **Vertical Search:** The first `while` loop performs a standard B+ Tree search, just like our lookup for key `60`. It navigates from the root down to the leaf node that *should* contain the `lowerBound` of our query range. This requires a small number of I/Os, equal to the height of the tree.
2. **Horizontal Scan:** Once the starting leaf is found, the second `while` loop takes over. It iterates through the key-value pairs in the current leaf node, collecting all those that fall within the query's range. When it reaches the end of the node, it doesn't need to go back up the tree. It simply follows the `node = node->next;` pointer to the next leaf in the sequence. This process continues, hopping from one leaf to the next, until it finds a key that is greater than the `upperBound`.

Following a link avoids another descent from the root. It does not imply that the next leaf occupies the next physical block. Two leaves that became neighbors after a split may be quite far apart in the file.

A full table scan can be seen as a special case of a range query where the range covers all possible keys. The experimental `z-btree.cpp` file contains a clean example of traversing the entire sequence set to print all keys in sorted order (see [`main`, lines 308-318](#ch9-main-305-320)).

This code first navigates to the leftmost leaf (the one containing the smallest keys) and then walks the `next` pointers until it has visited every single leaf node. This demonstrates the power and simplicity of the sequence set for any operation that requires processing keys in sorted order.

> #### True or false?
>
> A root with two separators can direct a search to three different children.
>
> **True.** The separators divide the key order into three intervals. A pointer is required for each interval, including the one below both separators.

### Fan-Out and Height

We've established that B+ Trees are "wide" and "shallow," but we can be much more precise. By analyzing the size of the nodes and the data they contain, we can calculate the fan-out and predict the tree's height, proving mathematically why this structure is so effective.

Define a few variables for our analysis:
* `P`: The size of a node in bytes (equivalent to the page size).
* `K_size`: The size of a key in bytes.
* `Ptr_size`: The size of a node pointer in bytes.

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

#### The Capacity of an Internal Node

Calculate the fan-out for a realistic scenario. Assume we are building an index for a table with 100 million records.
* **Page Size (`P`)**: 4096 bytes (a common 4KB page).
* **Key Size (`K_size`)**: 8 bytes (for a 64-bit integer like a `BIGINT`).
* **Pointer Size (`Ptr_size`)**: 8 bytes (for a 64-bit memory address or page ID).

Plugging these values into our formula:

`F_max = floor( (4096 + 8) / (8 + 8) )`
`F_max = floor( 4104 / 16 )`
`F_max = floor( 256.5 )`
`F_max = 256`

The maximum fan-out for our internal nodes is 256. This means every internal node can point to up to 256 child nodes. Each step down the tree reduces the search space by a factor of 256.

Consider the capacity of the leaf nodes. A leaf node stores key-value pairs. Suppose the value is also an 8-byte record identifier.
* **Value Size (`V_size`)**: 8 bytes.

The space used by a leaf node with `L` entries is `L * (K_size + V_size)`.
`L * (8 + 8) ≤ 4096`
`L * 16 ≤ 4096`
`L ≤ 256`

So, each leaf node can hold up to 256 key-value pairs.

#### The Number of Levels

With a fan-out of 256, how tall would a B+ Tree need to be to store 100 million records?

The height `H` of the tree is the number of levels from the root to a leaf.
* **Level 0 (Root):** 1 node
* **Level 1:** `F` nodes
* **Level 2:** `F²` nodes
* **Level H-1 (Leaves):** `F^(H-1)` nodes

The total number of entries `N` is the number of leaf nodes multiplied by the capacity of each leaf. A simplified but effective approximation for the height `H` is given by the logarithm of the number of entries `N` with the fan-out `F` as the base:

`H ≈ ceil( log_F(N) )`

Calculate this for our 100 million records (`N = 10⁸`) and a fan-out of 256.

`H ≈ ceil( log₂₅₆(100,000,000) )`

To solve this, we can use the change of base formula for logarithms: `log_b(x) = log_c(x) / log_c(b)`.

`log₂₅₆(10⁸) = log₁₀(10⁸) / log₁₀(256)`
`log₂₅₆(10⁸) = 8 / 2.408`
`log₂₅₆(10⁸) ≈ 3.32`

Since the height must be an integer, we take the ceiling of this value, which is 4.

With the capacities and occupancy assumed here, four levels suffice for 100 million entries. A cold search therefore reads four tree pages on its path to a leaf. A resident root saves one read. Fetching the row named by a leaf entry may cost another. Neither adjustment changes the height of the tree.

---

#### Check Your Understanding

1. **Impact of Key Size:** Recalculate the maximum fan-out (`F_max`) and the approximate tree height (`H`) for the same 100 million records and 4KB page size, but this time assume the keys are 32-byte strings (e.g., a username or a short title) instead of 8-byte integers. How does a larger key size affect the tree's structure and potential performance?
2. **Role Reversal:** In the `BPlusTree::Node` struct, why is it a performance advantage for internal nodes to *not* store values, and for leaf nodes to *not* store child pointers? Describe a potential problem if internal nodes also stored values.
3. **Range Query Edge Case:** Looking at the `rangeQuery` implementation, what happens if a user provides a `lowerBound` that is greater than any key stored in the tree? Trace the code's execution path.

## Insertion and Splitting

Inserting a key into a leaf with a vacant slot changes no path length. If we split a full leaf into two leaves at the same depth, this is still true. The difficulty has merely moved up a level: the parent must be able to name one more child.

There is just one occasion on which this procedure makes the tree taller. A split at the root requires a new root. Every old path then acquires one additional step. This explains why a sequence of insertions confined to one small interval cannot produce a tree deeper on that side than on the other.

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

### Locating the leaf for a key

Before we can insert a new key-value pair, we must first find where it belongs. The search algorithm is the backbone of all B+ Tree operations. It is a guided descent from the wide, general signposts of the root down to the specific, detailed data in a single leaf node. The goal is to efficiently navigate the tree's hierarchy to locate either an existing key or the correct leaf for a new one.

BuzzDB's [`BPlusTree::getValue` (lines 603-604)](#ch9-bplustree-getvalue-602-619) method provides a clear implementation of this top-down traversal. The search always begins at the root.

At each level, the algorithm must make a decision: which of the current node's children should it visit next? The answer depends on whether the current node is an internal node or a leaf node.

If the node is an internal node, its keys act as signposts. In v033's point lookup, a separator `k` sends keys strictly less than `k` to the left and keys greater than or equal to `k` to the right. So we want the first signpost *greater* than the search key and the child just before that signpost. If we've walked past every signpost, take the rightmost child.

BuzzDB accomplishes this with `std::upper_bound`. This standard library function is highly efficient for sorted ranges. Given a search key, it finds the first element in the node's key list that is strictly greater than the search key (see [`getValue`, lines 613-615](#ch9-bplustree-getvalue-602-619)).

Trace this logic. Suppose we are at an internal node with keys `[50, 100]` and we are searching for the key `75`.
1. `std::upper_bound` searches `[50, 100]` for `75`.
2. It finds `100`, as it's the first key strictly greater than `75`.
3. The iterator `it` now points to `100`.
4. `std::distance` calculates the index of `100`, which is `1`.
5. The code selects `node->children[1]`, which is the pointer located between `50` and `100`, guiding the search down the correct path for keys between 50 and 100.

What if we were searching for key `25`? `upper_bound` would return an iterator to `50`, the first element. The code checks for this special case (`it == node->keys.begin()`) and correctly chooses `node->children[0]`, the leftmost child pointer.

And `50` itself? The first separator greater than `50` is `100`, so we take child 1, just as we did for `75`. It's worth trying a search for the signpost itself whenever you write one of these routines.

This process repeats, descending level by level, until the search arrives at a leaf node. Once at a leaf, the strategy changes. Leaf nodes contain the actual keys and their corresponding values. Here, we are no longer looking for a path to follow but for the key itself (see [`getValue`, lines 605-611](#ch9-bplustree-getvalue-602-619)).

In the leaf, BuzzDB uses `std::lower_bound`. This function finds the first element that is *not less than* the search key. This means it will find the key if it exists, or the position where the key *should* be inserted if it doesn't. The code then checks if the found element is indeed an exact match. If it is, the corresponding value is retrieved from the `values` vector and returned. If there's no match, the loop terminates, and the function returns `-1` to signal that the key was not found.

The two bounds answer different questions. At an internal separator equal to the search key, this convention selects the child on the right. At the leaf we want the first entry that might equal the key. Substituting `upper_bound` there would step past it.

### Leaf Overflow

Adding new data to a B+ Tree begins, just like a search, with a traversal from the root to the appropriate leaf node. The `insertOrUpdate` method in BuzzDB first navigates the tree to find the single leaf where the new key belongs. During this traversal, it records the sequence of nodes it visits. This record, stored in a `std::vector` named [`path` (lines 685-693)](#ch9-bplustree-insertorupdate-684-721), is crucial. It acts as a trail of breadcrumbs, allowing the algorithm to backtrack and modify parent nodes if a split occurs lower down in the tree.

The traversal logic here is identical to the one used in `getValue`. Once the correct leaf `node` is identified, the algorithm must determine whether the key already exists. If it does, BuzzDB performs an update. In this specific implementation, it adds the new [`value` (lines 697-701)](#ch9-bplustree-insertorupdate-684-721) to the existing one, a behavior useful for operations like counting or aggregation.

If the key is not found, it must be inserted. The iterator `it` returned by `lower_bound` conveniently points to the exact position in the sorted `keys` vector where the new key should be placed to maintain order. The new key and its associated value are inserted into the leaf's `keys` and [`values` (lines 703-714)](#ch9-bplustree-insertorupdate-684-721) vectors.

This is the moment of truth for the B+ Tree's balance. After the insertion, the algorithm immediately checks if the node has exceeded its capacity. Each node in the tree has a maximum number of keys it can hold, a parameter we call the *order* of the tree. In BuzzDB, this is represented by the [`maxKeys` (lines 717-718)](#ch9-bplustree-insertorupdate-684-721) member variable.

If the number of keys in the leaf now exceeds `maxKeys`, the node is in a state of *overflow*. It can no longer hold all its data. This is not an error; it is the fundamental trigger for the tree's self-balancing mechanism. The `splitNode` function is called, passing in the overflowed node and the `path` vector that leads back to the root. This function contains the core logic for splitting the node, propagating changes upward, and ensuring the tree remains perfectly balanced.

### Copying a Leaf Separator

When a leaf node overflows, the `splitNode` function is tasked with resolving the situation. The strategy is straightforward: the overfull node is split into two separate nodes, and the data is distributed between them. This process, however, requires a careful update to the parent node to ensure the new node is correctly integrated into the tree's structure.

Consider the logic within [`splitNode` (lines 749-760)](#ch9-bplustree-splitnode-744-794) when it operates on a leaf.

First, a new leaf node (`newNode`) is created. The algorithm calculates a `mid` point, which determines how the keys are divided. All keys and values from the midpoint to the end of the original node are moved into the `newNode`. The original node is then truncated to contain only the first half of the keys.

A critical step for leaf nodes is updating the sibling pointers (`node->next`). These pointers form a linked list at the leaf level, which is essential for efficient range scans. The new node is spliced into this list immediately after the original node.

The part of the leaf split is how the parent is notified of the new node. The key that was at the `mid` position—which is now the *first* key in the `newNode`—is sent up to the parent. This key will be inserted into the parent's key list to serve as a new signpost. This is known as the **copy-up** rule. The key is "copied" because it now exists in two places: it remains in the new leaf node as the first data entry, and a copy is placed in the parent node to direct searches.

For `maxKeys = 3` the following leaf is full:

```bplus copy 3
Leaf: [10, 20, 30]
```

Now, we insert the key `25`. The leaf temporarily overflows:

```bplus
Overflowing leaf: [10, 20, 25, 30]
```

This triggers a call to `splitNode`.
1. A `newNode` is created.
2. The midpoint `mid` is `4 / 2 = 2`. The key at this index is `25`. This is the key that will be copied up.
3. The second half of the keys (`[25, 30]`) are moved to `newNode`.
4. The original node is trimmed to the first half (`[10, 20]`).
5. The key `25` is inserted into the parent node.

The resulting state is two balanced leaf nodes, correctly indexed by the parent.

**After Splitting and Copying Up `25`:**

```bplus copy 4
Root: [25]
Leaves: [10, 20] -> [25, 30]
```

The key `25` now serves as the separator in the parent. Any search for a key less than `25` will be directed to the left child, while a search for a key greater than or equal to `25` will be directed to the right child. The copy-up rule is essential for leaves because every key must reside at the leaf level to be found. By copying the separator key instead of moving it, we ensure it remains part of the dataset while also fulfilling its role as a navigational guide in the parent.

> #### True or false?
>
> When v033 copies a separator to the parent on a leaf split, it removes the corresponding entry from the new right leaf.
>
> **False.** The parent gets a copy of the key. The leaf retains both the key and its value. Otherwise a lookup that followed the new pointer would fail.

### Promoting an Internal Separator

The splitting process can cascade. When a leaf node splits, it sends a key up to its parent. This insertion might cause the parent—an internal node—to overflow as well. Splitting an internal node is conceptually similar to splitting a leaf, but it follows a slightly different and crucial rule.

An internal node contains not only keys but also child pointers. When it splits, both its keys and its pointers must be distributed between the original node and a new sibling. Consider the `else` block in BuzzDB's `splitNode` function, which handles this case.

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

Illustrate with another example, again with `maxKeys = 3`. An internal node has become overfull after a split below it caused the key `50` to be sent up.

```bplus
Internal: [20, 40, 50, 60]
Children: [C0] [C1] [C2] [C3] [C4]
```

This triggers a split of the internal node.
1. A `newNode` is created.
2. The midpoint `mid` is `4 / 2 = 2`. The key at this index is `50`. This is the key that will be pushed up.
3. The key `50` is set aside. Keys *after* it (`[60]`) are moved to `newNode`.
4. Child pointers *after* the one corresponding to `50` (`C3`, `C4`) are moved to `newNode`.
5. The original node is trimmed to contain keys before `50` (`[20, 40]`) and their corresponding children (`C0`, `C1`, `C2`).
6. The key `50` is inserted into the parent node.

**After Splitting and Pushing Up `50`:**

```bplus promotion 10
Root: [50]
Internal: [20, 40] [60]
Children: [C0] [C1] [C2] [C3] [C4]
```

The left node retains `20` and `40` and points to `C0`, `C1`, and `C2`. The right node retains `60` and points to `C3` and `C4`. The separator `50` moves to the parent. An ordinary lookup for `50` therefore goes right, to `C3`. The record for `50` is still in a leaf.

### Splitting the Root

We have seen how splits propagate upwards from leaves to internal nodes. But what happens when a split continues all the way to the top? What if the root node itself becomes overfull and needs to split? This is a special and fundamental case: it is the only way a B+ Tree increases in height.

The `splitNode` function in BuzzDB anticipates this scenario by checking the [`path` (lines 772-779)](#ch9-bplustree-splitnode-744-794) vector, which contains the trail of nodes from the root to the node being split. If the root itself is split, this path will be empty.

When `path.empty()` is true, the algorithm knows it must create a new level at the top of the tree. The process is as follows:
1. A `newRoot` node is created. It is, by definition, an internal node.
2. The `midKey` that was either copied up (from a leaf root) or pushed up (from an internal root) is placed as the first and only key in this `newRoot`.
3. The two nodes that resulted from the split—the original root (`node`) and its new sibling (`newNode`)—become the two children of the `newRoot`.
4. The tree's main `root` pointer is updated to point to this `newRoot`.

This single operation adds a new layer to the hierarchy, increasing the height of the tree by one. Because the old root was split into two children of the new root, all leaves in the tree are now one level deeper than they were before. The invariant that all leaves exist at the same depth is perfectly maintained. The tree has grown taller symmetrically, without compromising its balance.

A root split changes every path length by the same amount. A nonroot split changes none of them. These two facts are sufficient for the argument about depth, independently of how often splits occur.

### An Insertion Sequence

To see how these rules—search, insertion, copy-up, push-up, and root splitting—work together, let's trace the construction of a B+ Tree from an empty state. We will use a tree with a small order where the maximum number of keys per node is 3 (`maxKeys = 3`). We will insert the integers 1 through 10.

**Initial State:** The tree is empty. The `root` is a single, empty leaf node.

**1. Insert 1, 2, 3**
- The keys are inserted into the root leaf. The node is now full.
- **Tree State:**
    ```bplus growth 3
    Leaf: [1, 2, 3]
    ```

**2. Insert 4**
- The key `4` is to be inserted into the root leaf, causing it to overflow: `[1, 2, 3, 4]`.
- A split is triggered. Since it's a leaf, we use the **copy-up** rule.
- `mid` index is `4 / 2 = 2`. The key at this index is `3`.
- The leaf splits into `[1, 2]` and `[3, 4]`.
- The key `3` is copied up. Since the root is splitting, a new root must be created.
- **Tree State:**
    ```bplus growth 4
    Root: [3]
    Leaves: [1, 2] -> [3, 4]
    ```
    The tree is now height 2.

**3. Insert 5**
- Search for `5`: `5 >= 3`, so we traverse to the right leaf.
- Insert `5` into the leaf `[3, 4]`. The leaf is now full.
- **Tree State:**
    ```bplus growth 5
    Root: [3]
    Leaves: [1, 2] -> [3, 4, 5]
    ```

**4. Insert 6**
- Search for `6`: `6 >= 3`, traverse right.
- Insert `6` into leaf `[3, 4, 5]`, causing overflow: `[3, 4, 5, 6]`.
- Split the leaf. `mid` key is `5`. **Copy-up** `5`.
- The leaf splits into `[3, 4]` and `[5, 6]`.
- The key `5` is inserted into the parent (the root).
- **Tree State:**
    ```bplus growth 6
    Root: [3, 5]
    Leaves: [1, 2] -> [3, 4] -> [5, 6]
    ```

**5. Insert 7**
- Search for `7`: `7 >= 5`, traverse to the rightmost child.
- Insert `7` into leaf `[5, 6]`. The leaf is now full.
- **Tree State:**
    ```bplus growth 7
    Root: [3, 5]
    Leaves: [1, 2] -> [3, 4] -> [5, 6, 7]
    ```

**6. Insert 8**
- Search for `8`: `8 >= 5`, traverse rightmost.
- Insert `8` into leaf `[5, 6, 7]`, causing overflow: `[5, 6, 7, 8]`.
- Split the leaf. `mid` key is `7`. **Copy-up** `7`.
- The leaf splits into `[5, 6]` and `[7, 8]`.
- The key `7` is inserted into the parent (the root). The root is now full.
- **Tree State:**
    ```bplus growth 8
    Root: [3, 5, 7]
    Leaves: [1, 2] -> [3, 4] -> [5, 6] -> [7, 8]
    ```

**7. Insert 9**
- Search for `9`: `9 >= 7`, traverse rightmost.
- Insert `9` into leaf `[7, 8]`. The leaf is now full.
- **Tree State:**
    ```bplus growth 9
    Root: [3, 5, 7]
    Leaves: [1, 2] -> [3, 4] -> [5, 6] -> [7, 8, 9]
    ```

**8. Insert 10**
- Search for `10`: `10 >= 7`, traverse rightmost.
- Insert `10` into leaf `[7, 8, 9]`, causing overflow: `[7, 8, 9, 10]`.
- **Step 8a: Leaf Split**
    - Split the leaf. `mid` key is `9`. **Copy-up** `9`.
    - The leaf splits into `[7, 8]` and `[9, 10]`.
    - The key `9` is sent up to the parent (the root).
- **Step 8b: Internal Node (Root) Split**
    - The root receives key `9`, causing it to overflow: `[3, 5, 7, 9]`.
    - A split is triggered on the root. Since it's an internal node, we use the **push-up** rule.
    - `mid` index is `4 / 2 = 2`. The key at this index is `7`.
    - The key `7` is pushed up to form a new root.
    - The old root splits into two internal nodes: `[3, 5]` and `[9]`.
    - The children must be redistributed. The original children were pointers to leaves `[1,2]`, `[3,4]`, `[5,6]`, and the newly split `[7,8]` and `[9,10]`.
    - The new internal node `[3, 5]` gets the children for keys `< 7`. These are the leaves `[1,2]`, `[3,4]`, and `[5,6]`.
    - The new internal node `[9]` gets the children for keys `>= 7`. These are the leaves `[7,8]` and `[9,10]`.
- **Final Tree State:**
    ```bplus growth 10
    Root: [7]
    Internal: [3, 5] [9]
    Leaves: [1, 2] -> [3, 4] -> [5, 6] -> [7, 8] -> [9, 10]
    ```
The tree is now height 3, perfectly balanced, with all leaves at the same depth and all nodes satisfying the B+ Tree invariants. This step-by-step growth, driven by a few consistent rules, demonstrates the resilience and elegance of the B+ Tree structure.

> #### Check Your Understanding
>
> 1.  **Rule Distinction:** Explain in your own words why the 'copy-up' rule is necessary for leaf splits, while the 'push-up' rule is sufficient for internal node splits. What would go wrong if you used the push-up rule on a leaf?
> 2.  **Tree Height:** In the worked example with `maxKeys = 3`, the tree grew to height 3 after inserting 10 keys. If `maxKeys` were 100, approximately how many keys would you need to insert before the tree is forced to grow to height 3? (A rough, order-of-magnitude estimate is fine).
> 3.  **Code Modification:** In BuzzDB's `insertOrUpdate`, the `path` vector is built during the initial descent. An alternative design could be to not store the path, but instead give each node a `parent` pointer. What are the potential trade-offs (in terms of performance, memory usage, and code complexity) between these two approaches for handling splits?

## Deletion and Bulk Loading

Deleting the only remaining entry from a leaf need not shorten any search path. Conversely, a tree can have all its leaves at the same depth and waste most of its space. A lower bound on occupancy is a separate requirement from a common depth.

We shall consider how to maintain that bound and how to construct a tree when all the keys are known in advance. These operations are useful for comparison with the search and insertion code; they need not be implemented by the same BuzzDB version.

See [`Node` (lines 592-600)](#ch9-bplustree-node-592-600).

### Deletion from a Leaf

Just as insertion can cause a node to overfill and split, deletion can cause a node to become too empty, or "under-full." The B+ Tree's structural integrity relies on a minimum occupancy guarantee for each node (typically, that a node must be at least half-full). If a deletion causes a node to drop below this threshold, the tree must be rebalanced to maintain its logarithmic search properties.

The process begins, much like an insertion, with a search for the key to be deleted. We traverse the tree from the root down to the appropriate leaf node where the key and its associated value reside. Once found, the key-value pair is removed from the leaf.

At this point, we must check the state of the leaf node.
1. **If the node is still at least half-full:** The operation is complete. The key was removed, and the tree's invariants are still satisfied. If the deleted key also happened to appear as a separator in an ancestor node, it can remain; it will still correctly route searches to the leaf where the *next* key now resides.
2. **If the node has dropped below the minimum occupancy:** The tree is now in an invalid state and must be repaired. This is the B+ Tree equivalent of a structural problem that needs fixing, and it triggers the rebalancing logic we will discuss next.

It is important to note that BuzzDB's `BPlusTree` class does not provide a `delete` method. This is a common simplification in educational implementations, as the logic for handling under-full nodes adds significant complexity. However, the core `Node` struct contains all the necessary components—keys, values, children, and sibling pointers—that a full implementation would rely on.

### Maintaining Minimum Occupancy

When a deletion causes a node to become under-full, the database has two primary strategies to restore the B+ Tree's occupancy invariant: redistribution and merging. The system will always attempt the simpler strategy, redistribution, before resorting to the more complex one, merging.

#### Redistribution

The first place to look for help is next door. An under-full node can "borrow" an entry from an immediate sibling (a node at the same level, adjacent to it under the same parent). This is only possible if the sibling has more than the minimum number of entries to spare.

Suppose a leaf node `L1` becomes under-full. The system checks its right sibling, `L2`. If `L2` has extra entries, the following occurs:
1. The first entry from `L2` is moved to the end of `L1`.
2. The parent node's separator key that points to `L2` must be updated. The new separator key will be the new first key in `L2`.

This operation is relatively cheap. It involves modifying only three nodes: the under-full node, its generous sibling, and their common parent. The height of the tree does not change, and the fix is localized. If the right sibling is at minimum occupancy, the system can check the left sibling and perform a similar operation, borrowing its largest entry.

#### Merging

If neither of the immediate siblings has an entry to spare, the under-full node must be merged with one of them. A merge is the inverse of a split. Two adjacent, half-empty nodes are combined into a single, legal node.

What do we do with the separator in the parent? That depends on what we're merging. In an internal node, we need a key to separate the last child of the left node from the first child of the right. Down comes the parent's separator. At the leaf level, though, we already have all the data entries.

For example, consider two adjacent leaves, `L1` (at minimum occupancy) and `L2` (under-full), with a common parent `P`.
1. All entries from `L2` are moved into `L1`.
2. Link `L1` to the next leaf after `L2`, repairing the backward link as well if there is one.
3. Remove the separator and the pointer to `L2` from `P`. We can now reclaim `L2`.

The following diagram illustrates a leaf node merge. Suppose our B+ Tree has an order that requires each leaf to hold at least two entries. After deleting `24` from the middle leaf `{24, 28}`, it becomes under-full with only one entry (`{28}`). Its left sibling is at the minimum occupancy (`{19, 22}`). Since the sibling cannot spare an entry, a merge is required.

**Before Merge:**
```bplus
Root: [24, 35]
Leaves: [19, 22] -> [28] -> [35, 40]
```

The middle leaf has just one entry to contribute: `28`. The `24` upstairs was a signpost. If we copied it into the leaf, we'd have performed a rather remarkable deletion, one that puts the key right back into the database.

**After Merge:**
```bplus
Root: [35]
Leaves: [19, 22, 28] -> [35, 40]
```

The most significant consequence of a merge is that a key is removed from the parent node. This can cause the parent to become under-full, in which case the rebalancing process—redistribution or merging—is recursively applied up the tree. In the worst-case scenario, a merge can propagate all the way to the root. If the root's last two children are merged, the root itself is deleted, and the newly merged node becomes the new root, causing the height of the entire tree to decrease by one. This is the mechanism by which a B+ Tree shrinks and remains perfectly balanced.

### B-Trees and B+ Trees

The B+ Tree is so dominant in modern database systems that its predecessor, the B-Tree, is often a point of confusion. The two structures are related, but a design difference makes the B+ Tree far more suitable for database workloads. The distinction lies in where the data records (or pointers to them) are stored.

In a **B-Tree**, data pointers are stored in *all* nodes, both internal and leaf. Each key in an internal node is paired with a pointer to the actual data record, just as it is in a leaf node.

In a **B+ Tree**, data pointers are stored *exclusively* in the leaf nodes. The internal nodes contain only separator keys used for routing searches. Their sole purpose is to guide a search to the correct leaf.

Look at where the [BuzzDB node declaration](#ch9-bplustree-node-592-600) allows a search to continue after it reaches a leaf.

Notice the comments: `values` are only used in leaf nodes, and `children` are only used in internal nodes. This directly implements the B+ Tree philosophy. An internal node is packed only with keys and pointers to child nodes, nothing more. Because data values are not stored in internal nodes, the keys are smaller, and more of them can fit into a single node (or disk page). This increases the fanout (the number of children per node) of the tree, making it "shorter and wider." A wider tree means that a search needs to traverse fewer levels to reach the leaves, reducing the number of disk I/Os required for a lookup.

The second, and arguably more important, advantage is evident in the `next` pointer. This pointer links every leaf node to its right sibling, forming a sorted linked list of all the data at the bottom level of the tree. This structure is often called the **sequence set**.

Consider a request for all employees hired between May and July. Once the first qualifying entry is known, the B+ tree procedure is as follows:
1. Perform a search to find the leaf node containing the start of the range.
2. Scan sequentially through that leaf node's entries.
3. When the end of the leaf is reached, simply follow the `next` pointer to the adjacent leaf and continue scanning.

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

### Bulk Loading a Sorted File

We have focused on building a B+ Tree one insertion at a time. This is perfect for handling the `INSERT` statements that trickle into a database during normal operation. But what happens when you need to index a table that already contains a billion rows? Executing a billion individual `insert` operations would be disastrously slow. Each insertion requires a root-to-leaf traversal, and the constant node splitting leads to pages that are, on average, only about 69% full. The process would generate a large amount of random disk I/O and result in a bloated, inefficiently-spaced index.

To solve this, database systems use a specialized algorithm called **bulk-loading**. Instead of building the tree from the top down, bulk-loading builds it from the bottom up.

The algorithm proceeds in two main phases:

1. **Data Preparation and Sorting:**
    First, all the key-value pairs that need to be indexed are extracted from the table. This large collection of entries is then sorted based on the index key. This is typically done using an efficient external sorting algorithm that can handle datasets larger than main memory.

2. **Bottom-Up Tree Construction:**
    Once the data is sorted, building the tree is straightforward and requires no top-down traversals or splits.
    - **Create the Leaf Level:** The sorted entries are scanned in order. They are packed sequentially into leaf nodes, filling each node to its maximum capacity (e.g., 100% full). As each leaf node is filled, it is written to disk, and its `next` pointer is set to point to the next leaf node that will be created. This pass creates the entire sequence set in one go.
    - **Build the Internal Levels:** After the leaf level is complete, we need to build the parent level above it. To do this, we take the first key from each leaf page (except the very first one) and use these keys as the separator keys for the parent level. These separator keys are themselves packed into internal nodes, again filling them to capacity. This process is repeated, building the tree level by level, until all separator keys can be contained within a single root node.

After the sort, the bulk loader writes whole pages in order. It needn't descend from the root for each entry, and it can choose how full to make the leaves. Packing them tightly saves space for a read-only file. If we expect a steady stream of inserts, a little empty space now can save us a good many splits later.

Either way, the loader has made one lasting decision for us: which keys will be neighbors. For a payroll file ordered by employee ID, we know exactly what that means.

> #### Check Your Understanding
>
> **System Design Question:** You are tasked with adding deletion support to BuzzDB's `BPlusTree`. You cannot change the public interface of the `BPlusTree` class, but you can modify its private members and the `Node` struct.
>
> 1.  What, if any, new member variables would you need to add to the `BPlusTree::Node` struct to support deletion, redistribution, and merging? Explain your reasoning.
> 2.  Outline the high-level logic for a private helper method, say `rebalance(Node* node)`, that would be called after a key is removed from a leaf. Describe the steps it would take to check for underflow and decide whether to perform a redistribution or a merge. You should consider how it would find siblings and interact with the parent node.

## Key Terms

### Search Bounds

**Fanout.** The number of children of an internal node. A node with five separator keys and one pointer per interval has six children.

**Separator.** A boundary between child key ranges. The choice of which child owns equality has to agree with the split and lookup rules.

**Leaf chain.** The ordered links between leaves. [`rangeQuery`](#ch9-bplustree-rangequery-621-647) uses them to continue a scan without descending from the root for every key.

### Tree Balance

**Leaf split.** Dividing a full leaf's entries between two leaves and advertising a new boundary to the parent. The data entries remain at the leaf level.

**Split propagation.** A new child reference can overflow the parent in turn. A root split adds a level to every search path.

**Redistribution.** Restoring occupancy by moving entries between siblings and correcting the parent boundary, without removing a child.

**Bulk loading.** Building from sorted input, filling leaves and then constructing the levels above them. Leaving space in the leaves trades a larger tree today for room to grow.

## Exercises

### Equality at a Separator

A root contains separator 30. Its leaves, in order, are `[10, 20]` and `[30, 40, 50]`. Each key's value is the key itself. Use the exact comparison and stopping tests in [`rangeQuery`](#ch9-bplustree-rangequery-621-647).

1. For the inclusive range 30 through 40, which leaf is visited first? Which keys are returned, and which key stops the scan?
2. If the first leaf's next link is broken, which result changes? Explain why testing only lower bounds strictly greater than 30 could miss this defect.

### A Root Split

Consider a B+ tree with at most three keys per leaf and three children per internal node. The root points to `[1, 3, 5]`, `[8, 10, 12]`, and `[16, 20]`. Each separator is the smallest key in its right child.

1. Insert 9. Split a four-entry leaf evenly and a four-child internal node into two pairs. Draw every level and the leaf links.
2. Which key appears both at a leaf and in the new root? Explain why the leaf still needs it.

### Space for Later Insertions

A bulk loader receives distinct keys 1 through 24 in order. Leaves hold four entries. Compare filling each leaf with four entries against stopping at three. Internal nodes hold at most four children.

1. How many leaves and how many internal nodes does each layout need if internal levels use the fewest nodes possible?
2. Insert 5.5 and then 5.75 into each tree. On overflow, leave the smallest two keys in the old leaf and move the other three to a new leaf. Which insertion triggers a split in each layout?

### Cumulative Problem: The cost of reporting an interval

A B+ tree of record addresses has a root and a level of leaves. An interval occupies parts of three successive leaves. Its twelve records occupy four data pages. The root and leaves are separate from the data pages.

1. Give a cold-cache access sequence for a scan in key order, including the index pages. Assume the last leaf contains a key above the interval and the buffer holds only two pages, one reserved for the current leaf.
2. Suppose the report need not be in key order. Show how to use temporary space for twelve addresses to bound the number of data reads. Compare this with a hash index on the same key.

## Recommended Papers

### Height and Occupancy in Ordered Indexes

[Organization and Maintenance of Large Ordered Indexes](https://doi.org/10.1007/BF00288683)

Rudolf Bayer and Edward M. McCreight. *Acta Informatica*, 1972.

In a B-tree an internal entry can supply the record reference sought by a search. In the B+ tree of this chapter, equality with a separator settles only which child to visit. The record reference is in a leaf.

### Concurrent Search During a Split

[Efficient Locking for Concurrent Operations on B-Trees](https://doi.org/10.1145/319628.319663)

Philip L. Lehman and S. Bing Yao. *ACM Transactions on Database Systems*, 1981.

Suppose a split moves key 75 to a new right sibling before the parent is changed. A search following the old pointer reaches a node whose high key is less than 75. The right link lets the search continue without waiting for the new separator to appear in the parent.
