"use strict";

function problemScenes({chapter,stage,first,values,host,model,rows,worked,lab,
  trace,frame,cell,lane,strip,flow,split,heading,meter,matrix,series,sum}) {
  if(chapter===26){
    const amounts=first?[6,9]:[rows[0][1]];
    const pairs=amounts.flatMap((v,j)=>["A","B"].map((dep,k)=>({v,j,k,dep})));
    return trace(first?"Join on product 7":"Group by product before the join",pairs.length,i=>{
      const y=j=>amounts.length===1?69:34+j*70;
      const diagram=`<svg viewBox="0 0 320 140" role="img" aria-label="Sales of product 7 and the two departments claiming it">
        ${pairs.slice(0,i).map(({j,k},s)=>`<path d="M80 ${y(j)}L240 ${34+k*70}" stroke="${s===i-1?"#b45119":"var(--accent)"}" stroke-width="${s===i-1?4:2}"/>`).join("")}
        ${[...amounts,"A","B"].map((v,j)=>{
          const left=j<amounts.length,x=left?40:280,py=left?y(j):34+(j-amounts.length)*70;
          return `<rect x="${x-39}" y="${py-20}" width="78" height="40" rx="4" fill="var(--accent-soft)" stroke="var(--accent)"/>
            <text x="${x}" y="${py+5}" fill="var(--ink)" text-anchor="middle" font-size="15">${left?"$":"Dept. "}${v}</text>`;
        }).join("")}</svg>`;
      const joined=pairs.slice(0,i),amount=k=>sum(joined.filter(p=>p.k===k).map(p=>p.v));
      return frame(diagram+lane("Joined rows",i?strip(joined.map(({dep,v},k)=>[dep+": "+v,k===i-1?"now":"used"])):cell("None yet","vacant")),
        !i?"Join the sales on the left to the department records on the right by product number.":`Department ${pairs[i-1].dep} receives ${pairs[i-1].v}. The original file contains 15 in all.`,
        {"A":amount(0),"B":amount(1),"Joined total":amount(0)+amount(1)});
    });
  }
  if(chapter===27) {
    const lower=first?100:1;
    const both=first?rows[0][0]:rows[1][1];
    return trace(first?"Where the film sets intersect":"Building on the film records",2,i=>{
      const bars=[["Silent",1,100],["Black and white",lower,100],["Intersection",lower,i?both:0]];
      return frame(bars.map(([title,start,n])=>lane(title,
        `<div class="rv-meter"><i><i style="margin-left:${(start-1)/2}%;width:${n/2}%"></i></i><b>${n?start+"-"+(start+n-1):"?"}</b></div>`)).join("")+
        (first?"":heading("Hash table entries (0 to 100)")+meter("Capacity",25,100,"cost")+meter("Estimate",i?rows[0][1]:0,100)+meter("Actual",i===2?both:0,100)),
        !i?"The top three bars show film numbers 1 through 200. The other 800 films belong to neither set.":
          first?(i===1?"Film 100 is the last silent film and the first black and white film.":"The one qualifying film has four credits."):
          i===1?"Independence would put one tenth of the silent films in the other set. Ten film records fit.":
          "All 100 silent films are black and white. The build requires 100 entries, not the 400 rows produced by the join.",
        first?{"Films in both":i?both:"-","Credits":i===2?rows[0][2]:"-"}:
          {"Estimate fits":i?rows[0][3]:"-","Actual set fits":i===2?rows[1][3]:"-"});
    });
  }
  if(chapter===28) {
    const {k}=values;
    const counts=worked(1).rows[0];
    const [ab,bc,cd,abc,bcd,final]=counts;
    const plan=lab("chain",Object.fromEntries(worked(1).header.map((name,j)=>[name,counts[j]])),3);
    const inputs=lane("A: films",cell("Film 1","cold"))+
      lane("B: credits",strip([[k+(k===1?" role":" roles"),"cold","Film 1, performer P"],["1 role","cold","Film 2, performer Q"]]))+
      lane("C: performers",strip([["US","cold","Performer P"],["UK","cold","Performer Q"]]))+
      lane("D: countries",cell("US","cold"));
    if(first)return trace("Counting the intermediate rows",3,i=>frame(inputs+
      lane("Pairs",strip([ab,bc,cd].map((n,j)=>[i?n:"?",i===1?"now":"",["AB","BC","CD"][j]])))+
      lane("Triples",strip([abc,bcd].map((n,j)=>[i>=2?n:"?",i===2?"now":"",["ABC","BCD"][j]])))+
      lane("Result",cell(i===3?final:"?",i===3?"now":"","ABCD")),
      ["Each credit names one performer. A role distinguishes credits of the same performer.",
       "Only the US performer survives CD. All credits have a match in C.",
       "Either end condition removes the single UK credit.","All the roles of the US performer remain. The join does not remove repeated film numbers."][i]));
    const bush=rows[0],left=rows[1];
    function tree(b,i){
      const nodes=b?[[45,142,"A"],[105,142,"B"],[195,142,"C"],[255,142,"D"],[75,83,"AB",ab],[225,83,"CD",cd],[150,24,"All",final]]:
        [[25,190,"A"],[88,190,"B"],[166,135,"C"],[247,80,"D"],[56,135,"AB",ab],[110,80,"ABC",abc],[182,24,"All",final]];
      const edges=b?[[0,4],[1,4],[2,5],[3,5],[4,6],[5,6]]:[[0,4],[1,4],[4,5],[2,5],[5,6],[3,6]];
      return `<svg viewBox="0 0 300 216" role="img" aria-label="${b?bush[0]:left[0]}">
        ${edges.map(([a,z])=>`<path d="M${nodes[a][0]} ${nodes[a][1]}L${nodes[z][0]} ${nodes[z][1]}" stroke="${z<=3+i?"var(--accent)":"#b8cbc9"}" stroke-width="2"/>`).join("")}
        ${nodes.map(([x,y,name,n],j)=>{
          const w=n?82:42,selected=j>=4&&j<=i+3;
          return `<rect x="${x-w/2}" y="${y-17}" width="${w}" height="34" fill="${selected?"var(--accent)":"var(--rail)"}" stroke="var(--accent)" rx="4"/>
            <text x="${x}" y="${y+5}" text-anchor="middle" font-size="14" fill="${selected?"white":"var(--ink)"}">${name}${n?": "+(selected?n:"?"):""}</text>`;
        }).join("")}</svg>`;
    }
    return trace("Two join trees",3,i=>frame(inputs+split(heading(bush[0])+tree(true,i),heading(left[0])+tree(false,i)),
      ["Leaves are base tables. Charge only the rows produced by a join.",
       "Both plans first produce the same credits for film 1.","The bushy plan forms CD. The other plan forms ABC.",
       `The two costs differ by ${left[4]-bush[4]}. Counting all the splits gives a least cost of ${plan.rows.at(-1)[2].slice(1,-1)}. A third plan, ((CD)B)A, ties the bushy plan.`][i],
      {"Bushy cost":sum(bush.slice(1,i+1)),"Left-deep cost":sum(left.slice(1,i+1))}));
  }
  if(chapter===29){
    if(stage===3)return trace("The same 500 matches on forty pages",2,i=>frame(
      rows.map(([name],j)=>heading(name)+matrix(10,series(40,k=>{
        const n=j?12+Number(k<20):k<10?50:0;
        return cell(n,i>j&&n?"now":n?"cold":"vacant");
      }))).join(""),
      ["Each square is a page. Its number is the count of matching rows on that page.",
       "The first placement fills ten pages with matches. No other data page need be read.",
       "In the second file every page supplies a match. The index cost formula makes no distinction between these files."][i],
      {"Packed reads":i?rows[0][2]:"-","Scattered reads":i===2?rows[1][2]:"-"}));
    const [n,scan,index,winner]=rows.at(-1);
    return trace(first?"Independent predicates":"Identical sets of matches",3,i=>frame(
      lane("Rows",strip([[2000,"cold","File"],[500,"","First"],[500,"","Second"],[i?n:"?",i?"now":"","Both"]]))+
      meter("Table scan",i>=2?scan:0,400)+meter("Index",i===3?index:0,400,"cost"),
      ["The file occupies 40 pages. Each condition selects a quarter of the file.",
       first?"Of the 500 satisfying the first condition, a quarter are expected to satisfy the second.":"The second condition excludes none of the first 500.",
       "The scan costs 5 times 40 plus 0.02 times 2,000.",`The index costs 25 plus 0.75 times ${n}. v097 chooses the ${winner.toLowerCase()}.`][i],
      {"Matches":i?n:"-","Choice":i===3?winner:"-"}));
  }
  if(chapter===30) {
    const sort=rows[1][1]-rows[0][1];
    return trace("Two requests for one input",2,i=>frame(
      lane("Alternatives",strip([[30,"cold","Scan"],[sort,"","Sort"],[44,"cold","Index"]]))+
      split(...rows.map(([order,cost,index,winner],j)=>heading(order==="Any"?"No order required":"Film order required")+
        meter(j?"Scan + sort":"Scan",i>j?cost:0,50)+meter("Index",i>j?index:0,50,"cost")+
        heading(i>j?winner:"Pending"))),
      ["Each client makes a separate request. The index supplies film order.", "A count requires no sort. The scan alone costs 30.",
       `For ordered output compare 30 + ${sort} with 44. Losing the index costs ${rows[1][4]} extra units.`][i]));
  }
  if(chapter===31) {
    if(first)return trace("One sale of product 101",rows.length,i=>frame(
      lane("Catalog matches",strip(rows.map(([count],j)=>[count,j===i-1?"now":""])))+
      rows.map(([count,f,j],k)=>lane(count===1?"1 match":count+" matches",
        strip([[f,"cold","Function"],[k<i?j:"?",k<i?j===f?"used":"hot":"","Join"]]))).join(""),
      ["The sale is for 12. Compare three possible catalogs for the same sale.",
       "With no match, the join omits the sale.","One match supplies one copy of the sale.",
       "With two matches, the join contributes twice as much. Only one match gives the same contribution."][i]));
    if(stage===2){
      const probe=lab("bloom",{probe:0},4);
      const positions=host.examples.bloom.positions[422];
      const bits=probe.rows.slice(0,2).flatMap(r=>r.slice(1).map(x=>Number(String(x).replace(/[\[\]]/g,""))));
      return trace("Testing product 422",positions.length,i=>frame(
        matrix(8,bits.map((v,j)=>cell(v,positions.slice(0,i).includes(j)?"now":v?"used":"",j)))+
        lane("Bit positions",strip(positions,i-1)),
        !i?"Each cell gives a bit position above its value. A zero at any tested position rules the product out.":
          i<positions.length?"Bit "+positions[i-1]+" is set. The next bit must still be tested.":probe.note,
        {"Filter":i===positions.length?rows[0][2]:"-"}));
    }
    return trace("Six sales in file order",rows.length,i=>{
      const plain=i?rows[i-1][3]:0,filtered=i?rows[i-1][4]:0;
      return frame(lane("Product",matrix(6,rows.map(([key],j)=>cell(key,j===i-1?"now":""))))+
        lane("Filter reply",matrix(6,rows.map(([,answer],j)=>cell(answer,j===i-1?"now":""))))+
        lane("Exact lookup",matrix(6,rows.map(([,,lookup],j)=>cell(j<i?lookup:"?",j>=i?"":lookup==="Yes"?"used":"hot"))))+
        meter("Without filter",plain,rows.length*5)+meter("With filter",filtered,rows.length*5,"cost"),
        !i?"Each column represents one sale. A repeated product number is a new sale.":
          rows[i-1][2]==="No"?"The filter rules out 250. This probe costs 1 instead of a lookup costing 4.":
          "A possible match costs 1 to test and 4 to look up, even when the lookup finds no match.",
        {"Net saving":plain-filtered});
    });
  }
  throw Error("Missing problem diagram for chapter "+chapter);
}
if(typeof module!=="undefined")module.exports=problemScenes;
