// A single lazy, isolated viewport per composition. Use the same Rust pose
// evaluator, PBR maps and capture path as the 3D animation editor.
import {createViewport} from './viewport3d.mjs';
import {liveMotion,sampleAnimation} from './paint-delivery-options.mjs';
import {resolveMotion} from './animation-session.mjs';
import {animationPaintRequest,readAnimationPaint,prepareSequencePaint,sequenceResolution} from './sequence-paint.mjs';
import {packCamera} from './animation-view.mjs';

export function compositionViewport(documentState){
  const host=document.createElement('div'),canvas=document.createElement('canvas');
  host.style.cssText='position:fixed;left:-2000px;top:0;width:960px;height:540px;visibility:hidden;pointer-events:none';
  host.inert=true;
  document.body.append(host);
  const controller=new AbortController(),{signal}=controller;
  let problem,ready,capture,motion,initialCamera,fit,paintKey='',lastPose,materialSize=0,paintSize=0;
  const view=createViewport({host,localUI:true,onStatus:(s,kind)=>{if(kind==='error')problem=s;}});
  const {paint}=documentState();
  const clip=paint.animation&&resolveMotion(paint.animation,paint);
  async function prepare(){
    const doc=documentState();
    await view.loadProject(doc);
    signal.throwIfAborted();
    if(host.dataset.state!=='ready')throw Error(problem||'无法载入三维场景');
    if(clip?.simulation)await view.prepareSimulation(clip);
    initialCamera=view.readCamera();
  }
  async function loadMaterials(size){
    const doc=documentState();
    await prepareSequencePaint(view,doc,size,signal);
    materialSize=size;paintKey='';lastPose=null;
  }
  async function draw({shot,source},width,height,quality){
    await (ready??=prepare());
    signal.throwIfAborted();
    if(!capture||width!==canvas.width||height!==canvas.height){
      capture?.close();capture=null;
      canvas.width=width;canvas.height=height;
      fit=view.fittedCamera(initialCamera,width,height);
      capture=view.beginAnimationExport(width,height,{},()=>signal.aborted);
      lastPose=null;
    }
    // Upgrade once per scene, not once per frame. Keep the high-resolution
    // maps for subsequent captures until this viewport is released.
    const doc=documentState();
    const size=quality?sequenceResolution(doc,width,height,false,view):512;
    if(materialSize<size){
      await loadMaterials(size);
      signal.throwIfAborted();
    }
    const at=clip?Math.max(clip.start,Math.min(clip.end,source)):0;
    // Cuts share this scene's immutable clip, even when a dissolve seeks
    // back to the preceding shot. Keep one bounded Rust sampler per view.
    if(clip)motion??=liveMotion(clip);
    let pose=clip?motion.sample(at,null,true)??sampleAnimation(clip,at):[];
    const id=shot.bookmark;
    if(id||!pose.some(t=>t.kind==='camera')){
      const camera=id==='fit'?fit:id&&id!=='main'?paint.renderBookmarks?.find(b=>b.id===id)?.camera:
        paint.renderCamera??(!id&&fit);
      if(!camera)throw Error('镜头「'+shot.name+'」的摄像机不可用，请重新选择机位');
      pose=pose.filter(t=>t.kind!=='camera');
      pose.push({kind:'camera',target:'view',values:packCamera(camera)});
    }
    const signature=JSON.stringify(clip?.simulation||doc.paint.renderLighting?.world?.ocean?[at,pose]:pose);
    // Scrubbing can replace the animated map with a preview-sized bake even
    // after the base materials were upgraded. Reuse only sufficient detail.
    const side=quality&&pose.some(t=>t.kind==='opacity')?sequenceResolution(doc,width,height,true,view):512;
    if(lastPose===signature&&side<=paintSize)return canvas;
    const operations=pose.filter(t=>t.kind==='opacity').map(t=>({id:t.target,opacity:t.values[0]}));
    const body=operations.length?animationPaintRequest(doc,side,operations):'';
    if(body!==paintKey){
      const pixels=body?await readAnimationPaint(doc.id,body,side,signal):null;
      signal.throwIfAborted();
      view.setAnimationPaint(pixels,side);paintKey=body;
    }
    view.animationFrame(pose,false,clip,at);
    await capture.draw(canvas);
    lastPose=signature;paintSize=side;
    return canvas;
  }
  return {draw,dispose(){
    controller.abort();motion?.close();capture?.close();view.dispose();host.remove();
  }};
}
