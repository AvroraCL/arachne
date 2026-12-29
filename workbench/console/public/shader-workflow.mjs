// Presentation is saved on the participating nodes, leaving the render DAG flat.
// Copies carry their interface, and Rust assigns each pasted group a new identity.
import {makeGraphNode,resolveGraphSockets} from './material-graph.mjs';

export function previewOutput(source,nodeId,index=0){
  const ports=Object.entries(resolveGraphSockets(source).get(nodeId)?.outputs??{});
  if(!ports.length)return null;
  const [port,type]=ports[index%ports.length];
  const graph=structuredClone(source),output=graph.nodes.find(n=>n.type==='output');
  graph.links=graph.links.filter(l=>l.to.node!==output.id);
  const add=type=>{
    const n=makeGraphNode(graph,type,0,0);graph.nodes.push(n);return n.id;
  };
  let from={node:nodeId,port};
  const connect=(node,port)=>graph.links.push({from,to:{node,port}});
  if(type!=='surface'){
    if(type==='point'){
      const split=add('separateXYZ');connect(split,'point');
      const rgb=add('combineColor');
      for(const [axis,channel] of [['x','red'],['y','green'],['z','blue']]){
        from={node:split,port:axis};connect(rgb,channel);
      }
      from={node:rgb,port:'color'};
    }else if(type==='vector'){
      const uv=add('inspectUV');connect(uv,'uv');from={node:uv,port:'color'};
    }else if(type==='scalar'){
      const rgb=add('combineColor');
      for(const key of ['red','green','blue'])connect(rgb,key);
      from={node:rgb,port:'color'};
    }else if(type!=='color')return null;
    const emit=add('emission');connect(emit,'color');from={node:emit,port:'surface'};
  }
  connect(output.id,'surface');
  return {graph,port,index:index%ports.length};
}

export function layoutGraph(source,heights={}){
  const graph=structuredClone(source),depth=new Map(),inputs=new Map(),rows=new Map();
  for(const {from,to} of graph.links){
    if(!inputs.has(to.node))inputs.set(to.node,[]);
    inputs.get(to.node).push(from.node);
  }
  const level=id=>{
    if(depth.has(id))return depth.get(id);
    const d=Math.max(-1,...(inputs.get(id)??[]).map(level))+1;
    depth.set(id,d);return d;
  };
  const columns=new Map();
  for(const n of graph.nodes){
    const d=level(n.id);
    if(!columns.has(d))columns.set(d,[]);
    columns.get(d).push(n);
  }
  for(const [d,list] of columns){
    const total=list.reduce((sum,n)=>sum+(heights[n.id]||180)+48,0);
    if(total>19900||d>72)throw Error('节点过多，请分组后再排列');
    rows.set(d,Math.min(60,9900-total));
    for(const n of list){
      n.x=Math.min(40,9900-270*(columns.size-1))+d*270;n.y=rows.get(d);
      rows.set(d,n.y+(heights[n.id]||180)+48);
    }
  }
  return graph;
}

export function editAppearance(graph,ids,action,value,active){
  const next=structuredClone(graph);
  const nodes=next.nodes.filter(n=>ids.has(n.id));
  const anchor=nodes.find(n=>n.id===active)??nodes[0];
  const group=anchor?.ui?.group;
  const members=group?next.nodes.filter(n=>n.ui?.group===group):[];
  const change=(list,patch)=>{for(const n of list)n.ui={...n.ui,...patch};};
  if(action==='mute'||action==='fold')change(nodes,{[action]:!anchor?.ui?.[action]});
  if(action==='label'||action==='tint')change(nodes,{[action]:value});
  if(action==='group'||action==='frame')change(nodes,{group:crypto.randomUUID(),title:value,frame:action==='frame',fold:false});
  if(action==='renameGroup')change(members,{title:value});
  if(action==='ungroup')for(const n of members){
    for(const k of ['title','group','frame','expose'])delete n.ui[k];
    n.ui.fold=false;
  }
  if(action==='toggleGroup')change(members,{fold:!anchor?.ui?.fold});
  if(action==='expose')for(const n of nodes){
    const set=new Set(n.ui?.expose??[]);
    if(set.has(value))set.delete(value);else set.add(value);
    change([n],{expose:[...set]});
  }
  return next;
}
