"use strict";

// An experiment has one set of inputs and one sequence of frames. The printed
// example is a text serialization of a frame, also used for accessibility.
const TraceLabs = (() => {
  const io = ["ch3-storagemanager-load-storagemanag-332-354","load / flush"];
  const scan = ["ch7-buzzdb-scantabletobuildindex-589-614","scanTableToBuildIndex"];
  const hash = ["ch7-hashindex-488-515","HashIndex"];
  const col = ["ch15-querycolumnarstorage-177-206","queryColumnarStorage"];
  const examples = {
    storage: {
      offset: {
        label:"File offsets", source:io, stages:["Locate","Read"],
        inputs:{page:["Page ID",3,0,65535], size:["Page bytes",1024,1,16384], header:["Header bytes",0,0,8192]},
        render: offsets
      },
      crossing: {
        label:"A request across pages", source:io, stages:["Locate","Read"],
        inputs:{offset:["Start byte",4095,0,999999], length:["Bytes",2,1,65536], size:["Page bytes",1024,1,16384]},
        render: offsets
      },
      disk: {
        label:"Disk access time", source:["ch3-buzzdb-scantabletobuildindex-453-475","Table scan"],
        stages:["Seek","Rotation","Transfer"],
        inputs:{pages:["Pages",100,1,256],seek:["Seek (ms)",8,0,100],rotation:["Rotation (ms)",4,0,100],
          transfer:["Transfer per page (\u00b5s)",40,1,10000]},
        render: disk
      }
    },
    access: {
      heap: {
        label:"Heap scan",source:scan, stages:["P1","P2","P3","P4"],
        inputs:{low:["First key",101,101,112],high:["Last key",103,101,112]}, render:heap
      },
      totals: {
        label:"Amounts and sums", source:hash, stages:["Sale 1","Sale 2","Sale 3"],
        inputs:{first:["First amount",150,0,999],second:["Second",200,0,999],third:["Third",50,0,999]},render:totals
      },
      leaves: {
        label:"Leaf entries and record addresses",source:["clustering","Clustering"],
        inputs:{low:["First key",101,101,112],high:["Last key",103,101,112]},
        stages:p=>sequence(p.high-p.low+1,i=>"Key "+(p.low+i)), render:leaves
      },
      cost: {
        label:"Estimated page reads",source:["data-page-reads","Data page reads"],
        inputs:{records:["Records",12,1,1000000],per:["Per page",3,1,1000],matches:["Matches",3,0,1000000],height:["Index reads",2,1,10]},
        stages:["Full scan","Clustered","Unclustered"], render:cost
      }
    },
    columns: {
      layout: {
        label:"Row and column order",source:["ch15-storedata-65-109","storeData"],
        stages:["Sale 1","Sale 2","Sale 3","Sale 4"],inputs:{field:["Field",1,1,3,["Product","Quantity","Price"]]},render:layout
      },
      pages: {
        label:"Late materialization",source:col,stages:["Row scan","Filter","Fetch"],
        inputs:{rows:["Rows",500000,1,1000000],first:["First match",1023,0,999999],last:["Last match",1024,0,999999]},render:pages
      },
      delta: {
        label:"Timestamp differences",source:["ch15-storecompressedcolumnar-169-216","storeCompressedColumnar"],
        stages:["Base","Second","Third","Fourth"],
        inputs:{a:["First gap",2,0,255],b:["Second gap",1,0,255],c:["Third gap",4,0,255]},render:delta
      },
      bits: {
        label:"Two four-bit values",source:["ch15-bitpack-149-164","bitPack"],
        stages:["Low bits","High bits"],inputs:{a:["First",5,0,15],b:["Second",9,0,15]},render:bits
      },
      lanes: {
        label:"SIMD mask and scalar tail",source:["ch15-queryaveragetemperaturesimd-quer-42-94","queryAverageTemperatureSIMD"],
        stages:["Compare","Mask","Reduce","Scalar tail"],
        inputs:{low:["Start time",2,0,7],high:["End time",5,0,7],tail:["Reading at 5",50,0,999]},render:lanes
      }
    }
  };

  function sequence(n, f) { return Array.from({length:n},(_,i)=>f(i)); }
  const active = (x,on=true)=>on ? "["+x+"]" : String(x);
  const read = (x,on=true)=>on ? "+"+x : String(x);
  const bar = (label,value,unit)=>({label,value,unit});
  const frame = (title,rows,note)=>({title,rows,note});
  const initial = e=>Object.fromEntries(Object.entries(e.inputs).map(([key,a])=>[key,a[1]]));
  const stages = e=>typeof e.stages==="function"?e.stages(e.params):e.stages;
  // Start just before a decision. Figure links supply their own exact position.
  const decisions = {
    sales:2, tuples:2, crossing:1, heap:1, leaves:2, cursor:1, predicate:1,
    salary:2, booking:1, shadow:2, wal:1, analysis:1, undo:1, locks:1,
    deadlock:2, phantom:1, isolation:1, join:0, filters:3
  };
  function opening(name, e) {
    const beforeLast = stages(e).length - 1;
    return Math.min(decisions[name] ?? beforeLast, beforeLast);
  }
  function validate(p) {
    // A pair of predicate operands need not describe a nonempty interval.
    if ((p.low > p.high && !("either" in p || "mode" in p)) || p.first > p.last)
      return "The interval must end at or after its start.";
    if (p.last >= p.rows) return "The last row is "+(p.rows-1)+".";
    if (p.matches > p.records) return "Matches cannot exceed the number of records.";
    return "";
  }

  function pageRange(offset,length,size) {
    const first = Math.floor(offset/size), last = Math.floor((offset+length-1)/size);
    return {first,last,bytes:(last-first+1)*size};
  }
  function offsets({page,size,header=0,offset=page*size,length=size}, step) {
    const {first,last,bytes}=pageRange(offset,length,size);
    const positions=last-first<=3?sequence(last-first+1,i=>first+i):[first,first+1,null,last];
    const cells = f=>positions.map(i=>i===null?"...":f(i));
    return frame(`File bytes ${header+offset} through ${header+offset+length-1}`,[
      ["Page",...cells(i=>read(i,step===2))],
      ["Starts at",...cells(i=>step?header+i*size:"?")],
      ["Ends at",...cells(i=>step?header+(i+1)*size-1:"?")],
      ["Bytes used",...cells(i=>step===2?active(Math.min(offset+length,(i+1)*size)-Math.max(offset,i*size)):"-")]
    ],step===2?`Pages read: ${last-first+1}. Bytes read: ${bytes}. Bytes requested: ${length}.`:
      step?`Page ${first} starts at byte ${header} + ${first} x ${size} = ${header+first*size}.`:"Page numbers and file offsets start at zero.");
  }
  function disk({pages,seek,rotation,transfer}, step) {
    const start=(step?seek*1000:0)+(step>=2?rotation*1000:0);
    const data=step===3?pages*transfer:0;
    const ms=us=>Number((us/1000).toFixed(3));
    return frame(`Rotating disk: ${pages} ${pages===1?"page":"pages"}`,[
      ["One run","Seek","Rotation","Transfer"],
      ["Time (ms)",step?seek:"-",step>=2?rotation:"-",step===3?active(ms(data)):"-"],
      bar("One run",ms(start+data),"ms"),bar("Separate seeks",ms(pages*start+data),"ms")
    ],[
      `The transfer takes ${pages*transfer} microseconds in either case. Only the positioning costs can differ.`,
      `A single run requires one seek of ${seek} ms. Seeking separately for each page costs ${pages*seek} ms.`,
      `Seek and rotation together cost ${seek+rotation} ms per positioning operation.`,
      pages===1?"One page requires one positioning operation either way.":
        !start?"Seek and rotation cost nothing in this example. Both totals consist entirely of transfer time.":
        `One run avoids ${pages-1} positioning delays of ${seek+rotation} ms each. It saves ${ms((pages-1)*start)} ms without transferring fewer bytes.`
    ][step]);
  }

  // Page IDs in key order. Slot numbers count earlier keys assigned to the same page.
  const scattered=[1,2,1,3,4,2,4,3,1,2,3,4];
  const keys=sequence(12,i=>101+i);
  const byPage=sequence(4,i=>keys.filter((k,j)=>scattered[j]===i+1));
  function heap({low,high},step) {
    const matches=byPage.slice(0,step).flat().filter(k=>low<=k&&k<=high);
    return frame(`Heap scan for keys ${low} through ${high}`,[
      ["Page","P1","P2","P3","P4"],
      ...sequence(3,j=>["Slot "+j,...byPage.map((page,i)=>i>=step?"?":
        matches.includes(page[j])?active(page[j]):read(page[j]))])
    ],`${step} of 4 pages read. Matches so far: ${matches.join(", ")||"none"}.`);
  }
  function totals({first,second,third},step) {
    const amounts=[10,20,10].slice(0,step);
    const sales=[first,second,third].slice(0,step);
    const values = [10,20].map(k=>sales.filter((_,i)=>amounts[i]===k));
    const sums=values.map(v=>v.length?v.reduce((x,y)=>x+y):null);
    return frame("Sales by category",[
      ["Category",10,20],
      ["v023 amounts",...values.map(v=>v.join(", ")||"-")],
      ["v024 total",...sums.map((v,i)=>v===null?"-":active(v,[10,20][i]===amounts.at(-1)))]
    ],step?`Sale ${step} adds ${sales.at(-1)} to category ${amounts.at(-1)}. The total alone does not identify the sales.`:"Neither category has an entry.");
  }
  function placement(low,count) {
    const selected=keys.slice(low-101,low-101+count);
    const ordered=selected.map(k=>1+Math.floor((k-101)/3));
    const pages=selected.map(k=>scattered[k-101]);
    const rids=pages.map((p,i)=>"P"+p+":S"+byPage[p-1].indexOf(selected[i]));
    return {selected,ordered,pages,rids};
  }
  function leaves({low,high},step) {
    const {selected,ordered,pages,rids}=placement(low,step);
    const start=Math.max(step-4,0);
    const shown=keys.slice(low-101+start,Math.min(high-100,low-101+start+4));
    const visits = ids=>sequence(4,i=>ids.at(-1)===i+1?active("P"+(i+1)):read("P"+(i+1),ids.includes(i+1)));
    return frame(`Index entries for keys ${low} through ${high}`,[
      ["Key",...shown.map(k=>active(k,k===selected.at(-1)))],
      ["Ordered page",...shown.map((_,i)=>ordered[i+start]?"P"+ordered[i+start]:"-")],
      ["Heap RID",...shown.map((_,i)=>rids[i+start]||"-")],
      ["Ordered reads",...visits(ordered)],["Heap reads",...visits(pages)]
    ],!step?"Each record address gives a page and a slot. Count a page only when it is first read.":
      `Key ${selected.at(-1)} refers to ${rids.at(-1)} in the heap. Page ${pages.at(-1)} ${pages.slice(0,-1).includes(pages.at(-1))?"is already in memory.":"must be read."} Distinct pages so far: ${new Set(ordered).size} ordered, ${new Set(pages).size} in the heap.`);
  }
  function estimate({records,per,matches,height}) {
    const scan=Math.ceil(records/per);
    return {scan,clustered:height+Math.ceil(matches/per),unclustered:height+Math.min(matches,scan)};
  }
  function cost(p,step) {
    const {scan,clustered,unclustered}=estimate(p);
    return frame(`Estimated reads for ${p.matches} of ${p.records} records`,[
      ["Path","Scan","Clustered","Unclustered"],
      ["Index pages",0,step>=2?p.height:"-",step>=3?p.height:"-"],
      ["Data pages",step?scan:"-",step>=2?clustered-p.height:"-",step>=3?unclustered-p.height:"-"],
      bar("Scan",step?scan:0,"pages"),bar("Clustered",step>=2?clustered:0,"pages"),
      bar("Unclustered",step>=3?unclustered:0,"pages")
    ],[
      "The scan reads the whole file. An index lookup must also pay for the index pages.",
      `Divide ${p.records} by ${p.per} and round up. A scan reads the entire file, even if no record qualifies. Pages read: ${scan}.`,
      `Suppose the first match starts a page. The number of data pages is ${clustered-p.height}. Including the index, the cost is ${clustered-p.height} + ${p.height} = ${clustered} reads.`,
      `At most one new page is needed per match. There are only ${scan} available. Including the index, the cost is at most ${unclustered-p.height} + ${p.height} = ${unclustered} reads.`
    ][step]);
  }

  function layout({field},step) {
    const value=(r,c)=>r===step && c===field ? active(["P","Q","Price"][c-1]+r) : read(["P","Q","Price"][c-1]+r,r===step);
    return frame("Four sales, three fields per sale",[
      ["Row file",...sequence(4,i=>read("Sale "+(i+1),i+1===step))],
      ["In each row",...sequence(4,i=>read(["P","Q","Price"].map(c=>c+(i+1)).join(" "),i+1===step))],
      ...["Product","Quantity","Price"].map((name,c)=>[name+" file",...sequence(4,i=>value(i+1,c+1))])
    ],step?`Field ${field} of sale ${step} begins at byte ${4*((step-1)*3+field-1)} in the row file and byte ${4*(step-1)} in its column file.`:"Each value occupies four bytes. File offsets start at zero.");
  }
  function columnIO({rows,first,last}) {
    const from=Math.floor(first/1024),to=Math.floor(last/1024);
    const rowPages=Math.ceil(rows/128), filter=Math.ceil(rows/1024), measure=to-from+1;
    return {rowPages,filter,measure,from,to,total:filter+measure};
  }
  function pages(p,step) {
    const {rowPages,filter,measure,from,to,total}=columnIO(p);
    return frame(`Rows ${p.first} through ${p.last} qualify out of ${p.rows}`,[
      ["File","Capacity per page","Pages read"],
      ["Row file","128 rows",step?rowPages:"-"],
      ["Filter","1024 integers",step>=2?filter:"-"],
      ["Measure","1024 integers",step>=3?active(measure):"-"],
      bar("Row layout",step?rowPages:0,"pages"),
      bar("Column layout",step===3?total:step===2?filter:0,"pages")
    ],[
      "Each row has eight four-byte integers. A page holds 128 rows or 1,024 values of one column.",
      `The row file costs ${rowPages} reads. The six fields we do not use come along with the two we need.`,
      `The filter occupies ${filter} pages. The qualifying rows begin on measure page ${from} and end on page ${to}.`,
      `The column program reads ${filter} filter pages and ${measure} measure page${measure===1?"":"s"}, or ${total} in all. The row program reads ${rowPages}.`
    ][step]);
  }
  function delta({a,b,c},step) {
    const gaps=[a,b,c],times=[1672531200];
    for(const gap of gaps) times.push(times.at(-1)+gap);
    const largest=Math.max(0,...gaps.slice(0,Math.max(0,step-1)));
    const width=Math.max(1,Math.ceil(Math.log2(1+largest)));
    const packed=step?4+Math.ceil((step-1)*width/8):0;
    return frame("One base and three time differences",[
      ["Seconds",...times],
      ["Stored",...times.map((t,i)=>i>=step?"-":i===0?"Base":active(gaps[i-1]))],
      bar("BuzzDB integers",4*step,"bytes"),bar("Packed gaps",packed,"bytes")
    ],step>1?`The largest gap so far is ${largest}. We can store each gap in ${width} bit${width===1?"":"s"}. BuzzDB uses an int. The packed size excludes the width field.`:"The first time requires four bytes in either representation.");
  }
  function bits({a,b},step) {
    const byte=(step?a:0)+(step===2?b*16:0);
    return frame(`bitPack(${a}, ${b}) at four bits per value`,[
      ["Bit",7,6,5,4,3,2,1,0],
      ["Input",...sequence(8,i=>i<4?b:a)],
      ["Output",...sequence(8,i=>step===2&&i<4?active(byte>>(7-i)&1):read(byte>>(7-i)&1,step&&i>=4))]
    ],!step?"The byte is initially zero. Each input fits in four bits.":
      step===1?`The low four bits now represent ${a}. The high four bits are still zero.`:
      `Shifting ${b} left four places gives ${b*16}. The two fields do not overlap. The byte represents ${b*16} + ${a} = ${byte}.`);
  }

  function simd({low,high,tail},step=4) {
    const temps=[10,20,30,40,tail,60];
    const pass=temps.map((_,i)=>low<=i+1 && i+1<=high);
    const mask=pass.slice(0,4).reduce((m,x,i)=>m+(x<<i),0);
    let count=0, sum=0, weighted=0, weights=0;
    // The NEON conversion rounds UINT32_MAX to 2^32. In the reference
    // program only full vectors use that weight. Round the scalar tail too.
    for(let i=0;i<(step<3?0:step===3?4:6);i++) {
      if (!pass[i]) continue;
      count++;
      sum+=temps[i];
      const weight=i<4?Math.fround(0xffffffff):1;
      weighted=Math.fround(weighted+temps[i]*weight);
      weights=Math.fround(weights+weight);
    }
    return {temps,pass,mask,sum,count,buzz:weights?Math.fround(weighted/weights):0};
  }
  function lanes(p,step) {
    const {temps,pass,mask,count,sum,buzz}=simd(p,step);
    const compare=lower=>pass.map((_,i)=>step<(i<4?1:4)?"-":Number(lower?i+1>=p.low:i+1<=p.high));
    const mean=x=>Number(x.toFixed(3));
    return frame(`Time interval [${p.low}, ${p.high}]`,[
      ["Position","Lane 0","Lane 1","Lane 2","Lane 3","Tail","Tail"],
      ["Time",1,2,3,4,5,6],["Reading",...temps],
      ["At least "+p.low,...compare(true)],["At most "+p.high,...compare(false)],
      ["Selected",...pass.map((ok,i)=>step<(i<4?2:4)?"-":ok?(i>=4?active(temps[i]):read(temps[i])):"No")],
      ["Average","Equal weights",step>=3&&count?mean(sum/count):"-","BuzzDB",step>=3?active(mean(buzz)):"-"]
    ],step>=3?!count?"There are no matches so far. The mean is undefined. BuzzDB returns zero.":
      step===3?`The selected lanes sum to ${sum}. Converting an all-ones mask to float gives each match weight 2^32. The common factor cancels in the mean.`:
      `Equal weights give ${sum} / ${count} = ${mean(sum/count)}. A scalar match adds 1 to the count; a converted vector mask adds 2^32. ${mask&&pass.slice(4).some(Boolean)?"The scalar readings consequently have almost no effect.":"All matches here have the same weight."}`:
      step===2?`Mask: ${mask.toString(2).padStart(4,"0")} (lane 0 at the right).`:"The four lanes use inclusive comparisons. The last two readings are processed separately.");
  }

  function snapshot(kind,name,step) {
    const e=examples[kind][name];
    const {title,rows}=e.render(initial(e),step);
    return [title,...rows.map(row=>Array.isArray(row)?row.join(" | "):row.label+": "+row.value+" "+row.unit)];
  }
  // A contrast starts from the printed inputs, not the previous contrast.
  // An optional position stops the trace at the decision in question.
  const starters={
    sales:[["Tie at 100",{amount:20}],["Add 80 to product 102",{product:102,amount:80}]],
    tuples:[["Exact fit",{size:3974},3],["One byte over",{size:3975},3]],
    encode:[["One digit",{id:1}],["Six digits",{id:100001}]],
    offset:[["Page zero",{page:0}],["64-byte header",{header:64}]],
    crossing:[["End at byte 4095",{offset:4094}],["Start at byte 4096",{offset:4096}]],
    disk:[["One page",{pages:1}],["No positioning delay",{seek:0,rotation:0}]],
    heap:[["Key 112",{low:112,high:112}],["All keys",{high:112}]],
    totals:[["Zero sale",{third:0}],["Two sales of 150",{third:150}]],
    leaves:[["Keys 102 to 104",{low:102,high:104}],["All keys",{high:112}]],
    cost:[["One match",{matches:1}],["All records",{matches:12}]],
    layout:[["Quantity",{field:2}],["Price",{field:3}]],
    pages:[["One measure page",{first:1024,last:1025}],["Three measure pages",{last:2048}]],
    delta:[["One-second intervals",{a:1,b:1,c:1}],["One long gap",{b:255}]],
    bits:[["Swap the values",{a:9,b:5}],["All bits set",{a:15,b:15}]],
    lanes:[["Vector only",{high:4}],["Scalar tail only",{low:5,high:6}]],
    cursor:[["First call without B",{empty:1},2],["Finish without B",{empty:1}]],
    predicate:[["OR instead of AND",{either:1}],["Equal bounds",{low:5,high:5}]],
    salary:[["Charlie earns 50,000",{raise:50000}],["Charlie earns zero",{raise:0}]],
    plan:[["Scan only",{mode:0}],["Filter only",{mode:1}],["First row qualifies",{low:0}],["Same test in v044",{low:0,actual:1}]],
    join:[["No copies",{copies:0}],["Three copies",{copies:3}]],
    costs:[["Three buffers",{buffers:3}],["Small outer input",{left:10}]],
    merge:[["R sorted",{sorted:1}],["Both sorted",{sorted:3}]],
    booking:[["Stop after one write",{stop:1}],["Complete the hold",{stop:3}]],
    transfer:[["Commit",{commit:1}],["After a 500 debit",{amount:500},1]],
    shadow:[["Restart after truncation",{newPage:8},3],["Switch from table 1",{root:1}]],
    wal:[["One LSN short",{forced:94},1],["Already at 95",{forced:95},1],["Durable through 120",{forced:120},1]],
    analysis:[["Same page",{shared:1}],["Commit and end",{finish:1}]],
    redo:[["Clean page",{rec:0}],["Before recLSN",{rec:130}],["Already on disk",{disk:120}]],
    undo:[["Follow T2",{txn:2}],["Follow T3",{txn:3}]],
    checkpoint:[["No checkpoint",{published:0}],["Only P20 dirty",{dirty:1}],["No dirty pages",{dirty:2}]],
    locks:[["Two shared locks",{write:0},2],["Commit",{abort:0},3]],
    deadlock:[["Two transactions",{count:2}],["No cycle",{cycle:0}]],
    intent:[["IX with IX",{ask:1}],["IS with S",{held:0}]],
    phantom:[["Insert under a range lock",{protect:1},2],["Repeat with range lock",{protect:1}]],
    isolation:[["Release early",{strict:0}],["Commit",{abort:0}]],
    timestamp:[["Read at 110",{write:0}],["Write at 120",{ts:120}]],
    validation:[["Unchanged version",{current:7}],["Write set",{own:1}]],
    versions:[["Before all versions",{time:89}],["At the head",{time:120}]],
    snapshot:[["Snapshot 150",{time:150}],["Snapshot 175",{time:175}]],
    skew:[["First commit under SI",{ssi:0},3],["Both commits under SI",{ssi:0}]],
    quarters:[["Equal quarters",{q4:200}],["Larger fourth quarter",{q4:2000}]],
    country:[["20 distinct values",{distinct:20}],["More US companies",{us:1000000}]],
    qerror:[["Exact estimate",{estimate:10532}],["Underestimate",{estimate:1000}]],
    chain:[["Small ABC",{ABC:2}],["Large CD",{CD:200}],["No AB matches",{AB:0,ABC:0,ABCD:0}]],
    range:[["399,966 matches",{matches:399966}],["399,967 matches",{matches:399967}],["No index",{index:0}]],
    methods:[["Small inner input",{inner:100}],["Large outer input",{outer:50000}]],
    memo:[["Reverse children",{reverse:1}],["Nested loops",{method:0}]],
    winner:[["Any order",{required:0}],["Sort for 4 units",{sort:4}]],
    bloom:[["Probe 250",{probe:1}],["Probe 101",{probe:2}]],
    filters:[["F1 rejects first row",{firstTest:1}],["Both rows pass",{firstTest:0,second:0}]],
    lookup:[["Repeated keys",{distinct:0}],["Different lookup value",{other:1}]]
  };
  function register(group) {
    const lab=(label,source,inputs,stages,render,check)=>({label,source,inputs,stages,render,check});
    Object.assign(examples,group({lab,frame,active,read,bar,sequence}));
  }
  return {examples,starters,initial,stages,opening,steps:(_,e)=>stages(e).length,validate,snapshot,register,
    pageRange,placement,estimate,columnIO,simd};
})();
if (typeof module !== "undefined") module.exports=TraceLabs;
