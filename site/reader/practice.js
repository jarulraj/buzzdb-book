"use strict";

// Each reader supplies the same replay functions it uses to draw the explorer.
// Exercises select inputs and inspect the result; they do not run a second simulator.
function practiceModels({simulate,tree,search,recovery}) {
  const question=(prompt,answer,choices,why)=>({prompt,answer,choices:[...new Set(choices)],why});

  function policies(seq,cap,id) {
    const events=simulate(seq,cap);
    const misses=events.filter(e=>!e[id+"_hit"]).length;
    const victims=events.filter(e=>e[id+"_evicted"]!==null);
    return {events,misses,writes:victims.length,first:victims[0]?.step};
  }
  function bufferQuestion({seq,cap,step}) {
    const events=simulate(seq,cap), next=events[step], prev=events[step-1];
    if(!next) return;
    const id=["fifo","lru","twoq"][step%3];
    const name={fifo:"FIFO",lru:"LRU",twoq:"2Q"}[id];
    const residents=id==="twoq"?[...(prev?.twoq_fifo||[]),...(prev?.twoq_lru||[])]:prev?.[id]||[];
    const victim=next[id+"_evicted"];
    const answer=next[id+"_hit"]?"Hit":victim===null?"Use a free frame":"Evict "+victim;
    const why=next[id+"_hit"]?`Page ${next.page} is resident. `+(id==="fifo"?"A hit does not change arrival order.":
      id==="twoq"&&prev.twoq_fifo.includes(next.page)?"Its first hit moves it to the hot list.":"It becomes the most recently used page."):
      victim===null?"The pool is not full.":id==="lru"?`Page ${victim} was used least recently.`:
      id==="fifo"?`Page ${victim} arrived first. A later hit cannot change its place in the queue.`:
      prev.twoq_fifo.length?`Page ${victim} heads the cold queue. Hot pages are ineligible while this queue is nonempty.`:
      `The cold queue is empty. Page ${victim} is last on the hot list.`;
    return question(`Request ${step+1} is for page ${next.page}. What does ${name} do?`,answer,
      ["Hit","Use a free frame",...residents.map(x=>"Evict "+x)],why);
  }
  function contrast(seq,a,b,buffer) {
    if(a===b) return "The capacities are equal. The two runs are identical.";
    const [small,large]=[Math.min(a,b),Math.max(a,b)];
    if(buffer) {
      const x=policies(seq,small,"fifo"),y=policies(seq,large,"fifo");
      const diff=x.events.findIndex((e,i)=>e.fifo_hit!==y.events[i].fifo_hit);
      if(diff<0) return "Both runs have the same hits and misses so far.";
      const hit=x.events[diff].fifo_hit?small:large;
      const event=`At request ${diff+1} the runs first disagree. Only the pool of size ${hit} still has page ${seq[diff]}.`;
      return event+(x.misses<y.misses?" The larger pool now has more misses in total.":"");
    }
    const keys=new Set();
    const diff=seq.findIndex(k=>keys.add(k).size>small);
    return diff<0?"All distinct keys still fit in a single leaf in both trees.":
      `The first split occurs at insertion ${diff+1} (key ${seq[diff]}). At that point the other tree still has room in its root.`;
  }
  function treeQuestion({seq,cap,step}) {
    if(step===seq.length) return;
    const key=seq[step], {last}=tree(seq.slice(0,step+1),cap);
    const prompt=`Insert (${key}, ${key}). `;
    if(last.previous!==undefined)
      return question(prompt+"What value is stored for this key?",String(last.previous+key),
        [...new Set([0,key,last.previous,last.previous+key,last.previous+key+1])].sort((a,b)=>a-b).map(String),
        `The key is present. v033 adds the new value to the old one: ${last.previous} + ${key} = ${last.previous+key}.`);
    if(last.splits.length>1) {
      const split=last.splits.at(-1);
      return question(prompt+"Which key does the last internal split promote?",String(split.separator),
        [...split.left.keys,split.separator,...split.right.keys].map(String),
        `The leaf copies ${last.splits[0].separator}. The last internal node removes ${split.separator} and passes it to ${split.newRoot?"a new root":"its parent"}.`);
    }
    const keys=last.splits.length?[...last.splits[0].left.keys,...last.splits[0].right.keys]:last.target.keys;
    const mid=Math.floor(keys.length/2);
    return question(prompt+"Which key does the leaf copy to its parent?",last.splits.length?String(keys[mid]):"No split",
      [...keys.map(String),"No split"],last.splits.length?
      `In [${keys.join(", ")}], index ${mid} holds ${keys[mid]}. This key also stays in the right leaf.`:
      `The leaf has ${keys.length} of its ${cap} entries in use. It has not overflowed.`);
  }
  function recoveryQuestion({name,p,step}) {
    const lab=recovery[name];
    const count=typeof lab.stages==="function"?lab.stages(p).length:lab.stages.length;
    if(step>=count) return;
    const frame=lab.render(p,step+1);
    if(name==="analysis") {
      if(step>=6) return question("What happens to T4 in the transaction table?",frame.rows[2][1],
        ["Running","Committing","Removed"],frame.note);
      const page=frame.rows[1][step+1].slice(1);
      const pages=frame.rows[3], rec=frame.rows[4][pages.indexOf(page)];
      return question(`After ${String(frame.rows[0][step+1]).slice(1,-1)}, what is recLSN for ${page}?`,
        rec,["4A","4B","4C","4D","4E","4F"],frame.note);
    }
    if(name==="undo") {
      const chain=frame.rows[0].slice(1);
      return question(`After undoing ${chain[step]}, what is the undoNextLSN of the compensation record?`,
        String(chain[step+1]??0),[...chain,0].map(String),frame.note);
    }
    const {reason,inspect,apply}=lab.decide(p);
    if(step===0) return question("Is this page in the dirty page table?",p.rec?"Yes":"No",["Yes","No"],frame.note);
    if(step===1) return question(`Must redo fetch the page for record ${p.record}?`,inspect?"Yes":"No",["Yes","No"],frame.note);
    if(step===2) return question(`The disk page has LSN ${p.disk}. Does it include update ${p.record}?`,
      apply?"No":"Yes",["Yes","No"],`The test is pageLSN >= record.lsn. Equality is sufficient.`);
    return question("What is the decision for this update?",reason,["Already present","Apply redo"],frame.note);
  }

  function treeStats(seq,cap) {
    const {root,last}=tree(seq,cap);
    const levels=[];
    let row=[root];
    while(row.length) {
      levels.push(row.map(n=>n.keys));
      row=row.flatMap(n=>n.children||[]);
    }
    return {levels,splits:last?.splits.map(s=>s.separator)||[],cascade:last?.splits.length>1&&last.splits.at(-1).newRoot};
  }

  // Chapter 9 specifies counts but not a placement. This is one concrete file.
  // 14 increasing entries with maxKeys=8 give leaves [1..4], [5..8], [9..14].
  function interval(placement) {
    const {root}=tree(Array.from({length:14},(_,i)=>i+1),8);
    const scan=search(root,2,13);
    const pages=scan.keys.map(k=>placement[k-2]);
    const leaves=scan.visited.map((leaf,i)=>({id:"L"+(i+1),keys:leaf.keys}));
    const addresses=new Map(scan.keys.map((key,i)=>[key,pages[i]]));
    const groups=new Map();
    for(const [key,page] of addresses) {
      if(!groups.has(page)) groups.set(page,[]);
      groups.get(page).push(key);
    }

    // A hit changes the key being reported, but neither the frame nor the I/O count.
    function trace(grouped) {
      const steps=[],reads=[];
      let index=null,data=null;
      function visit(page,keys=[]) {
        const hit=keys.length>0&&page===data;
        if(!hit) reads.push(page);
        if(keys.length) data=page;
        else index=page;
        steps.push({index,data,page,keys,hit,reads:reads.length});
      }
      visit("Root");
      for(const leaf of leaves) {
        visit(leaf.id);
        if(!grouped) for(const key of leaf.keys) {
          if(addresses.has(key)) visit(addresses.get(key),[key]);
        }
      }
      if(grouped) {
        index=null; // The saved addresses suffice. No leaf needs to remain pinned.
        for(const [page,keys] of groups) visit(page,keys);
      }
      return {steps,reads};
    }
    const direct=trace(false),batched=trace(true);
    return {keys:scan.keys,pages,stop:scan.stop,separators:root.keys,leaves,addresses,groups,
      direct:direct.reads,batched:batched.reads,steps:{direct:direct.steps,batched:batched.steps}};
  }

  // The seat example omits administrative records. In v061, END for T1 and
  // ABORT for T2 take 41 and 42 when the durable log ends at 40.
  function restart(seat=40,hold=0) {
    const pages={Seat:seat,Hold:hold};
    const records=[[10,"Seat"],[20,"Hold"],[40,"Seat"]];
    const first={};
    const redo=([record,page])=>{
      const disk=pages[page],rec=first[page]??=record;
      const decision=recovery.redo.decide({record,rec,disk});
      if(decision.apply) pages[page]=record;
      return {record,page,disk,rec,...decision};
    };
    const updates=records.map(redo);
    // v061 flushes each applied redo. The exercise loses only the later
    // repaired seat page, after the compensation record has been forced.
    const second=[...records,[43,"Seat"]].map(redo);
    return {updates,second,pages};
  }
  // Read numerical answers from the worked example rather than a separate key.
  // The three full replays have their own models rather than a row table.
  function problemQuestion(chapter,stage,values,problem) {
    const report=problem?.run(values,stage);
    const r=report?.rows;
    const ask=(prompt,answer,choices)=>({prompt,answer:String(answer),choices});
    const yes=(prompt,condition)=>ask(prompt,condition?"Yes":"No",["Yes","No"]);
    const first=stage===1;
    switch(chapter) {
      case 1:return first?
        yes("Can any test of these two messages distinguish a second sale from a repeated delivery?",false):
        ask("Different sales now have different numbers. A second delivery retains the original number. How much does the store owe if it receives file 2 alone?",r[1][3]);
      case 2:return first?
        ask("What total does a program that reads both product numbers as integers report for 7?",r[1][2]):
        ask("Suppose we read, store and index the product numbers as strings. After reloading the file, what total belongs to 07?",r[0][2]);
      case 3:return first?
        ask("Number bytes and pages from zero. There is no file header. At what byte does page 17 begin?",r[0][1]):
        ask("Start with an empty buffer and request page 17 once. The v014 constructor loads every page. The other manager loads pages on demand. Counting one read per page loaded, how many reads does the second manager save, including construction?",r[0][3]-r[1][3]);
      case 4:return first?
        ask("After the three operations shown, what would a correction made at the saved address change?",r[2][2],["Sale 1","Sale 2","Neither sale"]):
        ask("The clerk saved generation 1 with the address. After the restart, which scheme would wrongly accept that address?",r.find(row=>row[2]==="Accept")[0],["Counter on disk","Counter in memory only","Both","Neither"]);
      case 5:return first?
        ask("How many times does the program load a page from disk during these two passes?",r[1][2]):
        ask("The program must now print in page order from 0 to 5. In which order should it count the records to minimize disk reads?",r[1][0]==="Down"?"5 to 0":"0 to 5",["0 to 5","5 to 0","Either order"]);
      case 6:{
        const trace=first?"DDABCD":"DABCD";
        const cost=id=>{const a=policies([...trace],3,id);return a.misses+a.writes;};
        return ask("For "+[...trace].join(" ")+", how many transfers does 2Q save relative to LRU?",cost("lru")-cost("twoq"));
      }
      case 7:return first?
        ask("We delete a sale for 9 from page 3, slot 6. How must we change the index entry?","Subtract 9 and remove (3, 6)",["Subtract 9 only","Remove (3, 6) only","Subtract 9 and remove (3, 6)","Remove the product entry"]):
        ask("Start again with all 100 sales and five empty LRU frames. For each slot from 0 through 9, visit pages 0 through 9 in increasing order. Keep the buffer between passes. How many data pages are loaded, counting reloads?",r[1][2]);
      case 8:return first?
        ask("In the original file order, what does the linear lookup return for 15?",r[0][3],["100","200","300","Absent"]):
        ask("Insert 35 after 5, 25 and 15. Now use the insertion rule for lookup as well. How many slots does a search for 45 examine, including the first empty slot?",report.run.events.at(-1).path.length);
      case 9:{
        const {direct,batched}=interval(values.seq);
        return first?ask("Start cold. Count one root, three leaves and the data reads in key order. How many reads in all?",direct.length):
          ask("The records may now be reported in any order. Start cold in each run. How many reads do we save by collecting the twelve addresses and visiting each data page once, compared with fetching records in key order?",direct.length-batched.length);
      }
      case 10:return first?
        ask("How many data pages must we read if we start with the name index?",r[0][2]):
        ask("For the same query, how many fewer data pages does the R-tree plan read than the name index plan?",r[0][2]-r[1][2]);
      case 11:return first?
        ask("Which sales does the v035 driver actually include in the sum, in order?",r[1][1],["A, B, C, D","B, C, D","B, A, B","A, B, A, B"]):
        ask("Only the amount of B has changed, from 5 to 18. What is the absolute difference between the two sums now?",Math.abs(r[0][3]-r[1][3]));
      case 12:return first?
        ask("If each call on the scan returns one pair, how many calls does the selection make to obtain its first result?",r.length):
        ask("The slots on page 1 are now reversed. What amount does the selection return first?",r[1][3]);
      case 13:return first?
        ask("Suppose we group first and then require the sum to exceed 10. How many products appear in this report?",r[0].slice(1).filter(x=>x>10).length):
        ask("Use the same four sales. This time discard each sale of 10 or less before grouping. How many products appear in the report?",r[0].slice(1).filter(x=>x!=="Absent").length);
      case 14:return first?
        yes("Both programs print a grand total of 12. Would a comparison of their (key, sum) pairs also give equality?",r[0][1]===r[1][1]&&r[0][2]===r[1][2]):
        ask("How many tuples reach the grouping operator, counting repetitions?",r.reduce((n,row)=>n+row[2].split(", ").length,0));
      case 15:return first?
        ask("Each column occupies eight pages and eight rows qualify. We read every filter page and each required amount page once. How many pages do we read in the worst case?",Math.max(...r.map(row=>row[3]))):
        ask("A filter value of 1 selects an amount. Sort just the filter column into ascending order. If the program then pairs entries by position, ignoring the old row numbers, what sum will it print?",r[1][2]);
      case 16:return first?
        yes("First mark the seat held and then insert the hold. If the system stops here, does the index still offer the seat?",r[1][3]==="Yes"):
        stage===2?ask("Suppose only the first two writes reach disk. In which order would a scan of the seat table offer a seat that already has a hold?",r.find(row=>row[1]==="Open"&&row[2]==="Yes")[0],["Seat first","Index first","Both","Neither"]):
        ask("The index must list exactly the open seats. Every held seat must have a hold. Which file passes the index check but violates the second rule?",r.find(row=>row[4]==="Pass"&&row[5]==="Fail")[0],["A","B","C"]);
      case 17:return first?
        ask("Immediately after copying the hold, which physical block supplies the index to the writer?",r[1][3]):
        stage===2?yes("After the writer commits, may block 9 be reused while the old reader remains?",r[1][2]!=="None"):
        ask("The writer committed and the last old reader has finished. How many superseded blocks may now be reused?",r[1][2].split(", ").length);
      case 18:return first?
        ask("Under write-ahead logging, just before T1 commits, through which LSN must the log be forced at a minimum to write page S to disk?",r[0][2]):
        ask("Only S reaches disk. T1's commit is durable and T2 is unfinished at the crash. Which update LSN must be undone?",r.find(row=>row[2]==="Undo")[0]);
      case 19:{
        const {updates,second}=restart();
        return first?ask("Which update LSN must the first redo pass apply?",updates.find(u=>u.apply).record):
          stage===2?ask("Redo writes the hold page. Undo restores the seat in memory and sets its pageLSN to 43. The log reaches 43 on disk. The machine fails again before the seat page is written. What pageLSN will restart find on the seat page on disk?",second.at(-1).disk):
          ask("The compensation at 43 reached disk, but the repaired seat page did not. At the second restart, which LSN must redo apply to that page?",second.find(u=>u.apply).record);
      }
      case 20:return first?
        ask("The checkpoint has been published. At the crash the booking is unfinished and the log is durable through 110. At which LSN should the redo scan begin?",r[0][1]):
        yes("The booking commits durably at 120. Neither page has been written. May recovery now omit update 40 from redo?",r[0][1]>40);
      case 21:return first?
        ask("Suppose the writer releases X before restoring the seat. What can the reader see in the interval?",r[1][1],["Open","Held"]):
        ask("The compensation record is durable, but the disk page still says held. What must recovery do?",r[0][2],["Skip compensation","Redo compensation","Commit the booking"]);
      case 22:return first?
        ask("Each buyer has written the seat it has locked. T1 requests X on B, then T2 requests X on A. Whose request closes the cycle?","T2",["T1","T2","Neither"]):
        ask("T1 holds its first lock. T2 and T3 now request theirs. Which rule both prevents a cycle between T1 and T2 and allows T3 to lock seat C immediately?",r.find(row=>row[2]==="May proceed")[0],["Take A before B","Lock the flight","Either rule","Neither rule"]);
      case 23:return first?
        yes("Both clerks release S after reading. T1 marks the seat held and commits. T2 then marks it held for a different customer and commits. Could both have read an open seat in a serial execution?",false):
        ask("Both retain S and request conversion to X. How many conversions can be granted before either releases S?",0);
      case 24:return first?
        ask("The booking commits before the inventory reads B. Both versions remain. Which value does multiversion timestamp ordering return to the inventory at timestamp 10?",r.find(row=>row[2]==="Yes")[0],["Open","Held","Reject"]):
        ask("Instead, the inventory obtains S on B before the booking requests X on B. The inventory keeps its lock until it finishes. Which request must wait?","X",["S","X","Neither"]);
      case 25:return first?
        ask("T1 removes A and T2 removes B. Each reads the same snapshot and writes only the row it removes. How many pilots remain under snapshot isolation?",r[0][2].split(", ").length):
        ask("T1 adds D and T2 adds E from the same snapshot. Each also writes the flight row. Under snapshot isolation the first writer to commit wins. T1 commits first. Which transaction must retry?",r[1][2],["T1","T2","Both","Neither"]);
      case 26:return first?
        ask("If we total the amounts in the joined file, what sum do we obtain?",r.reduce((sum,row)=>sum+row[2],0)):
        ask("Sum by product before joining. How many joined pairs now carry the subtotal?",r.length);
      case 27:return first?
        ask("How many credits belong to films with both attributes?",r[0][2]):
        ask("Now the same 100 films have both attributes. The join builds a hash table on the selected films, one entry per film. Which statement compares the independence estimate with the actual space needed?",r[0][3]==="Yes"?(r[1][3]==="Yes"?"Both fit":"Only the estimate fits"):(r[1][3]==="Yes"?"Only the actual set fits":"Neither fits"),["Both fit","Only the estimate fits","Only the actual set fits","Neither fits"]);
      case 28:return first?
        ask("Count one row for each credit that satisfies all three joins, even if two roles have the same performer. How many rows remain?",r[0][5]):
        ask("Charge one unit per row produced by each join. What is the total cost of joining AB to CD, including both pairs?",r[0][4]);
      case 29:return first?
        ask("Assuming independence, how many rows satisfy both predicates?",r[0][0]):
        stage===2?ask("The sets coincide. At the actual number of matches, which path costs less?",r[1][3],["Table scan","Index scan"]):
        ask("Use an index scan for both files, even if the optimizer would choose a table scan. Start cold and retain every page read. Counting only data pages, how many more reads does the scattered file require than the packed file?",r[1][2]-r[0][2]);
      case 30:return first?
        ask("How many extra cost units does the second client incur if the optimizer discards the index path?",r[1][4]):
        ask("If sorting costs only 8, what is the least cost of satisfying the second client?",Math.min(r[1][1],r[1][2]));
      case 31:return first?
        ask("The function credits each sale of 101 once. How many matching catalog rows for 101 must the join find to give the same sum for every possible set of sales?",r.find(row=>row[1]===row[2])[0]):
        stage===2?ask("Product 422 tests bits 1, 5 and 12. Before any exact lookup, what can the Bloom filter alone say about membership?",r[0][2],["No","Maybe"]):
        ask("A filter probe costs 1 unit and an exact lookup costs 4. Without the filter each sale requires one lookup. With it, only a possible match requires one. Nothing is cached. How many cost units does the filter save on this batch?",r.at(-1)[3]-r.at(-1)[4]);
    }
    throw Error("Unknown problem: "+chapter);
  }

  return {problemQuestion,policies,contrast,bufferQuestion,treeQuestion,recoveryQuestion,treeStats,interval,restart};
}
if(typeof module!=="undefined") module.exports=practiceModels;
