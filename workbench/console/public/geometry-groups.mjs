import {makeNode,graphPlan,types} from './geometry-graph.mjs';

const terminal=n=>n.type==='source'||n.type==='output';
export function groupParameters(group,all=false){
  const entries=[];
  for(const child of group.graph.nodes){
    if(terminal(child))continue;
    const nested=child.type==='group'?groupParameters(child):Object.entries(types[child.type].params)
      .map(([key,spec])=>({node:child,key,spec,path:key}));
    for(const item of nested){
      const path=child.id+'/'+item.path;
      if(all||group.published.includes(path))entries.push({...item,path});
    }
  }
  return entries;
}
// One geometry enters, one leaves. Preserve fan-out and include private field
// subgraphs. Reject shared external fields instead of silently copying them.
export function packGroup(graph,selected,id){
  const {nodes}=graphPlan(graph);
  const ids=new Set([...selected].filter(k=>nodes.has(k)&&!terminal(nodes.get(k))));
  function includeFields(k){
    for(const l of graph.links)if(l.to===k&&!ids.has(l.from)&&types[nodes.get(l.from).type].output!=='geometry'){
      ids.add(l.from);includeFields(l.from);
    }
  }
  for(const k of ids)includeFields(k);
  const incoming=graph.links.filter(l=>!ids.has(l.from)&&ids.has(l.to));
  const outgoing=graph.links.filter(l=>ids.has(l.from)&&!ids.has(l.to));
  const start=incoming[0]?.from,end=outgoing[0]?.from;
  if(!start||!end||types[nodes.get(end).type].output!=='geometry'||incoming.some(l=>l.from!==start)||outgoing.some(l=>l.from!==end))
    throw Error('请选择只有一个几何入口和出口的连续节点，连同共用属性的分支一起选中');
  const inside=graph.nodes.filter(n=>ids.has(n.id));
  const x=Math.min(...inside.map(n=>n.position[0])),y=nodes.get(end).position[1];
  const right=Math.max(...inside.map(n=>n.position[0]));
  let src='input',dst='output';
  while(ids.has(src))src+='_';
  while(ids.has(dst))dst+='_';
  const group=makeNode('group',id,[x,y]);
  group.graph={version:2,nodes:[makeNode('source',src,[x-292,y]),...inside,makeNode('output',dst,[right+292,y])],
    links:[...graph.links.filter(l=>ids.has(l.to)).map(l=>({...l,from:l.from===start?src:l.from})),{from:end,to:dst,input:'geometry'}]};
  group.published=groupParameters(group,true).slice(0,3).map(p=>p.path);
  graph.nodes=graph.nodes.filter(n=>!ids.has(n.id)).concat(group);
  graph.links=graph.links.filter(l=>!ids.has(l.to)).map(l=>l.from===end?{...l,from:id}:l);
  graph.links.push({from:start,to:id,input:'geometry'});
  return group;
}
export function unpackGroup(graph,group,fresh){
  const body=group.graph,inner=body.nodes.filter(n=>!terminal(n));
  const source=body.nodes.find(n=>n.type==='source'),out=body.nodes.find(n=>n.type==='output');
  const input=graph.links.find(l=>l.to===group.id)?.from;
  const names=new Map([[source.id,input]]);
  for(const child of inner)names.set(child.id,fresh());
  const end=names.get(body.links.find(l=>l.to===out.id).from);
  const dx=group.position[0]-source.position[0]-292,dy=group.position[1]-source.position[1];
  graph.nodes=graph.nodes.filter(n=>n!==group);
  for(const n of inner)graph.nodes.push({...n,id:names.get(n.id),position:[n.position[0]+dx,n.position[1]+dy]});
  graph.links=graph.links.filter(l=>l.to!==group.id).map(l=>l.from===group.id?{...l,from:end}:l).filter(l=>l.from);
  for(const l of body.links)if(l.to!==out.id&&names.get(l.from))
    graph.links.push({...l,from:names.get(l.from),to:names.get(l.to)});
  return new Set(inner.map(n=>names.get(n.id)));
}
