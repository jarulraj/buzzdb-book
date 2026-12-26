"use strict";

const foundationsLabs = ({lab,frame,read,active,bar,sequence})=>{

  function sales({amount,product},step) {
    const input=[[101,50],[102,20],[101,30],[103,100],[102,15],[product,amount]];
    const ids=[101,102,103],rows=input.slice(0,step);
    const groups=ids.map(k=>rows.filter(([id])=>id===k).map(r=>r[1]));
    const [key,sale]=rows.at(-1)||[];
    const values=groups[ids.indexOf(key)];
    const total=v=>v.reduce((sum,n)=>sum+n,0);
    return frame("Sales after "+step+(step===1?" insertion":" insertions"),[
      ["Product",...ids.map(id=>active(id,id===rows.at(-1)?.[0]))],
      ["Amounts",...groups.map(v=>v.join(", ")||"-")],
      ["Sales",...groups.map(v=>v.length)],
      ["Sum",...groups.map(v=>v.length?read(v.reduce((a,b)=>a+b)):"-")]
    ],!step?"An empty map yields no report lines.":values.length===1?
      `This is the first sale of product ${key}. Its entry contains one amount, ${sale}.`:
      `Product ${key} already has an entry. Appending ${sale} gives it ${values.length} amounts. The report prints one sum: ${values.join(" + ")} = ${total(values)}.`);
  }
  function tuples({size},step) {
    const accepted=step>=3 && size<=4096-122;
    const items=[["A",42],["B",80],["C",size]].slice(step===4?1:0,accepted?3:Math.min(2,step));
    const used=items.reduce((sum,[,n])=>sum+n,0);
    return frame("Page of tuple pointers",[
      ["Vector index",0,1,2],["Points to",...sequence(3,i=>items[i]?active(items[i][0]):"-")],
      ["Payload bytes",...sequence(3,i=>items[i]?.[1]??"-")],
      bar("Used",used,"bytes"),bar("Available",4096-used,"bytes")
    ],step===4?"B now has index 0. It is the pointer that moved, not the tuple.":
      step===3&&!accepted?`C needs ${size} bytes. Only 3,974 remain. Refusing C changes neither the vector nor the charge for the page.`:
      step===3?`122 + ${size} = ${used} bytes. ${used===4096?"Equality is allowed.":"C fits."}`:
      step===2?"A and B account for 122 bytes. A further 3,974 bytes would fill the page exactly.":
      step?"A occupies 42 bytes of the allowance. The vector entry is not charged.":"The allowance is 4,096 bytes of field data.");
  }
  function encode({id},step) {
    const tuples=[[id,"Alice"],[102,"Bob"]].slice(0,step);
    const lengths=tuples.map(([,name])=>name.length+1);
    const bytes=String(step).length+1+tuples.reduce((s,[key,name])=>s+`2 0 4 ${key} 2 ${name.length+1} ${name} \n`.length,0);
    const payload=lengths.reduce((s,n)=>s+4+n,0);
    return frame("Two fields per student",[
      ["Integer",...sequence(2,i=>tuples[i]?.[0]??"-")],["String",...sequence(2,i=>tuples[i]?.[1]??"-")],
      ["String bytes",...sequence(2,i=>lengths[i]??"-")],
      bar("Payload",payload,"bytes"),bar("v010 text",bytes,"bytes"),bar("Binary format",8+32*step+payload,"bytes")
    ],!step?"Even an empty page has a tuple count. In the text file it is a zero followed by a line feed.":
      `The text uses ${String(id).length} digit${id<10?"":"s"} for ${id}. A binary integer takes four bytes regardless of its value. The binary format adds 8 bytes per page and 32 per tuple, or ${8+32*step} bytes here.`);
  }
  return {
    ch1:{sales:lab("Sales and totals",["ch1-buzzdb-18-44","BuzzDB::insert"],
      {product:["Last product",101,101,103],amount:["Last amount",12,0,999]},sequence(6,i=>"Sale "+(i+1)),sales)},
    ch2:{
      tuples:lab("Page occupancy",["ch2-page-147-171","addTuple"],{size:["Bytes in C",50,1,4096]},["Add A","Add B","Try C","Remove A"],tuples),
      encode:lab("Text and binary sizes",["ch2-page-write-page-deserialize-190-219","Page::write"],
        {id:["First student ID",101,1,999999]},["Alice","Bob"],encode)
    }
  };
};
if (typeof module !== "undefined") module.exports=foundationsLabs;
else TraceLabs.register(foundationsLabs);
