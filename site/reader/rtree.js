"use strict";

// Point entries and child nodes both have a box. Keep entry order: z-rtree.cpp
// retains the first candidate on a complete tie, including during a split.
const SpatialIndex = (() => {
  const limit = 6, minimum = 3; // RTree rt(6) in the chapter's driver
  const demo = [[3,3],[2,5],[8,8],[7,1],[5,5],[6,3],[4,7],[1,4],[9,9],[10,10]];
  const combine = ([x,y,r,t],[a,b,c,d]) => [Math.min(x,a), Math.min(y,b), Math.max(r,c), Math.max(t,d)];
  const area = ([x,y,r,t]) => (r-x)*(t-y);
  const growth = (a,b) => area(combine(a,b))-area(a);
  const cover = entries => entries.map(e=>e.box).reduce(combine);
  const pointBox = ([x,y]) => [x,y,x,y];

  function choose(node, box) {
    const costs = node.entries.map(child=>({
      id:child.id, growth:growth(child.box,box), area:area(child.box), count:child.entries.length
    }));
    const best = costs.reduce((a,b) =>
      (a.growth-b.growth || a.area-b.area || a.count-b.count) <= 0 ? a : b);
    return {id:best.id,costs};
  }

  function split(node, sibling) {
    const entries = node.entries;
    // Match pickSeedsQuadratic even if every pair of internal boxes overlaps.
    let waste = -1, seeds=entries.slice(0,2);
    for (let i=0;i<entries.length;i++) {
      for (let j=i+1;j<entries.length;j++) {
        const a=entries[i].box, b=entries[j].box;
        const score=area(combine(a,b))-area(a)-area(b);
        if (score>waste) { waste=score; seeds=[entries[i],entries[j]]; }
      }
    }
    const pending=entries.filter(e=>!seeds.includes(e));
    const groups=seeds.map(e=>[e]), assignments=[];
    while (pending.length) {
      const forced=groups.findIndex(g=>g.length+pending.length===minimum);
      let at=0, side=forced, increases;
      if (forced<0) {
        const [a,b]=groups.map(cover);
        let preference=-1;
        for (const [i,e] of pending.entries()) {
          const left=growth(a,e.box), right=growth(b,e.box);
          const diff=left-right;
          if (Math.abs(diff)<=preference) continue;
          at=i;
          increases=[left,right];
          preference=Math.abs(diff);
          side=(diff || area(a)-area(b) || groups[0].length-groups[1].length)<=0 ? 0 : 1;
        }
      }
      const [entry]=pending.splice(at,1);
      groups[side].push(entry);
      assignments.push({entry:entry.id,side,forced:forced>=0,increases});
    }
    node.entries=groups[0];
    sibling.entries=groups[1];
    node.box=cover(node.entries);
    sibling.box=cover(sibling.entries);
    return {leaf:node.leaf, ids:[node.id,sibling.id], seeds:seeds.map(e=>e.id), waste, assignments};
  }

  function build(points) {
    let serial=0;
    const create=leaf=>({leaf,id:++serial,entries:[],box:null});
    let root=create(true), last;
    function insert(node,point) {
      if (node.leaf) node.entries.push(point);
      else {
        const decision=choose(node,point.box);
        last.path.push(decision);
        const sibling=insert(node.entries.find(c=>c.id===decision.id),point);
        if (sibling) node.entries.push(sibling);
      }
      node.box=cover(node.entries);
      if (node.entries.length<=limit) return;
      // C++ allocates g0 and g1, then moves g0 back into the original node.
      // The temporary g0 still consumed a number in the printed trace.
      serial++;
      const sibling=create(node.leaf);
      last.splits.push(split(node,sibling));
      return sibling;
    }
    points.forEach((xy,id)=>{
      last={id,path:[],splits:[]};
      const sibling=insert(root,{id,box:pointBox(xy)});
      if (sibling) {
        const children=[root,sibling];
        root=create(false);
        root.entries=children;
        root.box=cover(children);
      }
    });
    const leaves=[];
    function visit(node) {
      if (node.leaf) leaves.push(node);
      else node.entries.forEach(visit);
    }
    visit(root);
    return {root,leaves,last};
  }

  function windowQuery(root,[x,y,r,t]) {
    const hits=[],visited=[];
    function visit(node) {
      if (node.leaf) visited.push(node.id);
      for (const e of node.entries) {
        const [l,b,h,u]=e.box;
        if (l>r || h<x || b>t || u<y) continue;
        if (node.leaf) hits.push(e.id);
        else visit(e);
      }
    }
    visit(root);
    return {hits,visited};
  }

  function nearest(root,[x,y],k) {
    const distance=([l,b,r,t])=>Math.max(l-x,x-r,0)**2+Math.max(b-y,y-t,0)**2;
    const queue=[{node:root,d:0}],best=[],visited=[];
    let kth=Infinity;
    while (queue.length) {
      queue.sort((a,b)=>a.d-b.d);
      const {node,d}=queue.shift();
      if (d>kth) break;
      if (node.leaf) visited.push(node.id);
      for (const e of node.entries) {
        const d=distance(e.box);
        if (!node.leaf) {
          if (d<=kth) queue.push({node:e,d});
        } else if (d<kth) {
          best.push({id:e.id,d});
          best.sort((a,b)=>a.d-b.d || a.id-b.id);
          if (best.length>k) best.pop();
          if (best.length===k) kth=best[k-1].d;
        }
      }
    }
    return {hits:best.map(e=>e.id),visited};
  }
  return {demo,limit,build,windowQuery,nearest};
})();
if (typeof module!=="undefined") module.exports=SpatialIndex;
