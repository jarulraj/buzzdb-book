# Chapter 10: Index Cost and Specialized Access Paths

Spatial, text, vector, and learned indexes exploit different properties of the data. The useful comparison is how much work remains after the index has narrowed the search.

## Beyond B+ Trees: When One Size Doesn't Fit All

A car two blocks east of the station is a good candidate for a pickup. A car a hundred miles north probably isn't. Sort the cars by longitude, though, and the distant car could be sitting right beside the station in our B+ tree.

Sorting by latitude just turns the problem sideways. A pickup request covers a patch of the map, and we'd like the index to rule out whole patches that are too far away.

Other searches have their own ideas of distance. In a document we might care how many words separate *database* and *systems*. In a music collection we might measure the distance between two vectors of acoustic features. Each definition suggests a different way to organize the search.

See [`RTree` (lines 110-130)](#ch10-rtree-windowquery-rtree-knearest-110-147), [`proximitySearch` (lines 60-101)](#ch10-invertedindex-proximitysearch-60-101), and [`searchLayer` (lines 121-144)](#ch10-hnsw-searchlayer-121-156).

Asking a B+ Tree to find the nearest cars on a map is like asking a librarian to find all the blue books in the library. The library is organized by the Dewey Decimal System—a single, ordered dimension—not by color. The librarian would have no choice but to walk down every aisle, pull out every book, and check its cover. This is a full scan, the very operation that indexes are designed to avoid. These new kinds of queries demand new kinds of access paths, ones that are purpose-built for the structure of the data they organize.

### The Power and Limits of Ordered Keys

Before we explore these specialized structures, let's solidify our understanding of the standard indexes we've already mastered. The B+ Tree and the Hash Index are the foundation of indexing in most relational database systems. Their performance characteristics are well-understood, and their trade-offs inform the design of more advanced structures.

A **Hash Index** is optimized for one thing: equality-based point queries. Given a key, it computes a hash function to find the bucket where the corresponding record pointer should be. On average, this is an O(1) operation, making it incredibly fast for lookups like `WHERE user_id = 12345`. However, this speed comes at a cost. The hash function scrambles the keys, destroying any natural ordering they might have. A Hash Index can't tell you that 12346 comes after 12345, so it cannot efficiently answer range queries like `WHERE user_id BETWEEN 10000 AND 20000`. It would have no choice but to scan all records.

A **B+ Tree**, in contrast, is built entirely around the principle of order. It maintains its keys in a sorted structure, allowing the system to efficiently traverse the leaf nodes to answer range queries. It can also handle point queries in O(log N) time, which is slightly slower than a Hash Index's average case but still highly efficient. This combination of good performance on both point and range queries makes the B+ Tree the default, workhorse index structure in many database systems.

The following table summarizes the typical performance trade-offs for the access paths we have covered so far, including a simple heap file (an unordered collection of records) for baseline comparison.

| Access Path | Point Lookup | Range Scan | Insert | Delete | Key Assumption |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Heap File** | O(N) | O(N) | O(1) | O(N) | None |
| **Hash Index** | O(1) avg. | O(N) | O(1) avg. | O(1) avg. | Keys are hashable |
| **B+ Tree** | O(log N) | O(log N + K) | O(log N) | O(log N) | Keys have a total order |

The "Key Assumption" column is the most important for our current discussion. Both standard indexes rely on a critical assumption about the data: that it can either be meaningfully hashed to a bucket or placed in a total order. When we need to index data that violates this assumption—like 2D coordinates, text proximity, or high-dimensional vectors—we must look beyond these foundational structures.

### New Challenges: Space, Text, and Similarity

Let's examine three concrete challenges that push the boundaries of conventional indexing and see how specialized data structures rise to meet them. Each of these problems corresponds to a type of index implemented in BuzzDB.

#### The Spatial Problem: Finding Your Way in Two Dimensions

Consider a mapping application that needs to display all restaurants on a screen. As the user pans and zooms, the application issues a continuous stream of **window queries**: "find all points of interest within the rectangle defined by coordinates (x₁, y₁) and (x₂, y₂)."

A B+ Tree is ill-suited for this task. If we create an index on the `x` coordinate, the database can efficiently find all restaurants within the `x` range of the window. However, it must then fetch all of these candidates and manually filter them by their `y` coordinate. If the map view is a tall, narrow slice of a city, this could mean scanning a huge number of records that are ultimately discarded. We could create a second index on `y`, but the query optimizer would still have to choose one index to use, or perform a complex and often costly intersection of the results from both.

A better approach is to use a spatial index like an **R-Tree**. An R-Tree organizes data by grouping nearby spatial objects into **Minimum Bounding Rectangles (MBRs)**. Leaf nodes in the tree contain pointers to the actual data objects (e.g., restaurant locations), and internal nodes contain MBRs that enclose all the MBRs of their children. The root of the tree is a single MBR that encloses all objects in the dataset.

When a window query arrives, the R-Tree search algorithm recursively descends the tree from the root. At each node, it checks which of its children's MBRs intersect with the query window. It then prunes the search by only visiting the child nodes whose MBRs overlap. This allows the search to quickly discard large regions of the 2D space that do not contain any results. BuzzDB's `RTree::windowQuery` demonstrates this recursive pruning logic.

Another common spatial query is a **k-Nearest Neighbor (kNN)** search: "find the 5 closest hospitals to an accident at location `q`." BuzzDB's `RTree::kNearest` method implements a sophisticated algorithm for this. It uses a priority queue to guide the search, always exploring the node whose MBR is closest to the query point `q` ([lines 120-128](#ch10-rtree-windowquery-rtree-knearest-110-147)).

The algorithm maintains a variable, `kth`, which stores the distance to the k-th closest point found so far. The priority queue is ordered by the minimum possible distance from the query point `q` to any point within a node's MBR. If the minimum distance to an entire MBR (`bound`) is already greater than `kth`, there is no chance that any point inside that MBR can be one of the `k` nearest neighbors. The `if (bound > kth) break;` check allows the algorithm to prune vast, unpromising branches of the tree, making the search far more efficient than a linear scan.

#### The Text Problem: Searching for Meaning, Not Just Strings

Now let's turn to text search. Suppose we are building a search engine for a collection of academic papers. A user searches for `database systems`. We don't want to return every paper that happens to contain the word "database" and the word "systems" somewhere inside it. We want papers where these words appear close together, as in the phrase "relational database systems." This is a **proximity search**.

A B+ Tree on words would be of little help. It could give us a list of documents containing "database" and another list for "systems." To find proximity, we would have to fetch the full text of every document on the intersection of those two lists and scan for the phrase—a very expensive operation.

The classic solution is the **Inverted Index**. An inverted index is a dictionary that maps each word (or *term*) to a list of documents it appears in. This list is called a **posting list**. To support proximity searches, the posting list must be augmented to store not just the document ID, but also the positions (e.g., word offsets) of the term within that document.

BuzzDB's `InvertedIndex::proximitySearch` implements this logic. Given two words and a distance `k`, it finds the documents that contain both words. Then, for each of those documents, it compares the position lists to see if there is any pair of positions—one for each word—whose distance is less than or equal to `k` ([lines 85-93](#ch10-invertedindex-proximitysearch-60-101)).

The nested loops iterate through the positions of the two words within a single document. The `std::abs(pos1 - pos2) <= k` check is the core of the proximity calculation. As soon as a single pair of positions satisfies the condition, the document ID is added to the result set, and the `break` statements ensure that the code exits the loops for that document, avoiding redundant work. This algorithm effectively performs a join on the positional information stored within the posting lists, turning a complex text-analysis query into a structured traversal of pre-computed index data.

#### The Similarity Problem: Finding "Look-alikes" in High Dimensions

Our final challenge is similarity search. This problem arises in domains like image recognition, recommendation systems, and bioinformatics. Objects are represented as feature vectors in a high-dimensional space (often with hundreds or thousands of dimensions). The query is to find the `k` vectors in a dataset that are "closest" to a given query vector, where closeness is typically measured by Euclidean distance.

This problem is notoriously difficult due to the **curse of dimensionality**. As the number of dimensions grows, our geometric intuitions break down. The volume of the space increases so rapidly that all points tend to be far apart from each other. Tree-based structures like R-Trees, which rely on partitioning space with bounding boxes, become ineffective because a query region is likely to overlap with almost every bounding box, forcing a near-complete scan of the data.

To overcome this, modern systems often turn to **Approximate Nearest Neighbor (ANN)** algorithms. These algorithms trade a small amount of accuracy for a massive gain in speed. They aim to find points that are *probably* among the true nearest neighbors, which is often sufficient for applications like recommendation engines.

One of the most successful ANN algorithms is **HNSW (Hierarchical Navigable Small World)**. HNSW builds a multi-layered graph over the data points. The top layers contain sparse, long-range links that act like a highway system, allowing the search to quickly traverse the vector space. The lower, denser layers contain shorter links for fine-grained navigation, like local roads. A search starts at an entry point in the top layer, greedily moves toward the query vector, and then drops down to the next layer to refine its search.

The [`HNSW::searchLayer` (lines 131-145)](#ch10-hnsw-searchlayer-121-156) function in BuzzDB implements the core greedy search within a single layer of this hierarchy.

This code performs a best-first search on the graph. It maintains a priority queue of `candidates` to visit and a list of the `topCandidates` found so far. The `lowerBound` is the distance to the farthest point in the `topCandidates` set. The search explores neighbors of the current node, but it can prune the search path if the distance to the current node (`dist`) is already worse than the `lowerBound`. This greedy, bounded exploration is what makes HNSW fast. It doesn't guarantee finding the absolute best path, which is why it's an *approximate* method, but in practice, its accuracy is remarkably high.

---

### Check Your Understanding

1.  **Spatial Indexing**: Why would using a B+ Tree on the `x` coordinate be a poor choice for a 2D window query where the query box is very tall and narrow (i.e., a small range of `x` but a very large range of `y`)?
2.  **Text Indexing**: In the `InvertedIndex::proximitySearch` implementation, the inner loops break as soon as a single match is found for a document. What is the performance implication of this optimization? How would you have to change the algorithm if the query was to *count* how many times the words appear near each other in each document?
3.  **Similarity Search**: The `HNSW::searchLayer` function is part of an *approximate* nearest neighbor algorithm. Which part of the search logic makes it "greedy" and therefore not guaranteed to be exact? Why might an application like a music recommendation system prefer a very fast, approximate result over a slow, exact one?

---

As we have seen, the rich variety of modern data applications has driven the development of a corresponding variety of specialized index structures. The simple, ordered world of the B+ Tree is not sufficient for navigating maps, parsing the meaning of text, or finding similarities in high-dimensional space. By understanding the fundamental limitations of our standard indexes, we can better appreciate the clever designs of structures like R-Trees, Inverted Indexes, and HNSW graphs. In the sections that follow, we will delve deeper into the cost models and implementation details of these powerful tools.

## Indexing Spatial Data: R-Trees

The B+ Tree is a master of one-dimensional order. It can efficiently answer questions about ranges of numbers, alphabetical sequences of strings, or chronological series of dates. But what happens when data lives in more than one dimension? Consider a mapping application with a database of millions of businesses, each with a latitude and longitude. A user zooms into a neighborhood and the application must fetch all businesses within the visible rectangular area. This is a classic *window query*.

How might we tackle this with a B+ Tree? The most obvious approach is to create two separate indexes: one on latitude and one on longitude. To find businesses in the rectangle defined by `(lat1, lon1)` and `(lat2, lon2)`, we could first use the latitude index to find all businesses with a latitude between `lat1` and `lat2`. Then, we could use the longitude index to find all businesses with a longitude between `lon1` and `lon2`. Finally, we would compute the intersection of these two sets to get our answer.

This approach works, but it can be painfully inefficient. If the query window covers a long, narrow slice of the map—say, a 500-mile stretch of Interstate 5 that is only a mile wide—the latitude index might return millions of records spanning the entire country from east to west. The longitude index would return a similarly huge number of records spanning from north to south. The database would then spend most of its time sifting through these two massive intermediate result sets to find the tiny handful of businesses that are actually in both. We are doing a huge amount of work only to discard most of it.

Source excerpts:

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

#### `RTree::quadraticSplit` in `z-rtree.cpp:254-336` <a id="ch10-rtree-quadraticsplit-254-336"></a>

Implements the quadratic split algorithm for an overflowing R-tree node. It picks two initial seeds that are far apart and then iteratively assigns remaining entries to the group that causes the least MBR enlargement.

```cpp {272-276,303-306,317}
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

### The R-Tree: A Hierarchy of Rectangles

The R-Tree's core insight is to group nearby objects into a hierarchy of bounding boxes. Instead of ordering data along a single line, it organizes it by spatial containment. The fundamental building block is the **Minimum Bounding Rectangle (MBR)**, which is the smallest rectangle, aligned with the coordinate axes, that completely encloses a set of objects.

An R-Tree is a height-balanced tree, much like a B+ Tree, but its structure is based on these MBRs:

*   **Leaf Nodes:** Contain entries that point to the actual data objects. For point data, the MBR of a leaf entry is simply the point itself. For geometric shapes like polygons, the MBR is the bounding box of that shape.
*   **Internal Nodes:** Contain entries that consist of an MBR and a pointer to a child node. The MBR in an internal node entry completely encloses all the MBRs in the child node it points to.

This structure creates a nested hierarchy. The MBR of the root node encloses the entire dataset. Its children are smaller MBRs that partition the space, and their children partition the space further, until the leaf nodes are reached, which contain the data objects themselves. Unlike a B+ Tree, where the ranges in an internal node are ordered and do not overlap, the MBRs in an R-Tree node can and often do overlap. This is a crucial distinction that influences how the tree is built and queried.

Let's visualize this. Imagine we are indexing the locations of several landmarks in a city park.

```
      +----------------------------------------------------+
      | Root MBR (R1)                                      |
      | +----------------------+  +----------------------+ |
      | | Internal MBR (A1)    |  | Internal MBR (B1)    | |
      | |                      |  |                      | |
      | | +-------+  +-------+ |  | +-------+  +-------+ | |
      | | | L1    |  | L2    | |  | | L3    |  | L4    | | |
      | | |  .a   |  |   .d  | |  | |  .f   |  |  .h   | | |
      | | | .b .c |  | .e    | |  | |    .g |  |       | | |
      | | +-------+  +-------+ |  | +-------+  +-------+ | |
      | +----------------------+  +----------------------+ |
      +----------------------------------------------------+
```

In this figure, points `a`, `b`, and `c` are grouped into a leaf-level MBR `L1`. Points `d` and `e` are in `L2`. These two leaf MBRs, `L1` and `L2`, are then grouped together under a larger internal MBR, `A1`. Similarly, points `f`, `g`, and `h` are grouped into leaves `L3` and `L4`, which are contained by internal MBR `B1`. Finally, at the top level, the root node's MBR, `R1`, contains both `A1` and `B1`.

In BuzzDB, this structure is captured by two simple structs in `z-rtree.cpp` (see [`Entry`, lines 65-75](#ch10-entry-node-65-79)).

An `Entry` holds the `mbr` and a union-like pair of pointers: a `child` `Node` pointer if it's in an internal node, or a data `id` if it's in a leaf. The `Node` itself is a container for a `vector` of these entries and a boolean flag, `isLeaf`, to distinguish its level in the tree. This elegant design directly models the conceptual hierarchy of nested rectangles.

### Insertion: Minimizing Enlargement and Splitting Nodes

Building an R-Tree involves inserting new objects one by one. Each insertion requires two key decisions: which leaf node should hold the new object, and what to do if that leaf node becomes full. The quality of these decisions determines the performance of the tree, as a well-structured tree with tight, non-overlapping MBRs will prune searches much more effectively.

#### Choosing a Subtree

To insert a new object, we start at the root and traverse down to a leaf. At each internal node, we must decide which of its children to descend into. The goal is to place the new object in a subtree where it "fits" best. The most common heuristic, and the one used by BuzzDB, is to **choose the child whose MBR requires the least area enlargement** to include the new object's MBR. If there's a tie, we break it by choosing the child with the MBR of the smallest area. This greedy strategy aims to keep MBRs as small and tight as possible.

BuzzDB's `chooseSubtree` method implements this logic. It iterates through the entries of the current node and calculates the cost of adding the new rectangle `r` to each child's MBR ([lines 183-200](#ch10-rtree-choosesubtree-175-203)).

The code finds the `enlargement` needed for each child's `mbr`. It keeps track of the `best` candidate seen so far, prioritizing minimum enlargement (`bestEnl`), then minimum area (`bestArea`), and finally, as a last resort, the child with fewer entries. This process repeats until a leaf node is reached. The new entry is then added to this leaf.

#### Splitting Overfull Nodes

After adding the new entry, the leaf node might have more than the maximum allowed number of entries (a parameter often denoted as `M`). When a node overflows, it must be split into two, just like in a B+ Tree. The original entries, plus the new one, must be distributed between the two new nodes. The parent of the split node must then be updated to reflect this change, which may cause the parent to split, and so on up the tree.

Splitting an R-Tree node is far more complex than splitting a B+ Tree node. With a B+ Tree, we can simply find the median key and divide the entries cleanly. In multiple dimensions, there is no single, obvious ordering. The goal of a split is to create two new groups of entries whose MBRs are as small as possible and have as little overlap as possible. A bad split can lead to large, overlapping MBRs that degrade query performance, as queries will be forced to explore both branches.

Many algorithms exist for splitting a node. BuzzDB implements a classic one called **Quadratic Split**. The name comes from its O(n²) complexity in the number of entries being split. The algorithm works as follows:

1.  **Pick Seeds:** First, find the two entries that are "worst" to have in the same group and make them the seeds of the two new nodes. A good way to do this is to find the pair of entries that would create the largest MBR if grouped together. Placing them in separate nodes from the start encourages a good partition.
2.  **Distribute Remaining Entries:** Iteratively assign the remaining entries to one of the two new groups. To decide where to place an entry, the algorithm can use various heuristics. BuzzDB's `quadraticSplit` picks the unassigned entry that has the strongest preference for one group over the other. It calculates the area enlargement required to add the entry to each group's MBR. The entry with the largest *difference* between these two enlargement costs is chosen next and assigned to the group that it enlarges the least. This heuristic prioritizes the most "obvious" assignments first.

Let's look at the core assignment loop in [`quadraticSplit` (lines 301-317)](#ch10-rtree-quadraticsplit-254-336).

The code calculates `gain0` and `gain1`, the enlargement costs for adding entry `i` to group 0 and group 1, respectively. It then finds the entry with the maximum `diff` between these costs and assigns it. This process repeats until all entries are distributed. The algorithm also includes logic to enforce a minimum fill factor (`m`), ensuring that neither of the new nodes is nearly empty, which maintains the tree's balance and storage efficiency.

### Spatial Queries: Window and Nearest-Neighbor

Once an R-Tree is built, it can efficiently answer spatial queries. The hierarchical structure of MBRs allows the query processor to quickly prune large portions of the search space that could not possibly contain results.

#### Window Queries

The most fundamental R-Tree operation is the window query, which finds all objects that intersect a given query rectangle. The search algorithm is a straightforward recursive descent:

1.  Start at the root node.
2.  For each `Entry` in the current node, test if its `mbr` intersects the query rectangle.
3.  If an entry's MBR does **not** intersect the query rectangle, that entry and its entire subtree can be ignored. This is the pruning step that gives the R-Tree its power.
4.  If an entry's MBR **does** intersect the query rectangle:
    *   If the current node is an internal node, recursively call the search function on the child node pointed to by the entry.
    *   If the current node is a leaf node, test the object itself (represented by its MBR in the entry) against the query rectangle. If it intersects, add the object's ID to the result set.

Let's trace a window query on our earlier park map example. Suppose we are searching for landmarks within the query window `Q`.

```
      +----------------------------------------------------+
      | Root MBR (R1)                                      |
      | +----------------------+  +----------------------+ |
      | | Internal MBR (A1)    |  | Internal MBR (B1)    | |
      | |      +-------+       |  |                      | |
      | |      |   Q   |       |  | +-------+  +-------+ | |
      | | +----|--+  +-|-----+ |  | | L3    |  | L4    | | |
      | | | L1 |  |  | L2    | |  | |  .f   |  |  .h   | | |
      | | | .b |c |  | .e    | |  | |    .g |  |       | | |
      | | +----|--+  +-------+ |  | +-------+  +-------+ | |
      | +------|---------------+  +----------------------+ |
      +--------|-------------------------------------------+
               +-------+
```

1.  **Root:** The query starts at the root `R1`. The query window `Q` intersects `R1`, so we examine its children.
2.  **Internal Node Level:** The root's children are `A1` and `B1`.
    *   `Q` intersects `A1`. We must descend into the node represented by `A1`.
    *   `Q` does **not** intersect `B1`. The entire subtree under `B1`, including leaves `L3` and `L4` and points `f`, `g`, and `h`, is pruned from the search. We never even look at it.
3.  **Leaf Level:** We are now at the node for `A1`. Its children are leaves `L1` and `L2`.
    *   `Q` intersects `L1`. We examine the points within `L1`. Point `c` is inside `Q`, so it is added to our results. Points `a` and `b` are outside.
    *   `Q` intersects `L2`. We examine the points within `L2`. Point `e` is inside `Q`, so it is added. Point `d` is outside.
4.  **Result:** The query returns points `{c, e}`. By pruning the entire `B1` branch, we avoided checking half of the data.

BuzzDB's `windowQuery` method is a clean, recursive implementation of this exact logic.

#### k-Nearest Neighbor Search

Another common spatial query is the *k-Nearest Neighbor (kNN)* search, which finds the `k` objects closest to a given query point. For example, "find the 3 closest hospitals to my location."

This is more complex than a window query because the search area is not fixed; it is defined by the distance to the k-th closest neighbor we've found so far. A simple traversal could miss the true nearest neighbor if it happens to be in a subtree whose MBR is slightly farther away than another MBR.

The canonical algorithm for kNN on an R-Tree uses a priority queue to guide the search. The priority queue stores nodes to visit, ordered by the minimum possible distance (`minDist`) from the query point to the node's MBR.

The search proceeds as follows:
1.  Initialize a priority queue and add the root node with a distance of 0.
2.  Initialize a list to store the `k` best results found so far.
3.  While the priority queue is not empty, pop the entry with the smallest distance. Let this be `(dist, node)`.
4.  If `dist` is greater than the distance to the k-th best result found so far, we can stop. Any remaining nodes in the queue are guaranteed to be even farther away.
5.  If `node` is an internal node, calculate the `minDist` from the query point to the MBR of each of its children. Add each child to the priority queue with its corresponding `minDist`.
6.  If `node` is a leaf node, calculate the actual distance from the query point to each object within it. Update the list of `k` best results if any of these objects are closer.

BuzzDB's `kNearest` method demonstrates this pattern. It uses a `std::priority_queue` to manage the search frontier and maintains a [`best` (lines 120-139)](#ch10-rtree-windowquery-rtree-knearest-110-147) vector of results.

The key is the pruning condition. The variable `kth` stores the distance to the current k-th nearest neighbor. When we pop a node from the queue whose minimum possible distance (`bound`) is already greater than `kth`, we know that nothing in that node's subtree can possibly be among the top `k` results, so we can terminate the search early. Similarly, when considering children of an internal node, we only add a child to the queue if its MBR's minimum distance (`b`) is less than or equal to `kth`. This "best-first" search strategy efficiently hones in on the closest neighbors.

### Beyond 2D: The Curse of Dimensionality

The R-Tree concept is not limited to two dimensions. The MBR can be generalized to a multi-dimensional hyper-rectangle, allowing R-Trees to index data in 3D, 4D, or even hundreds of dimensions. BuzzDB's experimental `z-ndrtree.cpp` shows this generalization, defining a `Point` using a [`std::vector<float>` (lines 12-13)](#ch10-point-12-28) to hold an arbitrary number of coordinates.

However, as the number of dimensions (`d`) grows, the performance of R-Trees and similar spatial indexes tends to degrade dramatically. This phenomenon is known as the **Curse of Dimensionality**.

In a high-dimensional space, the volume of a hyper-rectangle grows exponentially with `d`. This has a counter-intuitive consequence: nearly all of the volume is concentrated in the "corners." As a result, MBRs must stretch to cover their enclosed points, and they end up including vast amounts of empty space. These bloated MBRs are very likely to overlap with each other, even if the data points they contain are far apart.

When MBRs overlap heavily, the R-Tree's pruning power vanishes. A query window is likely to intersect most of the MBRs at each level of the tree, forcing the search algorithm to visit nearly every node. The search degenerates from an efficient logarithmic-time operation into a slow linear scan of the entire dataset. For this reason, R-Trees are typically most effective for data with a small number of dimensions, usually not more than a handful. For the high-dimensional vector data common in modern machine learning applications, such as word embeddings or image feature vectors, different indexing structures are required, which we will explore in a later chapter.

> #### Check Your Understanding
>
> You are designing a system to store and query satellite images of Earth. Each image is associated with a geographic footprint—the rectangular area on the globe that it covers. Your system needs to support queries like, "Find all images that overlap with this specific region of interest."
>
> Would an R-Tree be a good choice for indexing these images by their geographic footprint? Why or why not?

## Indexing Text: Inverted Indexes and Tries

The B+ Tree is a master of one-dimensional order. It can efficiently answer questions about ranges of numbers, alphabetical sequences of strings, or chronological series of dates. But what happens when data lives in more than one dimension, as with spatial coordinates, or when it lacks a clear, sortable structure altogether, as with free-form text? A B+ Tree can index a text column, but its utility is limited. It can quickly find all strings that *start with* a certain prefix using a query like `WHERE comment LIKE 'database%'`, because that aligns with its sorted nature. It is far less helpful for finding all comments that *contain* the word 'database' anywhere within them. A full table scan is often the only option.

This kind of "full-text search" is a cornerstone of modern applications, from web search engines to document management systems. Users expect to find documents not just by a single keyword, but by combinations of words, or by words that appear close to one another. To support these queries efficiently, databases employ specialized index structures designed for the unique challenges of unstructured text. Instead of imposing a single order on entire documents, these indexes deconstruct the text into its constituent parts—the words—and build a map from those words back to their locations. This process, known as inversion, is the key to unlocking fast and flexible text search.

In this section, we will explore two fundamental structures for text indexing. First, the inverted index, the workhorse of full-text search, which allows for rapid keyword lookups and proximity queries. Second, we will examine the trie, a tree-based structure optimized for prefix matching, which powers features like autocomplete. By looking at BuzzDB's implementations, we will see how these indexes turn the messy, unstructured world of text into a highly organized and queryable resource.

Source excerpts:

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

### The Inverted Index: A Concordance for Databases

Imagine you are looking for a specific concept in a large reference book. You wouldn't read it from cover to cover. Instead, you would turn to the index at the back. The book's index lists important terms in alphabetical order, and for each term, it provides the page numbers where that term appears. This is a physical example of an inverted index. It inverts the natural structure of the book (pages containing words) into a map from words back to pages.

A database's inverted index operates on the same principle. It treats each document (or row, or text field) as a "page" and each word as a "term." The index is a dictionary structure that maps each term to a list of all documents that contain it. This list is called a **posting list**.

A simple posting list might just contain document IDs. For the query "find all documents containing 'SQL'", the system would look up 'sql' in its dictionary, retrieve the corresponding posting list `[doc_3, doc_8, doc_42]`, and return those documents. This is already a massive improvement over a table scan.

However, we can make the index more powerful by storing more information in the posting lists. A common enhancement is to also record the *position* of each term within the document—for example, 'sql' appears in `doc_3` as the 5th and 21st words. This positional information is crucial for handling more sophisticated queries, such as finding documents where 'database' and 'systems' appear near each other.

BuzzDB's implementation of an inverted index reveals this structure clearly. The core of the index is a C++ [`std::unordered_map` (line 32)](#ch10-invertedindex-index-31-33), a hash map that provides fast key-value lookups.

Let's break down this nested type definition:

1.  `std::unordered_map<std::string, ...>`: This is the main dictionary. The key is a `std::string`, representing a term (e.g., "database").
2.  `... std::unordered_map<int, ...>>`: The value associated with each term is another map. This map is the posting list. Its key is an `int`, representing the document ID.
3.  `... std::vector<int>>`: The value associated with each document ID is a vector of integers. This vector stores the 0-indexed positions where the term appears in that document.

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

### Querying with Posting Lists: Intersections and Proximity

Once the inverted index is built, it can serve a variety of queries. The simplest is a single-term query, which we've seen is just a dictionary lookup. More interesting are multi-term queries. For a boolean query like "find documents containing 'database' AND 'systems'", the process is straightforward:

1.  Retrieve the posting list for "database": `{ 1: [0], 2: [6] }`.
2.  Retrieve the posting list for "systems": `{ 1: [1, 4], 3: [1] }`.
3.  Find the intersection of the document IDs present in both lists. The document IDs for "database" are {1, 2}. The document IDs for "systems" are {1, 3}. The intersection is {1}.
4.  The result is Document 1.

This intersection operation is fundamental to processing text queries. Efficient algorithms for intersecting sorted lists of document IDs (often using a merge-join-like approach) are a key optimization in large-scale search systems.

The positional information in BuzzDB's index unlocks an even more powerful type of query: the proximity search. A user might want to find documents where 'structured' and 'query' appear within, say, two words of each other. This is a much stronger signal of relevance than just finding a document that contains both words somewhere. BuzzDB's `proximitySearch` method implements exactly this logic.

Let's trace a call to `proximitySearch("structured", "query", 2)` using the index from our example ([lines 60-100](#ch10-invertedindex-proximitysearch-60-101)).

The code first performs the intersection of document IDs. It iterates through all documents containing the first word (`for (const auto &entry1 ...)`). For each of these documents, it checks if the second word's posting list also contains that document ID (`if (index[lowerWord2].find(docID) ...)`).

Only if a document contains *both* words does it proceed to the expensive part: the nested loop over positions. This is a critical performance detail. The algorithm avoids comparing positions for documents that couldn't possibly satisfy the query. Inside the nested loops, the core logic `std::abs(pos1 - pos2) <= k` checks if the distance between the two words is within the specified proximity `k`. The two `break` statements are simple but effective optimizations: once a single pair of positions satisfies the proximity constraint for a given document, that document is added to the results, and the inner loops can terminate early for that document. There's no need to find *all* proximity matches if we only care about *whether* one exists.

### Tries for Prefix Search and Autocomplete

Inverted indexes are excellent for finding documents based on whole words, but they are not well-suited for another common text operation: prefix matching. Applications like search bars, code editors, and command-line shells often provide "autocomplete" or "type-ahead" suggestions. As a user types `databa`, the system should suggest `database`. A B+ Tree can handle this, but it involves string comparisons at each level of the tree. A more natural and often more efficient structure for this task is the **trie** (from "re*trie*val", often pronounced "try").

A trie, also known as a prefix tree, is a tree structure where each path from the root to a node represents a prefix. In a simple character trie, each node might have an array of pointers, one for each character in the alphabet (e.g., 26 for English letters). To insert the word "team", you would start at the root, follow the 't' pointer to a child node, then the 'e' pointer from there, and so on. The final node, corresponding to the full word "team", would be marked with a special flag to indicate it's the end of a valid word.

The key advantage of a trie is that the time to search for a word (or check if a prefix exists) is proportional to the length of the word or prefix, not the number of words in the dictionary. To find all words starting with "data", you simply traverse the trie along the path `d-a-t-a`. All words in the subtree rooted at that final node are your results.

However, this simple trie structure has a significant drawback: it can be very space-inefficient. If you insert the word "database", you create a chain of eight nodes, many of which may have only a single child. If no other word in your dictionary starts with "databas", then seven of those nodes are just wasteful intermediate steps.

### Compressing Tries: The Patricia Trie

To combat the space inefficiency of simple tries, a more compact variant called a **Patricia Trie** (or **Radix Trie**) is used. The core idea is to compress any chain of single-child nodes into a single edge. Instead of edges representing single characters, they represent sequences of characters.

When a new word is inserted, one of three things can happen:
1.  The new word's prefix matches an existing path, and the word extends beyond it. A new edge is simply added.
2.  The new word is a prefix of an existing word. The node where the new word ends is marked as an end-of-word node.
3.  The new word shares a prefix with an existing edge but then diverges. This is the most interesting case: the existing edge must be **split** into two. A new internal node is created at the point of divergence.

BuzzDB's `PatriciaTrie` implementation showcases this splitting logic in its `insertHelper` method. Let's trace the insertion of a few words to see how the trie evolves.

**1. Insert "team"**
The trie is initially empty. The word "team" is added as a single edge from the root.

```
(root)
  |
  +-- "team" --> (node1, isEnd=true)
```

**2. Insert "test"**
The `insertHelper` starts at the root. It compares the new word "test" with the existing edges.
- It finds the edge labeled "team".
- It calculates the length of the common prefix between "test" and "team", which is "te" (length 2).
- The code detects that a split is necessary because the common length (2) is less than the edge's key length (4).

The [`insertHelper` (lines 40-50)](#ch10-patriciatrie-inserthelper-18-56) logic executes the split.

After the split and the insertion of the remainder "st", the trie looks like this:

```
(root)
  |
  +-- "te" --> (node2, isEnd=false)
                |
                +-- "am" --> (node1, isEnd=true)  // Remainder of "team"
                |
                +-- "st" --> (node3, isEnd=true)  // Remainder of "test"
```
The single edge "team" has been replaced by a new internal node `node2` representing the prefix "te", with two branches leading to the unique suffixes "am" and "st".

**3. Insert "tea"**
- The helper traverses from the root down the "te" edge to `node2`.
- The remaining part of the word to insert is "a".
- At `node2`, it compares "a" with the outgoing edges "am" and "st".
- It finds a common prefix of length 1 ("a") with the "am" edge.
- Another split is required! The "am" edge is split into "a" and "m".

The final structure becomes:

```
(root)
  |
  +-- "te" --> (node2, isEnd=false)
                |
                +-- "a" --> (node4, isEnd=true)   // "tea" ends here
                |   |
                |   +-- "m" --> (node1, isEnd=true) // Remainder of "team"
                |
                +-- "st" --> (node3, isEnd=true)  // Remainder of "test"
```
Now, the node `node4` is marked as `isEnd=true` because "tea" is a valid word, and it also has a child edge "m" that completes the word "team". This compact structure efficiently stores the shared prefixes while only creating branches where the words diverge.

### From Strings to Bits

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

## Indexing High-Dimensional Vectors for Similarity Search

The previous section explored how specialized indexes like inverted files and tries can conquer the unstructured world of text by finding exact matches for keywords. We saw that the challenge was not ordering, but rather mapping from a sparse set of terms to the documents that contain them. We now turn to a different kind of unstructured data, one that has become central to modern artificial intelligence and data analysis: the high-dimensional vector.

Imagine you are building a music recommendation service. When a user listens to a song, you want to suggest others that have a similar "vibe"—perhaps a similar tempo, instrumentation, or mood. Or consider an e-commerce platform where a user can upload a photo of a chair they like and ask the system to find similar-looking chairs in its catalog. In both cases, the core problem is defining and searching for "similarity." How can a database quantify the "vibe" of a song or the "style" of a chair?

The answer lies in a technique called *embedding*. Modern machine learning models, particularly deep neural networks, have a remarkable ability to act as universal translators. They can take a complex object—a song's audio waveform, an image's pixels, a paragraph of text—and convert it into a dense list of numbers called a **vector embedding**. In BuzzDB, this is represented by the simple but powerful `Point` struct, which is just a wrapper around a `std::vector<float>`.

Source excerpts:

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

These vectors are not just random numbers. They are carefully constructed so that their geometric relationships in a high-dimensional space mirror the semantic relationships of the original objects. Two songs with a similar vibe will have their embedding vectors located close to each other in this space. Two visually similar chairs will likewise have their vectors clustered together. The problem of finding "similar items" is thus transformed into a geometric one: given a query vector, find its *nearest neighbors* in a massive dataset of other vectors. This is known as a **k-Nearest Neighbor (k-NN)** search.

### Why Exact Methods Fail: The Curse of Dimensionality Revisited

Our first instinct might be to apply the spatial indexing techniques we've seen before. An R-Tree, for example, is excellent at indexing two- or three-dimensional geographic data. It partitions space with minimum bounding rectangles (MBRs) and can quickly prune entire regions that do not overlap with a query window. Why not just extend this to the 128, 512, or even 1536 dimensions common in modern vector embeddings?

The reason this fails is a counter-intuitive but fundamental problem in high-dimensional geometry known as the **curse of dimensionality**. As the number of dimensions (`d`) increases, the volume of the space grows exponentially (`Volume ∝ L^d`). The data points we have, even if there are millions of them, become incredibly sparse, like a few grains of sand in an ever-expanding universe.

This sparsity has several bizarre and debilitating consequences for indexing:

1.  **Distance Concentration:** In high dimensions, the distance between any two randomly chosen points becomes almost the same. The concept of a "close" neighbor and a "far" neighbor begins to lose its meaning. The ratio of the distance to the nearest neighbor and the farthest neighbor approaches 1, making it difficult to discriminate between points based on distance.

2.  **Ineffective Partitioning:** For an index like an R-Tree to be effective, its MBRs must partition the space cleanly, allowing the search algorithm to discard large parts of the dataset. In high dimensions, any MBR that contains even a small cluster of points must be extended so far in every other dimension that it ends up overlapping with almost every other MBR. A query for a point near the edge of an MBR will force the search to visit not just one or two neighboring boxes, but a huge fraction of all the boxes in the tree.

The result is that the index ceases to be a shortcut. The search algorithm spends all its time navigating a complex tree structure only to conclude that it must visit nearly every data point anyway. The performance of the index search degrades until it is no better—and often worse, due to overhead—than a simple, brute-force sequential scan of every vector in the database. For datasets with millions or billions of vectors, this is computationally infeasible.

### The ANN Trade-off: Good Enough is Better than Perfect

If an exact k-NN search is prohibitively slow, we are faced with a critical engineering trade-off. What if we could design an index that was incredibly fast but didn't guarantee finding the *absolute* closest neighbors? What if, instead, it guaranteed finding a set of neighbors that were *very likely* to be the correct ones? This is the core idea behind **Approximate Nearest Neighbor (ANN)** search.

For applications like music recommendation or image search, this trade-off is not just acceptable; it's ideal. If a user is looking for a chair similar to one in a photo, they don't care if the system returns the 1st, 2nd, and 5th most similar chairs instead of the 1st, 2nd, and 3rd. The results are, for all practical purposes, just as good. The user gets a relevant, high-quality response in milliseconds instead of minutes.

The quality of an ANN search is often measured by **recall**. Recall@k is the proportion of the true top-k nearest neighbors that are returned by the approximate search.

`Recall@k = | (True top-k neighbors) ∩ (Returned k neighbors) | / k`

An ANN index might achieve a recall of 99% while being 100 to 1000 times faster than an exact, brute-force search. This is the trade-off that makes similarity search practical at scale. There are many algorithms for building ANN indexes—including quantization-based methods and tree-based methods—but one of the most successful and widely used is a graph-based approach called Hierarchical Navigable Small World (HNSW).

### HNSW: A Multi-Layer Navigable Graph

The HNSW algorithm organizes data points into a special kind of proximity graph. In this graph, the nodes are the vectors themselves, and an edge between two nodes means they are close to each other in the vector space. A naive search would involve starting at a random node and "walking" through the graph, always moving to the neighbor closest to the query vector until a local minimum is reached. This is better than a full scan, but it can easily get stuck in a region of the graph that is far from the true nearest neighbor.

The key innovation of HNSW is its **hierarchical** structure. Instead of one flat graph, HNSW builds a series of graphs in layers.

*   **Layer 0:** This is the base layer and contains every single data point. The graph here is dense, with each node connected to a number of its closest neighbors.
*   **Higher Layers (1, 2, 3, ...):** Each higher layer is a sparse subgraph of the one below it. A node from Layer `i` is promoted to Layer `i+1` with a certain probability. This means Layer 1 contains a random subset of the nodes from Layer 0, Layer 2 contains a subset of Layer 1, and so on. The highest layers are extremely sparse.

The edges in the higher, sparser layers act as "expressways" for navigating the vector space. A search can quickly traverse long distances across the graph at a high layer before descending to the lower, denser layers for fine-grained refinement.

This multi-layer structure is directly visible in the BuzzDB implementation of an HNSW node. The `Node` struct contains not just the vector data ([`Point` (lines 57-62)](#ch10-node-57-63)) but also a vector of vectors to store its neighbor lists at each level of the hierarchy.

Here, `neighbors[0]` holds the list of `Node*` pointers for the dense base layer, `neighbors[1]` holds the list for the sparser layer above it, and so on, up to the maximum level this particular node exists in.

We can visualize this structure with a simple one-dimensional analogy. Imagine our points are laid out on a line. A search for point `G` starting from `A` would be slow at the base layer. But with the hierarchy, the search can take a long-range link from `A` to `E` at a higher layer, getting much closer to the target in a single step.

```
Layer 2:  A -----------------------------------> E

           |                                      |
           v                                      v
Layer 1:  A <---------> C <--------------------> E

           |             |                        |
           v             v                        v
Layer 0:  A <-> B <-> C <-> D <-> E <-> F <-> G
```

This layered approach allows HNSW to combine the best of two worlds: fast, long-distance traversal using the sparse upper layers, and precise, short-distance searching using the dense lower layers.

### HNSW Search and Insertion

With the multi-layer graph in place, the search and insertion algorithms become an elegant process of descending through the hierarchy.

#### The Search Algorithm

A k-NN search in HNSW proceeds as follows:

1.  **Enter at the Top:** The search begins at a fixed entry point in the sparsest, topmost layer of the graph.
2.  **Greedy Search Downwards:** At the current layer, the algorithm greedily traverses the graph. From the current node, it examines its neighbors and moves to the one that is closest to the query vector. This continues until it reaches a local minimum—a node where no neighbor is closer to the query.
3.  **Drop and Refine:** The node found at the end of the search in layer `i` becomes the entry point for the search in layer `i-1`.
4.  **Repeat:** This process of greedy search followed by dropping to the next layer is repeated until the search reaches the dense base layer (Layer 0).
5.  **Final Search:** At Layer 0, a more exhaustive search is performed, exploring a larger set of candidate nodes to produce the final list of `k` nearest neighbors.

The core of this process within a single layer is implemented in BuzzDB's [`HNSW::searchLayer` (lines 121-155)](#ch10-hnsw-searchlayer-121-156) method. This function is the workhorse of both search and insertion.

Let's break down this critical function. It maintains two main data structures:
*   `candidates`: A min-priority queue that acts as a "to-do list" of nodes to visit, ordered by their distance to the query point. We always explore the most promising (closest) node next.
*   `topCandidates`: A max-priority queue that holds the `ef` best nodes found so far. `ef` is a crucial tuning parameter, the "effective search factor." It determines the size of the dynamic candidate list. A larger `ef` leads to a more accurate but slower search.

The `while` loop drives the search. It pulls the closest unvisited node from `candidates`. The distance to the farthest node in `topCandidates` is stored in `lowerBound`. If the closest node in our visit list (`candidates`) is already farther away than the farthest node in our result set (`topCandidates`), there's no hope of finding a better candidate by exploring from it, so we can stop the search early (`if (dist > lowerBound) break;`). This is a key optimization. For each neighbor of the current node, we calculate its distance. If it's better than the worst candidate in our result set, we add it to both queues and update `lowerBound`.

#### The Insertion Algorithm

Inserting a new node into an HNSW graph cleverly uses the search algorithm itself. To find the right place for a new node and connect it to its neighbors, the system must first find where that node *would* belong.

The `HNSW::insertNode` method in BuzzDB shows this process clearly.

1.  **Assign a Level:** First, a new node is assigned a random maximum level `L`. It will be inserted into all layers from 0 to `L`.
2.  **Find Entry Points:** The algorithm starts at the global entry point of the entire graph (at the very top layer) and performs a `searchLayer` to find the closest node. It descends layer by layer until it reaches level `L`, the new node's top level.
3.  **Find and Connect Neighbors:** From level `L` down to 0, the algorithm performs a more thorough search at each layer using `searchLayer`. The goal is to find the `efConstruction` nearest neighbors to the new node *at that layer*. `efConstruction` is a build-time parameter analogous to the query-time `ef`.
4.  **Establish Links:** After finding the best neighbors, the `selectNeighbors` function (not shown) is called to create the actual edges in the graph, connecting the new node to its neighbors and, in some cases, neighbors to the new node (see [`insertNode`, lines 96-114](#ch10-hnsw-insertnode-96-119)).

This "search-then-connect" strategy ensures that the graph maintains its high-quality structure. New nodes are intelligently woven into the existing hierarchy, creating new shortcuts and pathways that will benefit future queries. The quality of the index—and therefore its query performance and accuracy—is determined almost entirely by how well this insertion process builds a robust, navigable graph.

---

### Check Your Understanding

1.  **The Trade-off:** HNSW has several tuning parameters, including `efConstruction` (used during index building) and `maxNeighbors` (the maximum number of connections a node can have per layer). What is the likely trade-off involved in increasing the values of these parameters? Consider the impact on index build time, index size, and query accuracy/speed.

2.  **Design Question:** Suppose you are designing a vector database for two different use cases. The first is a real-time face recognition system for security, where accuracy is paramount and a false negative is very costly. The second is a product recommendation engine for an e-commerce site, where speed is critical to the user experience and showing a "pretty good" recommendation is acceptable. How might you set the query-time `ef` parameter differently for these two systems? Why?

---

By embracing approximation, HNSW and other ANN methods provide a practical and powerful solution to the curse of dimensionality. They enable databases to perform similarity searches on the high-dimensional vector embeddings that power a new generation of AI-driven applications. This marks a significant departure from the world of exact-match indexes like B+ Trees, demonstrating how index structures must evolve to meet the demands of new data types and query patterns.

## The Final Frontier: Learned Indexes

For decades, the B-Tree and its variants have been the undisputed champions of on-disk indexing. Their balanced, hierarchical structure provides powerful logarithmic guarantees for lookups, insertions, and deletions, making them the reliable workhorse for nearly every relational database system. They are so effective because they make no assumptions about the data they store; they work just as well for sequential account numbers as they do for randomly generated UUIDs. This robustness, however, comes at a cost in space and computational overhead, with every level of the tree requiring pointer storage and a search step.

But what if we could exploit knowledge about our data to build a faster, smaller index? Consider a perfectly sequential set of keys: 1, 2, 3, ..., N. To find the position of key `k`, you don't need a B-Tree; the answer is simply `k - 1`. The index is a trivial arithmetic function. This observation hints at a deeper truth: at its core, an index is a function that maps a key to its position within a sorted data structure. A B-Tree is just one way to implement this function—a mechanical, comparison-based implementation.

This is where a radical idea from modern machine learning enters the picture. Machine learning models are, in essence, universal function approximators. Given a set of input-output pairs, a model can "learn" the underlying function that connects them. For an index, our training data is readily available: it's the set of `(key, position)` pairs from our existing dataset. The function we want to learn is the Cumulative Distribution Function (CDF) of the data. The CDF, for a given key `k`, tells us the proportion of keys in the dataset that are less than or equal to `k`. Multiplying this proportion by the total number of records gives a very good estimate of the key's position.

Source excerpts:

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

### The Recursive Model Index (RMI) Architecture

A single, massive model attempting to learn the precise CDF of an entire multi-gigabyte table would be both difficult to train and likely too complex to be efficient. The model would need to capture every twist and turn in the data's distribution, from dense clusters to sparse regions. This approach misses a key lesson from the B-Tree's success: hierarchy is a powerful tool for managing complexity.

The **Recursive Model Index (RMI)** architecture applies this hierarchical principle to learned indexes. Instead of one large model, an RMI uses a tree of smaller, simpler models. In a typical two-stage RMI, like the one implemented in BuzzDB, a top-level "root" model does not predict the final position of a key. Instead, its job is to predict which *second-level model* is responsible for the key's range. This is directly analogous to a root node in a B-Tree, which doesn't point to data but rather to the next child node in the search path. Once the root model selects a sub-model, that sub-model, which has been trained on a much smaller and more localized slice of the data, makes the final prediction of the key's position within its data page or block.

Let's examine how BuzzDB implements this two-stage RMI in `z-learned-index-regression.cpp`. The [`RMI` (lines 40-43)](#ch10-rmi-40-112) struct orchestrates the system.

The structure is clear: one `root_model`, a collection of `sub_models`, and the actual data, partitioned into `leaves`. Each sub-model is responsible for one leaf.

The training process reveals the hierarchical logic. First, the entire dataset is sorted. Then, it is divided into a fixed number of chunks, one for each sub-model. Each sub-model is trained only on the `(key, position)` pairs within its assigned chunk. The root model is then trained on *all* the keys, but with a crucial difference in its target values. Instead of learning the final position of a key, it learns to predict the *index* of the sub-model that owns the key. This is evident in the training loop for the root model:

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

The `search` operation follows this two-step prediction process. When searching for a key, the system first consults the root model to find the right sub-model, and then asks that sub-model for the final position.

```
Key: 4281
  |
  v
+----------------+
|   Root Model   |  ---> predicts sub_model_idx
+----------------+
  |
  v
Index: 4
  |
  v
+----------------+
|  Sub-Model[4]  |  ---> predicts position within its leaf
+----------------+
  |
  v
Position: 153
  |
  v
+--------------------------------------------------+
| Leaf[4] Data Array                               |
| ... [148] [149] [150] [151] [152] [153] [154] ... |
+--------------------------------------------------+
      ^------------------------------------^
                 Local Search
                 (e.g., pos +/- 5)
```

A prediction gets us to a neighborhood. We still have to find the house. BuzzDB takes a short walk on either side of the predicted position to solve this "last mile" problem (see [`RMI`, lines 92-111](#ch10-rmi-40-112)).

Try looking up the last key in a leaf. Even a perfect prediction won't save us here. `end` is at most the index of the last key, and the loop stops *before* `end`. We could include that position by using `i <= end` for a nonempty leaf. Would that make the index exact?

Not quite. A key six positions away is still out of reach, and we might even have picked the wrong leaf. A match proves the key is present. A miss proves only that it wasn't in the part we searched. To report absence safely, we need a proven error bound covering the routing and the final search, or a fallback that can find the key wherever it landed.

### Simple Models: Linear Regression

The term "machine learning model" often conjures images of vast, complex neural networks. But the RMI architecture is flexible; the models it uses can be remarkably simple. The most basic and intuitive model for this task is simple linear regression, which assumes that the relationship between keys and their positions can be approximated by a straight line.

BuzzDB's `z-learned-index-regression.cpp` provides a perfect example of this in its `Model` struct. This model aims to learn the classic line equation:

`position = slope * key + intercept`

The entire state of the model consists of just two floating-point numbers: `slope` and [`intercept` (lines 7-9)](#ch10-model-7-38).

This model is a good fit for data that is uniformly or near-uniformly distributed. For example, if the keys are integers from 1,000 to 2,000, their positions in a sorted array will increase in a predictable, linear fashion. The `train` method in BuzzDB calculates the `slope` and `intercept` using the standard least-squares method, which finds the line that minimizes the average squared distance between the predicted positions and the actual positions.

The calculation involves finding the means of the keys (`mean_x`) and positions ([`mean_y` (lines 20-28)](#ch10-model-7-38)), and then computing the slope as the covariance of x and y divided by the variance of x.

Once trained, making a prediction is astonishingly fast. The `predict` method is a single line of code performing one multiplication and one addition (see [`Model`, line 32](#ch10-model-7-38)).

This is a stark contrast to a B-Tree lookup, which involves multiple memory accesses, comparisons at each level of the tree, and pointer chasing. The computational cost of a linear model prediction is trivial.

Let's consider a small example. Suppose a sub-model is responsible for the following four `(key, position)` pairs:

| Key | Position |
| :-- | :------- |
| 100 | 50       |
| 110 | 51       |
| 120 | 52       |
| 130 | 53       |

The data is perfectly linear. The `train` function would calculate `slope = 0.1` and `intercept = 40`. The learned model is `position = 0.1 * key + 40`. A lookup for key `120` would yield `0.1 * 120 + 40 = 12 + 40 = 52`, a perfect prediction.

Now, imagine the data is slightly less regular: `(100, 50), (102, 51), (115, 52), (130, 53)`. The linear regression model would find a "best-fit" line, but its predictions would no longer be perfect. A prediction for key `102` might be `50.8`, which truncates to `50`. The actual key is at position `51`. This is exactly the kind of small error that the final local search is designed to handle.

### Complex Models: Neural Networks

The primary weakness of a linear model is its defining characteristic: it can only represent straight lines. If the data distribution is non-linear—for instance, if keys cluster in certain areas—a linear model will produce large errors, widening the required local search and degrading performance.

The modularity of the RMI architecture provides an elegant solution. We can replace the simple `Model` struct with any other function approximator that provides `train` and `predict` methods. To handle more complex distributions, we can employ a more powerful model, such as a neural network.

BuzzDB demonstrates this flexibility with the `SimpleNeuralNetwork` class in `z-learned-index-neural.cpp`. This class implements a small feed-forward neural network with a single hidden layer. Unlike linear regression, which is defined by just a slope and an intercept, this network has a set of `input_weights`, `output_weights`, and `biases` that are tuned during training.

The key to a neural network's ability to learn non-linear patterns is its use of non-linear activation functions. BuzzDB's network uses the [`sigmoid` (lines 65-66)](#ch10-simpleneuralnetwork-55-138) function.

By combining multiple weighted inputs and passing them through this function, the network can construct complex curves that can fit the data's CDF much more closely than a simple straight line.

This increased expressive power comes at a significant cost. The training process for a neural network is far more intensive. Instead of a direct analytical calculation, it uses an iterative optimization process called backpropagation. The `train` method loops for thousands of `epochs`, making small adjustments to the network's weights in each iteration to gradually minimize the prediction error.

```cpp
// from SimpleNeuralNetwork::train
double learning_rate = 0.001;
int epochs = 100000;
for (int epoch = 0; epoch < epochs; ++epoch) {
    // ... forward and backward pass to adjust weights ...
}
```

While the prediction phase is still just a sequence of arithmetic operations, it is more involved than the single multiplication and addition of the linear model. It requires a "forward pass" through the network's layers. Even so, for a small network, this is still a very fast, constant-time computation. The true power of this approach is that the RMI framework doesn't need to know or care about the internal complexity of the model. Whether it's a simple line or a multi-layer network, the RMI simply calls `predict(key)` and gets a result, demonstrating the power of abstraction in system design.

### The Catch: Trade-offs and Limitations

Learned indexes are a powerful concept, but they are not a universal replacement for B-Trees. Their advantages in speed and size come with a demanding set of trade-offs and limitations that confine their use to specific scenarios.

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

We now have several ways of finding records, each with its own vocabulary of buckets, bounding boxes, or search radii. Very little of that vocabulary should be necessary to write the code that counts the matches.

> #### Check Your Understanding
>
> 1.  **The Last Mile:** Why is the final "local search" step with a `search_radius` necessary in the BuzzDB RMI implementation? What would happen if it were removed and the system simply checked the single position returned by `predict()`?
> 2.  **Model Selection:** Consider a dataset of 1 million records where keys are uniformly distributed integers from 1 to 1,000,000. Would a simple linear regression model likely perform well? Why or why not? Now consider a dataset where keys are timestamps of e-commerce transactions, which are heavily clustered during daytime hours and holidays. Which model type might be a better fit?
> 3.  **Workload Mismatch:** Describe the primary obstacle to using the learned indexes as implemented in BuzzDB in a high-throughput online transaction processing (OLTP) system that handles thousands of inserts and deletes per second.

## Key Terms

### Matching the shape of a query

**Minimum bounding rectangle (MBR).** The tightest axis-aligned box around a set of objects. An [R-tree](#ch10-rtree-choosesubtree-175-203) stores these boxes so one test can rule out a whole subtree.

**Posting list.** The document IDs for a term, often accompanied by positions. [Positional postings](#ch10-invertedindex-proximitysearch-60-101) can distinguish a phrase from two words that occur far apart.

**Trie.** A tree whose paths encode prefixes. A [Patricia trie](#ch10-patriciatrie-inserthelper-18-56) compresses paths with no branches, so an edge can stand for several characters.

### Finding and checking candidates

**Nearest neighbor.** An object minimizing a chosen distance to the query. A change of distance function can change the answer without moving any stored object.

**Approximate search.** A search that may miss a true neighbor to save work. The [graph search](#ch10-hnsw-searchlayer-121-156) explores a limited set of promising candidates.

**Learned index.** A [model](#ch10-model-7-38) that predicts where a key belongs. An exact lookup still needs a way to check the prediction and correct any error.

## Exercises

### Two overlapping branches

One child of an R-tree root covers x from 0 to 6 and y from 1 to 4. A second covers x from 4 to 9 and y from 3 to 8. Endpoints count as part of the rectangles.

1. Which children must a point query at `(5, 3)` visit? What about `(6, 7)`?
2. Give a set of two points per child with exactly these bounding boxes but no point at `(5, 3)`. What does this tell you about a positive box test?

### A station name in the timetable

In document A the word `north` occurs at positions 2 and 9 and `road` at 5 and 10. In B, `north` occurs at 4 and `road` at 3 and 6. Positions count consecutive words.

1. Which documents contain both terms? Which contain the exact phrase `north road`? Show the position comparisons.
2. Now the reader types only `nor`. What can a prefix tree contribute before [the inverted index](#ch10-invertedindex-index-31-33) takes over?

### A prediction near the edge

Sorted keys `[3, 8, 12, 17, 23, 41, 52]` use zero-based positions. For stored keys the model's integer prediction is at most two positions off. It predicts position 6 for key 23.

1. Give the smallest guaranteed search window from this bound alone. Show how to verify the result.
2. The model also predicts 6 for 24. Can testing position 6 alone establish absence? Describe a test that can, and explain what the bound for stored keys guarantees.

## Recommended Papers

### Paying for overlap

[R-Trees: A Dynamic Index Structure for Spatial Searching](https://doi.org/10.1145/602259.602266)

Antonin Guttman. *SIGMOD*, 1984.

Compare two splits by the area they cover and by the overlap between their boxes. Which property determines whether the point lookup needs both branches?

### Predicting a position

[The Case for Learned Index Structures](https://doi.org/10.1145/3183713.3196909)

Tim Kraska et al. *SIGMOD*, 2018.

What quantity is the model learning for sorted keys? Find the step that turns an imperfect prediction into a correct lookup.
