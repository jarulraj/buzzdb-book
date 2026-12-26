"use strict";

const concurrencyLabs = ({lab,frame,read,active,bar,sequence})=>{

  function locks({write,abort},step) {
    const blocked=step===2&&write;
    const done=step>=3, reading=step>=2&&!blocked;
    return frame("Two requests for seat 1A",[
      ["Request","T1","T2"],
      ["Mode",write?"X":"S","S"],
      ["Grant",step===0?"-":done?"Released":read("Held"),step<2?"-":blocked?active("Wait"):step===4?"Released":read("Held")],
      ["T2 saw",reading?(write&&!abort?"Held":"Available"):"-"]
    ],!step?"Seat 1A is available. T2 wants to read its status.":
      step===1?write?"T1 has the exclusive lock and marks the seat held. It has not committed.":"T1 takes a shared lock. Reading a seat does not reserve it.":
      blocked?"T2 requires S on 1A. T1 holds X, so T2 cannot yet read the seat.":
      step===2?"Both shared locks can be granted. T2 reads the available seat.":
      step===4?"T2 has released its lock. Its earlier observation does not reserve the seat.":
      !write?"T1 made no change. Releasing its shared lock leaves T2's lock in force.":
      abort?"T1 aborted. T2 acquires the lock and sees the original status, available.":
      "T1 committed. T2 now holds a shared lock. The value it reads, held, describes the seat, not the lock.");
  }
  function deadlock({count,cycle},step) {
    const ids=sequence(count,i=>"T"+(i+1));
    const edges=ids.map((_,i)=>i+1<count?ids[i+1]:cycle?"T1":"-");
    const waits=edges.map((t,i)=>i<step?t:"-");
    const victim=cycle&&step>count;
    const arcs=waits.map((t,i)=>victim&&(t===ids.at(-1)||i===count-1)?"-":t);
    return frame("Waits for: requester to blocker",[
      ["Owner",...ids],["Holds",...ids.map((_,i)=>victim&&i===count-1?"-":String.fromCharCode(65+(i+count-1)%count))],
      ["Waits for",...arcs.map(t=>active(t,t!=="-"))],
      ["Cycle",cycle&&step===count?active([...ids,"T1"].join(" > ")):"None"]
    ],victim?`T${count} has aborted and released its locks. T${count-1} may retry its request.`:
      !step?"Each transaction holds one lock. None is waiting.":
      cycle&&step===count?`T1 already waits, directly or indirectly, for T${count}. A request by T${count} for T1's lock closes the cycle. v069 reports the deadlock to T${count}, the requester.`:
      step===count?`T${count} requests no further lock. It can finish and release the lock T${count-1} needs.`:
      `T${step} needs the lock held by T${step+1}. There is no path back to T${step}.`);
  }
  const modes=["IS","IX","S","SIX","X"];
  function intent({held,ask},step) {
    const compatible=["11110","11000","10100","10000","00000"];
    const granted=compatible[held][ask]==="1";
    return frame("Intention modes on one table",[
      ["Request",...modes],["With "+modes[held],...modes.map((_,i)=>step?active(compatible[held][i]==="1"?"Yes":"No",i===ask):"-")],
      ["Second grant",step<2?"Pending":granted?read(modes[ask]):active("Wait")]
    ],!step?"This table uses the five textbook modes. v073 implements only S and X.":
      step===1?`The first transaction holds ${modes[held]}. The row lists the requests it permits on this table.`:
      `${modes[ask]} ${granted?"is compatible":"conflicts"} with ${modes[held]} on the same table. ${granted?"Both locks can be held.":"The second request waits."} The five-mode rule is not implemented in v073.`);
  }
  function isolation({strict,abort},step) {
    const wait=strict&&step===2;
    const outcome=abort?"Abort":"Commit";
    return frame(strict?"Strict two-phase locking":"Basic two-phase locking",[
      ["Item A","T1","T2"],
      ["Action",step<1?"-":step<3?"Write":outcome,step<2?"-":wait?active("Wait"):step===3&&!strict&&abort?active("Abort"):"Read"],
      ["Read value",step<2||wait?"-":strict&&abort?"Old":read("New")]
    ],!step?"T1 will change A. T2 will read it. v077 releases the write lock at transaction end.":
      step===1?strict?"T1 keeps its exclusive lock after writing A.":"Suppose T1 releases X after writing A. This is a comparison, not the v077 rule.":
      step===2?strict?"T2 cannot read A while T1 holds X.":"T2 reads the uncommitted value. Its fate now depends on T1.":
      strict?`T1 ${abort?"aborts and restores the old":"commits the new"} value before T2 reads. T2 need not abort.`:
      abort?"T2 used a value T1 has withdrawn. T2 must abort too. Holding X until transaction end, as v077 does, prevents this dependency.":
        "T1 committed after T2 read the new value. The early release happened to cause no abort.");
  }
  function phantom({protect},step) {
    const blocked=protect&&step>=2;
    return frame("Repeat the search for available seats",[
      ["Action","Reader","Writer"],
      ["First scan",step?"1A":"-","-"],["Insert 3A","-",step<2?"-":blocked?active("Wait"):"Commit"],
      ["Second scan",step<3?"-":blocked?"1A":active("1A, 3A"),"-"]
    ],!step?"The reader asks for every available seat, including any not yet inserted.":
      step===1?protect?"The range lock covers every matching key. Only 1A is present.":"The reader locks 1A, the only matching record.":
      step===2?blocked?"Inserting 3A would change the protected set. The writer waits.":"The insert changes no locked record. The writer commits 3A.":
      blocked?"The second search still returns only 1A. The insert is waiting for the reader.":
      "The second search finds 1A and 3A. The old row is unchanged. The new one is the phantom.");
  }
  function timestamp({ts,r,w,write},step) {
    const lateReader=write&&ts<r;
    const deny=lateReader||ts<w;
    const ok=step===2&&!deny;
    return frame((write?"Write":"Read")+" at timestamp "+ts,[
      ["Header","readTS","writeTS"],["Before",r,w],["After",ok&&!write?read(Math.max(ts,r)):r,ok&&write?read(ts):w],
      ["Decision",step<2?"-":deny?active("Reject"):read("Grant")]
    ],!step?"The header records the latest read and write timestamps for this tuple.":
      step===1?write?`Compare ${ts} first with readTS ${r}. Only if it passes do we consult writeTS ${w}.`:
        `Compare ${ts} with writeTS ${w}. Equality is permitted.`:
      lateReader?`${ts} is less than readTS ${r}. A later reader has already used the old value. v078 rejects the write without consulting writeTS.`:
      ts<w?`${ts} is less than writeTS ${w}. ${write?"The proposed write would replace a later one.":"The only value available was written too late for this transaction."}`:
      write?`${ts} is at least both ${w} and ${r}. Set writeTS to ${ts}.`:
      `${ts} is at least writeTS ${w}. The read is allowed. The larger of ${r} and ${ts} becomes readTS.`);
  }
  function validation({observed,current,own},step) {
    const mismatch=observed!==current;
    return frame("Validate one observed tuple",[
      ["Set",own?"Write":"Read"],["Saved version",step?observed:"-"],
      ["Version now",step>=2?current:"-"],["Validation",step<3?"-":mismatch?active("Reject"):read("Pass")]
    ],["v079 checks both the read set and the write set before commit.",
      `The ${own?"write":"read"} set records version ${observed} for this tuple.`,
      `The current version is ${current}. Compare it with the saved version, ${observed}.`,
      mismatch?`Version ${current} differs from ${observed}. This ${own?"write":"read"} alone suffices to fail validation.`:
        `Both versions are ${current}. This tuple passes. The remaining entries must pass too.`][step]);
  }
  function chain(times,values,unit) {
    const eligible=time=>times.findIndex(t=>t<=time);
    const stages=({time})=>["Head","Previous","Oldest"].slice(0,eligible(time)<0?times.length:eligible(time)+1);
    const render=({time},step)=>{
      const at=eligible(time);
      const seen=at>=0&&step>at;
      return frame("Read at timestamp "+time,[
        ["Newest first",...times.map((_,i)=>"v"+(times.length-i))],
        ["Written at",...times.map((t,i)=>active(t,i===at&&seen))],[unit,...values],
        ["Search",...times.map((t,i)=>i>=step||seen&&i>at?"-":i===at?read("Visible"):"Too new")]
      ],!step?"Inspect the newest version first. All versions shown have committed.":
        seen?`${times[at]} is the latest write no later than ${time}. `+(unit==="Price"?`The visible price is ${values[at]}.`:"The read timestamp does not disqualify this version."):
        step===times.length?`Even the oldest version, written at ${times.at(-1)}, is too new for ${time}.`:
        `${times[step-1]} is later than ${time}. Follow the link to the preceding version.`);
    };
    return [stages,render];
  }
  function skew({ssi},step) {
    const reject=ssi&&step===4;
    return frame("One customer, two seat assignments",[
      ["Transaction","S1","S2"],["Held at read",step?0:"-",step>=2?0:"-"],
      ["Proposed",step>=3?"1A":"-",step>=4?"1B":"-"],
      ["Outcome",step>=3?"Commit":"-",step<4?"-":reject?active("Abort"):"Commit"],
      ["Assignments",step<3?"None":step===4&&!reject?active("1A, 1B"):read("1A")]
    ],[
      "Garcia may hold at most one seat. Both transactions will test the same condition.",
      "S1 finds no seat held for Garcia. Its search concerns 1B as well as 1A.",
      "S2 also finds none. Neither search included the assignment the other transaction proposes.",
      ssi?"S2 missed S1's assignment of 1A. To explain that read, S2 must precede S1.":"S1 commits 1A. S2 still sees its earlier snapshot, in which Garcia held no seat.",
      ssi?"S2 missed S1's assignment of 1A. S1 missed S2's proposed assignment of 1B. Each read requires its transaction to come first. v081 refuses S2's commit.":
        "S1 wrote 1A and S2 wrote 1B. The write sets are disjoint, so both can commit under snapshot isolation. Garcia now holds two seats."
    ][step]);
  }
  const outcome=["Commit","Abort"];
  return {
    ch21:{locks:lab("Compatibility and release",["ch21-lockmanager-2928-2973","acquire / releaseAll"],
      {write:["T1 mode",1,0,1,["S","X"]],abort:["T1 outcome",1,0,1,outcome]},["T1 grant","T2 request","T1 finish","Release"],locks)},
    ch22:{
      deadlock:lab("Cycle detection",["ch22-directedgraph-2908-2964","cycleFrom"],
        {count:["Transactions",3,2,3],cycle:["Last request",1,0,1,["None","Wait for T1"]]},
        p=>[...sequence(p.count,i=>"T"+(i+1)),...(p.cycle?["Abort requester"]:[])],deadlock),
      intent:lab("Table compatibility",["ch22-lockresource-4029-4078","LockResource"],
        {held:["Held",1,0,4,modes],ask:["Requested",2,0,4,modes]},["First grant","Second request"],intent)
    },
    ch23:{
      phantom:lab("Repeated range scan",["phantoms","Phantoms"],
        {protect:["Protection",0,0,1,["Rows","Range"]]},["Scan","Insert","Repeat"],phantom),
      isolation:lab("Unlock and abort",["strict-two-phase-locking-and-aborts","Lock duration"],
        {strict:["X release",1,0,1,["Early","At end"]],abort:["T1 outcome",1,0,1,outcome]},["Write","Read request","T1 finish"],isolation)
    },
    ch24:{
      timestamp:lab("Timestamp ordering",["ch24-timestamporderingpolicy-4524-4587","TimestampOrderingPolicy"],
        {ts:["Timestamp",110,1,999],r:["readTS",115,0,999],w:["writeTS",105,0,999],write:["Request",1,0,1,["Read","Write"]]},["Inspect","Decide"],timestamp),
      validation:lab("Optimistic validation",["ch24-optimisticconcurrencycontrolpoli-4653-4689","beforeCommit"],
        {observed:["Observed",7,0,999],current:["Current",8,0,999],own:["Set",0,0,1,["Read","Write"]]},["Observe","Compare","Validate"],validation),
      versions:lab("Multiversion read",["ch24-versionmanager-readableversiontu-4372-4391","readableVersionTupleId"],
        {time:["Reader TS",110,0,150]},...chain([120,105,90],[120,115,108],"Read TS"))
    },
    ch25:{
      snapshot:lab("Visible price",["ch25-versionmanager-visibletupleforke-4260-4283","visibleTupleForKey"],
        {time:["Snapshot",160,0,200]},...chain([175,152,110],["19.99","17.50","15.00"],"Price")),
      skew:lab("Write skew",["ch25-serializablesnapshotisolationpol-4892-4930","beforeCommit"],
        {ssi:["Policy",1,0,1,["SI","v081 SSI"]]},["S1 reads","S2 reads","S1 writes","S2 writes"],skew)
    }
  };
};
if (typeof module !== "undefined") module.exports=concurrencyLabs;
else TraceLabs.register(concurrencyLabs);
