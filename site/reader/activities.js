"use strict";

// Compare and Challenge use the same calculation. A challenge specifies a
// property of the result, not a particular answer the reader has to guess.
function chapterActivities(n,h) {
  const {T,examples}=h;
  const field=(key,label,value,min=0,max=999)=>({key,label,value:String(value),min,max});
  const option=(key,label,choices,value=0)=>({...field(key,label,value,0,choices.length-1),choices});
  const result=(header,rows,note,pass)=>({header,rows,note,pass});
  const problem=(title,prompt,steps,run,fields=[])=>({title,prompt,steps,run,fields});
  // With just a few possible inputs, also ask for an observable consequence.
  const predictions={
    8:["Probes by the linear search, including the last",r=>r[0][2].split(", ").length],
    16:["Writes still needed to finish this booking",r=>r[1][0]-r[0][0]],
    17:["Table selected after an atomic switch protocol at this interruption (0 or 1)",r=>r[1][1]],
    18:["LSN through which the first eviction forces the log",r=>r[0][3]],
    20:["First redo candidate with the checkpoint (0 for none)",r=>r[1][2]==="No dirty pages"?0:r[1][2]],
    21:["Executions in which T2 must wait (out of two)",r=>r.filter(x=>x[1]==="Wait").length],
    22:["Waits-for edges after the last request, before any abort",r=>r.filter(x=>x[2]!=="-").length],
    23:["Aborts including T1 under early release",r=>r[0][3]==="Abort"?2:0],
    25:["Committed assignments under ordinary snapshot isolation",r=>r[0].slice(1,3).filter(x=>x==="Commit").length],
    31:["Sum contributed by the join",r=>r[1][2]]
  };
  function lesson(title,prompt,fields,run,goal,Problem) {
    return {
      Compare:{title,prompt,fields,run},
      Challenge:{title,prompt:prompt+" "+goal,fields,run,prediction:predictions[n]},
      Problem
    };
  }
  const clean=x=>String(x).replace(/^\+|^\[|\]$/g,"");
  const sum=xs=>xs.reduce((a,b)=>a+b,0);
  const series=(k,f)=>Array.from({length:k},(_,i)=>f(i));
  const distinct=xs=>new Set(xs).size;
  const outcome=b=>b?"Yes":"No";
  function rows(name,changes={},step) {
    const e=examples[name],params={...T.initial(e),...changes};
    return e.render(params,step??T.stages({...e,params}).length).rows;
  }
  function scan(ids,frames=5) {
    return h.buffer("reference",frames,ids.map(id=>["R",id]));
  }

  if(n===1) {
    const report=(product,amount)=>rows("sales",{product,amount})[3].slice(1).map(x=>+clean(x));
    return lesson("Two sales reports","The first five sales give totals of 80, 35 and 100 for products 101, 102 and 103. The two files differ, if at all, in the sixth sale. In A it is (101, 12).",
      [field("product","Product in B",101,101,103),field("amount","Amount in B",15)],
      ({product,amount})=>{
        const a=report(101,12),b=report(product,amount);
        return result(["File","101","102","103","Total"],[["A",...a,sum(a)],["B",...b,sum(b)]],
          amount!==12?`The first five sales cancel in the comparison. B differs from A by ${amount} minus 12, or ${amount-12}.`:
          product===101?"Even the sixth sale is the same. Which part of a sale can we change without changing its amount?":
          `The same 12 is now credited to ${product} instead of 101. The grand total is still ${sum(a)}.`,
          sum(a)===sum(b)&&a.some((x,i)=>x!==b[i]));
      },"What sixth sale in B gives the same grand total but a different report by product?",
      problem("A second delivery of the sales file","A store owes its supplier 12 for each sale of product 101. Consider two possible files, each containing two messages for product 101 at 12 apiece. A message may be delivered twice.",
        ["Compare histories","Identify sales"],(_,i)=>i===1?
          result(["History","Input amounts","Reported","Owed"],[["Two sales","12, 12",24,24],["One sale","12, 12",24,12]],
            "No test of these pairs distinguishes the histories. Rejecting equal pairs would also reject a genuine sale."):
          result(["History","Sale numbers","Rows kept","Index sum"],[["Two sales","17, 18",2,24],["One sale","17, 17",1,12]],
            "The two messages in file 2 both refer to sale 17. The store owes 12 once. In file 1 the two numbers identify different sales, so the store owes 24.")));
  }

  if(n===2) return lesson("One more byte","A and B occupy 42 and 80 bytes. The v010 page allows 4,096 bytes of field data.",
    [field("size","Bytes in C",3973,1,4095)],({size})=>{
      const runs=[size,size+1].map(x=>{
        const r=rows("tuples",{size:x},3);
        return [x,r[1][3]==="-"?"Refused":"Added",r[3].value,r[4].value];
      });
      return result(["Bytes in C","Decision","Used","Free"],runs,runs[0][2]===4096?"The page is full. v010 refuses a sum greater than 4,096, not a sum equal to it.":
        size+122>4096?`Even C alone with A and B exceeds the allowance by ${size+122-4096} bytes.`:
        `There are ${4096-122-size} bytes left after C. The extra byte still fits.`,runs[0][2]===4096);
    },"How large can C be if all three tuples are to fit?",
    problem("Product numbers with leading zeros","We sell one 07 for 6 and one 7 for 9. The product numbers denote different articles.",
      ["Read integers","Read strings"],(_,i)=>i===1?
        result(["Input","Integer key","Sum so far"],[["07",7,6],["7",7,15]],"Reading 07 as an integer produces 7. Both sales now have the same key, and their amounts add to 6 + 9 = 15."):
        result(["Input","Key length","Required sum"],[["07",2,6],["7",1,9]],"The string 07 has two characters. The string 7 has one. Preserving both the length and the characters leaves just the sale for 6 under 07.")));

  if(n===3) return lesson("A read across a page boundary","Page numbers start at zero. Each page contains 1,024 bytes. The file has no header.",
    [field("start","First byte",1000,0,4095),field("length","Bytes",16,1,1024)],({start,length})=>{
      const spans=[start,start+1].map(x=>{
        const r=T.pageRange(x,length,1024);
        return [x,x+length-1,r.first,r.last,r.bytes];
      });
      return result(["Start","End","First page","Last page","Bytes read"],spans,length===1?"A single byte belongs to one page, even if it is the first byte of the next page.":
        `The last byte moves from ${start+length-1} to ${start+length}. `+
        (spans[1][4]>spans[0][4]?"The last byte enters the next page while the first stays behind.":
         spans[0][2]!==spans[0][3]?"The first request already uses two pages.":"Both requests fit on one page."),spans[1][4]>spans[0][4]);
    },"When does moving the beginning of a read one byte forward double the number of whole pages read?",
    problem("Finding the next record","Record 400 is on page 17 of a file of 200 pages of 1,024 bytes each.",
      ["Locate page 17","Count reads"],(_,i)=>i===1?
        result(["Page","First byte","Last byte"],[[17,...rows("offset",{page:17},1).slice(1,3).map(r=>r[1])]],
          "Seventeen pages precede page 17. Its first byte is at 17 times 1,024, or 17,408. The slot directory gives the offset of the record within that page."):
        result(["Manager","Construction","Lookup","Total"],[["v014",200,0,200],["On demand",0,1,1]],
          "The constructor reads 200 pages, including page 17. The other manager reads just page 17, saving 199 reads. Looking at the lookup alone would omit all 200 reads by the first manager.")));

  if(n===4) return lesson("The size of the directory","A slot costs six bytes, occupied or not. Each tuple costs 38 bytes. v014 requires the offset just past the tuple to be less than 1,024.",
    [field("slots","Slots",99,1,160)],({slots})=>{
      const capacity=k=>{
        const r=h.page(Array(k).fill(null),k);
        return [k,r.directory,r.live,r.tail,r.live===k?"Slots":"Bytes"];
      };
      const a=capacity(slots),b=capacity(slots+1);
      return result(["Slots","Directory","Tuples","Tail bytes","Limit"],[a,b],
        b[2]<a[2]?`The old ${a[2]} tuples would end at offset ${b[1]+38*a[2]} with the larger directory. v014 rejects even an end offset of 1,024.`:
        b[2]>a[2]?"The old directory ran out of slots. There is room for both the new slot and its tuple.":
        `The old tuples still fit. With the extra slot they end at offset ${b[1]+38*a[2]}.`,b[2]<a[2]);
    },"For what directory size does adding a slot leave room for fewer tuples?",
    problem("A delayed correction","A clerk records the page and slot of sale 1. It is the only sale on a v014 page. Another clerk deletes it and inserts sale 2 of the same size. In v014 an insertion uses the first vacant slot with enough space.",
      ["Follow slot 0","Restart and check the address"],(_,i)=>{
        const ops=[null,0,null];
        const slots=ops.map((_,j)=>h.page(ops.slice(0,j+1),100).slots[0]);
        if(i===1)return result(["Operation","Byte","Slot 0"],slots.map((slot,j)=>
          [["Insert","Delete","Insert"][j],slot.offset,slot.empty?"Empty":"Sale "+slot.serial]),
          "The second insertion reuses slot 0 at the same byte offset. The saved address still locates a sale, but it now locates sale 2.");
        // This proposed generation check is not part of v014.
        const saved=slots[0].serial,current=slots[2].serial;
        const schemes=[["Counter on disk",current],["Counter in memory only",1]];
        return result(["Scheme","After restart","Old address"],schemes.map(([name,g])=>
          [name,g,g===saved?"Accept":"Reject"]),
          "Both counters reach 2 when the slot is reused. Only the saved page retains 2 after a restart. Resetting the counter to 1 makes the old address appear valid again.");
      }));

  if(n===5) {
    const twice=(k,reverseFirst,reverseLast,frames)=>{
      const ids=series(k,i=>i),rev=[...ids].reverse();
      const r=scan([...(reverseFirst?rev:ids),...(reverseLast?rev:ids)],frames);
      return [reverseFirst?"Down":"Up",reverseLast?"Down":"Up",r.reads,r.writes];
    };
    const header=["Count","List","Loads","Flushes"];
    return lesson("The direction of a scan","The v015 manager starts empty and evicts the least recently used page. Each pass requests each page once. Count loads and flushes before shutdown.",
      [field("frames","Frames",5,1,8),field("pages","Pages",6,2,30)],({frames,pages})=>{
        const a=twice(pages,false,false,frames),b=twice(pages,false,true,frames);
        return result(header,[a,b],pages<=frames?`All ${pages} pages stay in memory. Neither order requires a second load.`:
          `The forward pass leaves ${frames} pages in memory. Reading them first saves ${a[2]-b[2]} loads. Starting again at page 0 loses every one of these hits.`,a[2]-b[2]===3);
      },"For what file and pool sizes does reversing the second pass save exactly three loads?",
      problem("Two scans for one report","A file occupies six pages. A program first counts the records in the file. It then reads the file again to print the records below the count. The buffer starts empty, holds five pages and is not cleared between passes. A request loads a page from disk only if it is missing. When the buffer is full, the least recently used page is replaced.",
        ["Reverse the listing","Keep the listing in order"],(_,i)=>result(header,[twice(6,false,false,5),twice(6,i===2,i===1,5)],
          i===1?"Counting loads all six pages. Page 5 replaces page 0. Printing starts with pages 5, 4, 3, 2 and 1, all in memory. Only page 0 has to be loaded again. Thus twelve requests require seven loads.":
          "Counting from 5 to 0 leaves pages 0 through 4 in memory. Printing from 0 to 5 then requires just one load. Counting from 0 to 5 would leave page 0 missing. Loading it would evict page 1, the next page needed, and so on.")));
  }

  if(n===7) return lesson("The cost of an interval","A file has 120 records, ten to a page. An index search reads two index pages. The first clustered match begins a page. Each page, once read, stays in memory.",
    [field("matches","Matches",8,1,120)],({matches})=>{
      const {scan,clustered,unclustered}=T.estimate({records:120,per:10,height:2,matches});
      return result(["Method","Index","Data","Total"],[["Scan",0,scan,scan],["Clustered",2,clustered-2,clustered],["Scattered, at most",2,unclustered-2,unclustered]],
        clustered>=scan?`Even in order, the matches occupy ${clustered-2} pages. With the two index reads the cost is ${clustered}, against ${scan} for the scan.`:
        unclustered<=scan?`Even the most scattered placement needs only ${unclustered-2} data reads. The two index reads bring the total to ${unclustered}.`:
        `In order the matches occupy ${clustered-2} pages. Scattered, they can occupy ${unclustered-2}. Adding two index reads puts the costs on opposite sides of ${scan}.`,clustered<scan&&unclustered>scan);
    },"For how many matches is a clustered lookup cheaper than the scan and the most scattered lookup dearer?",
    problem("Auditing the monthly total","A product has ten sales on each of ten pages. Its index entry contains their sum and the list of (page, slot) addresses.",
      ["Delete one sale","Compare orders"],(_,i)=>i===1?
        result(["Operation","Sum","Addresses"],[["Before deletion","S",100],["Delete (3, 6) for 9","S minus 9",99]],
          "Subtracting 9 corrects the total but leaves an address for a sale that no longer exists. Removing the address alone leaves the total too large."):
        result(["Order of 100 addresses","Frames","Data reads"],[["By page",5,scan(series(100,j=>Math.floor(j/10))).reads],["By slot",5,scan(series(100,j=>j%10)).reads]],
          "Between two visits to a page the program requests nine other pages. With five frames every request misses. The ten passes therefore cost 10 times 10 reads.")));

  if(n===8) {
    const build=(keys,key,mode="mismatch")=>{
      const {table,events}=T.hash(mode,10,[...keys.map(x=>["I",x,10*x+50]),["G",key]]);
      const e=events.at(-1);
      return [keys.join(", "),table.findIndex(t=>t?.key===key),e.path.join(", "),e.value??"Absent",sum(table.map(t=>t?.value??0))];
    };
    const header=["Insertions","Slot","Probes","Found","All sums"];
    return lesson("Insertion and search in v031","Insert 5, 25 and 15, in that order. Probe i starts at i = 0. Insertion uses (key + i squared) modulo 10. Linear search uses (key + i) modulo 10 and stops at the first empty slot.",
      [option("key","Find",["5","25","15"])],({key})=>{
        const keys=[5,25,15],k=keys[key],a=build(keys,k),b=build(keys,k,"quadratic");
        return result(["Search","Slot","Probes","Found"],[["Linear",...a.slice(1,4)],["Quadratic",...b.slice(1,4)]],
          a[3]===b[3]?`Both searches reach ${k} in slot ${a[1]}. Their first two probes agree. Where do their third probes go?`:
          `Linear search stops at empty slot 7. Insertion put ${k} in slot ${a[1]}. Only an empty slot on the insertion sequence establishes absence.`,a[3]!==b[3]);
      },"Which key does the linear search miss?",
      problem("An index built twice","The file contains (5, 100), (25, 300) and (15, 200), one pair per page. Probe i starts at zero. Insertion uses (key + i squared) modulo 10. Linear lookup uses (key + i) modulo 10 and stops at the first empty slot.",
        ["Reverse the file","Correct the search"],(_,i)=>{
          if(i===1)return result(header,[[5,25,15],[15,25,5]].map(keys=>build(keys,15)),
            "In file order v031 leaves 7 empty and puts 15 in slot 9. Linear lookup stops at 7. In reverse order it finds 15 in slot 5.");
          const keys=[5,25,15,35];
          const run=T.hash("quadratic",10,[...keys.map(k=>["I",k,10*k+50]),["G",45]]);
          const path=run.events.at(-1).path;
          return {...result(["Insertions","Find","Slots examined"],[[keys.join(", "),45,path.join(", ")]],
            "The four keys occupy slots 5, 6, 9 and 4. The next probe goes to (45 + 16) modulo 10, or slot 1. It takes a fifth probe to establish that the key is absent."),run};
        }));
  }

  if(n===10) {
    const R=h.spatial;
    return lesson("A window containing no point",`The points are ${R.demo.map(([x,y])=>`(${x}, ${y})`).join(", ")}. The two leaf rectangles run from (1, 3) to (5, 7) and from (6, 1) to (10, 10). The second closed unit square is one unit to the right of the first.`,
      [field("x","Left",2,0,10),field("y","Bottom",3,0,11)],({x,y})=>{
        const {root}=R.build(R.demo);
        const queries=[x,x+1].map(l=>R.windowQuery(root,[l,y,l+1,y+1]));
        const runs=queries.map(({visited,hits},j)=>
          [`(${x+j}, ${y})`,visited.join(", ")||"None",hits.map(k=>"P"+k).join(", ")||"None"]);
        return result(["Lower left","Leaves visited","Points"],runs,
          queries[0].visited.length<2?`[${x}, ${x+1}] by [${y}, ${y+1}] meets ${queries[0].visited.length} of the two rectangles. The square may touch an edge without crossing it.`:
          queries[0].hits.length?`Both leaves are visited, but the square includes ${queries[0].hits.map(k=>"("+R.demo[k].join(", ")+")").join(" and ")}. Points on the boundary count.`:
          "The square touches one leaf at x = 5 and the other at x = 6. Neither leaf has a point in the square. Both reads are necessary.",
          queries[0].visited.length===2&&!queries[0].hits.length);
      },"Where can the first square be placed so that the search visits both leaves but reports no point?",
      problem("A street directory",'We want the shops whose names begin with "Ma" and whose points lie in the square from (0, 0) to (3, 3), including its boundary. Each index supplies record addresses only. Fetch the candidates to test the other condition. Start each search with an empty buffer and keep every page read. Count data pages only.',
        ["Search by name","Search by position"],(_,i)=>{
          const shops=[["Market",1,1,1,0],["Maps",5,5,2,0],["Market",6,4,3,0],["Books",2,1,1,1],["Cafe",2,2,1,2],["Tea",1,2,1,3]]
            .map(([name,px,py,page,slot],j)=>({id:"ABCDEF"[j],name,px,py,page,slot}));
          const names=shops.flatMap(({name},j)=>name.startsWith("Ma")?[j]:[]);
          const {root}=R.build(shops.map(s=>[s.px,s.py]));
          const area=R.windowQuery(root,[0,0,3,3]).hits;
          const plan=(method,ids,other)=>({method,ids,reads:distinct(ids.map(j=>shops[j].page)),matches:ids.filter(j=>other.includes(j))});
          const plans=[plan("Trie",names,area),plan("R-tree",area,names)];
          const report=result(["First index","Candidates","Data reads","Result"],plans.slice(0,i).map(p=>
            [p.method,p.ids.length,p.reads,p.matches.map(j=>shops[j].name).join(", ")]),
            i===1?"A, B and C have the required prefix. Their records occupy three different pages. Only A lies in the square.":
            "A, D, E and F lie in the square. All four are on page 1. The R-tree supplies one more candidate but saves two reads.");
          return {...report,directory:{shops,plans}};
        }));
  }

  if(n===11) {
    const compare=({b})=>{
      const amounts={A:3,B:b,C:7,D:11},r=rows("cursor");
      const runs=[5,4].map(j=>{
        const ids=r[j].slice(1).filter(id=>id!=="EOF");
        return [j===5?"Occupied slots":"v035",ids.join(", "),ids.length,sum(ids.map(id=>amounts[id]))];
      });
      return result(["Scan","Sales","Count","Sum"],runs,
        runs[0][3]===runs[1][3]?"The second B contributes exactly as much as C and D together. A comparison of record addresses would still detect both errors.":
        `The first next() passes over A and returns B. At the page boundary the scan reads A and B from page 0 again. It never reaches C or D. The extra B contributes ${b} in place of 7 + 11.`,runs[0][3]===runs[1][3]);
    };
    return lesson("Agreement of two sums","Page 0 holds A and B. Page 1 holds C and D. An ordinary scan supplies A, B, C, D. In v035, next() supplies B, A, B. The amounts of A, C and D are 3, 7 and 11 dollars.",
      [field("b","Amount of B",5,1,30)],compare,"For what amount of B does the erroneous scan give the correct total?",
      problem("A check on the scan","In v035, open() loads the first sale. The driver adds a sale only after next() advances to another occupied slot. It skips empty slots. At the end of page 0 the scan changes the page number to 1 and examines slot 0 again, but still uses the contents of page 0. It stops when the page number reaches 2.",
        ["Use B = 5","Use B = 18"],(_,i)=>compare({b:i===1?5:18})));
  }

  if(n===12) return lesson("The order of two tests","The keys are 1, 3, 5, 3 and 7. Retain keys greater than the lower bound and less than the upper bound.",
    [field("low","Lower bound",2,0,8),field("high","Upper bound",7,0,8)],({low,high})=>{
      const r=rows("predicate",{low,high});
      const left=r[2].filter(x=>x==="skip").length,right=r[0].slice(1).filter(x=>+clean(x)>=high).length;
      const keys=r[3].slice(1).filter(x=>x!=="-").map(clean);
      const run=(title,k)=>[title,5,5-k,10-k,keys.join(", ")||"None"];
      return result(["First test","First","Second","Total","Keys"],[run("Lower",left),run("Upper",right)],
        !keys.length?"No key lies strictly between these bounds. A saving on an empty result does not settle the question.":
        `The lower test rejects ${left} rows and the upper test rejects ${right} when each is tried first. `+
        (left===right?"The orders cost the same.":`Putting the ${right>left?"upper":"lower"} test first saves ${Math.abs(right-left)} comparisons.`),keys.length>0&&right-left>=2);
    },"For what bounds does the upper test save at least two comparisons when made first, with at least one row retained?",
    problem("The first sale over the limit","Find the first sale of product 8 for more than 100. The scan visits occupied slots in file order.",
      ["Follow the requests","Reverse page 1"],(_,i)=>i===1?
        result(["Call","Page","Sale","Product 8","Over 100"],[[1,0,"(7, 130)","No","Skipped"],[2,0,"(8, 90)","Yes","No"],[3,1,"(8, 110)","Yes","Yes"]],
          "The first pair has the wrong product. The second has amount 90. The third, (8, 110), passes both tests. The selection stops without requesting the fourth pair."):
        result(["File","Page 1 amounts","Total for 8","First result"],[["A","110, 120",320,110],["B","120, 110",320,120]],
          "Neither pair on page 0 qualifies. Page 1 now begins with (8, 120), so the selection returns 120 without examining 110. The total for product 8 has not changed.")));

  if(n===13) return lesson("Averages of unequal groups","Engineering pays 90,000, 95,000 and Charlie's salary. Sales pays 75,000 and 85,000. Compare the mean of the five salaries with the mean of the two departmental means.",
    [field("raise","Salary",110000,0,200000)],({raise})=>{
      const r=rows("salary",{raise}),a=+clean(r[2][1]),b=+clean(r[2][2]);
      const mean=(a/3+b/2)/2;
      return result(["Method","Numerator","Divisor","Mean"],[["Employees",a+b,5,(a+b)/5],["Departments",(2*mean).toFixed(2),2,mean.toFixed(2)]],
        2*a===3*b?"Each department averages 80,000. Giving the smaller department half the weight now makes no difference.":
        `Engineering averages ${(a/3).toFixed(2)} and Sales averages ${b/2}. Giving Sales half the weight instead of two fifths ${2*a>3*b?"lowers":"raises"} the result.`,2*a===3*b);
    },"For what salary of Charlie do the two methods agree?",
    problem("A correction to the report","A report lists each product with at least one sale over 10 and sums only these sales. A second program tests the group sum instead.",
      ["Group first","Select first"],(_,i)=>{
        const reports=[["Sale over 10","Absent",13],["Sum over 10",12,17]];
        return result(["Test","A","B"],i===1?[reports[1]]:reports,
          i===1?"The two sales of A total 12. The two sales of B total 17. Both totals exceed 10.":
          "Neither sale of A exceeds 10. Of the two sales of B, only 13 qualifies. The report therefore contains B alone, with a total of 13.");
      }));

  if(n===14) return lesson("A missing input row","On one page v044 advances past the first pair, (1, 9). Sum the amounts by key, using strict bounds.",
    [field("low","Lower bound",2,0,5),field("high","Upper bound",6,1,9)],({low,high})=>{
      const plans=[0,1].map(actual=>{
        const r=rows("plan",{low,high,actual});
        return [actual?"v044":"All slots",r[1].length-1,r[4].slice(1).join(", "),r[5].slice(1).map(clean).join(", ")];
      });
      return result(["Scan","Input rows","Keys","Sums"],plans,low>=1?`The lower test rejects 1 since 1 is no greater than ${low}. Both reports omit the pair.`:
        high<=1?"The upper test excludes its endpoint, 1. Neither report contains the pair.":
        `Since ${low} < 1 < ${high}, the missing pair removes 9 from the report for key 1.`,plans[0][2]!==plans[1][2]);
    },"For which bounds do the reports differ?",
    problem("Comparing two implementations","Select keys strictly between 2 and 6. Sum the keys themselves in each group.",
      ["Compare reports","Test two pages"],(_,i)=>i===1?
        result(["Keys in file","Group","Sum"],[["4, 4, 4",4,12],["3, 3, 3, 3",3,12]],
          "One file gives (4, 12) and the other gives (3, 12). Adding the sums discards the very field in which the reports differ."):
        result(["Page","Slots","Survivors"],[[0,"2, 3, empty, 4","3, 4"],[1,"4, empty, 5, 6","4, 5"]],
          "Page 0 contributes 3 and 4. Page 1 contributes 4 and 5. Both occurrences of 4 reach the grouping operator, although they produce only one group.")));

  if(n===15) return lesson("Eight consecutive matches","Rows are numbered 0 through 8,191. Each column page holds 1,024 values. Eight consecutive rows qualify.",
    [field("first","First row",1000,0,8183)],({first})=>{
      const runs=[first,first+1].map(start=>{
        const r=T.columnIO({first:start,last:start+7,rows:8192});
        return [start,start+7,r.filter,r.measure,r.total];
      });
      return result(["First","Last","Filter","Amount","Total"],runs,
        runs[1][4]>runs[0][4]?`Row ${first+8} begins the next amount page. The other seven rows still require the preceding page.`:
        `The amount reads change from ${runs[0][3]} to ${runs[1][3]}. The last qualifying row moves from ${first+7} to ${first+8}. Page boundaries occur at multiples of 1,024.`,runs[1][4]===runs[0][4]+1);
    },"At what starting row does moving the interval one row to the right cost one more read?",
    problem("A selective sum","The file has two columns. The first tells which rows to include. The second gives the amount to add for each included row.",
      ["Place the rows","Sort only the filter"],(_,i)=>i===1?
        result(["Pages of the eight amounts","Filter","Amounts","Reads"],[["0, 0, 0, 0, 0, 0, 0, 0",8,1,9],["0, 1, 2, 3, 4, 5, 6, 7",8,8,16]],
          "Reading the filter costs eight reads. Put one qualifying row on each amount page and the program needs eight more. There are no other pages to read."):
        result(["Filter","Amounts","Sum for 1"],[["1, 0","9, 3",9],["0, 1","9, 3",3]],
          "Sorting moves the 1 to the second position but leaves the amounts in place. The program therefore adds 3. To recover the original amount, 9, it would have to follow the original row number.")));

  if(n===16) return lesson("A failure during a reservation","In v050 the three writes change the seat, name the customer and insert a hold. Compare the resulting file with a complete reservation.",
    [field("stop","Writes before failure",0,0,3)],({stop})=>{
      const runs=[stop,3].map(k=>{
        const r=rows("booking",{stop:k});
        return [k,...r[1].slice(1),clean(r[2][1])];
      });
      return result(["Writes","Seat","Customer","Hold","Check"],runs,
        ["The open seat has neither a customer nor a hold. No write has taken place.",
         "The seat is held but no customer is named. The next write supplies only the name.",
         "The seat names Garcia. A search of the holds still finds no booking for Garcia.",
         "The third write supplies the missing hold. The two records now agree."][stop],runs[0][2]==="Garcia"&&runs[0][4]==="Violation");
    },"After how many writes can the seat name Garcia although no hold exists?",
    problem("A second copy of the seat list","A booking must mark the seat held, insert a hold and remove the seat from the open-seat index.",
      ["Write the seat first","Compare write orders","Check on restart"],(_,i)=>{
        const forward=[["Mark held","Held","No","Yes"],["Add hold","Held","Yes","Yes"]];
        if(i===1)return result(["Last write","Seat","Hold","Indexed"],forward,
          "The seat is held and the hold is on file. The third write, which removes the index entry, has not occurred. The index still offers the seat.");
        if(i===2)return result(["Order","Seat","Hold","Indexed"],[["Seat first",...forward[1].slice(1)],["Index first","Open","Yes","No"]],
          "Removing the index entry first leaves the seat record open until the third write. After the second write a scan offers the seat even though a hold is on file.");
        const files=[["A","Open","No","No"],["B","Held","No","No"],["C","Held","Yes","No"]];
        const check=ok=>ok?"Pass":"Fail";
        return result(["File","Seat","Hold","Indexed","Index check","Hold check"],
          files.map(([id,s,h,k])=>[id,s,h,k,check((s==="Open")===(k==="Yes")),check((s==="Held")===(h==="Yes"))]),
          "In B the seat is held and is absent from the open-seat index, as it should be. Its hold is missing. Comparing the index with the seat table cannot detect this omission.");
      }));

  if(n===17) return lesson("Publication of a new page table","Initially the root selects table 0. The writer copies the page, writes table 1, truncates the root file and writes 1 into it. Suppose each completed write is durable. The alternative replaces the root atomically at the last step.",
    [option("cut","Stop after",["Copy","Table write","Truncate","Root write"],1)],({cut})=>{
      const r=rows("shadow",{},cut+1);
      return result(["Method","Root","Restart"],[["File",clean(r[4][1]),r[5][1]],["Atomic switch",cut===3?1:0,cut===3?"New":"Old"]],
        ["Only the page has been copied. The root still selects the old mapping.",
         "Both tables exist, but table 0 alone is selected.",
         "The tables survived. The empty root file tells us nothing about which was committed. An atomic switch would still select table 0.",
         "The root once again contains a table number. Both methods now select table 1."][cut],r[5][1]==="Invalid root");
    },"At which interruption does the root file fail to identify either table?",
    problem("The reservation and its index","One reader keeps the old mapping. The writer copies the seat, hold and index to blocks 12, 15 and 16, respectively, in that order. The root switch is atomic and durable.",
      ["Copy two pages","Finish the booking","Release the reader"],(_,i)=>i===1?
        result(["Mapping","Seat","Hold","Index"],[["Reader",4,7,9],["Writer",12,15,9]],
          "The writer has not changed the index. Both mappings still refer to block 9."):
        result(["Outcome","Committed blocks","Reusable blocks"],[["Abort","4, 7, 9","12, 15, 16"],["Commit","12, 15, 16",i===2?"None":"4, 7, 9"]],
          i===2?"After all three copies have been made, abort discards them. Commit leaves the old blocks accessible to the reader.":
          "The new root refers to 12, 15 and 16. When the last reader finishes, nothing refers to 4, 7 or 9. All three old blocks can be reused.")));

  if(n===18) return lesson("One log for two pages","The log is durable through 50. The last changes of S and H are at 95 and 80. Each eviction forces just the necessary prefix.",
    [option("first","Evict first",["H","S"])],({first})=>{
      let durable=50,forces=0;
      const details=(first?["S","H"]:["H","S"]).map(page=>{
        const target=page==="S"?95:80,before=durable;
        if(target>before) {
          durable=rows("wal",{page:target,forced:before},2)[1][2];
          forces++;
        }
        return [page,target,before,durable,outcome(durable>before)];
      });
      return result(["Page","pageLSN","Before","After","New force"],details,forces===1?"Forcing through 95 for S also makes record 80 for H durable. Evicting H now costs no second force.":
        "Forcing through 80 for H leaves a gap of 15 before 95. Evicting S requires another force.",forces===1);
    },"Which page should be evicted first if the log is to be forced only once?",
    problem("Two bookings, one buffer","S is a page of seats. H is a page of holds. T1 updates S at log sequence number (LSN) 10 and H at 20. T2 changes another seat on S at 30. T1 commits at 40. Initially the log is in memory. A dirty page may be written before commit.",
      ["Choose a victim","Recover after writing S"],(_,i)=>i===1?
        result(["Victim","Changes","Force through"],[["S","10, 30",30],["H","20",20]],
          "Page S contains both changes, at 10 and 30. Writing it requires the log through 30 even though T2 has not committed. Writing H would require only 20."):
        result(["LSN","Disk","Action"],[[10,"On S","Keep"],[20,"Not on H","Redo"],[30,"On S","Undo"]],
          "The disk copy of S includes update 30 by T2. T2 never committed, so recovery must undo 30. Update 20 by T1 is missing from H and must be redone.")));

  if(n===20) return lesson("Two starting points","P10 was changed at 120 and P20 at 130. T2 is still active. Its last update was at 130. Analysis from the beginning lists both pages. Compare starting analysis at 100 with starting at a published checkpoint at 150. The log ends at 170. No later record changes a page.",
    [option("dirty","Dirty at 150",["P10 and P20","P20","None"],2)],({dirty})=>{
      const runs=[0,1].map(published=>{
        const r=rows("checkpoint",{published,dirty});
        return [r[0][1],r[5].value,r[4][1]];
      });
      return result(["Master","Analysis reads","Redo from"],runs,
        ["Both analyses find 120. Reading five fewer log records in analysis saves no work in redo.",
         "The checkpoint records that P10 is clean. Analysis from 100 still lists it. The first redo candidate moves from 120 to 130.",
         "The checkpoint lists no dirty page, so redo has nothing to do. Undo still needs T2's update at 130. The v066 test for earlier records considers only dirty pages."][dirty],runs[0][2]===runs[1][2]&&runs[0][1]>runs[1][1]);
    },"Which pages must still be dirty at 150 for analysis to be shorter and redo to start at the same record?",
    problem("A checkpoint during a booking","A booking first dirties the seat page at LSN 40. The checkpoint begins at 80. Its dirty page table lists just the seat page, with recLSN 40. The booking first dirties the hold page at 110. Neither page has been written to disk.",
      ["Crash at 110","Commit at 120"],(_,i)=>result(["Analysis","First redo candidate","Undo updates"],[[80,40,i===1?"110, then 40":"None"]],
        i===1?"Analysis starts at 80. It finds dirty pages with recLSNs 40 and 110. Redo starts at the earlier LSN, 40. The checkpoint records where to find the change, not the change itself.":
        "A durable commit removes the need to undo the booking. It does not put the seat on disk. Redo still needs 40.")));

  if(n===21) return lesson("A reader of seat 1A","Seat 1A is available. T1 reads it under S or marks it held under X. T2 requests S before T1 finishes. T1 retains its lock until commit or abort.",
    [option("write","T1 holds",["S","X"])],({write})=>{
      const runs=[0,1].map(abort=>[abort?"Abort":"Commit",clean(rows("locks",{write,abort},2)[2][2]),rows("locks",{write,abort})[3][1]]);
      return result(["T1 ends by","T2 at request","Seat seen"],runs,
        write?"T2 waits for X to be released. Commit leaves the seat held. Abort restores it to available before T2 reads.":
        "Both readers can hold S. T1 has made no change for an abort to undo.",runs[0][2]!==runs[1][2]);
    },"For which lock does the result of the read depend on whether T1 commits?",
    problem("A reader during rollback","A writer has put a held seat on disk and now aborts. A reader requests a shared lock.",
      ["Order the operations","Crash during rollback"],(_,i)=>i===1?
        result(["Order","Reader sees"],[["Restore, unlock, read","Open"],["Unlock, read, restore","Held"]],
          "WAL constrains the order of log and data writes. It supplies no lock. Releasing X before restoration permits a reader to act on the aborted change."):
        result(["Durable log","Disk seat","Required action"],[["Compensation","Held","Redo compensation"]],
          "The page still lacks the compensation. Repeat it before admitting the reader. The reader can then rely on the restored open seat.")));

  if(n===22) return lesson("The last request","Each transaction but the last waits for its successor. Compare stopping there with requesting T1's lock.",
    [field("count","Transactions",2,2,3),option("last","Last request",["None","For T1"])],({count,last})=>{
      const r=rows("deadlock",{count,cycle:last},count);
      const edges=r[2].slice(1).map(clean);
      return result(["Requester","Before last request","After"],edges.map((v,j)=>["T"+(j+1),j===count-1?"-":v,v]),
        r[3][1]==="None"?`T${count} waits for no one. It can finish and release the lock needed by T${count-1}.`:
        `The last request closes the cycle. v069 reports the deadlock to T${count}, the requester.`,count===3&&r[3][1]!=="None");
    },"Which requests give a cycle involving exactly three transactions?",
    problem("Changing seats","Two buyers, T1 and T2, each want seats A and B on the same flight. A third buyer wants seat C.",
      ["Request both seats","Order the locks"],(_,i)=>i===1?
        result(["Request","Waits for","Cycle"],[["T1 asks for B","T1 to T2","No"],["T2 asks for A","T1 to T2, T2 to T1","Yes"]],
          "T1 waits for T2 to release B. When T2 requests A it must wait for T1. This second edge closes the cycle, which v069 reports to T2."):
        result(["Rule","Second buyer","Buyer of C"],[["Take A before B","Waits at A","May proceed"],["Lock the flight","Waits","Waits"]],
          "If both buyers request A first, one waits without holding B. No cycle can form, and C is free. Locking the whole flight prevents the cycle but also makes T3 wait for C.")));

  if(n===23) return lesson("Releasing a write lock","T1 changes A. T2 requests a read before T1 finishes. Compare releasing X immediately with retaining it until T1 ends, as in v077. A reader of an aborted change must also abort.",
    [option("abort","T1 outcome",["Commit","Abort"])],({abort})=>{
      const runs=[0,1].map(strict=>{
        const r=rows("isolation",{strict,abort});
        return [strict?"At end":"Early",clean(rows("isolation",{strict,abort},2)[1][2]),clean(r[2][1]),clean(r[1][2])];
      });
      return result(["Release X","T2 request","T2 saw","T2 action"],runs,
        abort?"The early reader used the value T1 withdrew. T2 must abort. Under v077 it waits and reads the old value instead.":
        "The early reader saw a value that T1 subsequently committed. The other reader waited. Neither needs to abort.",runs[0][3]==="Abort"&&runs[1][3]!=="Abort");
    },"Under what outcome must T2 abort in just one of the two executions?",
    problem("Selling the last seat","Two clerks each take a shared lock and read the same open seat. Each decides to mark it held for a different customer, without checking again.",
      ["Release S after reading","Retain both S locks"],(_,i)=>i===1?
        result(["Schedule","Conflict","Precedence"],[["R1, R2, W1","R2 before W1","T2 to T1"],["Commit 1, W2, Commit 2","R1 before W2","T1 to T2"]],
          "Both clerks confirm. Only the second name remains. Each read of the old value requires its reader to precede the other writer. No serial order does so."):
        result(["Conversion","Blocker","Waits for"],[["T1 wants X","S of T2","T1 to T2"],["T2 wants X","S of T1","T2 to T1"]],
          "T1 cannot get X while T2 holds S. The same argument with the names interchanged rules out granting X to T2. Neither conversion can proceed.")));

  if(n===24) return lesson("One timestamp, two requests","The tuple has writeTS 105 and readTS 115. Consider a read and a write separately on the original tuple.",
    [field("ts","Timestamp",100,1,200)],({ts})=>{
      const runs=[0,1].map(write=>{
        const r=rows("timestamp",{ts,write});
        return [write?"Write":"Read",clean(r[3][1]),...r[2].slice(1).map(clean)];
      });
      return result(["Request","Decision","New readTS","New writeTS"],runs,
        ts<105?`The read fails against writeTS 105. The write fails its first test against readTS 115. v078 need not test the write against 105.`:
        ts<115?`${ts} is at least 105, so the read succeeds. The write fails because a reader at 115 has already seen the old value.`:
        `At ${ts} neither timestamp is later than the request. Equality with 115 suffices even for a write.`,runs[0][1]==="Grant"&&runs[1][1]==="Reject");
    },"At what timestamp would the read succeed and the write fail?",
    problem("A long inventory","Seat B was open at timestamp 5. An inventory starts at 10 and examines seat A first. A booking with timestamp 20 wants to mark B held.",
      ["Choose a version","Use locks"],(_,i)=>i===1?
        result(["Version","Written at","Visible at 10"],[["Held",20,"No"],["Open",5,"Yes"]],
          "The inventory may read the latest version written no later than 10. The booking at 20 is too recent. The version written at 5 says open."):
        result(["Order","Inventory","Booking"],[[1,"Acquire S on B","Wait for X"],[2,"Read B, release S","Obtain X"],[3,"Finished","Write held"]],
          "Request S on B before the booking requests X, even though the inventory is still reading A. The booking must then wait for the inventory.")));

  if(n===25) return lesson("Two assignments to Garcia","Garcia may hold only one seat. S1 proposes 1A and S2 proposes 1B. Both find no previous assignment. S1 commits first. Snapshot isolation checks for a common write. v081 also tests for a cycle of dependencies.",
    [option("step","Through",["S1 reads","S2 reads","S1 commits","S2 tries to commit"],2)],({step})=>{
      const runs=[0,1].map(ssi=>{
        const r=rows("skew",{ssi},step+1);
        return [ssi?"v081 SSI":"SI",...r[3].slice(1).map(clean),clean(r[4][1])];
      });
      return result(["Rule","S1","S2","Held seats"],runs,
        ["S1 finds no seat assigned to Garcia. Neither transaction has made a change.",
         "S2 also finds none. Neither search reserves a seat.",
         "S1 has assigned 1A. S2 still relies on its earlier observation that Garcia had no seat.",
         "If S1 came first, S2 would have found 1A. If S2 came first, S1 would have found 1B. Thus neither serial order accounts for both searches. v081 refuses the second commit."][step],
        runs[0][3]!==runs[1][3]);
    },"After which operation do the two rules first give different sets of committed seats?",
    problem("A minimum crew","Pilots A, B and C are assigned to a flight. A pilot may be removed only if at least two others remain.",
      ["Compare executions","Add a flight record"],(_,i)=>i===1?
        result(["Execution","First removal","Remaining"],[["Same snapshot","Both permitted","C"],["A first","A","B, C"],["B first","B","A, C"]],
          "Each transaction sees three pilots and removes one. They write different rows, so both can commit under snapshot isolation. Only C remains. In a serial execution the second removal would be refused."):
        result(["Change","Common write","Retry"],[["Remove A and B","Flight row","T2"],["Add D and E","Flight row","T2"]],
          "T2 must retry. Although D and E have different records, both transactions write the same flight row. T1 committed its change to that row after T2 took its snapshot.")));

  if(n===26) return lesson("Choice of the outer relation","Use 12 buffers for a block nested loop. R occupies 11 pages. Reserve one buffer for the inner input and one for output.",
    [field("right","Pages of S",21,12,50)],({right})=>{
      const r=rows("costs",{left:11,right,buffers:12},3);
      return result(["Outer","Blocks","Reads"],[["R",2,r[2].value],["S",Math.ceil(right/10),r[3].value]],
        `R takes two blocks and S takes ${Math.ceil(right/10)}. With S outside, the cost is ${right} + ${Math.ceil(right/10)} times 11. `+
        (r[2].value===r[3].value?"The two orders tie.":`Putting ${r[2].value<r[3].value?"R":"S"} outside saves ${Math.abs(r[2].value-r[3].value)} reads. Even a partial block requires a complete inner scan.`),r[3].value<r[2].value);
    },"For what size of S is it cheaper to put the larger relation outside?",
    problem("The total on a joined file","Sales of product 7 are 6 and 9. Departments A and B both claim product 7.",
      ["Join the sales","Group before joining"],(_,i)=>i===1?
        result(["Department","Joined amounts","Sum"],[["A","6, 9",15],["B","6, 9",15]],
          "The four pairs contribute 30. The two sales contribute 15. Each sale occurs once for each matching department."):
        result(["Product","Subtotal","Department"],[[7,15,"A"],[7,15,"B"]],
          "The subtotal of 15 matches one row for A and one for B. The two pairs still contribute 30. Grouping first reduces the number of pairs but does not remove the duplicate contribution.")));

  if(n===27) {
    const estimate=k=>{
      const actual=4*k;
      return [k,40,actual,clean(rows("qerror",{estimate:40,actual})[2][1]),k>25?"No":"Yes"];
    };
    const header=["Both","Estimate","Joined","Q-error","Fits"];
    return lesson("Two attributes of a film","Of 1,000 films, 100 are silent and 100 black and white. Each has four credits. A hash table holds 25 films.",
      [field("both","Films with both",20,1,100)],({both})=>{
        const observed=estimate(both);
        return result(header,[estimate(10),observed],
          `Independence predicts 10 films, hence 40 credits. ${both} films `+
          (both<=25?"fit in the table. Count films, not credits, when testing capacity.":
           `exceed capacity by ${both-25}. The ratio of actual to estimated credits is ${4*both}/40, ${both>30?"greater than":"at most"} three.`),both>25&&Number(observed[3])<=3);
      },
      "How many films can have both attributes if the hash table overflows but the q-error of the independence estimate is at most three?",
      problem("Two descriptions of the same film","Of 1,000 films, numbers 1 through 100 are silent. Each film has four credits. The hash table holds 25 films. The diagram gives the set of black and white films.",
        ["Overlap in one film","Build a hash table"],(_,i)=>{
          if(i===1)return result(["Films in both","Credits per film","Joined rows"],[[1,4,4]],
            "Film 100 belongs to both sets. Its four credits are the only ones that qualify.");
          const films=1000*(100/1000)*(100/1000),actual=100;
          const fits=count=>outcome(count<=25);
          return result(["Build","Films","Credits","Fits"],[["Estimate",films,4*films,fits(films)],["Actual",actual,4*actual,fits(actual)]],
            "Independence predicts 100 times 100/1,000, or 10 films. The two sets coincide, so there are 100. A table with 25 entries would suffice for the estimate but not for the actual build. It holds films, not credits.");
        }));
  }

  if(n===28) {
    return lesson("A bushy join","Charge one unit per estimated result row of each join. The estimates for AB, BC, ABC, BCD and ABCD are 12, 90, 65, 70 and 10. They are estimates, not counts from a single file.",
      [field("CD","CD estimate",80,1,99)],({CD})=>{
        const r=rows("chain",{CD}),left=r.at(-2),best=r.at(-1);
        return result(["Plans admitted","Winner","Cost"],[["Left-deep",left[1],left[2]],["Any",best[1],clean(best[2])]],
          `Joining AB with CD costs 12 + ${CD} + 10 = ${22+CD}. The least left-deep cost is ${left[2]}. `+
          (22+CD===left[2]?"The tie saves no work.":22+CD<left[2]?"Avoiding both triples pays for the extra pair.":"Forming ABC costs less than forming CD."),+clean(best[2])<left[2]);
      },"For what estimate of CD is the bushy plan strictly cheaper than every left-deep plan?",
      problem("An estimate worth revising","A lists films. B gives the film and performer for each role. C gives the country of each performer, P and Q. D lists the countries of interest. Join A to B on film, B to C on performer and C to D on country.",
        ["Count rows","Compare plans"],({k},i)=>i===1?
          result(["AB","BC","CD","ABC","BCD","ABCD"],[[k,k+1,1,k,k,k]],
            "A contains only film 1. Its credits all name P, whose country is the US. That country occurs in D, so every one of these credits survives. The credit for film 2 does not."):
          result(["Plan","First","Second","Final","Cost"],[["(AB)(CD)",k,1,k,2*k+1],["((AB)C)D",k,k,k,3*k],["((BC)A)D",k+1,k,k,3*k+1]],
            `AB produces ${k} rows, CD produces one, and the final join produces ${k}. The cost is ${k} + 1 + ${k} = ${2*k+1}. The four inputs are not join results.`),[field("k","Credits for film 1",5,1,30)]));
  }

  if(n===29) {
    const path=matches=>{
      const r=rows("range",{pages:40,records:2000,matches});
      return [matches,r[1].value,r[2].value,clean(r[3][1])];
    };
    const header=["Matches","Table cost","Index cost","Choice"];
    return lesson("A change of access path","A table of 2,000 rows occupies 40 pages. A scan costs 5 per page plus 0.02 per row. The index costs 25 plus 0.75 per match. A tie favors the scan.",
      [field("matches","Matches",125,0,1999)],({matches})=>{
        const a=path(matches),b=path(matches+1);
        return result(header,[a,b],`The scan costs ${a[1]}. The index costs ${a[2]} at ${matches} matches and ${b[2]} at ${matches+1}. `+
          (a[3]!==b[3]?"The extra match reverses the decision.":a[2]>=a[1]?"Even the smaller estimate favors the scan.":"The index is still cheaper at the larger estimate."),a[3]!==b[3]);
      },"For what largest integer estimate does v097 choose the index?",
      problem("An attractive index","Two predicates each hold for 500 of 2,000 rows on 40 pages. A scan costs 5 per page plus 0.02 per row. The index costs 25 plus 0.75 per row satisfying both predicates.",
        ["Assume independence","Make the sets equal","Place the records"],(_,i)=>i<3?
          result(header,[path(125),...(i===2?[path(500)]:[])],i===1?
            "The second condition selects 500 of 2,000 rows. Under independence we expect the same fraction of the 500 satisfying the first condition: 500 times one quarter, or 125.":
            "All 500 rows satisfy both predicates. The scan costs 40 times 5 plus 2,000 times 0.02, or 240. The index costs 25 plus 500 times 0.75, or 400."):
          result(["Placement","Rows","Cold data reads","Index cost"],[["50 per page",500,10,path(500)[2]],["12 or 13 per page",500,40,path(500)[2]]],
            "The index refers to 10 distinct data pages in the packed file and 40 in the scattered file. The difference is 30 reads. A table scan would read all 40 pages in either file.")));
  }

  if(n===30) {
    const compare=({sort})=>{
      const plans=[0,1].map(required=>{
        const r=rows("winner",{plain:30,ordered:44,required,sort}),winner=r.at(-1);
        return [required?"Film order":"Any",r[4].value,44,clean(winner[1]),r[4].value-winner[2]];
      });
      return result(["Order","Scan path","Index","Winner","Loss without index"],plans,
        `A scan followed by a sort costs 30 + ${sort} = ${30+sort}. `+
        (sort<=14?"Losing the ordered path costs nothing, even for the client who requires order.":
         `Without the ordered path the second client pays ${plans[1][4]} extra. The first client still pays 30.`),plans[1][4]===6);
    };
    return lesson("The price of order","The scan costs 30 and the ordered path 44. Consider each request independently.",
      [field("sort","Sort cost",8,0,100)],compare,"For what price of sorting does discarding the ordered path cost six units?",
      problem("Two uses of the credits","The first client counts credits. The second requires them in film order. Only the index supplies that order without sorting. The clients run separately.",
        ["Sort for 20","Sort for 8"],(_,i)=>compare({sort:i===1?20:8})));
  }

  if(n===31) return lesson("Replacing a function by a join","The file has one sale for 12. The lookup returns a single department. A repeated key has two matching rows. Both name the same department. Only sales in the requested department count.",
    [option("distinct","Product key",["Repeated","Unique"],1),option("other","Department",["Requested","Other"])],({distinct,other})=>{
      const r=rows("lookup",{distinct,other});
      return result(["Procedure","Rows kept","Sum"],[["Function",r[3][1],12*r[3][1]],["Join",r[5][1],12*r[5][1]]],
        other?"The department test rejects every match. Neither report includes the sale.":
        distinct?"One row matches the product. The function and the join each contribute 12.":
        "The function supplies one department. The join supplies two qualifying pairs. The amount 12 is therefore counted twice.",r[5][1]===2*r[3][1]&&r[3][1]>0);
    },"Under what conditions does the join give twice the positive sum reported by the function?",
    problem("The sales report again","A program finds a product's department by calling a function once per sale. Products 101 and 315 belong to the requested department. Each sale is for 12.",
      ["Check multiplicity","Probe the filter","Count the work"],(_,i)=>{
        if(i===1)return result(["Matching rows","Function sum","Join sum"],[0,1,2].map(count=>[count,12,12*count]),
          "With no match the sale disappears. With two matches it contributes 24 instead of 12. Exactly one qualifying match preserves the contribution of every sale.");
        const probe=id=>{
          const r=rows("bloom",{probe:id});
          return [Number(r[4][1].slice(6)),r[3][1],r[4][2]];
        };
        if(i===2)return result(["Product","Bits tested","Filter"],[probe(0)],
          "Bits 1, 5 and 12 are all set. The filter can say only that 422 may be present. Products 101 and 315 set those bits between them. An exact lookup rejects 422.");
        let plain=0,filtered=0;
        const batch=[2,1,0,1,3,0].map(id=>{
          const [key,,answer]=probe(id),lookup=answer==="Maybe";
          plain+=4;
          filtered+=1+(lookup?4:0);
          return [key,answer,outcome(lookup),plain,filtered];
        });
        return result(["Product","Filter","Look up","Without","With"],batch,
          "Without the filter the six lookups cost 24. The filter rules out both sales of 250. The six probes and four remaining lookups cost 6 + 16 = 22. The saving is 2 units. Both occurrences of 422 still require exact lookups.");
      }));
  throw Error("No practice for chapter "+n);
}
if(typeof module!=="undefined")module.exports=chapterActivities;
