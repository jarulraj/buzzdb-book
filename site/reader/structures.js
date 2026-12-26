"use strict";

// Replay prefixes so a backwards step in the reader needs no inverse operations.
const Structures = (() => {
  const pageSize = 1024, tupleSize = 38, slotSize = 6;

  // Stable names also identify replayable snapshots in the printed chapters.
  const pageExamples = [
    { id: "reuse", title: "Delete and reuse", ops: [...Array(6).fill(null), 2, null], step: 7 },
    { id: "worked", title: "Worked example · 10 slots", ops: [null, null, 0, null], slots: 10, step: 3 },
    { id: "full", title: "Page at capacity", ops: Array(12).fill(null), step: 11 },
    { id: "empty", title: "Empty page", ops: [] },
  ];
  const treeExamples = [
    { id: "growth", title: "Growing the root", ops: [1,2,3,4,5,6,7,8,9,10], step: 9 },
    { id: "copy", title: "Splitting a leaf", ops: [10,20,30,25], step: 3 },
    { id: "equality", title: "Equality at a separator", ops: [10,20,30,40,50], range: [30,40] },
    { id: "repeated", title: "Repeated keys", ops: [8,4,9,12,8], step: 4 },
    { id: "empty", title: "Empty tree", ops: [] },
    { id: "lookup", title: "Finding key 60", ops: [1,5,25,30,50,60,100,110,125,130,150,175,200,210,250,300,7], lookup: 60 },
    { id: "promotion", title: "Promoting 50", ops: [1,2,20,21,40,41,60,61,50,51], step: 9 },
  ];

  // v014: a null operation inserts, an integer deletes that slot. Only names
  // and the two-digit key vary; the serialized tuple must be exactly 38 bytes.
  function page(operations, slotCount = 100) {
    const directory = slotCount * slotSize;
    const slots = [];
    let last, serial = 0;
    for (const remove of operations) {
      if (remove !== null) {
        const slot = slots[remove];
        last = { kind: "delete", index: remove, success: !!slot && !slot.empty };
        if (slot) slot.empty = true;
        continue;
      }
      serial++;
      const hole = slots.findIndex(slot => slot.empty && slot.length >= tupleSize);
      const index = hole < 0 ? slots.length : hole;
      const previous = slots[index - 1];
      const offset = slots[index]?.offset ?? (previous ? previous.offset + previous.length : directory);
      // addTuple, line 232: even an exact fit is rejected.
      const success = index < slotCount && offset + tupleSize < pageSize;
      last = { kind: "insert", index, success, serial, reused: hole >= 0 };
      if (!success) continue;
      const bytes = `4 0 4 ${10 + serial} 0 4 10 1 4 132.04 2 7 buzzdb `;
      slots[index] = { empty: false, offset, length: tupleSize, serial, bytes };
    }
    const tail = pageSize - directory - slots.length * tupleSize;
    const live = slots.filter(slot => !slot.empty).length;
    return { slots, last, directory, slotCount, live, tail };
  }

  const leaf = () => ({ keys: [], values: [], next: null });
  function bound(keys, key, upper = false) {
    let lo = 0, hi = keys.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (keys[mid] < key || (upper && keys[mid] === key)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function descend(root, key, point) {
    const path = [root];
    while (path.at(-1).children) {
      const node = path.at(-1);
      let i = 0;
      if (point) i = bound(node.keys, key, true);
      else while (i < node.keys.length && key > node.keys[i]) ++i;
      path.push(node.children[i]);
    }
    return path;
  }

  function tree(keys, maxKeys) {
    let root = leaf(), last;
    for (const key of keys) {
      const path = descend(root, key, true);
      let node = path.pop();
      const pos = bound(node.keys, key);
      const splits = [];
      last = { key, splits, target: node };
      // The example sets value = key. v033 adds to the old value on updates.
      if (node.keys[pos] === key) {
        last.previous = node.values[pos];
        node.values[pos] += key;
        continue;
      }
      node.keys.splice(pos, 0, key);
      node.values.splice(pos, 0, key);
      while (node.keys.length > maxKeys) {
        const mid = Math.floor(node.keys.length / 2);
        const separator = node.keys[mid];
        let right;
        if (node.children) {
          right = { keys: node.keys.splice(mid + 1), children: node.children.splice(mid + 1) };
          node.keys.pop(); // Internal split: promote the separator, removing it here.
        } else {
          right = { keys: node.keys.splice(mid), values: node.values.splice(mid), next: node.next };
          node.next = right; // Leaf split: keep a copy in the new leaf.
          if (key >= separator) last.target = right;
        }
        splits.push({ separator, left: node, right, newRoot: !path.length });
        if (!path.length) {
          root = { keys: [separator], children: [node, right] };
          break;
        }
        node = path.pop();
        const at = bound(node.keys, separator);
        node.keys.splice(at, 0, separator);
        node.children.splice(at + 1, 0, right);
      }
    }
    return { root, last };
  }

  function search(root, low, high) {
    // v033 getValue uses upper_bound; rangeQuery advances only for low > key.
    const point = high === undefined;
    const path = descend(root, low, point);
    const visited = [], keys = [], values = [];
    if (point) {
      const node = path.at(-1);
      const pos = bound(node.keys, low);
      if (node.keys[pos] === low) {
        keys.push(low);
        values.push(node.values[pos]);
      }
      return { path, visited: [node], keys, values };
    }
    for (let node = path.at(-1); node; node = node.next) {
      visited.push(node);
      for (const [i, key] of node.keys.entries()) {
        if (key > high) return { path, visited, keys, values, stop: key };
        if (key >= low) {
          keys.push(key);
          values.push(node.values[i]);
        }
      }
    }
    return { path, visited, keys, values };
  }

  return { pageSize, slotSize, tupleSize, page, tree, search, pageExamples, treeExamples };
})();

if (typeof module !== "undefined") module.exports = Structures;
