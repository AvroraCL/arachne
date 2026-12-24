import {inspectSurface} from './wt-surface-check.mjs';

// Screen-space clearance around visible silhouettes, depth steps, UV jumps and occluders.
// The radius is measured in pixels of the orthographic preview, never in UV pixels.
export function riskField(w,h,{ids,depth,behind,texels},stride,radius=6){
  const n=w*h,risk=new Uint8Array(n);
  const edge=(i,j)=>ids[i]!==ids[j]||Math.abs(depth[i]-depth[j])>.012||
    Math.abs(texels[i]%stride-texels[j]%stride)>32||
    Math.abs(Math.floor(texels[i]/stride)-Math.floor(texels[j]/stride))>32;
  for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i++){
    if(!ids[i]||behind[i])risk[i]=1;
    if(x&&edge(i,i-1))risk[i]=risk[i-1]=1;
    if(y&&edge(i,i-w))risk[i]=risk[i-w]=1;
  }
  const tmp=new Uint8Array(n);
  for(let y=0;y<h;y++){
    let sum=0;
    for(let x=-radius;x<w;x++){
      if(x+radius<w)sum+=risk[y*w+x+radius];
      if(x>radius)sum-=risk[y*w+x-radius-1];
      if(x>=0)tmp[y*w+x]=+(sum>0);
    }
  }
  for(let x=0;x<w;x++){
    let sum=0;
    for(let y=-radius;y<h;y++){
      if(y+radius<h)sum+=tmp[(y+radius)*w+x];
      if(y>radius)sum-=tmp[(y-radius-1)*w+x];
      if(y>=0)risk[y*w+x]=+(sum>0);
    }
  }
  return risk;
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
  return {...inspectSurface(w,h,ids,depth,behind,alpha,rgba,rgba?2:0),coarse,stairs};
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
