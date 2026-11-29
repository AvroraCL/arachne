const unit=n=>Number.isFinite(n)&&n>=0&&n<=1;
const pair=(values,check)=>Array.isArray(values)&&values.length===2&&values.every(check);
export const maxPathAnchors=256;

export function validPenPath(path){
  return !!path&&typeof path==='object'&&!Array.isArray(path)&&
    Object.keys(path).every(key=>['closed','anchors'].includes(key))&&typeof path.closed==='boolean'&&
    Array.isArray(path.anchors)&&path.anchors.length>0&&path.anchors.length<=maxPathAnchors&&
    (!path.closed||path.anchors.length>=2)&&path.anchors.every(anchor=>
      anchor&&Object.keys(anchor).every(key=>['point','incoming','outgoing'].includes(key))&&pair(anchor.point,unit)&&
      ['incoming','outgoing'].every(key=>anchor[key]===undefined||pair(anchor[key],n=>Number.isFinite(n)&&Math.abs(n)<=2)));
}

export const penHandle=(anchor,key)=>anchor[key]?.map((n,i)=>n+anchor.point[i])??anchor.point;

export function penSegments(path){
  const {anchors,closed}=path;
  return Array.from({length:anchors.length-(closed?0:1)},(_,i)=>{
    const a=anchors[i],b=anchors[(i+1)%anchors.length];
    return [a.point,penHandle(a,'outgoing'),penHandle(b,'incoming'),b.point];
  });
}
