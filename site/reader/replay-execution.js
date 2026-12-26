"use strict";

function problemScenes({chapter,stage,first,values,host,model,rows,worked,lab,
  trace,frame,cell,lane,strip,flow,split,heading,meter,matrix,series,sum}) {
  if(chapter===10) {
    const {shops,plans}=worked().directory;
    const ids=plans[first?0:1].ids;
    const x=i=>24+40*i,y=i=>222-40*i;
    const line=(a,b,c,d)=>`<line x1="${a}" y1="${b}" x2="${c}" y2="${d}" stroke="#c7d8d6"/>`;
    const grid=series(7,i=>line(x(i),y(5),x(i),y(0))+`<text x="${x(i)}" y="242">${i}</text>`).join("")+
      series(6,i=>line(x(0),y(i),x(6),y(i))+`<text x="9" y="${y(i)+4}">${i}</text>`).join("");
    return trace(first?"Name index first":"R-tree first",ids.length,i=>{
      const seen=ids.slice(0,i),pages=new Set(seen.map(j=>shops[j].page));
      const current=shops[ids[i-1]];
      const map=shops.map(({id,px,py},j)=>`<g transform="translate(${x(px)},${y(py)})">
        <circle r="12" fill="${ids[i-1]===j?"#a04412":seen.includes(j)?"var(--accent)":"#315875"}"/>
        <text y="5" fill="white" font-weight="600">${id}</text></g>`).join("");
      const plot=`<svg viewBox="0 0 286 248" role="img" aria-label="The shaded square includes both endpoints on each axis. Coordinates are listed in the directory." text-anchor="middle" fill="var(--ink)" font-size="14">
        <rect x="24" y="102" width="120" height="120" fill="var(--accent-soft)"/>${grid}
        <rect x="24" y="102" width="120" height="120" fill="none" stroke="var(--accent)" stroke-width="2"/>${map}</svg>`;
      const directory=shops.map(({id,name,px,py,page,slot},j)=>
        `<div class="rv-shop ${ids[i-1]===j?"hot":seen.includes(j)?"used":""}"><b>${id}</b><span>${name}</span><span>(${px}, ${py})</span><span>${page}</span><span>${slot}</span></div>`).join("");
      const body=`<div class="rv-shops">${plot}<div><div class="rv-shop"><span></span><span>Shop</span><span>Point</span><span>Page</span><span>Slot</span></div>${directory}</div></div>`;
      if(!i)return frame(body,"Each letter denotes a shop. A and C have the same name but different addresses.");
      const hit=seen.slice(0,-1).some(j=>shops[j].page===current.page);
      const keep=plans[first?1:0].ids.includes(ids[i-1]);
      return frame(body+lane("In memory",strip([1,2,3].map(p=>["Page "+p,p===current.page?"now":pages.has(p)?"used":"vacant",pages.has(p)?"Resident":"Not read"]))),
        `${current.id}: ${current.name}. ${hit?"Page "+current.page+" is already in memory.":"Read page "+current.page+"."} `+
        (keep?"Both conditions hold.":first?"The point lies outside the square.":"The name does not start with Ma."),
        {"Candidates tested":i,"Data reads":pages.size,"Matches":seen.filter(j=>plans[0].ids.includes(j)&&plans[1].ids.includes(j)).length});
    });
  }
  if(chapter===11) {
    const amount={A:3,B:first?5:18,C:7,D:11},source=lab("cursor",{empty:0},0).rows;
    return trace("Two pages, two scans",5,i=>{
      const result=lab("cursor",{empty:0},i);
      const streams=[5,4].map(j=>result.rows[j].slice(1).filter(k=>k!=="-"));
      const pages=source.slice(1,3).map(([page,...slots])=>heading(page)+
        matrix(4,slots.map((k,j)=>cell(k==="-"?"-":k+" : "+amount[k],k==="-"?"vacant":k===streams[1].at(-1)||i===1&&k==="A"?"now":"", "Slot "+j))));
      const panels=streams.map((a,j)=>lane(j?"v035 driver":"Occupied slots",
        matrix(4,series(4,k=>cell(a[k]??"-",!a[k]?"vacant":j&&a.indexOf(a[k])!==k?"hot":k===a.length-1?"now":"used")))));
      const total=a=>sum(a.map(k=>amount[k]||0));
      return frame(split(...pages)+panels.join(""),!i?"Each occupied slot gives a sale and its amount. The driver calls open() once and then calls next() until it fails.":result.note,
        {"Ordinary sum":total(streams[0]),"v035 sum":total(streams[1])});
    });
  }
  if(chapter===12) {
    const sales=[[7,130],[8,90],[8,first?110:120],[8,first?120:110]];
    const count=sales.findIndex(([key,v])=>key===8&&v>100)+1;
    return trace("The first qualifying sale",count,i=>{
      const [key,amount]=sales[i-1]||[],match=key===8;
      return frame(split(...[0,1].map(p=>heading("Page "+p)+strip(sales.slice(2*p,2*p+2).map(([k,v],j)=>
        [k+", "+v,2*p+j===i-1?"now":2*p+j<i?"used":"","Slot "+j]))))+
        lane("Selection",strip([[!i?"-":match?"Yes":"No",!i?"":match?"used":"hot","Product 8"],
          [!i?"-":!match?"Skipped":amount>100?"Yes":"No",!match?"":amount>100?"used":"hot","Over 100"],
          [i===count?amount:"-",i===count?"now":"","Result"]])),
        !i?"The pairs give product and amount in file order. Both slots of page 0 precede those of page 1.":
        !match?"Product 7 fails the first test. Its amount need not be examined.":
        i<count?"The product is right, but the amount is only "+amount+".":"Return "+amount+". The last slot is never requested.",
        {"Scan calls":i,"Results":Number(i===count)});
    });
  }
  if(chapter===13) {
    const file=[["A",6],["A",6],["B",13],["B",4]];
    return trace(first?"Test the sum":"Test each sale",4,i=>{
      const totals=filter=>["A","B"].map(k=>{
        const amounts=file.slice(0,i).filter(([id,v])=>id===k&&(!filter||v>10)).map(a=>a[1]);
        const value=sum(amounts);
        return [value>10?value:"-",value>10?"now":"vacant",k+" ("+amounts.length+")"];
      });
      return frame(lane("File",strip(file.map(([k,v],j)=>[v,i===j+1?"now":i>j?"used":"",k])))+
        lane(first?"Group, then select":"Select, then group",strip(totals(!first))),
        ["Each pair gives a product and an amount. Parentheses count the sales included so far.",
         first?"The first sale contributes 6 to A.":"The first sale of 6 is discarded.",
         first?"The two sales of A total 12.":"Neither sale of A passes the test.",
         "B has one sale of 13.",
         first?"B now totals 17. Both groups exceed 10.":"Discard the sale of 4. Only the sale of 13 remains."][i]);
    });
  }
  if(chapter===14) {
    const files=first?[[4,4,4],[3,3,3,3]]:rows.map(r=>r[1].split(", ").map(x=>x==="empty"?null:Number(x)));
    const max=first?4:8;
    return trace(first?"Comparing reports":"Two pages with holes",max,i=>{
      const consumed=files.map((a,j)=>a.slice(0,first?i:Math.max(0,i-4*j)));
      const groups=a=>[3,4,5].map(k=>sum(a.filter(v=>v===k)));
      const result=a=>strip(groups(a).map((v,j)=>[v||"-",v?"used":"vacant","Key "+(j+3)]));
      const input=files.map((f,j)=>heading((first?"File ":"Page ")+j)+strip(f.map((v,k)=>
        [v??"Empty",!v?"vacant":k===i-1-(first?0:j*4)?"now":k<consumed[j].length?v>2&&v<6?"used":"hot":""])));
      return frame(split(...input)+(first?split(...consumed.map(result)):lane("Group sums",result(consumed.flat()))),
        !i?"A group is identified by its key. Each qualifying occurrence contributes the key itself.":
        first?"The total ignores the identity of the group. Compare the keys as well as the amounts.":
          "An empty slot supplies no value. Neither endpoint is included.",
        first?{"File 0 total":sum(consumed[0]),"File 1 total":sum(consumed[1])}:{"Qualifying rows":consumed.flat().filter(k=>k>2&&k<6).length});
    });
  }
  if(chapter===15&&first) {
    const layouts=rows.map(row=>row[0].split(", ").map(Number));
    return trace("A scan of the filter column followed by amount lookups",16,i=>{
      const used=layouts.map(a=>new Set(a.slice(0,Math.max(0,i-8))));
      const band=(label,seen,current)=>lane(label,matrix(8,series(8,k=>
        cell(k,k===current?"now":seen.has(k)?"used":"vacant"))));
      return frame(band("Filter pages",new Set(series(Math.min(i,8),k=>k)),i-1)+
        layouts.map((a,j)=>band(j?"Scattered":"Together",used[j],a[i-9])).join(""),
        !i?"Compare two placements of the qualifying rows. Each amount page, once read, remains in memory.":
        i<=8?"Read filter page "+(i-1)+". Save the row numbers, not their amounts.":
        "For match "+(i-8)+", the two placements require amount pages 0 and "+(i-9)+".",
        {"Reads together":Math.min(i,8)+used[0].size,"Reads scattered":Math.min(i,8)+used[1].size});
    });
  }
  if(chapter===15) {
    return trace("Pairing entries by position",1,i=>{
      const filter=rows[i][0].split(", "),amounts=rows[i][1].split(", ");
      return frame(lane("Filter",strip(filter.map((v,j)=>[v,v==="1"?"now":"","Row "+(i?1-j:j)])))+
        lane("Amounts",strip(amounts.map((v,j)=>[v,i&&filter[j]==="1"?"hot":"","Row "+j]))),
        i?"The 1 from row 0 is now opposite the 3 from row 1. The program adds 3.":"The columns initially agree on the order of the rows.",
        {"Reported sum":i?rows[i][2]:"-"});
    });
  }
  throw Error("Missing problem diagram for chapter "+chapter);
}
if(typeof module!=="undefined")module.exports=problemScenes;
