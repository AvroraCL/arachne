import {penPathAnchorLimit,validatePenPath} from './uv-selection-geometry.mjs';
export {validatePenPath as validPenPath};
export const maxPathAnchors=penPathAnchorLimit();

export const penHandle=(anchor,key)=>anchor[key]?.map((n,i)=>n+anchor.point[i])??anchor.point;

export function penSegments(path){
  const {anchors,closed}=path;
  return Array.from({length:anchors.length-(closed?0:1)},(_,i)=>{
    const a=anchors[i],b=anchors[(i+1)%anchors.length];
    return [a.point,penHandle(a,'outgoing'),penHandle(b,'incoming'),b.point];
  });
}
