// Install the listener before the kernel's top-level await. The first 512
// preview can arrive before a cold worker finishes compiling WebAssembly.
const core=import('./material-preflight.mjs');
let rows;
async function showGuards({id,guards},pixels,side){
  if(side!==4096||!guards.length)return;
  const canvas=new OffscreenCanvas(side,64),ctx=canvas.getContext('2d',{willReadFrequently:true});
  for(const asset of new Set(guards)){
    const response=await fetch('/api/projects/'+encodeURIComponent(id)+'/paint/assets/'+encodeURIComponent(asset));
    if(!response.ok)throw Error('无法读取连通块保护蒙版');
    const bitmap=await createImageBitmap(await response.blob());
    try{
      if(bitmap.width!==side||bitmap.height!==side)continue;
      for(let y=0;y<side;y+=64){
        ctx.drawImage(bitmap,0,-y);
        const {data}=ctx.getImageData(0,0,side,64);
        for(let i=0,k=y*side;i<data.length;i+=4,k++){
          if(!pixels[k]&&!data[i])pixels[k]=2;
        }
      }
    }finally{bitmap.close();}
  }
}
self.onmessage=async({data})=>{
  try{
    const {analyzeFootprint}=await core;
    rows=data.rows??rows;
    const {pixels,side,plan}=data,{metrics,creases,shared}=analyzeFootprint(rows,pixels,side,plan);
    await showGuards(plan,pixels,side);
    self.postMessage({pixels,side,metrics,creases,shared},[pixels.buffer,metrics.buffer,creases.buffer,shared.buffer]);
  }catch(e){self.postMessage({error:e.message});}
};
