// Register before awaiting WASM initialization so the first request cannot
// be dropped while the module graph is waiting on fetch.
const kernel=import('./uv-selection-geometry.mjs');
self.onmessage=async({data:{positions,index,wire,copies}})=>{
  try{
    const {viewportLod,viewportEdges}=await kernel;
    const triangles=viewportLod(positions,index,new Float32Array(6),copies);
    const edges=triangles&&wire?viewportEdges(triangles,positions.length/3):null;
    self.postMessage({triangles,edges},[triangles,edges].filter(Boolean).map(a=>a.buffer));
  }catch{self.postMessage({});}
};
