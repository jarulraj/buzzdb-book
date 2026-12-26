"use strict";

function rtreeView({form,scene,note,reset,append,pause,refresh}) {
  const R=SpatialIndex;
  const fields=form.elements;
  const pair=(x,y)=>"("+x+", "+y+")";
  const coord=(name,label,value,max=12,min=0)=>
    `<label>${label}<input type="number" name="${name}" min="${min}" max="${max}" step="${mode()==="window"?0.5:1}" required value="${value}"></label>`;
  form.innerHTML=`<div class="rt-modes" role="group" aria-label="Operation">
    <label><input type="radio" name="mode" value="insert" checked>Insert</label>
    <label><input type="radio" name="mode" value="window">Window</label>
    <label><input type="radio" name="mode" value="nearest">Nearest</label>
  </div><div class="rt-fields"></div>
  <button class="lab-action" type="submit">Insert</button>
  <button class="lab-secondary" type="button">Reset</button>`;
  let points,tree,query;
  const mode=()=>fields.mode.value;
  const entry=i=>"P"+i;
  const node=id=>"N"+id;
  const fieldset=form.querySelector(".rt-fields");

  function operation() {
    pause();
    query=null;
    const window=mode()==="window";
    fieldset.innerHTML=coord("x","X",window?1:4)+coord("y","Y",window?3:4)+
      (window?coord("x2","to X",5)+coord("y2","Y",7):mode()==="nearest"?coord("k","K",3,12,1):"");
    form.querySelector("[type=submit]").textContent=mode()==="insert"?"Insert":"Search";
    if (points) { render(); refresh(); }
  }
  form.querySelector("[type=button]").onclick=reset;
  for (const radio of fields.mode) radio.onchange=operation;
  operation();

  function run() {
    pause();
    const xy=[fields.x.valueAsNumber,fields.y.valueAsNumber];
    if (mode()==="insert") return append(xy);
    if (mode()==="window") {
      const x=fields.x2.valueAsNumber,y=fields.y2.valueAsNumber;
      const box=[Math.min(x,xy[0]),Math.min(y,xy[1]),Math.max(x,xy[0]),Math.max(y,xy[1])];
      query={box,...R.windowQuery(tree.root,box)};
    } else {
      const k=fields.k.valueAsNumber;
      query={xy,k,...R.nearest(tree.root,xy,k)};
    }
    render();
    refresh();
  }

  function suggestions() {
    const chosen=[];
    function option(label,...coords) { chosen.push({label,coords}); }
    if (mode()==="window") {
      option("BuzzDB demo",1.5,1.5,4.5,4.5);
      option("Window (1, 3) to (5, 7)",1,3,5,7);
      option("Window (4, 3) to (8, 8)",4,3,8,8);
      option("Point (3, 3)",3,3,3,3);
    } else if (mode()==="nearest") {
      option("Closest to (4, 4)",4,4,1);
      option("Three near (6, 6)",6,6,3);
    } else {
      // Compute the effect on the current tree, not just on the demo.
      const labels=new Set();
      const targets=[[4,4],[5,6],[4,7],[11,8],[2,4],[7,6],[3,6],[9,6],[1,1],[12,12],[6,2],[1,11]];
      if (R.demo[points.length]) targets.unshift(R.demo[points.length]);
      if (points.length===32) return chosen;
      if (points.length>=targets.length) {
        for (let i=0;i<=points.length;i++) targets.push([i%13,Math.floor(i/13)]);
      }
      for (const xy of targets) {
        if (points.some(([x,y])=>x===xy[0]&&y===xy[1])) continue;
        const candidate=R.build([...points,xy]);
        const leaf=candidate.leaves.find(l=>l.entries.some(p=>p.id===points.length));
        const cost=candidate.last.path.at(-1)?.costs.find(c=>c.id===leaf.id);
        const effect=candidate.last.splits.length>1?"Cascade":candidate.last.splits.length?"Split leaf":
          leaf.entries.length===R.limit?"Fill leaf":cost?.growth?"Enlarge box":"Add point";
        const target=effect+" "+leaf.id;
        if (labels.has(target)) continue;
        labels.add(target);
        option(effect+" "+pair(...xy),...xy);
        if (chosen.length===3) break;
      }
    }
    return chosen;
  }

  function plot() {
    const axis=n=>26+27*n;
    const height=n=>axis(12-n);
    const ticks=Array.from({length:13},(_,i)=>i);
    let body=ticks.map(i=>`<path class="rt-grid" d="M${axis(i)} 26V350M26 ${height(i)}H350"/>
      <text x="${axis(i)}" y="369">${i}</text><text x="10" y="${height(i)+4}">${i}</text>`).join("");
    const box=([l,b,r,t],cls,color)=>`<rect class="${cls}" style="--leaf:${color}" x="${axis(l)-2}" y="${height(t)-2}"
      width="${(r-l)*27+4}" height="${(t-b)*27+4}" rx="2"/>`;
    let dots="";
    const used=new Set();
    tree.leaves.forEach((leaf,i)=>{
      if (!leaf.box) return;
      const dim=query&&!query.visited.includes(leaf.id)?" rt-dim":"";
      body+=box(leaf.box,"rt-region"+dim,color(i));
      for (const p of leaf.entries) {
        const [x,y]=p.box, highlight=query?query.hits.includes(p.id):p.id===tree.last.id;
        const same=used.has(x+","+y);
        used.add(x+","+y);
        dots+=`<g transform="translate(${axis(x)} ${height(y)})" class="rt-point${dim}" style="--leaf:${color(i)}">
          <title>${entry(p.id)} ${pair(x,y)}, ${node(leaf.id)}</title>
          ${highlight?'<circle class="rt-ring" r="12"/>':""}
          <circle r="9.5"/><text y="3.8">${same?"*":p.id}</text></g>`;
      }
    });
    if (query?.box) body+=box(query.box,"rt-window","#9e4e12");
    if (query?.xy) body+=`<path class="rt-cross" d="M${axis(query.xy[0])-13} ${height(query.xy[1])}h26m-13 -13v26"/>`;
    return `<svg viewBox="0 0 376 378" aria-label="X and Y from 0 through 12. Points numbered by insertion order." role="img">${body}${dots}</svg>`;
  }

  const palette=["#08716a","#4059a1","#99410e","#75518e","#2c6743","#a33250","#4b5e6d","#81651b"];
  const color=i=>palette[i%palette.length];
  function groups(n) {
    const dim=query&&n.leaf&&!query.visited.includes(n.id)?" rt-dim":"";
    const title=node(n.id)+(n===tree.root?" · Root":"");
    if (!n.leaf) return `<div class="rt-parent"><b>${title}</b> · ${n.entries.length} children</div>
      <div class="rt-children">${n.entries.map(groups).join("")}</div>`;
    const cells=n.entries.map(p=>{
      const hit=query?query.hits.includes(p.id):p.id===tree.last.id;
      return `<span class="${hit?"rt-hit":""}">${entry(p.id)} ${pair(...p.box)}</span>`;
    });
    return `<div class="rt-leaf${dim}" style="--leaf:${color(tree.leaves.indexOf(n))}">
      <strong>${title} · Leaf</strong> <small>${n.entries.length} / ${R.limit}</small>
      <div>${cells.join("")}</div></div>`;
  }

  function render() {
    const choices=suggestions();
    const {last,leaves}=tree;
    let title,explanation,detail="";
    if (query) {
      title=query.xy?"Nearest to "+pair(...query.xy):"Window "+pair(...query.box)+" to "+pair(...query.box.slice(2));
      detail="Matches: "+(query.hits.map(entry).join(", ")||"none");
      explanation="Leaves examined: "+query.visited.length+" of "+leaves.length+". "+
        (query.xy?"A box farther away than the current Kth point is skipped. Ties at the cutoff can depend on visit order.":
          "Window edges count. Only a test of a point can establish a match.");
      note(explanation,"ch10-rtree-windowquery-rtree-knearest-110-147",query.xy?"kNearest":"windowQuery");
    } else {
      title=last?"Inserted "+entry(last.id)+" "+pair(...points.at(-1)):"Empty tree";
      const split=last?.splits[0], path=last?.path||[];
      const costs=path.map(({id,costs})=>{
        const chosen=costs.find(c=>c.id===id);
        const tied=costs.filter(c=>c.growth===chosen.growth);
        const tie=tied.length<2?"":tied.filter(c=>c.area===chosen.area).length===1?" The smaller rectangle breaks the tie.":
          tied.filter(c=>c.area===chosen.area&&c.count===chosen.count).length===1?" The areas agree. Fewer entries break the tie.":" The first of the tied entries wins.";
        return "Area increase: "+costs.map(c=>node(c.id)+" +"+c.growth).join(", ")+". Choose "+node(id)+"."+tie;
      });
      if (split) {
        const seeds=split.seeds.map(entry).join(" and ");
        detail=last.splits.length>1?"Leaf and parent split":"Leaf split";
        const first=split.assignments[0], forced=split.assignments.find(a=>a.forced);
        const [a,b]=first.increases;
        const units=split.waste===1?"square unit":"square units";
        explanation=[
          `A leaf holds six points. ${seeds} enclose ${split.waste} ${units}, the largest area for any pair. They start leaves ${split.ids.map(node).join(" and ")}.`,
          `For ${entry(first.entry)} the increases are ${a} and ${b}. ${a===b?"The tie goes to the first leaf.":`This is the largest difference, so we assign it first, to ${node(split.ids[first.side])}.`}`,
          forced?`We must put ${entry(forced.entry)} in ${node(split.ids[forced.side])} to give it at least three entries.`:"",
          ...last.splits.slice(1).map(s=>"The parent also splits, starting with "+s.seeds.map(node).join(" and ")+".")
        ].filter(Boolean).join(" ");
      } else {
        detail=points.length===1?"1 point":points.length+" points";
        explanation=costs.join(" ")||`The root is a leaf. It holds ${points.length} of ${R.limit} points. The seventh insertion requires two leaves.`;
      }
      note(explanation,split?"ch10-rtree-quadraticsplit-254-336":"ch10-rtree-choosesubtree-175-203",
        split?"quadraticSplit":"chooseSubtree");
    }
    scene.innerHTML=`<div class="lab-suggestions">${choices.length?"Try":"32 points. Rewind or reset to add a different point."}${choices.map(({label},i)=>
        `<button type="button" data-sample="${i}">${label}</button>`).join("")}</div>
      <div class="lab-heading"><strong>${title}</strong><span>${detail}</span></div>
      <div class="rt-layout"><div class="rt-plot" data-action="${mode()}">${plot()}</div>
        <div class="rt-nodes">${groups(tree.root)}</div></div>`;
    for (const b of scene.querySelectorAll("[data-sample]")) b.onclick=()=>{
      const sample=choices[Number(b.dataset.sample)];
      [...fieldset.querySelectorAll("input")].forEach((input,i)=>input.value=sample.coords[i]);
      run();
    };
    const graph=scene.querySelector("svg");
    if (mode()!=="window") graph.onclick=event=>{
      const point=new DOMPoint(event.clientX,event.clientY).matrixTransform(graph.getScreenCTM().inverse());
      const x=Math.round((point.x-26)/27),y=Math.round((350-point.y)/27);
      if (x<0 || x>12 || y<0 || y>12) return;
      fields.x.value=x;
      fields.y.value=y;
      form.requestSubmit();
    };
  }

  return {run,
    state:()=>({mode:mode(),query:query?.box || (query?[...query.xy,query.k]:null)}),
    restore({mode:name,query:values}) {
      if(!["insert","window","nearest"].includes(name)) throw Error();
      fields.mode.value=name;
      operation();
      if(values==null) return;
      const inputs=[...fieldset.querySelectorAll("input")];
      if(name==="insert"||!Array.isArray(values)||values.length!==inputs.length) throw Error();
      inputs.forEach((input,i)=>{
        if(!Number.isFinite(values[i])) throw Error();
        input.value=values[i];
        if(!input.checkValidity()) throw Error();
      });
      run();
    },
    show(prefix) {
    points=prefix;
    tree=R.build(prefix);
    query=null;
    render();
  }};
}
