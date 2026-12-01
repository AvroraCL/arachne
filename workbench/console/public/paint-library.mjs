import {materialLibraryNodeTypes,brushNodeTypes,brushImageMaxSize,projectLibrary} from './material-graph.mjs';
export {compileLibraryMaterial,evaluateBrushGraph,defaultLibraryMaterial,defaultBrushGraph} from './material-graph.mjs';

export const libraryKinds=['materials','brushes'];
const record=o=>o&&typeof o==='object'&&!Array.isArray(o);
export function isBrushImage(asset){
  return !!asset&&asset.purpose!=='selection'&&asset.width>0&&asset.height>0&&Math.max(asset.width,asset.height)<=brushImageMaxSize;
}
export function libraryDependencies(kind,graph,assets){
  return projectLibrary({operation:'dependencies',kind,graph},assets);
}
export const materialThumbnail=graph=>projectLibrary({operation:'thumbnail',graph});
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
export function libraryNodeTypes(target){return target==='brushes'?brushNodeTypes:materialLibraryNodeTypes;}
