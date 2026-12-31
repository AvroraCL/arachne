import {useTraceHistory,traceScale} from './trace-temporal.mjs';
import {createViewport} from './viewport3d.mjs';
import {animationFrames,liveMotion,motionWindow} from './paint-delivery-options.mjs';
import {exportFrames,download} from './animation-export.mjs';
import {createExposure} from './uv-selection-geometry.mjs';
import {resolveMotion,resetExposure} from './animation-session.mjs';
import {animationPaintRequest,readAnimationPaint,prepareSequencePaint,sequenceResolution} from './sequence-paint.mjs';
import {packCamera} from './animation-view.mjs';
import {framePlan} from './animation-edit.mjs';
import {filmAudioPlan,soundtrack} from './animation-audio.mjs';

function frameCache(simulation){
  return {
    async read(n){
      const raw=await window.readFrame(n,simulation);
      return raw?(await fetch('data:image/png;base64,'+raw)).blob():null;
    },
    async save(n,png){
      const reader=new FileReader();
      const data=await new Promise((ok,fail)=>{
        reader.onload=()=>ok(reader.result);
        reader.onerror=()=>fail(reader.error);
        reader.readAsDataURL(png);
      });
      await window.storeFrame(n,data.split(',')[1],simulation);
    }
  };
}

async function sheet({width,height,shots,compare},draw){
  const cols=Math.ceil(Math.sqrt(shots.length)),rows=Math.ceil(shots.length/cols);
  const canvas=document.createElement('canvas'),grid=document.createElement('canvas');
  const w=cols*width,h=rows*height;
  if(Math.max(w*(compare?2:1),h)>16384||w*h*(compare?2:1)>67108864)throw Error('对照图过大，请减小单帧分辨率');
  canvas.width=width;canvas.height=height;grid.width=w*(compare?2:1);grid.height=h;
  const ctx=grid.getContext('2d');
  if(compare){
    const image=new Image();image.src=compare;await image.decode();
    if(image.naturalWidth!==w||image.naturalHeight!==h)throw Error('对照图尺寸与新图不一致');
    ctx.drawImage(image,0,0);
  }
  for(const [i,{frame,camera}] of shots.entries()){
    await draw(frame,canvas,camera);
    ctx.drawImage(canvas,(compare?w:0)+i%cols*width,Math.floor(i/cols)*height);
  }
  const png=await new Promise(r=>grid.toBlob(r));
  if(!png)throw Error('PNG 编码失败');
  download(png,'views.png');
}

export async function renderFilm(job){
  const {project,revision,width,height,options,shots,type}=job;
  const res=await fetch('/api/projects/'+encodeURIComponent(project));
  if(!res.ok)throw Error('无法读取工程');
  const doc=await res.json(),clip=doc.paint.animation;
  if(doc.revision!==revision)throw Error('工程修订已变化');
  if(!clip)throw Error('工程还没有动画');
  const movie=type!=='png',range=movie?framePlan(clip,options):null,count=movie?range.count:shots.length;
  if(!movie){
    const invalid=shots.findIndex(({frame})=>!Number.isInteger(frame)||frame<clip.start||frame>clip.end);
    if(invalid>=0)throw Error('第 '+(invalid+1)+' 项帧号超出动画范围 '+clip.start+'..'+clip.end);
  }
  const plan=movie?filmAudioPlan(clip,range,job.audio):null;
  const player=plan?.tracks.length?soundtrack(()=>project):null;
  const audio=movie?{mixed:0,skippedLocal:plan.skippedLocal}:undefined;
  const host=document.createElement('div');
  host.style.cssText='position:fixed;inset:0';document.body.append(host);
  let loadError;
  const view=createViewport({host,localUI:true,onStatus(message,kind){
    if(kind==='error')loadError=message;
  }});
  let capture,exposure,sampler;
  try{
    await view.loadProject(doc);
    if(host.dataset.state!=='ready'){
      if(/creating WebGL context/i.test(loadError))
        throw Error('无法启动 WebGL 2 渲染，请检查显卡驱动或渲染组件。'+loadError);
      throw Error(loadError||host.innerText||'模型加载失败');
    }
    capture=view.beginAnimationExport(width,height,options,()=>false);
    const motion=resolveMotion(clip,doc.paint);
    const fallback=packCamera(doc.paint.renderCamera||view.readCamera());
    const paintSize=sequenceResolution(doc,width,height,false,view);
    const dynamicSize=sequenceResolution(doc,width,height,true,view);
    const cuts=motion.markers.filter(m=>m.camera);
    if(movie&&options.temporal&&!useTraceHistory(options))exposure=createExposure(width,height,false,true);
    let previous,previousCamera,paintKey,prepared=false;
    const varying=movie?count>1:shots.some(s=>s.frame!==shots[0].frame);    let drawn=0,drawMs=0,sampled,basePose,windowAt;
    const draw=async(n,canvas,override)=>{
      const started=performance.now(),{step=1}=options;
      // Only uncached frames reach draw. Keep one bounded sampler across
      // sparse requests, including backwards jumps on contact sheets.
      if(n!==sampled){
        windowAt??=motionWindow(motion);
        if(varying)sampler??=liveMotion(motion,windowAt);
        basePose=sampler?.sample(n,null,movie)??animationFrames(windowAt(n),n,1)[0];
        sampled=n;
      }
      let pose=basePose;
      if(override!==undefined){
        if(!Array.isArray(override)||override.length!==12||!override.every(Number.isFinite)||override[9]<=0||override[9]>=180||
            ![0,1].includes(override[11])||override[10]<=0)throw Error('camera 需要有效的 12 个数字');
        pose=[...pose.filter(p=>p.kind!=='camera'),{kind:'camera',target:'view',values:override}];
      }
      if(!pose.some(item=>item.kind==='camera'))pose=[...pose,{kind:'camera',target:'view',values:fallback}];
      // Resume can skip the entire range. Never bake on a cache hit.
      if(!prepared){
        if(clip.simulation){
          const {loadRenderExtension}=await import('./extension-center.mjs');
          await loadRenderExtension('physics');
          await view.prepareSimulation(clip);
        }
        await prepareSequencePaint(view,doc,paintSize);
        prepared=true;
      }
      view.animationFrame(pose,false,clip,n);
      const opacity=pose.filter(t=>t.kind==='opacity').map(t=>({id:t.target,opacity:t.values[0]}));
      const request=opacity.length?animationPaintRequest(doc,dynamicSize,opacity):null;
      if(request!==paintKey){
        if(request)view.setAnimationPaint(await readAnimationPaint(project,request,dynamicSize),dynamicSize);
        else if(paintKey)view.setAnimationPaint(null);
        paintKey=request;
      }
      const ctx=exposure&&canvas.getContext('2d',{willReadFrequently:true});
      const camera=pose.find(t=>t.kind==='camera')?.values;
      const reset=resetExposure(cuts,previous,n,step,previousCamera,camera);
      await capture.draw(canvas,options.samples,!movie||reset);
      previousCamera=camera;
      previous=n;
      if(ctx){
        const image=ctx.getImageData(0,0,width,height);
        exposure.finish(image.data,options.temporal,reset);
        ctx.putImageData(image,0,0);
      }
      drawn++;drawMs+=performance.now()-started;
    };
    const started=performance.now();
    if(movie){
      const mixer=player&&{async mix(_,start,fps,samples,cancelled){
        const layers=await player.mix(plan.tracks,start,fps,samples,cancelled);
        if(layers.length!==plan.tracks.length)throw Error('音轨长度与源文件不符，请重新关联音频');
        audio.mixed=layers.length;
        return layers;
      }};
      await exportFrames({type,width,height,clip,draw,audio:mixer,progress(){},cancelled:()=>false,
        options:{...options,sound:!!player},cache:options.resume?frameCache(!!clip.simulation):null});
    }else await sheet(job,draw);
    const maps=capture.textureSampling();
    const textures=maps?.sources.length?{maps:maps.sources.length,atlas:maps.atlas,pages:maps.pages,uploads:maps.uploads,reduced:maps.reduced}:undefined;
    const scale=traceScale(options);
    const reconstruction=scale<1?{mode:options.upscale,source:[Math.floor(width*scale),Math.floor(height*scale)]}:undefined;
    return {width,height,count,drawn,textures,audio,reconstruction,neural:capture.neuralReport(),reused:count-drawn,drawMs:Math.round(drawMs),exportMs:Math.round(performance.now()-started)};
  }finally{sampler?.close();player?.dispose();exposure?.dispose();capture?.close();view.dispose();host.remove();}
}
