// SPDX-License-Identifier: GPL-3.0-only
import {element,field} from './surface-addon.mjs';
import {activeExtension} from './extension-center.mjs';

// Retain only a user-approved File for this tab. Never serialize it into
// settings, exports or project data. Workers and pixels are per inspection.
let sessionModel;
window.addEventListener('arachne-extensions',()=>{
  if(!activeExtension('serial-ocr'))sessionModel=undefined;
});

export function mountOCR({ui,dialog,canvas,select,slots,paintMap}){
  const bar=element(dialog,'div','','wt-scan-controls wt-ocr');
  const file=element(bar,'input');
  file.type='file';file.hidden=true;file.accept='.onnx';
  const load=element(bar,'button','导入 OCR 模型');
  const link=element(bar,'a','下载模型');
  link.href='https://ocrs-models.s3-accelerate.amazonaws.com/text-recognition.onnx';
  link.target='_blank';link.rel='noopener noreferrer';
  const angle=field(bar,'顺时针 °',0,'number');
  angle.min=-360;angle.max=360;angle.parentElement.hidden=true;
  const result=element(bar,'output','仅在本机识别，不修改工程');
  const events=new AbortController(),opts={signal:events.signal};
  let worker,drag,baseline,ready=false,busy=false;
  function dispose(){
    events.abort();worker?.terminate();bar.remove();
    canvas.style.cursor='';canvas.style.touchAction='';
  }
  ui.signal.addEventListener('abort',dispose,{once:true,...opts});
  dialog.addEventListener('close',dispose,{once:true,...opts});
  window.addEventListener('arachne-extensions',()=>{if(!activeExtension('serial-ocr'))dispose();},opts);
  function working(value){
    busy=value;select.disabled=angle.disabled=load.disabled=value;
  }
  function finish(text){
    working(false);
    result.textContent=text;
  }
  const guide='点击编号或框选一行';
  load.onclick=()=>file.click();
  file.onchange=()=>{initialize(file.files[0]);file.value='';};
  function initialize(model){
    if(!model||busy)return;
    working(true);result.textContent='正在校验模型…';
    worker?.terminate();
    try{worker=new Worker('/serial-ocr-worker.mjs',{type:'module'});}
    catch{return finish('无法启动 OCR 插件');}
    worker.onerror=()=>{ready=false;angle.parentElement.hidden=true;load.hidden=link.hidden=false;finish('OCR 加载失败，请重新导入');};
    worker.onmessage=({data})=>{
      if(data.error){
        if(!ready)sessionModel=undefined;
        return finish(data.error);
      }
      if(data.ready){
        sessionModel=model;ready=true;load.hidden=link.hidden=true;angle.parentElement.hidden=false;
        canvas.style.cursor='crosshair';canvas.style.touchAction='none';
        return finish(guide);
      }
      try{ui.current();}catch(e){return finish(e.message);}
      if(data.inferred){
        return finish('OCR 候选　'+data.text+'　首字为残笔推断，原读数 '+data.raw+'，请复核');
      }
      if(data.text&&baseline&&baseline!==data.text){
        return finish('基础读数　'+baseline+'　OCR 候选　'+data.text+'　读数不同，请复核');
      }
      finish(data.text?'OCR 候选　'+data.text+(data.rechecked?'　两次复读一致，请核对原图':'　请核对原图'):'未读出编号，请重新框选');
    };
    worker.postMessage({file:model});
  }
  if(sessionModel)initialize(sessionModel);
  const xy=e=>{
    const r=canvas.getBoundingClientRect();
    return [(e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height].map(x=>Math.max(0,Math.min(1,x)));
  };
  function outline([l,t,r,b]){
    paintMap();
    const g=canvas.getContext('2d'),n=canvas.width;
    g.save();g.strokeStyle='#63cfff';g.lineWidth=2;g.strokeRect(l*n,t*n,(r-l)*n,(b-t)*n);g.restore();
  }
  select.addEventListener('change',()=>{if(ready){angle.value=0;finish(guide);}},opts);
  canvas.addEventListener('pointerdown',e=>{
    if(!ready||busy||drag||e.button!==0)return;
    canvas.setPointerCapture(e.pointerId);drag={id:e.pointerId,p:xy(e)};
  },opts);
  canvas.addEventListener('pointermove',e=>{if(drag?.id===e.pointerId)outline([...drag.p,...xy(e)]);},opts);
  canvas.addEventListener('pointercancel',()=>{drag=null;paintMap();},opts);
  canvas.addEventListener('pointerup',async e=>{
    if(drag?.id!==e.pointerId)return;
    const [x,y]=drag.p,[u,v]=xy(e),row=slots[select.selectedIndex];
    drag=null;baseline=null;
    let bounds=[Math.min(x,u),Math.min(y,v),Math.max(x,u),Math.max(y,v)];
    if(Math.hypot(u-x,v-y)*canvas.clientWidth<5){
      const label=row.labels.find(({bounds:[l,t,r,b]})=>x>=l&&x<=r&&y>=t&&y<=b);
      if(!label){paintMap();return finish(guide);}
      baseline=label.content||label.partial;
      bounds=label.bounds.map((q,i)=>Math.max(0,Math.min(1,q+(i<2?-4:4)/2048)));
      angle.value=label.rotation??0;
    }
    outline(bounds);
    working(true);result.textContent='正在本机识别…';
    try{
      await ui.verify();
      if(events.signal.aborted)return;
      worker.postMessage({id:ui.doc.id,revision:ui.doc.revision,slot:row.slot,bounds,baseline,angle:angle.valueAsNumber});
    }catch(e){finish(e.message);}
  },opts);
}
