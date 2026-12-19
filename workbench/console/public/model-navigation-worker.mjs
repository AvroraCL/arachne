import {viewportLod,viewportEdges} from './uv-selection-geometry.mjs';

self.onmessage=({data:{positions,index,wire}})=>{
  const triangles=viewportLod(positions,index);
  const edges=triangles&&wire?viewportEdges(triangles,positions.length/3):null;
  self.postMessage({triangles,edges},[triangles,edges].filter(Boolean).map(a=>a.buffer));
};
