import {capacity} from './uv-selection-geometry.mjs';

// Existing work remains readable and reducible after moving to a smaller machine.
// Check growth before publication, including edits sent by agents and plugins.
export function checkProjectGrowth(previous={},next,limits=capacity){
  function check(name,limit,count=0,old=0){
    if(count>limit&&count>old)throw Error(name+'需要 '+count+'，超过本机预算 '+limit);
  }
  function stack(old,current){
    check('材质图层',limits.materialLayers,current?.layers?.length,old?.layers?.length);
    check('材质节点',limits.nodes,current?.materialGraph?.nodes?.length,old?.materialGraph?.nodes?.length);
  }
  stack(previous,next);
  for(const name in next.textureSets)stack(previous.textureSets?.[name],next.textureSets[name]);
  for(const id in next.imageDocuments)
    check('图像图层',limits.imageLayers,next.imageDocuments[id]?.layers?.length,previous.imageDocuments?.[id]?.layers?.length);
  check('灯光',limits.lights,next.renderLighting?.lights?.length,previous.renderLighting?.lights?.length);
  const clip=next.animation,old=previous.animation;
  if(!clip)return;
  check('骨骼',limits.bones,clip.bones?.length,old?.bones?.length);
  check('轨道',limits.bones,clip.tracks?.length,old?.tracks?.length);
  const keys=c=>c?.tracks?.reduce((sum,t)=>sum+t.keys.length,0)??0;
  const n=keys(clip);
  if(n>limits.keys)check('关键帧',limits.keys,n,keys(old));
}
