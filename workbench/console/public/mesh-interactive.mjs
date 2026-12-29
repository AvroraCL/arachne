import {meshLabels,bevelHint} from './mesh-operation-dialog.mjs';

const clamp=(x,min,max)=>Math.min(max,Math.max(min,x));

// One active gesture and at most one in-flight preview. Only confirmation writes a revision.
export function createMeshInteraction({tools,feedback,onAction,view,request,preview,hoverEdge,origin}){
  let session;
  function start(type,seed,pointer){
    if(session)return;
    const context=origin(),loop=type==='loop',bevel=type==='bevel';
    if(!context)return;
    const controller=new AbortController(),options={capture:true,signal:controller.signal,passive:false};
    const readout=document.createElement('div');
    readout.className='mesh-gesture';
    const label=document.createElement('strong'),parameters=document.createElement('span');
    label.textContent=meshLabels[type];
    readout.append(label,parameters);
    tools.before(readout);
    feedback.hidden=false;
    let anchor=pointer,hover=loop,value=loop?50:10,count=1,digits='',message='';
    let timer,clear,busy=false,queued=false,version=0,saving=false;
    const valid=()=>{
      const active=origin();
      return session===current&&context.id===active?.id&&context.revision===active?.revision;
    };
    function drop(){clear?.();clear=null;}
    function finish(){
      if(session!==current)return;
      session=null;controller.abort();clearTimeout(timer);drop();readout.remove();
      feedback.hidden=true;feedback.textContent='';feedback.title='';onAction('');
    }
    session={finish};
    const current=session;
    // Numeric entry before picking the edge sets the cut count. Only the
    // slide phase accepts a percentage, and it starts at the midpoint.
    const cuts=()=>hover&&digits?Number(digits):count;
    const amount=()=>!hover&&digits?Number(digits):value;
    function validInput(){
      if(hover)return Number.isInteger(cuts())&&cuts()>=1&&cuts()<=64;
      const n=amount();
      return Number.isFinite(n)&&(loop?n>0&&n<100:type==='extrude'?n!==0:n>0);
    }
    function draw(){
      const input=digits||value.toFixed(2);
      if(loop)parameters.textContent=(hover?'':'位置 '+input+' %　')+'切割 '+(hover&&digits||count);
      else if(bevel)parameters.textContent='宽度 '+input+' mm　段数 '+count+'　轮廓 '+(seed.profile??.5).toFixed(2);
      else parameters.textContent=(type==='inset'?'宽度 ':'法线距离 ')+input+' mm';
      const valid=validInput();
      const pick=seed?'meshLoopPick':'meshLoopSearch';
      onAction(!valid?'meshInvalid':hover?pick:loop?'meshLoopSlide':bevel?'meshBevel':'meshDistance');
      const note=valid?message||(hover&&!seed?'悬停选择一条边':''):
        hover?'请输入 1–64 的整数':'继续输入或按退格键修改';
      if(feedback.textContent!==note)feedback.textContent=feedback.title=note;
    }
    function operation(){
      if(!seed)throw Error('请指向四边面或可配对三角面的外侧边');
      if(!validInput())throw Error('请输入有效数值');
      return loop?{...seed,count:cuts(),factor:amount()/100}:{...seed,mm:amount(),...bevel&&{segments:count,clampOverlap:true}};
    }
    async function render(){
      timer=null;
      if(!valid())return finish();
      if(busy){queued=true;return;}
      busy=true;const token=version,source=seed;
      try{
        const op=operation(),result=await request(context,{operation:op,preview:true});
        if(!valid())return finish();
        if(source===seed&&!saving&&validInput()){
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
      if(!seed||!validInput()){drop();clearTimeout(timer);timer=null;queued=false;return;}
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
      if(!validInput())return;
      try{
        const op=operation();
        saving=true;version++;clearTimeout(timer);drop();feedback.textContent=feedback.title='正在应用'+meshLabels[type];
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
      if(hover){
        target(e);
        if(seed&&validInput()){count=cuts();digits='';hover=false;anchor=e;draw();}
        return;
      }
      void confirm();
    },options);
    window.addEventListener('wheel',e=>{
      stop(e);
      if(saving||(!loop&&!bevel)||!e.deltaY)return;
      if(hover){if(validInput())count=cuts();digits='';}
      count=clamp(count-Math.sign(e.deltaY),1,loop?64:32);update();
    },options);
    window.addEventListener('blur',()=>{if(!saving)finish();},options);
    view.querySelector('canvas')?.focus({preventScroll:true});
    if(loop&&pointer){seed=null;target(pointer);}else update();
  }
  return {start,active:()=>!!session,cancel:()=>session?.finish()};
}
