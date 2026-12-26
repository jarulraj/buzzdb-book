# Chapter 1: Why do we need a Database System?

In this chapter we shall consider why a programmer who can read and write files should want a database system. Let us begin with a case in which a file will do.

At closing time a store wants the day's sales totaled by product. The cashier supplies a file giving the product number and the amount of each sale. We read the file once, adding each amount to the total for the appropriate product. When we come to the end of the file, we print the totals. This completes the job.

> #### What changed in BuzzDB?
>
> In [v001](#ch1-main-43-57) the programmer supplies the sales by writing calls to `insert`. In [v002](#ch1-main-45-63) a file supplies the arguments. The report is the same. In [v003](#ch1-main-46-74) we also learn how long the program took, a quantity rather different from the time taken to add the sales.

## Shared Files

Now suppose two clerks correct different sales. Each reads the file, makes one correction, and writes back the corrected file. If both read the original, the clerk who writes last undoes the other's correction. The clerks need not even be working on the same product.

Here is an example. The amounts for products 2 and 4 were entered as 50 and 500. Alice changes 50 to 60. Bob changes 500 to 450. We show only the two entries in question.

| Operation | Alice's copy | Bob's copy | File |
| :--- | :--- | :--- | :--- |
| Both read the file | 50, 500 | 50, 500 | 50, 500 |
| Alice corrects her copy | 60, 500 | 50, 500 | 50, 500 |
| Bob corrects his copy | 60, 500 | 50, 450 | 50, 500 |
| Alice replaces the file | 60, 500 | 50, 450 | 60, 500 |
| Bob replaces the file | 60, 500 | 50, 450 | 50, 450 |

Alice and Bob intended to leave 60 and 450 in the file. They left 50 and 450. Alice's correction is a **lost update**.

It might be proposed that we allow only one clerk at a time to write the file. This is precisely what happened in the example.

Bob's difficulty is that he has an obsolete copy by the time he starts to write. One remedy is to acquire an exclusive lock before reading the file and keep it until the replacement is complete. Whichever clerk comes second will then work on a copy that already includes the first correction.

This will do, provided every program that replaces the file observes the same rule. Who will see to it that the next program observes the rule?

A **database management system** (DBMS) is software that manages a collection of data on behalf of application programs. The collection itself is the **database**. The DBMS can enforce the locking rule for all the applications. Better still, it can let a clerk specify which sale to correct and leave the business of replacing the file to the system.

> #### True or false?
>
> Both clerks read the original file. If only one clerk at a time is allowed to write, the two corrections to different records must both survive.
>
> **False.** The writes in the example took place one at a time. Bob wrote an old value for the record Alice had corrected. Protecting just the writes was insufficient.

### The Sales File

We shall use a small C++ program called BuzzDB to examine which parts of the work can be taken out of the application. The first three versions all produce the same report. None of them yet does anything about the two clerks.

Here are the seven sales before either clerk made a correction. In the first program they appear as arguments to `insert`. We use whole numbers for amounts and assume throughout that the sums fit in an `int`.

#### `main` in `01-buzzdb.cpp:43-57` <a id="ch1-main-43-57"></a>

The first argument identifies a product. Lines 49 and 50 record two sales of the same product for the same amount.

```cpp {46-52}
43	int main() {
44	    BuzzDB db;
45	
46	    db.insert(1, 100);
47	    db.insert(1, 200);
48	    db.insert(2, 50);
49	    db.insert(3, 200);
50	    db.insert(3, 200);
51	    db.insert(3, 100);
52	    db.insert(4, 500);
53	    
54	    db.selectGroupBySum();
55	
56	    return 0;
57	}
```

The totals for products 1 through 4 are 300, 50, 500 and 500, respectively. The report gives the same answer for three sales of product 3 as for one sale of product 4. From the report alone we cannot tell which product sold more often.

The chief objection to this arrangement is that the eighth sale requires a C++ compiler.

The second version reads the sales from a file. In spite of its name, `output.txt` is the input to BuzzDB. Here is the entire file for the seven sales.

```text
1 100
1 200
2 50
3 200
3 200
3 100
4 500
```

#### `main` in `02-buzzdb.cpp:45-63` <a id="ch1-main-45-63"></a>

Line 56 attempts to read two integers. A successful read supplies the arguments to the same `insert` used in the first version.

```cpp {55-58}
45	int main() {
46	    BuzzDB db;
47	
48	    std::ifstream inputFile("output.txt");
49	
50	    if (!inputFile) {
51	        std::cerr << "Unable to open file" << std::endl;
52	        return 1;
53	    }
54	
55	    int field1, field2;
56	    while (inputFile >> field1 >> field2) {
57	        db.insert(field1, field2);
58	    }
59	    
60	    db.selectGroupBySum();
61	
62	    return 0;
63	}
```

Append `4 75` on a new line and run the program again. The last total is now 575. Neither `insert` nor `selectGroupBySum` had to be changed. In fact, the definitions of both functions are identical in the two versions.

On each run the program constructs a new `BuzzDB` object. The object lasts until `main` returns. The file persists, so we can reconstruct the object tomorrow. The distinction is easy to test: an extra call to `db.insert(4, 75)` after the loop changes the report for this run. It makes no change to the file.

### Errors in the Input

We have described the file as containing one sale per line. The program accepts a different convention.

The expression `inputFile >> field1 >> field2` skips white space before each integer. A newline counts as white space. If the amount is omitted from the second line, the program takes the product number on the third line for the missing amount. Its first three pairs are now `(1, 100)`, `(1, 2)` and `(50, 3)`. Our store has acquired a product numbered 50.

An error in a single digit can have a different effect. Restore the original file and replace the second line with `1 20O`, where the last character is the letter O. The program reads 1 and 20, leaving the O in the stream. The next attempt to read a product number fails. Here is the entire report:

```text
key: 1, sum: 120
```

Line 50 of [the file reader](#ch1-main-45-63) checks that the file opened. It did. The loop ends on a failed conversion just as it does at the end of a good file. Line 60 prints the sums in either case.

If a line is supposed to describe one sale, a reasonable reader will take a whole line, require two integers and no further nonblank characters, and identify the offending line if the test fails. A daily report based on a prefix of the file ought at least to say so.

This still leaves the question of whether product 50 exists. No examination of the spelling of `50` can answer it. For that we need a list of products and a rule that a sale must refer to one of them. Such a rule is an **integrity constraint**.

### Rules for Updating the Database

Suppose we arrange for the cash register, the returns desk and the inventory program to use the same operations on the sales data.

```scheme route
Three programs | One DBMS | Shared data
Sales, returns, stock | Checks and updates | Products and sales
```

The returns program decides whether a customer is entitled to a refund. The DBMS can check that the product exists, whether the entry came from the returns desk or the cash register.

There is a further advantage to checking the rule where updates are made. Suppose the register looks up the product, finds it, and then records the sale. In the interval another program might delete the product. Even a correct answer to the lookup is insufficient. The check and the changes that might invalidate it have to be coordinated.

The diagram says nothing about how many processes are running. The DBMS may be a server to which applications send requests. It may also be a library linked into each application, with the copies using a common protocol for access to the files. In either case, a program allowed to replace a file behind the DBMS's back can defeat the scheme.

The first three versions of BuzzDB use a C++ class to separate the report from the management of the sales. We can test the adequacy of this arrangement by trying to correct a sale.

> #### Check Your Understanding
>
> 1. In the example of the two clerks, suppose only the final replacement of the file is atomic. Can Alice's correction still be lost? Give an order of events.
> 2. Suppose the input reader checks that each line contains exactly two integers. Which of the errors above can it now detect? What information does it still lack?

## Records, Tables, and Indexes

A programmer looking for a sale of product 3 might try `db.table[3]`. On our seven sales the experiment succeeds. Unfortunately, `db.table[4]` also gives a sale of product 3.

A position in the table and a product number are both integers. The first tells us where a row is; the second is a fact recorded in the row. For the report we want all the amounts belonging to a given product. BuzzDB manages to supply them without finding their positions at all.

### The Schema of a Sale

A **schema** specifies the structure of the data. For the sales table we need two named fields, their types, and some account of what the fields denote. Here is the part of the schema that BuzzDB expresses in C++.

#### `Tuple` in `03-buzzdb.cpp:12-16` <a id="ch1-tuple-12-16"></a>

The declaration specifies two integers. The application supplies their meaning: `key` is a product number and `value` is an amount.

```cpp {14-15}
12	class Tuple {
13	public:
14	    int key;
15	    int value;
16	};
```

One object of this class represents one **tuple**, or row. For instance, `Tuple t = {101, 5};` records a sale of product 101 for 5. The declaration would accommodate a sale of product 5 for 101 equally well. Reversing the arguments is a perfectly good C++ operation.

The name `key` deserves some care. A key of a table, in the relational sense, identifies a row uniquely. BuzzDB calls its first field `key` because it uses the field to look up a product in a map. Product 3 alone accounts for three rows in our file. The product number is therefore not a key of the sales table.

In fact, the two sales of product 3 for 200 agree in every field. If the only question is how much we took in, we need merely count them both. If a clerk is to cancel the second sale and retain a record of which sale was canceled, we have omitted something from the schema. A sale number would do.

### Two Representations of the Sales

The following definition of `BuzzDB` is common to all three programs. Notice that the method that prints the report never refers to `table`.

#### `BuzzDB` in `03-buzzdb.cpp:18-44` <a id="ch1-buzzdb-18-44"></a>

Lines 30 and 31 record the sale twice. The report on lines 35 through 43 consults only the second copy.

```cpp {28-32,35-40}
18	class BuzzDB {
19	private:
20	    // a map is an ordered key-value container
21	    std::map<int, std::vector<int>> index;
22	
23	public:
24	    // a vector of Tuple structs acting as a table
25	    std::vector<Tuple> table; 
26	
27	    // insert function
28	    void insert(int key, int value) {
29	        Tuple newTuple = {key, value};
30	        table.push_back(newTuple);
31	        index[key].push_back(value);
32	    }
33	
34	    // perform a SELECT ... GROUP BY ... SUM query
35	    void selectGroupBySum() {
36	        for (auto const& pair : index) { // for each unique key
37	            int sum = 0;
38	            for (auto const& value : pair.second) {
39	                sum += value; // sum all values for the key
40	            }
41	            std::cout << "key: " << pair.first << ", sum: " << sum << '\n';
42	        }
43	    }
44	};
```

The declaration on line 25 makes `table` a vector of tuples. `insert` appends each new tuple to the end. Three calls, `insert(101, 5)`, `insert(205, 2)` and `insert(101, 10)`, produce the following table.

| Position in the vector | Product number (`key`) | Amount (`value`) |
| :--- | :--- | :--- |
| 0 | 101 | 5 |
| 1 | 205 | 2 |
| 2 | 101 | 10 |

The three rows constitute the present **instance** of the table. A fourth sale changes the instance. It leaves the schema alone.

The vector gives us the sales in order of entry. To find all the amounts for product 101 by scanning it, we have to examine positions 0, 1 and 2. We examine position 1 solely to establish that we have no use for it.

Line 21 declares an **index**, an auxiliary structure that gives us another way to find the data. In this case it is an ordered map from a product number to a vector of amounts. For the same three calls the map contains just two entries.

| Product number | Amounts |
| :--- | :--- |
| 101 | 5, 10 |
| 205 | 2 |

On the first call, `index[101]` creates an entry whose value is an empty vector. The call to `push_back` adds 5 to it. On the third call, `index[101]` finds the existing vector, to which `push_back` adds 10. No search of the table is involved.

Many indexes contain the locations of rows. This one contains the amounts themselves. Consequently it suffices for computing the report. It does not suffice for reconstructing the order of entry. We could have entered the sale of product 205 first or last and obtained precisely the same map.

> #### True or false?
>
> After two calls to `insert(7, 12)`, the entry for 7 in an initially empty index contains two amounts.
>
> **True.** There is one map entry for 7. Each call appends 12 to its vector, so the entry contributes 24 to the sum.

### An Invariant of the Index

For a given product, read the table in order and copy down the amount of each sale of that product. We should obtain exactly the vector in the index, repetitions and all. A product with no rows should have no entry.

A condition of this kind, which every operation is required to preserve, is called an **invariant**.

For the empty database the condition holds. Suppose it holds before a call to [`insert`](#ch1-buzzdb-18-44). Appending `(101, 7)` to the table adds 7 to the end of the sequence we would obtain for product 101. Line 31 puts it in just that position in the index. Neither statement changes the sequence for any other product. Thus any number of successful calls to `insert` will preserve the condition.

Does it follow that the class preserves the invariant? The following is a legal C++ statement on the three-row table:

```cpp
db.table[0].value = 8;
```

The amounts for product 101 are now 8 and 10. The report still gives 15. Nothing went wrong in the addition.

The proof covered all calls to `insert`. It neglected an operation that the declaration `public:` on line 23 also permits. A client can change `table` without changing `index`. Making `index` private protects the map against an assignment by the client. It does not protect the agreement between the map and the table.

A reasonable revision would make both structures private, provide a way to read a sale without modifying it, and supply a correction operation that maintains the invariant. Before specifying that operation, we would have to settle how the clerk identifies the sale to be corrected. A product number and an amount would not distinguish the two sales on lines 49 and 50 of [the first program](#ch1-main-43-57).

> #### Check Your Understanding
>
> 1. Can two tables give the same report but different indexes? Give the smallest example you can find.
> 2. Suppose `table` is private, but a method returns a mutable reference to a tuple in it. Can a client still invalidate the index?
> 3. Would comparing the number of sales and their sum for each product suffice to check the invariant? Give a reason or a counterexample.

## Grouped Sums and Query Plans

The store asks for the total sales of each product. Before writing a program for the purpose, we ought to be able to say whether a proposed answer is correct.

Here is one specification. For every product number that occurs in the sales table, give one pair consisting of that number and the sum of the amounts in all its rows. Give no other pairs.

This disposes of two questions that the original request left open. A repeated sale counts as often as it occurs. A product that did not sell gets no line in the report. A merchant who wants a zero opposite the name of every unsold product will have to supply the catalog as well as the sales. Two stores may have identical sales files and quite different catalogs.

### The Result of a Query

Which product sold most often, and which brought in the most money? It is worth trying the report on a file for which the two answers differ. Here are six sales entered in a fresh database.

```cpp
BuzzDB db;
db.insert(101, 50);
db.insert(102, 20);
db.insert(101, 30);
db.insert(103, 100);
db.insert(102, 15);
db.insert(101, 12);
db.selectGroupBySum();
```

After the sixth insertion the three entries in the map are as follows. The last row gives the result of `selectGroupBySum`. The sums are computed on request.

```lab sales 6
Sales after 6 insertions
Product | [101] | 102 | 103
Amounts | 50, 30, 12 | 20, 15 | 100
Sales | 3 | 2 | 1
Sum | +92 | +35 | +100
```

The lines printed by BuzzDB are:

```text
key: 101, sum: 92
key: 102, sum: 35
key: 103, sum: 100
```

Product 101 sold most often. Product 103 brought in the most money. Neither fact accounts for the order of the lines in the report.

The operation that reduces several amounts to one number is called **aggregation**. Summation, counting and taking a maximum are three different aggregations. **Grouping** determines which rows contribute to each calculation. In this case the rows in a group are precisely those with the same product number.

We can check the answer for product 101 without knowing anything about the index. The first, third and sixth calls supplied amounts of 50, 30 and 12. Their sum is 92. To check the whole answer we must also account for the other groups and verify that none has been omitted or listed twice.

### Execution in BuzzDB

The index after the six calls is as follows. The last column shows successive values of the local variable `sum` during the report. It is not part of the index.

| Product | Amounts in the index | Values of `sum` |
| :--- | :--- | :--- |
| 101 | 50, 30, 12 | 0, 50, 80, 92 |
| 102 | 20, 15 | 0, 20, 35 |
| 103 | 100 | 0, 100 |

The outer loop of [`selectGroupBySum`](#ch1-buzzdb-18-44) takes one entry at a time from `index`. For the first entry, `pair.first` is 101 and `pair.second` is the vector containing 50, 30 and 12. Each execution of line 39 adds one amount. When the inner loop ends, `sum` is the sum of the entire vector. The index invariant tells us why this is also the sum required by the specification.

The position of line 37 is material. If we initialized `sum` just once, before the outer loop, the first line would still be correct. The next two sums would be 127 and 227. A test with a thousand sales of one product would fail to disclose this error. Two sales of different products, the first for a nonzero amount, would disclose it.

The order of the output comes from `std::map`, which in this declaration orders the integer keys from least to greatest. Our specification permits any order. If the program that prints the report relies on ascending product numbers, we had better put the requirement in the specification.

### A Declarative Query

The following SQL statement expresses the request for totals. Suppose `sales_table` has the same two integer fields as our tuples, neither of which admits a missing value.

```sql
SELECT key, SUM(value)
FROM sales_table
GROUP BY key;
```

The statement specifies the result independently of the procedure used to compute it. Such a query is called **declarative**. To require increasing product numbers we would add `ORDER BY key` after `GROUP BY key`.

The early BuzzDB programs do not accept this statement. They offer a function named `selectGroupBySum`. Calling a function spares the caller the trouble of writing its body, but the person who wrote the function has already settled on one algorithm. If we want the maximum instead of the sum, the SQL expression requires the substitution of `MAX` for `SUM`. The BuzzDB programmer must supply another operation or generalize the existing one.

There is a separate question even when the required result is fixed. How shall the system compute it? A choice of operations and the order in which to perform them is a **query plan**. Consider three plans for our six rows.

1. Use the existing map and sum each vector, as BuzzDB does.
2. Read the table once. Keep a running sum for each product in a temporary table indexed by product number. Discard the temporary table after printing the report.
3. Sort the rows by product number. Add consecutive amounts until the number changes, print the sum, and start the next group. At the end, print the last group if there was one.

For our six sales the second plan needs room for three running sums and a means of finding the right one. The third needs only one sum at a time once the rows are sorted. If the file arrives in product order, we can dispense with sorting. If it arrives in order of sale, sorting may be the most expensive part of the plan.

We can even divide the work between two processors. Give the first three sales to one and the last three to the other. Their partial sums for product 101 are 80 and 12. Adding the two gives 92. The corresponding argument for an average is false. The two averages for product 101 are 40 and 12. Their average is 26, whereas the three sales average `92 / 3`. The first processor has twice as many sales of this product as the second. We can combine partial sums and counts, then divide once.

A **query optimizer** chooses among plans on the basis of information such as the indexes available, the expected number of groups and the memory it can use. The estimates can be wrong. We can require the optimizer to preserve the answer; it is seldom practicable to require it to find the fastest possible plan.

> #### Check Your Understanding
>
> 1. Write a loop for `selectGroupMax` and the corresponding SQL query. Would initializing the maximum to zero work if a product had only refunds?
> 2. Replace the ordered map by an unordered map. Which part of the six-sale report may change? Under what specification would the change be an error?
> 3. The store now wants products with a total of zero listed separately from products with no sales. What data would you need to distinguish the two?

## The Cost of an Index

For the daily report alone I would dispense with both the table and the index in BuzzDB. On reading a sale I would add its amount to the total for its product and forget the sale.

Suppose the store later asks how many sales of product 3 were for 200. The total of 500 is consistent with zero, one or two such sales. If we want to answer questions of this sort, there is a good reason to keep the table. Is there also a reason to keep the index?

### Work Done at Insertion

With just the table, the principal work of [`insert`](#ch1-buzzdb-18-44) is to append a tuple to a vector. Occasionally the vector runs out of space and has to move its contents to a larger allocation. Over a long sequence of appends the average cost per append is bounded by a constant. We say that appending takes **amortized constant time**.

Maintaining the index requires looking up the product in a map, possibly creating a new entry, and appending an amount to another vector. With `K` distinct products, the map operation takes time at most proportional to `log K` for large `K`. Two calls to `push_back` in the listing do not entitle us to conclude that insertion takes twice as long. The lookup is a different operation, and the two vectors need not run out of space at the same time.

We can give a useful lower bound on the extra storage without timing anything. For `N` sales the product vectors together contain `N` amounts. If an `int` occupies four bytes, ten million sales require another 40 million bytes for those amounts alone. This leaves out unused capacity, the map entries, the vector objects and the space used by the allocator.

What do we buy for this expenditure? If the store asks for the sales of product 101, a map lookup gives us the relevant vector. If the vector contains six amounts, we can read those six even if there are ten million sales. For the report on *all* products the calculation is different.

### Work Done at Query Time

Suppose there are 10,000,000 sales of 5,000 products. In [`selectGroupBySum`](#ch1-buzzdb-18-44) the outer loop runs 5,000 times. How many times does the inner statement `sum += value` run?

Every sale contributed one amount to one vector. The lengths of the vectors must therefore add up to 10,000,000. That is the number of additions. The answer is the same if one product accounts for half the sales. The index has done the grouping in advance. It has done none of the addition.

For comparison, suppose we have a list of the 5,000 product numbers but no index. We might take each product in turn and search the whole table for its sales. This would make 5,000 passes over ten million rows, or 50 billion comparisons of product numbers. It would still make ten million additions.

The calculation is correct. The inference that the index makes the report 5,000 times faster would be unwarranted. We have counted different operations, and we have chosen a particularly poor program to compete with the index.

The one-pass plan of the preceding section is a better competitor. Here is the computation using a temporary hash table. It requires the C++ header `<unordered_map>`.

```cpp
std::unordered_map<int, int> totals;
for (const auto& sale : db.table) {
    totals[sale.key] += sale.value;
}
```

On the first occurrence of a key, `totals[sale.key]` supplies an integer initialized to zero. On subsequent occurrences it supplies the sum so far. This plan makes ten million visits to the table and ten million hash table lookups. Under the usual assumption of constant expected time per lookup, the expected work is proportional to the number of sales.

| Plan | Work for the full report | Extra state |
| :--- | :--- | :--- |
| One scan per product | 50 billion key comparisons and 10 million additions | A list of product numbers and one sum |
| BuzzDB's index | 5,000 group visits and 10 million additions | The index kept between reports |
| One scan with hashing | 10 million lookups and 10 million additions | 5,000 temporary totals |

We have omitted the cost of printing 5,000 lines from all three counts. If the lines must be in product order, the hash table plan also has to put its 5,000 results in order. It need not sort ten million sales.

In the usual notation, repeated scanning takes `O(KN)` work. Traversing the index takes `O(K + N)`. The hash table plan takes expected `O(N)` work before any final sort. These figures concern one report. In particular, they charge the hash table plan for constructing its table and the BuzzDB plan nothing for constructing its index.

### Measuring the Cost of a Report

The third version of BuzzDB times the program. Whether it times the operation we had in mind is another matter.

#### `main` in `03-buzzdb.cpp:46-74` <a id="ch1-main-46-74"></a>

The first clock reading precedes construction of `db`. The second follows the call that prints the totals.

```cpp {48,59-61,67,70-71}
46	int main() {
47	    // Get the start time
48	    auto start = std::chrono::high_resolution_clock::now();
49	
50	    BuzzDB db;
51	
52	    std::ifstream inputFile("output.txt");
53	
54	    if (!inputFile) {
55	        std::cerr << "Unable to open file" << std::endl;
56	        return 1;
57	    }
58	
59	    int field1, field2;
60	    while (inputFile >> field1 >> field2) {
61	        db.insert(field1, field2);
62	    }
63	    
64	    db.selectGroupBySum();
65	
66	    // Get the end time
67	    auto end = std::chrono::high_resolution_clock::now();
68	
69	    // Calculate and print the elapsed time
70	    std::chrono::duration<double> elapsed = end - start;
71	    std::cout << "Elapsed time: " << elapsed.count() << " seconds" << std::endl;
72	
73	    return 0;
74	}
```

The interval from line 48 to line 67 includes opening the file, reading and converting the integers, building both structures, computing the sums and issuing the output operations. It excludes the destruction of `db` and the printing of the elapsed time. The output stream may still have buffered characters when the second clock reading is taken.

For a program run once each evening, charging it for loading the data is quite reasonable. To compare two such programs, remove the index maintenance from the one that uses the hash table. Otherwise we shall be charging that program for an index it never consults. Use the same file for both, check that the answers agree, and arrange for the same treatment of ordering and output.

For a database kept open all day we should make a different experiment. Measure loading and index construction separately. Time the reports on data already in memory, with printing outside the interval if it is the computation we wish to measure. Run each case several times. Record the number of sales, the number of products and the distribution of sales among products.

Suppose maintaining the index costs an extra 12 seconds during loading and saves 2 seconds on each report. These are assumed times. Six reports would pay for the index, and the seventh would give a net saving. If the indexed report takes longer, there is no such number of reports. The clock in `03-buzzdb.cpp` alone cannot tell us which case we have.

Before running this experiment I would ask what changes between reports. If the question and the data are the same seven times, there is a cheaper procedure. Keep the first answer.

> #### Check Your Understanding
>
> 1. Suppose each day's file is read once, a report is printed, and the program exits. Which costs in the table above would you include in a comparison of the complete programs? What costs are missing?
> 2. A clerk wants the product numbers for which at least one sale had amount `v`. How much of the present index might have to be examined? Design an index for this request that lists each product only once.

## Transactions and Data Independence

In all three versions of BuzzDB we can interrupt the report, discard everything in memory, and start over. Subject to the file remaining unchanged, the new run will give the same answer. It would be wasteful to write a recovery procedure for the half-computed sum of the sales of product 101.

Now let the cash register call `insert` to record a sale for which there is no other record. The very same instruction has acquired a new obligation. Once the cashier has been told that the sale is recorded, starting the program over must not make the sale disappear.

### Atomicity and Durability

A **transaction** is a unit of work that the application asks the database system to accept or reject as a whole. Recording a sale might include adding a row to the sales table and reducing the quantity in stock. The application specifies that the two changes belong together. One cannot expect a DBMS to deduce this from the fact that the statements are adjacent in a program.

If a transaction is accepted, we say it **commits**. If it is abandoned, it **aborts**. **Atomicity** requires that all its changes take effect or none do. **Durability** requires that a committed change survive the failures the system undertakes to tolerate, ordinarily including a process crash and loss of power.

To see the distinction, suppose the sale survives a crash but the required reduction in stock does not. We have lost atomicity. Suppose instead that the cashier received confirmation of the commit and both changes disappeared. The two changes have been treated alike, but we have lost durability.

There is a temptation to illustrate a failure of atomicity by pulling the plug between lines 30 and 31 of [`insert`](#ch1-buzzdb-18-44). In BuzzDB as written the experiment will not work. Both vectors are in volatile memory. On restart there will be no trace of either one.

Consider instead a proposed version that writes the table and the index to separate files. We begin with one sale of product 101 for 25 and enter a second for 50. Suppose the new table reaches storage before the new index.

| State on storage | Table amounts for 101 | Index amounts for 101 |
| :--- | :--- | :--- |
| Before the insertion | 25 | 25 |
| After only the table has been written | 25, 50 | 25 |
| After both writes | 25, 50 | 25, 50 |

If the machine fails in the middle state, a scan will give 75 and an index lookup will give 25. It would be quite unsatisfactory to let the answer depend on which query plan the optimizer happened to choose.

One remedy is to keep a durable record of which changes committed and recover the table accordingly. The index can then be rebuilt from the recovered table. This may take some time, but it establishes a useful distinction. We must be able to recover the information about the sales. We need not preserve every data structure used to answer questions about them.

### Concurrent Operations

Suppose two registers record sales of 50 and 75 for the same product. Starting with a total of 25, we expect a total of 150 after both transactions commit, irrespective of their order.

There are two difficulties here. The first concerns C++. Two threads calling `insert` on the same `BuzzDB` object can concurrently modify the same `table` vector and the same vector of amounts. Without synchronization these conflicting accesses constitute a data race. C++ does not specify the outcome. A calculation showing just which sale will be lost would be spurious.

For this example we could put a mutex around the entire insertion and require the reporting routine to acquire the same mutex while reading. Suppose we have done so, and that every individual operation on our database is now safe.

The second difficulty remains. Add a stock count and let the registers sell the last unit of a product. Each register reads the count, sells the unit if the count is positive, and writes back the count less one.

| Step | Register A | Register B | Stock |
| :--- | :--- | :--- | :--- |
| 1 | Reads 1 | | 1 |
| 2 | | Reads 1 | 1 |
| 3 | Records a sale and writes 0 | | 0 |
| 4 | | Records a sale and writes 0 | 0 |

The operations in the table can be performed one at a time by a single thread. The final count is even a permissible count. Nevertheless, the store has sold its last unit twice.

We have been careful to protect the reading of the count and the writing of the count. We have left unprotected the interval in which the count is used. The decision to sell and the change in stock must belong to one transaction. **Isolation** concerns what one transaction may observe of another's work. At the **serializable** isolation level the result of the committed transactions, including the values they read, must agree with some execution of those transactions one at a time. Neither serial order in this example permits both sales. A system could make one register wait, or abort a transaction and have the application retry it.

A weaker isolation level need not exclude every such anomaly. A practical alternative for this particular case is a single conditional operation that reduces the count only if it is positive and reports whether it succeeded. The register may confirm the sale only if the reduction succeeded and the transaction committed.

### Consistency

A database is **consistent** with respect to a set of rules if it satisfies them. The index invariant is one rule. The requirement that every sale refer to an existing product is another. It is useful to write down the rule before asking the system to enforce it.

For example, the constraint that stock never be negative is satisfied at every step in the preceding table. If the store started with one unit and received no deliveries or returns, a more informative rule would require that the number sold plus the number on hand equal one. At step 4 the left side is two.

The DBMS can enforce declared constraints. The application is responsible for specifying the right constraints and for preserving rules that it does not express to the DBMS. A transaction that charges the wrong customer can be atomic, isolated and durable.

The customary abbreviation **ACID** stands for atomicity, consistency, isolation and durability. Here are four different tests we might apply to a system that records sales.

| Property | Test |
| :--- | :--- |
| Atomicity | Can an aborted sale leave the stock reduced? |
| Consistency | Does the stock balance agree with the sales and deliveries? |
| Isolation | Can two transactions each sell the last unit? Under which isolation level? |
| Durability | After a confirmed commit and a power failure, can we recover the sale? |

BuzzDB v003 has no transaction interface. In particular, the return from `insert` is not a commit. It tells the caller that two in-memory updates have been made.

### Changes in the Representation of a Sale

The owner wants the time of each sale recorded in order to decide when to staff the store. The daily totals are still wanted. The time of sale has no bearing on the sum. Why should the change concern the author of the report?

Our program specifies both how to add up the amounts and how to recognize the end of a sales record. The second specification is now wrong.

Suppose we settle on an integer time measured in seconds from the start of the day. A possible revision of the row type is:

```cpp
struct Tuple {
    int key;
    int value;
    int seconds_since_midnight;
};
```

The code that obtains the time must supply it. The file writer must record it. The reader must distinguish the new records from old ones, and `insert` must copy the new field into the tuple. Choosing zero for an unknown time would record every old sale as having occurred at midnight.

The report, on the other hand, uses only the product number and the amount. We could keep the index just as it is. The body of `selectGroupBySum` would then require no change whatever.

**Logical data independence** is the ability to change the logical schema while preserving the views of the data on which existing programs depend. For the daily report a view containing just `key` and `value` will do. An old program that enters sales presents a different problem. If a time is now required, we have to say where it will come from. A view cannot supply a fact that nobody recorded.

**Physical data independence** concerns changes in how the data is stored and accessed. We might compress the file, rearrange the records, or replace the ordered map by a hash table. A program that asks only for totals by product should continue to work. A program that expects the fourth sale at `db.table[3]` has made a more particular demand.

> #### Check Your Understanding
>
> 1. A bank transfers 50 from one account to another. Give one failure that violates atomicity and a different failure that violates durability without violating atomicity.
> 2. A program that reads a sales file stops working when the file is compressed. A second program stops working when a field is added to each sale. Which kind of data independence is at issue in each case?
> 3. Two transactions each read that a flight has one vacant seat. Each confirms a passenger and sets the vacancy count to zero. Can either serial order account for both confirmations? Why would a check for negative counts fail to detect the error?

We began by taking the sales out of the C++ program. The definition of a sale is still there. In fact it occurs twice, once in the declaration of `Tuple` and once in the expression that reads two integers. If the two definitions disagree, the compiler has no occasion to complain. Chapter 2 considers a representation in which we can specify the fields of a tuple when we construct it, instead of when we compile the program.

## Key Terms

### Data and Its Representation

**Database management system (DBMS).** Software that manages a database on behalf of application programs. Several programs may use the same DBMS to enforce a common rule for updating a file.

**Schema.** The definition of the structure of the data. The rows currently in a table constitute an instance of its schema.

**Tuple.** A row of a table. The [first BuzzDB tuple](#ch1-tuple-12-16) has two integer fields.

**Index.** An auxiliary structure for finding data by some attribute or combination of attributes. The [BuzzDB index](#ch1-buzzdb-18-44) associates a product number with a list of amounts.

**Invariant.** A condition that each operation is required to preserve. Agreement between a table and its index is an invariant of the implementation.

**Data independence.** The ability to change a representation without changing the programs that use the data. Physical data independence concerns storage and access methods. Logical data independence concerns the views presented to applications when the schema changes.

### Queries

**Aggregation.** Computing a single result, such as a count or sum, from a collection of values. Grouping by product gives a separate collection for each product.

**Declarative query.** A specification of the required result that leaves the choice of algorithm to the system.

**Query plan.** The operations chosen to compute a query result. A scan followed by a sort and a running sum is one plan for computing totals by product.

### Transactions

**Transaction.** A unit of work that commits or aborts as a whole.

**Atomicity.** A transaction takes effect in its entirety or has no effect on the database.

**Consistency.** A correct transaction takes a database satisfying the specified rules to another state satisfying them.

**Isolation.** Restrictions on the effects that concurrent transactions can have on one another. Serializability requires agreement with some serial execution.

**Durability.** The effects of a committed transaction survive the failures covered by the recovery procedure.

## Exercises

### Repeated Sales and Refunds

A register sends `(7, 12), (3, 8), (7, 12), (7, -5)`. Each pair records a distinct sale or refund. Start with an empty [table and index](#ch1-buzzdb-18-44).

1. Draw the vector and the map after the four insertions. Write the two lines that `selectGroupBySum` prints, in order.
2. A programmer proposes keeping a set of amounts for each product in place of the vector. Which total changes? Specify a representation that combines equal amounts without changing the answer.

### Correcting a Sale

In the preceding exercise the clerk meant to enter 18 for product 3. The clerk changes the second tuple in the table from `(3, 8)` to `(3, 18)`. The report still gives 8.

1. Account for the result by reference to [lines 35 through 41](#ch1-buzzdb-18-44). What total would the report give if the clerk called `insert(3, 18)` instead of changing the tuple?
2. Describe a procedure for checking the index against the table. It should detect two incorrect entries for the same product even when the errors cancel in the sum.

### Retaining the Sales Records

A shop wants a sales total every minute and a duplicate of any customer's itemized receipt on request during the next month. A proposed system keeps only a running total for each store for each day.

1. Give two sales histories that the system cannot distinguish. Which of the shop's requests can it satisfy?
2. Specify the records you would keep and how you would find a particular receipt. Suppose the cashier receives confirmation of a sale just before a power failure. State what the reopened database must contain.

### Cumulative Problem: A second delivery of the sales file

A store sends its sales to headquarters. On Tuesday it sends Monday's file again. Two genuine sales may have the same product and amount.

1. Give two histories that call for different totals but supply the same sequence of pairs to `insert`.
2. Add enough information to the input to distinguish the histories. State the condition the table and the index must satisfy after each delivery.

## Recommended Papers

### Codd on Data Independence

[A Relational Model of Data for Large Shared Data Banks](https://doi.org/10.1145/362384.362685)

E. F. Codd. *Communications of the ACM*, 1970.

The order in which a report lists products need not be the order in which the sales were made. In v003 the report gets its order from the map. A replacement for the map could preserve every sum and change the order of the lines.

### Query Processing and Recovery

[Architecture of a Database System](https://doi.org/10.1561/1900000002)

Joseph M. Hellerstein, Michael Stonebraker, and James Hamilton. *Foundations and Trends in Databases*, 2007.

Correcting the amount of a sale requires finding the sale, preventing interference with the correction and retaining the result after a failure. The paper describes the division of these duties among parts of a database system.
