// Register before awaiting WASM initialization so the first request cannot
// be dropped while the module graph is waiting on fetch.
const kernel=import('./uv-selection-geometry.mjs');
self.onmessage=async({data:{positions,index,wire}})=>{
  try{
    const {viewportLod,viewportEdges}=await kernel;
    const triangles=viewportLod(positions,index);
    const edges=triangles&&wire?viewportEdges(triangles,positions.length/3):null;
    self.postMessage({triangles,edges},[triangles,edges].filter(Boolean).map(a=>a.buffer));
  }catch{self.postMessage({});}
};
