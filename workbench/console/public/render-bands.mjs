// Both readback plans use strips dividing 128. Anchor bands at the first
// output row so a cropped EXR and its PNG never divide a strip differently.
export function renderBands({width,height,oidn},region){
  const y=region?.crop?region.pixels[1]:0,rows=region?.crop?region.output[1]:height;
  const step=Math.max(width,height)<=4096?height:Math.max(128,Math.floor(4194304/width/128)*128);
  const pad=oidn&&step<height?128:0;
  const size=Math.min(height,step+2*pad);
  const state={};
  return Array.from({length:Math.ceil(rows/step)},(_,i)=>{
    const start=y+i*step,end=Math.min(y+rows,start+step);
    const offset=Math.max(0,Math.min(height-size,start-pad));
    return {start,end,offset,size,height,y,state,last:end===y+rows};
  });
}

export function bandStrips(strips,band){
  if(!band||band.size===band.height)return strips;
  const {height,size,start,end,offset,y}=band;
  const result=[];
  for(const strip of strips){
    const r=strip.read;
    const row=strip.first==null?height-r[1]-r[3]:y+strip.first;
    if(row<start||row>=end)continue;
    if(!r){result.push(strip);continue;}
    const bottom=r[1]+offset+size-height;
    if(bottom<0||bottom+r[3]>size)throw Error('渲染分块超出范围');
    result.push({...strip,read:[r[0],bottom,r[2],r[3]]});
  }
  return result;
}
