"use strict";

(() => {
  const lab = document.querySelector(".lab");
  const el = id => lab.querySelector("#" + id);
  const T = typeof TraceLabs==="undefined"?TraceModels:TraceLabs;
  const kind = lab.dataset.chapter || (lab.id === "index-explorer" ? "special" : lab.id.replace(/-explorer$/, ""));
  const examples = kind==="special" ? {
    spatial:{label:"R-tree · BuzzDB points",rt:true,ops:SpatialIndex.demo,step:6},
    split:{label:"R-tree · split an existing leaf",rt:true,ops:[...SpatialIndex.demo,[4,4],[5,6]],step:11},
    empty:{label:"R-tree · empty",rt:true,ops:[]},
    ...T.examples.special
  } : T.examples[kind];
  const picker = el("lab-example"), form = el("trace-form"), scene = el("trace-scene");
  const track = el("trace-ops"), progress = el("lab-progress"), play = el("lab-play");
  let name, example, step, timer, spatial, practice;
  const bar=document.createElement("div");
  bar.className="lab-suggestions";
  form.after(bar);
  function suggest(label,run) {
    if (!bar.childNodes.length) bar.append("Try");
    const b=document.createElement("button");
    b.type="button";
    b.textContent=label;
    b.onclick=()=>{pause();run();};
    bar.append(b);
  }
  function request(op,key) {
    suggest(T.operation(op)+" "+key,()=>{
      const f=form.elements;
      f.op.value=op;
      f.op.onchange();
      f.key.value=key;
      if (op==="I") f.amount.value=1;
      form.requestSubmit();
    });
  }

  function note(message, href, text) {
    el("lab-note").textContent = message;
    el("lab-source").href = "#" + href;
    el("lab-source").querySelector("span").textContent = text;
  }

  function heading(left,right) {
    return `<div class="lab-heading"><strong>${left}</strong><span>${right}</span></div>`;
  }
  function cell(top, value, bottom, style="") {
    return `<div class="tr-cell ${style}"><small>${top}</small><b>${value}</b><small>${bottom}</small></div>`;
  }
  function strip(cells) {
    return `<div class="tr-strip" style="--count:${cells.length}">${cells.join("")}</div>`;
  }

  function showHash(ops) {
    const { table, events } = T.hash(name,example.capacity,ops);
    const last = events.at(-1), path = last?.path ?? [];
    const probed = table.map((entry,i) => {
      const focus = i === (last?.slot >= 0 ? last.slot : path.at(-1));
      return cell(i, !entry ? "–" : entry.deleted ? "×" : entry.key,
        !entry ? "" : entry.deleted ? "deleted" : "=" + entry.value,
        focus ? "focus" : path.includes(i) ? "visited" : "");
    });
    const count = table.filter(t=>t && !t.deleted).length;
    const keys = table.filter(t=>t && !t.deleted).map(t=>t.key);
    const key=keys[0]??4;
    let other=key%table.length;
    while (keys.includes(other)) other+=table.length;
    if (step<40) {
      request("I",other);
      if (keys.length) request("G",keys.at(-1));
      if (keys.length) request(name==="tombstone"?"D":"I",key);
    }
    const rows = events.slice(-4).reverse().map(e => `<div class="tr-log">
      <b>${T.operation(e.op)} ${e.key}</b><span>${e.path.join(" → ")}</span>
      <span>${e.result}${e.slot < 0 ? "" : " · " + e.slot}</span></div>`);
    scene.innerHTML = heading("Slot, key and value",`${count} of ${table.length} occupied`) +
      strip(probed) + (rows.length ? heading("Probe sequence","Most recent first")+rows.join("") : "");
    const source = {
      mismatch:["ch8-hashindex-519-561","v031"],
      linear:["ch8-hashindex-insertorupdate-515-536","v025 insert"],
      quadratic:["linear-and-quadratic-probes","Quadratic model"],
      tombstone:["deletion","Deletion model"]
    }[name];
    let message = {linear:"Linear probing advances one slot at a time.",
      quadratic:"Offsets are squares measured from the home slot. Both operations use the same rule here.",
      mismatch:"v031 inserts quadratically but looks up linearly.",
      tombstone:"A deleted slot does not end a search. In this model an update replaces the value."}[name];
    if (last?.result === "Inserted") {
      const collision=path.length>1 ? `Slot ${path[0]} was occupied. ` : "";
      const rule=name==="quadratic" ? " Unlike v031, this model also searches by squares." : "";
      message=collision+`Key ${last.key} occupies slot ${last.slot} after ${path.length} probe${path.length===1?"":"s"}.`+rule;
    } else if (last?.result === "Not found" && table.some(t=>t?.key === last.key && !t.deleted))
      message = `The search stopped at slot ${path.at(-1)}. Key ${last.key} is in slot ${table.findIndex(t=>t?.key===last.key)}. Insertion and lookup use different probes.`;
    else if (last?.result === "No slot on path")
      message = "The next probe would return to the home slot. No slot on this path is vacant.";
    else if (last?.result === "Updated")
      message = name==="tombstone"?
        `Slot ${last.slot} already holds key ${last.key}. This model replaces its value with ${last.value} instead of adding to it.`:
        `The key already occupied slot ${last.slot}. Adding the new amount gives ${last.value}.`;
    else if (last?.result === "Deleted")
      message=`Slot ${last.slot} is marked deleted. A search that stopped there could miss a key farther along the path.`;
    else if (last?.result === "Not found")
      message=!table[path.at(-1)] ? `Slot ${path.at(-1)} has never been used. There is no reason to look beyond it for ${last.key}.` :
        `The probe sequence returned to its starting point without finding ${last.key}.`;
    else if (last?.op === "G" && last.result === "Found")
      message = `The search returned ${last.value} from slot ${last.slot} after ${path.length} probe${path.length===1?"":"s"}.`;
    note(message,...source);
  }

  function showBuffer(ops) {
    const { frames, recent, events, reads, writes } = T.buffer(name,example.capacity,ops);
    if (step<40) {
      const pages=frames.filter(Boolean);
      const held=pages.find(f=>f.pins);
      let next=0;
      while (pages.some(f=>f.page===next)) next++;
      if (name==="pins") {
        if (held) request("U",held.page);
        request("W",pages[0]?.page??next);
      } else if (recent.length) request("R",recent.at(-1));
      request("R",next);
    }
    const last = events.at(-1);
    let state, message;
    if (name === "pins") {
      state = frames.map((f,i)=>cell("Frame "+i, f ? "Page "+f.page : "–",
        !f ? "Free" : `${f.pins} pin${f.pins===1?"":"s"} · ${f.dirty?"dirty":"clean"}`,
        f?.dirty ? "warn" : last?.frame === i ? "visited" : ""));
      message = "A read or write takes a pin. Only an unpinned frame may be replaced.";
      if (last?.result === "All pinned") message = "All frames are pinned. The request failed without a read or write.";
      if (last?.result === "Not pinned") message = `No pin on page ${last.page} can be released.`;
      if (last?.result === "Unpin") message = frames[last.frame].pins
        ? `Page ${last.page} is still pinned. It cannot yet be replaced.` : `Page ${last.page} may now be replaced.`;
      if (last?.result === "Hit" || last?.result === "Miss") {
        const f=frames[last.frame];
        message=`${last.hit?"No read is needed.":"The manager reads page "+last.page+"."} Frame ${last.frame} now has ${f.pins} pin${f.pins===1?"":"s"}. `+
          (last.op==="W"?"The page is now dirty. The copy on disk has not changed.":"The page cannot be replaced until the last pin is released.");
      }
    } else {
      state = frames.map((_,i)=>cell("Rank "+(i+1), i < recent.length ? "Page "+recent[i] : "–",
        i >= recent.length ? "Free" : !i ? "Most recent" : i===recent.length-1 ? "Least recent" : "", !i && last ? "visited":""));
      message = !last ? "The list is empty. The first request requires a read."
        : last.hit ? `Page ${last.page} is already in memory. Its entry comes first in the list. The page stays in its frame.`
        : `The manager reads page ${last.page} into a free frame. No page need be written.`;
    }
    if (last?.evicted != null) message = name!=="pins"?
      `Page ${last.evicted} was used least recently. v015 writes it before reading page ${last.page}, even in this read-only trace.`:
      `Page ${last.evicted} is unpinned and ${last.writeback?"dirty. The manager writes it":"clean. The manager discards it"} before reading page ${last.page}.`;
    const title = name === "pins" ? "Pin and dirty-bit model" : "v015 · recency list";
    const rows = events.slice(-4).reverse().map(e=>`<div class="tr-log"><b>${T.operation(e.op)} ${e.page}</b>
      <span>${e.result}</span><span>${e.evicted != null ? "Evict "+e.evicted+(e.writeback?" · write":"") : ""}</span></div>`);
    scene.innerHTML = heading(title,`Reads: ${reads} · Writes: ${writes}`) + strip(state) +
      (rows.length ? heading("Requests","Most recent first")+rows.join("") : "");
    note(message, name==="pins" ? "states-of-a-buffered-page" : "ch5-buffermanager-getpage-396-416",
      name==="pins" ? "Page states" : "getPage");
  }

  function svg(width,height,body,alt,minimum = Math.round(width*.8)) {
    scene.innerHTML = `<div class="tr-plot"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${alt}"
      style="min-width:${minimum}px">${body}</svg></div>`;
  }

  function showTrie(words) {
    if (step<10) {
      const options=["te","ten","toast","test","team","tea","a","to","toy","tell","ted","tap"];
      for(const word of options.filter(w=>!words.includes(w)).slice(0,3)) {
        suggest("Insert "+word,()=>{form.elements.word.value=word;form.requestSubmit();});
      }
    }
    const {nodes, last, splits} = T.trie(words);
    let next = 0, max = 0, lines = "", labels = "";
    function visit(id,depth) {
      const n = nodes[id], x = 68 + depth*220;
      max = Math.max(max,depth);
      const children = n.children.map(edge=>({...edge,y:visit(edge.id,depth+1)}));
      const y = children.length ? (children[0].y+children.at(-1).y)/2 : 42+82*next++;
      for (const c of children) {
        lines += `<path d="M${x+54} ${y} H${x+66} V${c.y} H${x+166}"/>
          <text x="${x+116}" y="${c.y-9}">${c.label}</text>`;
      }
      labels += `<g class="${n.terminal?"terminal":""}"><rect x="${x-54}" y="${y-26}" width="108" height="52" rx="4"/>
        <text x="${x}" y="${y+(n.terminal?-4:5)}">${id?"Node "+id:"Root"}</text>
        ${n.terminal?`<text x="${x}" y="${y+16}">${n.prefix}</text>`:""}</g>`;
      return y;
    }
    visit(0,0);
    svg(Math.max(480,136+max*220),82*next+4,lines+labels,"Patricia trie: "+words.join(", "));
    scene.insertAdjacentHTML("afterbegin",heading("Compressed edges",`Nodes: ${nodes.length} · Splits: ${splits}`));
    const message = !last ? "The root denotes the empty prefix." : last.duplicate ? `"${last.word}" already has a terminal node.` :
      last.split ? `Inserting "${last.word}" divides the edge "${last.split.join("")}" into "${last.split.join('" and "')}".` :
      `A terminal node now records the word "${last.word}".`;
    note(message,"ch10-patriciatrie-inserthelper-18-56","insertHelper");
  }

  function showWindow() {
    suggest("Switch to the six-entry tree",()=>load("spatial"));
    const {rect,branches,candidates,hits} = T.spatial(example.x,example.y);
    const X = x => 24+x*32, Y = y => 280-y*28;
    function rectangle([l,b,r,t],style) {
      return `<rect class="${style}" x="${X(l)}" y="${Y(t)}" width="${X(r)-X(l)}" height="${Y(b)-Y(t)}"/>`;
    }
    let plot = "";
    for (let i=0; i<=20; i+=2) plot += `<text x="${X(i)}" y="301">${i}</text>`;
    for (let i=0; i<=8; i+=2) plot += `<text x="12" y="${Y(i)+4}">${i}</text>`;
    for (const id of Object.keys(T.leaves)) {
      const box = T.boxes[id];
      plot += rectangle(box, step>=3 && !candidates.includes(id)?"pruned":"leaf");
      plot += `<text x="${X((box[0]+box[2])/2)}" y="${Y(box[3])-14}">${id}</text>`;
    }
    if (step) plot += rectangle(rect,"query");
    for (const [id,[x,y]] of Object.entries(T.points)) {
      plot += `<g class="${step===4 && hits.includes(id)?"match":""}"><circle cx="${X(x)}" cy="${Y(y)}" r="6"/>
        <text x="${X(x)+13}" y="${Y(y)+(y>=5?16:-10)}">${id}</text></g>`;
    }
    const bounds = `Q: [${rect[0]}, ${rect[2]}] × [${rect[1]}, ${rect[3]}]`;
    svg(710,313,plot,`Park landmarks. ${step?bounds:"No query."}`,0);
    scene.querySelector("svg").classList.add("park");
    const list = a=>a.join(", ") || "none";
    scene.insertAdjacentHTML("afterbegin",heading(step?bounds:"Park landmarks",step===4?"Matches: "+list(hits):T.parkRoot));
    note(["The park example allows four entries per node. The insertion example allows six.", "Test Q against the root rectangle R1.",
      "Branches intersecting Q: "+list(branches)+".", "Only these leaves require point tests: "+list(candidates)+".",
      `The search visits ${list(candidates)}. Points in Q: ${list(hits)}.`][step],"ch10-rtree-windowquery-rtree-knearest-110-147","windowQuery");
  }

  function showLearned() {
    for (const k of [4281,4286]) suggest("Find "+k,()=>{
      form.elements.key.value=k;
      form.elements.error.value=0;
      form.elements.radius.value=5;
      form.requestSubmit();
    });
    const {key,error,radius} = example;
    const {predicted,start,end,probes,match,buzz} = T.learned(key,error,radius);
    const path = probes.slice(0,step), done = step === probes.length;
    const cells = [];
    for (let i=start; i<=end; i++) {
      cells.push(cell(i,T.keys[i],i===predicted?"Estimate":i===end?"End":"",
        path.at(-1)===i ? "focus" : path.includes(i) ? "visited" : ""));
    }
    const check = (title,indices,hit) => `<div class="tr-log"><b>${title}</b>
      <span>${indices.join(" · ") || "–"}</span><span>${done ? hit===undefined ? "Not found":"Found at "+hit : ""}</span></div>`;
    scene.innerHTML = heading("Leaf 4 · position and key",`Estimate: ${predicted} · End: ${end}`) + strip(cells) +
      heading("Positions examined","") + check("BuzzDB",path.filter(i=>i<end),buzz) + check("Inclusive",path,match);
    note(!done ? `The interval begins at ${start}. The BuzzDB loop stops before ${end}.` :
      match===undefined ? "The chosen interval misses the key. An inclusive upper bound cannot repair this prediction." :
      buzz===undefined ? `Key ${key} occurs at the excluded endpoint, position ${end}.` :
      `Both searches find ${key} at position ${match}.`, "ch10-rmi-40-112","RMI::search");
  }

  function showExperiment() {
    for (const [label,changes,position] of T.starters[name]) suggest(label,()=>{
      const values={...T.initial(example),...changes};
      for (const [key,value] of Object.entries(values)) form.elements.namedItem("param-"+key).value=value;
      form.oninput();
      if (position!==undefined) show(position);
    });
    const {title,rows,note:summary}=example.render(example.params,step);
    const max=Math.max(1,...rows.map(row=>row.value||0));
    const bands=rows.map(row=>{
      if (!Array.isArray(row)) {
        return `<div class="exp-bar"><span>${row.label}</span>
          <div><i style="width:${100*row.value/max}%"></i></div><b>${row.value} ${row.unit}</b></div>`;
      }
      const [label,...cells]=row;
      const dense=cells.some(x=>String(x).length>9) && cells.length>3;
      return `<div class="exp-strip"><span>${label}</span><div class="${dense?"wide":""}" style="--count:${cells.length}">`+
        cells.map(cell=>{
          const value=String(cell);
          if (value.startsWith("[")) return `<b class="target">${value.slice(1,-1)}</b>`;
          if (value.startsWith("+")) return `<b class="seen">${value.slice(1)}</b>`;
          return `<b>${value}</b>`;
        }).join("")+"</div></div>";
    });
    scene.innerHTML=heading(title,"")+bands.join("");
    if (name==="plan" && example.params.actual)
      note(summary,"what-do-the-timings-measure","v044 scan");
    else note(summary,...example.source);
  }

  function number(property,label,value,min,max,choices) {
    if (choices) return `<label>${label}<select name="${property}">${choices.map((choice,i)=>
      `<option value="${i+min}" ${i+min===value?"selected":""}>${choice}</option>`).join("")}</select></label>`;
    return `<label>${label}<input name="${property}" type="number" min="${min}" max="${max}" required value="${value}"></label>`;
  }
  function controls() {
    if (example.rt) {
      spatial=rtreeView({form,scene,note,pause,refresh:()=>practice?.refresh(),reset:()=>load(name),append:xy=>{
        if (step>=32) {
          el("lab-note").textContent="The trace holds 32 points. Rewind or reset to insert another point.";
          return;
        }
        example.ops=[...example.ops.slice(0,step),xy];
        show(step+1);
      }});
    } else if (example.inputs) {
      example.params=T.initial(example);
      // A control named "matches" would shadow HTMLFormElement.matches.
      const prefix="param-";
      form.innerHTML=Object.entries(example.inputs).map(([id,args])=>number(prefix+id,...args)).join("")+
        '<button class="lab-secondary" type="button">Reset</button><span role="alert"></span>';
      form.querySelector("button").onclick=()=>load(name);
      form.oninput=()=>{
        pause();
        const p=Object.fromEntries([...form.querySelectorAll("input,select")].map(f=>[f.name.slice(prefix.length),Number(f.value)]));
        if (name==="plan") {
          for (const id of ["low","high","attr"]) {
            const input=form.elements.namedItem("param-"+id);
            input.disabled=p.mode===0 || (id==="attr" && p.mode!==2);
            input.parentElement.hidden=input.disabled;
          }
        }
        if (name==="checkpoint") form.elements.namedItem("param-dirty").disabled=!p.published;
        if (name==="redo") form.elements.namedItem("param-disk").disabled=!p.rec || p.record<p.rec;
        const error=form.querySelector("span");
        const invalid=form.querySelector("input:invalid");
        error.textContent=invalid
          ? "Enter a whole number from "+invalid.min+" to "+invalid.max+" for "+invalid.labels[0].textContent.trim()+"."
          : T.validate(p)||example.check?.(p)||"";
        if (error.textContent) {
          scene.replaceChildren();
          track.replaceChildren();
          el("lab-note").textContent="";
          el("lab-position").textContent="";
          for (const control of lab.querySelectorAll(".lab-transport button, #lab-progress")) control.disabled=true;
          practice?.refresh();
          return;
        }
        // A hidden, half-edited field must not invalidate a saved scan-only trace.
        for(const f of form.querySelectorAll("input:disabled")) {
          const key=f.name.slice(prefix.length);
          if(!f.value||!Number.isInteger(p[key])||p[key]<+f.min||p[key]>+f.max)
            f.value=p[key]=example.inputs[key][1];
        }
        example.params=p;
        show(T.steps(name,example));
      };
    } else if (example.capacity) {
      const hash = kind === "hash";
      const actions = hash ? name==="tombstone"?["I","G","D"]:["I","G"] : name==="pins"?["R","W","U"]:["R"];
      form.innerHTML = number("capacity",hash?"Slots":"Frames",example.capacity,hash?2:1,hash?16:8) +
        `<select name="op" aria-label="Operation">${actions.map(op=>`<option value="${op}">${T.operation(op)}</option>`).join("")}</select>` +
        number("key",hash?"Key":"Page",hash?28:2,0,999) + (hash?number("amount","Value",1,0,999):"") +
        '<button class="lab-action" type="submit">Apply</button>';
      form.elements.op.onchange = () => {
        if (hash) form.elements.amount.parentElement.hidden = form.elements.amount.disabled = form.elements.op.value!=="I";
      };
      form.elements.capacity.onchange = event => {
        if (!event.target.reportValidity()) return;
        pause();
        example.capacity = event.target.valueAsNumber;
        show(step);
      };
    } else if (name==="trie") {
      form.innerHTML = '<label>Word<input type="text" name="word" required pattern="[a-z]{1,10}" maxlength="10" title="Use 1 to 10 lowercase letters" value="ten"></label><button class="lab-action" type="submit">Insert</button>';
    } else if (name==="window") {
      form.innerHTML = ["x","y"].map((axis,i)=>`<label>Window ${axis}<input type="range" name="${axis}" value="${example[axis]}" min="0" max="${i?5:15}"></label>`).join("");
      form.oninput = e => { pause(); example[e.target.name] = e.target.valueAsNumber; show(4); };
    } else {
      form.innerHTML = number("key","Key",example.key,4128,4286) + number("error","Prediction error",example.error,-10,10) +
        number("radius","Radius",example.radius,0,5) + '<button class="lab-action" type="submit">Find</button>';
    }
  }
  form.onsubmit = e => {
    e.preventDefault();
    pause();
    const f = form.elements;
    if (example.rt) return spatial.run();
    if (example.inputs || name==="window") return;
    if (example.ops) {
      if (step >= (name==="trie"?10:40)) {
        el("lab-note").textContent = "End of trace. Rewind to try another operation.";
        return;
      }
      const op = name==="trie" ? f.word.value : [f.op.value,f.key.valueAsNumber,f.amount?.valueAsNumber];
      example.ops = [...example.ops.slice(0,step), op];
      show(step+1);
    } else {
      for (const id of ["key","error","radius"]) example[id] = f[id].valueAsNumber;
      show(T.steps(name,example));
    }
  };

  function pause() {
    clearInterval(timer);
    timer = null;
    play.title = "Play";
    play.setAttribute("aria-label","Play");
  }

  function show(position) {
    bar.replaceChildren();
    const total = T.steps(name,example);
    play.disabled=progress.disabled=total===0;
    step = position;
    if (step === total) pause();
    el("lab-first").disabled = el("lab-back").disabled = !step;
    el("lab-last").disabled = el("lab-next").disabled = step===total;
    el("lab-position").textContent = `Step ${step} of ${total}`;
    progress.max = total;
    progress.value = step;
    const ops = example.ops?.slice(0,step);
    const titles = example.ops?.map((op,i) => example.rt ? "P"+i : typeof op==="string" ? op : T.operation(op[0])+" "+op[1]) ??
      (example.inputs ? T.stages(example) : name==="window" ? ["Root","Branches","Leaves","Points"] : []);
    track.innerHTML = titles.map((title,i)=>
      `<button data-position="${i+1}" ${i+1===step?'aria-current="step"':""}>${title}</button>`).join("");
    track.hidden = !titles.length;
    const active = track.querySelector("[aria-current]");
    track.scrollLeft = active ? active.offsetLeft - track.clientWidth/2 + active.offsetWidth/2 : 0;
    if (example.rt) spatial.show(ops);
    else if (example.inputs) showExperiment();
    else if (kind==="buffer") showBuffer(ops);
    else if (kind==="hash") showHash(ops);
    else if (name==="trie") showTrie(ops);
    else if (name==="window") showWindow();
    else showLearned();
    if (!example.inputs && !example.rt) suggest("Reset",()=>load(name));
    practice?.refresh();
  }

  function load(id,position,initialState) {
    pause();
    name = picker.value = id;
    example = initialState??{...examples[id]};
    form.oninput = null;
    controls();
    const initial=example.inputs ? T.opening(name,example) : Math.max(0,T.steps(name,example)-1);
    show(position ?? example.step ?? initial);
  }
  picker.innerHTML = Object.entries(examples).map(([id,e])=>`<option value="${id}">${e.label}</option>`).join("");
  picker.hidden = picker.options.length === 1;
  picker.onchange = () => load(picker.value);
  for (const a of document.querySelectorAll(`a[data-example][href="#${lab.id}"]`)) {
    a.onclick = () => {
      load(a.dataset.example,Number(a.dataset.step));
      (picker.hidden ? progress : picker).focus({preventScroll:true});
    };
  }
  track.onclick = e => {
    if (!e.target.dataset.position) return;
    pause();
    show(Number(e.target.dataset.position));
    track.querySelector("[aria-current]").focus({preventScroll:true});
  };
  progress.oninput = () => { pause(); show(progress.valueAsNumber); };
  el("lab-first").onclick = () => { pause(); show(0); };
  el("lab-back").onclick = () => { pause(); show(step-1); };
  el("lab-next").onclick = () => { pause(); show(step+1); };
  el("lab-last").onclick = () => { pause(); show(T.steps(name,example)); };
  play.onclick = () => {
    if (timer) return pause();
    if (step===T.steps(name,example)) show(0);
    play.title = "Pause";
    play.setAttribute("aria-label","Pause");
    timer = setInterval(()=>show(step+1),1200);
  };
  window.addEventListener("pagehide",pause);
  lab.hidden = false;
  load(picker.value);
  practice=mountPractice(lab,+lab.dataset.number,{T,examples,recovery:examples,pause,
    buffer:T.buffer??(kind==="access"?TraceModels.buffer:null),
    spatial:kind==="special"?SpatialIndex:null,
    state:()=>{
      if(example.inputs) return progress.disabled?null:{name,p:example.params,step};
      if(example.ops) return {name,step,seq:example.ops,cap:example.capacity,view:example.rt?spatial.state():undefined};
      return {name,step,p:name==="window"?{x:example.x,y:example.y}:
        {key:example.key,error:example.error,radius:example.radius}};
    },
    restore(s) {
      if(typeof s.name!=="string" || !Object.hasOwn(examples,s.name)) throw Error();
      const model=examples[s.name], params={};
      const within=(n,lo,hi)=>Number.isInteger(n)&&n>=lo&&n<=hi;
      if(!model.inputs) {
        const next={...model};
        if(model.ops) {
          if(!Array.isArray(s.seq)||s.seq.length>(model.rt?32:s.name==="trie"?10:40)) throw Error();
          if(model.rt) {
            if(!s.seq.every(pt=>Array.isArray(pt)&&pt.length===2&&pt.every(v=>within(v,0,12)))) throw Error();
          } else if(s.name==="trie") {
            if(!s.seq.every(v=>typeof v==="string"&&/^[a-z]{1,10}$/.test(v))) throw Error();
          } else {
            const hash=kind==="hash";
            const allowed=hash?(s.name==="tombstone"?"IGD":"IG"):s.name==="pins"?"RWU":"R";
            if(!within(s.cap,hash?2:1,hash?16:8)||!s.seq.every(op=>Array.isArray(op)&&
              typeof op[0]==="string"&&op[0].length===1&&allowed.includes(op[0])&&
              within(op[1],0,999)&&(op[0]!=="I"||within(op[2],0,999)))) throw Error();
            next.capacity=s.cap;
          }
          next.ops=s.seq;
        } else if(s.name==="window") {
          if(!within(s.p.x,0,15)||!within(s.p.y,0,5)) throw Error();
          next.x=s.p.x; next.y=s.p.y;
        } else {
          if(!within(s.p.key,4128,4286)||!within(s.p.error,-10,10)||!within(s.p.radius,0,5)) throw Error();
          next.key=s.p.key; next.error=s.p.error; next.radius=s.p.radius;
        }
        if(!within(s.step,0,T.steps(s.name,next))) throw Error();
        load(s.name,s.step,next);
        if(model.rt&&s.view) spatial.restore(s.view);
        return;
      }
      for(const [key,[,,min,max]] of Object.entries(model.inputs)) {
        const value=s.p[key];
        if(!Number.isInteger(value)||value<min||value>max) throw Error();
        params[key]=value;
      }
      if(T.validate(params)||model.check?.(params)||!within(s.step,0,T.steps(s.name,{...model,params}))) throw Error();
      load(s.name);
      for(const [key,value] of Object.entries(params)) form.elements.namedItem("param-"+key).value=value;
      form.oninput();
      show(s.step);
    },
    advance:()=>show(step+1)
  });
})();
