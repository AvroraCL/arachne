// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
import {pathPatch,editAnchor} from './chromove-vector.mjs';

export const seamId='uvSeamPath';

function pieces(parts,regions,ink){
  if(ink.fill&&!regions.length)throw Error('无法确定填色边界');
  return [...regions.map(p=>pathPatch(p,{stroke:null,strokeWidth:1,fill:ink.fill})),
    ...parts.map(p=>pathPatch(p,{stroke:ink.stroke,strokeWidth:ink.strokeWidth,fill:null}))];
}
export function seamOps(path,parts,ink,name,source,regions=[]){
  const documentId=source?.id||crypto.randomUUID(),newLayerId=source?.materialId||crypto.randomUUID();
  const op=(action,params)=>({op:'image',action,documentId,...params});
  const layers=source?.layers||(source?[source.layer]:[]),ops=[];
  if(!source)ops.push(op('create',{patch:{name,width:4096,height:4096}}));
  const generated=pieces(parts,regions,ink);
  generated.forEach((patch,i)=>{
    const layer=layers[i],name=i<regions.length?'跨缝填色 '+(i+1):'跨缝描边 '+(i-regions.length+1);
    if(layer)ops.push(op('updateLayer',{layerId:layer.id,patch:{...patch,...(!!patch.shape.stroke!==!!layer.shape.stroke&&{name})}}));
    else ops.push(op('addLayer',{layerId:crypto.randomUUID(),kind:'shape',patch:{...patch,name}}));
  });
  for(const layer of layers.slice(generated.length))ops.push(op('removeLayer',{layerId:layer.id}));
  ops.push(op('savePath',{patch:{id:seamId,name:'跨缝原始节点',geometry:path}}));
  if(!source)ops.push(op('bind',{channel:'color',newLayerId}),{op:'update',id:newLayerId,patch:{name}});
  return ops;
}

// Re-edit only if the generated parts still match the stored control path.
// Independent edits made in the drawing workspace must not be overwritten.
export function assertSeamSource(source,route){
  const {stroke,strokeWidth}=source.layer.shape;
  const fill=source.layers.find(l=>l.shape.fill)?.shape.fill;
  const {paths,regions}=route(source.path,strokeWidth,!!fill);
  const generated=pieces(paths,regions||[],{stroke,strokeWidth,fill});
  const matches=(a,b)=>{
    if(typeof a==='number')return Math.abs(a-b)<1e-8;
    if(!a||typeof a!=='object')return a===b;
    if(!b||Object.keys(a).length!==Object.keys(b).length)return false;
    return Object.keys(a).every(key=>matches(a[key],b[key]));
  };
  if(generated.length!==source.layers.length||generated.some((p,i)=>{
    const {x,y,scale,shape}=source.layers[i];
    return !matches(p,{x,y,scale,shape});
  }))throw Error('分段或模型已改变，请在绘制工作区精修各段');
}

export function editSeamAnchor(curve,selected,action,segments){
  const n=curve.anchors.length;
  if(action==='corner')return editAnchor(curve,selected,action);
  const anchors=structuredClone(curve.anchors);
  if(action==='smooth'){
    const prev=(selected+n-1)%n,next=(selected+1)%n;
    const a=segments[prev],b=segments[selected];
    const local=structuredClone(anchors);
    if(a?.back)local[prev].point=a.back(anchors[prev].point);
    if(b?.into)local[next].point=b.into(anchors[next].point);
    anchors[selected]=editAnchor({...curve,anchors:local},selected,action).geometry.anchors[selected];
    return {geometry:{...curve,anchors},selected};
  }
  const index=Math.min(selected,segments.length-1),segment=segments[index];
  if(!segment?.into)return editAnchor(curve,selected,action);
  if(n>=256)throw Error('每条路径最多 256 个节点');
  const {into,back}=segment;
  const a=anchors[index],b=anchors[(index+1)%n];
  const v=(p,q)=>p.map((x,i)=>x-q[i]);
  const pos=(anchor,k)=>anchor.point.map((x,i)=>x+(anchor[k]?.[i]||0));
  const d=into(b.point);
  // If the half-way point is on the shared edge, split the first
  // fragment instead. A node on the cut would have two UV positions.
  const t=Math.abs(segment.cut-.5)<1e-5?segment.cut*.5:.5;
  const lerp=(p,q)=>p.map((x,i)=>x+(q[i]-x)*t);
  const l=lerp(a.point,pos(a,'outgoing')),r=lerp(into(pos(b,'incoming')),d);
  const m=lerp(pos(a,'outgoing'),into(pos(b,'incoming')));
  const u=lerp(l,m),w=lerp(m,r),p=lerp(u,w);
  const map=segment.cut<t?back:q=>q;
  a.outgoing=v(l,a.point);b.incoming=v(back(r),b.point);
  const point=map(p);
  anchors.splice(index+1,0,{point,incoming:v(map(u),point),outgoing:v(map(w),point)});
  return {geometry:{...curve,anchors},selected:index+1};
}
