import {schema as compositorSchema} from './render-compositor.mjs';
import {nodeChain} from './node-chain.mjs';
import {activeExtension} from './extension-center.mjs';
import {animationFrames} from './paint-delivery-options.mjs';
import {framePlan,simplifyChannel} from './animation-edit.mjs';
import {mountStudio} from './animation-studio.mjs';
import {hasChannel} from './animation-keys.mjs';
import {workspaceIcons} from './workspace-icons.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {createSession,labels,interpolation,same} from './animation-session.mjs';
import {packCamera} from './animation-view.mjs';
import {registerEditorCommands} from './editor-commands.mjs';
import {mountSheet} from './animation-sheet.mjs';
import {timelineMenus} from './animation-menus.mjs';
import {positionPopup} from './popup-position.mjs';
import {chromeMenuTop,fitMenuAxis} from './uv-selection-geometry.mjs';

function el(type,cls,text){
  const n=document.createElement(type);if(cls)n.className=cls;if(text)n.textContent=text;return n;
}
function button(name,handler,cls='',text=name){
  const n=el('button',cls,text);n.type='button';n.title=name;n.setAttribute('aria-label',name);n.onclick=handler;return n;
}
function field(parent,name,control){
  const row=el('label','motion-row');row.append(el('span','',name),control);parent.append(row);
  return control;
}
function select(name,entries,value,change){
  const s=el('select');s.setAttribute('aria-label',name);
  for(const [v,title] of entries)s.add(new Option(title,v));
  s.value=value;s.disabled=!entries.length;s.onchange=()=>change(s.value);return s;
}
function num(name,v,min,max,step,handler){
  const n=el('input');n.type='number';n.setAttribute('aria-label',name);n.title=name;
  n.min=min;n.max=max;n.step=step;n.value=Number(v.toFixed(5));
  n.onchange=()=>{
    let x=n.valueAsNumber;
    if(!Number.isFinite(x))x=v;
    x=Math.min(max,Math.max(min,step===1?Math.round(x):x));n.value=x;handler(x);
  };
  return n;
}
const xyz=(name,i,min=-100000,max=100000)=>['X','Y','Z'].map((axis,j)=>[name+' '+axis,i+j,min,max]);
const groups={
  bone:[...xyz('骨骼位移',0),...xyz('骨骼旋转 °',3)],
  ik:xyz('末端位置',0),shape:[['形态影响',0,0,1]],
  object:[...xyz('位置',0),...xyz('旋转 °',3),...xyz('缩放',6,.0001)],
  camera:[...xyz('位置',0),...xyz('目标',3),['视场角 °',9,5,120],['正交高度',10,.0001,100000]],
  light:[...xyz('位置',0,-12,12),['强度',3,0,20]],
  material:[['粗糙度系数',0,0,1],['金属度系数',1,0,1]],
  opacity:[['不透明度',0,0,1]]
};

function constraints(body,s){
  const t=s.track(),{kind}=s.current;
  if(!['object','camera','bone'].includes(kind))return;
  const section=el('details','motion-section');
  section.append(el('summary','',kind==='bone'?'关节限制':'运动路径与约束'));
  const key='motion-'+kind;
  section.open=body.dataset.open===key;
  section.ontoggle=()=>{if(section.isConnected)body.dataset.open=section.open?key:'';};
  body.append(section);
  if(!t){section.append(el('p','motion-tip','先插入一个关键帧'));return;}
  if(kind!=='bone'){
  const path=button('沿位置关键帧平滑行进',()=>s.patchTrack(t,{path:!t.path}),'motion-wide');
  path.setAttribute('aria-pressed',!!t.path);section.append(path);
  if(t.route){
    section.append(button('解除匀速路径',()=>s.patchTrack(t,{route:undefined}),'motion-wide'));
  }else{
    const sources=s.clip.tracks.filter(o=>o.kind===kind&&o.keys.length>1&&!o.route);
    if(sources.length)field(section,'沿路径运动',select('沿路径运动',[['','选择位置轨道'],...sources.map(o=>[o.target,s.title(o)])],'',v=>{
      const source=sources.find(o=>o.target===v);
      if(!source)return;
      const start=source.keys[0].frame,end=source.keys.at(-1).frame;
      const points=animationFrames({start,end,fps:s.clip.fps,tracks:[{...source,muted:false}]},start,128,(end-start)/127)
        .map(p=>p[0].values.slice(0,3));
      s.patchTrack(t,{route:{start,end,points}});
    }));
  }
  }
  if(kind==='camera'){
    field(section,'跟踪物体',select('跟踪物体',[['','无'],...s.entries('object')],t.aim||'',v=>s.patchTrack(t,{aim:v||undefined})));
  }else{
    const limits=button('限制旋转',()=>s.patchTrack(t,{limits:t.limits?undefined:[[-180,180],[-180,180],[-180,180]]}),'motion-wide');
    limits.setAttribute('aria-pressed',!!t.limits);section.append(limits);
    t.limits?.forEach((range,i)=>{
      const axis='XYZ'[i],pair=el('div','motion-actions');
      range.forEach((v,j)=>pair.append(num(axis+(j?' 最大角度':' 最小角度'),v,j?range[0]:-100000,j?100000:range[1],.1,x=>{
        const limits=structuredClone(t.limits);limits[i][j]=x;s.patchTrack(t,{limits});
      })));
      field(section,axis+' 范围 °',pair);
    });
  }
}
function inspector(ctx,s){
  const body=el('div','motion-inspector editor-scroll');
  const actions=el('div','motion-actions motion-key-actions');
  const counter=el('span','motion-time');ctx.tools.append(counter);
  const studio=mountStudio(ctx,s,body,actions,groups,{button,field,select,num,el});
  let signature='',inputs=[],insert,remove,mode;
  const restore=button('还原未插帧的修改',s.restorePending,'','还原修改');
  restore.dataset.flow='motion.restoreDraft';
  function sync(reason){
    const {kind,target}=s.current;
    counter.textContent='帧 '+s.frame;
    studio.sync(reason);
    const token=JSON.stringify([kind,target,s.document?.id,s.document?.revision]);
    if(body.dataset.kind!==kind){body.scrollTop=0;body.dataset.kind=kind;}
    if(token!==signature||reason==='all'){
      signature=token;inputs=[];body.replaceChildren();
      field(body,'动画目标',select('动画目标',Object.entries(labels),kind,k=>s.select(k)));
      if(kind!=='camera')field(body,'名称',select('目标名称',s.entries(kind),target,t=>s.select(kind,t)));
      if(!target||!s.entries(kind).some(([k])=>k===target)){
        body.append(el('p','motion-tip',({bone:'在「绑定」里为物体添加骨骼',ik:'在「绑定」中启用 IK 并设置链长',shape:'在「形态」中创建形态键'})[kind]||(kind==='light'?'请先在建模区添加自定义灯光':'当前目标不可用')));
        if(s.track())body.append(button('移除失效轨道',()=>s.write({...s.clip,tracks:s.clip.tracks.filter(t=>!same(t,s.current))})));
        body.querySelectorAll('select').forEach(n=>enhanceSelectMenu(n));
        actions.replaceChildren();insert=null;return;
      }
      if(kind==='camera'){
        const p=s.document?.paint,shots=p?.renderBookmarks||[];
        const options=[['','读取视口'],...(p?.renderCamera?[[':saved','渲染相机']]:[]),...shots.map(b=>[b.id,b.name])];
        const pick=select('取景机位',options,'',v=>{
          const c=v===':saved'?p.renderCamera:shots.find(o=>o.id===v)?.camera;
          if(c)s.draft(packCamera(c));else s.capture();
        });
        field(body,'取景机位',pick);
        body.append(button('采集当前视角',()=>{s.capture();pick.value='';syncSelectMenu(pick);},'motion-wide'));
      }
      if(kind==='ik'){
        const move=button('移动末端 G',()=>s.transform('translate'),'motion-wide');move.dataset.transform='translate';
        move.disabled=!!s.track()?.locked;body.append(move);
        if(!s.clip.bones.find(b=>b.id===target)?.chain)body.append(el('p','motion-tip','当前为 FK，先在绑定中增加 IK 链长。'));
      }
      if(kind==='object'&&target!=='*'){
        field(body,'跟随父物体',select('跟随父物体',[['','无'],...s.entries('object').filter(([k])=>k!=='*'&&k!==target)],s.parent,v=>s.setParent(v)));
      }
      if(kind==='object'||kind==='bone'){
        const tools=el('div','motion-actions');
        for(const [tool,name] of [['translate','移动 G'],['rotate','旋转 R'],['scale','缩放 S']]){
          if(kind==='bone'&&tool==='scale')continue;
          const b=button(name,()=>s.transform(tool));b.dataset.transform=tool;
          b.disabled=!!s.track()?.locked||!!s.track()?.route&&tool==='translate';tools.append(b);
        }
        body.append(tools);
      }
      body.append(el('h4','',kind==='object'?'相对变换':'关键帧参数'));
      const values=s.values();
      for(const [name,index,min,max] of groups[kind]){
        const n=num(name,values[index],min,max,.01,x=>{
          const v=s.values().slice();v[index]=x;s.edit(v,[index]);
        });
        if(kind==='object'||kind==='shape'||kind==='opacity'||kind==='bone'){
          n.dataset.scrubDefault=kind==='opacity'||kind==='object'&&index>=6?'1':'0';
        }
        n.dataset.scrubNumber='';n.dataset.scrubSpeed='.01';const cell=el('div','motion-key-field');
        const dot=button(name+' 独立关键帧',()=>s.toggleChannel(index),'motion-dot','◇');
        cell.dataset.motionAxis=index;
        dot.title=n.title=name+'　I 插入或更新当前分量，Alt I 删除当前分量的关键帧';
        n.dataset.flow='motion.'+kind+'.'+index;dot.dataset.flow=n.dataset.flow+'.key';
        cell.append(n,dot);inputs.push([n,index,dot]);field(body,name,cell);
      }
      body.append(el('h4','','关键帧'));
      mode=field(body,'插值方式',select('插值方式',Object.entries(kind==='camera'?{orbit:'环绕目标',...interpolation}:interpolation),s.mode,v=>s.setMode(v)));
      insert=button('插入关键帧',s.save,'motion-primary');remove=button('删除关键帧',()=>s.changeKey({remove:true}));
      actions.replaceChildren(insert,remove,restore);
      const wide=button('创建 360° 转台',()=>{
        if(s.clip.tracks.some(t=>t.kind==='object'&&t.target==='*')&&!confirm('替换整个模型的动画轨道？'))return;
        s.turntable();
      },'motion-wide');
      body.append(wide);
      constraints(body,s);
      body.querySelectorAll('select').forEach(n=>enhanceSelectMenu(n));
    }
    if(!insert||reason==='selection')return;
    const v=s.values();
    const k=s.key(),track=s.track(),locked=!!track?.locked;
    for(const [n,i,dot] of inputs){
      const value=String(Number(v[i].toFixed(5)));
      if(n!==document.activeElement&&n.value!==value)n.value=value;
      const on=!!k&&hasChannel(k,i);
      const cell=dot.parentElement;
      if(cell.hasAttribute('data-modified')!==s.changed(i))cell.toggleAttribute('data-modified',s.changed(i));
      if(dot.dataset.on!==String(on)){dot.textContent=on?'◆':'◇';dot.dataset.on=on;}
      const disabled=locked||!!track?.route&&i<3;
      if(n.disabled!==disabled)n.disabled=dot.disabled=disabled;
    }
    if(reason!=='frame')for(const b of body.querySelectorAll('[data-transform]'))b.setAttribute('aria-pressed',s.tool===b.dataset.transform);
    if(insert.disabled!==locked)insert.disabled=locked;
    const label=(s.dirty?'● ':'')+(k?'更新关键帧':'插入关键帧');
    if(insert.textContent!==label)insert.textContent=label;
    if(remove.disabled!==(locked||!k))remove.disabled=locked||!k;
    if(remove.hidden!==s.pending)remove.hidden=s.pending;
    if(restore.hidden===s.pending)restore.hidden=!s.pending;
    if(restore.disabled!==s.saving)restore.disabled=s.saving;
    if(mode.value!==s.mode){mode.value=s.mode;syncSelectMenu(mode);}
  }
  const unregister=registerEditorCommands(ctx,null,null,()=>[
    ['动画',insert&&!body.hidden?[
      {label:'插入关键帧',keys:'更新关键帧 insert keyframe',shortcut:'I',enabled:!insert.disabled,run:()=>insert.click()},
      {label:'删除关键帧',keys:'delete keyframe',enabled:!remove.disabled,run:()=>remove.click()}
    ]:[]]
  ]);
  sync.dispose=()=>{unregister();studio.dispose();};
  return sync;
}

function exporter(ctx,s){
  const dialog=el('dialog','motion-export'),header=el('header','','导出动画');
  const body=el('div','motion-inspector'),foot=el('footer','motion-actions');
  const info=el('output','motion-tip');
  const engine=field(body,'渲染方式',select('渲染方式',[['raster','实时材质'],['trace','GPU 路径追踪']],'raster',()=>update()));
  const format=field(body,'格式',select('动画格式',[['mp4','MP4 (H.264)'],['webm','WebM (VP8)'],...(window.showDirectoryPicker?[['folder','PNG 序列 (文件夹)']]:[]),['png','PNG 序列 (ZIP)'],['crypto','Cryptomatte EXR 序列 (ZIP)']],'webm',()=>update()));
  const size=field(body,'输出尺寸',select('动画输出尺寸',['1920×1080','1280×720','1080×1920','1080×1080','640×360'].map(v=>[v,v]),'1920×1080',update));
  const scale=field(body,'分辨率比例',select('分辨率比例',[[100,'100%'],[50,'50%'],[25,'25%　快速预览']],100,update));
  const start=field(body,'导出起点',num('导出起点',1,0,100000,1,update));
  const end=field(body,'导出终点',num('导出终点',120,0,100000,1,update));
  const step=field(body,'帧步长',num('帧步长',1,1,100000,1,update));
  const range=()=>({start:+start.value,end:+end.value,step:+step.value});
  const dimensions=()=>size.value.split('×').map(v=>2*Math.max(1,Math.round(v*scale.value/200)));
  const applyRange=frames=>{[start.value,end.value]=frames;update();};
  const presets=el('div','motion-actions');
  presets.append(button('全片',()=>applyRange([s.clip.start,s.clip.end])),button('预览区间',()=>applyRange(s.clip.preview||[s.clip.start,s.clip.end])),
    button('当前帧试渲染',()=>applyRange([s.frame,s.frame])));
  body.append(presets);
  let samples=16;
  const count=field(body,'每帧采样',num('每帧采样',16,1,4096,1,v=>samples=v));
  const toggle=(label,on=false)=>{
    const n=el('input','');n.type='checkbox';n.checked=on;n.setAttribute('aria-label',label);return field(body,label,n);
  };
  const sound=toggle('混入音频',true);
  const blur=field(body,'运动模糊',select('运动模糊',[[1,'关闭'],[2,'2 次'],[4,'4 次'],[8,'8 次']],1,update));
  const shutter=field(body,'快门角度 °',num('快门角度',180,1,360,1,update));
  const modes=[['native','原生'],['quality','质量 75%'],['balanced','均衡 67%']];
  if(/Mac/.test(navigator.platform))modes.push(['metalfx','MetalFX 67%']);
  const upscale=field(body,'时序重建',select('时序重建',modes,'native',update));
  const temporal=toggle('跨帧降噪');
  let temporalPreference;
  temporal.onchange=()=>{temporalPreference=temporal.checked;update();};
  temporal.parentNode.title='追踪相邻帧的局部运动，减少明暗闪烁。切换机位时清空历史。';
  const oidn=toggle('OIDN 降噪'),guides=toggle('保留材质细节'),alpha=toggle('透明背景'),resume=toggle('断点续渲',['png','folder','crypto'].includes(format.value));
  guides.parentNode.title='采集底色和法线，减少降噪时纹理丢失。仅支持不透明画面，会增加显存占用。';
  oidn.onchange=alpha.onchange=update;
  const effects=el('details','motion-composite'),form=el('form');
  effects.append(el('summary','','逐帧合成'),form);body.append(effects);
  form.onsubmit=e=>e.preventDefault();
  const {grade,glow}=compositorSchema({objects:{},materials:{}});
  const readNodes=nodeChain(form,{grade,glow},[],nodes=>{
    effects.querySelector('summary').textContent='逐帧合成'+(nodes.length?' ('+nodes.length+')':'');
  });
  let resumeEdited=false,addon,neural,priorEngine;
  function unload(){
    addon?.dispose();addon=null;neural=null;
  }
  function refresh(){
    unload();
    if(activeExtension('neural-render')){
      import('./neural-render.mjs').then(({controls})=>{
        if(!dialog.open||!activeExtension('neural-render')||addon||s.exporting)return;
        addon=controls({el,field,num,body,session:s,update});update();
      }).catch(e=>{info.textContent=e.message;});
    }
    update();
  }
  dialog.addEventListener('close',unload);
  function changed(){if(dialog.open&&!s.exporting)refresh();}
  window.addEventListener('arachne-extensions',changed);
  resume.onchange=()=>{resumeEdited=true;};
  function update(){
    neural=null;
    const png=['png','folder','crypto'].includes(format.value);
    const matte=format.value==='crypto';
    if(matte&&!priorEngine){priorEngine=engine.value;engine.value='raster';syncSelectMenu(engine);}
    if(!matte&&priorEngine){engine.value=priorEngine;priorEngine=null;syncSelectMenu(engine);}
    engine.closest('label').hidden=effects.hidden=matte;
    alpha.parentNode.hidden=!png||matte;
    const useAddon=addon?.sync(engine.value==='trace'&&blur.value==='1'&&(png?!alpha.checked:upscale.value==='native'));
    count.parentNode.hidden=engine.value!=='trace';
    oidn.parentNode.hidden=engine.value!=='trace'||useAddon;
    guides.parentNode.hidden=oidn.parentNode.hidden||!oidn.checked||(png&&alpha.checked);
    temporal.parentNode.hidden=!!useAddon||matte;
    if(!resumeEdited)resume.checked=png;
    const allow=engine.value==='trace'&&!png&&blur.value==='1';
    upscale.closest('label').hidden=!allow;
    const reconstruct=allow&&upscale.value!=='native';
    temporal.disabled=reconstruct;
    temporal.checked=!matte&&(reconstruct||(temporalPreference??(!png&&engine.value==='trace'&&oidn.checked&&!resume.checked)));
    resume.parentNode.hidden=temporal.checked||useAddon;
    sound.parentNode.hidden=png||!(s.clip.sounds?.length||s.clip.audio);
    shutter.parentNode.hidden=blur.value==='1';
    try{
      if(useAddon)neural=addon.value();
      const plan=framePlan(s.clip,range());
      info.textContent=dimensions().join(' × ')+'　'+plan.count+' 帧　'+Number(plan.fps.toFixed(3))+' fps'+(png?(format.value==='folder'?'　逐帧写入独立子目录':'　长序列自动分包，请允许多文件下载'):'')+(neural?'　神经重建':temporal.checked?'　跨帧降噪需要连续渲染':'');
      go.disabled=false;
    }catch(e){info.textContent=e.message;go.disabled=true;}
  }
  const cancel=button('取消',()=>s.exporting?s.cancel():dialog.close());
  const go=button('开始导出',async()=>{
    const [w,h]=dimensions();
    const busy=b=>{
      form.inert=b;
      addon?.busy(b);
      const selects=[size,scale,format,engine,blur,upscale];
      for(const n of [go,...selects,start,end,step,...presets.children,count,oidn,guides,alpha,resume,sound,shutter,temporal])n.disabled=b;
      selects.forEach(n=>syncSelectMenu(n));
    };
    if(s.exporting)return;
    update();
    if(go.disabled)return;
    if(!effects.hidden&&!form.checkValidity()){effects.open=true;form.reportValidity();return;}
    if(neural&&!activeExtension('neural-render')){refresh();return;}
    busy(true);info.textContent='准备渲染…';
    const trace=engine.value==='trace',png=['png','folder','crypto'].includes(format.value);
    const options={...range(),trace,samples:trace?samples:1,oidn:trace&&oidn.checked,
      guides:trace&&oidn.checked&&guides.checked&&!(png&&alpha.checked),transparent:png&&alpha.checked,resume:!temporal.checked&&resume.checked,
      upscale:trace&&!png&&blur.value==='1'?upscale.value:'native',
      sound:!png&&sound.checked,blur:+blur.value,shutter:+shutter.value/360,temporal:temporal.checked ? .65 : 0};
    const nodes=readNodes();
    if(format.value==='crypto')Object.assign(options,{matte:true,transparent:false});
    else if(nodes.length)options.composite=nodes;
    if(neural)Object.assign(options,{neural,oidn:true,guides:true,temporal:.65,resume:false});
    try{
      const directory=format.value==='folder'?await window.showDirectoryPicker({mode:'readwrite',id:'arachne-frames'}):undefined;
      await s.output(png?'png':format.value,w,h,(n,count,status)=>info.textContent=(status||'正在导出')+' '+n+' / '+count,options,directory);
      dialog.close();
    }catch(e){busy(false);update();info.textContent=e.name==='AbortError'?'已取消导出':e.message;return;}
    busy(false);update();
  },'motion-primary');
  dialog.oncancel=e=>{if(s.exporting){e.preventDefault();s.cancel();}};
  body.append(info);foot.append(cancel,go);dialog.append(header,body,foot);document.body.append(dialog);
  [size,scale,format,engine,blur,upscale].forEach(n=>enhanceSelectMenu(n));
  return {open(){
    if(s.pending)return ctx.error(Error('请先插帧或还原当前修改，再导出动画'));
    s.stop();applyRange([s.clip.start,s.clip.end]);dialog.showModal();refresh();
  },dispose(){window.removeEventListener('arachne-extensions',changed);unload();s.cancel();dialog.remove();}};
}

const motionIcons={
  range:'<path d="M5 4H2v12h3m10-12h3v12h-3M5 10h10M8 7l-3 3 3 3m4-6 3 3-3 3"/>',
  first:'<path d="M4 4v12"/><path d="M15 4.5 7 10l8 5.5Z" fill="currentColor"/>',
  prev:'<path d="M6 6 2 10l4 4"/><path d="m13 5-5 5 5 5 5-5Z" fill="currentColor"/>',
  play:'<path d="M5 3.5v13L16 10Z" fill="currentColor"/>',
  pause:'<path d="M6 5v10m8-10v10" stroke-width="3.5"/>',
  loop:'<path d="m12 2 3 3-3 3M15 5H6a4 4 0 0 0-4 4v2m6 7-3-3 3-3m-3 3h9a4 4 0 0 0 4-4V9"/>',
  add:'<path d="m8 3 6 7-6 7-6-7Z" fill="currentColor" fill-opacity=".2"/><path d="M14 5h5m-2.5-2.5v5"/>',
  remove:'<path d="m8 3 6 7-6 7-6-7Z"/><path d="M14 5h5"/>'
};
function glyph(icon){
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('viewBox','0 0 20 20');svg.setAttribute('aria-hidden','true');
  svg.innerHTML=motionIcons[icon];
  return svg;
}
function openTools(ctx,s,index,edits){
  s.stop();
  const dialog=el('dialog','motion-export'),body=el('div','motion-inspector');
  const panel=el('header','','关键帧与时间标记　第 '+s.frame+' 帧');
  const {clip,frame,current,selection}=s;
  const run=fn=>()=>{
    dialog.close();
    if(!ctx.host.isConnected||s.disposed)return;
    if(clip!==s.clip||frame!==s.frame||current!==s.current||selection!==s.selection)
      return ctx.error(Error('时间轴已变化，请重新打开关键帧设置'));
    fn();
  };
  const row=(...actions)=>{
    const r=el('div','motion-actions');body.append(r);
    for(const [name,fn] of actions)r.append(button(name,run(fn)));
  };
  const [a,b]=s.clip.preview||[s.clip.start,s.clip.end];
  body.append(el('p','motion-tip','Shift 点选或拖框多选　已选 '+edits.selection.size+' 项'));
  row(['全选',edits.selectAll],['复制',edits.copy],['粘贴',edits.paste],['删除所选',()=>edits.batchEdit({remove:true})]);
  let factor=1,offset=0;
  field(body,'移动帧数',num('移动帧数',0,-100000,100000,1,x=>offset=x));
  field(body,'时间缩放 %',num('时间缩放百分比',100,1,10000,.1,x=>factor=x/100));
  row(['以当前帧为中心应用',()=>edits.batchEdit({offset,scale:factor,pivot:s.frame})]);
  const i=Number(index),key=s.key();
  if(key&&edits.canEdit()&&hasChannel(key,i)){
    const label=groups[s.current.kind].find(([,axis])=>axis===i)?.[0];
    body.append(el('h4','',label+'　独立插值'));
    const modes=[['auto','自动平滑'],['bezier','手动贝塞尔'],['linear','线性'],['step','恒定']];
    row(...modes.map(([mode,name])=>[name,()=>s.changeKey({curves:{...key.curves,[i]:{...key.curves?.[i],mode}}})]));
  }
  field(body,'拖动吸附',select('拖动吸附',[['off','整帧'],['markers','时间标记'],['seconds','整秒'],['playhead','播放头']],s.snap,v=>s.snap=v));
  const track=s.track();
  if(track&&edits.canEdit()&&index!==''&&(track.kind!=='camera'||i<6)){
    const name=groups[track.kind].find(([,axis])=>axis===i)?.[0];
    const mod=track.modifiers?.[i]||{};
    body.append(el('h4','',name+'　曲线修改器'));
    const cycle=field(body,'循环',el('input'));cycle.type='checkbox';cycle.checked=!!mod.cycle;
    const noise=field(body,'噪波强度',num('噪波强度',mod.noise||0,0,10000,.001,()=>{}));
    const period=field(body,'噪波间隔',num('噪波间隔',mod.period||8,1,100000,1,()=>{}));
    row(['应用修改器',()=>{
      const modifiers={...track.modifiers};
      if(cycle.checked||+noise.value)modifiers[i]={cycle:cycle.checked,noise:+noise.value,period:+period.value};
      else delete modifiers[i];
      s.patchTrack(track,{modifiers});
    }]);
    if(track.path&&i<3)body.append(el('p','motion-tip','如需简化位置关键帧，请先关闭“沿位置关键帧平滑行进”。'));
    else{
      const tol=field(body,'简化容差',num('简化容差',.001,0,10000,.001,()=>{}));
      row(['简化线性关键帧',()=>s.patchTrack(track,{keys:simplifyChannel(track,i,+tol.value)})]);
    }
  }
  body.append(el('h4','','局部预览'));
  let lo=a,hi=b;
  field(body,'预览起点',num('预览起点',a,s.clip.start,s.clip.end,1,x=>lo=x));
  field(body,'预览终点',num('预览终点',b,s.clip.start,s.clip.end,1,x=>hi=x));
  row(['使用预览范围',()=>lo<=hi?s.write({...s.clip,preview:[lo,hi]},lo):ctx.error(Error('预览起点不能大于终点'))],
      ['恢复全段',()=>s.write({...s.clip,preview:undefined})]);
  const markers=s.clip.markers||[],mark=markers.find(m=>m.frame===s.frame);
  body.append(el('h4','','标记与切镜'));
  row([mark?'重命名标记':'添加标记',()=>mark?edits.markers.rename(mark):edits.markers.add()],
    ['删除标记',()=>edits.markers.remove(new Set([s.frame]))]);
  const shots=s.document.paint.renderBookmarks||[];
  field(body,'绑定机位',select('绑定机位',[['','无'],...shots.map(b=>[b.id,b.name])],mark?.bookmark||'',v=>run(()=>edits.markers.bind(v))()));
  if(markers.length)field(body,'跳至标记',select('跳至标记',[['','选择标记'],...markers.map(m=>[m.frame,m.frame+'　'+m.name])],'',v=>run(()=>s.seek(+v))()));
  dialog.append(panel,body,button('关闭',()=>dialog.close(),'motion-wide'));document.body.append(dialog);
  dialog.onclose=()=>{dialog.remove();ctx.host.querySelector('canvas')?.focus();};
  dialog.showModal();dialog.querySelectorAll('select').forEach(n=>enhanceSelectMenu(n));
}
// Keep the same numeric controls and automation targets at every width.
function rangePanel(ctx,range){
  const toggle=el('button','motion-range-toggle'),panel=el('div','motion-range-fields');
  toggle.type='button';toggle.hidden=true;toggle.dataset.flow='timeline.range';
  toggle.setAttribute('aria-label','动画范围与帧率');
  toggle.setAttribute('aria-expanded','false');
  toggle.setAttribute('aria-haspopup','dialog');
  toggle.popoverTargetElement=panel;
  const label=el('span','');
  toggle.append(label,glyph('range'),el('span','','▾'));
  range.append(toggle,panel);
  function position(){
    if(!panel.matches(':popover-open'))return;
    const rect=toggle.getBoundingClientRect(),{width,height}=panel.getBoundingClientRect();
    positionPopup(panel,fitMenuAxis(rect.right-width,innerWidth,width),chromeMenuTop(rect.top,rect.bottom,height,innerHeight));
  }
  panel.addEventListener('beforetoggle',e=>{
    const opening=e.newState==='open';
    toggle.setAttribute('aria-expanded',String(opening));
    if(opening)requestAnimationFrame(position);
  });
  let width=ctx.host.clientWidth,component=false;
  function fit(){
    const compact=width<(component?960:760);
    if(compact===toggle.hidden){
      if(compact){
        panel.popover='auto';panel.setAttribute('role','dialog');
        panel.setAttribute('aria-label','动画范围与帧率');
      }else{
        if(panel.matches(':popover-open'))panel.hidePopover();
        panel.removeAttribute('popover');panel.removeAttribute('role');panel.removeAttribute('aria-label');
      }
      toggle.hidden=!compact;
    }
    position();
  }
  // Avoid a wide first layout which would reserve two scroll buttons
  // before the observer measures the compact toolbar.
  fit();
  const resize=new ResizeObserver(([entry])=>{width=entry.contentRect.width;fit();});
  resize.observe(ctx.host);
  return {panel,update(clip,showComponent){
    if(component!==showComponent){component=showComponent;fit();}
    const text=clip.start+' – '+clip.end;
    if(label.textContent!==text)label.textContent=text;
    toggle.title='动画范围 '+text+'，'+clip.fps+' fps';
  },dispose(){resize.disconnect();}};
}

function timeline(ctx,s){
  const bar=el('div','motion-bar'),exp=exporter(ctx,s);
  const sheet=mountSheet(ctx,s,groups,(mode,index)=>{
    if(view.value!==mode){
      view.value=mode;syncSelectMenu(view);view.onchange();
    }
    if(mode==='graph'&&component.value!==String(index)){
      component.value=index;syncSelectMenu(component);setAxis(index);
    }
  });
  const view=select('时间轴视图',[['sheet','摄影表'],['graph','曲线编辑器'],['ease','插值曲线']],'sheet',v=>{sheet.mode(v);sync('mode');});
  function icon(name,key,fn,reverse=false){
    const b=button(name,fn,'motion-icon','');
    b.append(glyph(key));if(reverse)b.classList.add('motion-flip');return b;
  }
  const play=icon('播放或暂停','play',s.play),loop=icon('循环播放','loop',s.toggleLoop);
  play.title='空格 播放或暂停，Esc 返回播放前的帧';
  const now=num('当前帧',1,0,100000,1,s.seek);
  function setAxis(value){
    sheet.component(Number(value));
    sync('component');
  }
  const component=select('曲线通道',[],0,setAxis);
  const auto=button('自动关键帧',s.toggleAuto,'motion-auto','●');
  const trail=button('显示运动路径',s.toggleTrail,'motion-trail','轨迹');
  const edits=sheet.commands;
  const menus=timelineMenus(ctx,s,edits,()=>openTools(ctx,s,component.value,edits));
  component.addEventListener('motionaxis',e=>{
    component.value=e.detail;syncSelectMenu(component);setAxis(e.detail);
  });
  const edit=el('div','motion-edit'),transport=el('div','motion-transport'),range=el('div','motion-range');
  const add=icon('插入或更新关键帧 · I','add',edits.save);
  const remove=icon('删除当前关键帧','remove',edits.remove);
  edit.append(view,component,...menus.buttons,add,remove,auto,trail);
  const first=icon('起始帧','first',()=>s.boundary(-1)),last=icon('结束帧','first',()=>s.boundary(1),true);
  for(const b of [first,last])b.classList.add('motion-boundary');
  const prev=icon('上一关键帧','prev',()=>edits.jump(-1)),next=icon('下一关键帧','prev',()=>edits.jump(1),true);
  for(const [control,key] of [[first,'Shift+←'],[last,'Shift+→'],[prev,'↑'],[next,'↓']])control.title+='  '+key;
  transport.append(first,prev,play,next,last,loop,now);
  bar.append(edit,transport,range);
  for(const [key,control] of Object.entries({frame:now,view,loop,auto,trail,insert:add,remove,component}))
    control.dataset.flow='timeline.'+key;
  const fields=[],limits=rangePanel(ctx,range);
  for(const [key,label,min,max] of [['start','开始',0,100000],['end','结束',0,100000],['fps','帧率',1,120]]){
    const input=num(label,s.clip[key],min,max,1,v=>{
      if(key==='start'&&v>s.clip.end||key==='end'&&v<s.clip.start){input.value=s.clip[key];ctx.error(Error('开始帧不能大于结束帧'));return;}
      s.write({...s.clip,[key]:v});
    });
    input.dataset.flow='timeline.'+key;
    const row=el('label','',label);row.append(input);fields.push([input,key]);limits.panel.append(row);
  }
  const output=button('导出动画',exp.open,'motion-output','');
  output.innerHTML=workspaceIcons.download;output.append(el('span','','导出动画'));
  range.append(output);ctx.tools.append(bar);
  function sync(reason){
    if(reason==='frame'&&s.playing){
      sheet.sync(reason);
      now.value=s.frame;
      const disabled=!edits.canRemove();
      if(remove.disabled!==disabled)remove.disabled=disabled;
      return;
    }
    auto.setAttribute('aria-pressed',s.auto);
    trail.setAttribute('aria-pressed',s.trail);
    now.value=s.frame;
    const symbol=s.playing?'pause':'play';
    if(play.dataset.icon!==symbol){play.replaceChildren(glyph(symbol));play.dataset.icon=symbol;}
    loop.setAttribute('aria-pressed',s.loop);
    for(const [n,key] of fields)n.value=s.clip[key];
    const valueMode=view.value==='graph';
    bar.classList.toggle('motion-graph',valueMode);
    limits.update(s.clip,valueMode);
    const holder=component.closest('.custom-select')||component;
    holder.hidden=!valueMode;
    if(component.dataset.kind!==s.current.kind){
      component.dataset.kind=s.current.kind;
      component.replaceChildren(...groups[s.current.kind].map(([name,i])=>new Option(name,i)));
      component.disabled=false;syncSelectMenu(component);sheet.component(0);
    }
    add.disabled=!s.current.target||!edits.canEdit();remove.disabled=!edits.canRemove();
    sheet.sync(reason);
  }
  const unregister=registerEditorCommands(ctx,null,null,()=>[
    ...menus.groups(),
    ['动画',[
      [play,'播放或暂停','play pause','空格'],[loop,'循环播放','loop'],
      [auto,'自动关键帧','auto keying'],[output,'导出动画','export animation video']
    ].map(([control,label,keys,shortcut])=>({label,keys,shortcut,enabled:!control.disabled,run:()=>control.click()}))]
  ]);
  sync.dispose=()=>{unregister();menus.dispose();limits.dispose();exp.dispose();sheet.dispose();};
  return sync;
}

export function registerAnimation(registry,bridge){
  let session;
  let unkeyed=false;
  const watchers=new Set();
  let activeJoint;
  function updateJoint(){
    const current=session?.disposed?null:session?.current;
    const id=['bone','ik'].includes(current?.kind)?current.target:null;
    if(id===activeJoint)return;
    activeJoint=id;
    for(const notify of watchers)notify();
  }
  for(const [name,mount] of [['timeline',timeline],['motion',inspector]])registry.register(name,ctx=>{
    if(name==='motion'&&ctx.workspaceName==='animation'&&bridge.film?.active)
      return bridge.film.mount(ctx,name);
    if(!session||session.disposed){
      session=createSession(ctx.project,bridge.animationViewport,ctx.error,bridge.animationPreviewPending);
      const source=bridge.film?.editingScene?bridge.film.current?.sourceFrame:undefined;
      const created=session;
      if(source!==undefined)queueMicrotask(()=>{if(!created.disposed)created.seek(source);});
    }
    const s=session,update=mount(ctx,s),detach=s.attach(reason=>{
      update(reason);updateJoint();
      if(unkeyed!==s.pending){unkeyed=s.pending;bridge.saveStateChanged?.();}
    });
    if(name==='timeline'&&ctx.workspaceName==='animation'&&bridge.film?.editingScene)
      ctx.tools.append(button('返回视频序列',()=>{if(!s.exporting)bridge.film.toggle();}));
    update('all');
    return {kind:name,sync:s.sync,isEditing:()=>s.exporting||s.saving||s.pending,
      pendingPose:()=>s.pending,dispose(){update.dispose?.();detach();updateJoint();}};
  });
  return {
    ready(){session?.sync();},
    observeJoint(fn){watchers.add(fn);return ()=>watchers.delete(fn);},
    get joint(){return activeJoint;},
    selectJoint(id,extend){if(session&&!session.disposed)session.select('bone',id,extend);}
  };
}
