# Prologue

This book is about the design and implementation of relational database systems.

We shall begin with a program of a few dozen lines and gradually develop it into a database system called BuzzDB.[^1] At each stage we shall examine a difficulty with the current version of the program, consider several ways of overcoming it and implement one of them.

There is a difficulty about learning how a large program works by reading it. Wherever one begins, the author appears to have assumed a considerable acquaintance with the rest of the program.

By constructing the system a little at a time, we shall have an opportunity to understand why each of its parts was introduced and what would happen if we left it out.

---

Consider, for example, a problem we shall encounter fairly early in the book.

We wish to read a page of a file into main memory. All the space we have set aside for this purpose is occupied. Which of the pages presently in memory shall we get rid of?

There are two questions here. Which page would we least mind doing without? Which pages are we at liberty to remove?

If we make a mistake in answering the first question, we may have to read the page in again almost immediately. If we make a mistake in answering the second, a program that has been given the address of a record may, on examining it, find an entirely different record at that address.

We shall devise some fairly ingenious procedures for guessing the answer to the first question. We shall insist on knowing the answer to the second.

A good deal of systems programming has this character.

---

We shall study how records are organized on disk, how indexes are constructed and how much of the database it pays to keep in main memory.

We shall then examine how a database system answers a query. Ordinarily there are a great many ways of computing the answer. We shall have to decide how much time we are willing to spend looking for a good one. It would be unfortunate if choosing a method of answering a query took longer than answering it.

We shall also consider what happens when several programs use the database at the same time and how the system can recover from a failure of the computer.

Some of the most interesting problems we shall encounter arise from the necessity of making these various parts of the system work together.

---

I have assumed that the reader has some acquaintance with programming and with elementary data structures and algorithms. I have assumed very little acquaintance with database systems.

I suggest that, on coming to a description of a difficulty with the current version of BuzzDB, you interrupt your reading long enough to consider how you would overcome it.

Then read on to see how we went about it.

You may occasionally think of a better way of doing things. One advantage of having the program at your disposal is that you can try it.

[^1]: BuzzDB is named after [Buzz](https://ramblinwreck.com/buzz), the mascot of Georgia Tech.
