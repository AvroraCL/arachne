// Load the local kernel only during explicit searches. Pass the corner
// layout, not the editor object graph, images, document, or rendering state.
self.onmessage=async({data:{layout,size,pins,keepPaint,independent,owners}})=>{
  try{
    const [{uvTopology},{stitchCandidates}]=await Promise.all([import('./uv-topology.mjs'),import('./uv-stitch.mjs')]);
    self.postMessage(stitchCandidates(uvTopology(layout),size,{pins,keepPaint,independent,owners}));
  }catch(e){self.postMessage({error:e.message});}
};
