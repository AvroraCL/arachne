import {vehicleReport} from './wt-report.mjs';
import {bindTransform,fitClearance,outlineSubject} from './wt-live-transform.mjs';
import {markSubject} from './wt-subject.mjs';
import {sheetDialog} from './wt-sheet.mjs';
import {panel,field,element} from './surface-addon.mjs';
import {textureLayout} from './texture-layout.mjs';
import {downloadTexture} from './texture-output.mjs';
import {protectionMembers,protectionPlan} from './wt-protection-settings.mjs';
import {activeExtension} from './extension-center.mjs';
import {width,height,similar,patterns,views} from './wt-assist-core.mjs';

export function open(ctx){
  const ui=panel(ctx),{doc,slot,body,status,signal}=ui;
  ui.style('/wt-assist.css');
  const protection=()=>protectionPlan(doc,[{slot}],activeExtension('wt-protect'))[0];
  let rule;
  try{
    if(textureLayout(doc,slot).tiles.length)throw Error('不支持 UDIM，请切换到原始战雷纹理集');
    rule=protection();
  }catch(e){status.textContent=e.message;return;}
  const worker=new Worker('/wt-assist-worker.mjs',{type:'module'});
  const main=element(body,'section'),controls=element(body,'section');
  const headline=element(main,'div','','assist-row');
  const title=element(headline,'strong',slot);title.title=slot;
  const resolution=element(headline,'span');
  const canvas=element(main,'canvas');
  canvas.width=width;canvas.height=height;
  canvas.setAttribute('aria-label','部件定位预览');
  const legend=element(main,'div','','assist-row assist-legend');
  for(const name of ['上色','共享 UV','镜像风险','受保护'])element(legend,'span',name);
  const row=element(main,'div','','assist-row');
  const view=field(row,'方向',views[0],views);
  const focus=field(row,'聚焦选中',false,'checkbox');
  const front=field(row,'仅可见面',false,'checkbox');
  const hint=element(main,'p');
  const overlay=field(row,'检查','遮挡与落差',['原色','遮挡与落差','断口与碎块','立绘安全区','纹素密度']);
  const audit=element(main,'p','','assist-audit');
  const picked=element(controls,'strong','部件');
  const group=field(controls,'选区','自定义',['自定义']);
  const list=element(controls,'div','','assist-parts');
  list.setAttribute('aria-label','选择部件');
  list.setAttribute('role','group');
  const tools=element(controls,'div','','assist-row');
  function button(parent,text,act){
    const b=element(parent,'button',text);b.type='button';b.onclick=act;return b;
  }
  const matching=button(tools,'选相似',()=>choose(similar(parts,parts[seed]).map(p=>p.id)));
  matching.title='按最近选中部件的三轴尺寸及类别筛选，请核对候选';
  button(tools,'全选',()=>choose(available.map(p=>p.id)));
  button(tools,'清空',()=>choose([]));
  const kind=field(controls,'样式',patterns[0],patterns);
  const modes=[0,1,3];
  const hardware=field(controls,'小件保护','紧固件和铰链',['关闭','仅紧固件','紧固件和铰链']);
  hardware.title='按尺寸和形状识别独立螺丝、圆盖、铰链和卡扣。仅影响本次上色。关闭后仍遵守原图保护。';
  const summary=element(controls,'p');
  const allow=new Set();
  const fittingPanel=element(controls,'details');
  const fittingTitle=element(fittingPanel,'summary');
  const fittingList=element(fittingPanel,'div','','assist-parts');
  fittingPanel.hidden=true;
  const fittingTip='悬停定位，勾选后整组随部件填色。仅影响本次纯色蒙版。';
  const fittingHelp=element(fittingPanel,'p',fittingTip);
  function toggleFittings(members){
    const remove=allow.has(members[0]);
    for(const id of members)remove?allow.delete(id):allow.add(id);
    update();
  }
  function highlightFittings(data,members){
    if(result!==data)return;
    const g=canvas.getContext('2d');
    g.putImageData(new ImageData(data.rgba,width,height),0,0);
    fittingHelp.textContent=fittingTip;
    if(!members)return;
    const visible=new Map(),ids=new Set(members);
    for(let i=0;i<data.fittingIds.length;i++){
      const id=data.fittingIds[i];
      if(!id||!ids.has(id))continue;
      const box=visible.get(id)??[width,height,0,0],x=i%width,y=Math.floor(i/width);
      box[0]=Math.min(box[0],x);box[1]=Math.min(box[1],y);
      box[2]=Math.max(box[2],x);box[3]=Math.max(box[3],y);
      visible.set(id,box);
    }
    g.save();g.strokeStyle='#54ffdf';g.lineWidth=2;
    for(const [x,y,r,b] of visible.values())g.strokeRect(x-4,y-4,r-x+9,b-y+9);
    g.restore();
    fittingHelp.textContent='当前方向可见 '+visible.size+' / '+members.length+' 件。勾选会处理整组。';
  }
  function showFittingGroups(data){
    const scan=data.fittingGroups;
    if(!scan)return;
    if(scan.unavailable){summary.textContent+=' 分组超出计算预算，保留原有保护。';return;}
    if(scan.conflicts.length)summary.textContent+=' '+scan.conflicts.length+' 件共享范围有冲突或过小，跳过分组。';
    if(!scan.groups.length)return;
    if(front.checked){summary.textContent+=' 关闭「仅可见面」可整组填色。';return;}
    fittingPanel.hidden=false;
    fittingTitle.textContent='同色紧固件 · '+scan.groups.length+' 组';
    const scroll=fittingList.scrollTop;
    fittingList.replaceChildren();
    for(const {part,members,texels} of scan.groups){
      const label=element(fittingList,'label'),box=element(label,'input');
      box.type='checkbox';box.checked=allow.has(members[0]);
      element(label,'span',parts[part].name);
      element(label,'small',members.length+' 件 · '+texels+' px');
      label.title=parts[part].name+' · 共用 '+texels+' 个贴图像素';
      label.onmouseenter=box.onfocus=()=>highlightFittings(data,members);
      label.onmouseleave=box.onblur=()=>highlightFittings(data);
      box.onchange=()=>toggleFittings(members);
    }
    fittingList.scrollTop=scroll;
    fittingHelp.textContent=fittingTip;
  }
  const restore=button(controls,'恢复小件保护',()=>{allow.clear();update();});
  restore.hidden=true;
  const axes=['自动','车长 X','高度 Y','车宽 Z'];
  const axis=field(controls,'中心轴',axes[0],axes);
  function numeric(label,value,min,max,step){
    const input=field(controls,label,value,'number');
    Object.assign(input,{min,max,step});return input;
  }
  const center=numeric('位置 (%)',85,0,100,.1),band=numeric('宽度 (%)',5,.1,100,.1);
  const count=numeric('刻度数',24,1,128,1);
  const color=field(controls,'填充颜色','#ced8e6','color');
  const shared=field(controls,'允许一致复用',false,'checkbox');
  shared.title='只有覆盖同一像素的全部表面都命中时才允许。保护区始终避让。';
  const aa=field(controls,'边缘抗锯齿',true,'checkbox');
  const cross=field(controls,'跨部件连续投射',false,'checkbox');
  const guard=field(controls,'保护精细图案',false,'checkbox');
  guard.title='自动选位会避开落差、折角、遮挡、共享 UV 和线宽不足 2 像素的区域。越界时阻止整张写入，避免切断图案。';
  const lineMm=numeric('线宽 (mm)',5,.1,1000,.1);
  const dds=field(controls,'颜色 DDS','','file');
  dds.accept='.dds';
  const marked=field(row,'标记疑点',true,'checkbox');
  let crop=null;
  const overview=button(row,'返回概览',()=>{crop=null;update();});
  const angle=numeric('最大折角 (°)',35,0,89,1);
  const source=field(controls,'图案','','file');
  source.accept='image/png,image/jpeg,image/webp';
  let subject=null,art=null;
  const subjectRow=element(controls,'div','','assist-row');
  const mark=button(subjectRow,'框选五官',()=>markSubject(ui.box,art,subject,rect=>{subject=rect;update();}));
  const unmark=button(subjectRow,'清除范围',()=>{subject=null;update();});
  const clear=button(controls,'移除图案',()=>{source.value='';source.onchange();});
  const zoom=numeric('缩放 (%)',100,10,6400,1),rotation=numeric('角度 (°)',0,-180,180,1);
  const offsetX=numeric('水平 (%)',0,-3200,3200,.1),offsetY=numeric('垂直 (%)',0,-3200,3200,.1);
  const mask=field(controls,'检查图层','选择蒙版',['选择蒙版']);
  let point=null,photoId=0;
  let points=[];
  const multi=()=>kind.selectedIndex===4&&cross.checked;
  const pickRow=element(main,'div','','assist-row assist-pick');
  const countPicks=element(pickRow,'span');
  const undoPick=button(pickRow,'撤回落点',()=>{points.pop();markPicks();});
  const confirm=button(pickRow,'贴合所选板面',()=>{point=points.slice();update();});
  function markPicks(){
    countPicks.textContent='已选 '+points.length+' / 16 个落点';
    undoPick.disabled=!points.length;confirm.disabled=!points.length||!result;
    if(!result||point!=null)return;
    const g=canvas.getContext('2d');
    g.putImageData(new ImageData(result.rgba,width,height),0,0);
    g.textAlign='center';g.textBaseline='middle';g.font='bold 15px sans-serif';
    for(const [index,i] of points.entries()){
      const x=i%width,y=Math.floor(i/width);
      g.beginPath();g.arc(x,y,13,0,2*Math.PI);g.fillStyle='#1763ba';g.fill();
      g.strokeStyle='#badbff';g.stroke();g.fillStyle='#fff';g.fillText(String(index+1),x,y);
    }
  }
  const reset=button(row,'返回部件',()=>{point=null;update();});
  function choosePanel(rect){
    if(!rect||point!=null||multi())return;
    point=(rect.y+Math.floor(rect.h/2))*width+rect.x+Math.floor(rect.w/2);
    update();
  }
  const suggest=button(row,'选取建议板面',()=>choosePanel(result?.audit?.clear));
  suggest.title='按当前投影视角选取最大连续空位的中心，仍可手动重选';
  function fitPanel(rect){
    if(!result?.drag)return;
    const next=fitClearance(result.drag,rect,rotation.valueAsNumber,subject,zoom.valueAsNumber);
    if(!next||Math.max(Math.abs(next.offsetX),Math.abs(next.offsetY))>3200){
      status.textContent='此处空位不足，试试旋转图案或改选更大的板面';return;
    }
    zoom.value=next.zoom;offsetX.value=next.offsetX;offsetY.value=next.offsetY;
    update();
  }
  const fit=button(row,'图案移入空位',()=>fitPanel(result?.audit?.clear));
  fit.title='按当前角度等比放进建议区域，重新检查后再写入';
  const choices=element(main,'div','','assist-row');
  function showAreas(areas){
    choices.replaceChildren();
    if(!areas.length||multi()&&point==null)return;
    element(choices,'span',point==null?'选择板面':'五官移入');
    const g=canvas.getContext('2d');
    function highlight(index){
      if(!result)return;
      g.putImageData(new ImageData(result.rgba,width,height),0,0);
      if(index<0&&point!=null&&overlay.selectedIndex!==3)return;
      g.save();g.font='bold 16px sans-serif';g.lineWidth=2;
      areas.forEach(({x,y,w,h},i)=>{
        if(index>=0&&index!==i)return;
        g.strokeStyle=g.fillStyle='#6edba7';g.setLineDash([8,4]);g.strokeRect(x,y,w,h);
        g.fillRect(x,y,20,20);g.fillStyle='#15271c';g.fillText(i+1,x+5,y+16);
      });
      g.restore();
    }
    areas.forEach((area,i)=>{
      const b=button(choices,(i+1)+' · '+area.widthMm+'×'+area.heightMm+' mm',()=>{
        if(result)point==null?choosePanel(area):fitPanel(area);
      });
      b.onmouseenter=b.onfocus=()=>highlight(i);
      b.onmouseleave=b.onblur=()=>highlight(-1);
    });
    highlight(-1);
  }
  const acceptHidden=field(main,'已核对遮挡或断笔，保留此落点',false,'checkbox');
  acceptHidden.parentElement.hidden=true;
  acceptHidden.onchange=()=>{lock(!result?.pixels||!acceptHidden.checked);};
  const hasPhoto=()=>kind.selectedIndex===4&&source.files.length>0;
  const note=element(controls,'p');
  const prefs=element(main,'div','','assist-row assist-recipe');
  const recipes=field(prefs,'本机预设','选择预设',['选择预设']);
  const name=field(prefs,'名称','');
  name.maxLength=36;name.placeholder='选区与参数';
  let storageKey,entries=[],parts=[],available=[],seed;
  const selected=new Set(),boxes=new Map(),groups=[null];
  let seq=0,rendering=false,timer,pending,result,resolveSave,rejectSave;
  const params=()=>({selected:[...selected],kind:kind.selectedIndex,axis:axis.selectedIndex-1,
    center:center.valueAsNumber,band:band.valueAsNumber,count:count.valueAsNumber,color:color.value,
    point,angle:angle.valueAsNumber,zoom:zoom.valueAsNumber,rotation:rotation.valueAsNumber,
    offsetX:offsetX.valueAsNumber,offsetY:offsetY.valueAsNumber,overlay:overlay.selectedIndex,aa:aa.checked,
    hardware:modes[hardware.selectedIndex],guard:guard.checked&&kind.selectedIndex===4,lineMm:lineMm.parentElement.hidden?5:lineMm.valueAsNumber,
    subject:hasPhoto()?subject:null,marked:marked.checked,crop,shared:shared.checked&&kind.selectedIndex<4,front:front.checked,view:view.selectedIndex,focus:focus.checked});
  function options(){
    recipes.options.length=1;
    for(const item of entries)recipes.add(new Option(item.name));
  }
  const remember=button(prefs,'保存预设',()=>{
    try{
      const key=name.value.trim();
      if(!key)throw Error('请先填写预设名称');
      const next=entries.filter(item=>item.name!==key);
      if(next.length>=48)throw Error('当前纹理集最多保存 48 个本机预设');
      next.push({name:key,params:params()});
      localStorage.setItem(storageKey,JSON.stringify(next));
      entries=next;options();recipes.selectedIndex=entries.length;remove.disabled=false;
      status.textContent='已保存本机预设 · '+key+'（不随工程迁移）';
    }catch(e){status.textContent=e.message;}
  });
  const remove=button(prefs,'移除',()=>{
    const i=recipes.selectedIndex-1;
    if(i<0)return;
    const next=entries.filter((_,j)=>i!==j);
    try{localStorage.setItem(storageKey,JSON.stringify(next));}
    catch(e){status.textContent=e.message;return;}
    entries=next;options();remove.disabled=true;
    status.textContent='已移除本机预设，工程图层不变';
  });
  remove.disabled=true;
  recipes.onchange=()=>{
    remove.disabled=!recipes.selectedIndex;
    const item=entries[recipes.selectedIndex-1];if(!item)return;
    const p=item.params;
    if(!p||!Array.isArray(p.selected)||!p.selected.every(i=>parts[i]?.active)){status.textContent='本机预设与当前部件不符';return;}
    name.value=item.name;kind.selectedIndex=p.kind;axis.selectedIndex=p.axis+1;
    center.value=p.center;band.value=p.band;count.value=p.count;color.value=p.color;
    shared.checked=p.shared;front.checked=p.front;focus.checked=p.focus;view.selectedIndex=p.view;
    aa.checked=p.aa??true;
    // Old presets must reproduce their original unfiltered selection.
    hardware.selectedIndex=Math.max(0,modes.indexOf(p.hardware));
    choose(p.selected);
  };
  function save(){
    return new Promise((resolve,reject)=>{
      resolveSave=resolve;rejectSave=reject;
      worker.postMessage({type:'save',seq});
    });
  }
  async function image(){
    const before=seq;
    await ui.verify();
    if(!acceptHidden.parentElement.hidden&&!acceptHidden.checked)throw Error('请先核对遮挡或断笔');
    if(!result?.pixels||before!==seq)throw Error('请等待有效预览');
    const blob=await save();
    ui.current();
    if(before!==seq||JSON.stringify(rule)!==JSON.stringify(protection()))throw Error('选区或保护规则已变化，请重新打开');
    return blob;
  }
  const download=ui.action('导出蒙版 PNG',async()=>downloadTexture(await image(),'WT-'+kind.value+'.png'));
  const apply=ui.action('新建填充层',async()=>{
    const blob=await image();
    const label=kind.selectedIndex===4?(hasPhoto()?source.files[0].name.replace(/\.[^.]+$/,''):'板面填充'):
      name.value.trim()||kind.value+' · '+selected.size+' 件';
    const file=new File([blob],label+'.png',{type:'image/png'});
    await ctx.bridge.placeCandidate(file,{id:doc.id,revision:doc.revision,textureSet:slot},hasPhoto()?{uvAtlas:true}:{maskColor:color.value});
    ui.dispose();
  },true);
  const lock=value=>{apply.disabled=download.disabled=value;remember.disabled=value||kind.selectedIndex>=4||!!allow.size;};
  let live;
  const resetLive=bindTransform({canvas,signal,get:()=>body.disabled?null:live,params,zoom,rotation,offsetX,offsetY,
    begin(){
      // A second gesture can start while the previous high-resolution atlas is baking.
      seq++;clearTimeout(timer);pending=null;result=null;lock(true);fit.disabled=true;
      acceptHidden.disabled=true;status.textContent='交互预览 · 松手后按贴图原尺寸重新计算';
    },
    feedback({ink,danger,blocked}){
      status.textContent=ink?'拖动预估　遮挡 '+(blocked*100/ink).toFixed(1)+'%　避让区 '+(danger*100/ink).toFixed(1)+'%':'拖动预估　图案已移出可绘区域';
    },
    commit:()=>update(true)});
  function update(reuse){
    resetLive();
    if(reuse!==true){live=null;canvas.classList.remove('movable');}
    result=null;lock(true);seq++;clearTimeout(timer);pending=null;
    acceptHidden.checked=false;
    if(!live)acceptHidden.parentElement.hidden=true;
    picked.textContent='部件　'+selected.size+' / '+available.length;
    matching.disabled=!selected.size;
    for(const [id,box] of boxes)box.checked=selected.has(id);
    const mode=kind.selectedIndex;
    const plate=mode===4,exam=mode===5,proof=mode===6;
    hardware.parentElement.hidden=exam||proof;
    summary.hidden=true;fittingPanel.hidden=true;
    restore.hidden=!allow.size;
    remember.title=allow.size?'小件例外仅限当前选区，恢复保护后可保存预设':'';
    guard.parentElement.hidden=!plate;
    lineMm.parentElement.hidden=!(plate&&guard.checked||(plate||exam)&&overlay.selectedIndex===4);
    dds.parentElement.hidden=marked.parentElement.hidden=overview.hidden=!proof;
    overview.disabled=!crop;
    for(const f of [axis,center,band,aa])f.parentElement.hidden=!mode||mode>=4;
    source.parentElement.hidden=!plate;
    subjectRow.hidden=!hasPhoto();mark.disabled=!art;unmark.hidden=!subject;
    mark.textContent=subject?'重框五官':'框选五官';
    choices.replaceChildren();
    cross.parentElement.hidden=!plate;
    pickRow.hidden=!multi()||point!=null;
    confirm.disabled=true;
    angle.parentElement.hidden=!plate&&!exam;
    reset.hidden=point==null;
    suggest.hidden=!plate||point!=null||multi()||!!subject;
    suggest.disabled=true;
    fit.hidden=!hasPhoto()||point==null||multi()||!!subject;
    fit.disabled=true;
    focus.parentElement.hidden=point!=null;
    canvas.classList.toggle('isolated',point!=null);
    for(const f of [zoom,offsetX,offsetY,rotation])f.parentElement.hidden=!hasPhoto();
    clear.hidden=!hasPhoto();front.parentElement.hidden=exam||proof;
    mask.parentElement.hidden=!exam;
    color.parentElement.hidden=exam||proof||hasPhoto();
    shared.parentElement.hidden=mode>=4;
    overlay.parentElement.hidden=!plate&&!exam;
    legend.hidden=mode>=4;audit.hidden=mode<4;
    if(!live)audit.textContent='';
    hint.textContent=point!=null&&hasPhoto()?'拖动移动图案，滚轮缩放，Shift + 滚轮旋转。切换「立绘安全区」查看五官避让范围。':
      multi()&&point==null?'单击不同板面添加落点，按当前方向连续投射。仅处理当前纹理集，掠射面会跳过。':
      point!=null?'已放大选中板面。调整最大折角可改变延展范围，点击「返回部件」重选。':
      plate||exam?'单击板面'+(exam?'检查覆盖率':'开始铺设')+'，Ctrl 单选部件，Shift 加减选。按原始姿态估算，透明件按实体处理。':
      '单击选择部件，按住 Shift 加选或移除。按原始模型姿态估算遮挡，透明件按实体处理。';
    apply.textContent=hasPhoto()?'新建贴花层':'新建填充层';
    download.textContent=hasPhoto()?'导出贴花 PNG':'导出蒙版 PNG';
    prefs.hidden=mode>=4;apply.hidden=download.hidden=exam||proof;
    count.parentElement.hidden=mode!==2;
    note.textContent=['仅创建颜色蒙版，保护区与冲突像素始终跳过。','位置和宽度以各部件半径为基准。','以各部件半径定位，刻度等距环绕。','从轴向最小端起算，以部件全长为基准。',
      '从落点沿相连面铺满，避开共享 UV 和保护区。可导入图案，默认等比裁切铺满。图案与板面落点不存入预设。',
      '支持等尺寸、未变换的原始灰度蒙版。预览仅显示选中件，其他零件参与遮挡计算。',
      '按当前纹理集的原 UV 回投未翻转的 BGRA8 或 BC3 颜色图。检查首级贴图，结构边缘不计。疑点包括有意的硬边与渐变。'][mode];
    if(proof)hint.textContent='点击画面放大复查，Ctrl 单选部件。灰暗区域被遮挡。';
    if(plate&&guard.checked)note.textContent=guard.title;
    if(hasPhoto()&&subject)note.textContent=guard.checked?'已同时保护五官与整张图案。若发梢允许跨缝，请关闭「保护精细图案」。':
      '按五官比例推荐空位，预留 12 mm。青色轮廓为五官范围。换图后需重新框选。';
    canvas.classList.toggle('empty',!selected.size);
    legend.style.setProperty('--ink',color.value);
    if(!selected.size){status.textContent='请选择部件';return;}
    if(proof&&!dds.files.length){
      canvas.getContext('2d').clearRect(0,0,width,height);
      status.textContent='请选择 '+slot+' 对应的颜色 DDS';return;
    }
    if(exam&&!mask.selectedIndex){status.textContent='当前纹理集没有可检查的同尺寸蒙版';return;}
    const fields=plate||exam?[angle,...(hasPhoto()?[zoom,offsetX,offsetY,rotation]:[])]:mode?[center,band,count]:[];
    if(!lineMm.parentElement.hidden)fields.push(lineMm);
    if(!fields.every(n=>n.validity.valid&&n.value)){status.textContent='请检查装饰参数范围';return;}
    status.textContent='正在计算原始 UV 与遮挡…';
    timer=setTimeout(()=>{pending={type:'draw',seq,params:{...params(),allow:[...allow]},asset:mask.value,file:proof?dds.files[0]:hasPhoto()?source.files[0]:null,photoId};pump();},90);
  }
  function pump(){
    if(rendering||!pending)return;
    rendering=true;worker.postMessage(pending);pending=null;
  }
  function choose(ids,add=false){
    allow.clear();
    crop=null;point=null;points=[];
    if(!add)selected.clear();
    for(const id of ids){
      if(add&&selected.has(id))selected.delete(id);else selected.add(id);
    }
    seed=[...selected].at(-1);
    group.selectedIndex=groups.findIndex(g=>g&&g.length===selected.size&&g.every(id=>selected.has(id)));
    if(group.selectedIndex<0)group.selectedIndex=0;
    update();
  }
  let objects;
  function magnify(i){
    const [cx,cy,z]=crop??[width/2,height/2,1];
    crop=[Math.max(0,Math.min(width,cx+(i%width+.5-width/2)/z)),
      Math.max(0,Math.min(height,cy+(Math.floor(i/width)+.5-height/2)/z)),Math.min(12,z*3)];
    update();
  }
  canvas.onclick=e=>{
    if(body.disabled||!objects||!result||point!=null)return;
    const r=canvas.getBoundingClientRect();
    const i=Math.floor((e.clientY-r.top)*height/r.height)*width+Math.floor((e.clientX-r.left)*width/r.width);
    const id=objects[i]-1;
    if(e.altKey&&result.fittingIds){
      const part=result.fittingIds[i];
      if(!part){status.textContent='请选择当前选区内的小件候选。原图保护不能在这里解除。';return;}
      const group=result.fittingGroups?.groups.find(g=>g.members.includes(part));
      if(group&&front.checked){status.textContent='该组共用 UV，请关闭「仅可见面」后整组填色。';return;}
      toggleFittings(group?.members??[part]);return;
    }
    if(!parts[id]?.active){status.textContent=id<0?'请点击模型':'该处不属于当前纹理集，请先切换纹理集';return;}
    if(kind.selectedIndex>=4&&!e.shiftKey&&!e.ctrlKey){
      if(kind.selectedIndex===6){magnify(i);return;}
      if(multi()){
        if(points.length===16||points.includes(i))return;
        points.push(i);markPicks();return;
      }
      point=i;update();return;
    }
    choose([id],e.shiftKey||(e.ctrlKey&&kind.selectedIndex<4));boxes.get(id).scrollIntoView({block:'nearest'});
  };
  group.onchange=()=>{if(group.selectedIndex)choose(groups[group.selectedIndex]);};
  kind.onchange=()=>{allow.clear();crop=null;point=null;points=[];center.value=kind.selectedIndex===3?50:85;update();};
  for(const f of [axis,shared,overlay,mask,aa,guard,marked])f.onchange=update;
  front.onchange=()=>{if(kind.selectedIndex===0)allow.clear();update();};
  hardware.onchange=()=>{allow.clear();point=null;points=[];update();};
  lineMm.oninput=update;
  dds.onchange=()=>{crop=null;photoId++;update();};
  for(const f of [view,focus,cross])f.onchange=()=>{crop=null;point=null;points=[];update();};
  source.onchange=()=>{photoId++;art=null;subject=null;update();};
  for(const f of [angle,zoom,rotation,offsetX,offsetY])f.oninput=update;
  for(const f of [color,center,band,count])f.oninput=update;
  function init(data){
    const {model}=data;
    button(headline,'三视图排版',()=>ui.run(async()=>{
      await ui.verify();
      sheetDialog(ui,model,{art,subject,source:source.files[0]});
    }));
    button(headline,'全车质检',()=>ui.run(async()=>{await ui.verify();vehicleReport(ui,model);}));
    parts=data.parts;available=parts.filter(p=>p?.active);
    if(!available.length)throw Error('当前纹理集没有可定位部件');
    resolution.textContent=data.size.join(' × ');
    for(const layer of ctx.project.document.paint.layers){
      const a=doc.paint.assets[layer.mask];
      if(a&&layer.maskEnabled&&layer.x===.5&&layer.y===.5&&layer.scale===1&&!layer.rotation&&
          a.width===data.size[0]&&a.height===data.size[1])mask.add(new Option(layer.name,layer.mask));
    }
    if(mask.options.length>1){mask.options[0].disabled=true;mask.selectedIndex=1;}
    storageKey='arachne.wt-assist.v1.'+doc.id+'.'+model+'.'+slot;
    try{const saved=JSON.parse(localStorage.getItem(storageKey));if(Array.isArray(saved))entries=saved.filter(x=>typeof x?.name==='string');}catch{}
    options();
    function option(label,match){
      const ids=available.filter(match).map(p=>p.id);
      if(ids.length){group.add(new Option(label+' · '+ids.length));groups.push(ids);}
    }
    option('当前纹理集',()=>true);
    option('轮组候选',p=>p.wheel);
    const wheels=available.filter(p=>p.wheel);
    let family=[];
    for(const p of wheels){
      const candidates=similar(wheels,p);
      if(candidates.length>family.length)family=candidates;
    }
    if(family.length>=4&&family.length<wheels.length)option('负重轮候选',p=>family.includes(p));
    option('管状候选',p=>p.barrel);
    option('对称小件',p=>p.label==='对称小件');
    option('小件',p=>p.label.endsWith('小件'));
    for(const c of doc.paint.sceneCollections?.collections??[]){
      if(!Object.keys(doc.paint.sceneCollections.members??{}).length)break;
      let members;
      try{members=new Set(protectionMembers(doc,c.id).objects);}catch{continue;}
      option(c.name,p=>members.has(p.name));
    }
    for(const p of available){
      const label=element(list,'label'),box=element(label,'input');
      box.type='checkbox';boxes.set(p.id,box);
      element(label,'span',p.name);
      element(label,'small',p.protected?'已保护':p.label);
      label.title=p.name+' · '+p.size.map(n=>Math.round(n*1000)).join(' × ')+' mm';
      box.onchange=()=>choose([p.id],true);
    }
    body.disabled=false;
    choose(groups[1]);
  }
  lock(true);body.disabled=true;
  status.textContent='正在核对模型与纹理集…';
  signal.addEventListener('abort',()=>{clearTimeout(timer);worker.terminate();rejectSave?.(signal.reason);},{once:true});
  worker.onerror=()=>{lock(true);status.textContent='助手计算失败，请重新打开';rejectSave?.(Error(status.textContent));};
  worker.onmessage=({data})=>{
    if(data.type==='art'){
      if(data.photoId===photoId){art=data.thumbnail;mark.disabled=false;}
      return;
    }
    if(data.type==='save'){
      if(data.error)rejectSave(Error(data.error));else resolveSave(data.png);
      resolveSave=rejectSave=null;return;
    }
    if(data.type==='draw'){rendering=false;pump();if(data.seq!==seq)return;}
    if(data.error){
      if(kind.selectedIndex===6)canvas.getContext('2d').clearRect(0,0,width,height);
      if(data.type==='draw'&&point!=null){point=null;update();hint.textContent=data.error;}
      status.textContent=data.error;return;
    }
    if(data.type==='load'){
      try{init(data);}catch(e){status.textContent=e.message;}
      return;
    }
    result=data;objects=data.objects;live=data.drag?data:null;
    if(data.drag){
      data.drag.art=art;
      outlineSubject(data.drag,data.rgba,params());
    }
    if(data.fittings){
      const {fasteners,catches}=data.fittings;
      summary.hidden=false;
      summary.textContent='选区候选 · 紧固件 '+fasteners+(hardware.selectedIndex===2?'　铰链 / 卡扣 '+catches:'')+
        (allow.size?'　放行 '+allow.size:'')+(fasteners+catches&&point==null?'。蓝色为保护区，Alt + 单击可切换放行'+
          (data.fittingGroups?.groups.length?'，同组紧固件一起切换。':'。'):'');
      showFittingGroups(data);
    }
    acceptHidden.disabled=false;acceptHidden.parentElement.hidden=true;
    canvas.classList.toggle('movable',!!data.drag);
    canvas.getContext('2d').putImageData(new ImageData(data.rgba,width,height),0,0);
    if(data.counts){
      status.textContent='只读 · '+dds.files[0].name+' · '+(crop?.[2]??1)+'×　点击下方类别定位最大疑点';
      audit.replaceChildren();
      ['紫 · 锯齿','蓝 · 软边','橙 · 齐切'].forEach((name,k)=>{
        const peak=data.peaks[k],b=button(audit,name+' '+data.counts[k],()=>magnify(peak.at));
        b.disabled=!peak;if(peak)b.title=parts[peak.id].name;
      });
      lock(true);return;
    }
    if(multi()&&point==null)markPicks();
    if(data.audit?.areas)showAreas(data.audit.areas);
    const rect=data.audit?.clear;
    fit.disabled=!rect||!data.drag;
    if((!suggest.hidden||!fit.hidden&&overlay.selectedIndex===3)&&rect){
      suggest.disabled=false;
      const g=canvas.getContext('2d');
      g.save();g.strokeStyle='#6edba7';g.lineWidth=2;g.setLineDash([9,5]);
      g.strokeRect(rect.x,rect.y,rect.w,rect.h);g.restore();
    }
    const n=x=>x.toLocaleString();
    status.textContent='可绘 '+n(data.pixels)+' px　共享 '+n(data.overlap)+'　其中异向 '+n(data.mirror)+
      '　保护 '+n(data.protectedPixels)+(front.checked?'　不可见 '+n(data.blocked):'')+
      (!data.pixels?(data.fittingGroups?.groups.length&&!front.checked?'　可展开「同色紧固件」勾选需要填色的组':
        data.overlap&&!shared.checked?'　请检查共用部件和保护区':'　无可绘像素，请检查选区、复用或参数'):'');
    if(data.audit){
      const {ink,hidden,structural,holes,islands,cuts}=data.audit;
      if(kind.selectedIndex===4){
        if(point==null)status.textContent=multi()?'选择板面后点击「贴合所选板面」':'在预览中点选要铺设的板面';
        else if(!data.pixels)status.textContent='没有可写入的像素，请检查图案范围、遮挡、保护区及共享 UV';
      }
      else if(kind.selectedIndex===5)status.textContent='只读检查 · '+mask.selectedOptions[0].textContent;
      const labels=['按原 UV 回投','红色 遮挡　黄色 结构　橙色 跨障','青色 长切边　粉色 空隙　黄色 孤块',
        '绿色 可用　红色 避让（遮挡、边缘、落差及 UV 风险）'+(ink?'　风险占比 '+(100*data.audit.danger/ink).toFixed(1)+'%':'')];
      const {interruptedLines,peakMm,danger}=data.audit;
      const clearance=rect?'建议空位 '+rect.widthMm+' × '+rect.heightMm+' mm（投影，预留 12 mm）':'未发现连续空位';
      const warning=interruptedLines?'　疑似断笔 '+interruptedLines+' 条扫描线 · 最大 '+peakMm+' mm':'';
      const panel=data.audit.panel;
      const coverage=panel?(panel.eligible?'板面覆盖 '+(panel.covered*100/panel.eligible).toFixed(1)+'%　未覆盖 '+n(panel.eligible-panel.covered)+' px（灰度低于 128，原色中标红）':'无可检查的独占 UV')+'\n':'';
      audit.textContent=(!suggest.hidden?clearance:coverage+labels[overlay.selectedIndex]+'　'+(ink?'遮挡 '+(hidden*100/ink).toFixed(1)+'%　空隙 '+holes+'　孤块 '+islands+'　长边 '+cuts+'　结构附近 '+structural:'当前方向没有可见图案'))+warning;
      if(hasPhoto()&&ink&&danger&&overlay.selectedIndex!==3)audit.textContent+='　避让区 '+(danger*100/ink).toFixed(1)+'%';
      if(data.audit.density){
        const {visible,low,marginal}=data.audit.density;
        const pct=n=>(100*n/Math.max(visible,1)).toFixed(1)+'%';
        audit.textContent='线宽 '+lineMm.value+' mm · 可见面　红 <2 px '+pct(low)+'　黄 2–3 px '+pct(marginal)+'　绿 ≥3 px　灰 遮挡';
      }
      if(data.audit.rejected)status.textContent='已阻止写入 · '+n(data.audit.rejected)+' 个纹素未满足精度或结构要求，调整落点或图案大小';
      if(data.audit.areas&&!data.audit.areas.length)audit.textContent+='　当前视角没有连续安全区';
      if(data.audit.subject){
        const {reason}=data.audit.subject;
        audit.textContent=(reason?'五官需调整 · '+reason:'五官位于安全区')+'\n'+audit.textContent;
        if(reason)status.textContent='已阻止写入 · '+reason+'，请移动图案或换板面';
      }
    }
    lock(!data.pixels);
    if(data.pixels&&data.audit?.ink&&(data.audit.hidden===data.audit.ink||
      hasPhoto()&&(data.audit.hidden||data.audit.interruptedLines))){
      status.textContent=data.audit.hidden===data.audit.ink?'当前方向的图案全部被遮挡，请检查落点或切换方向。':'图案有遮挡或疑似断笔，建议移动或切换方向核对。';
      acceptHidden.parentElement.hidden=false;lock(true);
    }
  };
  worker.postMessage({type:'load',id:doc.id,slot,model:rule?.model,protectedNames:rule?.objects});
}
