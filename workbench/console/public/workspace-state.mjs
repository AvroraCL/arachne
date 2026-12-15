// Area = layout leaf; editor state is local, project content never enters this tree.
import {normalizeDesktopPreferences,normalizePortableWorkspace,processWorkspaceGeometry} from './uv-selection-geometry.mjs';

const clone=value=>structuredClone(value);
const {workspaces,editors}=normalizeDesktopPreferences('catalog',null);
// Extra editors introduced in the web layer remain usable when the bundled
// WASM kernel was built before this editor was added to desktop_preferences.rs.
// Once the kernel catalogue includes them, no aliasing happens.
const EXTRA_EDITORS={agent:'智能体'};
const kernelEditors=new Set(Object.keys(editors));
for(const [id,label] of Object.entries(EXTRA_EDITORS))if(!Object.hasOwn(editors,id))editors[id]=label;
const KERNEL_ALIAS=kernelEditors.has('agent')?null:{agent:'console'};
export const workspaceNames=Object.freeze(workspaces);
export const editorNames=editors;
function agentIds(tree,ids=new Set()){
  if(!tree||typeof tree!=='object')return ids;
  if(tree.kind==='area'){if(tree.editor==='agent')ids.add(tree.id);}
  else if(tree.kind==='split'){agentIds(tree.first,ids);agentIds(tree.second,ids);}
  return ids;
}
function mapAgentEditors(tree,to){
  if(!tree||typeof tree!=='object')return tree;
  if(tree.kind==='area')return tree.editor==='agent'?{...tree,editor:to}:tree;
  if(tree.kind==='split')return {...tree,first:mapAgentEditors(tree.first,to),second:mapAgentEditors(tree.second,to)};
  return tree;
}
function restoreAgentEditors(tree,ids){
  if(!tree||typeof tree!=='object')return tree;
  if(tree.kind==='area')return ids.has(tree.id)&&tree.editor!==undefined?{...tree,editor:'agent'}:tree;
  if(tree.kind==='split')return {...tree,first:restoreAgentEditors(tree.first,ids),second:restoreAgentEditors(tree.second,ids)};
  return tree;
}
export function area(editor='viewport',id=crypto.randomUUID(),state={}){return {kind:'area',id,editor,states:{[editor]:clone(state)}};}
export function split(axis,first,second,ratio=.5,id=crypto.randomUUID()){return {kind:'split',id,axis,ratio,first,second};}
export function leaves(node){return node.kind==='area'?[node]:[...leaves(node.first),...leaves(node.second)];}
export function findNode(node,id){return node.id===id?node:node.kind==='split'?(findNode(node.first,id)||findNode(node.second,id)):null;}
export function replaceNode(node,id,replacement){if(node.id===id)return replacement;if(node.kind==='area')return node;return {...node,first:replaceNode(node.first,id,replacement),second:replaceNode(node.second,id,replacement)};}
export function validateLayout(tree){
  normalizeDesktopPreferences('tree',KERNEL_ALIAS?mapAgentEditors(tree,KERNEL_ALIAS.agent):tree);
  return tree;
}
export function workspaceLayoutFile(layouts){
  if(!KERNEL_ALIAS)return normalizePortableWorkspace('workspace-file',layouts);
  const ids=new Map(Object.entries(layouts).map(([name,layout])=>[name,agentIds(layout)]));
  const mapped=Object.fromEntries(Object.entries(layouts).map(([name,layout])=>[name,mapAgentEditors(layout,KERNEL_ALIAS.agent)]));
  const result=normalizePortableWorkspace('workspace-file',mapped);
  result.layouts=Object.fromEntries(Object.entries(result.layouts).map(([name,layout])=>[name,restoreAgentEditors(layout,ids.get(name)||new Set())]));
  return result;
}
export function parseWorkspaceLayoutFile(file){
  if(!KERNEL_ALIAS)return normalizePortableWorkspace('workspace-import',file);
  const source=file?.layouts&&typeof file.layouts==='object'?file.layouts:{};
  const ids=new Map(Object.entries(source).map(([name,layout])=>[name,agentIds(layout)]));
  const mapped={...file,layouts:Object.fromEntries(Object.entries(source).map(([name,layout])=>[name,mapAgentEditors(layout,KERNEL_ALIAS.agent)]))};
  const result=normalizePortableWorkspace('workspace-import',mapped);
  return Object.fromEntries(Object.entries(result).map(([name,layout])=>[name,restoreAgentEditors(layout,ids.get(name)||new Set())]));
}
export function adoptWorkspaceLayouts(layouts,current){
  if(!KERNEL_ALIAS)return normalizeDesktopPreferences('workspace-adopt',{layouts,current});
  const ids=new Map(Object.entries(layouts).map(([name,layout])=>[name,agentIds(layout)]));
  const mappedLayouts=Object.fromEntries(Object.entries(layouts).map(([name,layout])=>[name,mapAgentEditors(layout,KERNEL_ALIAS.agent)]));
  const mappedCurrent=Object.fromEntries(Object.entries(current||{}).map(([name,layout])=>[name,mapAgentEditors(layout,KERNEL_ALIAS.agent)]));
  const result=normalizeDesktopPreferences('workspace-adopt',{layouts:mappedLayouts,current:mappedCurrent});
  return Object.fromEntries(Object.entries(result).map(([name,layout])=>[name,restoreAgentEditors(layout,ids.get(name)||new Set())]));
}
// Send only geometry and IDs so live editor state keeps its object identity.
function workspaceGeometry(tree,action){
  const nodes=new Map();
  function topology(node){
    const {kind,id,axis,ratio}=node;
    nodes.set(id,node);
    if(kind==='area')return {kind,id};
    return {kind,id,axis,ratio,first:topology(node.first),second:topology(node.second)};
  }
  const result=processWorkspaceGeometry({tree:topology(tree),...action});
  return {result,nodes};
}
function restoreTopology(node,nodes){
  const current=nodes.get(node.id);
  if(node.kind==='area')return current;
  const first=restoreTopology(node.first,nodes),second=restoreTopology(node.second,nodes);
  return current?{...current,first,second}:split(node.axis,first,second,node.ratio);
}

export function splitArea(tree,id,axis,ratio=.5,newId=crypto.randomUUID()){
  const {result,nodes}=workspaceGeometry(tree,{action:'split',id,axis,ratio,newId});
  if(nodes.has(newId))throw Error('区域布局编号无效');
  nodes.set(newId,{...clone(nodes.get(id)),id:newId});
  return validateLayout(restoreTopology(result,nodes));
}
export function changeEditor(tree,id,type){
  const current=findNode(tree,id);if(current?.kind!=='area'||!Object.hasOwn(editorNames,type))throw Error('未知编辑器');
  return replaceNode(tree,id,{...current,editor:type});
}
export function swapAreas(tree,firstId,secondId){
  const {result,nodes}=workspaceGeometry(tree,{action:'swap',firstId,secondId});
  return result?restoreTopology(result,nodes):tree;
}
export function areaRects(tree,rect={x:0,y:0,w:1,h:1}){
  const {result,nodes}=workspaceGeometry(tree,{action:'rects',rect});
  return result.map(({id,...bounds})=>({area:nodes.get(id),...bounds}));
}
export const areaRelations=(tree,id)=>workspaceGeometry(tree,{action:'neighbors',id}).result;
export const adjacentAreas=(tree,id,{fullEdge=false}={})=>areaRelations(tree,id)[fullEdge?'fullEdge':'adjacent'];
export const joinable=(tree,id)=>areaRelations(tree,id).fullEdge;
export function closeArea(tree,id){
  const {result,nodes}=workspaceGeometry(tree,{action:'close',id});
  return validateLayout(restoreTopology(result,nodes));
}
export function joinAreas(tree,keep,remove){
  const {result,nodes}=workspaceGeometry(tree,{action:'join',keep,remove});
  return validateLayout(restoreTopology(result,nodes));
}
export function workspacePreset(name){
  const splitIds=Array.from({length:3},()=>crypto.randomUUID());
  return normalizeDesktopPreferences('workspace-preset',{name,splitIds});
}
export function migrateLayerEditors(tree,workspace){
  if(!KERNEL_ALIAS)return normalizeDesktopPreferences('workspace-migrate',{tree,workspace});
  const ids=agentIds(tree);
  const result=normalizeDesktopPreferences('workspace-migrate',{tree:mapAgentEditors(tree,KERNEL_ALIAS.agent),workspace});
  return restoreAgentEditors(result,ids);
}
