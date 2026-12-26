import {element,field} from './surface-addon.mjs';
import {activeExtension} from './extension-center.mjs';
import {protectionPlan,savedProtections} from './wt-protection-settings.mjs';
import {downloadTexture} from './texture-output.mjs';
import {markSubject} from './wt-subject.mjs';

const names=['右侧','左侧',null,null,'俯视'];
export function sheetDialog(ui,model,initial){
  const {doc,signal,slot}=ui;
  const rules=savedProtections(doc.id);
  const keep=protectionPlan(doc,rules,activeExtension('wt-protect'),rules).flatMap(rule=>{
    if(rule.model!==model)throw Error('原图保护与模型不匹配，请重新设置');
    return rule.objects;
  });
  const worker=new Worker('/wt-sheet-worker.mjs',{type:'module'});
  const dialog=element(ui.box,'dialog','','wt-report wt-sheet');
  dialog.setAttribute('aria-label','三视图排版');
  const header=element(dialog,'header','三视图排版 · 只读');
  const close=element(header,'button','关闭');
  const main=element(dialog,'div','','wt-report-main');
  const form=element(main,'div','','wt-sheet-form'),review=element(main,'div');
  const file=field(form,'角色原图','','file');
  file.accept='image/png,image/jpeg,image/webp';
  const caption=element(form,'p'),mark=element(form,'button','框选五官');
  const text=(label,length)=>{
    const input=field(form,label,'');
    input.maxLength=length;
    return input;
  };
  const title=text('主字',20),subtitle=text('副字',32),code=text('编号',8),short=text('炮管短字',7);
  const accent=field(form,'主题色','#e92356','color');
  const run=element(form,'button','生成三视图','primary');
  const other=element(form,'button','换一组落点');
  const note=element(form,'p');
  note.setAttribute('role','status');
  element(form,'p','按原始模型试排。灰色表示小件或保留区。只检查可见几何，未检查共享 UV。');
  const row=element(review,'div','','assist-row');
  const tabs=[1,0,4].map((v,i)=>{
    const b=element(row,'button',names[v]);
    b.onclick=()=>{index=i;display();};return b;
  });
  const save=element(row,'button','导出当前稿 PNG');
  const marks=field(row,'显示落点',false,'checkbox');
  const area=element(review,'div','','wt-sheet-preview');
  const canvas=element(area,'canvas');canvas.hidden=true;
  canvas.setAttribute('aria-label','三视图设计稿');
  const detail=element(review,'p','选取已确认的海报立绘，框住双眼和嘴，再填写主字。');
  const controls=[file,title,subtitle,code,short,accent];
  let {art,subject:box,source}=initial;
  if(!source)art=box=null;
  let results,busy=false,variant=0,index=0,closed=false;
  function dispose(){
    closed=true;worker.terminate();dialog.close();dialog.remove();
    signal.removeEventListener('abort',dispose);
  }
  signal.addEventListener('abort',dispose,{once:true});
  close.onclick=dispose;dialog.onclose=dispose;
  function state(){
    for(const input of controls)input.disabled=busy;
    mark.disabled=busy||!art;
    mark.textContent=box?'重框五官':'框选五官';
    caption.textContent=source?.name??'支持 PNG、JPEG、WebP，长边不超过 4096';
    run.disabled=busy||!source||!box||!title.value.trim();
    other.disabled=busy||!results||results[0].layout.choices<2;
    for(const b of [...tabs,save,marks])b.disabled=busy||!results;
    canvas.hidden=!results;
  }
  function reset(){
    results=null;variant=0;note.textContent='';detail.textContent='请确认参数后生成三视图。';state();
  }
  for(const input of controls.slice(1))input.oninput=reset;
  file.onchange=async()=>{
    source=file.files[0];art=box=null;reset();
    if(!source)return;
    busy=true;state();
    let bitmap;
    try{
      bitmap=await createImageBitmap(source);
      if(Math.max(bitmap.width,bitmap.height)>4096)throw Error('请使用长边不超过 4096 的图片');
      const g=new OffscreenCanvas(bitmap.width,bitmap.height).getContext('2d');
      g.drawImage(bitmap,0,0);
      art=g.getImageData(0,0,bitmap.width,bitmap.height);
    }catch(e){source=null;note.textContent=e.message;}
    finally{bitmap?.close();busy=false;state();}
  };
  mark.onclick=()=>markSubject(dialog,art,box,rect=>{box=rect;reset();});
  async function display(){
    const result=results?.[index];
    if(!result)return;
    const {layout,png}=result;
    tabs.forEach((b,i)=>b.setAttribute('aria-pressed',String(i===index)));
    detail.textContent=(layout.notes.join(' · ')||'点击画稿切换原大')+'　仅供审稿，不写入材质。';
    let image;
    try{
      image=await createImageBitmap(png);
      if(closed||result!==results?.[index])return;
      canvas.width=image.width;canvas.height=image.height;
      canvas.classList.toggle('portrait',result.view===4);
      const g=canvas.getContext('2d');
      g.drawImage(image,0,0);
      if(marks.checked){
        g.lineWidth=3;g.strokeStyle='#00eed0';
        for(const r of [layout.face,layout.title,subtitle.value.trim()&&layout.aux,code.value.trim()&&layout.stamp])
          if(r)g.strokeRect(r.x,r.y,r.w,r.h);
      }
    }catch(e){note.textContent=e.message;}
    finally{image?.close();}
  }
  marks.onchange=display;
  canvas.onclick=()=>canvas.classList.toggle('original');
  save.onclick=()=>{
    const {png,view}=results[index];
    downloadTexture(png,'WT-'+names[view]+'设计稿.png');
  };
  function fail(message){busy=false;state();note.textContent=message;}
  worker.onerror=()=>fail('计算内核不可用，请重新打开');
  worker.onmessage=({data})=>{
    if(data.error){fail(data.error);return;}
    results=data.results;busy=false;state();
    const issues=results.flatMap(r=>r.layout.notes.map(t=>names[r.view]+' · '+t));
    note.textContent=['方案 '+(variant+1),...data.notes,...issues].join('\n');
    display();
  };
  async function generate(next){
    busy=true;state();note.textContent='分析板面与遮挡…';
    try{
      await ui.verify();
      if(closed)return;
      if(JSON.stringify(savedProtections(doc.id))!==JSON.stringify(rules))throw Error('保护设置已变化，请重新打开');
      variant=next;
      worker.postMessage({id:doc.id,slot,model,keep,file:source,
        settings:{box,variant,title:title.value.trim(),subtitle:subtitle.value.trim(),code:code.value.trim(),short:short.value.trim(),accent:accent.value}});
    }catch(e){fail(e.message);}
  }
  run.onclick=()=>generate(0);
  other.onclick=()=>generate((variant+1)%results[0].layout.choices);
  state();dialog.showModal();
}
