"use strict";

(() => {
  const lab = document.querySelector(".lab");
  const el = id => lab.querySelector("#" + id);
  const isPage = lab.id === "slotted-page-editor";
  const { pageSize, slotSize, tupleSize } = Structures;
  const examples = isPage ? Structures.pageExamples : Structures.treeExamples;
  let example, ops, step, timer, state, selected, currentSearch;
  let start, practice;
  const bar=document.createElement("div");
  bar.className="lab-suggestions";
  lab.querySelector(".lab-transport").after(bar);
  function choice(label,run) {
    const b=document.createElement("button");
    b.type="button";
    b.textContent=label;
    b.onclick=run;
    bar.append(b);
  }
  function suggest(prefix) {
    bar.replaceChildren("Try");
    if (isPage) {
      const hole=state.slots.findIndex(s=>s.empty);
      const used=state.slots.findIndex(s=>!s.empty);
      if (step<64) {
        if (hole>=0) choice("Reuse slot "+hole,()=>append(null));
        if (used>=0) choice("Delete slot "+used,()=>append(used));
      }
      // A fill is a sequence of ordinary inserts in the current layout, including holes.
      const capacity=Math.min(state.slotCount,Math.floor((pageSize-state.directory-1)/tupleSize));
      const remaining=capacity-state.live;
      if (remaining>0 && step+remaining<=64) choice("Fill page",()=>{
        pause();
        ops=prefix.concat(Array(remaining).fill(null));
        el("lab-example").value="custom";
        show(ops.length);
      });
    } else {
      const run=(mode,key,high)=>{
        setMode(mode);
        el("tree-key").value=key;
        if (high!=null) el("tree-high").value=high;
        queryTree();
      };
      const keys=[...new Set(prefix)].sort((a,b)=>a-b);
      if (step<32) {
        const order=Number(el("tree-order").value);
        const candidates=[25,10,20,30,...keys.flatMap(k=>[k+1,k-1])];
        let best;
        for (const k of candidates) {
          if (k<0 || k>999 || keys.includes(k)) continue;
          const count=Structures.tree([...prefix,k],order).last.splits.length;
          if (!best || count>best.count) best={k,count};
          if (count>1) break;
        }
        const {k,count}=best;
        choice("Insert "+k+(count>1?" (cascade)":count?" (split)":""),()=>run("insert",k));
      }
      if (keys.length) {
        const key=state.root.keys[0];
        if (step<32) choice("Repeat "+key,()=>run("insert",key));
        choice("Find "+key,()=>run("lookup",key));
        if (keys.length>1) choice("Range "+keys[0]+" to "+keys.at(-1),()=>run("range",keys[0],keys.at(-1)));
      }
    }
    choice("Reset",()=>{
      el("lab-example").value=examples.indexOf(example);
      loadExample(start);
    });
  }

  function note(message, anchor, symbol) {
    el("lab-note").textContent = message;
    el("lab-source").href = "#" + anchor;
    el("lab-source").querySelector("span").textContent = symbol;
  }

  function pause() {
    clearInterval(timer);
    timer = null;
    const play = el("lab-play");
    play.title = "Play";
    play.setAttribute("aria-label", "Play");
  }

  function show(position) {
    step = position;
    if (step === ops.length) pause();
    el("lab-first").disabled = el("lab-back").disabled = !step;
    el("lab-last").disabled = el("lab-next").disabled = step === ops.length;
    el("lab-play").disabled = el("lab-progress").disabled = !ops.length;
    el("lab-progress").max = ops.length;
    el("lab-progress").value = step;
    el("lab-position").textContent = `Step ${step} of ${ops.length}`;
    const prefix = ops.slice(0, step);
    if (isPage) {
      state = Structures.page(prefix, example.slots);
      selectSlot(state.last?.success ? state.last.index : Math.max(0, state.slots.length - 1));
      practice?.refresh();
    } else {
      state = Structures.tree(prefix, Number(el("tree-order").value));
      showTree();
    }
    suggest(prefix);
  }

  function append(operation) {
    pause();
    if (step >= (isPage ? 64 : 32)) {
      el("lab-note").textContent = "End of this trace. Rewind to try another operation.";
      return;
    }
    ops = [...ops.slice(0, step), operation];
    el("lab-example").value = "custom";
    show(ops.length);
  }

  function loadExample(position) {
    start=position;
    pause();
    example = examples[Number(el("lab-example").value)];
    ops = example.ops;
    if (!isPage) {
      el("tree-order").value = "3";
      el("tree-form").reset();
      setMode(example.range ? "range" : example.lookup !== undefined ? "lookup" : "insert");
      el("tree-key").value = example.lookup ?? example.range?.[0] ?? ops[position ?? example.step] ?? (ops.at(-1) ?? 0) + 1;
      el("tree-high").value = example.range?.[1] ?? 9;
    }
    show(position ?? example.step ?? ops.length);
    if (example.range || example.lookup !== undefined) queryTree();
  }

  el("lab-example").innerHTML = examples.map((x, i) =>
    `<option value="${i}">${x.title}</option>`).join("") + '<option value="custom" disabled hidden>Custom trace</option>';
  el("lab-example").onchange = () => loadExample();
  for (const link of document.querySelectorAll(`a[data-example][href="#${lab.id}"]`)) {
    const index = examples.findIndex(e => e.id === link.dataset.example);
    link.onclick = () => {
      el("lab-example").value = index;
      loadExample(Number(link.dataset.step));
      el("lab-example").focus({preventScroll:true});
    };
  }
  el("lab-progress").oninput = e => { pause(); show(Number(e.target.value)); };
  el("lab-first").onclick = () => { pause(); show(0); };
  el("lab-back").onclick = () => { pause(); show(step - 1); };
  el("lab-next").onclick = () => { pause(); show(step + 1); };
  el("lab-last").onclick = () => { pause(); show(ops.length); };
  el("lab-play").onclick = () => {
    if (timer) return pause();
    if (step === ops.length) show(0);
    el("lab-play").title = "Pause";
    el("lab-play").setAttribute("aria-label", "Pause");
    timer = setInterval(() => show(step + 1), 1200);
  };
  window.addEventListener("pagehide", pause);

  function selectSlot(index) {
    selected = index;
    const { slots, slotCount, directory, live, tail, last } = state;
    const slot = slots[index];
    el("page-dimensions").textContent = `1,024 bytes · ${slotCount} slots × ${slotSize} bytes`;
    el("page-used").textContent = `${live} live / ${slotCount} slots`;
    const start = directory + slots.length * tupleSize;
    const size = bytes => `width:${100 * bytes / pageSize}%`;
    el("page-bar").innerHTML = `<span class="area-directory" style="${size(directory)}" title="Directory: bytes 0–${directory - 1}">${directory > 100 ? "Slot directory" : ""}</span>` +
      slots.map((s, i) => `<button class="${s.empty ? "area-hole" : "area-live"}" style="${size(s.length)}"
        aria-pressed="${index === i}" data-slot="${i}" title="Slot ${i}: bytes ${s.offset}–${s.offset+s.length-1}"
        aria-label="Slot ${i}, ${s.empty ? "deleted" : "record T" + s.serial}"><span>${s.empty ? "×" : s.serial}</span></button>`).join("") +
      `<span class="area-tail" style="${size(tail)}" title="Tail: bytes ${start}–${pageSize-1}">${tail > 150 ? "Free" : ""}</span>`;
    el("page-legend").innerHTML = [
      ["directory", "Directory", directory], ["live", "Live records", live * tupleSize],
      ["hole", "Holes", (slots.length - live) * tupleSize], ["tail", "Free tail", tail],
    ].map(([type, name, n]) => `<span><i class="area-${type}"></i>${name} <b>${n} B</b></span>`).join("");
    const list = el("page-slots");
    list.innerHTML = slots.map((s, i) =>
      `<button data-slot="${i}" aria-pressed="${index === i}" aria-label="Slot ${i}, offset ${s.offset}, length ${s.length}, ${s.empty ? "empty" : "T" + s.serial}">
        <span>${i}</span><span>${s.offset}</span><span>${s.length}</span><span class="${s.empty ? "vacant" : ""}">${s.empty ? "Empty" : "T" + s.serial}</span></button>`
    ).join("") || '<span class="lab-empty">No slots allocated.</span>';
    const active = list.querySelector('[aria-pressed="true"]');
    if (active && (active.offsetTop < list.scrollTop || active.offsetTop + active.offsetHeight > list.scrollTop + list.clientHeight)) {
      list.scrollTop = active.offsetTop - list.clientHeight / 2;
    }
    const info = el("slot-info");
    info.innerHTML = slot ? `<div class="lab-heading"><strong>Slot ${index}</strong>
      <span class="${slot.empty ? "vacant" : ""}">${slot.empty ? "Deleted" : "Occupied"}</span></div>
      <div class="slot-range">Bytes ${slot.offset}–${slot.offset + slot.length - 1}</div>
      <div class="slot-label">Stored bytes of T${slot.serial} · ${slot.length} B</div>
      <div class="slot-bytes">${slot.bytes}</div>` :
      `<div class="lab-heading"><strong>Empty page</strong></div>The first tuple starts at byte ${directory}.`;
    el("page-delete").disabled = !slot || slot.empty;
    if (!last) {
      note(`The directory reserves ${directory} bytes before any tuples arrive.`, "ch4-slottedpage-166-186", "SlottedPage");
    } else if (!last.success) {
      const reason = slots.length === slotCount ? "Every slot is occupied." : `Only ${tail} bytes remain at the end of the page.`;
      note(`T${last.serial} does not fit. ${reason} The page is unchanged.`, "ch4-slottedpage-addtuple-188-252", "addTuple");
    } else if (index !== last.index) {
      note(`Slot ${index} points to byte ${slot.offset}. Its empty flag is ${slot.empty}.`, "ch4-slottedpage-166-186", "Slot");
    } else if (slot.empty) {
      note(`Deleting T${slot.serial} only changes the empty flag. Its 38 bytes remain at offset ${slot.offset} until the slot is reused.`,
        "ch4-slottedpage-deletetuple-254-266", "deleteTuple");
    } else {
      if (live===slotCount || (live===slots.length && tail<=tupleSize)) {
        const limit=live===slotCount ? "There is no unused slot." : "Another tuple would require 38 bytes.";
        return note(`T${slot.serial} occupies slot ${index}. The page has ${tail} bytes left. ${limit}`,
          "ch4-slottedpage-addtuple-188-252","addTuple");
      }
      note(last.reused ? `T${slot.serial} reused slot ${index} at offset ${slot.offset}. No other record moved.` :
        `T${slot.serial} occupies the first available slot, ${index}. Its 38 bytes begin at offset ${slot.offset}.`,
        "ch4-slottedpage-addtuple-188-252", "addTuple");
    }
  }

  // In the interval problem a leaf entry has a second row: the data page
  // containing the record. The addresses, unlike the tree, are editable.
  function intervalView(container,scan,stage,icon) {
    const button=(kind,label)=>`<button type="button" title="${label}" aria-label="${label}">${icon(kind)}</button>`;
    container.innerHTML=`
      <div class="range-controls" hidden>
        <div class="range-order" role="group" aria-label="Access order">
          <button type="button" data-order="direct">Key order</button>
          <button type="button" data-order="batched">By page</button>
        </div>
        <div class="range-buttons">
          ${button("SkipBack","Start of scan")}${button("StepBack","Previous access")}
          ${button("Play","Play scan")}${button("StepForward","Next access")}${button("SkipForward","End of scan")}
        </div>
        <input type="range" min="0" value="0" aria-label="Scan position">
        <output></output>
      </div>
      <div class="range-scan"></div>
      <div class="range-memory" hidden>
        <span>Index frame <b></b></span><span>Data frame <b></b></span><span>Reads <b></b></span>
      </div>
      <div class="range-caption" role="status"></div>`;
    const controls=container.querySelector(".range-controls");
    const orders=controls.querySelector(".range-order");
    orders.hidden=stage!==2;
    const [first,back,play,next,last]=controls.querySelectorAll(".range-buttons button");
    const slider=controls.querySelector("input");
    const chart=container.querySelector(".range-scan");
    const memory=container.querySelector(".range-memory");
    const [index,data,reads]=memory.querySelectorAll("b");
    const caption=container.querySelector(".range-caption");
    let order=stage===2?"batched":"direct",pos=0,clock;
    const steps=()=>scan.steps[order];

    function describe(event) {
      if(!event)return "Each leaf gives the keys above their page addresses. Keys 1 and 14 lie outside the interval.";
      const {page,keys,hit}=event;
      const prev=steps()[pos-2];
      if(page==="Root")return `Read the root. Since 2 is less than ${scan.separators[0]}, the scan starts in the leftmost leaf.`;
      if(!keys.length) {
        const leaf=scan.leaves.find(l=>l.id===page);
        const matches=leaf.keys.filter(k=>scan.addresses.has(k));
        const move=prev.index==="Root"?"Read "+page:"Follow the leaf link from "+prev.index+" to "+page;
        return `${move}. ${order==="batched"?"Save the addresses of":"The qualifying keys are"} ${matches.join(", ")}.`+
          (leaf.keys.includes(scan.stop)?` Key ${scan.stop} exceeds 13.`:"");
      }
      if(order==="batched")return `Read page ${page} once for ${keys.length===1?"key":"keys"} ${keys.join(", ")}. The leaf pages have already supplied the addresses.`;
      if(hit)return `Key ${keys[0]} also refers to ${page}. The page is still in memory. No read is necessary.`;
      return `Key ${keys[0]} refers to page ${page}. `+(prev.data?
        `Read ${page} in place of ${prev.data}. ${event.index} stays in the index frame.`:
        `Read ${page} into the empty data frame.`);
    }

    // Lay out whole leaves in proportion to their key counts. Keep the four
    // data pages in fixed positions even when a different access order is used.
    function draw() {
      const width=Math.max(274,chart.clientWidth),compact=width<540;
      const {leaves,separators,groups,addresses}=scan;
      const e=steps()[pos-1];
      const gap=compact?16:36;
      const count=leaves.reduce((n,l)=>n+l.keys.length,0);
      const cell=Math.min(48,(width-6-gap*(leaves.length-1))/count);
      const origin=(width-count*cell-gap*(leaves.length-1))/2;
      const h=compact?23:28,top=compact?94:109,bottom=top+2*h+(compact?41:55);
      const rootCell=compact?34:46,rootX=(width-rootCell*separators.length)/2;
      const pages=[...groups.keys()].sort();
      const pageW=Math.min(145,(width-4)/pages.length-(compact?5:16));
      const spacing=Math.min(185,(width-4)/pages.length);
      const perRow=compact?3:5;
      const pageH=32+Math.ceil(Math.max(...pages.map(p=>groups.get(p).length))/perRow)*18;
      const center=p=>width/2+(pages.indexOf(p)-(pages.length-1)/2)*spacing;
      const rect=(x,y,w,height,cls)=>`<rect class="${cls}" x="${x}" y="${y}" width="${w}" height="${height}" rx="3"/>`;
      const text=(x,y,value,cls="")=>`<text x="${x}" y="${y}" class="${cls}">${value}</text>`;
      const path=(d,cls)=>`<path class="${cls}" d="${d}"/>`;
      const parts=[],connectors=[];
      const current=e?.index==="Root";
      parts.push(text(width/2,15,"Root","name"),rect(rootX,22,rootCell*separators.length,h,"root-node"+(current?" resident":"")));
      separators.forEach((k,i)=>{
        const x=rootX+i*rootCell;
        if(i) parts.push(path(`M${x} 22v${h}`,"rule"));
        parts.push(text(x+rootCell/2,22+h/2+5,k,current?"lit":""));
      });
      let left=origin;
      for(const [i,leaf] of leaves.entries()){
        const w=cell*leaf.keys.length,mid=left+w/2;
        const selected=e?.index===leaf.id;
        parts.push(path(`M${rootX+i*rootCell} ${22+h} L${mid} ${top-23}`,i===0&&pos>=2?"taken":"branch"),
          text(mid,top-7,leaf.id,selected?"name chosen":"name"),
          rect(left,top,w,h*2,"leaf-node"),path(`M${left} ${top+h}h${w}`,"rule"));
        if(i<leaves.length-1){
          const x=left+w+3,y=top+h;
          parts.push(path(`M${x} ${y}h${gap-6}m-4 -4l4 4 -4 4`,steps().slice(0,pos).some(s=>s.page===leaves[i+1].id)?"taken":"branch"));
        }
        for(const [j,k] of leaf.keys.entries()){
          const page=addresses.get(k),x=left+j*cell,cx=x+cell/2;
          const active=e?.keys.includes(k);
          if(j) parts.push(path(`M${x} ${top}v${2*h}`,"rule"));
          if(active) {
            parts.push(rect(x,top,cell,2*h,"selected-key"));
            const y=top+2*h,target=center(page),bend=(bottom+y)/2;
            connectors.push(path(`M${cx} ${y}C${cx} ${bend} ${target} ${bend} ${target} ${bottom}`,"pointer"));
          }
          parts.push(text(cx,top+h/2+5,k,active?"lit":page?"":"outside"),
            text(cx,top+1.5*h+5,page||"-",active?"lit":page?"address":"outside"));
        }
        if(selected)parts.push(rect(left,top,w,2*h,"outline"));
        left+=w+gap;
      }
      for(const page of pages) {
        const x=center(page),keys=groups.get(page),resident=e?.data===page;
        const access=resident&&e.page===page;
        parts.push(rect(x-pageW/2,bottom,pageW,pageH,access?"data-node loaded":resident?"data-node cached":"data-node"),
          text(x,bottom+19,"Page "+page,access?"name chosen":"name"));
        for(let i=0;i<keys.length;i+=perRow) {
          const row=keys.slice(i,i+perRow);
          row.forEach((k,j)=>parts.push(text(x+(j-(row.length-1)/2)*(compact?19:24),
            bottom+38+18*i/perRow,k,e?.keys.includes(k)?"chosen":"record")));
        }
      }
      const description=leaves.map(l=>l.id+": "+l.keys.map(k=>k+(addresses.has(k)?" on "+addresses.get(k):"")).join(", ")).join("; ");
      chart.innerHTML=`<svg viewBox="0 0 ${width} ${bottom+pageH+4}" role="img" aria-label="Root ${separators.join(", ")}. ${description}">${parts.join("")}${connectors.join("")}</svg>`;
    }

    function stop() {
      clearInterval(clock);
      clock=null;
      play.title="Play scan";
      play.setAttribute("aria-label",play.title);
      play.innerHTML=icon("Play");
    }
    function show(n) {
      pos=n;
      const trace=steps(),e=trace[n-1];
      first.disabled=back.disabled=n===0;
      last.disabled=next.disabled=n===trace.length;
      if(last.disabled)stop();
      slider.max=trace.length;
      slider.value=n;
      controls.querySelector("output").textContent=n+" / "+trace.length;
      slider.setAttribute("aria-valuetext",`Access ${n} of ${trace.length}, ${e?.reads||0} reads`);
      for(const b of orders.children)b.setAttribute("aria-pressed",String(b.dataset.order===order));
      index.textContent=e?.index||"Empty";
      data.textContent=e?.data||"Empty";
      reads.textContent=e?.reads||0;
      caption.textContent=describe(e);
      draw();
    }
    function move(n) { stop();show(n); }
    first.onclick=()=>move(0);
    last.onclick=()=>move(steps().length);
    back.onclick=()=>move(pos-1);
    next.onclick=()=>move(pos+1);
    slider.oninput=()=>move(slider.valueAsNumber);
    for(const b of orders.children)b.onclick=()=>{order=b.dataset.order;move(1);};
    play.onclick=()=>{
      if(clock)return stop();
      if(pos===steps().length)show(0);
      play.title="Pause scan";
      play.setAttribute("aria-label",play.title);
      play.innerHTML=icon("Pause");
      clock=setInterval(()=>show(pos+1),1200);
    };
    const observer=new ResizeObserver(draw);
    observer.observe(chart);
    show(0);
    return {
      pause:stop,
      reveal(checked) {
        memory.hidden=controls.hidden=!checked;
        order=stage===2?"batched":"direct";
        move(checked?steps().length:0);
      },
      dispose() { stop();observer.disconnect();container.replaceChildren(); }
    };
  }

  // Place the leaves in key order, then center each parent over its children.
  function drawTree(search) {
    const { root, last } = state;
    const view = el("tree-view");
    const nodes = [], edges = [], links = [], places = new Map();
    const compact = view.clientWidth < 610;
    const margin = compact ? 4 : 18;
    const height = compact ? 33 : 39, level = compact ? 68 : 93;
    let first = root;
    while (first.children) first = first.children[0];
    let count = 0, gaps = 0;
    for (let node = first; node; node = node.next) {
      count += Math.max(1, node.keys.length);
      if (node.next) gaps++;
    }
    const available = view.clientWidth - 2*margin;
    const gap = compact ? 14 : count*43 + gaps*34 > available ? 22 : 34;
    const minCell = compact ? (ops.some(k => k > 99) ? 29 : 18) : 34;
    const cell = Math.max(minCell, Math.min(compact ? 36 : 43, Math.floor((available - gaps*gap) / count)));
    let left = margin, depth = 0;
    function layout(node, row) {
      depth = Math.max(depth, row);
      const width = Math.max(1, node.keys.length) * cell;
      let x = left + width / 2;
      if (node.children) {
        const children = node.children.map(child => layout(child, row + 1));
        x = (children[0] + children.at(-1)) / 2;
      } else left += width + gap;
      places.set(node, { x, y: 14 + row * level, width });
      return x;
    }
    layout(root, 0);
    const extent = left - gap + margin;
    const width = Math.max(extent, view.clientWidth);
    const padding = (width - extent) / 2;
    const path = search?.path ?? [];
    const hits = new Set(search?.keys);
    const changed = new Set(last?.splits.map(s => s.separator));
    const labels = [];
    for (const [node, pos] of places) {
      const { x, y, width: w } = pos;
      const internal = !!node.children;
      const visited = search ? path.includes(node) || search.visited.includes(node) : node === last?.target;
      if (internal) node.children.forEach((child, i) => {
        const end = places.get(child);
        const start = x - w/2 + i * cell;
        edges.push(`<path class="branch ${path.includes(child) ? "on-path" : ""}" d="M${start} ${y+height} L${end.x} ${end.y}"/>`);
      });
      if (node.next) {
        const a = x + w/2 + 3, b = a + gap - 6, mid = y + height/2;
        const followed = search?.visited.includes(node) && search.visited.includes(node.next);
        links.push(`<path class="sibling ${followed ? "on-path" : ""}" d="M${a} ${mid} H${b} m-5 -5 l5 5 -5 5"/>`);
      }
      const keys = node.keys.length ? node.keys : ["∅"];
      const cells = keys.map((key, i) => {
        const active = !internal && (search ? hits.has(key) : last?.key === key);
        const separator = internal && !search && changed.has(key);
        const tip = internal ? `Separator ${key}` : node.keys.length ? `Key ${key}, value ${node.values[i]}` : "Empty tree";
        return `<g transform="translate(${i*cell},0)" class="${active ? "found" : separator ? "copied" : ""}">
          <title>${tip}</title><rect width="${cell}" height="${height}"/><text x="${cell/2}" y="${height/2+5}">${key}</text></g>`;
      }).join("");
      labels.push(`${internal ? "Internal" : "Leaf"}: ${keys.join(", ")}`);
      nodes.push(`<g transform="translate(${x-w/2},${y})" class="${internal ? "internal" : "leaf"}">
        ${cells}<rect class="outline ${visited ? "visited" : ""}" width="${w}" height="${height}"/></g>`);
    }
    view.innerHTML = `<svg width="${width}" height="${depth*level+height+28}" role="img" aria-label="${labels.join("; ")}">
      <g transform="translate(${padding},0)">${edges.join("")}${links.join("")}${nodes.join("")}</g></svg>`;
    const focus = search?.visited[0] ?? last?.target ?? root;
    const x = places.get(focus).x + padding;
    if (x - cell < view.scrollLeft || x + cell > view.scrollLeft + view.clientWidth)
      view.scrollLeft = x - view.clientWidth/2;
  }

  function showTree(result) {
    currentSearch = result;
    practice?.refresh();
    drawTree(result);
    const { last } = state;
    const event = el("tree-event");
    const info = el("tree-result");
    el("tree-legend").innerHTML = `<span><i class="area-directory"></i>Internal node</span>
      <span><i class="area-live"></i>Leaf</span><span><i class="area-key"></i>${result ? "Match" : "Inserted key"}</span>` +
      (!result && last?.splits.length ? '<span><i class="area-promoted"></i>New separator</span>' : '') +
      '<span><b class="leaf-link">→</b>Next leaf</span>';
    if (result) {
      const {low, high, visited, values, stop} = result;
      const point = high === undefined;
      event.textContent = point ? `Lookup · ${low}` : `Range · ${low} to ${high}`;
      info.textContent = values.length ? `${point ? "Value" : "Values"}: ${values.join(", ")}` : "No match";
      const equal = result.path.some(node => node.children?.length && node.keys.includes(low));
      const route = equal ? `At separator ${low}, ${point ? "lookup goes right" : "the range scan goes left"}. ` : "";
      const start = visited[0].keys.join(", ") || "empty";
      const detail = point ? `Leaf [${start}] ${values.length ? "contains key " + low : "does not contain key " + low}.` :
        `Starting at [${start}], the scan visits ${visited.length} ${visited.length === 1 ? "leaf" : "leaves"} and stops ${stop === undefined ? "at the end of the chain" : "at key " + stop}.`;
      note(route + detail, point ? "ch9-bplustree-getvalue-602-619" : "ch9-bplustree-rangequery-621-647", point ? "getValue" : "rangeQuery");
      return;
    }
    info.textContent = "";
    event.textContent = last ? `Insert ${last.key}` : "Empty tree";
    if (!last) return note("The root is a single empty leaf.", "ch9-bplustree-node-592-600", "Node");
    const { key, previous, splits } = last;
    info.textContent = `Value: ${key}`;
    if (previous !== undefined) {
      event.textContent = `Update ${key}`;
      info.textContent = `Value: ${previous + key}`;
      note(`Key ${key} is already present. Its value becomes ${previous} + ${key} = ${previous + key}. The leaf gains no new key.`,
        "ch9-bplustree-insertorupdate-684-721", "insertOrUpdate");
    } else if (!splits.length) {
      note(`Key ${key} fits in [${last.target.keys.join(", ")}]. No split is needed.`, "ch9-bplustree-insertorupdate-684-721", "insertOrUpdate");
    } else {
      event.textContent += splits.at(-1).newRoot ? " · Root split" : " · Leaf split";
      const actions = splits.map(({separator, newRoot}, i) =>
        `${i ? "The internal split promotes" : "The leaf split copies"} ${separator} into ${newRoot ? "a new root" : "the parent"}.`);
      note(actions.join(" "), "ch9-bplustree-splitnode-744-794", "splitNode");
    }
  }

  function setMode(mode) {
    const form = el("tree-form");
    form.elements.mode.value = mode;
    el("tree-to").hidden = el("tree-high").disabled = mode !== "range";
    el("tree-high").required = mode === "range";
    el("tree-label").textContent = mode === "range" ? "From" : "Key";
    el("tree-result").textContent = "";
  }

  function queryTree() {
    pause();
    const mode = el("tree-form").elements.mode.value;
    const low = el("tree-key").valueAsNumber;
    if (mode === "insert") return append(low);
    const high = mode === "range" ? el("tree-high").valueAsNumber : undefined;
    if (high < low) {
      el("tree-result").textContent = "Upper bound must be at least " + low + ".";
      return;
    }
    showTree({ low, high, ...Structures.search(state.root, low, high) });
  }

  if (isPage) {
    lab.addEventListener("click", e => {
      const button = e.target.closest("[data-slot]");
      if (!button) return;
      pause();
      const parent = button.parentElement;
      selectSlot(Number(button.dataset.slot));
      practice?.refresh();
      parent.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
    });
    el("page-insert").onclick = () => append(null);
    el("page-delete").onclick = () => append(selected);
  } else {
    el("tree-order").onchange = () => {
      pause();
      const repeat = currentSearch && el("tree-form").checkValidity();
      show(step);
      if (repeat) queryTree();
    };
    el("tree-form").onsubmit = e => { e.preventDefault(); queryTree(); };
    for (const mode of el("tree-form").elements.mode) mode.onchange = () => {
      pause();
      setMode(mode.value);
      showTree();
    };
    let width;
    new ResizeObserver(() => {
      if (width !== el("tree-view").clientWidth) {
        width = el("tree-view").clientWidth;
        drawTree(currentSearch);
      }
    }).observe(el("tree-view"));
  }
  lab.hidden = false;
  if (isPage) {
    loadExample();
    practice=mountPractice(lab,4,{...Structures,pause,
      state:()=>({name:example.id,step,seq:ops,cap:state.slotCount,selected}),
      restore(s) {
        const index=examples.findIndex(e=>e.id===s.name);
        if(index<0||!Array.isArray(s.seq)||s.seq.length>64||
          !Number.isInteger(s.step)||s.step<0||s.step>s.seq.length) throw Error();
        const slots=examples[index].slots??100;
        if(!s.seq.every(op=>op===null||Number.isInteger(op)&&op>=0&&op<slots)) throw Error();
        example=examples[index];
        start=undefined;
        ops=s.seq;
        el("lab-example").value=JSON.stringify(ops)===JSON.stringify(example.ops)?index:"custom";
        show(s.step);
        if(Number.isInteger(s.selected)&&state.slots[s.selected]) selectSlot(s.selected);
      },
      advance:()=>show(step+1)
    });
  }
  else {
    el("lab-example").value=examples.findIndex(e=>e.id==="copy");
    loadExample(3);
    practice=mountPractice(lab,9,{...Structures,pause,intervalView,
      state:()=>({name:example.id,cap:Number(el("tree-order").value),seq:ops,step,
        low:currentSearch?.low,high:currentSearch?.high}),
      restore(s) {
        const index=examples.findIndex(e=>e.id===s.name);
        const key=v=>Number.isInteger(v)&&v>=0&&v<=999;
        if(index<0||!Array.isArray(s.seq)||s.seq.length>32||!s.seq.every(key)||
          !Number.isInteger(s.cap)||s.cap<2||s.cap>5||!Number.isInteger(s.step)||s.step<0||s.step>s.seq.length||
          (s.low!==undefined&&!key(s.low))||(s.high!==undefined&&(!key(s.high)||!key(s.low)||s.low>s.high))) throw Error();
        example=examples[index];
        start=undefined;
        ops=s.seq;
        el("lab-example").value=JSON.stringify(ops)===JSON.stringify(example.ops)?index:"custom";
        el("tree-order").value=s.cap;
        setMode(s.high!==undefined?"range":s.low!==undefined?"lookup":"insert");
        el("tree-key").value=s.low??ops[s.step]??0;
        el("tree-high").value=s.high??9;
        show(s.step);
        if(s.low!==undefined) queryTree();
      },
      advance:()=>show(step+1)
    });
  }
})();
