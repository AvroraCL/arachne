import {planSceneOutline,processRenderVisibility} from './uv-selection-geometry.mjs';

function visibilityEntries(value){
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('物体渲染显隐无效');
  return flagPairs(value);
}

// Keep non-booleans invalid across JSON serialization, including boxed booleans.
const flagPairs=value=>Object.entries(value??{}).map(([name,visible])=>[name,typeof visible==='boolean'?visible:null]);

export const checkRenderVisibility=value=>processRenderVisibility({operation:'check',entries:visibilityEntries(value)});

export function renderObjectVisible(source,overrides,name){
  if(!source||!Object.hasOwn(source,name))return null;
  return Object.hasOwn(overrides||{},name)?overrides[name]:source[name];
}

export function updateRenderVisibility(source,previous,patch){
  return processRenderVisibility({operation:'update',patch:visibilityEntries(patch),
    source:flagPairs(source),previous:flagPairs(previous)});
}

export function renderVisibilityPatch(items,selected,visible,render){
  return planSceneOutline({action:'renderPatch',items:items.map(({id,label})=>({id,label})),selected,visible,render});
}
