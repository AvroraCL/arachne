// Area = layout leaf; editor state is local, project content never enters this tree.
import {normalizeDesktopPreferences,normalizePortableWorkspace,processWorkspaceGeometry} from './uv-selection-geometry.mjs';

const clone=value=>structuredClone(value);
const {workspaces,editors}=normalizeDesktopPreferences('catalog',null);
export const workspaceNames=Object.freeze(workspaces);
export const editorNames=editors;
export function area(editor='viewport',id=crypto.randomUUID(),state={}){return {kind:'area',id,editor,states:{[editor]:clone(state)}};}
export function split(axis,first,second,ratio=.5,id=crypto.randomUUID()){return {kind:'split',id,axis,ratio,first,second};}
export function leaves(node){return node.kind==='area'?[node]:[...leaves(node.first),...leaves(node.second)];}
export function findNode(node,id){return node.id===id?node:node.kind==='split'?(findNode(node.first,id)||findNode(node.second,id)):null;}
export function replaceNode(node,id,replacement){if(node.id===id)return replacement;if(node.kind==='area')return node;return {...node,first:replaceNode(node.first,id,replacement),second:replaceNode(node.second,id,replacement)};}
export function validateLayout(tree){
  normalizeDesktopPreferences('tree',tree);
  return tree;
}
export const workspaceLayoutFile=layouts=>normalizePortableWorkspace('workspace-file',layouts);
export const parseWorkspaceLayoutFile=file=>normalizePortableWorkspace('workspace-import',file);
export const adoptWorkspaceLayouts=(layouts,current)=>normalizeDesktopPreferences('workspace-adopt',{layouts,current});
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
export function joinAreas(tree,keep,remove){
  const {result,nodes}=workspaceGeometry(tree,{action:'join',keep,remove});
  return validateLayout(restoreTopology(result,nodes));
}
export function workspacePreset(name){
  const splitIds=Array.from({length:3},()=>crypto.randomUUID());
  return normalizeDesktopPreferences('workspace-preset',{name,splitIds});
}
export const migrateLayerEditors=(tree,workspace)=>normalizeDesktopPreferences('workspace-migrate',{tree,workspace});
