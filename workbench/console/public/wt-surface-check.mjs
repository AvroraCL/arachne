// All counts refer to the current orthographic inspection plane, not UV islands.
// A break in depth or object ID is a hardware boundary, never a hole to fill.
export function inspectSurface(w,h,ids,depth,behind,alpha,rgba,mode,risk){
  const n=w*h,seen=new Uint8Array(n),queue=new Uint32Array(n),step=new Uint8Array(n);
  let ink=0,hidden=0,holes=0,islands=0,cuts=0,structural=0;
  const mark=(i,r,g,b)=>{rgba[4*i]=r;rgba[4*i+1]=g;rgba[4*i+2]=b;};
  function edge(i,j){
    if(ids[i]!==ids[j]||!risk&&Math.abs(depth[i]-depth[j])>.012)step[i]=step[j]=1;
  }
  for(let i=0;i<n;i++){
    if(risk?.[i]&(4|8))step[i]=1;
    if(i%w)edge(i,i-1);
    if(i>=w)edge(i,i-w);
    if(alpha[i]>=128){ink++;if(behind[i])hidden++;}
  }
  for(let i=0;i<n;i++){
    if(!ids[i])continue;
    if(mode===1){
      if(behind[i])mark(i,alpha[i]>=128?255:86,54,86);
      else if(step[i])mark(i,255,190,58);
    }
    if(seen[i])continue;
    const paint=alpha[i]>=128;
    let head=0,end=1,open=false,relief=false;
    queue[0]=i;seen[i]=1;
    while(head<end){
      const p=queue[head++];
      if(step[p])relief=true;
      if(p<w||p>=n-w||p%w===0||p%w===w-1){open=true;continue;}
      for(const q of [p-1,p+1,p-w,p+w]){
        if(!ids[q]){open=true;continue;}
        if(!seen[q]&&(alpha[q]>=128)===paint){seen[q]=1;queue[end++]=q;}
      }
    }
    if(open||end<4||end>(paint?Math.min(400,ink*.1):n*.03))continue;
    if(relief){structural++;continue;}
    if(paint)islands++;else holes++;
    if(mode===2)for(let k=0;k<end;k++)mark(queue[k],255,paint?193:77,paint?57:112);
  }
  // Long axis-aligned ends on smooth surfaces. Don't classify the viewport border.
  for(const stride of [1,w]){
    const length=stride===1?w:h,rows=stride===1?h:w;
    for(let row=0;row<rows-1;row++){
      let run=0,dir=0;
      for(let x=0;x<=length;x++){
        const i=stride===1?row*w+x:x*w+row,j=i+(stride===1?w:1);
        const diff=x<length&&ids[i]&&!step[i]&&!step[j]&&((alpha[i]>=128)!==(alpha[j]>=128))?
          (alpha[i]>=128?1:-1):0;
        if(diff!==dir){
          if(run>=32){
            cuts++;
            if(mode===2)for(let k=1;k<=run;k++)mark(i-k*stride,76,238,223);
          }
          dir=diff;run=0;
        }
        if(dir)run++;
      }
    }
  }
  return {ink,hidden,holes,islands,cuts,structural};
}
