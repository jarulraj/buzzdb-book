# Glossary and Index

The web and PDF editions combine the definitions in each chapter's **Key Terms** with the entries and cross-references below.

## Additional terms and connections

**ACID.** Atomicity, consistency, isolation and durability. A transaction may have one property without another. For instance, a transaction that never commits a partial booking may nevertheless lose a completed booking on restart. [Ch. 16: the four properties](chapter16/chapter.md#properties-of-transactions).

**Access path.** [Ch. 7: ordering and hashing](chapter07/chapter.md#ordered-and-hashed-access) and [Ch. 29: choosing a scan](chapter29/chapter.md#access-to-a-single-table).

**Aggregation.** [Ch. 13: one entry per group](chapter13/chapter.md#hash-aggregation) and [Ch. 15: summing several values at once](chapter15/chapter.md#batches-and-simd-instructions).

**Atomicity.** Compare [Ch. 17: changing the root](chapter17/chapter.md#commit-abort-and-recovery) with [Ch. 19: reversing unfinished changes](chapter19/chapter.md#undo-of-unfinished-transactions).

**B+ tree.** A balanced search tree with data entries at the leaves. Internal nodes direct the search. A range query locates the first qualifying entry and then follows the leaves in key order. [Ch. 9: range search](chapter09/chapter.md#ch9-bplustree-rangequery-621-647), [splitting a node](chapter09/chapter.md#ch9-bplustree-splitnode-744-794) and [bulk loading](chapter09/chapter.md#deletion-and-bulk-loading).

**Buffer pool.** The frames in which the buffer manager keeps pages available for use. A page can be absent from the pool without being absent from the file. [Ch. 5: fetching a page](chapter05/chapter.md#ch5-buffermanager-getpage-396-416) and [Ch. 6: choosing a victim](chapter06/chapter.md#comparing-replacement-policies).

**Cardinality.** [Ch. 27: estimated and actual row counts](chapter27/chapter.md#row-counts-and-running-times) and [Ch. 28: the consequences for join order](chapter28/chapter.md#greedy-search).

**Cascades.** A framework for searching among equivalent expressions for a plan that supplies the required physical properties. The same expression may have different winners for ordered and unordered output. [Ch. 30: task queue](chapter30/chapter.md#the-task-queue) and [enforcing an order](chapter30/chapter.md#required-physical-properties).

**Checkpoint.** A record of recovery information from which the system can resume analysis. It need not mark the earliest log record still required for redo or undo. [Ch. 20: checkpoint procedure](chapter20/chapter.md#ch20-recoverymanager-checkpoint-1589-1629) and [restart](chapter20/chapter.md#restart-from-a-checkpoint).

**Deadlock.** [Ch. 21: waiting for a lock](chapter21/chapter.md#waiting-for-a-lock) and [Ch. 22: finding a cycle](chapter22/chapter.md#ch22-directedgraph-2908-2964).

**Dirty page.** [Ch. 5: eviction](chapter05/chapter.md#ch5-buffermanager-evict-384-394), [Ch. 18: forcing the log before a page write](chapter18/chapter.md#ch18-buffermanager-forcelogbeforepage-1061-1093), [Ch. 19: the dirty page table](chapter19/chapter.md#the-dirty-page-table) and [Ch. 20: choosing the start of redo](chapter20/chapter.md#phase-2-redo-from-the-oldest-dirty-page).

**Hash index.** An index that uses the hash of a search key to restrict the entries to be examined. A matching hash value does not establish that the keys are equal. [Ch. 8: probing](chapter08/chapter.md#a-fixed-capacity-hash-index) and [growth](chapter08/chapter.md#dynamic-hashing).

**Hash join.** An equality join that builds a hash table on one input and probes it with the other. If the build side has three matches, one probe can yield three pairs. [Ch. 26: implementation](chapter26/chapter.md#ch26-hashjoinoperator-3130-3191) and [Ch. 31: filtering before the join](chapter31/chapter.md#filtering-with-information-obtained-during-execution).

**Index.** Compare [Ch. 8: equality search](chapter08/chapter.md#hash-functions-and-equality-search), [Ch. 9: interval search](chapter09/chapter.md#interval-searches) and [Ch. 10: similarity search](chapter10/chapter.md#similarity-search-in-vector-spaces).

**Iterator.** [Ch. 11: the one-row test](chapter11/chapter.md#the-one-row-test), [Ch. 12: selection](chapter12/chapter.md#selection-as-an-operator) and [Ch. 13: waiting for a group to finish](chapter13/chapter.md#when-is-a-group-complete).

**Join.** An inner join returns a result for each pair of input rows satisfying its condition. A row may occur in several such pairs or in none. [Ch. 26: algorithms](chapter26/chapter.md#comparison-of-the-algorithms), [Ch. 28: order](chapter28/chapter.md#the-order-of-joins) and [Ch. 29: use of an index](chapter29/chapter.md#an-index-on-the-inner-relation).

**Lost update.** One writer replaces a value using a copy that predates another writer's correction. The writes need not occur simultaneously. [Ch. 1: the two clerks](chapter01/chapter.md#shared-files) and [Ch. 21: exclusive locks](chapter21/chapter.md#shared-and-exclusive-modes).

**Page.** [Ch. 3: page addresses](chapter03/chapter.md#file-access-in-buzzdb), [Ch. 4: slots](chapter04/chapter.md#slotted-pages) and [Ch. 5: page residence](chapter05/chapter.md#page-residence-and-modification).

**Page table.** In [Ch. 17: shadow paging](chapter17/chapter.md#the-page-table), a page table maps logical pages to physical blocks. It answers a different question from the buffer manager's page table.

**Phantom.** [Ch. 22: protecting an empty answer](chapter22/chapter.md#phantoms) and [Ch. 23: isolation levels](chapter23/chapter.md#sql-isolation-levels).

**Query plan.** [Ch. 14: translation](chapter14/chapter.md#construction-of-a-physical-plan), [Ch. 27: pricing a plan](chapter27/chapter.md#choosing-a-plan-by-estimated-cost) and [Ch. 30: preserving an order](chapter30/chapter.md#required-physical-properties).

**R-tree.** A search tree that groups spatial objects by enclosing rectangles. A query window can intersect several rectangles at one level, requiring a search of several children. [Ch. 10: spatial search](chapter10/chapter.md#r-trees).

**Serializability.** Agreement with some serial execution of the transactions, including the values read. [Ch. 23: the graph test](chapter23/chapter.md#the-precedence-graph-test), [Ch. 24: choosing the order in advance](chapter24/chapter.md#the-prescribed-serial-order) and [Ch. 25: a counterexample under snapshot isolation](chapter25/chapter.md#write-skew).

**Shadow paging.** A method of installing changes by switching to a new page mapping. Unmodified pages can be shared between versions. [Ch. 17: the first write](chapter17/chapter.md#the-first-write-to-a-page) and [Ch. 18: an alternative using a log](chapter18/chapter.md#write-ahead-logging).

**Transaction.** [Ch. 16: an interrupted reservation](chapter16/chapter.md#an-interrupted-reservation) and [Ch. 19: recovery of two bookings](chapter19/chapter.md#recovery-of-two-bookings).

**Tuple.** [Ch. 2: fields](chapter02/chapter.md#fields-and-tuples), [Ch. 4: record formats](chapter04/chapter.md#record-formats) and [Ch. 11: retrieving a tuple](chapter11/chapter.md#ch11-scanoperator-642-695).

**Write skew.** [Ch. 25: two reservations for one customer](chapter25/chapter.md#the-booking-constraint-in-buzzdb) and [the cycle test](chapter25/chapter.md#cycle-and-pivot-tests-at-commit).
