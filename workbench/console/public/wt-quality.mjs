// Decode only the native colour level. No canvas alpha conversion or image scaling.
export function inspectDDS(engine,[w,h],bytes,name=''){
  if(/_(?:n|normal|nrm|ao|mask)\.dds$/i.test(name))throw Error('所选文件是数据贴图，请改选颜色 DDS');
  const invalid=()=>{throw Error('请选择本纹理集导出的 BGRA8 或 BC3 颜色 DDS');};
  if(bytes.length<128)invalid();
  const view=new DataView(bytes.buffer,bytes.byteOffset,128),u=i=>view.getUint32(i,true);
  if(u(0)!==0x20534444||u(4)!==124||u(76)!==32||u(112)!==0)invalid();
  if(u(16)!==w||u(12)!==h)throw Error('DDS 尺寸不符，需要 '+w+' × '+h);
  const bc3=u(84)===0x35545844&&u(80)===4;
  if(!bc3&&(u(80)!==65||u(84)||u(88)!==32||u(92)!==0xff0000||u(96)!==65280||u(100)!==255||u(104)!==0xff000000||u(20)!==4*w))invalid();
  const len=bc3?Math.ceil(w/4)*Math.ceil(h/4)*16:w*h*4;
  if(bytes.length<128+len)invalid();
  const image=engine.assist_image(w,h),ptr=bc3?engine.assist_buffer(len/4):image;
  if(!image||!ptr||!engine.assist_edges)throw Error('请更新涂装助手内核');
  try{
    new Uint8Array(engine.memory.buffer,ptr,len).set(bytes.subarray(128,128+len));
    const mark=engine.assist_edges(bc3);
    if(!mark)invalid();
    const mem=engine.memory.buffer;
    return {rgba:new Uint8Array(mem,image,4*w*h).slice(),marks:new Uint8Array(mem,mark,w*h).slice()};
  }finally{engine.assist_image(0,0);}
}

// Quantify the weakest direction in a visible footprint, irrespective of camera zoom.
export function densityMap({ids,density,behind},rgba,mm){
  let visible=0,low=0,marginal=0;
  for(let i=0;i<ids.length;i++){
    if(!ids[i])continue;
    const samples=density[i]*mm/1000;
    if(!behind[i]){
      visible++;
      if(samples<2)low++;else if(samples<3)marginal++;
    }
    if(rgba){
      const tint=behind[i]?[62,62,68]:samples<2?[226,66,82]:samples<3?[244,175,44]:[36,184,159];
      for(let k=0;k<3;k++)rgba[4*i+k]=tint[k]*.8+rgba[4*i+k]*.2;
    }
  }
  return {visible,low,marginal};
}

// Count local clusters on the receiver, never the number of UV seam pairs.
// Keep only evidence visible away from hard structure and hidden hardware.
export function reviewDDS(frame,dds,w,h,marked=true){
  const {ids,texels,behind,risk}=frame,n=w*h;
  const rgba=new Uint8ClampedArray(4*n),flags=new Uint8Array(n);
  const colors=[[195,102,255],[54,180,255],[255,156,49]];
  for(let i=0;i<n;i++){
    const t=texels[i];
    if(!ids[i]||t>=dds.marks.length)continue;
    const light=behind[i] ? .25 : 1;
    for(let j=0;j<3;j++)rgba[i*4+j]=dds.rgba[t*4+j]*light;
    rgba[i*4+3]=255;
    if(!behind[i]&&!(risk[i]&31))flags[i]=dds.marks[t];
  }
  const queue=new Uint32Array(n),counts=[0,0,0],peaks=[];
  for(let i=0;i<n;i++){
    for(let k=0;flags[i]&&k<3;k++){
      const bit=1<<k;
      if(!(flags[i]&bit))continue;
      let first=0,last=1,different=false;
      queue[0]=i;flags[i]&=~bit;
      while(first<last){
        const p=queue[first++],x=p%w;
        if(texels[p]!==texels[i])different=true;
        for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){
          const j=p+dy*w+dx;
          if(x+dx<0||x+dx>=w||!(flags[j]&bit)||ids[i]!==ids[j])continue;
          flags[j]&=~bit;queue[last++]=j;
        }
      }
      if(last<4||!different)continue;
      counts[k]++;
      if(!peaks[k]||last>peaks[k].pixels)peaks[k]={pixels:last,at:queue[last>>1],id:ids[i]-1};
      if(marked)for(let j=0;j<last;j++)rgba.set(colors[k],4*queue[j]);
    }
  }
  return {rgba,objects:ids,pixels:0,counts,peaks};
}
