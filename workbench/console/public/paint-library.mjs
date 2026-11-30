import {nodeTypes,brushNodeTypes,brushImageMaxSize,makeNode,compileLibraryMaterial,evaluateBrushGraph,projectLibrary} from './material-graph.mjs';

export const libraryKinds=['materials','brushes'];
export function defaultLibraryMaterial(values={color:'#808080',metallic:0,roughness:.5}){
  const pbr=makeNode('pbr',40,40,'pbr');pbr.params={...pbr.params,...values};
  return {version:1,material:'f_16xl',nodes:[pbr,makeNode('output',370,80,'output')],links:[{from:{node:'pbr',port:'surface'},to:{node:'output',port:'surface'}}]};
}
export function defaultBrushGraph(settings={}){
  const keys=Object.keys(brushNodeTypes.brush.defaults),known=Object.fromEntries(keys.filter(key=>Object.hasOwn(settings,key)).map(key=>[key,settings[key]]));
  return {version:1,material:'brush',nodes:[{id:'brush',type:'brush',x:40,y:40,params:{...brushNodeTypes.brush.defaults,...known}},
    {id:'output',type:'output',x:370,y:80,params:{}}],links:[{from:{node:'brush',port:'brush'},to:{node:'output',port:'brush'}}]};
}
export {compileLibraryMaterial,evaluateBrushGraph};
const record=o=>o&&typeof o==='object'&&!Array.isArray(o);
export function isBrushImage(asset){
  return !!asset&&asset.purpose!=='selection'&&asset.width>0&&asset.height>0&&Math.max(asset.width,asset.height)<=brushImageMaxSize;
}
export function libraryDependencies(kind,graph,assets){
  return projectLibrary({operation:'dependencies',kind,graph},assets);
}
// Preserve the project's UTF-16 names across the Rust JSON boundary.
function encodeItem(item){
  if(!record(item)||!Object.hasOwn(item,'name'))return item;
  const name=item.name;
  return {...item,name:typeof name==='string'&&name.length<=100?Array.from({length:name.length},(_,index)=>name.charCodeAt(index)):null};
}
const encodeEntries=entries=>record(entries)?Object.fromEntries(Object.entries(entries).map(([id,item])=>[id,encodeItem(item)])):entries;
const libraryEntries=paint=>({materials:encodeEntries(paint.materials),brushes:encodeEntries(paint.brushes)});
export function validateLibraries(paint){
  if(libraryKinds.every(kind=>paint[kind]==null||record(paint[kind])&&!Object.keys(paint[kind]).length))return;
  projectLibrary({operation:'validate',...libraryEntries(paint)},paint.assets);
}
export function libraryOperation(paint,o){
  const {library,id,action,patch}=o;
  const referenced=action==='remove'&&library==='materials'&&paint.layers.some(layer=>layer.materialId===id);
  const item=projectLibrary({operation:'edit',...libraryEntries(paint),command:{...o,patch:encodeItem(patch)},referenced},paint.assets);
  if(item===null)delete paint[library][id];
  else paint[library]={...paint[library],[id]:{...item,name:String.fromCharCode(...item.name)}};
}
export function libraryNodeTypes(target){return target==='brushes'?brushNodeTypes:Object.fromEntries(Object.entries(nodeTypes).filter(([type])=>type!=='paint'));}
