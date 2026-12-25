# Chapter 22: Deadlocks and Multiple-Granularity Locking

A wait can involve more than one lock. BuzzDB tracks dependencies between transactions and lets us choose how much of a table each lock protects.

## The Perils of Waiting

The lock table can look quite innocent one entry at a time. On one row T1 holds a lock and T2 is waiting. On another row T2 holds a lock and T1 is waiting.

Each entry looks just like the one that worked so well for the seat reservation. Read them together and it's clear why neither transaction will ever get the notification it's waiting for.

See [`LockManager` (Chapter 21, lines 2932-2944)](../chapter21/chapter.md#ch21-lockmanager-2928-2973) and [`main` (Chapter 21, lines 4585-4678)](../chapter21/chapter.md#ch21-main-4585-4678).

### When Waiting Lasts Forever

Here's how easily that pair of entries can arise. A customer has $500 in savings (S) and $200 in checking (C). Two transfers happen to start together:

-   **T1** moves $100 from savings to checking to cover a bill.
-   **T2** moves $50 from checking to savings as part of a standing monthly transfer.

Both transfers lock the account they're debiting first. That's enough to put the two transactions on opposite courses:

1.  **T1** starts and acquires an exclusive lock on the savings account record (S) to debit $100.
2.  **T2** starts and acquires an exclusive lock on the checking account record (C) to debit $50.
3.  **T1** now needs to credit the checking account, so it requests a lock on record C. However, T2 already holds a lock on C, so T1 must wait.
4.  **T2** now needs to credit the savings account, so it requests a lock on record S. However, T1 already holds a lock on S, so T2 must wait.

At this point, the system is frozen. T1 is waiting for a lock held by T2, and T2 is waiting for a lock held by T1. Neither can proceed, and neither will ever release its lock because releasing locks only happens at the end of a transaction. This circular dependency is known as a **deadlock**, or a "deadly embrace."

```
  (T1) -- holds --> [Savings] -- wanted by --> (T2)
    ^                                            |
    |                                            |
 wanted by  <-- [Checking] <-- holds -----------+
```

This is not a theoretical problem. Without a mechanism to detect and resolve it, these two transactions would wait forever, holding system resources and blocking any other transactions that need to access those accounts.

BuzzDB's initial lock manager implementation is vulnerable to this exact scenario. When a transaction requests a lock that isn't available, it enters a simple waiting state (see [`LockManager`, Chapter 21, lines 2935-2944](../chapter21/chapter.md#ch21-lockmanager-2928-2973)).

The call to `lock_cv.wait(guard)` puts the transaction's thread to sleep. It will only be woken up when another thread signals the condition variable `lock_cv`, which typically happens when a different transaction commits or aborts and releases its locks. In a deadlock, the transactions that hold the required locks are themselves asleep in this same `wait` call. No one is left to signal a release, so the wait is infinite.

The test driver in `68-buzzdb.cpp` demonstrates a *benign* wait: a writer transaction holds a lock on a seat, and a reader transaction correctly waits for it. This shows the lock manager's waiting mechanism is working as intended for simple conflicts. But it also reveals a key weakness: the system is entirely passive. It has no logic to check *why* a transaction is waiting or for how long. It cannot distinguish between a productive, temporary wait and a permanent deadlock. To build a robust database, we need a system that can either prevent deadlocks from forming or detect and break them when they occur.

> **Check Your Understanding**
>
> 1.  Besides the bank transfer example, describe another real-world scenario with at least two resources and two processes that could lead to a deadlock.
> 2.  If a system has a rule that all transactions must acquire locks on resources in the same predefined order (e.g., alphabetical order by resource name), could the deadlock described above still happen? Why or why not?

### Locking Too Much or Too Little

The second peril of waiting involves deciding the **granularity** of our locks. Are we locking an entire database, a table, a disk page, or a single record? This choice presents a classic engineering trade-off between concurrency and overhead.

At one extreme, we could use very **coarse-grained** locks, such as a single lock for an entire table. If a transaction needs to give every employee in a company a 5% raise, it could request one exclusive lock on the `employees` table. This is simple and has very low overhead; the lock manager only has to track one lock for this massive operation. The downside is a drastic reduction in concurrency. While the "raise" transaction is running, no other transaction can access the `employees` table for *any* reason, not even to read the phone number of a single employee. The entire table is off-limits.

At the other extreme, we could use **fine-grained** locks, such as locks on individual records. In the BuzzDB example from `main`, a transaction updates a single seat: `UPDATE seats SET status = held WHERE seat_no = 1A`. By locking only the record for seat `1A`, the system allows another concurrent transaction to book seat `24B` without any conflict. This maximizes concurrency. The cost, however, is overhead. If a transaction needed to update all 100,000 seats in the table, it would need to acquire, hold, and release 100,000 separate locks. The memory and CPU cost of managing so many individual lock objects can become a significant performance bottleneck.

| Feature                 | Record-Level Locking (Fine) | Table-Level Locking (Coarse) |
| ----------------------- | --------------------------- | ---------------------------- |
| **Concurrency**         | High                        | Low                          |
| **Overhead (many ops)** | High                        | Low                          |
| **Best for...**         | Targeted, short transactions | Bulk updates, administrative tasks |

Fine-grained locking also introduces subtle anomalies. Consider a transaction that counts the number of available seats on a flight. It scans the `seats` table, acquiring a shared lock on each "available" seat record it finds, and arrives at a total of 15. While this transaction is still running, a second transaction might insert a *new* seat record for the same flight (perhaps correcting an earlier data entry error) and mark it as "available." If our first transaction were to repeat its count, it would now find 16 available seats. The newly appeared record is called a **phantom**.

This happens because the first transaction only locked the records that existed at the time it scanned them. It did not lock the *absence* of other records. To prevent phantoms, the transaction would need to lock something more than just the individual records—perhaps a lock on the index used to find the seats, or a lock on the whole table.

This dilemma—the poor concurrency of coarse locks, the high overhead of fine-grained locks, and the risk of anomalies like phantoms—shows that a simple, one-size-fits-all locking strategy is insufficient. A robust database needs a more flexible approach, one that allows it to protect both individual records and entire sets of records efficiently. This leads us to the idea of a lock hierarchy, or multiple-granularity locking.

## Deadlock Detection and Resolution

In a busy database system, it is normal for a transaction to wait. When one transaction needs a resource that another is using, the lock manager acts as a traffic cop, telling the newcomer to pause until the resource is free. This orderly waiting is the foundation of concurrency control, preventing the chaos of uncontrolled data access. But what happens when the waiting becomes a trap?

Consider two people, Alex and Blair, editing a shared document. Alex locks the first paragraph to make a change, and Blair simultaneously locks the second paragraph. So far, so good. Now, Alex needs to edit the second paragraph, but it's locked by Blair, so Alex waits. A moment later, Blair decides to edit the first paragraph, but it's locked by Alex. Now Blair must wait. Alex is waiting for Blair, and Blair is waiting for Alex. Neither can proceed, and neither will release their lock until they can proceed. They are stuck in a state of "deadly embrace," or what database systems call a **deadlock**.

This is not a transient delay; it is a permanent impasse. Without outside intervention, both transactions would wait forever, holding system resources and blocking other work. The database management system cannot simply hope that deadlocks won't happen. It must have a strategy to deal with them. The most common strategy is to allow deadlocks to occur, but to actively search for them and break them when they are found. This approach is called deadlock detection and resolution. It involves two key steps: first, building a map of which transactions are waiting for which others, and second, using that map to find circular dependencies and break them by force.

See [`LockManager` (Chapter 21, lines 2932-2944)](../chapter21/chapter.md#ch21-lockmanager-2928-2973).

#### `LockManager::tryAcquireLocked` in `68-buzzdb.cpp:2980-3010` <a id="ch22-lockmanager-tryacquirelocked-2980-3010"></a>

The previous version of the lock acquisition check. It identifies a conflict but only returns the first blocker, without collecting all dependencies needed for a waits-for graph.

```cpp {2985-2989,3008}
2980	    LockRequestResult tryAcquireLocked(int txn_id,
2981	                                       const LockResource& resource,
2982	                                       LockMode mode) {
2983	        auto& grants = locks[resource];
2984	        for (const auto& grant : grants) {
2985	            if (grant.txn_id != txn_id && !compatible(mode, grant.mode)) {
2986	                return {
2987	                    false,
2988	                    "txn " + std::to_string(grant.txn_id) +
2989	                    " holds " + modeName(grant.mode)
2990	                };
2991	            }
2992	        }
2993	
2994	        for (auto& grant : grants) {
2995	            if (grant.txn_id == txn_id) {
2996	                if (grant.mode == LockMode::S && mode == LockMode::X) {
2997	                    grant.mode = LockMode::X;
2998	                }
2999	                return {true, ""};
3000	            }
3001	        }
3002	
3003	        grants.push_back({txn_id, mode});
3004	        return {true, ""};
3005	    }
3006	
3007	    static bool compatible(LockMode requested, LockMode held) {
3008	        return requested == LockMode::S && held == LockMode::S;
3009	    }
3010	};
```

#### `DirectedGraph` in `69-buzzdb.cpp:2908-2964` <a id="ch22-directedgraph-2908-2964"></a>

A general-purpose directed graph implementation used to represent the waits-for graph. Its cycleFrom method is the core of deadlock detection.

```cpp {2931,2951-2952,2954-2955}
2908	class DirectedGraph {
2909	public:
2910	    void setOutgoingEdges(int from, const std::vector<int>& to_nodes) {
2911	        adjacency[from] = to_nodes;
2912	        for (int to : to_nodes) {
2913	            adjacency[to];
2914	        }
2915	    }
2916	
2917	    void removeNode(int node) {
2918	        adjacency.erase(node);
    ...
2928	    std::vector<int> cycleFrom(int node) const {
2929	        std::vector<int> path;
2930	        std::map<int, bool> visited;
2931	        if (findCycleToTarget(node, node, visited, path)) {
2932	            path.push_back(node);
2933	            return path;
2934	        }
2935	        return {};
2936	    }
    ...
2941	    bool findCycleToTarget(int current,
2942	                           int target,
2943	                           std::map<int, bool>& visited,
2944	                           std::vector<int>& path) const {
2945	        visited[current] = true;
2946	        path.push_back(current);
2947	
2948	        auto it = adjacency.find(current);
2949	        if (it != adjacency.end()) {
2950	            for (int next : it->second) {
2951	                if (next == target) {
2952	                    return true;
2953	                }
2954	                if (!visited[next] &&
2955	                    findCycleToTarget(next, target, visited, path)) {
2956	                    return true;
2957	                }
2958	            }
2959	        }
2960	
2961	        path.pop_back();
2962	        return false;
2963	    }
2964	};
```

#### `LockManager::acquire` in `69-buzzdb.cpp:2992-3017` <a id="ch22-lockmanager-acquire-2992-3017"></a>

The new LockManager::acquire method. It now uses the waits-for graph to detect cycles (deadlocks) after a lock request blocks, and returns a result indicating if a deadlock was found.

```cpp {3010-3013,3015}
2992	    AcquireResult acquire(
2993	            int txn_id,
2994	            const LockResource& resource,
2995	            LockMode mode,
2996	            const std::function<void(const std::string&)>& on_wait) {
2997	        std::unique_lock<std::mutex> guard(latch);
2998	        bool waited = false;
2999	        while (true) {
3000	            auto attempt = tryAcquireLocked(txn_id, resource, mode);
3001	            if (attempt.granted) {
3002	                waits_for.removeNode(txn_id);
3003	                return {waited, false, {}, {}};
3004	            }
3005	            waits_for.setOutgoingEdges(txn_id, attempt.blockers);
3006	            if (!waited) {
3007	                waited = true;
3008	                on_wait(attempt.reason);
3009	            }
3010	            auto cycle = waits_for.cycleFrom(txn_id);
3011	            if (!cycle.empty()) {
3012	                waits_for.removeNode(txn_id);
3013	                return {waited, true, std::move(attempt.blockers), std::move(cycle)};
3014	            }
3015	            lock_cv.wait(guard);
3016	        }
3017	    }
```

#### `DeadlockError` in `69-buzzdb.cpp:3110-3114` <a id="ch22-deadlockerror-3110-3114"></a>

A custom exception class thrown by the TransactionManager when the LockManager reports a deadlock, allowing for specific error handling.

```cpp {3110-3111}
3110	class DeadlockError : public std::runtime_error {
3111	public:
3112	    explicit DeadlockError(const std::string& message)
3113	        : std::runtime_error(message) {}
3114	};
```

#### `TransactionManager::acquireLock` in `69-buzzdb.cpp:3181-3216` <a id="ch22-transactionmanager-acquirelock-3181-3216"></a>

The TransactionManager's wrapper around the lock manager's acquire call. It checks the result for a deadlock and throws a DeadlockError, choosing the current transaction as the victim.

```cpp {3197,3202-3203}
3181	    void acquireLock(const TxnPtr& txn,
3182	                     LockMode mode,
3183	                     const LockResource& resource,
3184	                     const std::string& resource_label) {
3185	        auto result = lock_manager.acquire(
3186	            txn->id,
3187	            resource,
3188	            mode,
3189	            [&](const std::string& reason) {
3190	                std::cout << "Lock txn " << txn->id
3191	                          << " " << LockManager::modeName(mode)
3192	                          << " on " << resource_label
3193	                          << " waits; " << reason
3194	                          << "." << std::endl;
3195	            });
3196	
3197	        if (result.deadlock) {
3198	            std::cout << "Deadlock detected in waits-for graph: "
3199	                      << txnCycleLabel(result.cycle)
3200	                      << ". Choosing txn " << txn->id
3201	                      << " as victim." << std::endl;
3202	            throw DeadlockError(
3203	                "DEADLOCK: txn " + std::to_string(txn->id) +
3204	                " chosen as victim"
3205	            );
3206	        }
3207	
3208	        std::cout << "Lock txn " << txn->id
3209	                  << " " << LockManager::modeName(mode)
3210	                  << " on " << resource_label;
3211	        if (result.waited) {
3212	            std::cout << " granted after wait." << std::endl;
3213	        } else {
3214	            std::cout << " granted." << std::endl;
3215	        }
3216	    }
```

#### `runDeadlockWorkload` in `69-buzzdb.cpp:4685-4741` <a id="ch22-rundeadlockworkload-4685-4741"></a>

A test harness that orchestrates two transactions to create a classic deadlock scenario (T1 locks A, T2 locks B, T1 waits for B, T2 waits for A), demonstrating the detection and resolution mechanism.

```cpp {4691,4693,4705,4732,4737}
4685	void runDeadlockWorkload(BuzzDB& db) {
4686	    auto txn1 = db.beginTransaction();
4687	    auto txn2 = db.beginTransaction();
4688	
4689	    std::cout << "\nTxn " << txn1->id << " starts booking 1A for garcia. Txn "
4690	              << txn2->id << " starts booking 1B for patel.\n";
4691	    db.execute(txn1, "UPDATE seats SET status = held WHERE seat_no = 1A");
4692	    db.execute(txn1, "UPDATE seats SET customer = garcia WHERE seat_no = 1A");
4693	    db.execute(txn2, "UPDATE seats SET status = held WHERE seat_no = 1B");
4694	    db.execute(txn2, "UPDATE seats SET customer = patel WHERE seat_no = 1B");
4695	
4696	    // Run txn 1's second request in another thread so it can block while
4697	    // txn 2 later makes the request that closes the waits-for cycle.
4698	    std::cout << "\nTxn " << txn1->id
4699	              << " now tries to add 1B to garcia's booking and waits behind txn "
4700	              << txn2->id << ".\n";
4701	    std::atomic<bool> txn1Finished{false};
4702	    std::exception_ptr txn1Error;
4703	    std::thread txn1Thread([&]() {
4704	        try {
4705	            db.execute(txn1, "UPDATE seats SET status = held WHERE seat_no = 1B");
4706	            db.execute(txn1, "UPDATE seats SET customer = garcia WHERE seat_no = 1B");
4707	            db.execute(txn1, "INSERT INTO holds VALUES (1, 1, garcia, open)");
4708	            db.execute(txn1, "INSERT INTO holds VALUES (2, 2, garcia, open)");
    ...
4729	    std::cout << "\nTxn " << txn2->id
4730	              << " now tries to add 1A to patel's booking, closing the waits-for cycle.\n";
4731	    try {
4732	        db.execute(txn2, "UPDATE seats SET status = held WHERE seat_no = 1A");
4733	        db.commit(txn2);
4734	        throw std::runtime_error("Expected deadlock detection when txn 2 requested 1A.");
4735	    } catch (const std::runtime_error& error) {
4736	        // BuzzDB aborts the requesting transaction when LockManager reports a deadlock.
4737	        if (txn2->state != TxnContext::ABORTED) {
4738	            throw;
4739	        }
4740	    }
4741	
```

### The Waits-For Graph

To systematically find deadlocks, we need a formal way to represent the waiting relationships between transactions. The standard tool for this is the **waits-for graph (WFG)**. The WFG is a simple directed graph where:

-   Each node represents an active transaction.
-   A directed edge from transaction Tᵢ to transaction Tⱼ (written as Tᵢ → Tⱼ) exists if Tᵢ is currently waiting for a resource that Tⱼ holds.

Let's imagine a scenario with three transactions. T1 is waiting for a lock held by T2. T2 is waiting for a lock held by T3. And T3, in a twist, is waiting for a lock held by T1. We can draw this situation as a waits-for graph:

```
      T1 waits for T2
      (holds lock C)
          +------+
          |  T1  |
          +------+
            ^    |
            |    |
            |    v
      +------+  +------+
      |  T3  |<-|  T2  |
      +------+  +------+
T3 waits for T1   T2 waits for T3
(holds lock B)    (holds lock A)
```

This graph reveals a critical problem: a cycle. T1 cannot proceed until T2 releases its lock. T2 cannot proceed until T3 releases its lock. And T3 cannot proceed until T1 releases its lock. Each transaction in the cycle is waiting on the next, forming a closed loop of dependencies from which there is no escape.

This leads to the fundamental principle of deadlock detection:

> A deadlock exists in the system if and only if the waits-for graph contains a cycle.

If there is no cycle, it means there is at least one transaction that is not waiting for anyone else. It can eventually finish its work, release its locks, and allow other transactions that were waiting for it to proceed. The dependencies will unravel. But if a cycle exists, every transaction in that cycle is blocked by another transaction *also in the cycle*. No progress is possible for any of them. The system's job, therefore, is to maintain this graph and periodically check it for cycles.

### Building a Deadlock Detector in BuzzDB

A database system that relies on waiting must have a plan for deadlocks. In its earlier form, BuzzDB's `LockManager` did not. When a transaction requested a lock that was already held in a conflicting mode, it would simply be put to sleep, waiting indefinitely for the lock to be released.

Let's examine the previous implementation of `LockManager::acquire` (see [`LockManager`, Chapter 21, lines 2935-2944](../chapter21/chapter.md#ch21-lockmanager-2928-2973)).

The logic is straightforward: try to get the lock. If you fail, wait. The `lock_cv.wait(guard)` call puts the transaction's thread to sleep until it is notified that something has changed in the lock manager—typically, when another transaction releases a lock. The loop then repeats, trying to acquire the lock again. If two transactions were deadlocked, they would both enter this `wait` state and never be woken up, freezing a part of the system.

To fix this, BuzzDB introduces a deadlock detector. The core idea is to build and check a waits-for graph each time a transaction is forced to wait. The first step is to have a data structure to represent the graph. BuzzDB implements a [`DirectedGraph` (lines 2908-2936)](#ch22-directedgraph-2908-2964) class for this purpose.

This class is a standard adjacency list representation of a graph. The `adjacency` map stores, for each transaction ID (`from`), a vector of transaction IDs it is waiting on (`to_nodes`). The most important method is `cycleFrom(int node)`, which performs a depth-first search starting from the given `node` to see if it can find a path that leads back to itself. If it does, it has found a cycle and returns the list of transactions in that cycle.

With this tool in hand, we can now look at the revised [`LockManager::acquire` (lines 2999-3015)](#ch22-lockmanager-acquire-2992-3017) method, which integrates deadlock detection directly into the locking process.

The new logic is far more intelligent. When a lock request fails (`!attempt.granted`), the system doesn't just blindly wait. It takes three crucial new steps before sleeping:

1.  **Update the Graph**: It calls `waits_for.setOutgoingEdges(txn_id, attempt.blockers)`. The `tryAcquireLocked` method was also updated to return not just a boolean, but a complete list of all transactions (`blockers`) holding conflicting locks. This call adds an edge in the WFG from the current transaction (`txn_id`) to each of the blockers.
2.  **Check for Cycles**: It immediately calls `waits_for.cycleFrom(txn_id)`. This checks if the edge just added has completed a cycle. For example, if T2 was already waiting for T1 (T2 → T1), and T1 now requests a lock held by T2, adding the edge T1 → T2 creates the cycle T1 → T2 → T1.
3.  **Report Deadlock**: If a cycle is found (`!cycle.empty()`), the `acquire` method stops waiting. It returns a special `AcquireResult` object with the `deadlock` flag set to `true` and a description of the cycle. It no longer proceeds to the `lock_cv.wait()` call.

Notice two other important details. First, when a transaction successfully acquires a lock, it is no longer waiting. The line `waits_for.removeNode(txn_id)` cleans up the graph by removing the transaction and any associated "waits-for" edges. This is essential to prevent false positives from stale dependency information. Second, if a deadlock is found, the node for the requesting transaction is also removed. This is because this transaction will be aborted; it is no longer part of the system from the lock manager's perspective and should not be part of any future waits-for calculations.

### Anatomy of a Deadlock

Theory and code are one thing, but seeing a deadlock unfold brings the concept to life. BuzzDB includes a specific test workload, `runDeadlockWorkload`, that carefully orchestrates two transactions to create a classic deadlock, allowing us to trace the state of the lock manager and the waits-for graph step by step.

The scenario involves two transactions booking airline seats. Let's call them T1 (booking for "garcia") and T2 (booking for "patel"). The resources are the database records for seat `1A` and seat `1B`.

Here is a play-by-play of how the deadlock is created and detected:

**Step 1: T1 locks seat `1A`**

T1 begins its work by updating seat `1A`. This requires an exclusive lock on the record for `1A`.

-   **Action**: `db.execute(txn1, "UPDATE seats SET ... WHERE seat_no = 1A")`
-   **Lock Request**: T1 requests an X lock on `1A`.
-   **Lock Manager State**: The lock is available. T1 is granted the lock.
-   **Waits-For Graph**: Empty. No transactions are waiting.

| Lock Table | Waits-For Graph |
| :--- | :--- |
| `{ resource(1A): [T1, X] }` | (empty) |

**Step 2: T2 locks seat `1B`**

Concurrently, T2 starts its booking by updating seat `1B`.

-   **Action**: `db.execute(txn2, "UPDATE seats SET ... WHERE seat_no = 1B")`
-   **Lock Request**: T2 requests an X lock on `1B`.
-   **Lock Manager State**: The lock is available. T2 is granted the lock.
-   **Waits-For Graph**: Still empty.

| Lock Table | Waits-For Graph |
| :--- | :--- |
| `{ resource(1A): [T1, X], resource(1B): [T2, X] }` | (empty) |

**Step 3: T1 requests lock on seat `1B` and waits**

Now, T1 attempts to add seat `1B` to its booking. This requires an X lock on `1B`, but T2 already holds it.

-   **Action**: `db.execute(txn1, "UPDATE seats SET ... WHERE seat_no = 1B")`
-   **Lock Request**: T1 requests an X lock on `1B`.
-   **Lock Manager State**: The request conflicts with T2's X lock. `tryAcquireLocked` returns `granted: false` and `blockers: {T2}`.
-   **WFG Update**: `LockManager::acquire` calls `waits_for.setOutgoingEdges(T1, {T2})`. An edge T1 → T2 is added to the graph.
-   **Cycle Check**: `cycleFrom(T1)` is called. It explores the graph from T1 but finds no path back to T1. No cycle exists yet.
-   **Outcome**: T1's thread calls `lock_cv.wait()` and goes to sleep.

| Lock Table | Waits-For Graph |
| :--- | :--- |
| `{ resource(1A): [T1, X], resource(1B): [T2, X] }` | `T1 → T2` |

**Step 4: T2 requests lock on seat `1A`, creating a deadlock**

This is the final, fatal step. T2 now tries to add seat `1A` to its booking, unaware that T1 is waiting for one of its locks.

-   **Action**: `db.execute(txn2, "UPDATE seats SET ... WHERE seat_no = 1A")`
-   **Lock Request**: T2 requests an X lock on `1A`.
-   **Lock Manager State**: The request conflicts with T1's X lock. `tryAcquireLocked` returns `granted: false` and `blockers: {T1}`.
-   **WFG Update**: `LockManager::acquire` calls `waits_for.setOutgoingEdges(T2, {T1})`. An edge T2 → T1 is added to the graph.
-   **Cycle Check**: `cycleFrom(T2)` is called. The detector starts exploring from T2. It finds the edge T2 → T1. From T1, it finds the edge T1 → T2. It has found a path back to its starting point! A cycle, `T2 → T1 → T2`, has been detected.
-   **Outcome**: `LockManager::acquire` does *not* wait. It immediately returns an `AcquireResult` with `deadlock: true` and `cycle: {T2, T1}`.

| Lock Table | Waits-For Graph |
| :--- | :--- |
| `{ resource(1A): [T1, X], resource(1B): [T2, X] }` | `T1 → T2`, `T2 → T1` |

The system has successfully detected the deadly embrace. The `TransactionManager`, which called the `LockManager`, now receives this result and knows it must take action to break the stalemate.

### Breaking the Cycle: Victim Selection

Detecting a deadlock is only half the battle. Once a cycle is found, the system must break it. Since the transactions in the cycle are all waiting, none of them can release their locks voluntarily. The only way to break the cycle is for the database system to unilaterally abort one of the transactions. This chosen transaction is known as the **victim**.

When a transaction is aborted, the database undoes all of its changes and releases all of its locks. This breaks the cycle in the waits-for graph, allowing the other transactions in the former cycle to proceed. In our example, if T2 is chosen as the victim, it will be rolled back, and its X lock on seat `1B` will be released. T1, which was waiting for that lock, will be awakened, successfully acquire the lock, and continue its execution.

The `TransactionManager` in BuzzDB handles this resolution. When it receives a deadlock result from the `LockManager`, it takes decisive action (see [`acquireLock`, lines 3197-3204](#ch22-transactionmanager-acquirelock-3181-3216)).

The code shows that the `TransactionManager` immediately throws a `DeadlockError`. This exception will be caught by the transaction processing logic, which will then initiate the abort procedure for the current transaction. The log message is explicit: `Choosing txn << txn->id << " as victim."`. The `txn->id` here refers to the transaction that just made the lock request—the one whose request completed the cycle. In our trace, this was T2.

BuzzDB's strategy is simple and effective: **abort the transaction that caused the deadlock**. This is a common policy because it's easy to implement; the detector is already in the context of the transaction that closed the loop.

However, production database systems often employ more sophisticated victim selection policies to minimize the impact of an abort. The goal is to choose a victim that is "cheapest" to roll back. Criteria for choosing a victim can include:

-   **Transaction Age**: Abort the youngest transaction (the one that started most recently). The assumption is that an older transaction has likely done more work and is closer to completion. This policy also helps prevent **starvation**, a scenario where the same transaction is repeatedly chosen as a victim and never gets to finish. An unlucky transaction will eventually become the oldest one in any deadlock it encounters and will be allowed to proceed.
-   **Amount of Work Done**: Abort the transaction that has consumed the fewest resources (e.g., CPU time, log records generated). This minimizes the amount of wasted work.
-   **Number of Locks Held**: Abort the transaction holding the fewest locks, or locks on less contended "hot spot" data.
-   **User-Assigned Priority**: A DBA might assign a higher priority to certain transactions (e.g., critical batch jobs vs. ad-hoc user queries), and the system will avoid aborting high-priority ones.

Choosing a victim is a trade-off. A simple policy like BuzzDB's is fast, while a more complex one requires tracking more statistics about each transaction but can lead to better overall system throughput by saving more valuable work from being discarded.

> #### Check Your Understanding
>
> A deadlock is detected involving three transactions with the following properties:
>
> | Txn ID | Start Time | Number of Updates |
> | :--- | :--- | :--- |
> | T101 | 10:00:01 AM | 50 |
> | T102 | 10:00:05 AM | 5 |
> | T103 | 10:00:03 AM | 20 |
>
> 1.  If the system uses a "youngest transaction" victim selection policy, which transaction will be aborted?
> 2.  If the system uses a "least work done" policy (where work is measured by the number of updates), which transaction will be aborted?
> 3.  Which policy do you think is "fairer"? Why might a system choose one over the other?

### Alternative: Deadlock Prevention

BuzzDB's approach—letting deadlocks happen and then resolving them—is known as deadlock detection. An entirely different philosophy is **deadlock prevention**, which imposes rules on transaction behavior to ensure that a deadlock cycle can never form in the first place. If a cycle is impossible by design, the system doesn't need to spend resources building and checking a waits-for graph.

Most prevention algorithms work by assigning a timestamp to each transaction when it begins. This timestamp creates a total ordering of all transactions. When a lock conflict occurs, the system uses the timestamps of the requestor and the lock holder to decide whether the requestor should wait or abort. Two classic timestamp-based protocols are Wait-Die and Wound-Wait.

Let's say Tᵢ has an earlier (smaller) timestamp than Tⱼ, meaning Tᵢ is the "older" transaction.

1.  **Wait-Die (non-preemptive)**: This protocol is based on the rule that an older transaction should never have to wait for a younger one.
    -   If an **older** transaction Tᵢ requests a lock held by a younger transaction Tⱼ, Tᵢ **waits**.
    -   If a **younger** transaction Tⱼ requests a lock held by an older transaction Tᵢ, Tⱼ **dies** (aborts and restarts).
    The name captures the logic: "I'll wait for you if you're younger, but if you're older, I'll die." A cycle is impossible because a transaction can only wait for younger transactions. Any chain of waiting transactions must have monotonically increasing timestamps, so it can never loop back to an older transaction.

2.  **Wound-Wait (preemptive)**: This protocol gives older transactions preemptive power.
    -   If an **older** transaction Tᵢ requests a lock held by a younger transaction Tⱼ, Tᵢ **wounds** Tⱼ (forces it to abort). The lock is then granted to Tᵢ.
    -   If a **younger** transaction Tⱼ requests a lock held by an older transaction Tᵢ, Tⱼ **waits**.
    The name means: "If I'm older, I'll wound you to get the lock; if I'm younger, I'll wait." Again, a cycle is impossible because a younger transaction can never make an older one wait.

The following table summarizes their behavior:

| Scenario | Protocol | Action | Rationale |
| :--- | :--- | :--- | :--- |
| Tᵢ (older) requests lock held by Tⱼ (younger) | Wait-Die | Tᵢ waits | Older transactions are patient. |
| Tᵢ (older) requests lock held by Tⱼ (younger) | Wound-Wait | Tⱼ aborts (Tᵢ wounds Tⱼ) | Older transactions are aggressive and preempt younger ones. |
| Tⱼ (younger) requests lock held by Tᵢ (older) | Wait-Die | Tⱼ aborts (dies) | Younger transactions are not allowed to block older ones. |
| Tⱼ (younger) requests lock held by Tᵢ (older) | Wound-Wait | Tⱼ waits | Younger transactions must wait for their elders. |

While prevention schemes elegantly avoid the need for a cycle detector, they can be overly aggressive, leading to more transaction aborts than necessary. A lock request might cause an abort under a prevention scheme even when it would not have led to a deadlock. For this reason, many systems, including BuzzDB, prefer deadlock detection, which only aborts transactions when a deadlock is certain. This allows for potentially higher concurrency, at the cost of maintaining and checking the waits-for graph.

## Multiple-Granularity Locking

Imagine a transaction that needs to update a single student's grade in a `Grades` table containing millions of records. To ensure correctness, the database must lock the record being updated. But what is the right "size" for a lock? If the system locks the entire `Grades` table, no other transaction can even read a different student's grade, crippling concurrency. This is a *coarse-grained* lock. On the other hand, the system could lock just the single record. This *fine-grained* lock allows other transactions to access every other record in the table, maximizing concurrency.

This sounds like an easy choice—always use the finest-grained lock possible. However, this approach has a hidden cost. Consider a different transaction that needs to calculate the average grade for an entire department, requiring it to read thousands of records. If it locks every single record individually, the lock manager's workload explodes. It must create, track, and check thousands of lock objects in its internal data structures. The memory and CPU overhead of managing so many fine-grained locks can become a significant performance bottleneck, sometimes even outweighing the benefits of higher concurrency.

This presents a classic trade-off. Coarse-grained locks (like table locks) are cheap to manage but kill concurrency. Fine-grained locks (like record or tuple locks) offer great concurrency but can be expensive to manage in large numbers. For a general-purpose database that must efficiently handle both small, targeted updates and large, sweeping queries, neither extreme is a perfect solution. The system needs a way to choose the right lock granularity for the job at hand and to make that choice efficiently. This is the problem that Multiple-Granularity Locking (MGL) was designed to solve.

Source excerpts:

#### `LockResourceType` in `73-buzzdb.cpp:4027-4027` <a id="ch22-lockresourcetype-4027-4027"></a>

The LockResourceType enum, now expanded to include PREDICATE, showing that BuzzDB can lock more than just tables and tuples.

```cpp {4027}
4027	enum class LockResourceType { TABLE, TUPLE, PREDICATE };
```

### A Hierarchy of Lockable Objects

The core idea behind MGL is to view the database not as a flat collection of objects but as a hierarchy, or a tree of lockable resources. A transaction can request a lock on any node in this tree. The hierarchy formalizes the "contains" relationship between different data objects. A database contains tables, tables are made up of pages (the unit of I/O from disk), and pages contain individual tuples or records.

We can visualize this hierarchy as a tree:

```
        [ Database ]
             |
        +----------+----------+
        |          |          |
    [ Table A ] [ Table B ] [ Table C ]
        |          |
    +----------+   +----------+
    |          |   |          |
[ Page A1 ] [ Page A2 ] [ Page B1 ]
    |          |
+-------+  +-------+
|       |  |       |
[Rec A1a] [Rec A2a]
```

In this model, locking a node has an implicit effect on all of its descendants. If a transaction acquires an exclusive (X) lock on `Table A`, it implicitly gains an exclusive lock on all pages within that table (`Page A1`, `Page A2`, etc.) and all records within those pages (`Rec A1a`, etc.). No other transaction can access any part of `Table A`. Similarly, an S lock on `Table A` implicitly grants an S lock on all its descendants, allowing the transaction to read the entire table without needing to lock each record individually. This is the mechanism that makes coarse-grained locking efficient.

The challenge arises when different transactions want to lock nodes at different levels of this tree. Suppose Transaction T1 holds a shared (S) lock on a single record, `Rec A1a`. A moment later, Transaction T2 requests an exclusive (X) lock on the entire `Table A`. To grant this request, the lock manager must verify that no other transaction holds a conflicting lock on *any* descendant of `Table A`. Without a specialized protocol, its only option is to scan every single lockable object in the `Table A` subtree—all its pages and all their records—to check for conflicts. For a table with millions of records, this is prohibitively slow. The lock manager needs a way to know, just by looking at `Table A`, that a conflicting lock exists somewhere deep inside its subtree.

In BuzzDB, the lockable resources are defined by the `LockResourceType` enum, which includes `TABLE` and `TUPLE`. This implies a simpler, two-level hierarchy for the most common data operations. While the conceptual model can include pages, BuzzDB's lock manager primarily arbitrates access to tables and the tuples within them. The enum also includes `PREDICATE`, a more advanced lock type used to prevent phantom reads, which we will explore in a later chapter. For our discussion of MGL, we will focus on the containment hierarchy of tables and tuples.

### Intention Locks: Signs on the Highway

To solve the problem of inefficient conflict detection, MGL introduces new types of locks called **intention locks**. An intention lock placed on a node in the hierarchy serves as a "warning sign" to other transactions. It signals that the holding transaction intends to acquire a finer-grained lock deeper within that node's subtree. It's like posting a "Road Work Ahead" sign at the entrance to a highway; drivers don't know the exact location of the work, but they know to be cautious. The lock manager can then make decisions by simply checking the signs at the higher levels, without having to drive down the entire road to look for trouble.

There are three types of intention locks:

1.  **Intention Shared (IS):** This lock indicates an intention to place `S` locks on one or more descendant nodes. For example, to read a few specific records in a table, a transaction would first acquire an `IS` lock on the table and then acquire `S` locks on the individual records.
2.  **Intention Exclusive (IX):** This lock indicates an intention to place `X` (or `S`) locks on one or more descendant nodes. To update a few records, a transaction would acquire an `IX` lock on the table and then `X` locks on the specific records. An `IX` lock is more restrictive than an `IS` lock because it signals a future write operation.
3.  **Shared with Intention Exclusive (SIX):** This is a hybrid lock that combines a shared lock on the current node with an intention to get exclusive locks on descendants. A transaction that acquires a `SIX` lock on a table can read all the data in the table (`S` component) and also intends to update a few specific records (`IX` component). This is a powerful optimization for transactions that need to scan a table and then update a small subset of the scanned records.

With these new locks, MGL establishes a clear protocol for acquiring locks in the hierarchy:

1.  Before a transaction can acquire an `S` or `IS` lock on a node, it must first be holding at least an `IS` lock on the parent of that node.
2.  Before a transaction can acquire an `X`, `IX`, or `SIX` lock on a node, it must first be holding at least an `IX` lock on the parent of that node.
3.  Locks must be acquired from the root of the hierarchy downwards (top-down).
4.  Locks can be released either from the leaves upwards or, more commonly, all at once when the transaction commits or aborts (in adherence to Two-Phase Locking).

Let's trace an example. Suppose Transaction T1 wants to update a single tuple in a table. In BuzzDB's two-level hierarchy, the path is from the table to the tuple.

1.  **T1 requests `IX` lock on `Table A`:** The lock manager checks for conflicting locks on `Table A`. Assuming none exist, the `IX` lock is granted. T1 now holds an `IX` lock on the table. This lock acts as the "warning sign."
2.  **T1 requests `X` lock on `Tuple t1`:** The lock manager checks for conflicting locks on `Tuple t1`. Since T1 holds the required `IX` lock on the parent (`Table A`), this request is valid under the MGL protocol. Assuming no other transaction holds a lock on `t1`, the `X` lock is granted.

Now, consider what happens when a second transaction, T2, arrives and wants to read the entire table.

3.  **T2 requests `S` lock on `Table A`:** The lock manager checks the locks already held on `Table A`. It sees that T1 holds an `IX` lock. An `IX` lock (intention to write) on a table is incompatible with an `S` lock (read the whole table), because the write that T1 intends to perform could affect the data T2 is trying to read. The lock manager immediately denies T2's request and makes T2 wait.

The crucial point is that the lock manager made this decision by only inspecting the locks on `Table A`. It did not need to scan the locks on any of `Table A`'s tuples. The `IX` "sign" placed by T1 was sufficient to prevent T2 from proceeding. This is the efficiency gain of MGL: conflicts between coarse-grained and fine-grained locks are detected quickly at the highest possible node in the hierarchy.

### The MGL Compatibility Matrix

The rules that govern which lock types can coexist on a single resource are formalized in a compatibility matrix. The matrix defines, for a lock mode already held by one transaction, which lock modes can be granted to a requesting transaction. With the addition of intention locks, the simple S/X matrix expands.

Here is the full compatibility matrix for Multiple-Granularity Locking. A '✓' indicates that the requested lock (row) is compatible with the held lock (column), while an '✗' indicates a conflict.

| Held → | None | IS | IX | S | SIX | X |
| :--- | :--: | :-: | :-: | :-: | :-: | :-: |
| **Req ↓** | | | | | | |
| **IS** | ✓ | ✓ | ✓ | ✓ | ✓ | ✗ |
| **IX** | ✓ | ✓ | ✓ | ✗ | ✗ | ✗ |
| **S** | ✓ | ✓ | ✗ | ✓ | ✗ | ✗ |
| **SIX** | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |
| **X** | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ |

Let's analyze a few key entries to understand the logic:

*   **IS (Req) vs. IS (Held): ✓**
    This combination is compatible. If one transaction holds an `IS` lock, it intends to read some descendants. If another transaction requests an `IS` lock, it also intends to read some descendants. Since shared access is non-conflicting, two transactions can simultaneously intend to read different (or even the same) items in a subtree. The compatibility of their actual `S` locks will be checked at the finer-grained level.

*   **IX (Req) vs. IX (Held): ✓**
    This is also compatible, which might seem surprising at first. If T1 holds an `IX` lock on a table, it intends to write to some tuple. If T2 requests an `IX` lock on the same table, it also intends to write to some tuple. As long as they intend to write to *different* tuples, there is no conflict. The MGL protocol allows both intention locks to be granted on the table; the actual conflict will be detected and prevented at the tuple level when both transactions try to acquire their `X` locks.

*   **S (Req) vs. IX (Held): ✗**
    This is a conflict, as we saw in our earlier example. If T1 holds an `IX` lock on a table, it has signaled its intent to perform an exclusive operation on a descendant. If T2 requests an `S` lock, it wants to read the *entire* table, which implicitly includes all descendants. This would create a read-write conflict with T1's planned update. The `IX` lock on the table effectively blocks any new shared locks on the table itself, protecting the future `X` lock deeper in the hierarchy.

*   **SIX (Req) vs. IS (Held): ✓**
    This is compatible. A transaction holding an `IS` lock intends to read some descendants. A transaction requesting a `SIX` lock wants to read the entire resource (`S` part) and update some descendants (`IX` part). The `S` part of the `SIX` request is compatible with the `IS` lock (shared access is fine). The `IX` part of the `SIX` request is also compatible with the `IS` lock (intending to write doesn't conflict with intending to read, as the conflict is caught at the leaf).

*   **X (Req) vs. Any (Held): ✗**
    An exclusive (`X`) lock is, by definition, exclusive. If any other transaction holds any type of lock on the resource (even a lightweight `IS` lock), a request for an `X` lock must be denied. An `IS` lock held by T1 implies T1 is currently reading something below, so T2 cannot be granted an `X` lock on the parent that would implicitly lock what T1 is using.

This matrix, combined with the top-down locking protocol, provides a complete and efficient framework for managing locks at multiple levels of granularity, balancing the competing needs of high concurrency and low management overhead.

### Lock Escalation

The MGL protocol works beautifully, but what happens in a scenario we touched on earlier: a single transaction that needs to update thousands or millions of tuples in one table? Following the protocol, the transaction would acquire an `IX` lock on the table and then an `X` lock on each of the millions of tuples. While this provides maximum concurrency for other transactions accessing tuples that *aren't* being updated, the cost to the lock manager is immense. The system's lock table, a finite memory resource, could fill up with entries for just this one transaction, potentially grinding the entire database to a halt.

To handle this, many database systems implement a pragmatic optimization called **lock escalation**. The system monitors the number of fine-grained locks (e.g., tuple or page locks) that a single transaction holds within a single larger resource (e.g., a table). If this number exceeds a pre-configured threshold, the database automatically and transparently converts the many fine-grained locks into a single, coarse-grained lock.

For example, a transaction might hold 5,000 `X` locks on tuples in `Table A`. To escalate, it first asks to convert its table `IX` to `X`. Only *after* the table lock is granted can it discard those individual locks. Otherwise we'd open a window in which another transaction could slip in and read an uncommitted change.

This is a trade-off. Before escalation, other transactions could still access any tuples in `Table A` not locked by the updating transaction. After escalation, the entire table is locked, and all other transactions are blocked from accessing it for any reason. Concurrency is sacrificed for performance and resource conservation. The system is essentially making a bet that the overhead of managing so many fine-grained locks is more harmful to overall throughput than the temporary loss of concurrency on that one table.

Lock escalation is a crucial feature in many commercial database systems, but it is an optimization layered on top of the core MGL protocol. It is a conceptual topic that is important to understand in the context of practical lock management, though it is not a feature implemented in BuzzDB's core lock manager.

> #### Check Your Understanding
>
> We need to read 10 records from a large `Students` table and update the `status` of one of them. How few lock requests can we make without taking an exclusive lock on the entire table? What if another clerk needs to update an unrelated student?
>
> **Answer:**
>
> Two requests will do: a **`SIX` lock on `Students`** and an **`X` lock on the tuple we'll update**.
>
> Here's why:
> 1.  The `S` component of the `SIX` lock on the table gives the transaction implicit permission to read *all* tuples in the table. This covers the requirement to read the 10 records without needing to acquire 10 separate `S` locks on them, saving significant lock manager overhead.
> 2.  The `IX` component of the `SIX` lock satisfies the MGL protocol's prerequisite for acquiring an `X` lock on a descendant. It signals the intent to write, allowing the transaction to then request the `X` lock on the specific student tuple.
>
> Now consider the other clerk. To update an unrelated row, the clerk needs `IX` on `Students`, which conflicts with our `SIX`. If we know the target in advance, we could instead take `IX` on the table, `S` on nine rows and `X` on the tenth. That's more requests, but the two table-level `IX` locks are compatible. The cheapest plan for the lock manager isn't always the fastest way to serve both clerks.

## Solving the Phantom Problem

In our exploration of concurrency control, we have focused on ensuring that transactions do not corrupt data by overwriting each other's work on individual records. Strict two-phase locking, by holding exclusive locks through commit or rollback, prevents anomalies like lost updates and dirty reads. However, there is a more subtle and insidious problem that can arise even when every existing record is properly locked. This anomaly, known as the **phantom read**, occurs when a transaction sees a different *set* of rows when it repeats a query, because another transaction has inserted or deleted rows that match the query's criteria.

Imagine you are building a flight reservation system. A travel agent's transaction, let's call it T1, needs to generate a report on all fully booked flights. It begins by running a query: `SELECT flight_no FROM flights WHERE seats_available = 0`. The query returns a list of 10 flights. The agent's software begins processing this list. Meanwhile, a second transaction, T2, successfully books the last available seat on a new flight, 'BA215', changing its `seats_available` count from 1 to 0. T2 then commits. A few moments later, as part of its reporting logic, T1 runs the exact same query again: `SELECT flight_no FROM flights WHERE seats_available = 0`. This time, the query returns 11 flights. The new flight, 'BA215', has appeared as if by magic.

This new, unexpected row is called a **phantom**. From T1's perspective, the state of the database is inconsistent. It asked the same question twice within its own isolated session and got two different answers. If the transaction's logic depended on the first result set being complete and final, its subsequent actions could be incorrect. For a database to provide the highest level of isolation—serializability—it must guarantee that a transaction operates on a stable, unchanging snapshot of the data. Phantoms violate this guarantee. They are ghosts in the machine, born from the space between the records.

See [`LockResourceType` (line 4027)](#ch22-lockresourcetype-4027-4027).

#### `LockResource` in `73-buzzdb.cpp:4029-4078` <a id="ch22-lockresource-4029-4078"></a>

The LockResource struct, updated to handle predicate locks by including a column_id and value. This makes a logical predicate into a concrete, lockable resource.

```cpp {4047-4055,4073-4076}
4029	struct LockResource {
4030	    LockResourceType type;
4031	    TableId table_id;
4032	    PageID page_id;
4033	    size_t slot_id;
4034	    size_t column_id;
4035	    std::string value;
    ...
4047	    static LockResource predicate(TableId table_id,
4048	                                  size_t column_id,
4049	                                  const std::string& value) {
4050	        return {
4051	            LockResourceType::PREDICATE,
4052	            table_id,
4053	            INVALID_PAGE_ID,
4054	            0,
4055	            column_id,
4056	            value
4057	        };
4058	    }
4059	
4060	    bool operator<(const LockResource& other) const {
4061	        if (type != other.type) {
4062	            return static_cast<int>(type) < static_cast<int>(other.type);
4063	        }
4064	        if (table_id != other.table_id) {
4065	            return table_id < other.table_id;
4066	        }
4067	        if (page_id != other.page_id) {
4068	            return page_id < other.page_id;
4069	        }
4070	        if (slot_id != other.slot_id) {
4071	            return slot_id < other.slot_id;
4072	        }
4073	        if (column_id != other.column_id) {
4074	            return column_id < other.column_id;
4075	        }
4076	        return value < other.value;
4077	    }
4078	};
```

#### `ConcurrencyControlHooks` in `73-buzzdb.cpp:2874-2894` <a id="ch22-concurrencycontrolhooks-2874-2894"></a>

The abstract interface for concurrency control actions. The addition of beforePredicateRead and beforeTupleInsert hooks enables the query execution layer to request locks on logical predicates.

```cpp {2887,2890-2892}
2874	class ConcurrencyControlHooks {
2875	public:
2876	    virtual ~ConcurrencyControlHooks() = default;
2877	    virtual void beforeTableRead(const TxnPtr& txn,
2878	                                 const TableMetadata& metadata) = 0;
2879	    virtual void beforeTupleRead(const TxnPtr& txn,
2880	                                 const TableMetadata& metadata,
2881	                                 PageID page_id,
2882	                                 size_t slot_id) = 0;
2883	    virtual void beforeTupleWrite(const TxnPtr& txn,
2884	                                  const TableMetadata& metadata,
2885	                                  PageID page_id,
2886	                                  size_t slot_id) = 0;
2887	    virtual void beforeTupleInsert(const TxnPtr& txn,
2888	                                   const TableMetadata& metadata,
2889	                                   const Tuple& tuple) = 0;
2890	    virtual void beforePredicateRead(const TxnPtr& txn,
2891	                                     const TableMetadata& metadata,
2892	                                     size_t column_id,
2893	                                     const std::string& value) = 0;
2894	};
```

#### `TransactionManager::beforeTupleInsert, TransactionManager::beforePredicateRead` in `73-buzzdb.cpp:4365-4390` <a id="ch22-transactionmanager-beforetuplein-4365-4390"></a>

The implementation of the new hooks in TransactionManager. beforePredicateRead acquires an S-lock on a predicate, while beforeTupleInsert acquires X-locks on predicates corresponding to the new tuple's values, setting up the conflict that prevents phantoms.

```cpp {4374,4389}
4365	    void beforeTupleInsert(const TxnPtr& txn,
4366	                           const TableMetadata& metadata,
4367	                           const Tuple& tuple) override {
4368	        if (!txn) {
4369	            return;
4370	        }
4371	        for (size_t column_id = 0; column_id < tuple.fields.size(); column_id++) {
4372	            acquirePredicateLock(
4373	                txn,
4374	                LockMode::X,
4375	                metadata,
4376	                column_id,
4377	                fieldToString(*tuple.fields[column_id])
4378	            );
4379	        }
4380	    }
4381	
4382	    void beforePredicateRead(const TxnPtr& txn,
4383	                             const TableMetadata& metadata,
4384	                             size_t column_id,
4385	                             const std::string& value) override {
4386	        if (!txn) {
4387	            return;
4388	        }
4389	        acquirePredicateLock(txn, LockMode::S, metadata, column_id, value);
4390	    }
```

#### `SelectOperator::open, SelectOperator::next` in `73-buzzdb.cpp:3227-3264` <a id="ch22-selectoperator-open-selectoperat-3227-3264"></a>

The SelectOperator is modified to use the new hooks. In open(), it requests a predicate lock. In next(), it re-acquires a tuple lock and re-checks the predicate after the lock is granted to ensure consistency.

```cpp {3229-3231,3248,3255}
3227	    void open() override {
3228	        if (cc_hooks && txn && predicate_lock && predicate_lock->metadata) {
3229	            cc_hooks->beforePredicateRead(
3230	                txn,
3231	                *predicate_lock->metadata,
3232	                predicate_lock->column_id,
3233	                predicate_lock->value
3234	            );
3235	        }
3236	        input->open();
3237	        has_next = false;
3238	        currentOutput.clear();
3239	    }
3240	
3241	    bool next() override {
3242	        while (input->next()) {
3243	            const auto& output = input->getOutput();
3244	            if (predicate->check(output)) {
3245	                if (cc_hooks && txn && location_provider) {
3246	                    auto tuple_id = location_provider->currentTupleId();
3247	                    if (tuple_id) {
3248	                        cc_hooks->beforeTupleRead(
3249	                            txn,
3250	                            location_provider->currentTableMetadata(),
3251	                            tuple_id->page_id,
3252	                            tuple_id->slot_id
3253	                        );
3254	                        auto locked_tuple = location_provider->reloadCurrentTuple();
3255	                        if (!locked_tuple || !predicate->check(locked_tuple->fields)) {
3256	                            continue;
3257	                        }
3258	                        currentOutput.clear();
3259	                        for (const auto& field : locked_tuple->fields) {
3260	                            currentOutput.push_back(field->clone());
3261	                        }
3262	                        has_next = true;
3263	                        return true;
3264	                    }
```

#### `main` in `73-buzzdb.cpp:4925-4962` <a id="ch22-main-4925-4962"></a>

The main driver for v073, which demonstrates phantom prevention. T1 scans for available seats, acquiring a predicate lock. T2 attempts to insert a new available seat and is blocked by T1's lock, preventing a phantom read.

```cpp {4930,4938,4957-4958}
4925	    BuzzDB db;
4926	    DatabaseImporter::importFile(db, "booking.txt");
4927	
4928	    auto txn1 = db.beginTransaction();
4929	    std::cout << "\nT1 first scan: available seats.\n";
4930	    db.execute(txn1, "SELECT {*} FROM seats WHERE status = available");
4931	
4932	    std::cout << "\nT2 tries to insert a new available seat 3A.\n";
4933	    std::atomic<bool> txn2Finished{false};
4934	    std::exception_ptr txn2Error;
4935	    std::thread txn2Thread([&]() {
4936	        try {
4937	            auto txn2 = db.beginTransaction();
4938	            db.execute(txn2, "INSERT INTO seats VALUES (9, 1, 3A, available, unassigned)");
4939	            db.commit(txn2);
4940	        } catch (...) {
    ...
4947	    if (txn2Finished) {
4948	        txn2Thread.join();
4949	        if (txn2Error) {
4950	            std::rethrow_exception(txn2Error);
4951	        }
4952	        throw std::runtime_error("Expected T2 insert to wait for T1's predicate lock.");
4953	    }
4954	
4955	    std::cout << "\nT2 is waiting on X(predicate seats.status=available).\n";
4956	    std::cout << "\nT1 repeats the scan while T2 is blocked; 3A should not appear.\n";
4957	    db.execute(txn1, "SELECT {*} FROM seats WHERE status = available");
4958	    db.commit(txn1);
4959	
4960	    txn2Thread.join();
4961	    if (txn2Error) {
4962	        std::rethrow_exception(txn2Error);
```

The challenge of preventing phantoms forces us to reconsider the very nature of what we lock. If locking individual records isn't enough, what else can the database protect? The answer lies not in the data itself, but in the questions we ask about it. To prevent phantoms, we must find a way to lock the query's logic—its predicate—thereby ensuring that the set of rows matching that logic cannot change for the duration of a transaction.

### The Case of the Disappearing (and Reappearing) Rows

Let's formalize the phantom read anomaly with a simple, concrete example. Consider a `flights` table used by an airline to track the status of its daily operations.

| flight_id | flight_no | status  |
| :-------- | :-------- | :------ |
| 101       | UA456     | on-time |
| 102       | DL789     | delayed |
| 103       | AA123     | on-time |

A transaction, T1, is tasked with performing an audit that requires a consistent count of all on-time flights. Another transaction, T2, is processing real-time updates from air traffic control. Here is a possible interleaving of their operations:

| Time | Transaction T1                                               | Transaction T2                                                                                             | Comment                                                                                             |
| :--- | :----------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------- |
| 1    | `BEGIN TRANSACTION;`                                         |                                                                                                            | T1 starts its audit.                                                                                |
| 2    | `SELECT COUNT(*) FROM flights WHERE status = 'on-time';`      |                                                                                                            | The database scans the table, finds two matching rows (101, 103), and returns `2`.                  |
| 3    |                                                              | `BEGIN TRANSACTION;`                                                                                       | T2 starts to process an update.                                                                     |
| 4    |                                                              | `INSERT INTO flights (104, 'WN555', 'on-time');` | A new flight is added to the schedule and is currently on time.                                     |
| 5    |                                                              | `COMMIT;`                                                                                                  | T2's work is made permanent and visible to other transactions.                                      |
| 6    | *(...T1 performs other audit steps...)*                      |                                                                                                            |                                                                                                     |
| 7    | `SELECT COUNT(*) FROM flights WHERE status = 'on-time';`      |                                                                                                            | T1 repeats its query for verification. The database now finds three matching rows (101, 103, 104). |
| 8    | `COMMIT;`                                                    |                                                                                                            | T1 finishes, but its view of the world was inconsistent.                                            |

In this scenario, the row for flight `WN555` is the phantom. It materialized between T1's two identical queries, causing the count to change from 2 to 3. This violates the principle of isolation. If T1 and T2 had run serially (one after the other, in either order), T1 would have seen a count of either 2 or 3 for its entire duration, but never both. The interleaved execution created an outcome that is not equivalent to any serial execution, thus breaking serializability.

The problem can also manifest in reverse. If T2 had *deleted* an on-time flight instead of inserting one, T1's second query would have returned a count of 1. A row would have vanished. This is also considered a phantom phenomenon. The core issue is the same: the set of rows satisfying a query's `WHERE` clause has been modified by a concurrent transaction.

This anomaly is particularly dangerous for transactions that perform aggregations (like `COUNT`, `SUM`, `AVG`) or for those whose logic relies on a "read-then-write" pattern. For example, T1 might have read the list of on-time flights, decided there were few enough to schedule a maintenance check on all of them, and then proceeded to issue update statements. The appearance of a new phantom flight would mean that T1's decision was based on incomplete information, and the new flight would be missed by the maintenance scheduling logic. To build truly robust systems, we need a mechanism to prevent these phantoms from ever appearing.

### Why You Can't Lock What Isn't There

At first glance, it might seem that a rigorous application of record-level locking should solve the phantom problem. If a transaction places a shared (S) lock on every record it reads, shouldn't that prevent other transactions from interfering? Let's revisit our airline example to see why this intuition is incomplete.

When T1 executes its first query, `SELECT COUNT(*) FROM flights WHERE status = 'on-time'`, a strict two-phase locking system would indeed acquire S-locks on the two matching records:

-   Lock `S` on `flight_id = 101`
-   Lock `S` on `flight_id = 103`

These locks work perfectly to prevent other transactions from modifying or deleting *these specific rows*. If T2 tried to update flight `AA123` to be `delayed`, it would need an exclusive (X) lock on that record. Since an X-lock is incompatible with T1's S-lock, T2 would be forced to wait until T1 commits. So far, so good.

The problem arises when T2 performs its `INSERT` operation. The new row, `(104, 'WN555', 'on-time')`, does not exist in the database when T1 acquires its locks. There is no record with `flight_id = 104` for T1 to lock. T2's `INSERT` creates this record from scratch. Since the new record has no pre-existing locks, T2 is free to acquire an X-lock on it, insert it into the table, and commit its transaction. The locks held by T1 on other records are completely irrelevant to this operation.

This reveals the fundamental limitation of record locking for preventing phantoms: **you cannot lock data that does not yet exist.**

The transaction's query is not fundamentally about the specific records with IDs 101 and 103. It is about a logical property, or **predicate**: the property of a flight's `status` being equal to `'on-time'`. T1's intent is to stabilize the *entire set of rows* that satisfy this predicate. Locking the individual members of that set at one point in time is insufficient because it doesn't prevent new members from joining the set.

To truly solve the phantom problem, the database needs a mechanism to lock the predicate itself. It needs a way for T1 to declare to the lock manager: "I am reading all rows where `status = 'on-time'`. Until I am finished, no other transaction is allowed to insert a new row that would match this condition, nor delete or update an existing row in a way that would make it match or stop matching this condition."

This conceptual shift from locking physical data (tuples) to locking logical properties (predicates) is the key to preventing phantoms. The challenge for a database implementer is to turn this abstract idea into a concrete, efficient mechanism within the lock manager.

### Predicate Locking in BuzzDB

If the solution to the phantom problem is to lock the predicate, how does a database system represent a predicate as a resource that a lock manager can understand? An arbitrary SQL `WHERE` clause can be complex, involving ranges, multiple columns, and logical operators. A general-purpose predicate locking system that could handle any possible `WHERE` clause is notoriously difficult to implement efficiently.

BuzzDB takes a pragmatic and effective approach. It implements a simplified form of predicate locking that targets the most common source of phantoms: queries with simple equality conditions, like `WHERE column = value`. To do this, it elevates the idea of a "predicate" to be a first-class, lockable resource, right alongside tables and tuples.

This design choice is immediately visible in the [`LockResourceType` (line 4027)](#ch22-lockresourcetype-4027-4027) enumeration, which defines the kinds of things the lock manager can handle.

The addition of `PREDICATE` signals a significant expansion of the concurrency control system's capabilities. It's a direct acknowledgment that protecting physical data structures alone is not enough; the system must also be able to manage locks on logical conditions. This is a practical application of the multiple-granularity locking principle, where we define a new, non-physical "granule" of data to protect.

With the *type* of resource defined, we next need a way to represent a specific instance of that resource. The [`LockResource` (lines 4029-4035)](#ch22-lockresource-4029-4078) struct is updated to carry the necessary information to uniquely identify a predicate.

When `type` is `LockResourceType::PREDICATE`, the `column_id` and `value` fields become significant. Together with `table_id`, they form a unique identifier for a simple equality predicate.
*   `table_id`: Specifies which table the predicate applies to (e.g., the `seats` table).
*   `column_id`: Identifies the column in the `WHERE` clause (e.g., the `status` column).
*   `value`: Stores the literal value being checked (e.g., the string `"available"`).

A `LockResource` object representing the predicate `WHERE status = 'available'` on the `seats` table would be constructed with these three pieces of information. BuzzDB provides a convenient static method to make this explicit (see [`LockResource`, lines 4047-4056](#ch22-lockresource-4029-4078)).

This `LockResource` object is the concrete token that the system passes to the lock manager. When a transaction needs to protect a query from phantoms, it requests a lock on this object. When another transaction tries to insert a row whose values would satisfy that predicate, it too must interact with a lock on the very same object, creating the potential for conflict and allowing the database to enforce isolation. By reifying the abstract predicate into a concrete `LockResource` struct, BuzzDB gives its lock manager the hook it needs to prevent phantoms.

### Preventing a Phantom: A Code Walkthrough

With the conceptual and structural pieces in place, we can now trace exactly how BuzzDB uses predicate locks to prevent a phantom read. The `main` function in `73-buzzdb.cpp` provides a carefully orchestrated demonstration of this mechanism in action. The scenario involves two transactions: T1, which scans for available seats, and T2, which tries to insert a new available seat.

The test begins by setting up the database and starting the first transaction, T1 (see [`main`, lines 4928-4930](#ch22-main-4925-4962)).

When BuzzDB's query executor processes this `SELECT` statement, it constructs a query plan. This plan will include a `SelectOperator` responsible for filtering rows based on the `WHERE` clause. The key concurrency control logic is triggered when this operator is initialized, in its [`open()` (lines 3227-3233)](#ch22-selectoperator-open-selectoperat-3227-3264) method.

Before the operator begins scanning any tuples, it calls `beforePredicateRead`. This is a "hook" into the concurrency control system, which in BuzzDB is managed by the `TransactionManager`. This call effectively announces T1's intention: "I am about to read all rows that satisfy the predicate `status = 'available'`."

The `TransactionManager` implements this hook by requesting the appropriate lock (see [`beforePredicateRead`, lines 4382-4389](#ch22-transactionmanager-beforetuplein-4365-4390)).

T1 requests a **Shared (S) lock** on the predicate resource. An S-lock signals a read-only intention; it is compatible with other S-locks, allowing multiple transactions to read the same set of data concurrently. At this point, the lock manager's state for this specific resource looks like this:

| Resource                               | Lock Mode | Transaction(s) Holding | Transaction(s) Waiting |
| :------------------------------------- | :-------- | :--------------------- | :--------------------- |
| `(PREDICATE, seats, status, available)` | S         | T1                     | (empty)                |

T1 now holds a lock on the *idea* of available seats. It proceeds with its scan, and the query completes, returning the initial set of available seats.

Next, the [`main` (lines 4937-4939)](#ch22-main-4925-4962) function launches a second transaction, T2, in a separate thread. T2's goal is to insert a new seat that is also available.

The `INSERT` operation must also coordinate with the concurrency control system to ensure it doesn't violate the isolation of other transactions. This happens via the `beforeTupleInsert` hook. The logic here is the crucial counterpart to the read lock: before inserting a new tuple, the transaction must acquire an **Exclusive (X) lock** on the predicates corresponding to *every value* in the new tuple ([lines 4365-4377](#ch22-transactionmanager-beforetuplein-4365-4390)).

This means T2 will attempt to acquire X-locks on several predicate resources, including `(PREDICATE, seats, seat_no, 3A)`, `(PREDICATE, seats, flight_id, 1)`, and, most importantly, `(PREDICATE, seats, status, available)`.

When T2 requests an X-lock on the `(PREDICATE, seats, status, available)` resource, the lock manager checks for conflicts. It sees that T1 already holds an S-lock on this exact resource. According to the lock compatibility matrix, a request for an X-lock is incompatible with an existing S-lock.

The conflict is detected. T2 cannot proceed. The lock manager places T2 in a waiting queue for the resource. The state now becomes:

| Resource                               | Lock Mode | Transaction(s) Holding | Transaction(s) Waiting |
| :------------------------------------- | :-------- | :--------------------- | :--------------------- |
| `(PREDICATE, seats, status, available)` | S         | T1                     | T2 (wants X)           |

While T2 waits, T1 repeats the query ([lines 4956-4958](#ch22-main-4925-4962)). Seat `3A` is still absent. Once T1 commits and releases the shared lock, T2 can insert `3A` and commit. The two queries and the insert have the same outcome as running T1 first and T2 second.

We couldn't have put a row lock on `3A` when T1 first read the table. There was no such row. The lock that did the work was on the condition `status = available`.

The price of giving T1 the same list twice was a delay for T2. Whether that price is worth paying depends on what T1 intends to do with the list.

> #### Check Your Understanding
>
> 1.  **Locking Granularity:** What would happen if `beforeTupleInsert` only acquired an X-lock on the predicate for the new tuple's primary key, instead of for all its column values? Would this still prevent the phantom read demonstrated in the `main` function? Why or why not?
> 2.  **Range Predicates:** BuzzDB's predicate locks are designed for simple equality checks (`column = value`). Consider a query with a range predicate, such as `SELECT * FROM employees WHERE salary > 80000`. How might a database system prevent a phantom where a new employee with a salary of 90000 is inserted? (Hint: This often involves locking gaps in an index, a technique known as key-range locking.)
> 3.  **Symmetry of Operations:** The `INSERT` operation requests an X-lock on the predicates of the new row. To fully prevent phantoms, a `DELETE` operation must also participate. What kind of lock (`S` or `X`) should a `DELETE` statement request on the predicates of the row it is about to remove? What about an `UPDATE` that changes a value from one that matches a predicate to one that doesn't?

## Key Terms

### Waiting for one another

**Waits-for graph.** A directed graph with an edge from a waiting transaction to each transaction blocking it. A [cycle search](#ch22-directedgraph-2908-2964) looks for a chain of waits that returns to its starting point.

**Deadlock.** A set of transactions unable to proceed because each needs another in the set to release a resource. A long wait for a slow transaction needn't be a deadlock.

**Victim.** The transaction selected for rollback to break a cycle. The chapter's [acquisition path](#ch22-transactionmanager-acquirelock-3181-3216) aborts the requester when the manager reports a deadlock.

### Protecting more than a row

**Intention lock.** A notice on an ancestor that a transaction holds or plans to take locks lower in the hierarchy. Intention exclusive (IX) permits independent writers to work on different descendants.

**Predicate lock.** Protection for a set of rows described by a condition. The [BuzzDB hooks](#ch22-transactionmanager-beforetuplein-4365-4390) use specific column values to make matching reads and inserts conflict.

**Phantom.** A newly matching or disappearing row when a transaction repeats a predicate query. Locking only the rows returned by an empty search leaves nothing protected.

## Exercises

### Waiting behind two readers

T1 and T2 hold S on A. T3 holds X on B. T3 requests X on A, then T2 requests X on B. Keep all granted locks until commit or abort. Draw an edge to every incompatible holder.

1. Draw the graph after each request. Which edge could a detector miss if it recorded only the first holder of A, T1?
2. Abort the requester that closes the cycle and release its locks. Does T3 have everything it needs now? Name the remaining blocker, if any.

### An expensive inventory

Use standard multiple-granularity locking. T1 holds IX on the seats table and X on row 4. T2 wants to update row 9. T3 then requests S on the whole table for an inventory.

1. Give T2's required modes and decide which requests are compatible. Identify the grants preventing the inventory.
2. If T3 instead reads only row 6, what pair of locks does it need? Explain why this can succeed even while both writers work.

### An empty list of holds

No hold has customer Lee. T1 checks for that customer twice. Between the checks T2 tries to insert a hold for Lee. T1 keeps all its read locks until commit.

1. Compare locking only returned rows with taking a shared lock on the equality predicate. Which request conflicts under [the insert hook](#ch22-transactionmanager-beforetuplein-4365-4390)?
2. Would protecting only the exact value Lee also protect a search for all names beginning with L? Supply an insert that tests the distinction.

## Recommended Papers

### Locking an empty answer

[The Notions of Consistency and Predicate Locks in a Database System](https://doi.org/10.1145/360363.360369)

K. P. Eswaran, Jim Gray, Raymond A. Lorie, and Irving L. Traiger. *Communications of the ACM*, 1976.

How would the authors describe the conflict between a lookup that finds no holds and the very first insertion for Lee?

### A key that is not there yet

[ARIES/KVL: A Key-Value Locking Method for Concurrency Control of Multiaction Transactions Operating on B-Tree Indexes](https://www.vldb.org/conf/1990/P392.PDF)

C. Mohan. *VLDB*, 1990.

Look for the method used to protect a gap in key order. How would a different physical split of the same leaves affect the logical conflict?
