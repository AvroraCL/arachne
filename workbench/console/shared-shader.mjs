import {bindImportedGraph,compileMaterialGraph,defaultPaintStackGraph,editNodeGraph} from './public/material-graph.mjs';

const contains=(graph,group)=>graph?.nodes.some(n=>n.ui?.group===group);
function sync(stack,source,group,assets){
  return editNodeGraph(stack.materialGraph??defaultPaintStackGraph(stack),{kind:'syncGroup',source,group},assets);
}

// Execute inside the normal paint transaction. The current slot can be a
// scoped view whose parent has not been written back yet.
export function editSharedShader(doc,root,command){
  const slots=new Map(Object.entries(root.paint.textureSets??{}));
  slots.set(root.source.material,root.paint);
  const p=doc.paint,active=doc.source.material;
  if(command.linkFrom!==undefined){
    const {linkFrom,group}=command;
    const source=slots.get(linkFrom)?.materialGraph;
    if(linkFrom===active||!group||!contains(source,group))throw Error('源材质节点组不可用');
    const shared=group.startsWith('shared_')?group:'shared_'+crypto.randomUUID();
    if(contains(p.materialGraph,shared))throw Error('此材质已使用该节点组');
    // Do not mutate the previous revision or shared draft objects.
    const graph=structuredClone(source);
    for(const n of graph.nodes)if(n.ui?.group===group)n.ui.group=shared;
    p.materialGraph=sync(p,graph,shared,p.assets);
    slots.get(linkFrom).materialGraph=graph;
    return;
  }
  if(command.graph===undefined)throw Error('请提供完整节点材质或 null');
  const graph=bindImportedGraph(command.graph,p);
  compileMaterialGraph(graph,p.assets);
  if(graph==null){delete p.materialGraph;return;}
  const groups=new Set(graph.nodes.map(n=>n.ui?.group).filter(g=>g?.startsWith('shared_')));
  // One node can only belong to one group. Reparenting part of a linked
  // group would look like deletions (including external wires) in every peer.
  if(groups.size&&p.materialGraph){
    const previous=new Map(p.materialGraph.nodes.map(n=>[n.id,n.ui?.group]));
    for(const node of graph.nodes){
      const group=previous.get(node.id);
      if(groups.has(group)&&node.ui?.group!==group)throw Error('请先转为独立节点组，再拆分共享组');
    }
  }
  for(const group of groups){
    if(!contains(p.materialGraph,group))continue;
    for(const [name,stack] of slots)if(name!==active&&contains(stack.materialGraph,group)){
      stack.materialGraph=sync(stack,graph,group,p.assets);
    }
  }
  p.materialGraph=structuredClone(graph);
}
