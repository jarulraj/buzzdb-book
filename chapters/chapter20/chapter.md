# Chapter 20: Checkpointing and Restart Recovery

A checkpoint gives Analysis a place to start. Does this entitle us to throw away the part of the log preceding the checkpoint?

We shall determine what information would otherwise have to be obtained by reading the log from the beginning and how to save it while transactions continue to run. We can then work out how far back each of the three passes of recovery must go. The answers need not agree.

> #### What changed in BuzzDB?
>
> The [v061 restart procedure](../chapter19/chapter.md#ch19-recoverymanager-recover-1135-1162) reads the whole log. In v066 a [checkpoint](#ch20-recoverymanager-checkpoint-1589-1629) saves the transaction and dirty page tables. A small master record tells Analysis where to find the checkpoint. It does not tell Redo where to start.

## How far back must recovery read?

A reservation for a flight that landed six months ago is unlikely to require attention after today's failure. Yet the recovery procedure of Chapter 19 reads it at every restart.

The reason is in the first few lines of [`recover` (Chapter 19, lines 1135-1162)](../chapter19/chapter.md#ch19-recoverymanager-recover-1135-1162). By the time Analysis gets to work, `log_manager.readAll()` has already brought the entire log into memory.

### The cost of reading the log

We could teach [`recover` (Chapter 19, lines 1144-1161)](../chapter19/chapter.md#ch19-recoverymanager-recover-1135-1162) to read a record at a time. That would save memory. We'd still have to decide where to start reading.

Picking up at midnight, for instance, would miss a transaction that began at 11:58 p.m. and was still running when the server went down. Even a transaction that finished before midnight could have left a dirty page in the buffer pool. With no record of what was outstanding at midnight, Analysis has to go back to the beginning.

```scheme route
Beginning of log | Analysis | Crash
First retained record | All later records | Reconstructed state
```

While the database is running, it knows which transactions remain active and which pages are dirty. If these two tables are lost at the crash, recovery has to infer their contents from the log.

### An estimate of the work

How expensive is it to reconstruct a week's worth of history? Take a service that appends 2 GB an hour to its log and can read the file back at 200 MB/s. Using decimal units, the file grows to:

> Log Rate: 2 GB/hour
>
> Uptime: 7 days × 24 hours/day = 168 hours
>
> Total Log Size: 168 hours × 2 GB/hour = 336 GB

Reading that file in one sequential pass takes at least:

> Total Log Size: 336 GB
>
> Disk Scan Rate: 200 MB/s = 0.2 GB/s
>
> Minimum Scan Time = Total Log Size / Disk Scan Rate
>
> Minimum Scan Time = 336 GB / 0.2 GB/s = 1680 seconds

> 1680 seconds / 60 seconds/minute = **28 minutes**

A service with a five-minute **recovery time objective (RTO)** would still be reading Tuesday's records when it was due back online. That's with the log starting at midnight on Monday and the disk devoted entirely to recovery. We haven't allowed any time yet for parsing records, fetching data pages, or undoing changes.

#### Check Your Understanding

A database generates 2 GB of log data per hour. If the system crashes after running for one week without a checkpoint, and the disk can be scanned at 200 MB/s, what is the minimum time the Analysis phase will take? Why is this a problem for a service with a 5-minute recovery time objective (RTO)?

## Checkpoints

Midnight would do nicely as a starting point if we could leave the recovery manager two lists: the transactions still running then and the pages that might still need writing. BuzzDB already keeps both lists. The **active transaction table** tells us, among other things, where to pick up the trail of our 11:58 transaction. The **dirty page table** tells us how far back the missing updates might go.

A **checkpoint** makes this information available after a failure. It takes time to record the two lists. We must account also for the work done during that time.

#### `LogRecordType` in `66-buzzdb.cpp:687-698` <a id="ch20-logrecordtype-687-698"></a>

The LogRecordType enum, now including BEGIN_CHECKPOINT and END_CHECKPOINT, which define the boundaries of a checkpoint in the log.

```cpp {696-697}
687	enum class LogRecordType {
688	    BEGIN,
689	    UPDATE,
690	    INSERT,
691	    DELETE,
692	    CLR,
693	    COMMIT,
694	    ABORT,
695	    END,
696	    BEGIN_CHECKPOINT,
697	    END_CHECKPOINT
698	};
```

#### `LogRecord` in `66-buzzdb.cpp:722-736` <a id="ch20-logrecord-722-736"></a>

The LogRecord struct, expanded to carry the Active Transaction Table (ATT) and Dirty Page Table (DPT) snapshots within an END_CHECKPOINT record.

```cpp {734-735}
722	struct LogRecord {
723	    LSN lsn = 0;
724	    LSN prev_lsn = 0;
725	    LogRecordType type;
726	    int txn_id = 0;
727	    TableId table_id = INVALID_TABLE_ID;
728	    PageID page_id = INVALID_PAGE_ID;
729	    size_t slot_id = 0;
730	    LogRecordType undo_type = LogRecordType::UPDATE;
731	    LSN undo_next_lsn = 0;
732	    std::unique_ptr<Tuple> before_tuple;
733	    std::unique_ptr<Tuple> after_tuple;
734	    RecoveryAnalysis::ActiveTransactionTable checkpoint_att;
735	    RecoveryAnalysis::DirtyPageTable checkpoint_dpt;
736	
```

#### `MasterRecord, readMasterRecordFile` in `66-buzzdb.cpp:863-885` <a id="ch20-masterrecord-readmasterrecordfil-863-885"></a>

The MasterRecord struct and the function to read it from a file. This record provides a durable, fixed-location pointer to the start of the last successful checkpoint in the log.

```cpp {864-865,876,880}
863	struct MasterRecord {
864	    LSN checkpoint_begin_lsn = 0;
865	    size_t checkpoint_begin_offset = 0;
866	};
867	
868	MasterRecord readMasterRecordFile() {
869	    std::ifstream input(master_record_filename);
870	    MasterRecord master_record;
871	    if (!input) {
872	        return master_record;
873	    }
874	
875	    std::string key;
876	    input >> key >> master_record.checkpoint_begin_lsn;
877	    if (key != "checkpoint_lsn") {
878	        throw std::runtime_error("Malformed ARIES master record.");
879	    }
880	    input >> key >> master_record.checkpoint_begin_offset;
881	    if (key != "checkpoint_offset") {
882	        throw std::runtime_error("Malformed ARIES master record.");
883	    }
884	    return master_record;
885	}
```

### Information to retain

At its core, a checkpoint is a snapshot of the two most critical pieces of state needed for recovery: the Active Transaction Table (ATT) and the Dirty Page Table (DPT). The ATT tells the recovery manager which transactions were in-flight—started but not yet committed or aborted—at the time of the checkpoint. These are the transactions that might need to be undone. The DPT lists all the pages in the buffer pool that contained modifications not yet written to disk. These are the pages that might need their changes redone.

To implement this, BuzzDB introduces two new types of log records to delineate the process, as seen in the [`LogRecordType` (lines 687-697)](#ch20-logrecordtype-687-698) enum.

A `BEGIN_CHECKPOINT` record simply marks the start of the checkpointing procedure. The real substance is carried by the `END_CHECKPOINT` record. When the checkpointing process completes, it writes an `END_CHECKPOINT` record that contains a full copy of the ATT and DPT as they existed when the checkpoint began. The [`LogRecord` (lines 722-735)](#ch20-logrecord-722-736) structure in BuzzDB is expanded to accommodate this payload.

When the recovery manager encounters an `END_CHECKPOINT` record, it doesn't need to derive the ATT and DPT by scanning prior records. It can load the `checkpoint_att` and `checkpoint_dpt` directly from the log record. This provides an authoritative starting point for the subsequent phases of recovery.

Consider the following sequence of events:

1. **LSN 100:** Transaction T1 begins.
2. **LSN 110:** Transaction T2 begins.
3. **LSN 120:** T1 modifies page P10. The DPT now contains `{P10: recLSN=120}`. The ATT is `{T1: lastLSN=120, T2: lastLSN=110}`.
4. **LSN 130:** T2 modifies page P20. The DPT is now `{P10: recLSN=120, P20: recLSN=130}`. The ATT is `{T1: lastLSN=120, T2: lastLSN=130}`.
5. **LSN 140:** T1 commits. T1 is removed from the ATT.
6. **LSN 150:** The system decides to take a checkpoint and writes a `BEGIN_CHECKPOINT` record to the log.
7. The checkpointing process captures the current state:
    * Active Transaction Table (ATT): `{T2: lastLSN=130}`
    * Dirty Page Table (DPT): `{P10: recLSN=120, P20: recLSN=130}`
8. **LSN 160:** While the checkpoint is being assembled, a new transaction T3 begins. The live ATT is now `{T2: lastLSN=130, T3: lastLSN=160}`.
9. **LSN 170:** The checkpoint process finishes and writes an `END_CHECKPOINT` record to the log. This record contains the ATT and DPT from step 7.

Suppose the checkpoint has been published before the crash. The checkpoint names T2, but the analysis scan must also account for T3 at 160. The snapshot in the end record cannot by itself give the state at 170. This example permits an interleaving to illustrate the merge; v066 writes the two checkpoint records in one procedure.

### The master record

The **master record** identifies the beginning of the most recently published checkpoint. Writing a begin record is not publication. An incomplete checkpoint must not displace the previous choice.

In BuzzDB, this is managed by the `MasterRecord` struct and the [`readMasterRecordFile` (lines 863-872)](#ch20-masterrecord-readmasterrecordfil-863-885) function.

The `MasterRecord` stores two crucial pieces of information: the `checkpoint_begin_lsn` and the `checkpoint_begin_offset`. The LSN is the logical sequence number, while the offset is the physical byte position within the log file. Using the offset allows the system to perform a direct file `seek`, jumping immediately to the correct location without reading any intermediate data.

For example, suppose the beginning of the checkpoint has LSN 150 and begins at byte 81920. The byte position locates the record. Its type and LSN allow the reader to check what it found.

```scheme route
buzzdb.master | BEGIN_CHECKPOINT | END_CHECKPOINT
Byte 81920 | LSN 150 | LSN 170: ATT and DPT
```

A later truncation can change the byte position without changing the LSN.

The update protocol for the master record is critical to correctness. The database management system updates the master record file only *after* the `END_CHECKPOINT` record has been successfully flushed to the log on disk. This ordering ensures atomicity from a recovery perspective. If the system crashes after writing `END_CHECKPOINT` but before updating the master record, no harm is done. The master record will still point to the *previous* valid checkpoint. The incomplete new checkpoint will be effectively ignored during recovery, and the system will safely recover from the older, known-good state.

### Fuzzy vs. Quiescent Checkpoints

We've established what a checkpoint contains and how to find it, but how is one created? The most straightforward method is a **quiescent checkpoint**. In this approach, the database system temporarily pauses all activity. It blocks new transactions from starting and waits for all currently running transactions to either commit or abort. Once the system is completely "quiet"—with an empty Active Transaction Table—it flushes every single dirty page from the buffer pool to disk. With no active transactions and no dirty pages, it can write a simple checkpoint record to the log.

While simple to reason about, this approach is impractical for almost any real-world system. Halting the entire database, even for a few seconds, is unacceptable for applications that require high availability. The duration of the pause is unpredictable; it depends on how long the longest-running transaction takes to complete and how many dirty pages need to be written to disk.

To solve this, modern database systems, including BuzzDB, use a technique called a **fuzzy checkpoint**. The "fuzziness" comes from the fact that the system does not stop while the checkpoint is in progress. Transactions continue to start, execute, and commit. Pages continue to be modified in the buffer pool.

The process for a fuzzy checkpoint, as implied by BuzzDB's design, is as follows:
1. The checkpointing process is triggered (e.g., by a timer or when the log reaches a certain size).
2. It immediately writes a `BEGIN_CHECKPOINT` record to the log.
3. It then captures a snapshot of the current Active Transaction Table and Dirty Page Table.
4. After capturing this state, it writes an `END_CHECKPOINT` record to the log, embedding the captured ATT and DPT snapshots within it.
5. Finally, after the `END_CHECKPOINT` record is durable on disk, it updates the master record to point to the `BEGIN_CHECKPOINT` LSN.

The state recorded in `END_CHECKPOINT` is a snapshot of the system as it was at the time of `BEGIN_CHECKPOINT`. In the interval between these two log records, the system's state has continued to change. A new transaction might have started and committed. A page that was dirty at the start of the checkpoint might have been flushed to disk by the buffer manager's normal background writing.

This is perfectly acceptable. The checkpoint's purpose is not to create a perfectly consistent snapshot of the database on disk, but to establish a conservative starting point for recovery. The recovery algorithm understands that the ATT and DPT in the checkpoint are slightly stale and uses them to determine the oldest point in the log that must be examined. For example, the Redo phase of recovery must start from the oldest `recLSN` found in the checkpoint's DPT to ensure that no logged update to a dirty page is missed. The fuzzy checkpoint allows the system to bound recovery work without ever sacrificing availability.

The trade-offs between the two approaches are stark:

| Feature | Quiescent Checkpoint | Fuzzy Checkpoint |
| :--- | :--- | :--- |
| **System Availability** | Low. The system is paused, blocking all transaction processing. | High. Transactions continue to run concurrently without interruption. |
| **Performance Impact** | High and bursty. A "write storm" occurs as all dirty pages are flushed at once. | Low and spread out. Normal buffer management continues independently. |
| **Implementation Complexity** | Low. The logic is a simple sequence: stop, flush, write. | High. Requires careful coordination and recovery logic that can handle "fuzzy" state. |
| **Recovery Logic Complexity** | Simple. Recovery can begin scanning directly from the checkpoint record. | More complex. Recovery must analyze the ATT and DPT to find the true starting point for the Redo pass. |
| **Practicality** | Impractical for most production online transaction processing (OLTP) systems. | The standard, accepted practice in modern high-performance database systems. |

BuzzDB's use of `BEGIN_CHECKPOINT` and `END_CHECKPOINT` records, with the latter containing full ATT and DPT snapshots, is a clear implementation of the fuzzy checkpointing strategy. This design choice prioritizes system availability and performance, accepting a modest increase in the complexity of the recovery logic as a necessary and worthwhile trade-off. With this mechanism in place, BuzzDB can run for extended periods, generating a large log, confident that in the event of a crash, it can restart quickly by jumping straight to the last known checkpoint.

---

#### Check Your Understanding

1. **Master Record Safety:** Why is the master record updated only *after* the `END_CHECKPOINT` record is durable on disk? What specific failure scenario does this prevent?
2. **Recovery Start Point:** A fuzzy checkpoint is taken. The `END_CHECKPOINT` record contains an ATT with one transaction, T1, whose `lastLSN` is 500. The DPT contains one page, P5, whose `recLSN` is 450. After a crash, from which LSN must the recovery process's Analysis pass begin its scan? Why?
3. **Concurrent Transactions:** A new transaction, T_new, starts *after* the `BEGIN_CHECKPOINT` record is written but commits *before* the `END_CHECKPOINT` record is written. Will T_new appear in the checkpoint's Active Transaction Table? Why or why not? Does its absence pose a problem for recovery?

## The checkpoint procedure in BuzzDB

Suppose a transaction makes its first change after we have copied the list of transactions but before we finish writing the checkpoint. The copy omits the transaction. If Analysis began after the end of the checkpoint it could miss the change altogether.

A **fuzzy checkpoint** permits this overlap. The position from which we resume reading must be early enough to include changes not represented in the saved tables. The position we advertise as a usable checkpoint must refer to one whose records have been written. These requirements account for much of the order of operations in `RecoveryManager::checkpoint`.

#### `RecoveryManager::checkpoint` in `66-buzzdb.cpp:1589-1629` <a id="ch20-recoverymanager-checkpoint-1589-1629"></a>

The core checkpointing logic. It writes BEGIN/END checkpoint records, captures the runtime ATT and DPT, updates the master record, and conditionally truncates the log.

```cpp {1591,1602-1603,1605-1606,1612}
1589	    void checkpoint() {
1590	        LogRecord begin_record{LogRecordType::BEGIN_CHECKPOINT, 0};
1591	        LSN begin_lsn = log_manager.append(begin_record);
1592	        forceLogUpTo(begin_lsn);
1593	
1594	        LogRecord end_record{LogRecordType::END_CHECKPOINT, 0};
1595	        for (const auto& [txn_id, txn] : runtime_txns) {
1596	            end_record.checkpoint_att[txn_id] = {
1597	                RecoveryAnalysis::TxnStatus::RUNNING,
1598	                txn.last_lsn
1599	            };
1600	        }
1601	        end_record.checkpoint_dpt = dirty_page_table;
1602	        LSN end_lsn = log_manager.append(end_record);
1603	        forceLogUpTo(end_lsn);
1604	
1605	        bool can_truncate = end_record.checkpoint_att.empty() &&
1606	                            end_record.checkpoint_dpt.empty();
1607	        size_t removed_records = 0;
1608	        if (can_truncate) {
1609	            removed_records = log_manager.truncateBefore(begin_lsn);
1610	        }
1611	
1612	        log_manager.writeMasterRecord(begin_lsn);
1613	        std::cout << "CHECKPOINT: wrote BEGIN_CHECKPOINT LSN "
1614	                  << begin_lsn << " and END_CHECKPOINT LSN "
1615	                  << end_lsn << "." << std::endl;
1616	        std::cout << "CHECKPOINT: master now points to LSN "
1617	                  << begin_lsn << " at log offset "
1618	                  << log_manager.getLogOffset(begin_lsn)
1619	                  << "." << std::endl;
1620	        if (can_truncate) {
1621	            std::cout << "CHECKPOINT: safe truncation removed "
1622	                      << removed_records
1623	                      << " older log record(s); no active txns or dirty pages "
1624	                      << "needed the prefix." << std::endl;
1625	        } else {
1626	            std::cout << "CHECKPOINT: skipped truncation because ATT or DPT "
1627	                      << "still needs older log records." << std::endl;
1628	        }
1629	    }
```

#### `RecoveryManager members` in `66-buzzdb.cpp:1342-1354` <a id="ch20-recoverymanager-members-1342-1354"></a>

The refactored RecoveryManager state, which now uses a map of RuntimeTxnState structs. This change supports multiple concurrent transactions and is the source for the ATT snapshot during a checkpoint.

```cpp {1343,1354}
1342	    struct RuntimeTxnState {
1343	        LSN last_lsn = 0;
1344	        std::vector<LogRecord> staged_records;
1345	        std::vector<PageID> dirty_pages;
1346	    };
1347	
1348	    BufferManager& buffer_manager;
1349	    LogManager& log_manager;
1350	    CrashPoint crash_point = CrashPoint::NONE;
1351	    int next_txn_id = 1;
1352	    int current_txn_id = 0;
1353	    std::map<int, RuntimeTxnState> runtime_txns;
1354	    RecoveryAnalysis::DirtyPageTable dirty_page_table;
```

#### `LogManager::truncateBefore` in `66-buzzdb.cpp:1031-1075` <a id="ch20-logmanager-truncatebefore-1031-1075"></a>

The implementation of log truncation, a benefit of checkpointing. It rewrites the log file to discard records that are no longer needed for recovery.

```cpp {1040-1041,1044,1059,1073}
1031	    size_t truncateBefore(LSN keep_lsn) {
1032	        if (!pending_records.empty()) {
    ...
1038	        size_t removed = 0;
1039	        for (auto& record : records) {
1040	            if (record.lsn < keep_lsn) {
1041	                removed++;
1042	                continue;
1043	            }
1044	            kept_records.push_back(serialize(record));
1045	        }
    ...
1050	        std::string log_bytes;
1051	        for (const auto& text : kept_records) {
1052	            auto record = parse(text);
1053	            log_offsets[record.lsn] = next_log_offset;
1054	            log_bytes += text;
1055	            log_bytes += "\n";
1056	            next_log_offset += text.size() + 1;
1057	            flushed_lsn = record.lsn;
1058	        }
1059	        if (::ftruncate(log_fd, 0) == -1) {
1060	            throw std::runtime_error(
1061	                "Unable to truncate recovery log: " +
1062	                std::string(std::strerror(errno))
1063	            );
1064	        }
1065	        if (::lseek(log_fd, 0, SEEK_SET) == -1) {
1066	            throw std::runtime_error(
1067	                "Unable to seek recovery log after truncation: " +
1068	                std::string(std::strerror(errno))
1069	            );
1070	        }
1071	        writeAll(log_bytes);
1072	        syncLogFile();
1073	        next_lsn = std::max(next_lsn, flushed_lsn + 1);
1074	        return removed;
1075	    }
```

### Taking a Snapshot of Runtime State

We want the positions at which work may have to be resumed, not copies of the modified pages.

Consider how BuzzDB's `RecoveryManager` constructs this snapshot. The core state it needs to inspect is held in two member variables (see [`RecoveryManager members`, lines 1353-1354](#ch20-recoverymanager-members-1342-1354)).

The `runtime_txns` map is the system's directory of all currently active transactions. It maps a transaction ID to a `RuntimeTxnState` struct, which contains, among other things, the Log Sequence Number (LSN) of the last log record written by that transaction. The `dirty_page_table` tracks every page in the buffer pool that has been modified; it maps a page ID to the LSN of the *first* log record that caused the page to become dirty. This LSN is called the recovery LSN, or `recLSN`.

When the [`checkpoint()` (lines 1594-1601)](#ch20-recoverymanager-checkpoint-1589-1629) method is called, it builds its ATT and DPT for the checkpoint record directly from these two runtime structures.

The logic is direct and clear. The code initializes an `END_CHECKPOINT` log record, which will eventually hold the snapshot. It then iterates through the `runtime_txns` map. For each active transaction it finds, it adds an entry to the log record's `checkpoint_att`. This entry records the transaction's ID, its status as `RUNNING`, and its `last_lsn`. This `last_lsn` is vital; during recovery, it tells the system how far back it might need to scan to find all of that transaction's operations.

After building the ATT, the method performs a simple copy of the `dirty_page_table` into the log record's `checkpoint_dpt`. This captures the complete set of dirty pages and their corresponding `recLSN`s at that moment. The `recLSN` for a page is the oldest log record that must be replayed to restore that page's state if a crash occurs before it is flushed to disk.

It's worth noting the design of `runtime_txns`. By using a `std::map`, BuzzDB's recovery manager is equipped to handle any number of concurrent transactions. An earlier, simpler design might have only tracked a single active transaction at a time. While easier to implement, such a design would fundamentally limit the database to serial execution. The move to a map of transaction states is a step toward supporting concurrency. The checkpointing logic gracefully adapts to this; the `for` loop works just as well for zero, one, or one hundred active transactions, demonstrating how a well-chosen data structure can make complex operations more general and robust.

With the ATT and DPT captured in a temporary `LogRecord` object, the recovery manager has its snapshot. The next step is to write this information durably to the log file.

### Writing the checkpoint records

Capturing the runtime state is only half the battle. For a checkpoint to be useful, its contents must be written to the log on stable storage, and the system must record its location. This process involves a carefully orchestrated sequence of writes designed to guarantee correctness even if a crash occurs mid-checkpoint.

The `checkpoint` method in BuzzDB follows a strict protocol:

1. **Write and force `<BEGIN_CHECKPOINT>`:** A special marker record is appended to the log to signify the start of the checkpointing process. This record is immediately forced to disk.
2. **Write and force `<END_CHECKPOINT>`:** The log record containing the ATT and DPT snapshot is appended to the log and forced to disk.
3. **Update the Master Record:** Publish the LSN and byte offset of the `<BEGIN_CHECKPOINT>` record.

Trace this sequence in the BuzzDB source code and understand the role of each step (see [`checkpoint`, lines 1590-1612](#ch20-recoverymanager-checkpoint-1589-1629)).

The process begins by appending a `BEGIN_CHECKPOINT` record. Keep an eye on its address. That's where we'd like Analysis to start on the next restart. How will the recovery manager find it? We could make it hunt backward through the log, but we've gone to the trouble of keeping a bookmark.

In v066, `forceLogUpTo(begin_lsn)` forces the log through this starting marker. The master record still points to the previous checkpoint.

Next we append `END_CHECKPOINT`, carrying the ATT and DPT, and call `forceLogUpTo(end_lsn)`. We now have a complete pair of records in the log. Have we changed the starting point for restart? Not yet.

Only `log_manager.writeMasterRecord(begin_lsn)` publishes the new starting point. The master record gives us both the LSN and the byte offset. On restart we seek to the offset, check that we've landed on the expected `BEGIN_CHECKPOINT`, and read *forward* from there. Without a published checkpoint we start at the beginning of the log.

The ordering here is paramount. Why update the master record last? Consider a crash occurring at different points:
* **Crash before `END_CHECKPOINT` is forced:** The log contains a `BEGIN_CHECKPOINT` but no matching `END_CHECKPOINT`. The master record still points to the *previous* successful checkpoint. On restart, recovery will correctly ignore the incomplete checkpoint and start from the older, valid one. No harm is done, aside from slightly more work during recovery.
* **Crash after forcing `END_CHECKPOINT` but before publishing the new master record:** We still start at the older checkpoint. The forward scan can encounter the new pair, but finding its end in the log isn't what selects our starting point.
* **Crash if `writeMasterRecord` happened *before* `END_CHECKPOINT` was forced:** This would be disastrous. The master record would point to `begin_lsn`, but the corresponding `END_CHECKPOINT` record with the vital ATT/DPT information might not be on disk. The recovery manager would jump to a checkpoint that doesn't exist, leading to system failure.

Publishing last keeps us from deliberately pointing at an unfinished checkpoint. As with the root in shadow paging, we also need a reliable way to store the bookmark itself.

#### An example with active transactions

Trace a checkpoint in a running system.

Suppose the log is currently at LSN 519. Two transactions are active:
* Transaction T101, whose last log record was at LSN 498.
* Transaction T102, whose last log record was at LSN 515.

The buffer pool contains two dirty pages:
* Page P3, which was first modified by the operation recorded at LSN 480 (`recLSN = 480`).
* Page P9, which was first modified by the operation recorded at LSN 510 (`recLSN = 510`).

The `RecoveryManager`'s state looks like this:
* `runtime_txns`: `{ 101: {last_lsn: 498, ...}, 102: {last_lsn: 515, ...} }`
* `dirty_page_table`: `{ 3: 480, 9: 510 }`

Now, a checkpoint is triggered.

1. **BEGIN_CHECKPOINT:** A `BEGIN_CHECKPOINT` record is created and appended to the log. It is assigned the next available LSN, 520. The log manager writes and forces this record to disk.

    `LSN 520: BEGIN_CHECKPOINT txn_id=0`

2. **Snapshot State:** The `checkpoint` method iterates through `runtime_txns` and copies `dirty_page_table` to build the payload for the `END_CHECKPOINT` record.

3. **END_CHECKPOINT:** The `END_CHECKPOINT` record is created, populated, and appended to the log. It is assigned LSN 521. BuzzDB's log records are text-based; the serialized record would look something like this:

    `LSN 521: END_CHECKPOINT txn_id=0 att={101:{status:RUNNING, last_lsn:498}, 102:{status:RUNNING, last_lsn:515}} dpt={3:480, 9:510}`

    The log manager writes and forces this record to disk.

4. **Update Master Record:** We pass 520 to `writeMasterRecord`. It records both LSN 520 and the byte offset where that record begins.

The checkpoint is now complete. If the system crashes and restarts, the recovery manager will first read the master record, see LSN 520, and begin its scan of the log from that point, armed with the knowledge that T101 and T102 were active and P3 and P9 were dirty.

> #### True or false?
>
> In v066, forcing the begin-checkpoint record immediately makes it the starting point named by the master record.
>
> **False.** The old pointer remains in force until the end record has been forced and the new pointer written.

### When can the log be shortened?

Being able to start Analysis at record 1000 is insufficient grounds for throwing away record 999. An entry in a saved table may direct us to it. So may a link in the log of a transaction that is still active.

To discard a prefix of the log we need a lower bound on *all* the records still required. Here we consider only restart recovery, not the reconstruction of a lost disk from an old backup.

BuzzDB implements a simplified, more conservative version of this logic. Consider the code in [`checkpoint()` (lines 1605-1609)](#ch20-recoverymanager-checkpoint-1589-1629) that handles truncation.

The condition is strict: BuzzDB will only truncate the log if, at the time of the checkpoint, the Active Transaction Table and the Dirty Page Table were both empty. This represents a moment of system quiescence—no transactions were running and all modified pages had been flushed to disk. If this ideal state is achieved, the system knows that *none* of the log history prior to this checkpoint is needed for recovery. It can safely truncate everything before the `BEGIN_CHECKPOINT` record of the current checkpoint.

When `can_truncate` is true, the `LogManager::truncateBefore` method is called. Its implementation is straightforward:

```cpp
// In LogManager::truncateBefore
auto records = readAll();
std::vector<std::string> kept_records;
// ...
for (auto& record : records) {
    if (record.lsn < keep_lsn) {
        // ... skip this record
        continue;
    }
    kept_records.push_back(serialize(record));
}
// ...
// Rewrite the log file using only kept_records
```

This function reads the entire log file into memory, iterates through the records, and builds a new list containing only the records with an LSN greater than or equal to the `keep_lsn` (which, in this case, is the `begin_lsn` of the checkpoint). It then completely overwrites the old log file with this new, shorter version. While effective, this read-everything-rewrite-everything approach can be slow for large logs. Production databases often use more sophisticated techniques, such as a circular log buffer that overwrites the oldest records in place, but BuzzDB's implementation is simple, correct, and easy to understand.

The checkpoint, therefore, is not just a tool for faster recovery, but a component of long-term database operation, enabling the system to manage its own disk footprint and run indefinitely without being overwhelmed by its own history.

#### Check Your Understanding

1. **Correct but Conservative:** In the `checkpoint` method, the log is truncated only if both the ATT and DPT in the checkpoint record are empty. Why is this condition correct, but also overly conservative?
2. **Aggressive Truncation:** Based on the principles of recovery, what is the true, most aggressive condition for truncation? Describe the calculation that would allow the system to truncate the maximum amount of the log safely.

<details>
  <summary>Answer</summary>

1. **Why it's correct:** The condition is correct because if the ATT and DPT are both empty, it signifies that at the moment of the checkpoint, there were no running transactions that might need to be rolled back and no dirty pages in the buffer pool that might need their changes re-applied. Therefore, the entire log history prior to this checkpoint is irrelevant for recovering from a future crash. Truncating all records before the `BEGIN_CHECKPOINT` is completely safe.

    **Why it's conservative:** This condition is conservative because it forgoes many safe opportunities to truncate the log. A busy database may rarely, if ever, reach a state with zero active transactions and zero dirty pages. Consider a system with a long-running analytical transaction and several dirty pages. Even if the oldest required log record is at LSN 1,000,000, BuzzDB will not truncate any part of the log—even records from 1 to 999,999—because the ATT and DPT are not empty. It waits for a perfect state of quiescence that may never arrive.

2. **The most aggressive condition:** The true boundary for log truncation is the oldest LSN that might be needed for either the Redo or Undo phases of recovery. This is often called `minRecLSN`. It can be calculated as follows:
    * First, find the minimum `recLSN` among all pages listed in the checkpoint's Dirty Page Table. Call this `min_dpt_recLSN`. This is the LSN of the oldest log record needed for the Redo pass.
    * Second, find the minimum `last_lsn` (or more accurately, the `begin_lsn` of the transaction) among all transactions in the Active Transaction Table. Call this `min_att_lsn`. This represents the starting point of the oldest transaction that might need to be undone.
    * The true truncation point, `minRecLSN`, is the minimum of these two values: `minRecLSN = min(min_dpt_recLSN, min_att_lsn)`.

    Any log record with an LSN less than `minRecLSN` can be safely discarded. An implementation using this logic would calculate `minRecLSN` from the ATT and DPT and then call `log_manager.truncateBefore(minRecLSN)`, allowing it to reclaim space far more frequently and effectively than BuzzDB's current implementation.

</details>

## Restart from a checkpoint

A checkpoint changes the initial information available to Analysis. It does not change the answer recovery is supposed to give. This suggests a test: recover two copies of the same damaged file, one by reading the full log and one using a checkpoint. The recovered tables should agree even if the passes visit different records.

We shall follow three positions in the log: the checkpoint from which Analysis starts, the earliest update that Redo must consider, and the next record Undo must examine for each unfinished transaction.

#### `RecoveryManager::recover` in `66-buzzdb.cpp:1370-1414` <a id="ch20-recoverymanager-recover-1370-1414"></a>

The new top-level recovery method. It now starts by reading the master record to find the last checkpoint, which reduces the scope of the log scan.

```cpp {1379-1381,1389-1390,1412-1413}
1370	    void recover() {
1371	        if (!logExists()) {
1372	            if (databaseHasExistingPages()) {
1373	                throwInconsistentDatabase("missing WAL file");
1374	            }
1375	            initializeEmpty();
1376	            return;
1377	        }
1378	
1379	        MasterRecord master_record = log_manager.readMasterRecord();
1380	        auto records = readRecordsForAnalysis(master_record);
1381	        auto analysis = analysisPass(
1382	            records,
1383	            master_record.checkpoint_begin_lsn != 0
1384	        );
1385	        next_txn_id = std::max(next_txn_id, analysis.next_txn_id);
1386	        printCheckpointStart(master_record, records);
1387	        const auto* recovery_records = &records;
1388	        std::vector<LogRecord> full_log_records;
1389	        if (needsRetainedLogForRecovery(master_record, records, analysis)) {
1390	            full_log_records = log_manager.readAll();
1391	            recovery_records = &full_log_records;
1392	        }
1393	        std::cout << "ARIES analysis: "
1394	                  << countCommittedTransactions(*recovery_records)
1395	                  << " committed transaction(s), "
1396	                  << countLoserTransactions(analysis)
1397	                  << " loser transaction(s), "
1398	                  << records.size()
1399	                  << " analysis log record(s), "
1400	                  << countRedoRecords(*recovery_records)
1401	                  << " redo record(s), "
1402	                  << countUndoRecords(*recovery_records, analysis)
1403	                  << " undo record(s)." << std::endl;
1404	        if (recovery_records->size() != records.size()) {
1405	            std::cout << "ARIES recovery: retained log has "
1406	                      << recovery_records->size()
1407	                      << " record(s) for redo/undo chains before the checkpoint."
1408	                      << std::endl;
1409	        }
1410	        printActiveTransactionTable(analysis);
1411	        printDirtyPageTable(analysis);
1412	        redoPass(*recovery_records, analysis);
1413	        undoPass(*recovery_records, analysis);
1414	    }
```

#### `RecoveryManager::readRecordsForAnalysis` in `66-buzzdb.cpp:1684-1704` <a id="ch20-recoverymanager-readrecordsforan-1684-1704"></a>

This helper function shows how the master record's LSN and offset are used to read only the relevant suffix of the log file for the Analysis phase.

```cpp {1686-1687,1697-1698}
1684	    std::vector<LogRecord> readRecordsForAnalysis(
1685	        const MasterRecord& master_record) {
1686	        if (master_record.checkpoint_begin_lsn == 0) {
1687	            return log_manager.readAll();
1688	        }
1689	
1690	        auto records = log_manager.readFromOffset(
1691	            master_record.checkpoint_begin_offset);
1692	        if (records.empty()) {
1693	            throw std::runtime_error(
1694	                "ARIES master record points past the end of buzzdb.log."
1695	            );
1696	        }
1697	        if (records.front().lsn != master_record.checkpoint_begin_lsn ||
1698	            records.front().type != LogRecordType::BEGIN_CHECKPOINT) {
1699	            throw std::runtime_error(
1700	                "ARIES master record does not point at BEGIN_CHECKPOINT."
1701	            );
1702	        }
1703	        return records;
1704	    }
```

#### `RecoveryManager::analysisPass` in `66-buzzdb.cpp:1829-1898` <a id="ch20-recoverymanager-analysispass-1829-1898"></a>

The updated Analysis phase. It loads the ATT and DPT from the END_CHECKPOINT record as a starting point and then scans forward to the end of the log to determine the final state at the time of the crash.

```cpp {1867-1868,1872-1873,1878,1885}
1829	    RecoveryAnalysis analysisPass(const std::vector<LogRecord>& records,
1830	                                  bool load_checkpoint_snapshot) const {
1831	        RecoveryAnalysis analysis;
1832	        bool checkpoint_snapshot_loaded = !load_checkpoint_snapshot;
1833	        for (const auto& record : records) {
1834	            analysis.next_txn_id = std::max(analysis.next_txn_id,
    ...
1867	            } else if (record.type == LogRecordType::END_CHECKPOINT &&
1868	                       !checkpoint_snapshot_loaded) {
1869	                for (const auto& txn : record.checkpoint_att) {
1870	                    auto current = analysis.active_transaction_table.find(txn.first);
1871	                    if (current == analysis.active_transaction_table.end() ||
1872	                        current->second.last_lsn < txn.second.last_lsn) {
1873	                        analysis.active_transaction_table[txn.first] = txn.second;
1874	                    }
1875	                    analysis.next_txn_id = std::max(analysis.next_txn_id,
1876	                                                    txn.first + 1);
1877	                }
1878	                for (const auto& page : record.checkpoint_dpt) {
1879	                    auto current = analysis.dirty_page_table.find(page.first);
1880	                    if (current == analysis.dirty_page_table.end() ||
1881	                        page.second < current->second) {
1882	                        analysis.dirty_page_table[page.first] = page.second;
1883	                    }
1884	                }
1885	                checkpoint_snapshot_loaded = true;
1886	            }
1887	
1888	            if (shouldRedoRecord(record)) {
1889	                PageID page_id = record.page_id;
1890	                LSN rec_lsn = record.lsn;
1891	                if (analysis.dirty_page_table.find(page_id) ==
1892	                    analysis.dirty_page_table.end()) {
1893	                    analysis.dirty_page_table[page_id] = rec_lsn;
1894	                }
1895	            }
1896	        }
1897	        return analysis;
1898	    }
```

#### `RecoveryManager::minRecLSN, RecoveryManager::needsRetainedLogForRecovery` in `66-buzzdb.cpp:1706-1735` <a id="ch20-recoverymanager-minreclsn-recove-1706-1735"></a>

The logic that determines the true starting point for the Redo phase. It finds the minimum recLSN from the Dirty Page Table, which can be much earlier than the checkpoint itself.

```cpp {1710-1711,1726-1727}
1706	    LSN minRecLSN(const RecoveryAnalysis& analysis) const {
1707	        LSN min_rec_lsn = 0;
1708	        for (const auto& [page_id, rec_lsn] : analysis.dirty_page_table) {
1709	            (void)page_id;
1710	            if (min_rec_lsn == 0 || rec_lsn < min_rec_lsn) {
1711	                min_rec_lsn = rec_lsn;
1712	            }
1713	        }
1714	        return min_rec_lsn;
1715	    }
1716	
1717	    bool needsRetainedLogForRecovery(
1718	        const MasterRecord& master_record,
1719	        const std::vector<LogRecord>& analysis_records,
1720	        const RecoveryAnalysis& analysis) {
1721	        if (master_record.checkpoint_begin_lsn == 0 ||
1722	            analysis_records.empty()) {
1723	            return false;
1724	        }
1725	
1726	        LSN min_rec_lsn = minRecLSN(analysis);
1727	        if (min_rec_lsn != 0 && min_rec_lsn < analysis_records.front().lsn) {
1728	            std::cout << "ARIES REDO: checkpoint DPT has recLSN "
1729	                      << min_rec_lsn
1730	                      << " before the checkpoint record, so redo/undo use the "
1731	                      << "retained log suffix." << std::endl;
1732	            return true;
1733	        }
1734	        return false;
1735	    }
```

See [`recover` (Chapter 19, lines 1135-1162)](../chapter19/chapter.md#ch19-recoverymanager-recover-1135-1162).

### The starting point for Analysis

The most significant performance improvement from checkpointing comes in the Analysis phase. Recall that the goal of Analysis is to scan the log and reconstruct the state of the buffer pool (the Dirty Page Table) and the status of all transactions (the Active Transaction Table) as they were at the exact moment of the crash. Without checkpoints, the only way to do this was to start at LSN 1 and read every single log record.

Consider the [`recover` (Chapter 19, lines 1135-1161)](../chapter19/chapter.md#ch19-recoverymanager-recover-1135-1162) method in BuzzDB before checkpoints were introduced.

The call to `log_manager.readAll()` is the bottleneck. It unconditionally loads the entire log file into memory. If the log is 100 GB, this step alone could exhaust system memory or take a large amount of time just for I/O.

With checkpointing, the recovery process has a much smarter entry point. The master record, always stored at a fixed location, acts as a pointer to the beginning of the most recent successful checkpoint. The recovery manager can now start by reading this pointer and then jumping directly to that location in the log, skipping the vast majority of historical records.

This new, bounded approach is immediately visible in the updated [`recover` (lines 1370-1383)](#ch20-recoverymanager-recover-1370-1414) method.

[`readRecordsForAnalysis`](#ch20-recoverymanager-readrecordsforan-1684-1704) seeks to the offset in the master record. It checks both the LSN and record type. If no checkpoint has been published it reads the whole log.

```lab checkpoint 3
Restart after LSN 170
Master | LSN 150
Analysis | 150 through 170
Transactions | T2 and T3
Minimum recLSN | 120
Redo from | 120
Analysis reads: 3 records
```

The example has three records from 150 through 170, inclusive. The dirty page table in the checkpoint gives 120 for P10 and 130 for P20. Thus analysis can omit the first five records, but redo needs the record at 120. The retained log must also suffice for undo.

This optimization is more than just reading fewer bytes from disk. The `analysisPass` function itself is now more intelligent. It no longer starts with an empty ATT and DPT. Instead, it knows that the log suffix it receives will contain an `END_CHECKPOINT` record. This record holds the snapshot of the ATT and DPT taken when the checkpoint was written. The analysis pass uses this snapshot as its baseline.

Trace the logic in the modified [`analysisPass` (lines 1829-1897)](#ch20-recoverymanager-analysispass-1829-1898).

The process works as follows:
1. The `analysisPass` begins scanning records from the `BEGIN_CHECKPOINT`.
2. It processes records as usual, tentatively adding entries to its ATT and DPT. For example, if a new transaction T1 starts after the `BEGIN_CHECKPOINT`, it will be added to the ATT.
3. When it encounters the `END_CHECKPOINT` record, it performs a step: it loads the ATT and DPT snapshots contained within that record. The logic in BuzzDB merges this snapshot with any information it has already gathered from records between the `BEGIN_CHECKPOINT` and `END_CHECKPOINT`. This "fast-forwards" the analysis, effectively applying the state of the system at the time of the checkpoint.
4. It then continues scanning from the `END_CHECKPOINT` to the end of the log. Any transaction that commits or aborts, or any new page that becomes dirty, will update the ATT and DPT accordingly.

By the time the scan reaches the end of the log, the `analysis` object contains the definitive state of transactions and dirty pages at the moment of the crash. This was achieved by reading only a small fraction of the total log, making the Analysis phase fast and scalable, regardless of how long the database has been running.

### Phase 2: Redo from the Oldest Dirty Page

With the Analysis phase now efficiently bounded by the last checkpoint, a natural question arises: does the Redo phase also start from the checkpoint? It is tempting to think so. If the checkpoint guarantees that all changes before it are on disk, then we should only need to replay the changes that happened after it. This assumption, however, is incorrect and would violate the correctness principles of ARIES.

The Redo phase follows the **Repeating History** principle. Its purpose is to restore the database to its exact state at the moment of the crash, including the contents of every page in the buffer pool. A page might have been modified by a transaction long before the last checkpoint, and due to the buffer manager's eviction policy, that dirty page might *still* be in memory and not yet flushed to disk when the crash occurred. The checkpoint does not force all dirty pages to disk; it merely records which pages were dirty at that time.

To guarantee correctness, the Redo phase must start replaying log records from a point that is guaranteed to be earlier than or equal to the oldest un-flushed change in the database. This point is determined by the Dirty Page Table. Recall that for each dirty page, the DPT stores a `recLSN` (Recovery LSN), which is the LSN of the *first* log record that caused the page to become dirty after it was last written to disk.

The true starting point for the Redo phase is the minimum `recLSN` across all entries in the DPT that was constructed during the Analysis phase. This `minRecLSN` can be, and often is, much older than the LSN of the last checkpoint.

Consider a concrete example to make this clear.

**Scenario:**
- **LSN 100:** Transaction T1 inserts a tuple into page P1. The buffer manager reads P1 from disk. The update is applied in memory. P1 is now dirty, and its `recLSN` is 100.
- **LSN 101-499:** Many other transactions run, modifying other pages. P1 remains in the buffer pool but is not chosen for eviction.
- **LSN 500:** The system initiates a checkpoint. It writes a `BEGIN_CHECKPOINT` record.
- **LSN 510:** The checkpoint process completes. It writes an `END_CHECKPOINT` record containing a snapshot of the DPT. This snapshot includes the entry `{PageID: P1, recLSN: 100}`.
- **LSN 511-599:** More transactions run.
- **LSN 600:** The system crashes. P1 was never flushed to disk.

Trace the recovery process:

1. **Analysis Phase:**
    - The recovery manager reads the master record, which points to the checkpoint at LSN 500.
    - It calls `readRecordsForAnalysis`, which reads the log from LSN 500 to LSN 600.
    - The `analysisPass` begins. When it processes the `END_CHECKPOINT` record at LSN 510, it loads the DPT snapshot, initializing its DPT with `{P1: 100}`.
    - It continues scanning to the end of the log (LSN 600). Suppose no other relevant changes occur. The final DPT at the end of analysis is `{P1: 100}`.

2. **Redo Phase Preparation:**
    - Before starting the Redo pass, the system must determine the starting LSN. It does this by finding the minimum `recLSN` in the final DPT.
    - In BuzzDB, the [`minRecLSN` (lines 1706-1714)](#ch20-recoverymanager-minreclsn-recove-1706-1735) helper function performs this calculation.

    - In our scenario, `minRecLSN` is called with the DPT containing `{P1: 100}`. It returns 100.

3. **Redo Phase Execution:**
    - The Redo phase must start its scan of the log from LSN 100, not LSN 500.
    - It will read the log record at LSN 100, see that it's an update to page P1, fetch P1's `pageLSN` from disk, and if `pageLSN < 100`, it will re-apply the update. This ensures that even if the on-disk version of P1 is stale, it will be brought up to date.

This logic reveals an implementation detail. The log records needed for the Redo phase (from `minRecLSN` to the checkpoint) might not have been loaded during the optimized analysis scan. BuzzDB must account for this. The `recover` method checks if the required Redo history is available (see [`needsRetainedLogForRecovery`, lines 1717-1735](#ch20-recoverymanager-minreclsn-recove-1706-1735)).

The `needsRetainedLogForRecovery` function compares the calculated `min_rec_lsn` with the LSN of the first record read for analysis (`analysis_records.front().lsn`, which is the checkpoint's LSN). If `min_rec_lsn` is older, it means the log suffix is insufficient.

In this situation, BuzzDB's strategy is simple and robust: it discards the log suffix and calls `log_manager.readAll()` to load the entire log into a separate vector, `full_log_records`. The Redo and Undo passes then operate on this complete set of records. While this seems to negate the benefit of the bounded analysis scan, it's important to remember two things. First, this full scan is only triggered when necessary for correctness. Second, the expensive part of recovery—the initial Analysis scan—was still fast. The subsequent Redo and Undo passes, even with the full log, are typically faster as they can seek through records more quickly. In many common crash scenarios, `minRecLSN` will be after the checkpoint, and this full read can be avoided entirely.

> #### True or false?
>
> If Analysis starts at LSN 120 and finishes with dirty page entries having `recLSN` values 70 and 150, Redo can start at 70.
>
> **True.** The smaller entry is 70. The snapshot preserved the obligation to consider the earlier update even though Analysis need not reconstruct it from scratch.

### Phase 3: Undo Losers

After a fast Analysis phase and a correct Redo phase, the final step is to handle the "loser" transactions—those that were active at the time of the crash and had not yet committed or fully aborted. The job of the Undo phase is to roll back the changes made by these losers, ensuring the atomicity of transactions.

The good news is that the core logic of the Undo phase is completely unaffected by the introduction of checkpoints. The process remains the same:
1. Identify the set of loser transactions from the final Active Transaction Table produced by the Analysis phase.
2. For each loser transaction, start with the LSN of its last action (its `lastLSN` from the ATT).
3. Follow the `prevLSN` chain backward for that transaction, record by record.
4. For each update record encountered, write a corresponding Compensation Log Record (CLR) to the log and apply the undo operation to the page.
5. Continue until the transaction's `BEGIN` record is reached.

The active transaction table gives us a `lastLSN` for each unfinished transaction. From there Undo follows `prevLSN` back through the transaction's history, crossing the checkpoint if it has to.

If the dirty page table calls for an earlier record, v066 reads the full retained log and passes it to both Redo and Undo. The converse does not follow. Suppose all the pages have been written, but T2 is still active and its last update is at 130. A scan beginning at 150 omits the very record with which Undo must begin. `needsRetainedLogForRecovery` tests the dirty page table, not T2's chain. In this case the test alone is insufficient.

---

#### Check Your Understanding

Here's a case where Analysis, Redo, and Undo each have a different interest in the same stretch of log.

A database system crashes. The master record indicates that the last successful checkpoint began at **LSN 1000**. The `END_CHECKPOINT` record for this checkpoint contains the following state snapshots:
- **Active Transaction Table (ATT):** `{T1: {status: RUNNING, last_lsn: 950}}`
- **Dirty Page Table (DPT):** `{P5: {recLSN: 800}, P8: {recLSN: 980}}`

After the checkpoint was written, but before the crash, the following relevant log record was written:
- **LSN 1050:** An update record for transaction T1 modifying page P5.

The system crashes at **LSN 1100**.

1. **What LSN does the Analysis phase start scanning from?**
2. **What LSN does the Redo phase start scanning from?**
3. **Is transaction T1 a "loser" that needs to be undone?**

**Answers:**

1. The Analysis phase starts its scan from **LSN 1000**. The recovery manager reads the master record, which points it to the `BEGIN_CHECKPOINT` record at LSN 1000. It will read the log from this point to the end (LSN 1100).

2. The Redo phase starts its scan from **LSN 800**. Here's why:
    - The Analysis phase loads the DPT snapshot from the checkpoint, which is `{P5: 800, P8: 980}`.
    - It then processes the record at LSN 1050, which is an update to P5. Since P5 is already in the DPT, its `recLSN` does not change. The `recLSN` marks the *first* LSN that made the page dirty.
    - At the end of Analysis, the final DPT is `{P5: 800, P8: 980}`.
    - The `minRecLSN` function finds the minimum of all `recLSN` values in this table, which is 800. Therefore, the Redo scan must begin at LSN 800 to ensure all potential un-flushed changes are replayed.

3. **Yes.** T1 was active at the checkpoint and updated P5 at LSN 1050. There's no commit before the crash. Undo can follow the chain back to LSN 950, even though Analysis began at 1000.

Age alone did not entitle us to discard the old reservation. The absence of any further use for its log record did. There is another assumption about the reservation service we can now dispense with. We have generally let one agent finish a booking before another consulted it.

## Key Terms

### What survives a checkpoint

**Fuzzy checkpoint.** The database records its recovery state [without stopping transactions](#fuzzy-vs-quiescent-checkpoints). A booking can start before the checkpoint, change a page halfway through it, and commit after it ends.

**Master record.** A durable pointer that tells Analysis where to start. BuzzDB's [`MasterRecord`](#ch20-masterrecord-readmasterrecordfil-863-885) stores the log sequence number and byte offset of a `BEGIN_CHECKPOINT` record. The snapshot itself is in the matching `END_CHECKPOINT`.

**Active transaction table (ATT).** A list of transactions that haven't finished. Each [entry](#taking-a-snapshot-of-runtime-state) gives the transaction's status and the log sequence number of its latest record.

**Dirty page table (DPT).** A list of pages whose disk copies might be out of date. A page flushed after [BuzzDB takes the snapshot](#ch20-recoverymanager-checkpoint-1589-1629) will still appear in the checkpoint's DPT.

### Reading the log sequence numbers

A **log sequence number (LSN)** identifies a record and places it in log order. Four names recur in the recovery code. Two belong to pages, and two let us walk through a transaction.

**recLSN.** The earliest update that might be missing from a particular page on disk. The smallest `recLSN` in the reconstructed DPT tells [Redo where to start looking](#phase-2-redo-from-the-oldest-dirty-page).

**pageLSN.** The latest logged change reflected in this copy of the page. If Redo finds an update at LSN 52 and the page it reads from disk already has `pageLSN` 52, it leaves the page alone.

**lastLSN.** The most recent log record for one transaction. When [Undo](#phase-3-undo-losers) picks up an unfinished booking, its first stop is the `last_lsn` in that transaction's ATT entry.

**prevLSN.** The link from a [log record](#ch20-logrecord-722-736) to the preceding record for the same transaction. Thousands of other bookings can come between the two without adding a single step to that walk.

## Exercises

### Two seconds for Analysis

The reservations system writes a steady 12 MiB of log per second, including checkpoint records. At restart, Analysis can scan 240 MiB per second. The operations team wants that scan to take at most two seconds.

One proposal starts a checkpoint every 30 seconds. The other starts one every 60 seconds. In either case, six seconds elapse between writing `BEGIN_CHECKPOINT` and making the new master record durable. Bookings continue at the usual rate.

1. For each schedule, put the crash just before the new master record becomes durable. How far back must [Analysis](#ch20-recoverymanager-readrecordsforan-1684-1704) go? Calculate the log volume and scan time, ignoring seek and startup costs.
2. If the team can choose any interval, how far apart can it start checkpoints and still meet the two-second budget?
3. The ticket agents would like to know whether they can resume taking bookings within those same two seconds. Give one example of work the calculation leaves out.

### Two crashes, one log

The master record points to a checkpoint that began at LSN 40 and ended at 41. The next checkpoint begins at 70 and ends at 71. A transaction is still active, so BuzzDB keeps the entire log.

Consider two runs of [`RecoveryManager::checkpoint`](#ch20-recoverymanager-checkpoint-1589-1629). In both runs the durable log ends at 71.

- **Crash A.** The call to `forceLogUpTo(end_lsn)` has returned. BuzzDB hasn't called `writeMasterRecord` yet.
- **Crash B.** The new master record has just reached disk.

For each crash, give the first LSN that Analysis reads and the LSN of the record that supplies the checkpoint tables. In which run does Analysis read both `END_CHECKPOINT` records? Find the test in [`analysisPass`](#ch20-recoverymanager-analysispass-1829-1898) that decides whether to use the second snapshot.

### Three seat requests, two flights

Pages P4 and P9 hold the available seat counts for two flights. T1 tries to book two seats on the first flight, one at a time. T2 books a seat on the second. Here is the entire durable log at the crash.

| LSN | Record | prevLSN |
| ---: | :--- | ---: |
| 1 | T1 begins | 0 |
| 2 | T1, P4: 20 to 19 | 1 |
| 3 | Start checkpoint | |
| 4 | End checkpoint | |
| 5 | T2 begins | 0 |
| 6 | T2, P9: 10 to 9 | 5 |
| 7 | T1, P4: 19 to 18 | 2 |
| 8 | T2 commits | 6 |
| 9 | T2 ends | 8 |

The master record points to LSN 3. The checkpoint lists just T1 in the ATT (running, `lastLSN` 2) and just P4 in the DPT (`recLSN` 2). At the crash, the disk copy of P4 shows 19 seats and `pageLSN` 2. P9 still shows 10 seats and `pageLSN` 0.

1. Reconstruct the ATT and DPT at the end of Analysis. Which two LSNs does [`needsRetainedLogForRecovery`](#ch20-recoverymanager-minreclsn-recove-1706-1735) compare? Does [`recover`](#ch20-recoverymanager-recover-1370-1414) read the older log records?
2. For each update, decide whether Redo changes the page. Record the seat counts at the end of Redo, before Undo gets a turn.
3. Follow the transaction links through Undo. Which updates does it reverse, and in what order? How many seats can the airline offer on each flight when the counter reopens?

### Cumulative Problem: A checkpoint during a booking

At LSN 40 a booking changes a seat. A checkpoint begins at 80, records the active booking and the dirty seat page, and is published. At 110 the booking inserts a hold. No page has been written since 40 and the log is durable through 110 when the machine fails.

1. Mark the first record needed by Analysis, the first candidate for Redo and the chain needed by Undo. What goes wrong if the log before 80 is discarded?
2. Repeat with a durable commit at 120 and both pages still dirty. Which reason for retaining 40 has disappeared? Which remains?

## Recommended Papers

### Repeating history after a checkpoint

[ARIES: A Transaction Recovery Method Supporting Fine-Granularity Locking and Partial Rollbacks Using Write-Ahead Logging](https://research.ibm.com/publications/aries-a-transaction-recovery-method-supporting-fine-granularity-locking-and-partial-rollbacks-using-write-ahead-logging)

C. Mohan, Don Haderle, Bruce Lindsay, Hamid Pirahesh, and Peter Schwarz. *ACM Transactions on Database Systems*, 1992.

A checkpoint for two flights can record a dirty seat page for one and an active transaction on the other. The oldest required update need not belong to the oldest active transaction.

### Changing the order of writes

[Write-Behind Logging](https://www.vldb.org/pvldb/vol10/p337-arulraj.pdf)

Joy Arulraj, Matthew Perron, and Andrew Pavlo. *Proceedings of the VLDB Endowment*, 2016.

Forcing a log record and forcing the page it describes are separate operations. The checkpoint can shorten the reconstruction of the dirty page table without shortening the lifetime of every log record it names.
