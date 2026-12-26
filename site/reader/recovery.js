"use strict";

const recoveryLabs = ({lab,frame,read,active,bar,sequence})=>{

  function booking({stop},step) {
    const n=Math.min(step,stop),held=n>=1,customer=n>=2,record=n>=3;
    return frame("Seat 1A after "+n+(n===1?" write":" writes"),[
      ["State","Seat","Customer","Open hold"],
      ["v050",held?"held":"open",customer?"Garcia":"-",record?"Garcia":"-"],
      ["Agreement",held!==record?active("Violation"):read("Consistent")]
    ],step===4?`On restart the seat is ${held?"held":"open"}. ${held&&!record?"Garcia has no open hold.":"The two tables agree."}`:
      step>stop?`Execution stopped before the ${["","seat update","customer update","hold insertion"][step]}.`:
      ["Seat 1A is open and there is no hold.",
       "The seat is held. No customer has yet been named and no hold has been inserted.",
       "The seat names Garcia. The holds table still has no entry for the reservation.",
       "The new hold names Garcia and seat 1A. The two tables agree."][step]);
  }
  function transfer({amount,commit},step) {
    const debit=step>0,credit=step>=2;
    const finish=step===3;
    const a=1000-amount*(finish?commit:debit), b=500+amount*(finish?commit:credit);
    return frame("Transfer between two accounts",[
      ["Balances","Savings","Checking","Total"],
      ["Initial",1000,500,1500],["Current",a,b,a+b===1500?read(1500):active(a+b)]
    ],[
      "The two accounts contain 1,500 in all. This example specifies what an atomic transfer must do.",
      `Savings has been debited by ${amount}. Until checking is credited, the total is ${a+b}.`,
      `Credit checking by ${amount}. The total is again 1,500. Neither change has been committed.`,
      commit?`Commit retains both entries: ${a} in savings and ${b} in checking.`:
        `Abort must return ${amount} to savings and remove it from checking. In v050, setting ABORTED does neither. The balances shown are the required result.`
    ][step]);
  }
  function shadow({root,newPage},step) {
    const next=1-root, selector=step===3?"Empty":step>=4?next:root;
    const mappings=[null,null];
    mappings[root]=7;
    if(step>=2)mappings[next]=newPage;
    return frame("Logical page P after a restart at this step",[
      ["Physical page",7,step?newPage:"-"],["Contents","Old",step?"New":"-"],
      ["Page table",0,1],["Maps P to",...mappings.map((v,i)=>v==null?"-":read(v,i===selector))],
      ["Root file",active(selector)],["Restart",step===3?"Invalid root":step>=4?"New":"Old"]
    ],[
      `The root selects table ${root}. It maps P to page 7.`,
      `Page ${newPage} contains the new value, but the root still selects page 7 through table ${root}.`,
      `Both tables exist. The root still names table ${root}, so restart uses page 7.`,
      "Both tables are complete. Neither records which one was committed. The empty root supplies no answer and readRoot rejects it.",
      `If these writes have reached storage, the root now selects table ${next} and restart reads page ${newPage}. A stream flush alone does not guarantee this.`
    ][step]);
  }
  function wal({page,forced},step) {
    const target=page, durable=step>=2?Math.max(forced,page):forced;
    return frame("Write order for page 42",[
      ["LSN","Page in memory","Forced log","Page on disk"],
      ["Through",target,durable,step===3?target:50],
      ["Write allowed",!step?"-":target<=durable?read("Yes"):active("No")]
    ],[
      `The disk page reflects record 50. The copy in memory includes update ${page}. The log is durable through ${forced}.`,
      forced<page?`The log ends at ${forced} on disk. Records through ${page} must reach storage before page 42 does.`:
        `The log already includes record ${page} on disk. No further log write is required.`,
      forced>=page?`Calling forceUpTo(${page}) leaves the durable prefix at ${forced}.`:
        `The durable log and the modified page both reach LSN ${page}. Equality suffices to permit the write.`,
      `The disk page now includes record ${page}. This tells us nothing about whether the transaction committed.`
    ][step]);
  }
  function analyze({shared,finish},step) {
    const pages=["1C","1C","Holds","Holds",shared?"1C":"2C",shared?"1C":"2C"];
    const rec=new Map();
    const letters="ABCDEF";
    for(let i=0;i<Math.min(step,6);i++) {
      if(!rec.has(pages[i])) rec.set(pages[i],"4"+letters[i]);
    }
    const status=step<=6||!finish?"Running":step===7?"Committing":"Removed";
    const last=step===0?"Begin":step<=6?"4"+letters[step-1]:step===7?"Commit":"-";
    const page=pages[step-1], first=rec.get(page);
    return frame("Analysis of the booking log for T4",[
      ["Change",...Array.from(letters,(x,i)=>active("4"+x,i===step-1))],
      ["Page",...pages.map((p,i)=>i<step?read(p):"-")],
      ["T4",status,"lastLSN",last],
      ["Dirty pages",...rec.size?rec.keys():["-"]],
      ["recLSN",...rec.size?rec.values():["-"]]
    ],!step?"Begin adds T4 to the transaction table. It changes no data page.":
      step===7?"Commit changes T4's status to committing. The dirty pages may still require redo.":
      step===8?"End removes T4 from the transaction table. It removes no entry from the dirty page table.":
      first===last?`${last} is the first change to ${page}. It becomes both the page's recLSN and T4's lastLSN.`:
      `${last} changes ${page} again. T4's lastLSN advances to ${last}, but redo may still need ${first}. The page keeps recLSN ${first}.`);
  }
  function redoDecision({record,rec,disk}) {
    const inspect=rec>0 && record>=rec, apply=inspect && disk<record;
    const reason=!rec?"No dirty page entry":!inspect?"Before recLSN":!apply?"Already present":"Apply redo";
    return {inspect,apply,reason};
  }
  function redoStages({rec,record}) {
    if (!rec) return ["DPT"];
    if (record<rec) return ["DPT","LSN"];
    return ["DPT","LSN","Page","Result"];
  }
  function redo({record,rec,disk},step) {
    const {inspect,apply,reason}=redoDecision({record,rec,disk});
    const inTable=rec>0;
    const done=step>=redoStages({rec,record}).length;
    return frame("Redo of an update at LSN "+record,[
      ["DPT lookup",step?(inTable?"recLSN "+rec:"Absent"):"-"],
      ["Log test",step>=2&&inTable?record+(inspect?" >= ":" < ")+rec:"-"],
      ["Fetch page",step>=3&&inspect?"pageLSN "+disk:"-"],
      ["Decision",done?active(reason):"-"],
      ["Final pageLSN",done&&inspect?(apply?record:disk):"-"]
    ],!step?"A recLSN of zero denotes an absent entry in this example.":
      !inTable?"The page is absent from the dirty page table. We need not read it.":
      step===1?`The earliest change possibly missing from this page is ${rec}.`:
      !inspect?`Record ${record} precedes ${rec}. Skip it without fetching the page.`:
      step===2?`Record ${record} is at or after ${rec}. Only the page can settle whether to repeat it.`:
      step===3?`The page on disk has pageLSN ${disk}. Redo is necessary only if this is less than ${record}.`:
      apply?`The page reaches only ${disk}. Repeating record ${record} advances its pageLSN to ${record}.`:
      `The page already includes record ${record}, since ${disk} is at least ${record}. Repeating it would be an error.`);
  }
  function undo({txn},step) {
    const chain=[[180,150,120,100],[160,130,110],[170,140]][txn-1];
    const done=chain.slice(0,step);
    return frame("Following T"+txn+" backwards",[
      ["LSN",...chain],["prevLSN",...chain.map((_,i)=>chain[i+1]||0)],
      ["Undo",...chain.map((x,i)=>i<step?read(x):"-")],
      ["CLR next",...done.length?done.map((_,i)=>active(chain[i+1]||0)):["-"]]
    ],!step?`The last update of T${txn} is ${chain[0]}. Undo starts there.`:
      `The compensation record for ${done.at(-1)} has undoNextLSN ${chain[step]||0}. ${chain[step]?"If it survives another crash, undo resumes at "+chain[step]+".":"There is no earlier update of this transaction to undo."}`);
  }
  function checkpoint({published,dirty},step) {
    const suffix=published?[150,160,170]:[100,110,120,130,140,150,160,170];
    const rec=[120,130,0][dirty];
    return frame("Restart after LSN 170",[
      ["Master",published?"LSN 150":"No checkpoint"],
      ["Analysis",step?suffix[0]+" through 170":"-"],
      ["Transactions",step>=2?"T2 and T3":"-"],
      ["Minimum recLSN",step>=2?(published?rec||"None":120):"-"],
      ["Redo from",step>=3?(published?rec||"No dirty pages":120):"-"],
      bar("Analysis reads",step?suffix.length:0,"records")
    ],!step?published?"The master record names 150, the beginning of the published checkpoint.":"There is no published starting point. The first record is at 100.":
      step===1?published?"Analysis reads three records, omitting the five before 150.":"Analysis must read all eight records, including T1's update at 120.":
      step===2?`T2 was active at 150. T3 began at 160. Both were active at the crash.${published?" The snapshot alone would miss T3.":""}`:
      !published?"The first dirty page is P10. Redo starts at 120, not at the beginning of the log.":
      rec?`Page ${rec===120?"P10":"P20"} may lack update ${rec}. Analysis could omit that record. Redo cannot.`:
      "There is no dirty page to redo. T2 still needs record 130 for undo. The v066 test finds no earlier recLSN and so does not fetch that record.");
  }
  return {
    ch16:{
      booking:lab("Interrupted reservation",["ch16-checkbookinginvariant-2080-2129","checkBookingInvariant"],
        {stop:["Stop after writes",2,0,3]},["Hold","Customer","Insert","Restart"],booking),
      transfer:lab("Atomic transfer · required behavior",["atomicity","Atomicity"],
        {amount:["Amount",100,1,1000],commit:["Outcome",0,0,1,["Abort","Commit"]]},["Debit","Credit","Finish"],transfer)
    },
    ch17:{shadow:lab("Publishing a page table",["ch17-recoverymanager-commit-789-810","commit"],
      {root:["Initial table",0,0,1],newPage:["New physical page",9,8,99]},["Copy","Write table","Truncate","Write root"],shadow)},
    ch18:{wal:lab("Log before page",["ch18-buffermanager-forcelogbeforepage-1061-1093","forceLogBeforePageFlush"],
      {page:["Page LSN",95,51,999],forced:["Initially forced",80,50,999]},["Inspect","Force log","Write page"],wal)},
    ch19:{
      analysis:lab("Booking log analysis",["ch19-recoverymanager-analysispass-1444-1492","analysisPass"],
        {shared:["Seat pages",0,0,1,["Separate","Same page"]],finish:["After 4F",0,0,1,["Crash","Commit and end"]]},
        p=>["4A","4B","4C","4D","4E","4F",...p.finish?["Commit","End"]:[]],analyze),
      redo:{...lab("Redo tests",["ch19-recoverymanager-redopass-1615-1662","redoPass"],
        {record:["Update LSN",120,1,999],rec:["recLSN",100,0,999],disk:["Disk pageLSN",90,0,999]},redoStages,redo),decide:redoDecision},
      undo:lab("Undo and compensation",["ch19-recoverymanager-undopass-1671-1747","undoPass"],
        {txn:["Loser",1,1,3,["T1","T2","T3"]]},p=>sequence(5-p.txn,i=>"Undo "+(i+1)),undo)
    },
    ch20:{checkpoint:lab("Analysis and redo",["the-starting-point-for-analysis","Restart example"],
      {published:["Master",1,0,1,["None","Published"]],dirty:["Dirty at checkpoint",0,0,2,["P10 and P20","P20","None"]]},
      ["Read log","Merge tables","Redo start"],checkpoint)}
  };
};
if (typeof module !== "undefined") module.exports=recoveryLabs;
else TraceLabs.register(recoveryLabs);
