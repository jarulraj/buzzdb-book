// node --test tests/replacement.test.cjs
// Set BUZZDB_BUFFER_ORACLE to a compiled buffer_compare_oracle to check more traces.
const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { simulate, parseTrace, explain, clockTrace, replacementExamples } = require("../site/reader/replacement.js");
const example = require("../site/reader/replacement-oracle.json");
const presets = replacementExamples(example);

test("Chapter 6 diagrams agree with each replay step, queue order and victim", () => {
  const chapter = readFileSync(join(__dirname, "../chapters/chapter06/chapter.md"), "utf8");
  const diagrams = [...chapter.matchAll(/```replacement ([a-z]+) (\d+)\n([\s\S]*?)```/g)];
  assert.equal(diagrams.length, 9);
  for (const [, name, position, body] of diagrams) {
    const { trace, capacity, events, showClock } = presets[name];
    const lines = body.trim().split("\n");
    if (showClock) {
      const steps = clockTrace(trace, capacity);
      const { frames, bits, hand } = steps[position - 1];
      assert.deepEqual(lines, [`Hand: F${hand + 1}`,
        ...frames.map((p, i) => `F${i+1}: page ${p}, R=${bits[i]}`)]);
      assert.equal(steps[position].victim, 2);
      assert.equal(steps[position].hand, 2);
      continue;
    }
    const replay = simulate(trace, capacity, events);
    const headers = lines.shift().split(" | ");
    assert.ok(lines.some(line => line.startsWith(position + " | ")));
    for (const line of lines) {
      const [step, page, ...cells] = line.split(" | ");
      const e = replay[Number(step) - 1];
      assert.equal(String(e.page), page);
      const queue = pages => "[" + pages.join(" ") + "]";
      const result = id => e[id + "_hit"] ? "Hit" : e[id + "_evicted"] === null ? "Miss" : "Miss, out " + e[id + "_evicted"];
      if (headers.length === 4) {
        const id = headers[2].split(" ")[0].toLowerCase();
        assert.deepEqual(cells, [queue(e[id]), result(id)]);
      } else if (headers.length === 5) {
        const previous = replay[e.step - 2];
        const action = e.twoq_hit ? "Promote " + page : e.twoq_evicted === null ? "Admit " + page :
          `Evict ${e.twoq_evicted} (${previous.twoq_fifo.includes(e.twoq_evicted) ? "cold" : "hot"})`;
        assert.deepEqual(cells, [queue(e.twoq_fifo), queue(e.twoq_lru), action]);
      } else {
        assert.deepEqual(cells, [queue(e.lru), result("lru"), queue(e.twoq_fifo), queue(e.twoq_lru), result("twoq")]);
      }
    }
  }
});

function checkReplay({ trace, capacity, events }) {
  const replay = simulate(trace, capacity);
  assert.deepEqual(replay.map(({ fifo, fifo_hit, fifo_evicted, ...native }) => native), events);
  assert.deepEqual(simulate(trace, capacity, events), replay);
  for (const { step } of replay) assert.ok(explain(replay, step));
}

test("v018 example: reproduce every oracle hit, eviction and queue position", () => {
  checkReplay(example);
  const events = simulate(example.trace, example.capacity);
  assert.deepEqual(["lru", "fifo", "twoq"].map(k => events.filter(e => e[k + "_hit"]).length), [5, 5, 9]);
  assert.match(explain(events, 22), /LRU and FIFO evicted it at step 12/);
});

test("promotion counts hits since admission, not references since the trace began",()=>{
  assert.match(explain(simulate(["A","B","A","A"],1),4), /first hit on page A since its admission/);
});

test("a FIFO hit preserves arrival order even when LRU changes the victim", () => {
  const events = simulate([0, 1, 0, 2], 2);
  assert.deepEqual(events[2].fifo, [0, 1]);
  assert.equal(events[3].fifo_evicted, 0);
  assert.equal(events[3].lru_evicted, 1);
  assert.equal(events[3].twoq_evicted, 1);
});

test("FIFO anomaly: adding a fourth frame increases misses", () => {
  const {trace,step} = replacementExamples({}).anomaly;
  assert.equal(step,trace.length-1);
  assert.equal(simulate(trace,4)[step-1].fifo_evicted,5);
  assert.equal(simulate(trace,3)[step].fifo_hit,true);
  assert.equal(simulate(trace,4)[step].fifo_hit,false);
  const misses = n => simulate(trace, n).filter(e => !e.fifo_hit).length;
  assert.equal(misses(3), 9);
  assert.equal(misses(4), 10);
});

test("chapter exercise, one-frame hot eviction, and custom inputs", () => {
  const trace = parseTrace("A B A C D E A");
  const last = simulate(trace, 3).at(-1);
  assert.equal(last.twoq_hit, true);
  assert.equal(last.fifo_hit, false);
  assert.equal(last.lru_hit, false);
  assert.equal(simulate([0, 0, 1], 1)[2].twoq_evicted, 0);
  assert.deepEqual(parseTrace("0, 01 p2, A 65534"), [0, 1, "P2", "A", 65534]);
  for (const input of ["", ",", "-1", "<b>", "65535", "1 ".repeat(65)]) {
    assert.throws(() => parseTrace(input));
  }
});

const oracle = process.env.BUZZDB_BUFFER_ORACLE;
test("practice: predict the next request and charge the directory scans against v018", {skip:!oracle},()=>{
  const practice=require("../site/reader/practice.js")({simulate});
  for(const seq of [[..."DDABCD"],[..."DABCD"]]) {
    const ids=[...new Set(seq)];
    const {events}=JSON.parse(execFileSync(oracle,["3",seq.map(x=>ids.indexOf(x)).join(",")]));
    for(const id of ["lru","twoq"]) {
      const {misses,writes}=practice.policies(seq,3,id);
      assert.equal(misses,events.filter(e=>!e[id+"_hit"]).length);
      assert.equal(writes,events.filter(e=>e[id+"_evicted"]!==null).length);
    }
    for(let step=0;step<seq.length;step++) {
      const q=practice.bufferQuestion({seq,step,cap:3});
      if(q.prompt.includes("FIFO")) {
        const fifo=simulate(seq,3)[step];
        assert.equal(q.answer,fifo.fifo_hit?"Hit":fifo.fifo_evicted===null?"Use a free frame":"Evict "+fifo.fifo_evicted);
        continue;
      }
      const id=q.prompt.includes("LRU")?"lru":"twoq";
      const e=events[step],victim=e[id+"_evicted"];
      assert.equal(q.answer,e[id+"_hit"]?"Hit":victim===null?"Use a free frame":"Evict "+ids[victim]);
      assert.ok(q.choices.includes(q.answer));
    }
  }
});
test("compare local replay with the native quiz oracle", { skip: !oracle }, () => {
  const native = (n, trace) => JSON.parse(execFileSync(oracle, [String(n), trace.join(",")], { encoding: "utf8" }));
  assert.deepEqual(native(example.capacity, example.trace), example);
  for (const { capacity, trace } of Object.values(presets)) {
    // The native oracle accepts numeric IDs only. Preserve page identity for A, B, P1, ...
    const ids = [...new Set(trace)];
    checkReplay(native(capacity, trace.map(p => ids.indexOf(p))));
  }
  for (let n = 1; n <= 8; n++) {
    const warm = Array.from({ length: n }, (_, i) => i);
    const trace = [...warm, ...warm, 65534, 0, 0];
    let seed = n;
    while (trace.length < 64) {
      seed = seed * 16807 % 2147483647;
      trace.push(seed % (n + 3));
    }
    checkReplay(native(n, trace));
  }
});
