# Prologue

This book is about the design and implementation of database systems.

A database is an organized collection of data. It often outlives the programs used to construct it. Indeed, when a database is first set up, some of its more important uses may not yet have been thought of.

A database management system provides the operations by which programs define, examine and alter a database. One object of having such a system is to permit a change in the representation of the data without requiring a corresponding change in each program that uses them.

It is convenient to let the programmer specify what information is wanted and leave to the system the choice of a procedure for obtaining it. What is gained by postponing this choice? For one thing, the same program may be run many times. A procedure well suited to the contents of the database on the first occasion may be quite unsuitable a year later.

We shall study the organization of files and indexes and the construction of programs for answering queries. We shall also have to say what constitutes a correct result when several programs use the database at once, and which changes must survive a failure of the computer.

For this purpose we shall examine successive versions of BuzzDB, a small database system written in C++. An advantage of having the earlier versions at hand is that we can often find out what a proposed improvement accomplishes by running the program both with and without it.
