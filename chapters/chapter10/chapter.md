# Chapter 10: Index Cost and Specialized Access Paths

An index is useful to the extent that it permits us to leave things out of a search. The grounds for leaving them out depend on the question.

An R-tree can exclude a whole region. A trie can exclude all the names beginning with a certain prefix. In either case we can give a reason why no answer has been lost. A search for a near neighbor may deliberately overlook the nearest one. We shall distinguish this sort of approximation from the use of an approximate position to find an exact key.

> #### What changed in BuzzDB?
>
> The [R-tree](#ch10-rtree-choosesubtree-175-203) and the [trie](#ch10-patriciatrie-inserthelper-18-56) are separate experiments. Neither replaces [the tree of v033](../chapter09/chapter.md#ch9-bplustree-node-592-600). One branches according to rectangles, the other according to parts of a key. The condition on a query determines which branches we may omit.

## Limits of a Single Key Order

A car two blocks east of the station is a good candidate for a pickup. A car a hundred miles north probably isn't. Sort the cars by longitude, though, and the distant car could be sitting right beside the station in our B+ tree.

Sorting by latitude just turns the problem sideways. A pickup request covers a patch of the map, and we'd like the index to rule out whole patches that are too far away.

Other searches have their own ideas of distance. In a document we might care how many words separate *database* and *systems*. In a music collection we might measure the distance between two vectors of acoustic features. Each definition suggests a different way to organize the search.

See [`RTree` (lines 110-130)](#ch10-rtree-windowquery-rtree-knearest-110-147), [`proximitySearch` (lines 60-101)](#ch10-invertedindex-proximitysearch-60-101), and [`searchLayer` (lines 121-144)](#ch10-hnsw-searchlayer-121-156).

Asking a B+ Tree to find the nearest cars on a map is like asking a librarian to find all the blue books in the library. The library is organized by the Dewey Decimal System—a single, ordered dimension—not by color. The librarian would have no choice but to walk down every aisle, pull out every book, and check its cover. This is a full scan, the very operation that indexes are designed to avoid. These new kinds of queries demand new kinds of access paths, ones that are purpose-built for the structure of the data they organize.

### Ordered Keys

Before we explore these specialized structures, let's solidify our understanding of the standard indexes we've already mastered. The B+ Tree and the Hash Index are the foundation of indexing in most relational database systems. Their performance characteristics are well-understood, and their trade-offs inform the design of more advanced structures.

A **Hash Index** is optimized for one thing: equality-based point queries. Given a key, it computes a hash function to find the bucket where the corresponding record pointer should be. On average, this is an O(1) operation, making it fast for lookups like `WHERE user_id = 12345`. However, this speed comes at a cost. The hash function scrambles the keys, destroying any natural ordering they might have. A Hash Index can't tell you that 12346 comes after 12345, so it cannot efficiently answer range queries like `WHERE user_id BETWEEN 10000 AND 20000`. It would have no choice but to scan all records.

A **B+ Tree**, in contrast, is built entirely around the principle of order. It maintains its keys in a sorted structure, allowing the system to efficiently traverse the leaf nodes to answer range queries. It can also handle point queries in O(log N) time, which is slightly slower than a Hash Index's average case but still highly efficient. This combination of good performance on both point and range queries makes the B+ Tree the default, workhorse index structure in many database systems.

The following table summarizes the typical performance trade-offs for the access paths we have covered so far, including a simple heap file (an unordered collection of records) for baseline comparison.

| Access Path | Point Lookup | Range Scan | Insert | Delete | Key Assumption |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Heap File** | O(N) | O(N) | O(1) | O(N) | None |
| **Hash Index** | O(1) avg. | O(N) | O(1) avg. | O(1) avg. | Keys are hashable |
| **B+ Tree** | O(log N) | O(log N + K) | O(log N) | O(log N) | Keys have a total order |

The "Key Assumption" column is the most important for our current discussion. Both standard indexes rely on an assumption about the data: that it can either be meaningfully hashed to a bucket or placed in a total order. When we need to index data that violates this assumption—like 2D coordinates, text proximity, or high-dimensional vectors—we must look beyond these foundational structures.

### Other Search Conditions

Consider three concrete challenges that push the boundaries of conventional indexing and see how specialized data structures rise to meet them. Each of these problems corresponds to a type of index implemented in BuzzDB.

#### Spatial Predicates

Consider a mapping application that needs to display all restaurants on a screen. As the user pans and zooms, the application issues a continuous stream of **window queries**: "find all points of interest within the rectangle defined by coordinates (x₁, y₁) and (x₂, y₂)."

A B+ Tree is ill-suited for this task. If we create an index on the `x` coordinate, the database can efficiently find all restaurants within the `x` range of the window. However, it must then fetch all of these candidates and manually filter them by their `y` coordinate. If the map view is a tall, narrow slice of a city, this could mean scanning a large number of records that are ultimately discarded. We could create a second index on `y`, but the query optimizer would still have to choose one index to use, or perform a complex and often costly intersection of the results from both.

A better approach is to use a spatial index like an **R-Tree**. An R-Tree organizes data by grouping nearby spatial objects into **Minimum Bounding Rectangles (MBRs)**. Leaf nodes in the tree contain pointers to the actual data objects (e.g., restaurant locations), and internal nodes contain MBRs that enclose all the MBRs of their children. The root of the tree is a single MBR that encloses all objects in the dataset.

When a window query arrives, the R-Tree search algorithm recursively descends the tree from the root. At each node, it checks which of its children's MBRs intersect with the query window. It then prunes the search by only visiting the child nodes whose MBRs overlap. This allows the search to quickly discard large regions of the 2D space that do not contain any results. BuzzDB's `RTree::windowQuery` demonstrates this recursive pruning logic.

Another common spatial query is a **k-Nearest Neighbor (kNN)** search: "find the 5 closest hospitals to an accident at location `q`." BuzzDB's `RTree::kNearest` method implements an algorithm for this. It uses a priority queue to guide the search, always exploring the node whose MBR is closest to the query point `q` ([lines 120-128](#ch10-rtree-windowquery-rtree-knearest-110-147)).

The algorithm maintains a variable, `kth`, which stores the distance to the k-th closest point found so far. The priority queue is ordered by the minimum possible distance from the query point `q` to any point within a node's MBR. If the minimum distance to an entire MBR (`bound`) is already greater than `kth`, there is no chance that any point inside that MBR can be one of the `k` nearest neighbors. The `if (bound > kth) break;` check allows the algorithm to prune vast, unpromising branches of the tree, making the search far more efficient than a linear scan.

#### Text Predicates

Now let's turn to text search. Suppose we are building a search engine for a collection of academic papers. A user searches for `database systems`. We don't want to return every paper that happens to contain the word "database" and the word "systems" somewhere inside it. We want papers where these words appear close together, as in the phrase "relational database systems." This is a **proximity search**.

An index giving only document numbers would leave a question unanswered. A document containing both “database” and “systems” need not contain the phrase “database systems.” We must either examine the document or keep more information in the index.

The classic solution is the **Inverted Index**. An inverted index is a dictionary that maps each word (or *term*) to a list of documents it appears in. This list is called a **posting list**. To support proximity searches, the posting list must be augmented to store not just the document ID, but also the positions (e.g., word offsets) of the term within that document.

BuzzDB's `InvertedIndex::proximitySearch` implements this logic. Given two words and a distance `k`, it finds the documents that contain both words. Then, for each of those documents, it compares the position lists to see if there is any pair of positions—one for each word—whose distance is less than or equal to `k` ([lines 85-93](#ch10-invertedindex-proximitysearch-60-101)).

The nested loops iterate through the positions of the two words within a single document. The `std::abs(pos1 - pos2) <= k` check is the core of the proximity calculation. As soon as a single pair of positions satisfies the condition, the document ID is added to the result set, and the `break` statements ensure that the code exits the loops for that document, avoiding redundant work. This algorithm effectively performs a join on the positional information stored within the posting lists, turning a complex text-analysis query into a structured traversal of pre-computed index data.

#### Vector Distances

Our final challenge is similarity search. This problem arises in domains like image recognition, recommendation systems, and bioinformatics. Objects are represented as feature vectors in a high-dimensional space (often with hundreds or thousands of dimensions). The query is to find the `k` vectors in a dataset that are "closest" to a given query vector, where closeness is typically measured by Euclidean distance.

This problem is notoriously difficult due to the **curse of dimensionality**. As the number of dimensions grows, our geometric intuitions break down. The volume of the space increases so rapidly that all points tend to be far apart from each other. Tree-based structures like R-Trees, which rely on partitioning space with bounding boxes, become ineffective because a query region is likely to overlap with almost every bounding box, forcing a near-complete scan of the data.

To overcome this, modern systems often turn to **Approximate Nearest Neighbor (ANN)** algorithms. These algorithms trade a small amount of accuracy for a massive gain in speed. They aim to find points that are *probably* among the true nearest neighbors, which is often sufficient for applications like recommendation engines.

One of the most successful ANN algorithms is **HNSW (Hierarchical Navigable Small World)**. HNSW builds a multi-layered graph over the data points. The top layers contain sparse, long-range links that act like a highway system, allowing the search to quickly traverse the vector space. The lower, denser layers contain shorter links for fine-grained navigation, like local roads. A search starts at an entry point in the top layer, greedily moves toward the query vector, and then drops down to the next layer to refine its search.

The [`HNSW::searchLayer` (lines 131-145)](#ch10-hnsw-searchlayer-121-156) function in BuzzDB implements the core greedy search within a single layer of this hierarchy.

This code performs a best-first search on the graph. It maintains a priority queue of `candidates` to visit and a list of the `topCandidates` found so far. The `lowerBound` is the distance to the farthest point in the `topCandidates` set. The search explores neighbors of the current node, but it can prune the search path if the distance to the current node (`dist`) is already worse than the `lowerBound`. This greedy, bounded exploration is what makes HNSW fast. It doesn't guarantee finding the absolute best path, which is why it's an *approximate* method, but in practice, its accuracy is high.

---

### Check Your Understanding

1. **Spatial Indexing**: Why would using a B+ Tree on the `x` coordinate be a poor choice for a 2D window query where the query box is very tall and narrow (i.e., a small range of `x` but a large range of `y`)?
2. **Text Indexing**: In the `InvertedIndex::proximitySearch` implementation, the inner loops break as soon as a single match is found for a document. What is the performance implication of this optimization? How would you have to change the algorithm if the query was to *count* how many times the words appear near each other in each document?
3. **Similarity Search**: The `HNSW::searchLayer` function is part of an *approximate* nearest neighbor algorithm. Which part of the search logic makes it "greedy" and therefore not guaranteed to be exact? Why might an application like a music recommendation system prefer a fast, approximate result over a slow, exact one?

---

For each proposed index we shall ask two questions. By what argument is a part of the file excluded? Must a candidate that survives this test still be examined?

## R-Trees

Consider a rectangle defined by two intervals, one of latitude and one of longitude. We can look up each interval in a different ordered index and intersect the lists of record identifiers. Both lists may be long even when their intersection is empty.

For example, put half the points in the required latitude band but east of the rectangle, and the other half in the required longitude band but north of it. Every point is examined by one of the searches. None qualifies.

An R-tree represents a group of objects by a rectangle enclosing them. Failure of that rectangle to intersect the query window rules out every object in the group. Intersection of the two rectangles, on the other hand, need not establish even one match.

#### `Entry, Node` in `z-rtree.cpp:65-79` <a id="ch10-entry-node-65-79"></a>

Defines the core R-tree structures: an `Entry` containing a Minimum Bounding Rectangle (MBR) and a pointer to a child `Node`, which can be a leaf or internal node.

```cpp {66-68,74}
65	struct Entry {
66	    Rect mbr;
67	    Node* child;   // nullptr for leaf entries
68	    int   id;      // payload id if leaf; undefined for internal
69	    Entry(const Rect& r, Node* c, int id=-1) : mbr(r), child(c), id(id) {}
70	};
71	
72	struct Node {
73	    bool isLeaf;
74	    vector<Entry> entries;
75	    Node* parent = nullptr;
76	    int   nid;          // stable node id for logs
77	    static int NEXT_ID; // global counter
78	    explicit Node(bool leaf): isLeaf(leaf), nid(NEXT_ID++) {}
79	};
```

#### `RTree::chooseSubtree` in `z-rtree.cpp:175-203` <a id="ch10-rtree-choosesubtree-175-203"></a>

Shows the core insertion heuristic for an R-tree: traversing the tree by choosing the child MBR that requires the least area enlargement to include the new rectangle.

```cpp {192-196}
175	    Node* chooseSubtree(Node* cur, const Rect& r) const {
176	        while (!cur->isLeaf) {
177	            cout << "CHOOSE node#" << cur->nid << " new="; print_rect(r); cout << "\n";
178	            int best = -1;
179	            float bestEnl = numeric_limits<float>::infinity();
180	            float bestArea = numeric_limits<float>::infinity();
181	            int bestCount = numeric_limits<int>::max();
182	
183	            for (int i=0;i<(int)cur->entries.size();++i) {
184	                const Rect& mbr = cur->entries[i].mbr;
185	                float enl = mbr.enlargement(r);
186	                float area = mbr.area();
187	                int   cnt = (int)cur->entries[i].child->entries.size();
188	                cout << "  cand child#" << cur->entries[i].child->nid << " mbr=";
189	                print_rect(mbr);
190	                cout << "  +enl=" << enl << "  area=" << area << "  entries=" << cnt << "\n";
191	
192	                if (enl < bestEnl ||
193	                    (enl == bestEnl && area < bestArea) ||
194	                    (enl == bestEnl && area == bestArea && cnt < bestCount)) {
195	                    best = i; bestEnl = enl; bestArea = area; bestCount = cnt;
196	                }
197	            }
198	            cout << "  -> choose child#" << cur->entries[best].child->nid
199	                 << " (+enl=" << bestEnl << ", area=" << bestArea << ")\n";
200	            cur = cur->entries[best].child;
201	        }
202	        return cur;
203	    }
```

#### `RTree::pickSeedsQuadratic` in `z-rtree.cpp:240-252` <a id="ch10-rtree-pickseedsquadratic-240-252"></a>

The score of a pair is the area of its enclosing rectangle less the areas of the two entries. For points both subtractions are zero.

```cpp {246-248}
240	    pair<int,int> pickSeedsQuadratic(const vector<Entry>& E) const {
241	        float worstWaste = -1.0f;
242	        pair<int,int> seeds{0,1};
243	        int N = (int)E.size();
244	        for (int i=0;i<N;i++){
245	            for (int j=i+1;j<N;j++){
246	                float waste = Rect::combine(E[i].mbr, E[j].mbr).area()
247	                              - E[i].mbr.area() - E[j].mbr.area();
248	                if (waste > worstWaste) { worstWaste = waste; seeds = {i,j}; }
249	            }
250	        }
251	        return seeds;
252	    }
```

#### `RTree::quadraticSplit` in `z-rtree.cpp:254-336` <a id="ch10-rtree-quadraticsplit-254-336"></a>

Each group starts with one seed. Lines 285-298 check whether either group needs all the remaining entries to reach its minimum size.

```cpp {272-276,285,292,303-306,317}
254	    SplitPack quadraticSplit(Node* n) {
255	        vector<Entry> E = std::move(n->entries);
256	
    ...
268	        Node* g0 = new Node(n->isLeaf);
269	        Node* g1 = new Node(n->isLeaf);
270	        g0->parent = n->parent; g1->parent = n->parent;
271	
272	        auto [s0, s1] = pickSeedsQuadratic(E);
273	        vector<char> taken(E.size(), 0);
274	        g0->entries.push_back(E[s0]); taken[s0]=1;
275	        g1->entries.push_back(E[s1]); taken[s1]=1;
276	        Rect cov0 = E[s0].mbr, cov1 = E[s1].mbr;
    ...
300	            // choose entry with greatest preference
301	            float bestDiff = -1.0f; int bestIdx = -1; int bestGroup = -1;
302	            for (int i=0;i<(int)E.size();++i) if (!taken[i]) {
303	                float gain0 = cov0.enlargement(E[i].mbr);
304	                float gain1 = cov1.enlargement(E[i].mbr);
305	                float diff = fabs(gain0 - gain1);
306	                int g = (gain0 < gain1) ? 0 : (gain1 < gain0 ? 1 : -1);
307	                if (g == -1) {
308	                    float a0 = Rect::combine(cov0, E[i].mbr).area();
309	                    float a1 = Rect::combine(cov1, E[i].mbr).area();
310	                    if      (a0 < a1) g = 0;
311	                    else if (a1 < a0) g = 1;
312	                    else {
313	                        int c0 = (int)g0->entries.size(), c1=(int)g1->entries.size();
314	                        g = (c0 <= c1) ? 0 : 1;
315	                    }
316	                }
317	                if (diff > bestDiff) { bestDiff = diff; bestIdx = i; bestGroup = g; }
318	            }
319	
320	            taken[bestIdx] = 1; --remaining;
321	            if (bestGroup == 0) { g0->entries.push_back(E[bestIdx]); cov0.expand(E[bestIdx].mbr); }
322	            else                { g1->entries.push_back(E[bestIdx]); cov1.expand(E[bestIdx].mbr); }
323	
    ...
335	        return { n0, n1, computeNodeMBR(n0), computeNodeMBR(n1) };
336	    }
```

#### `RTree::windowQuery, RTree::kNearest` in `z-rtree.cpp:110-147` <a id="ch10-rtree-windowquery-rtree-knearest-110-147"></a>

Demonstrates two canonical spatial queries: a window query that finds all objects intersecting a rectangle, and a k-Nearest Neighbor (kNN) search that uses a priority queue to find the closest points.

```cpp {112,126-128,139}
110	    vector<int> windowQuery(const Rect& q) const {
111	        vector<int> out;
112	        windowQuery(root, q, out);
113	        return out;
114	    }
115	
116	    vector<int> kNearest(const Point& q, int k) const {
117	        if (k <= 0) return {};
118	        using QItem = pair<float, const Node*>;
119	        auto cmp = [](const QItem& a, const QItem& b){ return a.first > b.first; };
120	        priority_queue<QItem, vector<QItem>, decltype(cmp)> pq(cmp);
121	
122	        float kth = numeric_limits<float>::infinity();
123	        vector<pair<float,int>> best; best.reserve(k);
124	
125	        pq.emplace(0.0f, root);
126	        while(!pq.empty()) {
127	            auto [bound, node] = pq.top(); pq.pop();
128	            if (bound > kth) break;
129	
130	            if (node->isLeaf) {
131	                for (auto& e : node->entries) {
132	                    Point p{e.mbr.minX, e.mbr.minY};
133	                    float d = std::sqrt((p.x-q.x)*(p.x-q.x) + (p.y-q.y)*(p.y-q.y));
134	                    insertBest(best, k, d, e.id, kth);
135	                }
136	            } else {
137	                for (auto& e : node->entries) {
138	                    float b = e.mbr.minDist(q);
139	                    if (b <= kth) pq.emplace(b, e.child);
140	                }
141	            }
142	        }
143	        sort(best.begin(), best.end());
144	        vector<int> ids; ids.reserve(best.size());
145	        for (auto& x : best) ids.push_back(x.second);
146	        return ids;
147	    }
```

#### `Point` in `z-ndrtree.cpp:12-28` <a id="ch10-point-12-28"></a>

Defines a `Point` in N-dimensional space using a `std::vector<float>`, generalizing the 2D R-tree concept to high-dimensional vector data.

```cpp {13-14}
12	struct Point {
13	    std::vector<float> coordinates;
14	    std::string label;
15	
16	    Point() {}
17	    Point(const std::vector<float>& coords) : coordinates(coords) {}
18	
19	    Point(const std::vector<float>& coords, const std::string& lbl) : coordinates(coords), label(lbl) {}
20	
21	    bool operator<(const Point& other) const {
22	        return coordinates < other.coordinates;
23	    }
24	
25	    bool operator==(const Point& other) const {
26	        return coordinates == other.coordinates;
27	    }
28	};
```

The core problem is that one-dimensional indexes cannot comprehend two-dimensional proximity. A B+ Tree on latitude has no idea which points are close together by longitude, and vice-versa. To efficiently query spatial data, we need an index that groups objects by their proximity in two (or more) dimensions simultaneously. This is the fundamental pressure that led to the development of spatial indexes like the R-Tree.

### Bounding Rectangles

The R-Tree's core insight is to group nearby objects into a hierarchy of bounding boxes. Instead of ordering data along a single line, it organizes it by spatial containment. The fundamental building block is the **Minimum Bounding Rectangle (MBR)**, which is the smallest rectangle, aligned with the coordinate axes, that completely encloses a set of objects.

An R-Tree is a height-balanced tree, much like a B+ Tree, but its structure is based on these MBRs:

* **Leaf Nodes:** Contain entries that point to the actual data objects. For point data, the MBR of a leaf entry is the point itself. For geometric shapes like polygons, the MBR is the bounding box of that shape.
* **Internal Nodes:** Contain entries that consist of an MBR and a pointer to a child node. The MBR in an internal node entry completely encloses all the MBRs in the child node it points to.

The entries of an internal node need not partition the space. Two of their rectangles may overlap. A search at a point in the overlap must consider both children.

Suppose we index twelve landmarks in a park. Use `RTree(4)`, so that each node other than the root must have at least two entries and may have at most four. Insert the points in the order `c e i f g j l k a b d h`. Name the leaves as in the figure. A1 contains L1 and L2. B1 contains the other three leaves.

```special window 0
L1: a(1,5) b(2,1) c(5,2)
L2: d(9,6) e(8,3)
L3: f(12,5) g(14,1) h(13,7)
L4: i(16,3) j(19,1)
L5: k(17,7) l(20,5)
R1: A1 (L1, L2), B1 (L3, L4, L5)
```

The rectangle of L1 extends from 1 to 5 in both coordinates. No landmark need occupy any particular corner. Its lower left corner, (1, 1), takes its first coordinate from a and its second from b.

At the next level we do the same calculation on rectangles. A1 extends from 1 to 9 horizontally and from 1 to 6 vertically. B1 starts at 12 on the horizontal axis. We shall use that fact in a moment.

In [`Entry` and `Node`](#ch10-entry-node-65-79) the field `mbr` gives the rectangle. At a leaf, `id` identifies the point. At an internal node, `child` identifies the subtree to search.

### Insertion and Splitting

Building an R-Tree involves inserting new objects one by one. Each insertion requires two key decisions: which leaf node should hold the new object, and what to do if that leaf node becomes full. The quality of these decisions determines the performance of the tree, as a well-structured tree with tight, non-overlapping MBRs will prune searches much more effectively.

#### Subtree Selection

To insert a new object, we start at the root and traverse down to a leaf. At each internal node, we must decide which of its children to descend into. The goal is to place the new object in a subtree where it "fits" best. The most common heuristic, and the one used by BuzzDB, is to **choose the child whose MBR requires the least area enlargement** to include the new object's MBR. If there's a tie, we break it by choosing the child with the MBR of the smallest area. This greedy strategy aims to keep MBRs as small and tight as possible.

BuzzDB's `chooseSubtree` method implements this logic. It iterates through the entries of the current node and calculates the cost of adding the new rectangle `r` to each child's MBR ([lines 183-200](#ch10-rtree-choosesubtree-175-203)).

The code finds the `enlargement` needed for each child's `mbr`. It keeps track of the `best` candidate seen so far, prioritizing minimum enlargement (`bestEnl`), then minimum area (`bestArea`), and finally, as a last resort, the child with fewer entries. This process repeats until a leaf node is reached. The new entry is then added to this leaf.

#### Node Splits

The fifth entry in a node of our park index presents a small problem. We have room for four. We could put the fifth in a new node and leave the other four alone, but the new node would have fewer than the required two entries. The division must be two and three.

BuzzDB uses a **quadratic split**. The name comes from the number of pairs examined in choosing the first member, or *seed*, of each group. For two entries A and B, [`pickSeedsQuadratic`](#ch10-rtree-pickseedsquadratic-240-252) computes

`area(enclosing rectangle of A and B) - area(A) - area(B)`.

The procedure favors the pair with the greatest waste. For points this amounts to choosing the largest enclosing rectangle. For two child rectangles the subtractions matter. For example, the rectangle enclosing L1 and L2 has area `8 * 5 = 40`. The entries themselves have areas 16 and 3. Their score is 21, not 40.

Having started the groups, which entry shall we assign next? Suppose one entry would increase the two areas by 2 and 12 respectively, and another by 1 and 2. We lose little by postponing the second decision. [`quadraticSplit`](#ch10-rtree-quadraticsplit-254-336) takes the first entry because the difference is 10 instead of 1, and puts it in the group whose area increases by 2.

There is a limit to this discretion. If one group still has only its seed and one entry remains, that entry goes to the smaller group whatever the areas say. The program's ten-point example uses `RTree(6)`. There the seventh entry causes a split, and each group must receive at least three entries.

### Spatial Queries

Once an R-Tree is built, it can efficiently answer spatial queries. The hierarchical structure of MBRs allows the query processor to quickly prune large portions of the search space that could not possibly contain results.

#### Window Queries

The most fundamental R-Tree operation is the window query, which finds all objects that intersect a given query rectangle. The search algorithm is a straightforward recursive descent:

1. Start at the root node.
2. For each `Entry` in the current node, test if its `mbr` intersects the query rectangle.
3. If an entry's MBR does **not** intersect the query rectangle, that entry and its entire subtree can be ignored. This is the pruning step that gives the R-Tree its power.
4. If an entry's MBR **does** intersect the query rectangle:
    * If the current node is an internal node, recursively call the search function on the child node pointed to by the entry.
    * If the current node is a leaf node, test the object itself (represented by its MBR in the entry) against the query rectangle. If it intersects, add the object's ID to the result set.

Let Q contain the points with `4 <= x <= 9` and `1 <= y <= 4`, including the boundary. No point under B1 can qualify. Its smallest possible x coordinate is 12.

```special window 4
L1: a(1,5) b(2,1) c(5,2)
L2: d(9,6) e(8,3)
L3: f(12,5) g(14,1) h(13,7)
L4: i(16,3) j(19,1)
L5: k(17,7) l(20,5)
R1: A1 (L1, L2), B1 (L3, L4, L5)
Window: 4, 1, 9, 4
Branch: A1
Leaves: L1, L2
Matches: c, e
```

Both L1 and L2 intersect Q. That obliges us to examine five points. The tests retain c at (5, 2) and e at (8, 3). We have disposed of the other seven points by comparing Q with a single rectangle.

The same test serves at every level of [`windowQuery`](#ch10-rtree-windowquery-rtree-knearest-110-147). At a leaf the rectangle has shrunk to a point.

#### Nearest Neighbors

Another common spatial query is the *k-Nearest Neighbor (kNN)* search, which finds the `k` objects closest to a given query point. For example, "find the 3 closest hospitals to my location."

This is more complex than a window query because the search area is not fixed; it is defined by the distance to the k-th closest neighbor we've found so far. A simple traversal could miss the true nearest neighbor if it happens to be in a subtree whose MBR is slightly farther away than another MBR.

The canonical algorithm for kNN on an R-Tree uses a priority queue to guide the search. The priority queue stores nodes to visit, ordered by the minimum possible distance (`minDist`) from the query point to the node's MBR.

The search proceeds as follows:
1. Initialize a priority queue and add the root node with a distance of 0.
2. Initialize a list to store the `k` best results found so far.
3. While the priority queue is not empty, pop the entry with the smallest distance. Let this be `(dist, node)`.
4. If `dist` is greater than the distance to the k-th best result found so far, we can stop. Any remaining nodes in the queue are guaranteed to be even farther away.
5. If `node` is an internal node, calculate the `minDist` from the query point to the MBR of each of its children. Add each child to the priority queue with its corresponding `minDist`.
6. If `node` is a leaf node, calculate the actual distance from the query point to each object within it. Update the list of `k` best results if any of these objects are closer.

BuzzDB's `kNearest` method demonstrates this pattern. It uses a `std::priority_queue` to manage the search frontier and maintains a [`best` (lines 120-139)](#ch10-rtree-windowquery-rtree-knearest-110-147) vector of results.

The key is the pruning condition. The variable `kth` stores the distance to the current k-th nearest neighbor. When we pop a node from the queue whose minimum possible distance (`bound`) is already greater than `kth`, we know that nothing in that node's subtree can possibly be among the top `k` results, so we can terminate the search early. Similarly, when considering children of an internal node, we only add a child to the queue if its MBR's minimum distance (`b`) is less than or equal to `kth`. This "best-first" search strategy efficiently hones in on the closest neighbors.

> #### True or false?
>
> A search window can intersect a node's minimum bounding rectangle without meeting any object in the node.
>
> **True.** Put two small objects in opposite corners of a rectangle and the window in the middle. The rectangle covers the intervening space too.

### The Effect of Dimension

The R-Tree concept is not limited to two dimensions. The MBR can be generalized to a multi-dimensional hyper-rectangle, allowing R-Trees to index data in 3D, 4D, or even hundreds of dimensions. BuzzDB's experimental `z-ndrtree.cpp` shows this generalization, defining a `Point` using a [`std::vector<float>` (lines 12-13)](#ch10-point-12-28) to hold an arbitrary number of coordinates.

If the query intersects most of the bounding rectangles at each level, the tree saves few examinations. This difficulty is common in high dimensions and is one aspect of the **curse of dimensionality**.

Consider a unit cube in `d` dimensions. Discard the outer tenth of each coordinate range at both ends. The fraction of volume remaining is `0.8^d`, less than 0.012 at twenty dimensions. Thus points chosen uniformly tend to be near a boundary in at least one coordinate. A bounding rectangle for a group of scattered points may extend across most of the range of many coordinates. What matters for search is how often such rectangles overlap the query.

When MBRs overlap heavily, the R-Tree's pruning power vanishes. A query window is likely to intersect most of the MBRs at each level of the tree, forcing the search algorithm to visit nearly every node. The search degenerates from an efficient logarithmic-time operation into a slow linear scan of the entire dataset. For this reason, R-Trees are typically most effective for data with a small number of dimensions, usually not more than a handful. For the high-dimensional vector data common in modern machine learning applications, such as word embeddings or image feature vectors, different indexing structures are required, which we will explore in a later chapter.

> #### Check Your Understanding
>
> You are designing a system to store and query satellite images of Earth. Each image is associated with a geographic footprint—the rectangular area on the globe that it covers. Your system needs to support queries like, "Find all images that overlap with this specific region of interest."
>
> Would an R-Tree be a good choice for indexing these images by their geographic footprint? Why or why not?

## Inverted Files and Tries

Suppose a timetable contains the words *Central* and *Station*. We can ask for the documents containing both, those containing the phrase *Central Station*, or the station names beginning with *Cent*. The three requests have different information requirements.

A list of document numbers for each word suffices for the first. For the second we need positions, or we must reread the documents. For the third we want to enumerate continuations of a prefix. This is a reason to study both inverted files and tries.

#### `InvertedIndex::index` in `z-inverted-index.cpp:31-33` <a id="ch10-invertedindex-index-31-33"></a>

The core data structure of the inverted index: a map from a term (string) to its posting list. The posting list is itself a map from a document ID to a vector of positions where the term appears.

```cpp {32}
31	    // Map from word to a map of document ID to positions in the document
32	    std::unordered_map<std::string, std::unordered_map<int, std::vector<int>>> index;
33	    std::vector<std::string> documents;
```

#### `InvertedIndex::proximitySearch` in `z-inverted-index.cpp:60-101` <a id="ch10-invertedindex-proximitysearch-60-101"></a>

Implements a proximity search by retrieving the posting lists for two words and checking for documents where their positions are within a given distance `k` of each other.

```cpp {65-69,85-88}
60	    std::unordered_set<int> proximitySearch(const std::string &word1, const std::string &word2, int k) {
61	        std::unordered_set<int> result;
62	        std::string lowerWord1 = toLower(word1);
63	        std::string lowerWord2 = toLower(word2);
64	
65	        if (index.find(lowerWord1) != index.end() && index.find(lowerWord2) != index.end()) {
66	            for (const auto &entry1 : index[lowerWord1]) {
67	                int docID = entry1.first;
68	                
69	                if (index[lowerWord2].find(docID) != index[lowerWord2].end()) {
70	                    const auto &positions1 = entry1.second;
71	                    const auto &positions2 = index[lowerWord2].at(docID);
72	
73	                    // Print the positions for debugging
74	                    std::cout << "Doc ID: " << docID << "\n";
75	                    std::cout << "Positions of \"" << word1 << "\": ";
76	                    for (int pos : positions1) {
77	                        std::cout << pos << " ";
78	                    }
79	                    std::cout << "\nPositions of \"" << word2 << "\": ";
80	                    for (int pos : positions2) {
81	                        std::cout << pos << " ";
82	                    }
83	                    std::cout << std::endl;
84	
85	                    for (int pos1 : positions1) {
86	                        for (int pos2 : positions2) {
87	                            if (std::abs(pos1 - pos2) <= k) {
88	                                result.insert(docID);
89	                                break;  // No need to check further once a match is found
90	                            }
91	                        }
92	                        if (result.find(docID) != result.end()) {
93	                            break;  // Stop checking other positions if a match is already found
94	                        }
95	                    }
96	                }
97	            }
98	        }
99	
100	        return result;
101	    }
```

#### `PatriciaTrie::insertHelper` in `z-trie.cpp:18-56` <a id="ch10-patriciatrie-inserthelper-18-56"></a>

Shows the insertion logic for a Patricia trie (radix trie). It highlights the key operation: when a new word partially matches an existing edge, the edge is split to create a new internal node.

```cpp {34-41,55-56}
18	    void insertHelper(PatriciaNode* node, const std::string& word, size_t index, int value) {
19	
20	        std::cout << "[insertHelper] Word: '" << word << "', Index: " << index << "\n";
21	
22	        if (index == word.length()) {
23	            node->isEndOfWord = true;
24	            node->value = value;  // Store the value when the word ends
25	            return;
    ...
29	        for (auto& child : node->children) {
30	            const std::string& key = child.first;
31	            PatriciaNode* childNode = child.second;
32	
33	            size_t commonLength = 0;
34	            while (commonLength < key.length() && commonLength < remaining.length() &&
35	                   key[commonLength] == remaining[commonLength]) {
36	                commonLength++;
37	            }
38	
39	            if (commonLength > 0) {
40	                if (commonLength < key.length()) {
41	                    // Split the child's key
42	                    std::string newKey = key.substr(0, commonLength);
43	                    std::string oldKey = key.substr(commonLength);
44	
45	                    std::cout << "[insertHelper] Splitting Key: '" << key << "' into '" << newKey << "' and '" << oldKey << "'\n";
46	
47	                    PatriciaNode* newChildNode = new PatriciaNode();
48	                    newChildNode->children[oldKey] = childNode;
49	                    node->children[newKey] = newChildNode;
50	                    node->children.erase(key);
51	
52	                    childNode = newChildNode;                    
53	                }
54	
55	                insertHelper(childNode, word, index + commonLength, value);
56	                return;
```

#### `BinaryPatriciaTrie::insertHelper` in `z-trie-bitset.cpp:37-85` <a id="ch10-binarypatriciatrie-inserthelper-37-85"></a>

Adapts the Patricia trie concept to binary data (integers). Instead of character strings, edges represent compressed paths of bits, demonstrating the generality of the trie structure.

```cpp {47,57,70-73}
37	    // Insert helper to recursively insert a key
38	    PatriciaNode* insertHelper(PatriciaNode* node, int key, int value, int bitIndex) {
39	        if (node == nullptr) {
40	            node = new PatriciaNode(key, bitIndex);
41	            node->isEndOfWord = true;
42	            node->value = value;
43	            return node;
    ...
47	        int commonLength = commonPrefixLength(node->keyPart, key, bitIndex);
48	
49	        // If we have a full match (all bits match), proceed with the insertion
50	        if (commonLength == bitIndex) {
51	            node->isEndOfWord = true;
52	            node->value = value;
53	            return node;
54	        }
55	
56	        // If the current node fully matches the existing key (key divergence happens at a lower level)
57	        if (commonLength == node->skip) {
58	            bool bit = getBit(key, bitIndex - node->skip);
    ...
65	            // Partial match, need to split the current node
66	            PatriciaNode* newInternalNode = new PatriciaNode(key, commonLength);
67	
68	            // Set up the new internal node
69	            bool bit = getBit(node->keyPart, commonLength);
70	            if (bit == 0) {
71	                newInternalNode->left = node;
72	                newInternalNode->right = new PatriciaNode(key, bitIndex - commonLength);
73	                newInternalNode->right->isEndOfWord = true;
74	                newInternalNode->right->value = value;
75	            } else {
76	                newInternalNode->right = node;
77	                newInternalNode->left = new PatriciaNode(key, bitIndex - commonLength);
78	                newInternalNode->left->isEndOfWord = true;
79	                newInternalNode->left->value = value;
80	            }
81	            return newInternalNode;
82	        }
83	
84	        return node;
85	    }
```

### Posting Lists

For each term form a list of the documents in which it occurs. We have reversed the direction of the original association from document to terms. Hence the name **inverted index**.

An entry in this dictionary consists of a term and a **posting list**. The simplest posting records a document number.

Suppose the entry for `sql` contains `[doc_3, doc_8, doc_42]`. We can enumerate the three documents without inspecting the others.

If we also record that `sql` occurs at positions 5 and 21 in `doc_3`, we can test whether a particular word follows it by looking for positions 6 and 22 in the other word's list.

BuzzDB's implementation of an inverted index reveals this structure clearly. The core of the index is a C++ [`std::unordered_map` (line 32)](#ch10-invertedindex-index-31-33), a hash map that provides fast key-value lookups.

Consider this nested type definition:

1. `std::unordered_map<std::string, ...>`: This is the main dictionary. The key is a `std::string`, representing a term (e.g., "database").
2. `... std::unordered_map<int, ...>>`: The value associated with each term is another map. This map is the posting list. Its key is an `int`, representing the document ID.
3. `... std::vector<int>>`: The value associated with each document ID is a vector of integers. This vector stores the 0-indexed positions where the term appears in that document.

To make this concrete, consider the following three simple documents:

| Doc ID | Content                                       |
| :----- | :-------------------------------------------- |
| 1      | "Database systems are the best systems."      |
| 2      | "A query processor is part of a database."    |
| 3      | "Relational systems use a structured query."  |

After tokenizing (splitting into words), lowercasing, and removing common "stop words" like "are", "the", and "a", BuzzDB would build the following inverted index from these documents:

| Term        | Posting List (Map of DocID -> Positions)                               |
| :---------- | :--------------------------------------------------------------------- |
| "database"  | `{ 1: [0], 2: [6] }`                                                   |
| "systems"   | `{ 1: [1, 4], 3: [1] }`                                                |
| "best"      | `{ 1: [3] }`                                                           |
| "query"     | `{ 2: [1], 3: [5] }`                                                   |
| "processor" | `{ 2: [2] }`                                                           |
| "is"        | `{ 2: [3] }`                                                           |
| "part"      | `{ 2: [4] }`                                                           |
| "of"        | `{ 2: [5] }`                                                           |
| "relational"| `{ 3: [0] }`                                                           |
| "use"       | `{ 3: [2] }`                                                           |
| "structured"| `{ 3: [4] }`                                                           |

With this structure in place, finding all documents containing "systems" is a single hash map lookup. The result is the map `{ 1: [1, 4], 3: [1] }`, from which we can easily extract the document IDs: 1 and 3. The real power of this index, however, emerges when we start combining these lists to answer more complex questions.

### Intersection and Proximity

Once the inverted index is built, it can serve a variety of queries. The simplest is a single-term query, which we've seen is just a dictionary lookup. More interesting are multi-term queries. For a boolean query like "find documents containing 'database' AND 'systems'", the process is straightforward:

1. Retrieve the posting list for "database": `{ 1: [0], 2: [6] }`.
2. Retrieve the posting list for "systems": `{ 1: [1, 4], 3: [1] }`.
3. Find the intersection of the document IDs present in both lists. The document IDs for "database" are {1, 2}. The document IDs for "systems" are {1, 3}. The intersection is {1}.
4. The result is Document 1.

This intersection operation is fundamental to processing text queries. Efficient algorithms for intersecting sorted lists of document IDs (often using a merge-join-like approach) are an optimization in large-scale search systems.

The positional information in BuzzDB's index unlocks an even more powerful type of query: the proximity search. A user might want to find documents where 'structured' and 'query' appear within, say, two words of each other. This is a much stronger signal of relevance than just finding a document that contains both words somewhere. BuzzDB's `proximitySearch` method implements exactly this logic.

Trace a call to `proximitySearch("structured", "query", 2)` using the index from our example ([lines 60-100](#ch10-invertedindex-proximitysearch-60-101)).

The code first performs the intersection of document IDs. It iterates through all documents containing the first word (`for (const auto &entry1 ...)`). For each of these documents, it checks if the second word's posting list also contains that document ID (`if (index[lowerWord2].find(docID) ...)`).

Only if a document contains *both* words does it proceed to the expensive part: the nested loop over positions. This is a critical performance detail. The algorithm avoids comparing positions for documents that couldn't possibly satisfy the query. Inside the nested loops, the core logic `std::abs(pos1 - pos2) <= k` checks if the distance between the two words is within the specified proximity `k`. The two `break` statements are simple but effective optimizations: once a single pair of positions satisfies the proximity constraint for a given document, that document is added to the results, and the inner loops can terminate early for that document. There's no need to find *all* proximity matches if we only care about *whether* one exists.

### Prefix Search

Inverted indexes are excellent for finding documents based on whole words, but they are not well-suited for another common text operation: prefix matching. Applications like search bars, code editors, and command-line shells often provide "autocomplete" or "type-ahead" suggestions. As a user types `databa`, the system should suggest `database`. A B+ Tree can handle this, but it involves string comparisons at each level of the tree. A more natural and often more efficient structure for this task is the **trie** (from "re*trie*val", often pronounced "try").

A trie, also known as a prefix tree, is a tree structure where each path from the root to a node represents a prefix. In a simple character trie, each node might have an array of pointers, one for each character in the alphabet (e.g., 26 for English letters). To insert the word "team", you would start at the root, follow the 't' pointer to a child node, then the 'e' pointer from there, and so on. The final node, corresponding to the full word "team", would be marked with a special flag to indicate it's the end of a valid word.

The key advantage of a trie is that the time to search for a word (or check if a prefix exists) is proportional to the length of the word or prefix, not the number of words in the dictionary. To find all words starting with "data", you traverse the trie along the path `d-a-t-a`. All words in the subtree rooted at that final node are your results.

However, this simple trie structure has a drawback: it can be very space-inefficient. If you insert the word "database", you create a chain of eight nodes, many of which may have only a single child. If no other word in your dictionary starts with "databas", then seven of those nodes are just wasteful intermediate steps.

### Patricia Tries

A **Patricia trie** stores a string on an edge in place of a chain of single characters. We may suppress an intermediate node provided no word ends there and the path does not branch there.

**1. Insert `team`.** We need only the root, one edge and a terminal node. The numbers in the figure identify nodes in order of allocation.

```special trie 1
Words: team
0 -> 1: team (word)
```

**2. Insert `test`.** The first two letters agree. The third letters differ. [`insertHelper`](#ch10-patriciatrie-inserthelper-18-56) splits the edge after `te`, leaving `am` on the path to node 1. It adds an edge labeled `st` to node 3. Node 2 is not terminal, since we have not inserted `te`.

```special trie 2
Words: team, test
0 -> 2: te
2 -> 1: am (word)
2 -> 3: st (word)
```

**3. Insert `tea`.** This word requires no new letter on the path to `team`. It does require a new node. Split `am` after `a` and mark node 4 as terminal.

```special trie 3
Words: team, test, tea
0 -> 2: te
2 -> 4: a (word)
2 -> 3: st (word)
4 -> 1: m (word)
```

Node 4 has one child. Suppressing it would preserve the path to `team` and lose the information that `tea` is also a word.

### Bit Strings as Keys

The concept of a Patricia Trie is not limited to character strings. The "alphabet" used to build the tree can be anything, as long as the keys can be seen as a sequence of symbols from that alphabet. A powerful generalization is to treat keys as sequences of bits, where the alphabet is simply {0, 1}. This allows tries to index integers, IP addresses, or any other data that has a fixed-size binary representation.

BuzzDB's `BinaryPatriciaTrie` demonstrates this principle. It applies the exact same logic of compressing paths and splitting nodes, but it operates on the bits of an integer key. Instead of edges labeled with substrings, its nodes effectively represent a decision point: "at this bit position, does the key have a 0 or a 1?". The path compression is handled by storing a `skip` value in each node, indicating how many bits are shared along the path to it.

The [`insertHelper` (lines 66-81)](#ch10-binarypatriciatrie-inserthelper-37-85) for the binary version mirrors its string-based counterpart.

Here, `commonPrefixLength` calculates how many of the most significant bits are shared between the new key and the key represented by the current node. When a split is needed (`commonLength` is less than the number of bits skipped to reach the current node), a `newInternalNode` is created. The next bit in the *existing* key (`getBit(node->keyPart, commonLength)`) determines whether the old node goes to the left (0) or right (1) child of the new internal node. The new key's path is then attached to the other child.

This demonstrates the abstract power of the trie. Whether dealing with characters in a word or bits in an integer, the fundamental algorithm of finding the point of divergence and creating a new branch remains the same. This makes it a versatile tool for specialized indexing tasks beyond simple text search.

> #### Check Your Understanding
>
> 1.  **Index Size.** Consider the inverted index from the first subsection. If you add a fourth document, "Database query languages are powerful," which terms from the existing index will have their posting lists updated? Which new terms will be added to the index dictionary? Roughly how does the size of an inverted index grow in relation to the number of documents and the number of unique words?
>
> 2.  **Trie Insertion.** Starting with the final Patricia Trie from our example (containing "team", "test", and "tea"), draw the state of the trie after inserting the word "ten". Which existing edge is split? What are the labels of the new edges created?
>
> 3.  **Design Choice.** You are designing a product catalog database. The `products` table has a `description` column (long text) and a `product_code` column (e.g., 'SKU-123-ABC'). Users need to be able to search for products by keywords in the description and also be able to type the beginning of a product code to get suggestions. Would you use an inverted index, a Patricia Trie, or a B+ Tree for each of these columns? Justify your choices.

## Similarity Search in Vector Spaces

A search for the nearest station in a city and a search for the nearest vector in a collection of descriptions can both be stated as minimizations of distance. In the second case a further decision has already been made. Somebody has chosen how to represent a description as a vector, or **embedding**.

A search procedure can return the exact nearest vector and still give a poor answer to the reader. That would be a defect of the representation or the distance measure. Failing to return the nearest vector under the chosen measure is a different error. An experiment on the index should distinguish them.

#### `Node` in `z-hnsw.cpp:57-63` <a id="ch10-node-57-63"></a>

Defines the HNSW graph node, which contains a point and a multi-level list of neighbors. `neighbors[i]` stores the connections for this node at layer `i` of the hierarchy.

```cpp {59,62}
57	struct Node {
58	    Point point;
59	    std::vector<std::vector<Node*>> neighbors;
60	
61	    explicit Node(const Point& pt, int maxLevel) 
62	        : point(pt), neighbors(maxLevel + 1) {}
63	};
```

#### `HNSW::insertNode` in `z-hnsw.cpp:96-119` <a id="ch10-hnsw-insertnode-96-119"></a>

Shows the HNSW insertion process. A new node is inserted from the top layer down, performing a `searchLayer` at each level to find its nearest neighbors and establish connections.

```cpp {109,113-114}
96	    void insertNode(Node* newNode) {
97	        if (graph.nodes.empty()) {
98	            graph.nodes.push_back(newNode);
99	            graph.entrance = newNode;
100	            return;
101	        }
102	
103	        Node* enterPoint = graph.entrance;
104	        int level = maxLevel;
105	
106	        // Ensure layer access is within bounds
107	        int effectiveLevel = std::min(static_cast<int>(newNode->neighbors.size()) - 1, level);
108	        for (int lc = level; lc > effectiveLevel; --lc) {
109	            enterPoint = searchLayer(enterPoint, newNode->point, lc, 1).top().second;
110	        }
111	
112	        for (int lc = effectiveLevel; lc >= 0; --lc) {
113	            auto topCandidates = searchLayer(enterPoint, newNode->point, lc, efConstruction);
114	            selectNeighbors(newNode, topCandidates, lc);
115	        }
116	
117	        maxLevel = std::max(maxLevel, effectiveLevel);
118	        graph.nodes.push_back(newNode);
119	    }
```

#### `HNSW::searchLayer` in `z-hnsw.cpp:121-156` <a id="ch10-hnsw-searchlayer-121-156"></a>

Implements the greedy search algorithm within a single layer of the HNSW graph. It explores neighbors to find the `ef` points closest to the query, forming the candidate set for the next layer down.

```cpp {137,142-149}
121	    std::priority_queue<std::pair<float, Node*>> searchLayer(Node* enterPoint, const Point& point, int level, int ef) {
122	        std::priority_queue<std::pair<float, Node*>> topCandidates;
123	        std::priority_queue<std::pair<float, Node*>, std::vector<std::pair<float, Node*>>, std::greater<>> candidates;
124	        std::unordered_map<Node*, bool> visited;
125	
126	        float lowerBound = euclideanDistance(point, enterPoint->point);
127	        candidates.emplace(lowerBound, enterPoint);
128	        topCandidates.emplace(lowerBound, enterPoint);
129	        visited[enterPoint] = true;
130	
131	        while (!candidates.empty()) {
132	            auto currPair = candidates.top();
133	            float dist = currPair.first;
134	            Node* currNode = currPair.second;
135	            candidates.pop();
136	
137	            if (dist > lowerBound) break;
138	
139	            for (Node* neighbor : currNode->neighbors[level]) {
140	                if (!visited[neighbor]) {
141	                    visited[neighbor] = true;
142	                    float d = euclideanDistance(point, neighbor->point);
143	                    if (topCandidates.size() < static_cast<size_t>(ef) || d < lowerBound) {
144	                        candidates.emplace(d, neighbor);
145	                        topCandidates.emplace(d, neighbor);
146	                        if (topCandidates.size() > static_cast<size_t>(ef)) {
147	                            topCandidates.pop();
148	                            lowerBound = topCandidates.top().first;
149	                        }
150	                    }
151	                }
152	            }
153	        }
154	
155	        return topCandidates;
156	    }
```

See [`Point` (lines 12-28)](#ch10-point-12-28).

In [`Point` (lines 12-14)](#ch10-point-12-28), a point holds the coordinates we use to measure distance.

These vectors are not just random numbers. They are carefully constructed so that their geometric relationships in a high-dimensional space mirror the semantic relationships of the original objects. Two songs with a similar vibe will have their embedding vectors located close to each other in this space. Two visually similar chairs will likewise have their vectors clustered together. The problem of finding "similar items" is thus transformed into a geometric one: given a query vector, find its *nearest neighbors* in a large dataset of other vectors. This is known as a **k-Nearest Neighbor (k-NN)** search.

### The Cost of Exact Search

Our first instinct might be to apply the spatial indexing techniques we've seen before. An R-Tree, for example, is excellent at indexing two- or three-dimensional geographic data. It partitions space with minimum bounding rectangles (MBRs) and can quickly prune entire regions that do not overlap with a query window. Why not just extend this to the 128, 512, or even 1536 dimensions common in modern vector embeddings?

One way of seeing the difficulty is to keep the side of the containing cube fixed at 1. A cube of side one half occupies the fraction `(1/2)^d`. At twenty dimensions a million independent uniform points give fewer than one point on average in such a fixed subcube. Enlarging the region to find neighbors can defeat the purpose of the subdivision. The argument depends on the distribution: data concentrated near a low-dimensional surface can behave differently.

This sparsity has several bizarre and debilitating consequences for indexing:

1. **Distance Concentration:** In high dimensions, the distance between any two randomly chosen points becomes almost the same. The concept of a "close" neighbor and a "far" neighbor begins to lose its meaning. The ratio of the distance to the nearest neighbor and the farthest neighbor approaches 1, making it difficult to discriminate between points based on distance.

2. **Ineffective Partitioning:** For an index like an R-Tree to be effective, its MBRs must partition the space cleanly, allowing the search algorithm to discard large parts of the dataset. In high dimensions, any MBR that contains even a small cluster of points must be extended so far in every other dimension that it ends up overlapping with almost every other MBR. A query for a point near the edge of an MBR will force the search to visit not just one or two neighboring boxes, but a huge fraction of all the boxes in the tree.

The result is that the index ceases to be a shortcut. The search algorithm spends all its time navigating a complex tree structure only to conclude that it must visit nearly every data point anyway. The performance of the index search degrades until it is no better—and often worse, due to overhead—than a simple, brute-force sequential scan of every vector in the database. For datasets with millions or billions of vectors, this is computationally infeasible.

### Approximation and Recall

Suppose we know the ten nearest vectors by exhaustive search and a quicker procedure returns eight of them among its ten answers. Its recall at ten for this query is 0.8. This says nothing about how far away the two substitutes are. We can measure both the loss of recall and the saving in distance computations.

For applications like music recommendation or image search, this trade-off is not just acceptable; it's ideal. If a user is looking for a chair similar to one in a photo, they don't care if the system returns the 1st, 2nd, and 5th most similar chairs instead of the 1st, 2nd, and 3rd. The results are, for all practical purposes, just as good. The user gets a relevant, high-quality response in milliseconds instead of minutes.

The quality of an ANN search is often measured by **recall**. Recall@k is the proportion of the true top-k nearest neighbors that are returned by the approximate search.

`Recall@k = | (True top-k neighbors) ∩ (Returned k neighbors) | / k`

An ANN index might achieve a recall of 99% while being 100 to 1000 times faster than an exact, brute-force search. This is the trade-off that makes similarity search practical at scale. There are many algorithms for building ANN indexes—including quantization-based methods and tree-based methods—but one of the most successful and widely used is a graph-based approach called Hierarchical Navigable Small World (HNSW).

> #### True or false?
>
> A nearest-neighbor search that returns eight of the ten true nearest points in its first ten results has recall at ten of 0.8.
>
> **True.** The two sets have eight points in common. Divide eight by the ten points sought, irrespective of their order.

### The HNSW Graph

The HNSW algorithm organizes data points into a special kind of proximity graph. In this graph, the nodes are the vectors themselves, and an edge between two nodes means they are close to each other in the vector space. A naive search would involve starting at a random node and "walking" through the graph, always moving to the neighbor closest to the query vector until a local minimum is reached. This is better than a full scan, but it can easily get stuck in a region of the graph that is far from the true nearest neighbor.

The key innovation of HNSW is its **hierarchical** structure. Instead of one flat graph, HNSW builds a series of graphs in layers.

* **Layer 0:** This is the base layer and contains every single data point. The graph here is dense, with each node connected to a number of its closest neighbors.
* **Higher Layers (1, 2, 3, ...):** Each higher layer is a sparse subgraph of the one below it. A node from Layer `i` is promoted to Layer `i+1` with a certain probability. This means Layer 1 contains a random subset of the nodes from Layer 0, Layer 2 contains a subset of Layer 1, and so on. The highest layers are extremely sparse.

The edges in the higher, sparser layers act as "expressways" for navigating the vector space. A search can quickly traverse long distances across the graph at a high layer before descending to the lower, denser layers for fine-grained refinement.

This multi-layer structure is directly visible in the BuzzDB implementation of an HNSW node. The `Node` struct contains not just the vector data ([`Point` (lines 57-62)](#ch10-node-57-63)) but also a vector of vectors to store its neighbor lists at each level of the hierarchy.

Here, `neighbors[0]` holds the list of `Node*` pointers for the dense base layer, `neighbors[1]` holds the list for the sparser layer above it, and so on, up to the maximum level this particular node exists in.

Consider seven points in order on a line. Adjacent points are connected at level 0. At level 2 a single link takes a search from A to E. The search for G can then descend at E and visit F and G at level 0.

```scheme layers
Level 2: A E
Level 1: A C E
Level 0: A B C D E F G
Path: A E F G
```

The upper layers omit points. A move to a lower layer changes the set of neighbors available at the current point.

### Operations on the Graph

Both procedures start at an upper layer. They differ in what they do with the neighbors they find.

#### Nearest-neighbor search in HNSW

A k-NN search in HNSW proceeds as follows:

1. **Enter at the Top:** The search begins at a fixed entry point in the sparsest, topmost layer of the graph.
2. **Greedy Search Downwards:** At the current layer, the algorithm greedily traverses the graph. From the current node, it examines its neighbors and moves to the one that is closest to the query vector. This continues until it reaches a local minimum—a node where no neighbor is closer to the query.
3. **Drop and Refine:** The node found at the end of the search in layer `i` becomes the entry point for the search in layer `i-1`.
4. **Repeat:** This process of greedy search followed by dropping to the next layer is repeated until the search reaches the dense base layer (Layer 0).
5. **Final Search:** At Layer 0, a more exhaustive search is performed, exploring a larger set of candidate nodes to produce the final list of `k` nearest neighbors.

The core of this process within a single layer is implemented in BuzzDB's [`HNSW::searchLayer` (lines 121-155)](#ch10-hnsw-searchlayer-121-156) method. This function is the workhorse of both search and insertion.

Consider this function. It maintains two main data structures:
* `candidates`: A min-priority queue that acts as a "to-do list" of nodes to visit, ordered by their distance to the query point. We always explore the most promising (closest) node next.
* `topCandidates`: A max-priority queue that holds the `ef` best nodes found so far. `ef` is a crucial tuning parameter, the "effective search factor." It determines the size of the dynamic candidate list. A larger `ef` leads to a more accurate but slower search.

The `while` loop drives the search. It pulls the closest unvisited node from `candidates`. The distance to the farthest node in `topCandidates` is stored in `lowerBound`. If the closest node in our visit list (`candidates`) is already farther away than the farthest node in our result set (`topCandidates`), there's no hope of finding a better candidate by exploring from it, so we can stop the search early (`if (dist > lowerBound) break;`). For each neighbor of the current node, we calculate its distance. If it's better than the worst candidate in our result set, we add it to both queues and update `lowerBound`.

#### Insertion

Inserting a new node into an HNSW graph cleverly uses the search algorithm itself. To find the right place for a new node and connect it to its neighbors, the system must first find where that node *would* belong.

The `HNSW::insertNode` method in BuzzDB shows this process clearly.

1. **Assign a Level:** First, a new node is assigned a random maximum level `L`. It will be inserted into all layers from 0 to `L`.
2. **Find Entry Points:** The algorithm starts at the global entry point of the entire graph (at the very top layer) and performs a `searchLayer` to find the closest node. It descends layer by layer until it reaches level `L`, the new node's top level.
3. **Find and Connect Neighbors:** From level `L` down to 0, the algorithm performs a more thorough search at each layer using `searchLayer`. The goal is to find the `efConstruction` nearest neighbors to the new node *at that layer*. `efConstruction` is a build-time parameter analogous to the query-time `ef`.
4. **Establish Links:** After finding the best neighbors, the `selectNeighbors` function (not shown) is called to create the actual edges in the graph, connecting the new node to its neighbors and, in some cases, neighbors to the new node (see [`insertNode`, lines 96-114](#ch10-hnsw-insertnode-96-119)).

This "search-then-connect" strategy ensures that the graph maintains its high-quality structure. New nodes are intelligently woven into the existing hierarchy, creating new shortcuts and pathways that will benefit future queries. The quality of the index—and therefore its query performance and accuracy—is determined almost entirely by how well this insertion process builds a robust, navigable graph.

---

### Check Your Understanding

1. **The Trade-off:** HNSW has several tuning parameters, including `efConstruction` (used during index building) and `maxNeighbors` (the maximum number of connections a node can have per layer). What is the likely trade-off involved in increasing the values of these parameters? Consider the impact on index build time, index size, and query accuracy/speed.

2. **Design Question:** Suppose you are designing a vector database for two different use cases. The first is a real-time face recognition system for security, where accuracy is paramount and a false negative is costly. The second is a product recommendation engine for an e-commerce site, where speed is critical to the user experience and showing a "pretty good" recommendation is acceptable. How might you set the query-time `ef` parameter differently for these two systems? Why?

---

One can check the distance of every returned candidate without detecting a nearer vector that the search never visited. This limitation distinguishes a restricted graph search from a search which rules out a subtree by a proved distance bound.

## Learned Indexes

Put the integers 1 through `N` in a sorted array starting at position zero. The function `position(k) = k - 1` is a satisfactory index. No examples are needed to train it.

Now omit some integers. The position of a remaining key is smaller by the number of omitted integers below it. If we can estimate this correction, we have an estimate of the position. A **learned index** obtains such an estimate from the keys in the file.

The estimate is useful only in conjunction with a search procedure. In particular the file may contain no copy of the requested key. A regression procedure that returns a position for every argument has not settled the membership question.

#### `Model` in `z-learned-index-regression.cpp:7-38` <a id="ch10-model-7-38"></a>

A simple linear regression model used as a building block for a learned index. It learns a `slope` and `intercept` to predict a record's position from its key.

```cpp {27-28,31-33}
7	struct Model {
8	    double slope = 0.0;
9	    double intercept = 0.0;
10	
11	    void train(const std::vector<int>& keys, const std::vector<size_t>& positions) {
12	        double mean_x = 0, mean_y = 0;
13	        for (size_t i = 0; i < keys.size(); ++i) {
14	            mean_x += keys[i];
15	            mean_y += positions[i];
16	        }
17	        mean_x /= keys.size();
18	        mean_y /= keys.size();
19	
20	        double num = 0.0, denom = 0.0;
21	        for (size_t i = 0; i < keys.size(); ++i) {
22	            double x_diff = keys[i] - mean_x;
23	            num += x_diff * (positions[i] - mean_y);
24	            denom += x_diff * x_diff;
25	        }
26	
27	        slope = num / denom;
28	        intercept = mean_y - slope * mean_x;
29	    }
30	
31	    size_t predict(int key) const {
32	        return static_cast<size_t>(std::max(0.0, slope * key + intercept));
33	    }
34	
35	    void print() const {
36	        std::cout << "Model: y = " << slope << " * x + " << intercept << std::endl;
37	    }
38	};
```

#### `RMI` in `z-learned-index-regression.cpp:40-112` <a id="ch10-rmi-40-112"></a>

Implements a two-stage Recursive Model Index (RMI). A `root_model` predicts which `sub_model` to use, and the sub-model predicts the final position within a leaf page. The search then performs a local scan around the predicted position.

```cpp {89,92,97-100,103}
40	struct RMI {
41	    Model root_model;
42	    std::vector<Model> sub_models;
43	    std::vector<std::vector<std::pair<int, std::string>>> leaves;  // Data stored in leaf nodes
44	
    ...
86	    }
87	
88	    std::string search(int key) {
89	        int sub_model_idx = root_model.predict(key);
90	        std::cout << "Submodel: " << sub_model_idx << "\n";
91	        sub_model_idx = std::min(sub_model_idx, (int)sub_models.size() - 1);  // Bound check
92	        size_t pos = sub_models[sub_model_idx].predict(key);
93	        std::cout << "Position predicted by submodel: " << pos << "\n";
94	        pos = std::min(pos, leaves[sub_model_idx].size() - 1);  // Bound check within leaf
95	
96	        // Check a neighborhood around the predicted position
97	        int search_radius = 5; // Check some positions around the predicted position
98	        int start = std::max(0, int(pos) - search_radius);
99	        int end = std::min(int(leaves[sub_model_idx].size() - 1), 
100	                        int(pos) + search_radius);
101	
102	        std::cout << "Searching radius \n";
103	        for (int i = start; i < end; ++i) {
104	            int key_at_i = leaves[sub_model_idx][i].first;
105	            std::string value_at_i = leaves[sub_model_idx][i].second;
106	            std::cout << key_at_i << " " << value_at_i << "\n";
107	            if (key == key_at_i) {
108	                return value_at_i;
109	            }
110	        }
111	        return "Key not found";
112	    }
```

#### `SimpleNeuralNetwork` in `z-learned-index-neural.cpp:55-138` <a id="ch10-simpleneuralnetwork-55-138"></a>

A more complex model for a learned index: a simple feed-forward neural network with one hidden layer. This demonstrates that any function approximator can be plugged into the RMI framework.

```cpp {110-113,130-137}
55	class SimpleNeuralNetwork : public Model  {
56	private:
57	    std::vector<double> input_weights;
58	    std::vector<double> output_weights;
59	    int hidden_neurons;
60	    double input_bias;
61	    double output_bias;
62	    int max_input;
63	    double max_target;
64	
65	    double sigmoid(double x) const {
66	        return 1.0 / (1.0 + exp(-x));
    ...
107	                std::vector<double> hidden_outputs(hidden_neurons, 0.0);
108	                double output = output_bias;
109	                for (int h = 0; h < hidden_neurons; ++h) {
110	                    hidden_outputs[h] = sigmoid(normalized_input * input_weights[h] + input_bias);
111	                    output += hidden_outputs[h] * output_weights[h];
112	                }
113	                double prediction = sigmoid(output);
    ...
130	    double predict(int x) const {
131	        double normalized_input = normalize(x, max_input);
132	        double output = output_bias;
133	        for (int h = 0; h < hidden_neurons; ++h) {
134	            double hidden_output = sigmoid(normalized_input * input_weights[h] + input_bias);
135	            output += hidden_output * output_weights[h];
136	        }
137	        return (sigmoid(output) * max_target);
138	    }
```

Could we, therefore, replace a B-Tree's complex web of nodes and pointers with a compact, predictive mathematical model? Instead of traversing a tree, a lookup would become a single, fast computation: feed the key to the model and get back a predicted position. This is the central premise of a **learned index**: to trade the guaranteed performance of a traditional index structure for the potential of a much faster and smaller model that learns the specific distribution of the data it is built to serve.

### Recursive Model Indexes

A single, massive model attempting to learn the precise CDF of an entire multi-gigabyte table would be both difficult to train and likely too complex to be efficient. The model would need to capture every twist and turn in the data's distribution, from dense clusters to sparse regions. This approach misses a lesson from the B-Tree's success: hierarchy is a tool for managing complexity.

The **Recursive Model Index (RMI)** architecture applies this hierarchical principle to learned indexes. Instead of one large model, an RMI uses a tree of smaller, simpler models. In a typical two-stage RMI, like the one implemented in BuzzDB, a top-level "root" model does not predict the final position of a key. Instead, its job is to predict which *second-level model* is responsible for the key's range. This is directly analogous to a root node in a B-Tree, which doesn't point to data but rather to the next child node in the search path. Once the root model selects a sub-model, that sub-model, which has been trained on a much smaller and more localized slice of the data, makes the final prediction of the key's position within its data page or block.

Consider how BuzzDB implements this two-stage RMI in `z-learned-index-regression.cpp`. The [`RMI` (lines 40-43)](#ch10-rmi-40-112) struct orchestrates the system.

The structure is clear: one `root_model`, a collection of `sub_models`, and the actual data, partitioned into `leaves`. Each sub-model is responsible for one leaf.

The training process reveals the hierarchical logic. First, the entire dataset is sorted. Then, it is divided into a fixed number of chunks, one for each sub-model. Each sub-model is trained only on the `(key, position)` pairs within its assigned chunk. The root model is then trained on *all* the keys, but with a difference in its target values. Instead of learning the final position of a key, it learns to predict the *index* of the sub-model that owns the key. This is evident in the training loop for the root model:

```cpp
// from RMI::train
for (int i = 0; i < num_sub_models; ++i) {
    for (size_t j = 0; j < leaves[i].size(); ++j) {
        root_keys.push_back(leaves[i][j].first);
        root_positions.push_back(i);  // Map to sub-model index
    }
}
root_model.train(root_keys, root_positions);
```

Separate the choice of a leaf from the search within it. Suppose the root has selected leaf 4. Give it 159 consecutive keys, 4128 through 4286. The model `p(k) = k - 4128` predicts the position exactly. We use the search radius of five in [`RMI::search`](#ch10-rmi-40-112).

```special learned 6
Key: 4281 | Leaf: 4 | Prediction: 153 | Radius: 5
Positions: 148 149 150 151 152 153 154 155 156 157 158
Keys: 4276 4277 4278 4279 4280 4281 4282 4283 4284 4285 4286
BuzzDB checks: 148 149 150 151 152 153
Inclusive checks: 148 149 150 151 152 153
```

The prediction for 4281 is 153. The search starts at 148 and succeeds on its sixth comparison. Now ask for 4286.

```special endpoint 6
Key: 4286 | Leaf: 4 | Prediction: 158 | Radius: 5
Positions: 153 154 155 156 157 158
Keys: 4281 4282 4283 4284 4285 4286
BuzzDB checks: 153 154 155 156 157
Inclusive checks: 153 154 155 156 157 158
```

The prediction is again correct. The last position is 158, so `end` is 158. The loop condition `i < end` excludes precisely the entry we want. The inclusive search makes one more comparison and succeeds.

For a nonempty leaf, `i <= end` repairs this particular error. A prediction wrong by six positions can still put the key outside the search interval. A failed search establishes absence only if the interval is known to contain every possible position of the key, or if a further search checks the remaining possibilities.

### Linear Models

Suppose the key at position `i` is `10 * i - 400`. Solving for `i` gives `position = 0.1 * key + 40`. In this case two numbers suffice to specify the position of every key in the array.

The [`Model` in `z-learned-index-regression.cpp` (lines 7-9)](#ch10-model-7-38) stores these numbers as `slope` and `intercept`. In general the points do not lie on a line. The procedure `train` chooses the line that minimizes the sum of the squared errors in position.

Let `x` denote the key and `y` its position. For at least two distinct keys, the slope is the covariance of `x` and `y` divided by the variance of `x`. The [intercept (lines 20-28)](#ch10-model-7-38) is `mean_y - slope * mean_x`. The procedure [`predict` (line 32)](#ch10-model-7-38) evaluates the line, replaces a negative result by zero, and discards the fractional part.

Consider four entries in one leaf:

| Key | Position |
| ---: | -------: |
| 100 | 50       |
| 110 | 51       |
| 120 | 52       |
| 130 | 53       |

These entries give the line just derived. For key 120 the estimate is 52. We must still compare the key at position 52 with 120. For example, 121 also gives position 52 after truncation.

Now leave the positions alone and change the keys to 100, 102, 115, and 130. The fitted line gives approximately 50.63 for key 102. Thus `predict` returns 50. The entry at 50 has key 100; the next entry has key 102. In the first example the comparison distinguished a present key from an absent one. In the second it showed that the estimate was one position too low.

### Neural Models

The primary weakness of a linear model is its defining characteristic: it can only represent straight lines. If the data distribution is non-linear—for instance, if keys cluster in certain areas—a linear model will produce large errors, widening the required local search and degrading performance.

The modularity of the RMI architecture provides a solution. We can replace the simple `Model` struct with any other function approximator that provides `train` and `predict` methods. To handle more complex distributions, we can employ a more powerful model, such as a neural network.

BuzzDB demonstrates this flexibility with the `SimpleNeuralNetwork` class in `z-learned-index-neural.cpp`. This class implements a small feed-forward neural network with a single hidden layer. Unlike linear regression, which is defined by just a slope and an intercept, this network has a set of `input_weights`, `output_weights`, and `biases` that are tuned during training.

The key to a neural network's ability to learn non-linear patterns is its use of non-linear activation functions. BuzzDB's network uses the [`sigmoid` (lines 65-66)](#ch10-simpleneuralnetwork-55-138) function.

By combining multiple weighted inputs and passing them through this function, the network can construct complex curves that can fit the data's CDF much more closely than a simple straight line.

This increased expressive power comes at a cost. The training process for a neural network is far more intensive. Instead of a direct analytical calculation, it uses an iterative optimization process called backpropagation. The `train` method loops for thousands of `epochs`, making small adjustments to the network's weights in each iteration to gradually minimize the prediction error.

```cpp
// from SimpleNeuralNetwork::train
double learning_rate = 0.001;
int epochs = 100000;
for (int epoch = 0; epoch < epochs; ++epoch) {
    // ... forward and backward pass to adjust weights ...
}
```

Evaluation now requires a forward pass through the network. For a fixed architecture the number of operations is independent of the number of indexed records, but it exceeds the cost of multiplying by a slope and adding an intercept. Both models supply the RMI with a predicted position. Whether the additional arithmetic pays depends on the search it saves.

### Prediction Errors and Maintenance

Learned indexes are a concept, but they are not a universal replacement for B-Trees. Their advantages in speed and size come with a demanding set of trade-offs and limitations that confine their use to specific scenarios.

The most significant limitation is their static nature. The models in BuzzDB are trained on a complete, static snapshot of the data. If a new record is inserted or an old one is deleted, the mapping of keys to positions changes for all subsequent records. The model, which has learned the old distribution, is now incorrect. To accommodate the change, the entire model must be retrained from scratch. This O(N) retraining cost makes the simple learned index design unsuitable for write-heavy, transactional (OLTP) workloads where B-Trees, with their efficient O(log N) update operations, excel. Learned indexes are best suited for read-only or read-mostly analytical (OLAP) workloads, such as data warehouses, where the data is loaded in large batches and queried frequently.

A fixed number of simple predictions and a radius of five make the work in this prototype easy to bound. The catch is that it can give the wrong answer. To compare it fairly with a B+ Tree, we have to include the cost of making the lookup exact. We might search a certified interval, fall back to a conventional index, or, in the simplest design, scan the data on a miss.

This performance is also highly sensitive to the data itself. A model trained on one data distribution may perform poorly if the distribution of incoming data shifts over time—a phenomenon known as "model drift." An index on user sign-up dates might learn a certain pattern, but if a marketing campaign causes a sudden spike in sign-ups, the model's accuracy will drop until it is retrained on the new data.

The following table summarizes the comparison between these two indexing philosophies:

| Feature                 | B-Tree                               | Learned Index (RMI)                                  |
| ----------------------- | ------------------------------------ | ---------------------------------------------------- |
| **Lookup (Worst Case)** | O(log N) | Depends on the correction strategy; O(N) with a full-scan fallback |
| **Lookup (Avg Case)**   | O(log N)                             | O(1) + small local search (if prediction is accurate) |
| **Updates (Insert/Delete)** | Efficient, local O(log N)            | Very expensive, requires full O(N) retrain           |
| **Space Usage**         | Pointers and keys in nodes           | Model parameters (often significantly smaller)       |
| **Data Distribution**   | Agnostic, works well on any data     | Highly sensitive, performance depends on learnability |
| **Workload Fit**        | General purpose, especially OLTP     | Read-only or read-mostly, especially OLAP            |

In the learned index, `predict()` gets us to a neighborhood in the array. The local search still has to check the keys. A useful way to judge the model is to count how many entries we have to inspect after it makes its prediction.

A scan, a posting list and a tree search can all supply the next qualifying row. A routine which counts rows needs to know when it has received the last one. It has no particular use for the radius of a search or the height of a tree. This observation suggests an interface for the next chapter.

> #### Check Your Understanding
>
> 1.  **The Last Mile:** Why is the final "local search" step with a `search_radius` necessary in the BuzzDB RMI implementation? What would happen if it were removed and the system simply checked the single position returned by `predict()`?
> 2.  **Model Selection:** Consider a dataset of 1 million records where keys are uniformly distributed integers from 1 to 1,000,000. Would a simple linear regression model likely perform well? Why or why not? Now consider a dataset where keys are timestamps of e-commerce transactions, which are heavily clustered during daytime hours and holidays. Which model type might be a better fit?
> 3.  **Workload Mismatch:** Describe the primary obstacle to using the learned indexes as implemented in BuzzDB in a high-throughput online transaction processing (OLTP) system that handles thousands of inserts and deletes per second.

## Key Terms

### Search Conditions

**Minimum bounding rectangle (MBR).** The tightest axis-aligned box around a set of objects. An [R-tree](#ch10-rtree-choosesubtree-175-203) stores these boxes so one test can rule out a whole subtree.

**Posting list.** The document IDs for a term, often accompanied by positions. [Positional postings](#ch10-invertedindex-proximitysearch-60-101) can distinguish a phrase from two words that occur far apart.

**Trie.** A tree whose paths encode prefixes. A [Patricia trie](#ch10-patriciatrie-inserthelper-18-56) compresses paths with no branches, so an edge can stand for several characters.

### Candidate Verification

**Nearest neighbor.** An object minimizing a chosen distance to the query. A change of distance function can change the answer without moving any stored object.

**Approximate search.** A search that may miss a true neighbor to save work. The [graph search](#ch10-hnsw-searchlayer-121-156) explores a limited set of promising candidates.

**Learned index.** A [model](#ch10-model-7-38) that predicts where a key belongs. An exact lookup still needs a way to check the prediction and correct any error.

## Exercises

### Overlapping Rectangles

One child of an R-tree root covers x from 0 to 6 and y from 1 to 4. A second covers x from 4 to 9 and y from 3 to 8. Endpoints count as part of the rectangles.

1. Which children must a point query at `(5, 3)` visit? What about `(6, 7)`?
2. Give a set of two points per child with exactly these bounding boxes but no point at `(5, 3)`. What does this tell you about a positive box test?

### Station Names and Positions

In document A the word `north` occurs at positions 2 and 9 and `road` at 5 and 10. In B, `north` occurs at 4 and `road` at 3 and 6. Positions count consecutive words.

1. Which documents contain both terms? Which contain the exact phrase `north road`? Show the position comparisons.
2. Now the reader types only `nor`. What can a prefix tree contribute before [the inverted index](#ch10-invertedindex-index-31-33) takes over?

### Error Bounds Near the End of a File

Sorted keys `[3, 8, 12, 17, 23, 41, 52]` use zero-based positions. For stored keys the model's integer prediction is at most two positions off. It predicts position 6 for key 23.

1. Give the smallest guaranteed search window from this bound alone. Show how to verify the result.
2. The model also predicts 6 for 24. Can testing position 6 alone establish absence? Describe a test that can, and explain what the bound for stored keys guarantees.

### Cumulative Problem: A street directory

A directory lists a name and a point for every shop. Several shops may have the same name. A request gives a name prefix and a rectangle on the map.

1. Design two plans, one starting with a trie and one with an R-tree. State how the index entries refer to the records of Chapter 4 and where each plan tests the remaining condition.
2. Construct a small directory for which the plan with fewer candidate records reads more data pages. Give the page numbers and count cold reads, assuming enough frames to retain the pages.

## Recommended Papers

### Overlap in R-Trees

Antonin Guttman, [R-Trees: A Dynamic Index Structure for Spatial Searching](https://doi.org/10.1145/602259.602266). *SIGMOD*, 1984.

A point in the intersection of two child rectangles requires both branches to be searched. Two splits may have the same total area and differ in this respect. The location of the overlap matters as much as its size if the requests are concentrated in one part of the map.

### Predicting Key Positions

Tim Kraska et al., [The Case for Learned Index Structures](https://doi.org/10.1145/3183713.3196909). *SIGMOD*, 2018.

For sorted distinct keys, the position of a key is the number of keys smaller than it. A model estimates this number. The search procedure must account for the error of the estimate, even when the estimate usually happens to be exact.
