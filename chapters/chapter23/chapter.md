# Chapter 23: Isolation Levels and Two-Phase Locking

An isolation level specifies what a transaction may observe while other transactions run. Locking protocols put those promises into effect by controlling which locks a transaction takes and when it lets them go.

## The Perils of Interleaving: Concurrency Anomalies

A departures board ought to change when somebody books a seat. A change halfway through the manager's reconciliation of seats and holds, on the other hand, could send her off looking for a missing passenger.

A fresh count for each statement suits the board. The manager would prefer to do the whole reconciliation against one consistent view of the flight. Both requests are reasonable, and they call for different **isolation levels**.

BuzzDB's test program changes the isolation level between runs. Under the first setting, a reader can see Garcia's name on `1A` even though the agent, Alice, is about to cancel the transaction. That's the first of the **concurrency anomalies** we'll look for.

#### `main` in `74-buzzdb.cpp:5037-5064` <a id="ch23-main-5037-5064"></a>

The driver code from an intermediate version that explicitly demonstrates Dirty Reads, Non-Repeatable Reads, and Phantoms by setting and testing each isolation level in sequence.

```cpp {5040-5041,5045,5049,5054,5063}
5037	    db.setIsolationLevel(IsolationLevel::ReadUncommitted);
5038	    auto ruWriter = db.beginTransaction();
5039	    std::cout << "\nRU1 updates 1A but does not commit.\n";
5040	    db.execute(ruWriter, "UPDATE seats SET status = held WHERE seat_no = 1A");
5041	    db.execute(ruWriter, "UPDATE seats SET customer = garcia WHERE seat_no = 1A");
5042	
5043	    auto ruReader = db.beginTransaction();
5044	    std::cout << "\nRU2 reads 1A without taking a read lock, so it can see dirty data.\n";
5045	    db.execute(ruReader, "SELECT {*} FROM seats WHERE seat_no = 1A");
5046	    db.commit(ruReader);
5047	
5048	    std::cout << "\nRU1 aborts; the value RU2 saw was never committed.\n";
5049	    db.abort(ruWriter);
5050	
5051	    db.setIsolationLevel(IsolationLevel::ReadCommitted);
5052	    auto rcReader = db.beginTransaction();
5053	    std::cout << "\nRC1 first read of 1B.\n";
5054	    db.execute(rcReader, "SELECT {*} FROM seats WHERE seat_no = 1B");
5055	
5056	    auto rcWriter = db.beginTransaction();
5057	    std::cout << "\nRC2 updates and commits 1B after RC1's statement read lock is released.\n";
5058	    db.execute(rcWriter, "UPDATE seats SET status = held WHERE seat_no = 1B");
5059	    db.execute(rcWriter, "UPDATE seats SET customer = zhang WHERE seat_no = 1B");
5060	    db.commit(rcWriter);
5061	
5062	    std::cout << "\nRC1 reads 1B again and sees a different committed value.\n";
5063	    db.execute(rcReader, "SELECT {*} FROM seats WHERE seat_no = 1B");
5064	    db.commit(rcReader);
```

These anomalies arise when one transaction sees the incomplete or changing work of another. The result can be corrupted data, inconsistent reports, and a violation of the application's logic. To protect against this, databases provide different **isolation levels**, which are essentially rules that define which anomalies a transaction is allowed to see. Stricter levels provide more protection but typically reduce concurrency, creating a fundamental trade-off. In this section, we will explore the three classic read anomalies—dirty reads, non-repeatable reads, and phantom reads—using a demonstration program from an earlier version of BuzzDB that was designed to make these abstract problems concrete.

### Anomaly 1: Dirty Reads (Reading Uncommitted Data)

The most severe and intuitive concurrency anomaly is the **dirty read**. A transaction commits a dirty read when it reads data that has been modified by another, concurrent transaction that has not yet committed its changes. The data is considered "dirty" because the modifying transaction could still abort. If it does, its changes are rolled back as if they never happened. The first transaction, however, has already read this phantom data and may have made decisions based on it, leading to a state that violates the application's integrity.

Let's return to our airline example. Agent Alice (Transaction T1) begins booking seat 1A for Mr. Garcia. The system executes an `UPDATE` statement, changing the `customer` field for seat 1A from its previous value to 'garcia'. Before Alice confirms the booking and T1 commits, the manager (Transaction T2) runs a report that reads the status of seat 1A. If the database permits dirty reads, T2 will see the 'garcia' value. The manager's report now includes the fact that seat 1A is held by Garcia. A moment later, Mr. Garcia's payment is declined. Alice has no choice but to abort T1. The database correctly rolls back the change, and seat 1A is once again available. But it's too late for the manager's report; it contains incorrect information based on a change that was never made permanent. T2 has read dirty data.

An early version of BuzzDB included a demonstration that illustrates this exact problem. The test driver configures the database to operate at the most lenient isolation level, `READ UNCOMMITTED`, which offers the highest concurrency but provides no protection against dirty reads (see [`main`, lines 5037-5049](#ch23-main-5037-5064)).

In this scenario, the transaction `ruWriter` (let's call it RU1) plays the role of Agent Alice's booking process. It begins a transaction and updates the customer for seat 1A to 'garcia'. Crucially, it does not commit. Concurrently, transaction `ruReader` (RU2), our manager's report, begins and executes a `SELECT` query on the same seat. Because the isolation level is `READ UNCOMMITTED`, BuzzDB's lock manager does not require RU2 to acquire a read lock before accessing the data. It is therefore free to read the row, even though RU1 holds an exclusive write lock on it. RU2 sees the uncommitted value 'garcia' and commits, making its (incorrect) view of the world permanent. Finally, RU1 aborts. The update to 'garcia' is undone.

We can trace the interleaved execution and the state of the data to see the anomaly unfold. Assume the customer for seat 1A was initially 'jones'.

| Time | Transaction RU1 (Writer) | Transaction RU2 (Reader) | State of Seat 1A (`customer`) | Comment |
| :--- | :--- | :--- | :--- | :--- |
| t1 | `BEGIN` | | `jones` (committed) | RU1 starts. |
| t2 | `UPDATE ... SET customer = garcia` | | `garcia` (uncommitted) | RU1 modifies the row. This is "dirty" data. |
| t3 | | `BEGIN` | `garcia` (uncommitted) | RU2 starts. |
| t4 | | `SELECT ...` (reads `garcia`) | `garcia` (uncommitted) | RU2 reads the dirty data. |
| t5 | | `COMMIT` | `garcia` (uncommitted) | RU2 commits its work, which was based on the dirty read. |
| t6 | `ABORT` | | `jones` (committed) | RU1 aborts, and its update is rolled back. |

The final state of the database is correct—seat 1A belongs to 'jones'. However, transaction RU2 operated on data that never officially existed in the database's history. Any external action taken as a result of RU2's findings, such as printing a report or sending an email, is now based on a falsehood. Because of this potential for severe data corruption, most general-purpose database systems use a stricter default isolation level.

### Anomaly 2: Non-Repeatable Reads (Reading Changing Data)

To prevent dirty reads, a database can enforce a simple rule: a transaction is not allowed to read data that has been modified by another active, uncommitted transaction. This is the guarantee provided by the `READ COMMITTED` isolation level. Under this level, a reading transaction must wait if the data it wants to access is locked for writing by another transaction. It can only proceed once the other transaction either commits or aborts, ensuring it only ever sees committed data.

This solves the dirty read problem, but it introduces a new, more subtle issue: the **non-repeatable read** (also called a fuzzy read). This anomaly occurs when a transaction reads the same data item twice but sees a different value each time. How can this happen if it only reads committed data? The key is that between the first and second read, another transaction can start, update the data, and commit. The first transaction's second read will then see this new, committed value. The initial read is "non-repeatable."

Consider a transaction that involves a multi-step financial calculation. First, it reads a customer's account balance to check if they have sufficient funds for a transfer. Let's say the balance is $1,000. The transaction then performs some other work, perhaps validating the recipient's account details. In the meantime, a separate, concurrent transaction deposits a $500 bonus into the customer's account and commits. Now, the first transaction proceeds to its next step, which is to re-read the balance to perform the transfer. It now sees a balance of $1,500. The value has changed mid-transaction. For some applications, this is perfectly fine. For others, particularly those that require a stable, consistent snapshot of data for the duration of the transaction, this behavior can lead to incorrect calculations or logical errors.

The BuzzDB v74 demonstration provides a clear example of this phenomenon. After showing the dirty read, the driver switches the database's isolation level to `READ COMMITTED` (see [`main`, lines 5051-5064](#ch23-main-5037-5064)).

Here, transaction `rcReader` (RC1) begins and reads the data for seat 1B. A common implementation of `READ COMMITTED` uses short-term read locks (or shared locks) that are held only for the duration of the `SELECT` statement, not for the entire transaction. Once RC1's first `SELECT` is complete, it releases its lock on the row for seat 1B.

This allows transaction `rcWriter` (RC2) to begin, acquire a write lock (or exclusive lock) on the same row, update the customer to 'zhang', and commit. The change is now a permanent part of the database state. When RC1 executes its second `SELECT` on seat 1B, it re-acquires a read lock and sees the new, committed data. From RC1's perspective, the data has magically changed in the middle of its execution.

Let's trace this interaction, assuming the customer for seat 1B was initially 'kim'.

| Time | Transaction RC1 (Reader) | Transaction RC2 (Writer) | State of Seat 1B (`customer`) | Comment |
| :--- | :--- | :--- | :--- | :--- |
| t1 | `BEGIN` | | `kim` (committed) | RC1 starts. |
| t2 | `SELECT ...` (reads `kim`) | | `kim` (committed) | RC1 reads the row and releases its statement-level read lock. |
| t3 | | `BEGIN` | `kim` (committed) | RC2 starts. |
| t4 | | `UPDATE ... SET customer = zhang` | `zhang` (uncommitted) | RC2 acquires a write lock and modifies the row. |
| t5 | | `COMMIT` | `zhang` (committed) | RC2 commits and releases its write lock. The change is permanent. |
| t6 | `SELECT ...` (reads `zhang`) | | `zhang` (committed) | RC1 reads the same row again and sees the new value. |
| t7 | `COMMIT` | | `zhang` (committed) | RC1 commits. |

The non-repeatable read is a less severe anomaly than the dirty read because the transaction is never acting on imaginary data. However, it violates the principle of isolation by revealing the effects of other concurrent transactions, potentially breaking the logic of long-running transactions that expect a stable view of the database.

### Anomaly 3: Phantom Reads (Reading New Data)

To prevent non-repeatable reads, databases offer an even stricter isolation level: `REPEATABLE READ`. The guarantee here is straightforward: if a transaction reads a row, it is guaranteed to see the exact same data in that row if it ever reads it again. The database typically achieves this by having the transaction hold its read locks on all accessed rows until it commits or aborts. This prevents any other transaction from modifying those specific rows, thus ensuring reads are repeatable.

This sounds like it should provide complete isolation, but a subtle problem remains. While `REPEATABLE READ` prevents existing rows from being *modified*, it does not always prevent new rows from being *inserted*. A **phantom read** occurs when a transaction executes a query with a search condition (a `WHERE` clause), and a concurrent transaction inserts and commits a new row that happens to match that same search condition. If the first transaction re-executes its query, a new "phantom" row will appear in the result set.

Imagine our airline manager is running a transaction to analyze seat availability. The transaction's first step is to count all seats on a flight where the `status` is 'available'. Let's say the query `SELECT COUNT(*) FROM seats WHERE status = 'available'` returns 10. The transaction then proceeds to perform other calculations. While it is running, a customer cancels their booking, and the agent's transaction `INSERT`s a new row into the `seats` table for that flight with a status of 'available'. That transaction commits. Later, as a final check, the manager's transaction re-runs the exact same `COUNT(*)` query. This time, the result is 11. A new, phantom row has materialized, potentially invalidating the transaction's earlier work.

The BuzzDB v74 demo again provides a perfect illustration. The driver sets the isolation level to `REPEATABLE READ` and demonstrates how it is still vulnerable to phantoms (see [`main`, lines 5066-5078](#ch23-main-5066-5078)).

Transaction `rrReader` (RR1) begins and executes a query to find all rows matching the predicate `status = available`. The `REPEATABLE READ` level ensures that if RR1 were to re-read any of the specific rows it found, they would be unchanged. However, the lock is on the *rows themselves*, not on the *query's predicate*.

While RR1 is still active, transaction `rrWriter` (RR2) starts. It inserts a completely new row for seat 3A, which also has the status 'available'. Since this is a new row, it doesn't conflict with any of the existing row locks held by RR1. RR2 is free to commit its insertion. Now, when RR1 repeats its query, the database scans the table again. It finds all the rows it found the first time, and they are unchanged, just as promised. But it also finds the new row for seat 3A, which now matches the `WHERE` clause. This new row is the phantom.

The following timeline illustrates the sequence of events that allows the phantom to appear.

```
Transaction RR1 (Reader)                     Transaction RR2 (Writer)
--------------------------------------------------------------------------------
BEGIN
|
SELECT * FROM seats
WHERE status = available;
(Result set R1 is returned.
RR1 holds read locks on these rows.)
|
|                                            BEGIN
|                                            |
|                                            INSERT INTO seats ... (seat 3A)
|                                            (This does not conflict with RR1's
|                                            row locks, so it proceeds.)
|                                            |
|                                            COMMIT
|
|
SELECT * FROM seats
WHERE status = available;
(Result set R2 is returned.
R2 contains all of R1 PLUS the new
row for seat 3A.)
|
COMMIT
```

The phantom read anomaly is the last of the major read phenomena. Preventing it requires the database to do more than just lock existing rows; it must somehow lock the query's predicate itself, preventing any other transaction from inserting new rows that would match it. This is the final step toward true serializability, the highest level of isolation, which we will explore in the next section. The BuzzDB demo code hints at this solution, showing how at the `SERIALIZABLE` level, the writer transaction (S2) is blocked, waiting on a "predicate lock" held by the reader (S1).

---

#### Check Your Understanding

1.  **Lost Updates.** A "lost update" anomaly occurs when Transaction A reads a value (e.g., 10), Transaction B reads the same value (10), B updates it to 15 and commits, then A updates it to 20 and commits. B's update is "lost" because A's commit overwrites it without ever having seen it. This is a write-write conflict. Which of the read anomalies we've discussed is most analogous to this problem, and why?

2.  **Application Design.** You are designing a banking application feature that transfers funds from a savings account to a checking account. The transaction must first read the savings balance to ensure it's sufficient, then read the checking balance, then perform the two `UPDATE`s. Which of the three anomalies—dirty read, non-repeatable read, or phantom read—would pose the greatest risk to the correctness of this transfer logic? Explain your reasoning.

## Serializability: The Gold Standard for Correctness

The previous section explored the chaos that can ensue when transactions interleave their operations without care. We saw dirty reads, non-repeatable reads, and phantom rows—all symptoms of a database struggling to maintain consistency in the face of concurrency. These anomalies aren't just theoretical quirks; they represent corrupted reports, double-booked airline seats, and incorrect bank balances. They are failures of the database's fundamental promise: to be a reliable record of truth.

Clearly, allowing any and all interleavings is a recipe for disaster. On the other hand, forbidding interleaving entirely—running every transaction from start to finish in a single-file line—would sacrifice the very performance gains that concurrency promises. A busy airline booking system that can only handle one agent at a time would be commercially unviable. We need a middle ground. We need a way to permit "safe" interleavings while prohibiting the "unsafe" ones.

But what does "safe" mean? Intuition isn't enough. We need a formal, rigorous definition of correctness that we can use as a benchmark. If a concurrent execution produces the same final database state and the same outputs as some one-at-a-time execution, we can consider it correct. This is the essence of **serializability**. It is the gold standard for isolation, guaranteeing that even though the database is juggling hundreds of transactions at once, the result is just as correct as if it had patiently served each one in some serial order. This section will formalize this idea, giving us the theoretical tools to understand how a system like BuzzDB can promise—and deliver—correctness.

Source excerpts:

#### `main` in `74-buzzdb.cpp:5080-5117` <a id="ch23-main-5080-5117"></a>

The driver code from an intermediate version that explicitly demonstrates Dirty Reads, Non-Repeatable Reads, and Phantoms by setting and testing each isolation level in sequence.

```cpp {5083,5091,5110-5111}
5080	    db.setIsolationLevel(IsolationLevel::Serializable);
5081	    auto serialReader = db.beginTransaction();
5082	    std::cout << "\nS1 first scan: available seats.\n";
5083	    db.execute(serialReader, "SELECT {*} FROM seats WHERE status = available");
5084	
5085	    std::cout << "\nS2 tries to insert available seat 3B.\n";
5086	    std::atomic<bool> serialWriterFinished{false};
5087	    std::exception_ptr serialWriterError;
5088	    std::thread serialWriterThread([&]() {
5089	        try {
5090	            auto serialWriter = db.beginTransaction();
5091	            db.execute(serialWriter, "INSERT INTO seats VALUES (10, 1, 3B, available, unassigned)");
5092	            db.commit(serialWriter);
5093	        } catch (...) {
5094	            serialWriterError = std::current_exception();
5095	        }
5096	        serialWriterFinished = true;
5097	    });
5098	
5099	    std::this_thread::sleep_for(std::chrono::milliseconds(100));
5100	    if (serialWriterFinished) {
5101	        serialWriterThread.join();
5102	        if (serialWriterError) {
5103	            std::rethrow_exception(serialWriterError);
5104	        }
5105	        throw std::runtime_error("Expected S2 insert to wait for S1's predicate lock.");
5106	    }
5107	
5108	    std::cout << "\nS2 is waiting on X(predicate seats.status=available).\n";
5109	    std::cout << "\nS1 repeats the scan while S2 is blocked; 3B should not appear.\n";
5110	    db.execute(serialReader, "SELECT {*} FROM seats WHERE status = available");
5111	    db.commit(serialReader);
5112	
5113	    serialWriterThread.join();
5114	    if (serialWriterError) {
5115	        std::rethrow_exception(serialWriterError);
5116	    }
5117	
```

### Schedules: The Language of Concurrency

To reason about concurrent executions, we first need a precise way to describe them. In database theory, we call an ordering of operations from a set of concurrent transactions a **schedule** (or a history). A schedule is simply a log of what happened and in what order.

Let's consider two transactions in our airline booking system. Transaction T1 wants to swap the assignments for two VIP customers on a flight, moving the customer from seat 1A to 1B, and the customer from 1B to 1A. Transaction T2 is a reporting transaction that is calculating the total number of occupied seats on the same flight.

A **serial schedule** is the simplest kind. All operations of one transaction execute, and only then do the operations of the next transaction begin. There are two possible serial schedules for our two transactions:

**Serial Schedule 1: T1, then T2**

| Time | Transaction | Operation                 |
| :--- | :---------- | :------------------------ |
| 1    | T1          | `READ(1A)`                |
| 2    | T1          | `READ(1B)`                |
| 3    | T1          | `WRITE(1A, customer_from_B)` |
| 4    | T1          | `WRITE(1B, customer_from_A)` |
| 5    | T1          | `COMMIT`                  |
| 6    | T2          | `READ(1A)`                |
| 7    | T2          | `READ(1B)`                |
| 8    | T2          | `... (reads other seats)` |
| 9    | T2          | `COMMIT`                  |

**Serial Schedule 2: T2, then T1**

| Time | Transaction | Operation                 |
| :--- | :---------- | :------------------------ |
| 1    | T2          | `READ(1A)`                |
| 2    | T2          | `READ(1B)`                |
| 3    | T2          | `... (reads other seats)` |
| 4    | T2          | `COMMIT`                  |
| 5    | T1          | `READ(1A)`                |
| 6    | T1          | `READ(1B)`                |
| 7    | T1          | `WRITE(1A, customer_from_B)` |
| 8    | T1          | `WRITE(1B, customer_from_A)` |
| 9    | T1          | `COMMIT`                  |

Serial schedules are, by definition, correct. They are the baseline for correctness because they contain no interleaving and thus no possibility of interference. However, they offer no concurrency. If T1 is a long-running transaction, T2 is stuck waiting, even if its operations don't touch the same data.

An **interleaved schedule** mixes the operations from multiple transactions. This is where we gain performance but risk introducing anomalies. The test driver in BuzzDB orchestrates several interleaved schedules to demonstrate exactly this risk. For example, the "Dirty Read" scenario is created by a specific schedule:

1.  `ruWriter` (T1) begins.
2.  `ruWriter` (T1) writes to seat `1A`.
3.  `ruReader` (T2) begins.
4.  `ruReader` (T2) reads the uncommitted value from seat `1A`.
5.  `ruReader` (T2) commits.
6.  `ruWriter` (T1) aborts.

This sequence of events—this schedule—is what leads to the anomaly. Our goal is to find a principle that allows us to classify any given interleaved schedule as either "correct" (equivalent to a serial schedule) or "incorrect" (producing an anomaly).

### Conflict Serializability

The key insight for determining correctness lies in identifying which operations *cannot* be reordered without changing the outcome of the schedule. If two operations from different transactions access the same data item, and at least one of them is a write, they are called **conflicting operations**. The order in which they execute matters.

There are three types of conflicts:

1.  **Read-Write (RW) Conflict:** T1 reads an item, and T2 later writes the same item. If we were to swap them, T1 would read a different value.
2.  **Write-Read (WR) Conflict:** T1 writes an item, and T2 later reads it. Swapping them would cause T2 to read the original value, not T1's update. This is the conflict that causes a dirty read if T1 aborts.
3.  **Write-Write (WW) Conflict:** T1 writes an item, and T2 later writes the same item. The final value of the item depends on which write happens last. Swapping them changes the final state of the database.

Notice that a Read-Read (RR) operation is *not* a conflict. If T1 and T2 both read the same item, the order doesn't matter; they both see the same value, and the database state is unchanged. This is why many transactions can read the same data simultaneously without issue.

With this definition of conflicts, we can now define a powerful form of equivalence. A schedule is **conflict-serializable** if it can be transformed into a serial schedule by a series of swaps of non-conflicting, adjacent operations.

This might sound abstract, but the intuition is simple: if a schedule's outcome is determined by the ordering of its conflicting operations, and that ordering is the same as in some serial schedule, then the final result must also be the same. Conflict serializability is a stricter condition than true serializability, but it is much easier to test for, and it is the standard that most database systems, including BuzzDB, strive to enforce.

Let's look at a "good" interleaved schedule.

**Schedule 3: A Conflict-Serializable Schedule**

| Time | Transaction | Operation                 | Conflicts with... |
| :--- | :---------- | :------------------------ | :--------------- |
| 1    | T1          | `READ(1A)`                | T2's `WRITE(1A)` |
| 2    | T2          | `READ(2A)`                | (none)           |
| 3    | T1          | `WRITE(1A, "new_cust")`   | T2's `READ(1A)`  |
| 4    | T2          | `READ(1A)`                | T1's `WRITE(1A)` |
| 5    | T1          | `COMMIT`                  |                  |
| 6    | T2          | `COMMIT`                  |                  |

In this schedule, T1's write to `1A` (at time 3) conflicts with T2's read of `1A` (at time 4). The operation from T1 comes first. This establishes an order: T1 must come before T2 in any equivalent serial schedule. Since there are no other conflicts that contradict this, the schedule is safe. It is equivalent to the serial schedule <T1, T2>. We could not, for example, swap T2's read to happen before T1's write without changing what value T2 reads. The conflict "locks in" their relative order.

### The Precedence Graph Test

Swapping operations one by one is a fine way to build intuition, but it's not a practical algorithm for a database to check correctness. For that, we use a tool called a **precedence graph** (or dependency graph). The algorithm is simple:

1.  Create a node for each transaction in the schedule (e.g., a circle for T1 and a circle for T2).
2.  For each pair of conflicting operations between two transactions T_i and T_j, if the operation from T_i occurs *before* the operation from T_j in the schedule, draw a directed edge from T_i to T_j.

An edge from T_i to T_j means that in any equivalent serial schedule, T_i must come before T_j. The core theorem of serializability theory is this:

> A schedule is conflict-serializable if and only if its precedence graph is acyclic (i.e., contains no cycles).

If the graph has no cycles, we can flatten it into a valid serial order using a topological sort. If it *does* have a cycle, for example T1 -> T2 and T2 -> T1, it means T1 must come before T2, and T2 must also come before T1. This is a logical impossibility. Such a schedule cannot be equivalent to any serial schedule, and it is therefore incorrect.

Let's analyze the non-repeatable read anomaly from the BuzzDB test driver using a precedence graph. The schedule of operations looks like this:

1.  `rcReader` (T1): `READ(1B)`
2.  `rcWriter` (T2): `WRITE(1B, "zhang")`
3.  `rcWriter` (T2): `COMMIT`
4.  `rcReader` (T1): `READ(1B)`
5.  `rcReader` (T1): `COMMIT`

Let's find the conflicts and build the graph:
*   **Conflict 1:** T1's first `READ(1B)` (step 1) conflicts with T2's `WRITE(1B)` (step 2). The read happens before the write. This is an RW conflict, but the dependency it implies is that if T2's write changes the data, T1's subsequent operations might be affected. The crucial conflict is the other way around.
*   **Conflict 2:** T2's `WRITE(1B)` (step 2) conflicts with T1's second `READ(1B)` (step 4). The write happens before the read. This is a classic WR conflict. This forces an ordering: T2 must come before T1. We draw an edge: **T2 -> T1**.

The resulting graph has two nodes and one edge. It is acyclic. So, is this schedule serializable? Yes, it is conflict-serializable and is equivalent to the serial schedule <T2, T1>.

This might seem surprising—we called this an "anomaly," yet its schedule is technically serializable. This highlights a crucial distinction. While the schedule is *correct* from a database state perspective (it's equivalent to running T2 then T1), it violates the *user's expectation* that data they read once will not change within their transaction. This is why we have different isolation levels. `READ COMMITTED` allows serializable schedules that might still violate a programmer's assumptions. The `SERIALIZABLE` level is designed to prevent even these "surprising" but technically correct outcomes.

Now, let's look at a schedule that is definitively *not* serializable.

**Schedule 4: A Non-Serializable Schedule**

| Time | Transaction | Operation |
| :--- | :---------- | :-------- |
| 1    | T1          | `READ(A)` |
| 2    | T2          | `READ(B)` |
| 3    | T1          | `WRITE(B)`|
| 4    | T2          | `WRITE(A)`|
| 5    | T1          | `COMMIT`  |
| 6    | T2          | `COMMIT`  |

Let's trace the conflicts:
1.  T1's `WRITE(B)` at time 3 conflicts with T2's `READ(B)` at time 2. T2's operation came first. This WR conflict establishes a dependency: **T2 -> T1**.
2.  T2's `WRITE(A)` at time 4 conflicts with T1's `READ(A)` at time 1. T1's operation came first. This RW conflict establishes a dependency: **T1 -> T2**.

The precedence graph for this schedule has a clear cycle:

```
      +------> T2 ------+
      |                 |
      |                 v
      +------- T1 <------+
```

This schedule is not conflict-serializable. There is no serial ordering of T1 and T2 that could produce this result. It represents a true concurrency bug.

The ultimate goal of a concurrency control protocol is to prevent the execution of any schedule whose precedence graph would contain a cycle. This is precisely what BuzzDB's `SERIALIZABLE` isolation level achieves. In the test driver, when transaction `S1` scans for available seats, the database system takes note of this read operation. When `S2` then attempts to insert a *new* seat that matches `S1`'s scan criteria, the system recognizes this as a conflict (see [`main`, lines 5083-5091](#ch23-main-5080-5117)).

If `S2` were allowed to commit before `S1` re-ran its query, we would have a dependency `S1 -> S2` (from the first read conflicting with the insert) and a potential dependency `S2 -> S1` (if `S1`'s logic depended on the result of its second read). To prevent a potential cycle, the system forces an order. It makes `S2` wait until `S1` is finished. The test code cleverly verifies this by checking that the writer thread has not finished after a short delay (see [`main`, lines 5099-5105](#ch23-main-5080-5117)).

By blocking `S2` until `S1` commits, the database guarantees that the only possible equivalent serial order is <S1, S2>, preventing a cycle in the precedence graph before it can even form. This is the practical application of serializability theory: a protocol that actively shapes the schedule in real-time to ensure it always corresponds to an acyclic graph.

---

#### Check Your Understanding

1.  **Schedules and Conflicts:** Consider two transactions: T1 transfers $100 from account A to account B. T2 calculates the total balance of accounts A and B.
    *   T1: `READ(A)`, `A = A - 100`, `WRITE(A)`, `READ(B)`, `B = B + 100`, `WRITE(B)`
    *   T2: `READ(A)`, `READ(B)`, `PRINT(A + B)`
    Write down an interleaved schedule for T1 and T2 that is *not* serializable and would cause T2 to print an incorrect total.
2.  **Precedence Graphs:** Draw the precedence graph for the following schedule. Is it conflict-serializable? If so, what is the equivalent serial schedule?
    *   Schedule: `W1(X)`, `R2(X)`, `W2(Y)`, `R1(Y)`, `C1`, `C2`
    (W1(X) means T1 writes to X; R2(X) means T2 reads from X; C1 means T1 commits)

---

We have now established our goal: to only permit conflict-serializable schedules. We also have a theoretical tool, the precedence graph, to identify them. But a database cannot wait for a schedule to finish, draw a graph, and then retroactively declare it a failure. It needs a protocol—a set of rules—that transactions can follow to *guarantee* that only serializable schedules are ever produced. The most common and influential of these protocols is Strict Two-Phase Locking, the subject of our next section.

## Two-Phase Locking: A Protocol for Serializability

The principle of serializability gives us a clear definition of correctness: any interleaved schedule of operations must produce the same result as *some* serial execution of the same transactions. This is our "gold standard." But a definition is not a mechanism. How does a database system actually enforce this standard? How does it prevent the dirty reads, non-repeatable reads, and phantom phenomena that lead to corrupted data?

The most common approach is to control access to data using locks. A lock is like a reservation on a piece of data—a tuple, a page, or an entire table. Before a transaction can read or write an object, it must first acquire a lock on it. If another transaction already holds a conflicting lock, the requesting transaction must wait. This is the fundamental idea behind a family of techniques called **concurrency control protocols**.

However, simply using locks is not enough. A naive protocol where transactions lock data just before use and unlock it immediately after is vulnerable to the very anomalies we're trying to prevent. Imagine one transaction locks a row, updates it, and immediately unlocks it. A second transaction could then read this uncommitted value, leading to a classic dirty read. If the first transaction later aborts, the second transaction has acted on phantom information. The key to correctness lies not just in *whether* we lock, but in the *rules* that govern when locks can be acquired and released. The most influential and widely implemented of these rule sets is the **Two-Phase Locking (2PL)** protocol.

Source excerpts:

#### `TwoPhaseLockingPolicy` in `77-buzzdb.cpp:4250-4298` <a id="ch23-twophaselockingpolicy-4250-4298"></a>

The concrete implementation of the ConcurrencyControlPolicy interface that enforces Two-Phase Locking. This class contains the core logic for acquiring locks before access and releasing them after commit/abort.

```cpp {4270,4292,4296}
4250	class TwoPhaseLockingPolicy : public ConcurrencyControlPolicy {
4251	private:
4252	    LockManager& lock_manager;
4253	
4254	public:
    ...
4262	    void begin(int) override {}
4263	
4264	    ConcurrencyControlResult beforeAccess(
4265	            const ConcurrencyControlRequest& request) override {
4266	        ConcurrencyControlResult policy_result;
4267	        LockMode mode = lockModeForAccess(request.access_type);
4268	
4269	        for (const auto& resource : request.resources) {
4270	            auto lock_result = lock_manager.acquire(
4271	                request.txn_id,
4272	                resource,
4273	                mode,
4274	                [](const std::string&) {});
4275	            policy_result.waited = policy_result.waited || lock_result.waited;
4276	            if (lock_result.deadlock) {
4277	                policy_result.granted = false;
4278	                policy_result.deadlock = true;
4279	                policy_result.cycle = std::move(lock_result.cycle);
4280	                return policy_result;
4281	            }
4282	        }
4283	
4284	        return policy_result;
4285	    }
4286	
4287	    ConcurrencyControlResult beforeCommit(int) override {
4288	        return {};
4289	    }
4290	
4291	    void afterCommit(int txn_id) override {
4292	        lock_manager.releaseAll(txn_id);
4293	    }
4294	
4295	    void abort(int txn_id) override {
4296	        lock_manager.releaseAll(txn_id);
4297	    }
4298	};
```

### The Two-Phase Rule

Two-Phase Locking is a protocol that guarantees serializability by imposing a simple, yet powerful, rule on the lifecycle of a transaction. It divides a transaction's execution into two distinct phases: a **growing phase** and a **shrinking phase**.

1.  **Growing Phase:** During this phase, a transaction can acquire any number of locks (e.g., by requesting shared locks for reads or exclusive locks for writes). It can upgrade locks (for instance, from shared to exclusive), but it cannot release any locks.

2.  **Shrinking Phase:** Once the transaction releases its first lock, it enters the shrinking phase. During this phase, it can release any of its existing locks, but it is strictly forbidden from acquiring any new ones.

The transition from the growing phase to the shrinking phase is a point of no return. A transaction's "lock point" is the moment it acquires its final lock. Everything before this point is the growing phase; everything after is the shrinking phase.

This rule might seem arbitrary at first, but it is the key to 2PL's power. It works by ensuring that any conflicts between transactions establish a consistent ordering. Recall that a non-serializable schedule corresponds to a cycle in the precedence graph, where T1 must come before T2 (due to a conflict on some data item X) and T2 must also come before T1 (due to a conflict on item Y). The two-phase rule makes such cycles impossible.

Let's see why. Suppose we have a schedule that creates a precedence graph cycle: T1 → T2 and T2 → T1.
*   The T1 → T2 edge means T1 accessed a resource (say, A) before T2 did in a conflicting way. For this to happen, T1 must have held a lock on A, and T2 had to wait for it. This implies T1 released its lock on A *before* T2 acquired its lock on A.
*   The T2 → T1 edge means T2 accessed a resource (say, B) before T1 did in a conflicting way. By the same logic, T2 must have released its lock on B *before* T1 acquired its lock on B.

Now, let's map this onto the timeline of each transaction:
*   In T1's timeline: It must acquire the lock on A, and later, acquire the lock on B. In between, it must have released the lock on A.
*   In T2's timeline: It must acquire the lock on B, and later, acquire the lock on A. In between, it must have released the lock on B.

Putting it together, for the cycle to occur:
1.  T1 releases its lock on A.
2.  T2 acquires its lock on A.
3.  T2 releases its lock on B.
4.  T1 acquires its lock on B.

Look closely at transaction T1. It released a lock on A (step 1) and later tried to acquire a new lock on B (step 4). This directly violates the two-phase rule. By releasing the lock on A, T1 entered its shrinking phase and was therefore forbidden from acquiring the new lock on B. The same violation occurs for T2. The 2PL protocol would have prevented this schedule from ever occurring, thus breaking the cycle and guaranteeing serializability.

### Strict 2PL: The Practical Standard

While basic 2PL guarantees serializability, it has a significant practical weakness: it does not prevent cascading aborts. A transaction in its shrinking phase can release locks on data it has modified *before* it has committed. Another transaction can then acquire those locks, read the modified data, and proceed with its own work.

Consider the following schedule, which obeys the 2PL rule but causes a serious problem:

| Time | Transaction T1 (Updates seat 1A) | Transaction T2 (Reads seat 1A) | State of Seat 1A |
| :--- | :--- | :--- | :--- |
| t1 | `Lock-X(1A)` | | `(status: available)` |
| t2 | `Write(1A, status: booked)` | | `(status: booked)` |
| t3 | `Unlock(X, 1A)` *(Enters shrinking phase)* | | `(status: booked)` |
| t4 | | `Lock-S(1A)` | `(status: booked)` |
| t5 | | `Read(1A)` *(Reads "booked")* | `(status: booked)` |
| t6 | **ABORT!** *(e.g., payment failed)* | | `(status: available)` |
| t7 | | ... continues work based on "booked" ... | |

At time `t5`, T2 has performed a dirty read. It has read data modified by T1, which is still an uncommitted transaction. When T1 aborts at `t6`, the database must undo its changes, reverting seat 1A to "available." But T2 is now operating under the false assumption that the seat is booked. To maintain consistency, the system has no choice but to abort T2 as well. This is a **cascading abort**. If a third transaction, T3, had read data written by T2, it too would have to be aborted, and so on. Chasing down these dependencies is complex and computationally expensive.

We can stop that chain reaction with a small addition to two-phase locking. In **Strict Two-Phase Locking (Strict 2PL)**, the rule is:

> Keep every exclusive lock until the transaction commits or finishes rolling back.

What about shared locks? Strict 2PL still obeys the two-phase rule: once you start releasing locks, you can't acquire new ones. But it doesn't require you to keep every shared lock until the end. **Rigorous 2PL** does. That's the stronger policy BuzzDB uses. Its shrinking phase is particularly easy to find: look for the call to `releaseAll`.

Let's re-examine our problematic schedule under Strict 2PL.

```
    Basic 2PL (potential for cascading aborts)

    Time
     |
     |   T1 (updates A)                 T2 (reads A)
     |   -------------------------      -------------------------
    t1   Lock-X(A)
     |   Write(A)
    t2   Unlock(A)  <-- Early release!
     |                                  Lock-S(A)
    t3                                  Read(A)  <-- Dirty Read
     |
    t4   ABORT!
     |                                  MUST ALSO ABORT! (Cascading)
     |
     v
```

```
    Strict 2PL (cascadeless)

    Time
     |
     |   T1 (updates A)                 T2 (reads A)
     |   -------------------------      -------------------------
    t1   Lock-X(A)
     |   Write(A)
     |                                  Lock-S(A) -> BLOCKS
    t2                                  (waits for T1 to finish)
     |
     |
    t3   COMMIT
     |   Unlock(A)  <-- Release at end
     |                                  Lock-S(A) -> GRANTED
    t4                                  Read(A)  <-- Reads committed data
     |
     v
```

Under Strict 2PL, T1 holds its exclusive lock on seat 1A until it either commits or aborts. When T2 requests a shared lock at time `t2`, its request is blocked. It must wait. If T1 commits, it releases its locks, and T2 is then free to acquire its lock and read the newly committed, correct data. If T1 aborts, it releases its locks after its changes have been rolled back; T2 will then acquire its lock and read the original, correct data. In either case, a dirty read is impossible.

By preventing dirty reads, Strict 2PL guarantees that schedules are **cascadeless**. It is a stronger guarantee than serializability alone, providing both correctness and robustness in the face of transaction failures. Because of its simplicity and power, when developers refer to "two-phase locking," they are almost always referring to Strict 2PL.

### Implementing Strict 2PL in BuzzDB

BuzzDB provides a clean and modular implementation of rigorous 2PL through its `TwoPhaseLockingPolicy` class. This class is an implementation of the `ConcurrencyControlPolicy` interface, which allows the database to be configured with different concurrency strategies. Let's examine how this policy enforces the rules we've just discussed.

```cpp
class TwoPhaseLockingPolicy : public ConcurrencyControlPolicy {
private:
    LockManager& lock_manager;

public:
    explicit TwoPhaseLockingPolicy(LockManager& lock_manager)
        : lock_manager(lock_manager) {}

    // ... method implementations ...
};
```

The policy's design highlights an important architectural principle: separation of concerns. The `TwoPhaseLockingPolicy` doesn't manage lock queues or wait-for graphs itself. Instead, it holds a reference to a system-wide `LockManager`. The policy's job is to decide *when* to acquire and release locks, according to the 2PL protocol. The `LockManager`'s job is to handle the low-level mechanics of *how* to grant locks, block transactions, and detect deadlocks.

The growing phase of the protocol is implemented entirely within the [`beforeAccess` (lines 4264-4284)](#ch23-twophaselockingpolicy-4250-4298) method. The database engine calls this method just before it attempts to read or write any data on behalf of a transaction.

This method embodies the growing phase. For every resource the transaction needs to access (e.g., for every tuple in a `SELECT` or `UPDATE` statement), it iterates and calls `lock_manager.acquire`. The lock mode is determined based on the access type—typically a shared (S) lock for reads and an exclusive (X) lock for writes. If the `LockManager` cannot grant the lock immediately because of a conflict, it will block the transaction's thread, and the `acquire` call will not return until the lock is granted. This is the core mechanism that forces one transaction to wait for another. The transaction continues to acquire locks as it executes, but notice what's missing: there is no corresponding `release` call. This is the essence of the growing phase.

Where does BuzzDB keep that stronger promise? Look at `afterCommit` and [`abort` (lines 4291-4296)](#ch23-twophaselockingpolicy-4250-4298).

Both methods call `lock_manager.releaseAll(txn_id)`. On the commit path, the work is committed before the locks go away. On the abort path, the changes are rolled back first. Either way, a waiting reader won't be turned loose on a half-finished update.

### Strict 2PL in Action

Let's trace a concrete scenario to see how these components work together to prevent a concurrency anomaly. Imagine our airline reservation system is running a workload with two concurrent transactions:
*   **T1 (Writer):** A customer is booking seat 1A on flight 123. This transaction needs to update the `seats` table, changing the status of row `(flight_id: 123, seat_num: '1A')` from 'available' to 'booked'. This requires an exclusive lock.
*   **T2 (Reader):** An analyst is generating a report of all available seats on flight 123. This transaction needs to read from the `seats` table and requires a shared lock on the rows it inspects.

Suppose their operations interleave in the following way:

1.  **T1 starts.** It issues an `UPDATE` statement for seat 1A.
2.  The database engine prepares to modify the row for seat 1A. Before it touches the data page, it calls `TwoPhaseLockingPolicy::beforeAccess` for T1.
3.  Inside `beforeAccess`, the code determines an `X` (exclusive) lock is needed. It calls `lock_manager.acquire(t1_id, resource_for_seat_1A, X_MODE)`.
4.  Assuming no other transaction holds a lock on this seat, the `LockManager` grants the X-lock to T1. The `acquire` call returns immediately.
5.  T1 proceeds to modify the seat's data in a memory buffer. The change is not yet visible to other transactions.
6.  **T2 starts.** It issues a `SELECT` statement to find available seats on flight 123.
7.  The query executor begins scanning the `seats` table. When it reaches the row for seat 1A, it must first get permission from the concurrency control policy. It calls `TwoPhaseLockingPolicy::beforeAccess` for T2.
8.  Inside `beforeAccess`, the code determines an `S` (shared) lock is needed. It calls `lock_manager.acquire(t2_id, resource_for_seat_1A, S_MODE)`.
9.  This time, the `LockManager` checks its internal state and finds that T1 already holds an X-lock on the resource. An X-lock is incompatible with a new S-lock request. The `LockManager` cannot grant the lock. It adds T2 to the wait queue for the resource and puts T2's execution thread to sleep. The call to `acquire` for T2 **does not return**.
10. **T1 continues its work.** It might update other records (acquiring more locks along the way, continuing its growing phase), and eventually, the customer's payment is confirmed. T1 issues a `COMMIT`.
11. The database writes T1's changes to the log and data files, making them permanent. After the commit is successful, the engine calls `TwoPhaseLockingPolicy::afterCommit(t1_id)`.
12. The `afterCommit` method calls `lock_manager.releaseAll(t1_id)`. The X-lock on seat 1A is now released.
13. The `LockManager` sees that the lock is free and that T2 is waiting for it. It wakes up T2's thread and grants it the S-lock. The `acquire` call from step 9 finally returns.
14. T2 is now free to read the row for seat 1A. It sees the committed value: 'booked'. The report correctly excludes this seat from the list of available ones.

The protocol worked perfectly. The `lock_manager.acquire` call, orchestrated by the `TwoPhaseLockingPolicy`, forced the reader (T2) to wait until the writer (T1) had completed its work and made its changes durable. A dirty read was averted, and both transactions saw a consistent view of the database, just as if they had run one after the other. This is the practical guarantee of serializability delivered by Strict Two-Phase Locking.

> #### Check Your Understanding
>
> 1.  **Protocol Variants:** The `afterCommit` and `abort` methods in BuzzDB's `TwoPhaseLockingPolicy` release all locks at once. Suppose you were asked to modify the policy to implement *basic* (non-strict) 2PL. What new method would you need to add to the `ConcurrencyControlPolicy` interface, and where in the transaction lifecycle would it be called? What specific anomaly would this change re-introduce?
>
> 2.  **Deadlocks:** The `beforeAccess` method checks for a deadlock (`if (lock_result.deadlock)`). Describe a simple sequence of `UPDATE` statements from two transactions, T1 and T2, operating on two rows, A and B, that would cause the `LockManager` to detect a deadlock. How does aborting one transaction resolve the situation?
>
> 3.  **Policy Design:** Why is it beneficial for the `TwoPhaseLockingPolicy` to delegate the actual lock management to a separate `LockManager` object instead of implementing the lock tables and wait queues itself? What does this say about the system's overall design?

## The Trade-off: SQL Isolation Levels

Two-phase locking gives us conflict serializability when the locks cover all the conflicts, including ones involving newly inserted rows. Holding exclusive locks to the end also keeps readers away from uncommitted writes. BuzzDB goes one step further and keeps the readers' locks too.

Given such a powerful guarantee, a natural question arises: why would a database system ever offer anything less? If serializability is the definition of correctness, why not use it for every transaction, all the time? The answer, as is so often the case in systems engineering, comes down to a trade-off between correctness and performance. The guarantees of serializability are not free. The very mechanism that provides them—holding locks for the duration of a transaction—can become a significant performance bottleneck.

Imagine a long-running transaction, perhaps an analytics query that scans millions of rows to generate a quarterly report. Under BuzzDB's rigorous 2PL policy, this transaction would acquire shared locks on every row it reads and hold them until the entire report is generated. While it runs, any other transaction attempting to update one of those millions of rows must wait. If the report takes minutes or even hours to run, those locks could bring a huge portion of the database to a standstill, severely limiting the system's ability to process other, shorter transactions. The overall throughput, or the number of transactions the system can complete per second, would plummet.

Source excerpts:

#### `IsolationLevel` in `74-buzzdb.cpp:2868-2873` <a id="ch23-isolationlevel-2868-2873"></a>

The C++ enum defining the four standard SQL isolation levels, introduced in an intermediate version to make the concepts concrete.

```cpp {2869-2872}
2868	enum class IsolationLevel {
2869	    ReadUncommitted,
2870	    ReadCommitted,
2871	    RepeatableRead,
2872	    Serializable
2873	};
```

#### `TransactionManager::afterStatement` in `74-buzzdb.cpp:4383-4393` <a id="ch23-transactionmanager-afterstatemen-4383-4393"></a>

Shows a specific implementation detail for READ COMMITTED: releasing read (S) locks after each statement, which allows non-repeatable reads but prevents dirty reads.

```cpp {4387-4389}
4383	    void afterStatement(const TxnPtr& txn, ParsedStatement::Kind kind) {
4384	        if (!txn) {
4385	            return;
4386	        }
4387	        if (isolation_level == IsolationLevel::ReadCommitted &&
4388	            kind == ParsedStatement::Kind::Select) {
4389	            lock_manager.releaseReadLocks(txn->id);
4390	            std::cout << "READ COMMITTED: released statement read locks for txn "
4391	                      << txn->id << "." << std::endl;
4392	        }
4393	    }
```

#### `main` in `74-buzzdb.cpp:5066-5078` <a id="ch23-main-5066-5078"></a>

At repeatable read, the same scan runs on either side of a committed insert. Compare the two results.

```cpp {5069,5073,5077}
5066	    db.setIsolationLevel(IsolationLevel::RepeatableRead);
5067	    auto rrReader = db.beginTransaction();
5068	    std::cout << "\nRR1 first scan: available seats.\n";
5069	    db.execute(rrReader, "SELECT {*} FROM seats WHERE status = available");
5070	
5071	    auto rrWriter = db.beginTransaction();
5072	    std::cout << "\nRR2 inserts available seat 3A while RR1 is still open.\n";
5073	    db.execute(rrWriter, "INSERT INTO seats VALUES (9, 1, 3A, available, unassigned)");
5074	    db.commit(rrWriter);
5075	
5076	    std::cout << "\nRR1 repeats the same predicate scan and sees the phantom.\n";
5077	    db.execute(rrReader, "SELECT {*} FROM seats WHERE status = available");
5078	    db.commit(rrReader);
```

This tension between isolation and concurrency is fundamental. The stronger the isolation guarantees, the more a transaction is protected from the effects of other concurrent transactions. But this protection comes at the cost of holding more locks for longer periods, which reduces the potential for parallelism. Recognizing this trade-off, the SQL standard does not mandate that all transactions run with serializable isolation. Instead, it defines a series of **isolation levels**, allowing developers to choose the appropriate balance of performance and correctness for their specific application needs.

### Why Not Always Use Serializable?

The cost of serializability is concurrency. Every lock a transaction holds is a resource that another transaction might need. When one transaction holds a lock, any other transaction that requests a conflicting lock must block and wait. This waiting is the primary source of reduced concurrency.

Consider two factors that determine the performance impact of locking:
1.  **The number of locks acquired:** A query that scans an entire table will conflict with far more concurrent updates than a query that looks up a single row by its primary key.
2.  **The duration for which locks are held:** A transaction that holds a lock for a few milliseconds has a much smaller impact on throughput than one that holds the same lock for several seconds or minutes.

Rigorous 2PL holds both shared and exclusive locks until commit or rollback. For a transaction that reads many rows and then performs a complex calculation before committing, this "hold until the end" policy can be punishing to system performance. Other transactions may pile up, waiting for locks to be released, leading to high latency and low throughput.

For many applications, this trade-off is not worth it. A social media application displaying a user's feed does not need a perfectly consistent, serializable view of all posts. If a new post is added while the user is scrolling, it is perfectly acceptable for it to appear on a subsequent refresh. The cost of serializable locking to prevent such a minor "anomaly" would be far too high. In contrast, a banking application transferring funds between two accounts absolutely requires strong consistency; the cost of an error is much higher than the cost of reduced concurrency.

This is the motivation for SQL isolation levels. They provide a standardized vocabulary for developers to tell the database, "For this transaction, I am willing to accept certain types of anomalies in exchange for better performance." The database, in turn, can use this information to relax its locking protocol, for example, by releasing certain locks earlier than it would under rigorous 2PL. This allows for more concurrency, but as we will see, it requires the application developer to understand exactly what guarantees they are giving up.

### The Four Standard Levels

The SQL standard defines four isolation levels, each offering a different set of guarantees. These levels are best understood by which of the three read phenomena—Dirty Reads, Non-Repeatable Reads, and Phantoms—they permit. BuzzDB defines these four levels in an internal [`enum` (lines 2868-2872)](#ch23-isolationlevel-2868-2873), which provides a clear way to configure the database's behavior.

Let's examine each level, from weakest to strongest, and see how they correspond to the anomalies we've studied.

1.  **READ UNCOMMITTED**: This is the most permissive level. A transaction operating at this level can read changes made by other transactions that have not yet been committed. This exposes it to **Dirty Reads (P1)**. If the other transaction subsequently aborts, the first transaction will have read data that, in a sense, never officially existed. Because it allows dirty reads, it is also susceptible to non-repeatable reads and phantoms.

2.  **READ COMMITTED**: This level strengthens the guarantee slightly: a transaction is only allowed to read data that has been committed. This prevents dirty reads. However, it does not prevent **Non-Repeatable Reads (P2)**. Within a single transaction, if a row is read twice, it's possible for another transaction to have modified and committed a change to that row in the intervening time. The second read will see a different value than the first. This is the default isolation level for many popular database systems, including PostgreSQL and SQL Server.

3.  **REPEATABLE READ**: This level adds another layer of protection. It guarantees that if a transaction reads a row, any subsequent read of that *same row* within the same transaction will yield the exact same values. It prevents both dirty reads and non-repeatable reads. However, it is still vulnerable to **Phantoms (P3)**. While existing rows are guaranteed not to change, new rows may be inserted by other transactions that match the search criteria of a query. If a query is run twice, it may return a new "phantom" row on the second execution.

4.  **SERIALIZABLE**: This is the most restrictive level, providing the full guarantee of serializability. It prevents all three phenomena: Dirty Reads, Non-Repeatable Reads, and Phantoms. The database ensures that the outcome of running any set of concurrent serializable transactions is equivalent to some serial execution of those same transactions.

The relationship between the levels and the anomalies they prevent is summarized in the table below.

| Isolation Level    | Dirty Read (P1) | Non-Repeatable Read (P2) | Phantom (P3) |
| ------------------ | :-------------: | :----------------------: | :----------: |
| READ UNCOMMITTED   |    Possible     |         Possible         |   Possible   |
| READ COMMITTED     |  Not Possible   |         Possible         |   Possible   |
| REPEATABLE READ    |  Not Possible   |       Not Possible       |   Possible   |
| SERIALIZABLE       |  Not Possible   |       Not Possible       | Not Possible |

The test driver in BuzzDB provides a concrete demonstration of these behaviors. It systematically sets the database to each isolation level and executes a pair of transactions designed to expose the corresponding anomaly.

-   At `READ UNCOMMITTED`, transaction `RU2` reads a change to seat `1A` made by `RU1` *before* `RU1` commits. When `RU1` later aborts, `RU2` is left having seen a dirty value (see [`main`, lines 5044-5049](#ch23-main-5037-5064)).

-   At `READ COMMITTED`, transaction `RC1` reads seat `1B`. Then, `RC2` updates and commits a change to that same seat. When `RC1` reads `1B` a second time, it sees the new, committed value, demonstrating a non-repeatable read (see [`main`, lines 5053-5063](#ch23-main-5037-5064)).

-   At `REPEATABLE READ`, transaction `RR1` scans for all seats with the status `available`. While it is still active, transaction `RR2` inserts a *new* seat (`3A`) that also has the status [`available` (lines 5068-5077)](#ch23-main-5066-5078) and commits. When `RR1` repeats its scan, the new seat `3A` appears as a phantom.

These examples show that the isolation levels are not just theoretical concepts; they correspond to specific, observable behaviors that can be controlled by changing the database's configuration.

### Implementing Levels with Lock Duration

How does a database system actually implement these different levels of isolation? The key lies in adjusting the locking protocol, specifically by changing how long locks are held. The duration of a lock directly impacts which anomalies are possible.

With rigorous 2PL on individual rows, the rows we've read stay put through the end of the transaction. That's enough for repeatable reads of those rows. Is it enough to repeat a search?
-   It prevents dirty reads because it requires any transaction that modifies a row to hold an X-lock until it commits. Any other transaction attempting to read that row must wait for the X-lock to be released, by which time the data is committed.
-   It prevents non-repeatable reads because when a transaction reads a row, it acquires an S-lock and holds it until the transaction terminates. No other transaction can acquire a conflicting X-lock to modify the row during this time.

To implement a weaker level like `READ COMMITTED`, we must relax this protocol. The goal is to prevent dirty reads but allow non-repeatable reads. We can achieve this by continuing to hold X-locks until the transaction ends, but releasing S-locks much earlier. BuzzDB implements exactly this strategy. The `TransactionManager` has a method, [`afterStatement` (lines 4383-4391)](#ch23-transactionmanager-afterstatemen-4383-4393), that is called after each SQL statement completes.

This code contains the core logic for the `READ COMMITTED` level. If the current isolation level is `ReadCommitted` and the statement that just finished was a `SELECT`, the system immediately releases all S-locks (`read locks`) held by the transaction. X-locks, however, are not affected and will still be held until the transaction commits or aborts.

Let's trace the non-repeatable read from the BuzzDB example to see how this works:
1.  Transaction `RC1` begins at the `READ COMMITTED` level.
2.  `RC1` executes `SELECT {*} FROM seats WHERE seat_no = 1B`. To do this, it acquires an S-lock on the tuple for seat `1B`.
3.  The `SELECT` statement finishes. The `TransactionManager` calls `afterStatement`. The conditions in the `if` statement are met, so `lock_manager.releaseReadLocks(txn->id)` is called. The S-lock on seat `1B` is released, even though `RC1` is still active.
4.  Transaction `RC2` begins and executes `UPDATE seats SET ... WHERE seat_no = 1B`.
5.  Because `RC1` is no longer holding an S-lock on the row, `RC2` is free to acquire an X-lock. It modifies the row.
6.  `RC2` commits, releasing its X-lock.
7.  `RC1` executes its `SELECT` statement a second time. It re-acquires an S-lock on seat `1B` and now reads the new value committed by `RC2`.

By releasing S-locks at the statement boundary instead of the transaction boundary, the system opens a window for another transaction to make a conflicting change. This allows for greater concurrency—`RC2` did not have to wait for `RC1` to finish—at the cost of allowing a non-repeatable read.

What about `READ UNCOMMITTED`? The most common implementation is to simply not acquire S-locks for `SELECT` statements at all. If a read operation doesn't request a lock, the lock manager won't prevent it from reading a row that is currently X-locked by another transaction. This is the fastest option but provides the fewest guarantees.

This gives us a clear spectrum of S-lock durations corresponding to the different isolation levels:
-   **READ UNCOMMITTED**: S-locks are not acquired for reads.
-   **READ COMMITTED**: S-locks are held for the duration of a single statement.
-   **REPEATABLE READ**: S-locks are held for the duration of the transaction.

In all of these lock-based levels, X-locks are held until the transaction terminates to prevent "dirty writes," where one uncommitted transaction overwrites another's uncommitted change.

### Revisiting the Phantom Problem

This brings us to the final and most subtle anomaly: the phantom. Why does `REPEATABLE READ`, which diligently holds S-locks on every row it reads until the transaction completes, still fail to prevent phantoms?

The root of the problem is that row-level locking can only place locks on items that *exist*. When a transaction like `RR1` in the BuzzDB example executes `SELECT {*} FROM seats WHERE status = available`, the database identifies all the rows that currently satisfy this condition and places S-locks on them. This effectively freezes those specific rows, preventing them from being updated or deleted by other transactions.

However, this says nothing about rows that do not yet exist. When transaction `RR2` executes `INSERT INTO seats ...` with a new seat that also has the status `available`, it is creating a new row. Since this row did not exist when `RR1` performed its scan, `RR1` could not have placed a lock on it. `RR2` is free to acquire an X-lock on its new row, insert it into the table, and commit.

When `RR1` executes its `SELECT` query a second time, the database re-evaluates the predicate `status = available`. It finds all the rows it originally locked, and it also finds the new row inserted by `RR2`. This new row, which seems to have appeared from nowhere, is the phantom.

To prevent phantoms, a transaction needs to lock more than just the rows it sees; it needs to lock the *query* itself. It needs a way to tell the database, "I am interested in the set of all rows that satisfy the predicate `status = available`. Please ensure that no other transaction can add a new row to this set until I am finished."

This concept is known as **predicate locking**. Instead of locking individual rows, the system places a lock on the logical predicate from the query's `WHERE` clause. Any other transaction attempting to `INSERT`, `UPDATE`, or `DELETE` a row must check if its change would affect the set of rows matched by any locked predicates. In our example, `RR2`'s `INSERT` would be blocked because the new row it's trying to create matches `RR1`'s locked predicate.

The BuzzDB test driver for the `SERIALIZABLE` level hints at this very mechanism (see [`main`, line 5108](#ch23-main-5080-5117)).

This log message suggests that the first transaction, `S1`, has acquired a lock on the predicate `seats.status=available`. The second transaction, `S2`, is blocked when it tries to insert a new row that matches this predicate. `S2` must wait until `S1` commits and releases its predicate lock.

Implementing predicate locking efficiently is a notoriously difficult problem in database systems. A more common and practical approach to achieving serializability is a technique called **next-key locking**, which we will explore in the chapter on B+ Tree concurrency. For now, the key takeaway is that moving from `REPEATABLE READ` to `SERIALIZABLE` requires a more powerful locking mechanism than simple row-level locks—one that can prevent new rows from being added to a query's result set.

> #### Check Your Understanding
>
> 1.  **Scenario Analysis:** An e-commerce website has a long-running daily report that calculates the total sales value for all "shipped" orders. While this report is running, customer service agents are frequently updating the status of individual orders from "processing" to "shipped". If the report runs at the `READ COMMITTED` isolation level, what potential anomaly could occur? Would `REPEATABLE READ` solve this problem?
>
> 2.  **Design Choice:** You are designing the "like" button feature for a popular photo-sharing app. When a user likes a photo, the system increments a counter in the database. Concurrently, many other users might be viewing the like count for that same photo. What is the most appropriate isolation level for the read-only transactions that just fetch the like count? Justify your choice in terms of performance and correctness.
>
> 3.  **Implementation Detail:** Based on BuzzDB's `afterStatement` logic, what happens to the locks held by a transaction at `READ COMMITTED` level after it executes an `UPDATE` statement? Are any locks released? Why or why not?

## From Logic to Policy: A Flexible Design

An isolation level tells us what a transaction may observe. It doesn't prescribe a particular lock schedule. For instance, a locking implementation of `READ COMMITTED` might release read locks at the end of a statement. A `SERIALIZABLE` implementation using 2PL needs to protect the search itself against phantoms, perhaps by locking a range of index keys. No amount of waiting to release a row lock will protect a row that doesn't exist yet.

How should a system accommodate these different sets of rules? The most straightforward approach is to place conditional logic inside the core transaction management component. A central `TransactionManager` could inspect the current transaction's isolation level and execute the appropriate logic. It might contain code that says, "If the isolation level is `READ COMMITTED` and the statement just executed was a `SELECT`, then it's safe to release any read locks acquired by that statement."

This approach is simple to understand and quick to implement for one or two variations. However, as a database system evolves, this design reveals its weaknesses. The `TransactionManager` becomes a monolithic class, burdened with the details of every concurrency scheme the system supports. Adding a new isolation level, or an entirely different concurrency model like optimistic or multiversion concurrency control, requires modifying this central, critical component. The logic for a single isolation level becomes scattered across multiple methods, making it difficult to reason about its behavior as a whole. This creates a system that is rigid, brittle, and difficult to maintain or extend.

Source excerpts:

#### `ConcurrencyControlPolicy` in `77-buzzdb.cpp:4238-4248` <a id="ch23-concurrencycontrolpolicy-4238-4248"></a>

The abstract base class for concurrency control, demonstrating the Strategy Pattern. It defines the interface that the Transaction Manager uses to delegate decisions about locking and isolation.

```cpp {4243-4247}
4238	class ConcurrencyControlPolicy {
4239	public:
4240	    virtual ~ConcurrencyControlPolicy() = default;
4241	    virtual std::string name() const = 0;
4242	    virtual void begin(int txn_id) = 0;
4243	    virtual ConcurrencyControlResult beforeAccess(
4244	        const ConcurrencyControlRequest& request) = 0;
4245	    virtual ConcurrencyControlResult beforeCommit(int txn_id) = 0;
4246	    virtual void afterCommit(int txn_id) = 0;
4247	    virtual void abort(int txn_id) = 0;
4248	};
```

#### `TransactionManager` in `77-buzzdb.cpp:4327-4439` <a id="ch23-transactionmanager-4327-4439"></a>

The refactored Transaction Manager, which now holds a `ConcurrencyControlPolicy` object and delegates all access requests to it, demonstrating a clean separation of mechanism and policy.

```cpp {4339,4350,4356,4433}
4327	    void useTwoPhaseLockingPolicy() {
4328	        concurrency_control_policy =
4329	            std::make_unique<TwoPhaseLockingPolicy>(lock_manager);
4330	    }
4331	
4332	    std::string concurrencyControlPolicyName() const {
4333	        return concurrency_control_policy->name();
4334	    }
4335	
4336	    TxnPtr begin(int txn_id) {
4337	        std::cout << "BEGIN txn " << txn_id << std::endl;
4338	        auto txn = std::make_shared<TxnContext>(TxnContext{txn_id});
4339	        concurrency_control_policy->begin(txn_id);
4340	        return txn;
4341	    }
4342	
4343	    ConcurrencyControlResult prepareCommit(const TxnContext& txn) {
4344	        return concurrency_control_policy->beforeCommit(txn.id);
4345	    }
4346	
4347	    void commit(TxnContext& txn) {
4348	        txn.state = TxnContext::COMMITTED;
4349	        std::cout << "COMMIT txn " << txn.id << std::endl;
4350	        concurrency_control_policy->afterCommit(txn.id);
4351	    }
4352	
4353	    void abort(TxnContext& txn) {
4354	        txn.state = TxnContext::ABORTED;
4355	        std::cout << "ABORT txn " << txn.id << std::endl;
4356	        concurrency_control_policy->abort(txn.id);
4357	    }
    ...
4429	                      << " access to " << resourceLabel(resource)
4430	                      << "." << std::endl;
4431	        }
4432	
4433	        auto result = concurrency_control_policy->beforeAccess({
4434	            txn->id,
4435	            access_type,
4436	            resources
4437	        });
4438	        if (result.deadlock) {
4439	            std::cout << "Deadlock detected in waits-for graph: "
```

See [`afterStatement` (lines 4383-4393)](#ch23-transactionmanager-afterstatemen-4383-4393).

### The Problem with Hardcoded Rules

An earlier version of BuzzDB illustrates this exact challenge. The `TransactionManager` was responsible not only for tracking the state of transactions but also for directly implementing the rules for different isolation levels. This led to code where the general workflow of transaction processing was entangled with policy decisions specific to a single isolation level.

Consider the implementation of `READ COMMITTED`. This level prevents dirty reads by ensuring a transaction only reads committed data, but it allows non-repeatable reads. A transaction might read a value, and then, after another transaction commits a change to that value, read it again and see the new version. This behavior is typically implemented by holding read (S) locks only for the duration of a single statement, not for the entire transaction.

In BuzzDB v74, this rule was hardcoded directly into the `TransactionManager`'s [`afterStatement` (lines 4383-4391)](#ch23-transactionmanager-afterstatemen-4383-4393) method, which is called by the executor after each SQL statement completes.

At first glance, this code seems reasonable. It correctly identifies the exact condition under which locks should be released for `READ COMMITTED`. However, it represents a design flaw. The `TransactionManager` now has an explicit dependency on the semantics of `READ COMMITTED`.

What happens when we want to add `REPEATABLE READ`? We would need to add more conditional checks. What if we want to implement a completely different concurrency control scheme, like Snapshot Isolation, which doesn't use locking in the same way? We would have to add a top-level `if` statement that checks which *protocol* is active, and then, within that, check which *isolation level* is active. The `TransactionManager` would quickly become a complex web of `if-else` and `switch` statements, making it a bottleneck for future development and a source of potential bugs. This design violates a core software engineering principle: the separation of mechanism and policy. The `TransactionManager` should provide the *mechanism* for transaction execution, but the *policy* for how concurrency is managed should be separate.

### The Strategy Pattern Solution

To solve this problem, BuzzDB was refactored to cleanly separate the responsibilities of transaction management from the specifics of concurrency control. The new design introduces an abstraction for the concurrency control policy, allowing different strategies to be "plugged in" without changing the `TransactionManager` itself. This is a classic software design solution known as the **Strategy Pattern**.

The core of this new design is the [`ConcurrencyControlPolicy` (lines 4238-4247)](#ch23-concurrencycontrolpolicy-4238-4248) abstract base class. It defines a standard interface, or contract, that any concurrency control strategy must implement.

This interface establishes a set of hooks into the transaction lifecycle. The `TransactionManager` will call these methods at the appropriate times, delegating all policy decisions to the concrete object that implements this interface.

-   `begin`, `afterCommit`, and `abort` are invoked at the start and end of a transaction, allowing the policy to initialize or clean up any state it maintains for that transaction.
-   `beforeAccess` is the most critical method. Before the database engine reads or writes any data on behalf of a transaction, the `TransactionManager` calls this method. The policy object is now solely responsible for deciding what to do. It might acquire a lock, check a timestamp, or add the access to a private log. It returns a `ConcurrencyControlResult` indicating whether access is granted, if the transaction had to wait, or if a deadlock was detected.

With this abstraction in place, the `TransactionManager` is dramatically simplified. Instead of containing complex conditional logic, it now holds a pointer to a `ConcurrencyControlPolicy` object and delegates all concurrency-related tasks to it.

```cpp
// From buzzdb v77 TransactionManager
class TransactionManager : public ConcurrencyControlHooks {
private:
    LockManager lock_manager;
    std::unique_ptr<ConcurrencyControlPolicy> concurrency_control_policy;

public:
    // ...
    void requestAccess(
            const TxnPtr& txn,
            AccessType access_type,
            const std::vector<ConcurrencyControlResource>& resources) {
        // ...
        auto result = concurrency_control_policy->beforeAccess({
            txn->id,
            access_type,
            resources
        });
        // ... check result and proceed or throw error
    }
};
```

Notice that the `if (isolation_level == ...)` check is gone. The `TransactionManager` no longer knows or cares *how* concurrency is managed. It simply follows its protocol: before any access, it calls `beforeAccess` on its current policy object. This design is flexible, maintainable, and extensible.

The difference between the two designs is stark.

| Aspect | v74 `TransactionManager` (Hardcoded Logic) | v77 `TransactionManager` (Policy-Based) |
| :--- | :--- | :--- |
| **Responsibility** | Manages transaction state AND implements concurrency rules. | Manages transaction state and delegates concurrency rules. |
| **Flexibility** | Low. Adding a new isolation level requires modifying its source code. | High. A new policy can be added by creating a new class, with no changes to the `TransactionManager`. |
| **Complexity** | High and growing. Logic for different policies is mixed together. | Low. Its logic is simple delegation. Complexity is encapsulated within each policy class. |
| **Coupling** | Tightly coupled to the `LockManager` and specific isolation level rules. | Loosely coupled. It only knows the `ConcurrencyControlPolicy` interface, not the concrete implementation. |

This refactoring cleanly separates the *mechanism* of transaction execution (managed by `TransactionManager`) from the *policy* of concurrency control (managed by a `ConcurrencyControlPolicy` implementation).

### Plugging in Two-Phase Locking

BuzzDB installs `TwoPhaseLockingPolicy` by default. Its `beforeAccess` requests a shared or exclusive lock from the `LockManager`, which handles waiting and deadlock detection. Both `afterCommit` and `abort` call `releaseAll`. Holding *both* kinds of locks until the end gives us rigorous 2PL.

```cpp
// From buzzdb v77 TransactionManager
TransactionManager() {
    useTwoPhaseLockingPolicy();
}

void useTwoPhaseLockingPolicy() {
    concurrency_control_policy =
        std::make_unique<TwoPhaseLockingPolicy>(lock_manager);
}
```

A different policy could use `beforeAccess` to make a note of the seats a transaction reads and wait until `beforeCommit` to check for conflicts. A failed check would mean throwing away work we'd already done.

For bookings that seldom interfere with one another, that might be a reasonable exchange. With the policy behind an interface, we can run the same bookings both ways and find out.

#### Check Your Understanding

1.  The `ConcurrencyControlPolicy` interface in BuzzDB v77 does not have an `afterStatement` method, which was present in the v74 `TransactionManager` and used to implement `READ COMMITTED`. If you were tasked with creating a `ReadCommittedLockingPolicy`, what changes would you need to make to the v77 design to support the early release of read locks?
2.  Suppose you create a `SerializableSnapshotIsolationPolicy` that implements MVCC. Its `beforeAccess` method needs to know the transaction's "snapshot time" to determine which version of a tuple to read. Where in the `ConcurrencyControlPolicy` interface would be the most logical place to establish this snapshot time? Would the `TransactionManager` need to be aware of the concept of a "snapshot time"? Explain your reasoning.

## Key Terms

### What a schedule permits

**Schedule.** An interleaving of transaction operations that preserves the order within each transaction. A serial schedule finishes one transaction before starting the next.

**Conflict serializability.** Equivalence to a serial schedule under swaps of nonconflicting operations. A cycle in the conflict graph rules out such an ordering.

**Recoverability.** If one transaction reads a value written by another, the reader may commit only after the writer commits. This is a separate question from the order of conflicting accesses.

### When protection ends

**Two-phase locking (2PL).** A transaction acquires locks during a growing phase. After its first release, it can release more locks but can't acquire a new one.

**Strict two-phase locking.** Two-phase locking with exclusive locks held through commit or abort. Holding shared locks to the end as well is a stronger convention.

**Read committed.** A reader avoids uncommitted values but may see a different committed value in a later statement. BuzzDB's [statement hook](#ch23-transactionmanager-afterstatemen-4383-4393) illustrates one way to release read locks.

## Exercises

### Two prices on one receipt

The price starts at 40. T1 reads it. T2 tries to replace it with 45 and commit. T1 then reads the price again and commits. Use locking reads and hold all exclusive locks to transaction end.

1. Trace both reads under [the read-committed hook](#ch23-transactionmanager-afterstatemen-4383-4393). Then retain T1's shared lock until commit and let blocked operations retry as soon as possible.
2. Which of the resulting histories can be explained by a serial order? Draw the conflict edges using completed operations, not attempted requests.

### A graph with no warning

Consider `W1(A), R2(A), C2, C1`. The read returns T1's value. Here C means commit, and there are no other actions.

1. Draw the conflict graph. Is the schedule conflict serializable? Is it recoverable?
2. Swap only the two commits. Which property changes? Explain why even that repaired schedule still permits a cascading abort if T1 fails before committing.

### The first unlock

T1 requests S on A, reads A, releases A, then requests X on B and writes B. T2 requests X on A and S on B. Neither has any other data requests.

1. Identify the first action in T1's sequence that breaks 2PL. Move just one lock operation to repair it while leaving the data operations in order.
2. For your repaired T1, give a legal interleaving with T2 in which one transaction must wait. State when the blocked request can resume.

## Recommended Papers

### What an anomaly list leaves out

[A Critique of ANSI SQL Isolation Levels](https://doi.org/10.1145/223784.223785)

Hal Berenson et al. *SIGMOD*, 1995.

Find a distinction the authors make between a broad phenomenon and a narrower reading of it. How would you turn that distinction into a two-session test?

### A serial order for the whole application

[Making Snapshot Isolation Serializable](https://doi.org/10.1145/1071610.1071615)

Alan Fekete, Dimitrios Liarokapis, Elizabeth O'Neil, Patrick O'Neil, and Dennis Shasha. *ACM Transactions on Database Systems*, 2005.

Why can the safety of one transaction under snapshot isolation depend on which other transactions the application runs?
