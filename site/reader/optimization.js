"use strict";

const optimizationLabs = ({lab,frame,read,active,bar,sequence})=>{
  const rounded = x=>Number(x.toFixed(2));

  function quarters({q1,q2,q3,q4},step) {
    const counts=[q1,q2,q3,q4];
    const total=counts.slice(0,step).reduce((a,b)=>a+b,0);
    return frame("Orders by calendar quarter",[
      ...counts.map((x,i)=>bar("Q"+(i+1),i<step?x:0,"orders")),
      ["Counted",total,"of",counts.reduce((a,b)=>a+b)]
    ],!step?"Each quarter has its own count. The total is the sum of the four counts.":
      step<4?`Quarter ${step} adds ${counts[step-1]} orders, bringing the count to ${total}.`:
      `Quarter 4 accounts for ${q4} of ${total} orders, or ${rounded(100*q4/total)}%. We still cannot count the orders in December alone.`);
  }

  function country({us,distinct},step) {
    const residual=1500000-us-250000, other=distinct-3;
    return frame("Equality estimates for 1,500,000 companies",[
      ["Country","US","GB","DE","Others"],
      ["Rows",us,150000,100000,read(residual,step>=2)],
      ["Distinct codes",1,1,1,read(other,step>=2)],
      ["US estimate",step>=1?active(us):"-"],
      ["FR estimate",step>=3?active(rounded(Math.max(1,residual/other))):"-"]
    ],[
      "The statistics list three countries separately. France is not one of them.",
      `For US we have a count, ${us}. Dividing the whole table by ${distinct} would discard this information.`,
      `Subtract ${us} + 150000 + 100000 from 1500000. The remaining ${residual} companies have ${other} country codes.`,
      `For FR we have no separate count. Equal shares give ${residual} / ${other}, approximately ${rounded(residual/other)} rows.`
    ][step]);
  }

  function error({estimate,actual},step) {
    const q=estimate===actual?1:!estimate||!actual?"unbounded":rounded(Math.max(estimate/actual,actual/estimate));
    return frame("Error in the final join estimate",[
      bar("Estimated",estimate,"rows"),bar("Observed",step?actual:0,"rows"),
      ["Q-error",step===2?active(q):"-"]
    ],!step?"The estimate precedes execution. No rows have been counted yet.":
      step===1?`The join produced ${actual} rows. The estimate was ${estimate}.`:
      actual===estimate?"The counts agree. The q-error is 1, including when both counts are zero.":
      !actual||!estimate?"Only one count is zero. No finite factor turns it into the other count.":
      `The estimate is ${estimate>actual?"high":"low"}. Divide ${Math.max(estimate,actual)} by ${Math.min(estimate,actual)} to obtain a q-error of about ${q}.`);
  }

  // Connected subsets of a chain are intervals. A split with a singleton
  // on either side can be oriented as a left-deep extension.
  function checkChain(counts) {
    // Keep elementary upper bounds, but do not infer that the estimates describe one file.
    for (const [result,left,right] of [["ABC","AB","BC"],["BCD","BC","CD"],
        ["ABCD","AB","CD"],["ABCD","ABC","CD"],["ABCD","AB","BCD"]]) {
      const max=counts[left]*counts[right];
      if (counts[result]>max)
        return max===0?`${counts[left]===0?left:right} is empty, so ${result} must be empty too.`:
          `${result} cannot exceed ${counts[left]} times ${counts[right]} = ${max} rows from ${left} and ${right}.`;
    }
    return "";
  }
  function chain(counts,step) {
    const best={},rows=[];
    let note="Each join costs one unit per estimated result row. The six estimates need not describe any one database. Base tables cost nothing here.";
    for(const name of "ABCD") best[name]={cost:0,tree:name};
    for(let size=2;size<=step+1;size++) {
      for(let start=0;start+size<=4;start++) {
        const name="ABCD".slice(start,start+size), choices=[];
        for(let i=1;i<size;i++) {
          let l=name.slice(0,i),r=name.slice(i);
          if(l.length===1 && r.length>1) [l,r]=[r,l];
          choices.push({cost:best[l].cost+best[r].cost+counts[name],
            tree:"("+best[l].tree+" "+best[r].tree+")",split:l+" / "+r,leftDeep:r.length===1});
        }
        const least=a=>a.reduce((x,y)=>x.cost<=y.cost?x:y);
        const winner=best[name]=least(choices);
        if(size<4) rows.push([name,"Estimate "+counts[name],winner.split,read(winner.cost)]);
        else {
          const left=least(choices.filter(x=>x.leftDeep));
          const saving=left.cost-winner.cost;
          note=saving ?
            `Joining AB to CD costs ${counts.AB} + ${counts.CD} + ${counts.ABCD} = ${winner.cost}. The cheapest left-deep plan costs ${left.cost}. The saving of ${saving} requires no parallel execution.`:
            `The left-deep plan already costs ${left.cost}. Joining AB to CD costs ${counts.AB+counts.CD+counts.ABCD}. Permitting two subtrees saves nothing here.`;
          rows.push(["Root split",...choices.map(x=>x.split)],
            ["Total cost",...choices.map(x=>active(x.cost,x===winner))],
            ["Left-deep",left.tree,left.cost],["Unrestricted",winner.tree,active(winner.cost)]);
        }
      }
    }
    if(step===1) note="AB, BC and CD each have a join condition. Joining A to C first would require a Cartesian product.";
    if(step===2) note=`ABC costs ${counts.ABC} plus the smaller of ${counts.AB} and ${counts.BC}, or ${best.ABC.cost}. BCD costs ${best.BCD.cost} by the same calculation.`;
    return frame("Estimated costs for A, B, C, D",[
      ["Base cost","A: 0","B: 0","C: 0","D: 0"],...rows
    ],note);
  }

  function methods({outer,inner,output},step) {
    const children=outer+inner, write=.1*output;
    const loops=children+.01*outer*inner+write, hash=children+.05*children+write;
    const indexed=outer+10*outer+.5*output+write;
    return frame("Estimated cost of joining two scans",[
      ["Rows","Outer "+outer,"Inner "+inner,"Result "+output],
      bar("Nested loops",step?rounded(loops):0,"units"),
      bar("Hash join",step>=2?rounded(hash):0,"units"),
      bar("Index probes",step>=3?rounded(indexed):0,"units")
    ],[
      "Charge one unit per input row scanned and a tenth of a unit per result row.",
      `The nested loop tests ${outer} times ${inner} pairs. Each test costs 0.01 unit.`,
      `Hashing charges 0.05 unit for each of the ${children} input rows instead of testing every pair.`,
      `The index saves a scan of ${inner} rows. It costs ${outer} probes at 10 units each, including probes with no match. The estimated total is ${rounded(indexed)}.`
    ][step]);
  }

  function range({records,pages,matches,index},step) {
    const table=5*pages+.02*records,lookup=25+.75*matches;
    return frame("One range predicate",[
      ["Qualifying rows",matches,"of",records],
      bar("Table scan",step?rounded(table):0,"units"),
      ...(index?[bar("Index scan",step>=2?rounded(lookup):0,"units")]:[["Index","Not available"]]),
      ["Plan",step>=3?active(index && lookup<table?"Index scan":"Table scan"):"-"]
    ],!step?"The table scan depends on the size of the file. The index estimate depends on the number of matches.":
      step===1?`The table scan costs 5 times ${pages} plus 0.02 times ${records}, or ${rounded(table)} units.`:
      !index?`There is no range index. The table scan costs ${rounded(table)} units.`:
      step===2?`The index costs 25 plus 0.75 times ${matches}, or ${rounded(lookup)} units.`:
      table===lookup?`Both paths cost ${rounded(table)} units. v097 chooses the table scan on a tie.`:
      `The ${lookup<table?"index":"table scan"} costs ${rounded(Math.abs(table-lookup))} units less. `+
      (lookup<table && matches<records && lookup+.75>=table?"With one more match v097 would choose the table scan.":
       lookup>table && matches>0 && lookup-.75<table?"One fewer match would make the index preferable.":
       "Each match adds 0.75 to the index cost and nothing to the scan cost."));
  }

  function memo({reverse,method},step) {
    const [x,y]=reverse?["G2","G1"]:["G1","G2"];
    const op=method?"Hash join":"Nested loops";
    return frame(`Groups for the projection of (${reverse?"B join A":"A join B"}) join C`,[
      ["Base groups","G1: A","G2: B","G3: C"],
      ...(step>=1?[["G4: A, B","Join",x,y]]:[]),
      ...(step>=2?[["G5: A, B, C","Join","G4","G3"]]:[]),
      ...(step>=3?[["G6: result","Project","G5"]]:[]),
      ...(step>=4?[["G4: alternative",read("Join"),y,x]]:[]),
      ...(step>=5?[["G4: procedure",active(op),y,x]]:[])
    ],[
      "Each table initially has a group of its own.",
      `G4 names the result of joining ${x} to ${y}. We have not yet chosen how to do the join.`,
      "G5 refers to G4, not to a particular expression in G4.",
      "G6 projects the required columns from G5. No new join is needed.",
      `Joining ${y} to ${x} gives the same rows with columns identified by name. G4 gains an expression. G5 need not change.`,
      `${op} supplies a procedure for the alternative in G4. There are now eight expressions and still only six groups.`
    ][step]);
  }

  function winner({plain,ordered,sort,required},step) {
    const charge=required?sort:0, total=plain+charge;
    const choice=(a,b)=>a===b?"Tie":a<b?"Scan"+(required?" and sort":""):"Ordered path";
    return frame("Two requests for the same group",[
      ["Plan","Scan","Ordered path"],
      ["No order",plain,ordered],
      ...(step?[["With order",plain+" + "+sort,ordered]]:[]),
      ...(step>=2?[["Request",required?"In key order":"Any order"],bar("Scan path",total,"units"),bar("Ordered path",ordered,"units")]:[]),
      ...(step>=3?[["Winner",active(choice(total,ordered)),Math.min(total,ordered)]]:[])
    ],!step?"Both paths produce the same rows. Only one supplies them in key order.":
      step===1?`For key order the scan requires a sort costing ${sort}. Without a requirement it needs no sort.`:
      step===2?`Compare ${total} with ${ordered}. ${required?"The scan cost includes the required sort.":"This request specifies no order."}`:
      total===ordered?`Both qualifying paths cost ${total}. Neither has a cost advantage.`:
      `${choice(total,ordered)} costs ${Math.abs(total-ordered)} units less. `+
      (required&&!sort?"The scan requires a sort even when its estimated cost is zero.":required?"Both alternatives supply key order.":"An ordered result also satisfies this request."));
  }

  // These bit positions are assumptions of the 16-bit example, not the
  // implementation's hash function, bit count or number of probes.
  const positions={101:[2,9,12],250:[5,9,14],315:[1,5,7],422:[1,5,12]};
  function bloom({probe},step) {
    const query=[422,250,101,315][probe];
    const bits=Array(16).fill(0), keys=[];
    let seen=[],answer="Empty";
    for(const [add,key] of [[true,101],[false,250],[true,315],[false,query]].slice(0,step)) {
      seen=[];
      if(add) keys.push(key);
      for(const i of positions[key]) {
        seen.push(i);
        if(add) bits[i]=1;
        else if(!bits[i]) break;
      }
      answer=add?"Added "+key:!bits[seen.at(-1)]?"Absent":keys.includes(key)?"Present":"False positive";
    }
    const band=i=>bits.slice(i,i+8).map((bit,k)=>active(bit,seen.includes(i+k)));
    return frame("A sixteen-bit filter with three positions per key",[
      ["Bits 0 to 7",...band(0)],["Bits 8 to 15",...band(8)],
      ["Inserted",keys.join(", ")||"None"],
      ["Positions used",seen.join(", ")||"None"],
      ["Operation",step%2||!step?answer:"Probe "+(step===2?250:query),
        step%2||!step?"-":answer==="Absent"?"No":"Maybe",...(!step||step%2?[]:[active(answer)])]
    ],!step?"No key has been inserted. All sixteen bits are zero.":
      step%2?`Key ${keys.at(-1)} sets bits ${seen.join(", ")}. A bit already set remains set.`:
      answer==="Absent"?`Bit ${seen.at(-1)} is zero. That one bit rules out ${step===2?250:query}.`:
      `All three bits for ${query} are set. The filter says only 'maybe'. ${answer==="Present"?"The inserted keys confirm the match.":"Other keys set these bits. The match is false."}`);
  }

  function lip({firstTest:first,second},step) {
    const tests=[[first!==1,first!==2],[second!==1,second!==2],[true,true],
      [false,true],[false,true],[false,true],[false,true],[true,false]];
    const order=[0,1],probes=[0,0],rejected=[0,0],rows=[];
    const compare=(a,b)=>!probes[a]||!probes[b]?Number(!probes[a])-Number(!probes[b]):
      rejected[b]/probes[b]-rejected[a]/probes[a]||a-b;
    let note="BuzzDB reconsiders the order before rows 1, 2, 4 and 8. It uses only the probes made so far.";
    for(let i=0;i<step;i++) {
      const reorder=((i+1)&i)===0;
      if(reorder) order.sort(compare);
      if(i===step-1) {
        const [a,b]=order;
        const rate=j=>`${rejected[j]}/${probes[j]}`;
        note=!i?"Neither filter has been tried. F1 comes first.":
          !reorder?`F${a+1} stays first until the next comparison.`:
          !probes[b]?`F${b+1} has not yet been tried. F${a+1} stays first.`:
          rejected[a]*probes[b]===rejected[b]*probes[a]?
            `The rejection fractions are equal (${rate(a)} and ${rate(b)}). F1 wins the tie.`:
            `Before row ${step}, F${a+1} had rejected ${rate(a)} probes and F${b+1} had rejected ${rate(b)}. F${a+1} goes first.`;
      }
      const reached=[];
      for(const id of order) {
        probes[id]++;
        reached.push("F"+(id+1));
        if(!tests[i][id]) {
          rejected[id]++;
          if(i===step-1) note+=` F${id+1} rejects row ${step}.`+
            (id===order[0]?` F${order[1]+1} need not be tested.`:"");
          break;
        }
        if(i===step-1 && id===order[1]) note+=` Row ${step} passes both tests.`;
      }
      rows.push(["Row "+(i+1),read(order.map(j=>"F"+(j+1)).join(", "),reorder),
        reached.join(", "),...probes.map((p,j)=>rejected[j]+"/"+p)]);
    }
    return frame("Rejections per probe after each row",[
      ["Target","Order","Tested","F1","F2"],...rows
    ],note);
  }

  function udf({distinct,other},step) {
    const copies=distinct?1:2, matches=other?0:copies;
    return frame("Lookup of a single key in info_type",[
      ["Input","One movie_info row"],
      ["Rows with key",copies],
      ...(step?[["Scalar calls",1],["Rows retained",other?0:1]]:[]),
      ...(step>=2?[["Join on ID",copies],["After filter",matches]]:[]),
      ...(step>=3?[["Key constraint",active(distinct?"Unique":"Not unique")],
        ["Equivalent",distinct?"For this lookup":other?"Not guaranteed":"No"]]:[])
    ],[
      "The scalar test asks whether the name for this key is release_dates.",
      `The function returns one value for the key. It ${other?"fails":"passes"} the equality test.`,
      `The join produces ${copies} matching row${copies===1?"":"s"}. The filter retains ${matches}.`,
      distinct?"The lookup key is unique. Both procedures retain the same number of rows.":
        other?"Both results are empty only because the value fails the test. Duplicate keys still make this rewrite unsafe.":
          "The scalar test keeps one row. The join keeps two. Equal lookup values do not make the second copy disappear."
    ][step]);
  }

  const rejection=["Both pass","F1 rejects","F2 rejects"];
  return {
    ch27:{
      quarters:lab("Quarterly counts",["histograms","Histograms"],{
        q1:["Jan to Mar",200,1,9999],q2:["Apr to Jun",200,1,9999],q3:["Jul to Sep",200,1,9999],q4:["Oct to Dec",800,1,9999]
      },["Q1","Q2","Q3","Q4"],quarters),
      country:lab("Common values",["ch27-queryoptimizer-estimateequalityf-5252-5284","Equality estimates"],{
        us:["US companies",600000,150000,1200000],distinct:["Country codes",200,20,250]
      },["Find US","Remove common values","Estimate FR"],country),
      qerror:lab("Estimation error",["ch27-qerror-formatqerror-3994-4010","qError"],{
        estimate:["Estimated rows",1000000,0,10000000],actual:["Actual rows",10532,0,10000000]
      },["Count rows","Compare"],error)
    },
    ch28:{
      chain:lab("Join enumeration from estimates",["ch28-queryoptimizer-choosebushyjoinor-5853-5912","Bushy enumeration"],{
        AB:["AB estimate",12,0,999],BC:["BC estimate",90,0,999],CD:["CD estimate",8,0,999],
        ABC:["ABC estimate",65,0,999],BCD:["BCD estimate",70,0,999],ABCD:["ABCD estimate",10,0,999]
      },["Pairs","Triples","Root"],chain,checkChain)
    },
    ch29:{
      range:lab("Range scans",["ch29-queryoptimizer-chooserangeaccess-5670-5696","Range access"],{
        records:["Rows",2500000,1,10000000],pages:["Pages",50000,1,1000000],
        matches:["Qualifying rows",100,0,10000000],index:["Range index",1,0,1,["Absent","Available"]]
      },["Table scan","Index scan","Choose"],range),
      methods:lab("Join costs",["ch29-indexnestedloopjoincost-5203-5210","Index join cost"],{
        outer:["Outer rows",200,1,50000],inner:["Inner rows",2000000,1,5000000],output:["Result rows",3000,0,5000000]
      },["Nested loops","Hash join","Index probes"],methods,p=>p.output>p.outer*p.inner?"The result cannot exceed the Cartesian product.":"")
    },
    ch30:{
      memo:lab("Expressions in a group",["ch30-queryoptimizer-buildinitialmemo-5900-5972","Initial memo"],{
        reverse:["Initial join",0,0,1,["A with B","B with A"]],method:["Implementation",1,0,1,["Nested loops","Hash join"]]
      },["First join","Second join","Project","Commute","Implement"],memo),
      winner:lab("Physical properties",["ch30-orderpropertykey-winnerkey-4918-4934","WinnerKey"],{
        plain:["Scan cost",70,0,999],ordered:["Ordered path",75,0,999],sort:["Sort cost",20,0,999],
        required:["Order",1,0,1,["Any","Key order"]]
      },["Enforce order","Compare","Choose"],winner)
    },
    ch31:{
      bloom:{...lab("Bloom filter",["ch31-bloomfilter-4595-4624","BloomFilter"],{
        probe:["Last probe",0,0,3,["422","250","101","315"]]
      },p=>["Insert 101","Probe 250","Insert 315","Probe "+[422,250,101,315][p.probe]],bloom),positions},
      filters:lab("Filter order",["ch31-lookaheadinfopassingmanager-mayp-4708-4733","mayPass"],{
        firstTest:["First row",2,0,2,rejection],second:["Second row",2,0,2,rejection]
      },sequence(8,i=>"Row "+(i+1)),lip),
      lookup:lab("Replacing a lookup",["ch31-queryrewriter-4577-4616","Inline a lookup"],{
        distinct:["Lookup key",1,0,1,["Repeated","Unique"]],other:["Lookup value",0,0,1,["release_dates","Other"]]
      },["Scalar call","Join and filter","Compare"],udf)
    }
  };
};
if (typeof module !== "undefined") module.exports=optimizationLabs;
else TraceLabs.register(optimizationLabs);
