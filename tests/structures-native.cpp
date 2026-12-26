// Appended to one pinned BuzzDB translation unit by structures.test.cjs.
// Only the test adapter calls the classes; BuzzDB's original main never runs.
#undef main
using namespace std;

#ifdef PAGE_TEST
int main() {
    SlottedPage page;
    int serial = 0, op;
    while (cin >> op) {
        bool success = true;
        auto slots = reinterpret_cast<Slot*>(page.page_data.get());
        if (op < 0) {
            auto t = make_unique<Tuple>();
            t->addField(make_unique<Field>(10 + ++serial));
            t->addField(make_unique<Field>(10));
            t->addField(make_unique<Field>(132.04f));
            t->addField(make_unique<Field>("buzzdb"));
            success = page.addTuple(std::move(t));
        } else {
            success = !slots[op].empty;
            page.deleteTuple(op);
        }
        cout << "[" << success << "," << page.metadata_size;
        for (size_t i = 0; i < MAX_SLOTS; ++i) {
            if (slots[i].offset == INVALID_VALUE) continue;
            cout << ",[" << i << "," << slots[i].empty << "," << slots[i].offset
                 << "," << slots[i].length << ",\""
                 << string(page.page_data.get() + slots[i].offset, slots[i].length) << "\"]";
        }
        cout << "]\n";
    }
}
#else
using Tree = BPlusTree<int, int>;
void dump(ostream& out, shared_ptr<Tree::Node> node) {
    out << "[[";
    for (size_t i = 0; i < node->keys.size(); ++i) out << (i ? "," : "") << node->keys[i];
    out << "]";
    for (auto child : node->children) {
        out << ",";
        dump(out, child);
    }
    out << "]";
}

int main() {
    int limit, key, low, high;
    cin >> limit;
    Tree tree(limit);
    ostream out(cout.rdbuf());
    cout.setstate(ios_base::failbit); // Suppress the snapshot's diagnostic messages.
    while (cin >> key >> low >> high) {
        tree.insertOrUpdate(key, key);
        out << "[";
        dump(out, tree.getRoot());
        out << "," << tree.getValue(low) << ",[";
        auto values = tree.rangeQuery(low, high);
        for (size_t i = 0; i < values.size(); ++i) out << (i ? "," : "") << values[i];
        out << "]]\n";
    }
}
#endif
