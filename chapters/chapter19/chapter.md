# Chapter 19: ARIES Recovery: Analysis, Redo, and Undo

ARIES reconstructs the state of the database at the crash, then rolls back unfinished work. It records the rollback, too, in case recovery itself is interrupted.

## The Problem: Recovering from a Crash

A page on disk can be perfectly up to date and still contain a booking we have to cancel. Patel's seat is a case in point. The buffer manager wrote the page before the crash, but Patel's transaction never committed.

That distinction explains a slightly odd feature of **ARIES**. During Redo we may put back a change that we fully intend to undo. Reconstructing the state at the crash gives Undo a known place to start, even if the crash interrupted an earlier attempt at rolling back.

BuzzDB lets us arrange just such an interruption. In the first test below, `ABORT` has reached the log, but the work of taking Garcia's name off the seats has yet to begin.

#### `main` in `61-buzzdb.cpp:3676-3701` <a id="ch19-main-3676-3701"></a>

The driver program that simulates a series of transactions, crashes, and restarts. This provides concrete, runnable examples of ARIES recovery in various scenarios, including crashes during aborts and before commits.

```cpp {3683,3685-3689,3697}
3676	
3677	    {
3678	        BuzzDB db;
3679	        DatabaseImporter::importFile(db, "booking.txt");
3680	
3681	        try {
3682	            std::cout << "\nTxn 1: dirty two seat pages, force ABORT log, then crash before CLRs or END.\n";
3683	            db.crashAt(CrashPoint::AFTER_ABORT_LOG_FORCE);
3684	            db.executeStatementsAndQueries({
3685	                "BEGIN",
3686	                "UPDATE seats SET status = held WHERE seat_no = 1A",
3687	                "UPDATE seats SET customer = garcia WHERE seat_no = 1A",
3688	                "UPDATE seats SET status = held WHERE seat_no = 2A",
3689	                "UPDATE seats SET customer = garcia WHERE seat_no = 2A",
3690	                "ABORT",
3691	            });
3692	        } catch (const std::runtime_error& crash) {
3693	            std::cout << crash.what() << std::endl;
3694	        }
3695	    }
3696	
3697	    std::cout << "\nRestart after crash 1: finish ABORTING txn with no CLRs, then crash after one CLR.\n";
3698	    {
3699	        BuzzDB db;
3700	
3701	        try {
```

### What a Crash Leaves Behind

To understand the recovery problem more precisely, we need to look at the policies that govern when the buffer manager can write dirty pages from memory to disk. High-performance systems typically use a **STEAL** policy for buffer management and a **NO-FORCE** policy for commit processing.

A **STEAL** policy means the buffer manager is allowed to write a dirty page to disk even if the transaction that dirtied it has not yet committed. This is a practical necessity. If the buffer pool runs out of clean frames, it must evict a page to make room for a new one. If the only available pages are dirty, it must pick one, write it to disk, and then reuse its frame. Without a STEAL policy, a single long-running transaction that dirties many pages could stall the entire system by preventing any pages from being evicted.

A **NO-FORCE** policy means that when a transaction commits, the database does not immediately write all of that transaction's dirty pages to disk. Doing so would require many synchronous, often random, disk I/O operations at commit time, which would severely limit transaction throughput. Instead, the system writes a `COMMIT` record to the log on stable storage and lets the buffer manager write the dirty data pages to disk later, at its own convenience.

Together, STEAL and NO-FORCE create a high-performance environment, but they also define the two central problems that recovery must solve:

1.  **Atomicity Violation:** Because of STEAL, the disk may contain modifications made by transactions that had not committed (and never will) at the time of the crash. These changes must be undone.
2.  **Durability Violation:** Because of NO-FORCE, the disk may be missing modifications made by transactions that *had* successfully committed before the crash. These changes must be reapplied.

The test driver in BuzzDB provides concrete examples of these scenarios. Consider Transaction 4, which modifies several seats and holds before the system is intentionally crashed (see [`main`, lines 3745-3754](#ch19-main-3744-3771)).

Here, the `crashAt` call simulates a crash that occurs *after* the buffer manager has written a dirty page from this uncommitted transaction to disk. This is a classic STEAL scenario. The on-disk `seats` table now contains a change from a transaction that never finished. This violates atomicity.

Conversely, consider Transaction 3, which successfully commits but crashes before its changes are guaranteed to be on disk (see [`main`, lines 3723-3732](#ch19-main-3722-3743)).

The crash is configured to happen after the `COMMIT` log record is durably written but before the transaction is fully cleaned up. Because of the NO-FORCE policy, there is no guarantee that the pages containing seats `1B` and `2B` have been flushed from the buffer pool to disk. If they haven't, the effects of a committed transaction are missing from the database files, which is a clear durability violation.

### The Goals: Redo Winners, Undo Losers

The recovery algorithm's purpose is to enforce the ACID properties retroactively. To do this, it first divides all transactions that were active at the time of the crash into two groups: **winners** and **losers**.

-   A **winner** is a transaction that successfully committed. The recovery manager knows a transaction is a winner if it can find that transaction's `COMMIT` record in the on-disk log.
-   A **loser** is any transaction that was in progress, or had started to abort, but had not yet completed its commit or abort process. The absence of a `COMMIT` record in the log marks it as a loser.

With these definitions, we can state the goals of recovery very simply:

1.  **Redo the winners.** The changes of all winning transactions must be present on disk to ensure **durability**.
2.  **Undo the losers.** The changes of all losing transactions must be completely removed from disk to ensure **atomicity**.

Looking back at the BuzzDB crash scenarios, we can classify the transactions:
-   **Transaction 3** is a winner. Its `COMMIT` log record was forced to disk before the crash. Recovery must ensure its updates to seats `1B` and `2B` are applied, no matter what was on disk before.
-   **Transaction 4** is a loser. It never reached its `COMMIT` statement. Recovery must reverse all of its modifications, including the `UPDATE` to seat `1C` that was flushed to disk by the STEAL policy.
-   **Transactions 1 and 2** are also losers. They explicitly `ABORT`ed, but the system crashed before the abort process was complete. Their partial effects must also be undone to restore atomicity.

The recovery process, therefore, begins with an analysis of the transaction log to build a list of winners and losers. It then methodically works to make the on-disk database reflect this final verdict.

### The ARIES Principles

The ARIES protocol provides a robust and efficient way to achieve these goals. It is built on three core principles that work together to simplify recovery logic and make it resilient to further crashes—even crashes that happen in the middle of a recovery attempt.

#### 1. Write-Ahead Logging

The entire recovery process relies on the **Write-Ahead Logging (WAL)** protocol, which is the bedrock of database reliability. The WAL rule is simple but non-negotiable: before a modified data page is written to stable storage, the log record describing that modification must *already* be on stable storage.

BuzzDB, like most database systems, enforces this with **Log Sequence Numbers (LSNs)**. Every log record is assigned a unique, monotonically increasing LSN. Every page in the database also stores in its header the LSN of the most recent log record that described a change to that page; this is called the `pageLSN`.

The WAL rule is enforced by the buffer manager: before it can write page `P` to disk, it must first ensure that the transaction log has been flushed to disk at least up to the LSN stored in `P.pageLSN`. This guarantees that the "story" of how a page was changed is always on disk before the changed page itself. Without this guarantee, we might have a changed page on disk with no record of how it got that way, making it impossible to undo the change if the transaction was a loser.

#### 2. Repeating History

The first phase of ARIES recovery after a crash is the **Redo** phase. A naive approach might be to identify the winner transactions and then selectively redo only their actions. ARIES does something much simpler and more powerful: it **repeats history**.

Starting from a point in the log determined during an initial Analysis phase, the recovery manager reads the log forward and re-applies every logged operation, for winners and losers alike. For each update log record it encounters, it checks the corresponding data page on disk. If the change described in the log record is not already reflected on the page, ARIES re-applies the update and updates the page's `pageLSN` to the LSN of the log record it just processed. This is determined by a simple check: if `log_record.LSN > page.pageLSN`, the update needs to be redone.

This may seem counterintuitive. Why redo the work of a transaction we know is a loser and will have to be undone later? The "repeating history" principle elegantly simplifies the recovery process. By the end of the Redo phase, the database is brought back to the exact state it was in at the moment of the crash—including all the "dirty" work from loser transactions. This establishes a clean, consistent state from which the Undo phase can begin its work, without having to worry about whether a winner's update made it to disk or not. The Redo phase guarantees that they are all applied.

#### 3. Logging Undo Actions

After repeating history, the database state is restored, and now we must deal with the losers. The **Undo** phase traverses the log backward, undoing the operations of all loser transactions one by one.

The key ARIES innovation here is what happens when an operation is undone. Instead of just changing the data page and marking the original log record as "undone," ARIES logs the undo action itself. For every update that is undone, ARIES writes a special **Compensation Log Record (CLR)** to the log. This CLR describes the undo action that was just performed (e.g., "changed the value in page P from 'new' back to 'old'").

Why this seemingly redundant logging? It makes the recovery process itself recoverable. Consider BuzzDB's second crash scenario (see [`main`, lines 3703-3710](#ch19-main-3702-3711)).

Here, Transaction 2 starts to abort. It successfully undoes its first update and writes a CLR to the log for that undo action. Then, the system crashes again. When recovery starts for the second time, the Redo phase will repeat history, which includes re-applying the change described by the CLR. Then, when the new Undo phase begins, it will see the CLR and know that this particular part of Transaction 2 has already been undone.

Furthermore, each CLR contains a pointer, the `undoNextLSN`, which points to the next log record that needs to be undone for that transaction. This chains the log records for a single transaction into a linked list for the undo process. If a crash interrupts an abort, the CLRs allow recovery to pick up exactly where it left off. Crucially, CLRs themselves are never undone. This prevents the system from getting stuck in a loop of undoing an undo action.

---

These three principles—Write-Ahead Logging, Repeating History, and Logging Undo Actions—form the foundation of ARIES. They allow the database to use high-performance STEAL/NO-FORCE policies while guaranteeing that it can always be restored to a consistent state after a crash. Now that we understand the problem and the guiding principles, we are ready to examine the three phases of ARIES recovery—Analysis, Redo, and Undo—in detail.

#### Check Your Understanding

1.  A database system uses a STEAL/NO-FORCE policy. A transaction T1 updates page P5, commits, and the system acknowledges the commit to the user. Immediately after, a power failure causes a crash. Is it possible that the changes to P5 are not reflected in the on-disk database file? If so, which policy (STEAL or NO-FORCE) is responsible, and which ACID property is at risk?
2.  During the ARIES Redo phase, the system encounters a log record for an update to page P10 made by a transaction T2, which is known to be a "loser." Why does ARIES re-apply this change to P10 anyway, instead of just ignoring it?
3.  What is the primary purpose of a Compensation Log Record (CLR)? What problem would arise if undo actions were not logged?

## The Analysis Pass: Surveying the Damage

A sudden power outage, a kernel panic, a critical software bug—any number of calamities can cause a database system to crash unexpectedly. When the system reboots, it faces a daunting task. The data pages on disk may be in an inconsistent state, reflecting a mixture of changes from transactions that completed and those that were unceremoniously interrupted. The buffer pool, which held the most recent versions of many pages, has vanished from memory, its contents lost forever. All that remains is the log on stable storage, a faithful, ordered record of every significant action taken before the crash.

The recovery manager's first job is not to start blindly changing data. It must first act like a detective arriving at a complex scene. Before it can restore order, it needs to understand exactly what was happening at the moment of the crash. Which transactions were in flight? Which had successfully committed? Which pages on disk might be stale, missing updates that were logged but never flushed from the buffer pool? Answering these questions is the sole purpose of the first phase of ARIES recovery: the Analysis pass.

The Analysis pass is a single, forward scan of the log, starting from the most recent checkpoint and reading to the very end. It is a reconnaissance mission. It does not modify any data pages. Instead, it reads the log to build a concise, in-memory summary of the pre-crash state. This summary is captured in two critical data structures: the Active Transaction Table (ATT) and the Dirty Page Table (DPT). Together, these tables provide the map that the next two phases, Redo and Undo, will follow to bring the database back to a consistent state.

Source excerpts:

#### `RecoveryManager::analysisPass` in `61-buzzdb.cpp:1444-1492` <a id="ch19-recoverymanager-analysispass-1444-1492"></a>

Implements the Analysis phase. It scans the log forward to build the Active Transaction Table (ATT) and Dirty Page Table (DPT), identifying loser transactions and determining the starting point for the Redo phase.

```cpp {1449,1461,1468,1485-1486}
1444	    RecoveryAnalysis analysisPass(const std::vector<LogRecord>& records) const {
1445	        RecoveryAnalysis analysis;
1446	        for (const auto& record : records) {
1447	            analysis.next_txn_id = std::max(analysis.next_txn_id,
1448	                                            record.txn_id + 1);
1449	            if (record.type == LogRecordType::BEGIN) {
1450	                analysis.active_transaction_table[record.txn_id] = {
1451	                    RecoveryAnalysis::TxnStatus::RUNNING,
1452	                    record.lsn
1453	                };
1454	            } else if (isTupleChangeRecord(record.type)) {
1455	                auto status = RecoveryAnalysis::TxnStatus::RUNNING;
1456	                auto it = analysis.active_transaction_table.find(record.txn_id);
1457	                if (it != analysis.active_transaction_table.end()) {
1458	                    status = it->second.status;
1459	                }
1460	                analysis.active_transaction_table[record.txn_id] = {status, record.lsn};
1461	            } else if (record.type == LogRecordType::CLR) {
    ...
1467	                analysis.active_transaction_table[record.txn_id] = {status, record.lsn};
1468	            } else if (record.type == LogRecordType::COMMIT) {
1469	                analysis.active_transaction_table[record.txn_id] = {
1470	                    RecoveryAnalysis::TxnStatus::COMMITTING,
1471	                    record.lsn
1472	                };
1473	            } else if (record.type == LogRecordType::ABORT) {
1474	                analysis.active_transaction_table[record.txn_id] = {
1475	                    RecoveryAnalysis::TxnStatus::ABORTING,
1476	                    record.lsn
1477	                };
1478	            } else if (record.type == LogRecordType::END) {
1479	                analysis.active_transaction_table.erase(record.txn_id);
1480	            }
1481	
1482	            if (shouldRedoRecord(record)) {
1483	                PageID page_id = record.page_id;
1484	                LSN rec_lsn = record.lsn;
1485	                if (analysis.dirty_page_table.find(page_id) ==
1486	                    analysis.dirty_page_table.end()) {
1487	                    analysis.dirty_page_table[page_id] = rec_lsn;
1488	                }
1489	            }
1490	        }
1491	        return analysis;
1492	    }
```

#### `struct RecoveryAnalysis` in `61-buzzdb.cpp:719-737` <a id="ch19-struct-recoveryanalysis-719-737"></a>

Defines the data structures central to ARIES analysis: the Active Transaction Table (ATT) and the Dirty Page Table (DPT).

```cpp {728,734-735}
719	struct RecoveryAnalysis {
720	    enum class TxnStatus {
721	        RUNNING,
722	        COMMITTING,
723	        ABORTING
724	    };
725	
726	    struct ActiveTransactionEntry {
727	        TxnStatus status = TxnStatus::RUNNING;
728	        LSN last_lsn = 0;
729	    };
730	
731	    using ActiveTransactionTable = std::map<int, ActiveTransactionEntry>;
732	    using DirtyPageTable = std::map<PageID, LSN>;
733	
734	    ActiveTransactionTable active_transaction_table;
735	    DirtyPageTable dirty_page_table;
736	    int next_txn_id = 1;
737	};
```

#### `struct RecoveryAnalysis` in `57-buzzdb.cpp:755-760` <a id="ch19-struct-recoveryanalysis-755-760"></a>

The simpler pre-ARIES analysis structure from v57, which only tracked transaction start/commit/abort status. This provides a stark contrast to the ARIES-specific ATT and DPT.

```cpp {756-758}
755	struct RecoveryAnalysis {
756	    std::map<int, bool> started_txns;
757	    std::map<int, bool> committed_txns;
758	    std::map<int, bool> aborted_txns;
759	    int next_txn_id = 1;
760	};
```

#### `struct LogRecord` in `61-buzzdb.cpp:687-701` <a id="ch19-struct-logrecord-687-701"></a>

The final structure of a log record in BuzzDB, including the critical prev_lsn for the Undo phase's backward scan and fields for CLRs like undo_next_lsn.

```cpp {689,695-696}
687	struct LogRecord {
688	    LSN lsn = 0;
689	    LSN prev_lsn = 0;
690	    LogRecordType type;
691	    int txn_id = 0;
692	    TableId table_id = INVALID_TABLE_ID;
693	    PageID page_id = INVALID_PAGE_ID;
694	    size_t slot_id = 0;
695	    LogRecordType undo_type = LogRecordType::UPDATE;
696	    LSN undo_next_lsn = 0;
697	    std::unique_ptr<Tuple> before_tuple;
698	    std::unique_ptr<Tuple> after_tuple;
699	
700	    LogRecord(LogRecordType type, int txn_id)
701	        : type(type), txn_id(txn_id) {}
```

See [`LogRecord` (Chapter 18, lines 727-737)](../chapter18/chapter.md#ch18-struct-logrecord-726-738).

### Reconstructing the Cast of Characters: The Active Transaction Table

The first question the recovery manager must answer is, "Who was active when the lights went out?" It needs to identify every transaction that had started but not yet fully completed. In ARIES, these are called "loser" transactions, and their partial effects must eventually be rolled back. The Active Transaction Table (ATT) is the data structure built during the Analysis pass to identify these losers.

As the `analysisPass` method scans the log, it watches for records that mark the lifecycle of a transaction. When it sees a `BEGIN` record, it knows a new transaction has entered the scene. When it sees a `COMMIT` or `ABORT` record, it knows that transaction has reached a decision point. And when it sees a special `END` record, it knows the transaction is well and truly finished—its committed changes are durable, or its aborted changes have been fully undone.

The structure used to hold this information in BuzzDB evolved significantly with the adoption of ARIES. The earlier, simpler recovery mechanism only needed to track the status of transactions with a few boolean flags.

| `v57-buzzdb.cpp` (Pre-ARIES) | `v61-buzzdb.cpp` (ARIES) |
| :--- | :--- |
| ```cpp | ```cpp |
| struct RecoveryAnalysis { | struct RecoveryAnalysis { |
|   std::map<int, bool> started_txns; |     enum class TxnStatus { |
|   std::map<int, bool> committed_txns; |         RUNNING, |
|   std::map<int, bool> aborted_txns; |         COMMITTING, |
|   int next_txn_id = 1; |         ABORTING |
| }; |     }; |
| | |
| |     struct ActiveTransactionEntry { |
| |         TxnStatus status = TxnStatus::RUNNING; |
| |         LSN last_lsn = 0; |
| |     }; |
| | |
| |     using ActiveTransactionTable = |
| |         std::map<int, ActiveTransactionEntry>; |
| |     using DirtyPageTable = std::map<PageID, LSN>; |
| | |
| |     ActiveTransactionTable active_transaction_table; |
| |     DirtyPageTable dirty_page_table; |
| |     int next_txn_id = 1; |
| | }; |
| ``` | ``` |

The contrast is stark. The `v57` version simply records *if* a transaction started, committed, or aborted. The `v61` version, designed for ARIES, is far more descriptive. Its `ActiveTransactionTable` maps a transaction ID to an `ActiveTransactionEntry`, which contains two crucial pieces of information:
1.  `status`: An enum indicating whether the transaction is `RUNNING`, `COMMITTING`, or `ABORTING`.
2.  `last_lsn`: The Log Sequence Number (LSN) of the most recent log record written by this transaction. This will be essential for the Undo phase, which needs to trace each loser's actions backward through the log.

Let's trace how BuzzDB's [`analysisPass` (lines 1446-1480)](#ch19-recoverymanager-analysispass-1444-1492) builds this table. It iterates through the log records one by one.

The logic is a direct translation of the transaction lifecycle:
-   A `BEGIN` record adds a new transaction to the ATT with status `RUNNING`.
-   An update record (like `INSERT`, `UPDATE`, or `DELETE`) or a Compensation Log Record (`CLR`) updates the transaction's `last_lsn` to the current record's LSN. This ensures the ATT always points to the latest action for each active transaction.
-   A `COMMIT` or `ABORT` record transitions the transaction's status in the ATT to `COMMITTING` or `ABORTING`, respectively. The transaction is not yet removed, because the work of making its commit durable (or its abort complete) might not be finished.
-   An `END` record is the final word. It signifies that all work for the transaction is complete and has been recorded. Upon seeing an `END` record, the `analysisPass` removes the transaction from the ATT entirely. It is no longer active and requires no further recovery action.

After the `for` loop has processed every log record up to the point of the crash, the `active_transaction_table` contains a definitive list of all loser transactions. Any transaction ID present in the table is a loser because its lifecycle was interrupted before an `END` record could be written to the log.

### Identifying Potentially Stale Data: The Dirty Page Table

The second critical question for the recovery manager is, "Which data pages on disk might be out of date?" A database's buffer manager uses a "steal" policy, meaning it can write a dirty page (a page modified by an uncommitted transaction) to disk at any time to make room in the buffer pool. It also uses a "no-force" policy, meaning it does not require all of a transaction's dirty pages to be written to disk at commit time. This combination is great for performance, but it creates a challenge for recovery.

At the moment of a crash, we don't know which dirty pages from the buffer pool had been successfully written to disk. A transaction could have updated a page, written a log record for that update, and then the system could have crashed before the buffer manager flushed that page to disk. The log contains the truth, but the page on disk might still hold the old, stale version of the data.

The Dirty Page Table (DPT) is the structure built during the Analysis pass to identify every page that *might* be in this state. It's a simple map from a `PageID` to an LSN. This LSN, called the `recLSN` (recovery LSN), is the LSN of the *first* log record encountered during analysis that modified the page.

The logic for building the DPT is handled in the second half of the [`analysisPass` (lines 1482-1487)](#ch19-recoverymanager-analysispass-1444-1492) loop.

For any log record that represents a physical change to a page (an update, insert, delete, or CLR), the code checks if that page is already in the DPT. If it is not, the page ID and the record's LSN are added to the table. If the page is already present, nothing happens.

This "add only if absent" logic is crucial. The DPT does not track the *last* update to a page; it tracks the *first* one seen during the analysis scan. Why? Because this `recLSN` represents the earliest point in the log where the on-disk version of the page could have diverged from the true state recorded in the log. To ensure we fix any potential inconsistency, we must start replaying changes from at least this point forward.

### Finding the Starting Line for Redo

At the end of the Analysis pass, the DPT contains a list of all pages that might have been dirty in the buffer pool at the time of the crash, along with the `recLSN` for each. This table directly dictates the starting point for the next phase of recovery.

The Redo phase must re-apply all logged changes for these dirty pages to ensure that the effects of all committed transactions (and even the uncommitted actions of loser transactions) are correctly reflected in the database. To guarantee it doesn't miss anything, the Redo pass must start its scan of the log at the smallest `recLSN` found across all entries in the DPT.

Let's say the final DPT looks like this:
-   Page 101: `recLSN` = 500
-   Page 23: `recLSN` = 250
-   Page 412: `recLSN` = 800

The Redo pass must begin its work at LSN 250. If it started later, say at LSN 500, it would miss the update to Page 23 recorded at LSN 250, potentially leaving the database in an inconsistent state. By starting at the minimum of all `recLSN`s, ARIES ensures that its "repeating history" phase is complete and correct.

Let's walk through a complete example. Imagine a crash occurs after the following sequence of log records has been written.

| LSN | Type | TxnID | PageID | Other Info |
| :-- | :--- | :---- | :----- | :--- |
| 10 | BEGIN | T1 | - | |
| 20 | UPDATE | T1 | P5 | |
| 30 | BEGIN | T2 | - | |
| 40 | UPDATE | T2 | P8 | |
| 50 | UPDATE | T1 | P5 | |
| 60 | COMMIT | T1 | - | |
| 70 | UPDATE | T2 | P5 | |
| 80 | END | T1 | - | |
| 90 | BEGIN | T3 | - | |
| 100 | UPDATE | T3 | P8 | |
| | **<-- CRASH -->** | | | |

The `analysisPass` method reads this log from LSN 10 to LSN 100. The table below traces the state of the ATT and DPT as each record is processed.

| LSN | Record | ATT State After Processing | DPT State After Processing | Notes |
| :-- | :--- | :--- | :--- | :--- |
| 10 | BEGIN T1 | `{T1: {RUNNING, 10}}` | `{}` | T1 is added to the ATT. |
| 20 | UPDATE T1, P5 | `{T1: {RUNNING, 20}}` | `{P5: 20}` | T1's `last_lsn` updated. P5 added to DPT with `recLSN` 20. |
| 30 | BEGIN T2 | `{T1: {RUNNING, 20}, T2: {RUNNING, 30}}` | `{P5: 20}` | T2 is added to the ATT. |
| 40 | UPDATE T2, P8 | `{T1: {RUNNING, 20}, T2: {RUNNING, 40}}` | `{P5: 20, P8: 40}` | T2's `last_lsn` updated. P8 added to DPT with `recLSN` 40. |
| 50 | UPDATE T1, P5 | `{T1: {RUNNING, 50}, T2: {RUNNING, 40}}` | `{P5: 20, P8: 40}` | T1's `last_lsn` updated. P5 is already in DPT, so no change. |
| 60 | COMMIT T1 | `{T1: {COMMITTING, 60}, T2: {RUNNING, 40}}` | `{P5: 20, P8: 40}` | T1's status changes to `COMMITTING`. |
| 70 | UPDATE T2, P5 | `{T1: {COMMITTING, 60}, T2: {RUNNING, 70}}` | `{P5: 20, P8: 40}` | T2's `last_lsn` updated. P5 is already in DPT. |
| 80 | END T1 | `{T2: {RUNNING, 70}}` | `{P5: 20, P8: 40}` | T1 is fully complete and removed from the ATT. |
| 90 | BEGIN T3 | `{T2: {RUNNING, 70}, T3: {RUNNING, 90}}` | `{P5: 20, P8: 40}` | T3 is added to the ATT. |
| 100 | UPDATE T3, P8 | `{T2: {RUNNING, 70}, T3: {RUNNING, 100}}` | `{P5: 20, P8: 40}` | T3's `last_lsn` updated. P8 is already in DPT. |

After scanning the entire log, the Analysis pass is complete. It has produced its final report:

-   **Final Active Transaction Table (ATT):**
    -   `T2: {status: RUNNING, last_lsn: 70}`
    -   `T3: {status: RUNNING, last_lsn: 100}`
-   **Final Dirty Page Table (DPT):**
    -   `P5: recLSN = 20`
    -   `P8: recLSN = 40`

From this, the recovery manager draws two immediate conclusions:
1.  **Loser Transactions:** T2 and T3 are the losers. They were active at the time of the crash and must be undone. T1 is a "winner" because its `END` record was found.
2.  **Redo Starting Point:** The Redo phase must begin its scan at the minimum `recLSN` in the DPT, which is `min(20, 40) = 20`.

The Analysis pass has successfully surveyed the scene. Without altering a single byte of the database itself, it has built a complete picture of the pre-crash state and formulated a precise plan for the subsequent phases. The stage is now set for the Redo pass to begin its work, armed with the knowledge of exactly where to start repeating history.

---

#### Check Your Understanding

1.  Consider a scenario where a checkpoint is completed at LSN 500. The Analysis pass begins scanning from that point. The log contains an `UPDATE` record for Page P99 at LSN 550 by transaction T5. Later, at LSN 650, another `UPDATE` record for Page P99 by transaction T6 is found. What will the `recLSN` for P99 be in the Dirty Page Table at the end of the Analysis pass? Why?
2.  A transaction T4 commits at LSN 800, and its `END` record is written at LSN 810. Another transaction T5 begins at LSN 750 and is still running when the system crashes at LSN 820. Which of these transactions, if any, will be present in the Active Transaction Table at the end of the Analysis pass?
3.  If the Dirty Page Table is empty at the end of the Analysis pass, what does this imply? Does the Redo phase need to run?

## The Redo Pass: Repeating History

The Analysis pass has given us a roadmap. We have a list of transactions that were active at the time of the crash (the Active Transaction Table, or ATT) and a list of pages in the buffer pool that might not have been written to disk (the Dirty Page Table, or DPT). The database on disk, however, remains in the same uncertain state it was in when the power went out. It's a jumble of writes from both completed and incomplete transactions. Some changes from transactions that logged a `COMMIT` record might be missing from their pages on disk, while some changes from transactions that never finished might have been flushed to disk by the buffer manager's `STEAL` policy.

Our goal is to bring the database to a consistent state from which we can begin the final Undo phase. What does "consistent" mean in this context? ARIES takes a simple and powerful approach called the "Repeating History Principle." Instead of trying to selectively apply only the changes from "winner" transactions, the Redo pass restores the database to the *exact state it was in at the moment of the crash*. This includes re-applying all logged operations since the last relevant checkpoint, even those from transactions that will eventually be rolled back.

This might seem counterintuitive. Why bother re-doing an update from a "loser" transaction, only to undo it later? The answer lies in algorithmic simplicity and correctness. By repeating history, we ensure that when the Undo pass begins, the pages on disk contain the necessary state for the rollback logic to work correctly. For example, if a loser transaction updated a record from value A to B, and that page was flushed to disk, the Undo pass needs to see value B on the page to correctly revert it to A. If we skipped the Redo pass, we couldn't be sure if the page on disk had A or B, making a consistent rollback impossible. The Redo pass guarantees that all logged changes are reflected, creating a perfect, predictable starting point for the final phase of recovery.

Source excerpts:

#### `RecoveryManager::redoPass` in `61-buzzdb.cpp:1615-1662` <a id="ch19-recoverymanager-redopass-1615-1662"></a>

Implements the Redo phase. It scans forward from the minimum recLSN, re-applying logged updates to pages if the pageLSN indicates the update is not already present, thus ensuring idempotency.

```cpp {1640,1647,1654,1659}
1615	    void redoPass(const std::vector<LogRecord>& records,
1616	                  const RecoveryAnalysis& analysis) {
1617	        LSN min_rec_lsn = 0;
1618	        for (const auto& [page_id, rec_lsn] : analysis.dirty_page_table) {
1619	            if (min_rec_lsn == 0 || rec_lsn < min_rec_lsn) {
1620	                min_rec_lsn = rec_lsn;
1621	            }
1622	        }
1623	
1624	        if (min_rec_lsn == 0) {
1625	            std::cout << "ARIES REDO: DPT is empty; no page redo needed."
1626	                      << std::endl;
1627	            return;
1628	        }
    ...
1636	        for (const auto& record : records) {
1637	            if (!shouldRedoRecord(record)) {
1638	                continue;
1639	            }
1640	            if (record.lsn < min_rec_lsn) {
1641	                skipped_by_dpt++;
1642	                continue;
1643	            }
1644	
1645	            examined++;
1646	            auto dirty_page = analysis.dirty_page_table.find(record.page_id);
1647	            if (dirty_page == analysis.dirty_page_table.end() ||
1648	                record.lsn < dirty_page->second) {
1649	                skipped_by_dpt++;
1650	                continue;
1651	            }
1652	
1653	            auto& page = buffer_manager.getPage(record.page_id);
1654	            if (page->getPageLSN() >= record.lsn) {
1655	                skipped_by_page_lsn++;
1656	                continue;
1657	            }
1658	
1659	            applyRedo(record);
1660	            printRedoAction(record);
1661	            applied++;
1662	        }
```

#### `RecoveryManager::applyRecordToPage` in `61-buzzdb.cpp:1806-1832` <a id="ch19-recoverymanager-applyrecordtopag-1806-1832"></a>

The physical implementation of applying a log record's changes (both regular updates and CLRs) to a slotted page in the buffer pool and updating the page's pageLSN.

```cpp {1812-1814,1820,1831}
1806	    void applyRecordToPage(const LogRecord& record) {
1807	        auto& page = buffer_manager.getPage(record.page_id);
1808	        if (page->getTableId() != record.table_id) {
1809	            throw std::runtime_error("WAL redo page ownership mismatch.");
1810	        }
1811	
1812	        if (record.type == LogRecordType::CLR) {
1813	            if (record.undo_type == LogRecordType::INSERT) {
1814	                page->deleteTuple(record.slot_id);
1815	            } else if (!record.after_tuple ||
1816	                       !page->putTupleAtSlot(record.slot_id,
1817	                                             record.after_tuple->clone())) {
1818	                throw std::runtime_error("Unable to redo CLR operation.");
1819	            }
1820	            page->setPageLSN(std::max(page->getPageLSN(), record.lsn));
1821	            return;
1822	        }
1823	
1824	        if (record.type == LogRecordType::DELETE) {
1825	            page->deleteTuple(record.slot_id);
1826	        } else if (!record.after_tuple ||
1827	                   !page->putTupleAtSlot(record.slot_id,
1828	                                         record.after_tuple->clone())) {
1829	            throw std::runtime_error("Unable to redo WAL operation.");
1830	        }
1831	        page->setPageLSN(std::max(page->getPageLSN(), record.lsn));
1832	    }
```

#### `main` in `61-buzzdb.cpp:3722-3743` <a id="ch19-main-3722-3743"></a>

The driver program that simulates a series of transactions, crashes, and restarts. This provides concrete, runnable examples of ARIES recovery in various scenarios, including crashes during aborts and before commits.

```cpp {3723,3732,3739}
3722	            std::cout << "\nTxn 3: hold 1B and 2B, force COMMIT log, then crash before END.\n";
3723	            db.crashAt(CrashPoint::AFTER_COMMIT_LOG_FORCE);
3724	            db.executeStatementsAndQueries({
3725	                "BEGIN",
3726	                "UPDATE seats SET status = held WHERE seat_no = 1B",
3727	                "UPDATE seats SET customer = zhang WHERE seat_no = 1B",
3728	                "INSERT INTO holds VALUES (1, 2, zhang, open)",
3729	                "UPDATE seats SET status = held WHERE seat_no = 2B",
3730	                "UPDATE seats SET customer = nguyen WHERE seat_no = 2B",
3731	                "INSERT INTO holds VALUES (2, 6, nguyen, open)",
3732	                "COMMIT",
3733	            });
3734	        } catch (const std::runtime_error& crash) {
3735	            std::cout << crash.what() << std::endl;
3736	        }
3737	    }
3738	
3739	    std::cout << "\nRestart after crash 3: finish COMMITTING txn, then run loser insert/delete/update work.\n";
3740	    {
3741	        BuzzDB db;
3742	
3743	        try {
```

### The 'Repeating History' Philosophy

The core of the Redo phase is a single, forward scan through the log. It starts not from the beginning of the log, but from the oldest update that might be missing from disk. The Analysis pass provides this starting point by finding the smallest `recLSN` (recovery LSN) in the Dirty Page Table. The `recLSN` for a given page is the Log Sequence Number (LSN) of the first log record that made the page dirty after it was last written to disk. Any log record with an LSN older than the minimum `recLSN` must correspond to a change on a page that was successfully flushed to disk before the crash. Therefore, we can safely ignore that portion of the log for the Redo pass.

As BuzzDB scans forward from this `min_rec_lsn`, it examines every update-type log record (`UPDATE`, `INSERT`, `DELETE`, and their undo counterparts, `CLR`s) and decides whether to re-apply its change. This decision is governed by a sequence of three critical checks. For a given log record to be redone, all three of the following conditions must be true:

1.  **The affected page must be in the Dirty Page Table.** If a page isn't in the DPT, it means the buffer manager had successfully written it to disk at some point after it was last modified and before the crash. All changes described in log records up to that point are guaranteed to be on disk, so there is nothing to redo for that page.
2.  **The log record's LSN must be greater than or equal to the page's `recLSN` from the DPT.** The `recLSN` marks the start of a sequence of changes to a page that may not be on disk. Any log record affecting that page but having an LSN *older* than its `recLSN` belongs to a previous "era" of the page's life, one that was already safely persisted. We only need to concern ourselves with changes that occurred since the page was last known to be clean.
3.  **The log record's LSN must be greater than the `pageLSN` stored on the physical page itself.** This is the most important check. Every data page on disk stores the LSN of the last update that was applied to it. If the LSN of the log record we are considering is not strictly greater than the LSN on the page, it means the update represented by this log record (or an even more recent one) has already been successfully written to disk. The change is already there; re-applying it would be redundant and potentially incorrect.

Only if a log record and its corresponding page pass all three of these tests does the recovery manager re-apply the update. This three-gate process ensures that the Redo pass is both efficient—skipping unnecessary work—and correct, bringing the database precisely to its state at the time of the crash.

### The Redo Algorithm: A Forward Scan

The `redoPass` method in BuzzDB's `RecoveryManager` orchestrates this forward scan. The implementation begins by calculating the starting point, [`min_rec_lsn` (lines 1617-1628)](#ch19-recoverymanager-redopass-1615-1662), from the DPT constructed during analysis.

If the DPT is empty, it means every dirty page was successfully flushed before the crash, so no redo work is necessary. Otherwise, the scan begins. The main loop iterates through the log records, applying the three conditions we just discussed.

Let's trace the logic for a single log record inside the loop (see [`redoPass`, lines 1636-1661](#ch19-recoverymanager-redopass-1615-1662)).

The code mirrors the three conditions precisely.
-   The first `if` statement (`record.lsn < min_rec_lsn`) is a bulk optimization based on the second condition.
-   The check `dirty_page == analysis.dirty_page_table.end()` implements the first condition (is the page in the DPT?).
-   The check `record.lsn < dirty_page->second` implements the second condition (is the record's LSN recent enough?).
-   Finally, `page->getPageLSN() >= record.lsn` implements the third, crucial condition that guarantees correctness even if recovery itself is interrupted.

The following flowchart visualizes this decision-making process for each update record encountered during the Redo scan.

```
      +---------------------------------+
      | For each update log record      |
      | where LSN >= min_rec_lsn        |
      +----------------+----------------+
                       |
                       v
      +---------------------------------+
      | Is affected page P in the       |
      | Dirty Page Table (DPT)?         |
      +----------------+----------------+
            | Yes            | No
            v                v
+---------------------------+      +----------+
| Is record.LSN >=          |      |   Skip   |
| DPT entry for P (recLSN)? |      | (Change  |
+-----------+---------------+      | is on    |
            | Yes           | No   | disk)    |
            v               v      +----------+
+---------------------------+      +----------+
| Fetch page P from buffer  |      |   Skip   |
| pool (loading from disk). |      | (Obsolete|
| Is record.LSN > P.pageLSN?|      | update)  |
+-----------+---------------+      +----------+
            | Yes           | No
            v               v
+---------------------------+      +----------+
| Apply change to page P.   |      |   Skip   |
| Set P.pageLSN = record.LSN|      | (Update  |
+---------------------------+      | already  |
                                   | present) |
                                   +----------+
```

This structured filtering is the engine of the Redo phase. It efficiently sifts through the log, ignoring changes that are already durable and replaying only those that are necessary to restore the database to its pre-crash state.

### Idempotency and the `pageLSN` Check

Of the three conditions for redoing an update, the third—comparing the record's LSN to the `pageLSN` on the page itself—is the most vital for ensuring the robustness of the recovery process. This check makes the redo operation **idempotent**. An idempotent operation is one that can be performed multiple times without changing the result beyond the initial application. In the context of database recovery, this means we can try to redo the same logged update over and over, and it will only have an effect the first time.

Why is this property so critical? Because the database system could crash *at any time*, including in the middle of a recovery attempt. Let's consider a scenario to see what could go wrong without this check.

Suppose we have the following state:
-   **Log:** LSN 500: `UPDATE seats SET status = 'held' WHERE seat_no = '1A'` (affects Page 10)
-   **Disk:** Page 10 has a `pageLSN` of 450.
-   **DPT:** Contains an entry for Page 10 with `recLSN` = 480.

Now, we start recovery.
1.  **Recovery Attempt 1:** The `redoPass` begins. It encounters LSN 500.
    -   Is Page 10 in the DPT? Yes.
    -   Is `500 >= 480`? Yes.
    -   The system fetches Page 10. Let's imagine there is no `pageLSN` check. The system applies the update, changing the status to `'held'`. The page is now modified in the buffer pool.
2.  **CRASH!** A second crash occurs before the newly modified Page 10 is flushed from the buffer pool back to disk.
3.  **Recovery Attempt 2:** The system reboots. The Analysis pass runs again, producing the exact same DPT as before, since the state on disk hasn't changed. The `redoPass` begins again.
    -   It encounters LSN 500 again.
    -   Is Page 10 in the DPT? Yes.
    -   Is `500 >= 480`? Yes.
    -   Without the `pageLSN` check, the system would blindly apply the update *again*. For a simple `UPDATE`, this might be harmless. But what if the operation was an `INSERT`? We would be attempting to insert the same row a second time, leading to a duplicate record or a primary key violation. The database state would become corrupt.

Now, let's replay the scenario with BuzzDB's `pageLSN` check in place.

1.  **Recovery Attempt 1:** The `redoPass` encounters LSN 500.
    -   Is Page 10 in the DPT? Yes.
    -   Is `500 >= 480`? Yes.
    -   The system fetches Page 10 from disk. Its `pageLSN` is 450.
    -   Is `500 > 450`? Yes. The check passes.
    -   The system applies the update and, crucially, **updates the `pageLSN` on the in-memory copy of Page 10 to 500.**
2.  **CRASH!** The second crash occurs. Two possibilities exist:
    -   **Case A: The updated Page 10 was NOT flushed to disk.** The page on disk still has `pageLSN` = 450.
    -   **Case B: The updated Page 10 WAS flushed to disk.** The page on disk now has `pageLSN` = 500.

3.  **Recovery Attempt 2:** The system reboots and starts the `redoPass` again.
    -   **In Case A:** The system fetches Page 10 (`pageLSN`=450). The check `500 > 450` passes, and the update is correctly re-applied. The result is the same as in the first attempt.
    -   **In Case B:** The system fetches Page 10 (`pageLSN`=500). The check `500 > 500` is **false**. The `continue` statement in `redoPass` is executed, and the update is skipped.

In both cases, the outcome is correct. The `pageLSN` acts as a high-water mark on the page itself, allowing the recovery process to pick up exactly where it left off. This idempotency is a cornerstone of ARIES, making the algorithm resilient to failures during the recovery process itself.

### Applying the Change

When a log record passes all three redo conditions, the `redoPass` calls `applyRedo`, which in turn calls `applyRecordToPage`. This method is where the logical decision to "repeat history" becomes a physical reality. It directly manipulates the page data in the buffer pool based on the information stored in the log record ([lines 1806-1831](#ch19-recoverymanager-applyrecordtopag-1806-1832)).

The logic is straightforward. The method retrieves the target page from the buffer manager. For an `INSERT` or `UPDATE` record, it uses the "after-image" (`after_tuple`) stored in the log record to write the new version of the tuple into the correct slot on the page. For a `DELETE`, it removes the tuple from the specified slot. The logic for Compensation Log Records (CLRs) is similar but represents the *redo* of an *undo* operation, which we will explore in the next section.

The most important line in this function, however, is the very last one:
`page->setPageLSN(std::max(page->getPageLSN(), record.lsn));`

After the page's contents have been physically modified, its `pageLSN` is updated to match the LSN of the log record that just described the change. This action "stamps" the page with the timestamp of its new state. This stamp is what the idempotency check in `redoPass` relies upon in future recovery attempts. The use of `std::max` is a defensive programming practice, ensuring the `pageLSN` never moves backward, even in unforeseen edge cases.

By the time the `redoPass` has scanned to the end of the log, the state of the pages in the buffer pool (and any that were flushed to disk during redo) perfectly mirrors the state of the database at the instant of the crash. Winner transactions may have their durable `COMMIT` records in the log, but their data changes are now guaranteed to be applied to the pages. Loser transactions that were in-flight also have their changes applied. The stage is now set for the final act of recovery: the Undo pass, which will use this restored state to selectively roll back the losers, finally bringing the database to a consistent and durable state.

---

### Check Your Understanding

1.  **The "Repeating History" Principle:** A colleague argues that the Redo pass is inefficient because it re-applies changes from transactions that are known to be "losers" and will be rolled back anyway. Explain why this approach is essential for the correctness of the ARIES algorithm.
2.  **Tracing Redo Logic:** Consider the following state at the start of recovery:
    -   **Log:**
        -   LSN 100: `T1 UPDATE P5 ...`
        -   LSN 110: `T2 UPDATE P6 ...`
        -   LSN 120: `T1 UPDATE P5 ...`
        -   LSN 130: `T3 UPDATE P7 ...`
    -   **Dirty Page Table (DPT):**
        -   `P5: recLSN = 100`
        -   `P6: recLSN = 110`
    -   **Page LSNs on Disk:**
        -   `P5.pageLSN = 100`
        -   `P6.pageLSN = 90`
        -   `P7.pageLSN = 125`

    For each of the four log records, determine whether its update will be redone. Explain your reasoning for each one based on the three conditions.
3.  **The Role of `pageLSN`:** What would be the specific risk if the line `page->setPageLSN(...)` were accidentally removed from the `applyRecordToPage` method? Describe a sequence of events (including a crash during recovery) that would lead to database corruption.

## The Undo Pass: Rolling Back Losers

The Redo pass has brought our database to a very specific state: it reflects the precise moment of the crash. Every change described in the log, up to the last record written before the system failed, has been reapplied to the pages on disk. This is a crucial step toward consistency, but it is not the final one. The state on disk now includes modifications from *all* transactions, including those that had not yet committed. If a transaction was halfway through updating a customer's address when the power failed, the Redo pass diligently re-applied that partial update.

This leaves us with a violation of one of our core transactional guarantees: atomicity. A transaction must either complete all its work and commit, or it must have no effect on the database at all. The Redo pass, by design, repeats history blindly, leaving us with the remnants of these incomplete, or "loser," transactions. Their partial work is now durable on disk, and we must remove it.

The Undo pass is the final phase of ARIES recovery, designed to restore atomicity. Its mission is simple in principle: for every loser transaction identified during the Analysis phase, the Undo pass must systematically reverse every single one of its operations. It is a process of selective erasure, of turning back the clock for only those transactions that failed to reach a commit point. When the Undo pass is complete, the database will be in a state as if the loser transactions had never begun, finally fulfilling the all-or-nothing promise of atomicity.

Source excerpts:

#### `RecoveryManager::undoPass` in `61-buzzdb.cpp:1671-1747` <a id="ch19-recoverymanager-undopass-1671-1747"></a>

Implements the Undo phase. It identifies loser transactions from the analysis results and rolls them back by following prevLSN chains, writing Compensation Log Records (CLRs) for each undo action.

```cpp {1726-1728,1734,1737-1739,1744-1745}
1671	    void undoPass(const std::vector<LogRecord>& records,
1672	                  const RecoveryAnalysis& analysis) {
    ...
1714	        while (!to_undo.empty()) {
1715	            auto next = std::prev(to_undo.end());
1716	            LSN lsn = next->first;
1717	            int txn_id = next->second;
1718	            to_undo.erase(next);
1719	
1720	            auto record_it = by_lsn.find(lsn);
1721	            if (record_it == by_lsn.end()) {
1722	                throw std::runtime_error("Missing log record in toUndo set.");
1723	            }
1724	
1725	            const auto& record = *record_it->second;
1726	            if (record.type == LogRecordType::CLR) {
1727	                if (record.undo_next_lsn != 0) {
1728	                    to_undo[record.undo_next_lsn] = txn_id;
1729	                }
1730	                continue;
1731	            }
1732	
1733	            if (isTupleChangeRecord(record.type)) {
1734	                LogRecord clr = makeClrRecord(txn_id,
1735	                                              last_lsn_by_txn[txn_id],
1736	                                              record);
1737	                LSN clr_lsn = log_manager.append(clr);
1738	                last_lsn_by_txn[txn_id] = clr_lsn;
1739	                applyRedo(clr);
1740	                printClrAction(clr, "restart undo");
1741	                applied++;
1742	            }
1743	
1744	            if (record.prev_lsn != 0) {
1745	                to_undo[record.prev_lsn] = txn_id;
1746	            }
1747	        }
```

#### `RecoveryManager::makeClrRecord` in `61-buzzdb.cpp:1778-1799` <a id="ch19-recoverymanager-makeclrrecord-1778-1799"></a>

A helper function that constructs a Compensation Log Record (CLR). It shows how a CLR captures the information needed to undo an operation and links to the next record to be undone via undo_next_lsn.

```cpp {1785-1788,1796}
1778	    LogRecord makeClrRecord(int txn_id,
1779	                            LSN prev_lsn,
1780	                            const LogRecord& undone_record) {
1781	        if (!isTupleChangeRecord(undone_record.type)) {
1782	            throw std::runtime_error("CLR requested for non-update log record.");
1783	        }
1784	
1785	        LogRecord clr{LogRecordType::CLR, txn_id};
1786	        clr.prev_lsn = prev_lsn;
1787	        clr.undo_next_lsn = undone_record.prev_lsn;
1788	        clr.undo_type = undone_record.type;
1789	        clr.table_id = undone_record.table_id;
1790	        clr.page_id = undone_record.page_id;
1791	        clr.slot_id = undone_record.slot_id;
1792	        if (undone_record.type != LogRecordType::INSERT) {
1793	            if (!undone_record.before_tuple) {
1794	                throw std::runtime_error("Cannot build CLR without before image.");
1795	            }
1796	            clr.after_tuple = undone_record.before_tuple->clone();
1797	        }
1798	        return clr;
1799	    }
```

See [`LogRecord` (lines 687-699)](#ch19-struct-logrecord-687-701).

#### `main` in `61-buzzdb.cpp:3744-3771` <a id="ch19-main-3744-3771"></a>

The driver program that simulates a series of transactions, crashes, and restarts. This provides concrete, runnable examples of ARIES recovery in various scenarios, including crashes during aborts and before commits.

```cpp {3753-3754,3763}
3744	            std::cout << "\nTxn 4: dirty seat and hold pages, then crash before COMMIT.\n";
3745	            db.executeStatementsAndQueries({
3746	                "BEGIN",
3747	                "UPDATE seats SET status = held WHERE seat_no = 1C",
3748	                "UPDATE seats SET customer = patel WHERE seat_no = 1C",
3749	                "INSERT INTO holds VALUES (3, 3, patel, open)",
3750	                "DELETE FROM holds WHERE id = 1",
3751	                "UPDATE seats SET status = held WHERE seat_no = 2C",
3752	            });
3753	            std::cout << "Crash point: txn 4 has loser UPDATE, INSERT, and DELETE records; STEAL flushes one uncommitted page before COMMIT.\n";
3754	            db.crashAt(CrashPoint::AFTER_STEAL_PAGE_FLUSH);
3755	            db.executeStatementsAndQueries({
3756	                "UPDATE seats SET customer = lee WHERE seat_no = 2C",
3757	            });
3758	        } catch (const std::runtime_error& crash) {
3759	            std::cout << crash.what() << std::endl;
3760	        }
3761	    }
3762	
3763	    std::cout << "\nRestart after crash 4: redo history, undo loser, and check tables.\n";
3764	    {
3765	        BuzzDB db;
3766	        db.executeStatementsAndQueries({
3767	            "SELECT {*} FROM seats",
3768	            "SELECT {*} FROM holds",
3769	        });
3770	        checkBookingInvariant(db);
3771	    }
```

### The Goal of Undo: Enforcing Atomicity

The Analysis phase left us with a critical data structure: the Active Transaction Table (ATT). This table lists every transaction that was in progress at the time of the crash. Our first task in the Undo phase is to look at this list and decide which transactions are "winners" and which are "losers."

A winner is a transaction that successfully reached its commit point. In ARIES, this is signified by a `COMMIT` record in the log. Even if the system crashed before the final `END` record was written, the presence of the `COMMIT` record is a binding contract. The transaction's work must be permanent. The Redo pass already ensured this. During the Undo pass, we simply need to tidy up by writing the missing `END` record, as seen in BuzzDB's `undoPass`:

```cpp
if (entry.status == RecoveryAnalysis::TxnStatus::COMMITTING) {
    LSN end_lsn = appendRecoveryRecord(txn_id,
                                       LogRecordType::END,
                                       entry.last_lsn);
    // ...
    continue;
}
```
This handles transactions like Txn 3 in our `main` driver, which successfully wrote its `COMMIT` record but crashed before it could write its `END` record. Recovery ensures its story is properly concluded.

A loser is any transaction in the ATT that is not a winner. These are transactions that were still `RUNNING` or had already begun to `ABORT` but had not finished. Their work is incomplete and must be erased from the database. The Undo phase is responsible for rolling back every loser transaction. For any loser that was still in a `RUNNING` state, the first step is to formalize its fate by writing an [`ABORT` (lines 1699-1703)](#ch19-recoverymanager-undopass-1671-1756) record to the log. This ensures that even if another crash occurs, future recovery cycles will know this transaction is unequivocally a loser.

This logic handles cases like Txn 4, which was actively modifying data when the system crashed without a `COMMIT` or `ABORT` decision. Recovery makes the decision for it: it must be rolled back.

With winners formally ended and losers formally aborted, the main work of the Undo pass can begin. The goal is to find every single data modification made by every loser and reverse it, processing their actions in the reverse order they were originally performed.

### The Backward Pass: Following `prevLSN` Chains

To undo a transaction, we must process its log records backward, from the last operation it performed to its first. A naive approach might be to scan the entire log file from end to beginning, picking out records belonging to loser transactions. This would be tremendously inefficient, forcing the recovery manager to read and discard countless records from committed transactions.

ARIES avoids this with a simple and elegant mechanism: the `prev_lsn` field. As we saw when building our `LogManager`, every log record contains a pointer, [`prev_lsn` (lines 687-691)](#ch19-struct-logrecord-687-701), to the LSN of the *previous* log record generated by the *same transaction*.

This `prev_lsn` field effectively turns the log into a collection of intertwined, backward-pointing linked lists, one for each transaction.

```
Log on Disk (LSNs grow to the right)
-------------------------------------------------------------------------------------->
LSN: 100   110   120   130   140   150   160   170   180
Txn: T1    T2    T1    T2    T3    T1    T2    T3    T1
...   ...   ...   ...   ...   ...   ...   ...   ...   ...
prev: 0     0    100   110    0    120   130   140   150
      ^           ^           ^           ^           ^
      |___________|___________|___________|___________|  (T1's prev_lsn chain)

            ^           ^           ^
            |___________|___________|                    (T2's prev_lsn chain)
```

To undo a loser transaction, we don't need to scan the whole log. We just need a starting point: the LSN of its last record. The Analysis phase provides this in the `last_lsn` field of each ATT entry. From there, we can simply follow the `prev_lsn` pointers backward, hopping from record to record for that specific transaction, completely ignoring the records of other transactions interleaved between them.

BuzzDB's `undoPass` implements this backward traversal. It begins by creating a worklist, `to_undo`, which is a map from LSNs to transaction IDs. This map is seeded with the [`last_lsn` (lines 1677-1710)](#ch19-recoverymanager-undopass-1671-1756) of every identified loser transaction.

The `undoPass` then enters its main loop, which continues as long as the `to_undo` worklist is not empty. In each iteration, it processes the record with the largest LSN in the set. This ensures that operations are undone in strict reverse chronological order across all loser transactions ([lines 1714-1745](#ch19-recoverymanager-undopass-1671-1747)).

Inside the loop, after processing a record, the code checks if that record has a valid `prev_lsn`. If it does, that `prev_lsn` is added to the `to_undo` worklist. This is how the recovery manager traverses the linked list backward, ensuring that every record in the loser's chain will eventually be visited and undone.

### Compensation Log Records (CLRs): Logging the Undo

Following the `prev_lsn` chain tells us *what* to undo. The next question is *how* to undo it. The most direct approach would be to read the "before image" from an `UPDATE` record and write it back to the page, or to delete a tuple that was inserted. This seems simple enough, but it hides a critical flaw. What happens if the system crashes again, right in the middle of the Undo pass?

Imagine a loser transaction inserted a row. During recovery, the Undo pass deletes that row. Before it can finish rolling back the rest of the transaction, the power fails again. When the system restarts, a new ARIES recovery cycle begins. The Analysis phase will run again. The Redo pass will run again, dutifully re-inserting the row. The Undo pass will start again, and it will try to delete the row a second time. At best this is inefficient; at worst, it could lead to errors if the undo operation is not idempotent. More importantly, the system has no memory of the progress it made during the first, interrupted Undo pass.

The ARIES solution to this is profound: **if an action is important enough to affect the durable state of the database, that action must be logged.** This applies to undoing an operation just as much as it applies to performing it in the first place.

When the Undo pass reverses an operation, it does not do so silently. Instead, it writes a new, special log record called a **Compensation Log Record (CLR)**. A CLR is a log record that describes an undo action. For example, if the original record was an `UPDATE` that changed a value from 'A' to 'B', the corresponding CLR will describe an `UPDATE` that changes the value from 'B' back to 'A'.

By writing a CLR, the undo action itself becomes a durable part of the log. If a crash happens after the CLR is written but before the Undo pass completes, the next recovery cycle will see the CLR during the Redo pass. It will redo the CLR's action, ensuring the undo is applied. The system doesn't need to remember what it was doing; the log tells it exactly what happened, including the partial rollback. This makes the entire recovery process, including the Undo phase, restartable and robust against repeated failures.

In BuzzDB, this logic is clear in the main undo loop (see [`undoPass`, lines 1733-1739](#ch19-recoverymanager-undopass-1671-1747)).

For every data-modifying record it encounters in its backward scan, the `undoPass` first constructs and appends a CLR, making the undo action durable. Only then does it apply the change to the page in memory using the `applyRedo` function. This highlights a key ARIES principle: undo is a logical operation whose physical implementation is to write a CLR and then *redo* the action described in the CLR.

### The Structure and Power of a CLR

A Compensation Log Record is more than just a reversed update. It contains a crucial piece of information that makes the restartable undo process efficient. Let's examine how BuzzDB constructs a CLR in the [`makeClrRecord` (lines 1778-1798)](#ch19-recoverymanager-makeclrrecord-1778-1799) helper function.

This function reveals the anatomy of a CLR:
1.  **`type`**: The record type is explicitly set to `CLR`.
2.  **`prev_lsn`**: Like any other log record, the CLR is linked into its transaction's `prev_lsn` chain. This maintains the integrity of the transaction's history.
3.  **Payload**: The "after image" of the CLR is a copy of the "before image" of the record being undone (`undone_record`). This is the data that will be written to the page to reverse the original change. For an `INSERT`, there is no "before image," so the undo action is a deletion, which doesn't require a tuple payload in the CLR itself.
4.  **`undo_next_lsn`**: This is the most important field for making recovery restartable. The CLR captures the `prev_lsn` of the record it is compensating for. This field essentially says: "I have now taken care of the operation at `undone_record.lsn`. The next operation for this transaction that needs to be undone is located at `undone_record.prev_lsn`."

This `undo_next_lsn` pointer allows the Undo pass to skip over work that has already been compensated. When the backward scan encounters a CLR, it knows that the original operation has already been undone. Instead of trying to undo it again, it simply uses the [`undo_next_lsn` (lines 1725-1730)](#ch19-recoverymanager-undopass-1671-1747) from the CLR to find the next point in the chain that requires attention.

If the record being processed is a CLR, the code doesn't generate another CLR. It extracts the `undo_next_lsn` and adds it to the worklist, effectively jumping over the already-undone record and continuing the rollback from the correct point.

#### Worked Example: A Crash During an Abort

The power of CLRs and the `undo_next_lsn` pointer is best illustrated by a crash during the Undo phase itself. The `main` driver in BuzzDB simulates this exact scenario.

Consider Txn 2, which performs four updates and then aborts. In [`main` (lines 3702-3711)](#ch19-main-3702-3711), we set a crash point just after the first CLR is written during the abort.

Let's trace the events:
1.  **Normal Operation:** Txn 2 executes, generating log records for its four updates (LSNs 100, 110, 120, 130) and an `ABORT` record (LSN 140).
2.  **Abort Processing (Undo Pass):** The `ABORT` command triggers the Undo pass.
    -   The worklist `to_undo` starts with the transaction's last record before the abort: `{130: 2}`.
    -   The loop processes LSN 130. It's an `UPDATE`.
    -   A CLR is generated. Let's call it CLR_A, at LSN 150.
        -   `CLR_A.prev_lsn` is set to 140 (the LSN of the `ABORT` record).
        -   `CLR_A.undo_next_lsn` is set to `Record(130).prev_lsn`, which is 120.
        -   The payload of CLR_A reverses the update at LSN 130.
    -   CLR_A is written to the log. The change is applied to the page for seat 2A.
3.  **CRASH!** The system fails as configured by `AFTER_FIRST_CLR_DURING_ABORT`.

Now, the system restarts.

4.  **Restart: Analysis Phase:** The log is scanned. The ATT is rebuilt. Txn 2 is found, and its status is `ABORTING`. Its `last_lsn` is 150 (the LSN of the CLR).
5.  **Restart: Redo Phase:** The log is scanned forward from the earliest `recLSN` in the DPT.
    -   The original updates at LSNs 100, 110, 120, and 130 are redone if necessary.
    -   The `ABORT` record at LSN 140 is processed (it has no effect on pages).
    -   **Crucially, CLR_A at LSN 150 is redone.** Its payload is applied to the page for seat 2A, ensuring that the first undo action is durably restored. The database is now in the exact state it was in at the moment of the second crash.
6.  **Restart: Undo Phase:**
    -   The worklist `to_undo` is seeded with the `last_lsn` of loser Txn 2: `{150: 2}`.
    -   The loop processes LSN 150. The code checks its type: `if (record.type == LogRecordType::CLR)`. This is true!
    -   The `if` block executes. It retrieves `record.undo_next_lsn`, which is 120, and adds it to the worklist: `to_undo[120] = 2`.
    -   The `continue` statement is executed. The loop proceeds to its next iteration.
    -   The worklist now contains `{120: 2}`. The loop processes LSN 120. This is a regular `UPDATE` record. A new CLR (CLR_B, at LSN 160) is generated, its `undo_next_lsn` pointing to 110. The process continues until the entire transaction is rolled back.

The `undo_next_lsn` pointer allowed the recovery to seamlessly pick up where it left off. It didn't re-undo the operation at LSN 130. It used the information in the CLR to jump directly to the next piece of work, LSN 120. This makes the Undo phase idempotent and highly efficient, even in the face of repeated crashes.

### Completing the Rollback

The backward traversal for a loser transaction continues until the `prev_lsn` chain is exhausted (i.e., a record with a `prev_lsn` of 0 is processed). At this point, every operation performed by the transaction has been compensated for by a corresponding CLR. The transaction has been completely erased from the database state.

The final step is to officially close the book on the transaction. Just as a committed transaction needs an `END` record, an aborted and fully rolled-back transaction also gets an `END` record. This signals to any future Analysis pass that this transaction is finished and requires no further recovery action.

BuzzDB's [`undoPass` (lines 1749-1756)](#ch19-recoverymanager-undopass-1671-1756) performs this final bookkeeping step in a loop after the main `while` loop has completed.

For each loser transaction that was processed, an `END` record is appended to the log, linked to the LSN of the last CLR written on its behalf. With this, the transaction's lifecycle is complete. It is now a permanent part of the historical log, but its effects on the primary database have been nullified, perfectly preserving the principle of atomicity. The database is now in a consistent state, ready to resume normal operation.

---

### Check Your Understanding

1.  **The Role of the CLR:** What would go wrong if the Undo pass simply modified pages to reverse operations but did not write Compensation Log Records? Describe a specific sequence of events involving a crash that would lead to an incorrect database state.
2.  **Dueling Pointers:** A CLR in BuzzDB contains both a `prev_lsn` and an `undo_next_lsn`. Explain the distinct purpose of each field. Why are both necessary for a correct and restartable Undo phase?
3.  **Redoing an Undo:** In the `undoPass` loop, after a CLR is written to the log, the code calls `applyRedo(clr)`. Why is the function named `applyRedo` and not `applyUndo`? What fundamental ARIES principle does this naming reflect?

## ARIES in Action: A Complete Recovery Scenario

The previous sections have dissected the three phases of ARIES recovery—Analysis, Redo, and Undo—as individual algorithms. While this separation is useful for understanding their distinct responsibilities, the true power of ARIES lies in how these phases cooperate to restore a consistent database state after any kind of failure. A crash is a chaotic event, leaving the database with a jumble of committed and uncommitted data, some of which may have been written to disk while other parts vanished with the contents of volatile memory.

To see how the three passes work in concert, we will trace a complete recovery process from start to finish. We will use the final, most complex crash scenario from BuzzDB's `main` function as our case study. This scenario is designed to exercise every part of the recovery logic. It involves a "winner" transaction that has successfully committed and a "loser" transaction that was active at the time of the crash. Complicating matters, the loser had already modified several pages, and thanks to a `STEAL` buffer management policy, one of its uncommitted changes was flushed to disk before the failure.

This situation represents a significant challenge for any recovery algorithm. The system must ensure that all of the winner's changes are durable, while simultaneously guaranteeing that every single change made by the loser is completely erased, including the one that prematurely made it to disk. As we will see, the methodical progression from Analysis to Redo to Undo handles this complex state with precision, leaving the database correct and ready for new work.

Source excerpts:

#### `RecoveryManager::recover` in `61-buzzdb.cpp:1135-1162` <a id="ch19-recoverymanager-recover-1135-1162"></a>

The top-level recovery method that orchestrates the three ARIES passes: Analysis, Redo, and Undo. This is the entry point for the entire recovery process.

```cpp {1145,1160-1161}
1135	    void recover() {
1136	        if (!logExists()) {
1137	            if (databaseHasExistingPages()) {
1138	                throwInconsistentDatabase("missing WAL file");
1139	            }
1140	            initializeEmpty();
1141	            return;
1142	        }
1143	
1144	        auto records = log_manager.readAll();
1145	        auto analysis = analysisPass(records);
1146	        next_txn_id = std::max(next_txn_id, analysis.next_txn_id);
1147	        std::cout << "ARIES analysis: "
1148	                  << countCommittedTransactions(records)
1149	                  << " committed transaction(s), "
1150	                  << countLoserTransactions(analysis)
1151	                  << " loser transaction(s), "
1152	                  << records.size()
1153	                  << " log record(s), "
1154	                  << countRedoRecords(records)
1155	                  << " redo record(s), "
1156	                  << countUndoRecords(records, analysis)
1157	                  << " undo record(s)." << std::endl;
1158	        printActiveTransactionTable(analysis);
1159	        printDirtyPageTable(analysis);
1160	        redoPass(records, analysis);
1161	        undoPass(records, analysis);
1162	    }
```

#### `main` in `61-buzzdb.cpp:3702-3711` <a id="ch19-main-3702-3711"></a>

The second crash interrupts the abort after the first compensation log record. The other crash points appear in the earlier transaction traces.

```cpp {3703}
3702	            std::cout << "\nTxn 2: dirty two seat pages, force ABORT and first CLR, then crash before END.\n";
3703	            db.crashAt(CrashPoint::AFTER_FIRST_CLR_DURING_ABORT);
3704	            db.executeStatementsAndQueries({
3705	                "BEGIN",
3706	                "UPDATE seats SET status = held WHERE seat_no = 1A",
3707	                "UPDATE seats SET customer = garcia WHERE seat_no = 1A",
3708	                "UPDATE seats SET status = held WHERE seat_no = 2A",
3709	                "UPDATE seats SET customer = garcia WHERE seat_no = 2A",
3710	                "ABORT",
3711	            });
```

See [`analysisPass` (lines 1444-1492)](#ch19-recoverymanager-analysispass-1444-1492).

#### `RecoveryManager::redoPass` in `61-buzzdb.cpp:1664-1669` <a id="ch19-recoverymanager-redopass-1664-1669"></a>

The final counters tell us how many records were skipped and how many changes actually had to be replayed.

```cpp {1664-1668}
1664	        std::cout << "ARIES REDO: examined " << examined
1665	                  << " redo record(s), skipped " << skipped_by_dpt
1666	                  << " by DPT/recLSN, skipped " << skipped_by_page_lsn
1667	                  << " by pageLSN, replayed " << applied
1668	                  << " history log record(s)." << std::endl;
1669	    }
```

#### `RecoveryManager::undoPass` in `61-buzzdb.cpp:1671-1756` <a id="ch19-recoverymanager-undopass-1671-1756"></a>

Implements the Undo phase. It identifies loser transactions from the analysis results and rolls them back by following prevLSN chains, writing Compensation Log Records (CLRs) for each undo action.

```cpp {1694,1710,1750-1751}
1671	    void undoPass(const std::vector<LogRecord>& records,
1672	                  const RecoveryAnalysis& analysis) {
1673	        size_t applied = 0;
1674	        size_t ended_txns = 0;
1675	        auto by_lsn = recordsByLSN(records);
1676	        std::map<int, LSN> last_lsn_by_txn;
1677	        std::map<LSN, int> to_undo;
1678	
1679	        for (const auto& txn : analysis.active_transaction_table) {
    ...
1694	            if (!isLoserTxn(entry)) {
1695	                continue;
1696	            }
1697	
1698	            LSN txn_last_lsn = entry.last_lsn;
1699	            if (entry.status != RecoveryAnalysis::TxnStatus::ABORTING) {
1700	                LSN abort_lsn = appendRecoveryRecord(txn_id,
1701	                                                     LogRecordType::ABORT,
1702	                                                     txn_last_lsn);
1703	                txn_last_lsn = abort_lsn;
1704	                std::cout << "Recovery: txn " << txn_id
1705	                          << " was a loser; wrote ABORT LSN "
1706	                          << abort_lsn << " before undo." << std::endl;
1707	            }
1708	            last_lsn_by_txn[txn_id] = txn_last_lsn;
1709	            if (entry.last_lsn != 0) {
1710	                to_undo[entry.last_lsn] = txn_id;
1711	            }
1712	        }
    ...
1749	        for (const auto& loser : last_lsn_by_txn) {
1750	            LSN end_lsn = appendRecoveryRecord(loser.first,
1751	                                               LogRecordType::END,
1752	                                               loser.second);
1753	            std::cout << "Recovery: txn " << loser.first
1754	                      << " undo complete; wrote END LSN "
1755	                      << end_lsn << "." << std::endl;
1756	            ended_txns++;
```

### Scenario: A Crash with Winners and Losers

Let's establish the state of the system right before the final crash in BuzzDB's `main` driver. The database has already survived three prior crashes and subsequent recoveries. The most recent committed transaction was Txn 3, which successfully booked seats `1B` and `2B`. Its `COMMIT` record was written to the log, and the recovery from the third crash ensured its `END` record was also written, marking it as complete.

After that recovery, a new transaction, Txn 4, begins. It performs a series of modifications:
1.  It changes the status of seat `1C` to `held`, then sets its customer to `patel`. That's **two** updates. Let's call their log records `LSN_4A` and `LSN_4B`.
2.  It inserts hold 3 (`LSN_4C`) and deletes hold 1 (`LSN_4D`).
3.  It changes the status of seat `2C` to `held` (`LSN_4E`).
4.  The driver arms the crash point. Txn 4 sets the customer for `2C` to `lee` (`LSN_4F`). This write triggers a `STEAL` flush of the modified page.
5.  The system crashes immediately after that flush, before Txn 4 can commit.

At the moment of the crash, the log contains a complete history of all these operations. The disk contains a mix of old data, durably committed data from Txn 3, and at least one uncommitted change from the loser, Txn 4. The buffer pool in memory, which contained other uncommitted changes from Txn 4, is gone. On restart, the [`RecoveryManager::recover` (lines 1144-1161)](#ch19-recoverymanager-recover-1135-1162) method is invoked, beginning the ARIES protocol.

### Trace: Analysis

The first phase, Analysis, scans the entire log from beginning to end to reconstruct the state of the database system at the moment of the crash. It does not modify any database pages; its sole purpose is to build two crucial data structures: the Active Transaction Table (ATT) and the Dirty Page Table (DPT).

As `analysisPass` scans the log, it tracks the status of each transaction. When it sees a `BEGIN` record, it adds the transaction to the ATT. When it sees a `COMMIT` or `ABORT` record, it updates the transaction's status. An `END` record removes the transaction from the ATT entirely. Any other record simply updates the transaction's `lastLSN`. For any record that modifies a page (like an `UPDATE`, `INSERT`, or `DELETE`), `analysisPass` also updates the DPT. If the modified page is not yet in the DPT, it's added along with the record's LSN as the `recLSN`—the earliest LSN that dirtied this page since it was last known to be clean.

Let's give the six change records short names and follow just this part of the log. The ATT below shows the unfinished transaction. For the DPT arithmetic, suppose the two seats are on different pages, the two holds share a page, and no earlier records need to be considered. These are assumptions for our pencil-and-paper trace, not a promise about the layout of the sample tables.

**Active Transaction Table (ATT)**

| Txn ID | Status  | lastLSN |
| :----- | :------ | :------ |
| 4      | RUNNING | LSN_4F  |

*Txn 3 does not appear because its `END` record was processed, removing it from the table. Txn 4 is present and marked as `RUNNING` because the scan found its `BEGIN` record but no corresponding `COMMIT`, `ABORT`, or `END`.*

**Dirty Page Table (DPT)**

| Page ID | recLSN |
| :------ | :----- |
| P_1C    | LSN_4A |
| P_HOLDS | LSN_4C |
| P_2C | LSN_4E |

Notice that `P_2C` appears in the table even though we just watched it reach disk. Analysis knows about the updates, not every flush. It keeps the first candidate for each page. If both seats shared a page, we'd have just one entry for them, starting at `LSN_4A`. And in v061's full log scan, a record from an earlier transaction could give that page an even earlier `recLSN`.

The ATT tells us that Txn 4 is a loser. The smallest `recLSN` in our example is `LSN_4A`, so that's where we'll start looking for work to redo.

### Trace: Redo

The Redo phase has a simple, powerful motto: "repeat history." Its goal is to bring the database to the exact state it was in at the moment of the crash. This means replaying the logged actions of *all* transactions, both winners and losers. The `redoPass` starts its scan of the log not from the beginning, but from the `min_rec_lsn` calculated during Analysis.

For each log record from `min_rec_lsn` onward, `redoPass` performs a series of checks to see if the logged action needs to be reapplied:
1.  Is the modified page (`page_id`) in the DPT? If not, we know the page was flushed to disk after this change, so we can skip it.
2.  Is the record's LSN greater than or equal to the `recLSN` for that page in the DPT? If not, we can skip it for the same reason.
3.  Finally, and most importantly, it fetches the page from disk into the buffer pool and checks its `pageLSN`. If the `pageLSN` on the page is greater than or equal to the record's LSN, it means the update described by this log record (and possibly later ones) is already present on the page. The redo action is skipped.

This final check is what makes the Redo phase idempotent—we can run it multiple times with the same result. It's also how ARIES correctly handles our `STEAL` policy scenario. Let's trace the key steps:

| LSN | Action | Page | Page LSN when checked | Redo? |
| :--- | :--- | :--- | :--- | :--- |
| LSN_4A | Set status of 1C | P_1C | Older than 4A | Yes |
| LSN_4B | Set customer of 1C | P_1C | 4A | Yes |
| LSN_4C | Insert hold 3 | P_HOLDS | Older than 4C | Yes |
| LSN_4D | Delete hold 1 | P_HOLDS | 4C | Yes |
| LSN_4E | Set status of 2C | P_2C | 4F | No |
| LSN_4F | Set customer of 2C | P_2C | 4F | No |

Why skip *both* updates to seat 2C? The page that went to disk after `LSN_4F` carried the earlier status change along for the ride. On the other two pages, we've assumed neither change made it to disk. Replaying the first change advances the in-memory page LSN that we see when we check the second (see [`redoPass`, lines 1653-1659](#ch19-recoverymanager-redopass-1615-1662)).

By the end of Redo, the database reflects the logged history, including the changes made by Txn 4. We didn't reconstruct the old buffer pool or its exact contents. We reconstructed the effects of the records that survived. Some of those effects belong to a transaction that never committed.

### Trace: Undo

The final phase, Undo, is responsible for cleaning up the mess. It uses the ATT from the Analysis phase to identify all loser transactions and systematically rolls back their work. The process is a careful walk backward through the log.

The `undoPass` begins by examining the ATT. It finds Txn 4 with status `RUNNING`.
1.  **Mark as Aborting:** Since Txn 4 was a loser that hadn't already started rolling back, `undoPass` first writes an `ABORT` record to the log for Txn 4. This signals the start of the rollback and ensures that if a crash happens *during* the Undo pass, the recovery process will know to resume the rollback.
2.  **Initialize ToUndo Set:** It creates a set of LSNs to undo, seeded with the `lastLSN` of each loser transaction from the ATT. In our case, this set, which BuzzDB calls `to_undo`, starts with just one entry: `{ LSN_4F }`.
3.  **Process the ToUndo Set:** The `undoPass` enters a loop that continues as long as `to_undo` is not empty. In each iteration, it pops the largest LSN from the set and processes it.

Let's trace the rollback of Txn 4:

| Largest LSN in `to_undo` | What we undo | Where we go next |
| :--- | :--- | :--- |
| `LSN_4F` | Restore the old customer on 2C. | `LSN_4E` |
| `LSN_4E` | Restore the old status on 2C. | `LSN_4D` |
| `LSN_4D` | Put hold 1 back. | `LSN_4C` |
| `LSN_4C` | Remove hold 3. | `LSN_4B` |
| `LSN_4B` | Restore the old customer on 1C. | `LSN_4A` |
| `LSN_4A` | Restore the old status on 1C. | Txn 4's `BEGIN` |
| `BEGIN` | Nothing to undo. | The chain ends. |

We skipped 4E and 4F during Redo, yet here they are at the very *front* of Undo. There's no contradiction. We skipped them precisely because the effects we now need to remove were already on disk.

`undoPass` logs each compensation before applying it. After another crash, Redo can repeat a logged compensation and Undo can follow the CLR's `undoNextLSN` past the work it describes. Once `to_undo` is empty, BuzzDB writes `END` for Txn 4.

### The Final Consistent State

Seats `1B` and `2B` are still booked. Txn 3 committed, so Redo supplied any missing updates and Undo left them alone. On `1C` and `2C` we're back to the old customers and statuses. Hold 1 is back, hold 3 is gone, and there's no trace of Txn 4 in the booking tables.

The log, on the other hand, has a longer account of Txn 4 than ever. It includes a record of each change we undid. That's just what we want if the server fails again tonight. It's less clear how much interest we'll have in those records a year from now.

---

#### Check Your Understanding

Consider the *first* crash scenario in `main()`: a transaction dirties two pages, an `ABORT` command is issued, the `ABORT` log record is forced to disk, and then the system crashes before any Compensation Log Records (CLRs) are written.

1.  Manually trace the Analysis, Redo, and Undo passes for this scenario upon restart.
2.  What is the final state of the `seats` table?
3.  How does this trace differ from the second crash scenario, where a crash happens *after* the first CLR is written but before the transaction's `END` record? What specific logic in `undoPass` handles the second case?

## Key Terms

### Reconstructing the crash

**ARIES.** Algorithms for Recovery and Isolation Exploiting Semantics. Its [restart procedure](#ch19-recoverymanager-recover-1135-1162) first reconstructs transaction and page state, then repeats history and rolls back unfinished work.

**Analysis.** The pass that reconstructs the active transaction table and the dirty page table from the log. [`analysisPass`](#ch19-recoverymanager-analysispass-1444-1492) sees log records, not the contents of every disk page.

**Loser.** A transaction whose uncommitted effects still need to be removed. A transaction with a durable commit but no end record is not a loser.

**Redo.** The [forward pass](#ch19-recoverymanager-redopass-1615-1662) that restores missing logged changes, including changes by losers. The page's own LSN can show that a candidate update is already present.

### Making rollback survive a crash

**Undo.** The [backward walk](#ch19-recoverymanager-undopass-1671-1747) that reverses outstanding loser updates. It follows transaction links rather than reversing every record it encounters.

**Compensation log record (CLR).** A redoable record of work done by Undo. A later restart may need to repeat the compensation, but it must never undo the compensation itself.

**undoNextLSN.** The link in a [CLR](#ch19-recoverymanager-makeclrrecord-1778-1799) to the next record to consider for rollback. The CLR's ordinary previous-record link serves a different purpose.

## Exercises

### The missing end record

The complete durable log is: 1, T1 begins; 2, T1 changes P from 6 to 7; 3, T2 begins; 4, T2 changes Q from 8 to 9; 5, T1 commits. There is no checkpoint. P on disk holds 6 at LSN 0 and Q holds 9 at LSN 4. Each page contains one value.

1. Reconstruct both Analysis tables. Why do two transactions appear in the transaction table even though only one needs rollback?
2. List the update LSNs that actually change a page in Redo and then in Undo. Give the recovered pair of values.

### A crash during the repair

T3 begins at 1 and changes P from 5 to 6 at 2, then from 6 to 7 at 3. Rollback begins with an abort record at 4. A durable CLR at 5 restores 6, has `prevLSN` 4, and sets `undoNextLSN` to 2. The machine crashes again. P on disk holds 7 at LSN 3. Those five records are the entire log.

1. Which record changes P during the new Redo pass? Where does Undo go after it encounters the CLR?
2. Repeat with P already at LSN 5 on disk, holding 6. Which work disappears, and which work must remain?

### Two trails through one log

T1 has a begin record at 1 and updates at 3 and 6. T2 has a begin at 2 and updates at 4 and 5. Neither commits. Each record links to the preceding record of its transaction. There are no other records.

1. Starting with both last LSNs, always take the largest outstanding LSN. List the updates reversed and the next candidates after each reversal.
2. If every update touches a different page, can the final page values alone prove that the implementation used this order? Suggest a more discriminating test.

## Recommended Papers

### A second failure during rollback

[ARIES: A Transaction Recovery Method Supporting Fine-Granularity Locking and Partial Rollbacks Using Write-Ahead Logging](https://doi.org/10.1145/128765.128770)

C. Mohan, Don Haderle, Bruce Lindsay, Hamid Pirahesh, and Peter Schwarz. *ACM Transactions on Database Systems*, 1992.

In the example with T3, why does a compensation record need more than a description of the bytes it restored? Compare the two backward links.

### When the page has split

[ARIES/IM: An Efficient and High Concurrency Index Management Method Using Write-Ahead Logging](https://doi.org/10.1145/130283.130338)

C. Mohan and Frank Levine. *SIGMOD*, 1992.

Suppose a key moves to another leaf between insertion and rollback. Which part of an index operation must recovery identify even when the old page number is no longer sufficient?
