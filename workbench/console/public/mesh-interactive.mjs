import {meshLabels,bevelHint} from './mesh-operation-dialog.mjs';

const clamp=(x,min,max)=>Math.min(max,Math.max(min,x));

// One active gesture and at most one in-flight preview. Only confirmation writes a revision.
export function createMeshInteraction({stage,view,request,preview,hoverEdge,origin}){
  let session;
  function start(type,seed,pointer){
    if(session)return;
    const context=origin(),loop=type==='loop',bevel=type==='bevel';
    if(!context)return;
    const controller=new AbortController(),options={capture:true,signal:controller.signal,passive:false};
    const hud=document.createElement('div');
    hud.className='viewport-gesture-hud mesh-gesture';
    stage.append(hud);
    let anchor=pointer,hover=loop,value=loop?50:10,count=1,digits='',message='';
    let timer,clear,busy=false,queued=false,version=0,saving=false;
    const valid=()=>{
      const active=origin();
      return session===current&&context.id===active?.id&&context.revision===active?.revision;
    };
    function drop(){clear?.();clear=null;}
    function finish(){
      if(session!==current)return;
      session=null;controller.abort();clearTimeout(timer);drop();hud.remove();
    }
    session={finish};
    const current=session;
    function validAmount(n){
      return Number.isFinite(n)&&(loop?n>0&&n<100:type==='extrude'?n!==0:n>0);
    }
    function draw(){
      const hint=hover?'悬停选边，单击滑移':(digits||value.toFixed(2))+(loop?' %':' mm');
      const action=hover?'Enter 居中切割':validAmount(digits?Number(digits):value)?'单击或 Enter 确认':'继续输入 / 退格回删';
      hud.textContent=[meshLabels[type],hint,loop?'切割 '+count:bevel?'段数 '+count:'',
        loop||bevel?'滚轮调节':'',action,'Esc 取消',message].filter(Boolean).join('　');
    }
    function operation(){
      if(!seed)throw Error('请指向四边面或可配对三角面的外侧边');
      const n=digits?Number(digits):value;
      if(!validAmount(n))throw Error('请输入有效数值');
      return loop?{...seed,count,factor:n/100}:{...seed,mm:n,...bevel&&{segments:count,clampOverlap:true}};
    }
    async function render(){
      timer=null;
      if(!valid())return finish();
      if(busy){queued=true;return;}
      busy=true;const token=version,source=seed;
      try{
        const op=operation(),result=await request(context,{operation:op,preview:true});
        if(!valid())return finish();
        if(source===seed&&!saving){
          drop();clear=preview(op,result.parts);
          if(token===version){message=bevelHint(op,result)+result.faceCount+' 个面';draw();}
        }
      }catch(error){
        if(token===version&&valid()&&!saving){drop();message=error.message;draw();}
      }finally{
        busy=false;
        if(queued&&session===current&&!saving){queued=false;void render();}
      }
    }
    function update(){
      version++;message='';draw();
      if(!seed){drop();clearTimeout(timer);timer=null;queued=false;return;}
      if(busy)queued=true;
      else timer??=setTimeout(render,32);
    }
    function target(event){
      const next=hoverEdge(event);
      if(next&&seed&&next.node===seed.node&&next.primitive===seed.primitive&&
         next.edge.every((v,i)=>v===seed.edge[i]))return;
      seed=next;update();
    }
    async function confirm(){
      if(!valid())return finish();
      try{
        const op=operation();
        saving=true;version++;clearTimeout(timer);drop();hud.textContent='正在应用'+meshLabels[type];
        await request(context,{operation:op});finish();
      }catch(error){
        if(!valid())return finish();
        saving=false;message=error.message;draw();
      }
    }
    function stop(e){e.stopImmediatePropagation();e.preventDefault();}
    window.addEventListener('keydown',e=>{
      stop(e);if(saving)return;
      if(e.key==='Escape'||(e.metaKey||e.ctrlKey)&&e.code==='KeyZ')return finish();
      if(e.metaKey||e.ctrlKey||e.altKey)return;
      if(e.key==='Enter'){void confirm();return;}
      if(e.key==='Backspace')digits=digits.slice(0,-1);
      else if((e.key==='.'||e.key===',')&&!digits.includes('.')&&digits.length<12)digits+='.';
      else if(/^[0-9]$/.test(e.key)&&digits.length<12)digits+=e.key;
      else if(e.key==='-'&&type==='extrude')digits=digits.startsWith('-')?digits.slice(1):'-'+digits;
      else return;
      if(hover)hover=false;
      update();
    },options);
    window.addEventListener('pointermove',e=>{
      if(saving)return;
      if(!valid())return finish();
      e.stopImmediatePropagation();
      if(hover)return target(e);
      if(!anchor){anchor=e;return;}
      const delta=(e.clientX-anchor.clientX)-(e.clientY-anchor.clientY);
      anchor=e;
      if(digits||!delta)return;
      value=clamp(value+delta*(e.shiftKey?.05:.5),loop?.01:type==='extrude'?-1e6:.001,loop?99.99:1e6);
      update();
    },options);
    window.addEventListener('pointerdown',e=>{
      if(!view.contains(e.target)&&!saving)return finish();
      stop(e);if(saving)return;
      if(e.button===2){
        const suppress=event=>stop(event);
        window.addEventListener('contextmenu',suppress,{capture:true,once:true});
        setTimeout(()=>window.removeEventListener('contextmenu',suppress,true),500);
        return finish();
      }
      if(e.button!==0)return;
      if(hover){target(e);if(seed){hover=false;anchor=e;draw();}return;}
      void confirm();
    },options);
    window.addEventListener('wheel',e=>{
      stop(e);
      if(saving||(!loop&&!bevel)||!e.deltaY)return;
      count=clamp(count-Math.sign(e.deltaY),1,loop?64:32);update();
    },options);
    window.addEventListener('blur',()=>{if(!saving)finish();},options);
    view.querySelector('canvas')?.focus({preventScroll:true});
    if(loop&&pointer){seed=null;target(pointer);}else update();
  }
  return {start,active:()=>!!session,cancel:()=>session?.finish()};
}
