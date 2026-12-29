// Project objects retain their identity. Rust returns row indices and view state.
import {collectionSubtreeIds} from './scene-collections.mjs';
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

// Collection rows can stay mounted while members are hidden, shown or
// excluded from a render. Unknown render flags are not selectable targets.
export function collectionSwitches(members,visibility,renderState){
  let visible=false,rendered=null;
  for(const {id,sourceLabel} of members){
    visible ||= visibility?.get(id)==='visible';
    const flag=renderState(sourceLabel);
    if(flag!=null)rendered=rendered||flag;
    if(visible&&rendered)break;
  }
  return {visible,rendered};
}

// The drop indicator and the write must use the same destination. A
// missing row is never a request to move things to the scene root.
export function outlineDropDestination({collections,members},drag,targetId){
  const name=targetId===null?'场景集合':collections.find(col=>col.id===targetId)?.name;
  if(!name)return null;
  if(drag.kind==='objects'){
    return drag.sourceLabels.some(label=>(members[label]??null)!==targetId)?name:null;
  }
  const source=collections.find(col=>col.id===drag.id);
  if(!source||(source.parentId??null)===targetId)return null;
  if(targetId&&collectionSubtreeIds(collections,drag.id).has(targetId))return null;
  return name;
}

export function outlineCollectionSelection(memberIds,visibility,excluded){
  if(excluded)return [];
  const visible=memberIds.filter(id=>visibility.get(id)==='visible');
  return visible.length?visible:memberIds;
}

export function outlineSelectable(id,visibility,blocked){
  return visibility?.get(id)==='visible'&&!blocked?.has(id);
}
export function outlineSelectionReady(ids,previous,current,priorBlocked,blocked){
  return ids?.length>0&&ids.every(id=>outlineSelectable(id,current,blocked))&&
    ids.some(id=>!outlineSelectable(id,previous,priorBlocked));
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
export function outlineFoldLevel(items,collapsed,expand,collectionData,closedCollections=[]){
  const rows=treeItems(items),folded=[...collapsed];
  if(collectionData?.collections.length){
    // Collection IDs are strings and object IDs are numbers. Keep both
    // in one tree so the Rust planner sees the displayed nesting depth.
    const {collections,members}=collectionData;
    const owners=new Map(items.map(item=>[item.id,members[item.sourceLabel??item.label]]));
    for(const row of rows){
      const owner=owners.get(row.id);
      if(row.parentId==null||owner!==owners.get(row.parentId))row.parentId=owner??null;
    }
    rows.push(...treeItems(collections));
    folded.push(...closedCollections);
  }
  return planSceneOutline({action:'foldLevel',items:rows,collapsed:folded,expand});
}
export function outlineStep(rows,active,forward,selected,extend){
  return planSceneOutline({action:'step',rows,active,forward,selected,extend});
}
