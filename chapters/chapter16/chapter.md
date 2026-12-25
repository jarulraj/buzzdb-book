# Chapter 16: Mutable Tables and Transaction Boundaries

A transaction draws a boundary around changes that belong together. In BuzzDB we can see exactly how much work remains once the database recognizes that boundary.

## The Perils of Change

To the passenger at the ticket counter, holding seat `1A` is one request. In BuzzDB it takes three statements. One changes the status of the seat, one puts Garcia's name on it, and the third adds a row to `holds`.

The most interesting argument to `executeTransaction` below is the `2` just after the closing brace. It tells BuzzDB to crash after the second statement. When the service comes back, the seat and the list of holds had better agree.

A **failure** can leave a change half finished. **Concurrency** gives us a related problem even on a perfectly healthy server: another agent might consult the list halfway through the change.

#### `main` in `50-buzzdb.cpp:2131-2148` <a id="ch16-main-2131-2148"></a>

The main driver code that executes a multi-statement transaction and simulates a crash partway through, providing the central motivating problem for the chapter.

```cpp {2140-2144}
2131	int main() {
2132	
2133	    auto start = std::chrono::high_resolution_clock::now();
2134	
2135	    {
2136	        BuzzDB db;
2137	        DatabaseImporter::importFile(db, "booking.txt");
2138	
2139	        try {
2140	            db.executeTransaction({
2141	                "UPDATE seats SET status = held WHERE seat_no = 1A",
2142	                "UPDATE seats SET customer = garcia WHERE seat_no = 1A",
2143	                "INSERT INTO holds VALUES (1, 1, garcia, open)",
2144	            }, 2);
2145	        } catch (const std::runtime_error& crash) {
2146	            std::cout << crash.what() << std::endl;
2147	        }
2148	    }
```

#### `main` in `50-buzzdb.cpp:2150-2160` <a id="ch16-main-2150-2160"></a>

The code block that runs after the simulated crash, showing the database state upon restart and demonstrating that the partial transaction's effects were lost.

```cpp {2159}
2150	    std::cout << "\nRestart after crash\n";
2151	    {
2152	        BuzzDB db;
2153	        DatabaseImporter::importFile(db, "booking.txt");
2154	        db.executeStatementsAndQueries({
2155	            "SELECT {*} FROM flights",
2156	            "SELECT {*} FROM seats",
2157	            "SELECT {*} FROM holds",
2158	        });
2159	        checkBookingInvariant(db);
2160	    }
```

#### `checkBookingInvariant` in `50-buzzdb.cpp:2080-2129` <a id="ch16-checkbookinginvariant-2080-2129"></a>

A function that checks an application-level consistency rule (an invariant), providing a concrete example of what it means for the database to be in a 'consistent state'.

```cpp {2100,2110-2113,2118}
2080	void checkBookingInvariant(BuzzDB& db) {
2081	    auto& seatsMetadata = db.catalog.getTable("seats");
2082	    auto& holdsMetadata = db.catalog.getTable("holds");
    ...
2097	    bool ok = true;
2098	    std::cout << "\nBooking invariant check\n";
2099	    for (const auto& seat : seats) {
2100	        if (seat->fields[seatStatusColumn]->asString() != "held") {
2101	            continue;
2102	        }
2103	
2104	        int seatId = seat->fields[seatIdColumn]->asInt();
2105	        std::string seatNo = seat->fields[seatNoColumn]->asString();
2106	        std::string customer = seat->fields[seatCustomerColumn]->asString();
2107	
2108	        bool foundOpenHold = false;
2109	        for (const auto& hold : holds) {
2110	            if (hold->fields[holdSeatIdColumn]->asInt() == seatId &&
2111	                hold->fields[holdCustomerColumn]->asString() == customer &&
2112	                hold->fields[holdStatusColumn]->asString() == "open") {
2113	                foundOpenHold = true;
2114	                break;
2115	            }
2116	        }
2117	
2118	        if (!foundOpenHold) {
2119	            std::cout << "Invariant violation: seat " << seatNo
2120	                      << " is held for " << customer
2121	                      << " but has no matching open hold." << std::endl;
2122	            ok = false;
2123	        }
2124	    }
2125	
2126	    if (ok) {
2127	        std::cout << "Booking invariant holds." << std::endl;
2128	    }
2129	}
```

In this chapter, we will confront these perils head-on. We will begin by focusing on the problem of failures, demonstrating how a seemingly straightforward operation can leave the database in a corrupted, nonsensical state if it is interrupted partway through. This exploration will motivate the need for the most fundamental concept in data integrity: the transaction.

### A Motivating Example: The Interrupted Booking

Imagine we are building a simple airline booking system. When a customer, Garcia, decides to reserve seat `1A` on a flight, our application needs to record this fact in the database. This single logical action—"hold seat 1A for Garcia"—requires several distinct changes to our data.

First, we must update the `seats` table to change the status of seat `1A` from `open` to `held`. Second, we need to record *who* is holding it by updating the `customer` column for that same seat. Third, we must create a corresponding record in a separate `holds` table to track the details of the reservation, such as its expiration time or current status. Only when all three of these steps are complete is the booking process finished and the database consistent with our business rules.

This leads to a critical application-level rule, or **invariant**: for the database to be in a valid state, any seat marked as `held` must have a corresponding `open` record in the `holds` table. If a seat is marked `held` but no such record exists, our data is inconsistent. We might show the seat as unavailable to other customers, but our system has no record of the hold, cannot process payment for it, and cannot release it if the customer abandons the booking.

BuzzDB includes a function, `checkBookingInvariant`, that programmatically verifies this rule. It scans the `seats` table, and for every row where `status` is `held`, it ensures a matching entry can be found in the `holds` table.

Let's see what happens when we try to perform this booking operation in a database that is not prepared for system failures. The [`main` (lines 2140-2144)](#ch16-main-2131-2148) function in BuzzDB sets up exactly this scenario.

This code attempts to execute the three SQL statements required to book the seat. However, the `executeTransaction` method has been given a special instruction: the `2` tells it to simulate a catastrophic system crash immediately after executing the second statement. Let's trace the state of our database tables through this process to understand the consequences.

#### State 1: Before the Operation

Initially, seat `1A` is available. The `seats` table contains a row for it with a status of `open`, and the `holds` table is empty.

**`seats` table**

| id | flight_id | seat_no | status | customer |
|----|-----------|---------|--------|----------|
| 1  | 1         | 1A      | open   | NULL     |
| 2  | 1         | 1B      | open   | NULL     |
|... | ...       | ...     | ...    | ...      |

**`holds` table**

*(empty)*

At this point, the booking invariant holds true. The `checkBookingInvariant` function would find no seats with a `held` status, so its check would pass vacuously.

#### State 2: After the First `UPDATE`

The first statement, `UPDATE seats SET status = held WHERE seat_no = 1A`, runs successfully. The database system finds the correct row on disk and modifies its `status` field.

**`seats` table**

| id | flight_id | seat_no | status | customer |
|----|-----------|---------|--------|----------|
| 1  | 1         | 1A      | **held**   | NULL     |
| 2  | 1         | 1B      | open   | NULL     |
|... | ...       | ...     | ...    | ...      |

The database is now in a transiently inconsistent state. Our invariant is violated: seat `1A` is marked `held`, but no corresponding record exists in the `holds` table. This is expected mid-operation, but it's a dangerous state to be in if the system were to crash.

#### State 3: After the Second `UPDATE` (The Crash Point)

Next, the second statement, `UPDATE seats SET customer = garcia WHERE seat_no = 1A`, executes. The system again modifies the row for seat `1A`, filling in the customer's name.

**`seats` table**

| id | flight_id | seat_no | status | customer |
|----|-----------|---------|--------|----------|
| 1  | 1         | 1A      | held   | **garcia** |
| 2  | 1         | 1B      | open   | NULL     |
|... | ...       | ...     | ...    | ...      |

Immediately after this write, BuzzDB throws an exception to simulate a crash. Control jumps out of the batch, so the third statement, the crucial `INSERT` into `holds`, never runs. The process itself is still very much alive. It's about to play the part of the restarted database.

#### State 4: After Restart

The `main` function continues by simulating a system reboot. It creates a new [`BuzzDB` (lines 2150-2159)](#ch16-main-2150-2160) instance, which re-opens the same database files from disk.

Because the first two `UPDATE` operations were written to the database files before the crash, their effects are permanent. The database restarts in the exact state it was in at the moment of failure. The `seats` table shows seat `1A` as held by Garcia, but the `holds` table remains empty.

When `checkBookingInvariant` is called on this restored database, it finds the `held` seat and searches for a matching hold. It finds none. The check fails, and the program reports the inconsistency:

```
Booking invariant check
Invariant violation: seat 1A is held for garcia but has no matching open hold.
```

This is a serious form of data corruption. The database is now in a state that should not be possible according to our application's logic. The booking is a ghost: partially there, yet incomplete. This partial update has damaged the integrity of our data.

### The 'All or Nothing' Principle

The interrupted booking example reveals a fundamental requirement for any database that handles modifications: operations that involve multiple, distinct writes must be treated as a single, indivisible unit. We cannot tolerate a situation where some of the changes are saved and others are lost. The entire logical operation must either complete successfully, or it must have no effect on the database at all.

This is the "all or nothing" principle. In database systems, this guarantee is called **atomicity**. An operation is atomic if it is, from the perspective of the database, irreducible. The three SQL statements that constitute our booking operation should be bundled together into one such atomic unit. This unit of work is called a **transaction**.

When we wrap our booking statements in a transaction, we are making a contract with the database system. We are saying: "Execute these three statements as a single atomic block. If all of them succeed, make their changes permanent." This successful completion is called a **commit**. Upon commit, all changes made within the transaction are durably saved and become visible to other users.

Conversely, if anything goes wrong—a system crash, a power failure, or even an explicit command to abort—the contract requires the database to undo any partial changes made by the transaction. This process is called a **rollback**. After a crash and subsequent restart, a rolled-back transaction must leave the database in the exact state it was in before the transaction ever began. In our example, a proper transaction system would ensure that after the crash, seat `1A` is once again `open` and its `customer` is `NULL`, as if the failed booking attempt had never happened.

The `executeTransaction` function in BuzzDB is named to suggest this is the behavior it should provide. However, as our experiment shows, a simple implementation that just executes statements in sequence does not fulfill the promise of atomicity. Achieving true atomicity requires sophisticated internal machinery, typically involving a system of logging and recovery, which we will begin to explore in the next section. Without these mechanisms, every write to the database is a gamble against failure.

---

#### Check Your Understanding

1.  **Scenario Analysis:** In the booking example, what would the final state of the `seats` and `holds` tables be if the crash happened after only the *first* `UPDATE` statement? Would the `checkBookingInvariant` function still fail after the restart? Why or why not?

2.  **Modeling a Transfer:** A common database operation is transferring funds between two bank accounts. This requires at least two `UPDATE` statements: one to debit the source account (e.g., `UPDATE accounts SET balance = balance - 100 WHERE id = A`) and one to credit the destination account (e.g., `UPDATE accounts SET balance = balance + 100 WHERE id = B`). Describe the inconsistent state and the real-world consequences if a system crash occurs between these two updates.

3.  **Real-World Failures:** The `executeTransaction` function in our example simulates a crash at a specific line of code. In a production database system, what are three different real-world events that could cause a transaction to be interrupted in a similar way, requiring a rollback upon recovery?

## A Path for Writing: DML Operators

For much of our journey so far, we have treated the database as a static artifact. We have built a sophisticated engine for pulling data out of tables, filtering it, joining it, and projecting it into new forms. This read-only perspective is a powerful simplification for understanding query execution, but it sidesteps a fundamental purpose of most database systems: managing data that changes over time. Real-world systems are dynamic. New orders are placed, user profiles are updated, and old records are archived.

To support this dynamism, a database needs a clear and robust path for writing data. This isn't as simple as opening a file and appending bytes. Changes must be managed in a way that is consistent with the rest of the system's architecture. If our query engine is built on the iterator model, where each step in a query is a self-contained operator, how should a request to insert a new row be handled? Should it be a special, one-off function, or should it also be an operator that fits neatly into a query plan?

This question of architectural consistency is not merely academic. A well-designed write path allows the system to compose operations in powerful ways. For example, a user might want to archive all orders older than five years by moving them from an `orders` table to an `orders_archive` table. This operation is a combination of reading (`SELECT`) and writing (`INSERT` and `DELETE`). If the mechanisms for reading and writing are part of the same conceptual framework, such complex operations become straightforward to plan and execute. If they live in separate worlds, the system becomes a patchwork of special cases, harder to maintain and extend.

Source excerpts:

#### `BuzzDB::insert` in `44-buzzdb.cpp:1317-1342` <a id="ch16-buzzdb-insert-1317-1342"></a>

The pre-mutation implementation of insert, showing a monolithic, hardcoded approach to writing data that is tightly coupled to the main BuzzDB class.

```cpp {1325,1328-1330}
1317	    // insert function
1318	    void insert(int key, int value) {
1319	        tuple_insertion_attempt_counter += 1;
1320	
1321	        if(tuple_insertion_attempt_counter >= max_number_of_tuples){
1322	            return;
1323	        }
1324	
1325	        bool status = try_to_insert(key, value);
1326	
1327	        // Try again after extending the database file
1328	        if(status == false){
1329	            buffer_manager.extend();
1330	            bool status2 = try_to_insert(key, value);
1331	            assert(status2 == true);
1332	        }
1333	
1334	        //newTuple->print();
1335	
1336	        // Skip deleting tuples only once every hundred tuples
1337	        if (tuple_insertion_attempt_counter % 100 != 0){
1338	            auto& page = buffer_manager.getPage(0);
1339	            page->deleteTuple(0);
1340	            buffer_manager.flushPage(0);
1341	        }
1342	    }
```

#### `InsertOperator, UpdateOperator, DeleteOperator` in `45-buzzdb.cpp:1301-1465` <a id="ch16-insertoperator-updateoperator-de-1301-1465"></a>

The introduction of dedicated physical operators for INSERT, UPDATE, and DELETE, establishing a formal, extensible write path within the iterator model.

```cpp {1334-1335,1405,1462}
1301	class InsertOperator : public Operator {
    ...
1327	    bool next() override {
1328	        if (executed) {
1329	            return false;
1330	        }
1331	
1332	        for (size_t pageId = 0; pageId < bufferManager.getNumPages(); ++pageId) {
1333	            auto& page = bufferManager.getPage(pageId);
1334	            if (page->addTuple(makeTuple())) {
1335	                bufferManager.flushPage(pageId);
1336	                insertedCount = 1;
1337	                executed = true;
1338	                return true;
1339	            }
    ...
1363	class UpdateOperator : public Operator {
    ...
1393	            for (size_t slot = 0; slot < MAX_SLOTS; ++slot) {
1394	                auto tuple = page->getTuple(slot);
1395	                if (!tuple || !predicate->check(tuple->fields)) {
1396	                    continue;
1397	                }
1398	
1399	                for (const auto& assignment : assignments) {
1400	                    if (assignment.first >= tuple->fields.size()) {
1401	                        throw std::runtime_error("UPDATE column is out of range.");
1402	                    }
1403	                    tuple->fields[assignment.first] = assignment.second.clone();
1404	                }
1405	                if (!page->updateTuple(slot, std::move(tuple))) {
1406	                    throw std::runtime_error("Updated tuple no longer fits in its slot.");
1407	                }
1408	                updatedCount++;
    ...
1430	class DeleteOperator : public Operator {
    ...
1457	            for (size_t slot = 0; slot < MAX_SLOTS; ++slot) {
1458	                auto tuple = page->getTuple(slot);
1459	                if (!tuple || !predicate->check(tuple->fields)) {
1460	                    continue;
1461	                }
1462	                page->deleteTuple(slot);
1463	                deletedCount++;
1464	                pageUpdated = true;
1465	            }
```

#### `SlottedPage::getTuple, updateTuple, deleteTuple` in `45-buzzdb.cpp:285-316` <a id="ch16-slottedpage-gettuple-updatetuple-285-316"></a>

The new methods on SlottedPage that provide the low-level mechanics for reading, updating, and deleting individual tuples within a page.

```cpp {294,304-305,315}
285	    std::unique_ptr<Tuple> getTuple(size_t index) const {
286	        Slot* slot_array = reinterpret_cast<Slot*>(page_data.get());
287	        if (index >= MAX_SLOTS || slot_array[index].empty) {
288	            return nullptr;
289	        }
290	
291	        assert(slot_array[index].offset != INVALID_VALUE);
292	        const char* tuple_data = page_data.get() + slot_array[index].offset;
293	        std::istringstream iss(std::string(tuple_data, slot_array[index].length));
294	        return Tuple::deserialize(iss);
295	    }
296	
297	    bool updateTuple(size_t index, std::unique_ptr<Tuple> tuple) {
298	        Slot* slot_array = reinterpret_cast<Slot*>(page_data.get());
299	        if (index >= MAX_SLOTS || slot_array[index].empty) {
300	            return false;
301	        }
302	
303	        auto serializedTuple = tuple->serialize();
304	        if (serializedTuple.size() > slot_array[index].length) {
305	            return false;
306	        }
307	
308	        std::memcpy(page_data.get() + slot_array[index].offset,
309	                    serializedTuple.c_str(),
310	                    serializedTuple.size());
311	        return true;
312	    }
313	
314	    void deleteTuple(size_t index) {
315	        Slot* slot_array = reinterpret_cast<Slot*>(page_data.get());
316	        size_t slot_itr = 0;
```

In this section, we will explore BuzzDB's evolution from a simple, direct-write function to a flexible, operator-based system for modifying data. We will see how integrating writes into the iterator model not only cleans up the architecture but also lays the groundwork for more complex and powerful data management capabilities.

### Beyond SELECT: Introducing DML

The Structured Query Language (SQL) is often thought of as a tool for asking questions, but it is just as capable of making statements that change the state of the database. The subset of SQL dedicated to these changes is known as the **Data Manipulation Language**, or **DML**. While the Data Query Language (DQL) consists primarily of the `SELECT` statement, DML provides the fundamental verbs for altering the contents of tables.

The three core DML commands are:

1.  **`INSERT`**: Adds new rows to a table. A typical `INSERT` statement specifies the target table and the values for the new row. For example, `INSERT INTO products (id, name, price) VALUES (101, 'Flux Capacitor', 1299.99);` adds a single new product.
2.  **`UPDATE`**: Modifies existing rows in a table. An `UPDATE` statement identifies which rows to change using a `WHERE` clause and specifies the new values using a `SET` clause. For instance, `UPDATE products SET price = 1499.99 WHERE id = 101;` changes the price of our newly inserted product.
3.  **`DELETE`**: Removes existing rows from a table. Like `UPDATE`, it uses a `WHERE` clause to specify which rows should be removed. The statement `DELETE FROM products WHERE price < 10.00;` would remove all products costing less than $10.

These three commands are the building blocks of a mutable database. Our task is to build the machinery within BuzzDB's execution engine to bring them to life.

### From Monolith to Operator

Early in its development, BuzzDB's approach to writing data was simple and direct. To insert a new tuple, one would call a dedicated method on the main `BuzzDB` class. This function contained all the logic for the operation in one monolithic block.

Let's examine the [`insert` (lines 1318-1331)](#ch16-buzzdb-insert-1317-1342) method from a prior version of BuzzDB.

This function is straightforward but deeply problematic from an architectural standpoint. It is an island, completely disconnected from the operator-based query execution engine we have carefully constructed.

Consider its limitations:
*   **It is not composable.** The function takes simple integer values as arguments. How could we use it to execute a statement like `INSERT INTO T1 SELECT * FROM T2;`? We can't. The `SELECT` query would be executed by a tree of operators, producing a stream of tuples. This `insert` function has no way to accept that stream as input. It lives outside the iterator model.
*   **It mixes concerns.** The function contains high-level logic (checking an insertion counter) and low-level logic (explicitly extending the database file via the buffer manager). This makes the code rigid and difficult to modify.
*   **It is hardcoded.** The function is designed to insert a tuple with a specific shape (`int key, int value`). To support a different table schema, we would need to write an entirely new function.

The solution is to remodel data modification as just another task for the execution engine. Instead of a special function, we can create an `InsertOperator`, an `UpdateOperator`, and a `DeleteOperator`. These operators will conform to the same `open`/`next`/`close` interface as our read-only operators, allowing them to be placed at the top of a query plan to consume data and enact changes.

Let's look at the new `InsertOperator` that replaces the old `insert` method.

```cpp
// From 45-buzzdb.cpp
class InsertOperator : public Operator {
private:
    BufferManager& bufferManager;
    int key;
    int value;
    bool executed = false;
    size_t insertedCount = 0;
    // ... makeTuple helper ...
public:
    InsertOperator(BufferManager& manager, int key, int value)
        : bufferManager(manager), key(key), value(value) {}

    void open() override {
        executed = false;
        insertedCount = 0;
    }

    bool next() override {
        if (executed) {
            return false;
        }
        // ... logic to find a page and add the tuple ...
        executed = true;
        return true;
    }

    std::vector<std::unique_ptr<Field>> getOutput() override {
        // ... returns the insertedCount ...
    }
};
```

The difference is profound. The `InsertOperator` is a first-class citizen of the execution engine. It is initialized with the data to be inserted, and its `next()` method orchestrates the write. Let's trace its execution.

When `next()` is called for the first time, it performs the entire insertion process. It iterates through the pages of the table file, asking the buffer manager for each page in turn. For each page, it calls `page->addTuple()`. If the tuple is successfully added, the change makes the in-memory page dirty. This version doesn't keep a dirty flag. The operator writes the page back with `flushPage`, updates its internal `insertedCount`, sets its `executed` flag to `true`, and returns `true`. If it iterates through all existing pages and finds no space, it extends the file by calling `bufferManager.extend()`, gets the newly created page, and adds the tuple there.

The `executed` flag is crucial. DML operations like this one are typically "all-at-once" actions. They perform their work and then produce a single result: a count of the rows affected. By setting `executed = true` after the first successful call, the `InsertOperator` ensures that any subsequent call to `next()` will immediately return `false`, signaling that it has no more output. The final count can then be retrieved via `getOutput()`. This design allows the operator to fit the iterator model while behaving correctly for a DML statement.

This new structure is a clear improvement. The operator is composable, its logic is self-contained, and it relies on other components like the `BufferManager` and `SlottedPage` to handle the low-level details of file I/O and page layout.

### Implementing UPDATE and DELETE

With the operator model established for writes, extending it to support `UPDATE` and `DELETE` is a natural next step. Both operations follow a similar pattern: find all rows that satisfy a certain condition, and then either modify them or remove them. This "find" step sounds familiar—it's precisely the job of a predicate, just like in a `FilterOperator`.

The `DeleteOperator` provides a clear example. Its goal is to remove rows matching a predicate. In a fully-featured query engine, a `DELETE` operation would be represented by a plan where a `ScanOperator` reads the table, a `FilterOperator` selects the rows to be deleted, and a `DeleteOperator` at the top receives those rows and removes them.

A conceptual query plan for `DELETE FROM users WHERE age > 65;` might look like this:

```
      [ Result (count of deleted rows) ]
                   ^
                   |
         +------------------+
         |  DeleteOperator  |
         +------------------+
                   ^
                   | (tuples to delete)
         +------------------+
         |  FilterOperator  |
         | (pred: age > 65) |
         +------------------+
                   ^
                   | (all user tuples)
         +------------------+
         |   ScanOperator   |
         |   (table: users) |
         +------------------+
```

In this ideal model, each operator has a single responsibility. The `ScanOperator` reads, the `FilterOperator` filters, and the `DeleteOperator` deletes. This separation makes the system highly flexible.

BuzzDB's current implementation takes a more direct, albeit less composable, approach. The `DeleteOperator`'s logic combines the scan, filter, and delete steps into a single operator.

```cpp
// From 45-buzzdb.cpp
class DeleteOperator : public Operator {
private:
    BufferManager& bufferManager;
    std::unique_ptr<IPredicate> predicate;
    bool executed = false;
    size_t deletedCount = 0;
    // ...
public:
    bool next() override {
        if (executed) { return false; }

        for (size_t pageId = 0; pageId < bufferManager.getNumPages(); ++pageId) {
            auto& page = bufferManager.getPage(pageId);
            bool pageUpdated = false;

            for (size_t slot = 0; slot < MAX_SLOTS; ++slot) {
                auto tuple = page->getTuple(slot);
                if (!tuple || !predicate->check(tuple->fields)) {
                    continue;
                }
                page->deleteTuple(slot);
                deletedCount++;
                pageUpdated = true;
            }

            if (pageUpdated) {
                bufferManager.flushPage(pageId);
            }
        }

        executed = true;
        return true;
    }
    // ...
};
```

The `next()` method contains a nested loop. The outer loop iterates through every page in the file—this is the "scan" part. The inner loop iterates through every slot on the current page. For each valid tuple it finds, it applies the `predicate`—this is the "filter" part. If the predicate returns true, it calls `page->deleteTuple(slot)`—the "delete" part. Like the `InsertOperator`, it performs all its work in the first call to `next()` and uses an `executed` flag to become a "one-shot" operator.

The `UpdateOperator` works almost identically. It also performs a full table scan internally and applies a predicate. The difference lies in the action it takes on a matching tuple. Instead of deleting it, the [`UpdateOperator` (lines 1399-1464)](#ch16-insertoperator-updateoperator-de-1301-1465) applies a series of assignments.

The operator receives a vector of `assignments`, where each assignment is a pair containing the column index to change and the new `Field` value. It modifies the tuple in memory and then calls `page->updateTuple()` to write the changes back to the page.

This call reveals an important implementation detail in BuzzDB's storage layer. Let's look at the [`SlottedPage::updateTuple` (lines 297-311)](#ch16-slottedpage-gettuple-updatetuple-285-316) method.

The critical line is `if (serializedTuple.size() > slot_array[index].length)`. BuzzDB's update is strictly an **in-place update**. It can only succeed if the new, modified version of the tuple is the same size as, or smaller than, the original version. If an update causes a tuple to grow—for example, by changing a short string to a very long one—this implementation will fail. The `UpdateOperator` detects this failure and throws an exception.

Handling variable-length updates is significantly more complex. It would require the `SlottedPage` to potentially relocate the tuple to a new position with more free space, which is effectively a delete-and-reinsert operation. For now, BuzzDB's simpler in-place approach provides `UPDATE` functionality with a clear and understandable constraint.

By creating a family of DML operators, BuzzDB has established a clean, extensible architecture for modifying data. These operators fit seamlessly into the iterator model, transforming `INSERT`, `UPDATE`, and `DELETE` from special-cased functions into standard components of a query plan. While the current implementations are simple—performing full table scans for every operation—they provide a solid foundation. Now that we have a reliable path for changing data, we must confront the next major challenge: how do we manage these changes safely when multiple queries are running at once, or when the system might crash at any moment?

---

#### Check Your Understanding

1.  **The `executed` Flag:** The `InsertOperator`, `UpdateOperator`, and `DeleteOperator` all use an `executed` flag. What is the purpose of this flag? Describe what would happen during the execution of a query like `INSERT INTO T VALUES (1);` if this flag and its associated logic were removed from the `InsertOperator`.

2.  **Update Constraints:** The `UpdateOperator` in BuzzDB relies on an in-place `SlottedPage::updateTuple` method, which fails if the new tuple is larger than the old one.
    *   Provide a concrete example of an SQL `UPDATE` statement that would succeed and one that would likely fail, assuming a table `employees (id INT, name VARCHAR(50))`.
    *   Briefly outline the changes you would need to make to `SlottedPage::updateTuple` and `UpdateOperator` to support updates that cause tuples to grow. What new challenges would this introduce?

## Managing Tables: The Catalog and Table Heaps

For much of our journey so far, we have treated the database as a static artifact. We have built a sophisticated engine for pulling data out of tables, filtering it, joining it, and projecting it into new forms. This read-only perspective is a powerful simplification for understanding query execution, but it sidesteps a fundamental purpose of most database systems: managing data that changes over time.

The ability to `INSERT`, `UPDATE`, and `DELETE` data is essential, but it introduces a cascade of new challenges. A mutable database cannot rely on hardcoded table definitions or a fixed on-disk layout. If a user can create a new table with the command `CREATE TABLE employees (...)`, the system must have a way to remember that table's name, its columns, their data types, and where on disk its data will live. This information must persist even after the database shuts down and restarts.

Furthermore, as we introduce more tables, our query operators become more complex. An operator that previously only had to worry about scanning a single, known table now needs to be told *which* table to scan. The logic for finding the first page of a table, iterating through its chain of pages, and adding new records must be robust and reusable. Shoving this low-level page management logic into every single operator would be a recipe for bugs and unmaintainable code.

Source excerpts:

#### `Catalog` in `50-buzzdb.cpp:675-742` <a id="ch16-catalog-675-742"></a>

The Catalog class, which manages table schemas and metadata, persisting them to disk and providing a central source of truth for the database structure.

```cpp {701,706,717-718}
675	class Catalog {
676	private:
677	    BufferManager& buffer_manager;
678	    TableId next_table_id = FIRST_USER_TABLE_ID;
679	    std::unordered_map<std::string, TableMetadata> tables_by_name;
680	
681	public:
682	    explicit Catalog(BufferManager& manager) : buffer_manager(manager) {
683	        load();
684	    }
685	
686	    void load() {
    ...
699	        }
700	
701	        auto roots = loadBootstrap(bootstrap_text);
702	        installSystemTables(roots.first, roots.second);
703	        loadUserTables();
704	    }
705	
706	    bool createTable(const std::string& name, TableSchema schema) {
707	        auto it = tables_by_name.find(name);
708	        if (it != tables_by_name.end()) {
709	            return false;
710	        }
711	
712	        TableId table_id = next_table_id++;
713	        PageID first_page = allocateFirstPage(table_id);
714	        TableMetadata metadata{
715	            table_id, name, std::move(schema), first_page
716	        };
717	        auto& cached_metadata = cacheTable(std::move(metadata));
718	        persistTableRecord(cached_metadata);
719	        persistColumns(cached_metadata);
720	        return true;
721	    }
    ...
736	    TableMetadata& getTable(const std::string& name) {
737	        auto it = tables_by_name.find(name);
738	        if (it == tables_by_name.end()) {
739	            throw std::runtime_error("Unknown table: " + name);
740	        }
741	        return it->second;
742	    }
```

#### `TableHeap` in `50-buzzdb.cpp:584-621` <a id="ch16-tableheap-584-621"></a>

The TableHeap class, a crucial abstraction that provides operators with a handle to a table's collection of pages, decoupling them from physical page-by-page iteration.

```cpp {602-606,613-615}
584	    PageID firstPage() const {
585	        return metadata.first_page;
586	    }
587	
588	    PageID nextPage(PageID page_id) {
589	        return getPage(page_id)->getNextPage();
590	    }
591	
592	    std::unique_ptr<SlottedPage>& getPage(PageID page_id) {
593	        auto& page = buffer_manager.getPage(page_id);
594	        if (page->getTableId() != metadata.table_id) {
595	            throw std::runtime_error("Page ownership mismatch for table: " + metadata.name);
596	        }
597	        return page;
598	    }
599	
600	    bool addTuple(std::unique_ptr<Tuple> tuple) {
601	        PageID previous_page_id = INVALID_PAGE_ID;
602	        for (PageID page_id = firstPage();
603	             page_id != INVALID_PAGE_ID;
604	             page_id = nextPage(page_id)) {
605	            auto& page = getPage(page_id);
606	            if (page->addTuple(tuple->clone())) {
607	                buffer_manager.flushPage(page_id);
608	                return true;
609	            }
610	            previous_page_id = page_id;
611	        }
612	
613	        PageID page_id = allocatePageAfter(previous_page_id);
614	        auto& page = getPage(page_id);
615	        if (!page->addTuple(std::move(tuple))) {
616	            return false;
617	        }
618	
619	        buffer_manager.flushPage(page_id);
620	        return true;
621	    }
```

#### `InsertOperator, UpdateOperator, DeleteOperator` in `50-buzzdb.cpp:1593-1739` <a id="ch16-insertoperator-updateoperator-de-1593-1739"></a>

The refactored DML operators in v050, which now operate on the TableHeap abstraction rather than directly iterating over pages via the BufferManager.

```cpp {1617,1660-1663,1726-1729}
1593	class InsertOperator : public Operator {
    ...
1612	    bool next() override {
1613	        if (executed) {
1614	            return false;
1615	        }
1616	
1617	        if (tupleToInsert && tableHeap.addTuple(std::move(tupleToInsert))) {
1618	            insertedCount = 1;
1619	        }
1620	
1621	        executed = true;
1622	        return true;
1623	    }
    ...
1634	class UpdateOperator : public Operator {
    ...
1660	        for (PageID pageId = tableHeap.firstPage();
1661	             pageId != INVALID_PAGE_ID;
1662	             pageId = tableHeap.nextPage(pageId)) {
1663	            auto& page = tableHeap.getPage(pageId);
1664	            bool pageUpdated = false;
1665	
1666	            for (size_t slot = 0; slot < MAX_SLOTS; ++slot) {
1667	                auto tuple = page->getTuple(slot);
1668	                if (!tuple || !predicate->check(tuple->fields)) {
1669	                    continue;
    ...
1678	                if (!page->updateTuple(slot, std::move(tuple))) {
1679	                    throw std::runtime_error("Updated tuple no longer fits in its slot.");
1680	                }
    ...
1703	class DeleteOperator : public Operator {
    ...
1726	        for (PageID pageId = tableHeap.firstPage();
1727	             pageId != INVALID_PAGE_ID;
1728	             pageId = tableHeap.nextPage(pageId)) {
1729	            auto& page = tableHeap.getPage(pageId);
1730	            bool pageUpdated = false;
1731	
1732	            for (size_t slot = 0; slot < MAX_SLOTS; ++slot) {
1733	                auto tuple = page->getTuple(slot);
1734	                if (!tuple || !predicate->check(tuple->fields)) {
1735	                    continue;
1736	                }
1737	                page->deleteTuple(slot);
1738	                deletedCount++;
1739	                pageUpdated = true;
```

This section explores the two foundational architectural changes in BuzzDB that address these pressures. First, we will introduce the **system catalog**, the database's own internal, persistent memory for table metadata. Second, we will examine the `TableHeap`, a crucial abstraction that provides a clean, logical interface to a table's data, decoupling operators from the messy details of physical page storage.

### The Need for a System Catalog

Imagine you are building a library. You can't just stack books on shelves randomly. You need a card catalog—a system that tells you each book's title, author, and its precise location in the stacks. Without it, finding anything would require a full scan of the entire library. A database management system faces the exact same problem. The tables are the books, and the system catalog is the card catalog.

The system catalog is a collection of special tables, managed by the database itself, that store metadata about all the other objects in the database. When you issue a command like `SELECT name FROM students WHERE id = 123;`, the query planner doesn't magically know what `students` is. It performs a series of lookups in the catalog:

1.  Does a table named `students` exist?
2.  If so, what is its internal identifier? Where does its data start on disk?
3.  What columns does it have? Is there a column named `name`? What is its data type? Is there a column named `id`?
4.  Are there any indexes on these columns that could speed up the query? (A topic for a later chapter).

Only after gathering this metadata can the system build an efficient execution plan. Similarly, when you run `CREATE TABLE`, the database doesn't just allocate some pages; it first records the new table's name, schema, and location in the catalog. This ensures that the table's definition will be remembered the next time the database starts.

In BuzzDB, this responsibility is handled by the [`Catalog` (lines 675-736)](#ch16-catalog-675-742) class. It serves as the single source of truth for all table-related metadata.

The `Catalog`'s design reveals its core function. It maintains an in-memory `std::unordered_map` called `tables_by_name`, which provides fast access to a table's metadata given its name. This is critical for query planning and execution, where these lookups happen frequently. The `TableMetadata` object it stores contains everything the system needs to know to work with the table: its unique `TableId`, its name, its `TableSchema` (the list of columns and their types), and, crucially, the `PageID` of the first page where its data is stored.

The methods `createTable` and `getTable` provide the primary interface for the rest of the system. When the SQL parser encounters a `CREATE TABLE` statement, it will ultimately call `catalog.createTable()`. When an operator needs to access a table, it will call `catalog.getTable()` to retrieve the metadata it needs to initialize itself. But the most interesting method here is the one called in the constructor: `load()`. An in-memory map is fast, but it's volatile. The `load()` method is the bridge between the ephemeral, in-memory cache and the durable, on-disk reality.

### Bootstrapping a Database

This leads to a classic chicken-and-egg problem. If the catalog stores its metadata *in tables*, how does the system find those initial catalog tables when it first starts up? It can't look them up in the catalog, because the catalog isn't loaded yet. This is known as the **bootstrapping** problem.

Different systems solve this in different ways, but the core idea is always the same: there must be a fixed, well-known location on disk where the system can find the entry point to its own metadata. BuzzDB's approach is simple and elegant. It reserves the very first page of the database file, `PageID` 0, as a special bootstrap page.

When the `Catalog` is constructed, its `load()` method is immediately called.

```cpp
void load() {
    auto& page = buffer_manager.getPage(CATALOG_PAGE_ID); // Page 0
    std::string bootstrap_text = readPageText(page);
    // ...
    if (first_line != BOOTSTRAP_MAGIC) {
        if (buffer_manager.getNumPages() > 1) {
            throw std::runtime_error(database_filename + " is not a valid BuzzDB file.");
        }
        initializeNewDatabase();
        return;
    }

    auto roots = loadBootstrap(bootstrap_text);
    installSystemTables(roots.first, roots.second);
    loadUserTables();
}
```

The logic is straightforward. The `load` method fetches Page 0 and reads its contents. It looks for a special "magic string" (`BOOTSTRAP_MAGIC`) on the first line.

-   **If the magic string is not found**, the catalog assumes the database file is either brand new or corrupted. If it's new (i.e., contains only one page), it calls `initializeNewDatabase()`. This method creates the catalog tables from scratch, populates them with their own metadata, and writes the bootstrap information to Page 0.
-   **If the magic string is found**, the catalog parses the rest of the text on Page 0. This text contains the `PageID`s for the starting pages of the catalog tables themselves. These are the "roots" of the metadata tree.

BuzzDB uses two system tables to store its catalog: `__tables` and `__columns`.

1.  `__tables`: This table has one row for every table in the database (including itself). Its schema is something like `(table_id INT, name VARCHAR, first_page_id INT)`.
2.  `__columns`: This table has one row for every column of every table. Its schema is roughly `(table_id INT, column_name VARCHAR, column_type INT, ordinal_position INT)`.

Once `load()` has the root page IDs for `__tables` and `__columns`, it can treat them like any other table. It creates `SeqScanOperator`s to read all their rows, using that information to populate its in-memory `tables_by_name` map with the metadata for all the user-defined tables.

Let's trace the process for creating a new table, `students(id INT, name VARCHAR)`, to see how the catalog uses its own tables to persist the change.

1.  A `CREATE TABLE` statement is parsed, and `catalog.createTable("students", ...)` is called.
2.  The catalog assigns a new `TableId`, say `101`.
3.  It asks the `BufferManager` to allocate a new, empty page to be the first data page for the `students` table, say `PageID 42`.
4.  It creates a `TableMetadata` object for `students` and caches it in the `tables_by_name` map.
5.  Now, for durability, it must write this metadata to the catalog tables.
    -   It constructs a tuple `(101, 'students', 42)` and inserts it into the `__tables` table.
    -   It constructs two tuples, `(101, 'id', INT, 0)` and `(101, 'name', VARCHAR, 1)`, and inserts them into the `__columns` table.

The catalog is literally using the database's own DML machinery on itself. This "self-hosting" or "turtles all the way down" architecture is a hallmark of relational database systems. It is powerful because it means that any improvements made to the storage engine or query processor automatically apply to the catalog as well.

### The TableHeap Abstraction

With a catalog in place, the system can now manage multiple tables. This creates a new software engineering pressure. How should an operator, like an `INSERT` or a `SELECT`, interact with the data of a specific table?

The most direct approach is to have the operator manage pages itself. The query planner would use the catalog to find the `first_page_id` for the target table and pass it to the operator. The operator would then be responsible for fetching that page from the `BufferManager`, reading its contents, and following the `next_page_id` pointer to the next page, and so on.

This approach works, but it has serious drawbacks. The logic for traversing a linked list of pages would be duplicated in every single operator that needs to read a whole table (`SeqScan`, `UPDATE`, `DELETE`). The logic for finding a page with enough free space to insert a new tuple would be duplicated in `INSERT`. If we ever decided to change the physical layout of a table—for example, by using a doubly-linked list of pages or a more complex structure like a B-tree—we would have to find and update every single operator.

This tight coupling between logical database operations (scan a table, insert a tuple) and physical storage details (page chains, slot management) makes the system brittle and hard to maintain. The solution is to introduce a layer of abstraction. In BuzzDB, this layer is the `TableHeap`.

The term "heap" in this context does not refer to the priority queue data structure. It's a classic database term for a collection of tuples stored in an unordered manner. The `TableHeap` class provides a logical handle to a table's data, hiding the underlying page structure.

```cpp
class TableHeap {
private:
    TableMetadata& metadata;
    BufferManager& buffer_manager;

public:
    TableHeap(TableMetadata& metadata, BufferManager& buffer_manager)
        : metadata(metadata), buffer_manager(buffer_manager) {}

    PageID firstPage() const { return metadata.first_page; }
    PageID nextPage(PageID page_id) { /* ... */ }
    std::unique_ptr<SlottedPage>& getPage(PageID page_id) { /* ... */ }
    bool addTuple(std::unique_ptr<Tuple> tuple) { /* ... */ }
};
```

A `TableHeap` is constructed with the table's metadata and a reference to the buffer manager. This gives it all the information it needs to access the table's data. It exposes a simple, iterator-like interface for scanning (`firstPage`, `nextPage`) and a high-level method for insertion (`addTuple`).

The [`getPage` (lines 592-597)](#ch16-tableheap-584-621) method contains a critical safety feature.

This check ensures that a bug in the system (like a corrupted `next_page_id` pointer) doesn't cause an operator to accidentally read or, even worse, write to a page belonging to a completely different table. Such an error could lead to silent, catastrophic data corruption. By centralizing page access in the `TableHeap`, we can enforce this invariant in one place.

The real power of this abstraction is most evident in the [`addTuple` (lines 600-620)](#ch16-tableheap-584-621) method. It completely encapsulates the logic for inserting a new record.

An operator that wants to insert a tuple no longer needs to know anything about page chains or free space. It simply calls `tableHeap.addTuple()`, and the `TableHeap` handles the entire process: it scans for a suitable page, and if none exists, it transparently allocates a new one, links it into the table's page chain, and places the tuple there. This is a textbook example of the separation of concerns, a core principle of good software design.

### Refactoring Operators for TableHeaps

The introduction of the `TableHeap` pays immediate dividends in the clarity and simplicity of the DML operators. The logic that was once scattered and duplicated can now be centralized and simplified. The difference is most dramatic in the `InsertOperator`.

In earlier versions of BuzzDB, before the `TableHeap` existed, the `InsertOperator::next()` method would have contained the complex logic for finding or allocating a page. It would have looked something like the logic now found inside `TableHeap::addTuple`: a loop that fetches pages from the buffer manager, checks for space, and a final block of code to handle allocating a new page if the loop completes without success.

With the `TableHeap` abstraction, the `InsertOperator` becomes trivial. Its sole responsibility is to orchestrate the call to the `TableHeap`.

**`InsertOperator::next()` in v050** ([lines 1612-1622](#ch16-insertoperator-updateoperator-de-1593-1739)).

This is a remarkable simplification. The operator's logic is now expressed at a much higher level: "If I haven't run yet, try to add my tuple to the table heap." All the low-level complexity of page management has been pushed down into the `TableHeap`, where it belongs. The operator no longer needs a direct reference to the `BufferManager` or knowledge of page IDs. It just needs a `TableHeap` object for the target table.

The `UpdateOperator` and `DeleteOperator` benefit similarly. While they still need to iterate over the tuples in a table, the `TableHeap` provides a cleaner and safer way to do so.

**Page Iteration in `DeleteOperator`** ([lines 1726-1739](#ch16-insertoperator-updateoperator-de-1593-1739)).

The outer loop, which traverses the table's page chain, is now driven by the `TableHeap`'s `firstPage()` and `nextPage()` methods. This centralizes the traversal logic and makes the operator's code easier to read. More importantly, every call to `tableHeap.getPage(pageId)` performs the ownership check we saw earlier, adding a layer of safety that would be easy to forget if each operator fetched pages directly from the buffer manager.

By introducing the `Catalog` and the `TableHeap`, we have laid a robust foundation for a multi-table, mutable database. The catalog provides a persistent, self-describing mechanism for managing the database's structure, while the `TableHeap` provides a clean abstraction that separates the logical concerns of query operators from the physical details of data storage. These architectural improvements are not just about tidying up the code; they are essential for building a system that is reliable, maintainable, and capable of supporting the complex features, such as transaction management and concurrency control, that we will explore next.

---

#### Check Your Understanding

1.  **Catalog Durability:** If you were to implement a `DROP TABLE students` command, what distinct operations would the `Catalog` class need to perform? Which of these operations modify the in-memory state, and which modify the on-disk state to ensure the change is durable?

2.  **TableHeap Performance:** The current `TableHeap::addTuple` method always scans for free space starting from the first page of the table. For a table with thousands of pages that is mostly full, this could be very inefficient, as each insert would have to scan many full pages before finding one with space or allocating a new one. Propose a small change to the `TableMetadata` struct that could help the `TableHeap` find free space more quickly. How would `addTuple` use this new information?

## The Transactional Contract: ACID Properties

In the last section, we gave our database the ability to change. We moved from a world of static, read-only tables to one where we can insert, update, and delete data. This power, however, comes with significant new risks. A simple database query that reads data is largely self-contained; if the power goes out mid-query, the worst that happens is that you don't get an answer. But when a program is in the middle of *changing* data, an unexpected failure can leave the database in a corrupted, nonsensical state.

Consider the process of booking an airline seat. This isn't a single, instantaneous action. It's a sequence of related steps. First, you might mark the seat as "held" so no one else can grab it. Then, you assign the seat to a specific customer. Finally, you create a new record in a `holds` table to track the booking, perhaps linking it to a payment process. In BuzzDB, we can represent this multi-step operation as a series of SQL statements:

1.  `UPDATE seats SET status = held WHERE seat_no = '1A'`
2.  `UPDATE seats SET customer = 'garcia' WHERE seat_no = '1A'`
3.  `INSERT INTO holds VALUES (1, 1, 'garcia', 'open')`

What happens if the system crashes after step 2 but before step 3? The `seats` table now shows seat `1A` is held by 'garcia', but the `holds` table, which might be used by the billing department, has no record of this. The data is now inconsistent. From the airline's perspective, the seat is occupied but can't be billed for. From the customer's perspective, their booking might be lost. This is precisely the scenario simulated in our BuzzDB driver code:

See [`main` (lines 2131-2148)](#ch16-main-2131-2148) and [`checkBookingInvariant` (lines 2097-2129)](#ch16-checkbookinginvariant-2080-2129).

This partial-update problem is unacceptable for any application that relies on correct data. We need a way to group these three operations into a single, logical unit of work that either succeeds completely or fails completely, leaving no trace. This logical unit is called a **transaction**. To make transactions a reliable tool, database systems offer a set of guarantees, a contract with the application developer. This contract is famously known by the acronym **ACID**, which stands for Atomicity, Consistency, Isolation, and Durability. In this section, we will explore each of these four properties, using our booking example to understand the critical protections they provide.

### Atomicity: All or Nothing

The first and most fundamental guarantee of the transactional contract is **Atomicity**. The name comes from the Greek word *atomos*, meaning "indivisible." An atomic transaction is an all-or-nothing proposition. The database system guarantees that it will execute all the operations within a transaction, or none of them. There is no middle ground. If a transaction is interrupted by a system crash, a software error, or a deliberate `ROLLBACK` command, the system promises to undo any partial changes, returning the database to the state it was in before the transaction began.

This guarantee directly addresses the partial-update problem we saw in the BuzzDB crash simulation. The three SQL statements for booking a seat form a single logical transaction. If this transaction were atomic, a crash after the second statement would trigger a recovery process. The system would detect that the transaction did not complete and would automatically reverse the two `UPDATE` statements that did run. Seat `1A` would be returned to its original `available` status, and the `customer` field would be cleared. The database would be left in a state as if the booking attempt had never happened.

A classic analogy for atomicity is a bank transfer. Imagine transferring $100 from your savings account to your checking account. This involves two distinct operations:
1.  Debit $100 from Savings.
2.  Credit $100 to Checking.

If a crash occurs between these two steps, the money has vanished from savings but has not yet appeared in checking. The bank's books are unbalanced, and you are $100 poorer. Atomicity prevents this. The debit and credit are wrapped in a transaction. If the system fails after the debit, the transaction is aborted, and the debit is undone (rolled back) upon recovery.

We can visualize the two possible outcomes:

**Scenario: Bank Transfer with a Mid-Transaction Crash**

```
Without Atomicity:

  Time | Action                     | Savings | Checking | Note
  -----|----------------------------|---------|----------|-----------------------
   t1  | BEGIN Transfer             | $1000   | $500     | Initial state
   t2  | Debit $100 from Savings    | $900    | $500     | Debit is applied
   t3  | *** SYSTEM CRASHES ***     | ---     | ---      |
   t4  | System Recovers            | $900    | $500     | Inconsistent! $100 lost.

With Atomicity:

  Time | Action                     | Savings | Checking | Note
  -----|----------------------------|---------|----------|-----------------------
   t1  | BEGIN Transaction          | $1000   | $500     | Initial state
   t2  | Debit $100 from Savings    | $900    | $500     | Change is pending
   t3  | *** SYSTEM CRASHES ***     | ---     | ---      |
   t4  | System Recovers            | $1000   | $500     | Transaction rolled back.
       |                            |         |          | State is restored.
```

In the atomic case, the database ensures that the logical operation (the transfer) is indivisible. The implementation details of how a system achieves this often involve sophisticated logging and recovery mechanisms, which we will explore in a later chapter. For now, the key takeaway is the guarantee itself: a transaction is a unit of work that cannot be broken apart, even by catastrophic failure.

### Consistency: From One Valid State to Another

The second property, **Consistency**, ensures that any transaction will bring the database from one valid state to another. A "valid state" is one where the data satisfies all predefined rules and constraints. These rules can be simple, like ensuring a column value is not `NULL` or that a `PRIMARY KEY` is unique. They can also be complex, application-specific business rules, often called *invariants*.

Consistency is a shared responsibility between the database system and the application developer.
*   **The Application Developer's Role:** The developer is responsible for writing transaction logic that is correct. If a transaction is designed to transfer funds, it must correctly debit one account and credit another by the same amount. A transaction that debits $100 but credits only $90 is logically flawed, and no database can magically fix it. The developer defines what a "consistent" state means for their application.
*   **The Database System's Role:** The DBMS is responsible for enforcing the atomicity and isolation (which we'll see next) of these developer-defined transactions. It ensures that a transaction either runs to completion, transforming the database to its new, valid state, or it is rolled back, leaving the database in its original, valid state. The DBMS prevents the database from ever being left in a half-finished, inconsistent state due to crashes or concurrent operations.

In BuzzDB, we have a perfect example of an application-level invariant in the [`checkBookingInvariant` (lines 2080-2122)](#ch16-checkbookinginvariant-2080-2129) function. This function codifies a business rule: **any seat marked as 'held' must have a corresponding 'open' hold record.**

Let's trace the state of our database with respect to this invariant.
1.  **Initial State:** Before our transaction begins, let's assume seat `1A` is `available`. The database is consistent. `checkBookingInvariant` would run successfully because it only inspects seats with a `held` status.
2.  **During the Transaction:** The transaction begins its work.
    *   After `UPDATE seats SET status = held...`: The database is temporarily *inconsistent*. Seat `1A` is now `held`, but the `holds` record has not yet been created. If we could run `checkBookingInvariant` at this exact moment, it would fail.
    *   After `UPDATE seats SET customer = garcia...`: The database is still inconsistent for the same reason.
3.  **Final State (if successful):** After `INSERT INTO holds...`, the transaction completes. Now, seat `1A` is `held`, and a matching `open` record exists in the `holds` table. The database is back in a new, valid, consistent state. `checkBookingInvariant` would pass.

The key insight is that a transaction is allowed to violate consistency *temporarily* during its execution. The guarantee of consistency only applies to the states before the transaction starts and after it successfully commits. The atomicity provided by the DBMS ensures that no one outside the transaction can ever observe the temporary, inconsistent intermediate states. If the transaction fails, it's rolled back to the original consistent state. If it succeeds, it lands in the new consistent state. The database simply leaps from one valid state to the next.

Our BuzzDB crash simulation demonstrates the failure of this property. The crash leaves the database in that forbidden intermediate state, violating the booking invariant. An ACID-compliant system would have used its atomicity guarantee to roll back the partial changes, thus preserving consistency.

### Isolation: As If Alone

While atomicity and consistency protect against failures, **Isolation** protects against concurrency. In any real-world database system, multiple users and applications are accessing and modifying data at the same time. Isolation is the guarantee that even when transactions are executing concurrently, they will not interfere with each other. The final result of running multiple transactions at once must be the same as if they had been run one after another, in some serial order. From the perspective of any single transaction, it is as if it is the only transaction running on the system—it is "isolated" from all others.

Our current implementation of BuzzDB is single-threaded, so it does not have to contend with concurrent transactions. However, understanding isolation is crucial because it solves a class of subtle and dangerous bugs that arise in multi-user systems. The most common of these is the **lost update** anomaly.

Let's imagine a more realistic airline booking system where two travel agents, Alice and Bob, are working at the same time. A popular flight has only one seat left. Both Alice and Bob see the available seat and try to book it for their respective clients.

Here is a possible sequence of events without isolation:

1.  **Initial State:** The database shows `seats_available = 1`.
2.  **Alice's Transaction (T1):** Alice's application starts a transaction. It reads the `seats_available` count from the database. Her program sees the value `1`.
3.  **Bob's Transaction (T2):** At almost the same time, Bob's application starts its own transaction. It also reads the `seats_available` count. Because Alice hasn't finished her transaction yet, Bob's program also sees the value `1`.
4.  **Alice's Logic:** Alice's program checks if `1 > 0`, which is true. It proceeds to book the seat, calculates the new count (`1 - 1 = 0`), and writes `seats_available = 0` back to the database. It then commits the transaction, confirming the booking for her client.
5.  **Bob's Logic:** Bob's program, which is still operating on the value `1` that it read earlier, also checks if `1 > 0`. This is also true. It also calculates the new count (`1 - 1 = 0`) and writes `seats_available = 0` back to the database. It commits its transaction, confirming the booking for his client.

The result is a disaster. Two different clients have been promised the same seat. The final `seats_available` count is 0, which seems correct, but two bookings were processed. The second update (Bob's) overwrote the first update (Alice's), but based on the same initial data. Alice's update was "lost."

We can represent this interleaving of operations in a table:

| Time | T1 (Alice) Operation | T2 (Bob) Operation | `seats_available` in DB | Local Variable (Alice) | Local Variable (Bob) |
|:----:|:---------------------|:-------------------|:--------------------------|:-----------------------|:---------------------|
| 1    | `BEGIN`              |                    | 1                         | -                      | -                    |
| 2    |                      | `BEGIN`            | 1                         | -                      | -                    |
| 3    | `READ seats_available` |                    | 1                         | 1                      | -                    |
| 4    |                      | `READ seats_available` | 1                         | 1                      | 1                    |
| 5    | `seats_available = 0`  |                    | 0                         | 1                      | 1                    |
| 6    | `COMMIT`             |                    | 0                         | 1                      | 1                    |
| 7    |                      | `seats_available = 0`  | 0                         | 1                      | 1                    |
| 8    |                      | `COMMIT`             | 0                         | 1                      | 1                    |

An isolated system would prevent this. Using techniques like locking (which we will study in detail later), the database would ensure that once Alice's transaction reads the `seats_available` value with the intent to update it, Bob's transaction is blocked from reading that same value until Alice is finished. Bob's transaction would be forced to wait. After Alice commits, Bob's transaction would be allowed to proceed, at which point it would read `seats_available` as 0 and correctly inform his client that the flight is full. The execution would be equivalent to running Alice's transaction first, then Bob's—a serial execution.

Isolation is a complex topic with different levels of strictness. The strictest level, "Serializable," guarantees a perfect, serial-equivalent execution, but can come with a performance cost. Many practical systems offer weaker isolation levels that permit certain anomalies in exchange for higher throughput. The choice of isolation level is a critical design decision that involves trade-offs between correctness and performance.

### Durability: Surviving Crashes

The final property, **Durability**, is perhaps the simplest to understand but one of the most important from a user's perspective. It guarantees that once a transaction has been successfully committed, its changes are permanent. The results of the transaction must survive any subsequent system failure, be it a power outage, an operating system crash, or a database software failure.

When an application receives a "commit successful" message from the database, it is a promise. The application can confidently inform the user that their booking is confirmed, their payment has been processed, or their message has been sent. That promise would be meaningless if a power flicker a moment later could erase the transaction.

Let's return to our BuzzDB booking example. Imagine the transaction runs to completion without any errors. All three SQL statements execute, and the `executeTransaction` method returns successfully. At this point, the booking for seat `1A` is complete. If the server's power cord is then accidentally kicked out, durability ensures that when the system reboots, the changes made by that transaction will still be there. The `seats` table will show seat `1A` as `held` by `garcia`, and the `holds` table will contain the corresponding record.

How do databases achieve this? The key is to record the transaction's changes in a non-volatile storage medium (like an SSD or hard disk) before confirming the commit. Most systems use a technique called **write-ahead logging (WAL)**. Before modifying the actual data pages of the tables on disk, the database first writes a description of the changes to a special log file. This log write is sequential and very fast. Once the log records are safely on disk, the database can report "commit successful" to the client. The actual table data pages can then be updated in the background at a more convenient time.

If the system crashes after the commit but before the table pages are updated, it's not a problem. During recovery, the database system will read the log, see the record of the committed transaction, and "replay" its changes to ensure the table data is brought up to date. This replay process guarantees that the effects of any committed transaction are never lost.

It's important to distinguish this type of durability from protection against media failure. Durability protects against system crashes where the storage medium itself remains intact. It does not protect against a disk drive failure or a fire in the data center. Protecting against those kinds of disasters requires a separate strategy involving backups and replication.

Together, these four properties—Atomicity, Consistency, Isolation, and Durability—form the ACID contract. They transform the chaotic and risky process of modifying data into a reliable, predictable, and robust operation. They are the foundation upon which nearly all modern relational database systems are built, providing the safety net that allows developers to build complex, data-driven applications with confidence.

---

### Check Your Understanding

1.  **Atomicity:** In the BuzzDB `main` function, the crash is simulated after the second statement (`crash_after_n_statements = 2`). Modify the call to simulate a crash after only the *first* statement. After the program runs, what would the `checkBookingInvariant` function report, and why?

2.  **Consistency:** Imagine the airline adds a new business rule: "A customer is not allowed to have more than two 'open' holds at any given time." How would you modify the booking transaction to enforce this rule? Would you add a `SELECT COUNT(*)` query to the transaction itself, or would you rely on a different database feature? Discuss the pros and cons of your approach.

3.  **Isolation:** The "lost update" anomaly occurs when two transactions read the same value and then both try to update it based on that initial read. Can you describe another potential problem if two transactions run concurrently without isolation? For example, consider a transaction T1 that is trying to count the total number of held seats, while another transaction T2 is in the middle of booking a new seat (which involves changing a seat's status to 'held'). What incorrect result might T1 produce?

## Defining Boundaries: The Transaction Manager

With the ability to insert, update, and delete tuples, our database is no longer a static archive; it is a dynamic system that reflects a changing world. This power, however, introduces a profound new danger: inconsistency. Imagine a simple banking application. Transferring $100 from an account `A` to an account `B` requires at least two distinct operations: a debit from `A` and a credit to `B`. If our program executes the debit and then crashes before it can execute the credit, the bank has lost $100. The database is left in a state that is not just incomplete but fundamentally incorrect. It has violated the integrity of the data it was built to protect.

This "in-between" state is the enemy of a reliable database. We need a mechanism to group a sequence of operations into an indivisible, all-or-nothing package. This package is called a **transaction**. From the database's perspective, the entire sequence of operations inside a transaction either happens in its entirety, or it doesn't happen at all. There is no middle ground. If the transfer from `A` to `B` is a transaction, a system crash after the debit will not leave account `A` permanently $100 lighter. The database must guarantee that upon recovery, the incomplete transaction is completely undone, as if it had never started.

To provide this guarantee, the database needs clear signals from the application about where these packages of work begin and end. The application must be able to say, "I am starting a new, sensitive sequence of operations now," and later, "I have finished the sequence successfully, make it permanent," or, "Something went wrong, please undo everything I've done since I started." These signals define the boundaries of a transaction. In this section, we will explore how BuzzDB establishes the programming interface for defining these boundaries, laying the foundation for the ACID guarantees that users expect.

Source excerpts:

#### `TxnContext, TransactionManager` in `50-buzzdb.cpp:1798-1824` <a id="ch16-txncontext-transactionmanager-1798-1824"></a>

The initial, placeholder implementation of a TransactionManager. It introduces the concepts and API for transaction boundaries (begin, commit, abort) but does not yet provide ACID guarantees.

```cpp {1812,1815-1816,1820-1821}
1798	struct TxnContext {
1799	    int id;
1800	    enum State { RUNNING, COMMITTED, ABORTED } state = RUNNING;
1801	};
1802	
1803	using TxnPtr = std::shared_ptr<TxnContext>;
1804	
1805	class TransactionManager {
1806	private:
1807	    int nextId = 1;
1808	
1809	public:
1810	    TxnPtr begin() {
1811	        std::cout << "BEGIN txn " << nextId << std::endl;
1812	        return std::make_shared<TxnContext>(TxnContext{nextId++});
1813	    }
1814	
1815	    void commit(TxnContext& txn) {
1816	        txn.state = TxnContext::COMMITTED;
1817	        std::cout << "COMMIT txn " << txn.id << std::endl;
1818	    }
1819	
1820	    void abort(TxnContext& txn) {
1821	        txn.state = TxnContext::ABORTED;
1822	        std::cout << "ABORT txn " << txn.id << std::endl;
1823	    }
1824	};
```

#### `BuzzDB` in `50-buzzdb.cpp:1826-1845` <a id="ch16-buzzdb-1826-1845"></a>

The main BuzzDB class integrating the new TransactionManager and exposing the begin, commit, and abort methods as the top-level API for controlling transactions.

```cpp {1836,1840,1844}
1826	class BuzzDB {
1827	public:
1828	    BufferManager buffer_manager;
1829	    Catalog catalog;
1830	    TransactionManager txn_manager;
1831	
1832	public:
1833	    BuzzDB() : catalog(buffer_manager) {}
1834	
1835	    TxnPtr begin() {
1836	        return txn_manager.begin();
1837	    }
1838	
1839	    void commit(const TxnPtr& txn) {
1840	        txn_manager.commit(*txn);
1841	    }
1842	
1843	    void abort(const TxnPtr& txn) {
1844	        txn_manager.abort(*txn);
1845	    }
```

### The Transaction Lifecycle: BEGIN, COMMIT, and ABORT

A transaction is more than just a collection of read and write operations; it is a unit of work with a well-defined lifecycle. This lifecycle is controlled by the client application through a small set of explicit commands. While syntax varies slightly between database systems, the concepts are universal and are standardized in SQL.

The three fundamental commands that manage a transaction's lifecycle are:

1.  **BEGIN**: This command marks the start of a new transaction. Any SQL statement executed after `BEGIN` is considered part of this transaction. It signals to the database that a new logical unit of work is underway and that it must track all subsequent changes carefully.

2.  **COMMIT**: This command successfully terminates a transaction. It is an instruction to the database to make all of the changes performed within the transaction permanent. In ACID terms, `COMMIT` is the action that ensures **durability**. Once a transaction is committed, its effects must survive any subsequent system failures, including power outages or software crashes. Furthermore, a successful commit makes the transaction's changes visible to other, subsequent transactions, upholding the principle of **isolation**.

3.  **ROLLBACK** (or **ABORT**): This command unsuccessfully terminates a transaction. It is an instruction to the database to undo all of the changes made since the transaction began. This is the database's escape hatch. If the application logic detects an error (e.g., insufficient funds for a transfer) or if the system itself encounters a problem (e.g., a deadlock), it can issue a `ROLLBACK` to restore the database to the state it was in before the transaction started. This is the core mechanism for enforcing **atomicity**—the all-or-nothing property.

Let's revisit our bank transfer example. A correct, successful transfer would be wrapped in these commands:

```sql
BEGIN TRANSACTION;

-- Operation 1: Debit from Account A
UPDATE Accounts SET balance = balance - 100.00 WHERE account_id = 123;

-- Operation 2: Credit to Account B
UPDATE Accounts SET balance = balance + 100.00 WHERE account_id = 456;

COMMIT;
```

If both `UPDATE` statements succeed, the `COMMIT` command makes the new balances for accounts 123 and 456 permanent. If, however, the application discovered that account 123 did not have sufficient funds after the first `UPDATE`, it would not proceed. Instead, it would abort the transaction:

```sql
BEGIN TRANSACTION;

UPDATE Accounts SET balance = balance - 100.00 WHERE account_id = 123;

-- Application logic checks the new balance.
-- Oh no, the balance is now negative! This is not allowed.
-- We must undo the debit.

ROLLBACK;
```

After the `ROLLBACK`, the database guarantees that the balance of account 123 is restored to its original value. The debit is erased, as if it never happened. This simple, powerful contract—`BEGIN`, `COMMIT`, `ROLLBACK`—is the primary interface through which applications interact with the database's consistency and durability mechanisms.

### BuzzDB's Transaction Scaffolding

With the conceptual contract established, let's examine how BuzzDB v050 begins to implement it. The central components for this are the `TransactionManager` class and the `TxnContext` struct. These pieces provide the user-facing API for transaction control, but as we will see, they are a carefully constructed facade—a necessary first step before the complex internal machinery is built.

First, let's look at [`TxnContext` (lines 1798-1803)](#ch16-txncontext-transactionmanager-1798-1824), which represents a single, ongoing transaction.

This is a remarkably simple structure. It contains a unique identifier, `id`, and a `state` variable that tracks which phase of the lifecycle the transaction is in. The `State` enum directly corresponds to the conceptual states we've discussed: `RUNNING` (the active state after `BEGIN`), `COMMITTED`, and `ABORTED`. The `TxnPtr` alias tells us that transactions will be managed via shared pointers, a common C++ pattern for handling objects with complex ownership and lifetimes.

The `TxnContext` is created and managed by the [`TransactionManager` (lines 1805-1822)](#ch16-txncontext-transactionmanager-1798-1824).

The `TransactionManager` acts as a factory. Its `begin()` method is responsible for creating a new transaction. It prints a message to the console, assigns the next available ID, and returns a `TxnPtr` to a new `TxnContext` initialized in the `RUNNING` state.

The `commit()` and `abort()` methods are where we see the gap between the API's promise and the current implementation's reality. When `commit()` is called, it does two things: it changes the transaction's state to `COMMITTED` and it prints a message. Similarly, `abort()` changes the state to `ABORTED` and prints a message.

What is crucially missing? The `commit` method does not actually *do* anything to make the changes permanent. It doesn't force the modified pages in the buffer pool to disk. It doesn't interact with the `BufferManager` or `TableHeap` at all. If the power goes out one millisecond after `COMMIT txn 1` appears on the screen, any data written by that transaction that hasn't been incidentally flushed to disk by the buffer manager is lost forever. The promise of durability is not kept.

Even more starkly, the `abort` method does not undo any work. If a transaction inserted a new tuple into a `TableHeap`, calling `abort` will not remove it. If it updated a tuple, the change will remain in the buffer pool and may eventually be written to disk. The promise of atomicity is not kept.

This is not an oversight; it is a deliberate and important stage in the construction of a database. BuzzDB has first built the control panel. The `begin`, `commit`, and `abort` methods, exposed through the top-level `BuzzDB` class, form the non-negotiable contract with the user. By implementing these methods as simple state changes, we establish the API and the lifecycle model without tackling the immense complexity of a recovery system. We have built the scaffolding, and in later chapters, we will build the skyscraper within it.

### Transaction States

The `TxnContext::State` enum in BuzzDB gives us a concrete implementation of a formal concept: the transaction state model. We can visualize the lifecycle of a transaction as a journey through a state machine. A transaction can only be in one state at a time, and it can only move between states along predefined paths triggered by specific events.

The three states in BuzzDB define the following lifecycle:

1.  **Active (RUNNING)**: This is the initial state of a transaction, entered immediately after a call to `begin()`. While in the Active state, the transaction can execute database operations like inserting, updating, deleting, and reading data. It can remain in this state for an indefinite period, executing any number of operations.

2.  **Committed (COMMITTED)**: This is a terminal state. A transaction enters this state from the Active state when the application successfully calls `commit`. Once committed, the transaction is finished. A fully-featured database guarantees that all its changes are now durable and will be visible to new transactions.

3.  **Aborted (ABORTED)**: This is the other terminal state. A transaction enters this state from the Active state when the application calls `abort` or when the database system aborts it internally to resolve an issue like a deadlock. Once aborted, the transaction is finished, and the database guarantees that none of its changes will ever become visible.

We can represent this lifecycle with a simple state transition diagram:

```
                (begin())
                   |
                   V
           +-----------+  --(Execute Operation)--> (self-loop)
           |           |
           |  Active   |
           | (RUNNING) |
           +-----------+
              /       \
             /         \
      (commit())       (abort())
           /             \
          /               \
         V                 V
+-----------+         +-----------+
|           |         |           |
| Committed |         |  Aborted  |
|           |         |           |
+-----------+         +-----------+
```

In v050, `TransactionManager::commit` assigns `txn.state = TxnContext::COMMITTED;`. The diagram says a later `abort()` shouldn't change that decision. It's worth checking whether the code agrees.

#### Check Your Understanding

1.  **State Transitions:** Based on the `TransactionManager` code in BuzzDB v050, what would happen if a client application accidentally called `commit()` on a transaction that had already been aborted? What would the `TxnContext`'s final `state` be? Does the current implementation prevent this?

2.  **Missing States:** Some database systems include a state called "Partially Committed" or "Preparing." This state typically falls between Active and Committed. What purpose might such a state serve? Consider a scenario where a `COMMIT` operation requires writing many log records to disk, which might itself fail halfway through.

### The Road to Recovery

Changing `txn.state` to `ABORTED` doesn't put the old seat back. Changing it to `COMMITTED` leaves the decision in memory, where it won't survive a power failure.

With a spare copy of the database we could always go back to the old one. Copying the entire booking file for the sake of one seat seems an expensive way to get that insurance.

## Key Terms

### From table names to changes

**Catalog.** The database's description of its own tables. BuzzDB's [`Catalog`](#ch16-catalog-675-742) supplies the metadata that turns a table name into the starting point for a lookup.

**Table heap.** The collection of pages belonging to a table. [`TableHeap`](#ch16-tableheap-584-621) gives the caller a table-level operation without making it choose a page and slot.

**Data manipulation language (DML).** Operations that read or change data. In a plan, an [insert, update, or delete](#ch16-insertoperator-updateoperator-de-1593-1739) has an observable effect even if nobody wants a result row.

### What constitutes a booking

**Invariant.** A statement that must hold in every valid committed state. The [booking check](#ch16-checkbookinginvariant-2080-2129) looks for an open hold matching each held seat and customer.

**Transaction boundary.** Where one unit of work begins or ends. The [transaction manager](#ch16-txncontext-transactionmanager-1798-1824) tracks that unit across the individual statements that implement it.

**Commit and abort.** A commit accepts a transaction's effects; an abort must discard them. Merely clearing a flag that says a transaction is running cannot restore overwritten bytes.

## Exercises

### A hold with no seat

Seat 17 is held by Jo. The holds table contains an open hold for Jo on 17 and a second open hold for Kim on 18. Seat 18 is free. There are no other rows.

1. Trace [the invariant check](#ch16-checkbookinginvariant-2080-2129). Which hold can escape its attention?
2. Write the converse condition in words. Give a third state that satisfies both directions but violates a rule of at most one open hold per seat.

### Changing planes

Moving a customer from flight A to B requires releasing the old seat, closing its hold, assigning the new seat, and opening a new hold. The assignment can fail if B is full.

1. Mark transaction boundaries to guarantee the customer keeps A if the move fails. Describe the state after a failure at the third operation.
2. Would reversing the operation order remove the need for rollback? Name a possible failure that tests your answer.

### The slot that meant two things

The seats table and the holds table each have a live record in slot 3 of their first page. A debugging tool prints only `slot 3 changed`.

1. Trace the path from [catalog lookup](#ch16-catalog-675-742) to the [page update](#ch16-slottedpage-gettuple-updatetuple-285-316). What information must accompany the slot number to identify the target unambiguously?
2. Design a two-table test that detects using the correct slot in the wrong heap. Which unchanged value is as important to check as the new one?

## Recommended Papers

### Where the promise ends

[The Transaction Concept: Virtues and Limitations](https://web.stanford.edu/class/archive/cs/cs240/cs240.1106/readings/Gray81.pdf)

Jim Gray. *VLDB*, 1981.

A ticket printer runs halfway through a transaction that subsequently aborts. Which effect lies outside the database, and how could the application handle it?

### The route to a stored row

[System R: Relational Approach to Database Management](https://doi.org/10.1145/320455.320457)

Morton M. Astrahan et al. *ACM Transactions on Database Systems*, 1976.

Find the boundary between the relational and storage components of System R. Where would you put responsibility for finding the first page of the holds table?
