// Project objects retain their identity. Rust returns row indices and view state.
import {planSceneOutline} from './uv-selection-geometry.mjs';

const searchText=value=>value.normalize('NFKC').trim().toLocaleLowerCase();
const searchNames=item=>[item.label,item.sourceLabel].filter(Boolean).map(searchText);
const treeItems=(items,searching=false)=>items.map(item=>({
  id:item.id,parentId:item.parentId,names:searching?searchNames(item):undefined
}));

export function outlineNameMatches(item,query){
  const needle=searchText(query);
  return planSceneOutline({action:'nameMatches',names:[needle?searchNames(item):[]],query:needle})[0];
}
export function outlineLabelMatches(items,query){
  const needle=query.trim().toLocaleLowerCase();
  return planSceneOutline({action:'nameMatches',names:items.map(item=>needle?[item.label.toLocaleLowerCase()]:[]),query:needle});
}
export function outlineBranches(items,rootId=null){
  return new Set(planSceneOutline({action:'branches',items:treeItems(items),rootId}));
}
export function outlineAncestors(items,target){
  return planSceneOutline({action:'ancestors',items:treeItems(items),target});
}
export function outlineRows(items,{query='',collapsed=[],filterIds=null}={}){
  const needle=searchText(query);
  return planSceneOutline({action:'rows',items:treeItems(items,!!needle),query:needle,
    filtering:!!query.trim()||filterIds!==null,collapsed:[...collapsed],filter:filterIds&&[...filterIds]})
    .map(({index,...view})=>({item:items[index],...view}));
}
export function outlineFoldLevel(items,collapsed,expand){
  return planSceneOutline({action:'foldLevel',items:treeItems(items),collapsed:[...collapsed],expand});
}
export function outlineStep(rows,active,forward,selected,extend){
  return planSceneOutline({action:'step',rows,active,forward,selected,extend});
}
