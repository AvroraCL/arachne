// Area = layout leaf; editor state is local, project content never enters this tree.
import {normalizeDesktopPreferences,processWorkspaceGeometry} from './uv-selection-geometry.mjs';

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
// Workspace files describe the layout without including project-specific editor state.
export function workspaceLayoutFile(layouts){
  function strip(node,depth=0){
    if(!node||depth>16)throw Error('区域布局无效');
    if(node.kind==='area')return {kind:node.kind,id:node.id,editor:node.editor,states:{}};
    if(node.kind!=='split')throw Error('区域布局无效');
    return {kind:node.kind,id:node.id,axis:node.axis,ratio:node.ratio,
      first:strip(node.first,depth+1),second:strip(node.second,depth+1)};
  }
  return {format:'arachne-workspaces',version:1,layouts:Object.fromEntries(
    Object.keys(workspaceNames).map(name=>[name,validateLayout(strip(layouts?.[name]))])
  )};
}

export function parseWorkspaceLayoutFile(raw){
  if(raw?.format!=='arachne-workspaces'||raw.version!==1)throw Error('请选择受支持的阿拉克涅工作区布局文件');
  return workspaceLayoutFile(raw.layouts).layouts;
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
export function adjacentAreas(tree,id,{fullEdge=false}={}){
  return workspaceGeometry(tree,{action:'neighbors',id,fullEdge}).result;
}
export const joinable=(tree,id)=>adjacentAreas(tree,id,{fullEdge:true});
export function joinAreas(tree,keep,remove){
  const {result,nodes}=workspaceGeometry(tree,{action:'join',keep,remove});
  return validateLayout(restoreTopology(result,nodes));
}
export function workspacePreset(name){
  const leaf=(type,id,state)=>area(type,id,state),pair=(axis,a,b,r)=>split(axis,a,b,r);
  const properties=name==='modeling'?leaf('renderSettings','side-bottom',{category:'object'}):
    leaf(name==='drawing'?'imageProperties':'properties','side-bottom');
  const side=pair('y',leaf(name==='modeling'?'scene':name==='drawing'?'imageLayers':'layers','side-top'),properties,.43);
  const main=name==='drawing'?leaf('image','main'):leaf('viewport','main',{mode:name==='modeling'?'object':'view'});
  const content=name==='modeling'?pair('y',main,leaf('shader','nodes'),.80):
    pair('y',main,leaf('library','assets',{kind:name==='drawing'?'assets':'materials'}),name==='drawing'?.85:.79);
  return pair('x',content,side,.79);
}

// Upgrade only editor identities; retain custom splits, ratios and every other view.
export function migrateLayerEditors(tree,workspace){
  const next=clone(tree);
  for(const node of leaves(next)){
    for(const type of ['layers','properties']){
      if(!Object.hasOwn(node.states,type))continue;
      const state=node.states[type],scope=state.domainScope;
      if(scope!==undefined||workspace==='drawing'){
        const image=scope==='image'||scope!=='material'&&workspace==='drawing';
        const target=image?(type==='layers'?'imageLayers':'imageProperties'):type;
        const clean={...state};delete clean.domainScope;
        node.states[type]=clean;
        if(target!==type&&!Object.hasOwn(node.states,target))node.states[target]=clone(clean);
        if(node.editor===type)node.editor=target;
      }
    }
  }
  return validateLayout(next);
}
