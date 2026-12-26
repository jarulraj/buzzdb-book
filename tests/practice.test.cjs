const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const X=require("../site/reader/experiments.js");
for(const name of ["foundations","execution","recovery","concurrency","optimization"])
  X.register(require("../site/reader/"+name+".js"));
const T=require("../site/reader/traces.js");
const S=require("../site/reader/structures.js");
const R=require("../site/reader/rtree.js");
const activities=require("../site/reader/activities.js");
const decisions=require("../site/reader/decisions.js");

const solutions={
  1:{product:102,amount:12},2:{size:3974},3:{start:1008},4:{slots:100},
  5:{frames:3},7:{matches:11},8:{key:2},10:{x:5,y:6},11:{b:18},
  12:{low:0,high:4},13:{raise:55000},14:{low:0},15:{first:1016},
  16:{stop:2},17:{cut:2},18:{first:1},20:{dirty:0},21:{write:1},
  22:{count:3,last:1},23:{abort:1},24:{ts:110},25:{step:3},26:{right:12},
  27:{both:26},28:{CD:8},29:{matches:286},30:{sort:20},31:{distinct:0}
};
function host(n) {
  const models={3:"storage",7:"access",15:"columns"};
  if(n===4)return {...S,examples:Object.fromEntries(S.pageExamples.map(e=>[e.id,e]))};
  if(n===5||n===8)return {T,buffer:T.buffer,examples:T.examples[n===5?"buffer":"hash"]};
  if(n===10)return {T,spatial:R,examples:{...T.examples.special,spatial:{ops:[...R.demo,[4,4],[5,6]]}}};
  return {T:X,buffer:T.buffer,examples:X.examples[models[n]??"ch"+n]};
}

for(const n of Object.keys(solutions).map(Number)) {
  const h=host(n);
  const md=readFileSync(join(__dirname,"../chapters/chapter"+String(n).padStart(2,"0")+"/chapter.md"),"utf8");
  test("practice: chapter "+n+" challenge and problem",()=>{
    const {Compare,Challenge,Problem}=activities(n,h);
    const defaults=task=>Object.fromEntries(task.fields.map(f=>[f.key,+f.value]));
    const check=({header,rows,note,pass})=>{
      assert.ok(rows.length&&note);
      for(const row of rows){
        assert.equal(row.length,header.length);
        row.forEach(x=>assert.doesNotMatch(String(x),/undefined|NaN|Infinity/));
      }
      return pass;
    };
    assert.equal(check(Challenge.run(defaults(Challenge))),false);
    const values={...defaults(Challenge),...solutions[n]};
    for(const {key,min,max} of Challenge.fields)assert.ok(min<=values[key]&&values[key]<=max);
    assert.equal(check(Challenge.run(values)),true);
    for(const {key,min,max} of Compare.fields)
      for(const x of [min,max])check(Compare.run({...defaults(Compare),[key]:x}));
    assert.ok(md.includes(Problem.title),Problem.title);
    assert.ok(Problem.steps.length>=2);
    Problem.steps.forEach((_,i)=>check(Problem.run(defaults(Problem),i+1)));
  });

  test("practice: chapter "+n+" transitions and source lines",()=>{
    const {predict,source}=decisions(n,h);
    const available=new Set();
    for(const part of md.split(/<a id="ch\d+-[\w-]+-(\d+)-\d+"><\/a>/).slice(1).filter((_,i)=>i%2===1)){
      const lines=[...part.matchAll(/^(\d+)\t(.+)$/gm)];
      for(const [,line] of lines)available.add(lines[0][1]+":"+line);
    }
    function replay(state,end) {
      for(let step=0;step<=end;step++){
        const s={...state,step};
        const label=JSON.stringify(s);
        const ref=source(s);
        assert.ok(available.has(ref.line)&&ref.context,label+" "+JSON.stringify(ref));
        const q=predict(s);
        if(step===end)assert.equal(q,undefined,label);
        else {
          assert.ok(q?.choices.length>1&&q.choices.includes(q.answer)&&q.why,label);
          assert.doesNotMatch([q.prompt,q.answer,...q.choices].join(" "),/undefined|NaN|Infinity/,label);
        }
      }
    }
    for(const [name,e] of Object.entries(h.examples)) {
      if(!e.inputs){
        replay({name,seq:e.ops,cap:e.capacity??e.slots??100,p:e},e.ops?.length??T.steps(name,e));
        continue;
      }
      const changes=X.starters[name].map(([,v])=>v);
      for(const [key,[,,min,max]] of Object.entries(e.inputs))
        changes.push({[key]:min},{[key]:max});
      for(const change of [{},...changes]){
        const p={...X.initial(e),...change};
        if(!X.validate(p)&&!e.check?.(p))replay({name,p},X.steps(name,{...e,params:p}));
      }
    }
  });
}

test("practice: cold reads, repeated scans and the v031 counterexample",()=>{
  function stage(n,i){return activities(n,host(n)).Problem.run({},i).rows;}
  assert.deepEqual(stage(5,1).map(r=>r.slice(2)),[[12,7],[7,2]]);
  assert.deepEqual(stage(5,2)[1].slice(2),[7,2]);
  assert.deepEqual(stage(7,2).map(r=>r[2]),[10,100]);
  assert.deepEqual(stage(8,1).map(r=>r[3]),["Absent",200]);
  assert.deepEqual(stage(8,2),[["5, 25, 15, 35",45,"5, 6, 9, 4, 1"]]);
  assert.deepEqual(stage(10,2).map(r=>r.slice(1)),[[3,3,"Market"],[4,1,"Market"]]);
  assert.deepEqual(stage(29,2).map(r=>r.slice(1)),[[240,118.75,"Index scan"],[240,400,"Table scan"]]);
  assert.deepEqual(stage(31,2),[[422,"1, 5, 12","Maybe"]]);
  assert.deepEqual(stage(31,3).map(r=>r.slice(3)),[[4,5],[8,6],[12,11],[16,12],[20,17],[24,22]]);
});

test("every cumulative step asks a question before showing its worked example",()=>{
  const model=require("../site/reader/practice.js")({
    ...S,...require("../site/reader/replacement.js"),recovery:X.examples.ch19
  });
  const keys=[
    null,["No",12],[15,6],[17408,199],["Sale 2","Counter in memory only"],[7,"5 to 0"],[2,0],["Subtract 9 and remove (3, 6)",100],["Absent",5],
    [16,8],[3,2],["B, A, B",0],[3,120],[2,1],["No",4],[16,3],["Yes","Index first","B"],[9,"No",3],
    [30,30],[20,40,43],[40,"No"],["Held","Redo compensation"],["T2","Take A before B"],["No",0],
    ["Open","X"],[1,"T2"],[30,2],[4,"Only the estimate fits"],[5,11],[125,"Table scan",30],[6,38],[1,"Maybe",2]
  ];
  for(let n=1;n<=31;n++) {
    const problem=solutions[n]?activities(n,host(n)).Problem:null;
    if(problem)assert.equal(keys[n].length,problem.steps.length);
    for(const [i,expected] of keys[n].entries()) {
      const q=model.problemQuestion(n,i+1,{k:5,seq:[..."ABCDABCDABCD"]},problem);
      assert.ok(q.prompt.endsWith("?"),q.prompt);
      assert.equal(q.answer,String(expected),q.prompt);
      if(q.choices)assert.ok(q.choices.includes(q.answer)&&q.choices.length>1);
      else assert.ok(Number.isInteger(+q.answer)&&+q.answer>=0);
    }
  }
  assert.equal(model.problemQuestion(9,2,{seq:[..."AAABBBCCCDDD"]}).answer,"0");
  assert.equal(model.problemQuestion(28,2,{k:17},activities(28,host(28)).Problem).answer,"35");
});

function visual(n,stage,k=5) {
  const replay=require("../site/reader/replay.js");
  const model=require("../site/reader/practice.js")({
    ...S,...require("../site/reader/replacement.js"),recovery:X.examples.ch19
  });
  const group=n<9?"storage":n<16?"execution":n<26?"transactions":"plans";
  const h=host(n),problem=solutions[n]?activities(n,h).Problem:null;
  return replay(n,stage,{k},h,model,problem,require("../site/reader/replay-"+group+".js"));
}

test("each visual example can run from the initial state through every step",()=>{
  for(let n=1;n<=31;n++){
    if(n===9)continue; // Separate B+ tree interval player.
    const count=solutions[n]?activities(n,host(n)).Problem.steps.length:n===6?2:3;
    for(let stage=1;stage<=count;stage++){
      const t=visual(n,stage);
      assert.ok(t.title&&t.count>0);
      assert.ok(t.answerStep>0&&t.answerStep<=t.count,n+":"+stage);
      for(let i=0;i<=t.count;i++) {
        const f=t.at(i);
        assert.ok(f.visual&&f.note);
        assert.doesNotMatch([f.visual,f.note,...Object.values(f.stats)].join(" "),/undefined|NaN|Infinity|\[object Object\]/,n+":"+stage+":"+i);
      }
    }
  }
});

test("the visual problems supply the data before revealing any operations",()=>{
  const scans=visual(5,1);
  const requests=[...scans.at(0).visual.matchAll(/<b>(\d)<\/b>/g)].map(m=>+m[1]);
  assert.deepEqual(requests,[0,1,2,3,4,5,5,4,3,2,1,0]);
  assert.deepEqual([0,6,11,12].map(i=>scans.at(i).stats["Disk loads"]),[0,6,6,7]);
  assert.equal(scans.at(12).visual.match(/<small>Hit<\/small>/g).length,5);
  for(const stage of [1,2]){
    const directory=visual(10,stage),start=directory.at(0);
    assert.equal(start.visual.match(/>Market</g).length,2);
    assert.doesNotMatch(start.visual,/rv-shop (hot|used)/);
    const {shops}=activities(10,host(10)).Problem.run({},stage).directory;
    for(const {id,name,px,py,page,slot} of shops)
      assert.ok(start.visual.includes(`<b>${id}</b><span>${name}</span><span>(${px}, ${py})</span><span>${page}</span><span>${slot}</span>`));
    assert.deepEqual(directory.at(directory.count).stats,
      {"Candidates tested":stage===1?3:4,"Data reads":stage===1?3:1,Matches:1});
    assert.doesNotMatch(visual(26,stage).at(0).visual,/<path/);
  }
  assert.doesNotMatch(visual(4,2).at(0).visual,/Accept|Reject/);
  assert.doesNotMatch(visual(16,3).at(0).visual,/Pass|Fail/);
  assert.doesNotMatch(visual(31,2).at(0).visual,/Maybe|False positive/);
  assert.doesNotMatch(visual(13,1).at(4).visual,/Select, then group/);
});

test("the replay stops at the state asked about",()=>{
  const end=t=>t.at(t.answerStep);
  assert.equal(end(visual(8,2)).stats["Lookup probes"],5);
  assert.deepEqual(end(visual(6,1)).stats,{"LRU transfers":7,"2Q transfers":5});
  assert.deepEqual(end(visual(11,1)).stats,{"Ordinary sum":26,"v035 sum":13});
  assert.deepEqual(end(visual(11,2)).stats,{"Ordinary sum":39,"v035 sum":39});
  assert.equal(end(visual(15,2)).stats["Reported sum"],3);
  assert.match(end(visual(16,1)).visual,/In index<\/small><b>Yes/);
  assert.match(end(visual(16,2)).visual,/Seat<\/small><b>Open/);
  assert.match(end(visual(19,1)).visual,/LSN 20.*Apply/);
  assert.match(end(visual(19,3)).visual,/LSN 43.*Apply/);
  assert.match(end(visual(20,1)).note,/Redo must go back/);
  assert.doesNotMatch(end(visual(24,1)).visual,/Reject/);
  assert.deepEqual(end(visual(27,2)).stats,{"Estimate fits":"Yes","Actual set fits":"No"});
  assert.equal(end(visual(31,2)).stats.Filter,"Maybe");
  assert.equal(end(visual(31,3)).stats["Net saving"],2);
  assert.deepEqual(end(visual(28,2,17)).stats,{"Bushy cost":35,"Left-deep cost":51});
});

test("small challenges require a numerical prediction and explanations distinguish attempts",()=>{
  const expected={8:3,16:1,17:0,18:95,20:120,21:2,22:3,23:2,25:2,31:24};
  for(const [id,solution] of Object.entries(solutions)){
    const n=Number(id),{Challenge:t}=activities(n,host(n));
    const initial=Object.fromEntries(t.fields.map(f=>[f.key,+f.value]));
    const solved=t.run({...initial,...solution});
    assert.notEqual(t.run(initial).note,solved.note,"chapter "+n);
    if(t.fields.reduce((size,f)=>size*(1+f.max-f.min),1)<=4) {
      assert.ok(t.prediction[0]);
      assert.equal(t.prediction[1](solved.rows),expected[n]);
    }
  }
});

test("a positive Bloom probe precedes the exact lookup",()=>{
  const d=decisions(31,host(31));
  for (const [probe,answer,classification] of [[0,"Maybe","False positive"],[1,"No"],[2,"Maybe","Present"],[3,"Maybe","Present"]]) {
    const q=d.predict({name:"bloom",p:{probe},step:3});
    assert.deepEqual(q.choices,["No","Maybe"]);
    assert.equal(q.answer,answer);
    assert.equal(q.followup?.answer,classification);
  }
});

test("prediction reasons, equality and paths through the actual listings",()=>{
  const wal=decisions(18,host(18));
  for(const forced of [94,95,120]) {
    const p={page:95,forced};
    assert.equal(wal.predict({name:"wal",p,step:0}).answer,forced>=95?"Yes":"No");
    assert.equal(wal.predict({name:"wal",p,step:1}).answer,String(Math.max(95,forced)));
  }
  const line=(n,name,p,step)=>decisions(n,host(n)).source({name,p,step}).line;
  assert.equal(line(23,"phantom",{protect:1},2),"5066:5073");
  for(const abort of [0,1])assert.equal(line(23,"isolation",{strict:1,abort},3),abort?"4250:4296":"4250:4292");
  for(const ts of [100,110,115]){
    const p={ts,r:115,w:105,write:1};
    assert.equal(line(24,"timestamp",p,2),ts<115?"4524:4568":"4524:4575");
    if(ts<115)assert.match(X.examples.ch24.timestamp.render(p,2).note,/without consulting writeTS/);
  }
  for(const method of [0,1]){
    assert.equal(line(30,"memo",{method},4),"6234:6234");
    assert.equal(line(30,"memo",{method},5),method?"6234:6271":"6234:6264");
  }
  assert.match(X.examples.ch20.checkpoint.render({published:1,dirty:2},3).note,/130.*undo/);
  assert.match(X.examples.ch28.chain.render({AB:1,BC:1,CD:1,ABC:1,BCD:1,ABCD:0},0).note,/estimates need not/);
});
