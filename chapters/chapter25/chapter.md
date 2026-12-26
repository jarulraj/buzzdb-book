# Chapter 25: MVCC and Snapshot Isolation

An inventory report begun at noon may take an hour to read all the records. We should like to go on selling the goods in the meantime without including any of the afternoon's sales in the report.

The choice of a version for a reader is one problem. Deciding whether to let the reader commit changes of its own is another. We shall see how two transactions that write different records can jointly violate a condition that either alone would preserve, and what BuzzDB must remember about their reads to detect the trouble.

> #### What changed in BuzzDB?
>
> In [v080](../chapter24/chapter.md#ch24-versionmanager-readableversiontu-4372-4391) a timestamp selects a version of a tuple. The [v081 experiment](#ssi-predicate-read) also records the condition used in a search. A new tuple may satisfy that condition even when the original search returned no tuples at all.

## A reader and a concurrent writer

At noon the warehouse has five phones in stock. At 12:01 a customer buys one. At 12:03 the inventory report for noon finally gets around to the phones.

The right number for the report is five. The next customer should see four. With a single counter, we could protect the noon count by locking the inventory at noon, but the customer would have to wait. With two versions of the counter we can let the sale go through.

Suppose the report includes a thousand products. A noon count for the first product and a 12:03 count for the last will not do. The rule that selects the versions must apply to the report as a whole. We call the resulting view a **snapshot**.

#### `TwoPhaseLockingPolicy` in `82-buzzdb.cpp:4167-4202` <a id="ch25-twophaselockingpolicy-4167-4202"></a>

The Two-Phase Locking policy from the final version of the code. This is used as a contrast point to motivate the need for MVCC by highlighting the performance issues of blocking reads and writes.

```cpp {4174,4180,4196,4200}
4167	    void begin(int) override {}
4168	
4169	    ConcurrencyControlResult beforeAccess(
4170	            const ConcurrencyControlRequest& request) override {
4171	        ConcurrencyControlResult policy_result;
4172	
4173	        for (const auto& lock : request.locks) {
4174	            auto lock_result = lock_manager.acquire(
4175	                request.txn_id,
4176	                lock.resource,
4177	                lock.mode
4178	            );
4179	            policy_result.waited = policy_result.waited || lock_result.waited;
4180	            if (lock_result.deadlock) {
4181	                policy_result.granted = false;
4182	                policy_result.deadlock = true;
4183	                policy_result.cycle = std::move(lock_result.cycle);
4184	                return policy_result;
4185	            }
4186	        }
4187	
4188	        return policy_result;
4189	    }
4190	
4191	    ConcurrencyControlResult beforeCommit(int) override {
4192	        return {};
4193	    }
4194	
4195	    void afterCommit(int txn_id) override {
4196	        lock_manager.releaseAll(txn_id);
4197	    }
4198	
4199	    void abort(int txn_id) override {
4200	        lock_manager.releaseAll(txn_id);
4201	    }
4202	};
```

### Costs of read locks

To understand how this waiting manifests in code, we can look at how a traditional locking policy is implemented. In BuzzDB, the `TwoPhaseLockingPolicy` class orchestrates the acquisition and release of locks on behalf of a transaction. Its most critical method is [`beforeAccess` (lines 4169-4184)](#ch25-twophaselockingpolicy-4167-4202), which is called just before a transaction attempts to read or write data.

When a transaction needs to access data, it sends a request containing a list of resources and the lock modes it requires (e.g., shared for reading, exclusive for writing). The `beforeAccess` method iterates through this list and calls `lock_manager.acquire()` for each one. This call is the heart of the pessimistic contract. If another transaction holds a conflicting lock on the requested resource, the `acquire` method will not return immediately. Instead, it will pause the execution of the current transaction's thread, placing it into a wait queue for that resource. The thread will sleep until the conflicting lock is released.

The `lock_result.waited` flag in the returned structure explicitly signals whether the transaction was forced to wait. For the database administrator, a system where this flag is frequently true is a system suffering from high lock contention. Transactions are spending more time waiting in line than doing productive work. This waiting is not a bug; it is the design of pessimistic locking. Correctness is achieved by serializing access, and the mechanism for that serialization is blocking.

This design also introduces the specter of deadlock. If Transaction A is waiting for a resource held by Transaction B, and Transaction B is waiting for a resource held by Transaction A, neither can ever make progress. The `lock_manager` must therefore run a deadlock detection algorithm, and if it finds a cycle, it must choose a victim transaction to abort. This is another hidden cost of pessimism: work done by the aborted transaction is wasted, and the application must be prepared to retry it.

### A long inventory report

The performance penalty of locking is most acute when transactions of different durations are mixed. Consider a common scenario in our online marketplace: the end-of-day analytics query. An analyst wants to run a report that calculates the total revenue from all sales in the "electronics" category over the past 24 hours. This is a read-only query, but it's a monster. It needs to scan millions of rows in the `orders` and `line_items` tables.

Trace the impact of this single, long-running query under `TwoPhaseLockingPolicy`.

1. **Transaction T1 (The Report)** begins. As it scans the tables, it acquires shared (S) locks on every record or page it reads. An S lock signals an intent to read and is compatible with other S locks, but it is *not* compatible with an exclusive (X) lock.
2. **Transaction T2 (The Purchase)** begins a few seconds later. A customer buys a smartphone. To process this order, T2 needs to update the inventory count for that product. This requires an exclusive (X) lock on the product's record.
3. **Conflict and Block.** The product record T2 wants to update has already been read by T1, which holds an S lock on it. Since S and X locks are incompatible, the `lock_manager.acquire()` call for T2 blocks. The purchase transaction is now frozen, waiting for the report to finish.
4. **The Convoy.** As T1 continues its slow march through the database, more purchase transactions (T3, T4, T5...) are initiated. Each one that touches a record already locked by T1 also blocks. A "convoy" of short, important writer transactions piles up behind the single long-running reader.

This scenario, often called the "long-running reader problem," can have a catastrophic impact on system throughput. The application feels sluggish or completely frozen to users trying to make purchases, all because a single background reporting query is active.

Suppose a report holds shared locks on P1, P2 and P3 until completion. Three purchases request exclusive locks, one on each page.

```scheme tree
-: Report holds S on P1, P2, P3
0: Purchase 1 waits for P1 | 0: Purchase 2 waits for P2 | 0: Purchase 3 waits for P3
```

The purchases need not conflict with one another. It is the report that delays all three. A reader permitted to use an earlier committed version need not delay the installation of a later one for this reason.

### Retaining an earlier value

The performance problems of locking force us to ask a question: must a reader and a writer conflict? When an analytics query reads a product's inventory count, does it really need to prevent a customer from buying it at the same time? The report cares about the state of the database *when the query began*. The purchase transaction is changing the state of the database *now*. Perhaps both can be allowed to proceed in their own consistent views of the world.

This is the revolutionary idea behind **Multi-Version Concurrency Control (MVCC)**. Instead of having a single, canonical version of each data item that is protected by a lock, an MVCC system maintains multiple versions of each item. When a writer transaction updates a record, it doesn't overwrite the existing data. Instead, it creates a *new version* of that record and marks the old one as obsolete.

Consider our scenario with this new model:

1. **Transaction T1 (The Report)** begins at time `t100`. The system effectively gives it a "snapshot" of the entire database as it existed at `t100`.
2. **Transaction T2 (The Purchase)** begins at time `t105`. It needs to decrement the inventory for product P1. Instead of trying to acquire a lock, it finds the current version of P1, creates a *new version* with the updated inventory, and links it into the database. The old version of P1, which was current at `t100`, is preserved.
3. **No Blocking.** T2 can commit immediately. T3, T4, and T5 can do the same for the products they need to update. They all create new versions of data, leaving the old versions untouched.
4. **Consistent Reading.** Meanwhile, T1 continues its scan. When it eventually reaches product P1, the system knows that T1 is operating on the `t100` snapshot. It follows the version chain for P1 and provides T1 with the *old version*—the one that was current when the report began. T1 remains completely oblivious to the changes made by T2, T3, and T4, and it completes its scan using a perfectly consistent, albeit slightly stale, view of the data.

The outcome is transformative. The long-running reader never blocks the short writers. The short writers never block the long-running reader. The lock contention convoy vanishes. This is the central promise of MVCC and the reason for its adoption in many modern high-performance databases: **readers don't block writers, and writers don't block readers.**

Of course, this powerful capability is not free. It introduces a new set of engineering challenges. How does the system manage the storage for all these versions? How does it know which version a given transaction should see? When can old, obsolete versions be safely removed—a process known as garbage collection? And what happens when two *writer* transactions try to update the same record concurrently?

Two decisions remain. Which copy should a reader use? When can we dispose of the other copies?

---

#### Check Your Understanding

1. **Scenario Analysis:** Describe a different workload scenario (other than analytics vs. purchases) where a strict two-phase locking policy would likely lead to poor performance. Identify which transactions would be the "long" ones and which would be the "short" ones.
2. **Code Interpretation:** In the `TwoPhaseLockingPolicy`, the `lock_manager.releaseAll(txn_id)` method is called in both `afterCommit` and `abort`. Why is it essential to release locks in both cases? What might happen if locks were only released after a successful commit?
3. **MVCC vs. 2PL:** In the long-running reader problem, what is the final state of the inventory for product P1 after T1 and T2 complete under 2PL? What is the final state under the described MVCC model? What does the report T1 show for P1's inventory in each case?

## Snapshot isolation

For a read of an item we have not ourselves changed, choose the last version committed by the time of our snapshot. For an item we have changed, read our own value. The second provision is needed even in a database used by one person.

This rule specifies reads. **Snapshot isolation** adds a restriction on writes. Two concurrent transactions that write the same item cannot both commit. The distinction between the two rules becomes important when the transactions read the same items but write different ones.

#### `SerializableSnapshotIsolationPolicy::begin` in `81-buzzdb.cpp:4807-4813` <a id="ch25-serializablesnapshotisolationpol-4807-4813"></a>

Shows how a transaction begins under SSI. It is assigned a `snapshot_ts` from the current logical clock, which defines its consistent view of the database.

```cpp {4809-4810}
4807	    void begin(int txn_id) override {
4808	        TxnState state;
4809	        state.snapshot_ts = logical_clock;
4810	        txns.emplace(txn_id, std::move(state));
4811	        std::cout << "SSI assigns snapshot_ts=" << logical_clock
4812	                  << " to txn " << txn_id << "." << std::endl;
4813	    }
```

#### `VersionManager::visibleTupleForKey` in `81-buzzdb.cpp:4260-4283` <a id="ch25-versionmanager-visibletupleforke-4260-4283"></a>

Implements the fundamental read rule of Snapshot Isolation. It traverses a version chain to find the most recent committed version of a tuple that is visible to a transaction's snapshot timestamp.

```cpp {4271-4273,4280}
4260	    std::optional<VersionedTupleRead> visibleTupleForKey(
4261	            const TupleKey& key,
4262	            int snapshot_ts) const {
4263	        auto head = version_heads.find(key);
4264	        if (head == version_heads.end()) {
4265	            return std::nullopt;
4266	        }
4267	
4268	        TupleId tuple_id = head->second;
4269	        while (tuple_id.valid()) {
4270	            auto version = tuple_store.readVersion(tuple_id);
4271	            if (version.header.committed &&
4272	                version.header.wts <= snapshot_ts) {
4273	                return VersionedTupleRead{
4274	                    key,
4275	                    tuple_id,
4276	                    version.header,
4277	                    std::move(version.tuple)
4278	                };
4279	            }
4280	            tuple_id = version.header.previous_version;
4281	        }
4282	        return std::nullopt;
4283	    }
```

#### `VersionManager::installCommittedVersion` in `81-buzzdb.cpp:4474-4497` <a id="ch25-versionmanager-installcommittedv-4474-4497"></a>

Shows how a new tuple version is created and linked into the version chain when a transaction commits. This makes the transaction's writes visible to subsequent transactions.

```cpp {4479-4480,4485,4488-4489}
4474	    void installCommittedVersion(int txn_id,
4475	                                 int commit_ts,
4476	                                 const TupleKey& key,
4477	                                 const Tuple& tuple) {
4478	        VersionedTupleHeader header;
4479	        header.wts = commit_ts;
4480	        header.rts = commit_ts;
4481	        header.creator_txn = txn_id;
4482	        header.committed = true;
4483	        auto head = version_heads.find(key);
4484	        if (head != version_heads.end()) {
4485	            header.previous_version = head->second;
4486	        }
4487	
4488	        auto tuple_id = tuple_store.insertVersion(header, tuple);
4489	        version_heads[key] = tuple_id;
4490	        const auto& table = tableDefinition(key.table_id);
4491	        std::cout << "  install " << keyLabel(key)
4492	                  << " as " << tuple_id.label()
4493	                  << " [_wts=" << header.wts
4494	                  << ", _prev=" << header.previous_version.label()
4495	                  << "] " << tupleLabel(table.schema, tuple)
4496	                  << "." << std::endl;
4497	    }
```

This "snapshot" model changes the game. Instead of a single, canonical version of each data item, the database now maintains a history—a chain of past versions. The challenge shifts from managing locks to efficiently navigating this history to find the correct version for each transaction. Explore how BuzzDB implements this idea, from the moment a transaction is born to the point where its own changes join the historical record.

### The transaction snapshot

BuzzDB uses a counter to establish a **snapshot timestamp**. Its units need not be seconds. All that the reader requires is a comparison of positions in the order of commits. A transaction that was in progress when we took the snapshot cannot contribute a visible change merely by committing before we reach the record.

In BuzzDB, this moment is captured in the `SerializableSnapshotIsolationPolicy::begin` method. When a new transaction starts, the policy manager is invoked to establish its view of the world ([lines 4807-4812](#ch25-serializablesnapshotisolationpol-4807-4813)).

The logic is direct and powerful. The line `state.snapshot_ts = logical_clock;` is the heart of the operation. It reads the current value of the database's central `logical_clock` and assigns it to the new transaction's state. This one-time assignment acts as a permanent filter for all subsequent reads the transaction will perform. If the `logical_clock` is at `100` when transaction `T1` begins, its `snapshot_ts` is set to `100`. Even if hundreds of other transactions commit and advance the `logical_clock` to `500`, `T1` will continue to see the database as it existed at time `100`.

This timestamp is then stored in a map keyed by the transaction's ID (`txns.emplace(...)`), ensuring the database can look up the snapshot timestamp for any active transaction. This simple mechanism is the foundation of Snapshot Isolation's guarantee: every read is consistent with a single moment in time, preventing the "dirty reads" and "non-repeatable reads" that plague weaker isolation levels. The transaction is now equipped with its "time-travel coordinates," ready to query the database's history.

### Selection from a version chain

Once a transaction has its snapshot timestamp, how does the database use it to find the correct data? The "live" table data that a simple database would store is constantly being updated by the most recently committed transactions. A transaction operating on an older snapshot cannot simply read this live data. Instead, it must look into the past.

Snapshot Isolation systems solve this by maintaining not just the current version of a tuple, but a linked list of its prior versions. This is called a **version chain**. The "live" tuple in the table's main storage is merely the head of this chain. Each time a tuple is updated, a new version is created and becomes the new head; the old head is preserved but now becomes the second item in the chain, pointing to even older versions.

Each version in the chain is tagged with metadata, most importantly the commit timestamp of the transaction that created it. In BuzzDB, this is called the write timestamp, or `wts`. When a transaction with a given `snapshot_ts` wants to read a tuple, the system traverses this version chain, starting from the head, looking for the first version it encounters whose `wts` is less than or equal to its own `snapshot_ts`.

Let the committed prices of P123 be 15.00 at time 110, 17.50 at 152 and 19.99 at 175. A report takes its snapshot at 160 and reads the price after time 175.

```lab snapshot 2
Read at timestamp 160
Newest first | v3 | v2 | v1
Written at | 175 | [152] | 110
Price | 19.99 | 17.50 | 15.00
Search | Too new | +Visible | -
```

The head of the chain has the right product number but the wrong date. The next entry is the first one whose write timestamp does not exceed 160. [`visibleTupleForKey`](#ch25-versionmanager-visibletupleforke-4260-4283) returns 17.50. The price at the time of the read is 19.99. A later read by the same report still returns 17.50 provided its snapshot is unchanged.

Consider its execution:
- `auto head = version_heads.find(key);`: The `VersionManager` maintains a map, `version_heads`, that points to the most recent version (the head of the chain) for every tuple key. This is the starting point of our search.
- `while (tuple_id.valid())`: The code enters a loop, traversing the linked list of versions from newest to oldest.
- `auto version = tuple_store.readVersion(tuple_id);`: It fetches the version's data and metadata from storage.
- `if (version.header.committed && version.header.wts <= snapshot_ts)`: This is the critical visibility check, exactly matching our manual trace. It ensures the version belongs to a committed transaction (`version.header.committed`) and that its commit timestamp (`version.header.wts`) is not after the reader's snapshot time.
- `return VersionedTupleRead{...}`: If the check passes, the search is over. The function packages up the visible tuple and returns it.
- `tuple_id = version.header.previous_version;`: If the check fails, the current version is too new. The code retrieves the pointer to the next older version and continues the loop.

This process guarantees that reads are both fast and non-blocking. A read operation never needs to acquire a lock to inspect a version. It simply walks the chain until it finds a suitable one. Writers, meanwhile, can add new versions to the head of the chain without disturbing any readers who are traversing older segments of it.

> #### Check Your Understanding
>
> A version chain for a bank account balance contains versions with the following write timestamps (WTS), from newest to oldest: `[210, 195, 180, 150, 110]`.
>
> 1.  A transaction `T_Audit` starts with `snapshot_ts = 199`. Which version of the account balance will it see?
> 2.  A second transaction, `T_Archive`, starts with `snapshot_ts = 100`. What will it see when it tries to read this account?
> 3.  If a new update is committed at time `220`, how does that affect what `T_Audit` sees on a subsequent read within the same transaction?

### Private writes and validation

Reading in Snapshot Isolation is an exercise in looking at the past. Writing, in contrast, is about preparing a change for the future. When a transaction modifies a tuple, it cannot simply overwrite the current version in place. Doing so would violate the isolation of other transactions that might need to see the old data for their own snapshots.

Instead, a writing transaction creates a new, tentative version of the tuple. This version is stored in a private workspace or marked as "uncommitted" in the version store. It is invisible to all other transactions in the system. Only the transaction that created it can see it. This allows a transaction to perform many writes, refining its changes in isolation before revealing them to the rest of the world.

The moment of truth comes at commit time. The transaction declares its work complete and asks the database to make its changes permanent and visible. This is where Snapshot Isolation must protect against a classic concurrency anomaly: the **lost update**.

Consider two transactions, `T1` and `T2`, both managing inventory for an online store.
1. `T1` starts (`snapshot_ts=100`) and reads the stock for "Product A": 10 units.
2. `T2` starts (`snapshot_ts=101`) and also reads the stock for "Product A": 10 units.
3. `T1` processes a sale of 3 units. It calculates the new stock (7) and requests to commit.
4. `T2` processes a return of 5 units. It calculates the new stock (15) and requests to commit.

If both were allowed to commit, whose write would survive? If `T1` commits first, the stock becomes 7. If `T2` then commits, it overwrites `T1`'s work and sets the stock to 15. `T1`'s update is lost. The final stock should have been `10 - 3 + 5 = 12`. To prevent this, Snapshot Isolation employs a validation rule at commit time known as **first-committer-wins**.

The rule is simple: a transaction `T_write` is only allowed to commit its changes to a data item `X` if no other transaction has committed a change to `X` since `T_write` took its snapshot. In our example, when `T1` requests to commit, the system checks if the version of "Product A" it originally read (the one from before time `100`) is still the latest committed version. It is, so `T1` is allowed to commit. Its new version, with stock=7, is installed.

Now, when `T2` requests to commit, the system performs the same check. It sees that `T2` based its work on the version of "Product A" from before time `101`. However, the latest committed version is now the one `T1` just created. `T2`'s view of the world is stale; its update was based on an outdated premise. The database aborts `T2` to prevent the lost update. `T2` must then be retried by the application, where it will start with a new snapshot, read the correct stock of 7, and correctly calculate the new stock as 12.

While the validation logic itself is part of the transaction manager, BuzzDB's `VersionManager::installCommittedVersion` shows us what happens immediately after a transaction wins this race and is cleared to commit ([lines 4474-4489](#ch25-versionmanager-installcommittedv-4474-4497)).

This function orchestrates the "publication" of the new version.
- It receives a `commit_ts` from the transaction manager, which is a new, unique timestamp from the `logical_clock` assigned *after* the transaction has passed validation.
- `header.wts = commit_ts;`: The new version is stamped with this commit timestamp, making it part of the database's official history.
- `header.committed = true;`: The version is marked as committed and therefore visible to other transactions (subject to their snapshot rules).
- `header.previous_version = head->second;`: The step of linking the new version into the chain. The new version's `previous_version` pointer is set to the *current* head of the version chain.
- `version_heads[key] = tuple_id;`: The `version_heads` map is updated. The newly created version is now officially the head of the chain for this key.

From this moment on, any new transaction that begins will see this newly committed version as the "live" data. The old head of the chain is not deleted; it becomes a historical record, ready to be served to any transactions still operating on older snapshots. This mechanism allows writes to be incorporated into the database history without disrupting the consistent views of ongoing work, fulfilling the core promise of MVCC.

> #### True or false?
>
> A reader with snapshot 12 can see another transaction's version committed at 15 simply by delaying its first read of the tuple until time 18.
>
> **False.** Visibility is tested against 12, not the clock at the call to read. The reader follows the chain to a version visible at 12.

## Write skew

Two clerks are on duty. Each is allowed to leave provided at least one remains. Each consults a list showing both on duty, and each strikes out only his own name. No name is struck out twice.

With one snapshot for each clerk and a test for conflicting writes, both changes can be accepted. In either serial order the second clerk would have had to stay. This is **write skew**. The condition concerned two records, and the write conflict test concerned one record at a time.

#### `runSSISchedule` in `81-buzzdb.cpp:5681-5714` <a id="ch25-runssischedule-5681-5714"></a>

The main driver function that sets up and executes a classic write-skew scenario. It demonstrates two transactions that read overlapping data but write to disjoint sets, and shows how SSI detects the anomaly and aborts one of them to preserve the database invariant.

```cpp {5683-5685,5692-5694,5705,5707,5712,5714}
5681	    auto s1 = db.beginTransaction("S1");
5682	    auto s2 = db.beginTransaction("S2");
5683	    auto s1_rows = db.execute(
5684	        s1,
5685	        "SELECT {*} FROM seats WHERE status = held AND customer = garcia"
5686	    );
5687	    std::cout << "S1 sees "
5688	              << (s1_rows.row_count == 0
5689	                      ? "no held seat for Garcia"
5690	                      : "a held seat")
5691	              << "." << std::endl;
5692	    auto s2_rows = db.execute(
5693	        s2,
5694	        "SELECT {*} FROM seats WHERE status = held AND customer = garcia"
5695	    );
5696	    std::cout << "S2 sees "
5697	              << (s2_rows.row_count == 0
5698	                      ? "no held seat for Garcia"
5699	                      : "a held seat")
5700	              << "." << std::endl;
5701	
5702	    db.execute(
5703	        s1,
5704	        "UPDATE seats SET status = held, customer = garcia "
5705	        "WHERE seat_no = 1A"
5706	    );
5707	    db.tryCommit(s1);
5708	
5709	    db.execute(
5710	        s2,
5711	        "UPDATE seats SET status = held, customer = garcia "
5712	        "WHERE seat_no = 1B"
5713	    );
5714	    db.tryCommit(s2);
```

### A schedule with disjoint writes

The following is one form of the example. Identical snapshots simplify the argument; the transactions need only agree about the relevant records.

1. Two concurrent transactions, T1 and T2, begin. They both operate on the same snapshot of the database.
2. T1 reads a set of data items, let's call them A and B.
3. T2 also reads the data items A and B from its identical snapshot.
4. Based on a condition it observes in A and B, T1 decides to modify a *different* item, C.
5. Concurrently, based on the same condition it observed in A and B, T2 decides to modify yet another item, D.
6. T1 commits its change to C. Snapshot Isolation's validation checks if any other concurrently committed transaction has also written to C. None have, so the commit succeeds.
7. T2 commits its change to D. Its validation check also passes, as no other concurrent transaction wrote to D.

The result is that both transactions commit successfully. The problem is that the decisions made by T1 and T2 were based on a premise—the state of A and B—that was rendered invalid by the other's actions. Had T1 run to completion before T2 started, T2 would have seen T1's change to C, and its logic might have led it to a different conclusion. The same is true if T2 had run first. The final state, with both C and D modified, is one that violates a fundamental business rule, or *invariant*, that the application was designed to protect.

To make this concrete, consider an example: an on-call scheduling system for two doctors, Alice and Bob. The hospital has an invariant: *at least one doctor must be on call at all times*.

Trace a write skew scenario:

| Time | Transaction T1 (Alice's Request) | Transaction T2 (Bob's Request) | Database State (On-Call Schedule) |
| :--- | :------------------------------- | :----------------------------- | :-------------------------------- |
| 1    | `BEGIN`                          |                                | `Alice: on-call`, `Bob: on-call`  |
| 2    |                                  | `BEGIN`                        | `Alice: on-call`, `Bob: on-call`  |
| 3    | `SELECT status FROM doctors`     |                                | `Alice: on-call`, `Bob: on-call`  |
|      | (Sees Bob is on-call)            |                                |                                   |
| 4    |                                  | `SELECT status FROM doctors`   | `Alice: on-call`, `Bob: on-call`  |
|      |                                  | (Sees Alice is on-call)        |                                   |
| 5    | Logic: "Since another doctor is on-call, I can go off-call." | | `Alice: on-call`, `Bob: on-call`  |
| 6    | `UPDATE doctors SET status = 'off-call' WHERE name = 'Alice'` | | `Alice: on-call`, `Bob: on-call`  |
| 7    |                                  | Logic: "Since another doctor is on-call, I can go off-call." | `Alice: on-call`, `Bob: on-call`  |
| 8    |                                  | `UPDATE doctors SET status = 'off-call' WHERE name = 'Bob'` | `Alice: on-call`, `Bob: on-call`  |
| 9    | `COMMIT`                         |                                | `Alice: off-call`, `Bob: on-call` |
| 10   |                                  | `COMMIT`                       | `Alice: off-call`, `Bob: off-call`|
| **Final** | | | **Invariant Violated!** |

In this trace, both transactions commit. T1 wrote to Alice's record, and T2 wrote to Bob's record. Since their write sets are disjoint, Snapshot Isolation perceives no conflict. Yet, the final state is catastrophic for the hospital. This outcome is not serializable. If T1 ran first, the database would be `Alice: off-call, Bob: on-call`. When T2 then ran, it would see that Alice is off-call and its logic would prevent it from also going off-call. The invariant would be preserved. The write skew anomaly represents a crack in the isolation provided by SI, a crack through which application-level invariants can fall.

### The booking constraint in BuzzDB

The procedure `runSSISchedule` supplies a second example. This time the observation on which both transactions act is that a search has returned no rows.

At most one seat on this flight may be held for Garcia. This condition refers to the set of assignments, not to a field of any one seat.

The database begins with a `seats` table where seats `1A` and `1B` are available and the customer, Garcia, holds no reservations. Two concurrent transactions, `S1` and `S2`, are initiated, both with the goal of booking a seat for Garcia.

The execution begins with both transactions establishing a snapshot of the database (see [`runSSISchedule`, lines 5681-5682](#ch25-runssischedule-5681-5714)).

At this point, both `S1` and `S2` see a world where Garcia has no seats. They each independently verify this premise by running a query to count Garcia's existing held seats (see [`runSSISchedule`, lines 5683-5694](#ch25-runssischedule-5681-5714)).

The output confirms their view of the world: `S1 sees no held seat for Garcia.` and `S2 sees no held seat for Garcia.` Based on this information, both transactions conclude that it is valid to proceed with a booking. `S1` attempts to book seat `1A`, while `S2` attempts to book seat `1B` (see [`runSSISchedule`, lines 5702-5712](#ch25-runssischedule-5681-5714)).

This is the heart of the write skew. Both transactions read the same condition (the set of Garcia's seats is empty) and, based on that, write to different, non-overlapping records (`1A` and `1B`).

If BuzzDB were running under standard Snapshot Isolation, the outcome would be a violation of the application's invariant. Trace how that would unfold.

| Time | Transaction S1 | Transaction S2 | Database State (Committed `seats` table) |
| :--- | :--- | :--- | :--- |
| 1 | `BEGIN` (Snapshot sees 0 Garcia seats) | | `1A: available`, `1B: available` |
| 2 | | `BEGIN` (Snapshot sees 0 Garcia seats) | `1A: available`, `1B: available` |
| 3 | `SELECT ... WHERE customer = garcia` (Result: 0 rows) | | `1A: available`, `1B: available` |
| 4 | | `SELECT ... WHERE customer = garcia` (Result: 0 rows) | `1A: available`, `1B: available` |
| 5 | `UPDATE seats ... WHERE seat_no = 1A` (Writes to private workspace) | | `1A: available`, `1B: available` |
| 6 | `COMMIT` | | `1A: held, garcia`, `1B: available` |
| 7 | | `UPDATE seats ... WHERE seat_no = 1B` (Writes to private workspace) | `1A: held, garcia`, `1B: available` |
| 8 | | `COMMIT` | `1A: held, garcia`, `1B: held, garcia` |
| **Final** | | | **Invariant Violated! Garcia has two seats.** |

Under plain SI, `S1`'s commit would succeed because its write set (`{seat_1A}`) does not overlap with any other concurrently committed transaction's write set. Then, `S2`'s commit would also succeed because its write set (`{seat_1B}`) does not overlap with `S1`'s. The database would be left in a corrupt state, with Garcia holding two seats, directly violating the business rule.

However, BuzzDB implements a stricter protocol called **Serializable Snapshot Isolation (SSI)**. SSI enhances standard SI by tracking more than just write-write conflicts. It also tracks read-write dependencies to detect the "dangerous structures" that lead to anomalies like write skew. See [`beforeCommit` (lines 4910-4923)](#ch25-serializablesnapshotisolationpol-4892-4930).

Both searches find no assignment. S1's write to 1A invalidates the answer S2 obtained. This gives an edge from S2 to S1. S2's proposed write to 1B would give the reverse edge.

```lab skew 4
One customer, two seat assignments
Transaction | S1 | S2
Held at read | 0 | 0
Proposed | 1A | 1B
Outcome | Commit | [Abort]
Assignments | +1A
```

The two writes address different records. A test for common written records alone would accept both. In [the v081 schedule](#ch25-runssischedule-5681-5714), S1 commits first. The cycle test rejects S2 before it installs the second assignment.

> #### Check Your Understanding
>
> 1.  Consider a banking application with an invariant that a customer's combined balance across a checking and a savings account must not be negative. A customer has $50 in checking and $50 in savings. Two concurrent transactions, T1 and T2, both attempt to withdraw $80. T1 reads the total balance ($100), confirms it is sufficient, and prepares to update the checking account. Concurrently, T2 reads the total balance ($100) from its snapshot, also confirms it is sufficient, and prepares to update the savings account. Describe how this scenario represents a write skew and what the final, incorrect balances would be under standard Snapshot Isolation.
>
> 2.  In the BuzzDB booking example, what if the `SELECT` query in both transactions was `SELECT {*} FROM seats WHERE seat_no = '1A' AND status = 'available'`? Transaction S1 finds the seat and updates it. Transaction S2 runs the same query but finds the seat is no longer available in its snapshot (assuming S1 committed first). Is this a write skew? Why or why not? How does this differ from the original example?

## Serializable snapshot isolation (SSI)

Suppose the first agent's booking of `1A` preceded the second agent's search. The search would have found a seat held by Garcia. Since it found none, any serial explanation must put the second agent first. Interchanging the two agents gives an equally good proof that the first must precede the second.

The contradiction tells us what information we lost by recording only writes. We need to know that each transaction did something that would have changed the other's answer. Recording the identifiers of the records returned by the two searches will be of no use. Neither search returned a record.

#### `SerializableSnapshotIsolationPolicy::recordPredicateRead` in `81-buzzdb.cpp:4819-4858` <a id="ssi-predicate-read"></a>

The reader saves its predicate at lines 4827-4831. It then tests the writes already recorded by other transactions.

```cpp {4827-4830,4847-4849}
4819	    void recordPredicateRead(int txn_id,
4820	                             TableId table_id,
4821	                             const IPredicate& predicate) override {
4822	        auto& state = requireTxn(txn_id);
4823	        if (state.status != TxnStatus::Running) {
4824	            throw std::runtime_error("SIREAD requires a running transaction");
4825	        }
4826	
4827	        siread_predicates.push_back({
4828	            txn_id,
4829	            table_id,
4830	            predicate.clone()
4831	        });
4832	        std::cout << "  SSI records SIREAD for txn " << txn_id
4833	                  << ": " << version_manager.predicateLabel(
4834	                         table_id,
4835	                         predicate)
4836	                  << "." << std::endl;
4837	
4838	        for (const auto& [writer_txn_id, writer_state] : txns) {
4839	            if (writer_txn_id == txn_id ||
4840	                writer_state.status == TxnStatus::Aborted) {
4841	                continue;
4842	            }
4843	            for (const auto& write : writer_state.writes) {
4844	                if (write.key.table_id != table_id) {
4845	                    continue;
4846	                }
4847	                if (predicate.check(write.tuple->fields)) {
4848	                    maybeAddRWEdge(
4849	                        txn_id,
4850	                        writer_txn_id,
4851	                        write.key,
4852	                        table_id,
4853	                        predicate
4854	                    );
4855	                }
4856	            }
4857	        }
4858	    }
```

#### `SerializableSnapshotIsolationPolicy::recordWrite` in `81-buzzdb.cpp:4860-4890` <a id="ssi-record-write"></a>

If the read came first, it is the writer that finds the match. The predicate may have selected no rows at all.

```cpp {4873-4878,4879-4885}
4860	    ConcurrencyControlResult recordWrite(int txn_id,
4861	                                         const TupleKey& key,
4862	                                         std::unique_ptr<Tuple> new_tuple) override {
4863	        auto& state = requireTxn(txn_id);
4864	        if (state.status != TxnStatus::Running) {
4865	            return reject("write requires a running transaction");
4866	        }
4867	        if (!new_tuple) {
4868	            return reject("write requires a tuple image");
4869	        }
4870	
4871	        state.write_set.insert(key);
4872	
4873	        for (const auto& siread : siread_predicates) {
4874	            if (siread.txn_id == txn_id ||
4875	                siread.table_id != key.table_id) {
4876	                continue;
4877	            }
4878	            if (siread.predicate->check(new_tuple->fields)) {
4879	                maybeAddRWEdge(
4880	                    siread.txn_id,
4881	                    txn_id,
4882	                    key,
4883	                    siread.table_id,
4884	                    *siread.predicate
4885	                );
4886	            }
4887	        }
4888	        state.writes.emplace_back(key, std::move(new_tuple));
4889	        return {};
4890	    }
```

#### `SerializationGraph` in `81-buzzdb.cpp:4549-4621` <a id="ch25-serializationgraph-4549-4621"></a>

The data structure used by SSI to track dependencies between transactions. Its `addRWEdge` and `cycleFrom` methods are key to detecting the conditions that lead to non-serializable histories.

```cpp {4551-4552,4594,4616-4617}
4549	class SerializationGraph {
4550	private:
4551	    std::map<int, std::vector<int>> adjacency;
4552	    std::map<std::pair<int, int>, std::vector<std::string>> reasons;
4553	
4554	    bool findCycleToTarget(int current,
4555	                           int target,
4556	                           std::map<int, bool>& visited,
4557	                           std::vector<int>& path) const {
4558	        visited[current] = true;
    ...
4562	        if (it != adjacency.end()) {
4563	            for (int next : it->second) {
4564	                if (next == target) {
4565	                    return true;
4566	                }
4567	                if (!visited[next] &&
4568	                    findCycleToTarget(next, target, visited, path)) {
4569	                    return true;
4570	                }
4571	            }
4572	        }
    ...
4578	public:
4579	    bool addRWEdge(int from_txn_id,
4580	                   int to_txn_id,
4581	                   const std::string& reason) {
4582	        if (from_txn_id == to_txn_id) {
4583	            return false;
4584	        }
4585	
4586	        auto& edges = adjacency[from_txn_id];
4587	        adjacency[to_txn_id];
4588	        auto exists = std::find(edges.begin(), edges.end(), to_txn_id);
4589	        reasons[{from_txn_id, to_txn_id}].push_back(reason);
4590	        if (exists != edges.end()) {
4591	            return false;
4592	        }
4593	
4594	        edges.push_back(to_txn_id);
4595	        return true;
4596	    }
    ...
4613	    std::vector<int> cycleFrom(int node) const {
4614	        std::vector<int> path;
4615	        std::map<int, bool> visited;
4616	        if (findCycleToTarget(node, node, visited, path)) {
4617	            path.push_back(node);
4618	            return path;
4619	        }
4620	        return {};
4621	    }
```

#### `SerializableSnapshotIsolationPolicy::beforeCommit` in `81-buzzdb.cpp:4892-4930` <a id="ch25-serializablesnapshotisolationpol-4892-4930"></a>

The validation phase of SSI. It performs two checks: the 'first-committer-wins' rule for write-write conflicts and a check for cycles or dangerous structures in the serialization graph to prevent write skew.

```cpp {4900,4910-4912,4918,4925}
4892	    ConcurrencyControlResult beforeCommit(int txn_id) override {
4893	        auto& state = requireTxn(txn_id);
4894	        if (state.status != TxnStatus::Running) {
4895	            return reject("commit requires a running transaction");
4896	        }
4897	
4898	        for (const auto& key : state.write_set) {
4899	            auto latest_wts = version_manager.latestCommittedWriteTimestamp(key);
4900	            if (latest_wts && *latest_wts > state.snapshot_ts) {
4901	                return reject(
4902	                    "SSI first-committer-wins failed: " +
4903	                    version_manager.keyLabel(key) +
4904	                    " was committed after txn " +
4905	                    std::to_string(txn_id) + "'s snapshot"
4906	                );
4907	            }
4908	        }
4909	
4910	        auto cycle = rw_graph.cycleFrom(txn_id);
4911	        if (!cycle.empty()) {
4912	            return reject(
4913	                "SSI serialization graph cycle detected: " +
4914	                SerializationGraph::cycleLabel(cycle)
4915	            );
4916	        }
4917	
4918	        if (rw_graph.hasIncoming(txn_id) && rw_graph.hasOutgoing(txn_id)) {
4919	            return reject(
4920	                "SSI dangerous structure detected around txn " +
4921	                std::to_string(txn_id)
4922	            );
4923	        }
4924	
4925	        state.commit_ts = ++logical_clock;
4926	        std::cout << "SSI validation passes for txn " << txn_id
4927	                  << "; commit_ts=" << state.commit_ts << "."
4928	                  << std::endl;
4929	        return {};
4930	    }
```

This failure happens because Snapshot Isolation tracks *what* was written, but not *why*. It doesn't know that T1's update to seat 1A was predicated on seat 1B also being available, a premise that T2's logic also relied on. To prevent this, the database needs a more sophisticated understanding of the dependencies between transactions. It needs to detect not just direct write-write conflicts, but also these indirect "read-write" conflicts that lead to write skew. This is the challenge that Serializable Snapshot Isolation (SSI) was designed to solve.

### Dangerous structures

A cycle proves we have a problem. Do we have to wait until we've found the whole cycle? Under Snapshot Isolation, a serialization anomaly has a useful tell: two consecutive read-write antidependencies, `T_in → T_pivot → T_out`. We call this a **dangerous structure**. The middle transaction is the pivot. The two edges alone needn't close a cycle, so reacting to them can abort a transaction that would have been safe.

**Serializable snapshot isolation** retains snapshot reads and tests for dependencies that could invalidate a serial explanation. The system must remember some reads even after the procedure that made them has returned.

Suppose T1 reads a version and a concurrent T2 writes a replacement that T1 doesn't see. To explain T1's read in a serial order, we'd have to put T1 first. We draw `T1 → T2`. A single edge imposes an order; it isn't a dangerous structure. If T2 also read something that T1 went on to change, we have `T2 → T1` as well. In this two-transaction example, the second edge takes us all the way back to the start.

A complete cycle rules out a serial order. Two successive read-write edges alone need not do so. A detector that rejects a transaction on this weaker evidence can reject a schedule that was in fact serializable. This is the price of a conservative test.

### Recording predicate reads

To build this serialization graph, the database must understand a transaction's intent. It's not enough to know that a transaction read version 5 of the tuple for seat 1A. The system needs to know if the transaction asked a broader question, such as "give me all available seats in row 1." A read operation that is based on a property or condition, typically found in a `WHERE` clause, is known as a **predicate read**. The condition itself is the predicate. Tracking these predicates is the first step toward detecting the subtle dependencies that cause write skew and phantom anomalies.

Look back at [MVTO's `TxnState` (Chapter 24, lines 3755-3758)](../chapter24/chapter.md#mvto-txn-state). Its two fields tell us *when* the transaction started and *whether* it wrote anything. Neither can tell us that the transaction went looking for available seats.

A search for Garcia's seats returned no rows. How much space should we allow for the record of this read? If we keep only the identifiers of the tuples returned, the answer is zero. We should then be unable to distinguish the search from one that was never made.

In v081 [`recordPredicateRead`](#ssi-predicate-read) saves the transaction number, the table number and a copy of the predicate in `siread_predicates`. This is the SIREAD record. It does not prevent another transaction from writing a matching tuple.

The reader also examines the writes already recorded for this table by other transactions, skipping aborted writers. Conversely, [`recordWrite`](#ssi-record-write) tests the proposed tuple against predicates already recorded by other readers. We need both tests because either operation can come first.

> #### True or false?
>
> In v081, a recorded predicate read can supply evidence of a conflict without blocking a matching insert.
>
> **True.** The policy records the condition for use in the dependency graph. It does not make the inserter wait for the reader to finish.

### Read-write antidependencies

Suppose T1 lists the employees in Sales. T2 hires Charlie for that department. The transactions overlap, and Charlie is absent from T1's snapshot. In a serial execution that gives the same answer, T1 must precede T2. We write `T1 → T2` for this **read-write antidependency**.

1. **T1 reads first.** T1 records the predicate `department = 'Sales'`. When T2 supplies Charlie's tuple, `recordWrite` finds the predicate and tests the tuple against it.
2. **T2 writes first.** T2 buffers Charlie's tuple. When T1 makes its list, `recordPredicateRead` finds the buffered write and applies the same test.

In either case `maybeAddRWEdge` checks that the transactions overlap. The [serialization graph](#ch25-serializationgraph-4549-4621) gets the same edge. Its direction is from reader to writer, even when the writer got there first.

```scheme route
T1 reads Sales | T2 inserts Charlie
No Charlie in result | Changes membership
```

One edge is no contradiction. If T2 in turn reads something that T1 changes without T2 seeing the change, we also require `T2 → T1`. No serial order satisfies both requirements.

### Cycle and pivot tests at commit

BuzzDB performs distinct tests in [`beforeCommit` (lines 4892-4929)](#ch25-serializablesnapshotisolationpol-4892-4930). It is worth asking what each test proves.

The validation proceeds in three stages:

1. **First-Committer-Wins:** The first check is the familiar rule from Snapshot Isolation. The system iterates through the transaction's write set and checks if any other transaction has committed a newer version of those items since the current transaction's snapshot was taken. This effectively handles direct write-write conflicts and prevents lost updates.

2. **Cycle Detection:** `rw_graph.cycleFrom(txn_id)` looks for a path back to this transaction along the recorded read-write edges. Finding one is conclusive. Failing to find one doesn't rule out a cycle involving other kinds of dependencies.

3. **Dangerous Structure Detection:** BuzzDB separately checks for both an incoming and an outgoing read-write edge at the transaction. It's a conservative test. If the graph contains only `A → B → C`, the serial order A, B, C still works, but B can fail this check anyway.

#### A cycle in the serialization graph

Trace a classic write skew scenario to see how these pieces work together. Consider a business rule stating that the number of managers plus the number of active projects cannot exceed a budget of 10. Initially, there are 4 managers and 5 active projects (total = 9). Two concurrent transactions, T1 and T2, want to add a new manager and a new project, respectively.

| Step | T1: Add Manager                                            | T2: Add Project                                            | Serialization Graph State                                                                                             |
| :--- | :--------------------------------------------------------- | :--------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| 1    | `BEGIN`                                                    | `BEGIN`                                                    | T1, T2 are nodes. No edges.                                                                                           |
| 2    | Buffers write W1: `INSERT INTO employees (role='manager')` |                                                            | No change.                                                                                                            |
| 3    |                                                            | Buffers write W2: `INSERT INTO projects (status='active')` | No change.                                                                                                            |
| 4    | Reads P1: `SELECT COUNT(*) FROM projects WHERE status='active'`. Sees 5. Logic: 5 projects + 4 managers + 1 new manager = 10. OK. |                                                            | `recordPredicateRead(T1, P1)` runs. It checks T2's write W2. W2 matches P1. **Edge T1 → T2 is added.** |
| 5    |                                                            | Reads P2: `SELECT COUNT(*) FROM employees WHERE role='manager'`. Sees 4. Logic: 4 managers + 5 projects + 1 new project = 10. OK. | `recordPredicateRead(T2, P2)` runs. It checks T1's write W1. W1 matches P2. **Edge T2 → T1 is added.** |
| 6    | `COMMIT`                                                   |                                                            | Graph contains cycle: T1 → T2 → T1.                                                                                   |

When T1 attempts to commit at step 6, its `beforeCommit` validation is triggered.
- The first-committer-wins check passes, as the two `INSERT` statements are to different tables.
- The cycle detection check runs. `rw_graph.cycleFrom(T1)` starts exploring from T1. It finds the edge to T2, and from T2, it finds the edge back to T1. A cycle is detected.
- The `if (!cycle.empty())` condition is true.
- T1 is aborted with a message like: `SSI serialization graph cycle detected: txn 1 -> txn 2 -> txn 1`.

If both transactions committed, the count would be five managers and six active projects, or eleven in all. The two readings that authorized the insertions cannot be explained by either serial order. After one transaction is refused, its caller must repeat the test on a new snapshot before trying the insertion again.

---

#### Check Your Understanding

1. In the worked example above, what would happen if T2 attempted to commit at step 6 instead of T1?
2. The `recordPredicateRead` method in BuzzDB checks a new read against existing uncommitted writes. What potential issue might arise if a transaction performs all of its reads first, and *then* other transactions perform their writes? How do real-world SSI implementations typically handle this?
3. Explain why the "dangerous structure" check (`hasIncoming && hasOutgoing`) can be a useful optimization. Describe a scenario with three transactions where aborting a "pivot" transaction prevents a cycle from ever forming.

## Costs of maintaining versions and dependencies

We have introduced two kinds of history. Old values permit a transaction to finish reading its snapshot. Records of earlier reads permit a writer to discover which answers its changes would have affected.

The evidence needed to discard an old value need not justify discarding a record of a read. An implementation has to account for the space and lifetime of both.

#### `ConcurrencyControlPolicy` in `81-buzzdb.cpp:4679-4700` <a id="ch25-concurrencycontrolpolicy-4679-4700"></a>

The abstract interface for concurrency control policies. This demonstrates the Strategy Pattern, allowing BuzzDB to switch between different protocols like 2PL, MVTO, or SSI.

```cpp {4684-4685,4688,4691}
4679	class ConcurrencyControlPolicy {
4680	public:
4681	    virtual ~ConcurrencyControlPolicy() = default;
4682	    virtual std::string name() const = 0;
4683	    virtual void begin(int txn_id) = 0;
4684	    virtual int snapshotTimestamp(int txn_id) const = 0;
4685	    virtual void recordPredicateRead(int txn_id,
4686	                                     TableId table_id,
4687	                                     const IPredicate& predicate) = 0;
4688	    virtual ConcurrencyControlResult recordWrite(int txn_id,
4689	                                                 const TupleKey& key,
4690	                                                 std::unique_ptr<Tuple> new_tuple) = 0;
4691	    virtual ConcurrencyControlResult beforeCommit(int txn_id) = 0;
4692	    virtual std::vector<PendingTupleWrite> pendingWrites(int) const {
4693	        return {};
4694	    }
4695	    virtual int pendingCommitTimestamp(int) const {
4696	        return 0;
4697	    }
4698	    virtual void afterCommit(int txn_id) = 0;
4699	    virtual void abort(int txn_id) = 0;
4700	};
```

#### `runSSISchedule` in `81-buzzdb.cpp:5716-5734` <a id="ch25-runssischedule-5716-5734"></a>

After both commit attempts, the driver checks Garcia's assignments and prints the transaction and version state.

```cpp {5716-5718,5730-5731}
5716	    auto assignments = db.committedKeysMatching(
5717	        "SELECT {*} FROM seats WHERE status = held AND customer = garcia"
5718	    );
5719	    std::cout << "Final Garcia assignments:";
5720	    if (assignments.empty()) {
5721	        std::cout << " none";
5722	    } else {
5723	        for (const auto& assignment : assignments) {
5724	            std::cout << " " << db.keyLabel(assignment);
5725	        }
5726	    }
5727	    std::cout << std::endl;
5728	    std::cout << "Result: invariant preserved because SSI aborted one "
5729	              << "transaction before installing its write." << std::endl;
5730	    db.printTxnState("S1", s1);
5731	    db.printTxnState("S2", s2);
5732	    db.printVersionChain(seat_1a);
5733	    db.printVersionChain(seat_1b);
5734	}
```

### Choice of policy

At the heart of BuzzDB's transaction manager lies a design principle that promotes flexibility: concurrency control is a strategy, not a hard-coded feature. This is embodied in the `ConcurrencyControlPolicy` abstract base class, which defines a contract that any concurrency protocol must fulfill to integrate with the system. This is an application of the Strategy design pattern, which allows an algorithm's behavior to be selected at runtime ([lines 4679-4699](#ch25-concurrencycontrolpolicy-4679-4700)).

This interface dictates the key moments in a transaction's lifecycle where the concurrency control protocol must intervene. Consider the methods:

* `begin(int txn_id)`: Called when a new transaction starts. For an MVCC protocol, this is the point where the transaction is assigned its unique start timestamp, which will determine its read snapshot.
* `snapshotTimestamp(int txn_id)`: This method returns the timestamp that defines the transaction's consistent view of the database. All of its reads will be satisfied by tuple versions that were committed at or before this time.
* `recordWrite(...)`: When a transaction wishes to write a tuple, it doesn't modify the database directly. Instead, it passes its intended new version to the policy. The policy stages this write, perhaps in a private workspace, and checks for immediate conflicts. For example, in Snapshot Isolation, this is where the "first-committer-wins" rule is enforced. If another concurrent transaction has already committed a write to the same key, this method would return an instruction to abort.
* `beforeCommit(int txn_id)`: This is the moment of truth for optimistic protocols like SSI. After the transaction has executed all its operations but before its writes are made visible, this method performs the final validation. For SSI, this involves checking for the dangerous `rw-antidependency` patterns that could lead to a serializability violation. If a hazard is detected, the method returns an instruction to abort. For a pessimistic protocol like Two-Phase Locking, this step might be simpler, as conflicts would have already been handled by acquiring locks.
* `afterCommit(int txn_id)` and `abort(int txn_id)`: These methods handle the final bookkeeping. On commit, the protocol makes the transaction's writes permanent and visible to future transactions. On abort, it discards the pending writes and cleans up any associated metadata.

By programming to this interface, the rest of the BuzzDB engine can remain blissfully unaware of whether it's running under a strict locking protocol or an optimistic MVCC scheme. This abstraction is powerful; it allows developers to experiment with new protocols and allows database administrators to select the best policy for their application's needs without requiring a different database product.

### Storage and reclamation of versions

The central bargain of MVCC is trading storage space for concurrency. By never modifying data in-place and instead creating a new version for every update, the system allows readers to proceed without ever being blocked by writers. This is a remarkable performance win, but it comes at a cost: the database now contains not just the current state of a tuple, but its entire history. These old, or "dead," versions of tuples accumulate over time, consuming valuable memory and disk space.

Consider a simple bank account tuple. Initially, the account has a balance of $100.

| Key | Balance | `commit_ts` |
| :-- | :------ | :---------- |
| 123 | $100    | 10          |

A transaction `T1` at timestamp 25 deposits $50. Instead of overwriting the row, an MVCC system creates a new version:

```scheme route
Version 2 | Version 1
Time 25: $150 | Time 10: $100
```

Another transaction `T2` at timestamp 40 withdraws $20:

```scheme route
Version 3 | Version 2 | Version 1
Time 40: $130 | Time 25: $150 | Time 10: $100
```

This chain of versions is essential for providing snapshots. A transaction that began at timestamp 15 must see `v1`, while one that began at timestamp 30 must see `v2`. The problem is that eventually, some versions become obsolete. Once the oldest active transaction in the system has a start timestamp greater than 40, no new transaction will ever need to see `v1` or `v2`. These versions are now garbage, and the space they occupy should be reclaimed.

This cleanup process is known as **garbage collection (GC)**. The GC process scans the database, identifies version chains, and determines which old versions are no longer visible to any active transaction. This task is complicated by the presence of long-running transactions. Consider an analytical query, `T_long`, that starts at timestamp 12 and takes an hour to run.

| Transaction | Start Timestamp | Status   |
| :---------- | :-------------- | :------- |
| `T_long`    | 12              | Running  |
| `T1`        | 25              | Committed|
| `T2`        | 40              | Committed|
| `T_new`     | 60              | Starting |

Even at timestamp 60, the system cannot delete version `v1` of our bank account tuple. Because `T_long` is still active with a start timestamp of 12, it must be able to see the database as it existed at that time. The presence of `T_long` effectively "pins" all versions committed before timestamp 12, preventing the garbage collector from reclaiming them. If `T_long` runs for a long time, this can lead to significant storage bloat, as every updated tuple in the database will retain its old versions.

Production database systems have sophisticated, low-overhead background processes to manage garbage collection. However, implementing an efficient GC is a complex engineering challenge. In BuzzDB, which is designed for educational clarity, this component is omitted. The version chains simply grow for the lifetime of the database process. This is a common simplification in in-memory or experimental systems, but it highlights a critical operational concern for any real-world MVCC deployment: monitoring for long-running transactions is essential to maintaining a healthy system.

### Contention and the cost of a retry

The longer a report runs, the longer we may have to keep old versions around. That can be a good deal for a store if customers can check out while the report runs. It can be a poor deal if most of our time goes into retrying transactions that wanted to change the same few rows.

The [`runSSISchedule` (lines 5681-5714)](#ch25-runssischedule-5681-5714) example makes that cost concrete. Both transactions find no seat held for Garcia. `S1` tries to reserve seat `1A`, and `S2` tries to reserve `1B`.

The awkward part is that the two agents wrote different seats. Each read an empty set of holds for Garcia, then did something that would have changed the other agent's answer. Either agent going first in a serial execution would have stopped the other one. In this run `S1` commits, and BuzzDB aborts `S2` at validation.

The wasted work in this case amounts to a seat lookup and a proposed update. Retrying a minute-long transaction is a different proposition. Where many writers compete for the same rows, waiting for a lock at the outset can cost less than discovering a conflict at commit.

There's a separate cost even a read-only transaction pays. Our inventory report has to match each sale to a product and a warehouse. A snapshot tells us which rows are eligible. It still leaves us with the job of finding the pairs.

> #### Check Your Understanding
>
> You are designing a new application. One workload is a social media feed where thousands of users are reading posts concurrently, and a small fraction are writing new posts or comments. Another workload is a high-frequency trading system where many automated agents try to execute trades on the same handful of popular stocks simultaneously, leading to intense, conflicting updates.
>
> Which concurrency control strategy (Two-Phase Locking, Snapshot Isolation, or Serializable Snapshot Isolation) would you recommend for each workload, and why? Justify your answer in terms of the performance trade-offs between blocking and aborts.

## Key Terms

### The version a reader sees

**Multiversion concurrency control (MVCC).** Maintaining multiple versions of a logical record so readers and writers needn't use the same physical copy. The concurrency policy decides which copy is visible.

**Snapshot.** The transaction's view of committed state at a particular boundary. [`visibleTupleForKey`](#ch25-versionmanager-visibletupleforke-4260-4283) walks past versions too new for that view.

**Snapshot isolation (SI).** A transaction reads from a stable snapshot plus its own changes. Under first-committer-wins, two overlapping writers of the same item can't both commit.

### Conflicts between different rows

**Write skew.** Transactions read a common condition and update different rows. Each change looks safe in its own snapshot, but together the changes can violate the condition.

**Read-write antidependency.** A reader saw a state that a concurrent writer changed. The corresponding edge points from the reader to the writer, even when the writer commits first.

**Serializable snapshot isolation (SSI).** A family of techniques that track dangerous dependencies under snapshot isolation. The chapter illustrates the idea with an explicit [serialization graph](#ch25-serializationgraph-4549-4621).

## Exercises

### The version at exactly noon

The newest-first committed versions of fare F are `(31, 90), (22, 75), (8, 60)`, written as (timestamp, price). Fare G has only `(27, 120)`. There are no deletions or private writes.

1. Using [the visibility test](#ch25-versionmanager-visibletupleforke-4260-4283), report both results at snapshot 22. How many version records does each search inspect?
2. At snapshot 7, distinguish a missing visible version from a fare priced at zero. Why is that distinction important to an average price report?

### One runway must stay open

Runways A and B are open. A maintenance job closes its assigned runway only if it sees the other one open. Two jobs take the same initial snapshot, each checks the other runway, and each stages its own closure.

1. Under first-committer-wins SI, can both commit? Draw the two read-write edges and compare the result with both possible serial orders.
2. Propose one additional shared row that both jobs could write to force a conflict. What unnecessary contention might this create at a larger airport?

### The booking that wasn't there

T1 finds no bookings for gate 6 at noon. T2, running concurrently, inserts such a booking. T1 has made no writes and T2 has read nothing from T1.

1. Use [predicate dependency tracking](#ssi-predicate-read) to explain what a reader can conflict with when its result contains no rows. Is this edge alone a cycle?
2. Give a serial order that explains this history. Then add a read by T2 and a write by T1 on a different item that would make that order impossible as well.

### Cumulative Problem: A minimum crew

A flight must retain at least two qualified pilots. A, B and C are assigned. Two transactions take the same snapshot. Each counts three pilots and removes a different one on the strength of that count.

1. Give the final assignment under a snapshot rule that rejects concurrent writes only to a common row. Draw the read-write dependencies and compare with the two possible serial executions.
2. Add a single record per flight on which both changes must write. Explain which conflict this introduces and give an example of an otherwise harmless pair of changes it may also cause to be retried.

## Recommended Papers

### Recognizing danger before a full cycle

[Serializable Isolation for Snapshot Databases](https://doi.org/10.1145/1376616.1376690)

Michael J. Cahill, Uwe Roehm, and Alan D. Fekete. *SIGMOD*, 2008.

The two seat assignments have no common write. Each would have changed the other transaction's answer. The read-write dependencies, not a shared record identifier, expose the cycle.

### Separate copies and serial order

[Multiversion Concurrency Control: Theory and Algorithms](https://doi.org/10.1145/319996.319998)

Philip A. Bernstein and Nathan Goodman. *ACM Transactions on Database Systems*, 1983.

A reader of the predecessor of a new version can require a place before the writer in a serial order, even if the writer commits first. The version order supplies information absent from the commit order.
