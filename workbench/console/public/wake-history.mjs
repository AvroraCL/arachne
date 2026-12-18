import {hullWaterline} from './hull-waterline.mjs';
import {animationFrames} from './paint-delivery-options.mjs';
import {drawPose} from './animation-view.mjs';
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
  if(wake?.anchor==null||!clip||frame<=clip.start||!root)return null;
  const hull=findHull(root,wake.anchor);
  if(!hull)return null;
  const age=Math.min(18,(frame-clip.start)/clip.fps);
  let motion=clip;
  if(!clip.drivers?.length&&!clip.strips?.length){
    const tracks=clip.tracks.filter(t=>t.kind==='object');
    if(!tracks.length)return null;
    motion={start:clip.start,end:clip.end,fps:clip.fps,tracks};
  }
  const steps=Math.ceil(age*4/3)*4;
  const poses=animationFrames(motion,frame,steps+1,-age*clip.fps/steps);
  const matrices=poses.map(pose=>drawPose(root,null,bounds,pose.filter(t=>t.kind==='object'),()=>{
    hull.updateWorldMatrix(true,false);
    return hull.matrixWorld.toArray();
  }));
  const stern=hullWaterline(hull,wake,ocean.level)?.stern??-wake.length/2;
  return processRenderLighting({operation:'trail',wake,matrices,age,stern});
}

export function syncTrail(u,trail){
  const count=trail?.length??-1;
  u.trailCount.value=count;
  for(let i=0;i<count;i++)u.sternPath.value[i].fromArray(trail[i]);
}
