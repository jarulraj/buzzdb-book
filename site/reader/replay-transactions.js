"use strict";

function problemScenes({chapter,stage,first,values,host,model,rows,worked,lab,
  trace,frame,cell,lane,strip,flow,split,heading,meter,matrix,series,sum}) {
  if(chapter===16) {
    if(stage===3)return trace("Three files after a crash",2,i=>frame(
      rows.map(([file,seat,hold,key,index,valid])=>lane("File "+file,strip([
        [seat,"cold","Seat"],[hold,"","Hold"],[key,"","Indexed"],
        [i?index:"?",!i?"":index==="Pass"?"used":"hot","Index check"],
        [i===2?valid:"?",i<2?"":valid==="Pass"?"used":"hot","Hold check"]]))).join(""),
      ["Each file describes one seat. The index should list the seat if and only if it is open.",
       "A omits an open seat. B and C both omit a held seat, as required.",
       "B has no hold for its held seat. Checking the index alone misses the error."][i]));
    if(stage===2)return trace("Two orders of writing the pages",2,i=>frame(
      split(...rows.map(([name,seat,hold,key],j)=>heading(name)+
        flow([j?"Remove key":"Mark held","Add hold"],i-1)+strip([
          [i?seat:"Open","cold","Seat"],[i===2?hold:"No",i===2?"used":"","Hold on file"],
          [i?key:"Yes","","Indexed"]]))),
      ["Start each run with the seat open, listed in the index and without a hold.",
       "Changing the index leaves the seat record alone. Changing the seat leaves the index alone.",
       "Both files contain a hold. Only the index-first file still says open in the seat table."][i]));
    const states=[["Start","Open","No","Yes"],...rows];
    return trace("The first two writes",states.length-1,i=>{
      const [,seat,hold,key]=states[i],open=seat==="Open";
      const goodIndex=open===(key==="Yes"),goodHold=!open===(hold==="Yes");
      return frame(flow(states.slice(1).map(s=>s[0]),i-1)+
        strip([[seat,"cold","Seat"],[hold,goodHold?"used":"hot","Hold on file"],[key,goodIndex?"used":"hot","In index"]]),
        !i?"Initially the seat is open, the index contains its address and there is no hold.":
        !goodHold?(open?"There is a hold on file, but the seat is still marked open.":"The seat is held, but there is no corresponding hold on file."):
        !goodIndex?"The seat agrees with the hold but the open-seat index contradicts it.":"The two checks agree.",
        {"Index check":goodIndex?"Pass":"Fail","Hold check":goodHold?"Pass":"Fail"});
    });
  }
  if(chapter===17) {
    const old=worked(1).rows[0].slice(1),copies=worked(2).rows[0][2].split(", ").map(Number);
    const labels=["Seat","Hold","Index"];
    return trace("Logical pages and their physical blocks",first?2:stage===2?4:5,i=>{
      const mapping=old.map((block,j)=>i>j?copies[j]:block);
      const row=(name,blocks)=>lane(name,strip(blocks.map((v,j)=>[v,v===old[j]?"cold":"used",labels[j]])));
      return frame(row("Reader",i<5?old:old.map(()=>"-"))+row("Writer",mapping)+
        lane("Blocks",matrix(6,[...old,...copies].map((b,j)=>cell(b,j<3?i===5?"vacant":"cold":i>j-3?"used":"vacant")))),
        ["The reader keeps the committed mapping. The writer begins with the same three references.",
         "The first write copies the seat. Two pages are still shared.","The hold has been copied. Both mappings still use block 9.",
         "All three copies exist. Abort at this point would discard them.",
         "The new root is durable. The old reader still needs all three original blocks.",
         "The reader has finished. Blocks 4, 7 and 9 can now be reused."][i],
        {"Root":i>=4?"New":"Old","Old blocks reusable":i===5?3:0});
    });
  }
  if(chapter===18) {
    const log=[[10,"T1: S"],[20,"T1: H"],[30,"T2: S"],[40,"Commit T1"]];
    return trace(first?"Two possible evictions":"Commit and crash",first?3:4,i=>{
      const events=first?log.slice(0,3):log;
      const durable=first?0:i<2?0:i===2?30:40;
      const required=worked(1).rows;
      return frame(lane("Log",strip(events.map(([lsn,label],j)=>[lsn,lsn<=durable?"used":first&&j===i-1?"now":"",label])))+
        lane("Page LSN",strip(required.map(([page,,lsn])=>[first&&!i?"-":first&&i<3&&page==="S"?10:first&&i<2?"-":lsn,"cold",page])))+
        (first?i===3?lane("Force through",strip(required.map(([p,,lsn])=>[lsn,"now","Evict "+p]))):"":
          lane("On disk",strip([[i>=2?30:"Old","used","Seat"],["Old","","Hold"],[durable,"cold","Durable log"]]))),
        first?["Neither page has reached disk and the log is still in memory.","T1 changes S at 10.","T1 changes H at 20.",
          "T2 also changes S. Its update belongs to the same page, though T1 is the transaction about to commit."][i]:
          ["The last update of S is 30. H was changed at 20.","Choose S for eviction while T2 is active.",
           "Force through 30 and write S. It includes both seat changes.","Commit T1 and force through 40. H is still absent from disk.",
           "At the crash, update 20 is missing and 30 is present. Repeat 20 and undo 30."][i]);
    });
  }
  if(chapter===19) {
    const {updates,second}=model.restart();
    const events=first?updates:second;
    const applied=events.findIndex(update=>update.apply)+1;
    const log=[[10,"Seat"],[20,"Hold"],[30,"Commit"],[40,"Seat"],[41,"End"],[42,"Abort"],[43,"CLR"]];
    return trace(["First restart","Undo of T2","Second restart"][stage-1],stage===2?3:events.length,i=>{
      const e=stage===2?null:events[i-1];
      const disk={Seat:40,Hold:first?0:20};
      if(e)for(const update of events.slice(0,i))if(update.apply)disk[update.page]=update.record;
      const n=first?4:stage===2?4+i:7;
      const record=e?.record??(stage===2&&i?40+i:0);
      return frame(lane("Log",strip(log.slice(0,n).map(([lsn,label])=>[lsn,lsn===record?"now":"",label])))+
        lane("Disk pageLSN",strip(Object.entries(disk).map(([page,lsn])=>[lsn,e?.page===page?e.apply?"used":"hot":"cold",page])))+
        (stage===2?lane("Seat in memory",cell(i===3?43:40,i===3?"now":"cold","pageLSN")):
          e?lane("Redo test",flow(["LSN "+e.record,"Page "+e.disk,e.apply?"Apply":"Skip"],2)):""),
        stage===2?["The first redo pass has finished. The durable log ends at 40.",
          "Append END for T1.","Append ABORT for T2. Its change at 40 still needs undo.",
          "Force the compensation at 43. A second crash loses the repaired page, not the compensation record."][i]:
          !e?"Both pages are candidates for redo. Compare each update with the page on disk.":
          e.apply?`The disk page has LSN ${e.disk}, earlier than ${e.record}. Redo the change and write the page.`:
          `The disk page has LSN ${e.disk}. It already includes record ${e.record}.`);
    },stage===2?3:applied);
  }
  if(chapter===20) {
    const history=[[40,"Seat"],[80,"Begin ckpt"],["End","Checkpoint"],[110,"Hold"],...(first?[]:[[120,"Commit"]])];
    return trace("Analysis, redo and undo",3,i=>{
      const start=rows[0];
      const target=i===1?start[0]:i===2?start[1]:null;
      return frame(lane("Log",strip(history.map(([lsn,op])=>[lsn,lsn===target?"now":i===3&&first&&[40,110].includes(lsn)?"hot":"",op])))+
        lane("Pass",flow(["Analysis","Redo","Undo"],i-1))+
        (i?lane("Dirty pages",strip([[40,"cold","Seat recLSN"],[110,"cold","Hold recLSN"]])):"")+
        (i===3?lane("Undo",first?flow([110,40],1):cell("None","used")):""),
        ["The checkpoint includes the active booking and the dirty seat. The master points to the beginning of the published checkpoint.",
        "Analysis starts at 80. The checkpoint already describes the seat update.",
        "The checkpoint supplies the number 40, not the contents of record 40. Redo must go back for it.",
        first?"The unfinished booking requires undo in reverse order, from 110 to 40.":"A durable commit cancels undo. It does not cancel redo."][i]);
    },first?2:3);
  }
  if(chapter===21) {
    const order=[["Restore","Unlock","Read"],["Unlock","Read","Restore"]];
    if(first)return trace("What the reader observes",3,i=>{
      const lists=order.map((ops,j)=>{
        const done=ops.slice(0,i),seat=done.includes("Restore")?"Open":"Held";
        return heading(j?"Release first":"Restore first")+flow(ops,i-1)+
          strip([[seat,"cold","Seat"],[done.includes("Unlock")?"Free":"X","","Lock"],
            [done.includes("Read")?rows[j][1]:"-",done.includes("Read")?j?"hot":"used":"","T2 reads"]]);
      });
      return frame(split(...lists),["T1 holds X. T2 has requested S. Both schedules start with the seat held.",
        "The second schedule allows a reader to acquire S before the seat has been restored.",
        "The early reader sees a value that is about to disappear.","Restoring the page does not retract a value already delivered to T2."][i]);
    });
    return trace("Crash during rollback",3,i=>frame(
      flow(["Force CLR","Crash","Restart"],i-1)+
      strip([[i?"Durable":"Pending","cold","Compensation"],[i===3?"Open":"Held",i===3?"used":"hot","Disk seat"],[i===3?"Open":"Wait","","Reader"]] ),
      ["The writer has restored the seat in memory.","The compensation reaches the log before the repaired page reaches disk.",
       "The page still says held. The durable log records the restoration.","Redo the compensation before permitting another reader to inspect the seat."][i]));
  }

  // The arrow has different meanings in a precedence graph and a waits-for graph.
  function graph(forward,reverse,top,bottom) {
    const edge=(on,d,head,label,y)=>on?`<path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2.5"/>
      <path d="${head}" fill="var(--accent)"/><text x="155" y="${y}">${label}</text>`:"";
    return `<svg viewBox="0 0 310 136" role="img" aria-label="${forward?"T1 to T2. ":""}${reverse?"T2 to T1.":""}${!reverse&&!forward?"No edges":""}" text-anchor="middle" fill="var(--ink)" font-size="13">
      ${edge(forward,"M53 50 Q155 8 257 50","M258 51l-12 1 4 -10Z",top,17)}
      ${edge(reverse,"M257 86 Q155 128 53 86","M52 85l12 -1 -4 10Z",bottom,129)}
      ${[35,275].map((x,j)=>`<circle cx="${x}" cy="68" r="25" fill="var(--accent-soft)" stroke="var(--accent)"/>
        <text x="${x}" y="73" font-size="16" font-weight="600">T${j+1}</text>`).join("")}</svg>`;
  }
  if(chapter===22&&first||chapter===23&&!first) {
    const convert=chapter===23;
    return trace("Waits-for graph",2,i=>{
      const waits=host.T.examples.ch22.deadlock.render({count:2,cycle:1},i).rows[2].slice(1);
      const held=convert?["S on A","S on A"]:["X on A","X on B"];
      return frame(strip(held.map((v,j)=>[v,j<i?"hot":"cold","T"+(j+1)+" holds"]))+
        graph(waits[0]!=="-",waits[1]!=="-",convert?"Convert S to X":"Request B",convert?"Convert S to X":"Request A"),
        !i?"An arrow runs from the waiting transaction to the holder of the conflicting lock.":
        i===1?"T1 waits for T2. T2 can still proceed.":convert?"Each shared holder prevents the other conversion. Neither write has occurred.":
        "The request by T2 closes the cycle. v069 reports it to T2. Undo its write before releasing its lock.");
    });
  }
  if(chapter===22) {
    return trace("Seat locks and a flight lock",3,i=>frame(
      ["Lock A before B","Lock the flight"].map((label,j)=>lane(label,
        matrix(3,["T1","T2","T3"].map((id,k)=>cell(i<=k?"-":k===0?j?"Flight":"A":k===2&&!j?"C":"Wait",
          i<=k?"vacant":k===0||k===2&&!j?"used":"hot",id))))).join(""),
      ["T1 and T2 need A and B. T3 needs C. All locks are exclusive. Each buyer takes individual seat locks in order or one lock on the whole flight.",
       "Consider the first request by T1 under each rule.","T2 waits before it can acquire B.",
       "The seat rule leaves C available. The flight rule excludes T3 as well."][i]));
  }
  if(chapter===23) {
    return trace("Precedence graph",4,i=>frame(
      flow(["Read 1","Read 2","Write 1","Write 2"],i-1)+graph(i>=4,i>=3,"R1 precedes W2","R2 precedes W1"),
      ["Both clerks will decide from the value they read.","T1 reads open and releases S.","T2 also reads open and releases S.",
       "T1 writes and commits. T2 read the old value before this write.",
       "T2 writes and commits. T1 read before this write. The two directions preclude a serial order."][i],
      {Seat:i===4?"T2":i===3?"T1":"Open",Confirmations:Math.max(0,i-2)}));
  }
  if(chapter===24) {
    if(first) {
      return trace("Reading B at timestamp 10",2,i=>frame(
        lane("Timestamps",strip([[5,i===2?"used":"cold","Open"],[10,"now","Inventory"],[20,i?"hot":"cold","Held"]]))+
        lane("Visible at 10",strip(rows.map(([value,ts,visible],j)=>
          [i>j?visible:"?",i>j?visible==="Yes"?"used":"hot":"",value+" at "+ts]))),
        ["The booking has committed before the inventory asks for B.",
         "The version written at 20 is too recent. There is an earlier version.",
         "The newest version no later than 10 was written at 5. It says open."][i]));
    }
    return trace("Taking the lock before the read",3,i=>frame(
      lane("Inventory",flow(["S on B","Read B","Release"],i-1))+lane("Booking",flow(["X request",i?"Wait":"?",i===3?"Obtain X":"?"],i-1)),
      ["The inventory requests S on B while still examining A.","The booking cannot obtain X.","The inventory reads the open B.",
       "Only after the release can the booking replace B."][i]));
  }
  if(chapter===25) {
    if(first)return trace("Read-write dependencies",2,i=>frame(
      strip(["A","B","C"].map((name,j)=>[name,j<i?"hot":"used",j<i?"Removed":"Assigned"]))+
      graph(i===2,i>=1,"T1 read B","T2 read A"),
      ["Both transactions counted three pilots in the same snapshot.",
       "T1 removes A, which T2 had counted. T2 still acts on its earlier count.",
       "T2 removes B, which T1 had counted. In either serial order the second count would be two."][i],
      {"Pilots left":3-i,Minimum:2}));
    return trace("A common write",2,i=>frame(
      lane("Additions",strip([["D","cold","T1"],["E","cold","T2"]]))+
      lane("Flight row",strip([["T1",i?"used":"","First writer"],["T2",i===2?"hot":"",i===2?"Retry":"Second writer"]])),
      ["Both transactions start with the same flight row. Each writes that row as well as its own pilot record.",
       "T1 commits. T2 still has the old flight row in its snapshot.",
       "T2 must retry because it too wrote the flight row. Its addition of E alone would not conflict with the addition of D."][i]));
  }
  throw Error("Missing problem diagram for chapter "+chapter);
}
if(typeof module!=="undefined")module.exports=problemScenes;
