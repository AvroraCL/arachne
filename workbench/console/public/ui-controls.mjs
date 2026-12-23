import {listenGestures,gestureFor} from './ui-gesture.mjs';
import {runViewport} from './viewport-commands.mjs';
import {planUIGesture} from './uv-selection-geometry.mjs';
import {readPath,until,delay,validateFlow} from './ui-flow.mjs';

// Explicit semantic IDs only. No arbitrary selector, eval or file inputs.
// Enumerate on demand: workspace switches replace the entire editor tree.
const stable={
  'paint-layer':'material.paint','fill':'material.fill','add-folder':'material.folder',
  'toggle-layer-search':'material.filter','layer-search':'material.search','layer-channel':'material.channel',
  undo:'history.undo',redo:'history.redo','asset-search':'library.search'
};
const destinations={
  viewport:['modeling','viewport'],texture:['material','textureSets'],material:['material','layers'],timeline:['animation','timeline'],
  motion:['animation','motion'],image:['drawing','imageLayers'],scene:['modeling','scene'],library:['material','library']
};
const visible=e=>!!e?.isConnected&&!e.closest('[hidden],[inert],details:not([open]) > :not(summary)')&&e.getClientRects().length>0&&getComputedStyle(e).visibility==='visible';
const readyViews=()=>[...document.querySelectorAll('.editor-viewport[data-state="ready"]')].filter(visible);

// The workbench records the revision when it submits the draw. The browser
// compositor can still be several frames behind, especially on software GL.
// Fence only explicit captures, never ordinary navigation or status queries.
export async function waitForViewportDraws(signal){
  signal.throwIfAborted();
  const pending=[];
  try{
    for(const view of readyViews()){
      const canvas=view.querySelector('canvas[data-frames]');
      if(!canvas)continue;
      const gl=canvas.getContext('webgl2');
      const sync=gl?.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
      if(!sync)throw Error('无法确认视口绘制完成');
      pending.push({gl,sync});
      gl.flush();
    }
    if(pending.length)await until(()=>pending.every(({gl,sync})=>{
      const result=gl.clientWaitSync(sync,0,0);
      if(result===gl.WAIT_FAILED||gl.isContextLost())throw Error('视口绘制期间图形设备连接中断');
      return result!==gl.TIMEOUT_EXPIRED;
    }),signal);
    return pending.length;
  }finally{
    for(const {gl,sync} of pending)gl.deleteSync(sync);
  }
}
const surface=e=>e.closest('.custom-select')?.querySelector('.custom-select-button')??e.closest('.workspace-range-field')??e;
const numeric=e=>e.type==='range'||e.type==='number';
const itemTarget=id=>/^viewport\.item\.(\d+)\.(position|rotation|dimensions)\.([xyz])$/.exec(id);
const value=e=>numeric(e)?e.valueAsNumber:e.value;
function description({id,e,face}){
  const attr=name=>e.hasAttribute('aria-'+name)?e.getAttribute('aria-'+name)==='true':undefined;
  const input=e.matches('input,select');
  return {id,label:(e.getAttribute('aria-label')||e.title||face.textContent).trim().slice(0,96),
    type:input?e.type:e.matches('button')?'button':'gesture',gesture:gestureFor(e)?(id.endsWith('.brush')?'stroke':'drag'):undefined,visible:visible(face),enabled:!e.matches(':disabled,[aria-disabled=true]'),
    pressed:attr('pressed'),expanded:attr('expanded'),selected:attr('selected'),
    value:input?value(e):undefined,options:e.options?[...e.options].slice(0,100).map(o=>o.value):undefined};
}
function catalogue(){
  const items=[];
  function add(id,e){if(e)items.push({id,e,face:surface(e)});}
  for(const [key,id] of Object.entries(stable))add(id,document.getElementById(key));
  const all=q=>document.querySelectorAll(q);
  for(const e of all('[data-area-mode]'))add('workspace.'+e.dataset.areaMode,e);
  for(const e of all('.editor-area[data-editor] [data-flow]'))add(e.dataset.flow,e);
  // Context-action popovers live under document.body rather than an editor.
  // Expose only the explicitly marked native add-mesh menu items while open.
  for(const e of all('.scene-context-menu:popover-open > button[data-flow]'))
    if(/^viewport\.add\.mesh(?:\.[a-z]+)?$/.test(e.dataset.flow))add(e.dataset.flow,e);
  for(const e of all('.texture-set-row'))add('texture.slot.'+e.getAttribute('aria-label'),e);
  for(const e of all('.motion-tabs [data-tab]'))add('motion.tab.'+e.dataset.tab,e);
  for(const e of all('.editor-area .model-sidebar-handle'))add(e.closest('.editor-area').dataset.editor+'.sidebar',e);
  for(const e of all('[data-scene-object-id] .editor-layer-name'))add('scene.object.'+e.closest('[data-scene-object-id]').dataset.sceneObjectId,e);
  for(const row of all('#layers [data-layer-id]')){
    for(const [op,selector] of Object.entries({select:'.layer-select',visibility:'.layer-visibility',
      opacity:'.layer-inline-opacity input',blend:'.layer-inline-blend select',fold:'.layer-disclosure'}))
      add('material.'+op+'.'+row.dataset.layerId,row.querySelector(selector));
  }
  return items;
}
function unique(entries,id){
  const candidates=entries.filter(c=>c.id===id&&visible(c.face));
  if(candidates.length>1)throw Error('存在多个同名控件，请先最大化目标区域 · '+id);
  return candidates[0];
}
const emit=(e,type)=>e.dispatchEvent(new Event(type,{bubbles:true}));
function validateValue(e,v){
  if(e.matches('select')){
    if(![...e.options].some(o=>o.value===String(v)&&!o.disabled&&!o.hidden))throw Error('无效的选项');
  }else if(e.matches('input')){
    const test=e.cloneNode();test.value=String(v);
    if(!test.checkValidity()||(numeric(test)?test.valueAsNumber!==v:test.value!==v))throw Error('参数超出有效范围');
  }else if(typeof v!=='boolean'||!e.matches('button[aria-expanded],button[aria-pressed]'))throw Error('此控件不可赋值');
}
export function controls({areas,read,busy,previewPending,queue,project,layerSelection},driver){
  const view=()=>{
    const views=readyViews();
    return views.length===1?areas.editorFor(views[0]):null;
  };
  const snapshot=()=>({project:read()?.id,revision:read()?.revision,workspace:areas.name,
    viewportReady:!!view(),layers:read()?.paint.layers.length,layer:project.layerId,
    slot:project.document?.source.material,selection:project.scene?.selectedIds?.slice()});
  const inFrame=()=>!busy()&&!view()?.viewport?.viewMoving();
  // Geometry can accept camera moves while the live material compositor is
  // still uploading the first full-resolution slot frames. Only poll this on
  // demand, never in the ordinary viewport loop or every CLI receipt.
  const settled=editor=>!editor?.viewport?.viewMoving()&&!editor?.viewport?.slotPreviewPending();
  const previewSettled=editor=>!busy()&&!previewPending()&&settled(editor);
  async function verify(path,expected,signal){
    const {id,revision}=read();
    const r=await fetch('/api/projects/'+id,{signal,cache:'no-store'});
    if(!r.ok)throw Error('无法回读工程');
    const saved=await r.json();
    if(saved.revision!==revision||readPath(saved,path)!==expected)throw Error('工程回读与工作台不一致 · '+path);
  }
  async function idle(signal){
    await Promise.race([queue(),new Promise((_,reject)=>{
      if(signal.aborted)reject(signal.reason);
      else signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    })]);
    await until(inFrame,signal);
    await delay(24,signal);
    await until(inFrame,signal);
  }
  async function dispatch(e,op,signal,v){
    signal.throwIfAborted();
    if(!visible(surface(e))||e.matches(':disabled'))throw Error('控件已被替换或不可用');
    if(op==='set'&&e.matches('button')){
      const actual=e.getAttribute('aria-expanded')??e.getAttribute('aria-pressed');
      if(String(v)!==actual)await dispatch(e,'click',signal);
      return;
    }
    if(op==='set'&&e.matches('select')&&surface(e)!==e){
      const trigger=surface(e);
      const option=[...e.options].find(o=>o.value===String(v));
      if(!option)throw Error('选项已变化');
      await dispatch(trigger,'click',signal);
      const menu=document.getElementById(trigger.getAttribute('aria-controls'));
      const choice=document.getElementById(menu?.id+'-option-'+option.index);
      if(!choice||!menu?.contains(choice))throw Error('下拉菜单已关闭');
      choice.scrollIntoView({block:'nearest'});
      await dispatch(choice,'click',signal);
      return;
    }
    if(driver&&e.type!=='color'){
      // The isolated browser test driver sends real OS-style input. A nonce
      // pins this exact instance, never silently retarget a changed control.
      const token=crypto.randomUUID();
      e.dataset.flowHit=token;
      // The optional native test driver is asynchronous. Pin the intended
      // node/field so a reused N-panel DOM input cannot change another object.
      if(itemTarget(e.dataset.flow))e.dataset.flowExpected=e.dataset.flow;
      try{await driver({op,token,value:v,scrub:!!e.closest('.workspace-range-field')});}
      finally{delete e.dataset.flowHit;delete e.dataset.flowExpected;}
    }else if(op==='click'){
      e.focus({preventScroll:true});e.click();
    }else{
      // Native N-panel transform inputs bind their intended object on focus.
      // Never dispatch a change to an unfocused/rebound target.
      if(e.dataset.flow?.startsWith('viewport.item.')){
        const id=e.dataset.flow;
        if(document.querySelector('.workspace-range-editor'))throw Error('请先结束当前数值编辑');
        e.focus({preventScroll:true});
        if(document.activeElement!==e||e.dataset.flow!==id||!visible(surface(e))||e.disabled)
          throw Error('物体数值控件焦点已变化');
      }
      e.value=String(v);emit(e,'input');emit(e,'change');
    }
  }
  function guardModelTarget(id){
    if(!id.startsWith('viewport.add')&&!itemTarget(id))return;
    const mode=unique(catalogue(),'viewport.mode')?.e;
    if(mode?.value!=='object')throw Error('请先进入物体模式');
    const target=itemTarget(id),selection=project.scene?.selectedIds;
    if(target&&(!Array.isArray(selection)||selection.length!==1||selection[0]!==Number(target[1])))
      throw Error('请先单独选择目标物体 · '+target[1]);
  }
  async function locate(step,signal){
    const id=step.target,find=key=>unique(catalogue(),key);
    const scope=id.split('.')[0];
    const [workspace,editor]=['image.brush','image.transform'].includes(id)?['drawing','image']:Object.hasOwn(destinations,scope)?destinations[scope]:[];
    async function reveal(key){
      const c=await until(()=>find(key),signal);
      await dispatch(c.e,'click',signal);
      await idle(signal);
    }
    if(!find(id)&&workspace){
      if(areas.name!==workspace)await reveal('workspace.'+workspace);
      if(!find(id)&&![...document.querySelectorAll('.editor-area[data-editor="'+editor+'"]')].some(visible)){
        areas.openEditor(editor,{placement:'sidebar'});await idle(signal);
      }
    }
    guardModelTarget(id);
    if(id.startsWith('viewport.add.mesh')&&!find(id)){
      if(!find('viewport.add.mesh'))await reveal('viewport.add');
      if(id!=='viewport.add.mesh'&&!find(id))await reveal('viewport.add.mesh');
    }
    if(itemTarget(id)&&!find(id)){
      if(find('viewport.sidebar'))await reveal('viewport.sidebar');
      const tab=find('viewport.sidebar.item')?.e;
      if(tab&&document.getElementById(tab.getAttribute('aria-controls'))?.hidden)await reveal('viewport.sidebar.item');
      const summary=find('viewport.sidebar.transform')?.e;
      if(summary&&!summary.parentElement.open)await reveal('viewport.sidebar.transform');
      guardModelTarget(id);
      if(!find(id))throw Error('目标数值字段不可用（旋转需要 XYZ 欧拉顺序）');
    }
    if(id.startsWith('texture.')&&!find(id)){
      if(/^texture\.(number|color|diameter|apply|remove|brush)$/.test(id)){
        if(find('texture.tab.udim'))await reveal('texture.tab.udim');
        else if(find('texture.expand')?.e.getAttribute('aria-expanded')==='false')await reveal('texture.expand');
      }else if(/^texture\.(slot\.|size$|channel$|expand$)/.test(id)&&find('texture.tab.slots'))await reveal('texture.tab.slots');
    }
    if(!find(id)&&id==='material.search')await reveal('material.filter');
    if(id.startsWith('history.')&&!document.getElementById('undo').closest('details').open){
      const summary=document.getElementById('undo').closest('details').querySelector('summary');
      if(driver)await dispatch(summary,'click',signal);else summary.parentElement.open=true;
    }
    const c=await until(()=>{
      const item=find(id);
      return item&&(step.op==='reveal'||description(item).enabled)?item:null;
    },signal);
    if(step.op==='set'){
      validateValue(c.e,step.value);
      if(c.e.matches('button')&&step.value===false&&id.startsWith('viewport.shading.'))
        throw Error('请选择要启用的着色方式');
    }
    if(step.op==='click'&&!c.e.matches('button,summary'))throw Error('请使用 set 设置控件值');
    c.face.scrollIntoView({block:'nearest',inline:'nearest',behavior:'instant'});
    return c;
  }
  const layerIds=()=>new Set(project.document.paint.layers.map(l=>l.id));
  const bindings=new Map();
  const resolveId=id=>bindings.get(id)??id;
  async function gesture(step,c,signal,issue,show){
    const {value:v,target}=step;
    const play=async draw=>{
      if(!show)return;
      const frames=planUIGesture(step);
      await show.gesture(frames,draw,signal,v.kind==='layer');
    };
    if(step.op==='stroke'||target==='timeline.scrub'||target==='timeline.keys'||target==='viewport.transform'||target==='image.transform'){
      const run=gestureFor(c.e);
      if(!run)throw Error('该控件未登记轨迹');
      const editor=target.startsWith('viewport.')||target==='texture.brush'?await until(view,signal):null;
      if(step.op==='drag'&&v.kind!==({'timeline.keys':'keys','timeline.scrub':'value','viewport.transform':'objects','image.transform':'layout'})[target])
        throw Error('拖动目标类型不匹配');
      await run(v,play,signal,issue,editor);
      return;
    }
    if(v.kind==='layer'){
      const image=target.startsWith('image.'),prefix=image?'image.select.':'material.select.';
      const id=target.slice(prefix.length);
      const selection=image?project.imageContext?.layerIds:layerSelection();
      if(selection?.length>1&&selection.includes(id))throw Error('请先取消多选');
      if(id===v.to||!c.e.draggable)throw Error('无法拖动该图层');
      const dest=await locate({op:'reveal',target:prefix+v.to},signal);
      const row=dest.e.closest(image?'[data-image-layer-id]':'[data-layer-id]');
      const transfer=new DataTransfer();
      const fire=(el,type,x,y)=>el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,
        dataTransfer:transfer,clientX:x,clientY:y}));
      const a=c.face.getBoundingClientRect(),b=row.getBoundingClientRect();
      const x=a.x+a.width/2,y=a.y+a.height/2;
      const end=b.y+b.height*({above:.12,inside:.5,below:.88}[v.placement]);
      if(!fire(c.e,'dragstart',x,y))throw Error('图层拖动已被拒绝');
      try{
        await play(i=>i?[x,end]:[x,y]);
        signal.throwIfAborted();
        if(fire(row,'dragover',x,end)||(image?row.dataset.dropEdge:row.dataset.layerDrop)!==v.placement)throw Error('目标位置不可用');
        issue();
        if(fire(row,'drop',x,end))throw Error('放置未生效');
      }finally{fire(c.e,'dragend',x,end);}
      return;
    }
    if(!numeric(c.e))throw Error('拖动目标必须是数值控件');
    const end=v.path.at(-1)[1];
    validateValue(c.e,end);
    const rect=c.face.getBoundingClientRect(),start=v.path[0][1];
    const span=Number(c.e.max)-Number(c.e.min)||240*Number(c.e.step||1);
    await play(i=>{
      const n=v.path[i][1];
      return [rect.x+rect.width/2+Math.max(-150,Math.min(150,240*(n-start)/span)),rect.y+rect.height/2,n];
    });
    signal.throwIfAborted();
    issue();await dispatch(c.e,'set',signal,end);
  }
  return {snapshot,locate,idle,view,verify,layerIds,
    viewport:value=>runViewport(areas,read(),value),
    resetBindings(){bindings.clear();},
    bind(key,previous){
      const added=[...layerIds()].filter(id=>!previous.has(id));
      if(added.length!==1)throw Error('无法确定本次新建的图层');
      bindings.set(key,added[0]);
    },
    resolve(step){
      if(!bindings.size)return step;
      const s={...step};
      if(s.target?.startsWith('material.')){
        const keys=s.target.split('.');keys[2]&&=resolveId(keys[2]);s.target=keys.join('.');
      }
      if(step.op==='stroke'&&step.target==='viewport.brush')s.value={...step.value,layer:resolveId(step.value.layer)};
      if(step.value?.kind==='layer')s.value={...step.value,to:resolveId(step.value.to)};
      return s;
    },
    query(prefix=''){return catalogue().filter(c=>c.id.startsWith(prefix)&&visible(c.face)).map(description);},
    read(target,path){
      if(!target){
        if(path==='viewport.previewReady'){
          const editor=view();
          return !!editor&&previewSettled(editor);
        }
        if(path.startsWith('viewport.'))return readPath(view()?.viewportInfo?.(),path.slice(9));
        if(path.startsWith('paint.'))return readPath(read(),path);
        if(path.startsWith('camera.'))return readPath(view()?.viewport.readCamera(),path.slice(7));
        return readPath(snapshot(),path);
      }
      const item=unique(catalogue(),target);
      return readPath(item?description(item):{visible:false},path);
    },
    async perform(step,c,signal,issue,show){
      if(document.querySelector('dialog[open]'))throw Error('请先处理对话框');
      if(step.op==='duplicate'){
        const editor=await until(view,signal);
        await editor.replayDuplicate(step.value,signal,issue);
        return;
      }
      if(step.op==='objects'){
        runViewport(areas,read(),step.value,issue);
        return;
      }
      if(step.op==='view'){
        if(![...document.querySelectorAll('.editor-area[data-editor="viewport"]')].some(visible)){
          areas.openEditor('viewport');
          await idle(signal);
        }
        const editor=await until(view,signal);
        issue();if(!editor.flowView(step.value))throw Error('视口暂不可操作');
        return;
      }
      if(unique(catalogue(),step.target)?.e!==c.e)throw Error('控件已变化');
      guardModelTarget(step.target);
      if((itemTarget(step.target)||/^viewport\.add\.mesh\.[a-z]+$/.test(step.target))&&step.writes!==1)
        throw Error('此建模命令须声明一次工程写入');
      if(itemTarget(step.target)&&document.querySelector('.workspace-range-editor'))throw Error('请先结束当前数值编辑');
      if(step.op==='stroke'||step.op==='drag')return gesture(step,c,signal,issue,show);
      issue();await dispatch(c.e,step.op,signal,step.value);
      if(step.target.startsWith('workspace.')&&areas.name!==step.target.slice(10))throw Error('工作区未切换，请先完成当前编辑');
    },
    async checkpoint(point,signal){
      // Geometry-ready can precede the full-resolution material frame.
      // Camera commands require a unique view. A checkpoint captures *all*
      // visible editors, including the second side of a split.
      const ready=()=>!busy()&&!previewPending()&&
        ![...document.querySelectorAll('.editor-viewport[data-state="loading"]')].some(visible)&&
        readyViews().every(el=>settled(areas.editorFor(el)));
      do{
        await until(ready,signal);
        await new Promise((resolve,reject)=>{
          let frame=requestAnimationFrame(()=>{
            frame=requestAnimationFrame(()=>{signal.removeEventListener('abort',stop);resolve();});
          });
          function stop(){cancelAnimationFrame(frame);reject(signal.reason);}
          if(signal.aborted)stop();else signal.addEventListener('abort',stop,{once:true});
        });
        signal.throwIfAborted();
        if(ready())await waitForViewportDraws(signal);
      }while(!ready());
      if(point.revision!==snapshot().revision)throw Error('检查点等待期间工程发生变更');
      point.camera=view()?.viewport.readCamera();
      return driver?.({op:'checkpoint',point});
    }
  };
}

export function recordFlow(host){
  const abort=new AbortController(),steps=[],warnings=new Set();
  const listen=(event,fn)=>document.addEventListener(event,fn,{capture:true,signal:abort.signal});
  const encoder=new TextEncoder();
  const size=step=>encoder.encode(JSON.stringify(step)).length+1;
  let bytes=0,full=false;
  function pop(){bytes-=size(steps.pop());}
  function push(step){
    if(full)return;
    bytes+=size(step);
    if(bytes>990000){warnings.add('接近 1 MB，后续步骤未录制，请分段保存');full=true;return;}
    if(steps.length>=1000){warnings.add('超过 1000 步，后续操作未录制');full=true;return;}
    steps.push(step);
  }
  push({op:'click',target:'workspace.'+host.snapshot().workspace});
  const camera=()=>host.view()?.viewport.readCamera();
  let last=camera();
  function capture(){
    const pose=camera();
    if(!full&&pose&&last&&JSON.stringify(last)!==JSON.stringify(pose)){
      if(steps.at(-1)?.op==='view')pop();
      push({op:'view',value:pose});
    }
    last=pose;
  }
  let create=null,slider=null;
  function bindCreated(){
    if(!create)return;
    const ids=[...host.layerIds()].filter(id=>!create.before.has(id));
    if(ids.length===1){
      bytes-=size(create.step);
      create.step.bind=ids[0];create.step.writes=1;
      bytes+=size(create.step);
    }
    create=null;
  }
  listenGestures((step,warning)=>{
    if(full)return;
    if(!step){warnings.add(warning);return;}
    bindCreated();
    if(step.target==='viewport.transform'||step.op==='stroke'&&step.target!=='image.brush'){
      const pose=camera();
      if(!pose){warnings.add('视口不唯一，未录制操作');return;}
      if(steps.at(-1)?.op==='view')pop();
      push({op:'view',value:pose});last=pose;
      if(step.target==='viewport.brush')step.value.slot=host.snapshot().slot;
    }
    try{
      const saved=JSON.parse(JSON.stringify(step));
      if(saved.op==='duplicate')validateFlow({version:1,steps:[saved]});
      else planUIGesture(saved);
      push(saved);
    }catch(e){warnings.add('无法录制本次轨迹 · '+e.message);}
  },abort.signal);
  listen('pointerdown',e=>{
    if(e.button!==0)return;
    slider=null;
    const field=e.target.closest('.workspace-range-field');
    if(!field)return;
    const item=catalogue().find(c=>c.face===field&&numeric(c.e));
    if(item)slider={e:item.e,started:performance.now(),path:[[0,value(item.e)]]};
  });
  listen('pointercancel',()=>{slider=null;});
  function handle(event){
    const el=event.target;
    if(full)return;
    if(event.type==='input'&&slider?.e===el&&el.closest('[data-dragging]')){
      if(slider.path.length<=8192)slider.path.push([Math.round(performance.now()-slider.started),value(el)]);
      return;
    }
    const item=catalogue().find(c=>c.e===el||c.e.matches('button')&&c.e.contains(el));
    if(!item){
      if(el.closest('.workspace-range-editor,.custom-select-menu,.custom-select-button'))return;
      if(el.closest('.editor-area button:not(.custom-select-button),.editor-area input:not([type=file])'))warnings.add('部分控件尚未注册');
      return;
    }
    const {e,id}=item;
    bindCreated();
    if(event.type==='click'&&e.matches('button,summary')){
      if(event.shiftKey||event.altKey||event.metaKey||event.ctrlKey){warnings.add('组合键点击未录制');return;}
      capture();
      if(['texture.expand','texture.brush','material.filter','viewport.overlays','timeline.loop','timeline.auto','timeline.trail'].includes(id)){
        const state=e.getAttribute('aria-expanded')??e.getAttribute('aria-pressed');
        push({op:'set',target:id,value:state!=='true'});
      }else{
        const step={op:'click',target:id};
        if(/^viewport\.add\.mesh\.[a-z]+$/.test(id))step.writes=1;
        if(['viewport.paintLayer','material.paint','material.fill','material.folder'].includes(id))create={before:host.layerIds(),step};
        push(step);
      }
      if(id.startsWith('workspace.'))last=null;
    }else if(event.type!=='click'&&e.matches('input,select')){
      if(event.type==='input'&&e.type!=='search')return;
      if(!e.checkValidity())return;
      capture();
      if(slider?.e===e&&slider.path.length>1&&slider.path.at(-1)[1]===value(e)){
        if(slider.path.length<=8192)push({op:'drag',target:id,value:{kind:'value',path:slider.path},
          ...itemTarget(id)&&{writes:1}});
        else warnings.add('拖动轨迹过长，未录制');
        slider=null;return;
      }
      if(e.type==='search'&&steps.at(-1)?.target===id)pop();
      push({op:'set',target:id,value:value(e),...itemTarget(id)&&{writes:1}});
    }
  }
  for(const event of ['click','change','input'])listen(event,handle);
  listen('viewport-interaction',event=>{if(event.detail.active)last=camera();else capture();});
  listen('wheel',event=>{if(event.target.closest('.editor-viewport'))last??=camera();});
  listen('keydown',event=>{
    if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==='z'&&!event.target.matches('input,textarea')){
      capture();push({op:'click',target:event.shiftKey?'history.redo':'history.undo'});
    }
  });
  return ()=>{abort.abort();bindCreated();capture();return {script:{version:1,steps},warnings:[...warnings]};};
}
