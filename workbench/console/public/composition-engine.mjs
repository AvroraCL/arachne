import {exportFrames,download} from './animation-export.mjs';
import {soundtrack} from './animation-audio.mjs';
import {duration,keyTime,layout,sampleKeys,sceneSource,sourceRange,validateComposition} from './composition-project.mjs';

const fontStacks={
  sans:"'Sarasa UI SC','Source Han Sans SC',system-ui,sans-serif",
  serif:"'Source Han Serif SC','Songti SC',Georgia,serif",
  mono:"'IBM Plex Mono',ui-monospace,SFMono-Regular,monospace"
};
const smooth=t=>t<=0?0:t>=1?1:t*t*(3-2*t);

function textLayout(ctx,item,w,h){
  const size=Math.max(10,Math.round(Math.min(w,h)*(item.fontSize??.08)));
  const family=fontStacks[item.font]??fontStacks.sans;
  ctx.font=`600 ${size}px ${family}`;
  const lines=(item.text||'').split(/\r?\n/);
  const lineHeight=size*1.28;
  const maxWidth=w*.92;
  let width=0;
  for(const line of lines)width=Math.max(width,Math.min(maxWidth,ctx.measureText(line||' ').width));
  const height=Math.max(lineHeight,lines.length*lineHeight);
  const padX=item.boxOpacity>0?size*.45:size*.18;
  const padY=item.boxOpacity>0?size*.26:size*.12;
  return {size,family,lines,lineHeight,maxWidth,width:Math.max(size*.6,width),height,padX,padY};
}

function roundedRect(ctx,x,y,w,h,r){
  const radius=Math.min(r,w/2,h/2);
  ctx.beginPath();
  ctx.moveTo(x+radius,y);
  ctx.arcTo(x+w,y,x+w,y+h,radius);
  ctx.arcTo(x+w,y+h,x,y+h,radius);
  ctx.arcTo(x,y+h,x,y,radius);
  ctx.arcTo(x,y,x+w,y,radius);
  ctx.closePath();
}

export function measureLayerBox(ctx,item,frame,w,h,bitmap,format={width:w,height:h}){
  const local=item.scene?0:frame-item.start;
  const p=sampleKeys(item,local);
  let baseW=w,baseH=h;
  if(bitmap){
    const scale=Math.min(w/bitmap.width,h/bitmap.height);
    baseW=bitmap.width*scale;baseH=bitmap.height*scale;
  }else if(!item.scene){
    const layoutInfo=textLayout(ctx,item,format.width,format.height);
    baseW=(layoutInfo.width+layoutInfo.padX*2)*w/format.width;
    baseH=(layoutInfo.height+layoutInfo.padY*2)*h/format.height;
  }
  return {
    cx:w*(.5+p.x),cy:h*(.5+p.y),
    width:baseW*p.scale,height:baseH*p.scale,
    rotation:p.rotation,scale:p.scale,x:p.x,y:p.y
  };
}

function drawLayer(ctx,item,frame,bitmap,extraAlpha=1,format=ctx.canvas){
  if(item.hidden||frame<item.start||frame>item.end||extraAlpha<=0)return;
  // Lay out captions once in output pixels. A reduced preview must scale the
  // result, including minimum font sizes, strokes and rounded corners.
  const {width:w,height:h}=bitmap?ctx.canvas:format;
  const sx=ctx.canvas.width/w,sy=ctx.canvas.height/h;
  const local=frame-item.start,p=sampleKeys(item,local);
  const [from,to]=item.maskRange??[0,1];
  const progress=Math.max(0,Math.min(1,from+(to-from)*(local+1)/(item.end-item.start+1)));
  ctx.save();
  ctx.globalCompositeOperation=item.blend==='normal'?'source-over':item.blend;
  ctx.globalAlpha=Math.max(0,Math.min(1,p.opacity*extraAlpha));
  if(sx!==1||sy!==1)ctx.scale(sx,sy);
  ctx.translate(w*(.5+p.x),h*(.5+p.y));
  ctx.rotate(p.rotation*Math.PI/180);
  ctx.scale(p.scale,p.scale);
  if(item.mask!=='none'){
    ctx.beginPath();
    if(item.mask==='circle')ctx.arc(0,0,Math.hypot(w,h)*.5*progress,0,Math.PI*2);
    else ctx.rect(-w/2,-h/2,w*progress,h);
    ctx.clip();
  }
  if(bitmap){
    const scale=Math.min(w/bitmap.width,h/bitmap.height);
    const width=bitmap.width*scale,height=bitmap.height*scale;
    ctx.drawImage(bitmap,-width/2,-height/2,width,height);
  }else{
    const info=textLayout(ctx,item,w,h);
    const boxW=info.width+info.padX*2,boxH=info.height+info.padY*2;
    if(item.boxOpacity>0){
      ctx.save();
      ctx.globalAlpha*=item.boxOpacity;
      ctx.fillStyle=item.boxColor||'#000000';
      roundedRect(ctx,-boxW/2,-boxH/2,boxW,boxH,Math.max(4,info.size*.22));
      ctx.fill();
      ctx.restore();
    }
    const align=item.align||'center';
    ctx.font=`600 ${info.size}px ${info.family}`;
    ctx.textBaseline='middle';
    ctx.textAlign=align;
    const anchorX=align==='left'?-info.width/2:align==='right'?info.width/2:0;
    const startY=-((info.lines.length-1)*info.lineHeight)/2;
    if(item.shadow){
      ctx.shadowColor='rgba(0,0,0,0.72)';
      // Canvas shadow offsets and blur ignore the current transform.
      ctx.shadowBlur=Math.max(4,info.size*.22)*Math.min(sx,sy);
      ctx.shadowOffsetX=0;
      ctx.shadowOffsetY=Math.max(2,info.size*.08)*sy;
    }
    for(let i=0;i<info.lines.length;i++){
      const line=info.lines[i],y=startY+i*info.lineHeight;
      if(item.strokeWidth>0){
        ctx.save();
        ctx.shadowColor='transparent';
        ctx.strokeStyle=item.strokeColor||'#000000';
        ctx.lineWidth=Math.max(1,info.size*item.strokeWidth);
        ctx.lineJoin='round';
        ctx.strokeText(line,anchorX,y,info.maxWidth);
        ctx.restore();
      }
      ctx.fillStyle=item.color;
      ctx.fillText(line,anchorX,y,info.maxWidth);
    }
  }
  ctx.restore();
}

// A split does not shorten the incoming or outgoing transition. Recombine
// only contiguous pieces that still share the source, timing and transform.
function continuesScene(left,right){
  const a=left.shot,b=right.shot;
  if(!a.splitGroup||a.splitGroup!==b.splitGroup||a.hidden||b.hidden||(b.transition??'cut')!=='cut')return false;
  if(Math.abs(sourceRange(a)[1]-sourceRange(b)[0])>1e-8||Math.abs(left.rate-right.rate)>1e-8||
     Math.abs(keyTime(a,a.duration)-keyTime(b,0))>1e-8||a.keyStep!==b.keyStep)return false;
  for(const key of ['start','end','bookmark','x','y','scale','rotation','opacity','linear'])if(a[key]!==b[key])return false;
  return a.keys.length===b.keys.length&&(!a.keys.length||JSON.stringify(a.keys)===JSON.stringify(b.keys));
}
function transitionSpan(cuts,index){
  let first=index,last=index;
  while(first>0&&continuesScene(cuts[first-1],cuts[first]))first--;
  while(last+1<cuts.length&&continuesScene(cuts[last],cuts[last+1]))last++;
  const start=cuts[first].start,end=cuts[last].end;
  return {first,last,start,end,half:Math.max(1,Math.floor((end-start+1)/2))};
}

export async function createComposition(project,assets,documentState){
  validateComposition(project,assets);
  const bitmaps=new Map(),audio=soundtrack();
  let renderer,track,viewport,generation=0;
  function releaseScene(){
    generation++;viewport?.dispose();viewport=null;
  }
  const dispose=()=>{
    releaseScene();
    renderer?.dispose();audio.dispose();
    for(const bitmap of bitmaps.values())bitmap.close();
    bitmaps.clear();
  };
  async function loadImage(name){
    if(!bitmaps.has(name))bitmaps.set(name,await createImageBitmap(new Blob([assets[name]])));
  }
  async function music(bytes,name){
    if(!bytes){track=undefined;return;}
    track=await audio.load(new File([bytes],name),0,{embedded:true});
  }
  try{
    if(project.profile==='interlace'){
      const {interlaceRenderer}=await import('./interlace-renderer.mjs');
      renderer=await interlaceRenderer(assets);
      if(project.typeset)await renderer.updateTitle(project.titles);
    }
    for(const item of project.layers)if(item.asset)await loadImage(item.asset);
    if(assets.music)await music(assets.music,project.sound);
  }catch(error){dispose();throw error;}
  async function ensureViewport(){
    const ticket=generation;
    if(!viewport){
      const {compositionViewport}=await import('./composition-viewport.mjs');
      if(ticket!==generation)throw Error('场景已切换');
      viewport=compositionViewport(documentState);
    }
    return ticket;
  }
  async function sampleSceneImage(cut,w,h,quality){
    const ticket=await ensureViewport();
    let img;
    try{img=await viewport.draw(cut,w,h,quality);}
    catch(e){if(ticket===generation)releaseScene();throw e;}
    if(ticket!==generation)throw Error('场景已切换');
    return img;
  }
  let blendCanvas;
  async function draw(frame,canvas,quality=false){
    const w=canvas.width,h=canvas.height,ctx=canvas.getContext('2d',{alpha:false});
    const cuts=!renderer?layout(project):[];
    const cutIndex=cuts.findIndex(c=>frame>=c.start&&frame<=c.end);
    const cut=cutIndex>=0&&cuts[cutIndex].shot.scene?{
      ...cuts[cutIndex],
      source:sceneSource(cuts[cutIndex],frame)
    }:null;
    let image,prevImage,prevCut,blendAlpha=1,fadeAlpha=1;
    if(cut&&!cut.shot.hidden){
      const group=transitionSpan(cuts,cutIndex),incoming=cuts[group.first].shot;
      const local=frame-group.start;
      const trans=incoming.transition||'cut';
      const transFrames=incoming.transitionFrames??18;
      if(trans==='dissolve'&&group.first>0){
        prevCut=cuts[group.first-1];
        const span=Math.min(transFrames,group.half,transitionSpan(cuts,group.first-1).half);
        if(local<span&&prevCut.shot.scene&&!prevCut.shot.hidden){
          // Hold the last output sample. The source range ends at an exclusive boundary.
          const prevSample={...prevCut,source:sceneSource(prevCut,prevCut.end)};
          const outImg=await sampleSceneImage(prevSample,w,h,quality);
          blendCanvas??=document.createElement('canvas');
          if(blendCanvas.width!==w||blendCanvas.height!==h){blendCanvas.width=w;blendCanvas.height=h;}
          blendCanvas.getContext('2d',{alpha:false}).drawImage(outImg,0,0,w,h);
          prevImage=blendCanvas;
          blendAlpha=smooth((local+1)/(span+1));
        }
      }else if(trans==='fade'){
        const span=Math.min(transFrames,group.half);
        if(local<span)fadeAlpha=Math.min(fadeAlpha,smooth((local+1)/(span+1)));
      }
      const next=cuts[group.last+1]?.shot;
      if(next?.transition==='fade'){
        const nextSpan=Math.min(next.transitionFrames??18,group.half);
        const rem=group.end-frame;
        if(rem<nextSpan)fadeAlpha=Math.min(fadeAlpha,smooth((rem+1)/(nextSpan+1)));
      }
      image=await sampleSceneImage(cut,w,h,quality);
    }
    if(renderer)ctx.drawImage(renderer.render(project,frame,w,h,quality),0,0);
    else{ctx.fillStyle=project.background;ctx.fillRect(0,0,w,h);}
    if(prevImage){
      drawLayer(ctx,{...prevCut.shot,start:prevCut.start,end:prevCut.end,blend:'normal',mask:'none'},prevCut.end,prevImage,1);
    }
    if(image){
      const layer={...cut.shot,start:cut.start,end:cut.end,blend:'normal',mask:'none'};
      const pose=prevImage&&sampleKeys(layer,frame-cut.start);
      if(pose&&(pose.x||pose.y||pose.rotation||pose.scale<1||pose.opacity<1)){
        // Dissolve the full incoming frame, including its exposed background.
        // The outgoing copy has already been drawn, so reuse its buffer.
        const next=blendCanvas.getContext('2d');
        next.fillStyle=project.background;next.fillRect(0,0,w,h);
        drawLayer(next,layer,frame,image,fadeAlpha);
        ctx.save();ctx.globalAlpha=blendAlpha;ctx.drawImage(blendCanvas,0,0);ctx.restore();
      }else drawLayer(ctx,layer,frame,image,blendAlpha*fadeAlpha);
    }
    for(const item of project.layers)drawLayer(ctx,item,frame,bitmaps.get(item.asset),1,project);
    return false;
  }
  const tracks=()=>track?[{...track,volume:project.volume}]:[];
  return {draw,dispose,music,releaseScene,
    measureLayer(ctx,item,frame,w,h){
      return measureLayerBox(ctx,item,frame,w,h,item.asset?bitmaps.get(item.asset):undefined,project);
    },
    async cover(frame){
      const canvas=document.createElement('canvas');
      canvas.width=project.width;canvas.height=project.height;
      await draw(frame,canvas,true);
      const image=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!image)throw Error('封面编码失败');
      download(image,'Arachne-cover-'+(frame+1)+'.png');
    },
    async syncImages(){
      if(!project.shots.length&&viewport)releaseScene();
      for(const [name,bitmap] of bitmaps)if(!assets[name]){
        bitmap.close();bitmaps.delete(name);
      }
      for(const layer of project.layers)if(layer.asset)await loadImage(layer.asset);
    },
    get audioFrames(){return track?Math.round(track.duration*project.fps):0;},
    get peaks(){return track?.peaks;},
    replace:(key,source)=>renderer.replace(key,source),
    updateTitle:()=>project.typeset?renderer.updateTitle(project.titles):renderer.replace('title',assets.title),
    play:(frame,began)=>audio.start(tracks(),frame,project.fps,began,duration(project)-1),
    stop:audio.stop,
    async exportVideo({start=0,end=duration(project)-1,type='mp4',bitrate,progress=()=>{},cancelled=()=>false}={}){
      const {width,height,fps}=project;
      validateComposition(project,assets);
      await exportFrames({type,width,height,clip:{start:0,end:duration(project)-1,fps,sounds:tracks()},
        draw:(frame,canvas)=>draw(frame,canvas,true),audio,progress,cancelled,options:{
          start,end,bitrate,credits:assets.license?new TextDecoder().decode(assets.license):undefined,sound:!!track&&project.volume>0
        }});
    }
  };
}
