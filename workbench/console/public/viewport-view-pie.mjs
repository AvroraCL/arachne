import {compositionKey} from './text-input.mjs';
import {workspaceIcons} from './workspace-icons.mjs';

// Blender VIEW3D_MT_view_pie, clockwise from the right.
const slots=[
  ['right','右视图','▸'],['focus','聚焦所选','focus'],['bottom','底视图','▾'],['camera','相机视图','renderCamera'],
  ['left','左视图','◂'],['front','前视图',''],['top','顶视图','▴'],['back','后视图','']
];
const trigger=e=>e.code==='Backquote'||['`','·','~'].includes(e.key);

export function bindViewportViewPie(view,{signal,ready,state,run}){
  let popup=null;
  let pointer=null;
  view.addEventListener('pointermove',event=>{pointer={x:event.clientX,y:event.clientY};},{signal});
  view.addEventListener('pointerleave',()=>{pointer=null;},{signal});
  window.addEventListener('keydown',event=>{
    if(popup||event.defaultPrevented||event.repeat||compositionKey(event)||!trigger(event)||event.ctrlKey||event.metaKey||event.altKey)return;
    if(event.target.closest?.('input,textarea,select,[contenteditable],.custom-select')||
      document.querySelector('dialog[open],:popover-open,.paint-menu[open]')||!ready())return;
    const underMouse=view.matches(':hover');
    if(!underMouse&&!(view.contains(event.target)&&!document.querySelector('.editor-area:hover')))return;
    event.preventDefault();event.stopImmediatePropagation();
    const rect=view.getBoundingClientRect();
    open(underMouse&&pointer?pointer:{x:rect.left+rect.width/2,y:rect.top+rect.height/2});
  },{capture:true,signal});
  signal.addEventListener('abort',()=>popup?.(),{once:true});

  function open(origin){
    const lifetime=new AbortController(),events={signal:lifetime.signal};
    const layer=document.createElement('div');
    layer.className='viewport-pie';layer.popover='manual';layer.tabIndex=-1;
    layer.setAttribute('role','menu');layer.setAttribute('aria-label','视角轮盘');
    const wheel=document.createElement('div');wheel.className='viewport-pie-wheel';
    const center=document.createElement('span');center.className='viewport-pie-center';center.setAttribute('aria-hidden','true');
    const caption=document.createElement('div');caption.className='viewport-pie-caption';
    const hint=document.createElement('div');hint.className='viewport-pie-hint';hint.setAttribute('role','status');
    wheel.append(center,caption,hint);layer.append(wheel);document.body.append(layer);layer.showPopover();layer.focus({preventScroll:true});
    const width=layer.clientWidth,height=layer.clientHeight;
    const rx=Math.max(0,Math.min(121,width/2-56)),ry=Math.max(0,Math.min(91,height/2-53));
    const clamp=(value,edge,max)=>Math.max(edge,Math.min(max-edge,value));
    const x=clamp(origin.x,rx+56,width),y=clamp(origin.y,ry+53,height);
    wheel.style.left=x+'px';wheel.style.top=y+'px';
    caption.style.bottom=hint.style.top=(ry+22)+'px';
    let active=-1,held=true;
    const buttons=slots.map(([id,label,icon],index)=>{
      const button=document.createElement('button');button.type='button';button.setAttribute('role','menuitem');
      button.setAttribute('aria-label',label);
      const glyph=document.createElement('span');glyph.setAttribute('aria-hidden','true');
      if(workspaceIcons[icon])glyph.innerHTML=workspaceIcons[icon];else glyph.textContent=icon;
      if(icon)button.append(glyph);
      const text=document.createElement('span');text.textContent=label;button.append(text);
      const angle=index*Math.PI/4;
      button.style.left=Math.round(rx*Math.cos(angle))+'px';button.style.top=Math.round(ry*Math.sin(angle))+'px';
      button.addEventListener('click',()=>choose(index));
      button.addEventListener('focus',()=>highlight(index));wheel.append(button);return button;
    });
    let previous;
    function update(){
      const {direction,orthographic,cameraReason,focusReason}=state();
      const values=[direction,orthographic,cameraReason,focusReason,active,held];
      if(previous&&values.every((value,i)=>value===previous[i]))return;
      previous=values;
      const current=slots.find(([id])=>id===direction);
      const pose=direction==='camera'?'相机视图':(current?.[1]??'用户视图')+' · '+(orthographic?'正交':'透视');
      caption.textContent='当前：'+pose;
      layer.setAttribute('aria-description',caption.textContent);
      buttons.forEach((button,i)=>{
        const [id,label]=slots[i];
        const reason=id==='camera'?cameraReason:id==='focus'?focusReason:'';
        button.disabled=!!reason;
        if(reason)button.setAttribute('aria-description',reason);else button.removeAttribute('aria-description');
        if(id===direction)button.setAttribute('aria-current','true');else button.removeAttribute('aria-current');
        button.classList.toggle('active',i===active);
        if(id==='camera'){
          const cameraLabel=id===direction?'退出相机视图':label;
          button.lastElementChild.textContent=cameraLabel;button.setAttribute('aria-label',cameraLabel);
        }
      });
      const target=buttons[active];
      center.style.setProperty('--pie-angle',active*45+90+'deg');
      center.toggleAttribute('data-direction',!!target);
      center.toggleAttribute('data-blocked',!!target?.disabled);
      const help=target?.disabled?target.getAttribute('aria-description'):target?(held?'松键':'确认')+' · '+target.getAttribute('aria-label'):
        held?'朝目标移动，再松键':'单击选择 · Esc 取消';
      if(hint.textContent!==help)hint.textContent=help;
    }
    function highlight(index){
      if(active===index)return;
      active=index;update();
    }
    update();
    const observer=new MutationObserver(update);
    observer.observe(view,{attributes:true,attributeFilter:['data-camera-view','data-projection']});
    function close(restore=true){
      observer.disconnect();lifetime.abort();layer.remove();popup=null;
      if(restore&&view.isConnected)view.querySelector('canvas')?.focus({preventScroll:true});
    }
    function choose(index){
      update();
      if(index<0||buttons[index].disabled)return;
      close();run(slots[index][0]);
    }
    popup=close;
    layer.addEventListener('pointermove',event=>{
      const hit=buttons.indexOf(event.target.closest('button'));
      const dx=event.clientX-(held?origin.x:x),dy=event.clientY-(held?origin.y:y);
      const index=(Math.round(Math.atan2(dy,dx)/(Math.PI/4))+8)%8;
      highlight(Math.hypot(dx,dy)<27?-1:hit>=0?hit:index);
    },events);
    layer.addEventListener('click',event=>{
      if(event.target.closest('button'))return;
      if(active>=0)choose(active);else close();
    },events);
    layer.addEventListener('contextmenu',event=>{event.preventDefault();close();},events);
    window.addEventListener('keyup',event=>{
      if(!trigger(event)||!held)return;
      event.preventDefault();event.stopImmediatePropagation();held=false;
      if(active>=0)choose(active);else update();
    },{...events,capture:true});
    layer.addEventListener('keydown',event=>{
      if(event.key==='Escape'||trigger(event)&&!event.repeat){event.preventDefault();close();}
      else if(event.key==='Enter'||event.key===' '){event.preventDefault();choose(active);}
      else if(['ArrowUp','ArrowRight','ArrowDown','ArrowLeft'].includes(event.key)){
        event.preventDefault();buttons[{ArrowUp:6,ArrowRight:0,ArrowDown:2,ArrowLeft:4}[event.key]].focus();
      }else if(event.key==='Tab'){
        event.preventDefault();
        let next=active;
        const step=event.shiftKey?-1:1;
        do{next=(next+step+8)%8;}while(buttons[next].disabled);
        buttons[next].focus();
      }
      event.stopPropagation();
    },events);
    window.addEventListener('blur',()=>close(false),events);
    window.addEventListener('resize',()=>close(),events);
  }
}
