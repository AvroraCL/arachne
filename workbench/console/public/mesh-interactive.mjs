import {createMotionGuide} from './model-motion-guide.mjs';
import {meshDragDelta,meshExpression} from './uv-selection-geometry.mjs';
import {meshLabels,bevelHint} from './mesh-operation-dialog.mjs';

const clamp=(x,min,max)=>Math.min(max,Math.max(min,x));

// One active gesture and at most one in-flight preview. Only confirmation writes a revision.
export function createMeshInteraction({tools,feedback,onAction,view,request,preview,hoverEdge,frame,origin,onApplied}){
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
    const inset=type==='inset',extrude=type==='extrude';
    let depth=seed?.depth??0,individual=!!seed?.individual,outset=!!seed?.outset,axis;
    let field='value',profile=seed?.profile??.5,limit=true,navigation=null,clampKey=false;
    let project=seed&&!loop?frame(seed):null,basis,segmentDrag=0;
    const guide=createMotionGuide(view,controller.signal);
    function updateGuide(){
      if(hover||saving||navigation!==null)return guide();
      basis??=project?.();
      guide(field==='value'?type:'horizontal',basis,anchor);
    }
    let redraw;
    function reproject(){
      basis=null;
      if(!redraw)redraw=requestAnimationFrame(()=>{redraw=null;basis=null;updateGuide();});
    }
    const resize=new ResizeObserver(reproject);
    resize.observe(view);
    controller.signal.addEventListener('abort',()=>{resize.disconnect();cancelAnimationFrame(redraw);},{once:true});
    let timer,clear,busy=false,queued=false,version=0,saving=false,blocked=false;
    const valid=()=>{
      const active=origin();
      return session===current&&context.id===active?.id&&context.revision===active?.revision;
    };
    function drop(){clear?.();clear=null;}
    function finish(){
      if(session!==current)return;
      session=null;controller.abort();clearTimeout(timer);drop();readout.remove();
      feedback.hidden=true;feedback.removeAttribute('data-error');feedback.textContent='';feedback.title='';onAction('');
    }
    session={finish};
    const current=session;
    // Numeric entry before picking the edge sets the cut count. Only the
    // slide phase accepts a percentage, and it starts at the midpoint.
    const distance=()=>!loop&&(field==='value'||field==='depth');
    const entry=()=>meshExpression(digits,distance());
    const cuts=()=>digits&&(hover||field==='count')?entry():count;
    const amount=()=>digits&&!hover&&field==='value'?entry():value;
    const height=()=>digits&&field==='depth'?entry():depth;
    const shape=()=>digits&&field==='profile'?entry():profile;
    function validInput(){
      const n=amount();
      return Number.isFinite(height())&&Math.abs(height())<=1e7&&Number.isInteger(cuts())&&cuts()>=1&&cuts()<=(loop?64:32)&&
        shape()>=.01&&shape()<=.99&&Number.isFinite(n)&&
        (loop?n>0&&n<100:Math.abs(n)<=1e7&&(type==='extrude'?Math.abs(n)>=1e-6:n>=1e-6));
    }
    function switchField(next){
      if(validInput()){value=amount();depth=height();count=cuts();profile=shape();}
      field=next;digits='';segmentDrag=0;clampKey=false;updateGuide();update();
    }
    function draw(){
      const input=digits&&field==='value'&&!hover?digits:value.toFixed(2);
      const width=input+(/[a-z]/.test(input)?(validInput()?' = '+Number(amount().toFixed(5))+' mm':''):' mm');
      const segments=field==='count'&&digits?digits:count;
      if(loop)parameters.textContent=(hover?'':'位置 '+input+' %　')+'切割 '+(hover&&digits||count);
      else if(bevel)parameters.textContent=(field==='value'?'› ':'')+'宽度 '+width+
        (field==='count'?'　› ':'　')+'段数 '+segments+(field==='profile'?'　› ':'　')+
        '轮廓 '+(field==='profile'&&digits?digits:profile.toFixed(2))+'　限制重叠 '+(limit?'开':'关');
      else if(inset)parameters.textContent=(individual?'逐面':outset?'向外':'区域')+(field==='value'?'　› ':'　')+
        '宽度 '+width+(field==='depth'?'　› ':'　')+'深度 '+(field==='depth'&&digits?digits:depth.toFixed(2))+' mm';
      else parameters.textContent=(axis?axis+' 轴距离 ':seed?.method==='individual'?'逐面距离 ':'法线距离 ')+width;
      const valid=validInput();
      const pick=seed?'meshLoopPick':'meshLoopSearch';
      feedback.toggleAttribute('data-error',!valid||Boolean(blocked&&message));
      onAction(!valid?'meshInvalid':blocked&&seed?'meshFailed':hover?pick:loop?'meshLoopSlide':bevel?'meshBevel':inset?'meshInset':'meshExtrude');
      const note=valid?message||(hover&&!seed?'悬停选择一条边':blocked?'正在重新检查预览…':''):
        hover?'请输入 1–64 的整数':field==='count'?'段数为 1–32 的整数':
        field==='profile'?'轮廓范围 0.01–0.99':'继续输入或按退格键修改';
      if(feedback.textContent!==note)feedback.textContent=feedback.title=note;
    }
    function operation(){
      if(!seed)throw Error('请指向四边面或可配对三角面的外侧边');
      if(!validInput())throw Error('请输入有效数值');
      return loop?{...seed,count:cuts(),factor:amount()/100}:
        {...seed,mm:amount(),...extrude&&{axis},...inset&&{depth:height(),individual,outset},...bevel&&{segments:cuts(),profile:shape(),clampOverlap:limit}};
    }
    async function render(){
      timer=null;
      if(!valid())return finish();
      if(busy){queued=true;return;}
      busy=true;const token=version,source=seed;
      try{
        const op=operation(),result=await request(context,{operation:op,preview:true});
        if(!valid())return finish();
        // Keep live drag previews flowing while the next request queues.
        // Only the latest result may clear an error or enable confirmation.
        if(source===seed&&!saving&&validInput()&&(!blocked||token===version)){
          drop();clear=preview(op,result.parts);
          if(token===version){
            blocked=false;message=bevelHint(op,result)+result.faceCount+' 个面';draw();
          }
        }
      }catch(error){
        if(token===version&&valid()&&!saving){drop();blocked=true;message='预览失败　'+error.message;draw();}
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
      if(!seed||blocked||!validInput())return;
      try{
        const op=operation();
        saving=true;version++;clearTimeout(timer);drop();guide();onAction('meshSaving');feedback.textContent=feedback.title='正在应用'+meshLabels[type];
        const result=await request(context,{operation:op});if(session===current){finish();onApplied?.(op,result);}
      }catch(error){
        if(!valid())return finish();
        saving=false;blocked=true;message='应用失败　'+error.message;updateGuide();draw();
      }
    }
    function stop(e){e.stopImmediatePropagation();e.preventDefault();}
    window.addEventListener('keydown',e=>{
      stop(e);if(saving)return;
      if(e.key==='Escape'||(e.metaKey||e.ctrlKey)&&e.code==='KeyZ')return finish();
      if(e.metaKey||e.ctrlKey||e.altKey)return;
      if(e.key==='Enter'){void confirm();return;}
      const key=e.key.toLowerCase();
      if(extrude&&['x','y','z'].includes(key)){
        if(e.repeat)return;
        axis=axis===key.toUpperCase()?undefined:key.toUpperCase();
        project=frame({...seed,axis});reproject();update();return;
      }
      if(inset&&key==='d')return switchField(field==='depth'?'value':'depth');
      if(inset&&(key==='i'||key==='o')){
        if(e.repeat)return;
        individual=key==='i'&&!individual;outset=key==='o'&&!outset;
        update();return;
      }
      if(bevel&&['a','p','s'].includes(key))return switchField({a:'value',p:'profile',s:'count'}[key]);
      // C toggles overlap immediately. A following M turns a numeric suffix into cm.
      if(bevel&&key==='c'){
        if(e.repeat)return;
        limit=!limit;clampKey=distance()&&/[0-9)]$/.test(digits);update();return;
      }
      if(clampKey&&key==='m'){digits+='c';limit=!limit;}
      clampKey=false;
      if(e.key==='Backspace')digits=digits.slice(0,-1);
      else if(e.key==='Delete')digits='';
      else if(key==='='&&!digits)return;
      else if(key==='.'||key===','){
        if(/[.][0-9]*$/.test(digits))return;
        digits+='.';
      }else if(digits.length<80&&(/^[0-9()+*/-]$/.test(key)||distance()&&/^[cm]$/.test(key)))digits+=key;
      else return;
      update();
    },options);
    const endNavigation=e=>{
      if(navigation!==e.pointerId)return;
      navigation=null;anchor=e;reproject();
    };
    for(const name of ['pointerup','pointercancel','lostpointercapture'])window.addEventListener(name,endNavigation,options);
    window.addEventListener('pointermove',e=>{
      if(saving||navigation!==null)return;
      if(!valid())return finish();
      e.stopImmediatePropagation();
      if(hover)return target(e);
      const previous=anchor;anchor=e;updateGuide();
      const depthDrag=inset&&(e.ctrlKey||field==='depth');
      if(!previous||digits&&(!depthDrag||field==='depth'))return;
      const dx=e.clientX-previous.clientX,dy=e.clientY-previous.clientY,fine=e.shiftKey?.1:1;
      if(depthDrag){
        if(!basis)return;
        depth=clamp(depth+dx*basis.mm*fine,-1e7,1e7);
      }else if(field==='count'){
        segmentDrag+=dx*fine;
        const n=Math.trunc(segmentDrag/12);
        if(!n)return;
        segmentDrag-=12*n;count=clamp(count+n,1,32);
      }else if(field==='profile')profile=clamp(profile+dx*fine/200,.01,.99);
      else{
        if(!basis)return;
        const delta=meshDragDelta(type,basis,previous,dx,dy);
        if(!delta)return;
        value=clamp(value+delta*fine*(loop?(count+1)/2:1),loop?.01:type==='extrude'?-1e7:.001,loop?99.99:1e7);
      }
      update();
    },options);
    window.addEventListener('pointerdown',e=>{
      if(!view.contains(e.target)&&!saving)return finish();
      if(!saving&&e.button===1){navigation=e.pointerId;guide();return;}
      stop(e);if(saving||navigation!==null)return;
      if(e.button===2){
        const suppress=event=>stop(event);
        window.addEventListener('contextmenu',suppress,{capture:true,once:true});
        setTimeout(()=>window.removeEventListener('contextmenu',suppress,true),500);
        if(loop&&!hover&&!blocked){digits='';value=50;void confirm();return;}
        return finish();
      }
      if(e.button!==0)return;
      if(hover){
        target(e);
        if(seed&&!blocked&&validInput()){count=cuts();digits='';hover=false;project=frame(seed);anchor=e;updateGuide();draw();}
        return;
      }
      void confirm();
    },options);
    window.addEventListener('wheel',e=>{
      if(!saving&&(!loop&&!bevel||e.ctrlKey||e.metaKey)){reproject();return;}
      stop(e);
      if(saving||!e.deltaY)return;
      if(hover||field==='count'){if(validInput())count=cuts();digits='';}
      count=clamp(count-Math.sign(e.deltaY),1,loop?64:32);update();
    },options);
    window.addEventListener('blur',()=>{if(!saving)finish();},options);
    view.querySelector('canvas')?.focus({preventScroll:true});
    if(loop&&pointer){seed=null;target(pointer);}else {updateGuide();update();}
  }
  return {start,active:()=>!!session,cancel:()=>session?.finish()};
}
