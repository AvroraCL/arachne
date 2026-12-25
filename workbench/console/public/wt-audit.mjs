import {inspectSurface} from './wt-surface-check.mjs';

// wt_clearance.rs supplies a scale-aware bit field for the exact preview frame.
export const BLOCKED=1,BOUNDARY=2,STEP=4,FOLD=8,SEAM=16,PROTECTED=32,SHARED=64,MARGIN=128;

// A support can cut a decal even when its mask stops just short of the hardware.
// Require ink on the same receiver on both sides and relief above the chord.
// Disjoint runs mean the total work is linear; never join across the image border.
function gaps(w,h,frame,alpha,rgba){
  const {ids,depth,scale,behind,occlusionDepth=depth}=frame;
  const max=Math.floor(.12*scale);
  let cuts=0,peak=0;
  function line(start,stride,length){
    let last=-1;
    for(let x=0,i=start;x<length;x++,i+=stride){
      if(!ids[i]){last=-1;continue;}
      if(alpha[i]<128||behind[i])continue;
      const d=x-last;
      if(last>=0&&d>1&&d<=max){
        const begin=i-d*stride;
        if(ids[begin]===ids[i]&&Math.abs(depth[begin]-depth[i])<.042){
          const slope=(depth[i]-depth[begin])/d;
          let jump=.005,at=-1;
          for(let k=1;k<d;k++){
            const j=begin+k*stride,delta=occlusionDepth[j]-depth[begin]-k*slope;
            if(delta>jump){at=j;jump=delta;}
          }
          if(at>=0){
            cuts++;peak=Math.max(peak,jump);
            if(rgba)for(let k=1;k<d;k++){
              const j=(begin+k*stride)*4;
              rgba[j]=250;rgba[j+1]=120;rgba[j+2]=46;
            }
          }
        }
      }
      last=x;
    }
  }
  for(let y=0;y<h;y++)line(y*w,1,w);
  for(let x=0;x<w;x++)line(x,w,h);
  return {interruptedLines:cuts,peakMm:Math.round(peak*1000)};
}

export function placement(w,h,frame,alpha,rgba=null){
  const {risk,behind,scale}=frame;
  if(alpha.length!==w*h)throw Error('投影尺寸不匹配');
  if(!risk||risk.length!==w*h||!(scale>0))throw Error('缺少板面数据，请更新战雷计算内核');
  let danger=0,structure=0,uvRisk=0;
  for(let i=0;i<alpha.length;i++){
    if(alpha[i]<128)continue;
    const r=risk[i];
    if(r||behind[i])danger++;
    if(r&(STEP|FOLD|BOUNDARY))structure++;
    if(r&(SEAM|PROTECTED|SHARED))uvRisk++;
  }
  return {danger,structure,uvRisk,...gaps(w,h,frame,alpha,rgba)};
}

// Flag repeated full-contrast stairs on the original mask, not on its rasterized preview.
// Ignore isolated corners, axis-aligned edges and softened intermediate samples.
export function hardSteps(gray,w,h){
  const marks=new Uint8Array(w*h);
  for(let y=1;y<h-2;y++)for(let i=y*w+1;i<(y+1)*w-1;i++){
    if(Math.abs(gray[i]-gray[i-1])<242)continue;
    for(const d of [-1,1]){
      const j=i+w+d,k=j+w+d;
      if(i%w+d*2<=0||i%w+d*2>=w)continue;
      if((gray[i]-gray[i-1])*(gray[j]-gray[j-1])>61500&&
         (gray[i]-gray[i-1])*(gray[k]-gray[k-1])>61500){
        marks[i]=marks[j]=marks[k]=1;
      }
    }
  }
  return marks;
}

export function auditCrop(w,h,{ids,texels,under},gray){
  let x0=w,y0=h,x1=-1,y1=-1;
  for(let i=0;i<ids.length;i++){
    if(!ids[i]||!(gray[texels[i]]>=128||gray[under[i]]>=128))continue;
    const x=i%w,y=Math.floor(i/w);
    x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
  }
  if(x1<0)return null;
  const zoom=Math.min(12,w*.82/(x1-x0+1),h*.82/(y1-y0+1));
  return zoom>1.1?[(x1+x0+1)/2,(y1+y0+1)/2,zoom]:null;
}

export function auditLayer(w,h,frame,gray,steps,rgba=null,original=null,art=null){
  const {ids,depth,texels,under}=frame,behind=frame.behind.slice();
  const alpha=new Uint8Array(w*h);
  let coarse=0,stairs=0;
  for(let i=0;i<alpha.length;i++){
    if(!ids[i])continue;
    let t=texels[i];
    if(gray[t]<128&&under&&gray[under[i]]>=128){t=under[i];behind[i]=1;}
    const a=alpha[i]=gray[t];
    // Flag actual 3x3 magnification of the same texel, not the resolution label.
    const low=!behind[i]&&a>=128&&i%w>1&&i>=w*2&&t===texels[i-2]&&t===texels[i-2*w]&&
      ids[i]===ids[i-2]&&ids[i]===ids[i-2*w];
    if(low)coarse++;
    if(steps[t]&&!behind[i])stairs++;
    if(rgba){
      const tint=behind[i]&&a>=128?[243,60,82]:steps[t]?[185,108,255]:low?[60,158,250]:null;
      for(let j=0;j<3;j++){
        const color=60+((art?.[4*t+j]??200)-60)*a/255;
        if(original)original[4*i+j]=color;
        rgba[4*i+j]=tint?color*.43+tint[j]*.57:color;
      }
      if(original)original[i*4+3]=255;
      rgba[i*4+3]=255;
    }
  }
  return {...inspectSurface(w,h,ids,depth,behind,alpha,rgba,rgba?2:0,frame.risk),
    ...placement(w,h,{...frame,behind},alpha,rgba),coarse,stairs};
}
export function maskSources(doc){
  const stacks={...doc.paint.textureSets,[doc.source.material]:doc.paint},jobs=[];
  for(const [slot,stack] of Object.entries(stacks)){
    const layers=[],hidden=new Set();
    for(const l of stack.layers??[]){
      if(l.visible===false||l.opacity===0||hidden.has(l.parentId)){hidden.add(l.id);continue;}
      const decal=l.kind==='decal'&&l.space==='uv'&&!l.projector;
      if(!l.maskEnabled&&!decal)continue;
      const key=l.maskEnabled?l.mask:l.image,asset=doc.paint.assets[key];
      const [sx,sy]=l.uvScale??[1,1],edge=asset&&Math.max(asset.width,asset.height);
      const full=asset&&l.x===.5&&l.y===.5&&!l.rotation&&
        (l.maskEnabled?l.scale===1&&sx===1&&sy===1:
        Math.abs(asset.width*l.scale*sx-edge)<.001&&Math.abs(asset.height*l.scale*sy-edge)<.001);
      const color=l.maskEnabled?l.maps?.color:l.image;
      layers.push({name:l.name,asset:key,color,channel:l.maskEnabled?0:3,skip:full?'':'非全幅或已变换'});
    }
    if(layers.length)jobs.push({slot,layers});
  }
  return jobs;
}
