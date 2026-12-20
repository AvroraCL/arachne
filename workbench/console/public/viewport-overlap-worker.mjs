// No imports from the viewport scene. Only copies of visible positions/indices cross the boundary.
const kernel=import('./uv-selection-geometry.mjs');
self.onmessage=async({data:{parts,count}})=>{
  try{
    const {viewportOverlaps}=await kernel;
    const xyz=new Float64Array(count*9);
    let cursor=0;
    for(const {position,index,first,end,matrix:m} of parts){
      for(let i=first;i<end;i++){
        const j=3*(index?index[i]:i);
        const x=position[j],y=position[j+1],z=position[j+2];
        for(let k=0;k<3;k++)xyz[cursor++]=x*m[k]+y*m[k+4]+z*m[k+8]+m[k+12];
      }
    }
    const hits=viewportOverlaps(xyz);
    self.postMessage({hits},[hits.buffer]);
  }catch(error){self.postMessage({error:error.message});}
};
