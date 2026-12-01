import {planSceneOutline} from './uv-selection-geometry.mjs';

export function validateObjectNames(names){
  if(names===undefined)return;
  const entries=names&&typeof names==='object'&&!Array.isArray(names)?Object.entries(names):null;
  const values=entries&&Object.fromEntries(entries.map(([source,name])=>[source,typeof name==='string'?name:null]));
  planSceneOutline({action:'validateNames',names:values});
}

export function renamedObjects(items,targets,template){
  return planSceneOutline({action:'rename',items:items.map(({id,label,sourceName})=>({id,label,sourceName})),
    selected:[...targets],template:typeof template==='string'?template:null});
}
