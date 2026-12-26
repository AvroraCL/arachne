import {hullWaterline} from './hull-waterline.mjs';
import {animationFrames} from './paint-delivery-options.mjs';
import {sampleObjectMatrices} from './animation-view.mjs';
import {processRenderLighting} from './uv-selection-geometry.mjs';

export function findHull(root,id){
  let hull;
  root?.traverseVisible(node=>{
    if((node.userData.original||node).userData.modelingObject===id)hull=node;
  });
  return hull;
}

// Sample the unposed timeline, never the order in which the viewport was drawn.
// Include the root and parent tracks. Dense character animation is irrelevant
// unless a driver or action ties the object to another kind of animation.
export function wakeHistory(ocean,root,bounds,clip,frame){
  const wake=ocean?.wake;
  if(wake?.anchor==null||!clip||!root)return null;
  const hull=findHull(root,wake.anchor);
  if(!hull)return null;
  const age=Math.min(18,(frame-clip.start)/clip.fps);
  let motion=clip;
  if(!clip.drivers?.length&&!clip.strips?.length){
    // Solo is clip-wide. Dropping a solo camera or light must not bring
    // motion back on a stationary hull.
    const tracks=[];
    let solo=false;
    for(const track of clip.tracks){
      if(track.solo)solo=true;
      if(track.kind==='object')tracks.push(track);
    }
    if(!tracks.length)return null;
    if(!tracks.some(t=>!t.muted&&(!solo||t.solo)))return [];
    motion={start:clip.start,end:clip.end,fps:clip.fps,tracks};
  }
  if(!(age>0))return [];
  const steps=Math.ceil(age*4/3)*4;
  const poses=animationFrames(motion,frame,steps+1,-age*clip.fps/steps);
  const matrices=sampleObjectMatrices(root,hull,bounds,poses);
  const stern=hullWaterline(hull,wake,ocean.level)?.stern??-wake.length/2;
  return processRenderLighting({operation:'trail',wake,matrices,age,stern});
}

export function syncTrail(u,trail){
  const count=trail?.length??-1;
  u.trailCount.value=count;
  // A manual wake is an art-directed effect. Bound wakes follow actual motion.
  u.wakePower.value=count<0?1:0;
  if(count<2)return;
  const [x,z,beam,t]=trail[0],[x1,z1,,t1]=trail[1];
  const speed=Math.hypot(x-x1,z-z1)/Math.max(.0001,t1-t);
  u.wakePower.value=Math.min(1,speed/(.42*beam));
  const box=u.trailBounds.value;
  box.set(Infinity,Infinity,-Infinity,-Infinity);
  for(let i=0;i<count;i++){
    const [a,b,width,age]=trail[i];
    u.sternPath.value[i].fromArray(trail[i]);
    const r=width*(2+.16*age);
    box.x=Math.min(box.x,a-r);box.y=Math.min(box.y,b-r);
    box.z=Math.max(box.z,a+r);box.w=Math.max(box.w,b+r);
  }
}
