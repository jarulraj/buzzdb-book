"use strict";

function mountPractice(root,chapter,host) {
  const buffer=chapter===6,tree=chapter===9;
  const decisions=buffer||tree||chapter===19?null:chapterDecisions(chapter,host);
  const icon=id=>`<svg class="icon" aria-hidden="true"><use href="#i-${id}"/></svg>`;
  const header=root.querySelector(".sim-header,.lab-top");
  const tools=document.createElement("div"),source=document.createElement("div"),notice=document.createElement("div");
  tools.className="pr-tools";
  tools.innerHTML=`<button type="button" title="Show C++ statements" aria-label="Show C++ statements" id="pr-code">${icon("CodeXml")}</button>
    <button type="button" title="Copy experiment link" aria-label="Copy experiment link" id="pr-share">${icon("Link2")}</button>`;
  header.firstElementChild.after(tools);
  const [code,share]=tools.children;
  source.className="pr-code";
  notice.className="pr-notice";
  notice.setAttribute("role","status");
  header.after(notice);
  root.append(source);
  let codeOn=true;

  // Use the chapter's own syntax-highlighted, numbered lines, not transcribed C++.
  const prefix="ch"+chapter+"-";
  const listings=new Map();
  for(const line of document.querySelectorAll(`figure[id^="${prefix}"] [data-line]`)) {
    const block=line.closest("figure");
    const file=block.querySelector(".file").textContent.trim();
    if(decisions) listings.set(block.id.split("-").at(-2)+":"+line.dataset.line,line);
    else if(file.startsWith(buffer?"18-":tree?"33-":"61-")) listings.set(+line.dataset.line,line);
  }
  function statement(n,context) {
    const original=listings.get(n);
    if(!original) throw Error("Missing numbered statement "+n);
    const block=original.closest("figure");
    const row=document.createElement("div");
    const link=document.createElement("a");
    link.href="#"+block.id;
    link.textContent=block.querySelector(".file").textContent.trim()+":"+original.dataset.line;
    link.title=block.querySelector(".symbol").textContent;
    const code=document.createElement("code");
    code.innerHTML=original.innerHTML.trimStart();
    const values=document.createElement("span");
    values.textContent=context;
    row.append(link,code,values);
    source.append(row);
  }
  function traceCode(s) {
    if(decisions) {
      const {line,context}=decisions.source(s);
      statement(line,context);
      return;
    }
    const {step,seq,cap,name,p}=s;
    if(buffer) {
      if(!step) return statement(687,"Next page: "+seq[0]);
      const events=host.simulate(seq.slice(0,step),cap);
      const e=events.at(-1), prev=events.at(-2);
      statement(e.lru_evicted!==null?428:e.lru_hit?406:417,e.lru_evicted!==null?"LRU victim = "+e.lru_evicted:"page_id = "+e.page);
      if(e.twoq_evicted!==null) statement(prev.twoq_fifo.length?491:496,"2Q victim = "+e.twoq_evicted);
      statement(!e.twoq_hit?478:prev.twoq_fifo.includes(e.page)?463:468,"page_id = "+e.page);
    } else if(tree) {
      const {root,last}=host.tree(seq.slice(0,step),cap);
      if(s.low!==undefined) {
        const result=host.search(root,s.low,s.high);
        if(s.high!==undefined) {
          if(root.children) statement(628,"lowerBound = "+s.low);
          statement(638,`${result.visited.length} leaves visited`);
        } else statement(root.children?613:606,"key = "+s.low);
      } else if(!last) statement(685,"Empty leaf");
      else if(last.previous!==undefined) statement(701,`${last.previous} + ${last.key} = ${last.previous+last.key}`);
      else if(!last.splits.length) {
        statement(713,"key = "+last.key);
        statement(717,`size = ${last.target.keys.length}, maxKeys = ${cap}`);
      } else {
        statement(746,`mid = ${Math.floor((cap+1)/2)}`);
        for(const [i,split] of last.splits.entries()) {
          statement(747,`${i?"Internal":"Leaf"}: midKey = ${split.separator}`);
          statement(split.newRoot?775:785,split.newRoot?"New root":"Parent");
        }
      }
    } else if(name==="analysis") {
      const rows=host.recovery.analysis.render(p,step).rows;
      if(!step) statement(1450,"T4 begins");
      else if(step>6) statement(step===7?1469:1479,"T4: "+rows[2][1]);
      else {
        const page=rows[1][step].slice(1), rec=rows[4][rows[3].indexOf(page)];
        statement(1460,"lastLSN = "+rows[2][3]);
        statement(rec===rows[2][3]?1487:1485,page+": recLSN = "+rec);
      }
    } else if(name==="undo") {
      if(!step) return statement(1710,"T"+p.txn);
      const rows=host.recovery.undo.render(p,step).rows;
      statement(1734,"Undo "+rows[0][step]);
      statement(1787,"undoNextLSN = "+rows[3][step].slice(1,-1));
    } else {
      const d=host.recovery.redo.decide(p);
      statement(1646,"LSN = "+p.record);
      if(step>=2&&p.rec) statement(1648,"recLSN = "+p.rec);
      if(step>=3&&d.inspect) statement(1654,"pageLSN = "+p.disk);
      if(step===4&&d.apply) statement(1659,"Redo "+p.record);
    }
  }

  function refresh() {
    const s=host.state();
    share.disabled=!s;
    code.setAttribute("aria-pressed",String(codeOn));
    source.replaceChildren();
    source.hidden=!codeOn||!s;
    if(s&&codeOn) traceCode(s);
  }
  code.onclick=()=>{codeOn=!codeOn;refresh();};
  let resetIcon;
  share.onclick=async()=>{
    host.pause();
    const url=new URL(location.href);
    const state=host.state();
    const data={v:1,chapter,state,codeOn};
    url.searchParams.set("experiment",JSON.stringify(data));
    url.hash=root.id;
    notice.replaceChildren();
    try {
      await navigator.clipboard.writeText(url.href);
      share.innerHTML=icon("Check");
      share.title="Link copied";
      clearTimeout(resetIcon);
      resetIcon=setTimeout(()=>{share.innerHTML=icon("Link2");share.title="Copy experiment link";},1800);
    } catch {
      const manual=document.createElement("input");
      manual.readOnly=true;
      manual.value=url.href;
      manual.setAttribute("aria-label","Experiment link");
      notice.append(manual);
      manual.select();
    }
  };
  const payload=new URL(location.href).searchParams.get("experiment");
  refresh();
  if(payload) {
    const initial=host.state();
    try {
      if(payload.length>5000)throw Error();
      const data=JSON.parse(payload);
      if(data.v!==1||data.chapter!==chapter||!data.state)throw Error();
      host.restore(data.state);
      codeOn=data.codeOn!==false;
      refresh();
    } catch {
      host.restore(initial);
      refresh();
      notice.textContent="This experiment link is invalid. The chapter example is shown.";
    }
  }

  // The exercise has its own state and never changes the explorer.
  const example=document.getElementById("visual-problem");
  if(example) {
    let player;
    example.hidden=false;
    example.ontoggle=()=>{
      if(example.open) {
        host.pause();
        player??=mountVisualProblem(example,chapter,host,icon);
      } else player?.pause();
    };
    if(location.hash==="#visual-problem")example.open=true;
  }
  return {refresh};
}

function mountVisualProblem(example,chapter,host,icon) {
  const model=practiceModels(host);
  const buffer=chapter===6,tree=chapter===9;
  const lesson=buffer||tree||chapter===19?null:chapterActivities(chapter,host).Problem;
  const panel=example.querySelector(".pr-panel");
  let problemView;
  function task() {
    if(lesson)return [lesson.prompt,lesson.fields];
    if(buffer)return ["Three frames start empty. A miss costs one read. Evicting a page costs one write. In 2Q a new page enters the cold queue. A hit promotes it to the hot queue. Evict the oldest cold page first, or the least recently used hot page if no page is cold.",[]];
    if(tree)return ["Keys 2 through 13 occupy three leaves. Each letter names the data page of a record. One frame holds the current index page and another holds one data page.",
      [{key:"trace",label:"Pages for keys 2 to 13",value:"A B C D A B C D A B C D"}]];
    return ["At the first crash the log is durable through 40. T1 changed the seat at 10 and the hold at 20, then committed at 30. T2 changed another seat on the same page at 40 and did not finish. The seat and hold pages have recLSNs 10 and 20. Their disk pageLSNs are 40 and 0.",[]];
  }

  const [prompt,fields]=task();
  panel.innerHTML=`<div>${prompt}</div><form>
    ${fields.map(f=>`<label class="${f.min===undefined?"pr-seq":""}">${f.label}
      <input required name="practice-${f.key}" ${f.min===undefined?'maxlength="480" autocomplete="off"':`type="number" min="${f.min}" max="${f.max}"`}></label>`).join("")}
    <button class="pr-primary" type="submit">Check</button>
    <button type="reset">Reset</button></form><div role="alert"></div><div class="pr-out" role="status"></div>`;
  const form=panel.querySelector("form"),output=panel.querySelector(".pr-out"),error=panel.querySelector("[role=alert]");
  const control=f=>form.elements.namedItem("practice-"+f.key);
  function parse() {
    const values={};
    for(const f of fields){
      const raw=control(f).value.trim();
      if(f.key==="trace"){
        const items=raw.toUpperCase().split(/[\s,]+/).filter(Boolean);
        if(items.length!==12||!items.every(v=>/^[A-D]$/.test(v))||new Set(items).size!==4)
          throw Error("Enter twelve page names, using each of A, B, C and D at least once.");
        values.seq=items;
      } else {
        if(!/^\d+$/.test(raw)||+raw<f.min||+raw>f.max) throw Error(`${f.label} must be an integer from ${f.min} to ${f.max}.`);
        values[f.key]=+raw;
      }
    }
    return values;
  }

  const table=(header,rows)=>`<div class="pr-grid" style="--cols:${header.length}">${[header,...rows].flatMap((row,i)=>row.map(x=>`<span class="${!i?"pr-head":""}">${x}</span>`)).join("")}</div>`;

  function workedAnswer(values,stage) {
    if(lesson) {
      const {header,rows,note}=lesson.run(values,stage);
      return {note,details:table(header,rows)};
    }
    const {seq}=values;
    if(buffer) {
      const rows=[];
      const examples=[..."DDABCD"];
      const trace=stage===1?examples:[..."DABCD"];
      const a=model.policies(trace,3,"lru"), b=model.policies(trace,3,"twoq");
      const diff=a.events.findIndex((e,i)=>e.lru_evicted!==b.events[i].twoq_evicted);
      for(const [i,e] of a.events.entries()) {
        const other=b.events[i];
        rows.push([`${i+1}: ${e.page}`,e.lru.join(" "),other.twoq_fifo.join(" ")||"-",other.twoq_lru.join(" ")||"-",
          (e.lru_evicted??"-")+" / "+(other.twoq_evicted??"-")]);
      }
      const counts=(t,id)=>{
        const {misses,writes}=model.policies([...t],3,id);
        return `${misses} + ${writes} = ${misses+writes}`;
      };
      const note=diff<0?"Without a second initial reference, D is cold when C arrives. Both policies evict D and both make five reads and two writes.":
        "At request "+(diff+1)+", LRU discards D. The second reference had moved D to the hot queue, so 2Q discards A. The final request for D thus saves a read and a write.";
      const details=table(["Step","LRU","Cold","Hot","Victims LRU / 2Q"],rows)+
        table(["Reads + writes","LRU","2Q"],["DDABCD","DABCD"].slice(0,stage).map(t=>[[...t].join(" "),counts(t,"lru"),counts(t,"twoq")]));
      return {note,details};
    }
    if(tree) {
      const {direct,batched}=model.interval(seq);
      const saved=direct.length-batched.length;
      return {note:stage===1?`The root and three leaves cost four reads. In key order the data pages cost ${direct.length-4} more. A change of data page requires another read because there is only one data frame.`:
        saved?`Both runs read four index pages. Grouping the addresses reduces the data reads from ${direct.length-4} to four, saving ${saved}.`:
        "The records are already grouped by data page. Both scans read four index pages and four data pages."};
    }
    if(stage===2)return {
      note:"The seat page on disk still has LSN 40. Writing the compensation record at 43 makes the repair repeatable. It does not write the repaired page.",
      details:table(["After undo","Log on disk","Seat in memory","Seat on disk"],[["LSN",43,43,40]])
    };
    const {updates,second}=model.restart();
    const display=stage===3?second:updates;
    return {
      note:stage===1?"Only the hold page needs redo. Its pageLSN rises from 0 to 20. The seat page already contains both updates, including T2's uncommitted change.":
        "The seat page on disk has LSN 40. Redo of the compensation record at 43 restores the old seat value. Undo then follows undoNextLSN, so it does not undo the same change twice.",
      details:table(["LSN","Page","pageLSN","Redo"],display.map(d=>[d.record,d.page,d.disk,d.apply?"Apply":"Skip"]))
    };
  }

  const total=lesson?lesson.steps.length:chapter===19?3:2;
  const submit=form.querySelector("[type=submit]");
  const response=document.createElement("div");
  response.className="pr-response";
  submit.before(response);
  const back=document.createElement("button");
  back.type="button";
  back.innerHTML=icon("StepBack");
  back.title="Previous question";
  back.setAttribute("aria-label",back.title);
  submit.before(back);
  let current,question,values,checked=false;
  const diagram=document.createElement("div");
  diagram.className=tree?"range-view":"rv-view";
  form.before(diagram);
  function clear() {
    if(checked)problemView?.reveal(false);
    output.replaceChildren();
    error.textContent="";
    checked=false;
    submit.textContent="Check";
  }
  function present(stage,focus=false) {
    clear();
    problemView?.dispose();
    problemView=null;
    current=stage;
    back.disabled=stage===1;
    response.replaceChildren();
    try { values=parse(); }
    catch(e) { error.textContent=e.message;submit.disabled=true;return; }
    submit.disabled=false;
    if(tree)problemView=host.intervalView(diagram,model.interval(values.seq),stage,icon);
    else problemView=mountProblemReplay(diagram,
      problemReplay(chapter,stage,values,host,model,lesson,problemScenes),icon);
    question=model.problemQuestion(chapter,stage,values,lesson);
    const label=document.createElement("label");
    label.textContent=stage+" of "+total+". "+question.prompt;
    const input=document.createElement(question.choices?"select":"input");
    input.required=true;
    input.name="response";
    if(question.choices) {
      input.add(new Option("Choose an answer",""));
      for(const choice of question.choices) input.add(new Option(choice,choice));
    } else {
      input.type="number";
      input.min=0;
      input.step=1;
      input.placeholder="Answer";
    }
    input.oninput=clear;
    label.append(input);
    response.append(label);
    if(focus) {
      // The new example can be taller than the previous answer on a phone.
      if(example.getBoundingClientRect().top<100)example.scrollIntoView({block:"start"});
      const target=input.getBoundingClientRect().bottom<=window.innerHeight?input:example.querySelector("summary");
      target.focus({preventScroll:true});
    }
  }
  form.oninput=e=>{
    if(response.contains(e.target))return;
    present(1);
  };
  back.onclick=()=>present(current-1,true);
  form.onsubmit=e=>{
    e.preventDefault();
    if(checked)return present(current%total+1,true);
    const input=form.elements.namedItem("response");
    const guess=input.type==="number"?String(input.valueAsNumber):input.value;
    const verdict=document.createElement("strong");
    verdict.textContent=guess===question.answer?"Correct: "+guess+".":"You answered "+guess+". The result is "+question.answer+".";
    const {note,details}=workedAnswer(values,current);
    const reason=document.createElement("div");
    reason.className="pr-verdict";
    reason.textContent=note;
    output.replaceChildren(verdict,reason);
    if(details){
      const more=document.createElement("details");
      more.className="rv-detail";
      more.innerHTML="<summary>View details</summary>"+details;
      output.append(more);
    }
    problemView?.reveal(true);
    checked=true;
    submit.textContent=current===total?"Start again":"Next question";
    output.scrollIntoView({block:"nearest"});
  };
  function reset() {
    for(const f of fields)control(f).value=f.value;
    present(1);
  }
  form.onreset=e=>{
    e.preventDefault();
    reset();
    if(example.getBoundingClientRect().top<100)example.scrollIntoView({block:"start"});
  };
  reset();
  return {pause:()=>problemView?.pause()};
}
