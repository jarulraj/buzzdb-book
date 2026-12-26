"use strict";

// The student sees state i; grade the transition with the same replay that
// draws state i+1. No answer table is stored in the chapter or the shared URL.
function chapterDecisions(chapter,host) {
  const {T,examples,spatial}=host;
  const clean=x=>String(x).replace(/^\+|^\[|\]$/g,"");
  function ask(prompt,value,choices,why) {
    const answer=clean(value);
    const options=[...new Set(choices.map(clean))];
    if(!options.includes(answer)) throw Error("Missing choice: "+prompt+" "+answer);
    return {prompt,answer,choices:options,why};
  }
  function yes(prompt,test,why) {
    return ask(prompt,test?"Yes":"No",["Yes","No"],why);
  }
  function count(prompt,value,why,alternatives=[]) {
    const n=Number(clean(value));
    const diff=Math.max(1,Math.floor(n/10));
    const options=[...new Set([n,...alternatives,n-diff,n+diff,n+diff*2,0].filter(x=>x>=0).map(x=>Number(x.toFixed(4))))];
    return ask(prompt,n,options.slice(0,4).sort((a,b)=>a-b),why);
  }

  function operation({name,seq,cap,step,p}) {
    const i=step+1, op=seq?.[step], prefix=seq?.slice(0,i);
    if(seq&&i>seq.length) return;
    if(chapter===4) {
      const state=host.page(prefix,cap), a=state.last;
      if(op!==null) return yes(`Does deleting slot ${op} move the following tuples?`,false,
        "Only the empty flag changes. The offset and length survive deletion.");
      const before=host.page(prefix.slice(0,-1),cap);
      const slot=a.success?"Slot "+a.index:"No room";
      return ask(`Where can the next ${host.tupleSize}-byte record go?`,slot,
        [...new Set([0,before.slots.length,a.index,before.slots.length-1].filter(n=>n>=0&&n<cap))].sort((a,b)=>a-b).map(n=>"Slot "+n).concat("No room"),
        a.success?`Slot ${a.index} ${a.reused?"reuses its old bytes":"starts at byte "+state.slots[a.index].offset}.`:
        a.index>=cap?"Every directory entry is occupied.":"The new end offset must be strictly less than 1,024.");
    }
    if(chapter===5) {
      const e=T.buffer(name,cap,prefix).events.at(-1);
      if(e.op==="U") return ask(`Can the manager release a pin on page ${e.page}?`,e.result,["Unpin","Not pinned"],
        e.result==="Unpin"?"The request removes one pin. Only the last release makes the frame eligible.":"There is no outstanding pin on this page.");
      const action=e.hit?"Hit":e.frame<0?"Blocked":e.evicted===null?"Free frame":e.writeback?"Write and evict":"Evict without writing";
      const choices=["Hit","Free frame","Write and evict",...(name==="pins"?["Evict without writing","Blocked"]:[])];
      return ask(`${T.operation(e.op)} page ${e.page}. Which action is necessary?`,action,choices,
        e.hit?"The page is resident. No load is necessary.":e.frame<0?"Every frame is pinned.":e.evicted===null?"An unused frame can take this page.":
        name==="pins"?`Page ${e.evicted} is unpinned and ${e.writeback?"dirty":"clean"}.`:`v015 flushes every victim, including page ${e.evicted}.`);
    }
    if(chapter===8) {
      const e=T.hash(name,cap,prefix).events.at(-1);
      const rule=name==="quadratic"||(name==="mismatch"&&e.op==="I")?"i squared":"i";
      const probe=`There are ${cap} slots. Probe i, starting at 0, is (key + ${rule}) modulo ${cap}. `;
      const why=`Probe sequence: ${e.path.join(" to ")}. ${e.result}${e.slot<0?"":" at slot "+e.slot}.`;
      if(e.op!=="I") return ask(probe+`${T.operation(e.op)} key ${e.key}. Does the probe reach a live entry for this key?`,
        e.slot<0?"No":"Yes",["Yes","No"],why);
      const slots=[...new Set([e.path[0],(e.path[0]+1)%cap,(e.path[0]+4)%cap,e.slot].filter(x=>x>=0))];
      return ask(probe+`Insert key ${e.key}. Which slot receives the value?`,e.slot<0?"None":e.slot,
        slots.sort((a,b)=>a-b).concat("None"),why);
    }
    if(name==="trie") {
      const {last}=T.trie(prefix);
      return yes(`Does inserting "${op}" split an existing edge?`,!!last.split,
        last.split?`The common prefix ends inside the edge. The labels become "${last.split.join('" and "')}".`:
          last.duplicate?"The word already has a terminal node.":"No edge needs to be divided.");
    }
    if(name==="window") {
      if(i>4) return;
      const {branches,candidates,hits}=T.spatial(p.x,p.y);
      if(i===1)return yes("Does the query intersect the root rectangle?",branches.length>0,
        "Only intersecting rectangles require further tests.");
      const found=[branches,candidates,hits][i-2];
      return count(["How many branches intersect the window?","How many leaf rectangles must be examined for points?","How many points satisfy both bounds?"][i-2],
        found.length,"The matching entries are "+(found.join(", ")||"none")+".");
    }
    if(name==="learned"||name==="endpoint") {
      const {probes,end}=T.learned(p.key,p.error,p.radius);
      if(i>probes.length)return;
      const pos=probes[step];
      return ask(`What does the BuzzDB loop do at position ${pos}?`,pos===end?"Stops before it":T.keys[pos]===p.key?"Finds the key":"Tests and misses",
        ["Finds the key","Tests and misses","Stops before it"],`The loop condition is i < ${end}. Position ${pos} holds ${T.keys[pos]}.`);
    }
    const {last,leaves}=spatial.build(prefix);
    return yes(`Will inserting (${op.join(", ")}) split a leaf?`,!!last.splits.length,
      last.splits.length?`The seventh entry overflows the leaf. The two seeds are P${last.splits[0].seeds.join(" and P")}.`:
      `The chosen leaf now has ${leaves.find(l=>l.entries.some(x=>x.id===step)).entries.length} of six entries.`);
  }

  function predict(s) {
    const {name,p,step}=s, i=step+1;
    const e=examples?.[name];
    if(!e?.inputs) return operation(s);
    const stages=T.stages({...e,params:p});
    if(i>stages.length)return;
    const {rows:r,note}=e.render(p,i);
    const num=(q,n,alts)=>count(q,n,note,alts);
    const pick=(q,n,opts)=>ask(q,n,opts,note);
    const yn=(q,b)=>yes(q,b,note);
    switch(name) {
      case "sales": {
        const j=r[0].findIndex(x=>String(x).startsWith("["));
        const amounts=r[1][j].split(", ").map(Number);
        return num(`The next sale is (${clean(r[0][j])}, ${amounts.at(-1)}). What sum will the report give for this product?`,r[3][j],[...amounts,r[2][j]]);
      }
      case "tuples":return i===3?yn("Does tuple C fit in the remaining space?",r[1][3]!=="-"):i===4?
        pick("Which tuple occupies vector index 0 after removing A?",r[1][1],["A","B","C","-"]):
        num(`How many bytes are charged after adding ${i===1?"A (42 bytes)":"B (80 bytes)"}?`,r[3].value,[42,80,122]);
      case "encode":return num(`Allow 8 bytes per page and 32 per tuple in addition to the fields. The fields occupy ${r[3].value} bytes. How many bytes in all for ${i===1?"Alice":"Alice and Bob"}?`,r[5].value,[r[3].value,r[4].value]);
      case "offset":case "crossing":return i===1?num("At what byte does the first page requested begin?",r[1][1],[0,p.size]):
        num("How many bytes are read in whole pages?",T.pageRange(p.offset??p.page*p.size,p.length??p.size,p.size).bytes,[p.size,p.length??p.size]);
      case "disk":return num(`After including ${["seek time","rotational delay","transfer time"][step]}, what is the elapsed time in ms for separate requests?`,r[3].value,[r[2].value]);
      case "heap":return num(`Page P${i} contains ${r.slice(1).map(row=>clean(row[i])).join(", ")}. How many keys lie in the interval?`,r.slice(1).filter(row=>row[i].startsWith("[")).length,[0,1,2,3]);
      case "totals":return num(`After sale ${i}, what total does v024 store for category ${i===2?20:10}?`,r[2][i===2?2:1],[0,p.first,p.second,p.third]);
      case "leaves":{
        const seen=T.placement(p.low,i);
        return num(`Key ${p.low+step} refers to ${seen.rids.at(-1)}. Including this reference, how many distinct heap pages have been read?`,new Set(seen.pages).size,[1,2,3,4]);
      }
      case "cost":return num(["How many pages does the full scan read?","Suppose the first match begins a page. How many reads does the clustered lookup require?","Suppose each page stays in memory once read. At most how many pages, including the index, need be read for scattered matches?"][step],r[i+2].value,[p.height,Math.ceil(p.records/p.per)]);
      case "cursor":return i===1?pick("Which tuple does open() load?",r[1][1],["A","B","C","D"]):
        pick(`What does v035 supply on next() call ${step}?`,r[4][step],["A","B","C","D","EOF"]);
      case "predicate":return pick(`For key ${clean(r[0][i])}, what happens to the second comparison?`,
        r[2][i]==="skip"?"Skipped":r[2][i]?"True":"False",["True","False","Skipped"]);
      case "salary":{
        const j=i%2?1:2, previous=e.render(p,step).rows[2][j];
        const amount=Number(clean(r[2][j]))-(previous==="-"?0:Number(clean(previous)));
        return num(`${stages[step]} earns ${amount} in ${r[0][j]}. What is the new sum for this department?`,r[2][j],[amount,0]);
      }
      case "plan":return i===1?num("The page has five occupied slots. How many pairs does the scan supply?",r[1].length-1,[0,4,5]):
        i===2?num("How many pairs pass both comparisons?",r[3].filter(x=>x.startsWith("+")).length,[0,3,5]):
        num("How many distinct groups reach the output?",r[4][1]==="-"?0:r[4].length-1,[0,1,2,3]);
      case "layout":return num(`A row has three four-byte fields. At what byte offset does field ${p.field} of sale ${i} start?`,4*(3*step+p.field-1),[4*step,12*step]);
      case "pages":return num(`How many pages does the ${["row","filter","measure"][step]} file contribute?`,r[i][2],[1,2,Math.ceil(p.rows/1024)]);
      case "delta":return num("How many bytes are needed for the packed prefix, excluding the width field?",r[3].value,[4,4*i]);
      case "bits":return num("What is the byte value after writing the "+(i===1?"low":"high")+" four bits?",parseInt(r[2].slice(1).map(clean).join(""),2),[p.a,p.b,p.a*16+p.b]);
      case "lanes":return i===1?num("How many of the first four timestamps meet the lower bound?",r[3].slice(1,5).filter(Boolean).length,[0,2,4]):
        i===2?num("How many lanes survive both comparisons?",T.simd(p,3).count,[0,2,4]):
        i===3?num("What is the sum of the selected vector readings before weighting?",T.simd(p,3).sum,[0,100]):
        num("How many readings qualify, including the scalar tail?",T.simd(p,4).count,[0,4,6]);
      case "booking":return pick(`After ${Math.min(i,p.stop,3)} of the three writes, do the seat and hold agree${i===4?" on restart":""}?`,r[2][1],["Consistent","Violation"]);
      case "transfer":return num(i===3?"What must the savings balance be after the transaction ends?":"What is the combined balance after the "+stages[step].toLowerCase()+"?",r[2][i===3?1:3],[1000,1500,1000-p.amount]);
      case "shadow":return pick(`If the machine fails after this step (${stages[step]}), what does restart find?`,r[5][1],["Old","New","Invalid root"]);
      case "wal":return i===1?pick("May page 42 go to disk without forcing any more of the log?",r[2][1],["Yes","No"]):
        num(i===2?"Through which LSN is the log durable after forceUpTo returns?":"What pageLSN reaches disk?",r[1][i],[50,p.page,p.forced]);
      case "checkpoint":return i===1?num("There is one log record at each multiple of ten from 100 through 170. How many does analysis read?",r[5].value,[3,5,8]):
        i===2?pick("P10 was first changed at 120 and P20 at 130. What is the minimum recLSN after analysis?",r[3][1],["None",100,120,130,150]):
        pick("At what LSN does redo start?",r[4][1],["No dirty pages",100,120,130,150]);

      case "locks":return i===3?pick("What value does T2 read?",r[3][1],["Available","Held"]):
        pick("What is the state of T"+(i===1?1:2)+"'s lock after this request?",r[2][i===1?1:2],["Held","Wait","Released"]);
      case "deadlock":{
        const action=i>p.count?`T${p.count} aborts`:i<p.count?`T${i} requests the lock held by T${i+1}`:
          p.cycle?`T${i} requests the lock held by T1`:`T${i} makes no further request`;
        return yn(action+". Does the resulting waits-for graph contain a cycle?",r[3][1]!=="None");
      }
      case "intent":return i===1?num("How many modes are compatible with "+r[0][p.held+1]+"?",r[1].slice(1).filter(x=>clean(x)==="Yes").length,[0,2,5]):
        yn("Must the request for "+r[0][p.ask+1]+" wait?",clean(r[2][1])==="Wait");
      case "phantom":return i===1?yn("Only 1A is available. Does the chosen lock also protect the gap in which 3A could be inserted?",!!p.protect):
        i===2?yn("Must the writer wait before inserting 3A?",clean(r[2][2])==="Wait"):
        pick("Which seats does the second search return?",r[i][1],["1A","3A","1A, 3A"]);
      case "isolation":return i===1?yn("Does T1 keep X after writing A?",!!p.strict):
        i===2?yn("Can T2 read A before T1 finishes?",r[2][1]!=="-"):yn("Must T2 abort?",clean(r[1][2])==="Abort");
      case "timestamp":return i===1?yn("Does the test for this operation use readTS?",!!p.write):
        pick("What is the decision for timestamp "+p.ts+"?",r[3][1],["Grant","Reject"]);
      case "validation":return i===1?num(`Which version must v079 find at commit for this ${p.own?"write":"read"} to pass?`,p.observed,[p.current]):
        i===2?yn("Has the observed version changed?",r[1][1]!==r[2][1]):pick("Does this entry pass validation?",r[3][1],["Pass","Reject"]);
      case "versions":case "snapshot":return yn(`Is the version written at ${clean(r[1][i])} visible at ${p.time}?`,clean(r[3][i])==="Visible");
      case "skew":return i===1?num("Garcia holds no seat. How many rows satisfy the first search?",r[1][i],[1,2]):
        i===2?yn("Does S1's search alone prevent S2 from observing the same empty result?",false):
        pick(`S${i-2} assigns seat ${r[2][i-2]} to Garcia. Does it commit?`,r[3][i-2],["Commit","Abort"]);
      case "join":return num("How many pairs does key "+clean(r[0][i])+" contribute?",r[3][i],[r[1][i],r[2][i],0]);
      case "costs":return i===4?yn("With equal partitions, will a two-pass hash join fit?",!!r[i]):
        num("How many page reads are required for "+r[i].label.toLowerCase()+"?",r[i].value);
      case "merge":return i<3?num("How many passes sort "+r[0][i]+"?",r[2][i],[1,2,3]):num("How many transfers do both sorts and the merge require?",r[3][1]);
      case "quarters":return num("How many orders have we counted through Q"+i+"?",r[4][1],[r[step].value,r[4][3]]);
      case "country":return num(["What is the estimate for US?","How many rows remain after subtracting the three common values?","What is the estimate for FR, rounded to two places?"][step],
        i===2?r[1][4]:r[i===1?3:4][1],[Math.round(1500000/p.distinct),p.us]);
      case "qerror":return i===1?pick("How does the estimate compare with the count?",p.estimate===p.actual?"Equal":p.estimate>p.actual?"High":"Low",["High","Equal","Low"]):
        clean(r[2][1])==="unbounded"?pick("What is the q-error?",r[2][1],[0,1,"unbounded"]):num("What is the q-error to two decimal places?",r[2][1],[1,0]);
      case "chain":return i===1?num("How many pairs can be joined without a Cartesian product?",r.length-1,[2,4,6]):
        num(i===2?"What is the least cost of ABC?":"What is the least cost of ABCD?",i===2?r[4][3]:r.at(-1)[2],[p.ABC,p.ABCD,p.AB+p.CD]);
      case "range":return i===3?pick("Which path does v097 choose?",r[3][1],["Table scan","Index scan"]):
        i===2&&!p.index?yn("Can this file be searched by a range index?",false):num("What cost does v097 assign to the "+r[i].label.toLowerCase()+"?",r[i].value);
      case "methods":return num("What is the cost in units for "+r[i].label.toLowerCase()+"?",r[i].value,[p.outer+p.inner]);
      case "memo":return i<5?pick("Which group receives the expression for "+stages[step].toLowerCase()+"?",r.at(-1)[0].split(":")[0],["G3","G4","G5","G6"]):
        num(`After adding ${p.method?"a hash join":"nested loops"} to G4, how many groups are there?`,new Set(["G1","G2","G3",...r.slice(1).map(row=>row[0].split(":")[0])]).size,[7,8]);
      case "winner":return i===3?pick("Which path wins for this request?",r.at(-1)[1],["Ordered path",p.required?"Scan and sort":"Scan","Tie"]):
        num(i===1?"What does a scan followed by a sort cost?":"What does the scan cost for the requested order?",i===1?p.plain+p.sort:r[4].value,[p.plain,p.ordered,p.sort]);
      case "bloom":{
        const key=r[4][1].split(" ")[1];
        const prompt=`Key ${key} uses positions ${e.positions[key].join(", ")}. `;
        if(i%2)return num(prompt+"How many bits are set after insertion?",r.slice(0,2).flatMap(row=>row.slice(1)).filter(x=>clean(x)==="1").length,[1,3,6]);
        const probe=pick(prompt+"On this evidence alone, is the key in the set?",r[4][2],["No","Maybe"]);
        if(probe.answer==="Maybe") {
          probe.why="All three bits are set. The bits do not tell us which keys set them.";
          probe.followup=pick(`The exact index contains ${r[2][1]}. How do we classify the positive probe for ${key}?`,
            r[4][3],["Present","False positive"]);
        }
        return probe;
      }
      case "filters":return pick("Which filter goes first on row "+i+"?",clean(r[i][1]).split(",")[0],["F1","F2"]);
      case "lookup":return i===3?yn("Does the key constraint justify the rewrite?",clean(r[6][1])==="Unique"):
        num("How many rows remain after the "+(i===1?"scalar test":"join and filter")+"?",r.at(-1)[1],[0,1,2]);
    }
  }

  // Each pair identifies a listing by its first line and a statement in that
  // listing. Different BuzzDB versions often have the same line numbers.
  const lines={
    sales:["18:31","18:39"],tuples:["147:168","147:168","147:162","174:186"],encode:["190:196"],
    offset:["332:333","332:336"],crossing:["332:333","332:336"],disk:["332:336"],
    heap:["589:600"],totals:["488:500","488:500","488:497"],leaves:["589:600"],cost:["589:600"],
    window:["110:112"],trie:["18:40"],learned:["40:103"],endpoint:["40:103"],
    cursor:["642:645","642:651"],predicate:["820:839"],salary:["986:1004","1068:1084"],
    plan:["1206:1209","1206:1239","1206:1254"],layout:["65:102"],pages:["177:184","177:189","177:198"],
    delta:["169:188"],bits:["149:157"],lanes:["42:55","42:59","42:63","42:68"],
    booking:["2080:2100","2080:2110","2080:2118"],transfer:["1798:1816","1798:1816","1798:1821"],
    shadow:["964:969","789:795","789:799"],wal:["1061:1078","1061:1079","1061:1081"],
    checkpoint:["1684:1690","1706:1710","1706:1727"],locks:["2928:2937","2928:2944","2928:2965"],
    deadlock:["2908:2911","2908:2931","2908:2918"],intent:["4029:4031"],
    phantom:["5066:5069","5066:5073","5066:5077"],isolation:["4250:4267","4250:4270","4250:4292"],
    timestamp:["4524:4555","4524:4568"],validation:["4653:4675","4653:4675","4653:4678"],
    versions:["4372:4384"],snapshot:["4260:4271"],skew:["4892:4900","4892:4900","4892:4900","4892:4911"],
    join:["3274:3314","3274:3324"],costs:["2982:2998"],merge:["3274:3278"],
    quarters:["3892:3894"],country:["5252:5261","5252:5265","5252:5280"],qerror:["3994:3996","3994:4001"],
    chain:["5853:5875","5853:5898","5853:5906"],range:["5125:5126","5125:5131","5670:5692"],
    methods:["5203:5206"],memo:["5900:5942","5900:5964","5900:5964","6234:6234","6234:6271"],
    winner:["4918:4931","6920:6921"],bloom:["4595:4602","4595:4617","4595:4602","4595:4617"],
    filters:["4708:4717"],lookup:["4577:4601","4577:4606"]
  };
  const related={
    disk:"The read is in the program. The disk times are assumptions.",
    encode:"The binary representation is for comparison.",
    leaves:"The example adds an index of record addresses to this scan.",
    cost:"The example counts page reads, not the instructions in the scan.",
    transfer:"The banking example specifies the result required of commit and abort.",
    intent:"v073 names the table but implements only S and X.",
    phantom:"v074 locks existing rows. The insert of 3A changes none of them.",
    isolation:"v077 keeps X until the transaction ends. Early release is a comparison.",
    costs:"The disk model counts page transfers. v085 keeps the right input in memory.",
    merge:"The run files belong to the external sort example. v085 sorts in memory.",
    quarters:"The example groups observations by quarter.",
    methods:"This term applies to the index plan.",
    winner:"The example assigns costs to two ways of satisfying a request."
  };
  function source({name,step,p,seq,cap,view}) {
    const at=Math.max(0,step-1);
    if(chapter===4) {
      const a=host.page(seq.slice(0,step),cap).last;
      const line=a?.kind==="delete"?"254:260":a?.index>=cap?"188:207":!a||a.reused?"188:202":"188:232";
      return {line,context:a?`Slot ${a.index}: ${a.kind}${a.success?"":" failed"}`:`${cap} slots`};
    }
    if(chapter===5) {
      const a=T.buffer(name,cap,seq.slice(0,step)).events.at(-1);
      if(name==="pins")return {line:"396:406",context:"The example adds pins and dirty bits to the v015 manager."};
      return {line:a?.writeback?"384:390":a?.hit?"396:402":"396:410",
        context:!a?`${cap} frames`:a.writeback?`Victim: page ${a.evicted}`:`Page ${a.page}: ${a.result}`};
    }
    if(chapter===8) {
      const a=T.hash(name,cap,seq.slice(0,step)).events.at(-1);
      const insert=!a||a.op==="I";
      const line=name==="linear"||name==="tombstone"?(name==="linear"&&a?.result==="Updated"?"515:526":"515:521"):
        insert||name==="quadratic"?"519:538":a.slot<0?"519:554":"519:552";
      return {line,context:name==="tombstone"?"This variant adds deletion and replaces a previous value.":
        name==="quadratic"?"The corrected search follows the insertion sequence.":a?`Key ${a.key}: ${a.path.join(" to ")}`:`${cap} slots`};
    }
    if(chapter===10&&seq&&name!=="trie") {
      const split=step&&spatial.build(seq.slice(0,step)).last.splits.length;
      return {line:view?.mode==="window"?"110:112":view?.mode==="nearest"?"110:128":split?"254:317":step<=6?"65:74":"175:192",
        context:view?.query?view.mode+": "+view.query.join(", "):`${step} points inserted`};
    }
    const statements=lines[name];
    let line=statements[Math.min(at,statements.length-1)];
    if(name==="checkpoint"&&!p.published&&step<=1) line="1684:1687";
    if(name==="locks"&&step===2&&!p.write)line="2928:2937";
    if(name==="predicate"&&p.either)line="820:846";
    if(name==="deadlock")line=step>p.count?"2908:2918":step===p.count?"2908:2931":"2908:2911";
    if(name==="isolation"&&step===3&&p.abort)line="4250:4296";
    if(name==="memo"&&step===5&&!p.method)line="6234:6264";
    if(name==="timestamp")line=!p.write?"4524:4555":step===2&&p.ts>=p.r?"4524:4575":"4524:4568";
    if(name==="validation")line=p.own?(step===3?"4653:4680":"4653:4678"):(step===3?"4653:4675":"4653:4673");
    if(name==="qerror")line=p.estimate===p.actual?"3994:3996":!p.estimate||!p.actual?"3994:3999":"3994:4001";
    if(name==="transfer"&&p.commit)line="1798:1816";
    if(name==="filters"&&step>0&&(step&(step-1)))line="4708:4726";
    if(name==="range"&&step===2&&!p.index)line="5125:5126";
    const e=examples[name];
    const context=e.inputs?T.stages({...e,params:p})[at]:
      name==="trie"?seq[at]||"Empty trie":name==="window"?`Window origin: (${p.x}, ${p.y})`:"Key: "+p.key;
    const variant=name==="phantom"&&p.protect?"Suppose we also lock the range. The insert in this listing would have to wait. v074 does not take such a lock.":
      name==="checkpoint"&&p.published&&p.dirty===2&&step>=3?"v066 tests for earlier redo records. It does not follow T2's undo chain here.":
      name==="offset"&&p.header?"The example adds a file header to the v014 offset.":
      name==="skew"&&!p.ssi?"The comparison omits the v081 cycle test.":
      name==="plan"&&!p.actual?"The intended scan supplies every occupied slot.":
      name==="delta"?"The program stores differences as integers. Packing is a comparison.":
      name==="bloom"?"The example uses sixteen bits and three specified positions per key.":related[name];
    return {line,context:variant??(step?context:"First: "+context)};
  }
  return {predict,source};
}
if(typeof module!=="undefined")module.exports=chapterDecisions;
