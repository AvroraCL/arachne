import {editNodeGraph} from './material-graph.mjs';
import {processMaterialGraph} from './uv-selection-geometry.mjs';

export const materialClipboardPrefix='arachne-material-nodes/v1\n';
const newId=()=>crypto.randomUUID();

export function connectMaterialPorts(graph,from,to,assets={}){
  return editMaterialLinks(graph,[],[{from,to}],assets);
}

export const materialLinkKey=link=>JSON.stringify([link.from.node,link.from.port,link.to.node,link.to.port]);
export function editMaterialLinks(graph,remove=[],add=[],assets={}){
  return editNodeGraph(graph,{kind:'links',remove,add},assets);
}

export function startMaterialLinkDrag(graph,endpoint,output,replaceSources){
  return processMaterialGraph({domain:graph.material,action:'edit',graph,operation:{kind:'startDrag',endpoint,output,replaceSources}});
}

export function materialLinkTargets(graph,drag,candidates,swap,assets={}){
  return editNodeGraph(graph,{kind:'linkTargets',drag,candidates,swap},assets);
}

export function dropMaterialLink(graph,drag,end,swap,assets={}){
  return editNodeGraph(graph,{kind:'dropLink',drag,end,swap},assets);
}

export function copyMaterialNodes(graph,selection){
  return processMaterialGraph({domain:graph.material,action:'edit',graph,operation:{kind:'copy',selection:[...selection]}});
}

export function parseMaterialClipboard(text){
  return processMaterialGraph({domain:'f_16xl',action:'edit',operation:{kind:'clipboard',text}});
}

export function pasteMaterialNodes(graph,fragment,assets={},position=null,id=newId){
  const ids=fragment.nodes.map(()=>id());
  return editNodeGraph(graph,{kind:'paste',fragment,ids,position,includeDependencies:false},assets);
}

export function duplicateMaterialNodes(graph,selection,assets={},id=newId){
  const fragment=copyMaterialNodes(graph,selection);
  if(!fragment.nodes.length)throw Error('请选择可复制的节点');
  const ids=fragment.nodes.map(()=>id());
  return editNodeGraph(graph,{kind:'paste',fragment,ids,includeDependencies:true},assets);
}

export function removeMaterialNodes(graph,selection,assets={},reconnect=false){
  return editNodeGraph(graph,{kind:reconnect?'deleteReconnect':'remove',selection:[...selection]},assets);
}

export function vacantMaterialPosition(nodes,point,sizes={}){
  return processMaterialGraph({domain:'f_16xl',action:'edit',operation:{kind:'position',nodes,point,sizes}});
}

export function insertMaterialNode(graph,nodeId,link,assets={}){
  return editNodeGraph(graph,{kind:'insert',nodeId,link},assets);
}

export function firstMaterialInsertion(graph,nodeId,candidates,assets={}){
  if(!candidates.length)return null;
  const index=editNodeGraph(graph,{kind:'firstInsert',nodeId,candidates},assets);
  return index===null?null:graph.links[index];
}

export function cutMaterialWires(graph,keys,assets={}){
  return editNodeGraph(graph,{kind:'cutWires',keys:[...keys]},assets);
}
export function muteMaterialWires(graph,keys,assets={}){
  return editNodeGraph(graph,{kind:'muteWires',keys:[...keys]},assets);
}

export function editMaterialRamp(params,edit){
  return processMaterialGraph({domain:'f_16xl',action:'edit',operation:{kind:'ramp',params,edit}});
}

export function rerouteMaterialLinks(graph,crossings,assets={},id=newId){
  return editNodeGraph(graph,{kind:'reroute',crossings:crossings.map(({key,point})=>({key,point,id:id()}))},assets);
}
