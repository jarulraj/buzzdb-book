"use strict";

// Presets name the states printed in the book. Replay a prefix on every edit so
// going backwards never needs an inverse for an eviction, split or deletion.
const TraceModels = (() => {
  const probes = [4, 16, 5, 28].map(key => ["I", key, 1]);
  const reads = pages => pages.map(id => ["R", id]);
  const examples = {
    hash: {
      linear: { label: "Linear probing", capacity: 12, ops: probes },
      quadratic: { label: "Quadratic insertion and search", capacity: 12, ops: probes },
      mismatch: { label: "v031 · different probe rules", capacity: 10,
        ops: [["I",5,100], ["I",25,300], ["I",15,200], ["G",15]] },
      tombstone: { label: "Deletion with tombstones", capacity: 7,
        ops: [["I",2,8], ["I",9,3], ["I",16,6], ["D",9], ["G",16], ["I",16,9]] },
    },
    buffer: {
      reference: { label: "v015 · five frames", capacity: 5, ops: reads([0,1,2,3,4,0,5]) },
      map: { label: "v015 · moving a page", capacity: 3, ops: reads([50,12,50]) },
      scan: { label: "v015 · two scans", capacity: 4, step: 10, ops: reads(Array.from({length:20}, (_,i)=>i%10)) },
      pins: { label: "Pin counts and dirty pages", capacity: 2, step: 2,
        ops: [["R",0], ["W",1], ["R",2], ["U",1], ["R",2], ["U",0], ["R",3]] },
    },
    special: {
      window: { label: "Park · four-entry nodes", x: 4, y: 1, step: 3 },
      trie: { label: "Patricia trie · edge splits", ops: ["team","test","tea"] },
      learned: { label: "Learned index · local search", key: 4281, error: 0, radius: 5 },
      endpoint: { label: "Learned index · last key", key: 4286, error: 0, radius: 5 },
    },
  };

  // v031 adds to an existing value. The separate deletion exercise follows
  // hash_probe_oracle: replace a value, and probe beyond the first tombstone.
  function hash(mode, capacity, ops) {
    const table = Array(capacity).fill(null);
    const events = ops.map(([op, key, amount]) => {
      const home = key % capacity;
      const square = mode === "quadratic" || (mode === "mismatch" && op === "I");
      const path = [];
      let vacant = -1, result = "Not found";
      for (let i = 0; i < capacity; i++) {
        const pos = (home + (square ? i*i : i)) % capacity;
        // Modulo 15, the offsets 0, 1, 4, 9, 1 are followed by 10.
        // Only a return home ends the unsuccessful v031 probe.
        if (i && pos === home) break;
        path.push(pos);
        const entry = table[pos];
        if (!entry || entry.deleted) {
          if (vacant < 0) vacant = pos;
          if (!entry) break;
        } else if (entry.key === key) {
          if (op === "D") { entry.deleted = true; result = "Deleted"; }
          if (op === "I") {
            entry.value = mode === "tombstone" ? amount : entry.value + amount;
            result = "Updated";
          }
          if (op === "G") result = "Found";
          return { op, key, path, slot: pos, result, value: entry.value };
        }
      }
      if (op === "I") {
        if (vacant >= 0) {
          table[vacant] = { key, value: amount };
          return { op, key, path, slot: vacant, result: "Inserted", value: amount };
        }
        result = "No slot on path";
      }
      return { op, key, path, slot: -1, result };
    });
    return { table, events };
  }

  // v015 tracks list order and writes every victim. The pinning model
  // instead orders eligible frames by the time the last pin was released.
  function buffer(mode, capacity, ops) {
    const pinned = mode === "pins";
    const frames = Array(capacity).fill(null), recent = [];
    let reads = 0, writes = 0;
    const events = ops.map(([op, page], i) => {
      let frame = frames.findIndex(f => f?.page === page);
      const hit = frame >= 0 && op !== "U";
      let evicted = null, writeback = false, result;
      if (op === "U") {
        const f = frames[frame];
        if (!f?.pins) result = "Not pinned";
        else {
          if (--f.pins === 0) f.released = i;
          result = "Unpin";
        }
      } else {
        if (!hit) {
          frame = frames.indexOf(null);
          if (frame < 0 && !pinned) frame = frames.findIndex(f => f.page === recent.at(-1));
          if (frame < 0) {
            frames.forEach((f, j) => {
              if (!f.pins && (frame < 0 || f.released < frames[frame].released)) frame = j;
            });
          }
          if (frame >= 0) {
            const victim = frames[frame];
            if (victim) {
              evicted = victim.page;
              writeback = !pinned || victim.dirty;
              if (writeback) writes++;
              if (!pinned) recent.pop();
            }
            frames[frame] = { page, dirty: false, pins: 0 };
            reads++;
          }
        }
        if (frame < 0) result = "All pinned";
        else {
          result = hit ? "Hit" : "Miss";
          if (pinned) {
            frames[frame].pins++;
            if (op === "W") frames[frame].dirty = true;
          } else {
            if (hit) recent.splice(recent.indexOf(page), 1);
            recent.unshift(page);
          }
        }
      }
      return { op, page, frame, hit, evicted, writeback, result, reads, writes,
        order: [...recent], frames: frames.map(f => f && {...f}) };
    });
    return { frames, events, reads, writes, recent };
  }

  function trie(words) {
    const nodes = [{ children: [], prefix: "" }];
    function add(parent, label) {
      const id = nodes.length;
      nodes.push({ children: [], prefix: nodes[parent].prefix + label });
      nodes[parent].children.push({ label, id });
      return id;
    }
    let splits = 0, last;
    for (const word of words) {
      let parent = 0, rest = word;
      last = {word};
      while (rest.length) {
        const edges = nodes[parent].children;
        const edge = edges.find(e => e.label[0] === rest[0]);
        if (!edge) { parent = add(parent, rest); break; }
        let common = 1;
        while (common < edge.label.length && edge.label[common] === rest[common]) common++;
        if (common < edge.label.length) {
          const head = edge.label.slice(0,common), tail = edge.label.slice(common);
          const id = nodes.length;
          nodes.push({ prefix: nodes[parent].prefix + head, children: [{label:tail, id:edge.id}] });
          edge.label = head;
          edge.id = parent = id;
          last.split = [head,tail];
          splits++;
        } else parent = edge.id;
        rest = rest.slice(common);
      }
      last.duplicate = !!nodes[parent].terminal;
      nodes[parent].terminal = true;
    }
    const edges = [];
    nodes.forEach((node,from) => {
      for (const {label,id} of node.children) edges.push({from,to:id,label});
    });
    return { nodes, edges, last, splits };
  }

  // RTree(4), in the chapter's insertion order. Labels follow the drawing,
  // not the order in which C++ allocated the nodes.
  const points = { a:[1,5], b:[2,1], c:[5,2], d:[9,6], e:[8,3], f:[12,5],
    g:[14,1], h:[13,7], i:[16,3], j:[19,1], k:[17,7], l:[20,5] };
  const leaves = { L1:"abc", L2:"de", L3:"fgh", L4:"ij", L5:"kl" };
  const groups = { A1:["L1","L2"], B1:["L3","L4","L5"] };
  const parkRoot = "R1: "+Object.entries(groups).map(([name,ids])=>name+" ("+ids.join(", ")+")").join(", ");
  function bounds(ids) {
    const coords = [...ids].map(id=>points[id]);
    const x = coords.map(p=>p[0]), y = coords.map(p=>p[1]);
    return [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)];
  }
  const boxes = {R1:bounds(Object.keys(points))};
  for (const [id,ids] of Object.entries(leaves)) boxes[id]=bounds(ids);
  for (const [id,ids] of Object.entries(groups)) boxes[id]=bounds(ids.map(k=>leaves[k]).join(""));
  function spatial(x,y) {
    const rect = [x,y,x+5,y+3];
    const overlaps = ([l,b,r,t]) => x<=r && l<=x+5 && y<=t && b<=y+3;
    const branches = Object.keys(groups).filter(k=>overlaps(boxes[k]));
    const candidates = branches.flatMap(k=>groups[k]).filter(k=>overlaps(boxes[k]));
    const hits = candidates.flatMap(k=>[...leaves[k]]).filter(id=>overlaps(bounds(id)));
    return { rect, branches, candidates, hits };
  }

  // A specified leaf and prediction isolate the boundary condition in
  // RMI::search. The root routes to leaf 4 throughout this example.
  const keys = Array.from({length:159}, (_,i)=>4128+i);
  function learned(key,error,radius) {
    const predicted = Math.max(0, Math.min(keys.length-1, key-4128+error));
    const start = Math.max(0,predicted-radius), end = Math.min(keys.length-1,predicted+radius);
    const probes = [];
    for (let i=start; i<=end; i++) {
      probes.push(i);
      if (keys[i] === key) break;
    }
    const match = probes.find(i=>keys[i] === key);
    return { predicted, start, end, probes, match, buzz: match < end ? match : undefined };
  }

  function steps(name, e) {
    if (name === "window") return 4;
    if (e.ops) return e.ops.length;
    return learned(e.key,e.error,e.radius).probes.length;
  }

  // Readable, checked-in snapshots keep the book build independent of Node.
  function snapshot(kind, name, step) {
    const e = examples[kind][name];
    if (step > steps(name,e)) throw Error("No such step");
    const ops = e.ops?.slice(0,step);
    if (kind === "hash") {
      const {table,events} = hash(name,e.capacity,ops);
      const slots = table.map(t=>!t ? "-" : t.deleted ? "x" : t.key);
      return [`Slots: ${slots.join(" ")}`, "Operation | Home | Probes | Result",
        ...events.map(({op,key,path,slot,result}) =>
          [operation(op)+" "+key,path[0],path.join(" > "),result+(slot<0?"":" at "+slot)].join(" | "))];
    }
    if (kind === "buffer") {
      const {events} = buffer(name,e.capacity,ops);
      const pins = name === "pins";
      const label = pins ? "Frames (page:pins)" : "MRU to LRU";
      return [`Request | ${label} | Result | Victim | Reads | Writes`,
        ...events.map(ev=>{
          const state = pins ? ev.frames.map(f=>f ? f.page+":"+f.pins+(f.dirty?"*":"") : "-") : ev.order;
          return [operation(ev.op)+" "+ev.page, state.join(" "), ev.result, ev.evicted ?? "-",ev.reads,ev.writes].join(" | ");
        })];
    }
    if (name === "trie") {
      const {nodes, edges} = trie(ops);
      return ["Words: "+ops.join(", "), ...edges.map(({from,to,label})=>
        `${from} -> ${to}: ${label}${nodes[to].terminal ? " (word)" : ""}`)];
    }
    if (name === "window") {
      const {rect,branches,candidates,hits} = spatial(e.x,e.y);
      return [...Object.entries(leaves).map(([id,ids])=>
        `${id}: ${[...ids].map(k=>k+"("+points[k]+")").join(" ")}`),
        parkRoot,
        ...(step ? ["Window: "+rect.join(", "), "Branch: "+branches, "Leaves: "+candidates.join(", "), "Matches: "+hits.join(", ")] : [])];
    }
    const a = learned(e.key,e.error,e.radius);
    const indices = Array.from({length:a.end-a.start+1}, (_,i)=>i+a.start);
    return [`Key: ${e.key} | Leaf: 4 | Prediction: ${a.predicted} | Radius: ${e.radius}`,
      "Positions: "+indices.join(" "), "Keys: "+indices.map(i=>keys[i]).join(" "),
      "BuzzDB checks: "+a.probes.filter(i=>i<a.end).join(" "), "Inclusive checks: "+a.probes.join(" ")];
  }

  const operation = op => ({I:"Insert", G:"Find", D:"Delete", R:"Read", W:"Write", U:"Unpin"})[op];
  return { examples, steps, operation, snapshot, hash, buffer, trie, points, leaves, boxes, groups, parkRoot, spatial, learned, keys };
})();

if (typeof module !== "undefined") module.exports = TraceModels;
