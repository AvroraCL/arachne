import {materialGraphSchema} from './uv-selection-geometry.mjs';

const {colorGroups:workingGroups,textureColorSpaces}=materialGraphSchema();
export const imageColorSpaces=workingGroups.flatMap(([,spaces])=>spaces);
export const isGraySpace=space=>space==='gray-g22'||space==='gray-linear';
export {textureColorSpaces};

export function fillWorkingSpaces(select,selected='srgb',include=()=>true){
  select.replaceChildren(...workingGroups.flatMap(([label,choices])=>{
    const group=document.createElement('optgroup');
    group.label=label;
    for(const [id,name] of choices)if(include(id))group.append(new Option(name,id));
    return group.children.length?[group]:[];
  }));
  select.value=selected;
}
