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
  for(const name of ['上色','共享 UV','镜像风险','原图保护'])element(legend,'span',name);
  const row=element(main,'div','','assist-row');
  const view=field(row,'方向',views[0],views);
  const focus=field(row,'聚焦选中',false,'checkbox');
  const front=field(row,'仅可见面',false,'checkbox');
  element(main,'p','单击选择部件，按住 Shift 加选或移除。按原始模型姿态估算遮挡，透明件按实体处理。');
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
    shared:shared.checked,front:front.checked,view:view.selectedIndex,focus:focus.checked});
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
    if(!result?.pixels||before!==seq)throw Error('请等待有效预览');
    const blob=await save();
    ui.current();
    if(before!==seq||JSON.stringify(rule)!==JSON.stringify(protection()))throw Error('选区或保护规则已变化，请重新打开');
    return blob;
  }
  const download=ui.action('导出蒙版 PNG',async()=>downloadTexture(await image(),'WT-'+kind.value+'.png'));
  const apply=ui.action('新建填充层',async()=>{
    const blob=await image();
    const file=new File([blob],(name.value.trim()||kind.value+' · '+selected.size+' 件')+'.png',{type:'image/png'});
    await ctx.bridge.placeCandidate(file,{id:doc.id,revision:doc.revision,textureSet:slot},{maskColor:color.value});
    ui.dispose();
  },true);
  const lock=value=>{apply.disabled=download.disabled=remember.disabled=value;};
  function update(){
    result=null;lock(true);seq++;clearTimeout(timer);pending=null;
    picked.textContent='部件　'+selected.size+' / '+available.length;
    matching.disabled=!selected.size;
    for(const [id,box] of boxes)box.checked=selected.has(id);
    const mode=kind.selectedIndex;
    for(const f of [axis,center,band])f.parentElement.hidden=!mode;
    count.parentElement.hidden=mode!==2;
    note.textContent=['仅创建颜色蒙版，保护区与冲突像素始终跳过。','位置和宽度以各部件半径为基准。','以各部件半径定位，刻度等距环绕。','从轴向最小端起算，以部件全长为基准。'][mode];
    canvas.classList.toggle('empty',!selected.size);
    legend.style.setProperty('--ink',color.value);
    if(!selected.size){status.textContent='请选择部件';return;}
    if(![center,band,count].every(n=>n.validity.valid&&n.value)){status.textContent='请检查装饰参数范围';return;}
    status.textContent='正在计算原始 UV 与遮挡…';
    timer=setTimeout(()=>{pending={type:'draw',seq,params:params()};pump();},90);
  }
  function pump(){
    if(rendering||!pending)return;
    rendering=true;worker.postMessage(pending);pending=null;
  }
  function choose(ids,add=false){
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
  canvas.onclick=e=>{
    if(body.disabled||!objects)return;
    const r=canvas.getBoundingClientRect();
    const i=Math.floor((e.clientY-r.top)*height/r.height)*width+Math.floor((e.clientX-r.left)*width/r.width);
    const id=objects[i]-1;
    if(!parts[id]?.active){status.textContent=id<0?'请点击模型':'该处不属于当前纹理集，请先切换纹理集';return;}
    choose([id],e.shiftKey||e.ctrlKey);boxes.get(id).scrollIntoView({block:'nearest'});
  };
  group.onchange=()=>{if(group.selectedIndex)choose(groups[group.selectedIndex]);};
  kind.onchange=()=>{center.value=kind.selectedIndex===3?50:85;update();};
  for(const f of [axis,view,front,focus,shared])f.onchange=update;
  for(const f of [color,center,band,count])f.oninput=update;
  function init(data){
    const {model}=data;
    parts=data.parts;available=parts.filter(p=>p?.active);
    if(!available.length)throw Error('当前纹理集没有可定位部件');
    resolution.textContent=data.size.join(' × ');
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
    if(data.type==='save'){
      if(data.error)rejectSave(Error(data.error));else resolveSave(data.png);
      resolveSave=rejectSave=null;return;
    }
    if(data.type==='draw'){rendering=false;pump();if(data.seq!==seq)return;}
    if(data.error){status.textContent=data.error;return;}
    if(data.type==='load'){
      try{init(data);}catch(e){status.textContent=e.message;}
      return;
    }
    result=data;objects=data.objects;
    canvas.getContext('2d').putImageData(new ImageData(data.rgba,width,height),0,0);
    const n=x=>x.toLocaleString();
    status.textContent='可绘 '+n(data.pixels)+' px　共享 '+n(data.overlap)+'　其中异向 '+n(data.mirror)+
      '　保护 '+n(data.protectedPixels)+(front.checked?'　不可见 '+n(data.blocked):'')+
      (!data.pixels?(data.overlap&&!shared.checked?'　请选齐共用部件，再勾选「允许一致复用」':'　无可绘像素，请检查选区、复用或参数'):'');
    lock(!data.pixels);
  };
  worker.postMessage({type:'load',id:doc.id,slot,model:rule?.model,protectedNames:rule?.objects});
}
