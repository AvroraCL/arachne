import {element,field} from './surface-addon.mjs';
import {maskSources} from './wt-audit.mjs';
import {width,height,views} from './wt-assist-core.mjs';

import {protectionPlan} from './wt-protection-settings.mjs';
import {activeExtension} from './extension-center.mjs';

export function vehicleReport(ui,model){
  const {doc,box,signal}=ui,jobs=maskSources(doc);
  for(const rule of protectionPlan(doc,jobs,activeExtension('wt-protect'))){
    if(rule.model!==model)throw Error('保护规则与当前模型不匹配，请重新设置原图保护');
    jobs.find(j=>j.slot===rule.slot).protectedNames=rule.objects;
  }
  const dialog=element(box,'dialog','','wt-report');
  dialog.setAttribute('aria-label','全车质检');
  const worker=new Worker('/wt-assist-worker.mjs',{type:'module'});
  const head=element(dialog,'header','全车质检');
  const close=element(head,'button','停止并关闭');
  const main=element(dialog,'div','','wt-report-main');
  const left=element(main,'div'),right=element(main,'div');
  const progress=element(left,'strong','读取原始模型…'),list=element(left,'div','','wt-report-list');
  const title=element(right,'strong','逐层扫描六个正交视图');
  const canvas=element(right,'canvas');
  canvas.width=width;canvas.height=height;
  const tools=element(right,'div','','assist-row');
  const view=field(tools,'方向',views[0],views);
  const focus=field(tools,'聚焦图案',true,'checkbox');
  const marks=field(tools,'风险标记',true,'checkbox');
  const scale=element(tools,'span');
  const reset=element(tools,'button','返回概览');
  reset.type='button';reset.disabled=true;
  reset.onclick=()=>{focus.checked=false;inspect();};
  canvas.title='点击局部放大，按原模型重新检查';
  canvas.onclick=e=>{
    if(!current)return;
    const box=canvas.getBoundingClientRect();
    const [cx,cy,zoom]=current.crop??[width/2,height/2,1];
    const x=cx+width*((e.clientX-box.left)/box.width-.5)/zoom;
    const y=cy+height*((e.clientY-box.top)/box.height-.5)/zoom;
    focus.checked=false;
    inspect([Math.max(0,Math.min(width,x)),Math.max(0,Math.min(height,y)),Math.min(12,zoom*3)]);
  };
  let current;
  function display(){
    if(current)canvas.getContext('2d').putImageData(new ImageData(marks.checked?current.rgba:current.original,width,height),0,0);
  }
  marks.onchange=display;
  focus.onchange=()=>{if(active)inspect();};
  const detail=element(right,'p','扫描后选择图层，点击预览可局部放大复检。');
  element(right,'p','粉 · 空隙　黄 · 孤块　青 · 长切边　紫 · 硬锯齿　蓝 · 像素放大　红 · 遮挡　橙 · 疑似跨障断笔');
  element(dialog,'p','点击预览可放大复检。仅检查可见图层的原尺寸蒙版及全幅 UV 贴花透明度。按原始模型姿态估算，透明件按实体处理。结构边界及设计留白需人工复核。','wt-report-note');
  view.disabled=focus.disabled=marks.disabled=true;
  const rows=[],total=jobs.reduce((n,j)=>n+j.layers.length,0);
  let seq=0,done=0,skipped=0,active,closed=false;
  const dispose=()=>{
    if(closed)return;
    closed=true;worker.terminate();dialog.close();dialog.remove();
    signal.removeEventListener('abort',dispose);
  };
  close.onclick=dispose;dialog.oncancel=e=>{e.preventDefault();dispose();};
  signal.addEventListener('abort',dispose,{once:true});
  dialog.showModal();
  const send=detail=>worker.postMessage({type:'scan',seq:++seq,jobs,id:doc.id,model,detail});
  // Avoid promoting fully hidden rear faces just because the camera is close.
  const score=r=>r.ink===r.hidden?0:r.holes+r.islands+r.cuts+Math.min(45,r.interruptedLines)+
    Math.min(35,Math.sqrt(r.stairs+r.coarse))+Math.sqrt(Math.min(r.hidden,r.ink-r.hidden))/4;
  function inspect(crop=null){
    const {slot,index,name}=active;
    current=null;reset.disabled=true;scale.textContent='';
    title.textContent=slot+' · '+name;
    detail.textContent='正在定位…';
    canvas.getContext('2d').clearRect(0,0,width,height);
    send({slot,index,crop,view:view.selectedIndex,focus:focus.checked});
  }
  function select(row){
    active=row;view.disabled=focus.disabled=marks.disabled=false;
    for(const r of rows)r.button.setAttribute('aria-pressed',String(r===row));
    view.selectedIndex=row.worst.view;inspect();
  }
  view.onchange=()=>inspect();
  const summary=()=>progress.textContent='已检查 '+done+' / '+total+' 层　跳过 '+skipped+' 层';
  worker.onerror=()=>{progress.textContent='扫描中断，请重新检查';};
  worker.onmessage=({data})=>{
    if(closed||seq!==data.seq)return;
    const {row,error}=data;
    if(error){progress.textContent=error;return;}
    if(data.done){
      if(active)return;
      close.textContent='关闭';
      summary();
      rows.sort((a,b)=>score(b.worst)-score(a.worst));
      for(const r of rows){
        const b=r.button=element(list,'button');
        element(b,'small',r.slot+' · '+views[r.worst.view]+'概览');
        element(b,'span',r.name);
        const {holes,islands,cuts,hidden,stairs,coarse}=r.worst;
        element(b,'small','空隙 '+holes+'　孤块 '+islands+'　切边 '+cuts+(r.worst.interruptedLines?'　跨障':'')+(hidden?'　遮挡':'')+(stairs?'　锯齿':'')+(coarse?'　放大':''));
        b.onclick=()=>select(r);
      }
      if(rows.length)select(rows[0]);
      else detail.textContent='没有可以检查的原始蒙版或全幅 UV 贴花。';
      return;
    }
    if(active){
      if(row.skip){detail.textContent=row.skip;return;}
      current=row;reset.disabled=!row.crop;display();
      scale.textContent=(row.color?'原色':'蒙版')+'　'+row.zoom.toFixed(1)+'×';
      const r=row.results[0];
      detail.textContent=r.ink||r.stairs?'当前视图　空隙 '+r.holes+'　孤块 '+r.islands+'　长切边 '+r.cuts+'　结构附近 '+r.structural+
        '　遮挡 '+(r.hidden*100/Math.max(1,r.ink)).toFixed(1)+'%　避让区 '+(100*r.danger/Math.max(1,r.ink)).toFixed(1)+'%'+
        (r.interruptedLines?'　跨障 '+r.interruptedLines+' 条扫描线 · 最大 '+r.peakMm+' mm':'')+'　锯齿 '+r.stairs+' px　放大 '+r.coarse+' px':'该方向未检测到图案';
      return;
    }
    if(row.skip){
      skipped+=row.total??1;
      element(list,'p',row.slot+' · '+(row.name??'')+'　'+row.skip);
    }else{
      done++;
      row.worst=row.results.reduce((a,b)=>score(a)>score(b)||score(a)===score(b)&&a.ink>=b.ink?a:b);
      rows.push(row);
    }
    summary();
  };
  send(null);
}
