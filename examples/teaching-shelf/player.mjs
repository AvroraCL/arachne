const raw=JSON.parse(document.getElementById('source-trace')?.textContent||JSON.stringify(await (await fetch('./trace.json')).json()));
function freeze(x){if(x&&typeof x==='object'){Object.freeze(x);Object.values(x).forEach(freeze)}return x}
const trace=freeze(raw);
const el=id=>document.getElementById(id);
const cv=el('view'),ctx=cv.getContext('2d');
const show={dimensions:true,position:true,duplicates:true,params:true};
let mode='director',focus='all', segments=[], current=0,total=0, playing=false, baseTime=0, baseCurrent=0, lastState;
const sourceFingerprint=JSON.stringify(trace);
const group=s=>s.duplicate?'duplicates':s.tool==='scale'?'dimensions':'position';
const mm=x=>Math.round(x*1000);
const fmt=x=>x.toFixed(2).replace(/0+$/,'').replace(/\.$/,'');
const styles={active:['#e0ac6c','#b77e4b','#91663f'],inactive:['#b3c7d2','#8197aa','#536779'],ghost:['#445663','#344653','#293944']};
function layout(){
  let t=0,previous;
  segments=trace.steps.map((s,i)=>{
    const g=group(s),expanded=show[g];
    const duration=expanded?(mode==='practice'?2.9:s.duplicate?1.75:1.55):(s.duplicate?.95:.65);
    const groupStart=i===0||group(trace.steps[i-1])!==g;
    const displayId=expanded?s.id:g;
    const seg={s,i,g,expanded,start:t,end:t+duration,groupStart,displayId};
    t+=duration;return seg;
  });
  total=t+1.85;
  const cards=[];
  for(const seg of segments){
    if(!seg.expanded&&cards.at(-1)?.id===seg.displayId){cards.at(-1).last=seg.i;continue}
    cards.push({id:seg.displayId,start:seg.start,first:seg.i,last:seg.i});
  }
  el('history').replaceChildren(...cards.map(c=>{
    const b=document.createElement('button');b.dataset.id=c.id;b.dataset.first=c.first;b.dataset.last=c.last;
    const s=trace.steps[c.first];b.textContent=c.first===c.last?s.title:
      c.id==='dimensions'?'尺寸合并':c.id==='duplicates'?'重复复制 · 2次':'定位';
    const small=document.createElement('small');small.textContent=c.first===c.last?'步骤 '+(c.first+1):'步骤 '+(c.first+1)+'–'+(c.last+1);
    b.append(small);b.onclick=()=>seek(c.start);return b
  }));
}
function locate(t){
  const seg=segments.find(x=>t<x.end);
  if(!seg)return {hero:true,parts:trace.final,activeId:null,sourceStep:6,sourceFrame:24,progress:1,copyPreview:false};
  const local=Math.max(0,Math.min(1,(t-seg.start)/(seg.end-seg.start)));
  const frameIdx=Math.min(seg.s.frames.length-1,Math.floor(local*(seg.s.frames.length)));
  return {...seg.s.frames[frameIdx],seg,sourceStep:seg.i+1,sourceFrame:frameIdx,hero:false,progress:local}
}
function fit(parts){
  const all=parts.flatMap(p=>[-1,1].flatMap(x=>[-1,1].flatMap(y=>[-1,1].map(z=>[p.center[0]+x*p.size[0]/2,p.center[1]+y*p.size[1]/2,p.center[2]+z*p.size[2]/2]))));
  const iso=([x,y,z])=>[x*.84-y*.54,x*.29+y*.45-z*.93];
  const q=all.map(iso),xs=q.map(a=>a[0]),ys=q.map(a=>a[1]);
  const l=Math.min(...xs),r=Math.max(...xs),t=Math.min(...ys),b=Math.max(...ys);
  // Keep a reasonably stable framing, with deliberate fit-to-model as first primitive is shaped.
  const zoom=Math.min(390,Math.min(650/Math.max(.9,r-l),410/Math.max(.9,b-t)));
  const ox=cv.width*.50-(l+r)/2*zoom,oy=cv.height*.47-(t+b)/2*zoom;
  return {zoom,ox,oy,iso}
}
function projection(state){
  // Dimension operations share the initial framing, so real shrinking is visible.
  // Smoothly reframe the completed board assembly during the positioning step,
  // then keep framing fixed for both duplicate births and final result.
  const a=fit(trace.initial),b=fit(trace.final);
  let w=state.hero||state.sourceStep>4?1:state.sourceStep<4?0:Math.min(1,state.progress/.70);
  w=w*w*(3-2*w);
  const zoom=a.zoom+(b.zoom-a.zoom)*w,ox=a.ox+(b.ox-a.ox)*w,oy=a.oy+(b.oy-a.oy)*w;
  return p=>{const [x,y]=a.iso(p);return [x*zoom+ox,y*zoom+oy]}
}
function poly(points,fill,stroke,width=1){
  ctx.beginPath();points.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.closePath();ctx.fillStyle=fill;ctx.fill();if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=width;ctx.stroke()}
}
function line(a,b,color,w=1,dash=[]){ctx.setLineDash(dash);ctx.beginPath();ctx.moveTo(...a);ctx.lineTo(...b);ctx.strokeStyle=color;ctx.lineWidth=w;ctx.stroke();ctx.setLineDash([])}
function draw(state){
  const {parts,activeId,hero,copyPreview}=state,p=projection(state);
  const g=ctx.createLinearGradient(0,0,0,cv.height);g.addColorStop(0,'#26343f');g.addColorStop(1,'#151e26');ctx.fillStyle=g;ctx.fillRect(0,0,cv.width,cv.height);
  for(let x=-1.4;x<=1.401;x+=.2){line(p([x,-1.4,0]),p([x,1.4,0]),'#284044',.65)}
  for(let y=-1.4;y<=1.401;y+=.2){line(p([-1.4,y,0]),p([1.4,y,0]),'#284044',.65)}
  line(p([-1.4,0,0]),p([1.4,0,0]),'#555052',1);line(p([0,-1.4,0]),p([0,1.4,0]),'#325853',1);
  const chosen=focus==='all'?null:'plate-'+(Number(focus)+1);
  for(const obj of [...parts].sort((a,b)=>a.center[2]-b.center[2])){
    const [x,y,z]=obj.center,[w,d,h]=obj.size.map(n=>n/2),v=(i,j,k)=>p([x+i*w,y+j*d,z+k*h]);
    let active=obj.id===activeId&&!hero, ghost=chosen&&obj.id!==chosen;
    const c=ghost?styles.ghost:active?styles.active:styles.inactive;
    const e=ghost?'#536567':active?'#ffd293':'#b7e3d3';
    const opacity=active&&copyPreview?.9:1;ctx.globalAlpha=opacity;
    poly([v(-1,-1,-1),v(1,-1,-1),v(1,-1,1),v(-1,-1,1)],c[1],e,active?2:1.1);
    poly([v(1,-1,-1),v(1,1,-1),v(1,1,1),v(1,-1,1)],c[2],e,active?2:1.1);
    poly([v(-1,-1,1),v(1,-1,1),v(1,1,1),v(-1,1,1)],c[0],e,active?2:1.1);
    ctx.globalAlpha=1;
    if((active||(!ghost&&chosen))&&show.params){
      const [px,py]=v(1,1,1);ctx.fillStyle='#e8d5b2';ctx.font='600 14px system-ui';ctx.fillText(obj.id.replace('plate-','隔板 '),px+10,py);
    }
  }
  if(state.seg?.s.duplicate){
    const src=parts.find(q=>q.id===state.seg.s.sourceId),dst=parts.find(q=>q.id===state.activeId);
    if(src&&dst){
      const offset=[src.size[0]/2,src.size[1]/2,0],anchor=q=>p(q.center.map((v,i)=>v+offset[i]));
      const a=anchor(src),b=anchor(dst);
      line(a,b,'#ffc77b',1.5,[5,4]);
      ctx.fillStyle='#ffc77b';ctx.beginPath();ctx.arc(a[0],a[1],3,0,Math.PI*2);ctx.fill();
      ctx.font='500 12px system-ui';ctx.fillText('复制源',a[0]+8,a[1]+14);
    }
  }
  if(state.seg&&show.params&&state.seg.expanded){
    const step=state.seg.s, obj=parts.find(q=>q.id===activeId);
    if(obj){
      const index='XYZ'.indexOf(step.axis),a=[...obj.center],b=[...obj.center];
      a[index]-=Math.max(obj.size[index]/2,.22);b[index]+=Math.max(obj.size[index]/2,.22);
      const aa=p(a),bb=p(b);
      line(aa,bb,'#ffc77b',1.7,[5,5]);ctx.fillStyle='#ffc77b';ctx.font='700 18px monospace';ctx.fillText(step.axis,bb[0]+9,bb[1]-8);
    }
  }
}
function details(state){
  if(state.hero){
    el('step').textContent='完成 / 6 OF 6';
    el('label').textContent='三块隔板';
    el('cue').textContent='760 × 280 × 20 mm';
    el('details').textContent='中心高度：110 / 600 / 1090 mm';
    el('caption').textContent='原始轨迹全部求值 · 完成';
  }else{
    const {seg}=state,s=seg.s,obj=state.parts.find(q=>q.id===s.activeId);
    const collapsed=!seg.expanded;
    el('step').textContent=collapsed?(seg.g==='dimensions'?'01–03 / 06':seg.g==='duplicates'?'05–06 / 06':'04 / 06'):'0'+state.sourceStep+' / 06';
    el('label').textContent=collapsed?(seg.g==='dimensions'?'统一隔板尺寸':seg.g==='duplicates'?'连续复制两层':'底层定位'):s.title;
    el('cue').textContent=collapsed?(seg.g==='dimensions'?'760 × 280 × 20 mm':seg.g==='duplicates'?'每层 +490 mm':'Z = 110 mm'):s.keys.join('  ');
    el('details').textContent=show.params?(s.duplicate?'目标位移 490 mm · 当前中心 Z '+mm(obj.center[2])+' mm' + (mode==='practice'?' · '+(state.copyPreview?'确认：Enter':'已确认'):''):obj?obj.size.map(mm).join(' × ')+' mm ｜ Z '+mm(obj.center[2])+' mm':''):s.duplicate?'源隔板保留 · 副本连续升起':'';
    el('caption').textContent=collapsed?'折叠显示 · 原始操作 '+state.sourceStep+' 仍完整求值':s.duplicate?'源板保持；副本沿 Z 轴升起':'世界轴 · '+s.axis+' · '+(s.tool==='scale'?'缩放':'移动')
  }
  const proof=state.seg&&trace.receipts?.[state.seg.i];el('native').hidden=!proof?.image;el('native').onclick=()=>{el('nativeShot').src=proof.image;el('nativeCaption').textContent='真实模态输入：'+proof.keys.join(' ')+'；编辑视口内直接键入，不是固定属性输入框。提交 r'+proof.before+' → r'+proof.after;el('nativeDialog').showModal()};
  el('stat').textContent='已显示 '+state.parts.length+' 个部件 · 原始步 '+state.sourceStep+'/6';
  el('bar').style.width=(current/total*100)+'%';
  el('seek').value=Math.round(current/total*1000);
  el('clock').textContent=current.toFixed(1)+' / '+total.toFixed(1)+' s';
  for(const b of el('history').children)b.classList.toggle('active',!state.hero&&state.seg.displayId===b.dataset.id);
}
function render(){lastState=locate(current);draw(lastState);details(lastState)}
function seek(t){current=Math.max(0,Math.min(total,t));baseTime=performance.now();baseCurrent=current;render()}
function tick(now){if(playing){current=Math.min(total,baseCurrent+(now-baseTime)/1000);render();if(current>=total){playing=false;el('play').textContent='▶ 播放'}}requestAnimationFrame(tick)}
function updateFilters(){
  const old=locate(current);layout();
  const newTime=old.hero?total:segments[old.seg.i].start+old.progress*(segments[old.seg.i].end-segments[old.seg.i].start);
  seek(newTime);
  for(const id of Object.keys(show))el(id).setAttribute('aria-pressed',show[id]);
}
el('mode').onchange=()=>{mode=el('mode').value;for(const id of Object.keys(show))show[id]=mode!=='compact';updateFilters()};
el('next').onclick=()=>{playing=false;el('play').textContent='▶ 播放';const cur=locate(current);seek(cur.hero?total:segments[cur.seg.i].end)};
el('closeNative').onclick=()=>el('nativeDialog').close();
for(const id of Object.keys(show))el(id).onclick=()=>{show[id]=!show[id];updateFilters()};
el('summary').onclick=()=>{for(const id of Object.keys(show))show[id]=false;updateFilters()};
el('focus').onchange=e=>{focus=e.target.value;render()};
el('play').onclick=()=>{playing=!playing;if(playing&&current>=total)seek(0);baseTime=performance.now();baseCurrent=current;el('play').textContent=playing?'Ⅱ 暂停':'▶ 播放'};
el('restart').onclick=()=>seek(0);
el('seek').oninput=e=>seek(+e.target.value/1000*total);
layout();seek(0);requestAnimationFrame(tick);
window.lesson={seek, raw:trace, filters:show, duration:()=>total,
  segments:()=>segments.map(({i,g,start,end,expanded,displayId})=>({i,g,start,end,expanded,displayId})),
  state:()=>lastState, playing:()=>playing, mode:()=>mode,
  unchanged:()=>JSON.stringify(trace)===sourceFingerprint};
