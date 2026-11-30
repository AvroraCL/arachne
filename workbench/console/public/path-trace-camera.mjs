import {processRenderCamera} from './uv-selection-geometry.mjs';

export const projectFrame=({width,height,camera},center,radius)=>processRenderCamera({
  operation:'frame',width,height,center,radius,view:camera
});

export function applyProjectLens(camera,optics,target){
  if(!camera.isPerspectiveCamera)return;
  if(!optics?.enabled){camera.bokehSize=0;return;}
  Object.assign(camera,processRenderCamera({operation:'lens',optics,eye:camera.position.toArray(),target}));
}
