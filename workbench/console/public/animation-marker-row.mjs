import {createContextActions} from './area-chrome.mjs';
import {markerName,selectedColumns,shiftMarkers} from './animation-markers.mjs';
import {frameOffsetText} from './animation-navigation.mjs';
import {packCamera} from './animation-view.mjs';
import {compositionKey} from './text-input.mjs';
import {workspaceIcons} from './workspace-icons.mjs';

const empty=[];
const byFrame=(a,b)=>a.frame-b.frame;

// A separate strip keeps hit targets and labels clear of the lowest keys
// and of the optional sound tracks. It is absent on unmarked timelines.
export function mountMarkerRow({s,ctx,plot,side,sound,x,draw,edits,blocked}){
  const lane=document.createElement('div'),header=document.createElement('button');
  lane.className='motion-markers';lane.tabIndex=-1;
  lane.setAttribute('role','group');lane.setAttribute('aria-label','时间标记');
  header.type='button';header.className='motion-marker-label';
  header.setAttribute('aria-label','跳至标记');
  lane.hidden=header.hidden=true;side.insertBefore(header,sound);plot.append(lane);
  const menu=createContextActions('时间标记操作',ctx.error);
  const list=createContextActions('跳至标记',ctx.error);
  list.bindTrigger(header);
  let source,ordered=empty,chosen=new Set(),generation=0,documentId,display,drag,editor;
  const here=()=>ordered.find(m=>m.frame===s.frame);
  const single=()=>chosen.size===1?ordered.find(m=>chosen.has(m.frame)):undefined;
  function select(set){chosen=set;generation++;}
  function pick(frame,seek=true){
    select(new Set([frame]));
    if(seek&&frame!==s.frame)s.seek(frame);
    else draw();
  }
  function sync(){
    const marks=s.clip.markers||empty;
    if(marks===source&&s.document?.id===documentId)return;
    if(documentId!==s.document?.id)select(new Set());
    documentId=s.document?.id;
    if(drag)cancel(false);
    editor?.close();menu.close();list.close();
    source=marks;ordered=marks.slice().sort(byFrame);
    chosen=new Set(ordered.filter(m=>chosen.has(m.frame)).map(m=>m.frame));
    display=null;
    lane.hidden=header.hidden=!marks.length;
    header.textContent='标记  '+marks.length;
  }
  async function save(markers,selection,at=s.frame){
    const id=documentId,previous=generation;
    if(s.exporting||!ctx.host.isConnected)return;
    const committed=await s.write({...s.clip,markers},at);
    if(committed&&id===documentId&&generation===previous&&lane.isConnected){
      select(selection);draw();
    }
  }
  function replace(mark){
    const rows=ordered.filter(m=>m.frame!==mark.frame);
    return save([...rows,mark].sort(byFrame),new Set([mark.frame]));
  }
  function add(){
    s.stop();
    if(here()){pick(s.frame,false);return;}
    return replace({frame:s.frame,name:'标记 '+s.frame});
  }
  function remove(frames=chosen){
    if(!frames.size)return;
    const rest=ordered.filter(m=>!frames.has(m.frame));
    if(rest.length!==ordered.length)return save(rest,new Set());
  }
  function bind(id,frame=s.frame){
    const shot=s.document.paint.renderBookmarks?.find(b=>b.id===id);
    const mark=ordered.find(m=>m.frame===frame);
    if(id&&!shot){ctx.error(Error('机位已变化，请重新选择'));return;}
    if((!shot&&!mark?.camera)||(shot&&mark?.bookmark===id))return;
    const name=mark?.name||shot.name;
    return replace({name,frame,...(shot?{bookmark:id,camera:packCamera(shot.camera)}:{})});
  }
  function rename(mark=single()??here()){
    if(!mark||s.saving||s.exporting||!ordered.includes(mark))return;
    editor?.close();s.stop();
    const dialog=document.createElement('dialog'),form=document.createElement('form');
    dialog.className='motion-rename-marker';
    const name=document.createElement('input'),error=document.createElement('span');
    const title=document.createElement('label'),row=document.createElement('div');
    title.textContent='重命名标记　'+mark.frame+' 帧';name.value=mark.name;
    name.setAttribute('aria-label','标记名称');title.append(name);
    error.setAttribute('role','alert');row.className='motion-actions';
    const back=document.createElement('button'),accept=document.createElement('button');
    back.type='button';back.textContent='取消';back.onclick=()=>dialog.close();
    accept.type='submit';accept.textContent='确定';accept.className='primary';
    row.append(back,accept);form.append(title,error,row);dialog.append(form);
    form.onkeydown=e=>{if(compositionKey(e))e.stopPropagation();};
    form.onsubmit=e=>{
      e.preventDefault();
      if(!ordered.includes(mark)||!dialog.open)return;
      try{
        const value=markerName(name.value);
        dialog.close();
        if(value!==mark.name)replace({...mark,name:value});
      }catch(err){error.textContent=err.message;name.focus();}
    };
    dialog.onclose=()=>{dialog.remove();if(editor===dialog)editor=null;};
    editor=dialog;document.body.append(dialog);dialog.showModal();name.select();
  }
  function showList(){
    s.stop();
    const r=header.getBoundingClientRect();
    list.open({clientX:r.left,clientY:r.top},null,ordered.map(m=>({
      label:m.frame+'　'+m.name,icon:m.camera?'renderCamera':'',run:()=>pick(m.frame)
    })));
  }
  header.onclick=showList;
  function actions(context=false){
    const mark=context?single():here(),n=mark?.frame??s.frame;
    const shots=s.document?.paint?.renderBookmarks||[];
    const before=ordered.findLast(m=>m.frame<s.frame),after=ordered.find(m=>m.frame>s.frame);
    const cut=shots.map(shot=>({label:shot.name,icon:shot.id===mark?.bookmark?'snapCheck':'renderCamera',run:()=>bind(shot.id,n)}));
    if(mark?.camera)cut.push(null,{label:'解除机位绑定',run:()=>bind('',n)});
    const items=[];
    if(!context)items.push({label:'添加标记',icon:'plus',keys:'add marker',shortcut:'M',enabled:!mark,run:add});
    else items.push(
      {label:'移动标记',icon:'move',shortcut:'G',enabled:!!chosen.size,run:()=>beginShift(false)},
      {label:'复制标记',icon:'copy',shortcut:'Shift+D',enabled:!!chosen.size,run:()=>beginShift(true)},null);
    const selected=context?chosen:new Set(mark?[n]:[]);
    items.push(
      {label:'重命名标记…',icon:'text',keys:'rename marker',shortcut:'F2',enabled:!!mark,run:()=>rename(mark)},
      {label:context?'删除所选标记':'删除当前标记',icon:'trash',keys:'delete marker',enabled:selected.size>0,run:()=>remove(selected)},
      null,{label:'上一个标记',keys:'previous marker',enabled:!!before,run:()=>pick(before.frame)},
      {label:'下一个标记',keys:'next marker',enabled:!!after,run:()=>pick(after.frame)},
      null,{label:'绑定机位',keys:'bind camera marker',icon:'renderCamera',enabled:!!cut.length&&(!context||!!mark),children:cut}
    );
    return items;
  }

  function drawMarkers({line,w,h,top,left,span,visible}){
    const rows=drag?.next?.markers??ordered,sel=drag?.next?.selection??chosen;
    if(!rows.length)return;
    const first=x(0);
    const same=display&&display.rows===rows&&display.first===first&&display.w===w&&display.span===span;
    if(same&&display.sel!==sel){
      for(const b of lane.children)b.setAttribute('aria-pressed',String(sel.has(Number(b.dataset.frame))));
      display.sel=sel;
    }
    const nodes=same?null:document.createDocumentFragment();
    for(const [i,m] of rows.entries()){
      if(!visible(m.frame))continue;
      const px=x(m.frame),selected=sel.has(m.frame);
      line(px,top,px,h,selected?'#f9bd6090':m.camera?'#97d5b05c':'#c2c6cb42');
      if(!nodes)continue;
      const gap=rows[i+1]?x(rows[i+1].frame)-px:Infinity;
      const prior=rows[i-1]?px-x(rows[i-1].frame):Infinity;
      const width=Math.min(14,Math.max(2,Math.floor(Math.min(prior,gap))-2));
      const start=Math.max(left,Math.round(px-width/2));
      const end=Math.min(w,Math.round(px+gap-Math.min(7,gap/2)));
      if(end<=start)continue;
      const b=document.createElement('button'),label=document.createElement('span');
      b.type='button';b.tabIndex=-1;b.dataset.frame=m.frame;
      b.title=m.name+'　'+m.frame+' 帧';b.setAttribute('aria-label',b.title);
      b.setAttribute('aria-pressed',String(selected));
      b.style.left=start+'px';b.style.maxWidth=(end-start)+'px';
      b.style.setProperty('--marker-size',width+'px');
      if(m.camera){b.innerHTML=workspaceIcons.renderCamera;b.className='cut';}
      if(end-start>=width+22){label.textContent=m.name;b.append(label);}
      nodes.append(b);
    }
    if(nodes){
      lane.replaceChildren(nodes);
      display={rows,sel,first,w,span};
    }
  }
  function frameOf(e){
    const node=e.target.closest?.('button[data-frame]')??
      document.elementFromPoint(e.clientX,e.clientY)?.closest('button[data-frame]');
    return lane.contains(node??null)?Number(node.dataset.frame):null;
  }
  function cancel(redraw=true){
    if(!drag)return false;
    const old=drag;drag=null;lane.style.cursor='';
    old.shift?.abort();
    if(old.pointer!=null&&lane.hasPointerCapture(old.pointer))lane.releasePointerCapture(old.pointer);
    if(redraw){select(old.selection);draw();}
    return true;
  }
  lane.onpointerdown=e=>{
    if(e.button!==0||!e.isPrimary||s.exporting||blocked()||drag)return;
    e.preventDefault();s.stop();lane.focus({preventScroll:true});
    const n=frameOf(e);
    if(n==null){if(!e.shiftKey)select(new Set());draw();return;}
    if(e.shiftKey){
      const next=new Set(chosen);
      if(!next.delete(n))next.add(n);
      select(next);draw();return;
    }
    const selection=chosen;
    if(!chosen.has(n))select(new Set([n]));
    lane.setPointerCapture(e.pointerId);
    drag={pointer:e.pointerId,origin:e.clientX,selection,n,delta:0,source:s.clip,step:x(1)-x(0)};
    draw();
  };
  function preview(delta){
    drag.delta=delta;drag.next=null;drag.error=null;
    try{drag.next=shiftMarkers(ordered,chosen,delta,drag.duplicate);}
    catch(error){drag.error=error;}
    lane.style.cursor=drag.error?'not-allowed':'grabbing';draw();
  }
  function follow(clientX){
    drag.origin??=clientX;
    const dx=clientX-drag.origin;
    const delta=Math.abs(dx)<3?0:Math.round(dx/drag.step);
    if(delta!==drag.delta)preview(delta);
  }
  let pointer;
  lane.onpointermove=e=>{
    pointer=e.clientX;
    if(drag&&e.pointerId===drag.pointer)follow(e.clientX);
  };
  function finish(){
    if(drag.shift&&(drag.error||drag.typed==='-'))return;
    const old=drag;cancel(false);
    if(s.clip!==old.source||s.playing||s.exporting){draw();return;}
    if(old.error){draw();ctx.error(old.error);return;}
    if(!old.delta){if(old.shift)draw();else pick(old.n);return;}
    draw();save(old.next.markers,old.next.selection,chosen.has(s.frame)?s.frame+old.delta:s.frame);
  }
  function beginShift(duplicate){
    if(!chosen.size||drag||blocked()||s.exporting||!lane.isConnected)return;
    s.stop();lane.focus({preventScroll:true});
    const shift=new AbortController(),options={capture:true,signal:shift.signal};
    drag={shift,typed:'',duplicate,origin:lane.matches(':hover')?pointer:null,selection:chosen,
      source:s.clip,delta:0,step:x(1)-x(0)};
    window.addEventListener('pointermove',e=>{if(!drag.typed)follow(e.clientX);},options);
    window.addEventListener('pointerdown',e=>{
      if(!plot.contains(e.target)){cancel();return;}
      e.preventDefault();e.stopImmediatePropagation();
      if(e.button===0)finish();
      else cancel();
    },options);
    preview(0);
  }
  lane.onpointerup=e=>{
    if(drag&&e.pointerId===drag.pointer)finish();
  };
  lane.onpointercancel=lane.onlostpointercapture=e=>{if(drag?.pointer===e.pointerId)cancel();};
  lane.ondblclick=e=>{
    const n=frameOf(e);
    if(n!=null)rename(ordered.find(m=>m.frame===n));
  };
  lane.oncontextmenu=e=>{
    e.preventDefault();e.stopPropagation();
    if(cancel()||blocked()||s.exporting)return;
    const n=frameOf(e);s.stop();lane.focus();
    if(n!=null&&!chosen.has(n))pick(n,false);
    menu.open(e,null,n==null?actions():actions(true));
  };
  function columns(between){
    const match=selectedColumns(chosen,between);
    if(match)edits.columns(match);
  }
  function keys(e){
    if(drag){
      if(!drag.shift)return true;
      if(e.key==='Enter'||e.key===' '){finish();return true;}
      if(e.ctrlKey||e.metaKey||e.altKey)return true;
      const text=frameOffsetText(drag.typed,e.key,drag.delta);
      if(text!=null){drag.typed=text;preview(Number(text)||0);}
      return true;
    }
    const k=e.key.toLowerCase();
    const local=!lane.hidden&&(lane.matches(':hover')||(document.activeElement===lane&&!ctx.host.matches(':hover')));
    if(e.ctrlKey||e.metaKey)return local&&['c','v'].includes(k);
    if(k==='k'&&e.shiftKey!==e.altKey){if(!e.repeat)columns(e.altKey);return true;}
    if(!e.shiftKey&&!e.altKey){
      if(k==='m'){if(!e.repeat)add();return true;}
      if(k==='f2'&&(single()||here())){if(!e.repeat)rename();return true;}
    }
    if(!local)return false;
    if(!e.altKey&&(k==='g'&&!e.shiftKey||k==='d'&&e.shiftKey)){
      if(!e.repeat)beginShift(e.shiftKey);
      return true;
    }
    if(k==='a'&&!e.shiftKey){select(new Set(e.altKey?[]:ordered.map(m=>m.frame)));draw();return true;}
    if(e.altKey||e.shiftKey)return false;
    if(k==='delete'||k==='backspace'){if(!e.repeat)remove();return true;}
    if(k==='x'){
      if(!e.repeat&&chosen.size){
        const r=lane.getBoundingClientRect();
        menu.open({clientX:r.left+Math.max(0,x(chosen.values().next().value)),clientY:r.top},'删除标记',
          [{label:'删除所选标记',icon:'trash',run:()=>remove()}]);
      }
      return true;
    }
    return false;
  }
  return {sync,drawMarkers,actions,add,rename,bind,remove,keys,columns,cancel,
    get count(){return chosen.size;},get active(){return !!drag;},get warning(){return drag?.error?.message;},
    get shift(){return !!drag?.shift;},get typed(){return drag?.typed;},
    get status(){
      if(!drag||!drag.shift&&!drag.delta)return '';
      return (drag.duplicate?'复制':'移动')+'标记  '+chosen.size+' 项    '+(drag.delta>0?'+':'')+(drag.typed||drag.delta)+' 帧';
    },
    dispose(){editor?.close();cancel(false);list.dispose();menu.dispose();}
  };
}
