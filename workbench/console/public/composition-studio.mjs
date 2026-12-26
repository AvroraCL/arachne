import {propertyRail} from './property-rail.mjs';
import {compositionKey} from './text-input.mjs';
import {aspectPresets,duration,layout,localTime,parameters,sampleKeys,sceneSample,sceneShot,sceneTransitions,sourceRange,supportedFps,textAligns,textFonts,transitions,validateComposition} from './composition-project.mjs';
import {activeItem,retime,writeKey,fitLayers,releaseImage,splitItem,trimItem,trimLimits,snapEdge,itemLength} from './composition-edit.mjs';
import {createComposition} from './composition-engine.mjs';

const element=(tag,text,cls)=>{
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  if(cls)node.className=cls;
  return node;
};
const svgEl=(tag,attrs={})=>{
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [k,v] of Object.entries(attrs))node.setAttribute(k,String(v));
  return node;
};
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
const labels={x:'位置 X',y:'位置 Y',scale:'缩放',rotation:'旋转 °',opacity:'不透明度',
  yaw:'水平环绕 °',tilt:'俯仰 °',split:'切片偏移',scatter:'碎片散开',fold:'UV 卷合偏移',wave:'织物起伏'};
const titles=['原始转场','直接切换','交叉溶解','遮罩擦除','推移','圆形揭示'];
const sceneTransitionLabels=['直接切换','交叉叠化','黑场淡入淡出'];
const fontLabels=['无衬线','衬线','等宽'];
const alignLabels=['左对齐','居中','右对齐'];
const sourceLabels={print:'版画',hands:'手部序列图',machine:'织机序列图',construct:'构成',arch:'建筑',horse:'奔马序列图',
  marble:'大理石贴图',paint:'瓷瓶贴图',art:'织物画面',mark:'标志',brand:'字标'};

function previewDimensions(project){
  const maxEdge=960,scale=Math.min(1,maxEdge/Math.max(project.width,project.height));
  const even=n=>Math.max(2,Math.round(n/2)*2);
  return [even(project.width*scale),even(project.height*scale)];
}

const sheet=`<div id="sheet">
        <nav><button id="addScene">＋ 三维场景</button><button id="addText">＋ 文字</button><button id="addImage">＋ 图片</button><button id="sound">配乐</button>
          <button id="splitClip" title="在播放头处分割 (K)">分割</button>
          <button id="snap" title="吸附到播放头、片段边界和关键帧，按住 Shift 暂停吸附">吸附</button>
          <button id="ripple" title="调整镜头长度或移除镜头时，后续字幕和图片同步移动">波纹</button>
          <i></i><button id="first" title="起始帧">|◀</button><button id="prev" title="上一帧">◀</button>
          <button id="play" aria-label="播放或暂停">▶</button><button id="next" title="下一帧">▶</button>
          <input type="number" id="frame" min="1" aria-label="当前帧"><span id="time"></span><i></i>
          <button id="minus" title="缩小时间轴">−</button><button id="fit">适配</button><button id="plus" title="放大时间轴">＋</button>
        </nav>
        <div id="scroll"><div id="timeline"><div id="ruler"></div><div id="tracks"></div><div id="head"></div></div></div>
      </div>
      <footer><span id="film-status" role="status"></span><i></i><span id="hint"></span></footer>
`;
const tabs=`<aside>
        <section></section>
      </aside>`;
const preview=`<div id="preview"><div id="stage"><canvas width="960" height="540" aria-label="合成预览"></canvas><svg id="overlay" aria-hidden="true"></svg><div id="hud" hidden></div></div></div>`;

// One engine and one playhead per document. Area instances only own views.
export async function createStudio({project:p,assets},write,initialFrame=0,getHashes,documentState){
  const engine=await createComposition(p,assets,documentState);
  const views=new Set(),canvas=element('canvas');
  const [initW,initH]=previewDimensions(p);
  canvas.width=initW;canvas.height=initH;
  let frame=clamp(initialFrame,0,duration(p)-1),selected=layout(p).find(s=>frame<=s.end)?.shot??p.layers[0];
  let tab='edit',panel,renderPending=false,busy=false,playing=false,starting=null,raf,cancel=false,disposed=false;
  let snapping=true,ripple=true,drag=null,stageDrag=null;
  const outputSettings={type:'mp4',start:1,end:null,bitrate:p.profile==='interlace'?40000000:22000000};
  const syncCanvasSize=()=>{
    const [w,h]=previewDimensions(p);
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
    for(const v of views){
      if(v.kind==='composite'){
        const c=v.root.querySelector('canvas'),stage=v.$('stage'),svg=v.$('overlay');
        if(c&&(c.width!==w||c.height!==h)){c.width=w;c.height=h;}
        if(stage)stage.style.aspectRatio=p.width+' / '+p.height;
        if(svg)svg.setAttribute('viewBox',`0 0 ${w} ${h}`);
        if(v.formatLabel)v.formatLabel.textContent=p.width+' × '+p.height+'   '+p.fps+' fps';
      }
    }
  };
  const status=text=>{
    for(const {kind,$,ctx} of views){
      if(kind==='sequence')$('film-status').textContent=text;
      if(kind==='composite')ctx.title.textContent=text;
    }
  };
  const playIcon=()=>{
    for(const {kind,$,root} of views){
      if(kind==='sequence')$('play').textContent=playing||starting?'Ⅱ':'▶';
      if(kind==='motion')root.querySelector('section').inert=playing;
    }
  };
  const selection=()=>[p.shots.indexOf(selected),p.layers.indexOf(selected)];
  const snapshot=()=>({project:structuredClone(p),selection:selection(),frame,assets:{...assets}});
  const isShot=()=>p.shots.includes(selected);
  const startOf=item=>layout(p).find(s=>s.shot===item)?.start??item?.start??0;
  const local=()=>clamp(frame-startOf(selected),0,isShot()?selected.duration-1:selected.end-selected.start);
  function stop(){
    starting=null;playing=false;cancelAnimationFrame(raf);engine.stop();playIcon();
  }
  function fail(error){stop();status(error.message||String(error));}
  function guard(fn){
    return async event=>{if(!busy&&!disposed)try{await fn(event);}catch(e){fail(e);}};
  }
  function button(text,fn,cls){
    const el=element('button',text,cls);el.onclick=guard(fn);return el;
  }
  function field(name,control){
    const row=element('label');
    row.append(element('span',name),control);panel.append(row);
    control.setAttribute('aria-label',name);
    return control;
  }
  function input(name,value,fn,type='text',min,max,step=1){
    const el=element('input');
    el.type=type;el.value=value;
    if(type==='number')Object.assign(el,{min,max,step});
    if(type==='text')el.maxLength=256;
    el.onchange=guard(()=>{
      if(!el.checkValidity()||el.value===''&&type==='number'){el.value=value;return;}
      return fn(type==='number'?Number(el.value):el.value);
    });
    return field(name,el);
  }
  function checkbox(name,checked,fn){
    const el=element('input');
    el.type='checkbox';el.checked=!!checked;
    el.onchange=guard(()=>fn(el.checked));
    return field(name,el);
  }
  function textarea(name,value,fn){
    const el=element('textarea');
    el.value=value;el.maxLength=256;el.rows=2;
    el.onchange=guard(()=>fn(el.value));
    return field(name,el);
  }
  function select(name,choices,values,value,fn){
    const el=element('select');
    choices.forEach((s,i)=>el.append(new Option(s,values[i])));
    el.value=value;el.onchange=guard(()=>fn(el.value));return field(name,el);
  }
  function group(name){panel.append(element('h4',name));}
  function actionRow(...items){
    const row=element('div',undefined,'row');row.append(...items);panel.append(row);
  }
  function stopAt(n){
    stop();frame=clamp(Math.round(n),0,duration(p)-1);
    selected=activeItem(p,frame,selected);
    render();
  }
  // Scrubbing coalesces to the newest request. Exports wait for this single
  // reader before changing the viewport's drawing buffer.
  let pending,dirty=false;
  const previews=()=>[...views].filter(v=>v.kind==='composite'&&v.ctx.host.isConnected&&!v.ctx.host.closest('[inert]'));
  function requestPreview(){
    if(!previews().length||busy||disposed)return;
    dirty=true;
    pending??=Promise.resolve().then(async()=>{
      while(dirty&&!busy&&!disposed){
        dirty=false;
        try{await engine.draw(frame,canvas);}
        catch(error){
          if(!dirty&&!disposed&&previews().length){
            for(const {root} of previews())root.querySelector('canvas').getContext('2d').clearRect(0,0,canvas.width,canvas.height);
            fail(error);
          }
          continue;
        }
        if((!dirty||playing)&&!disposed)for(const {root} of previews())
          root.querySelector('canvas').getContext('2d',{alpha:false}).drawImage(canvas,0,0);
      }
    }).finally(()=>{pending=null;});
  }
  function renderOverlay(guides=[]){
    const w=canvas.width,h=canvas.height,ctx=canvas.getContext('2d');
    const activeLayer=selected&&p.layers.includes(selected)&&!selected.hidden&&frame>=selected.start&&frame<=selected.end?selected:null;
    const box=activeLayer&&!playing?engine.measureLayer(ctx,activeLayer,frame,w,h):null;
    for(const v of views){
      if(v.kind!=='composite')continue;
      const svg=v.$('overlay');
      if(!svg)continue;
      svg.setAttribute('viewBox',`0 0 ${w} ${h}`);
      svg.replaceChildren();
      for(const g of guides){
        svg.append(svgEl('line',{
          x1:g.axis==='x'?g.at:0,y1:g.axis==='y'?g.at:0,
          x2:g.axis==='x'?g.at:w,y2:g.axis==='y'?g.at:h,
          class:'guide'+(g.kind?' '+g.kind:'')
        }));
      }
      if(!box)continue;
      const hw=Math.max(12,box.width/2),hh=Math.max(10,box.height/2);
      const grp=svgEl('g',{transform:`translate(${box.cx} ${box.cy}) rotate(${box.rotation})`});
      grp.append(svgEl('rect',{x:-hw,y:-hh,width:hw*2,height:hh*2,class:'box','data-handle':'move'}));
      grp.append(svgEl('line',{x1:0,y1:-hh,x2:0,y2:-hh-22,class:'stem'}));
      grp.append(svgEl('circle',{cx:0,cy:-hh-24,r:5.5,class:'handle','data-handle':'rot'}));
      for(const [id,hx,hy] of [['nw',-hw,-hh],['ne',hw,-hh],['se',hw,hh],['sw',-hw,hh]]){
        grp.append(svgEl('rect',{x:hx-5,y:hy-5,width:10,height:10,rx:2,class:'handle','data-handle':id}));
      }
      svg.append(grp);
    }
  }
  function setHud(text){
    for(const v of views){
      if(v.kind!=='composite')continue;
      const hud=v.$('hud');
      if(!hud)continue;
      hud.textContent=text||'';
      hud.hidden=!text;
    }
  }
  function hitTestLayer(px,py){
    const w=canvas.width,h=canvas.height,ctx=canvas.getContext('2d');
    for(let i=p.layers.length-1;i>=0;i--){
      const item=p.layers[i];
      if(item.hidden||frame<item.start||frame>item.end)continue;
      const box=engine.measureLayer(ctx,item,frame,w,h);
      const rad=-box.rotation*Math.PI/180;
      const dx=px-box.cx,dy=py-box.cy;
      const lx=dx*Math.cos(rad)-dy*Math.sin(rad);
      const ly=dx*Math.sin(rad)+dy*Math.cos(rad);
      const hw=Math.max(12,box.width/2),hh=Math.max(10,box.height/2);
      if(Math.abs(lx)<=hw+6&&Math.abs(ly)<=hh+6)return {item,box};
    }
    return null;
  }
  function previewToCanvas(stage,e){
    const rect=stage.getBoundingClientRect();
    return [(e.clientX-rect.left)*canvas.width/Math.max(1,rect.width),
      (e.clientY-rect.top)*canvas.height/Math.max(1,rect.height)];
  }
  function previewStageMove(e){
    const d=stageDrag;
    if(!d||d.pointer!==e.pointerId)return;
    const [px,py]=previewToCanvas(d.stage,e);
    const w=canvas.width,h=canvas.height;
    const guides=[];
    const noSnap=e.shiftKey||!snapping;
    if(d.mode==='move'){
      let nx=clamp(d.startX+(px-d.startPx)/w,...parameters.x);
      let ny=clamp(d.startY+(py-d.startPy)/h,...parameters.y);
      if(!noSnap){
        if(Math.abs(nx)<.018){nx=0;guides.push({axis:'x',at:w/2});}
        if(Math.abs(ny)<.018){ny=0;guides.push({axis:'y',at:h/2});}
        else if(Math.abs(ny-.35)<.018){ny=.35;guides.push({axis:'y',at:h*.85,kind:'subtitle'});}
      }
      d.values={x:Number(nx.toFixed(4)),y:Number(ny.toFixed(4))};
      setHud(`位置 ${nx.toFixed(2)}, ${ny.toFixed(2)}`);
    }else if(d.mode==='scale'){
      const dist=Math.hypot(px-d.cx,py-d.cy);
      const ratio=dist/Math.max(8,d.startDist);
      const ns=clamp(d.startScale*ratio,...parameters.scale);
      d.values={scale:Number(ns.toFixed(4))};
      setHud(`缩放 ${ns.toFixed(2)}×`);
    }else if(d.mode==='rot'){
      const angle=Math.atan2(py-d.cy,px-d.cx)*180/Math.PI;
      // Accumulate signed movement so crossing atan2's branch cut does not
      // insert an extra revolution between neighboring keyframes.
      const delta=angle-d.lastAngle;
      d.lastAngle=angle;
      d.rotation+=delta>180?delta-360:delta< -180?delta+360:delta;
      let nr=d.rotation;
      if(!noSnap){
        const snapped=Math.round(nr/15)*15;
        if(Math.abs(nr-snapped)<=3)nr=snapped;
      }
      nr=clamp(nr,...parameters.rotation);
      d.values={rotation:Number(nr.toFixed(2))};
      setHud(`旋转 ${nr.toFixed(1)}°`);
    }
    d.moved=true;
    d.item.keys=structuredClone(d.origKeys);
    writeKey(d.item,local(),d.values);
    requestPreview();
    renderOverlay(guides);
  }
  function finishStageDrag(commit,e){
    if(!stageDrag||e&&e.pointerId!==stageDrag.pointer)return;
    const d=stageDrag;stageDrag=null;
    if(d.stage.hasPointerCapture(d.pointer))d.stage.releasePointerCapture(d.pointer);
    setHud('');
    d.item.keys=structuredClone(d.origKeys);
    if(!commit||!d.moved||busy||disposed){requestPreview();renderOverlay();return;}
    return change(()=>insert(d.values));
  }
  function refreshTime(){
    syncCanvasSize();
    for(const {kind,$} of views){
      if(kind==='sequence'){
        $('frame').value=frame+1;
        $('splitClip').disabled=!selected||local()===0;
        $('time').textContent=(frame/p.fps).toFixed(2)+' / '+(duration(p)/p.fps).toFixed(2)+' s';
        $('head').style.left=100*frame/duration(p)+'%';
      }
    }
    requestPreview();
    renderOverlay();
  }
  function render(){
    selected=activeItem(p,frame,selected);
    for(const {kind,$,root,rail} of views){
      if(kind==='motion'){
        panel=root.querySelector('section');
        const top=panel.dataset.tab===tab?panel.scrollTop:0;panel.dataset.tab=tab;
        rail.select(tab);
        panel.replaceChildren();inspector();panel.scrollTop=top;
      }else if(kind==='sequence'){
        $('frame').max=duration(p);
        for(const [id,on] of [['snap',snapping],['ripple',ripple]]){
          $(id).classList.toggle('active',on);$(id).setAttribute('aria-pressed',String(on));
        }
        timeline($);
        $('hint').textContent=p.shots.length+' 个镜头　'+p.layers.length+' 个叠加层';
      }
    }
    playIcon();refreshTime();status(selected?.name??p.name);
  }
  async function syncResources(old,prior){
    if(p.profile==='interlace'){
      for(const k of Object.keys(sourceLabels))if(prior[k]!==assets[k])await engine.replace(k,assets[k]);
      if(old.typeset!==p.typeset||old.titles.join('\n')!==p.titles.join('\n'))await engine.updateTitle();
    }
    if(prior.music!==assets.music)await engine.music(assets.music,p.sound);
    await engine.syncImages();
  }
  async function restore(state){
    const old=snapshot();
    for(const k of Object.keys(p))delete p[k];
    Object.assign(p,state.project);
    for(const k of Object.keys(assets))delete assets[k];
    Object.assign(assets,state.assets);
    selected=p.shots[state.selection[0]]??p.layers[state.selection[1]];
    frame=state.frame;
    await syncResources(old.project,old.assets);
  }
  async function change(fn,cut=Infinity){
    stop();busy=true;
    const old=snapshot();
    try{
      fn();
      const previous=duration(old.project);
      if(duration(p)!==previous)fitLayers(p,previous,ripple?cut:Infinity);
      validateComposition(p,assets);
      await syncResources(old.project,old.assets);
      const mediaChanged=Object.keys({...old.assets,...assets}).some(k=>old.assets[k]!==assets[k]);
      await write(p,assets,mediaChanged);
      frame=Math.min(frame,duration(p)-1);
    }catch(error){await restore(old);throw error;}
    finally{busy=false;render();}
  }
  function addScene(){
    return change(()=>{
      const clip=documentState().paint.animation;
      frame=p.shots.length?duration(p):0;
      selected=sceneShot(clip,p.fps,'场景 '+(p.shots.length+1));
      p.shots.push(selected);tab='edit';
    });
  }
  function addLayer(props){
    return change(()=>{
      selected={start:frame,end:duration(p)-1,mask:'none',blend:'normal',keys:[],...props};
      p.layers.push(selected);tab='edit';
    });
  }
  const addImage=guard(({name,bytes})=>change(()=>{
    const asset='img_'+crypto.randomUUID();
    assets[asset]=bytes;
    selected={start:frame,end:duration(p)-1,name:name.slice(0,120),asset,mask:'none',blend:'normal',keys:[]};
    p.layers.push(selected);tab='edit';
  }));
  function choose(accept,fn){
    const source=element('input');source.type='file';source.accept=accept;
    source.onchange=guard(async()=>{
      const file=source.files[0];
      if(!file)return;
      if(file.size>64*1024*1024)throw Error('单个素材不能超过 64 MiB');
      const bytes=new Uint8Array(await file.arrayBuffer());
      return fn(bytes,file.name);
    });
    source.click();
  }
  const imageTypes='image/png,image/jpeg,image/webp';
  function insert(values){
    if(!selected||selected!==activeItem(p,frame,selected))throw Error('请先选择当前帧的片段');
    writeKey(selected,local(),values);
  }
  function changeLength(item,v){
    const start=startOf(item);
    return change(()=>{
      retime(item,v);frame=clamp(frame,start,start+v-1);
    },start+item.duration);
  }
  function split(){
    if(!selected)return;
    return change(()=>{selected=splitItem(p,selected,local());tab='edit';});
  }
  function inspector(){
    const item=selected;
    if(tab==='output'){
      group('导出动画');
      const settings=outputSettings,total=duration(p);
      const end=Math.min(settings.end??total,total),start=Math.min(settings.start,total);
      const {type,bitrate}=settings;
      const format=select('格式',['MP4','WebM','PNG 序列'],['mp4','webm','png'],type,v=>settings.type=v);
      const quality=select('视频码率',['节省空间 12 Mbps','标准 22 Mbps','精细纹理 40 Mbps'],
        [12000000,22000000,40000000],bitrate,v=>settings.bitrate=Number(v));
      quality.disabled=type==='png';
      format.addEventListener('change',()=>quality.disabled=settings.type==='png');
      input('开始帧',start,v=>settings.start=v,'number',1,total);
      input('结束帧',end,v=>settings.end=v===total?null:v,'number',1,total);
      panel.append(element('p',p.width+' × '+p.height+'　'+p.fps+' fps'));
      actionRow(button('返回',()=>{tab='edit';render();}),button('开始导出',()=>output(settings.type,Math.min(settings.start,total)-1,Math.min(settings.end??total,total)-1,settings.bitrate),'primary'));
      return;
    }
    if(tab==='settings'){
      group('合成');
      input('合成名称',p.name,v=>change(()=>p.name=v.trim()||'未命名合成')).maxLength=120;
      if(p.profile==='layers'){
        const matched=aspectPresets.find(a=>a.width===p.width&&a.height===p.height)?.id??'custom';
        select('画幅预设',[...aspectPresets.map(a=>a.label),'自定义'],[...aspectPresets.map(a=>a.id),'custom'],matched,v=>{
          const preset=aspectPresets.find(a=>a.id===v);
          if(preset)return change(()=>{p.width=preset.width;p.height=preset.height;});
        });
        input('宽度',p.width,v=>change(()=>{p.width=Math.round(v/2)*2;}),'number',256,3840,2);
        input('高度',p.height,v=>change(()=>{p.height=Math.round(v/2)*2;}),'number',256,3840,2);
        select('帧率',supportedFps.map(f=>f+' fps'),supportedFps.map(String),String(p.fps),v=>change(()=>{p.fps=Number(v);}));
        if(p.shots.length)panel.append(element('p','镜头总时长 '+duration(p)+' 帧（'+(duration(p)/p.fps).toFixed(2)+' 秒）'));
        else input('时长（帧）',p.length,v=>change(()=>p.length=v),'number',1,100000);
        input('背景',p.background,v=>change(()=>p.background=v),'color');
      }
      group('音频');
      if(assets.music){
        panel.append(element('p',p.sound));
        input('音量 %',Math.round(p.volume*100),v=>change(()=>p.volume=v/100),'number',0,200);
      }
      actionRow(button(assets.music?'替换配乐':'添加配乐',()=>choose('audio/*',(data,name)=>change(()=>{
        assets.music=data;p.sound=name;
      }))));
      if(assets.license)panel.append(element('p',new TextDecoder().decode(assets.license)));
      return;
    }
    if(tab==='sources'){
      group('替换素材');
      for(const [k,name] of Object.entries(sourceLabels)){
        if(assets[k])field(name,button('替换',()=>choose(imageTypes,b=>change(()=>assets[k]=b))));
      }
      for(const l of p.layers)if(l.asset)field(l.name,button('替换',()=>choose(imageTypes,b=>change(()=>{
        const old=l.asset;l.asset='img_'+crypto.randomUUID();assets[l.asset]=b;releaseImage(p,assets,old);
      }))));
      if(!panel.querySelector('label'))panel.append(element('p','使用时间轴上方的「＋ 图片」添加素材。'));
      if(assets.credits){
        const info=element('details');
        info.append(element('summary','素材来源'),element('p',new TextDecoder().decode(assets.credits)));
        panel.append(info);
      }
      return;
    }
    if(!item){panel.append(element('p','添加三维场景、文字或图片，在不同帧调整位置、旋转和缩放。'));return;}
    const shot=isShot(),items=shot?p.shots:p.layers,index=items.indexOf(item);
    group(item.scene?'三维场景':shot?'镜头':'叠加层');
    input('名称',item.name,v=>change(()=>item.name=v.trim()||item.name)).maxLength=120;
    function move(d){
      return change(()=>{
        const n=clamp(index+d,0,items.length-1);
        items.splice(index,1);items.splice(n,0,item);frame=startOf(item);
      });
    }
    actionRow(button(item.hidden?'显示':'隐藏',()=>change(()=>item.hidden=!item.hidden)),
      button(shot?'前移':'下移',()=>move(-1)),button(shot?'后移':'上移',()=>move(1)),
      button('移除',()=>change(()=>{
        if(shot&&!item.scene&&items.length===1)throw Error('至少保留一个镜头');
        items.splice(index,1);selected=items[Math.min(index,items.length-1)]??p.shots[0];
        releaseImage(p,assets,item.asset);
      },shot?startOf(item)+item.duration:Infinity)));
    if(shot){
      input('时长（帧）',item.duration,v=>changeLength(item,v),'number',1,100000);
      if(item.scene){
        const paint=documentState().paint;
        const cameras=[['','跟随动画'],['fit','适配模型'],...(paint.renderCamera?[['main','渲染相机']]:[]),
          ...(paint.renderBookmarks??[]).map(b=>[b.id,b.name])];
        if(!cameras.some(([id])=>id===item.bookmark))cameras.push([item.bookmark,'机位已删除']);
        select('机位',cameras.map(c=>c[1]),cameras.map(c=>c[0]),item.bookmark,v=>change(()=>item.bookmark=v));
        const shotTrans=item.transition??'cut';
        select('转场',sceneTransitionLabels,sceneTransitions,shotTrans,v=>change(()=>{
          if(v==='cut'){delete item.transition;delete item.transitionFrames;}
          else{item.transition=v;item.transitionFrames??=Math.min(30,Math.max(6,Math.round(p.fps*.3)));}
        }));
        if(shotTrans!=='cut'){
          input('转场帧数',item.transitionFrames??18,v=>change(()=>item.transitionFrames=v),'number',1,120);
        }
        const source=paint.animation;
        if(source){
          const [a,b]=sourceRange(item);
          const first=Math.floor(a),last=Math.ceil(b)-1;
          const setSource=(start,end)=>change(()=>{
            item.start=Math.floor(start);item.end=Math.ceil(end)-1;
            if(Number.isInteger(start)&&Number.isInteger(end))delete item.sourceRange;
            else item.sourceRange=[start,end];
          });
          input('源起始帧',first,v=>setSource(v,b),'number',0,last);
          input('源结束帧',last,v=>setSource(a,v+1),'number',first,100000);
          const held=first<source.start||last>source.end;
          panel.append(element('p','场景 '+source.start+' – '+source.end+' 帧　'+source.fps+' fps'+(held?'　超出范围将停在首尾帧':'')));
          actionRow(button('匹配原速',()=>changeLength(item,Math.max(1,Math.round((b-a)*p.fps/source.fps)))));
        }else panel.append(element('p','静态场景'));
      }else{
        if(index)select('入场',titles,transitions,item.transition,v=>change(()=>item.transition=v));
        input('版画质感 %',Math.round(item.ink*100),v=>change(()=>item.ink=v/100),'number',0,100);
        if(item.mode===630||item.mode===540){
          group('片尾排版');
          p.titles.forEach((line,i)=>input(i?'英文':'中文',line,v=>change(()=>{p.titles[i]=v;p.typeset=true;})));
          if(p.typeset)actionRow(button('使用原版字稿',()=>change(()=>p.typeset=false)));
        }
      }
    }else{
      if(!item.asset){
        textarea('文字',item.text,v=>change(()=>item.text=v));
        actionRow(
          button('居中标题',()=>change(()=>{
            item.fontSize=.085;item.font='sans';item.align='center';item.shadow=true;
            item.strokeWidth=0;item.boxOpacity=0;insert({x:0,y:0,scale:1,rotation:0});
          })),
          button('底部字幕',()=>change(()=>{
            item.fontSize=.048;item.font='sans';item.align='center';item.shadow=false;
            item.strokeWidth=0;item.boxColor='#000000';item.boxOpacity=.62;insert({x:0,y:.35,scale:1,rotation:0});
          }))
        );
        input('字号 %',Math.round((item.fontSize??.08)*100),v=>change(()=>item.fontSize=v/100),'number',2,25,1);
        select('字体',fontLabels,textFonts,item.font??'sans',v=>change(()=>item.font=v));
        select('对齐',alignLabels,textAligns,item.align??'center',v=>change(()=>item.align=v));
        input('颜色',item.color,v=>change(()=>item.color=v),'color');
        checkbox('文字阴影',!!item.shadow,v=>change(()=>item.shadow=v));
        input('描边 %',Math.round((item.strokeWidth??0)*100),v=>change(()=>item.strokeWidth=v/100),'number',0,30,1);
        if((item.strokeWidth??0)>0)input('描边颜色',item.strokeColor??'#000000',v=>change(()=>item.strokeColor=v),'color');
        input('底框透明度 %',Math.round((item.boxOpacity??0)*100),v=>change(()=>{
          item.boxOpacity=v/100;if(v>0&&!item.boxColor)item.boxColor='#000000';
        }),'number',0,100,5);
        if((item.boxOpacity??0)>0)input('底框颜色',item.boxColor??'#000000',v=>change(()=>item.boxColor=v),'color');
      }
      input('起始帧',item.start+1,v=>change(()=>{trimItem(p,item,true,v-1-item.start);frame=Math.max(frame,item.start);}),'number',1,item.end+1);
      input('结束帧',item.end+1,v=>change(()=>{trimItem(p,item,false,v-1-item.end);frame=Math.min(frame,item.end); }),'number',item.start+1,duration(p));
      select('混合模式',['正常','滤色','正片叠底','叠加'],['normal','screen','multiply','overlay'],item.blend,v=>change(()=>item.blend=v));
      select('动态蒙版',['无','水平擦入','圆形展开'],['none','wipe','circle'],item.mask,v=>change(()=>item.mask=v));
    }
    const values=sampleKeys(item,local());
    group('关键帧');
    const current=item.keys.find(k=>Math.abs(localTime(item,k.frame)-local())<1e-7);
    actionRow(button(current?'◇ 删除关键帧':'◆ 插入关键帧',()=>change(()=>{
      if(current)item.keys=item.keys.filter(k=>k!==current);
      else insert(values);
    })),button(item.linear?'线性':'平滑',()=>change(()=>item.linear=!item.linear)));
    const channels=['x','y','scale','rotation','opacity'];
    if([270,315,326,380,450].includes(item.mode))channels.push('yaw','tilt','split','scatter');
    if(item.mode===450)channels.push('fold');
    if(item.mode===540)channels.push('wave');
    for(const k of channels){
      const [lo,hi]=parameters[k];
      input(labels[k],Number(values[k].toFixed(3)),v=>change(()=>insert({[k]:v})),'number',lo,hi,'any');
    }
    panel.append(element('p','调整参数会在当前帧插入关键帧。位置以画幅为单位。'));
  }
  function timeline($){
    const zoom=$.zoom;
    const ruler=$('ruler'),tracks=$('tracks'),total=duration(p);
    $('timeline').style.width=100*zoom+'%';
    ruler.replaceChildren();tracks.replaceChildren();
    const tick=Math.max(1,Math.ceil(total/Math.max(1,$('scroll').clientWidth*zoom/80)/p.fps))*p.fps;
    for(let f=0;f<total;f+=tick){
      const mark=element('span',(f/p.fps)+'s');
      mark.style.left=f*100/total+'%';ruler.append(mark);
    }
    function lane(item,start,end,row){
      const node=element('button',item.name,'clip');
      node.type='button';node.dataset.track='true';
      node.title=item.name+'　'+(start+1)+' – '+(end+1);
      if(row.classList.contains('image')){
        node.style.left=start*100/total+'%';
        node.style.width=(end-start+1)*100/total+'%';
      }else{
        // Let adjacent shots share pixel boundaries at every zoom.
        node.style.flex=String(end-start+1);
      }
      node.classList.toggle('selected',item===selected);
      if(item.hidden)node.classList.add('muted');
      if(item.scene&&item.transition&&item.transition!=='cut'){
        const badge=element('span',item.transition==='dissolve'?'叠化':'淡入','trans-badge');
        node.append(badge);
      }
      for(const k of item.keys){
        const pos=localTime(item,k.frame);
        if(pos< -1e-7||pos>end-start+1e-7)continue;
        const pin=element('b','◆');
        pin.style.left='clamp(5px,'+pos*100/(end-start+1)+'%,100% - 5px)';node.append(pin);
      }
      for(const side of ['left','right']){
        const handle=element('span',undefined,'trim '+side);
        handle.title=side==='left'?'拖动裁剪开头':'拖动裁剪结尾';
        node.append(handle);
      }
      node.onpointerdown=e=>{
        if(busy||drag||e.button)return;
        tab='edit';selected=item;
        const handle=e.target.closest('.trim');
        if(!handle&&!p.layers.includes(item))return;
        e.preventDefault();e.stopPropagation();stop();
        const line=$('timeline'),rect=line.getBoundingClientRect();
        const left=!!handle?.classList.contains('left'),edge=!handle||left?start:end+1;
        const limits=handle?trimLimits(p,item,left):[-start,total-end-1];
        const marker=element('div',undefined,'cut-guide');
        const label=element('span');marker.append(label);line.append(marker);
        line.setPointerCapture(e.pointerId);
        drag={line,marker,node,label,item,total,start,end,left,edge,limits,move:!handle,
          pointer:e.pointerId,x:e.clientX,px:rect.width/total,delta:0};
      };
      node.onclick=guard(e=>{if(!e.detail){selected=item;tab='edit';stopAt(start);}});
      row.append(node);
    }
    for(const l of [...p.layers].reverse()){
      const row=element('div',undefined,'lane image');
      lane(l,l.start,l.end,row);tracks.append(row);
    }
    if(p.shots.length){
      const row=element('div',undefined,'lane');
      for(const {shot,start,end} of layout(p))lane(shot,start,end,row);
      tracks.append(row);
    }
    if(engine.peaks){
      const wave=element('canvas');wave.width=2048;wave.height=48;
      const ctx=wave.getContext('2d');ctx.fillStyle='#7bc8ab';
      engine.peaks.forEach((v,i)=>ctx.fillRect(i,24-v*24,1,Math.max(1,v*48)));
      wave.style.width=100*engine.audioFrames/total+'%';
      wave.title=p.sound;tracks.append(wave);
    }
  }
  function previewTrim(e){
    const d=drag;
    if(!d||d.pointer!==e.pointerId)return;
    let edge=d.edge+Math.round((e.clientX-d.x)/d.px);
    const snap=snapping&&!e.shiftKey;
    if(snap){
      const tolerance=7/d.px;
      edge=snapEdge(p,d.item,edge,frame,tolerance,d.move?itemLength(d.item):0);
    }
    d.delta=clamp(edge-d.edge,...d.limits);
    d.marker.style.left=100*(d.edge+d.delta)/d.total+'%';
    d.marker.classList.toggle('reverse',d.edge+d.delta>d.total/2);
    const length=itemLength(d.item)+(d.move?0:d.left?-d.delta:d.delta);
    d.label.textContent=(d.move?'起始 '+(d.start+d.delta+1):'时长 '+length)+' 帧';
    if(d.move)d.node.style.transform='translateX('+d.delta*d.px+'px)';
  }
  function finishTrim(commit,event){
    if(!drag||event&&event.pointerId!==drag.pointer)return;
    const {line,marker,node,pointer,item,move,delta,left,start,end}=drag;
    drag=null;marker.remove();node.style.transform='';
    if(line.hasPointerCapture(pointer))line.releasePointerCapture(pointer);
    if(busy||disposed)return;
    if(!commit)return render();
    if(!delta)return stopAt(move?Math.floor((event.clientX-line.getBoundingClientRect().left)*duration(p)/line.clientWidth):left?start:end);
    return change(()=>{
      if(move){item.start+=delta;item.end+=delta;}
      else trimItem(p,item,left,delta);
      selected=item;
      const at=startOf(item);
      frame=left||move?at:at+itemLength(item)-1;
    },end+1);
  }
  async function play(){
    if(playing||starting){stopAt(frame);return;}
    // A seek, second click or history restore may cancel playback while the
    // first scene is loading. Only the latest request may start the clock.
    if(pending){
      const request=Symbol();
      starting=request;playIcon();
      await pending;
      if(starting!==request)return;
      starting=null;
      if(disposed||busy||!views.size){playIcon();return;}
    }
    if(frame===duration(p)-1){frame=0;render();}
    const began=performance.now(),base=frame;
    playing=true;playIcon();
    engine.play(frame,began).catch(fail);
    const tick=()=>{
      if(!playing)return;
      try{
        const n=base+Math.floor((performance.now()-began)*p.fps/1000);
        if(n>=duration(p))return stopAt(duration(p)-1);
        if(n!==frame){
          frame=n;
          if(activeItem(p,frame,selected)!==selected)render();else refreshTime();
        }
        raf=requestAnimationFrame(tick);
      }catch(e){fail(e);}
    };
    tick();
  }
  function lock(value){
    busy=value;
    for(const {root,controls,rail} of views){
      if(rail)rail.bar.inert=value;
      if(controls)controls.inert=value;
      for(const el of root.querySelectorAll('aside,#timeline'))el.inert=value;
    }
  }
  async function output(type,start,end,bitrate){
    if(start>end)throw Error('开始帧不能晚于结束帧');
    stop();lock(true);cancel=false;
    const abort=element('button','停止导出');
    abort.onclick=()=>{cancel=true;};
    const view=[...views].find(v=>v.kind==='sequence')??[...views][0];
    view.root.append(abort);abort.id='abort';
    try{
      await pending;
      await engine.exportVideo({type,start,end,bitrate,cancelled:()=>cancel,progress:(i,n)=>{
        status('正在导出 '+i+' / '+n+'　'+Math.floor(i*100/n)+'%');
      }});
      status('已完成导出');
    }finally{lock(false);abort.remove();requestPreview();}
  }
  function mount(ctx,kind){
    const host=element('div',undefined,'composition-area');
    const switchTab=mode=>{stop();tab=mode;render();};
    const rail=kind==='motion'?propertyRail(ctx,'剪辑',[
      ['edit','属性','settings'],['sources','素材','image'],
      ['settings','合成设置','composite'],['output','输出','exportFile']
    ],guard(switchTab)):null;
    (rail?.main??ctx.host).append(host);
    const root=host.attachShadow({mode:'open'});
    root.innerHTML='<link rel="stylesheet" href="/composition-studio.css">'+
      (kind==='sequence'?sheet:kind==='composite'?preview:tabs);
    // The transport lives in the area header, so short timelines keep
    // their vertical space for channels and waveforms.
    let controls;
    if(kind==='sequence'){
      controls=element('div',undefined,'sequence-transport');
      const chrome=controls.attachShadow({mode:'open'});
      chrome.append(root.querySelector('link').cloneNode(),root.querySelector('nav'));
      ctx.tools.append(controls);
    }
    const $=id=>root.getElementById(id)??controls?.shadowRoot.getElementById(id);
    const view={kind,$,ctx,root,controls,rail};
    views.add(view);
    $.zoom=Number.isFinite(ctx.state.zoom)?clamp(ctx.state.zoom,.1,64):1;
    if(kind==='sequence'){
      $('addScene').hidden=p.profile!=='layers';
      function scrub(e){
        if(busy||drag)return;
        const rect=$('timeline').getBoundingClientRect();
        stopAt(Math.floor((e.clientX-rect.left)*duration(p)/rect.width));
      }
      $('scroll').addEventListener('wheel',e=>{
        if(e.shiftKey||Math.abs(e.deltaX)>Math.abs(e.deltaY))return;
        if(!e.ctrlKey&&$('scroll').scrollHeight>$('scroll').clientHeight+1)return;
        e.preventDefault();
        const rect=$('scroll').getBoundingClientRect();
        setZoom($.zoom*Math.exp(-clamp(e.deltaY,-120,120)*.003),e.clientX-rect.left);
      },{passive:false});
      $('timeline').onpointerdown=e=>{
        if(e.button||busy)return;
        $('timeline').setPointerCapture(e.pointerId);
        scrub(e);
      };
      $('timeline').onpointermove=e=>{
        if(drag)return previewTrim(e);
        if($('timeline').hasPointerCapture(e.pointerId))scrub(e);
      };
      $('timeline').onpointerup=guard(e=>finishTrim(true,e));
      $('timeline').onlostpointercapture=e=>finishTrim(false,e);
      $('timeline').onpointercancel=e=>finishTrim(false,e);
    }
    function setZoom(factor,anchor){
      if(drag)return;
      const scroll=$('scroll'),rect=$('timeline').getBoundingClientRect();
      const x=anchor==null?frame/duration(p):clamp((scroll.getBoundingClientRect().left+anchor-rect.left)/rect.width,0,1);
      $.zoom=clamp(factor,.1,64);timeline($);
      scroll.scrollLeft=$('timeline').clientWidth*x-(anchor??scroll.clientWidth/2);
      ctx.onChange();
    }
    if(kind==='composite'){
      const stage=$('stage');
      stage.style.aspectRatio=p.width+' / '+p.height;
      stage.onpointerdown=e=>{
        if(e.button||busy||playing)return;
        const handleEl=e.target.closest?.('[data-handle]');
        const [px,py]=previewToCanvas(stage,e);
        if(handleEl&&selected&&p.layers.includes(selected)){
          const mode=handleEl.dataset.handle==='move'?'move':handleEl.dataset.handle==='rot'?'rot':'scale';
          const box=engine.measureLayer(canvas.getContext('2d'),selected,frame,canvas.width,canvas.height);
          e.preventDefault();stop();
          stage.setPointerCapture(e.pointerId);
          stageDrag={stage,pointer:e.pointerId,mode,item:selected,origKeys:structuredClone(selected.keys),
            startPx:px,startPy:py,startX:box.x,startY:box.y,cx:box.cx,cy:box.cy,
            startDist:Math.hypot(px-box.cx,py-box.cy),startScale:box.scale,
            lastAngle:Math.atan2(py-box.cy,px-box.cx)*180/Math.PI,rotation:box.rotation,moved:false,values:{}};
          return;
        }
        const hit=hitTestLayer(px,py);
        if(hit){
          e.preventDefault();stop();
          selected=hit.item;tab='edit';render();
          stage.setPointerCapture(e.pointerId);
          stageDrag={stage,pointer:e.pointerId,mode:'move',item:hit.item,origKeys:structuredClone(hit.item.keys),
            startPx:px,startPy:py,startX:hit.box.x,startY:hit.box.y,cx:hit.box.cx,cy:hit.box.cy,
            moved:false,values:{}};
        }
      };
      stage.onpointermove=e=>{if(stageDrag)previewStageMove(e);};
      stage.onpointerup=guard(e=>finishStageDrag(true,e));
      stage.onlostpointercapture=e=>finishStageDrag(false,e);
      stage.onpointercancel=e=>finishStageDrag(false,e);
    }
    const actions={
      first:()=>stopAt(0),prev:()=>stopAt(frame-1),next:()=>stopAt(frame+1),play,
      plus:()=>setZoom($.zoom*1.5),minus:()=>setZoom($.zoom/1.5),fit:()=>setZoom(1),
      addScene,splitClip:split,
      snap:()=>{snapping=!snapping;render();},
      ripple:()=>{ripple=!ripple;render();},
      addText:()=>addLayer({name:'文字',text:'文字',color:'#ffffff',fontSize:.08,font:'sans',align:'center',shadow:true}),
      addImage:()=>choose(imageTypes,(bytes,name)=>addImage({bytes,name}))
    };
    actions.sound=()=>switchTab('settings');
    actions.export=()=>switchTab('output');
    for(const [key,fn] of Object.entries(actions))if($(key))$(key).onclick=guard(fn);
    if($('frame'))$('frame').onchange=guard(()=>stopAt(Number($('frame').value)-1));

    const tools=[];
    if(kind==='composite'){
      const formatLabel=element('span',p.width+' × '+p.height+'   '+p.fps+' fps','composition-format');
      view.formatLabel=formatLabel;
      tools.push(formatLabel);
      const outputButton=button('导出动画',()=>{
        if(![...views].some(v=>v.kind==='motion'))ctx.showInspector();
        actions.export();
      });
      if(p.profile==='layers')tools.push(button('编辑三维动画',ctx.toggle));
      tools.push(button('导出封面',async()=>{
        stop();lock(true);
        try{await pending;await engine.cover(frame);status('已导出当前帧封面');}
        finally{lock(false);requestPreview();}
      }),outputButton);ctx.tools.append(...tools);
    }
    const resize=new ResizeObserver(()=>{if(!disposed&&kind==='sequence')timeline($);});
    resize.observe(host);
    if(!renderPending){
      renderPending=true;
      queueMicrotask(()=>{renderPending=false;if(!disposed&&views.size)render();});
    }
    return {
      getState:()=>kind==='sequence'?{zoom:$.zoom}:{},
      setVisible(on){if(on&&kind==='composite')refreshTime();},
      dispose(){
        if(drag?.line===$('timeline'))finishTrim(false);
        if(stageDrag?.stage===$('stage'))finishStageDrag(false);
        resize.disconnect();rail?.dispose();controls?.remove();host.remove();views.delete(view);
        for(const el of tools)el.remove();
        if(kind==='composite'&&!previews().length&&!busy)engine.releaseScene();
        if(![...views].some(v=>v.kind!=='motion'))stop();
      }
    };
  }
  const onKey=e=>{
    if(!views.size||e.defaultPrevented||compositionKey(e)||document.querySelector('dialog[open]'))return;
    if(e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return;
    if(drag){
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();finishTrim(false);}
      return;
    }
    if(stageDrag){
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();finishStageDrag(false);}
      return;
    }
    // A toolbar or another editor may own focus while this area remains
    // active. Only fall back to the active area for unfocused shortcuts.
    const unfocused=e.target===document.body||e.target===document.documentElement;
    const active=[...views].some(v=>!v.ctx.root.closest('[inert]')&&(unfocused?
      v.ctx.root.hasAttribute('data-active-area')||v.ctx.root.matches(':hover'):v.ctx.root.contains(e.target)));
    if(!active)return;
    const target=e.composedPath()[0];
    if(e.code==='Space'&&target.closest?.('button,summary,[role=button]'))return;
    if(target.tagName==='INPUT'&&e.key==='Enter'){
      e.preventDefault();e.stopPropagation();target.blur();return;
    }
    if(target.closest?.('input,textarea,select,[contenteditable],[role=textbox],[role=menu],[role=listbox],.custom-select,.area-menu,.area-editor-picker,.inspector-tabs'))return;
    const fn=({Space:play,ArrowLeft:()=>stopAt(frame-1),ArrowRight:()=>stopAt(frame+1),Home:()=>stopAt(0),
      KeyK:split,KeyI:()=>selected&&change(()=>insert(sampleKeys(selected,local())))})[e.code];
    if(fn){e.preventDefault();e.stopPropagation();void guard(fn)();}
  };
  window.addEventListener('keydown',onKey,true);
  return {
    mount,get frame(){return frame;},get busy(){return busy;},
    addImage,
    get sourceFrame(){return sceneSample(p,frame)?.source;},
    invalidateScene(){
      finishTrim(false);finishStageDrag(false);
      if(p.profile!=='layers'||!p.shots.length)return;
      stop();cancel=true;engine.releaseScene();render();
    },
    get media(){
      const hashes=getHashes();
      const names={...sourceLabels,pop:'拼贴',rome:'建筑版画',title:'片尾字稿'};
      for(const l of p.layers)if(l.asset)names[l.asset]=l.name;
      return Object.entries(names).filter(([k])=>hashes[k]).map(([k,name])=>[k,{name,sha:hashes[k]}]);
    },
    insertMedia(key){
      const name=this.media.find(([id])=>id===key)?.[1].name;
      if(name)return addImage({name,bytes:assets[key]});
    },
    async restoreProject(next){
      // A captured pointer can be released after undo replaces the selected layer.
      finishTrim(false);finishStageDrag(false);stop();
      await restore({project:next,selection:selection(),frame:Math.min(frame,duration(next)-1),assets:{...assets}});
      selected??=layout(p).find(s=>frame<=s.end)?.shot??p.layers[0];
      render();
    },
    dispose(){disposed=true;cancel=true;finishTrim(false);finishStageDrag(false);stop();engine.dispose();window.removeEventListener('keydown',onKey,true);}
  };
}
