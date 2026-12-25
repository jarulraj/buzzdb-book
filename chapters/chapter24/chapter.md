# Chapter 24: Timestamp Ordering and Optimistic Concurrency Control

Timestamp ordering assigns transactions a place in the serial order up front. Optimistic concurrency control lets transactions do their work before validating it. The cost of a conflict depends on when we discover it.

## Beyond Pessimistic Locking

In `runLateOlderReadSchedule` the first transaction to arrive is the last one to ask for a seat. By the time it asks, a younger transaction is already changing the record.

Under two-phase locking the older reader waits for the writer to commit, then reads the new value. That's a perfectly good outcome if we let the writer go first in the serial order. Basic timestamp ordering has already given that place to the reader. The new value is too recent for it to read.

The driver below lets us watch the same late read cost the transaction a wait under one policy and a restart under the other.

See [`TwoPhaseLockingPolicy` (Chapter 23, lines 4262-4298)](../chapter23/chapter.md#ch23-twophaselockingpolicy-4250-4298).

#### `runPolicyComparison` in `78-buzzdb.cpp:5642-5669` <a id="ch24-runpolicycomparison-5642-5669"></a>

The main driver that runs identical workloads under both 2PL and T/O, allowing for a direct comparison of their behavior in different conflict scenarios.

```cpp {5646,5651-5654}
5642	void runPolicyComparison(ConcurrencyControlPolicyKind policy_kind) {
5643	    resetDatabaseFiles();
5644	
5645	    BuzzDB db;
5646	    usePolicy(db, policy_kind);
5647	    DatabaseImporter::importFile(db, "booking.txt");
5648	
5649	    std::cout << "\nPolicy: " << db.concurrencyControlPolicyName()
5650	              << std::endl;
5651	    runReadMostlyNoConflictSchedule(db, policy_kind);
5652	    runLateOlderReadSchedule(db, policy_kind);
5653	    runLateOlderWriteSchedule(db, policy_kind);
5654	    runCrossedReadWriteSchedule(db, policy_kind);
5655	}
5656	
5657	int main() {
5658	    try {
5659	        auto start = std::chrono::high_resolution_clock::now();
5660	
5661	        std::cout << "2PL versus Timestamp Ordering" << std::endl;
5662	        std::cout << "The same interleaved schedules run from an empty "
5663	                  << "database under each policy." << std::endl;
5664	        std::cout << "Basic TO uses fixed transaction timestamps, "
5665	                  << "tuple-header readTS/writeTS, and aborts on violations "
5666	                  << "instead of waiting." << std::endl;
5667	
5668	        runPolicyComparison(ConcurrencyControlPolicyKind::TwoPhaseLocking);
5669	        runPolicyComparison(ConcurrencyControlPolicyKind::TimestampOrdering);
```

These costs—blocking and deadlocks—are the price of 2PL's pessimistic worldview. The protocol operates on the assumption that conflicts are likely and must be prevented *before* they happen. But what if this assumption is wrong? What if, for many common workloads, conflicts are actually quite rare? If so, the entire machinery of acquiring locks, waiting, and detecting deadlocks might be unnecessary overhead. This question opens the door to a different philosophy of concurrency control, one that wagers on optimism and seeks to avoid the costs of locking altogether.

### The Costs and Limits of Locking

The core logic of a locking protocol is centered on a single, decisive action: acquiring the lock. In BuzzDB, the `TwoPhaseLockingPolicy` from the previous chapter demonstrates this clearly. Every time a transaction attempts to read or write data, it triggers a call to `beforeAccess`, which in turn consults the `LockManager` ([Chapter 23, lines 4270-4274](../chapter23/chapter.md#ch23-twophaselockingpolicy-4250-4298)).

This `lock_manager.acquire` call is the heart of the pessimistic strategy. It is a checkpoint that a transaction must pass before it can touch any data. If the requested lock is available, the transaction proceeds. If it is not, the transaction's execution is paused. The [`lock_result` (Chapter 23, lines 4275-4280)](../chapter23/chapter.md#ch23-twophaselockingpolicy-4250-4298) object returned by this call tells the story of what happened at this checkpoint.

The `lock_result.waited` flag indicates that the transaction was blocked, forced to wait for another transaction to finish its work. This is the performance penalty of 2PL in action. The `lock_result.deadlock` flag signals the more serious problem. The `LockManager` has analyzed the "waits-for" graph—a directed graph where an edge from T1 to T2 means T1 is waiting for a lock held by T2—and detected a cycle. When a deadlock is found, the policy has no choice but to refuse the lock request and signal that the current transaction must be aborted to break the cycle.

The final step in the 2PL protocol is releasing all locks, which happens only after a transaction either commits or aborts (see [`TwoPhaseLockingPolicy`, Chapter 23, lines 4291-4296](../chapter23/chapter.md#ch23-twophaselockingpolicy-4250-4298)).

This strict discipline of holding all locks until the very end is what guarantees serializability, but it also maximizes the potential for blocking. A long-running transaction that updates a popular record early on can stall many other transactions for its entire duration. While 2PL is a correct and foundational protocol, its performance characteristics under contention motivate the search for alternatives.

### A New Philosophy: Assume Conflicts are Rare

The fundamental assumption of 2PL is that transactions are likely to conflict, so the system must be pessimistic and prevent conflicts from ever occurring. This is achieved by making transactions wait. An alternative philosophy starts from the opposite assumption: what if conflicts are rare?

Consider a database for an airline booking system. If thousands of agents are booking flights, it might seem like conflicts are inevitable. But if there are hundreds of flights, each with many seats, the probability that two agents are trying to book the *exact same seat* at the *exact same millisecond* might be very low. Most of the time, they will be working on different flights or different rows. In this scenario, the overhead of locking—the constant communication with a lock manager, the potential for blocking, and the complexity of deadlock detection—looks like a heavy tax paid for a problem that seldom occurs.

This insight leads to **Optimistic Concurrency Control (OCC)**. The core idea is to turn the pessimistic model on its head. Instead of checking for conflicts before every data access, an optimistic protocol lets transactions run freely, without any locking or waiting. Each transaction executes in a private workspace, reading values from the database and recording its intended writes. The system only checks for conflicts at the very end, during a validation phase just before the transaction tries to commit.

If the validation check reveals that the transaction's work does not conflict with any other concurrently committed transaction, its changes are applied to the database. If a conflict *is* detected—for example, if the transaction read a value that another transaction has since modified—the optimistic wager has been lost. The system aborts the transaction, discards its work, and typically restarts it.

The trade-off is clear: pessimistic protocols make transactions wait to prevent conflicts, while optimistic protocols make transactions abort and restart when conflicts are discovered. This philosophical divide can be summarized by when conflicts are checked and what the primary cost of contention is.

| Approach | When Conflicts are Checked | Primary Cost of Contention |
| :--- | :--- | :--- |
| **Pessimistic** | Before each data access | **Blocking** (waiting for locks) |
| **Optimistic** | Once, at commit time | **Aborting** (wasted work) |

The choice between these strategies is not about which one is universally "better," but which one is better suited for a given workload. For read-heavy workloads or workloads where transactions access largely disjoint data sets, the optimistic approach often yields superior performance. It avoids the overhead of lock management and allows for maximum parallelism. For write-heavy workloads with high contention on a few "hot spots" in the database, the cost of repeatedly aborting and restarting transactions can become prohibitive, making a pessimistic approach more efficient.

### An Alternative Pessimism: Ordering with Timestamps

The dichotomy between pessimistic locking and optimistic validation is a powerful one, but it presents a slightly false choice. It equates pessimism with locking. In reality, locking is just one way to be pessimistic. The fundamental goal of a pessimistic protocol is to detect a potential conflict and resolve it *as it happens*, rather than waiting until commit time. Waiting for a lock is one way to resolve a conflict. Immediately aborting one of the conflicting transactions is another.

This leads to a third major family of concurrency control protocols: **Timestamp Ordering (T/O)**. Like 2PL, Timestamp Ordering is a pessimistic protocol. It checks for conflicts on every read and write. However, instead of using locks to manage conflicts, it uses timestamps.

The core idea is simple and elegant. When each transaction begins, it is assigned a unique and monotonically increasing timestamp. This timestamp is not a wall-clock time, but rather a logical counter that represents the transaction's position in the serial history of the database. The concurrency control protocol then ensures that the actual execution of conflicting operations from different transactions follows the order of their timestamps.

For example, if transaction T1 with timestamp 100 wants to read a record, and transaction T2 with timestamp 101 wants to write to the same record, the protocol has a clear, pre-defined order to enforce: T1's operations must appear to happen before T2's. If T2 tries to write to the record *before* T1 has had a chance to read it, this would violate the serial order. A locking protocol would resolve this by making T2 wait. A timestamp ordering protocol resolves it by consulting the timestamps. It sees that a younger transaction (T2) is trying to affect the view of an older transaction (T1). This is a violation, and the protocol will typically resolve it by aborting the offending transaction (in this case, T2).

This approach is pessimistic because it detects and resolves the conflict immediately, at the moment of the write request. But its resolution mechanism is different. There is no waiting and therefore no deadlocks. The cost of conflict is, like in optimistic systems, an aborted transaction. However, the decision to abort is made early, potentially saving the system from executing a doomed transaction all the way to the commit phase.

To explore these trade-offs practically, BuzzDB is equipped to run the same set of database schedules under different concurrency control policies. The `main` function sets up a direct comparison (see [`runPolicyComparison`, lines 5661-5669](#ch24-runpolicycomparison-5642-5669)).

This experimental setup allows us to observe how 2PL's lock-and-wait strategy and T/O's timestamp-and-abort strategy behave under identical conditions. As we delve into the implementation of Timestamp Ordering in the next section, we will see how this simple idea of pre-assigning a serial order provides a powerful, deadlock-free alternative to locking.

#### Check Your Understanding

1.  **Workload Suitability:** A social media application has a feature where users can "like" a post. This involves incrementing a counter on a single record associated with the post. During a viral event, thousands of users might attempt to like the same post simultaneously. Would a pessimistic locking protocol or an optimistic protocol likely perform better for this specific "like" operation? Why? What is the primary cost the system would pay in each case?
2.  **Protocol Design:** Imagine you are designing a Timestamp Ordering protocol. A transaction T_old with an older timestamp has read a data item `X`. Later, a transaction T_new with a newer timestamp wants to write to `X`. According to the serial order defined by the timestamps, this is perfectly acceptable. Now, reverse the situation: T_new reads `X`, and then T_old wants to write to `X`. Why is this a violation of the timestamp order? What should the protocol do?

## Timestamp Ordering (T/O)

In a database system, as in any shared space, rules are needed to prevent chaos. When multiple transactions run concurrently, they can interfere with one another in ways that corrupt data or produce nonsensical results. The previous chapter introduced a robust set of rules based on a simple, intuitive metaphor: locking. Concurrency control protocols like Two-Phase Locking (2PL) operate like a polite but firm bouncer, forcing transactions to wait in line for resources. This approach is effective at ensuring serializability, but the waiting can lead to performance bottlenecks and, in the worst case, deadlocks, where a group of transactions is stuck waiting forever for one another.

What if we could design a system that avoids waiting altogether? Imagine a deli counter where, instead of forming a queue, each customer is given a numbered ticket upon arrival. The staff serves customers strictly in the order of their ticket numbers. If customer #10 arrives at the counter and sees that customer #11 has already been served, something is wrong. The system has violated its own ordering rule. Rather than trying to fix the out-of-order service, the deli might simply cancel order #10 and ask the customer to get a new, higher-numbered ticket and try again.

This is the core philosophy of Timestamp Ordering (T/O). It is a concurrency control protocol that pre-determines the serializable order of transactions before they even begin executing. Instead of using locks to resolve conflicts as they happen, T/O assigns each transaction a unique "ticket number"—a timestamp—and enforces this order for every single data access. Any operation that would violate this pre-defined order is immediately rejected, causing the transaction to abort. This non-blocking approach makes T/O immune to deadlocks, but as we'll see, this immunity comes at the cost of potentially more frequent aborts.

Source excerpts:

#### `TupleTimestampHeader` in `78-buzzdb.cpp:257-260` <a id="ch24-tupletimestampheader-257-260"></a>

The on-tuple metadata (read_ts, write_ts) required for the basic Timestamp Ordering protocol. This shows how state is stored directly with the data item.

```cpp {258-259}
257	struct TupleTimestampHeader {
258	    uint64_t read_ts = 0;
259	    uint64_t write_ts = 0;
260	};
```

#### `TimestampOrderingPolicy` in `78-buzzdb.cpp:4524-4587` <a id="ch24-timestamporderingpolicy-4524-4587"></a>

The timestamp checks in the basic Timestamp Ordering (T/O) protocol. The `beforeAccess` method contains the core logic comparing the transaction's timestamp against the tuple's read and write timestamps.

```cpp {4526,4555,4568,4575,4582}
4524	    void begin(int txn_id) override {
4525	        std::lock_guard<std::mutex> guard(latch);
4526	        txn_timestamps[txn_id] = next_ts++;
4527	        std::cout << "TO assigns timestamp "
4528	                  << txn_timestamps[txn_id]
4529	                  << " to txn " << txn_id << "." << std::endl;
4530	    }
4531	
4532	    ConcurrencyControlResult beforeAccess(
4533	            const ConcurrencyControlRequest& request) override {
4534	        std::lock_guard<std::mutex> guard(latch);
4535	        auto txn_it = txn_timestamps.find(request.txn_id);
    ...
4543	        uint64_t txn_ts = txn_it->second;
    ...
4554	            if (request.access_type == AccessType::Read) {
4555	                if (txn_ts < updated_header.write_ts) {
4556	                    return abortResult(
4557	                        "txn timestamp " + std::to_string(txn_ts) +
4558	                        " is older than object writeTS " +
4559	                        std::to_string(updated_header.write_ts)
4560	                    );
4561	                }
4562	                updated_header.read_ts =
4563	                    std::max(updated_header.read_ts, txn_ts);
4564	                result.header_updates[resource] = updated_header;
4565	                continue;
4566	            }
4567	
4568	            if (txn_ts < updated_header.read_ts) {
4569	                return abortResult(
4570	                    "txn timestamp " + std::to_string(txn_ts) +
4571	                    " is older than object readTS " +
4572	                    std::to_string(updated_header.read_ts)
4573	                );
4574	            }
4575	            if (txn_ts < updated_header.write_ts) {
4576	                return abortResult(
4577	                    "txn timestamp " + std::to_string(txn_ts) +
4578	                    " is older than object writeTS " +
4579	                    std::to_string(updated_header.write_ts)
4580	                );
4581	            }
4582	            updated_header.write_ts = txn_ts;
4583	            result.header_updates[resource] = updated_header;
4584	        }
4585	
4586	        return result;
4587	    }
```

See [`runPolicyComparison` (lines 5642-5655)](#ch24-runpolicycomparison-5642-5669).

### Fixing the Serial Order Up Front

The foundation of any timestamp-based protocol is the timestamp itself. To establish a total ordering of transactions, the system must be able to generate unique, monotonically increasing timestamps. That is, every new timestamp must be greater than all previously generated ones. A simple counter or the system clock can serve this purpose, as long as uniqueness is guaranteed.

When a transaction begins, it is assigned a timestamp, which we can denote as `TS(T)`. This timestamp is carried with the transaction for its entire lifetime and is used to make all concurrency control decisions. A transaction `T_i` with timestamp `TS(T_i)` is considered "older" than a transaction `T_j` if `TS(T_i) < TS(T_j)`. The fundamental goal of the T/O protocol is to ensure that the concurrent execution produces a result equivalent to a serial schedule where transactions are executed in the order of their timestamps, from oldest to youngest.

In BuzzDB, the `TimestampOrderingPolicy` class is responsible for this task. It maintains a central counter to generate new timestamps. When a transaction begins, the `begin` method is called:

```cpp
class TimestampOrderingPolicy : public ConcurrencyControlPolicy {
private:
    std::mutex latch;
    uint64_t next_ts = 1;
    std::map<int, uint64_t> txn_timestamps;

public:
    void begin(int txn_id) override {
        std::lock_guard<std::mutex> guard(latch);
        txn_timestamps[txn_id] = next_ts++;
        std::cout << "TO assigns timestamp "
                  << txn_timestamps[txn_id]
                  << " to txn " << txn_id << "." << std::endl;
    }
    // ...
};
```

The implementation is straightforward. The `next_ts` member variable acts as the global timestamp generator, starting from 1. The `latch` is a mutex that protects access to this counter, ensuring that even in a multi-threaded environment, two transactions can never receive the same timestamp. The `begin` method acquires the latch, assigns the current value of `next_ts` to the new transaction, and then increments the counter. The assigned timestamp is stored in the `txn_timestamps` map, associating the transaction's ID with its immutable timestamp. From this moment on, transaction `txn_id` is, for example, "Transaction 5," and all its subsequent actions will be judged against those of transactions 4, 6, and so on.

### Data Timestamps in BuzzDB

Assigning a timestamp to a transaction only solves half the problem. We have established the desired serial order, but how do we enforce it? If Transaction 5 attempts to read a piece of data, how does the system know if this action is "in order"? The system needs to know the history of that specific piece of data. It needs to know which transactions have previously read or written it.

Timestamp Ordering protocols solve this by storing metadata directly on the data items themselves. For every data item `Q` (in BuzzDB, this is a tuple), the system maintains two timestamps:

1.  **Read Timestamp `RTS(Q)`**: The largest timestamp of any transaction that has successfully read `Q`.
2.  **Write Timestamp `WTS(Q)`**: The largest timestamp of any transaction that has successfully written `Q`.

Initially, for a newly created database, the timestamps on all data items are 0. As transactions perform operations, these timestamps are updated to reflect the timestamp of the transaction that performed the operation. `RTS(Q)` and `WTS(Q)` effectively create a historical record on each tuple, allowing the concurrency control policy to check if a new operation from a transaction `T` conforms to the serial order defined by `TS(T)`.

BuzzDB v078 implements this by extending the metadata stored with each tuple. The [`TupleTimestampHeader` (lines 257-259)](#ch24-tupletimestampheader-257-260) struct is a compact container for this state.

This header is attached to every tuple in the database. When the `TimestampOrderingPolicy` evaluates an access request, it receives the current `read_ts` and `write_ts` of the target tuple. If the access is granted, the policy can then command the storage engine to update these values on the tuple, thus recording the operation for future checks. This tight coupling of concurrency control state with the data itself is a hallmark of T/O protocols.

### The T/O Read and Write Rules

With timestamps assigned to transactions and stored on data items, we can now define the rules that govern all data access. These rules are the heart of the T/O protocol. Every time a transaction `T` attempts to read or write a data item `Q`, the protocol compares `TS(T)` with `RTS(Q)` and `WTS(Q)` to determine if the operation is allowed. If it violates the timestamp order, `T` is aborted and must be restarted. Restarted transactions are typically assigned a new, larger timestamp, giving them a better chance of succeeding on their next attempt.

The logic for these checks is located in the `beforeAccess` method of BuzzDB's `TimestampOrderingPolicy`. Let's examine the rules one by one.

#### The Read Rule

Suppose a transaction `T` issues a read request for data item `Q`. The protocol must ensure that `T` does not read a value that was written by a younger transaction. Reading a value from the "future" would violate serializability.

*   **Rule**: If `TS(T) < WTS(Q)`, the read is rejected, and `T` must abort. This condition means that the last write on `Q` was performed by a transaction younger than `T`. Allowing `T` to read this value would be equivalent to `T` executing *after* that younger transaction, which contradicts the order established by their timestamps.
*   **Rule**: If `TS(T) >= WTS(Q)`, the read is permitted. The value of `Q` was written by a transaction that is older than or the same as `T`, which is consistent with the serial order. After the read succeeds, the system must update `RTS(Q)` to record that `T` has read this version of the data. The new value becomes `RTS(Q) = max(RTS(Q), TS(T))`. We take the maximum because `RTS(Q)` must always reflect the timestamp of the *youngest* transaction to have read `Q`.

The BuzzDB implementation mirrors this logic precisely (see [`TimestampOrderingPolicy`, lines 4554-4564](#ch24-timestamporderingpolicy-4524-4587)).

The code first checks for the conflict condition (`txn_ts < updated_header.write_ts`). If the check passes, it updates the read timestamp using `std::max` and prepares the update to be sent back to the data manager.

#### The Write Rule

Now, suppose `T` issues a write request for `Q`. The protocol must prevent `T` from overwriting a value that a younger transaction has already read or written.

*   **Rule**: If `TS(T) < RTS(Q)`, the write is rejected, and `T` must abort. This condition means a younger transaction has already read the *current* value of `Q`. If `T` were allowed to write a new value, the read performed by that younger transaction would become invalid—it would have read a stale value that, in the equivalent serial schedule, should never have existed.
*   **Rule**: If `TS(T) < WTS(Q)`, the write is also rejected, and `T` must abort. This is similar to the read rule's conflict. It means a younger transaction has already updated `Q`. Allowing the older transaction `T` to proceed would mean overwriting a "newer" value with an "older" one, violating the established order.
*   **Rule**: If both of the above conditions are false, the write is permitted. `T` is allowed to modify `Q`, and its timestamp is recorded as the new write timestamp: `WTS(Q) = TS(T)`.

Again, the BuzzDB code is a direct translation of these rules (see [`TimestampOrderingPolicy`, lines 4568-4583](#ch24-timestamporderingpolicy-4524-4587)).

An interesting optimization, known as **Thomas's Write Rule**, exists for the second write condition (`TS(T) < WTS(Q)`). Since `T`'s write is already obsolete (a younger transaction has already written a more recent value), the system could simply *ignore* the write instead of aborting the transaction. The final state of the data item would be the same as if `T`'s write never happened. This can reduce the number of aborts. However, the basic T/O protocol, as implemented in BuzzDB, does not use this optimization; it strictly enforces the order and aborts the transaction.

#### A Worked Example

Let's trace a simple schedule to see the rules in action. Consider two transactions, `T1` and `T2`, operating on a bank account `A`. Initially, `A` has a balance of $100, and its timestamps are `RTS(A) = 0`, `WTS(A) = 0`.

1.  `BEGIN T1`: The system assigns `TS(T1) = 10`.
2.  `BEGIN T2`: The system assigns `TS(T2) = 11`. `T2` is younger than `T1`.
3.  `T2: READ(A)`:
    *   Check: `TS(T2) = 11 >= WTS(A) = 0`. The read is allowed.
    *   Action: `RTS(A)` is updated to `max(0, 11) = 11`.
    *   State of A: `balance=100`, `RTS=11`, `WTS=0`.
4.  `T1: WRITE(A, balance=90)`: `T1` attempts to withdraw $10.
    *   Check 1: `TS(T1) = 10 < RTS(A) = 11`. **Conflict!**
    *   Action: The protocol rejects the write and **aborts `T1`**.

Why the abort? `T1` is an older transaction trying to change a value that a younger transaction, `T2`, has already seen. If `T1`'s write were allowed, `T2`'s earlier read would be invalidated. In the serial schedule ordered by timestamps (`T1` then `T2`), `T2` should have read the value of $90 that `T1` wrote. But in this concurrent execution, it read $100. To prevent this inconsistency, the T/O protocol sacrifices `T1`.

The T/O rules can be summarized as follows:

| Operation | Condition | Action | BuzzDB Check |
| :--- | :--- | :--- | :--- |
| **Read(Q)** | `TS(T) < WTS(Q)` | Abort T | `txn_ts < updated_header.write_ts` |
| | `TS(T) >= WTS(Q)` | Allow, set `RTS(Q) = max(RTS(Q), TS(T))` | `std::max(...)` |
| **Write(Q)** | `TS(T) < RTS(Q)` | Abort T | `txn_ts < updated_header.read_ts` |
| | `TS(T) < WTS(Q)` | Abort T (Basic T/O) | `txn_ts < updated_header.write_ts` |
| | otherwise | Allow, set `WTS(Q) = TS(T)` | `updated_header.write_ts = txn_ts` |

### T/O vs. 2PL in Action

The theoretical differences between Timestamp Ordering and Two-Phase Locking are clear: one aborts, the other blocks. But seeing them handle the same workload reveals the practical trade-offs. BuzzDB's `runPolicyComparison` test harness is designed for exactly this purpose. It executes a series of identical, interleaved schedules, first under 2PL and then under T/O, allowing for a direct comparison.

Let's examine two specific conflict scenarios from the test suite: a late read by an older transaction and a late write by an older transaction.

#### Scenario 1: The Late Older Read

Consider the `runLateOlderReadSchedule`. In this schedule, an older transaction `T_old` starts, then a younger transaction `T_young` starts. `T_young` writes to a data item, and then `T_old` attempts to read that same item.

*   **Under 2PL**: `T_young` acquires an exclusive (X) lock on the item to perform its write. When `T_old` later tries to read it, it requests a shared (S) lock. The lock manager detects the conflict (S locks are incompatible with X locks) and forces `T_old` to **wait**. Once `T_young` commits and releases its lock, `T_old` is unblocked, acquires its S lock, performs the read, and eventually commits. Both transactions succeed, with one experiencing a delay.

*   **Under T/O**: The events unfold differently. `T_old` begins and gets a timestamp, say `TS(T_old) = 1`. Then `T_young` begins and gets `TS(T_young) = 2`.
    1.  `T_young` writes to the item. The write is allowed, and the item's write timestamp is set to `WTS(item) = 2`.
    2.  `T_old` attempts to read the item. The T/O policy checks the read rule: `TS(T_old) < WTS(item)`.
    3.  The condition `1 < 2` is true. This is a violation of the serial order.
    4.  `T_old` is immediately **aborted**.

The output from BuzzDB confirms this divergence. Under 2PL, both transactions commit. Under T/O, the log shows the check failing and the older transaction being aborted because its timestamp is "older than object writeTS".

#### Scenario 2: The Late Older Write

The `runLateOlderWriteSchedule` presents a different conflict. Here, `T_old` and `T_young` start as before. But this time, `T_young` *reads* an item, and then `T_old` attempts to *write* to it.

*   **Under 2PL**: `T_young` acquires a shared (S) lock for its read. When `T_old` tries to write, it requests an exclusive (X) lock. The lock manager sees the S-X conflict and makes `T_old` **wait**. After `T_young` commits and releases its S lock, `T_old`'s request is granted, and it proceeds to write and commit. Again, both transactions succeed after a period of blocking.

*   **Under T/O**: With `TS(T_old) = 1` and `TS(T_young) = 2`:
    1.  `T_young` reads the item. The read is allowed, and the item's read timestamp is updated to `RTS(item) = 2`.
    2.  `T_old` attempts to write to the item. The T/O policy checks the write rules. The first check is `TS(T_old) < RTS(item)`.
    3.  The condition `1 < 2` is true. This is a violation.
    4.  `T_old` is immediately **aborted**.

These comparisons highlight the fundamental trade-off. T/O's strict, non-blocking nature makes it completely immune to deadlocks—a transaction is never waiting on another, so a circular dependency of waits can never form. This is a significant advantage in systems where deadlock detection and resolution are complex or costly.

The price for this deadlock freedom is a potentially higher rate of aborts. Any time an older transaction conflicts with the completed work of a younger one, the older transaction is the one that pays the price. This can lead to a problem known as **starvation**, where a long-running transaction that reads and writes many items is repeatedly aborted because it keeps conflicting with shorter, younger transactions that manage to complete their work first. While 2PL might make such a transaction wait frequently, it will eventually get the locks it needs to finish. Under T/O, it might be forced to restart indefinitely.

The choice between a blocking protocol like 2PL and a non-blocking one like T/O depends heavily on the expected workload. For read-mostly workloads with few conflicts, T/O can offer excellent performance with no risk of deadlock. For write-heavy workloads with long-running transactions, the risk of starvation might make 2PL a more stable choice.

---

### Check Your Understanding

1.  **Trace the Timestamps**: A data item `X` starts with `RTS(X)=10` and `WTS(X)=12`. A transaction `T` with `TS(T)=15` begins. Trace the values of `RTS(X)` and `WTS(X)` after each of the following operations, assuming they are allowed. If an operation would cause an abort, state why.
    *   `T` reads `X`.
    *   `T` writes `X`.

2.  **Schedule Modification**: Consider the "Late Older Write" scenario where `T_old` (TS=1) aborts because it tries to write an item that `T_young` (TS=2) has already read. How could you re-order the operations in the schedule (without changing what each transaction does) to allow both transactions to commit under the T/O protocol?

3.  **Design Choice**: You are designing a database for an airline reservation system. Transactions are typically short (find a flight, book a seat), and system responsiveness is critical. Would you lean toward using 2PL or T/O for concurrency control? Justify your choice by discussing the pros and cons of each protocol in this specific context.

## Optimistic Concurrency Control (OCC)

In any system where resources are shared, from a single-lane bridge to a database, rules are needed to prevent collisions. The locking protocols we have seen so far, like Two-Phase Locking (2PL), are a form of traffic control built on a principle of *pessimism*. They assume that collisions (conflicts) are likely and force transactions to wait their turn by acquiring locks before accessing data. This is a robust and safe approach, but it can be slow. A transaction wanting to write to a popular record might be forced to wait in a long queue, even if its change is minor. The very act of managing the locks—requesting them, granting them, checking for deadlocks—introduces its own overhead.

This pessimistic approach works well when contention is high, just as traffic lights are essential at a busy intersection. But what about a quiet country road where cars rarely meet? Installing a traffic light there would be wasteful, slowing down the few drivers who use it for no good reason. Many database workloads resemble this quiet road. They are characterized by many concurrent transactions, but the probability that any two transactions will actually try to access the same piece of data is low. In these scenarios, the overhead of a pessimistic locking scheme can feel like a solution in search of a problem.

This observation leads to a different philosophy of concurrency control, one based on *optimism*. Instead of assuming conflicts are likely and cautiously acquiring locks, an optimistic system assumes conflicts are rare. It lets transactions proceed without any initial checks, as if they were the only ones operating on the database. Each transaction works in a private, isolated workspace, preparing its changes. Only at the very end, when a transaction is ready to commit, does the system perform a single, swift check: did my optimistic assumption hold true? Did anyone else change the data I was relying on while I was working?

Source excerpts:

#### `OptimisticConcurrencyControlPolicy::TxnState` in `79-buzzdb.cpp:4537-4543` <a id="ch24-optimisticconcurrencycontrolpoli-4537-4543"></a>

The per-transaction state for OCC, including the read-set (`read_versions`), write-set (`write_versions`), and the `private_workspace` for buffering writes.

```cpp {4538,4540-4541}
4537	    struct TxnState {
4538	        uint64_t read_start_ts = 0;
4539	        uint64_t pending_commit_ts = 0;
4540	        std::map<ConcurrencyControlResource, uint64_t> read_versions;
4541	        std::map<ConcurrencyControlResource, uint64_t> write_versions;
4542	        std::vector<std::string> private_workspace;
4543	    };
```

#### `OptimisticConcurrencyControlPolicy::beforeCommit` in `79-buzzdb.cpp:4653-4689` <a id="ch24-optimisticconcurrencycontrolpoli-4653-4689"></a>

The critical validation phase of OCC. This code checks if any items in the transaction's read-set or write-set have been modified by another committed transaction.

```cpp {4673-4674,4678-4679,4684-4685}
4653	    ConcurrencyControlResult beforeCommit(int txn_id) override {
4654	        std::lock_guard<std::mutex> guard(latch);
4655	        auto txn_it = active_txns.find(txn_id);
4656	        if (txn_it == active_txns.end()) {
4657	            return reject(
4658	                "txn " + std::to_string(txn_id) +
4659	                " has no OCC state"
4660	            );
4661	        }
4662	
4663	        auto& state = txn_it->second;
4664	        std::cout << "OCC validation for txn " << txn_id
4665	                  << ": read set=" << state.read_versions.size()
4666	                  << ", write set=" << state.write_versions.size()
4667	                  << "." << std::endl;
4668	
4669	        if (!tuple_version_reader) {
4670	            return reject("OCC validation failed: no tuple-version reader is installed");
4671	        }
4672	
4673	        auto read_result = validateObservedVersions(state.read_versions,
4674	                                                    "read");
4675	        if (!read_result.granted) {
4676	            return read_result;
4677	        }
4678	        auto write_result = validateObservedVersions(state.write_versions,
4679	                                                     "write");
4680	        if (!write_result.granted) {
4681	            return write_result;
4682	        }
4683	
4684	        auto commit_ts = ++logical_clock;
4685	        state.pending_commit_ts = commit_ts;
4686	        std::cout << "OCC validation passed for txn " << txn_id
4687	                  << " at timestamp " << commit_ts << "." << std::endl;
4688	        return {};
4689	    }
```

#### `runPolicyComparison` in `79-buzzdb.cpp:5963-5992` <a id="ch24-runpolicycomparison-5963-5992"></a>

The main driver that runs identical workloads under both 2PL and OCC, demonstrating their different behaviors, particularly OCC's non-blocking read phase and potential for validation failure.

```cpp {5972-5975,5990-5992}
5963	void runPolicyComparison(ConcurrencyControlPolicyKind policy_kind) {
5964	    resetDatabaseFiles();
5965	
5966	    BuzzDB db;
5967	    usePolicy(db, policy_kind);
5968	    DatabaseImporter::importFile(db, "booking.txt");
5969	
5970	    std::cout << "\nPolicy: " << db.concurrencyControlPolicyName()
5971	              << std::endl;
5972	    runLowConflictSchedule(db, policy_kind);
5973	    runReadMostlyNoConflictSchedule(db, policy_kind);
5974	    runStaleReadSchedule(db, policy_kind);
5975	    runCrossedReadWriteSchedule(db, policy_kind);
5976	}
5977	
5978	int main() {
5979	    try {
5980	        auto start = std::chrono::high_resolution_clock::now();
5981	
5982	        std::cout << "2PL versus Optimistic Concurrency Control" << std::endl;
5983	        std::cout << "The same interleaved schedules run from an empty "
5984	                  << "database under each policy." << std::endl;
5985	        std::cout << "OCC records tuple-header versions during the read phase, "
5986	                  << "keeps writes in each transaction's private workspace, "
5987	                  << "and installs them only if validation still sees the same versions."
5988	                  << std::endl;
5989	
5990	        runPolicyComparison(ConcurrencyControlPolicyKind::TwoPhaseLocking);
5991	        runPolicyComparison(
5992	            ConcurrencyControlPolicyKind::OptimisticConcurrencyControl);
```

If the check passes, the transaction's changes are made permanent. If it fails, the system concludes that its optimism was misplaced. The transaction is aborted, its private work is discarded, and it is typically restarted. This "ask for forgiveness, not permission" strategy trades the upfront cost of locking for the risk of having to redo work. When the gamble pays off, the system achieves much higher throughput than a lock-based one. When it doesn't, work is wasted. BuzzDB implements just such a strategy, providing a clear contrast to the 2PL policy we've already examined.

### The Three-Phase Protocol

The lifecycle of a transaction under an optimistic concurrency control (OCC) protocol is typically divided into three distinct phases: Read, Validation, and Write. This structure ensures that transactions remain isolated and that their changes are only applied to the database if they can be proven safe.

1.  **Read Phase:** A transaction begins its life in the read phase. During this time, it can read any data it needs from the database. The system records two crucial pieces of information for each item read: the item itself and its version identifier (often a timestamp or a simple version number) at the moment it was read. This collection of `(item, version)` pairs forms the transaction's **read-set**. Concurrently, if the transaction needs to perform writes (inserts, updates, or deletes), it does *not* apply these changes directly to the database. Doing so would violate isolation, making uncommitted data visible to other transactions. Instead, all proposed modifications are buffered in a private workspace, invisible to the rest of the system. This collection of intended changes forms the transaction's **write-set**. The transaction is free to read from its own buffered writes, creating the illusion that its changes have already been applied. This phase can last as long as the transaction needs to complete its logic.

2.  **Validation Phase:** When the transaction's application logic is complete and it issues a `COMMIT` request, it transitions to the validation phase. This is the critical moment of truth for an optimistic transaction. The database system now checks for conflicts. Using the transaction's read-set and write-set, it determines whether applying this transaction's changes would violate serializability. The core question is: has any other transaction committed a change to an item in my read-set since I first read it? If the answer is yes, it means the current transaction operated on stale data, and its results can no longer be considered valid. Its optimistic assumption has been proven false.

3.  **Write Phase:** If the transaction successfully passes validation, it enters the final write phase. The system makes its changes durable. The buffered writes from its private workspace are applied to the database, and the version numbers of the modified items are updated. This phase is typically very fast and is protected by a critical section to ensure that only one transaction can write its results to the database at a time. Once the write phase is complete, the transaction has successfully committed.

If, however, the validation phase fails, the transaction is aborted. All the work it performed—all the buffered writes in its private workspace—is simply discarded. The database remains untouched by the failed transaction. From the system's perspective, it is as if the transaction never ran. It is then up to the application to decide whether to retry the transaction from the beginning.

This entire lifecycle can be visualized as a flowchart where the validation phase acts as a gatekeeper, deciding whether a transaction's work is integrated into the database or thrown away.

```
          +----------------+
          |   Begin Txn    |
          +-------+--------+
                  |
                  v
        +-------------------+
        |    Read Phase     |
        | - Read from DB    |
        | - Record versions |
        | - Buffer writes   |
        +---------+---------+
                  |
                  v
        +-------------------+
        |   Request Commit  |
        +---------+---------+
                  |
                  v
        +-------------------+      (Conflict Found)
+------>| Validation Phase  +---------------------->+---------+
|       | (Check Read-Set)  |                       |  Abort  |
|       +---------+---------+                       +----+----+
|                 |                                      ^
| (Retry)         | (No Conflicts)                       |
|                 v                                      |
|       +-------------------+                              |
|       |    Write Phase    |                              |
|       | - Apply writes    |                              |
|       | - Update versions |                              |
|       +---------+---------+                              |
|                 |                                      |
|                 v                                      |
+-----------------+--------------------------------------+
          |
          v
        +-------------------+
        |      End Txn      |
        +-------------------+
```

This three-phase model allows for high degrees of parallelism during the read phase, as transactions do not acquire locks and therefore cannot block one another. The trade-off is the possibility of failure at the validation step, which becomes more likely as data contention increases.

### Read/Write Sets and Private Workspaces in BuzzDB

To implement the three-phase protocol, a database needs a way to track each transaction's state as it moves through the read and validation phases. In BuzzDB, this responsibility falls to the `OptimisticConcurrencyControlPolicy`, which maintains a [`TxnState` (lines 4537-4543)](#ch24-optimisticconcurrencycontrolpoli-4537-4543) struct for every active transaction. This struct is the concrete embodiment of a transaction's isolated, optimistic execution.

Let's break down the components of this struct, which together form the heart of BuzzDB's OCC implementation:

*   **`read_versions`**: This `std::map` is the transaction's read-set. When a transaction executes a `SELECT` statement, for every tuple it reads, the policy records an entry in this map. The key is a `ConcurrencyControlResource` (which uniquely identifies the tuple), and the value is the version number (`uint64_t`) of that tuple at the time it was read. This map is the transaction's memory of the database state it observed. During the validation phase, the system will check if this memory is still consistent with the current reality of the database.

*   **`write_versions`**: This map serves as the transaction's write-set. It tracks the resources the transaction intends to modify. This helps in validation by allowing the system to check for write-write conflicts, where two concurrent transactions try to update the same item.

*   **`private_workspace`**: This `std::vector<std::string>` is perhaps the most critical component for deferring work. When a transaction executes a data modification statement like `INSERT`, `UPDATE`, or `DELETE`, BuzzDB's OCC policy intercepts it. Instead of executing the statement against the database tables immediately, it simply stores the raw SQL string in this vector. This is the transaction's private "to-do" list. For example, if a transaction runs `UPDATE accounts SET balance = balance - 100 WHERE id = 123;`, the string itself is pushed into the `private_workspace`. The actual database file remains unchanged. This elegantly solves the isolation problem: uncommitted writes are just strings in a private data structure, completely invisible to any other transaction.

*   **`read_start_ts` and `pending_commit_ts`**: These timestamps anchor the transaction in the logical timeline of the database. The `read_start_ts` records the logical clock time when the transaction began. The `pending_commit_ts` is assigned only after a transaction successfully passes validation. This new timestamp will become the version number for all the new data this transaction writes to the database during the write phase.

Consider a simple banking transaction that transfers $50 from one account to another.
1.  `BEGIN;`
2.  `SELECT balance FROM accounts WHERE id = 'A';`
3.  `SELECT balance FROM accounts WHERE id = 'B';`
4.  `UPDATE accounts SET balance = balance - 50 WHERE id = 'A';`
5.  `UPDATE accounts SET balance = balance + 50 WHERE id = 'B';`
6.  `COMMIT;`

Under BuzzDB's OCC policy, here is how `TxnState` would evolve:
- After steps 2 and 3, the `read_versions` map would contain entries for account 'A' and 'B', along with the versions of those tuples as they were read. For instance: `{ (accounts, 'A'): 10, (accounts, 'B'): 22 }`.
- After steps 4 and 5, the `private_workspace` vector would contain two strings: `{"UPDATE accounts SET balance = ... id = 'A';", "UPDATE accounts SET balance = ... id = 'B';"}`. The database itself is still unchanged.
- At step 6, the system would trigger the validation phase, using the `read_versions` map to check for conflicts. If validation passes, it would then execute the SQL strings stored in the `private_workspace` to finalize the transfer.

This design effectively separates the logical execution of a transaction from its physical application to the database, which is the fundamental principle of optimistic concurrency.

### Backward Validation

The moment a transaction requests to commit, BuzzDB's `OptimisticConcurrencyControlPolicy` invokes the `beforeCommit` method. This function is the gateway to the database, responsible for performing the critical validation check. If it returns success, the transaction proceeds to the write phase; if it fails, the transaction is aborted.

The validation strategy used here is a form of **backward validation**. It looks backward from the point of the commit request to see if the transaction's view of the world has been rendered obsolete by other transactions that have already committed. The fundamental check is simple: for every piece of data this transaction read, has its version changed?

Let's examine the implementation in [`beforeCommit` (lines 4653-4689)](#ch24-optimisticconcurrencycontrolpoli-4653-4689).

The process unfolds in a few key steps:
1.  **Acquire Latch:** The method begins by acquiring a `std::lock_guard`. This is crucial. The validation check and the assignment of a commit timestamp must be an atomic operation. Without this lock, two transactions could pass validation simultaneously and then attempt to write conflicting data, breaking serializability.
2.  **Retrieve State:** It looks up the `TxnState` for the committing transaction.
3.  **Validate Read-Set:** The core of the logic resides in the call to `validateObservedVersions(state.read_versions, ...)`. Although the body of this helper function isn't shown, its purpose is clear from its name and context. It iterates through every `(resource, version)` pair in the transaction's read-set. For each resource, it queries the database for its *current* version. It then compares this current version with the version stored in the read-set. If even a single version does not match, it means another transaction has modified that data and committed since the current transaction read it. This constitutes a read-write conflict, and validation fails.
4.  **Validate Write-Set:** A similar check is performed on the write-set to prevent write-write conflicts.
5.  **Assign Commit Timestamp:** If both validation checks pass, the transaction is deemed safe to commit. The global `logical_clock` is incremented, and this new value is assigned as the transaction's `pending_commit_ts`. This timestamp will be used in the write phase to version the new tuples created by this transaction's updates.

#### Worked Example: A Stale Read Conflict

To see this in action, let's trace a classic stale read scenario where two transactions conflict. Imagine a table `products` with a row for a popular gadget, `id = 42`, which currently has 10 units in stock.

-   **Database State:** The tuple for product 42 has `(stock: 10, version: 7)`.
-   **Transaction T1 (Customer Order):** A customer wants to buy one unit.
-   **Transaction T2 (Inventory Restock):** A shipment arrives, adding 50 units.

The following table traces their interleaved execution under OCC.

| Time | Transaction T1 (Customer Order) | Transaction T2 (Inventory Restock) | Database State (Tuple for `id=42`) | T1's `TxnState` |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `BEGIN` | | `(stock: 10, ver: 7)` | `read_versions: {}` |
| 2 | `SELECT stock FROM products WHERE id=42` | | `(stock: 10, ver: 7)` | `read_versions: { (prod,42): 7 }` |
| 3 | (Application logic checks if stock > 0) | `BEGIN` | `(stock: 10, ver: 7)` | `read_versions: { (prod,42): 7 }` |
| 4 | | `UPDATE products SET stock=60 WHERE id=42` | `(stock: 10, ver: 7)` | `read_versions: { (prod,42): 7 }` |
| 5 | | `COMMIT` -> Validation OK. Write phase runs. | `(stock: 60, ver: 8)` | `read_versions: { (prod,42): 7 }` |
| 6 | `UPDATE products SET stock=9 WHERE id=42` | | `(stock: 60, ver: 8)` | `private_workspace: ["UPDATE..."]` |
| 7 | `COMMIT` -> Enters `beforeCommit` | | `(stock: 60, ver: 8)` | `private_workspace: ["UPDATE..."]` |
| 8 | **Validation Phase for T1:** | | `(stock: 60, ver: 8)` | |
| | `validateObservedVersions` checks read-set. | | | |
| | It finds `(prod,42)`. T1 read `version: 7`. | | | |
| | The current DB version for `(prod,42)` is `8`. | | | |
| | **`7 != 8` -> Validation Fails!** | | | |
| 9 | T1 is **aborted**. Its private workspace is discarded. | | `(stock: 60, ver: 8)` | |

In this trace, T1's work is based on the premise that the stock was 10. By the time T1 was ready to commit, T2 had already committed a change, invalidating that premise. The validation logic correctly caught this stale read and prevented a lost update. T1's update to set the stock to 9 was based on old information and was correctly thrown away. The application would then need to restart T1, which would now read the correct stock of 60.

### OCC vs. 2PL in Action

The theoretical differences between optimistic and pessimistic concurrency control are best understood by seeing them run on the same workload. BuzzDB's test suite includes a `runPolicyComparison` function designed for exactly this purpose. It sets up a database and then executes a series of identical, interleaved transaction schedules, first under 2PL and then under OCC ([lines 5990-5992](#ch24-runpolicycomparison-5963-5992)).

This side-by-side comparison starkly reveals the fundamental trade-offs between the two approaches. One of the most illustrative schedules is the `runStaleReadSchedule`, which orchestrates the exact conflict we traced in the previous section.

Let's contrast the behavior of this schedule under each policy.

**Scenario: Stale Read**
-   T1 reads item X.
-   T2 writes to item X and commits.
-   T1 attempts to write to item X and commit.

**Behavior under Two-Phase Locking (2PL):**
1.  T1 begins and executes `SELECT ... FROM X`. It acquires a **shared (read) lock** on item X.
2.  T2 begins and attempts to execute `UPDATE ... X`. To do so, it must acquire an **exclusive (write) lock** on X.
3.  The lock manager sees that T1 already holds a conflicting shared lock.
4.  T2 is **blocked**. It enters a wait state, unable to proceed until T1 releases its lock.
5.  T1 eventually finishes its work and commits, releasing its shared lock.
6.  The lock manager now grants the exclusive lock to T2. T2 wakes up, performs its write, and commits.

The outcome is a serialized execution forced by blocking: T1 runs to completion, then T2 runs to completion. No work is wasted, but concurrency is reduced because T2 was forced to wait. 2PL's philosophy is "check then work"—it ensures safety *before* allowing work to proceed.

**Behavior under Optimistic Concurrency Control (OCC):**
1.  T1 begins and executes `SELECT ... FROM X`. It does not acquire any locks. It simply reads the current version of X (say, `v=7`) and records `(X, 7)` in its read-set.
2.  T2 prepares an update to X in its private workspace. It records version 7 as the version it intends to replace.
3.  T2 requests to commit. Even if its read-set is empty, v079 checks its write-set too. X is still at version 7, so validation succeeds. Had another writer installed version 8 first, T2 would have failed that second check.
4.  T2 enters its write phase. It applies its update to the database, creating a new version of X (say, `v=8`). T2 successfully commits.
5.  T1, which has been running concurrently all this time, now attempts to commit.
6.  T1 enters its validation phase. The system checks its read-set, which contains `(X, 7)`. It compares this to the current version of X in the database, which is now `v=8`.
7.  The versions do not match. **Validation fails.**
8.  T1 is **aborted**. All the work it did after its initial read is discarded.

The outcome here is dramatically different. There was no blocking; both transactions ran in parallel. However, T1's work was ultimately wasted because its optimistic assumption was violated. OCC's philosophy is "work then check"—it allows work to proceed in parallel and only checks for safety at the end.

This comparison highlights the core trade-off:
-   **2PL** can make the writer wait, as it did here. It can also lose work if, for example, a deadlock forces a rollback.
-   **OCC** lets the two do their work concurrently, but they still have to coordinate at validation and installation. The gamble pays off when conflicts are rare.

By providing both policies, BuzzDB allows a database administrator to choose the strategy that best fits the expected workload of their application, trading off between the certainty of pessimistic locking and the potential high throughput of an optimistic approach.

---

#### Check Your Understanding

1.  **Workload Design:** Describe a realistic application workload (e.g., for a social media site, a banking system, or an analytics platform) where OCC would likely provide significantly better performance than 2PL. Justify your choice by explaining why conflicts would be rare in this workload.
2.  **Starvation:** Consider a long-running, read-only analytics query (T_long) that scans a large `orders` table. While it is running, many short transactions (T_short1, T_short2, ...) are constantly updating individual rows in the `orders` table and committing successfully. What is likely to happen when T_long finally attempts to commit under BuzzDB's OCC policy? Explain the phenomenon in terms of the validation mechanism.
3.  **Successful Interleaving:** Modify the "Stale Read Conflict" trace to show an interleaved execution where both T1 (Customer Order) and T2 (Inventory Restock) can commit successfully under OCC. What must be true about their operations for this to be possible?

## A More Robust Approach: Multiversion Timestamp Ordering

The concurrency control protocols we have examined so far, from Two-Phase Locking to basic Timestamp Ordering and Optimistic Concurrency Control, all operate on a single-version model of the database. For any given data item, like a specific seat in a booking system, there is only one "current" state. When a transaction modifies that seat, the old state is overwritten and lost forever. This single-version worldview creates a fundamental tension: if an old transaction needs to read the state of the world from a time before a newer transaction made a change, a conflict is unavoidable. The system must either make the old transaction wait, or, more commonly, abort it for arriving "too late."

This is a frustrating trade-off. Pessimistic locking protocols reduce concurrency by making operations wait for each other. Optimistic protocols, like T/O and OCC, improve concurrency by letting transactions proceed, but they pay a price in wasted work when a transaction must abort at the last minute. In both cases, a Read-Write conflict between transactions from different time periods forces one to yield to the other. A read-only transaction, which makes no changes to the database, can be aborted simply because it started at an inconvenient time. This seems unnecessarily harsh.

What if the database could accommodate both transactions? What if, when a transaction updated a record, the system didn't overwrite the old data but instead created a new *version* of it, keeping the old one around for a while? This is the central idea behind **Multiversion Concurrency Control (MVCC)**. By maintaining a history of data, the system can satisfy concurrent requests from different points in time. An old transaction that needs to read a seat's status can be shown the version that was current at its start time. A new transaction can simultaneously create a newer version of that same seat. They are no longer competing for the same physical resource; each interacts with a different physical version of the same logical entity.

Source excerpts:

#### `VersionedTupleHeader` in `80-buzzdb.cpp:4033-4039` <a id="ch24-versionedtupleheader-4033-4039"></a>

The metadata stored with each tuple version in the MVTO implementation, including write-timestamp (wts), read-timestamp (rts), and a pointer to the previous version in the chain.

```cpp {4034-4035,4038}
4033	struct VersionedTupleHeader {
4034	    int wts = 0;
4035	    int rts = 0;
4036	    int creator_txn = 0;
4037	    bool committed = true;
4038	    TupleId previous_version;
4039	};
```

#### `VersionedTupleStore` in `80-buzzdb.cpp:4250-4295` <a id="ch24-versionedtuplestore-4250-4295"></a>

The physical storage layer for MVTO. It manages the layout of versioned tuples within slotted pages, including serialization of headers and version data.

```cpp {4254-4256,4286,4291}
4250	    TupleId insertVersion(const VersionedTupleHeader& header,
4251	                           const Tuple& tuple) {
4252	        auto bytes = serializeRecord(header, tuple);
4253	        for (size_t page_index = 0; page_index < pages.size(); page_index++) {
4254	            auto slot = pages[page_index]->addRawRecordAndReturnSlot(bytes);
4255	            if (slot) {
4256	                flushPage(static_cast<PageID>(page_index));
4257	                return {
4258	                    static_cast<PageID>(page_index),
4259	                    *slot
4260	                };
    ...
4266	        auto page = storage_manager.load(page_id);
4267	        page->reset();
4268	        page->setTableId(FIRST_USER_TABLE_ID);
4269	        pages.push_back(std::move(page));
4270	        auto slot = pages.back()->addRawRecordAndReturnSlot(bytes);
4271	        if (!slot) {
4272	            throw std::runtime_error("Version record does not fit in an empty page.");
4273	        }
4274	        flushPage(page_id);
4275	        return {
4276	            page_id,
4277	            *slot
4278	        };
4279	    }
4280	
4281	    StoredVersion readVersion(const TupleId& tuple_id) const {
4282	        if (!tuple_id.valid() || tuple_id.page_id >= pages.size()) {
4283	            throw std::runtime_error("Invalid version TupleId: " + tuple_id.label());
4284	        }
4285	
4286	        auto bytes = pages[tuple_id.page_id]->getRawRecord(tuple_id.slot_id);
4287	        if (!bytes) {
4288	            throw std::runtime_error("Missing version record: " + tuple_id.label());
4289	        }
4290	        auto header = deserializeHeader(*bytes);
4291	        std::istringstream tuple_input(bytes->substr(HEADER_BYTES));
4292	        auto tuple = Tuple::deserialize(tuple_input);
4293	        return {tuple_id, header, std::move(tuple)};
4294	    }
4295	
```

#### `VersionManager::readableVersionTupleId` in `80-buzzdb.cpp:4372-4391` <a id="ch24-versionmanager-readableversiontu-4372-4391"></a>

The core read logic for MVTO. This function traverses a tuple's version chain to find the most recent, committed version that is visible to the reading transaction's timestamp.

```cpp {4384-4385,4388}
4372	    std::optional<TupleId> readableVersionTupleId(const TupleKey& key,
4373	                                               int timestamp,
4374	                                               int txn_id) const {
4375	        auto head = version_heads.find(key);
4376	        if (head == version_heads.end()) {
4377	            return std::nullopt;
4378	        }
4379	
4380	        TupleId tuple_id = head->second;
4381	        while (tuple_id.valid()) {
4382	            auto version = tuple_store.readVersion(tuple_id);
4383	            const auto& header = version.header;
4384	            if (header.wts <= timestamp &&
4385	                (header.committed || header.creator_txn == txn_id)) {
4386	                return tuple_id;
4387	            }
4388	            tuple_id = header.previous_version;
4389	        }
4390	        return std::nullopt;
4391	    }
```

#### `VersionManager::createVersion` in `80-buzzdb.cpp:4532-4584` <a id="ch24-versionmanager-createversion-4532-4584"></a>

The core write logic for MVTO. It checks if a new version can be created by comparing the writer's timestamp against the read-timestamp of the predecessor version, preventing write-read conflicts.

```cpp {4548,4569-4570,4573-4574}
4532	    std::optional<PendingTupleVersion> createVersion(
4533	            int txn_id,
4534	            const std::string& txn_label,
4535	            int timestamp,
4536	            const TupleKey& key,
    ...
4545	        auto predecessor = predecessorForWriteTupleId(key, timestamp);
4546	        if (predecessor) {
4547	            auto predecessor_version = tuple_store.readVersion(*predecessor);
4548	            if (predecessor_version.header.rts > timestamp) {
4549	                std::cout << "  MVTO rejects write because "
4550	                          << versionName(*predecessor)
4551	                          << "._rts=" << predecessor_version.header.rts
4552	                          << " is greater than writer ts=" << timestamp
4553	                          << "." << std::endl;
4554	                return std::nullopt;
4555	            }
4556	        }
4557	
4558	        std::unique_ptr<Tuple> base_tuple;
4559	        if (predecessor) {
4560	            base_tuple = tuple_store.readVersion(*predecessor).tuple->clone();
4561	        }
4562	        auto new_tuple = mergeTupleByColumn(
4563	            table.schema,
4564	            base_tuple ? base_tuple.get() : nullptr,
4565	            typed_changes
4566	        );
4567	
4568	        VersionedTupleHeader header;
4569	        header.wts = timestamp;
4570	        header.rts = timestamp;
4571	        header.creator_txn = txn_id;
4572	        header.committed = false;
4573	        header.previous_version = predecessor.value_or(TupleId{});
4574	        auto tuple_id = tuple_store.insertVersion(header, *new_tuple);
4575	        version_heads[key] = tuple_id;
4576	
4577	        std::cout << "  MVTO accepts write; create active "
4578	                  << versionName(tuple_id)
4579	                  << " with persisted system columns "
4580	                  << "[_wts=_rts=" << timestamp
4581	                  << ", _prev=" << header.previous_version.label()
4582	                  << "]." << std::endl;
4583	        return PendingTupleVersion{tuple_id, key};
4584	    }
```

#### `MultiversionTimestampOrderingPolicy` in `80-buzzdb.cpp:3753-3859` <a id="mvto-txn-state"></a>

The policy layer that manages transaction timestamps for the MVTO protocol, including assigning timestamps at `begin` and tracking the oldest active timestamp for garbage collection.

```cpp {3755-3758,3784-3785,3809,3856-3857}
3753	class MultiversionTimestampOrderingPolicy {
3754	private:
3755	    struct TxnState {
3756	        int timestamp = 0;
3757	        bool has_writes = false;
3758	    };
3759	
3760	    mutable std::mutex latch;
3761	    int next_timestamp = 1;
3762	    std::map<int, TxnState> active_txns;
3763	    std::map<int, int> txn_timestamps;
3764	    std::vector<int> active_timestamps;
    ...
3782	    void begin(int txn_id) {
3783	        std::lock_guard<std::mutex> guard(latch);
3784	        int timestamp = next_timestamp++;
3785	        active_txns[txn_id] = {timestamp, false};
3786	        txn_timestamps[txn_id] = timestamp;
3787	        active_timestamps.push_back(timestamp);
3788	        std::cout << "MVTO assigns timestamp " << timestamp
3789	                  << " to txn " << txn_id << "." << std::endl;
3790	    }
    ...
3803	    void afterCommit(int txn_id) {
3804	        std::lock_guard<std::mutex> guard(latch);
3805	        auto txn_it = active_txns.find(txn_id);
3806	        if (txn_it == active_txns.end()) {
3807	            return;
3808	        }
3809	        removeActiveTimestamp(txn_it->second.timestamp);
    ...
3851	    int oldestActiveTimestamp() const {
3852	        std::lock_guard<std::mutex> guard(latch);
3853	        if (active_timestamps.empty()) {
3854	            return next_timestamp - 1;
3855	        }
3856	        return *std::min_element(active_timestamps.begin(),
3857	                                 active_timestamps.end());
3858	    }
3859	};
```

#### `VersionManager::collectGarbage` in `80-buzzdb.cpp:4648-4692` <a id="ch24-versionmanager-collectgarbage-4648-4692"></a>

The garbage collection mechanism for MVTO. It traverses version chains and reclaims obsolete versions that are no longer visible to any active transaction.

```cpp {4662,4676-4678}
4648	    void collectGarbage(const std::string& label, int oldest_timestamp) {
4649	        std::cout << label << ": oldest_active_ts="
4650	                  << oldest_timestamp << std::endl;
4651	
4652	        size_t deleted = 0;
4653	        for (auto& [key, head_tuple_id] : version_heads) {
4654	            TupleId newer_tuple_id;
4655	            TupleId current_tuple_id = head_tuple_id;
4656	            while (current_tuple_id.valid()) {
4657	                auto current = tuple_store.readVersion(current_tuple_id);
4658	                bool reclaimable = false;
4659	                if (newer_tuple_id.valid() && current.header.committed) {
4660	                    auto newer = tuple_store.readVersion(newer_tuple_id);
4661	                    reclaimable = newer.header.committed &&
4662	                                  newer.header.wts <= oldest_timestamp;
4663	                }
4664	
4665	                std::cout << "  " << versionName(current_tuple_id)
4666	                          << " for " << keyLabel(key)
4667	                          << " [_wts=" << current.header.wts
4668	                          << ", _rts=" << current.header.rts
4669	                          << "] -> "
4670	                          << (reclaimable ? "reclaimable" : "retain")
4671	                          << std::endl;
4672	
4673	                TupleId previous = current.header.previous_version;
4674	                if (reclaimable) {
4675	                    auto newer = tuple_store.readVersion(newer_tuple_id);
4676	                    newer.header.previous_version = previous;
4677	                    tuple_store.updateHeader(newer_tuple_id, newer.header);
4678	                    tuple_store.eraseVersion(current_tuple_id);
4679	                    deleted++;
4680	                    current_tuple_id = previous;
4681	                    continue;
4682	                }
4683	
4684	                newer_tuple_id = current_tuple_id;
4685	                current_tuple_id = previous;
4686	            }
4687	        }
4688	
4689	        std::cout << "  GC deleted " << deleted
4690	                  << " obsolete physical version row(s)." << std::endl;
4691	    }
4692	};
```

#### `runMVTO` in `80-buzzdb.cpp:5276-5308` <a id="ch24-runmvto-5276-5308"></a>

The main driver demonstrating various MVTO schedules, including concurrent reads and writes, aborts, and garbage collection, showcasing the power of a multi-version approach.

```cpp {5277,5289-5290,5292-5293}
5276	    auto t1 = db.beginReadOnly("T1_old_reader");
5277	    db.execute(t1, "SELECT {*} FROM seats WHERE seat_no = 1A");
5278	    auto t2 = db.beginUpdater("T2_writer");
5279	    db.execute(
5280	        t2,
5281	        "UPDATE seats SET status = held, customer = garcia "
5282	        "WHERE seat_no = 1A"
5283	    );
5284	    db.execute(
5285	        t2,
5286	        "UPDATE holds SET id = 1, seat_id = 1, customer = garcia, status = open "
5287	        "WHERE id = 1"
5288	    );
5289	    db.commit(t2);
5290	    db.execute(t1, "SELECT {*} FROM seats WHERE seat_no = 1A");
5291	    auto t3 = db.beginReadOnly("T3_new_reader");
5292	    db.execute(t3, "SELECT {*} FROM seats WHERE seat_no = 1A");
5293	    db.execute(t3, "SELECT {*} FROM holds WHERE id = 1");
5294	    db.commit(t3);
5295	    db.printTxnState("T1_old_reader", t1);
5296	    db.printTxnState("T2_writer", t2);
5297	    db.printTxnState("T3_new_reader", t3);
5298	
5299	    std::cout << "\nSchedule B: older reader can still use an older seat version"
5300	              << std::endl;
5301	    auto t4 = db.beginUpdater("T4_writer");
5302	    db.execute(
5303	        t4,
5304	        "UPDATE seats SET status = held, customer = patel "
5305	        "WHERE seat_no = 1B"
5306	    );
5307	    db.commit(t4);
5308	    db.execute(t1, "SELECT {*} FROM seats WHERE seat_no = 1B");
```

This approach dramatically improves concurrency. In many MVCC implementations, the mantra is "reads never block writes, and writes never block reads." This is a powerful guarantee, especially for applications with many read-only analytical queries running alongside transactional updates. BuzzDB v080 implements a specific flavor of MVCC called **Multiversion Timestamp Ordering (MVTO)**, which combines the timestamp-based conflict resolution of T/O with the power of multiple data versions.

### Version Chains in BuzzDB

To maintain a history for each logical piece of data, a database needs a systematic way to organize its versions. BuzzDB, like many MVCC systems, arranges versions into a reverse-chronological linked list called a **version chain**. When a user queries for a specific tuple, like the seat with `seat_no = '1A'`, the system doesn't point to a single physical record. Instead, it looks up the key `'1A'` and finds a pointer to the *head* of its version chain—the most recently created version of that seat. From there, it can traverse backwards in time through older versions.

The magic that makes this chain work is the metadata stored with each physical version. In BuzzDB, this is defined by the [`VersionedTupleHeader` (lines 4033-4038)](#ch24-versionedtupleheader-4033-4039) struct, which is prepended to every version's data on the physical page.

Let's examine the key fields that govern the MVTO protocol:

*   `wts` (Write Timestamp): This is the timestamp of the transaction that created this version. It marks the logical time at which this version of the data became effective.
*   `rts` (Read Timestamp): This records the timestamp of the *newest* transaction that has read this version. As we will see, this field is critical for preventing newer transactions from invalidating the reads of older ones.
*   `previous_version`: This is a `TupleId`, a pair of `(page_id, slot_id)`, that acts as a pointer to the next-older version in the chain. This is the link that forms the list. If a version is the first one ever created for a tuple, this pointer is null.

The other fields, `creator_txn` and `committed`, are used to manage the lifecycle of a version. When a transaction creates a new version, it is initially marked as uncommitted and tagged with its creator's ID. If the transaction aborts, this metadata allows the system to identify and discard the orphaned version.

Visually, a version chain for a single logical tuple (e.g., seat '1A') that has been updated twice would look like this:

```
Logical Tuple (seat '1A')
        |
        v
   version_heads['1A']
        |
        +-----------------+      +-----------------+      +-----------------+
        |   Version 3     |----->|   Version 2     |----->|   Version 1     |-----> NULL
        | wts=120, rts=120|      | wts=105, rts=115|      | wts=90, rts=108 |
        | prev = (p2,s2)  |      | prev = (p1,s1)  |      | prev = null     |
        | data: {held,...}|      | data: {held,...}|      | data: {open,...}|
        +-----------------+      +-----------------+      +-----------------+
```

Here, the `version_heads` map, an in-memory structure, holds the `TupleId` of the newest version (Version 3). From there, any transaction can follow the `previous_version` pointers to traverse back in time to Version 2 and then to Version 1.

These versions are not abstract entities; they are concrete physical records stored on slotted pages. The `VersionedTupleStore` class in BuzzDB manages this physical layer. Its `serializeRecord` method takes a `VersionedTupleHeader` and a `Tuple` and combines them into a single string of bytes. This byte string is then written into a slot on a page by `insertVersion`. The process is reversed by `readVersion`, which fetches the bytes from a page slot and uses `deserializeHeader` to reconstruct the header metadata. This careful management of physical storage is what brings the logical concept of a version chain to life.

### MVTO Read and Write Rules

With the version chain structure in place, we can now define the rules that transactions must follow. The goal is to use the timestamps in the version headers to direct each transaction to the correct version, ensuring that it sees a consistent snapshot of the database without blocking other transactions.

#### The Read Rule: Finding the Right Snapshot

When a transaction `T` with timestamp `TS(T)` needs to read a data item, it must find the most recent version of that item that was created at or before its own timestamp. This ensures that `T` only sees the effects of transactions that logically occurred before it.

BuzzDB implements this logic in the `VersionManager::readableVersionTupleId` function. The process is a straightforward traversal of the version chain:

1.  **Start at the Head**: The function begins with the newest version of the tuple, found via the `version_heads` map.
2.  **Traverse Backwards**: It follows the `previous_version` pointers, moving from newer to older versions.
3.  **Check Visibility**: For each version it encounters, it applies a visibility check (see [`readableVersionTupleId`, lines 4384-4386](#ch24-versionmanager-readableversiontu-4372-4391)).

    A version is visible to the current transaction if two conditions are met:
    *   Its write-timestamp (`wts`) is less than or equal to the reading transaction's timestamp. This is the core snapshot rule: you cannot see data from the future.
    *   It is either committed by another transaction or it is an uncommitted version created by the reading transaction itself. This allows a transaction to read its own writes before it commits, a standard and necessary behavior.

The *first* version encountered during the backward traversal that passes this check is the correct one. If the traversal reaches the end of the chain (a null `previous_version` pointer) without finding a suitable version, it means the tuple did not exist at the time of the transaction's snapshot.

Let's trace this rule using `Schedule A` from BuzzDB's `runMVTO` demonstration. This schedule involves an old reader (`T1`), a newer writer (`T2`), and a brand new reader (`T3`), all accessing the same seat, `1A`.

| Step | Transaction | Action | Timestamp | Database State & MVTO Logic |
| :--- | :--- | :--- | :--- | :--- |
| 1 | System | Initial Load | | Seat '1A' exists as Version 1 (`V1`) with `wts=1`, `rts=1`. |
| 2 | `T1_old_reader` | `BEGIN` | `TS(T1)=10` | `MultiversionTimestampOrderingPolicy` assigns timestamp 10. |
| 3 | `T1_old_reader` | `SELECT * FROM seats WHERE seat_no = '1A'` | `TS(T1)=10` | `readableVersionTupleId` is called for key '1A' with `timestamp=10`. It finds `V1`. **Check**: `V1.wts (1) <= 10`. True. `V1` is returned. `T1` reads the initial state. The system updates `V1.rts` to `max(1, 10)`, so `V1.rts` is now 10. |
| 4 | `T2_writer` | `BEGIN` | `TS(T2)=11` | A new, later timestamp is assigned. |
| 5 | `T2_writer` | `UPDATE seats SET status = 'held' ...` | `TS(T2)=11` | `createVersion` is called. A new Version 2 (`V2`) is created with `wts=11`, `creator_txn=T2`, `committed=false`. Its `previous_version` points to `V1`. The `version_heads` for '1A' now points to `V2`. |
| 6 | `T2_writer` | `COMMIT` | | `V2`'s `committed` flag is set to `true`. |
| 7 | `T1_old_reader` | `SELECT * FROM seats WHERE seat_no = '1A'` (again) | `TS(T1)=10` | `readableVersionTupleId` is called again with `timestamp=10`. It starts at the head of the chain, `V2`. **Check `V2`**: `V2.wts (11) <= 10`. **False**. `V2` is too new. It follows the `previous_version` pointer to `V1`. **Check `V1`**: `V1.wts (1) <= 10`. True. `V1` is returned. `T1` reads the *exact same old version* as before. |
| 8 | `T3_new_reader` | `BEGIN` | `TS(T3)=12` | Another new timestamp is assigned. |
| 9 | `T3_new_reader` | `SELECT * FROM seats WHERE seat_no = '1A'` | `TS(T3)=12` | `readableVersionTupleId` is called with `timestamp=12`. It starts at `V2`. **Check `V2`**: `V2.wts (11) <= 12`. True. `V2` is returned. `T3` reads the new, updated state of the seat. |

This trace beautifully demonstrates the power of MVCC. `T1` and `T2` operated on the same logical seat concurrently without blocking. `T1` was guaranteed to see a consistent snapshot of the database from timestamp 10, a property known as **Snapshot Isolation**. It was completely unaffected by `T2`'s later changes. Meanwhile, `T3`, which began after `T2` committed, correctly saw the new state of the world.

#### The Write Rule: Protecting the Past

While reads are non-blocking, writes are not entirely without rules. A transaction cannot be allowed to create a version that invalidates a read that has already happened. The MVTO write rule is designed to prevent a transaction from inserting a change into the "past" of another transaction that has already observed that past.

Consider a transaction `T_writer` with timestamp `TS(W)` that wants to create a new version. It will be inserted into the chain right after its predecessor, `V_pred`, which is the latest version with a write-timestamp less than or equal to `TS(W)`. The key question is: has any other transaction `T_reader` with a timestamp `TS(R) > TS(W)` already read `V_pred`? If so, `T_reader` read `V_pred` under the assumption that it was the latest version before `TS(R)`. Allowing `T_writer` to insert a new version between `V_pred` and `T_reader`'s snapshot would violate that assumption and break the serializable order.

The `rts` (read-timestamp) field is how the system detects this situation. When a transaction reads a version, it updates that version's `rts` to its own timestamp (if it's larger than the current `rts`). The write rule, implemented in `VersionManager::createVersion`, leverages this:

1.  **Find Predecessor**: The system first finds the predecessor version, `V_pred`, for the new version being created.
2.  **Check Read Timestamp**: It then checks the core condition (see [`createVersion`, lines 4548-4554](#ch24-versionmanager-createversion-4532-4584)).

    This check asks: "Has any transaction with a timestamp greater than mine already read my predecessor?" If `V_pred.rts` is greater than the writer's timestamp, the answer is yes, and the write must be rejected to protect the integrity of the reader's snapshot. The writing transaction is aborted.

`Schedule C` in `runMVTO` provides a clear example of this rule in action.

1.  `T5_old_writer` begins and is assigned `TS(T5) = 20`.
2.  `T6_later_reader` begins and is assigned `TS(T6) = 21`.
3.  `T6` reads seat '1A'. Let's say the latest version is `V2` (from our previous example) with `wts=11`. `T6` reads `V2` and updates its `rts` to `max(11, 21)`, so `V2.rts` is now 21.
4.  Now, `T5_old_writer` attempts to `UPDATE` seat '1A'. Its timestamp is 20.
5.  The `createVersion` logic finds that the predecessor for this write is `V2` (since `V2.wts (11) <= 20`).
6.  It applies the write rule: Is `V2.rts > TS(T5)`?
7.  The check is `21 > 20`, which is **true**.
8.  The write is rejected. As the BuzzDB log confirms, `T5_old_writer` is aborted.

This is the correct outcome. `T6` established a view of history at timestamp 21. `T5` tried to retroactively change that history at timestamp 20. The MVTO protocol correctly detected this paradox using the read-timestamp and prevented it by aborting `T5`. Concurrency is high, but not at the cost of correctness.

### The Cost of Immortality: Garbage Collection

Keeping old versions of data is the source of MVCC's power, but it comes with an obvious cost: storage. If the system never discarded old versions, the database would grow indefinitely until it consumed all available disk space. These versions are not truly immortal; they are just long-lived. A mechanism is needed to identify and remove versions that are no longer needed by any transaction. This process is known as garbage collection (GC).

A version becomes "garbage" when it is no longer visible to any active or future transaction. The key to identifying these obsolete versions is the timestamp of the oldest active transaction in the system. Let's call this `TS_oldest`. Any transaction currently running has a timestamp greater than or equal to `TS_oldest`. Therefore, no active transaction will ever need to see a version of data that was already superseded by *another committed version* before `TS_oldest`. Such a version is truly dead and can be safely reclaimed.

BuzzDB's `VersionManager::collectGarbage` implements this logic. The `MultiversionTimestampOrderingPolicy` is responsible for tracking all active transaction timestamps in a vector and providing the minimum value via its `oldestActiveTimestamp` method. The garbage collector then uses this value as its "reclamation horizon."

The GC process works as follows:

1.  **Iterate All Chains**: The collector loops through every logical tuple in the `version_heads` map.
2.  **Walk Each Chain**: For each tuple, it traverses its version chain from newest to oldest. It keeps track of the `current` version it is inspecting and the `newer` version that immediately precedes it in the chain (i.e., the one that superseded it).
3.  **Apply Reclamation Rule**: A `current` version is deemed reclaimable if the `newer` version that replaced it is both committed and has a write-timestamp less than or equal to the [`oldest_timestamp` (lines 4661-4662)](#ch24-versionmanager-collectgarbage-4648-4692).

    If this condition holds, it means that even the oldest active transaction in the system will see the `newer` version (or one even more recent) when it traverses the chain. It will never need to look further back to see the `current` version.

4.  **Reclaim and Rewire**: When a reclaimable version is found, two things happen:
    *   The chain is "rewired" to bypass the garbage version. The `newer` version's `previous_version` pointer is updated to point to the `current` version's predecessor.
    *   The physical record for the `current` version is deleted from its slotted page using `tuple_store.eraseVersion`, freeing the space.

The `runMVTO` demonstration in `Schedule D` shows this in two stages. First, it runs GC while `T1_old_reader` (with `TS=10`) is still active. The `oldest_timestamp` is 10, so only versions that were superseded by another version with a `wts <= 10` can be collected. This may not be many. After `T1` commits, the `oldest_timestamp` advances significantly. The second GC run can now reclaim many more versions, including the initial version of seat '1A' (`wts=1`), because the version that superseded it (`wts=11`) is now older than the new `oldest_timestamp`. The log output, `GC deleted N obsolete physical version row(s)`, confirms that space is being actively recovered.

Garbage collection is a critical background process in any MVCC system. It is the necessary counterbalance to the "append-only" nature of versioning, ensuring that the performance benefits of multiversioning do not lead to unbounded storage growth.

---

### Check Your Understanding

1.  **Schedule Analysis**: Consider the following schedule under BuzzDB's MVTO protocol. `V1` is the initial version of tuple `X` with `wts=5, rts=5`.
    *   `T1` begins (`TS(T1)=20`).
    *   `T2` begins (`TS(T2)=15`).
    *   `T1` reads `X`. What is the new `rts` of `V1`?
    *   `T2` attempts to write to `X`. Will this write be allowed or will `T2` abort? Explain why, based on the MVTO write rule.

2.  **Design Trade-offs**: The garbage collection process in BuzzDB is triggered manually in the demonstration. In a real system, it would run automatically. What are the trade-offs of running the GC process very frequently versus very infrequently? Consider the impact on storage usage, transaction throughput, and the overhead of the GC process itself.

## Conclusion: Choosing Your Strategy

Throughout this chapter, we have explored four distinct strategies for managing concurrent transactions: Two-Phase Locking (2PL), Timestamp Ordering (T/O), Optimistic Concurrency Control (OCC), and Multiversion Timestamp Ordering (MVTO). Each protocol offers a different answer to the fundamental question of how to guarantee serializability while maximizing system throughput. It might be tempting to ask which one is "best," but as with most complex engineering problems, the answer is "it depends." There is no universal winner.

The choice of a concurrency control protocol is a fundamental design decision that hinges on the specific workload an application will face. Is the application dominated by reads, like an online catalog? Is it a mix of reads and writes, like a booking system? Or does it have high-contention "hot spots" where many users try to update the same data simultaneously? Each protocol makes a different bet on the likely pattern of conflicts.

Protocols like 2PL and T/O are fundamentally *pessimistic*. They operate on the assumption that conflicts are likely and work to prevent them before they can violate serializability. They either make transactions wait (2PL) or abort them preemptively (T/O) the moment a potential conflict is detected. In contrast, protocols like OCC and MVTO are *optimistic*. They assume conflicts are rare and allow transactions to proceed, only checking for violations late in the process. This optimism can pay huge dividends in performance, but it comes with its own set of costs when the bet turns out to be wrong.

See [`runPolicyComparison` (lines 5657-5669)](#ch24-runpolicycomparison-5642-5669) and [`runPolicyComparison` (lines 5978-5992)](#ch24-runpolicycomparison-5963-5992).

#### `runMVTO` in `80-buzzdb.cpp:5313-5348` <a id="ch24-runmvto-5313-5348"></a>

The main driver demonstrating various MVTO schedules, including concurrent reads and writes, aborts, and garbage collection, showcasing the power of a multi-version approach.

```cpp {5321,5336,5340-5342}
5313	    auto t5 = db.beginUpdater("T5_old_writer");
5314	    auto t6 = db.beginReadOnly("T6_later_reader");
5315	    db.execute(t6, "SELECT {*} FROM seats WHERE seat_no = 1A");
5316	    db.execute(
5317	        t5,
5318	        "UPDATE seats SET status = held, customer = patel "
5319	        "WHERE seat_no = 1A"
5320	    );
5321	    if (t5->state == TxnContext::ABORTED) {
5322	        std::cout << "T5_old_writer is aborted by MVTO." << std::endl;
5323	    }
5324	    db.commit(t6);
5325	    db.printTxnState("T5_old_writer", t5);
5326	    db.printTxnState("T6_later_reader", t6);
5327	
5328	    std::cout << "\nSchedule D: aborted active version and version cleanup"
5329	              << std::endl;
5330	    auto t7 = db.beginUpdater("T7_aborter");
5331	    db.execute(
5332	        t7,
5333	        "UPDATE seats SET status = held, customer = chen "
5334	        "WHERE seat_no = 1B"
5335	    );
5336	    db.abort(t7);
5337	    db.printVersionChain(seat_1a);
5338	    db.printVersionChain(seat_1b);
5339	    db.printVersionChain(hold_1);
5340	    db.collectGarbage("GC while T1_old_reader is active");
5341	    db.commit(t1);
5342	    db.collectGarbage("GC after T1_old_reader commits");
5343	    db.printVersionChain(seat_1a);
5344	    db.printVersionChain(seat_1b);
5345	    db.printVersionChain(hold_1);
5346	    db.printTxnState("T1_old_reader", t1);
5347	    db.printTxnState("T7_aborter", t7);
5348	}
```

As we've seen in BuzzDB's test harnesses, we can directly observe these differing behaviors by running the exact same schedule under multiple policies. The `runPolicyComparison` function serves as a laboratory, allowing us to see a 2PL-based system block a transaction while a T/O-based system aborts it, all in response to the identical sequence of operations. This ability to compare outcomes empirically is what allows database engineers to make informed decisions, matching the protocol's trade-offs to the application's needs.

### A Spectrum of Trade-offs

The core difference between these protocols lies in *when* they detect conflicts and *how* they resolve them. This choice directly influences the primary "cost" of the protocol—the performance penalty it imposes to maintain correctness.

**Two-Phase Locking (2PL)** is the classic pessimistic approach. It detects conflicts on access, as soon as a transaction requests a lock that conflicts with one already held. Its resolution strategy is to make the requestor wait. This blocking is 2PL's primary cost. While a transaction is blocked, it holds onto its own locks and consumes resources, reducing overall system concurrency. If two or more transactions end up waiting on each other, they enter a deadlock, forcing the system to abort one of them to break the cycle. Despite this, 2PL is a robust, general-purpose algorithm that is effective in a wide range of scenarios.

**Timestamp Ordering (T/O)** is also pessimistic, but it replaces the runtime negotiation of locks with a predetermined static order based on transaction timestamps. Conflicts are detected on access by comparing the transaction's timestamp with the read and write timestamps stored on the data item itself. The resolution is blunt: the offending transaction is immediately aborted. As the BuzzDB comparison notes, its "Basic TO uses fixed transaction timestamps... and aborts on violations instead of waiting." This avoids blocking and deadlocks, but its primary cost is the potential for transaction starvation. A long-running transaction can be repeatedly aborted by a series of newer, shorter transactions that conflict with it.

**Optimistic Concurrency Control (OCC)** takes the opposite view. It assumes conflicts are so rare that it's more efficient to do all the work first and only check for problems at the very end. Transactions read from the database and stage their writes in a private workspace. Conflict detection is deferred until the commit-time validation phase. As BuzzDB's OCC harness describes, the system "installs them only if validation still sees the same versions" that the transaction originally read. If the validation fails, the transaction is aborted. The primary cost of OCC is therefore **wasted work**. The system spent CPU cycles and memory executing a transaction that was ultimately thrown away. This cost is low if aborts are rare, but it becomes prohibitive in high-contention workloads.

**Multiversion Timestamp Ordering (MVTO)** offers a sophisticated blend of optimistic execution with a guarantee of consistent snapshots. By maintaining multiple versions of each data item, it allows operations that would conflict in a single-version system to proceed in parallel. A read operation doesn't need to block a concurrent write, or vice-versa; the read can simply be directed to an older, consistent version of the data. As the BuzzDB MVTO demonstration shows, a "reader and writer coexist through versions." This dramatically increases concurrency. However, this power comes at a price. The primary costs are increased **storage overhead** to hold multiple versions and the complexity of **garbage collection**. The system must periodically scan for and remove old versions that are no longer visible to any active transaction, a process we see explicitly invoked via `db.collectGarbage()` in the BuzzDB code.

The following table summarizes these key characteristics.

| Characteristic         | Two-Phase Locking (2PL)                               | Timestamp Ordering (T/O)                               | Optimistic Concurrency Control (OCC)                  | Multiversion Timestamp Ordering (MVTO)                |
| ---------------------- | ----------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------- | ----------------------------------------------------- |
| **Philosophy**         | Pessimistic: Prevent conflicts using locks.           | Pessimistic: Prevent conflicts using a static order.   | Optimistic: Assume conflicts are rare; detect at commit. | Optimistic: Allow non-conflicting operations to proceed. |
| **Conflict Detection** | On access (requesting a lock).                        | On access (checking tuple timestamps).                 | At commit (validation phase).                         | On write (checking for invalidated future reads).     |
| **Conflict Resolution**| Block transaction; abort on deadlock.                 | Abort the offending transaction.                       | Abort the validating transaction.                     | Abort the offending transaction (e.g., a late writer).|
| **Primary Cost**       | Throughput loss from blocking; deadlock detection.    | Starvation of long transactions; cascading aborts.     | Wasted work from aborted transactions.                | Storage overhead; garbage collection complexity.      |
| **Best for Workload**  | General purpose; moderate to high contention.         | Low contention; short transactions.                    | Read-mostly; low contention.                          | Mixed read/write; high read throughput needed.        |

### Matching the Protocol to the Workload

The fraction of writes in a workload tells only part of the story. A thousand agents changing a thousand different seats may get along very well. A handful trying to book the last aisle seat on a flight can keep each other busy for quite a while.

With **2PL** an agent may have to wait before doing much work. Basic **timestamp ordering** can reject an operation as soon as it violates the chosen order. **OCC** can let the transaction get all the way to validation before discovering that the work has to be repeated. That difference matters a great deal more for a ten-minute report than for a single lookup.

In `runMVTO`, `T1_old_reader` can still read the original seat after `T2_writer` commits. For as long as that reader is active, a version that looks obsolete to every new arrival is still somebody's current copy. The garbage collector has to know whose.

> #### Check Your Understanding
>
> **Design Question:** You are the lead database engineer for a new social media application. Your team is responsible for two core services:
>
> 1.  **Timeline Feed Service:** This service is responsible for generating user timelines. For every one "post" action (a write), there are thousands of "view timeline" actions (reads).
> 2.  **Direct Messaging Service:** This service handles private chats between small groups of users. Within a single conversation, writes (sending a message) are very frequent, and contention on the data for that specific conversation is high.
>
> Which concurrency control protocol (2PL, T/O, OCC, or MVTO) would you choose for each service? Justify your choices based on their respective workloads and the trade-offs discussed in this section.

## Key Terms

### Ordering operations by age

**Timestamp ordering.** A protocol that tests operations against a chosen transaction order. A smaller timestamp means an earlier place in that order, even if the operation arrives later.

**Read timestamp.** The largest timestamp of a transaction that has successfully read the item or version. An older writer may now be too late.

**Write timestamp.** The timestamp of the writer whose value a version contains. The single-version [timestamp policy](#ch24-timestamporderingpolicy-4524-4587) rejects a read that would have needed an older value.

### Checking work before publication

**Optimistic concurrency control (OCC).** A transaction works speculatively, then checks whether the observations on which it relied are still valid. [BuzzDB's validation](#ch24-optimisticconcurrencycontrolpoli-4653-4689) checks both read and write versions.

**Multiversion timestamp ordering (MVTO).** A reader can select a [predecessor version](#ch24-versionmanager-readableversiontu-4372-4391) whose write timestamp is no greater than its own. A writer must still respect readers of the version it would supersede.

**Reclamation horizon.** A timestamp used to decide which historical versions can be retired. The oldest active reader may need one version older than the horizon itself.

## Exercises

### The late price change

An item starts at value 50 with read timestamp 4 and write timestamp 6. Apply a read at 12, a write of 55 at 9, and a read at 5, each from a different transaction. Use [basic timestamp ordering](#ch24-timestamporderingpolicy-4524-4587). A rejected operation changes nothing.

1. List the value and both timestamps after each attempt. Which comparison rules out each rejected operation?
2. Remove the read at 12 and replay from the initial state. Why can the same write now have a different outcome?

### The unchanged seat

At first A is at version 3 and B at version 7. T1 reads A and stages a write to B. T2 changes A and commits version 4. B is still at 7. T1 now reaches [`beforeCommit`](#ch24-optimisticconcurrencycontrolpoli-4653-4689).

1. Which validation fails? Explain how checking only write versions would change the decision.
2. Start again with T2 changing B to version 8 instead. Which check catches the conflict now? Assume a staged write records the current version on first access.

### The oldest reader

One chain contains committed versions at timestamps 3, 8, 14, 19, and 27. The only active readers have timestamps 11 and 23. Future readers will have timestamps above 27.

1. Which version does each reader see? Under [the oldest-reader rule](#ch24-versionmanager-collectgarbage-4648-4692), keep every version newer than the horizon and the newest one at or below it. Which versions remain?
2. Repeat after the reader at 11 finishes. Identify a version that the conservative rule kept earlier even though neither reader needed it.

## Recommended Papers

### What must validation prove?

[On Optimistic Methods for Concurrency Control](https://doi.org/10.1145/319566.319567)

H. T. Kung and John T. Robinson. *ACM Transactions on Database Systems*, 1981.

Compare the paper's validation cases with the two version checks in BuzzDB. What information about overlapping work does each approach retain?

### Several values, one serial order

[Multiversion Concurrency Control: Theory and Algorithms](https://doi.org/10.1145/319996.319998)

Philip A. Bernstein and Nathan Goodman. *ACM Transactions on Database Systems*, 1983.

Explain why preserving an older version can rescue a late read but doesn't automatically make every late write safe.
