"use strict";

function problemScenes({chapter,stage,first,values,host,model,rows,worked,lab,
  trace,frame,cell,lane,strip,flow,split,heading,meter,matrix,series,sum}) {
  if(chapter===1) {
    return trace(first?"Two histories of the same input":"Deliveries with sale numbers",2,i=>{
      const cards=rows.map(([history,numbers,,amount],j)=>{
        const ids=numbers.split(", ");
        const events=ids.map((id,k)=>[first?"(101, 12)":"Sale "+id,k>=i?"":!first&&k&&id===ids[0]?"hot":"used","Message "+(k+1)]);
        const total=i===2?amount:12*i;
        return heading("File "+(j+1)+(i===2?": "+history:""))+strip(events)+meter("Owed",total,24,j?"cost":"")+
          meter("Posted",first?12*i:total,24);
      });
      return frame(split(...cards),!i?(first?"Each file shows the messages received in one possible history.":"The numbers identify sales, not deliveries. Each message gives the same amount, 12."):
        i===1?"So far either history calls for a credit of 12.":
        first?"The program saw the same pair twice in each history. No test of those pairs distinguishes the two histories.":
        "Number 17 has already been posted. Number 18 has not. The amount alone could not settle the matter.");
    });
  }
  if(chapter===2) {
    const keys=worked(1).rows.map(r=>r[0]);
    return trace(first?"Reading product numbers":"Writing and reloading string keys",2,i=>{
      const records=keys.map((id,j)=>[id,i===j+1?"now":"","Sale "+[6,9][j]]);
      const index=new Map();
      for(let j=0;j<i;j++) {
        const key=first?Number(keys[j]):keys[j];
        index.set(key,(index.get(key)||0)+[6,9][j]);
      }
      return frame(lane("Input",strip(records))+lane("Stored keys",strip(keys.map((k,j)=>
        j<i?[first?Number(k):k,first&&j?"hot":"used",first?"Integer":"Length "+k.length]:["-","vacant"])))+
        lane("Index",i?strip([...index].map(([k,v])=>[v,"now","Product "+k])):cell("Empty","vacant")),
        !i?"The store treats 07 and 7 as different articles.":i===1?(first?"Reading 07 as a decimal integer discards the leading zero.":"The first key occupies two characters."):
        first?"The second sale adds 9 to the entry already holding 6. The distinction was lost before insertion.":"The keys differ in length. Reloading their characters preserves both entries.",
        {"Index entries":index.size});
    });
  }
  if(chapter===3) {
    const [[page,start,end]]=worked(1).rows,bytes=end-start+1;
    const size=worked(2).rows[0][1];
    if(first)return trace("Addresses in a file without a header",2,i=>frame(
      lane("Pages",strip([0,1,"...",16,page,18].map(p=>[""+p,p===page?"now":p<page&&i?"used":""])))+
      lane("Page "+page,strip([[i?start:"?","cold","First byte"],[bytes,"","Length"],[i===2?end:"?","cold","Last byte"]])),
      ["Bytes and pages are numbered from zero.","Seventeen whole pages precede this one. Its offset is 17 times 1,024.",
       "The last byte precedes the next page by one. A slot offset is still needed to locate an individual record."][i]));
    return trace("Pages read from a cold file",2,i=>frame(
      ["v014","On demand"].map((label,j)=>heading(label)+matrix(20,series(size,k=>
        `<i class="rv-page ${i&&(!j||i===2&&k===page)?k===page?"hot":"used":""}" title="Page ${k}"></i>`))).join(""),
      ["Each square represents one page. The request is for page 17.","Construction in v014 includes page 17. The other manager has not read a page.",
       "Only the second manager incurs a read at lookup. Counting construction reverses the comparison."][i],
      {"v014 reads":i?size:0,"On-demand reads":i===2?1:0}));
  }
  if(chapter===4) {
    if(!first)return trace("A proposed addition to v014",3,i=>{
      const schemes=rows.map(([scheme,after,decision])=>heading(scheme)+
        strip([[1,"cold","Saved address"],[i?2:"?","","After reuse"],[i>=2?after:"?","","After restart"],
          [i===3?decision:"?",i===3?decision==="Accept"?"hot":"used":"","Old address"]]));
      return frame(split(...schemes),[
        "Each slot now has a generation number. It starts at 1 and increases on reuse. After a restart, a counter stored on the page retains its value. A counter kept only in memory starts over at 1. The clerk accepts the address if the numbers agree.",
        "Sale 2 occupies the old slot. Both counters advance to 2.",
        "The page and address survive the restart. Only the memory-only counter goes back to 1.",
        "The memory-only scheme accepts the address of sale 1 for sale 2. The stored generation prevents the error."][i]);
    });
    const ops=[null,0,null];
    return trace("The life of slot 0",3,i=>{
      const state=host.page(ops.slice(0,i),100),slot=state.slots[0];
      const label=!slot?"Unallocated":slot.empty?"Deleted":"Sale "+slot.serial;
      const offset=slot?.offset??state.directory;
      return frame(matrix(3,["Insert","Delete","Insert"].map((op,j)=>cell(op,i===j+1?"now":i>j?"used":"","Sale "+(j===2?2:1))))+
        heading("Page layout in bytes")+`<div class="rv-bytes" style="grid-template-columns:${state.directory}fr ${host.tupleSize}fr ${host.pageSize-state.directory-host.tupleSize}fr">
        <span>Directory</span><span class="${!slot||slot.empty?"vacant":i===3?"hot":"now"}"></span><span>Free space</span></div>`+
        lane("Slot 0",strip([[label,i===3?"hot":"", "Record"],[slot?offset:"-","","Offset"],[slot?slot.length:"-","","Length"]])),
        ["The page has 100 six-byte slots. No records have been inserted.","The clerk saves the address of the first sale.",
         "Deletion marks the slot empty. Its offset and length survive.",
         "Slot 0 still has the same offset and length. The bytes now belong to sale 2."][i]);
    });
  }
  if(chapter===5) {
    const up=[0,1,2,3,4,5],down=[...up].reverse();
    const orders=first?[[up,down]]:[[up,up],[down,up]];
    const runs=orders.map(([a,b])=>host.buffer("reference",5,[...a,...b].map(k=>["R",k])).events);
    return trace("Page requests, from left to right",12,i=>{
      const panels=orders.map(([count,print],j)=>{
        const events=runs[j],current=events[i-1];
        const pass=(label,pages,start)=>lane(label,matrix(6,pages.map((page,k)=>{
          const index=start+k,done=index<i;
          return cell(page,index===i-1?"now":!done?"":events[index].hit?"used":"hot",
            !done?"":events[index].hit?"Hit":"Load");
        })));
        return pass("1. Count",count,0)+pass("2. Print",print,6)+
          lane("Buffer",matrix(5,series(5,k=>cell(current?.frames[k]?.page??"-",
            current?.frame===k?"now":current?.frames[k]?.page!=null?"used":"vacant","Frame "+k))));
      });
      const note=!i?(first?"The program counts from page 0 to page 5 and prints from page 5 to page 0.":"Each run starts with an empty buffer. Only the order of the first pass differs."):
        i===6?(first?"Counting is finished. Page 0 was replaced by page 5. Printing starts with page 5.":"Counting is finished. Which buffer still contains page 0?"):
        runs.map((events,j)=>{
          const e=events[i-1];
          return (first?"":(j?"Counting down: ":"Counting up: "))+(e.hit?"Page "+e.page+" is already in memory.":
            "Load page "+e.page+(e.evicted===null?".":" in place of page "+e.evicted+"."));
        }).join(" ");
      const loads=j=>runs[j][i-1]?.reads??0;
      return frame(first?panels[0]:split(...panels),note,first?
        {"Requests":i,"Disk loads":loads(0)}:{"Counting up: loads":loads(0),"Counting down: loads":loads(1)});
    });
  }
  if(chapter===7&&!first) {
    const streams=[series(100,j=>Math.floor(j/10)),series(100,j=>j%10)];
    const names=["By page","By slot"];
    const runs=streams.map(seq=>host.buffer("reference",5,seq.map(k=>["R",k])).events);
    return trace("Two orders in five LRU frames",streams[0].length,i=>{
      const panels=runs.map((events,j)=>{
        const e=events[i-1],start=Math.max(0,Math.min(i-4,events.length-6));
        return heading(names[j])+lane("Requests",matrix(6,streams[j].slice(start,start+6).map((k,l)=>cell(k,start+l===i-1?"now":"",start+l+1))))+
          lane("Frames",matrix(5,series(5,k=>cell(e?.frames[k]?.page??"-",e?.frame===k?e.hit?"used":"hot":"",k))))+
          meter("Reads",e?.reads||0,events.length)+meter("Flushes",e?.writes||0,events.length);
      });
      const report=e=>e.hit?"Page "+e.page+" is resident.":"Read page "+e.page+(e.evicted===null?".":" in place of "+e.evicted+".");
      return frame(split(...panels),!i?"The two pools start empty. The frame numbers stay fixed.":
        names.map((s,j)=>s+": "+report(runs[j][i-1])).join(" "),
        {"Requests":i,"Extra reads in slot order":i?runs[1][i-1].reads-runs[0][i-1].reads:0});
    });
  }
  if(chapter===6) {
    const seq=[...(first?"DDABCD":"DABCD")];
    const events=model.policies(seq,3,"lru").events;
    return trace("A lookup on either side of a scan",seq.length,i=>{
      const e=events[i-1];
      const queue=(title,list=[])=>lane(title,matrix(3,series(3,k=>cell(list[k]??"-",!list[k]?"vacant":list[k]===e?.page?"now":"used"))));
      const costs=["lru","twoq"].map(id=>model.policies(seq.slice(0,i),3,id));
      return frame(lane("Request",strip(seq,i-1))+
        split(heading("LRU")+queue("Recent first",e?.lru)+meter("Reads",costs[0].misses,seq.length)+meter("Writes",costs[0].writes,seq.length,"cost"),
          heading("2Q")+queue("Cold, oldest first",e?.twoq_fifo)+queue("Hot, recent first",e?.twoq_lru)+meter("Reads",costs[1].misses,seq.length)+meter("Writes",costs[1].writes,seq.length,"cost")),
        !e?"The hot and cold queues share three frames. Each miss costs a read and each eviction costs a write.":
          ["lru","twoq"].map((id,j)=>(j?"2Q":"LRU")+": "+(e[id+"_hit"]?"hit on "+e.page:e[id+"_evicted"]!==null?"replace "+e[id+"_evicted"]+" with "+e.page:"load "+e.page)+".").join(" ")+
          (first&&i===2?" The repeated reference moves D to the hot queue.":""),
        {"LRU transfers":costs[0].misses+costs[0].writes,"2Q transfers":costs[1].misses+costs[1].writes});
    });
  }
  if(chapter===7) {
    return trace("The sum and its list of addresses",2,i=>frame(
      heading("Pages 0 to 9, one per row. Slots are numbered across.")+
      `<div class="rv-heap">${matrix(10,series(100,j=>cell(j===36&&i===2?"-":j%10,j===36&&i?"hot":i===2?"used":"")))}</div>`,
      ["There are ten sales on each of ten pages.","Page 3, slot 6 holds a sale for 9. The other sales keep their addresses.",
       "Subtract 9 once. Remove the address as well, or the list and the sum will disagree."][i],
      {Addresses:rows[+(i===2)][2],Sum:rows[+(i===2)][1]}));
  }
  if(chapter===8) {
    const keys=first?[5,25,15]:[5,25,15,35];
    const runs=first?[keys,keys.slice().reverse()].map(order=>
      host.T.hash("mismatch",10,[...order.map(k=>["I",k,10*k+50]),["G",15]])):[worked().run];
    const count=keys.length+Math.max(...runs.map(r=>r.events.at(-1).path.length));
    return trace(first?"Linear lookup after quadratic insertion":"Quadratic insertion and lookup",count,i=>{
      const panels=runs.map(({table,events})=>{
        const order=events.slice(0,-1).map(e=>e.key);
        const q=events.at(-1),seen=q.path.slice(0,Math.max(0,i-keys.length)),done=seen.length===q.path.length;
        const slots=table.map((entry,j)=>{
          const live=entry&&order.indexOf(entry.key)<i;
          return cell(live?entry.key:"-",seen.at(-1)===j?done&&q.slot<0?"hot":"now":
            seen.includes(j)?"used":i&&i<=keys.length&&events[i-1].slot===j?"now":live?"cold":"vacant",j);
        });
        return heading("Insert "+order.join(", "))+matrix(5,slots)+lane("Find "+q.key,seen.length?flow(seen,seen.length-1):cell("Pending","vacant"))+
          heading(done?q.value===undefined?"Absent":"Value "+q.value:"Lookup pending");
      });
      const probes=Math.max(0,i-keys.length);
      const note=!i?"The table starts empty. Slots are numbered 0 through 9.":
        i<=keys.length?"Insertion "+i+" tries successive squared offsets from the home slot.":
        first?(i<count?"Linear lookup examines consecutive slots.":"Slot 7 is empty although slot 9 contains 15. In reverse order the lookup stops at the home slot."):
        i<count?"Probe "+probes+" finds an occupied slot. The key is not 45.":"Slot 1 is empty. This last examination counts as a probe.";
      return frame(first?split(...panels):panels[0],note,first?{}:{"Lookup probes":probes});
    });
  }
  throw Error("Missing problem diagram for chapter "+chapter);
}
if(typeof module!=="undefined")module.exports=problemScenes;
