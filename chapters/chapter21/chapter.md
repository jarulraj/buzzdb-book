# Chapter 21: Lock Tables and Lock Modes

A lock manager keeps track of who may read or change a record. When a request conflicts with a lock already held, BuzzDB can turn it down or put the caller to sleep.

## The Problem of Uncontrolled Concurrency

Garcia's name is on seat `1A` for a few lines of C++.

The transaction called `booking` puts it there. Before that transaction decides whether to commit, a second one, `dependent`, comes along to confirm the hold. It checks the seat, sees Garcia, and fills in the corresponding entry in `holds`. Then `booking` aborts.

The order in which these operations run is called a **schedule**. In a **serial schedule**, one transaction finishes before the other starts. In either serial order here, `dependent` would find no booking to confirm. The trouble comes from slipping its read into the middle of `booking`.

There's a good reason to allow that kind of **concurrency** elsewhere. While one transaction waits for a page, another can use the CPU. We'd like the extra **throughput**, measured in transactions completed per second, without having to explain a hold for a seat that nobody booked.

#### `main` in `66-buzzdb.cpp:4229-4261` <a id="ch21-main-4229-4261"></a>

The v66 main driver demonstrates a dirty read, where one transaction reads uncommitted data from another. When the first transaction aborts, the second is left with inconsistent state, forcing a cascading abort. This motivates the need for concurrency control.

```cpp {4231,4236-4237,4247}
4229	
4230	    std::cout << "\nA booking transaction updates 1A but does not commit.\n";
4231	    auto booking = db.beginTransaction();
4232	    db.execute(booking, "UPDATE seats SET status = held WHERE seat_no = 1A");
4233	    db.execute(booking, "UPDATE seats SET customer = garcia WHERE seat_no = 1A");
4234	
4235	    std::cout << "\nA dependent transaction wants to confirm that booking by reading 1A.\n";
4236	    auto dependent = db.beginTransaction();
4237	    if (seatIsHeldFor(db, dependent, "1A", "garcia")) {
4238	        std::cout << "\nTxn " << dependent->id
4239	                  << " sees the dirty held/garcia state and inserts a matching hold.\n";
4240	        db.execute(dependent, "INSERT INTO holds VALUES (1, 1, garcia, open)");
4241	    } else {
4242	        std::cout << "\nTxn " << dependent->id
4243	                  << " sees no booking to confirm and skips INSERT INTO holds.\n";
4244	    }
4245	
4246	    std::cout << "\nThe booking transaction aborts.\n";
4247	    db.abort(booking);
4248	
4249	    std::cout << "\nIntermediate state after txn " << booking->id
4250	              << " aborts but before txn " << dependent->id
4251	              << " aborts:\n";
4252	    db.executeStatementsAndQueries({
4253	        "SELECT {*} FROM seats WHERE seat_no = 1A",
4254	        "SELECT {*} FROM holds",
4255	    });
4256	
4257	    std::cout << "\nThe seat is no longer booked, but the derived hold still exists.\n";
4258	    std::cout << "Because that hold depended on dirty data, txn "
4259	              << dependent->id << " must abort too.\n";
4260	    db.abort(dependent);
4261	
```

When transactions run concurrently without any rules governing their interaction, they can interfere with each other in ways that violate their isolation and corrupt the database. Imagine two transactions: T1 is booking a seat, and T2 is generating a report on seat availability.

| Time | Transaction T1 (Book Seat 1A) | Transaction T2 (Check Availability) |
|:----:|:------------------------------|:------------------------------------|
|  1   | `READ` seat 1A status (`open`)  |                                     |
|  2   | `WRITE` seat 1A status = `held` |                                     |
|  3   |                               | `READ` seat 1A status (`held`)      |
|  4   |                               | `READ` seat 1B status (`open`)      |
|  5   | `ABORT` (e.g., payment fails) |                                     |
|  6   |                               | `COMMIT` (report shows 1A is held)  |

In this schedule, T1 updates the status of seat 1A to `held` but has not yet committed its work. T2 then reads this new status and includes it in its report. But at time 5, T1 aborts. According to the principle of atomicity, all of T1's changes must be undone, as if they never happened. The status of seat 1A reverts to `open`. The database is now in a consistent state, but T2 has already finished its work based on information that was effectively an illusion. The final report is wrong; it claims a seat is held when it is, in fact, available. This is just one of several concurrency anomalies that can occur. To see a more damaging example in action, we can look at an early version of BuzzDB that has not yet implemented any concurrency control.

### Anatomy of a Dirty Read in BuzzDB

The most fundamental concurrency problem is the **dirty read**. A dirty read occurs when a transaction reads data that has been modified by another, uncommitted transaction. The data is considered "dirty" because it is provisional; it might be rolled back if the modifying transaction aborts. Acting on this dirty data can lead to incorrect calculations, flawed decisions, and a state of inconsistency that can be difficult to unravel.

The `main` function in an early version of BuzzDB (`66-buzzdb.cpp`) provides a perfect demonstration of this problem and its consequences. The code sets up a scenario with two tables, `seats` and `holds`, for an airline booking system. It then executes two transactions that interfere with each other, leading to data corruption that requires a second transaction to be aborted.

The scenario begins by loading the initial state of the database. Let's focus on seat `1A`, which starts as available:

```
Initial committed state of seat 1A:
+---------+--------+----------+
| seat_no | status | customer |
+---------+--------+----------+
| 1A      | open   |          |
+---------+--------+----------+
```

Next, a "booking" transaction begins. This transaction, let's call it T1, represents a customer attempting to reserve seat `1A`. It executes two [`UPDATE` (lines 4231-4233)](#ch21-main-4229-4261) statements.

After these operations, the data for seat `1A` in the database's memory has been changed. However, T1 has not yet committed. This new state—`status = held`, `customer = garcia`—is uncommitted and therefore "dirty."

Now, a second, "dependent" transaction (T2) starts. Its goal is to verify that the hold for 'garcia' has been placed and then create a corresponding record in the [`holds` (lines 4236-4240)](#ch21-main-4229-4261) table. It does this by reading from the `seats` table.

Because BuzzDB v66 has no concurrency control, nothing prevents T2 from reading the uncommitted changes made by T1. The `seatIsHeldFor` function will find that seat `1A` is indeed marked as `held` for `garcia`. T2 has just performed a dirty read. Believing this information to be true, it proceeds to insert a new record into the `holds` table, creating a piece of data that is derived from the dirty read.

The situation becomes critical when the first transaction aborts. Perhaps the customer's credit card was declined, or they simply closed the browser window (see [`main`, lines 4246-4247](#ch21-main-4229-4261)).

When T1 aborts, the database system correctly rolls back all of its changes. The `status` and `customer` for seat `1A` are reverted to their original values. The database is now in a dangerously inconsistent state. The `seats` table shows that seat `1A` is `open`, but the `holds` table contains a record indicating a hold exists for that very seat.

```
Intermediate state after txn 1 aborts but before txn 2 aborts:
+---------+--------+----------+
| seat_no | status | customer |
+---------+--------+----------+
| 1A      | open   |          |
+---------+--------+----------+
+----------+---------+----------+--------+
| hold_id  | seat_id | customer | status |
+----------+---------+----------+--------+
| 1        | 1       | garcia   | open   |
+----------+---------+----------+--------+
```

The state of the `holds` table is now logically corrupt. It was created based on a premise—that seat `1A` was held by `garcia`—that is no longer true. The only way for the system to restore consistency is to also abort T2 (see [`main`, lines 4258-4260](#ch21-main-4229-4261)).

This is known as a **cascading abort**. The failure of one transaction forces one or more other transactions, which depended on its dirty data, to also be aborted. Cascading aborts are highly undesirable. They waste all the work performed by the aborted transactions and can lead to poor performance and unpredictable system behavior. A single abort could trigger a chain reaction, rolling back significant amounts of work.

The following table traces the state of the system through this entire problematic schedule:

| Time | Booking Txn (T1)                               | Dependent Txn (T2)                               | `seats` table (in-memory state for 1A) | `holds` table (in-memory state) | Notes                                                              |
|:----:|:-----------------------------------------------|:-------------------------------------------------|:---------------------------------------|:--------------------------------|:-------------------------------------------------------------------|
|  t0  |                                                |                                                  | `(open, null)`                         | `(empty)`                       | Initial committed state.                                           |
|  t1  | `BEGIN`                                        |                                                  | `(open, null)`                         | `(empty)`                       |                                                                    |
|  t2  | `UPDATE seats SET status=held`                 |                                                  | `(held, null)`                         | `(empty)`                       | T1 creates uncommitted data.                                       |
|  t3  | `UPDATE seats SET customer=garcia`             |                                                  | `(held, garcia)`                       | `(empty)`                       | The data for seat 1A is now "dirty".                               |
|  t4  |                                                | `BEGIN`                                          | `(held, garcia)`                       | `(empty)`                       |                                                                    |
|  t5  |                                                | `SELECT status, customer FROM seats`             | `(held, garcia)`                       | `(empty)`                       | **Dirty Read**: T2 reads T1's uncommitted changes.                 |
|  t6  |                                                | `INSERT INTO holds ...`                          | `(held, garcia)`                       | `(1, 1, garcia, open)`          | T2 acts on the dirty data, creating derived state.                 |
|  t7  | `ABORT`                                        |                                                  | `(open, null)`                         | `(1, 1, garcia, open)`          | T1 aborts. Its changes are rolled back. **Database is inconsistent!** |
|  t8  |                                                | `ABORT`                                          | `(open, null)`                         | `(empty)`                       | **Cascading Abort**: T2 must also abort to restore consistency.    |

In a properly isolated system, this schedule would not be allowed. A database with concurrency control would prevent T2 from reading the data for seat `1A` until T1 either committed or aborted. T2 would be forced to wait. If T1 aborted, T2 would then read the original `open` state and correctly conclude that there is no hold to confirm. If T1 committed, T2 would read the committed `held` state and correctly insert the hold record, which would now be based on durable, consistent data. In either correct scenario, the cascading abort is avoided.

### The Need for a Referee

The BuzzDB v66 example demonstrates a critical principle: we cannot leave concurrency control to chance or expect application developers to coordinate their actions perfectly. The potential for subtle, data-corrupting interactions is too high. The database management system itself must take on the role of a referee, enforcing rules that prevent transactions from interfering with each other in harmful ways. This enforcement mechanism is the system's **concurrency control protocol**.

The goal of this protocol is to ensure that any interleaved schedule of operations produces a result equivalent to some serial schedule. This property is called **serializability**, and it is the gold standard for isolation. If a schedule is serializable, then from the outside, it's as if the transactions ran one at a time, even though the system interleaved their operations for better performance.

There are several ways to implement a concurrency control protocol, including optimistic methods that detect conflicts and abort transactions, and timestamp-based methods that order transactions in advance. However, the most common approach, and the one we will build in BuzzDB, is **locking**.

The core idea of locking is intuitive and mirrors how we manage shared resources in the real world. Before a transaction can access a piece of data (like a row or a page), it must first acquire a lock on it from a central authority called the **lock manager**. The lock manager maintains a record of which transactions hold locks on which data items. If a transaction requests a lock on an item that is already locked by another transaction in a conflicting way, the requesting transaction is forced to wait. It is placed in a queue until the conflicting lock is released, which typically happens when the holding transaction commits or aborts.

This mechanism directly prevents the dirty read we saw in BuzzDB. In a locking system, T1 would acquire a strong lock (an **exclusive lock**) on seat `1A` before modifying it. When T2 tried to read seat `1A`, it would request a weaker lock (a **shared lock**). The lock manager would see that T1's exclusive lock conflicts with T2's requested shared lock and would make T2 wait. T2 would be completely blocked, unable to proceed until T1 finishes and releases its lock. This enforced waiting is the price of safety; it prevents T2 from ever seeing the dirty, intermediate state, thus avoiding the inconsistency and the cascading abort.

Building this referee—the lock manager—is our next task. We must design the data structures to track locks, define the rules for when locks conflict, and implement the logic for granting locks, making transactions wait, and releasing locks. This component is the heart of a database's ability to provide both high performance through concurrency and strong correctness guarantees through isolation.

---

#### Check Your Understanding

1.  **Identify the Anomaly:** Consider two transactions. T1 updates a product's price from $100 to $120. T2 reads the price, adds a 5% sales tax, and stores the final cost. The following schedule occurs:
    - T1: `BEGIN`
    - T1: `WRITE price = 120`
    - T2: `BEGIN`
    - T2: `READ price` (sees $120)
    - T2: `WRITE final_cost = 126`
    - T2: `COMMIT`
    - T1: `ABORT`
    At the end of this schedule, what is the price of the product in the database? What is the `final_cost`? Is the database in a consistent state? Explain which concurrency anomaly occurred.

2.  **Performance Impact:** Why are cascading aborts considered so harmful to database performance and predictability?

3.  **System Design:** You are designing a banking application. A transaction `T_transfer` moves $100 from Account A (balance $500) to Account B (balance $2000). A concurrent transaction `T_audit` calculates the total sum of money across all accounts. The correct total is always $2500. Describe an interleaved schedule of read and write operations that would cause `T_audit` to read an incorrect total of $2400. This anomaly is sometimes called an "inconsistent analysis."

## A Central Arbiter: The Lock Manager

The previous section explored the chaos that ensues when concurrent transactions operate on a shared database without any rules. We saw how simple, legitimate operations could interleave in destructive ways, leading to corrupted data and nonsensical results. This is the database equivalent of a busy intersection with no traffic lights: collisions are inevitable. To prevent this chaos, database systems introduce a central authority, a traffic controller for data access, known as the **lock manager**.

The lock manager's job is to enforce a set of rules that transactions must follow to access data. Before a transaction can read or write a piece of data, it must first ask the lock manager for permission. The lock manager grants this permission in the form of a "lock." If the requested access doesn't conflict with any existing access by other transactions, the lock is granted, and the transaction can proceed. If it does conflict, the lock manager forces the requesting transaction to wait until the conflicting transaction is finished with the data.

This simple act of asking for permission transforms the chaotic intersection into an orderly system. The lock manager acts as a single, centralized arbiter, ensuring that only one transaction can make changes to a piece ofdata at a time, and that no transaction can read data while it's in the middle of being changed. It is the cornerstone of concurrency control, and its design involves answering three fundamental questions:
1.  **What** can be locked?
2.  **How** can it be locked?
3.  **How do we keep track** of all the locks?

Source excerpts:

#### `LockMode, LockResourceType, LockResource` in `67-buzzdb.cpp:2862-2894` <a id="ch21-lockmode-lockresourcetype-lockre-2862-2894"></a>

Introduces the core vocabulary for locking: `LockMode` (S for Shared, X for Exclusive), and `LockResource` which identifies what is being locked (a table or a specific tuple).

```cpp {2862,2864,2867-2870}
2862	enum class LockMode { S, X };
2863	
2864	enum class LockResourceType { TABLE, TUPLE };
2865	
2866	struct LockResource {
2867	    LockResourceType type;
2868	    TableId table_id;
2869	    PageID page_id;
2870	    size_t slot_id;
2871	
2872	    static LockResource table(TableId table_id) {
2873	        return {LockResourceType::TABLE, table_id, INVALID_PAGE_ID, 0};
2874	    }
2875	
2876	    static LockResource tuple(TableId table_id,
2877	                              PageID page_id,
2878	                              size_t slot_id) {
2879	        return {LockResourceType::TUPLE, table_id, page_id, slot_id};
2880	    }
2881	
2882	    bool operator<(const LockResource& other) const {
2883	        if (type != other.type) {
2884	            return static_cast<int>(type) < static_cast<int>(other.type);
2885	        }
2886	        if (table_id != other.table_id) {
2887	            return table_id < other.table_id;
2888	        }
2889	        if (page_id != other.page_id) {
2890	            return page_id < other.page_id;
2891	        }
2892	        return slot_id < other.slot_id;
2893	    }
2894	};
```

#### `LockManager` in `67-buzzdb.cpp:2896-2903` <a id="ch21-lockmanager-2896-2903"></a>

The initial structure of the `LockManager`, showing its core data structure: a map from a `LockResource` to a vector of `LockGrant`s. This is BuzzDB's lock table.

```cpp {2898-2900}
2896	class LockManager {
2897	private:
2898	    struct LockGrant {
2899	        int txn_id;
2900	        LockMode mode;
2901	    };
2902	
2903	    std::map<LockResource, std::vector<LockGrant>> locks;
```

#### `LockManager::compatible` in `67-buzzdb.cpp:2963-2965` <a id="ch21-lockmanager-compatible-2963-2965"></a>

The `compatible` function provides the concrete implementation of the S/X lock compatibility matrix: two locks are compatible only if both are Shared (S).

```cpp {2964}
2963	    static bool compatible(LockMode requested, LockMode held) {
2964	        return requested == LockMode::S && held == LockMode::S;
2965	    }
```

In this section, we will explore how BuzzDB's lock manager answers these questions. We will dissect its core data structures to understand how it represents lockable resources, the different types of permissions it can grant, and the internal ledger it uses to track every lock in the system.

### What to Lock: Resources and Granularity

Before a lock manager can grant a lock, it must have a precise way to identify the "thing" being locked. Is a transaction trying to modify an entire table, or just a single customer record within it? Is it reading a whole index, or just one entry? The specificity of what can be locked is known as **lock granularity**.

Imagine a library where you could check out books. A coarse-grained policy might only allow you to check out an entire shelf of books at once. This is simple to manage—the librarian just puts a "Checked Out" sign on the shelf. But it's terrible for concurrency; if you only need one book, you've prevented everyone else from reading any of the other books on that same shelf. A fine-grained policy would allow you to check out a single book, or even a single page. This maximizes the number of people who can use the library's resources simultaneously, but it creates much more work for the librarian, who now has to track thousands of individual items.

Database systems face the same trade-off.
*   **Coarse-grained locking** (e.g., locking an entire table) is simple and has low overhead. The lock manager only needs to track a few locks. However, it can severely limit concurrency. If a transaction locks the entire `products` table to update the price of a single item, no other transaction can even read the details of a completely different product.
*   **Fine-grained locking** (e.g., locking a single row or tuple) allows for much higher concurrency. Locking one product tuple doesn't prevent other transactions from accessing other products. The downside is overhead. A transaction that updates thousands of rows would need to acquire and release thousands of individual locks, which can be slow and consume significant memory in the lock manager.

BuzzDB's design acknowledges this trade-off by supporting two primary lock granularities: tables and tuples. It defines this vocabulary in a [`LockResource` (lines 2864-2879)](#ch21-lockmode-lockresourcetype-lockre-2862-2894) structure, which serves as a unique identifier for any lockable object in the database.

The `LockResource` struct is a precise address for a piece of data. Let's break down its components:
*   `type`: This is an enumerator that specifies the granularity. It can be either `LockResourceType::TABLE` or `LockResourceType::TUPLE`.
*   `table_id`: This identifies the table the resource belongs to. Every lock, whether on a table or a tuple, is associated with a table.
*   `page_id`: For tuple locks, this identifies the page within the table's file where the tuple is stored.
*   `slot_id`: For tuple locks, this identifies the specific slot on the page where the tuple resides.

Notice how the required fields depend on the granularity. To lock an entire table, all you need is its `table_id`. The `table()` static helper function makes this clear: it sets the `type` to `TABLE` and fills in the `table_id`, leaving the other fields with placeholder values like `INVALID_PAGE_ID`. To lock a specific tuple, however, you need the full address: the `table_id`, the `page_id` where it lives, and its `slot_id` on that page. The `tuple()` helper function assembles this complete identifier.

This design gives the database engine the flexibility to choose the most appropriate granularity for a given operation. A query that scans an entire table might request a single table-level lock, while a point update that modifies a single record will request a much more specific tuple-level lock.

Finally, the `LockResource` struct includes an overloaded `operator<`. This might seem like a minor implementation detail, but it's critical for the lock manager's efficiency. The lock manager needs a central data structure to keep track of all active locks. A sorted map (like C++'s `std::map`) is an excellent choice, as it allows for quick lookups of any given resource. To use `LockResource` as a key in such a map, the system needs a consistent way to order them. This operator provides that ordering, first by type, then by table ID, then page ID, and finally slot ID. This ensures that any two `LockResource` objects can be compared, which is the fundamental requirement for using them as keys in a sorted data structure.

### How to Lock: Shared vs. Exclusive Modes

Knowing *what* to lock is only half the battle. The lock manager also needs to know *why* a transaction wants to access a resource. Is the transaction just planning to read the data, or does it intend to change it? The answer fundamentally changes the rules of access.

Consider our library analogy again. If you ask the librarian for a book simply to read it at a table, she might allow several other patrons to read the same book alongside you. Your actions don't interfere with theirs. However, if you tell her you intend to correct typos on every page with an ink pen, she will ensure no one else can even look at the book until you are finished. Your intended action is "exclusive" and requires sole access.

This distinction gives rise to the two most fundamental lock modes in database systems:
*   **Shared (S) Lock:** A transaction requests a Shared lock (also called a read lock) when it intends to read a resource but not modify it. The key property of S locks is that they are compatible with each other. Many transactions can hold an S lock on the same resource simultaneously. This makes sense: ten transactions reading the same product price don't interfere with one another.
*   **Exclusive (X) Lock:** A transaction must acquire an Exclusive lock (also called a write lock) before it can modify a resource (i.e., via an `INSERT`, `UPDATE`, or `DELETE` operation). An X lock is incompatible with all other locks, including other X locks and all S locks. The lock manager will only grant a request for an X lock if no other transaction holds *any* kind of lock on that resource. This guarantees that a writer has sole, undisputed access to the data, preventing other transactions from reading a half-updated record or overwriting its changes.

BuzzDB codifies these two modes in a simple but powerful [`enum` (line 2862)](#ch21-lockmode-lockresourcetype-lockre-2862-2894).

When the query executor processes a statement, it determines the type of access required. For a `SELECT` statement that only reads data, it will request S locks on the tuples or tables it touches. For an `UPDATE` or `DELETE` statement, it must request X locks. By distinguishing between these intentions, the lock manager can permit maximum concurrency for read-only workloads while still providing the strict isolation required for write operations.

The core insight is that readers don't block other readers, but a writer blocks everyone, including other writers and all readers. This simple principle is the foundation of lock-based concurrency control.

### The Rules of Engagement: The Compatibility Matrix

To enforce these rules consistently for thousands of requests per second, the lock manager can't rely on ad-hoc reasoning. It needs a clear, unambiguous set of rules. These rules are typically expressed in a **lock compatibility matrix**. The matrix answers a single, critical question: "If a transaction is already holding a lock of a certain mode on a resource, can a new request for a lock of another mode be granted?"

For Shared and Exclusive locks, the compatibility matrix is small and intuitive. It formalizes the rules we've just discussed.

| Requested Mode | Held: Shared (S) | Held: Exclusive (X) |
| :--- | :---: | :---: |
| **Shared (S)** | **Yes** | No |
| **Exclusive (X)** | No | No |

Let's walk through the matrix:
*   **S (requested) on S (held):** Yes. This is the "many readers" case. If one or more transactions hold S locks, a new request for an S lock is compatible and can be granted immediately.
*   **S (requested) on X (held):** No. If a transaction holds an X lock, it is in the process of modifying the data. No other transaction, not even a reader, can be granted access, as it might see an inconsistent, partially-updated state.
*   **X (requested) on S (held):** No. If one or more transactions are reading a resource (holding S locks), a writer cannot be granted an X lock. The writer must wait until all readers have finished to ensure they get a consistent view of the data.
*   **X (requested) on X (held):** No. Only one writer is allowed at a time. If a transaction already holds an X lock, any new request for an X lock must wait.

This matrix is the logical core of the lock manager. In BuzzDB, this logic is captured in a concise static helper function within the `LockManager` class (see [`compatible`, lines 2963-2964](#ch21-lockmanager-compatible-2963-2965)).

This single line of code is a direct implementation of the compatibility matrix. It returns `true` if and only if both the requested lock and the currently held lock are of `LockMode::S`. In every other scenario—a writer arriving when there are readers, a reader arriving when there is a writer, or a writer arriving when there is another writer—the expression evaluates to `false`, correctly signaling an incompatibility. When the lock manager needs to check if a new request can be granted, it iterates through all the locks currently held on the resource and calls this `compatible` function for each one. If even one check returns `false`, the new request must wait.

### The Lock Table: Tracking Who Holds What

We now know *what* we're locking (`LockResource`) and *how* we're locking it (`LockMode`). The final piece of the puzzle is the central ledger where the lock manager records all this information. This data structure is commonly called the **lock table**. It must be able to answer questions like:
*   Is there any lock on tuple `(table=5, page=101, slot=8)`?
*   If so, who holds the lock(s)?
*   What mode are those locks?

The lock table is the stateful heart of the lock manager. Every time a lock is granted, a new entry is made. Every time a lock is released, an entry is removed. BuzzDB implements its lock table using a `std::map`, which maps each `LockResource` to a list of current lock holders.

Let's examine the private members of the [`LockManager` (lines 2896-2903)](#ch21-lockmanager-2896-2903) class.

This is the blueprint for BuzzDB's lock table.
*   `locks`: This is the map itself. The key is the `LockResource` we're locking, and the value contains all the information about who holds locks on it. The use of `std::map` means that all the lock information for every locked resource in the entire database is stored in this single, central data structure.
*   `LockGrant`: This simple struct is the record of a single granted lock. It contains the `txn_id` of the transaction that holds the lock and the `mode` of the lock (S or X).
*   `std::vector<LockGrant>`: The map's value is a vector (a dynamic array) of these `LockGrant` structs. Why a vector? Because multiple transactions can hold a lock on the same resource at the same time, but only if the locks are all Shared. This vector allows the lock manager to track all concurrent S lock holders for a given resource. If a resource has an X lock, this vector will always contain exactly one `LockGrant`.

Let's trace a simple scenario to see how the `locks` map evolves. Suppose we have two transactions, T10 and T20, operating on a tuple identified as `R1` (which is shorthand for `LockResource::tuple(products, 42, 7)`).

1.  **Initial State:** The `locks` map is empty. No locks are held.

2.  **T10 requests an S lock on R1:** The lock manager checks the `locks` map. It finds no entry for `R1`, so no locks are held. The request is granted. The lock manager adds an entry to the map.

    **`locks` map state:**
    | Key (`LockResource`) | Value (`std::vector<LockGrant>`) |
    | :--- | :--- |
    | `R1` | `[{txn_id: 10, mode: S}]` |

3.  **T20 requests an S lock on R1:** The lock manager finds the entry for `R1`. It sees one held lock: an S lock by T10. It calls `compatible(LockMode::S, LockMode::S)`, which returns `true`. The request is compatible and is granted. The lock manager adds a new `LockGrant` to the existing vector for `R1`.

    **`locks` map state:**
    | Key (`LockResource`) | Value (`std::vector<LockGrant>`) |
    | :--- | :--- |
    | `R1` | `[{txn_id: 10, mode: S}, {txn_id: 20, mode: S}]` |

4.  **T30 requests an X lock on R1:** The lock manager finds the entry for `R1`. It iterates through the vector of held locks.
    *   Check 1: `compatible(LockMode::X, T10's S lock)` -> `false`.
    The request is incompatible. T30 cannot be granted the lock and must wait. The `locks` map remains unchanged. (How the lock manager handles this waiting queue is a topic for the next section).

5.  **T10 commits and releases its locks:** The lock manager is notified that T10 is releasing its S lock on `R1`. It finds the entry for `R1` and removes the `LockGrant` corresponding to `txn_id: 10` from the vector.

    **`locks` map state:**
    | Key (`LockResource`) | Value (`std::vector<LockGrant>`) |
    | :--- | :--- |
    | `R1` | `[{txn_id: 20, mode: S}]` |

    T30 is still waiting, because T20 still holds a conflicting S lock.

6.  **T20 commits and releases its locks:** The lock manager removes T20's `LockGrant` from the vector. The vector for `R1` is now empty. The lock manager can remove the key `R1` from the map entirely to save space.

    **`locks` map state:** (empty)

Now that no locks are held on `R1`, the lock manager can re-evaluate T30's waiting request and grant it the X lock. This trace shows how the `locks` map serves as the single source of truth for the state of all locks in the system, dynamically growing and shrinking as transactions acquire and release them.

By combining a precise way to identify resources (`LockResource`), a clear definition of intent (`LockMode`), a simple set of rules (`compatible`), and a central ledger (`locks` map), BuzzDB constructs a lock manager capable of safely coordinating the actions of many concurrent transactions.

Of course, this system raises a crucial question: what exactly happens when a transaction like T30 is told to wait? It can't just spin in a loop, wasting CPU, and it can't just fail. The lock manager needs a fair and efficient mechanism for putting transactions to sleep and waking them up when it's their turn. This management of waiting transactions is the next critical piece of the concurrency control puzzle.

---

#### Check Your Understanding

1.  **Granularity Trade-offs:** A transaction needs to update the `last_login` timestamp for 5,000 users in a `users` table containing millions of records. Discuss the performance implications of (a) acquiring 5,000 fine-grained tuple-level X locks versus (b) acquiring a single coarse-grained table-level X lock. Consider both lock manager overhead and system-wide concurrency.

2.  **Compatibility Logic:** The `LockManager::compatible` function in BuzzDB is very concise. Write out the four possible combinations of `requested` and `held` modes (S/S, S/X, X/S, X/X) and show what the boolean expression `requested == LockMode::S && held == LockMode::S` evaluates to for each.

3.  **Lock Table State:** Describe the final state of the `LockManager::locks` map after this sequence of operations. Assume the map is initially empty.
    1. Transaction T1 acquires an S lock on `table(10)`.
    2. Transaction T2 acquires an S lock on `tuple(10, 5, 1)`.
    3. Transaction T3 acquires an S lock on `table(10)`.
    4. Transaction T1 releases its lock on `table(10)`.
    5. Transaction T4 acquires an X lock on `tuple(10, 5, 2)`.

## Integrating Locking into Query Execution

The previous section introduced the `LockManager` as a central arbiter, a traffic controller for data access. We established a formal protocol using shared and exclusive locks to prevent the destructive interleavings that plague concurrent operations. This `LockManager` is a crucial piece of infrastructure, but on its own, it is inert. It is like a meticulously designed traffic light system sitting in a warehouse, unconnected to any intersection. For it to be effective, it must be wired into the city's streets—the database's query execution engine.

The query execution engine is where the database does its work. It is a dynamic world of operators, each with a specific task: `ScanOperator` reads tuples from a table, `InsertOperator` adds new ones, and `UpdateOperator` modifies existing ones. These operators are the vehicles navigating the database's data structures. Without guidance, they will collide. The challenge, then, is to make these operators obey the rules of the road established by our locking protocol.

This integration cannot be an afterthought. It must be a systematic and pervasive change. Every single point in the code that reads or writes a tuple must be modified to first request permission. A single forgotten call could leave a gaping hole in our concurrency control, allowing transactions to bypass the `LockManager` and corrupt data.

Source excerpts:

#### `TransactionManager::beforeTupleRead, beforeTupleWrite` in `67-buzzdb.cpp:2990-3012` <a id="ch21-transactionmanager-beforetuplere-2990-3012"></a>

Shows how the `TransactionManager` acts as an intermediary, requesting S-locks before reads and X-locks before writes on behalf of a transaction.

```cpp {2996,3008}
2990	    void beforeTupleRead(const TxnPtr& txn, const TupleId& tuple_id) {
2991	        if (!txn) {
2992	            return;
2993	        }
2994	        acquireLock(
2995	            txn,
2996	            LockMode::S,
2997	            LockResource::tuple(tuple_id.table_id, tuple_id.page_id, tuple_id.slot_id),
2998	            tupleResourceLabel(tuple_id)
2999	        );
3000	    }
3001	
3002	    void beforeTupleWrite(const TxnPtr& txn, const TupleId& tuple_id) {
3003	        if (!txn) {
3004	            return;
3005	        }
3006	        acquireLock(
3007	            txn,
3008	            LockMode::X,
3009	            LockResource::tuple(tuple_id.table_id, tuple_id.page_id, tuple_id.slot_id),
3010	            tupleResourceLabel(tuple_id)
3011	        );
3012	    }
```

#### `ScanOperator::loadNextTuple` in `67-buzzdb.cpp:3155-3160` <a id="ch21-scanoperator-loadnexttuple-3155-3160"></a>

A concrete example of integrating locking into the query execution engine. The `ScanOperator` now calls `beforeTupleRead` before yielding a tuple, ensuring the transaction has the correct lock.

```cpp {3156}
3155	                    if (txn_manager && txn) {
3156	                        txn_manager->beforeTupleRead(
3157	                            txn,
3158	                            {tableHeap.tableMetadata().table_id, currentPageId, slot}
3159	                        );
3160	                    }
```

#### `LockManager::tryAcquire` in `67-buzzdb.cpp:2911-2936` <a id="ch21-lockmanager-tryacquire-2911-2936"></a>

The v67 non-blocking lock acquisition method. It checks for conflicts and returns immediately, throwing an exception in the `main` driver if the lock is denied. This serves as a contrast to the later blocking implementation.

```cpp {2916-2917,2927-2928,2934}
2911	    LockRequestResult tryAcquire(int txn_id,
2912	                                 const LockResource& resource,
2913	                                 LockMode mode) {
2914	        auto& grants = locks[resource];
2915	        for (const auto& grant : grants) {
2916	            if (grant.txn_id != txn_id && !compatible(mode, grant.mode)) {
2917	                return {
2918	                    false,
2919	                    "txn " + std::to_string(grant.txn_id) +
2920	                    " holds " + modeName(grant.mode)
2921	                };
2922	            }
2923	        }
2924	
2925	        for (auto& grant : grants) {
2926	            if (grant.txn_id == txn_id) {
2927	                if (grant.mode == LockMode::S && mode == LockMode::X) {
2928	                    grant.mode = LockMode::X;
2929	                }
2930	                return {true, ""};
2931	            }
2932	        }
2933	
2934	        grants.push_back({txn_id, mode});
2935	        return {true, ""};
2936	    }
```

How should an operator like `ScanOperator` ask for permission? It could, in theory, talk directly to the `LockManager`. But this would create a tight coupling, forcing every operator to understand the low-level details of lock management. A more robust design introduces an intermediary. In BuzzDB, this role is filled by the `TransactionManager`, which already oversees the lifecycle of a transaction. By expanding its duties, it becomes the single, clean interface between the high-level intent of query operators ("I need to read this tuple") and the low-level mechanism of the `LockManager`.

### The Transaction Manager's New Role

The `TransactionManager` is the natural place to centralize locking logic from the perspective of a transaction. It already tracks a transaction's ID and status (e.g., `RUNNING`, `COMMITTED`, `ABORTED`). Adding lock management to its responsibilities is a logical extension. Instead of dozens of operators independently interacting with the `LockManager`, they will now make simple, declarative requests to the `TransactionManager`. This design adheres to the principle of separation of concerns: an operator should focus on its data-processing algorithm, not the intricacies of lock compatibility or wait queues.

To facilitate this, BuzzDB extends the `TransactionManager` with two critical methods: `beforeTupleRead` and `beforeTupleWrite`. Their names clearly state their purpose: they must be called immediately before an operator performs the corresponding action on a tuple.

Let's examine the implementation of [`beforeTupleRead` (lines 2990-2998)](#ch21-transactionmanager-beforetuplere-2990-3012).

This method serves as a clean facade over the locking subsystem. When an operator calls it, it provides the current transaction context (`txn`) and the identifier of the tuple it intends to read (`tuple_id`). The method first performs a sanity check, returning early if there is no active transaction. The core of its logic is the call to a helper function, `acquireLock`. Notice the arguments it supplies:

1.  **`txn`**: The transaction requesting the lock.
2.  **`LockMode::S`**: It correctly maps the high-level intent ("read") to the specific low-level protocol requirement (a Shared lock).
3.  **`LockResource`**: It translates the `TupleId`—a physical address composed of a table, page, and slot ID—into a generic `LockResource` that the `LockManager` can understand. This mapping from a physical data item to an abstract, lockable resource is a fundamental step in any lock-based concurrency control system.

The [`beforeTupleWrite` (lines 3002-3010)](#ch21-transactionmanager-beforetuplere-2990-3012) method is nearly identical, with one crucial difference.

As expected, it requests a lock in `LockMode::X` (Exclusive) to signal the transaction's intent to modify the tuple. By channeling all lock requests through these two methods, BuzzDB ensures a consistent and correct application of the locking protocol. The `TransactionManager` acts as a gatekeeper, ensuring that no tuple is ever touched without the proper lock being acquired first.

### Making Operators Lock-Aware

With the `TransactionManager` equipped to handle lock requests, the next step is to modify the query operators to use this new interface. The rule is simple and absolute: before any operator accesses a tuple, it must call the appropriate `TransactionManager` method.

The `ScanOperator` provides a perfect case study. Its job is to iterate through all the tuples in a table and pass them to an upstream operator in the query plan. In its previous form, its `loadNextTuple` method would simply find the next valid record on a data page and yield it. Now, it has an additional responsibility.

Consider the updated logic within the `ScanOperator`'s main loop (see [`loadNextTuple`, lines 3155-3158](#ch21-scanoperator-loadnexttuple-3155-3160)).

This small block of code, inserted just before the operator prepares to return a tuple, represents a profound change in its behavior. The `ScanOperator` is no longer a simple iterator; it is now an active and compliant participant in the database's concurrency control protocol. Before yielding a tuple, it constructs the tuple's `TupleId` on the fly from the current table, page, and slot, and passes it to `txn_manager->beforeTupleRead`. This call effectively pauses the scan, and execution will only proceed if the `LockManager` grants the necessary S-lock.

This pattern must be replicated across all operators that access data, known as Data Manipulation Language (DML) operators. Each operator translates its specific action into the corresponding lock request.

| Operator Action | Intent | Required Lock | `TransactionManager` Method |
| :--- | :--- | :--- | :--- |
| `ScanOperator` | Read a tuple | Shared (S) | `beforeTupleRead` |
| `InsertOperator` | Write a new tuple | Exclusive (X) | `beforeTupleWrite` |
| `UpdateOperator` | Modify a tuple | Exclusive (X) | `beforeTupleWrite` |
| `DeleteOperator` | Logically remove a tuple | Exclusive (X) | `beforeTupleWrite` |

An `InsertOperator`, for example, must acquire an X-lock on the tuple slot *before* writing the new record's data to the page. Similarly, a `DeleteOperator` must acquire an X-lock before it can mark a tuple as deleted. An `UpdateOperator` is slightly more complex; it typically needs an X-lock on the tuple it intends to change. If its logic involves reading the tuple first to compute the new value, it might first acquire an S-lock and later upgrade it to an X-lock—a common pattern we will explore in more detail.

By systematically instrumenting every data access point, the database guarantees that the `LockManager` has complete authority. The abstract rules of the lock compatibility matrix are now enforced in the concrete world of query execution.

### A First Attempt: Non-Blocking Locks

We've connected the operators to the `TransactionManager`, which in turn calls the `LockManager`. But what happens inside the `LockManager` when it receives a request? The initial implementation in BuzzDB, found in the `LockManager::tryAcquire` method, reveals a simple but important strategy. The name itself is a clue: it *tries* to acquire the lock, but it doesn't promise to wait if it can't get it immediately.

This is a **non-blocking** implementation. If a transaction requests a lock that conflicts with one held by another transaction, the request fails instantly. The system does not pause the requesting transaction to wait for the lock to be released. Instead, it signals an immediate failure.

Let's dissect the logic of [`tryAcquire` (lines 2911-2914)](#ch21-lockmanager-tryacquire-2911-2936) to understand how it works.

The method begins by looking up the requested `resource` in its `locks` map. This map associates each locked resource (like a specific tuple) with a list of `grants`—records of which transactions hold which locks on it.

**1. Conflict Detection**

The first loop iterates through the existing grants to check for conflicts with *other* transactions (see [`tryAcquire`, lines 2915-2920](#ch21-lockmanager-tryacquire-2911-2936)).

This `if` statement is the heart of the concurrency control logic. It fires if two conditions are met:
- `grant.txn_id != txn_id`: The lock is held by a different transaction. A transaction is always compatible with itself; it can, for example, acquire multiple S-locks on the same resource without issue.
- `!compatible(mode, grant.mode)`: The requested lock mode is incompatible with the currently held mode. For example, a requested X-lock is not compatible with an existing S-lock.

If a conflict is found, the method immediately returns a result object indicating failure (`false`) and a helpful error message. The requesting transaction is denied the lock.

**2. Lock Upgrades**

If the first loop completes, it means there are no conflicts with other transactions. The second loop checks for a grant held by the *same* transaction (see [`tryAcquire`, lines 2925-2930](#ch21-lockmanager-tryacquire-2911-2936)).

This handles a common scenario: **lock upgrading**. If the current transaction (`txn_id`) already holds an S-lock and is now requesting an X-lock on the same resource, the code doesn't add a new lock. Instead, it promotes the existing S-lock to an X-lock. This is an essential optimization for `UPDATE` statements that first read a value and then decide to write to it. After handling the potential upgrade, the method returns `true`, as the transaction's request is satisfied.

**3. Granting a New Lock**

If execution proceeds past both loops, it means no conflicting locks are held by other transactions, and the requesting transaction holds no prior lock on the resource. The coast is clear to grant a new lock (see [`tryAcquire`, lines 2934-2935](#ch21-lockmanager-tryacquire-2911-2936)).

A new grant is added to the list for the resource, and the method returns `true`.

#### A Trace of Non-Blocking Behavior

Let's trace a simple scenario to see this logic in action. Suppose Transaction A (`T_A`) wants to read a tuple, and Transaction B (`T_B`) wants to write to the same tuple.

| Step | Transaction | Action | `LockManager::tryAcquire` for Tuple `R1` | `locks[R1]` State | Result |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `T_A` | `beforeTupleRead(R1)` | `tryAcquire(T_A, R1, S)` | `[]` → `[{T_A, S}]` | **Granted** |
| 2 | `T_B` | `beforeTupleWrite(R1)` | `tryAcquire(T_B, R1, X)` | `[{T_A, S}]` | **Denied** |
| 3 | `T_A` | (continues work) | - | `[{T_A, S}]` | - |
| 4 | `T_A` | `commit` | (Releases locks) | `[]` | - |
| 5 | `T_B` | (retries the lock request) | `tryAcquire(T_B, R1, X)` | `[]` → `[{T_B, X}]` | **Granted** |

At step 2, `T_B` asks for an X-lock while `T_A` holds an S-lock. The answer from `tryAcquire` is an immediate no. But what, exactly, did we turn down? A lock request, not a transaction. In v067 the caller gets a `LOCK WAIT` exception. Here it can try the request again at step 5, with the same transaction ID.

#### The Pros and Cons of Impatience

This non-blocking, fail-fast approach has clear trade-offs.

-   **Pro: A simple lock manager.** It checks compatibility and reports the answer. It doesn't have to put the caller to sleep or remember whom to wake.

-   **Con: Somebody else has to arrange the retry.** Try again too soon and we just keep asking the same question. Wait too long and the lock may sit idle. Aborting and restarting the whole transaction is one possible policy, but it's an expensive one.

Think of a red light. We could drive all the way home and start the trip over, but the light only asked us to stop at the intersection.

In fact, the driver in v067 shows us how little we need to redo. It catches the blocked read, aborts the *holder* of the X-lock, and lets the same dependent transaction read seat `1A` again.

---

#### Check Your Understanding

1.  **Operator Responsibility.** The `ScanOperator` calls `beforeTupleRead`. Where in the `DeleteOperator`'s logic would you expect to find a call to `beforeTupleWrite`? Explain your reasoning.

2.  **Conflict Scenarios.** A tuple `R` currently has one S-lock held by `T1`.
    - `T2` requests an S-lock on `R`. According to `tryAcquire`, will the request be granted or denied?
    - `T3` requests an X-lock on `R`. Will its request be granted or denied?
    - `T1` requests an X-lock on `R`. Will its request be granted or denied? What is this process called?

3.  **Design Question.** The conflict detection loop in `tryAcquire` contains the check `grant.txn_id != txn_id`. What would be the behavioral consequence of removing this check? Describe a specific, valid operation that would begin to fail.

## From Failing to Waiting: A Blocking Lock Manager

Our first lock manager was a bouncer at a very exclusive club. He could tell us we couldn't come in just yet. He couldn't put our name on a list and call us when a spot opened up.

Imagine a busy banking application where two clerks, running separate transactions, need to update the same customer's account balance. Clerk 1's transaction ($T_1$) starts first and acquires an exclusive (X) lock on the account record. A moment later, Clerk 2's transaction ($T_2$) attempts to acquire its own X lock on the same record. With our previous lock manager, the second clerk would have to arrange another attempt.

Suppose $T_1$ needs just a few more milliseconds. How often should $T_2$ check back? There's one piece of the system that knows exactly when the account becomes available: the lock manager that releases the lock. Let's have it wake the waiting clerk.

Source excerpts:

#### `LockManager` in `68-buzzdb.cpp:2928-2973` <a id="ch21-lockmanager-2928-2973"></a>

The final, blocking `LockManager`. It uses `std::mutex` and `std::condition_variable` to make transactions wait for conflicting locks instead of failing. The `acquire` method contains the wait loop, and `releaseAll` notifies waiting threads.

```cpp {2935-2938,2944,2971}
2928	    AcquireResult acquire(
2929	            int txn_id,
2930	            const LockResource& resource,
2931	            LockMode mode,
2932	            const std::function<void(const std::string&)>& on_wait) {
2933	        std::unique_lock<std::mutex> guard(latch);
2934	        bool waited = false;
2935	        while (true) {
2936	            auto attempt = tryAcquireLocked(txn_id, resource, mode);
2937	            if (attempt.granted) {
2938	                return {waited};
2939	            }
2940	            if (!waited) {
2941	                waited = true;
2942	                on_wait(attempt.reason);
2943	            }
2944	            lock_cv.wait(guard);
2945	        }
2946	    }
2947	
2948	    void releaseAll(int txn_id) {
2949	        std::lock_guard<std::mutex> guard(latch);
2950	        bool released = false;
2951	        for (auto it = locks.begin(); it != locks.end();) {
    ...
2964	            if (grants.empty()) {
2965	                it = locks.erase(it);
2966	            } else {
2967	                ++it;
2968	            }
2969	        }
2970	        if (released) {
2971	            lock_cv.notify_all();
2972	        }
2973	    }
```

This is the fundamental shift we introduce in this section: transforming the `LockManager` from a simple gatekeeper into a true concurrency coordinator. A blocking lock manager doesn't immediately reject a conflicting lock request. Instead, it puts the requesting transaction to sleep. The transaction remains paused, holding all the resources it has already acquired, until the conflicting lock is released. At that point, the lock manager wakes the sleeping transaction, which can then retry its request and, if successful, continue its work. This "wait-on-conflict" strategy is the cornerstone of concurrency control in virtually all commercial database systems. It dramatically improves performance and resource utilization by allowing transactions to patiently wait for their turn rather than wastefully spinning their wheels in a retry loop.

### The Anatomy of a Wait: Mutexes and Condition Variables

To build a lock manager that can safely and efficiently put transactions to sleep and wake them up, we need more than just a map of locks. We need tools to manage the concurrent access *to the lock manager's own internal data structures*. If multiple transactions try to request or release locks at the exact same time, they could corrupt the lock table itself, leading to chaos. For example, two threads might simultaneously try to add a new entry for the same resource to the `locks` map, resulting in a race condition that could lose one of the requests or damage the map's internal pointers.

To solve this, we introduce two new components from the C++ standard library, visible as private members of our new `LockManager`: a mutex and a condition variable.

```cpp
class LockManager {
private:
    // ... other members
    std::map<LockResource, std::vector<LockGrant>> locks;
    std::mutex latch;
    std::condition_variable lock_cv;
// ...
```

Let's break down the role of each.

**The Mutex: `std::mutex latch`**

A mutex, short for "mutual exclusion," is a synchronization primitive that acts like a key to a critical section of code. Only one thread can "hold" the mutex at any given time. In our `LockManager`, the `latch` protects our central `locks` map. Before any thread can read from or write to the `locks` map, it must first acquire the `latch`. Once it's finished, it must release the `latch`, allowing another thread to take its turn.

This ensures that all modifications to the lock table are serialized, preventing the race conditions described earlier. If Thread A wants to acquire a lock, it must first lock the `latch`. If Thread B wants to release a lock at the same time, it will try to lock the `latch` and be forced to wait until Thread A is done. This protection is fundamental. Without it, the `LockManager`'s internal state would quickly become corrupted under concurrent load. We use the C++ `std::unique_lock` and `std::lock_guard` classes to manage the lifecycle of the latch, ensuring it is always released, even if an exception occurs.

**The Condition Variable: `std::condition_variable lock_cv`**

A mutex solves the problem of protecting the lock table, but it doesn't solve the problem of making a transaction wait efficiently for a database lock to be released. We could try to implement waiting with just the mutex. A transaction could acquire the `latch`, check if its desired lock is available, and if not, release the `latch`, sleep for a few milliseconds, and then try again. This is called "spinning" or "polling," and it's terribly inefficient. The thread wastes CPU cycles waking up just to check a condition that probably hasn't changed, and choosing the right sleep duration is a black art—too short and you waste CPU, too long and you introduce unnecessary latency.

A `std::condition_variable` provides a much better solution. It allows a thread to go to sleep until some condition has been met. Crucially, it works in concert with a mutex. A thread can wait on a condition variable, and in doing so, it will *atomically* release the associated mutex and enter a sleeping state. This atomicity is the key. It prevents a "lost wakeup" problem where a thread could decide to wait, release the mutex, but before it can go to sleep, another thread releases the lock and sends a notification that is missed.

In our `LockManager`, `lock_cv` is the "waiting room." When a transaction (`T_2`) requests a lock held by another (`T_1`), it will:
1.  Lock the `latch`.
2.  Check the `locks` map and see a conflict.
3.  Call `wait()` on `lock_cv`. This atomically releases the `latch` and puts `T_2`'s thread to sleep.
4.  Later, when `T_1` releases its lock, it will call `notify_all()` on `lock_cv`.
5.  This notification wakes up `T_2`'s thread. The `wait()` function then automatically attempts to re-acquire the `latch` before it returns.
6.  Once `T_2` has the `latch` again, it can safely re-check the `locks` map to see if the resource is now available.

This mechanism is far more efficient than polling. The waiting thread consumes no CPU resources while it is asleep. It is only woken up when there is a legitimate reason to believe that the state it cares about—the availability of a lock—may have changed. Together, the mutex and condition variable provide the necessary machinery for a robust and efficient blocking lock manager.

### The `acquire` Loop: A Transaction's Patient Wait

The heart of our blocking `LockManager` is the `acquire` method. This is where a transaction's thread will enter, check for lock compatibility, and potentially wait. The logic is contained within a `while (true)` loop, which is the standard pattern for using a condition variable. A thread only breaks out of this loop once it has successfully acquired the lock it wants.

Let's examine the implementation closely (see [`LockManager`, lines 2928-2944](#ch21-lockmanager-2928-2973)).

To understand this code, let's trace the journey of two transactions, $T_A$ and $T_B$, competing for an exclusive lock on the same resource, `R1`.

**Step 1: $T_A$ Acquires the Lock**

1.  $T_A$'s thread calls `acquire(txn_A, R1, X)`.
2.  `std::unique_lock<std::mutex> guard(latch);`: $T_A$ immediately locks the `latch`. It now has exclusive access to the `LockManager`'s internal state.
3.  `while (true)`: The loop begins.
4.  `auto attempt = tryAcquireLocked(...)`: This helper function (not shown) checks the `locks` map. Since no one holds a lock on `R1`, the check succeeds. `attempt.granted` is `true`.
5.  `if (attempt.granted)`: This condition is met.
6.  `return {waited};`: The function returns. `waited` is `false` because $T_A$ never had to wait. Before returning, the `guard` object goes out of scope, automatically releasing the `latch`.

At this point, $T_A$ holds an X lock on `R1`, and the `LockManager`'s `latch` is free.

**Step 2: $T_B$ Arrives and is Forced to Wait**

1.  A moment later, $T_B$'s thread calls `acquire(txn_B, R1, X)`.
2.  `std::unique_lock<std::mutex> guard(latch);`: $T_B$ successfully locks the `latch`.
3.  `while (true)`: The loop begins.
4.  `auto attempt = tryAcquireLocked(...)`: This time, the helper function checks the `locks` map and finds that $T_A$ holds an X lock on `R1`. An X lock is incompatible with another X lock request. The function returns with `attempt.granted` as `false` and `attempt.reason` containing a message like "Conflict with transaction $T_A$".
5.  `if (attempt.granted)`: The condition is false. Execution continues.
6.  `if (!waited)`: The `waited` flag is currently `false`. This block executes only on the first failed attempt.
7.  `waited = true;`: We set the flag so we don't log the wait message repeatedly.
8.  `on_wait(attempt.reason);`: This calls a callback function, likely to log a message indicating that $T_B$ is now waiting for $T_A$. This is invaluable for debugging deadlocks and performance issues.
9.  `lock_cv.wait(guard);`: This is the critical step. The call to `wait` performs two actions atomically:
    *   It releases the `latch`. This is essential! If it didn't, no other thread could ever enter the `LockManager` to release a lock, and the system would deadlock instantly.
    *   It puts $T_B$'s thread into an efficient sleeping state. It consumes no CPU while waiting.

Now, $T_A$ is running and holds a lock on `R1`. $T_B$ is asleep, waiting for that lock. The `LockManager`'s `latch` is free, ready to service other requests for different resources.

**The Spurious Wakeup and the `while` Loop**

You might wonder why we use a `while` loop instead of a simple `if` statement. A thread waiting on a condition variable can sometimes wake up "spuriously"—that is, for reasons other than a direct notification, such as certain operating system signals. While rare, it's a possibility that robust code must handle.

If we used an `if` statement, a spuriously woken thread would exit the `if` block and proceed as if it had been properly notified, even though the condition it was waiting for (the lock being released) might not be true. This could lead it to incorrectly acquire a lock, violating isolation.

The `while (true)` loop solves this elegantly. Whenever a thread wakes up from `lock_cv.wait()`, whether spuriously or from a real notification, the first thing it does is loop back to the top and re-run `tryAcquireLocked()`. It *re-validates the condition*. If the wakeup was spurious and the lock is still held by $T_A$, `tryAcquireLocked` will fail again, and the thread will simply call `wait()` and go back to sleep. It only breaks out of the loop when `tryAcquireLocked` definitively returns `true`, confirming that the resource is available and the lock has been granted. This makes the logic resilient to spurious wakeups and also correctly handles situations where multiple transactions are waiting for the same lock.

### Waking Up: `releaseAll` and `notify_all`

A sleeping transaction would wait forever if nothing ever woke it up. The wakeup call comes when another transaction completes—either by committing or aborting—and releases the locks it was holding. This is handled by the `releaseAll` method.

When a transaction finishes, the `TransactionManager` calls `LockManager::releaseAll`, passing the ID of the completed transaction. This method's job is to remove all lock grants for that transaction from the `locks` map and then, crucially, to notify any threads that might have been waiting for those locks.

Here is the implementation:

```cpp
void releaseAll(int txn_id) {
    std::lock_guard<std::mutex> guard(latch);
    bool released = false;
    for (auto it = locks.begin(); it != locks.end();) {
        auto& grants = it->second;
        auto old_size = grants.size();
        grants.erase(
            std::remove_if(
                grants.begin(),
                grants.end(),
                [txn_id](const LockGrant& grant) {
                    return grant.txn_id == txn_id;
                }),
            grants.end()
        );
        released = released || old_size != grants.size();
        if (grants.empty()) {
            it = locks.erase(it);
        } else {
            ++it;
        }
    }
    if (released) {
        lock_cv.notify_all();
    }
}
```

Let's continue our trace with $T_A$ and $T_B$. $T_A$ has finished its work and is now committing.

**Step 3: $T_A$ Finishes and Releases Its Lock**

1.  The system calls `releaseAll(txn_A)`.
2.  `std::lock_guard<std::mutex> guard(latch);`: The first action is to lock the `latch`. This ensures that no other thread can interfere with the `locks` map while we are modifying it.
3.  The code then iterates through the `locks` map. It finds the entry for resource `R1`, which contains a `LockGrant` for `txn_A`.
4.  The `grants.erase(...)` block (using the erase-remove idiom) finds and removes the `LockGrant` associated with `txn_A`.
5.  The `released` flag is set to `true` because the size of the grants vector for `R1` changed.
6.  Since this was the only grant on `R1`, the `grants` vector is now empty. The `if (grants.empty())` block executes, erasing the entire entry for `R1` from the `locks` map.
7.  The loop finishes.
8.  `if (released)`: This condition is true.
9.  `lock_cv.notify_all();`: This is the wakeup call! The `LockManager` broadcasts a notification on the condition variable. This signal is sent to *every single thread* that is currently sleeping in a `lock_cv.wait()` call.

**Step 4: $T_B$ Wakes Up and Acquires the Lock**

1.  The notification from `notify_all` wakes up the sleeping thread for $T_B$.
2.  The `lock_cv.wait(guard)` function in $T_B$'s `acquire` call attempts to re-acquire the `latch`. It may have to wait a moment if `releaseAll` hasn't finished and released the `latch` yet. Once `releaseAll` completes and its `guard` goes out of scope, $T_B$ can successfully re-acquire the `latch`.
3.  The `wait` call returns, and execution for $T_B$ continues inside its `while` loop.
4.  It loops back to the top and calls `tryAcquireLocked(txn_B, R1, X)` again.
5.  This time, the `locks` map has no entry for `R1`. The lock is available! `tryAcquireLocked` adds a new grant for $T_B$ to the map and returns `attempt.granted = true`.
6.  `if (attempt.granted)`: The condition is now true.
7.  `return {waited};`: The `acquire` call for $T_B$ finally returns. The `waited` flag is `true`, correctly indicating that this transaction was delayed. The `guard` releases the `latch`.

$T_B$ now holds the X lock on `R1` and can proceed with its work. Concurrency has been successfully managed through a coordinated wait and wakeup, avoiding a costly and unnecessary abort.

**Why `notify_all`?**

The `condition_variable` API also provides a `notify_one()` method, which wakes up just a single waiting thread. Why does BuzzDB use `notify_all()`, which seems less efficient as it might wake up many threads that will just go back to sleep?

Using `notify_all()` is a simpler and safer design choice. Consider a scenario where multiple transactions are waiting for different types of locks on the same resource. For example, five transactions might be waiting to acquire a shared (S) lock, and one transaction is waiting for an exclusive (X) lock. If the current holder releases its X lock, all five S-lock requesters can proceed at once. If we used `notify_one()`, we would wake up only one of them. That thread would acquire its S lock, and the others would remain asleep, unnecessarily delaying their execution. Waking everyone up and letting them all re-check the condition ensures that all transactions that *can* make progress *will* make progress. This "thundering herd" problem can be a performance concern in systems with extremely high contention, but for many workloads, the simplicity and correctness benefits of `notify_all()` outweigh the cost of a few extra wakeups.

### Locks vs. Latches: Guarding the Guards

Throughout this discussion, we've been careful to distinguish between two types of synchronization mechanisms: the locks that transactions use to protect user data (S and X locks) and the `latch` that the `LockManager` uses to protect its own internal data structures. This distinction is not just a matter of naming; it is one of the most fundamental concepts in database engine concurrency.

-   **Locks** are logical, high-level concurrency control mechanisms. They are managed by the `LockManager` and are held for the duration of a transaction (or a statement, depending on the isolation level). Their purpose is to enforce transaction isolation (the 'I' in ACID). Deadlocks involving transaction locks are possible and expected; the system must have a deadlock detector to handle them, usually by aborting one of the transactions in the cycle.

-   **Latches** (often implemented as mutexes or spinlocks) are low-level, physical synchronization primitives. They are used by the database engine's own internal threads to protect critical data structures like the lock table, the buffer pool's frame list, or a B-Tree node's page content. Latches are held for extremely short durations—typically just a few dozen machine instructions, long enough to add an element to a map or update a pointer. Deadlocks involving latches are considered catastrophic programming errors. The code must be written to avoid them, for example, by always acquiring multiple latches in a globally consistent order.

The BuzzDB `LockManager` is a perfect illustration of this relationship. It is the system component that *manages locks*, but to do its job safely in a multi-threaded environment, it *uses a latch*.

The following table summarizes the key differences:

| Feature | Transaction Locks (S/X) | Internal Latches (`std::mutex`) |
| :--- | :--- | :--- |
| **Purpose** | Enforce logical data consistency and transaction isolation. | Protect the physical integrity of internal, in-memory data structures. |
| **Scope** | Database-wide (e.g., tables, pages, rows). | A single data structure or code path (e.g., the `locks` map). |
| **Duration** | Potentially long; held for the entire transaction. | Extremely short; held for nanoseconds or microseconds. |
| **Granularity** | Can be coarse (table) or fine (row). | Always very fine-grained. |
| **Deadlock** | Handled by a deadlock detection and resolution mechanism. | A critical bug; must be prevented by strict programming discipline. |
| **Visibility** | Visible to the transaction scheduler and deadlock detector. | An implementation detail of a specific system component. |

When $T_B$ was waiting for $T_A$, it was waiting on a **lock**. While it was asleep, it was not holding the `LockManager`'s **latch**. This is a crucial point. Because the latch was released, other transactions wanting to acquire or release locks on completely different resources could still make progress. If the waiting thread held the latch while sleeping, the entire `LockManager` would grind to a halt, and no transaction could acquire or release any lock anywhere in the system. This would be a massive performance bottleneck.

By using a short-duration latch to protect the lock table and a condition variable to manage long-duration waits for transaction locks, the system achieves both correctness and high concurrency.

> #### Check Your Understanding
>
> **Problem:** The `LockManager` in BuzzDB uses a `std::mutex` (which we call a latch) to protect its internal `locks` map. Imagine this latch was removed. Describe a specific, step-by-step sequence of events involving two concurrent threads calling `acquire` that would lead to an incorrect state or behavior in the `LockManager`. For example, could a lock grant be lost? Could two transactions be granted conflicting locks? Be precise about the timing of the threads' execution.

This blocking `LockManager` is a significant step forward. It allows the database to handle contention gracefully, improving throughput by letting transactions wait their turn instead of failing and retrying. However, this new waiting behavior introduces a new and dangerous possibility: deadlock. What happens if transaction $T_1$ holds a lock on resource A and is waiting for a lock on resource B, while transaction $T_2$ holds the lock on B and is waiting for the lock on A? With our current implementation, both will wait forever. The next section will explore how to detect and resolve these deadly embraces.

## Putting It All Together: A Concurrent Scenario

We have now replaced our lock manager's immediate rejection policy with a more patient, blocking approach. Instead of failing a transaction that requests a conflicting lock, the manager now asks it to wait. This is a significant architectural shift. An immediate failure is simple to implement but can be inefficient, forcing the application to retry transactions that might have succeeded if they had just waited a few milliseconds. A waiting mechanism promises better throughput by allowing transactions to queue up for a resource, but it introduces new complexities: Who waits? For how long? And how are they awakened when the resource is free?

The true test of such a system is not just in its internal data structures, but in its behavior under fire. We need to see it successfully mediate a real conflict between concurrent transactions. The most fundamental conflict is that between a writer and a reader over the same piece of data. If a writer is in the middle of changing a record, a reader must be prevented from seeing that half-finished, uncommitted work. This phenomenon, known as a *dirty read*, violates the principle of isolation and can lead to corrupt data and incorrect application logic. Our new lock manager is designed specifically to prevent this.

To verify its correctness, we will trace a carefully orchestrated scenario from BuzzDB's own test suite. The `main` function in `68-buzzdb.cpp` doesn't leave the conflict to chance; it uses C++ threading primitives to force a "writer" transaction and a "reader" transaction into a direct confrontation over a single airplane seat. By stepping through this scenario, we can observe the lock manager's waiting and notification mechanism in action and confirm that it correctly protects the reader from the writer's uncommitted changes.

Source excerpts:

#### `main` in `68-buzzdb.cpp:4585-4678` <a id="ch21-main-4585-4678"></a>

The capstone demonstration of the blocking lock manager. It uses two threads to create a real lock conflict: a writer thread holds an X-lock, and a reader thread is forced to wait until the writer aborts and releases the lock, thus preventing a dirty read.

```cpp {4599,4602,4630,4674,4676}
4585	    std::thread writerThread([&]() {
4586	        try {
4587	            std::cout << "\nWriter txn updates 1A but does not commit.\n";
4588	            auto txn = db.beginTransaction();
4589	            db.execute(txn, "UPDATE seats SET status = held WHERE seat_no = 1A");
4590	            db.execute(txn, "UPDATE seats SET customer = garcia WHERE seat_no = 1A");
4591	            {
4592	                std::lock_guard<std::mutex> guard(controlMutex);
4593	                writerHasDirtyUpdate = true;
4594	            }
4595	            controlCv.notify_all();
4596	
4597	            {
4598	                std::unique_lock<std::mutex> guard(controlMutex);
4599	                controlCv.wait(guard, [&]() { return writerMayAbort; });
4600	            }
4601	            std::cout << "\nWriter txn aborts after the reader has had to wait.\n";
4602	            db.abort(txn);
    ...
4627	    std::thread readerThread([&]() {
4628	        try {
4629	            auto txn = db.beginTransaction();
4630	            if (seatIsHeldFor(db, txn, "1A", "garcia")) {
4631	                throw std::runtime_error("Reader saw a dirty held seat.");
4632	            }
4633	
4634	            std::cout << "\nThe reader saw only committed state and found no booking to confirm.\n";
4635	            db.commit(txn);
4636	        } catch (...) {
    ...
4651	        if (controlCv.wait_for(
4652	                guard,
4653	                std::chrono::milliseconds(100),
4654	                [&]() { return readerFinished; })) {
    ...
4672	    {
4673	        std::lock_guard<std::mutex> guard(controlMutex);
4674	        writerMayAbort = true;
4675	    }
4676	    controlCv.notify_all();
4677	    writerThread.join();
4678	    readerThread.join();
```

### Setting the Stage: A Writer and a Reader

The drama unfolds around seat `1A`. Before any transactions begin, its state is clean and committed. A `SELECT` query shows it is available:

```sql
-- Initial state from main()
SELECT {*} FROM seats WHERE seat_no = 1A;
-- Output:
-- | seat_no | status    | customer |
-- |---------|-----------|----------|
-- | 1A      | available | NULL     |
```

The test then launches two concurrent threads of execution, each running a separate database transaction.

1.  **The Writer (T1):** This transaction's goal is to book seat `1A` for a customer named `garcia`. It will execute two `UPDATE` statements to change the seat's `status` and `customer` fields. Crucially, after making these changes, the transaction will deliberately pause *before* it commits or aborts. This leaves the database in a precarious state: the tuple for seat `1A` has been modified in memory, but these changes are "dirty"—they are not yet a permanent part of the database's history. The writer transaction holds an exclusive (X) lock on the tuple to protect its ongoing work.

2.  **The Reader (T2):** This transaction's goal is to check if seat `1A` is held by `garcia`. It will attempt to read the same tuple that the writer is in the process of modifying.

The central question is: What will the reader see? If it reads the data, it will find the `garcia` booking. But this booking isn't real yet; the writer transaction might still abort, in which case the booking never happened. If the reader acts on this dirty information—perhaps by confirming the booking to another system—it will have caused a serious error. Isolation demands that the reader should be completely unaware of the writer's uncommitted work. It should either see the old, committed state (`available`) or it should wait until the writer's work is finalized.

To ensure this exact sequence of events occurs, the `main` function uses a `std::mutex` and a `std::condition_variable`. These are standard C++ tools for coordinating threads. They act as a traffic control system for the test, allowing the main thread to start the writer, wait for it to acquire its lock and make its dirty update, then start the reader, and observe it getting stuck. This careful orchestration is vital for testing concurrent systems, as it allows us to reproduce a specific race condition on demand.

The writer thread's code block begins the action (see [`main`, lines 4588-4595](#ch21-main-4585-4678)).

After executing the `UPDATE`s, the writer sets a flag, `writerHasDirtyUpdate`, and notifies the main thread. This signal essentially says, "I have acquired the X-lock and dirtied the data. The trap is set." The writer then immediately enters a wait state, holding its lock and waiting for permission to continue. The stage is now perfectly set for the reader to make its entrance.

### The Wait and the Wake-Up

With the writer transaction paused mid-flight, holding an exclusive lock on seat `1A`, the main thread launches the reader. The `readerThread` begins its own transaction and attempts to read the seat's status. This action triggers a request for a shared (S) lock on the tuple for seat `1A`.

Here, at the heart of the `LockManager`, the conflict occurs. The manager receives the S-lock request from the reader (T2). It checks its internal lock table and finds that the writer (T1) already holds an X-lock on the requested resource. According to our lock compatibility matrix, a shared lock is incompatible with an exclusive lock.

In v067 the caller had to catch the refusal and retry. Here `readerThread` sleeps inside `lock_cv.wait()`. The condition variable is shared, so a wakeup doesn't mean seat `1A` is ours. It means we should take another look at the grants.

The `main` function cleverly verifies that this waiting is actually happening. It gives the reader thread 100 milliseconds to finish.

```cpp
// From main()
if (controlCv.wait_for(
        guard,
        std::chrono::milliseconds(100),
        [&]() { return readerFinished; })) {
    // ...
    throw std::runtime_error("Expected reader to wait for the writer's tuple lock.");
}
```

If the reader were to finish within this window, it could only mean one of two things: either it didn't need the lock (which is incorrect), or it managed to acquire the lock and read the dirty data (a failure of isolation). When the test runs, this timeout expires. The `readerFinished` flag is still `false`. This is our proof: the reader is not making progress. It is blocked inside the `LockManager`, waiting as designed. The console output confirms this:

```
Reader is still waiting on the writer's tuple lock.
```

Now that we've confirmed the reader is waiting, the main thread signals the writer that it can wake up and finish its work. In this particular scenario, the writer is instructed to [`abort` (lines 4599-4676)](#ch21-main-4585-4678).

The `abort` call is the critical event that resolves the conflict. When a transaction aborts, two things happen:
1.  **Rollback:** All of its pending data modifications are discarded. The in-memory changes to seat `1A` (setting its status to `held` and customer to `garcia`) are reverted.
2.  **Lock Release:** The transaction releases all locks it holds. The `LockManager` removes the X-lock on seat `1A` from its table.

As part of releasing the lock, the `LockManager` must check if any other transactions are waiting for it. It finds the reader's request in the wait queue. To wake the sleeping thread, it calls `lock_cv.notify_all()`.

This notification travels back to the `readerThread`, which has been suspended deep inside the `LockManager`'s `acquire` method. The thread wakes up. The `wait` call was inside a loop, so it re-evaluates its condition. It checks the lock table again. This time, the writer's conflicting X-lock is gone. The `LockManager` grants the S-lock to the reader.

With the lock secured, the `readerThread` is finally unblocked and can proceed. It executes its query and reads the data for seat `1A`. Since the writer aborted, it reads the original, pre-transaction data: the seat is `available`. The check for a `garcia` booking fails, the reader transaction commits, and the thread finishes its work, having never seen a whisper of the writer's aborted changes.

The entire interaction can be visualized as a timeline:

```
      Time | Writer (T1) State   | Reader (T2) State   | Lock on Seat 1A | On-Disk State of Seat 1A
-----------|---------------------|---------------------|-----------------|---------------------------
      t0   | Running             | Not Started         | Unlocked        | {available, NULL}
      t1   | Running (UPDATEs)   | Not Started         | X-lock by T1    | {available, NULL}
      t2   | Waiting (paused)    | Not Started         | X-lock by T1    | {available, NULL}
      t3   | Waiting (paused)    | Running (SELECTs)   | X-lock by T1    | {available, NULL}
      t4   | Waiting (paused)    | Waiting (blocked)   | X-lock by T1    | {available, NULL}
      t5   | Running (aborts)    | Waiting (blocked)   | X-lock by T1    | {available, NULL}
      t6   | Finished            | Waking up           | Unlocked        | {available, NULL}
      t7   | Finished            | Running             | S-lock by T2    | {available, NULL}
      t8   | Finished            | Finished            | Unlocked        | {available, NULL}
```

### Isolation Achieved

At `t7` the reader finally gets the seat, after the writer has restored it:

```
Result: the reader waited for the writer to finish and never saw dirty data.
```

T2 asks once and the lock manager retries after each wakeup. Had T2 acted on the uncommitted booking, T1's rollback could have forced T2 to roll back too, a **cascading abort**.

Waiting worked because T1 needed nothing from T2 to finish.

---

#### Check Your Understanding

1.  **Commit vs. Abort:** In the scenario traced above, the writer transaction (T1) aborts. What would have happened differently if T1 had committed instead? Trace the state of the reader transaction (T2) and the final state of seat `1A`.

2.  **Test Orchestration:** The `main` function uses a `controlMutex` and `controlCv` to carefully manage the timing of the two threads. Why is this necessary? What might happen if the test simply launched both threads at the same time and let them run without any coordination?

3.  **Notify All vs. Notify One:** When a lock is released, the BuzzDB `LockManager` calls `lock_cv.notify_all()`, which wakes up every thread waiting on that condition variable. An alternative is `notify_one()`, which wakes only a single waiting thread. Describe a scenario with at least three concurrent transactions where the choice between `notify_all()` and `notify_one()` would have a meaningful impact on performance or correctness.

## Key Terms

### Names and permissions

**Lock resource.** The logical object protected by a lock. The [resource description](#ch21-lockmode-lockresourcetype-lockre-2862-2894) must distinguish seats on different flights even when their printed seat numbers agree.

**Shared lock (S).** Permission to read. In the [two-mode compatibility test](#ch21-lockmanager-compatible-2963-2965) another reader can hold an S lock on the same resource at the same time.

**Exclusive lock (X).** Permission to write. An X grant excludes both readers and writers from other transactions on that resource under this protocol.

### From a request to a grant

**Lock table.** The manager's record of which transactions hold which modes on each resource. The set of grants is different from the set of outstanding requests.

**Upgrade.** Replacing one's weaker grant with a stronger one. [`tryAcquire`](#ch21-lockmanager-tryacquire-2911-2936) checks the other holders before turning S into X.

**Blocking acquisition.** A request that waits for permission rather than returning an immediate refusal. Waking up gives the thread a chance to retry, not a grant.

## Exercises

### Reading a seat twice

The lock table starts empty. On seat A the following requests reach [`tryAcquire`](#ch21-lockmanager-tryacquire-2911-2936) in order: T1 requests S twice, T2 requests S, T1 requests X. A refusal leaves the caller's prior grants intact.

1. List the grants after each request. How many entries belong to T1?
2. T2 releases all locks. T1 requests X again, then S. Give the final mode and point to the branch that determines it.

### A seat number is not a key

Flight 10 and flight 20 each have a seat 4A. Two agents want different flights. Their lock manager uses only the text `4A` as its resource name.

1. Show a schedule in which a correct update is delayed needlessly. Propose a better resource name.
2. Now one agent names a seat by row ID and the other by flight and seat number. How could both acquire X for the same seat? Specify where to normalize the names.

### The wake-up race

T1 holds X on P. T2 and T3 wait for X on P. T1 releases the lock and wakes both threads. There is no queue priority. T3 reenters the manager first and keeps its grant.

1. What must T2 check when it reacquires the manager's mutex? Describe the failure if the check happens only before sleeping.
2. Would the answer about simultaneous grants change if both waiters requested S instead? Use the compatibility test to justify the result.

## Recommended Papers

### Naming the protected object

[Granularity of Locks and Degrees of Consistency in a Shared Data Base](https://people.csail.mit.edu/tdanford/6830papers/gray-lock-granularity.pdf)

Jim Gray, Raymond A. Lorie, Gianfranco R. Putzolu, and Irving L. Traiger. *Modelling in Data Base Management Systems*, 1976.

When the database can lock both a table and its rows, how can a request on the table discover conflicting work below it without scanning every row?

### Protecting the route to a key

[A Survey of B-Tree Locking Techniques](https://doi.org/10.1145/1806907.1806908)

Goetz Graefe. *ACM Transactions on Database Systems*, 2010.

A lookup traverses several index pages to reach one seat. Which protections must last for the transaction, and which can end as soon as the traversal moves on?
