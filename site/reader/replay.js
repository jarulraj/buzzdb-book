"use strict";

// A chapter supplies a sequence of states, not a second answer key. State zero
// shows the premises. The player reveals the transitions only after an attempt.
function problemReplay(chapter,stage,values,host,model,problem,scenes) {
  const first=stage===1;
  const worked=i=>problem.run(values,i??stage);
  const rows=problem?worked().rows:null;
  const series=(n,fn)=>Array.from({length:n},(_,i)=>fn(i));
  const sum=a=>a.reduce((s,v)=>s+v,0);
  const trace=(title,count,at,answerStep=count)=>({title,count,at,answerStep});
  const frame=(visual,note,stats={})=>({visual,note,stats});
  const cell=(value,tone="",sub="")=>`<span class="rv-cell ${tone}">${sub!==""?`<small>${sub}</small>`:""}<b>${value}</b></span>`;
  const lane=(label,body)=>`<div class="rv-lane"><div>${label}</div><div>${body}</div></div>`;
  const strip=(items,active=-1,style="")=>`<div class="rv-strip ${style}">${items.map((x,i)=>
    Array.isArray(x)?cell(...x):cell(x,i===active?"now":"")).join("")}</div>`;
  const flow=(items,at=-1)=>strip(items.map((x,i)=>[x,i===at?"now":i<at?"used":""] ),-1,"rv-flow");
  const split=(...panels)=>`<div class="rv-split">${panels.map(x=>"<div>"+x+"</div>").join("")}</div>`;
  const heading=title=>`<div class="rv-heading">${title}</div>`;
  const meter=(label,value,max,tone="")=>lane(label,`<div class="rv-meter ${tone}"><i><i style="width:${100*value/max}%"></i></i><b>${value}</b></div>`);
  const matrix=(cols,items)=>`<div class="rv-matrix" style="--columns:${cols}">${items.join("")}</div>`;
  const lab=(name,changes={},step)=>{
    const e=host.examples[name],p={...host.T.initial(e),...changes};
    return e.render(p,step??host.T.stages({...e,params:p}).length);
  };
  return scenes({chapter,stage,first,values,host,model,rows,worked,lab,
    trace,frame,cell,lane,strip,flow,split,heading,meter,matrix,series,sum});
}

function mountProblemReplay(container,replay,icon) {
  const button=(symbol,label)=>`<button type="button" title="${label}" aria-label="${label}">${icon(symbol)}</button>`;
  container.innerHTML=`<div class="rv-title"></div>
    <div class="rv-controls" hidden>
      <div>${button("SkipBack","Initial state")}${button("StepBack","Previous step")}
        ${button("Play","Play replay")}${button("StepForward","Next step")}${button("SkipForward","Final state")}</div>
      <input type="range" min="0" max="${replay.count}" value="0" aria-label="Replay position"><output></output>
    </div>
    <div class="rv-stage"></div><div class="rv-stats"></div><div class="rv-note" role="status"></div>`;
  const get=selector=>container.querySelector(selector);
  const controls=get(".rv-controls"),slider=get("input");
  const [first,prev,play,next,last]=controls.querySelectorAll("button");
  get(".rv-title").textContent=replay.title;
  let timer,step=0;
  function pause(){
    clearInterval(timer);
    timer=null;
    play.title="Play replay";
    play.setAttribute("aria-label",play.title);
    play.innerHTML=icon("Play");
  }
  function show(i){
    step=i;
    const {visual,note,stats}=replay.at(i);
    get(".rv-stage").innerHTML=visual;
    get(".rv-note").textContent=note;
    get(".rv-stats").innerHTML=Object.entries(stats).map(([label,value])=>
      `<span>${label} <b>${value}</b></span>`).join("");
    slider.value=i;
    get("output").textContent=i+" / "+replay.count;
    first.disabled=prev.disabled=i===0;
    last.disabled=next.disabled=i===replay.count;
    if(last.disabled)pause();
  }
  function move(i){pause();show(i);}
  first.onclick=()=>move(0);
  prev.onclick=()=>move(step-1);
  next.onclick=()=>move(step+1);
  last.onclick=()=>move(replay.count);
  slider.oninput=()=>move(slider.valueAsNumber);
  play.onclick=()=>{
    if(timer)return pause();
    if(step===replay.count)show(0);
    play.title="Pause replay";
    play.setAttribute("aria-label",play.title);
    play.innerHTML=icon("Pause");
    timer=setInterval(()=>show(step+1),replay.count>30?420:1450);
  };
  show(0);
  return {
    pause,
    reveal(checked){
      controls.hidden=!checked;
      move(checked?replay.answerStep:0);
    },
    dispose(){pause();container.replaceChildren();}
  };
}

if(typeof module!=="undefined")module.exports=problemReplay;
