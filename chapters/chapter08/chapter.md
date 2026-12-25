# Chapter 8: Hash Indexes

A hash function gives each key a starting slot. The rest of the index deals with what happens when two keys want the same one.

## The Need for Speed: Hashing for Direct Access

Product numbers make tempting array subscripts. With products numbered from 0 through 999, a thousand counters would do nicely. We could add a sale to `totals[42]` without looking at any of the other 999 counters.

Unfortunately the supplier gets to pick the product numbers. If tomorrow's delivery includes product 900000001, we'd rather keep the direct lookup without buying the memory for nine hundred million mostly empty counters. That's the appeal of a hash table.

See [`HashIndex` (Chapter 7, lines 488-515)](../chapter07/chapter.md#ch7-hashindex-488-515).

The body of `scanTableToBuildIndex` in `31-buzzdb.cpp:659-684` is unchanged from [Chapter 7, lines 589-614](../chapter07/chapter.md#ch7-buzzdb-scantabletobuildindex-589-614).

The two loops that visit pages and slots can stay exactly as they are. The part we'll take over from the C++ library is the trip from a product number to a slot inside `HashIndex`.

### The Hashing Idea: From Key to Address

Instead of searching for a key, what if we could use the key itself to compute the location of its corresponding value? This is the foundational idea behind a hash index. The goal is to create a mechanism that can, in a single calculation, transform a search key (like a `user_id`) into a memory address or an array index where the data is stored. This mechanism is called a **hash function**.

A hash function, often denoted as `h(k)`, is a mathematical function that takes an input key `k` of arbitrary size and produces a fixed-size output, called a hash value or hash code. In the context of a hash index, we use this hash value to determine which "bucket" will store the record. A bucket is simply a slot in an array that can hold one or more records.

Imagine we have an array of 1,000 buckets, indexed 0 to 999. When we want to insert a new record with key `k`, we first compute `bucket_index = h(k) % 1000`. The modulo operator ensures the result is a valid index into our array. We then store the record in the bucket at that index. When we want to retrieve the record later, we don't need to scan the array; we simply re-compute `h(k) % 1000` and go directly to the correct bucket.

```
      +-----------------+
      |                 |
key --+-> h(k) function +--> hash value --(modulo)--> bucket index
      |                 |
      +-----------------+
```

This process promises to reduce our data retrieval from an O(N) search to an O(1) calculation. The time it takes to find a record is no longer dependent on the total number of records (N) but is instead a constant time operation: compute the hash and access an array element. This is a monumental leap in performance. If our table grows from one million to one billion records, the time to find a specific key via a hash index should, in theory, remain the same.

### A First Look: Hiding Complexity with `std::unordered_map`

Building a hash index from scratch involves managing memory for buckets, designing a good hash function, and, as we will soon see, handling numerous edge cases. Before diving into those low-level details, we can use a pre-built data structure to understand the high-level behavior. BuzzDB's initial `HashIndex` implementation does exactly this by leveraging the C++ standard library's [`std::unordered_map` (Chapter 7, lines 488-506)](../chapter07/chapter.md#ch7-hashindex-488-515).

The `std::unordered_map` is a powerful tool that provides a ready-to-use hash table. It encapsulates all the underlying complexity—the hash function, the bucket array, and collision handling—behind a simple key-value interface. When `scanTableToBuildIndex` calls `index.insertOrUpdate(key, value)`, it is adding an entry to this internal map.

The real power becomes evident in the `getValue` method. The line `auto it = hash_index.find(key);` is the O(1) lookup in action. Under the hood, `std::unordered_map` takes the `key`, applies its own internal hash function to compute a bucket index, and retrieves the corresponding data. We, as the users of `std::unordered_map`, don't need to know the specifics of its implementation; we just get the benefit of near-instantaneous lookups.

By using `std::unordered_map`, BuzzDB gives us a clear separation of concerns. The database logic in `scanTableToBuildIndex` is concerned with *what* the index does: store key-value pairs for fast retrieval. The `HashIndex` class, by wrapping the standard library map, provides this functionality without exposing *how* it is achieved. This allows us to reason about the role of an index in the broader system before we build our own custom, on-disk version.

### The Inevitability of Collisions

The promise of O(1) access hinges on a crucial assumption: that our hash function maps every unique key to a unique bucket. In any real-world system, this assumption quickly falls apart. The set of all possible keys (the *domain*) is often vastly larger than the number of buckets we can afford to allocate in memory (the *range*).

For example, if our keys are 32-bit integers, there are over 4 billion possible key values. It would be impractical to create an array with 4 billion buckets just to guarantee no two keys land in the same spot. This is an application of the pigeonhole principle: if you have more pigeons (keys) than pigeonholes (buckets), at least one pigeonhole must contain more than one pigeon. When two different keys produce the same bucket index after hashing, we have a **collision**.

Let's consider a simple hash function for integer keys: `h(k) = k % 8`. Our hash table has only 8 buckets, indexed 0 through 7. We want to insert the following key-value pairs:

| Key | Value | Hash Calculation | Bucket Index |
|----:|:------|:-----------------|-------------:|
| 10  | 'A'   | `10 % 8`         | 2            |
| 27  | 'B'   | `27 % 8`         | 3            |
| 18  | 'C'   | `18 % 8`         | 2            |
| 35  | 'D'   | `35 % 8`         | 3            |

When we insert key `10`, it maps to bucket 2. When we insert key `27`, it maps to bucket 3. So far, so good. But when we try to insert key `18`, its hash `18 % 8` is also 2. We have a collision! Key `10` already occupies that bucket. Similarly, key `35` collides with key `27` in bucket 3.

Our simple model of "one bucket, one record" is broken. A collision doesn't mean our hash function is bad; it is a mathematically guaranteed consequence of mapping a large key space into a smaller bucket space. The quality of a hash function is judged not on whether it avoids collisions entirely (which is impossible), but on how evenly it distributes keys across the available buckets, minimizing the number of collisions.

How a hash index resolves collisions is its most important design decision. If bucket 2 needs to store records for both key `10` and key `18`, how does it do so? And when we later search for key `18`, how do we find its record without mistakenly returning the record for key `10`? The `std::unordered_map` that BuzzDB uses handles this for us automatically, but as we move to build our own index, we will have to confront this problem directly. The most common solution, and the one we will explore next, is to make each bucket the head of a linked list of records, known as an overflow chain.

---

#### Check Your Understanding

1.  **Cost Analysis:** A table contains 10 million records. A query `SELECT data FROM table WHERE id = 12345;` is executed. Assuming the worst-case scenario for a table scan, how many records must be read? If a hash index is available for the `id` column, approximately how many computational steps (hash calculation and array access) are needed?

2.  **Collision Detection:** Given a hash function `h(k) = (2k + 3) % 7` and a set of keys to be inserted: `{5, 12, 19, 26}`. Which keys, if any, will cause a collision?

## From Scratch: Building a Static Hash Index

In the previous section, we established the theoretical appeal of a hash index: the promise of constant-time, or O(1), lookups. By using a hash function to convert a key directly into a memory address, we can bypass the laborious process of scanning through data or traversing a tree. For many applications, this speed is a game-changer. Modern programming languages provide powerful, ready-to-use hash table implementations, like C++'s `std::unordered_map`, that make it easy to leverage this power.

Indeed, an early version of BuzzDB took exactly this approach. The initial `HashIndex` was a thin wrapper around the standard library's hash map. This is a sensible starting point for any project; why reinvent the wheel when a perfectly good, highly optimized one is available? It allows developers to get a feature working quickly and correctly.

However, for a database management system, relying on a general-purpose, in-memory "black box" like `std::unordered_map` presents a fundamental problem. A DBMS is not just a consumer of data structures; it is a *manager* of them. Its core responsibility is to control how data is laid out in memory and, crucially, on disk. It needs to manage memory buffers, decide when to flush data to persistent storage, and execute its own concurrency control and recovery protocols. A standard library container, designed for convenience and in-memory performance, hides all of these critical details. We cannot tell `std::unordered_map` to use our buffer pool, log its changes, or serialize its internal structure to a file in a specific format.

See [`HashIndex` (Chapter 7, lines 488-502)](../chapter07/chapter.md#ch7-hashindex-488-515).

#### `HashIndex::insertOrUpdate` in `25-buzzdb.cpp:515-536` <a id="ch8-hashindex-insertorupdate-515-536"></a>

The v025 implementation of insertOrUpdate, which replaces std::unordered_map with a custom hash table using a std::vector and linear probing for collision resolution. This is the first step toward a from-scratch implementation.

```cpp {521-526,530}
515	    void insertOrUpdate(int key, int value) {
516	        size_t index = hashFunction(key);
517	        size_t originalIndex = index;
518	        bool inserted = false;
519	
520	        do {
521	            if (!hashTable[index] || !hashTable[index]->exists) {
522	                hashTable[index] = HashEntry{key, value, true};
523	                inserted = true;
524	                break;
525	            } else if (hashTable[index]->key == key) {
526	                hashTable[index]->value += value;
527	                inserted = true;
528	                break;
529	            }
530	            index = (index + 1) % capacity;
531	        } while (index != originalIndex);
532	
533	        if (!inserted) {
534	            std::cerr << "HashTable is full or cannot insert key: " << key << std::endl;
535	        }
536	    }
```

To build a true database index, we must break open the black box. We need to construct our own hash index from first principles, giving us explicit control over every byte. This journey from a high-level abstraction to a low-level, database-aware implementation is a recurring theme in systems design. In this section, we will follow BuzzDB's evolution as it replaces the convenient `std::unordered_map` with a custom, static hash index, giving us our first look at the engineering trade-offs involved in building high-performance database components.

### Replacing the Black Box: An Array of Buckets

The first step in taking control is to replace the opaque `std::unordered_map` with a data structure whose memory layout we can dictate. The simplest and most direct foundation for a hash index is a fixed-size array. Each slot in the array acts as a "bucket" that can hold a key-value pair. The core idea remains the same: a hash function will map a key to an index in this array, giving us a direct path to the data.

Let's compare the [`HashIndex` (Chapter 7, lines 488-504)](../chapter07/chapter.md#ch7-hashindex-488-515) class definition before and after this change. In an early version of BuzzDB, the index was defined entirely by the standard library's map.

Here, `hash_index` is the black box. Its internal structure—how it allocates memory, how it handles collisions, how it resizes—is completely hidden from us and managed by the C++ standard library.

Now, consider the transition to a custom implementation. While later versions of BuzzDB will evolve this structure, the foundational change is to replace `std::unordered_map` with a `std::vector` (which serves as a managed, but contiguous, array) of our own custom `HashEntry` structures.

```cpp
// Based on the structure in 25-buzzdb.cpp and 31-buzzdb.cpp
struct HashEntry {
    int key;
    int value;
    bool exists; // Flag to handle deletions
};

class HashIndex {
private:
    std::vector<std::optional<HashEntry>> hashTable;
    size_t capacity;

public:
    HashIndex(size_t size) : capacity(size) {
        hashTable.resize(capacity);
    }
    // ...
};
```

This change, while seemingly simple, is profound. We have traded convenience for control.
1.  **Fixed Size (`capacity`):** We now explicitly manage the size of our hash table. It is created with a fixed number of buckets and, for now, will not grow. This is why we call it a *static* hash index. This constraint is a major limitation that we will address in a later chapter, but it simplifies our initial design.
2.  **Contiguous Memory:** By using a `std::vector`, we ensure that the buckets are stored in a contiguous block of memory. This is a critical first step toward managing the index on disk, where data is read and written in contiguous pages. We can now reason about the memory address of bucket `i` relative to bucket `i+1`.
3.  **Explicit Structure (`HashEntry`):** We define the exact layout of each entry. A `HashEntry` contains the key, the value, and an `exists` flag whose purpose we will explore shortly. The `std::optional` wrapper provides a clean way to represent whether a bucket is empty or contains an entry.

With this new structure, we are no longer just users of a hash index; we are its architects. This means we are now responsible for implementing the logic that `std::unordered_map` handled for us automatically. Our first task is the most fundamental: creating the hash function itself.

### A Simple Hash Function

Having replaced the black box with a simple array of buckets, we face our first design challenge: how do we map an arbitrary key to an index within the fixed bounds of our array? This is the job of the hash function. Its goal is to take a key from a large domain (e.g., all possible 32-bit integers) and map it to a small, fixed range of indices, from `0` to `capacity - 1`.

For a static hash index with integer keys, the most straightforward hash function is the modulo operator:

`hash(key) = key % capacity`

This function is simple, fast, and guarantees that the result will be a valid index within our array. When a new key arrives, we compute this hash, and the result tells us which bucket to inspect first. For example, in a hash table with a capacity of 1,000, the key `12345` would be mapped to bucket `345` (`12345 % 1000`), and the key `867` would be mapped to bucket `867` (`867 % 1000`).

While simple, the modulo hash function has a significant weakness: its effectiveness is highly sensitive to patterns in the input keys. A good hash function should distribute keys as uniformly and randomly as possible across the available buckets. If the function produces a non-uniform distribution, some buckets will receive a disproportionate number of keys, leading to frequent "collisions"—multiple keys mapping to the same bucket. These collisions degrade performance, turning our O(1) ideal into a much slower reality.

Let's illustrate this with a worked example. Suppose we are building an index for a product catalog where product IDs are assigned sequentially. Our database serves two major product lines, one starting with ID 10000 and the other with ID 20000. We choose a hash table capacity of 100 for our index.

Consider inserting the following product IDs:
- `10000`
- `10001`
- `10002`
- `20000`
- `20001`
- `20002`

Let's see where our simple hash function places them:

| Key   | Calculation     | Bucket Index |
| :---- | :-------------- | :----------- |
| 10000 | `10000 % 100`   | 0            |
| 10001 | `10001 % 100`   | 1            |
| 10002 | `10002 % 100`   | 2            |
| 20000 | `20000 % 100`   | 0            |
| 20001 | `20001 % 100`   | 1            |
| 20002 | `20002 % 100`   | 2            |

The result is a disaster. All of our keys are clustering into just three buckets (0, 1, and 2). The keys `10000` and `20000` collide, both mapping to bucket 0. The keys `10001` and `20001` collide at bucket 1, and so on. The remaining 97 buckets are completely unused. This happens because our keys have a simple arithmetic pattern (`key = base + offset`), and our hash function (`key % 100`) is sensitive to that exact pattern.

This example highlights the two essential properties of a good hash function:
1.  **Uniformity:** It should spread keys evenly across all buckets.
2.  **Avalanche Effect:** A small change in the key (e.g., changing a single bit) should result in a large, unpredictable change in the hash value, decorrelating input patterns from output patterns.

More sophisticated hash functions, like MurmurHash or SipHash, are designed to achieve these properties. They use a series of bitwise shifts, multiplications, and XOR operations to scramble the input key, destroying patterns like the one in our example. For our purposes in BuzzDB, we will stick with the simple modulo hash to focus on the next critical piece of the puzzle: what to do when a collision inevitably occurs.

### Collision Resolution: Open Addressing

No matter how sophisticated our hash function is, collisions are a fact of life. The "pigeonhole principle" dictates that if you have more keys than buckets, at least one bucket must contain more than one key. Even with fewer keys than buckets, random chance will cause keys to occasionally hash to the same slot. The strategy for handling these collisions is a defining characteristic of a hash index.

There are two primary families of collision resolution strategies:
1.  **Separate Chaining:** Each bucket in the array acts as the head of a linked list (or other data structure). When a collision occurs, the new key-value pair is simply added to the list for that bucket. To find a key, you first hash to find the correct bucket, and then you traverse the linked list. This is a very common strategy, especially for on-disk indexes, as it keeps colliding elements physically grouped together.
2.  **Open Addressing:** Instead of creating an external data structure, this strategy resolves collisions by finding another *open* slot *within the hash table array itself*. If `hash(key)` points to a bucket that is already occupied, we "probe" the table according to a deterministic sequence until we find an empty bucket.

BuzzDB, in its transition to a custom index, adopts the open addressing strategy. When we attempt to insert a key and find the target bucket full, we don't build a linked list. Instead, we check the next bucket, and the next, and so on, until an empty slot is found. The entire index is contained within that single array of buckets.

The main advantage of open addressing is that it avoids the overhead of pointers and separate memory allocations required for linked lists. This can lead to better cache performance, as the probed buckets are often located close to each other in memory. However, it introduces its own set of complexities. The table can become completely full, refusing further insertions. Deletions are more complicated. And most importantly, the performance of the index becomes highly dependent on the *probe sequence*—the algorithm used to find the next available slot.

### From Linear to Quadratic Probing

The simplest probe sequence is called **linear probing**. If bucket `i` is occupied, we simply try `i+1`, then `i+2`, `i+3`, and so on, wrapping around to the beginning of the array if we reach the end. This is exactly the approach taken in version v025 of BuzzDB.

Let's examine the [`insertOrUpdate` (lines 515-531)](#ch8-hashindex-insertorupdate-515-536) method from this version.

The key line is `index = (index + 1) % capacity;`. This implements the linear probe. If the initial `index` calculated by `hashFunction(key)` is occupied by a *different* key, the loop continues, and the next `index` checked is one position over. This process repeats until an empty slot is found, the key itself is found (for an update), or we circle the entire table and arrive back at `originalIndex`, which indicates the table is full.

While simple to implement, linear probing suffers from a serious performance problem known as **primary clustering**. When a collision occurs, the colliding element is placed in the next available slot. This makes that next slot unavailable, increasing the "search path" for any key that hashes to either the original or the newly occupied slot. In effect, occupied slots start to clump together into long runs. As these clusters grow, the average number of probes required to find an empty slot or an existing key also grows, degrading performance from O(1) toward O(N). It's a "rich get richer" problem: a collision in a cluster makes the cluster bigger, which in turn makes future collisions in that area even more likely.

The following figure illustrates how primary clustering develops with linear probing.

```
          Linear Probing (capacity = 12)

Initial State:
Index: | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
Value: |   |   |   |   |   |   |   |   |   |   |    |    |

1. Insert key K1 (hash=4)
Index: | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
Value: |   |   |   |   |K1 |   |   |   |   |   |    |    |

2. Insert key K2 (hash=4) -> Collision! Probe to 5.
Index: | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
Value: |   |   |   |   |K1 |K2 |   |   |   |   |    |    |

3. Insert key K3 (hash=5) -> Collision! Probe to 6.
Index: | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
Value: |   |   |   |   |K1 |K2 |K3 |   |   |   |    |    |

4. Insert key K4 (hash=4) -> Collision! Probe to 5, 6, then 7.
Index: | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
Value: |   |   |   |   |K1 |K2 |K3 |K4 |   |   |    |    |

A cluster of 4 items has formed. Any new key hashing to 4, 5, 6, or 7
will require multiple probes and extend the cluster further.
```

To mitigate primary clustering, we need a probe sequence that jumps farther away from the initial collision point. This is the motivation for **quadratic probing**, which BuzzDB adopts in a later version. Instead of checking `i+1`, `i+2`, `i+3`, etc., quadratic probing checks `i + 1^2`, `i + 2^2`, `i + 3^2`, and so on. The step size increases quadratically with each probe.

The probe sequence for a key `k` becomes:
- 1st probe: `hash(k) % capacity`
- 2nd probe: `(hash(k) + 1) % capacity`
- 3rd probe: `(hash(k) + 4) % capacity`
- 4th probe: `(hash(k) + 9) % capacity`
- ...
- i-th probe: `(hash(k) + (i-1)^2) % capacity`

Let's see how the `insertOrUpdate` logic changes to implement this. The v031 version of BuzzDB modifies the probing loop:

```cpp
// Based on sp.v31-quadratic-probing
void insertOrUpdate(int key, int value) {
    size_t originalIndex = hashFunction(key);
    size_t index = originalIndex;
    bool inserted = false;

    for (size_t i = 0; i < capacity; ++i) {
        index = (originalIndex + i * i) % capacity; // Quadratic probing step

        if (!hashTable[index] || !hashTable[index]->exists) {
            hashTable[index] = HashEntry{key, value, true};
            inserted = true;
            break;
        } else if (hashTable[index]->key == key) {
            hashTable[index]->value += value;
            inserted = true;
            break;
        }
    }
    // ...
}
```

The core change is `index = (originalIndex + i * i) % capacity;`. Instead of a simple increment, we now calculate the new index based on the square of the probe attempt number, `i`.

Let's replay our previous insertion scenario with quadratic probing:

```
          Quadratic Probing (capacity = 12)

Initial State:
Index: | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
Value: |   |   |   |   |   |   |   |   |   |   |    |    |

1. Insert key K1 (hash=4)
Index: | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
Value: |   |   |   |   |K1 |   |   |   |   |   |    |    |

2. Insert key K2 (hash=4) -> Collision! Probe to 4 + 1^2 = 5.
Index: | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
Value: |   |   |   |   |K1 |K2 |   |   |   |   |    |    |

3. Insert key K3 (hash=5) -> Collision! Probe to 5 + 1^2 = 6.
Index: | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
Value: |   |   |   |   |K1 |K2 |K3 |   |   |   |    |    |

4. Insert key K4 (hash=4) -> Collision! Probe to 4+1^2=5 (taken), then 4+2^2=8.
Index: | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
Value: |   |   |   |   |K1 |K2 |K3 |   |K4 |   |    |    |

The keys are now spread out. K4, which also hashed to 4, was placed
at index 8, leaving index 7 free and breaking up the cluster.
```

By taking these larger steps, quadratic probing effectively breaks up the long clusters formed by linear probing, leading to better performance as the table fills up. It's not a perfect solution—it can suffer from a more subtle problem called *secondary clustering*, where all keys that initially hash to the same bucket will follow the exact same probe sequence. However, it is a significant improvement over linear probing and a common choice for open-addressing hash tables.

### The Cost of Deletion

We have a way to insert keys and a way to find them by retracing the same probe sequence used at insertion time. But what happens when we need to delete a key? In an open-addressing scheme, this is surprisingly tricky.

Consider a simple scenario with linear probing.
1.  We insert key `A`, which hashes to index 10. It is placed in `hashTable[10]`.
2.  We insert key `B`, which also hashes to index 10. A collision occurs. Linear probing places `B` in the next available slot, `hashTable[11]`.
3.  Now, we want to look up key `B`. We compute `hash(B) = 10`. We check `hashTable[10]`, but find key `A`. Since this is not `B` and the slot is not empty, we continue probing. We check `hashTable[11]`, find key `B`, and the lookup succeeds. The chain of occupied slots was essential for finding `B`.

What happens if we now delete key `A`? The naive approach would be to simply empty `hashTable[10]`. If we do that and then try to look up key `B` again, our lookup algorithm will fail:
1.  Compute `hash(B) = 10`.
2.  Check `hashTable[10]`. It is now empty.
3.  The lookup algorithm concludes that since the initial bucket is empty, key `B` must not be in the table. It returns "not found," which is incorrect.

We have broken the probe chain that `B` relies on. Simply emptying a slot is not an option.

To solve this, we need a way to mark a slot as "deleted" without making it appear "empty" to the lookup algorithm. This is the purpose of the `exists` flag in BuzzDB's `HashEntry` struct. Instead of a bucket being either "full" or "empty," it can now be in one of three states:
1.  **Empty:** The slot has never been used (represented by `std::optional` containing no value). A lookup stops here. An insertion can use this slot.
2.  **Occupied:** The slot contains a live key-value pair (`exists == true`). An insert-or-update changes the value if the key matches and probes past it otherwise.
3.  **Tombstone:** The slot used to hold a key (`exists == false`). A lookup must *continue probing*. An insertion can remember this slot for later.

Why wait? Take a look at the shortcut in BuzzDB's [`insertOrUpdate` (lines 521-522)](#ch8-hashindex-insertorupdate-515-536).

Imagine that two keys follow the same probe sequence. We delete the first by clearing its `exists` flag, then call `insertOrUpdate` for the second. The code stops at the tombstone and inserts a second copy of a key that's sitting just a probe away. v025 doesn't expose a deletion operation yet, so it's easy to miss the problem.

To support deletion, remember the first tombstone and keep looking. If we find the key, update it where it lives. Only when we know it's absent do we go back and use the vacant slot. Lookups and insertions must follow the same probe sequence, of course. As tombstones accumulate, a search has to walk past more and more of them, a good reason to rebuild the table occasionally.

This brings us to the fundamental limitation of the static hash index we have built. Its fixed capacity is its Achilles' heel. As data grows, performance degrades due to an increasing number of collisions, and eventually, the table becomes completely full. The accumulation of tombstones only accelerates this process. To build an index that can gracefully handle a growing dataset, we must move beyond a fixed-size array and explore the world of dynamic hashing.

---

#### Check Your Understanding

1.  **Primary Clustering:** Using the linear probing figure as a model, assume a hash table with `capacity = 12`. Show the state of the table after inserting keys with the following hash values in order: 7, 8, 6, 7. Explain why the final insertion of 7 required more than two probes.
2.  **Tombstone Problem:** Imagine a hash table using quadratic probing. Key `K1` hashes to index 3. Key `K2` also hashes to index 3 and is placed at index 4 (`3 + 1^2`). Key `K3` also hashes to index 3 and is placed at index 7 (`3 + 2^2`). If you now delete `K2` by creating a tombstone at index 4, trace the exact steps (indices checked) required to look up `K3`.
3.  **Design Trade-offs:** Why might a developer choose open addressing with quadratic probing for an in-memory cache, but choose separate chaining for a disk-based database index? Consider memory locality and the cost of insertions when the table is nearly full.

## Performance, Strengths, and Weaknesses

In the previous section, we constructed a complete, working hash index from first principles. The core idea was seductively simple: use a hash function to transform a key into an array index, giving us a direct path to our data. This process promised the holy grail of data retrieval performance: constant-time, or O(1), lookups. In theory, it shouldn't matter if our table holds a hundred records or a hundred million; the time to find any single record should remain the same.

This is a powerful promise, and for a specific class of database queries, it holds true. However, no data structure is a silver bullet. The design choices that make a hash index incredibly fast for one operation can make it punishingly slow for another. Its strengths are sharp, but its weaknesses are just as pronounced. A skilled database designer, much like a skilled carpenter, knows which tool to use for which job. Simply knowing that a hammer is good for nails isn't enough; you must also know not to use it on a screw.

In this section, we will move from theory to practice. We will analyze the performance of our BuzzDB `HashIndex` implementation under different workloads, using its source code as our ground truth. We will celebrate its primary strength—fast point queries—and then confront its Achilles' heel: range queries. Finally, we will examine a critical limitation baked into our simple design—a fixed capacity—that reveals why this implementation, while instructive, is not yet ready for a production database system. This analysis will not only solidify our understanding of hash indexes but also build the case for the more complex and versatile index structures we will encounter in later chapters.

Source excerpts:

#### `HashIndex` in `31-buzzdb.cpp:519-561` <a id="ch8-hashindex-519-561"></a>

An excerpt from the HashIndex class from v031. It uses a static C-style array, a simple modulo hash function, and quadratic probing for collision resolution. This is the primary implementation analyzed in the chapter.

```cpp {520,538,547,557}
519	    void insertOrUpdate(int key, int value) {
520	        size_t index = hashFunction(key);
521	        size_t originalIndex = index;
522	        bool inserted = false;
523	        int i = 0; // Attempt counter
524	
525	        do {
526	            if (!hashTable[index].exists) {
527	                hashTable[index] = HashEntry(key, value, true);
528	                hashTable[index].position = index;
529	                inserted = true;
530	                break;
531	            } else if (hashTable[index].key == key) {
532	                hashTable[index].value += value;
533	                hashTable[index].position = index;
534	                inserted = true;
535	                break;
536	            }
537	            i++;
538	            index = (originalIndex + i*i) % capacity; // Quadratic probing
539	        } while (index != originalIndex && !inserted);
540	
541	        if (!inserted) {
542	            std::cerr << "HashTable is full or cannot insert key: " << key << std::endl;
543	        }
544	    }
545	
546	   int getValue(int key) const {
547	        size_t index = hashFunction(key);
548	        size_t originalIndex = index;
549	
550	        do {
551	            if (hashTable[index].exists && hashTable[index].key == key) {
552	                return hashTable[index].value;
553	            }
554	            if (!hashTable[index].exists) {
555	                break; // Stop if we find a slot that has never been used
556	            }
557	            index = (index + 1) % capacity;
558	        } while (index != originalIndex);
559	
560	        return -1; // Key not found
561	    }
```

#### `HashIndex::rangeQuery` in `31-buzzdb.cpp:563-574` <a id="ch8-hashindex-rangequery-563-574"></a>

The rangeQuery method and its accompanying comment, which explicitly demonstrate the O(N) cost of performing a range scan on a hash index, highlighting a key weakness.

```cpp {568-569}
563	    // This method is not efficient for range queries 
564	    // as this is an unordered index
565	    // but is included for comparison
566	    std::vector<int> rangeQuery(int lowerBound, int upperBound) const {
567	        std::vector<int> values;
568	        for (size_t i = 0; i < capacity; ++i) {
569	            if (hashTable[i].exists && hashTable[i].key >= lowerBound && hashTable[i].key <= upperBound) {
570	                values.push_back(hashTable[i].value);
571	            }
572	        }
573	        return values;
574	    }
```

### The Payoff: O(1) Point Queries

The classic use case for a hash index is the point query, also known as an equality query. This is any query that seeks a single record based on a key's exact value. In SQL, this is the bread and butter of many applications:

```sql
SELECT balance FROM accounts WHERE account_id = 90210;
SELECT email FROM users WHERE username = 'ada_lovelace';
```

In these scenarios, the application isn't interested in records that are "near" the key; it wants one specific record, and it wants it now. This is where our `HashIndex` is designed to shine. Let's examine the [`getValue` (lines 546-560)](#ch8-hashindex-519-561) method in BuzzDB to see precisely how it achieves this speed.

The workflow is a direct translation of our hashing theory.
1.  **Compute the Hash:** The first step, `size_t index = hashFunction(key);`, is the magic leap. The hash function `key % capacity` instantly converts the search key into a potential array index. This is a single, fast integer operation.
2.  **Check the Slot:** The `do-while` loop begins by checking the target slot. The ideal, no-collision scenario is that the record is right where we expect it. The condition `hashTable[index].exists && hashTable[index].key == key` verifies that the slot is occupied and that it contains the key we're actually looking for (to guard against hash collisions). If it's a match, we return the value immediately.
3.  **Handle Collisions:** If the slot is occupied by a *different* key, we must probe for our target. The line `index = (index + 1) % capacity;` advances our search to the next slot in the array, wrapping around to the beginning if necessary. The loop continues until we either find our key, hit an empty slot (which means our key was never inserted), or circle back to our starting point (which means the table is full and doesn't contain our key).

Assuming a good hash function and a table that isn't too full (a low "load factor"), the number of probes will be very small. If the load factor is 50%, we expect to find our item in just a few hops. The crucial insight is that this number of hops depends on the local "crowding" around the target index, not the total number of items, *N*, in the table. This independence from *N* is what earns the hash index its average-case O(1) time complexity for lookups.

#### A Wrinkle in the Implementation: Mismatched Probing

A careful reader might spot a subtle but critical bug in the BuzzDB implementation. To find a key that collided upon insertion, the lookup process must retrace the *exact same path* used to place it. Let's compare the probing logic in `insertOrUpdate` with `getValue`.

-   **`insertOrUpdate` Probing:** `index = (originalIndex + i*i) % capacity;`
-   **`getValue` Probing:** `index = (index + 1) % capacity;`

The insertion method uses **quadratic probing**, where the step size increases with the square of the attempt number (`i*i`). The lookup method, however, uses **linear probing**, advancing one slot at a time. This mismatch is a fatal flaw.

Let's trace an example. Assume `capacity = 10`.
1.  `insertOrUpdate(5, 100)`: `hash(5)` is `5 % 10 = 5`. Slot 5 is empty. Key 5 is placed at index 5.
2.  `insertOrUpdate(15, 200)`: `hash(15)` is `15 % 10 = 5`. Slot 5 is occupied. This is a collision.
    -   Attempt `i=1`: The next index is `(5 + 1*1) % 10 = 6`. Assume slot 6 is empty. Key 15 is placed at index 6.
3.  Now, let's call `getValue(15)`:
    -   `hash(15)` is `15 % 10 = 5`.
    -   The code checks `hashTable[5]`. It finds key 5, not 15.
    -   It probes to the next slot using its linear strategy: `index = (5 + 1) % 10 = 6`.
    -   It checks `hashTable[6]`. It finds key 15. Success!

In this specific case, it worked. But what if slot 6 were also occupied?
1.  `insertOrUpdate(5, 100)` at index 5.
2.  `insertOrUpdate(25, 300)` at index 5, collides. Let's say we place it at index 6 via some other insertion.
3.  `insertOrUpdate(15, 200)` at index 5, collides.
    -   Attempt `i=1`: `(5 + 1*1) % 10 = 6`. Slot 6 is occupied.
    -   Attempt `i=2`: `(5 + 2*2) % 10 = 9`. Assume slot 9 is empty. Key 15 is placed at index 9.
4.  Now, let's call `getValue(15)`:
    -   `hash(15)` is `5`. The code checks index 5. Not a match.
    -   Linear probe to index 6. Not a match.
    -   Linear probe to index 7. Let's assume it's empty. The `if (!hashTable[index].exists)` condition becomes true, and the loop terminates, incorrectly returning -1. The lookup failed because it followed the path 5 -> 6 -> 7, while the insertion placed the key along the path 5 -> 6 -> 9.

This bug highlights a crucial rule of hash table implementation: the collision resolution strategy must be identical for both insertion and retrieval. If we were to fix `getValue` to use the same quadratic probing as `insertOrUpdate`, the O(1) promise would be restored.

### The Achilles' Heel: Range Queries

The very mechanism that gives hash indexes their O(1) lookup power—the hash function—is also the source of their greatest weakness. A good hash function is designed to be pseudo-random. It takes similar keys (e.g., 100, 101, 102) and scatters them across the array to avoid collisions. Key 100 might land in slot 0, key 101 in slot 1, and key 102 in slot 2 if `capacity` is 100. But if `capacity` is 97 (a prime number, often chosen to improve hash distribution), key 100 lands in slot 3, 101 in slot 4, and 102 in slot 5. If `capacity` is 101, they land in slots 99, 0, and 1. The placement is chaotic and unpredictable without re-computing the hash for every key.

This scattering effect is catastrophic for range queries, which are fundamental to many database workloads:

```sql
SELECT * FROM sales WHERE sale_amount BETWEEN 100.00 AND 500.00;
SELECT * FROM events WHERE event_timestamp BETWEEN '2023-01-01' AND '2023-01-31';
```

These queries rely on the idea of "locality"—that keys with similar values are stored near each other. A hash index deliberately and violently destroys this locality. To find all keys between a `lowerBound` and an `upperBound`, the index has no shortcuts. It cannot jump to the start of the range and scan forward. The keys could be anywhere. The only possible algorithm is to visit every single bucket in the hash table, inspect the key, and check if it falls within the desired range.

BuzzDB's [`rangeQuery` (lines 563-574)](#ch8-hashindex-rangequery-563-574) method demonstrates this unfortunate reality with stark clarity.

The code speaks for itself. It is a single `for` loop that iterates from `i = 0` to `capacity`. There is no hashing, no clever jumping. It is a brute-force, linear scan of the entire index structure. The time complexity is therefore O(capacity), which is proportional to the maximum number of records the table can hold, *N*. For a large table, this is no better—and often worse—than simply scanning the original data file from beginning to end. It can be worse because the memory access pattern of jumping from bucket to bucket can be more random than a sequential file read, leading to poor CPU cache performance.

Let's place the core logic of `getValue` and `rangeQuery` side-by-side to visualize this fundamental difference in strategy.

| `getValue(key)` (Point Query) | `rangeQuery(low, high)` (Range Query) |
| :--- | :--- |
| `index = hashFunction(key);` | `for (size_t i = 0; i < capacity; ++i)` |
| `do { ... } while (index != originalIndex);` | `{ ... }` |
| **Strategy:** Direct jump, followed by a short, localized search. | **Strategy:** Exhaustive, linear scan of the entire data structure. |
| **Complexity:** O(1) | **Complexity:** O(N) |

This comparison is the central trade-off of the hash index. It sacrifices all notion of order to gain incredible speed on one type of query. If your application's query workload consists almost entirely of point queries, a hash index is an excellent choice. If the workload includes even a moderate number of range queries, a hash index becomes a performance liability.

### Hash Index vs. B+ Tree: The Big Picture

The severe limitation of hash indexes for range queries begs the question: what is the alternative? The most common and versatile indexing structure used in modern databases is the B+ Tree, which we will explore in detail in the next chapter.

Unlike a hash index, a B+ Tree is an ordered data structure. It maintains its keys in sorted order, much like a balanced binary search tree, but optimized for disk-based storage. This fundamental difference in design leads to a completely different performance profile. While we won't delve into the implementation details here, we can conceptually compare the trade-offs between the two structures.

The following table summarizes the average-case performance of hash indexes and B+ trees for common database operations. Here, *N* is the number of items in the index, and *k* is the number of items returned by a query.

| Operation | Hash Index (Average Case) | B+ Tree (Average Case) | Notes |
| :--- | :--- | :--- | :--- |
| **Point Query** | **O(1)** | O(log N) | A hash index computes the location directly. A B+ tree must traverse from the root to a leaf, taking logarithmic time. For pure point queries, the hash index is theoretically faster. |
| **Range Query** | **O(N)** | **O(log N + k)** | The B+ tree is vastly superior. It performs one O(log N) search to find the start of the range, then scans sequentially through the *k* matching items at the leaf level. |
| **Sorted Scan** | O(N log N) | **O(N)** | To get sorted data from a hash index, you must extract all *N* items and sort them externally. A B+ tree's leaf nodes are linked, allowing for a simple, efficient O(N) traversal in sorted order. |
| **Insertion** | **O(1)** | O(log N) | Both are extremely fast. The cost for a B+ tree involves a search to the appropriate leaf page. The cost for a hash index involves a hash and handling potential collisions. |
| **Deletion** | **O(1)** | O(log N) | Similar to insertion, both structures are highly efficient at removing items. |

This table makes the choice clear. The hash index is a specialized tool, a drag racer optimized for a single, straight track: equality lookups. The B+ Tree is the all-terrain vehicle. It is very good at point queries (though not theoretically as fast as a hash index), and it excels at range queries and sorted scans, which are impossible for a hash index to perform efficiently. This versatility is why the B+ tree is the default index type in most relational database systems.

### The Static Ceiling: What Happens When the Table Fills Up?

We've analyzed the performance of our `HashIndex` for different query types, but there is one final, practical limitation lurking in our implementation: it cannot grow. This is a defining characteristic of a *static* hash index.

Look closely at the class definition (see [`HashIndex`, lines 504-505](#ch8-hashindex-489-544)).

The `capacity` is a compile-time constant set to 100. The `hashTable` is a C-style array with its size fixed at compile time. This design has a simple and brutal consequence: our index can hold at most 100 entries. For a toy database, this is fine. For any real-world application, it's a non-starter.

The problem is more subtle than just the hard limit. As the number of inserted items approaches the capacity, the index's performance degrades sharply. The **load factor**, defined as the ratio of filled slots to total capacity ( `load_factor = n / capacity` ), is the key metric here. As the load factor increases:
-   The probability of a collision on any given insert skyrockets.
-   The length of probe chains (the sequence of hops needed to find an empty slot) grows longer and longer.
-   The "constant time" O(1) performance of insertions and lookups begins to decay toward O(N), as a single operation might have to scan a large portion of the table to find its target or an empty slot.

Eventually, we hit the wall. The `insertOrUpdate` method includes logic to handle the case where it cannot find a place for a new key, either because the table is literally full or because the quadratic probing sequence has failed to find an open slot after cycling through the table (see [`HashIndex`, lines 541-543](#ch8-hashindex-519-561)).

This is the index throwing its hands up in defeat. It prints an error message and discards the data. A real database cannot simply refuse to store data after an arbitrary limit is reached.

This "static ceiling" is the primary motivation for the development of *dynamic hashing* schemes. Techniques like Extendible Hashing and Linear Hashing create hash indexes that can grow and shrink gracefully as data is added and removed. They do this by incrementally splitting buckets or reorganizing the table, ensuring that the load factor stays within a healthy range and that the O(1) performance characteristics are maintained. While the implementation of these dynamic schemes is more complex, they are essential for building robust, industrial-strength hash indexes. Our static implementation has taken us far, but its inability to grow is the final clue that our journey is not yet complete.

---

### Check Your Understanding

1.  **Probing Mismatch:** The BuzzDB `HashIndex` uses quadratic probing for inserts but linear probing for lookups. Describe a sequence of three key insertions into an empty `HashIndex` with `capacity = 10` that will cause `getValue(k)` to fail for a key `k` that is actually present in the table. Explain exactly which step of the `getValue` logic causes the incorrect result.

2.  **Choosing the Right Index:** You are designing a database for an e-commerce site. For each of the following queries on the `products` table, would you recommend a hash index or a B+ tree index on the `category` column? Justify your answer.
    a. `SELECT * FROM products WHERE category = 'electronics';`
    b. `SELECT * FROM products WHERE category > 'books' AND category < 'games';`
    c. `SELECT category, COUNT(*) FROM products GROUP BY category;` (Hint: How might the database execute a `GROUP BY`?)

3.  **Load Factor and Performance:** A hash index with a capacity of 1,000,000 uses a simple modulo hash function. After inserting 750,000 records with randomly distributed keys, what is the load factor? What is the approximate probability that the next key inserted will cause a collision (i.e., will hash to an already-occupied slot)? How would you expect the performance of an insert to change if the load factor were 0.25 instead?

## Breaking the Ceiling: Dynamic Hashing Schemes

In the previous section, we built a complete and functional hash index. Its performance is impressive, offering the potential for constant-time O(1) lookups, a significant achievement in data retrieval. By using a hash function to map a key directly to an array slot, we created a shortcut to our data, bypassing the slow, sequential scans required by simpler storage methods. For a known, fixed set of data, this approach is nearly perfect.

However, real-world databases are rarely static. They are living systems that grow and change. New customers sign up, new orders are placed, and new events are logged every second. This relentless growth exposes a critical vulnerability in our simple design. Consider the [`HashIndex` (lines 504-505)](#ch8-hashindex-489-544) implementation in BuzzDB.

The index has a hard-coded capacity of 100 entries. This number is compiled into the program. What happens when we try to insert the 101st unique key? The `insertOrUpdate` method searches for an open slot using quadratic probing, but if the table is full, its search will eventually circle back to its starting point without finding a place to land. At that point, it gives up:

Source excerpts:

#### `HashIndex` in `31-buzzdb.cpp:489-544` <a id="ch8-hashindex-489-544"></a>

An excerpt from the HashIndex class from v031. It uses a static C-style array, a simple modulo hash function, and quadratic probing for collision resolution. This is the primary implementation analyzed in the chapter.

```cpp {504-505,541-543}
489	class HashIndex {
490	private:
491	    struct HashEntry {
492	        int key;
493	        int value;
494	        int position; // Final position within the array
495	        bool exists; // Flag to check if entry exists
496	
497	        // Default constructor
498	        HashEntry() : key(0), value(0), position(-1), exists(false) {}
499	
500	        // Constructor for initializing with key, value, and exists flag
501	        HashEntry(int k, int v, int pos) : key(k), value(v), position(pos), exists(true) {}    
502	    };
503	
504	    static const size_t capacity = 100; // Hard-coded capacity
505	    HashEntry hashTable[capacity]; // Static-sized array
506	
507	    size_t hashFunction(int key) const {
508	        return key % capacity; // Simple modulo hash function
    ...
519	    void insertOrUpdate(int key, int value) {
520	        size_t index = hashFunction(key);
521	        size_t originalIndex = index;
522	        bool inserted = false;
523	        int i = 0; // Attempt counter
    ...
538	            index = (originalIndex + i*i) % capacity; // Quadratic probing
539	        } while (index != originalIndex && !inserted);
540	
541	        if (!inserted) {
542	            std::cerr << "HashTable is full or cannot insert key: " << key << std::endl;
543	        }
544	    }
```

The index simply prints an error message and rejects the new data. For a toy database, this might be acceptable. For any real application, it's a catastrophic failure. The database's primary job is to store data reliably, and an index that can't grow is an index with a built-in expiration date. This fixed-size limitation is the "ceiling" we must break.

### The Problem: Expensive Rehashing

The most direct solution to a full hash table is to make a bigger one. When the table's load factor—the ratio of filled slots to total capacity—reaches a certain threshold (e.g., 75%), we can perform an operation called **rehashing** or **resizing**.

The process is conceptually simple but computationally brutal:
1.  **Allocate a New Table:** Create a new, larger array for the hash table, typically double the original size. If our original capacity was 100, the new one would be 200.
2.  **Iterate and Re-Insert:** Traverse every single entry in the old table. For each entry, you cannot simply copy it to the same position in the new table. The hash function itself is tied to the table's capacity. In BuzzDB, our function is `key % capacity`. Since `capacity` has changed from 100 to 200, the result of the hash function will be different for most keys. We must re-calculate the hash for every key using the new capacity.
3.  **Resolve New Collisions:** As we insert each re-hashed key into the new table, we must handle any collisions that arise in this new, larger space.
4.  **Deallocate the Old Table:** Once all entries have been migrated, we can free the memory used by the original, smaller table.

While this process works, it imposes a tremendous performance penalty. Rehashing is a "stop-the-world" event. While the entire table is being rebuilt, the index is in an inconsistent state and cannot safely handle any other operations. All incoming lookups, inserts, and deletes must be blocked until the migration is complete. For a small table with 100 entries, this might be imperceptible. For a production database index with millions or billions of records, this pause could last for many seconds or even minutes. Such a long, blocking operation is unacceptable for systems that require high availability.

The challenge, then, is to find a way for a hash index to grow incrementally, one small piece at a time, without ever needing to halt operations to rebuild the entire structure from scratch. This need gave rise to several **dynamic hashing** schemes.

### Extendible Hashing: Growing with a Directory

Extendible hashing is a clever technique that allows a hash index to grow gracefully by adding a layer of indirection between the hash value and the data buckets. Instead of a single, monolithic array, it uses two main components:

*   **Buckets:** These are fixed-size pages (analogous to blocks on disk) that store the actual `(key, value)` pairs. When a bucket is full, it splits into two.
*   **Directory:** This is an in-memory array of pointers to the buckets. The crucial idea is that the directory can grow and shrink independently of the buckets.

To manage this structure, extendible hashing uses two key concepts: a **global depth** and a **local depth**.

*   **Global Depth (d):** This integer determines the size of the directory, which is always a power of two: `directory_size = 2^d`. The global depth tells us how many of the leading bits from a key's hash value to use as an index into the directory.
*   **Local Depth (d'):** Each bucket has its own local depth. This integer specifies how many leading bits of a hash value are shared by all keys currently in that bucket. The local depth of a bucket can never exceed the global depth (`d' <= d`).

Let's trace a lookup. To find a key, we first compute its hash value and look at the first `d` (the global depth) bits. This binary value gives us an index into the directory. We follow the pointer at that index to land on the correct bucket. Then, we search for the key within that bucket.

The magic happens during an insertion that causes a bucket to overflow.

1.  **If the bucket's local depth `d'` is less than the global depth `d`:** This is the easy case. We don't need to resize the directory.
    *   We allocate a new, empty bucket.
    *   We increment the local depth of both the old bucket and the new one (to `d' + 1`).
    *   We redistribute the entries from the full (old) bucket between the two, using the newly significant `(d' + 1)`-th bit of each key's hash to decide which bucket it belongs to.
    *   Finally, we update the pointers in the directory. Some of the pointers that previously pointed to the old bucket will now be updated to point to the new one.

2.  **If the bucket's local depth `d'` is equal to the global depth `d`:** This is the case that forces the index to grow. There are not enough bits in the directory index to distinguish between the keys in the overflowing bucket.
    *   First, we double the size of the directory. We do this by incrementing the global depth `d` by one.
    *   Each entry in the old directory is duplicated in the new, larger directory. For example, the pointer at index `011` is copied to both `0011` and `1011` in the new directory.
    *   Now that the directory has grown, our overflowing bucket's local depth `d'` is once again less than the new global depth `d`. We are back in the easy case and can proceed with the split as described above.

The key insight is that multiple directory entries can point to the same bucket. This happens when a bucket's local depth is less than the global depth. This structure allows for localized splits without affecting the entire index.

Consider the following state of an extendible hash index:

```
  Global Depth d=2
+-----------+
| Directory |
+-----------+
|   00   ---|--> [Bucket A | d'=2] (keys with hash starting 00...)
|   01   ---|--> [Bucket B | d'=2] (keys with hash starting 01...)
|   10   ---|---+
+-----------+   |
|   11   ---|---+--> [Bucket C | d'=1] (keys with hash starting 1...)
+-----------+
```

Here, the global depth is 2, so the directory has `2^2 = 4` entries.
*   Buckets A and B have a local depth of 2. They are pointed to by a single directory entry each. If either of them overflows, the directory will have to double because their local depth equals the global depth.
*   Bucket C has a local depth of 1. All keys whose hash starts with a `1` are stored here. It is pointed to by two directory entries (`10` and `11`). If Bucket C overflows, we can perform an "easy" split. We would create a new Bucket D, set the local depth of both C and D to 2, and redistribute the keys. Keys starting with `10` would stay in C, and keys starting with `11` would move to D. The directory entry for `11` would be updated to point to D. The directory itself would not need to resize.

This scheme ensures that an insertion causes, at most, the splitting of one bucket and a potential doubling of the in-memory directory. The on-disk data files are modified incrementally, avoiding the massive "stop-the-world" rehash.

### Linear Hashing: Growing without a Directory

While extendible hashing solves the massive rehash problem, its directory can become a liability. If data is highly skewed, a few popular hash prefixes can cause the directory to double repeatedly, consuming a large amount of memory even if the total number of entries is small. Linear hashing is an alternative dynamic scheme that achieves incremental growth without requiring a directory at all.

The core idea of linear hashing is to expand the table in a more structured, predictable way. Instead of splitting the bucket that just overflowed, we split buckets in a fixed, round-robin order. This is managed with a few key components:

*   **Buckets:** A contiguous, dynamically growing array of buckets.
*   **Split Pointer (`Next`):** A pointer that keeps track of the next bucket in the sequence that is due to be split. It starts at bucket 0.
*   **Level (`L`):** A counter representing the current "round" of splits. The number of buckets in the table at any time is related to the initial number of buckets (`N_0`) and the current level: `N = N_0 * 2^L + Next`.
*   **A Family of Hash Functions:** During a growth phase, two hash functions are active.
    *   `h_L(key) = key % (N_0 * 2^L)`
    *   `h_{L+1}(key) = key % (N_0 * 2^{L+1})`

An insertion proceeds as follows:
1.  Find the target bucket for the new key. The trick is figuring out which hash function to use. We first calculate `hash = h_L(key)`.
    *   If `hash` is greater than or equal to `Next`, it means this bucket has not yet been split in the current round. This is the correct bucket.
    *   If `hash` is less than `Next`, it means the original bucket at this location has *already* been split. The key might now belong in the original bucket or its new split-image. To find out, we must re-hash the key using `h_{L+1}(key)`.
2.  Insert the key into the determined bucket.
3.  If the insertion causes any bucket to overflow (not necessarily the one we just inserted into), we trigger a split. However, we don't split the overflowing bucket. Instead, we split the bucket pointed to by `Next`.
    *   Allocate a new bucket at the end of the table.
    *   Redistribute the entries from bucket `Next` between itself and the new bucket, using the `h_{L+1}` hash function to place them correctly.
    *   Increment the `Next` pointer.
4.  When `Next` has cycled through all of the buckets that existed at the start of the round (`N_0 * 2^L`), a full round of splitting is complete. We then increment the level `L` and reset `Next` to 0.

Let's visualize a system mid-round. Suppose we started with `N_0 = 4` buckets at `L=0`. Our hash functions are `h_0(k) = k % 4` and `h_1(k) = k % 8`. We have had one overflow trigger, so we have split bucket 0.

```
  Level L=0, Next=1
  h_0(k) = k % 4
  h_1(k) = k % 8

  [ Bucket 0 ]  (original, now holds keys with h_1(k)=0)
  [ Bucket 1 ]  <-- Next (next to be split)
  [ Bucket 2 ]
  [ Bucket 3 ]
  ------------
  [ Bucket 4 ]  (new, holds keys with h_1(k)=4, split from Bucket 0)
```

To look up a key, say `k=12`:
*   `h_0(12) = 12 % 4 = 0`.
*   Since `0 < Next` (which is 1), we know bucket 0 has already been split. We must re-hash.
*   `h_1(12) = 12 % 8 = 4`.
*   The key `12`, if it exists, will be in bucket 4.

To look up a key, say `k=7`:
*   `h_0(7) = 7 % 4 = 3`.
*   Since `3 >= Next` (which is 1), we know bucket 3 has not been split yet.
*   The key `7`, if it exists, will be in bucket 3.

Linear hashing's main advantage is its avoidance of a directory, which makes it more space-efficient and resilient to skewed data distributions. Its growth is smooth and predictable. The trade-off is a slightly more complex lookup logic and the fact that a bucket might overflow and require temporary overflow pages if it has to wait its turn in the splitting order.

### Why BuzzDB Keeps It Simple

After exploring these powerful and complex dynamic schemes, it's natural to ask why BuzzDB's `HashIndex` uses a simple, static array. The reason is pedagogical. BuzzDB is a teaching tool, and its primary goal is clarity. The static hash index is the perfect model for understanding the foundational principles of hashing without the added complexity of dynamic resizing logic.

By working with a fixed-size table, we are forced to focus on the core mechanics:
*   **Hash Functions:** How a key is converted to an index.
*   **Collisions:** The inevitable reality that different keys can map to the same index.
*   **Collision Resolution:** Strategies like linear or quadratic probing to find an open slot.
*   **Load Factor:** The critical relationship between table fullness and performance degradation.

The hard-coded `capacity` and the `HashTable is full` error message are not oversights; they are deliberate design choices. They create a clear and unavoidable "problem" that directly motivates the need for the very dynamic hashing schemes we've just discussed. The static index is the essential first step, the solid ground from which we can begin to appreciate the challenges of building a database index that can scale to handle real-world data loads. Production-grade systems almost universally employ dynamic hashing or other scalable structures like B-Trees (which we will explore in a later chapter), because they cannot afford to fail or to freeze. BuzzDB's simple index provides the "why" that justifies their complexity.

---

#### Check Your Understanding

1.  **Extendible Hashing:** An index has a global depth `d=4`. A bucket containing keys whose hashes all start with `101` is full. Its local depth is `d'=3`. If a new key with hash `101011...` is inserted, does the directory need to be resized? Why or why not?
2.  **Linear Hashing:** An index is in a round where `L=2` and the initial table size was `N_0=2`. The `Next` pointer is at 5. A new key is inserted, causing a bucket to overflow. Which bucket is split? What are the two hash functions, `h_L` and `h_{L+1}`, currently in use?
3.  **Design Trade-offs:** What is the primary advantage of linear hashing over extendible hashing? What is a potential disadvantage of the linear hashing approach to splitting?

## Advanced Topic: Hashing in a Concurrent World

In the previous section, we built a complete and functional hash index. Its performance is impressive, offering the potential for constant-time O(1) lookups, a significant achievement in data retrieval. By using a hash function to map a key directly to an array slot, we created a shortcut to our data, bypassing the slow, sequential scans required by simpler storage methods.

However, our implementation, like the core of BuzzDB, operates in a simplified, single-threaded world. Modern database systems are rarely so quiet. They are bustling hubs of activity, with dozens or even hundreds of concurrent threads all trying to read and write data simultaneously. This parallelism is the key to handling heavy workloads, but it introduces a new class of fantastically subtle bugs.

Imagine two client connections trying to insert new records at the same time. Thread A wants to insert key `k1`, and Thread B wants to insert key `k2`. By chance, the hash function maps both keys to the same empty slot, say index 137. Thread A computes the hash, checks `slots[137]`, and sees that it's empty. At that exact moment, before Thread A can write its data, the operating system pauses it and gives Thread B a turn. Thread B computes the same hash, also checks `slots[137]`, and also sees that it's empty. Thread B writes its data and finishes its operation. A moment later, the OS resumes Thread A, which, remembering that the slot was empty, proceeds to write its own data, overwriting Thread B's record completely. Thread B's data is lost forever, but the system reports both inserts as successful. This is a classic **race condition**, and it leads to silent data corruption.

Source excerpts:

#### `HashTable.__init__` in `hash_table_simulator.py:55-65` <a id="ch8-hashtable-init-55-65"></a>

The constructor of the simulated hash table, showing the setup for three different locking strategies: global, per-slot, and shared-per-slot. This grounds the discussion of concurrency control.

```python {59-64}
55	class HashTable:
56	    def __init__(self, num_slots, lock_type):
57	        self.data = [None] * num_slots
58	        self.lock_type = lock_type
59	        if lock_type == 'global':
60	            self.locks = SimulatedMutex()
61	        elif lock_type == 'per_slot':
62	            self.locks = [SimulatedMutex() for _ in range(num_slots)]
63	        elif lock_type == 'shared_per_slot':
64	            self.locks = [SimulatedSharedMutex() for _ in range(num_slots)]
65	
```

#### `SimulatedThread.step` in `hash_table_simulator.py:78-137` <a id="ch8-simulatedthread-step-78-137"></a>

The core logic of a simulated thread, which attempts to acquire locks, perform an action (insert/find), handle collisions by probing, and release locks. This provides a step-by-step model for concurrent hash table operations.

```python {88-94,99-102}
78	    def step(self, current_time):
79	
80	        op_type, key, value = self.operations[self.current_operation]
81	        index = (hash_key(key) + self.current_index) % len(self.hash_table.data)
82	        lock = self.hash_table.locks if self.hash_table.lock_type == 'global' else self.hash_table.locks[index]
83	
84	        # Set initial index first time operation runs
85	        if self.initial_indexes[self.current_operation] == -1:  
86	            self.initial_indexes[self.current_operation] = index
87	
88	        if self.action_state == 'lock':
89	            if self.hash_table.lock_type == 'shared_per_slot':
90	                result = lock.try_acquire_write(current_time) if op_type == 'insert' else lock.try_acquire_read(current_time)
91	                print(f"{self.thread_id}: Attempt to lock for {op_type} on slot {index} - {result}")
92	            elif self.hash_table.lock_type == 'per_slot':
93	                result = lock.try_acquire(current_time)
94	                print(f"{self.thread_id}: Attempt to lock slot {index} - {result}")
95	            else:                
96	                result = lock.try_acquire(current_time)
97	                print(f"{self.thread_id}: Attempt to lock table - {result}")
98	
99	            if result.startswith('acquired'):
100	                self.action_state = 'action'
101	            elif 'waiting' in result:
102	                self.current_index = (self.current_index) % len(self.hash_table.data)
103	
    ...
127	        elif self.action_state == 'unlock':
128	            if self.hash_table.lock_type == 'shared_per_slot':
129	                result = lock.release_write(current_time) if op_type == 'insert' else lock.release_read(current_time)
130	                print(f"{self.thread_id}: Released lock for {op_type} on slot {index} - {result}")
131	            elif self.hash_table.lock_type == 'per_slot':
132	                result = lock.release(current_time)
133	                print(f"{self.thread_id}: Released lock on slot {index} - {result}")
134	            else:
135	                result = lock.release(current_time)
136	                print(f"{self.thread_id}: Released lock on table - {result}")
137	
```

To prevent this chaos, we need a mechanism for coordination. We need a way for one thread to claim temporary, exclusive ownership of a resource—in this case, a hash table slot—to ensure it can complete its operation without interference. This mechanism is called a **lock**. The process of using locks to manage parallel access is a cornerstone of **concurrency control**, a topic we will explore in detail in later chapters. For now, we will use a Python simulator to investigate how different locking strategies can make our hash index safe for a concurrent world.

### Lock Granularity: From Global to Per-Bucket

The simplest way to prevent a race condition is to use a single, global lock for the entire hash table. Before any thread can perform any operation—insert, find, or delete—it must first acquire this one lock. If another thread already holds the lock, the new thread must wait. Once the first thread is finished, it releases the lock, allowing one of the waiting threads to proceed. This approach, often called a global mutex (for "mutual exclusion"), completely eliminates race conditions. It is simple to implement and easy to reason about: only one thing can happen at a time.

Our simulator models this strategy. When a `HashTable` is initialized with `lock_type = 'global'`, it creates a single lock object for the entire structure (see [`HashTable.__init__`, lines 59-60](#ch8-hashtable-init-55-65)).

When a simulated thread needs to perform an operation, it always targets this one object, regardless of which slot it wants to access (see [`SimulatedThread.step`, line 82](#ch8-simulatedthread-step-78-137)).

The problem with a global lock is that it serializes all operations, creating a performance bottleneck. It's like having a library with millions of books but only one librarian's desk. Even if you want a book from the history section and someone else wants a book from the science fiction section, you both have to get in the same line. The potential for parallelism is completely lost. If ten threads want to insert ten keys that all hash to different slots, they will still execute one by one, as if the system were single-threaded.

We can do better. The source of conflict isn't the entire table; it's a specific slot. If Thread A wants to access slot 137 and Thread B wants to access slot 862, there is no reason they shouldn't be able to proceed at the same time. This insight leads to a more refined strategy: **fine-grained locking**. Instead of one lock for the whole table, we can maintain one lock for each bucket or slot.

The simulator implements this with the [`'per_slot'` (lines 61-62)](#ch8-hashtable-init-55-65) lock type. During initialization, it creates a list of lock objects, one for each slot in the hash table.

Now, when a thread wants to access a slot, it attempts to acquire the specific lock associated with that slot's index. The `else` clause in the lock selection logic now comes into play, picking a lock from the list: `self.hash_table.locks[index]`. This dramatically increases the potential for concurrency. As long as threads are working on different slots, they can operate in parallel. A conflict only occurs when multiple threads attempt to access the same slot simultaneously, in which case one must wait for the other to release the slot-specific lock.

Let's trace a short simulation to see the difference. Consider a hash table with 10 slots and two threads, T1 and T2.
- T1 wants to insert key `k1`, which hashes to slot 3.
- T2 wants to insert key `k2`, which hashes to slot 8.

**Scenario 1: Global Lock**

| Time | Thread | Action | Log Output | State |
| :--- | :--- | :--- | :--- | :--- |
| 1 | T1 | Acquire Lock | `T1: Attempt to lock table - acquired` | T1 holds the global lock. |
| 1 | T2 | Acquire Lock | `T2: Attempt to lock table - waiting` | T2 is blocked, waiting for T1. |
| 2 | T1 | Insert `k1` | `T1: Inserted key k1 at slot 3` | `data[3] = k1`. |
| 3 | T1 | Release Lock | `T1: Released lock on table - success` | Global lock is free. |
| 3 | T2 | Acquire Lock | `T2: Attempt to lock table - acquired` | T2 now holds the global lock. |
| 4 | T2 | Insert `k2` | `T2: Inserted key k2 at slot 8` | `data[8] = k2`. |
| 5 | T2 | Release Lock | `T2: Released lock on table - success` | Global lock is free. |

In this scenario, the operations are serialized. T2 cannot even begin its work until T1 is completely finished, even though they are accessing unrelated parts of the data structure. The total time is effectively the sum of the individual operation times.

**Scenario 2: Per-Slot Locks**

| Time | Thread | Action | Log Output | State |
| :--- | :--- | :--- | :--- | :--- |
| 1 | T1 | Acquire Lock 3 | `T1: Attempt to lock slot 3 - acquired` | T1 holds the lock for slot 3. |
| 1 | T2 | Acquire Lock 8 | `T2: Attempt to lock slot 8 - acquired` | T2 holds the lock for slot 8. |
| 2 | T1 | Insert `k1` | `T1: Inserted key k1 at slot 3` | `data[3] = k1`. |
| 2 | T2 | Insert `k2` | `T2: Inserted key k2 at slot 8` | `data[8] = k2`. |
| 3 | T1 | Release Lock 3 | `T1: Released lock on slot 3 - success` | Lock for slot 3 is free. |
| 3 | T2 | Release Lock 8 | `T2: Released lock on slot 8 - success` | Lock for slot 8 is free. |

With per-slot locks, T1 and T2 acquire their respective locks and perform their insertions in parallel. The total time is closer to the maximum of the individual operation times, not their sum. This is a significant performance win. The trade-off is increased complexity and memory overhead; instead of one lock object, we now have thousands, one for each slot. For a high-performance index, this is almost always a worthwhile trade.

### Optimizing for Reads: Shared Locks

The per-slot locking strategy is a major improvement, but we can refine it further by considering the nature of database workloads. Most database applications have far more read operations (e.g., `SELECT` queries) than write operations (e.g., `INSERT`, `UPDATE`, `DELETE`). Our current `SimulatedMutex` is an **exclusive lock**: only one thread can hold it at a time, regardless of what it's doing. This is necessary for writers to prevent data corruption, but it's overly restrictive for readers. If ten threads all want to read the value in slot 5, there is no reason they can't all do so at the same time. Reading doesn't change the data, so readers don't conflict with other readers.

This observation leads to a more sophisticated type of lock: a **read-write lock**, also known as a shared-exclusive lock. Such a lock can be held in two modes:
1.  **Read Mode (Shared):** Multiple threads can acquire the lock in read mode simultaneously. This allows for high-concurrency reads.
2.  **Write Mode (Exclusive):** Only one thread can acquire the lock in write mode. To acquire it, the thread must wait until no other threads hold the lock in *any* mode (read or write).

Our simulator models this with the `'shared_per_slot'` lock type, which uses a [`SimulatedSharedMutex` (lines 63-64)](#ch8-hashtable-init-55-65) for each slot.

The thread's `step` logic now becomes more nuanced. Instead of a generic `try_acquire`, it must specify its intent. If the operation is an [`insert` (lines 89-91)](#ch8-simulatedthread-step-78-137), it attempts to get an exclusive write lock. If it's a `find`, it attempts to get a shared read lock.

Two readers looking for the same key can now use the slot together. A writer still needs it to itself. The lock has to keep track of the readers, and a fair implementation also needs a way to give a waiting writer a turn. Whether that extra work pays for itself depends on how often readers actually meet at a slot.

#### Check Your Understanding

1.  **Workload Performance:** Consider a workload that is 95% reads (`find` operations) and 5% writes (`insert` operations). The keys are distributed uniformly across all slots. Which locking strategy from the simulator (`'global'`, `'per_slot'`, or `'shared_per_slot'`) would you expect to perform best, and why? Which would perform worst?
2.  **Probing and Locking:** In the `step` method, the `unlock_and_relock` state is used to handle collisions during linear probing. A thread acquires a lock on a slot, finds it occupied by a different key, and must then check the next slot. Why is it critical for the thread to release the lock on the current slot before attempting to acquire a lock on the next one? What could go wrong if a thread held locks on multiple slots at once?

There's a small trap in the word *next* in linear probing. The next slot is a perfectly sensible place to continue looking for a key after a collision. Its occupant, though, might have almost any key at all.

## Key Terms

### Following a probe

**Home slot.** The first position a hash function chooses for a key. Equal keys must agree on a home; unrelated keys may share one.

**Collision.** Two distinct keys competing for the same home. A collision is a reason to compare keys, not a reason to combine their values.

**Linear probing.** Examining successive slots, wrapping at the end of the array. [`insertOrUpdate`](#ch8-hashindex-insertorupdate-515-536) remembers its starting position so a full table can't send it around forever.

**Tombstone.** A deletion marker through which a search must continue. A slot that has never held an entry can instead end an unsuccessful search.

### Growing a hash file

**Load factor.** The number of live entries divided by the number of slots in an open-addressed table. It doesn't tell us where long runs of occupied slots have formed.

**Global depth.** In extendible hashing, the number of hash bits used to address the directory.

**Local depth.** The number of those bits that distinguish one bucket. Several directory entries can point to the same bucket when its local depth is smaller.

## Exercises

### A collision at the end of the array

Start with seven empty slots numbered 0 through 6. Use the remainder modulo seven and the [linear probe loop](#ch8-hashindex-insertorupdate-515-536). Insert `(6, 5), (13, 8), (20, 2), (13, 4)` in order.

1. List the slots inspected by each call, including its final slot. Draw the table with the stored values.
2. How many slots would [the range loop](#ch8-hashindex-rangequery-563-574) inspect for the inclusive interval 12 through 14 in a table of this capacity?

### The tempting empty slot

In a separate linear-probing table, keys 2, 9, and 16 occupy slots 2, 3, and 4. All hash to 2. Delete 9, leaving a tombstone. Slot 5 has never been used.

1. Follow a lookup for 16 and a lookup for 23, which also hashes to 2. Where does each stop?
2. An update for 16 stops at the first reusable slot and inserts a second copy. Describe how to remember that slot without making this mistake.

### Two names for one bucket

An extendible hash file uses low-order bits and has global depth two. Entries `00` and `10` share a full bucket of local depth one holding keys 4 and 6. The other entries point elsewhere. Capacity is two keys per bucket.

1. Insert 8, splitting only as needed. Draw the affected directory entries and their contents.
2. Now insert 12. Which bits distinguish the overflowing keys, and when must the directory double?

## Recommended Papers

### Growing the directory

[Extendible Hashing: A Fast Access Method for Dynamic Files](https://doi.org/10.1145/320083.320092)

Ronald Fagin, Jurg Nievergelt, Nicholas Pippenger, and H. Raymond Strong. *ACM Transactions on Database Systems*, 1979.

Trace a split of a bucket whose local depth is less than the global depth. Which pointers change even though no directory entry is added?

### Splitting on a schedule

[Linear Hashing: A New Tool for File and Table Addressing](https://hackthology.com/pdfs/Litwin-1980-Linear_Hashing.pdf)

Witold Litwin. *VLDB*, 1980.

In linear hashing, can a full bucket cause a different bucket to split? Follow the split pointer and explain what happens to the overflow in the meantime.
