"use strict";

// The worked trace ships with the quiz oracle's v018 snapshots. Custom runs
// replay the same two policies locally. FIFO is the textbook arrival queue.
function simulate(trace, capacity, snapshots = null) {
  const fifo = [], lru = [], cold = [], hot = [];
  return trace.map((page, i) => {
    const fifoHit = fifo.includes(page);
    const fifoVictim = !fifoHit && fifo.length === capacity ? fifo.shift() : null;
    if (!fifoHit) fifo.push(page);
    const arrival = { fifo: [...fifo], fifo_hit: fifoHit, fifo_evicted: fifoVictim };
    if (snapshots) return { ...snapshots[i], ...arrival };

    const recent = lru.indexOf(page);
    if (recent !== -1) lru.splice(recent, 1);
    const lruVictim = lru.length === capacity ? lru.pop() : null;
    lru.unshift(page);

    const queue = cold.includes(page) ? cold : hot;
    const position = queue.indexOf(page);
    let victim = null;
    if (position !== -1) {
      queue.splice(position, 1);
      hot.unshift(page);
    } else {
      if (cold.length + hot.length === capacity) victim = cold.length ? cold.shift() : hot.pop();
      cold.push(page);
    }
    return {
      step: i + 1, page, ...arrival,
      lru: [...lru], lru_hit: recent !== -1, lru_evicted: lruVictim,
      twoq_fifo: [...cold], twoq_lru: [...hot], twoq_hit: position !== -1, twoq_evicted: victim,
    };
  });
}

function parseTrace(text) {
  const tokens = text.trim().split(/[\s,]+/).filter(Boolean);
  if (!tokens.length || tokens.length > 64) throw Error("Enter 1 to 64 page requests.");
  return tokens.map(token => {
    if (/^\d+$/.test(token) && Number(token) <= 65534) return Number(token);
    if (/^[a-z]\d{0,3}$/i.test(token)) return token.toUpperCase();
    throw Error("Use page numbers (0 to 65534) or labels such as A or P1, separated by commas or spaces.");
  });
}

function explain(events, step) {
  if (!step) return "All frames are empty. The first request will miss under all three policies.";
  const e = events[step - 1], previous = events[step - 2];
  const policies = { lru: "LRU", fifo: "FIFO", twoq: "2Q" };
  const missed = Object.keys(policies).filter(id => !e[id + "_hit"]);
  const page = `page ${e.page}`;
  if (missed.length && missed.length < 3) {
    const evictions = missed.map(id => events.slice(0, step - 1).findLast(row => row[id + "_evicted"] === e.page).step);
    const kept = Object.keys(policies).filter(id => e[id + "_hit"]).map(id => policies[id]).join(" and ");
    const when = new Set(evictions).size === 1 ? `at step ${evictions[0]}` : `at steps ${evictions.join(" and ")}, respectively`;
    const where = kept === "2Q" && previous.twoq_lru.includes(e.page) ? " in the hot queue" : "";
    return `${kept} kept ${page}${where}. ${missed.map(id => policies[id]).join(" and ")} evicted it ${when}.`;
  }
  if (e.twoq_hit) {
    return previous.twoq_fifo.includes(e.page)
      ? `This is the first hit on ${page} since its admission. 2Q moves it from the cold queue to the hot queue. FIFO leaves it in arrival order.`
      : `LRU and 2Q mark ${page} as most recently used. FIFO keeps its original position.`;
  }
  if (e.twoq_evicted === null) return `Each policy has a free frame. 2Q admits ${page} to the cold queue.`;
  if (!previous.twoq_fifo.length) return `The cold queue is empty. 2Q must evict its least recently used hot page, ${e.twoq_evicted}, to admit ${page}.`;
  if (e.fifo_evicted !== e.lru_evicted) return `FIFO evicts the earliest arrival, page ${e.fifo_evicted}. LRU evicts the page used least recently, page ${e.lru_evicted}.`;
  return `2Q replaces the oldest cold page, ${e.twoq_evicted}, with ${page}. No hot page leaves the pool.`;
}

// Textbook Clock is a separate example, not a policy in the v018 oracle.
function clockTrace(trace, capacity) {
  const frames = Array(capacity).fill(null), bits = Array(capacity).fill(0);
  let hand = 0;
  return trace.map(page => {
    const index = frames.indexOf(page);
    let victim = null;
    if (index >= 0) bits[index] = 1;
    else {
      while (bits[hand]) {
        bits[hand] = 0;
        hand = (hand + 1) % capacity;
      }
      victim = frames[hand];
      frames[hand] = page;
      bits[hand] = 1;
      hand = (hand + 1) % capacity;
    }
    return { frames: [...frames], bits: [...bits], hand, victim, hit: index >= 0 };
  });
}

function replacementExamples(oracle) {
  return {
    scan: oracle,
    sequential: { capacity: 4, trace: parseTrace("P1 P2 P3 P4 P5 P6 P7"), step: 4 },
    arrivals: { capacity: 4, trace: [1, 2, 3, 1, 4, 2, 5, 6], step: 6 },
    clock: { capacity: 4, trace: [1, 2, 3, 4, 5, 3, 6], step: 6, showClock: true },
    promotion: { capacity: 5, trace: parseTrace("A B C B A P1 P2 P3 P4 P5"), step: 3 },
    reuse: { capacity: 3, trace: parseTrace("A B A C D E A"), step: 6 },
    anomaly: { capacity: 3, trace: [1, 2, 3, 4, 1, 2, 5, 1, 2, 3, 4, 5], step: 11 },
  };
}

function mountSimulator(root) {
  const el = name => root.querySelector("#sim-" + name);
  const track = root.querySelector(".sim-track");
  const oracle = JSON.parse(el("oracle").textContent);
  const examples = replacementExamples(oracle);
  let preset, capacity, events, step, timer, clock, practice;
  const policies = [
    ["lru", "LRU", "ch6-lrupolicy-399-433"],
    ["fifo", "FIFO", "first-in-first-out"],
    ["twoq", "2Q", "ch6-twoqpolicy-438-483"],
  ];

  function policyRow([id, name, anchor]) {
    const current = events[step - 1];
    const hit = current?.[id + "_hit"];
    const victim = current?.[id + "_evicted"];
    const hits = events.slice(0, step).filter(e => e[id + "_hit"]).length;
    const onHit = id === "fifo" ? "Kept order"
      : id === "twoq" && hit && events[step - 2].twoq_fifo.includes(current.page) ? "Promoted" : "Most recent";

    function queue(label, pages = [], blanks = 0) {
      const boxes = pages.map(page =>
        `<span class="sim-page${page === current.page ? " sim-active" : ""}">${page}</span>`
      ).join("") + '<span class="sim-page sim-blank"></span>'.repeat(blanks);
      return `<div class="sim-queue"><small>${label}</small><div>${boxes || "&ndash;"}</div></div>`;
    }
    const free = Math.max(0, capacity - step + hits);
    const queues = id === "twoq"
      ? queue("Cold · FIFO", current?.twoq_fifo, free) + queue("Hot · LRU", current?.twoq_lru)
      : queue(id === "lru" ? "Most recent first" : "Oldest first", current?.[id], free);
    return renderRow(name, anchor, queues, hits, hit, victim, onHit);
  }

  function renderRow(name, anchor, queues, hits, hit, victim, onHit) {
    const rate = step ? Math.round(100 * hits / step) : 0;
    const state = !step ? "empty" : hit ? "hit" : "miss";
    const detail = !step ? "" : hit ? onHit : victim === null ? "Free frame" : `Evicted ${victim}`;
    return `<div class="sim-grid sim-row sim-${state}" role="group" aria-label="${name}">
      <a class="sim-name" href="#${anchor}">${name}</a>
      <div class="sim-queues">${queues}</div>
      <div class="sim-result">${!step ? "&ndash;" : hit ? "Hit" : "Miss"}<small>${detail}</small></div>
      <span class="sim-stat">${hits}<small> hits</small></span>
      <span class="sim-stat">${step - hits}<small> misses</small></span>
      <div class="sim-rate">${step ? rate + "%" : "&ndash;"}<small> hit rate</small><div><div style="width:${rate}%"></div></div></div>
    </div>`;
  }

  function revealRequest() {
    const target = track.querySelector('[aria-current]') || track.querySelector("button");
    const offset = target.offsetLeft - track.scrollLeft;
    if (offset < 0 || offset + target.offsetWidth > track.clientWidth) {
      track.scrollLeft = target.offsetLeft - track.clientWidth / 2;
    }
  }

  function clockRow() {
    const state = clock[step - 1];
    const hand = state?.hand ?? 0;
    const frames = Array.from({ length: capacity }, (_, i) => {
      const page = state?.frames[i];
      const active = page != null && page === events[step - 1].page;
      return `<div class="sim-queue"><small>F${i + 1}${i === hand ? " (hand)" : ""}</small>
        <div><span class="sim-page${active ? " sim-active" : ""}">${page ?? "&ndash;"}</span></div>
        <small>R=${state?.bits[i] ?? 0}</small></div>`;
    }).join("");
    const hits = clock.slice(0, step).filter(e => e.hit).length;
    el("explanation").textContent = `The hand points to F${hand + 1}. ` +
      (state?.bits[hand] ? "On a miss, clear its bit and advance." : "The next miss will use this frame.");
    return renderRow("Clock", "clock-replacement", frames, hits, state?.hit, state?.victim, "Set R to 1");
  }

  function show(position) {
    step = position;
    if (step === events.length) pause();
    el("start").disabled = el("back").disabled = !step;
    el("end").disabled = el("next").disabled = step === events.length;
    el("position").innerHTML = `<span>Step </span>${step} of ${events.length}`;
    track.querySelectorAll("button").forEach((button, i) => {
      button.classList.toggle("sim-past", i + 1 < step);
      if (i + 1 === step) button.setAttribute("aria-current", "step");
      else button.removeAttribute("aria-current");
    });
    revealRequest();
    el("policies").innerHTML = (clock ? clockRow() : "") + policies.map(policyRow).join("");
    practice?.refresh();
    if (clock) return;
    if (preset==="anomaly" && step===events.length && (capacity===3 || capacity===4)) {
      const misses=n=>simulate(examples.anomaly.trace,n).filter(e=>!e.fifo_hit).length;
      el("explanation").textContent =
        `With three frames FIFO still has page 5. With four it evicted 5 to admit 4 at step 11. `+
        `The final request for 5 makes the miss counts ${misses(3)} and ${misses(4)}, respectively.`;
    } else el("explanation").textContent = explain(events, step);
  }

  function reset(name, frames, position) {
    pause();
    preset = el("preset").value = name;
    capacity = frames;
    el("count").textContent = frames;
    el("less").disabled = frames === 1;
    el("more").disabled = frames === 8;
    const { trace } = examples[name];
    clock = examples[name].showClock ? clockTrace(trace, frames) : null;
    events = simulate(trace, frames, name === "scan" && frames === oracle.capacity ? oracle.events : null);
    const phases = name === "scan" ? [["Warm-up", 10], ["Sequential scan", 10], ["Return", 5]] : [["Page requests", trace.length]];
    root.style.setProperty("--digits", Math.max(2, ...trace.map(page => String(page).length)));
    track.style.setProperty("--steps", trace.length);
    track.innerHTML = phases.map(([label, span]) =>
      `<span style="grid-column:span ${span}">${label}</span>`
    ).join("") + events.map(e =>
      `<button data-step="${e.step}" title="Step ${e.step}: page ${e.page}" aria-label="Step ${e.step}: page ${e.page}">${e.page}</button>`
    ).join("");
    show(position);
  }

  function pause() {
    clearInterval(timer);
    timer = null;
    el("play").classList.remove("sim-playing");
    el("play").title = "Play";
    el("play").setAttribute("aria-label", "Play");
  }

  function play() {
    if (step === events.length) show(0);
    el("play").classList.add("sim-playing");
    el("play").title = "Pause";
    el("play").setAttribute("aria-label", "Pause");
    timer = setInterval(() => show(step + 1), Number(el("speed").value));
  }

  root.addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.id === "sim-play") return timer ? pause() : play();
    if (button.dataset.preset) {
      const {preset,at,frames}=button.dataset;
      return loadExample(preset,at && Number(at),frames && Number(frames));
    }
    pause();
    if (button.dataset.step) show(Number(button.dataset.step));
    switch (button.id) {
      case "sim-start": show(0); break;
      case "sim-back": show(step - 1); break;
      case "sim-next": show(step + 1); break;
      case "sim-end": show(events.length); break;
      case "sim-less": reset(preset, capacity - 1, step); break;
      case "sim-more": reset(preset, capacity + 1, step); break;
      case "sim-edit": edit(el("editor").hidden); break;
      case "sim-cancel": edit(false); break;
    }
  });
  el("speed").onchange = () => { if (timer) { pause(); play(); } };
  window.addEventListener("pagehide", pause);

  function edit(open) {
    el("editor").hidden = !open;
    el("edit").setAttribute("aria-expanded", String(open));
    el("error").textContent = "";
    if (open) {
      el("sequence").value = examples[preset].trace.join(" ");
      el("sequence").select();
    } else {
      el("preset").value = preset;
      el("edit").focus({ preventScroll: true });
    }
  }
  function loadExample(name, position, frames) {
    el("editor").hidden = true;
    el("edit").setAttribute("aria-expanded", "false");
    el("error").textContent = "";
    const example = examples[name];
    reset(name, frames ?? example.capacity, position ?? example.step ?? (name === "scan" ? 22 : example.trace.length));
  }
  el("preset").onchange = event => {
    pause();
    if (event.target.value === "custom") return edit(true);
    loadExample(event.target.value);
  };
  for (const link of document.querySelectorAll('a[data-example][href="#replacement-simulator"]')) {
    link.onclick = () => {
      loadExample(link.dataset.example, Number(link.dataset.step));
      el("preset").focus({preventScroll:true});
    };
  }
  el("sequence").onkeydown = event => { if (event.key === "Escape") edit(false); };
  el("editor").onsubmit = event => {
    event.preventDefault();
    let trace;
    try { trace = parseTrace(el("sequence").value); }
    catch (error) {
      el("error").textContent = error.message;
      el("sequence").focus();
      return;
    }
    examples.custom = { trace, showClock: !!clock };
    reset("custom", capacity, trace.length);
    edit(false);
  };

  root.hidden = false;
  loadExample("scan");
  practice=mountPractice(root,6,{simulate,parseTrace,pause,
    state:()=>({name:preset,cap:capacity,step,seq:examples[preset].trace,clock:!!clock}),
    restore(s) {
      if(typeof s.name!=="string" || (!Object.hasOwn(examples,s.name) && s.name!=="custom")) throw Error();
      const seq=s.name==="custom"?parseTrace(s.seq.join(" ")):examples[s.name].trace;
      if(!Number.isInteger(s.cap)||s.cap<1||s.cap>8||!Number.isInteger(s.step)||s.step<0||s.step>seq.length) throw Error();
      if(s.name==="custom") examples.custom={trace:seq,showClock:!!s.clock};
      loadExample(s.name,s.step,s.cap);
    },
    advance:()=>show(step+1)
  });
  new ResizeObserver(revealRequest).observe(track);
}

if (typeof module !== "undefined") module.exports = { simulate, parseTrace, explain, clockTrace, replacementExamples };
else mountSimulator(document.getElementById("replacement-simulator"));
