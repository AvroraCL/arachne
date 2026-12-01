import {planSceneOutline} from './uv-selection-geometry.mjs';

// Indices keep DOM, scene-object and primitive identities out of serialization.
export function objectClickSelection(selected,active,clicked,extend=false){
  const position=selected.indexOf(clicked),target=position===-1?selected.length:position;
  const next=planSceneOutline({action:'click',selected:selected.map((item,index)=>item===clicked?target:index),
    target,alreadyActive:clicked===active,extend});
  const itemAt=index=>index===target?clicked:selected[index];
  return {selected:next.selected.map(itemAt),active:next.active===null?null:itemAt(next.active)};
}
