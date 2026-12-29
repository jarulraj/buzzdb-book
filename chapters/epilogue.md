# Epilogue

If you were asked tomorrow to write a program for totaling the day's sales at the store of [Chapter 1](chapter01/chapter.md), I hope you would have the good sense to write very nearly the program with which we began. I would, however, make provision for the eighth sale without requiring a recompilation of the program.

What, then, have we accomplished in the intervening thirty-one chapters?

For one thing, I think you would now be inclined to ask the proprietor of the store a few questions. Who else uses the sales file? May a sale be corrected after it has been entered? What is to be done if the computer fails in the course of preparing the report? How long is the proprietor willing to wait for the answer?

The answers to these questions have a considerable bearing on the program you ought to write. Much of the difficulty of designing a computer system consists in finding out precisely what is wanted of it.

We have also acquired some acquaintance with the means of satisfying these requirements. We began with a C++ program of a few dozen lines and, by making a succession of fairly modest improvements to it, arrived at a database system capable of doing some rather interesting things.

I hope that in the course of doing this we have disposed of the notion that there is anything particularly mysterious about a database system. This should in no way diminish your admiration for one. I find it considerably more remarkable that a machine can do all these things now that I know something about how it does them.

---

One of the most useful things a programmer can do for another programmer is to arrange that the latter need know very little about the former's program.

Consider the programmer who writes a procedure for joining two relations. We have gone to considerable trouble to arrange that this programmer need have no knowledge of the organization of a disk, the policy for replacing pages in the buffer pool, or the procedure for recovering from a failure of the computer. Indeed, we can make substantial alterations to any of these without consulting the author of the join procedure.

A good deal of the intellectual effort that goes into the design of a computer system is expended in deciding what its various parts ought to be permitted to know about one another.

The relational model carries this idea a good deal further. We permit a person to specify what information is wanted and undertake to find a reasonably economical procedure for obtaining it.

There is an interesting consequence of this arrangement. A program written twenty years ago may, without any alteration, take advantage of a method of computing a join invented yesterday. Had the programmer been obliged to specify the method of computing the join, we should have been considerably less fortunate.

Declarative languages are usually recommended on the grounds that they make programs easier to write. I think we have seen ample evidence that they can also make programs run faster.

If there is any magic in computer science, I am inclined to attribute a good deal of it to the invention of suitable abstractions.

---

I should like to call your attention to the frequency with which we have had occasion to use the same idea.

We kept copies of frequently used disk pages in main memory. We kept the results of certain computations in indexes. We kept the results of investigating alternative query plans in a memo so that we would not have to investigate them all over again.

In each case we were willing to devote some storage to avoiding a repetition of work. In each case we had to decide what was worth remembering, how to find it again, and under what circumstances we were entitled to make use of it.

You will encounter these questions again if you undertake to write a compiler, an operating system, or a program for playing chess.

There are a relatively small number of ideas of this sort that find a surprisingly large number of applications in computer science. One advantage of studying a substantial computer system in some detail is that one gets to see the same idea in sufficiently different circumstances to recognize it on subsequent occasions.

---

Systems programming is hard work. I think it is also exceedingly rewarding work.

It is easy enough to write a program that will do what is wanted of it on the particular collection of examples the programmer had in mind when writing it. We have seen how much ingenuity may be required to discover an example on which it fails.

Recall the two clerks of [Chapter 1](chapter01/chapter.md). It was proposed that we prevent the loss of a correction by permitting only one clerk at a time to write the file. The objection to this proposal was that the two clerks in our example had, as a matter of fact, written the file one at a time.

A programmer who can produce such an example has made a useful contribution to the design of the system without having written a line of its program.

Much the same can be said of the programmer who discovers, by making a few measurements, that a proposed improvement could at best save one percent of the running time of a program.

There is a particular satisfaction in finally understanding why a program that has been misbehaving for several days could hardly have been expected to behave otherwise. There is an even greater satisfaction in discovering that a suitable change in the representation of the problem permits several hundred lines of rather troublesome program to be dispensed with altogether.

One of my purposes in writing this book was to help you become a better programmer. I shall consider this purpose served even if you never have occasion to implement another database system.

---

Computer science has an intellectual history. It is a short enough history that you can read a considerable part of it in the papers in which the ideas were first proposed.

In 1970, E. F. Codd proposed that users of a database should be relieved of the necessity of knowing how the data were organized in the machine. The question of whether we could afford to relieve them of this responsibility occupied a good many ingenious people for a good many years. In 1979, Patricia Selinger and her colleagues described a procedure for choosing access paths in System R. You have implemented a version of this procedure in BuzzDB.

In the last chapter we encountered a programmer who, by putting part of a computation in a function, had succeeded in concealing from the database system information that it could have put to considerable use. We were once again obliged to consider what one program ought to know about another.

There is some advantage to reading an old paper after having tried to solve the problem yourself. You are in a much better position to appreciate the author's ingenuity. You are also in a much better position to disagree with the author.

I hope you will acquire the habit of doing both.

A number of the questions we have considered in this book are still unsettled. Several of the answers we have given are quite unsatisfactory. You need no special permission to improve upon them.

---

Let us return once more to the store.

Suppose the cash register sends the computer a record of the eighth sale. Having received no acknowledgment, it sends the record a second time.

There are now two possibilities. The computer failed to receive the first message, or the cash register failed to receive the acknowledgment. In the first case we ought to enter the sale. In the second case we may already have entered it.

It will occur to you that we might look in the database to see whether a sale of this product for this amount has already been recorded.

Before adopting this proposal, I suggest you look again at [lines 49 and 50](chapter01/chapter.md#ch1-main-43-57) of the first program in this book.

When we began, our difficulty was that we could not enter the eighth sale without recompiling the program.

I leave you with the problem of entering it exactly once.
