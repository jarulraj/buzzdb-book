// Optional differential checks:
// BUZZDB_ROOT=../buzzdb QUIZ_ORACLES=../buzzdb_quiz_generator/assessment/oracle node --test tests/structures.test.cjs
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const pins = require("../chapters/buzzdb_revisions.json");
const { page, tree, search, pageExamples, treeExamples } = require("../site/reader/structures.js");

// A claim must be identifiable in the chapter, and its printed verdict must
// agree with the result of the experiment, even when the claim is false.
function checkVerdict(number, phrase, observed) {
  const dir = "chapter" + String(number).padStart(2, "0");
  const md = readFileSync(join(__dirname, "../chapters", dir, "chapter.md"), "utf8");
  const checks = [...md.matchAll(/^> #### True or false\?\n>\n> (.+)\n>\n> \*\*(True|False)\.\*\*/gm)];
  const matches = checks.filter(m => m[1].includes(phrase));
  assert.equal(matches.length, 1, dir + ": " + phrase);
  assert.equal(matches[0][2] === "True", observed, matches[0][1]);
}

test("Chapter 4 diagrams replay the printed directory, offsets and free tail", () => {
  const chapter = readFileSync(join(__dirname, "../chapters/chapter04/chapter.md"), "utf8");
  const diagrams = [...chapter.matchAll(/```slotted ([a-z]+) (\d+)\n([\s\S]*?)```/g)];
  assert.equal(diagrams.length, 6);
  for (const [, id, step, body] of diagrams) {
    const example = pageExamples.find(e => e.id === id);
    assert.ok(example && Number(step) <= example.ops.length);
    const state = page(example.ops.slice(0, Number(step)), example.slots);
    assert.deepEqual(body.trim().split("\n"), [
      `Directory: ${state.slotCount} slots, ${state.directory} bytes`,
      ...state.slots.map((s, i) =>
        `Slot ${i}: T${s.serial} ${s.empty ? "deleted" : "live"}, offset ${s.offset}, length ${s.length}`),
      `Free tail: ${state.tail} bytes`,
    ]);
  }
});

test("Chapter 9 replay links reproduce the printed keys, children and search target", () => {
  const chapter = readFileSync(join(__dirname, "../chapters/chapter09/chapter.md"), "utf8");
  const diagrams = [...chapter.matchAll(/```bplus ([a-z]+) (\d+)\n([\s\S]*?)```/g)];
  assert.equal(diagrams.length, 12);
  for (const [, id, step, body] of diagrams) {
    const example = treeExamples.find(e => e.id === id);
    assert.ok(example && Number(step) <= example.ops.length);
    const { root } = tree(example.ops.slice(0, Number(step)), 3);
    let nodes = [root];
    for (const row of body.trim().split("\n")) {
      const [name, values] = row.trim().split(": ");
      if (name === "Lookup") {
        assert.equal(Number(values), example.lookup);
        assert.deepEqual(search(root, example.lookup).keys, [example.lookup]);
        continue;
      }
      const groups = nodes.map((node, i) => name === "Children" ? "[C" + i + "]" : "[" + node.keys.join(", ") + "]");
      assert.equal(groups.join(name === "Leaves" ? " -> " : " "), values);
      nodes = nodes.flatMap(node => node.children ?? []);
    }
    assert.equal(nodes.length, 0);
  }
});

test("v014 retains the deleted bytes and reuses the first hole", () => {
  const before = page([null, null, 0], 10);
  assert.deepEqual(before.slots.map(s => [s.offset, s.empty]), [[60, true], [98, false]]);
  assert.equal(before.tail, 888);
  const after = page([null, null, 0, null], 10);
  assert.equal(after.slots[0].offset, 60);
  assert.equal(after.slots[0].serial, 3);
  assert.deepEqual(after.slots[1], before.slots[1]);
  const full = page(Array(12).fill(null));
  assert.equal(full.live, 11);
  assert.equal(full.tail, 6);
  assert.equal(full.last.success, false);
});

test("v033 distinguishes point routing from range routing on equality", () => {
  const { root } = tree([10, 20, 30, 40, 50, 30], 3);
  const point = search(root, 30), range = search(root, 30, 40);
  assert.equal(point.visited[0], root.children[1]);
  assert.equal(range.visited[0], root.children[0]);
  assert.deepEqual(point.values, [60]);
  assert.deepEqual(range.values, [60, 40]);
  assert.equal(range.stop, 50);
  const growth = tree([1,2,3,4,5,6,7,8,9,10], 3);
  assert.deepEqual(growth.root.keys, [7]);
  assert.deepEqual(growth.last.splits.map(s => s.separator), [9, 7]);
});

const { BUZZDB_ROOT, QUIZ_ORACLES } = process.env;
const temp = mkdtempSync(join(tmpdir(), "buzzdb-book-layout-"));
after(() => rmSync(temp, { recursive: true, force: true }));

function compile(name, args, input) {
  const binary = join(temp, name);
  execFileSync(process.env.CXX || "clang++", ["-std=c++17", "-o", binary, ...args], { input });
  const cwd=mkdtempSync(join(temp,"run-"));
  return (args, input) => execFileSync(binary, args.map(String), { input, cwd, encoding: "utf8" }).trim();
}
function snapshot(chapter, file, slots) {
  const code = execFileSync("git", ["-C", BUZZDB_ROOT, "show", pins[chapter] + ":" + file], { encoding: "utf8" });
  const header = "#include <algorithm>\n#include <cassert>\n#include <cstring>\n#define main unused_buzzdb_main\n";
  const adapter = readFileSync(join(__dirname, "structures-native.cpp"), "utf8");
  const body = slots === 10 ? code.replace("MAX_SLOTS = 100;", "MAX_SLOTS = 10;") : code;
  const run = compile(chapter + slots, ["-x", "c++", "-"], header + (slots ? "#define PAGE_TEST\n" : "") + body + "\n" + adapter);
  return input => run([], input).split("\n").map(line => JSON.parse(line));
}

test("compare both layouts and serialized slot bytes to v014", { skip: !BUZZDB_ROOT }, () => {
  for (const count of [100, 10]) {
    const native = snapshot("chapter04", "14-buzzdb.cpp", count);
    const ops = [null, null, 0, null, ...Array(12).fill(null), 1, 1, 0, 5, null, null, 9, null, null, null];
    const states = native(ops.map(op => op ?? -1).join(" "));
    for (let i = 0; i < ops.length; i++) {
      const state = page(ops.slice(0, i + 1), count);
      assert.deepEqual(states[i], [+state.last.success, state.directory,
        ...state.slots.map((s, j) => [j, +s.empty, s.offset, s.length, s.bytes])]);
    }
  }
});

test("compare every tree level, value and inclusive range to v033", { skip: !BUZZDB_ROOT }, () => {
  const native = snapshot("chapter09", "33-buzzdb.cpp");
  const shape = node => [node.keys, ...(node.children ?? []).map(shape)];
  for (const { ops, lookup = 0 } of treeExamples.filter(e => e.ops.length)) {
    const states = native([3, ...ops.flatMap(k => [k, lookup, 999])].join(" "));
    const { root } = tree(ops, 3);
    assert.deepEqual(states.at(-1), [shape(root), search(root, lookup).values[0] ?? -1, search(root, lookup, 999).values]);
  }
  for (const limit of [2, 3, 4, 5]) {
    const cases = Array.from({length: 72}, (_, i) => {
      const key = i < 10 ? i+1 : (i * 29) % 47;
      const low = i % 2 ? key : (i * 7) % 50;
      return [key, low, low + i % 18];
    });
    const states = native([limit, ...cases.flat()].join(" "));
    const keys = [];
    for (const [i, [key, low, high]] of cases.entries()) {
      keys.push(key);
      const { root } = tree(keys, limit);
      assert.deepEqual(states[i], [shape(root), search(root, low).values[0] ?? -1, search(root, low, high).values]);
    }
  }
});

test("use only shared quiz rules: equal-size reuse, split conventions, range membership", { skip: !QUIZ_ORACLES }, () => {
  function oracle(name) {
    const run = compile(name, [join(QUIZ_ORACLES, name + "_oracle.cpp")]);
    return (...args) => JSON.parse(run(args));
  }
  // The v048 model encodes differently. Only compare slot selection for equal widths.
  const slots = oracle("slotted_page");
  const insert = "I:10:10:" + "x".repeat(19);
  const result = slots([insert, insert, "D:0", insert].join(","));
  assert.equal(result.events[0].tuple_size, 38);
  assert.equal(result.last_insert_slot, page([null,null,0,null]).last.index);
  const split = oracle("bplus_leaf_split");
  const even = split(3, "10,20,30", 25);
  const { root } = tree([10,20,30,25], 3);
  assert.deepEqual(root.children.map(c => c.keys), [even.left_keys, even.right_keys]);
  // The quiz rounds up, the actual book snapshot rounds down.
  assert.equal(split(4, "1,2,3,4", 5).promoted_separator, 4);
  assert.deepEqual(tree([1,2,3,4,5], 4).root.keys, [3]);
  const range = oracle("bplus_range")("10,20;25,30", 25, 29);
  assert.deepEqual(search(root, 25, 29).keys, range.matching_keys);
});

const T = require("../site/reader/traces.js");

test("every printed trace is a replayable prefix of its named example", () => {
  for (const [chapter, expected] of [["05",4], ["08",4], ["10",7]]) {
    const source = readFileSync(join(__dirname, "../chapters/chapter"+chapter+"/chapter.md"), "utf8");
    const figures = [...source.matchAll(/```(hash|buffer|special) (\w+) (\d+)\n([\s\S]*?)```/g)];
    assert.equal(figures.length, expected);
    for (const [,kind,name,step,body] of figures) {
      const preset = T.examples[kind][name];
      assert.ok(preset && +step <= T.steps(name,preset));
      assert.deepEqual(T.snapshot(kind,name,+step), body.trim().split("\n"), name);
    }
  }
});

test("a repeated quadratic offset need not exhaust the probe sequence",()=>{
  const ops=[0,15,30,45,60].map(k=>["I",k,1]);
  for (const name of ["quadratic","mismatch"]) {
    const insertion=T.hash(name,15,ops).events.at(-1);
    assert.deepEqual(insertion.path,[0,1,4,9,1,10]);
    assert.equal(insertion.slot,10);
  }
  const lookup=[...ops,["G",60]];
  assert.equal(T.hash("quadratic",15,lookup).events.at(-1).slot,10);
  assert.equal(T.hash("mismatch",15,lookup).events.at(-1).result,"Not found");
});

test("blocked reads, repeated pins and probe cycles terminate without losing entries", () => {
  const state = T.buffer("pins",1,[["R",0],["W",0],["U",0],["R",1]]);
  assert.equal(state.events.at(-1).result,"All pinned");
  assert.equal(state.frames[0].pins,1);
  assert.equal(state.writes,0);
  const collision = T.hash("quadratic",12,[0,12,24,36,48].map(k=>["I",k,1]));
  assert.equal(collision.events.at(-1).result,"No slot on path");
  assert.equal(collision.table.filter(Boolean).length,4);
  assert.equal(T.hash("linear",7,[["I",6,5],["I",6,7]]).table[6].value,12);
  assert.equal(T.trie(["team","test","tea","tea"]).nodes.length,5);
});

function quiz(name) {
  const run = compile(name,[join(QUIZ_ORACLES,name+"_oracle.cpp")]);
  return (...args)=>JSON.parse(run(args));
}

test("hash placement and tombstone reuse match the quiz models", {skip:!QUIZ_ORACLES}, () => {
  const open = quiz("hash_open_addressing"), deletion = quiz("hash_probe");
  const h={T,buffer:T.buffer,examples:T.examples.hash};
  const exercise=require("../site/reader/activities.js")(8,h).Problem.run({},2);
  const occupied=[];
  for(const event of exercise.run.events){
    // With no tombstones an absent key stops at its insertion position.
    if(occupied.length){
      const expected=open("insert",10,"quadratic",occupied.join(","),event.key);
      assert.equal(event.path.at(-1),expected.insert_slot);
      assert.equal(event.path.length,expected.probe_count);
    }
    if(event.op==="I")occupied.push(event.slot);
  }
  assert.deepEqual(exercise.run.events.at(-1).path,[5,6,9,4,1]);
  for (const name of ["linear","quadratic"]) {
    const {capacity,ops} = T.examples.hash[name];
    const {events} = T.hash(name,capacity,ops);
    for (const [i,e] of events.entries()) {
      if (!i) { assert.equal(e.slot,e.key%capacity); continue; }
      const check = open("insert",capacity,name,events.slice(0,i).map(e=>e.slot).join(","),e.key);
      assert.deepEqual([e.slot,e.path.length],[check.insert_slot,check.probe_count]);
    }
  }
  const {capacity,ops} = T.examples.hash.tombstone;
  const history = [...ops,["I",23,5],["G",9],["D",16],["G",23]];
  const check = deletion(capacity,history.map(o=>o.join(":")).join(","));
  const {events,table} = T.hash("tombstone",capacity,history);
  for (const [i,e] of events.entries()) {
    const row = check.events[i];
    assert.equal(e.path.length,row.probes);
    if (row.success) assert.deepEqual([e.slot,e.value],[row.slot,row.value]);
    else assert.equal(e.slot,-1);
  }
  assert.deepEqual(table.map(t=>!t?0:t.deleted?2:1),check.slots.map(s=>s.state));
});

test("pin counts, victims and writes agree after each request", {skip:!QUIZ_ORACLES}, () => {
  const native = quiz("buffer_pin_dirty");
  const history = [...T.examples.buffer.pins.ops,["R",2],["U",2],["U",2],["U",2],["R",4]];
  for (let i=1; i<=history.length; i++) {
    const ops = history.slice(0,i);
    const check = native(2,ops.map(op=>op.join(":")).join(","));
    const state = T.buffer("pins",2,ops);
    assert.deepEqual([state.reads,state.writes],[check.disk_reads,check.disk_writes]);
    assert.deepEqual(state.frames.map(f=>f && [f.page,f.pins,f.dirty]),
      check.frames.map(f=>f.page === -1?null:[f.page,f.pin_count,f.dirty]));
    const event = state.events.at(-1), expected = check.events.at(-1);
    assert.deepEqual([event.evicted,event.writeback,event.hit],[expected.evicted,expected.writeback,expected.hit]);
  }
});

test("compressed edge labels, rectangle intersections and inclusive search bounds", {skip:!QUIZ_ORACLES}, () => {
  const patricia = quiz("patricia_trie"), geo = quiz("rtree_geometry"), rmi = quiz("learned_index");
  const words = [...T.examples.special.trie.ops,"ten","te","letter","letters"];
  for (let i=1; i<=words.length;i++) {
    const prefix = words.slice(0,i);
    const check = patricia(prefix.join(","),"te","tea");
    assert.deepEqual(T.trie(prefix).edges,check.edges.map(({length,...e})=>e));
  }
  const points = Object.values(T.points).map((p,i)=>[i,...p].join(":")).join(";");
  const leafIds = Object.keys(T.leaves);
  const boxes = leafIds.map((id,i)=>[i,...T.boxes[id]].join(":")).join(";");
  for (const [x,y] of [[4,1],[0,0],[6,4],[11,2],[15,3],[0,5]]) {
    const {rect,hits,candidates} = T.spatial(x,y);
    const check = geo("2d",points,boxes,rect.join(":"),"1:2");
    assert.deepEqual(hits,check.query_points.map(i=>Object.keys(T.points)[i]));
    assert.deepEqual(candidates,check.intersecting_rects.map(i=>leafIds[i]));
  }
  for (const [key,error,radius] of [[4281,0,5],[4286,0,5],[4128,0,0],[4180,6,5],[4130,-4,2]]) {
    const result = T.learned(key,error,radius);
    const check = rmi("lookup","4:4128:4286","4:"+T.keys.join(","),`4:1:1:${error-4128}:1`,key,radius);
    assert.deepEqual([result.predicted,result.start,result.end,result.match!==undefined],
      [check.predicted_position,check.search_start,check.search_end,check.found]);
  }
});

// Compile the book's pinned programs with a new main in a private temporary
// directory. The two v031 examples use smaller tables than the original.
function run(chapter, file, main, capacity) {
    let source = execFileSync("git",["-C",BUZZDB_ROOT,"show",pins[chapter]+":"+file],{encoding:"utf8"});
    if (capacity) source = source.replace("capacity = 100;",`capacity = ${capacity};`);
    // Expose private methods in the in-memory test translation unit only.
    source=source.replace(/^(\s*)private:/gm,"$1public:");
    const code = "#include <algorithm>\n#include <cassert>\n#include <cstring>\n#define main unused_buzzdb_main\n" +
      source + "\n#undef main\nint main() {\n" + main + "\n}\n";
    return compile(file+".test",["-x","c++","-"],code)([]);
}
test("two passes over six pages keep the v015 buffer between passes", {skip:!BUZZDB_ROOT},()=>{
  const up=[0,1,2,3,4,5], down=up.slice().reverse();
  for(const [count,print,loads] of [[up,down,7],[up,up,12],[down,up,7]]) {
    const pages=count.concat(print);
    const output=run("chapter05","15-buzzdb.cpp",`
      BufferManager db;
      while (db.getNumPages() < 6) db.extend();
      for (int p : {${pages.join(",")}}) {
        std::cout << "request " << p << std::endl;
        db.getPage(p);
      }`);
    const steps=output.split(/request \d+\n/).slice(1);
    const events=T.buffer("reference",5,pages.map(p=>["R",p])).events;
    assert.deepEqual(steps.map(s=>s.includes("Loading page:")),events.map(e=>!e.hit));
    assert.equal(events.at(-1).reads,loads);
    assert.deepEqual([...output.matchAll(/Evicting page (\d+)/g)].map(m=>+m[1]),
      events.flatMap(e=>e.evicted===null?[]:[e.evicted]));
  }
});

test("Chapter 7: v015 reads in page and slot order with five frames",{skip:!BUZZDB_ROOT},()=>{
  const h={T:X,buffer:T.buffer,examples:X.examples.access};
  const {rows}=require("../site/reader/activities.js")(7,h).Problem.run({},2);
  for(const [order,frames,reads] of rows){
    assert.equal(frames,5);
    const out=run("chapter05","15-buzzdb.cpp",`
      BufferManager db;
      while(db.getNumPages()<10) db.extend();
      for(int i=0;i<10;i++)
        for(int j=0;j<10;j++) db.getPage(${order==="By page"?"i":"j"});`);
    assert.equal((out.match(/Loading page:/g)||[]).length,reads,order);
  }
});

test("BuzzDB v015, v031 and RMI use their own rules", {skip:!BUZZDB_ROOT}, () => {
  const buffer = run("chapter05","15-buzzdb.cpp",`
    BufferManager db;
    while (db.getNumPages() < 6) db.extend();
    for (int p : {0,1,2,3,4,0,5}) db.getPage(p);`);
  const reference = T.buffer("reference",5,T.examples.buffer.reference.ops);
  assert.deepEqual([...buffer.matchAll(/Evicting page (\d+)/g)].map(m=>+m[1]),
    reference.events.flatMap(e=>e.evicted===null?[]:[e.evicted]));
  assert.equal(buffer.match(/Loading page:/g).length,reference.reads);

  const hash = run("chapter08","31-buzzdb.cpp",`
    HashIndex idx;
    idx.insertOrUpdate(5,100);
    idx.insertOrUpdate(25,300);
    idx.insertOrUpdate(15,200);
    std::cout << idx.getValue(15) << " " << idx.rangeQuery(15,15).at(0);`,10);
  const state = T.hash("mismatch",10,T.examples.hash.mismatch.ops);
  assert.equal(hash,`${state.events.at(-1).value ?? -1} ${state.table[9].value}`);
  const reverse=run("chapter08","31-buzzdb.cpp",`
    HashIndex idx;
    for(int k:{15,25,5}) idx.insertOrUpdate(k,10*k+50);
    std::cout << idx.getValue(15) << " " << idx.rangeQuery(15,15).at(0);`,10);
  assert.equal(reverse,"200 200");
  const collision=run("chapter08","31-buzzdb.cpp",`
    HashIndex idx;
    for(int k:{0,15,30,45,60}) idx.insertOrUpdate(k,1);
    idx.print();`,15);
  assert.match(collision,/Position: 10, Key: 60, Value: 1/);

  const rmi = run("chapter10","z-learned-index-regression.cpp",`
    RMI index;
    index.root_model.intercept = 4;
    index.sub_models.resize(5);
    index.sub_models[4].slope = 1;
    index.sub_models[4].intercept = -4128;
    index.leaves.resize(5);
    for (int i=4128; i<=4286; ++i) index.leaves[4].emplace_back(i,"found");
    for (int key : {4281,4286}) {
      auto result = index.search(key);
      std::cout << "result: " << result << std::endl;
    }`);
  assert.deepEqual([...rmi.matchAll(/result: (.+)/g)].map(m=>m[1]),
    [4281,4286].map(k=>T.learned(k,0,5).buzz===undefined?"Key not found":"found"));
});

const X = require("../site/reader/experiments.js");
test("every experiment offers valid, distinct contrasts at reachable steps",()=>{
  for(const group of Object.values(X.examples)) for (const [name,e] of Object.entries(group)) {
    const defaults=X.initial(e);
    assert.ok(X.starters[name]?.length>=2,name);
    const example={...e,params:defaults}, end=X.steps(name,example), start=X.opening(name,example);
    assert.ok(Number.isInteger(start)&&start>=0&&start<end,name);
    const notes=Array.from({length:end+1},(_,i)=>e.render(defaults,i).note);
    assert.ok(notes.every(Boolean)&&new Set(notes).size>1,name);
    for(const [label,changes,position] of X.starters[name]) {
      const p={...defaults,...changes};
      for(const [key,value] of Object.entries(changes)) {
        const [, ,min,max]=e.inputs[key];
        assert.ok(Number.isInteger(value)&&min<=value&&value<=max,label);
      }
      assert.ok(!X.validate(p)&&!e.check?.(p),label);
      const end=X.steps(name,{...e,params:p}),at=position??end;
      assert.ok(at>=0&&at<=end,label);
      assert.notDeepEqual(e.render(p,at),e.render(defaults,position??X.steps(name,{...e,params:defaults})),label);
    }
  }
});
const R = require("../site/reader/rtree.js");
test("R-tree starter points fill and split the left leaf; queries see both copies",()=>{
  const first=R.build(R.demo.slice(0,7)).last.splits[0];
  assert.deepEqual(first.seeds,[0,2]);
  assert.equal(first.waste,25);
  assert.deepEqual(first.assignments[0].increases,[2,18]);
  assert.equal(first.assignments.at(-1).entry,5);
  assert.ok(first.assignments.at(-1).forced);
  const demo=R.build(R.demo);
  assert.deepEqual(R.windowQuery(demo.root,[1.5,1.5,4.5,4.5]).hits,[0]);
  const filled=R.build([...R.demo,[4,4]]);
  assert.deepEqual(filled.leaves.map(l=>l.entries.length),[6,5]);
  assert.equal(filled.last.path[0].costs[0].growth,0);
  const split=R.build([...R.demo,[4,4],[5,6]]);
  assert.deepEqual(split.last.splits[0].seeds,[6,7]);
  assert.deepEqual(split.leaves.map(l=>l.entries.length),[4,5,3]);
  const {root}=R.build([[3,3],[3,3],[6,7]]);
  assert.deepEqual(R.windowQuery(root,[3,3,3,3]).hits,[0,1]);
  assert.deepEqual(R.nearest(root,[3,3],2).hits,[0,1]);
  assert.deepEqual(R.nearest(R.build([]).root,[0,0],1).hits,[]);
});

test("the printed park is a reachable BuzzDB R-tree, including its internal branches",{skip:!BUZZDB_ROOT},()=>{
  const chapter=readFileSync(join(__dirname,"../chapters/chapter10/chapter.md"),"utf8");
  const order=chapter.match(/Insert the points in the order \x60([a-z ]+)\x60/)[1].split(" ");
  assert.deepEqual([...order].sort(),Object.keys(T.points));
  const out=run("chapter10","z-rtree.cpp",`
    RTree tree(4);
    ${order.map(id=>`tree.insertPoint({${T.points[id]}},'${id}');`).join("\n")}
    for(const auto& branch:tree.root->entries) {
      cout<<"branch:";
      for(const auto& leaf:branch.child->entries) {
        string ids;
        for(const auto& e:leaf.child->entries) ids+=char(e.id);
        sort(ids.begin(),ids.end());
        cout<<" "<<ids;
      }
      cout<<endl;
    }
    cout<<"matches:";
    for(int id:tree.windowQuery(Rect(4,1,9,4))) cout<<char(id);`);
  const branches=[...out.matchAll(/^branch: (.+)$/gm)].map(m=>m[1].split(" ").sort()).sort();
  assert.deepEqual(branches,Object.values(T.groups).map(ids=>ids.map(id=>T.leaves[id]).sort()).sort());
  const {x,y}=T.examples.special.window;
  assert.deepEqual([...out.match(/matches:(\w+)/)[1]].sort(),T.spatial(x,y).hits);
});

test("street directory candidates agree with the pinned R-tree", {skip:!BUZZDB_ROOT},()=>{
  const h={T,spatial:R,examples:T.examples.special};
  const {shops,plans}=require("../site/reader/activities.js")(10,h).Problem.run({},2).directory;
  const output=run("chapter10","z-rtree.cpp",`
    RTree tree(6);
    ${shops.map(({px,py},i)=>"tree.insertPoint({"+px+","+py+"},"+i+");").join("\n")}
    for(int id : tree.windowQuery(Rect(0,0,3,3))) cout << "candidate:" << id << endl;`);
  const ids=[...output.matchAll(/candidate:(\d+)/g)].map(m=>+m[1]);
  assert.deepEqual(ids,plans[1].ids);
  assert.equal(new Set(ids.map(i=>shops[i].page)).size,1);
});

test("pinned R-tree: boxes, leaf assignments and both searches after every insert",{skip:!BUZZDB_ROOT},()=>{
  const points=[...R.demo,[4,4],[5,6],[11,8],[3,3],
    ...Array.from({length:28},(_,i)=>[(i*7)%13,(i*i+3*i)%13])];
  const out=run("chapter10","z-rtree.cpp",`
    RTree tree(6);
    int id=0;
    for(Point p:vector<Point>{${points.map(xy=>"{"+xy+"}").join(",")}}){
      tree.insertPoint(p,id++);
      auto dump=[&](auto&& self,const Node* n)->void{
        cout<<"["<<n->nid<<",[";
        bool first=true;
        for(const auto& e:n->entries){
          if(!first) cout<<",";
          first=false;
          cout<<"["<<e.mbr.minX<<","<<e.mbr.minY<<","<<e.mbr.maxX<<","<<e.mbr.maxY<<",";
          if(n->isLeaf) cout<<e.id;
          else self(self,e.child);
          cout<<"]";
        }
        cout<<"]]";
      };
      cout<<"sample:[";
      dump(dump,tree.root);
      for(auto hits:{tree.windowQuery(Rect(4,3,8,8)),tree.kNearest({6,6},3),tree.windowQuery(Rect(1.5,1.5,4.5,4.5)),tree.windowQuery(Rect(5,6,6,7))}){
        cout<<",[";
        for(size_t i=0;i<hits.size();i++) cout<<(i?",":"")<<hits[i];
        cout<<"]";
      }
      cout<<"]"<<endl;
    }`);
  const samples=out.split("\n").filter(x=>x.startsWith("sample:")).map(x=>JSON.parse(x.slice(7)));
  const encode=n=>[n.id,n.entries.map(e=>[...e.box,n.leaf?e.id:encode(e)])];
  assert.equal(samples.length,points.length);
  const distances=ids=>ids.map(i=>(points[i][0]-6)**2+(points[i][1]-6)**2);
  samples.forEach(([expected,hits,nearest,demoHits,edgeHits],i)=>{
    const tree=R.build(points.slice(0,i+1));
    assert.deepEqual(encode(tree.root),expected,"insert "+i);
    assert.deepEqual(R.windowQuery(tree.root,[4,3,8,8]).hits,hits);
    assert.deepEqual(R.windowQuery(tree.root,[1.5,1.5,4.5,4.5]).hits,demoHits);
    assert.deepEqual(R.windowQuery(tree.root,[5,6,6,7]).hits,edgeHits);
    // The C++ priority queue does not specify the order of equal-distance nodes.
    assert.deepEqual(distances(R.nearest(tree.root,[6,6],3).hits),distances(nearest));
  });
  assert.ok(!R.build(points).root.entries[0].leaf);
});
const optFrame=(n,id,p={},step)=>{
  const e=X.examples["ch"+n][id], params={...X.initial(e),...p};
  return e.render(params,step??X.stages({...e,params}).length).rows;
};
test("optimization: enumerate both orientations and enforce preconditions",()=>{
  const chain=p=>optFrame(28,"chain",p).slice(-2).map(r=>Number(String(r[2]).replace(/[\[\]]/g,"")));
  for(const AB of [4,90]) for(const CD of [5,80]) for(const ABC of [1,80]) {
    const left=Math.min(ABC+Math.min(AB,90),70+Math.min(90,CD));
    assert.deepEqual(chain({AB,CD,ABC}),[left+10,Math.min(left,AB+CD)+10]);
  }
  assert.equal(optFrame(27,"qerror",{actual:0}).at(-1)[1],"[unbounded]");
  assert.equal(optFrame(29,"range",{index:0}).at(-1)[1],"[Table scan]");
  assert.equal(optFrame(29,"range",{pages:5,records:150,matches:4}).at(-1)[1],"[Table scan]");
  assert.deepEqual([0,1].map(required=>optFrame(30,"winner",{required}).at(-1)[2]),[70,75]);
  assert.equal(optFrame(31,"bloom").at(-1)[3],"[False positive]");
  assert.equal(optFrame(31,"bloom",{probe:1}).at(-1)[3],"[Absent]");
  assert.equal(optFrame(31,"lookup",{distinct:0}).at(-1)[1],"No");
});

test("optimization: v090 equality estimates and q-error",{skip:!BUZZDB_ROOT},()=>{
  const out=run("chapter27","90-buzzdb.cpp",`
    TransactionalStorageManager db;
    QueryOptimizer optimizer(db.catalog,db.page_manager);
    ColumnStats stats;
    stats.distinct_count=200;
    stats.mcv_counts={{"1",600000},{"2",150000},{"3",100000}};
    std::cout << "check:" << std::fixed << std::setprecision(2)
      << optimizer.estimateEqualityFilterRowsWithMcv(1500000,stats,Field(1)) << " "
      << optimizer.estimateEqualityFilterRowsWithMcv(1500000,stats,Field(4)) << " "
      << qError(1000000,10532) << " " << qError(0,0) << std::endl;`);
  const result=optFrame(27,"country").slice(-2).concat([optFrame(27,"qerror").at(-1),
    optFrame(27,"qerror",{actual:0,estimate:0}).at(-1)]);
  assert.deepEqual(out.match(/check:([0-9. ]+)/)[1].split(" ").map(Number),
    result.map(r=>Number(r[1].slice(1,-1))));
});

test("optimization: v091 and v093 connected subsets for a four-table chain",{skip:!BUZZDB_ROOT},()=>{
  for(const [v,method,candidates] of [[91,"chooseSelingerLeftDeepJoinOrder",12],[93,"chooseBushyJoinOrder",10]]) {
    const out=run("chapter28",v+"-buzzdb.cpp",`
      TransactionalStorageManager db;
      QueryOptimizer optimizer(db.catalog,db.page_manager);
      QueryComponents q;
      std::map<TableId,TableStats> stats;
      for(TableRefId r=1;r<=4;r++) {
        std::string name(1,'A'+r-1);
        q.table_refs.push_back({r,static_cast<TableId>(r),name,name});
        stats[r].row_count=100;
        stats[r].columns[0].distinct_count=100;
        if(r>1) q.joins.push_back({r,{r-1,0},{r,0}});
      }
      auto plan=optimizer.${method}(q,stats);
      std::cout << "check:" << plan.states_kept << " " << plan.candidates_considered << std::endl;`);
    // Four singleton scans, five intermediate groups, and the root.
    const groups=5+optFrame(28,"chain",{},2).length-1;
    assert.ok(out.includes("check:"+groups+" "+candidates),out);
  }
});

test("optimization: v097 range crossover and v099 physical costs",{skip:!BUZZDB_ROOT},()=>{
  const scans=run("chapter29","97-buzzdb.cpp",`
    TableStats s; s.row_count=2500000; s.page_count=50000;
    for(auto n:{100,399966,399967,1000000})
      std::cout << std::fixed << std::setprecision(2) << QueryOptimizer::rangeTableScanCost(s)
                << " " << QueryOptimizer::rangeIndexScanCost(n) << std::endl;
    s.row_count=2000; s.page_count=40;
    for(auto n:{125,286,287,500})
      std::cout << QueryOptimizer::rangeTableScanCost(s)
                << " " << QueryOptimizer::rangeIndexScanCost(n) << std::endl;`);
  const costs=rows=>rows.filter(r=>!Array.isArray(r)).map(r=>r.value);
  const expected=[100,399966,399967,1000000].flatMap(matches=>{
    const frame=optFrame(29,"range",{matches});
    assert.equal(frame.at(-1)[1],matches<=399966?"[Index scan]":"[Table scan]");
    return costs(frame);
  });
  for(const matches of [125,286,287,500]){
    const frame=optFrame(29,"range",{matches,records:2000,pages:40});
    assert.equal(frame.at(-1)[1],matches<=286?"[Index scan]":"[Table scan]");
    expected.push(...costs(frame));
  }
  assert.deepEqual(scans.split(/\s+/).map(Number),expected);
  const joins=run("chapter29","99-buzzdb.cpp",`
    using Q=QueryOptimizer;
    for(double n:{0.,3000.})
      std::cout << std::fixed << Q::nestedLoopJoinCost(200,2000000,200,2000000,n) << " "
        << Q::hashJoinCost(200,2000000,200,2000000,n) << " "
        << Q::indexNestedLoopJoinCost(200,200,n) << std::endl;`);
  assert.deepEqual(joins.split(/\s+/).map(Number),[0,3000].flatMap(output=>costs(optFrame(29,"methods",{output}))));
});

test("optimization: v103 memo alternatives and required order",{skip:!BUZZDB_ROOT},()=>{
  const out=run("chapter30","103-buzzdb.cpp",`
    Memo memo;
    using Op=MemoOpKind;
    memo.addGroup({1},Op::LogicalScan,{},"A");
    memo.addGroup({2},Op::LogicalScan,{},"B");
    memo.addGroup({3},Op::LogicalScan,{},"C");
    memo.addGroup({1,2},Op::LogicalEquiJoin,{1,2},"");
    memo.addGroup({1,2,3},Op::LogicalEquiJoin,{4,3},"");
    memo.addGroup({1,2,3},Op::LogicalProject,{5},"");
    memo.addExpressionToGroup(4,Op::LogicalEquiJoin,{2,1},"");
    memo.addExpressionToGroup(4,Op::HashJoin,{2,1},"");
    std::map<WinnerKey,int> costs;
    costs[{4,orderPropertyKey(std::nullopt)}]=70;
    costs[{4,orderPropertyKey(ColumnRef{1,0})}]=75;
    std::cout << memo.groupCount() << " " << memo.expressionCount() << " " << costs.size();`);
  const expressions=step=>optFrame(30,"memo",{},step).length+2;
  assert.deepEqual(out.split(" ").map(Number),[expressions(3),expressions(5),2]);
});

test("optimization: v104 actual filter order, probes and short circuits",{skip:!BUZZDB_ROOT},()=>{
  const out=run("chapter31","104-buzzdb.cpp",`
    for(int a=0;a<=2;a++) for(int b=0;b<=2;b++) {
      LookaheadInfoPassingManager m;
      auto& fs=m.filters_by_target[1];
      for(size_t i=0;i<2;i++) {
        LipRuntimeFilter f;
        f.source_column={1,i}; f.target_column={1,i};
        f.filter.add(Field(101));
        assert(f.filter.mayContain(Field(101)) && !f.filter.mayContain(Field(250)));
        fs.push_back(f);
      }
      for(int reject:{a,b,0,1,1,1,1,2}) {
        std::vector<std::unique_ptr<Field>> row;
        for(int j=1;j<=2;j++) row.push_back(std::make_unique<Field>(reject==j?250:101));
        m.mayPass(1,row);
        std::cout << fs.front().target_column.column_index+1;
        for(size_t j=0;j<=1;j++) for(auto& f:fs) if(f.target_column.column_index==j)
          std::cout << " " << f.rejected << "/" << f.probes;
        std::cout << std::endl;
      }
    }`);
  const results=[];
  for(let firstTest=0;firstTest<=2;firstTest++) for(let second=0;second<=2;second++) {
    for(const [,order,,a,b] of optFrame(31,"filters",{firstTest,second}).slice(1))
      results.push([order.replace("+","")[1],a,b].join(" "));
  }
  assert.deepEqual(out.split("\n"),results);
});

test("optimization: v105 lookup becomes a join and a filter",{skip:!BUZZDB_ROOT},()=>{
  const out=run("chapter31","105-buzzdb.cpp",`
    TransactionalStorageManager db;
    db.catalog.createTable("info_type",TableSchema{{{"id",INT},{"info",STRING}}});
    QueryComponents q;
    q.table_refs.push_back({1,1,"movie_info","mi"});
    q.udf_predicates.push_back({"info_type_name",{1,0},"release_dates"});
    auto rewritten=QueryRewriter(db.catalog).inlineScalarUdfs(std::move(q));
    std::cout << "check:" << rewritten.table_refs.back().alias << " " << rewritten.joins.size()
              << " " << rewritten.filters.size() << " " << rewritten.udf_predicates.size() << std::endl;`);
  assert.ok(out.includes("check:it_udf 1 1 0"),out);
});
test("v067 grants, v069 cycle, v078 ordering and v081 dependencies",{skip:!BUZZDB_ROOT},()=>{
  const grants=run("chapter21","67-buzzdb.cpp",`
    for(auto mode:{LockMode::S,LockMode::X})
      std::cout<<LockManager::compatible(LockMode::S,mode);`);
  assert.equal(grants,[0,1].map(write=>Number(X.examples.ch21.locks.render({write,abort:1},2).rows[2][2]==="+Held")).join(""));
  const cycle=run("chapter22","69-buzzdb.cpp",`
    DirectedGraph g;
    g.setOutgoingEdges(1,{2}); g.setOutgoingEdges(2,{3});
    std::cout << g.cycleFrom(1).size();
    g.setOutgoingEdges(3,{1});
    for(int n:g.cycleFrom(1))std::cout<<n;
    g.removeNode(3);
    std::cout << g.cycleFrom(1).size();`);
  assert.equal(cycle,"012310");
  checkVerdict(22, "two waits alone", Number(cycle[0]) > 0);
  const policy=run("chapter24","78-buzzdb.cpp",`
    TimestampOrderingPolicy policy;
    policy.txn_timestamps[1]=110;
    for(auto kind:{AccessType::Read,AccessType::Write}){
      for(uint64_t w:{105,110,115}){
        auto r=policy.beforeAccess({1,kind,{ConcurrencyControlResource::table(1)},{115,w}});
        std::cout<<"grant="<<r.granted<<":"<<r.detail<<"\\n";
      }
    }`);
  const expected=[0,1].flatMap(write=>[105,110,115].map(w=>
    X.examples.ch24.timestamp.render({ts:110,r:115,w,write},2).rows.at(-1)[1]==="+Grant"));
  const decisions=[...policy.matchAll(/grant=(\d):([^\n]*)/g)];
  assert.deepEqual(decisions.map(m=>!!+m[1]),expected);
  for(const [i,[,ok,detail]] of decisions.entries()){
    if(+ok)continue;
    const {note}=X.examples.ch24.timestamp.render({ts:110,r:115,w:[105,110,115][i%3],write:i>=3},2);
    assert.equal(note.match(/readTS|writeTS/)[0],detail.match(/readTS|writeTS/)[0]);
  }
  const serial=run("chapter25","81-buzzdb.cpp",`
    SerializationGraph g;
    g.addRWEdge(2,1,"1A");std::cout<<g.cycleFrom(2).size();
    g.addRWEdge(1,2,"1B");std::cout<<g.cycleFrom(2).size();`);
  assert.equal(serial,"03");
});
test("v081 discovers the same reader-to-writer edge in either order",{skip:!BUZZDB_ROOT},()=>{
  const out=run("chapter25","81-buzzdb.cpp",`
    VersionManager vm;
    auto table=vm.registerTable("employees",TableSchema{{{"name",STRING},{"department",STRING}}},"name");
    auto predicate=vm.makePredicate(table,{{"department","Sales"}});
    for(bool readFirst:{true,false}){
      SerializableSnapshotIsolationPolicy policy(vm);
      policy.begin(1);
      policy.begin(2);
      auto read=[&](){policy.recordPredicateRead(1,table,*predicate);};
      auto write=[&](){
        auto employee=std::make_unique<Tuple>();
        employee->addField(std::make_unique<Field>(std::string("Charlie")));
        employee->addField(std::make_unique<Field>(std::string("Sales")));
        policy.recordWrite(2,vm.keyFor(table,Field(std::string("Charlie"))),std::move(employee));
      };
      if(readFirst) read(); else write();
      std::cout<<"after first "<<policy.rw_graph.hasOutgoing(1)<<std::endl;
      if(readFirst) write(); else read();
      std::cout<<"after both "<<policy.rw_graph.hasOutgoing(1)<<policy.rw_graph.hasIncoming(2)<<std::endl;
    }`);
  assert.deepEqual(out.match(/^after .+$/gm),["after first 0","after both 11","after first 0","after both 11"]);
});
test("version reads include the boundary, not the preceding instant",()=>{
  const price=time=>X.examples.ch25.snapshot.render({time},3).rows[3].slice(1);
  assert.deepEqual(price(151),["Too new","Too new","+Visible"]);
  assert.deepEqual(price(152),["Too new","+Visible","-"]);
  assert.deepEqual(price(109),["Too new","Too new","Too new"]);
  assert.deepEqual(price(175),["+Visible","-","-"]);
});
test("transfer outcome, not partial v050 writes, agrees with the account oracle",{skip:!QUIZ_ORACLES},()=>{
  const transfer=quiz("transaction_trace");
  for (const commit of [0,1]){
    const q=transfer("1000,500","X:0:1:100:"+(commit?"C":"A"));
    const r=X.examples.ch16.transfer.render({commit,amount:100},3);
    assert.deepEqual(r.rows[2].slice(1).map(Number),[q.balance_0,q.balance_1,q.total_balance]);
  }
});
test("v053 rejects an empty selector; v057 forces the log prefix",{skip:!BUZZDB_ROOT},()=>{
  const root=run("chapter17","53-buzzdb.cpp",`
    for(std::string text:{"0","","1"}){
      std::istringstream input(text);
      try {std::cout<<RecoveryManager::readRoot(input);}
      catch (const std::runtime_error&){std::cout<<"x";}
    }`);
  assert.equal(root,"0x1");
  const wal=run("chapter18","57-buzzdb.cpp",`
    LogManager log;
    for(int i=0;i<95;i++){LogRecord rec(LogRecordType::BEGIN,i+1);log.append(rec);}
    for(int target:{80,95,95,80}){
      log.forceUpTo(target);std::cout<<"forced="<<log.getFlushedLSN()<<"\\n";
    }`);
  assert.deepEqual([...wal.matchAll(/forced=(\d+)/g)].map(m=>+m[1]),[1,2,3].map(i=>
    X.examples.ch18.wal.render({page:95,forced:80},i).rows[1][2]).concat(
      X.examples.ch18.wal.render({page:80,forced:95},2).rows[1][2]));
});
test("v061 compensation links, redo guards and v066 retained history",{skip:!BUZZDB_ROOT},()=>{
  const undo=run("chapter19","61-buzzdb.cpp",`
    LogManager log;
    BufferManager bm(log);
    RecoveryManager rm(bm,log);
    for(bool shared:{false,true}){
      std::vector<LogRecord> batch;
      using Type=LogRecordType;
      auto add=[&](Type kind,int page){
        batch.emplace_back(kind,4);
        batch.back().lsn=batch.size();
        batch.back().page_id=page;
        auto a=rm.analysisPass(batch);
        auto& t=a.active_transaction_table;
        std::cout<<"analysis=";
        if(t.empty()) std::cout<<"Removed";
        else std::cout<<(t.at(4).status==RecoveryAnalysis::TxnStatus::RUNNING?"Running":"Committing")
                      <<":"<<t.at(4).last_lsn;
        for(const auto& [page,lsn]:a.dirty_page_table) std::cout<<" "<<page<<":"<<lsn;
        std::cout<<std::endl;
      };
      add(Type::BEGIN,0);
      add(Type::UPDATE,1); add(Type::UPDATE,1);
      add(Type::INSERT,2); add(Type::DELETE,2);
      add(Type::UPDATE,shared?1:3); add(Type::UPDATE,shared?1:3);
      add(Type::COMMIT,0); add(Type::END,0);
    }
    LogRecord change(LogRecordType::INSERT,1);change.prev_lsn=120;
    auto clr=rm.makeClrRecord(1,200,change);
    std::cout<<"links="<<clr.prev_lsn<<":"<<clr.undo_next_lsn<<"\\n";
    std::vector<LogRecord> records;
    records.emplace_back(LogRecordType::INSERT,1);
    records.back().page_id=0; records.back().lsn=120;
    RecoveryAnalysis analysis;
    analysis.dirty_page_table[0]=130;
    rm.redoPass(records,analysis);
    analysis.dirty_page_table[0]=100;
    bm.getPage(0)->setPageLSN(120);
    rm.redoPass(records,analysis);`);
  assert.match(undo,/links=200:120/);
  const expected=[];
  for(const shared of [0,1]) for(let step=0;step<=8;step++){
    const [,,txn,pages,lsns]=X.examples.ch19.analysis.render({shared,finish:1},step).rows;
    const lsn=s=>["Begin","4A","4B","4C","4D","4E","4F","Commit"].indexOf(s)+1;
    let line=txn[1]+(txn[3]==="-"?"":":"+lsn(txn[3]));
    for(let i=1;i<pages.length;i++) if(pages[i]!=="-")
      line+=" "+["","1C","Holds","2C"].indexOf(pages[i])+":"+lsn(lsns[i]);
    expected.push(line);
  }
  assert.deepEqual([...undo.matchAll(/analysis=([^\n]+)/g)].map(m=>m[1]),expected);
  assert.match(undo,/skipped 1 by DPT/);
  assert.match(undo,/skipped 1 by pageLSN/);
  const retained=run("chapter20","66-buzzdb.cpp",`
    LogManager log; BufferManager bm(log); RecoveryManager rm(bm,log);
    RecoveryAnalysis a; a.dirty_page_table[10]=120; a.dirty_page_table[20]=130;
    a.active_transaction_table[2].last_lsn=130;
    MasterRecord m{150,81920};
    std::vector<LogRecord> records;
    records.emplace_back(LogRecordType::BEGIN_CHECKPOINT,0); records.back().lsn=150;
    for(int key:{10,20,30}){
      bool earlier=rm.needsRetainedLogForRecovery(m,records,a);
      std::cout<<"retain="<<earlier<<":"<<rm.minRecLSN(a)<<"\\n";
      a.dirty_page_table.erase(key);
    }`);
  assert.deepEqual([...retained.matchAll(/retain=(\d+:\d+)/g)].map(m=>m[1]),["1:120","1:130","0:0"]);
});
test("v035 revisits page zero after prefetching A",{skip:!BUZZDB_ROOT},()=>{
  const out=run("chapter11","35-buzzdb.cpp",`
    BufferManager bm;
    while (bm.getNumPages()<2) bm.extend();
    for(int i=0;i<2;i++){
      auto& p=bm.getPage(i);
      for(int j=0;j<4;j++){
        auto t=std::make_unique<Tuple>();
        t->addField(std::make_unique<Field>(i*2+j/2));
        t->addField(std::make_unique<Field>(100));
        t->addField(std::make_unique<Field>(132.04f));
        t->addField(std::make_unique<Field>("buzzdb"));
        p->addTuple(std::move(t));
      }
      p->deleteTuple(1-i); p->deleteTuple(3-i);
    }
    ScanOperator scan(bm);
    scan.open();
    for(int i=0;i<4&&scan.next();i++) {
      auto row=scan.getOutput();
      std::cout<<"row="<<row[0]->asInt()<<"\\n";
    }
    scan.close();`);
  const f=X.examples.ch11.cursor.render({empty:0},5);
  assert.deepEqual([...out.matchAll(/row=(\d+)/g)].map(m=>"ABCD"[+m[1]]),f.rows[4].slice(1,-1));
});
test("pipeline, parser and join cost models",{skip:!QUIZ_ORACLES},()=>{
  const query=quiz("query_pipeline"),parse=quiz("query_parse"),joinCost=quiz("join_cost");
  for(const either of [0,1])for(const [low,high] of [[2,7],[3,5],[0,9],[0,0]]){
    const keys=[1,3,5,3,7];
    const q=query("1:9;3:10;5:8;3:20;7:12",0,"gt",low,0,"lt",high,either?"OR":"AND",0,1);
    const f=X.examples.ch12.predicate.render({low,high,either},5);
    assert.deepEqual(f.rows.at(-1).slice(1).filter(v=>v!=="-").map(Number),q.matching_rows.map(i=>keys[i]));
    if(!either){
      const plan=X.examples.ch14.plan.render({low,high,attr:2},3);
      assert.equal(parse(plan.title).sum_attribute,2);
      assert.equal(plan.rows.at(-1).slice(1).reduce((a,b)=>a+(parseInt(b.slice(1))||0),0),q.sum_after_filter);
    }
  }
  const salaries=query("0:90000;1:75000;0:110000;1:85000;0:95000",1,"gt",0,0,"lt",2,"AND",0,1);
  assert.equal(salaries.sum_after_filter, X.examples.ch13.salary.render({raise:110000},5).rows[2].slice(1)
    .reduce((s,v)=>s+Number(v.replace(/\D/g,"")),0));
  const sort=quiz("external_sort");
  for(const buffers of [3,32,102]) {
    const r=sort(1000,buffers),s=sort(50000,buffers);
    for(const sorted of [0,1,2,3]){
      const result=X.examples.ch26.merge.render({left:1000,right:50000,buffers,sorted},3);
      const chargeR=sorted&1?0:r.total_io,chargeS=sorted&2?0:s.total_io;
      assert.deepEqual(result.rows[2].slice(1),[sorted&1?0:r.total_passes,sorted&2?0:s.total_passes]);
      assert.equal(result.rows[3][1],"["+(chargeR+chargeS+51000)+"]");
    }
    const c=joinCost(1000,50000,buffers);
    const f=X.examples.ch26.costs.render({left:1000,right:50000,buffers},4);
    assert.deepEqual(f.rows.slice(1).map(r=>r.value),
      [50001000,c.block_nested_loop_cost,c.reverse_block_nested_loop_cost,...c.partition_fits?[c.hash_join_cost]:[]]);
  }
});
for (const group of ["foundations","execution","recovery","concurrency","optimization"]) {
  X.register(require("../site/reader/"+group+".js"));
}

const practice=require("../site/reader/practice.js")({
  simulate:require("../site/reader/replacement.js").simulate,tree,search,recovery:X.examples.ch19
});
test("interval replay keeps the data frame across leaf changes and counts reads, not hits",()=>{
  const {steps,direct,batched}=practice.interval([..."ABCDABCDABCD"]);
  assert.deepEqual(direct,["Root","L1","A","B","C","L2","D","A","B","C","L3","D","A","B","C","D"]);
  assert.deepEqual(batched,["Root","L1","L2","L3","A","B","C","D"]);
  assert.deepEqual(steps.direct[7],{index:"L2",data:"A",page:"A",keys:[6],hit:false,reads:8});
  assert.deepEqual(steps.batched[4],{index:null,data:"A",page:"A",keys:[2,6,10],hit:false,reads:5});
  const grouped=practice.interval([..."AAAAAABBBCCD"]);
  const boundary=grouped.steps.direct.find(s=>s.keys[0]===5);
  assert.deepEqual(boundary,{index:"L2",data:"A",page:"A",keys:[5],hit:true,reads:4});
  assert.equal(grouped.steps.direct.at(-1).reads,8);
  assert.deepEqual(grouped.direct,["Root","L1","A","L2","B","L3","C","D"]);
  const reversed=practice.interval([..."DCBADCBADCBA"]);
  assert.deepEqual(reversed.batched.slice(4),["D","C","B","A"]);
});

test("practice: v033 range and separator predictions", {skip:!BUZZDB_ROOT},()=>{
  const native=snapshot("chapter09","33-buzzdb.cpp");
  const keys=Array.from({length:14},(_,i)=>i+1);
  const [shape,,returned]=native([8,...keys.flatMap(k=>[k,2,13])].join(" ")).at(-1);
  const range=practice.interval([..."ABCDABCDABCD"]);
  assert.equal(shape.length-1,3);
  assert.deepEqual(returned,range.keys);
  assert.deepEqual(shape,[range.separators,...range.leaves.map(leaf=>[leaf.keys])]);
  assert.equal(range.stop,14);
  assert.equal(range.direct.length,16);
  assert.equal(range.batched.length,8);
  assert.equal(practice.interval([..."AAABBBCCCDDD"]).direct.length,8);
  for(const [seq,cap] of [[[10,20,30,25],3],[[1,2,3,4,5],4],[keys.slice(0,10),3]]) {
    const [root]=native([cap,...seq.flatMap(k=>[k,0,999])].join(" ")).at(-1);
    const question=practice.treeQuestion({seq,cap,step:seq.length-1});
    assert.equal(question.answer,String(root[0][0]));
    assert.equal(practice.treeStats(seq,cap).cascade,root[1].length>1);
  }
});

test("practice: prediction choices include the replay result at each step",()=>{
  for(const {ops:seq} of treeExamples) for(let cap=2;cap<=5;cap++) for(let step=0;step<seq.length;step++) {
    const q=practice.treeQuestion({seq,cap,step});
    assert.ok(q.choices.includes(q.answer)&&q.choices.length>1);
  }
  for(const [name,e] of Object.entries(X.examples.ch19)) {
    for(const [,changes] of X.starters[name]) {
      const p={...X.initial(e),...changes};
      for(let step=0;step<X.steps(name,{...e,params:p});step++) {
        const q=practice.recoveryQuestion({name,p,step});
        assert.ok(q.choices.includes(q.answer),q.prompt);
      }
    }
  }
});

test("practice: v061 restart after a forced CLR but before flushing the seat", {skip:!BUZZDB_ROOT},()=>{
  const out=run("chapter19","61-buzzdb.cpp",`
    LogManager log; BufferManager bm(log); RecoveryManager rm(bm,log);
    using Type=LogRecordType;
    auto seat=bm.appendPage(1), hold=bm.appendPage(2);
    auto tuple=[](int n){
      auto t=std::make_unique<Tuple>();
      t->addField(std::make_unique<Field>(n));
      return t;
    };
    auto change=[&](int lsn,int txn,int table,int page,int slot,int prev) {
      LogRecord r(Type::UPDATE,txn,table,page,slot,tuple(11),tuple(22));
      log.next_lsn=lsn; r.prev_lsn=prev; log.append(r);
    };
    change(10,1,1,seat,0,0);
    change(20,1,2,hold,0,10);
    log.next_lsn=30;
    LogRecord commit(Type::COMMIT,1); commit.prev_lsn=20; log.append(commit);
    change(40,2,1,seat,1,0);
    log.forceUpTo(40);
    bm.getPage(seat)->putTupleAtSlot(0,tuple(22));
    bm.getPage(seat)->putTupleAtSlot(1,tuple(22));
    bm.getPage(seat)->setPageLSN(40);
    bm.flushPage(seat);
    auto records=log.readAll();
    rm.redoPass(records,rm.analysisPass(records));
    std::cout<<"first="<<bm.getPage(hold)->getPageLSN()<<"\\n";
    rm.appendRecoveryRecord(1,Type::END,30);
    auto abort=rm.appendRecoveryRecord(2,Type::ABORT,40);
    auto clr=rm.makeClrRecord(2,abort,records.back());
    log.append(clr);
    log.forceUpTo(clr.lsn);
    assert(bm.getPage(seat)->getPageLSN()==40 && clr.undo_next_lsn==0);
    // Restart from durable pages, without applying the pending compensation in memory.
    bm.pageMap.clear();
    auto second=log.readAll();
    auto analysis=rm.analysisPass(second);
    rm.redoPass(second,analysis);
    rm.undoPass(second,analysis);
    assert(bm.getPage(seat)->getTuple(1)->fields[0]->asInt()==11);
    assert(bm.getPage(seat)->getTuple(0)->fields[0]->asInt()==22);
    std::cout<<"second="<<bm.getPage(seat)->getPageLSN()<<"\\n";`);
  const {updates,second,pages}=practice.restart();
  assert.deepEqual([...out.matchAll(/(?:first|second)=(\d+)/g)].map(m=>+m[1]),[pages.Hold,pages.Seat]);
  assert.deepEqual([...out.matchAll(/REDO (UPDATE|CLR) log record/g)].map(m=>m[1]),["UPDATE","CLR"]);
  assert.deepEqual([...updates,...second].filter(x=>x.apply).map(x=>x.record),[20,43]);
  assert.match(out,/wrote 0 CLR/);
});

test("a one-page v044 scan advances past the first tuple before the first getOutput", {skip:!BUZZDB_ROOT},()=>{
  const out=run("chapter14","44-buzzdb.cpp",`
    BufferManager bm;
    if (bm.getNumPages()<1) bm.extend();
    auto& p=bm.getPage(0);
    for(int k : {1,3,5,3,7}) {
      auto t=std::make_unique<Tuple>();
      t->addField(std::make_unique<Field>(k));
      t->addField(std::make_unique<Field>(100));
      t->addField(std::make_unique<Field>(132.04f));
      t->addField(std::make_unique<Field>("buzzdb"));
      p->addTuple(std::move(t));
    }
    ScanOperator scan(bm);
    scan.open();
    while(scan.next()) {
      auto row=scan.getOutput();
      std::cout<<"row="<<row[0]->asInt()<<"\\n";
    }
    scan.close();`);
  const keys=[...out.matchAll(/row=(\d+)/g)].map(m=>Number(m[1]));
  const intended=optFrame(14,"plan",{low:0}), scanned=optFrame(14,"plan",{actual:1,low:0});
  assert.deepEqual(scanned[1].slice(1),keys);
  assert.deepEqual(intended[1].slice(1),[1,...keys]);
  assert.deepEqual(intended.at(-2),["Groups",1,3,5]);
  assert.deepEqual(scanned.at(-2),["Groups",3,5]);
});

test("operator inputs, stopping conditions and cost boundaries",()=>{
  assert.deepEqual(optFrame(12,"predicate",{low:6,high:2,either:1}).at(-1),["Output","+1","-","-","-","+7"]);
  const plan=X.examples.ch14.plan, versions=X.examples.ch24.versions, chain=X.examples.ch28.chain;
  assert.deepEqual([0,1,2].map(mode=>X.steps("plan",{...plan,params:{...X.initial(plan),mode}})),[1,2,3]);
  const redo=X.examples.ch19.redo;
  for(const [rec,length,decision] of [[0,1,"No dirty page entry"],[130,2,"Before recLSN"],[100,4,"Apply redo"]]) {
    const params={...X.initial(redo),rec};
    assert.equal(X.steps("redo",{...redo,params}),length);
    const result=redo.render(params,length);
    assert.equal(result.rows[3][1],"["+decision+"]");
    if(length<4) assert.deepEqual([result.rows[2][1],result.rows[4][1]],["-","-"]);
  }
  assert.deepEqual([120,105,90,89].map(time=>X.steps("versions",{...versions,params:{time}})),[1,2,3,3]);
  assert.match(chain.check({...X.initial(chain),AB:0}),/AB is empty/);
  assert.ok(!chain.check({...X.initial(chain),AB:0,ABC:0,ABCD:0}));
  assert.deepEqual([399966,399967].map(matches=>optFrame(29,"range",{matches}).at(-1)[1]),["[Index scan]","[Table scan]"]);
  assert.equal(optFrame(30,"winner",{sort:0,required:1}).at(-1)[1],"[Scan and sort]");
  const filters=X.examples.ch31.filters;
  assert.match(filters.render(X.initial(filters),8).note,/4\/6.*2\/7.*F1 goes first.*F2 rejects/);
  assert.match(filters.render({firstTest:1,second:0},2).note,/F2 has not yet been tried/);
});

test("in-text claims agree with the book's worked experiments", () => {
  const { simulate } = require("../site/reader/replacement.js");
  checkVerdict(3, "byte 3,072", X.pageRange(3072, 1, 1024).first === 3 && 3072 % 1024 === 0);
  checkVerdict(4, "offset of T2", page([null, null, 0, null], 10).slots[1].offset === 98);
  const buffer = T.buffer("reference", 5, [0,1,2,3,4,1,5].map(id => ["R", id]));
  checkVerdict(5, "evict page 1", buffer.events.at(-1).evicted === 1);
  checkVerdict(5, "read-only scan", buffer.writes > 0);
  const fifo = simulate([1,2,1,3], 2).at(-1).fifo;
  checkVerdict(6, "leave pages 1 and 3", fifo.includes(1) && fifo.includes(3));
  const linear = T.hash("linear", 12, [8,20,9].map(k => ["I", k, 1]));
  checkVerdict(8, "9 in slot 10", linear.events.at(-1).slot === 10);
  const mixed = T.hash("mismatch", 10, [["I",0,1],["I",10,1],["I",20,1],["G",20]]);
  assert.deepEqual(mixed.events.slice(0,3).map(e => e.slot), [0,1,4]);
  checkVerdict(8, "finds the third key", mixed.events.at(-1).result === "Found");
  const cursor = X.examples.ch11.cursor.render({empty: 1}, 5);
  checkVerdict(11, "now supplies C", cursor.rows[4][1] === "C");
  const booking = X.examples.ch16.booking.render({stop: 2}, 4);
  checkVerdict(16, "the booking rule", booking.rows[2][1] === "+Consistent");
  const shadow = X.examples.ch17.shadow.render({root: 0, newPage: 9}, 3);
  checkVerdict(17, "root file empty", shadow.rows.at(-1)[1] !== "Invalid root");
  const redo = X.examples.ch19.redo.render({record: 48, rec: 30, disk: 48}, 4);
  checkVerdict(19, "LSN 48", redo.rows[3][1] === "[Apply redo]");
  const order = X.examples.ch24.timestamp.render({ts: 12, r: 0, w: 15, write: 0}, 2);
  checkVerdict(24, "write timestamp 15", order.rows.at(-1)[1] === "+Grant");
  const range = optFrame(29, "range", {pages: 20, records: 1000, matches: 100, index: 1});
  checkVerdict(29, "100 estimated matches", range[2].value < range[1].value);
  const winner = optFrame(30, "winner", {plain: 18, sort: 9, ordered: 24, required: 1});
  checkVerdict(30, "plan costs 18", winner.at(-1)[1] === "[Ordered path]");
  const lookup = optFrame(31, "lookup", {distinct: 0, other: 0});
  checkVerdict(31, "two identical matches", lookup[3][1] === lookup[5][1]);
});

test("insertions, field lengths and exact fits in the in-text checks", {skip: !BUZZDB_ROOT}, () => {
  const amounts = run("chapter01", "03-buzzdb.cpp", `
    BuzzDB db; db.insert(7,12); db.insert(7,12);
    std::cout << db.index.at(7).size();`);
  checkVerdict(1, "two amounts", Number(amounts) === 2);
  const length = run("chapter02", "07-buzzdb.cpp", `
    std::cout << Field(std::string("42")).data_length;`);
  checkVerdict(2, "has length 3", Number(length) === 3);
  const admitted = run("chapter02", "10-buzzdb.cpp", `
    Page p; auto tuple=std::make_unique<Tuple>();
    tuple->addField(std::make_unique<Field>(std::string(PAGE_SIZE-1,'x')));
    assert(tuple->getSize()==PAGE_SIZE);
    std::cout << p.addTuple(std::move(tuple));`);
  checkVerdict(2, "rejects the tuple", admitted === "0");
  const total = run("chapter07", "24-buzzdb.cpp", `
    HashIndex index;
    for(int amount : {9,4,9}) index.insertOrUpdate(3,amount);
    std::cout << index.getValue(3);`);
  checkVerdict(7, "stores 22", Number(total) === 22);
});
test("each experiment reproduces its printed frames and accepts its input limits", () => {
  const labs=Object.keys(X.examples).map(k=>[({storage:"03",access:"07",columns:"15"})[k]||k.slice(2).padStart(2,"0"),k]);
  for (const [chapter,kind] of labs) {
    const md=readFileSync(join(__dirname,"../chapters/chapter"+chapter+"/chapter.md"),"utf8");
    const examples=X.examples[kind], seen=new Set();
    for(const [,type,id,step,body] of md.matchAll(/```(\w+) (\w+) (\d+)\n([\s\S]*?)```/g)) {
      assert.equal(type,kind.startsWith("ch")?"lab":kind);
      assert.ok(+step<=X.steps(id,{...examples[id],params:X.initial(examples[id])}));
      assert.deepEqual(X.snapshot(kind,id,+step),body.trim().split("\n"),id);
      seen.add(id);
    }
    assert.deepEqual(seen,new Set(Object.keys(examples)));
    for(const e of Object.values(examples)) {
      const initial=X.initial(e);
      assert.equal(X.validate(initial),"");
      const inputs=[initial,...Object.entries(e.inputs).flatMap(([key,opts])=>
        opts.slice(2,4).map(v=>({...initial,[key]:v})))];
      for(const params of inputs.filter(p=>!X.validate(p)&&!e.check?.(p))) {
        const stages=X.stages({...e,params});
        assert.ok(stages.length);
        for(let i=0;i<=stages.length;i++) {
          const result=e.render(params,i);
          assert.doesNotMatch(JSON.stringify(result),/NaN|undefined|Infinity|:null/);
        }
      }
    }
  }
});
test("binary page counts differ from v010 text",{skip:!QUIZ_ORACLES},()=>{
  const binary=quiz("serialization_layout");
  assert.equal(X.examples.ch2.encode.render({id:101},2).rows.at(-1).value,binary(4096,"4:6;4:4").serialized_bytes);
});
test("v003 sales and v010 page text match the original programs",{skip:!BUZZDB_ROOT},()=>{
  const sums=run("chapter01","03-buzzdb.cpp",`
    BuzzDB db;
    db.insert(101,50); db.insert(102,20); db.insert(101,30);
    db.insert(103,100); db.insert(102,15); db.insert(101,12);
    db.selectGroupBySum();`);
  const a=X.examples.ch1.sales;
  assert.deepEqual([...sums.matchAll(/sum: (\d+)/g)].map(m=>+m[1]),a.render(X.initial(a),6).rows.at(-1).slice(1).map(Number));
  const bytes=run("chapter02","10-buzzdb.cpp",`
    Page p;
    for(int id:{101,102}){
      auto t=std::make_unique<Tuple>();
      t->addField(std::make_unique<Field>(id));
      t->addField(std::make_unique<Field>(std::string(id==101?"Alice":"Bob")));
      p.addTuple(std::move(t));
    }
    p.write("student.dat");
    std::cout<<p.used_size<<" "<<std::ifstream("student.dat",std::ios::ate).tellg();`);
  assert.equal(bytes,"18 42");
});

test("page boundaries, elapsed times and access estimates agree with the cost oracles", {skip:!QUIZ_ORACLES},()=>{
  const storage=quiz("storage_layout"), access=quiz("access_path_cost");
  for (const size of [1024,4096]) for(const [offset,length] of [[0,1],[size-1,1],[size-1,2],[size,size],[3,17000]]) {
    const q=storage("page_range",size,offset,length,0);
    assert.deepEqual(X.pageRange(offset,length,size),{first:q.first_page,last:q.last_page,bytes:q.read_bytes});
  }
  for(const pages of [1,2,100]) {
    const e=X.examples.storage.disk;
    const times=e.render({...X.initial(e),pages},3).rows.slice(-2).map(x=>x.value);
    assert.deepEqual(times,[1,pages].map(count=>storage("storage_latency",pages,40000,count,12000000).total_ns/1e6));
  }
  for(const matches of [0,1,3,5,11]) {
    const q=access(11,3,matches,2);
    assert.deepEqual(X.estimate({records:11,per:3,matches,height:2}),
      {scan:q.heap_scan_pages,clustered:q.clustered_total_io,unclustered:q.unclustered_total_io});
  }
  assert.deepEqual(X.placement(101,3).rids,["P1:S0","P2:S0","P1:S1"]);
});

test("column reads, packed sizes, SIMD selections and tails match the quiz models",{skip:!QUIZ_ORACLES},()=>{
  const io=quiz("columnar_io"), extended=quiz("columnar_extended");
  for(const [first,last] of [[0,0],[0,1023],[1023,1024],[1024,1025],[0,499999]]) {
    const q=io(500000,8,4,4096,first,last);
    assert.deepEqual(X.columnIO({rows:500000,first,last}),{rowPages:q.row_scan_pages,filter:q.time_column_pages,
      measure:q.measure_column_pages,from:q.first_measure_page,to:q.last_measure_page,total:q.columnar_pages});
  }
  for(const [a,b,c] of [[2,1,4],[0,0,0],[255,0,1]]) {
    const f=X.examples.columns.delta.render({a,b,c},4);
    const q=extended("compression",f.rows[0].slice(1).join(","),"1,1,1,1","1:1",31,4,4);
    assert.equal(f.rows.at(-1).value,q.delta_packed_bytes);
  }
  for(const [low,high] of [[2,4],[2,5],[0,0],[5,6],[3,6]]) {
    const r=X.simd({low,high,tail:50});
    const q=extended("simd","1,2,3,4,5,6",r.temps.join(","),low,high,4);
    assert.deepEqual([r.mask,r.sum,r.count],[q.first_combined_mask_decimal,q.masked_sum,q.total_matches]);
  }
});

test("v014 file boundaries, v024 totals, column paging and bit order",{skip:!BUZZDB_ROOT},()=>{
  const f=run("chapter03","14-buzzdb.cpp",`
    StorageManager sm;
    while (sm.num_pages < 5) sm.extend();
    for (int id: {3,4}) { sm.load(id); std::cout << "end=" << sm.fileStream.tellg() << "\\n"; }`);
  assert.deepEqual([...f.matchAll(/end=(\d+)/g)].map(m=>+m[1]),[4096,5120]);
  const h=run("chapter07","24-buzzdb.cpp",`
    HashIndex idx;
    idx.insertOrUpdate(10,150); idx.insertOrUpdate(20,200); idx.insertOrUpdate(10,50);
    std::cout << idx.getValue(10) << " " << idx.getValue(20);`);
  assert.equal(h,"200 200");
  const c=run("chapter15","z-columnar.cpp",`
    std::vector<std::vector<int>> data(NUM_ROWS,std::vector<int>(NUM_COLS,0));
    for(int r:{1023,1024}) {data[r][FILTER_COLUMN]=81; data[r][AGGREGATE_COLUMN]=3;}
    storeData(data);
    int rows=0,filter=0,measure=0;
    auto a=queryRowStorage(rows);
    auto b=queryColumnarStorage(filter,measure);
    std::cout << rows << " " << filter << " " << measure << " " << a.second << " " << b;`);
  assert.equal(c.split("\n").at(-1),"3907 489 2 6 6");
  const packed=run("chapter15","z-columnar-compression.cpp",`
    for(int a=0;a<16;a++) for(int b=0;b<16;b++) std::cout << int(bitPack({a,b},4)[0]) << " ";`);
  assert.deepEqual(packed.split(" ").map(Number),Array.from({length:256},(_,i)=>{
    const row=X.examples.columns.bits.render({a:i>>4,b:i%16},2).rows.at(-1);
    return parseInt(row.slice(1).join("").replace(/\D/g,""),2);
  }));
});

test("NEON conversion gives full vectors and the tail different weights",{skip:!BUZZDB_ROOT||process.arch!=="arm64"},()=>{
  const result=run("chapter15","z-simd-simple.cpp",`
    SensorData data(8);
    for(int i=0;i<6;i++){data.timestamps[i]=i+1;data.temperatures[i]=10*(i+1);}
    for(int end:{1,2,3,4,5,6}) std::cout << queryAverageTemperatureSIMD(data,6,2,end) << " ";`);
  assert.deepEqual(result.split(" ").map(Number),[1,2,3,4,5,6].map(high=>X.simd({low:2,high,tail:50}).buzz));
});
