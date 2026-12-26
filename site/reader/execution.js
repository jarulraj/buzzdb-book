"use strict";

const executionLabs = ({lab,frame,read,active,bar,sequence})=>{

  const groupSource=["ch13-hashaggregationoperator-open-986-1031","HashAggregationOperator"];
  const bounds={low:["Lower bound",2,0,9],high:["Upper bound",7,0,10]};
  const keys=[1,3,5,3,7], amounts=[9,10,8,20,12];
  function cursor({empty},step) {
    // v035 advances the counter but retains currentPage. open() has
    // already consumed the first slot by the time next() is called.
    const pages=[["A","-",empty?"-":"B","-"],["-","C","-","D"]];
    const occupied=p=>p.filter(x=>x!=="-");
    const actual=occupied(pages[0]).concat(occupied(pages[0]));
    const wanted=pages.flatMap(occupied);
    const returned=(arr,start)=>sequence(4,i=>step<i+2?"-":arr[i+start]||"EOF");
    const current=actual[step-1], intended=wanted[step-2];
    const note=!step?"Page and slot numbers both start at zero.":
      step===1?"open() loads A. The driver has not yet asked for its first tuple.":
      !current?`v035 reports end of file. ${intended?"The next tuple should have been "+intended+".":"The two scans have both finished, with different results."}`:
      current==="A"?"The page counter advances to 1, but the scan still holds page 0. Reading slot 0 supplies A again.":
      step===2?"The first next() replaces A by B. Only now does the driver ask for the tuple.":
      "The scan is still on page 0. It supplies B a second time instead of reading page 1.";
    return frame("Two pages, four slots shown per page",[
      ["Slot",0,1,2,3],...pages.map((p,i)=>["Page "+i,...p.map(t=>active(t,!!step&&!i&&actual[step-1]===t))]),
      ["Call","next 1","next 2","next 3","next 4"],["v035",...returned(actual,1)],["Intended",...returned(wanted,0)]
    ],note);
  }
  function predicate({low,high,either},step) {
    const left=keys.map(x=>x>low), right=keys.map(x=>x<high);
    const keep=keys.map((_,i)=>either?left[i]||right[i]:left[i]&&right[i]);
    const values=keys.filter((_,i)=>i<step&&keep[i]);
    const i=step-1;
    const first=`${keys[i]} > ${low} is ${left[i]}.`;
    const reason=left[i]===!!either ? `That settles the ${either?"disjunction":"conjunction"}. The second comparison is unnecessary.`:
      `We must also test ${keys[i]} < ${high}, which is ${right[i]}.`;
    const shows=f=>keys.map((x,i)=>i<step?f(x,i):"-");
    return frame("key > "+low+(either?" OR ":" AND ")+"key < "+high,[
      ["Scan",...keys.map((x,i)=>active(x,i===step-1))],
      ["First test",...shows((_,i)=>Number(left[i]))],
      ["Second test",...shows((_,i)=>left[i]===!!either?"skip":Number(right[i]))],
      ["Output",...shows((x,i)=>keep[i]?read(x):"-")]
    ],step?`${first} ${reason} Rows returned so far: ${values.length}.`:"Each row is tested from left to right. A skipped comparison cannot change the answer.");
  }
  function salary({raise},step) {
    const wages=[90000,75000,raise,85000,95000];
    const groups=[[],[]];
    wages.slice(0,step).forEach((v,i)=>groups[i%2].push(v));
    const sums=groups.map(g=>g.reduce((a,b)=>a+b,0));
    const group=(step-1)%2;
    return frame("Hash table after "+step+(step===1?" input row":" input rows"),[
      ["Department","Engineering","Sales"],
      ["Count",...groups.map(g=>g.length||"-")],
      ["Sum",...groups.map((g,i)=>g.length?active(sums[i],step%2!==i):"-")],
      ["Sum / count",...groups.map((g,i)=>g.length?Number((sums[i]/g.length).toFixed(2)):"-")]
    ],!step?"There is no entry for either department yet.":
      `${group?"Sales":"Engineering"}: ${sums[group]-wages[step-1]} + ${wages[step-1]} = ${sums[group]}. ${step===5?"The input is exhausted. Each sum divided by its count now gives the final average.":"The other department's sum is unchanged."}`);
  }
  function plan({low,high,attr,mode=2,actual=0},step) {
    // On one page v044 preloads the first tuple, then advances before getOutput().
    const input=actual?keys.slice(1):keys, amountsIn=actual?amounts.slice(1):amounts;
    const matches=input.map(x=>x>low&&x<high);
    const groups=new Map();
    const where="WHERE {1} > "+low+" and {1} < "+high;
    const title=(actual?"v044 scan: ":"")+["Scan all rows",where,"SUM{"+attr+"} GROUP BY {1} "+where][mode];
    const path=["Scan","Select","Hash group"].slice(0,mode+1);
    const rows=[["Input to root",...path.map((op,i)=>active(op,i===step-1))],
      ["Field 0",...input],["Field 1",...amountsIn]];
    if(mode) rows.push(["Select",...input.map((k,i)=>step>=2&&matches[i]?read(k):"-")]);
    if(mode===2) {
      if(step>=3) input.forEach((x,i)=>{if(matches[i])groups.set(x,(groups.get(x)||0)+(attr===1?x:amountsIn[i]));});
      rows.push(["Groups",...groups.size?[...groups.keys()]:["-"]],
        ["Sum",...groups.size?[...groups.values()].map(x=>active(x)):["-"]]);
    }
    const count=matches.filter(Boolean).length;
    const scan=actual?"On one page, v044 loads (1, 9) in open() and advances past it in next().":
      "The intended scan supplies all five pairs. The v044 scan omits (1, 9).";
    const difference=1>low&&1<high ?
      `The pair (1, 9) qualifies. ${actual?"Its group is missing.":"Its group would be missing in v044."}`:
      "The first pair fails the test, so the omission in v044 makes no difference.";
    return frame(title,rows,[
      mode===2?"The query numbers attributes from one. The tuple numbers fields from zero.":scan,
      scan,
      `${count} of ${input.length} rows satisfy both inequalities. ${mode===1?"These rows are the result.":"The aggregate receives just these rows."}`,
      `SUM{${attr}} adds field ${attr-1} within each group. ${difference}`
    ][step]);
  }
  function join({copies},step) {
    const ids=[10,12,13,15,16],left=[2,1,1,2,0],right=[copies,1,0,1,1];
    const pairs=ids.map((k,i)=>i<step?left[i]*right[i]:0);
    return frame("Join on customer number",[
      ["Customer",...ids.map((k,i)=>active(k,i===step-1))],["Orders",...left],["Customers",...right],
      ["Pairs",...pairs.map((v,i)=>i<step?read(v,v>0):"-")]
    ],!step?"Each order pairs with every customer row having the same key.":
      `For key ${ids[step-1]} the two runs contribute ${left[step-1]} times ${right[step-1]} = ${pairs[step-1]} pairs. Running total: ${pairs.reduce((a,b)=>a+b,0)}.`);
  }
  function costs({left,right,buffers},step) {
    const outer=(a,b)=>a+Math.ceil(a/(buffers-2))*b;
    const fits=Math.ceil(Math.min(left,right)/(buffers-1))<=buffers-2;
    const rows=[bar("Page loop",left+left*right,"reads"),bar("Block R first",outer(left,right),"reads"),
      bar("Block S first",outer(right,left),"reads"),bar("Two-pass hash",3*(left+right),"I/Os")];
    return frame("R: "+left+" pages, S: "+right+" pages, "+buffers+" buffers",[
      ["Block capacity",(buffers-2)+" pages"],...rows.slice(0,fits?step:Math.min(step,3))
    ],[
      "Here the inputs are files. The v085 nested loop instead saves the right input in memory.",
      `Each of the ${left} outer pages requires a scan of ${right} inner pages. We exclude writes of the result.`,
      `With ${buffers-2} pages per block, R requires ${Math.ceil(left/(buffers-2))} scans of S.`,
      `Putting S first requires ${Math.ceil(right/(buffers-2))} scans of R. The two block orders differ by ${Math.abs(outer(left,right)-outer(right,left))} reads.`,
      fits?`With even partitions we read, write and reread ${left+right} pages. That makes ${3*(left+right)} transfers before writing the result.`:
        `Even a balanced build partition needs ${Math.ceil(Math.min(left,right)/(buffers-1))} pages. Only ${buffers-2} are available. Two passes do not suffice.`
    ][step]);
  }
  function merge({left,right,buffers,sorted},step) {
    // Materialize the initial runs and every merge pass before the join.
    const sort=pages=>{
      let runs=Math.ceil(pages/buffers),passes=1;
      while(runs>1) {
        runs=Math.ceil(runs/(buffers-1));
        passes++;
      }
      return passes;
    };
    const r=sorted&1?0:sort(left), s=sorted&2?0:sort(right);
    const rCost=2*r*left, sCost=2*s*right;
    return frame("Merge join with materialized inputs",[
      ["Input","R","S"],["Pages",left,right],
      ["Sort passes",step?r:"-",step>=2?s:"-"],
      ["Total transfers",step===3?active(rCost+sCost+left+right):"-"],
      bar("Sort R",step?rCost:0,"I/Os"),bar("Sort S",step>=2?sCost:0,"I/Os"),
      bar("Final scan",step===3?left+right:0,"reads")
    ],[
      "This calculation materializes runs on disk. The v085 operator sorts in memory.",
      r?`Sorting R takes ${r} passes. Each reads and writes ${left} pages.`:"R is already sorted. It need only be read during the join.",
      s?`Sorting S takes ${s} passes. The first makes ${Math.ceil(right/buffers)} runs. A merge combines at most ${buffers-1} at a time.`:"S is already sorted. Sorting it costs nothing.",
      `The final scan reads ${left+right} pages. Add ${rCost+sCost} transfers for the two sorts. The v085 in-memory merge incurs no such run-file transfers.`
    ][step]);
  }
  return {
    ch11:{cursor:lab("Scan and next()",["ch11-scanoperator-642-695","ScanOperator"],{empty:["Slot 2",0,0,1,["B","Empty"]]},
      ["Open","Next 1","Next 2","Next 3","Next 4"],cursor)},
    ch12:{predicate:lab("Short-circuit evaluation",["ch12-complexpredicate-820-856","ComplexPredicate"],
      {...bounds,either:["Logic",0,0,1,["AND","OR"]]},keys.map((_,i)=>"Row "+(i+1)),predicate)},
    ch13:{salary:lab("Department totals",groupSource,{raise:["Charlie's salary",110000,0,999999]},
      ["Alice","Bob","Charlie","Diana","Eve"],salary)},
    ch14:{plan:lab("Filter and group",["ch14-executequery-1206-1270","executeQuery"],
       {mode:["Plan",2,0,2,["Scan","Filter","Filter and group"]],actual:["Input",0,0,1,["Intended scan","v044 on one page"]],...bounds,
        high:["Upper bound",6,0,10],attr:["SUM field",2,1,2,["Key","Amount"]]},
      p=>["Scan","Select","Group"].slice(0,p.mode+1),plan)},
    ch26:{join:lab("Duplicate matches",["ch26-sortmergejoinoperator-3274-3330","SortMergeJoin"],
      {copies:["Rows with key 10",1,0,6]},["Key 10","Key 12","Key 13","Key 15","Key 16"],join),
       costs:lab("Join costs on disk",["several-outer-pages-at-a-time","Block nested loops"],
        {left:["R pages",1000,1,20000],right:["S pages",50000,1,50000],buffers:["Buffers",102,3,512]},
        ["Page loop","R first","S first","Partition"],costs),
       merge:lab("External sort and merge",["sorting-the-inputs","External sorting"],
        {left:["R pages",1000,1,20000],right:["S pages",50000,1,50000],buffers:["Buffers",102,3,512],
          sorted:["Already sorted",0,0,3,["Neither","R","S","Both"]]},["Sort R","Sort S","Merge"],merge)}
  };
};
if (typeof module !== "undefined") module.exports=executionLabs;
else TraceLabs.register(executionLabs);
