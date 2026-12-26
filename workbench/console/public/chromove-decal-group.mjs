// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
import {Vector3} from 'three';
import {projectionIsCurrent} from './paint-surface-state.mjs';

const full=[0,0,1,1];
const unit=[1,1];
function footprint(p,aspect){
  const {crop=full,stretch=unit}=p;
  return aspect.map((length,i)=>length*Math.abs(stretch[i])*(crop[i+2]-crop[i]));
}

const radians=Math.PI/180;
const clamp=(x,a,b)=>Math.max(a,Math.min(x,b));
export function basis(projector){
  const normal=new Vector3(...projector.normal).normalize();
  const right=new Vector3(...projector.up).cross(normal).normalize().applyAxisAngle(normal,projector.rotation*radians);
  return {normal,right,up:new Vector3().crossVectors(normal,right)};
}
export function imageAspect(image){
  const width=image?.width||1,height=image?.height||1,largest=Math.max(width,height);
  return [width/largest,height/largest];
}

// Material folders are structural. Never partly transform a mixed or locked selection.
export function decalMembers(doc,ids){
  const layers=doc.paint.layers,index=new Map(layers.map(l=>[l.id,l]));
  const chosen=new Set(ids),members=[];
  if(!chosen.size||ids.some(id=>!index.has(id)))throw Error('请重新选择贴花图层');
  for(const layer of layers){
    if(layer.kind==='group')continue;
    let selected=false,locked=false,hidden=false;
    for(let item=layer;item;item=index.get(item.parentId)){
      selected||=chosen.has(item.id);
      locked||=!!item.locked;hidden||=!item.visible;
    }
    if(!selected)continue;
    if(layer.instanceId)throw Error('请先解除实例关联');
    if(!layer.projector||layer.kind!=='decal')throw Error('「'+layer.name+'」不是模型贴花，请仅选投射贴花或纯贴花图层组');
    if(locked||hidden)throw Error('「'+layer.name+'」或上级图层组已隐藏或锁定，请先显示并解锁');
    if(!projectionIsCurrent(doc,layer))throw Error('「'+layer.name+'」需要重新绑定当前模型');
    members.push(layer);
  }
  if(!members.length)throw Error('图层组内没有可变换的模型贴花');
  if(members.length>128)throw Error('一次最多调整 128 层，请分组操作');
  return members;
}

// The frame is virtual. Only the original per-layer projectors are persisted.
export function decalFrame(members,assets){
  const first=members[0].projector;
  const {normal,right,up}=basis({...first,rotation:0});
  const min=new Vector3(Infinity,Infinity,Infinity),max=min.clone().negate();
  let low=0,high=Infinity,depth=0;
  for(const {projector:p,image} of members){
    const axes=basis(p),[w,h]=footprint(p,imageAspect(assets[image]));
    for(const x of [-.5,.5])for(const y of [-.5,.5]){
      const point=new Vector3(...p.center).addScaledVector(axes.right,x*w*p.size).addScaledVector(axes.up,y*h*p.size);
      const local=new Vector3(point.dot(right),point.dot(up),point.dot(normal));
      min.min(local);max.max(local);
    }
    low=Math.max(low,.02/p.size);high=Math.min(high,40/p.size);
    depth=Math.max(depth,p.depth,p.frontDepth??0);
  }
  const mid=min.clone().lerp(max,.5),extent=max.clone().sub(min);
  const center=right.clone().multiplyScalar(mid.x).addScaledVector(up,mid.y).addScaledVector(normal,mid.z);
  const size=Math.max(extent.x,extent.y,1e-8);
  const projector={center:center.toArray(),normal:normal.toArray(),up:up.toArray(),rotation:0,size,depth:depth+extent.z*.5};
  return {members,projector,aspects:members.map(l=>footprint(l.projector,imageAspect(assets[l.image]))),aspect:[extent.x/size,extent.y/size],low,high};
}

export function groupUpdates(group,value){
  const start=group.projector,normal=new Vector3(...start.normal);
  const origin=new Vector3(...start.center),target=new Vector3(...value.center);
  const turn=value.rotation*radians,scale=clamp(value.size/start.size,group.low,group.high);
  return group.members.map(({id,projector:p})=>{
    // Scale in the common plane, preserving the distance to each local surface.
    const offset=new Vector3(...p.center).sub(origin);
    const z=offset.dot(normal);
    const center=offset.multiplyScalar(scale).addScaledVector(normal,z*(1-scale))
      .applyAxisAngle(normal,turn).add(target).toArray();
    const out={...p,center};
    if(scale!==1){
      out.size=clamp(p.size*scale,.02,40);
      out.depth=clamp(p.depth*scale,.005,15);
      if(p.frontDepth!=null)out.frontDepth=clamp(p.frontDepth*scale,.005,15);
    }
    if(turn){
      out.normal=new Vector3(...p.normal).applyAxisAngle(normal,turn).toArray();
      out.up=new Vector3(...p.up).applyAxisAngle(normal,turn).toArray();
    }
    return {op:'update',id,patch:{projector:out}};
  });
}
