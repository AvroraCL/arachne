import {projector} from './public/surface-sampler.mjs';
export {projector};
import {triangles} from './mesh-glb.mjs';
import {blendData} from './mesh-corner-data.mjs';

// Snapshot before a boolean destroys its operands. Capture only attributed
// slots. Keep an exact corner when the solver returns the same position/UV.
export function transferChannels(mesh){
  if(!mesh.channelNames?.length)return;
  const data=[],positions=[],exact=new Map();
  const key=c=>[Math.fround(c.p.x),Math.fround(c.p.y),Math.fround(c.p.z),Math.fround(c.uv.x),Math.fround(c.uv.y)].join(',');
  for(const face of mesh.faces.values())for(const tri of triangles(face))for(const i of tri){
    const c=face[i];
    if(!c.extra)throw Error('原网格顶点属性不完整');
    positions.push(c.p.x,c.p.y,c.p.z);data.push(c.extra);
    exact.set(key(c),c.extra);
  }
  let project;
  return result=>{
    for(const face of result.faces.values())for(const c of face){
      if(c.extra)continue;
      c.extra=exact.get(key(c));
      if(c.extra)continue;
      project??=projector(positions);
      const {ids,weights}=project(c.p);
      c.extra=blendData(ids.map(i=>data[i]),weights);
    }
  };
}
