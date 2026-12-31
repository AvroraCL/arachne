import {bindGesture,recordedGesture} from './ui-gesture.mjs';
import {keyGesture,resolveKeyGesture,traceTimeline} from './animation-gesture.mjs';
import {mountWaveform} from './animation-wave.mjs';
import {mountMarkerRow} from './animation-marker-row.mjs';
import {snapFrame,editFrame} from './animation-edit.mjs';
import {fitWindow,frameWindow,moveWindow,centerFrame,keyWindow,curveTicks} from './animation-navigation.mjs';
import {curveMove,valueMove,moveOptions,typedDelta,partialDelta,moveStatus} from './animation-key-transform.mjs';
export {fitWindow,frameWindow,moveWindow};
import {hasChannel,keyId,markKey,visibleKeyIds,invertKeys,selectColumns,visibleClipboard,editSelectedKeys,withCurveHandle,channelMode,segmentHandles} from './animation-keys.mjs';
import {graphTrackCurves} from './paint-delivery-options.mjs';
import {same,labels} from './animation-session.mjs';
import {workspaceIcons} from './workspace-icons.mjs';

const row=27,top=29;
const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
const trackIcons={bone:'move',ik:'fit',shape:'object',camera:'renderCamera',object:'object',material:'material',light:'lightSun'};
const opacityIcon='<svg class="chrome-icon" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4"><path d="m2 7 8-4 8 4-8 4zM2 10l8 4 8-4M2 13l8 4 8-4"/></svg>';

function el(tag,cls,label){
  const n=document.createElement(tag);n.className=cls;if(label)n.textContent=label;return n;
}
function action(name,fn,content){
  const b=el('button','');b.type='button';b.title=name;b.setAttribute('aria-label',name);
  b.onclick=fn;if(content)b.innerHTML=content;return b;
}
export function mountSheet(ctx,s,groups,showView){
  const body=el('div','motion-body'),side=el('div','motion-side');
  const search=el('label','motion-search'),filter=el('input','');
  filter.type='search';filter.placeholder='搜索通道';filter.setAttribute('aria-label','搜索动画通道');
  search.innerHTML=workspaceIcons.search;search.append(filter);
  const list=el('div','motion-tracks');side.append(search,list);
  const wave=el('canvas','motion-wave');wave.setAttribute('aria-label','音频波形');
  const sound=el('div','motion-sound');
  side.append(sound);
  const canvas=el('canvas','motion-sheet'),g=canvas.getContext('2d');
  canvas.tabIndex=0;canvas.setAttribute('aria-label','关键帧时间轴');
  const plot=el('div','motion-plot');plot.append(canvas,wave);body.append(side,plot);
  // During playback only a narrow strip moves over the cached sheet or curve.
  // Leave pointer events and the hit-test list on the original canvas.
  const cursor=el('canvas','motion-playhead'),ink=cursor.getContext('2d');
  cursor.hidden=true;cursor.setAttribute('aria-hidden','true');plot.append(cursor);
  const labelsAt=[];
  let cursorWidth=0,cursorScale=0;
  const footer=el('div','motion-foot'),clock=el('span','motion-clock'),help=el('span','motion-help');
  const zoom=el('div','motion-zoom'),reset=action('显示全部关键帧  Home',()=>frameView('all'),workspaceIcons.fit);
  const percent=action('显示播放范围  100%',()=>frameView('playback'));
  zoom.append(action('缩小时间轴',()=>scale(1/1.5),'−'),percent,action('放大时间轴',()=>scale(1.5),'+'),reset);
  const unsaved=el('span','motion-pending');
  const apply=action('仅为修改过的分量插帧',s.keyPending,'插帧');
  const restore=action('还原未插帧的修改',s.restorePending,'还原');
  apply.dataset.flow='timeline.keyDraft';restore.dataset.flow='timeline.restoreDraft';
  unsaved.hidden=true;unsaved.append(el('span','','未插帧'),apply,restore);
  footer.append(clock,unsaved,help,zoom);ctx.host.append(body,footer);
  let graph=false,valueMode=false,component=0,cache=null,drag=null,handles=[],points=[],w,h,left,span;
  let tracks=[],range,limits='',hover=null,listKey;
  const expanded=new Set();
  let query='',projection;
  const matches=t=>!query||(labels[t.kind]+' '+s.title(t)+' '+t.target).toLowerCase().includes(query);
  const axis=()=>valueMode?component:undefined;
  const sources=()=>s.clip.tracks.filter(t=>(!graph||same(t,s.current))&&matches(t));
  function selection(){
    if(!s.selection.size){projection=null;return s.selection;}
    // Playback and hover redraw frequently. Project a changed selection only
    // once, even when a full animation is selected in another dope sheet.
    if(!projection||projection.ids!==s.selection||projection.clip!==s.clip||
       projection.target!==s.current||projection.axis!==axis()||projection.graph!==graph||projection.query!==query){
      projection={ids:s.selection,clip:s.clip,target:s.current,axis:axis(),graph,query,
        active:!graph&&!query&&!s.clip.tracks.some(t=>t.locked)?s.selection:visibleKeyIds(sources(),axis(),s.selection)};
    }
    return projection.active;
  }
  const commands={
    canvas,frameView,beginMove,get selection(){return selection();},
    focusSearch:()=>{filter.focus();filter.select();},
    invert:()=>s.setSelection(invertKeys(sources(),axis(),selection())),
    clear:()=>s.setSelection(new Set()),
    columns:match=>s.setSelection(selectColumns(sources(),axis(),selection(),match)),
    currentColumn:()=>commands.columns(n=>n===s.frame),
    get hasKeys(){return sources().some(t=>!t.locked&&t.keys.some(k=>hasChannel(k,axis())));},
    selectAll:()=>s.setSelection(visibleKeyIds(sources(),axis())),
    copy:()=>s.copy(selection()),
    paste:()=>s.paste(undefined,items=>visibleClipboard(items,sources(),axis())),
    batchEdit:opts=>s.batchEdit(opts,selection()),
    jump:dir=>{if(matches(s.current))s.jump(dir,true,axis());},
    save:()=>{if(matches(s.current))s.save(valueMode?[component]:undefined);},
    canEdit:()=>matches(s.current)&&!s.track()?.locked,
    canRemove:()=>{
      const key=s.key();
      return !!key&&commands.canEdit()&&hasChannel(key,axis());
    },
    remove:()=>{
      if(!commands.canRemove())return;
      if(valueMode)s.batchEdit({remove:true},new Set([keyId(s.current,s.frame,component)]));
      else s.changeKey({remove:true});
    }
  };
  const selected=(t,n,axis=t.axis)=>s.selection.size>0&&
    (s.selection.has(keyId(t,n))||axis!=null&&s.selection.has(keyId(t,n,axis)));
  const x=n=>left+(n-range.start)*span;
  const inverse=px=>Math.round(range.start+(px-left)/span);
  const anchorAt=px=>clamp((px-left)/(w-left),0,1);
  const visible=n=>n>=range.start&&n<=range.end;
  function frameView(which){
    if(!range||drag||waves.active||marks.active)return;
    if(which==='playback')range=fitWindow(s.clip);
    else if(which==='current')range=centerFrame(range,s.frame);
    else{
      const ids=which==='selected'?selection():null;
      if(ids&&!ids.size)return;
      range=keyWindow(range,sources(),axis(),ids)??fitWindow(s.clip);
      if(!graph){
        if(!ids)list.scrollTop=0;
        else{
          const [kind,target,,i]=JSON.parse(ids.values().next().value);
          const match=t=>t.kind===kind&&t.target===target;
          const child=i==null?-1:tracks.findIndex(t=>match(t)&&t.axis===i);
          const index=child<0?tracks.findIndex(match):child;
          if(index>=0)list.scrollTop=(index+.5)*row-list.clientHeight/2;
        }
      }
    }
    hover=null;draw();
  }
  function scale(factor,anchor){
    if(!range)return;
    const position=visible(s.frame)?(s.frame-range.start)/Math.max(1,range.end-range.start):.5;
    range=frameWindow(s.clip,range,factor,anchor??position);
    hover=null;draw();
  }
  // A key edit replaces only the affected track objects. Keep each unchanged
  // channel's controls and event handlers attached at its current position.
  const mounted=new WeakMap();
  // Reuse rows across search keystrokes, then release hidden controls as
  // soon as the user leaves the search field.
  let searching;
  filter.onfocus=()=>{
    searching=new WeakMap();
    for(const line of list.children){
      const row=mounted.get(line);
      if(row)searching.set(row.track,line);
    }
  };
  filter.onblur=()=>{searching=null;};
  function put(node){
    const old=list.children[tracks.length-1];
    if(old)old.replaceWith(node);else list.append(node);
  }
  function mountChannel(t,name){
    const active=same(t,s.current),id=keyId(t,0),open=expanded.has(id);
    const at=list.children[tracks.length-1],saved=searching?.get(t)??at,old=mounted.get(saved);
    // A restored revision replaces every track object. Keep identical
    // controls but point all future edits at the newly loaded keys.
    if(old&&old.name===name&&old.open===open&&(old.track===t||
      !searching&&same(old.track,t)&&old.track.keys.length===t.keys.length&&
      old.track.muted===t.muted&&old.track.solo===t.solo&&old.track.locked===t.locked)){
      old.track=t;
      if(saved!==at)put(saved);
      if(old.button.getAttribute('aria-pressed')!==String(active))old.button.setAttribute('aria-pressed',active);
      return open;
    }
    const line=el('div','motion-channel');
    const fold=action((open?'折叠':'展开')+name,()=>{
      if(open)expanded.delete(id);else expanded.add(id);
      draw('all');
    },open?'▾':'▸');
    line.append(fold);
    const row={track:t,name,open};
    const b=action(labels[t.kind]+' · '+name,()=>{
      if(!same(row.track,s.current))s.select(row.track.kind,row.track.target);
      canvas.focus({preventScroll:true});
    },workspaceIcons[trackIcons[t.kind]]||opacityIcon);
    b.className='motion-track';b.dataset.kind=t.kind;b.setAttribute('aria-pressed',active);
    b.append(el('span','',name));
    const count=el('small','',String(t.keys.length));count.title=t.keys.length+' 个关键帧';
    b.append(count);line.append(b);
    for(const [prop,label,icon] of [['muted','静音','M'],['solo','独显','S'],['locked','锁定',workspaceIcons[t.locked?'lock':'unlock']]]){
      const btn=action(label+' · '+name,()=>s.patchTrack(row.track,{[prop]:!row.track[prop]}),icon);
      btn.disabled=!t.keys.length;btn.dataset.flag=prop;btn.setAttribute('aria-pressed',!!t[prop]);line.append(btn);
    }
    row.button=b;mounted.set(line,row);
    searching?.set(t,line);
    put(line);
    return open;
  }
  let listClip,listTarget,hasTrack;
  function syncList(force){
    const key=[s.document?.id,s.document?.revision,query].join('|');
    const current=s.current,unchanged=listClip===s.clip&&listKey===key;
    if(unchanged&&listTarget===current&&!force)return;
    const authored=!!s.track();
    // Changing between authored targets only moves the highlight. A target
    // without a track adds a placeholder and still needs a full rebuild.
    if(unchanged&&listTarget!==current&&hasTrack&&authored){
      listTarget=current;
      list.querySelector('.motion-track[aria-pressed=true]')?.setAttribute('aria-pressed',false);
      const at=tracks.findIndex(t=>t.axis==null&&t.lane==null&&same(t,current));
      list.children[at]?.querySelector('.motion-track')?.setAttribute('aria-pressed',true);
      revealActive();
      return;
    }
    const old=list.scrollTop;
    listKey=key;listTarget=current;listClip=s.clip;hasTrack=authored;
    tracks=s.clip.tracks.slice();
    if(!authored&&s.current.target)tracks.push({...s.current,keys:[]});
    const title=t=>t.kind==='camera'?'摄像机':s.title(t);
    if(query)tracks=tracks.filter(matches);
    const parents=tracks;tracks=[];
    for(const t of parents){
      tracks.push(t);
      const name=title(t),open=mountChannel(t,name);
      const lanes=new Set((s.clip.strips||[]).filter(o=>same(o.action,t)).map(o=>o.lane||0));
      for(const lane of [...lanes].sort((a,b)=>b-a)){
        tracks.push({...t,lane,keys:[]});
        const child=action('混合轨道 '+(lane+1)+' · '+name,()=>s.select(t.kind,t.target));
        child.className='motion-channel-child motion-lane';child.textContent='动作轨道 '+(lane+1);put(child);
      }
      if(open)for(const [label,i] of groups[t.kind]){
        const axis={...t,axis:i,keys:t.keys.filter(k=>hasChannel(k,i))};
        tracks.push(axis);
        const child=action(name+' · '+label,()=>{
          if(!same(t,s.current))s.select(t.kind,t.target);
          ctx.tools.querySelector('select[aria-label="曲线通道"]')?.dispatchEvent(new CustomEvent('motionaxis',{detail:i}));
          canvas.focus({preventScroll:true});
        });
        child.className='motion-channel-child';child.textContent=label;
        child.dataset.axis=i%3;put(child);
      }
    }
    while(list.children.length>tracks.length)list.lastElementChild.remove();
    if(!tracks.length)list.append(el('div','motion-none',query?'没有匹配的通道':'请选择动画目标'));
    list.scrollTop=old;
    revealActive();
  }
  function revealActive(){
    const active=list.querySelector('.motion-track[aria-pressed=true]')?.parentElement;
    if(active&&list.clientHeight){
      if(active.offsetTop<list.scrollTop)list.scrollTop=active.offsetTop;
      else if(active.offsetTop+row>list.scrollTop+list.clientHeight)list.scrollTop=active.offsetTop+row-list.clientHeight;
    }
  }
  filter.oninput=()=>{query=filter.value.trim().toLowerCase();s.setSelection(new Set());};list.onscroll=()=>draw();
  function status(){
    const {start,end,fps}=s.clip;
    const pending=s.pending;
    if(unsaved.hidden===pending)unsaved.hidden=!pending;
    if(pending&&apply.disabled!==s.saving)apply.disabled=restore.disabled=s.saving;
    const count=selection().size;
    const delta=drag?.n!=null?drag.next-drag.n:0;
    const moving=drag?.shift||delta!==0||drag?.value!=null||drag?.limited||drag?.axisLock;
    const time=marks.warning||marks.status||drag?.conflict||(moving?moveStatus(drag,count):
      s.saving?'正在保存动画':s.missing||(s.frame<start||s.frame>end?'帧 '+s.frame+'    播放范围 '+start+' – '+end:
        ((s.frame-start)/fps).toFixed(2)+' s  /  '+((end-start+1)/fps).toFixed(2)+' s'));
    if(clock.textContent!==time)clock.textContent=time;
    clock.classList.toggle('missing',!!(marks.warning||drag?.conflict||drag?.limited||s.missing));
    const hint=moving||marks.active||s.playing?'':valueMode?'拖动关键帧调整帧号和数值':graph?'选中区间起点，设为贝塞尔后拖动手柄':'';
    const mode=partialDelta(drag?.typed??marks.typed)?'partial':drag?.shift||marks.shift?'shift':moving||marks.active?'move':s.playing?'play':count?'selected':'idle';
    footer.classList.toggle('motion-shifting',!!drag?.shift||marks.shift);
    const hintKey=mode+hint+(drag?.curve?drag.axisLock||'free':'');
    if(help.dataset.hint!==hintKey){
      help.dataset.hint=hintKey;help.replaceChildren();
      const pairs=mode==='partial'?[['0–9','输入帧数'],['Esc','取消']]:drag?.shift||marks.shift?[['Enter','确认'],['Esc','取消']]:moving||marks.active?[['Esc','取消']]:
        s.playing?[['空格','暂停'],['Esc','回到起点']]:count?[['G','移动'],['Shift+D','复制']]:[['空格','播放'],['I','插帧']];
      if(drag?.curve&&moving){
        if(mode==='partial'&&drag.axisLock==='y')pairs[0][1]='输入数值';
        else pairs.unshift(['X / Y','限制方向']);
      }
      for(const [key,meaning] of pairs){
        const pair=el('span','');pair.append(el('kbd','',key),meaning);help.append(pair);
      }
      if(hint)help.append(el('span','motion-curve-tip',hint));
    }
    const full=fitWindow(s.clip);
    const zoom=100*(full.end-full.start)/(range.end-range.start);
    const label=zoom<.01?'<0.01%':Number(zoom.toFixed(zoom<1?2:zoom<10?1:0))+'%';
    if(percent.textContent!==label)percent.textContent=label;
  }
  function rect(x,y,w,h,color){g.fillStyle=color;g.fillRect(x,y,w,h);}
  function line(x1,y1,x2,y2,color,width=1){
    g.beginPath();g.moveTo(x1,y1);g.lineTo(x2,y2);g.lineWidth=width;g.strokeStyle=color;g.stroke();
  }
  function text(value,x,y,color='#c6c7cb'){g.fillStyle=color;g.fillText(value,x,y);}
  function keyDiamond(px,py,marked,nextY=py){
    if(!marked||drag?.n==null||(drag.next===drag.n&&nextY===py))return diamond(px,py,marked);
    g.globalAlpha=drag.duplicate?1:.32;diamond(px,py,false);g.globalAlpha=1;
    diamond(px+(drag.next-drag.n)*span,nextY,true);
  }
  function diamond(px,py,active,ctx=g){
    ctx.save();ctx.translate(px,py);ctx.rotate(Math.PI/4);
    ctx.fillStyle='#191919';ctx.fillRect(-5,-5,10,10);
    ctx.fillStyle=active?'#ffcc72':'#d3d5d9';ctx.fillRect(-4,-4,8,8);ctx.restore();
  }
  function curve(t){
    const keys=t.keys;
    if(!keys.length)return;
    const low=h-16,high=top+18;
    if(low-high>=18){text('100 %',8,high+4);text('0 %',19,low+3);}
    for(const f of [.25,.5,.75])line(left,low+f*(high-low),w,low+f*(high-low),'#343438');
    g.save();g.beginPath();g.rect(left-7,top,w-left+7,h-top);g.clip();
    for(let i=0;i<keys.length;i++){
      const a=keys[i],b=keys[i+1],x0=x(a.frame);
      if(b&&b.frame>=range.start&&a.frame<=range.end){
        const dx=x(b.frame)-x0,kind=a.interpolation;
        const [u,v]=drag?.ease&&drag.frame===a.frame?drag.ease:a.ease||[0,1];
        const y1=low+(high-low)*u,y2=low+(high-low)*v;
        g.strokeStyle='#82b8eb';g.lineWidth=2;g.beginPath();g.moveTo(x0,low);
        if(kind==='step'){g.lineTo(x0+dx,low);g.lineTo(x0+dx,high);}
        else if(kind==='linear')g.lineTo(x0+dx,high);
        else if(kind==='in'||kind==='out')g.quadraticCurveTo(x0+dx/2,kind==='in'?low:high,x0+dx,high);
        else g.bezierCurveTo(x0+dx/3,kind!=='bezier'?low:y1,x0+2*dx/3,kind!=='bezier'?high:y2,x0+dx,high);
        g.stroke();
        if(kind==='bezier'&&a.frame===s.frame){
          for(const [j,py] of [y1,y2].entries()){
            const px=x0+dx*(j+1)/3;
            line(j?x0+dx:x0,j?high:low,px,py,'#e2a868');
            g.fillStyle='#ffc681';g.beginPath();g.arc(px,py,4,0,Math.PI*2);g.fill();
            handles.push({px,py,j,frame:a.frame,low,high,ease:[u,v]});
          }
        }
      }
      if(!visible(a.frame))continue;
      keyDiamond(x0,low,selected(t,a.frame));points.push({t,key:a,px:x0,py:low,n:a.frame});
    }
    g.restore();
  }
  function graphSamples(t,axes,count){
    return graphTrackCurves(s.clip,t,axes,count,[range.start,range.end]);
  }
  function curvePreview(t,count){
    if(!drag)return;
    const offset=drag.n==null?0:drag.next-drag.n;
    const {value,side,handle}=drag;
    drag.conflict='';
    if(!offset&&value==null&&!handle)return;
    const last=drag.preview;
    if(last?.cache===cache&&last.offset===offset&&last.value===value&&last.handle===handle)return last.samples;
    try{
      const next=handle?withCurveHandle(t,s.frame,component,side,handle):
        editSelectedKeys({tracks:[t]},selection(),moveOptions(drag)).next.tracks[0];
      const [samples]=graphSamples(next,[component],count);
      drag.preview={cache,offset,value,handle,samples};
      return samples;
    }catch(error){
      // Duplicate times and out-of-range keys may be transient while dragging.
      // Keep showing the previous curve, with the conflict in the status bar.
      drag.conflict=error.message;
    }
  }
  function valueCurve(t){
    if(!t?.keys.length)return;
    const count=clamp(Math.round(w-left),2,4096);
    const low=h-17,high=top+18;
    const group=Math.floor(component/3);
    if(!cache||cache.t!==t||cache.group!==group||cache.count!==count||cache.range!==range){
      const axes=groups[t.kind].map(([,i])=>i).filter(i=>Math.floor(i/3)===group);
      const values=graphSamples(t,axes,count);
      const series=axes.map((i,j)=>({i,values:values[j]}));
      let min=Infinity,max=-Infinity;
      for(const samples of values){
        min=Math.min(min,...samples);max=Math.max(max,...samples);
      }
      const pad=Math.max(.05,(max-min)*.17);
      cache={series,min:min-pad,max:max+pad,t,group,count,range};
    }
    const {series,min,max}=cache;
    const scalar=(max-min)/Math.max(1,low-high),y=v=>low-(v-min)/scalar;
    const height=low-high;
    if(cache.height!==height){
      cache.height=height;
      cache.ticks=curveTicks(min,max,height);
    }
    g.save();g.textAlign='right';
    for(const {value,label} of cache.ticks){
      const py=Math.round(y(value))+.5;
      if(left>=26){
        g.fillStyle='#bdbdbd';
        g.fillText(label,left-11,py+4,left-16);
      }
      line(left-5,py,w,py,value===0?'#ffffff24':'#ffffff12');
    }
    g.restore();
    const preview=curvePreview(t,count);
    for(const channel of series){
      const {i}=channel,values=i===component&&preview||channel.values;
      g.strokeStyle=['#df7777','#8dce91','#6babeb'][i%3];g.lineWidth=i===component?2:1;
      g.globalAlpha=i===component?1:.58;g.beginPath();
      for(let j=0;j<count;j++)g.lineTo(left+(x(range.end)-left)*j/(count-1),y(values[j]));
      g.stroke();g.globalAlpha=1;
    }
    const keys=t.keys.filter(k=>hasChannel(k,component));
    for(const [j,k] of keys.entries()){
      if(!visible(k.frame))continue;
      const px=x(k.frame),py=y(k.values[component]);
      points.push({t,key:k,px,py,n:k.frame,scalar,axis:component,initial:k.values[component]});
      if(drag?.n==null&&k.frame===s.frame&&!(component<3&&(t.path||t.route))){
        for(const [side,neighbor] of [['left',keys[j-1]],['right',keys[j+1]]]){
          if(!neighbor)continue;
          const [a,b]=side==='left'?[neighbor,k]:[k,neighbor];
          if(channelMode(a,component)!=='bezier')continue;
          const width=x(neighbor.frame)-px;
          const [dx,dy]=(drag?.side===side&&drag.handle)||segmentHandles(a,b,component)[side];
          const hx=px+dx*width,hy=py-dy/scalar;
          line(px,py,hx,hy,'#e4af6d');
          g.fillStyle='#ffc681';g.beginPath();g.arc(hx,hy,4,0,Math.PI*2);g.fill();
          handles.push({px:hx,py:hy,side,baseX:px,baseY:py,scalar,width});
        }
      }
      const shift=drag?.value!=null?drag.value-drag.curve.initial:0;
      keyDiamond(px,py,selected(t,k.frame,component),
        shift?y(k.values[component]+shift):py);
    }
  }
  function rows(render){
    const offset=list.scrollTop;
    for(let i=Math.floor(offset/row);i<tracks.length;i++){
      const py=top+i*row-offset;if(py>=h)break;
      render(tracks[i],py,i);
    }
  }
  function ruler(here){
    const {start,end}=range;
    const unit=10**Math.max(0,Math.floor(Math.log10(68/span)));
    const step=unit*[1,2,5,10].find(i=>i*unit*span>=68);
    const minor=step%5===0?step/5:step%2===0?step/2:step;
    const mark=n=>Math.round(x(n))+.5;
    const play=here!=null&&visible(here)?mark(here):null;
    rect(0,0,w,top,'#303031');
    shadeOutside(g,top,s.clip.start,s.clip.end,'#0004');
    for(let i=Math.ceil(start/minor)*minor;i<=end;i+=minor){
      const px=mark(i),major=i%step===0;
      line(px,top-(major?7:4),px,top,major?'#929297':'#626267');
      line(px,top,px,h,major?'#ffffff13':'#ffffff05');
      if(major){
        const width=g.measureText(i).width;
        if(px>=left+width/2&&px<=w-width/2&&(play===null||Math.abs(px-play)>width/2+22)){
          text(i,px-width/2,16,'#bfc0c4');
          if(here==null)labelsAt.push({px,width});
        }
      }
    }
    line(0,top-.5,w,top-.5,'#171718');
  }
  function playhead(here,ctx=g){
    if(!visible(here))return;
    const px=Math.round(x(here))+.5,width=ctx.measureText(here).width;
    const box=Math.max(26,width+14),bx=clamp(px-box/2,0,w-box);
    ctx.beginPath();ctx.moveTo(px,top-4);ctx.lineTo(px,h);
    ctx.lineWidth=1.5;ctx.strokeStyle='#69a6ed';ctx.stroke();
    ctx.fillStyle='#477abd';ctx.beginPath();ctx.roundRect(bx,2,box,21,4);ctx.fill();
    ctx.beginPath();ctx.moveTo(px-5,22);ctx.lineTo(px,28);ctx.lineTo(px+5,22);ctx.fill();
    ctx.fillStyle='#fff';ctx.fillText(here,bx+(box-width)/2,17);
  }
  function moveCursor(here){
    const px=Math.round(x(here))+.5;
    const origin=clamp(Math.round(px-cursorWidth/2),0,w-cursorWidth);
    ink.setTransform(cursorScale,0,0,cursorScale,0,0);
    ink.clearRect(0,0,cursorWidth,h);
    ink.translate(-origin,0);
    // Mask the labels the moving frame number would overlap.
    for(const label of labelsAt)if(Math.abs(px-label.px)<=label.width/2+22){
      ink.save();ink.beginPath();ink.rect(label.px-label.width/2-1,0,label.width+2,20);ink.clip();
      ink.fillStyle='#303031';ink.fillRect(0,0,w,20);
      shadeOutside(ink,20,s.clip.start,s.clip.end,'#0004');
      ink.restore();
    }
    playhead(here,ink);
    cursor.style.transform='translateX('+origin+'px)';
  }
  function shadeOutside(context,height,first,last,color,y=0){
    const a=clamp(x(first),left,w),b=clamp(x(last),left,w);
    context.fillStyle=color;
    context.fillRect(left,y,a-left,height-y);
    context.fillRect(b,y,w-b,height-y);
  }
  const waves=mountWaveform({body,wave,sound,plot,s,x,inverse,shadeOutside});
  const marks=mountMarkerRow({s,ctx,plot,side,sound,x,draw,edits:commands,blocked:()=>drag||waves.active});
  commands.markers=marks;
  // A pointer can stay captured while keyboard navigation or undo replaces
  // the active key. Never apply its value or handles to the new selection.
  const viewMode=()=>valueMode?'graph':graph?'ease':'sheet';
  const dragOrigin=()=>({clip:s.clip,track:s.track(),frame:s.frame,selection:s.selection,component,view:viewMode()});
  function changedTarget(){
    if(drag?.before&&drag.before.clip!==s.clip)return true;
    const origin=drag?.origin;
    return origin&&(origin.clip!==s.clip||origin.track!==s.track()||origin.frame!==s.frame||
      origin.selection!==s.selection||origin.component!==component||origin.view!==viewMode()||s.playing||s.exporting);
  }
  function cancelDrag(){
    const old=drag;drag=null;canvas.style.cursor='crosshair';
    old?.shift?.abort();
    if(old?.pointer!=null&&canvas.hasPointerCapture(old.pointer))canvas.releasePointerCapture(old.pointer);
  }
  function abortDrag(){
    if(marks.active)return marks.cancel();
    if(waves.active){waves.cancel(true);return true;}
    if(!drag)return false;
    const {range:initial,scroll,before}=drag;
    cancelDrag();
    if(initial){range=initial;list.scrollTop=scroll;}
    if(before&&before.clip===s.clip&&!s.exporting&&!s.playing){
      if(!same(s.current,before.target))s.select(before.target.kind,before.target.target);
      if(s.frame!==before.frame)s.seek(before.frame);
      s.setSelection(before.selection);
    }else draw();
    return true;
  }
  const unregisterCancel=s.onCancelGesture(abortDrag);
  const unregisterKeys=s.onSheetKey(timeKeys,commands);
  // Shift+D owns a temporary offset, never the copy/paste buffer. Bind
  // pointer events only until confirmation, cancellation or view teardown.
  let pointerX,pointerY;
  commands.pointer=()=>pointerX==null?null:{clientX:pointerX,clientY:pointerY};
  function activeCurve(frame){
    if(!valueMode)return;
    return curveMove(s.track(),selection(),component,groups[s.current.kind].find(([,i])=>i===component),frame);
  }
  function previewMove(dx,dy,noSnap){
    drag.motion=[dx,dy,noSnap];
    const vertical=drag.axisLock==='y',horizontal=drag.axisLock==='x';
    const n=drag.n+Math.round(dx/span);
    const frame=drag.shift?n:editFrame(n);
    const next=vertical?drag.n:drag.typed?drag.n+(Number(drag.typed)||0):
      dx?snapFrame(frame,s.clip,noSnap?'off':s.snap,s.frame,9/span):drag.n;
    const delta=!drag.curve||horizontal?0:drag.typed?(vertical?Number(drag.typed)||0:0):dy*drag.scalar;
    drag.limited=delta!==0&&(delta<drag.curve.low||delta>drag.curve.high);
    drag.next=next;drag.value=valueMove(drag.curve,delta);
    if(drag.trace)traceTimeline(drag,next,drag.value??drag.initial);
    draw();
  }
  function constrain(e){
    const key=e.key.toLowerCase();
    if(!drag.curve||drag.side||(key!=='x'&&key!=='y')||e.ctrlKey||e.metaKey||e.altKey)return false;
    if(!e.repeat){
      drag.axisLock=drag.axisLock===key?null:key;
      drag.typed='';
      canvas.style.cursor=drag.axisLock==='x'?'ew-resize':drag.axisLock==='y'?'ns-resize':'move';
      previewMove(...(drag.motion||[0,0,false]));
    }
    return true;
  }
  function finishShift(){
    if(partialDelta(drag.typed))return;
    const opts=moveOptions(drag);
    const commit=(opts.offset||drag.value!=null&&!drag.duplicate)&&!changedTarget();
    cancelDrag();draw();
    if(commit)commands.batchEdit(opts);
  }
  function beginMove(duplicate=false){
    if(drag||waves.active||s.exporting||!selection().size||!span)return;
    s.stop();canvas.focus({preventScroll:true});hover=null;
    const shift=new AbortController(),opts={signal:shift.signal,capture:true};
    const n=JSON.parse(selection().values().next().value)[2];
    const curve=activeCurve(n);
    drag={n,next:n,duplicate,shift,typed:'',origin:dragOrigin(),x:pointerX,y:pointerY,
      curve,scalar:curve&&cache?(cache.max-cache.min)/Math.max(1,h-17-top-18):0};
    canvas.style.cursor=curve?'move':'ew-resize';
    window.addEventListener('pointermove',event=>{
      if(!drag?.shift||drag.typed)return;
      drag.x??=event.clientX;drag.y??=event.clientY;
      previewMove(event.clientX-drag.x,drag.y-event.clientY,event.altKey);
    },opts);
    window.addEventListener('pointerdown',event=>{
      const inside=event.target===canvas;
      if(inside){event.preventDefault();event.stopImmediatePropagation();}
      if(inside&&event.button===0)finishShift();
      else{cancelMenu=inside&&event.button===2;abortDrag();}
    },opts);
    draw();
  }
  function timeKeys(e,area){
    if(marks.active)return marks.keys(e);
    if(waves.active)return true;
    if(drag&&constrain(e))return true;
    if(drag&&!drag.shift){
      // Navigation or an explicit selection change cancels a live preview
      // before changing its target. Never insert, paste, or delete mid-drag.
      if(!e.key.startsWith('Arrow')&&e.key.toLowerCase()!=='a')return true;
      abortDrag();
      return false;
    }
    if(!drag){
      if(!area?.contains(canvas))return false;
      if(marks.keys(e))return true;
      const key=e.key.toLowerCase(),mod=e.ctrlKey||e.metaKey;
      if(e.altKey)return false;
      let action;
      if(mod&&!e.shiftKey){
        if(key==='i')action=commands.invert;
        if(key==='k')action=commands.currentColumn;
        if(key==='f')action=commands.focusSearch;
      }else if(!mod){
        if(e.shiftKey){
          if(key==='d')action=()=>beginMove(true);
        }else{
          if(key==='g')action=()=>beginMove();
          if(key==='k')action=()=>commands.columns();
          if(key==='x')action=()=>{if(selection().size)commands.deleteMenu?.();};
          if(e.code==='NumpadDecimal'||e.key==='.')action=()=>frameView('selected');
          if(e.code==='Numpad0')action=()=>frameView('current');
          if(e.key==='Home')action=()=>frameView('all');
        }
      }
      if(!action)return false;
      if(!e.repeat)action();
      return true;
    }
    if(e.key==='Enter'||e.key===' '){finishShift();return true;}
    if(e.ctrlKey||e.metaKey||e.altKey)return true;
    const vertical=drag.axisLock==='y';
    const amount=vertical?(drag.value??drag.curve.initial)-drag.curve.initial:drag.next-drag.n;
    const text=typedDelta(drag.typed,e.key,vertical,amount);
    if(text==null)return true;
    drag.typed=text;
    previewMove(0,0,true);return true;
  }
  window.addEventListener('blur',abortDrag);
  // A second mouse button during pointer capture emits mousedown but no
  // second pointerdown. Cancel before either button is released.
  let cancelMenu=false;
  plot.addEventListener('mousedown',e=>{
    if(e.button!==2)cancelMenu=false;
    if(e.button===2&&abortDrag()){e.preventDefault();e.stopPropagation();cancelMenu=true;}
  },true);
  plot.addEventListener('contextmenu',e=>{
    if(cancelMenu||abortDrag()){e.preventDefault();e.stopImmediatePropagation();cancelMenu=false;}
  },true);
  plot.oncontextmenu=e=>{
    if(e.target!==canvas||!range||waves.active||s.exporting)return;
    e.preventDefault();e.stopPropagation();s.stop();canvas.focus({preventScroll:true});
    const hit=e.offsetY>=top&&nearest(points,e.offsetX,e.offsetY);
    if(hit){
      if(hit.t.locked)return;
      const id=keyId(hit.t,hit.n,hit.axis);
      if(!selection().has(id)&&!selection().has(keyId(hit.t,hit.n)))s.setSelection(new Set([id]));
    }
    commands.contextMenu?.(e,!!hit);
  };
  // Live scrubs and their recorded gestures only change the playhead.
  // Completion and cancellation still repaint the full timeline.
  let scrubbing=false;
  function scrub(frame){
    scrubbing=true;
    try{s.seek(frame);}finally{scrubbing=false;}
  }
  // A pointer crossing a dense sheet can otherwise repaint tens of
  // thousands of diamonds on every move. Keep the original paint order
  // next to the playhead and on timelines with markers.
  let guide,inlineGuide=false;
  function positionGuide(){
    const show=hover!=null&&!drag&&!s.playing&&visible(hover)&&hover!==s.frame;
    const px=show?Math.round(x(hover)):0;
    if(!show||points.length<8192||s.clip.markers?.length||!Number.isInteger(devicePixelRatio)||
       px>=w||Math.abs(px-Math.round(x(s.frame)))<2){
      if(guide)guide.hidden=true;
      return show;
    }
    if(!guide){
      guide=el('div','motion-guide');
      guide.style.cssText='position:absolute;pointer-events:none;left:0;top:'+top+'px;width:1px;background:#ffffff44';
      plot.append(guide);
    }
    guide.style.height=(h-top)+'px';
    guide.style.transform='translateX('+px+'px)';
    guide.hidden=false;
    return false;
  }
  function setHover(n){
    if(hover===n)return;
    hover=n;
    if(!s.playing&&(inlineGuide||positionGuide()))draw();
  }
  function draw(reason){
    if((reason==='saving'||reason==='saved')&&range){status();return;}
    marks.sync();
    if(drag&&(reason==='escape'||changedTarget()))cancelDrag();
    const movingCursor=s.playing&&!drag||scrubbing&&hover==null;
    if(movingCursor&&reason==='frame'&&!cursor.hidden&&visible(s.frame)&&cursorScale===(devicePixelRatio||1)){
      moveCursor(s.frame);waves.cursor();status();return;
    }
    // Bézier handles move with the active frame. Other curves keep the
    // same paths, diamonds and hit targets until the next full redraw.
    const layered=movingCursor&&(!graph||!s.track()?.keys.some(k=>
      (valueMode?channelMode(k,component):k.interpolation)==='bezier'));
    cursor.hidden=true;
    labelsAt.length=0;
    w=canvas.clientWidth;h=canvas.clientHeight;
    if(w<5||h<5){
      // A maximized sibling leaves this editor connected. Drop stale hit
      // targets and keep hidden buttons bound to the current revision.
      cache=projection=null;points.length=handles.length=0;
      if(listClip&&listClip!==s.clip)syncList();
      return;
    }
    const ratio=devicePixelRatio||1;
    if(canvas.width!==Math.round(w*ratio)||canvas.height!==Math.round(h*ratio)){
      canvas.width=Math.round(w*ratio);canvas.height=Math.round(h*ratio);
    }
    g.setTransform(ratio,0,0,ratio,0,0);g.font='12px system-ui';
    const token=[s.document?.id,s.clip.start,s.clip.end].join('/');
    if(token!==limits){range=fitWindow(s.clip);limits=token;drag=null;}
    if(reason==='frame'&&!visible(s.frame)&&!drag){
      range=moveWindow(s.clip,range,s.frame-Math.round((range.end+range.start)/2));
    }
    left=graph?Math.min(76,w*.25):0;
    span=(w-left)/(range.end-range.start);
    if(cache&&(!valueMode||listClip!==s.clip&&cache.t!==s.track()))cache=null;
    waves.draw({graph,w,span,range,reason});syncList(reason==='all');handles=[];
    // While moving keys, only their ghosts move. Reuse the original
    // hit positions and selection flags until the gesture ends.
    const moving=!graph&&drag?.n!=null;
    if(!moving||drag.pointSelection!==s.selection)points=[];
    if(moving)drag.pointSelection=s.selection;
    let count=0;
    const here=drag?.n!=null&&!drag.shift?drag.next:s.frame;
    rect(0,0,w,h,'#212122');
    g.save();g.beginPath();g.rect(0,top,w,h-top);g.clip();
    if(!graph)rows((t,y,i)=>{
      rect(0,y,w,row-1,same(t,s.current)?'#2b3645':i%2?'#282829':'#262627');
    });
    g.restore();
    ruler(layered?null:here);
    shadeOutside(g,h,s.clip.start,s.clip.end,'#0005',top);
    for(const edge of [s.clip.start,s.clip.end])if(visible(edge)){
      const px=Math.floor(x(edge))+.5;
      line(px,top-4,px,h,'#87b5d75c');
    }
    if(s.clip.preview){
      const [a,b]=s.clip.preview;
      shadeOutside(g,h,a,b,'#0004',top);
      rect(x(a),top-2,x(b)-x(a),2,'#e3ab57');
    }
    g.save();g.beginPath();g.rect(0,top,w,h-top);g.clip();
    if(graph){
      const t=s.track();
      if(t&&matches(t)){
        if(valueMode)valueCurve(t);else curve(t);
      }
    }
    else rows((t,y)=>{
      const py=y+row/2,active=same(t,s.current);
      if(t.lane!=null)for(const strip of s.clip.strips||[])if(same(strip.action,t)&&(strip.lane||0)===t.lane){
        const start=x(drag?.strip===strip?drag.start:strip.start),size=strip.length*span;
        const end=start+size*strip.repeat;
        rect(start,py-11,size*strip.repeat,22,strip.muted?'#55555588':'#7655afaa');
        if(strip.fadeIn)line(start,py+10,Math.min(end,start+strip.fadeIn*span),py-10,'#e3c8ff');
        if(strip.fadeOut)line(end,py+10,Math.max(start,end-strip.fadeOut*span),py-10,'#e3c8ff');
        if(end-Math.max(0,start)>28){g.save();g.beginPath();g.rect(start,py-11,end-start,22);g.clip();text(strip.name,Math.max(0,start)+6,py+4,'#eee');g.restore();}
        for(let j=Math.max(1,Math.ceil(-start/size));j<strip.repeat&&start+size*j<w;j++)rect(start+size*j,py-11,1,22,'#d9b0ff');
      }
      if(t.keys.length>1){
        const begin=x(t.keys[0].frame),end=x(t.keys.at(-1).frame);
        rect(begin,py-2,end-begin,4,active?'#83a6d466':'#9b9da34a');
      }
      for(const k of t.keys){
        if(!visible(k.frame))continue;
        const px=x(k.frame);
        let p=points[count];
        if(!p||p.t!==t||p.key!==k||p.px!==px||p.py!==py)
          p=points[count]={px,py,n:k.frame,key:k,t,axis:t.axis,marked:selected(t,k.frame)};
        count++;
        keyDiamond(px,py,p.marked);
      }
    });
    if(!graph)points.length=count;
    inlineGuide=positionGuide();
    if(inlineGuide){
      const px=Math.round(x(hover))+.5;
      line(px,top,px,h,'#ffffff44');
    }
    g.restore();
    marks.drawMarkers({line,w,h,top,left,span,visible});
    if(drag?.box){
      const [x0,y0,x1,y1]=drag.box;rect(x0,y0,x1-x0,y1-y0,'#679fe451');
      g.strokeStyle='#98bcf4';g.strokeRect(x0,y0,x1-x0,y1-y0);
    }
    if(layered&&visible(here)){
      cursorScale=ratio;cursorWidth=Math.min(w,176);
      cursor.width=Math.round(cursorWidth*ratio);cursor.height=canvas.height;
      cursor.style.width=cursorWidth+'px';cursor.style.height=h+'px';
      ink.font=g.font;cursor.hidden=false;moveCursor(here);
    }else playhead(here);
    status();
  }
  plot.onwheel=e=>{
    e.preventDefault();
    if(!range||drag||waves.active||marks.active)return;
    const unit=e.deltaMode===1?16:e.deltaMode===2?w:1;
    const horizontal=Math.abs(e.deltaX)>Math.abs(e.deltaY);
    if(!e.ctrlKey&&(e.shiftKey||horizontal)){
      const dx=horizontal?e.deltaX:e.deltaY;
      range=moveWindow(s.clip,range,dx*unit/span);hover=null;draw();
    }else if(e.deltaY){
      const delta=e.deltaY*unit*(e.ctrlKey?4:1);
      scale(1.25**clamp(-delta/100,-3,3),anchorAt(e.clientX-canvas.getBoundingClientRect().left));
    }
  };
  plot.onauxclick=e=>{if(e.button===1)e.preventDefault();};
  function nearest(items,px,py){
    let best,distance=64;
    for(const p of items){
      const d=(p.px-px)**2+(p.py-py)**2;
      if(d<=distance){best=p;distance=d;}
    }
    return best;
  }
  plot.addEventListener('pointerdown',e=>{
    cancelMenu=false;
    if(e.button!==1||!range||drag||marks.active||waves.active||s.exporting)return;
    e.preventDefault();canvas.setPointerCapture(e.pointerId);canvas.focus();s.stop();hover=null;
    drag={pointer:e.pointerId,pan:e.clientX,y:e.clientY,scroll:list.scrollTop,range,span,anchor:e.ctrlKey?anchorAt(e.offsetX):null};
    canvas.style.cursor=e.ctrlKey?'ew-resize':'grabbing';
  },true);
  bindGesture(plot,'timeline.keys',async(gesture,play,signal,issue)=>{
    if(!range||drag||marks.active||waves.active||s.exporting||s.saving||s.dirty)
      throw Error('请先完成当前动画编辑');
    signal.throwIfAborted();
    const {path,index,value,values}=gesture;
    const {anchor,ids,from,at,view,curve}=resolveKeyGesture(gesture,s.clip,groups);
    const {track,axis}=anchor,before=s.document.revision;
    s.stop();
    if(query&&!gesture.selected.every(([kind,target])=>matches({kind,target})))filter.value=query='';
    if(!same(track,s.current))s.select(track.kind,track.target);
    showView(view,index);
    s.seek(from);s.setSelection(ids);
    if(!visible(from)||!visible(at)){
      range=fitWindow({start:Math.min(from,at),end:Math.max(from,at)});
    }
    if(!graph&&axis!=null)expanded.add(keyId(track,0));
    draw('all');
    if(!graph){
      const i=tracks.findIndex(t=>same(t,track)&&t.axis==axis);
      if(i>=0&&(i*row<list.scrollTop||(i+1)*row>list.scrollTop+list.clientHeight)){
        list.scrollTop=(i+.5)*row-list.clientHeight/2;
        draw();
      }
    }
    const pt=points.find(p=>same(p.t,track)&&p.n===from&&p.axis==axis)||
      points.find(p=>same(p.t,track)&&p.n===from);
    const current={n:from,next:from,origin:dragOrigin(),curve};
    drag=current;
    function verify(){
      signal.throwIfAborted();
      if(drag!==current||changedTarget()||!canvas.isConnected||s.saving||s.dirty||
         s.document.revision!==before)throw Error('时间轴已变化，已取消回放');
    }
    try{
      await play(i=>{
        verify();
        current.next=path[i][1];
        current.value=values?.[i]??(i===path.length-1?value:undefined);
        draw();
        const r=canvas.getBoundingClientRect();
        const y=pt?.scalar&&current.value!=null?pt.py-(current.value-pt.initial)/pt.scalar:pt?.py;
        return [r.left+x(current.next),r.top+(y??top+row/2),current.value==null?current.next:Number(current.value.toFixed(5))];
      });
      verify();
      issue();
      if(!await s.batchEdit({...moveOptions({n:from,next:at,value,curve}),at},ids))throw Error('未能写入关键帧');
    }finally{if(drag===current){drag=null;draw();}}
  });
  bindGesture(canvas,'timeline.scrub',async({path},play,signal,issue)=>{
    if(!range||drag||s.exporting||path.some(([,n])=>!Number.isInteger(n)||n<0||n>100000))
      throw Error('时间轴或帧号不可用');
    const before=s.frame;
    s.stop();
    try{
      await play(i=>{
        const n=path[i][1],r=canvas.getBoundingClientRect();
        scrub(n);
        return [r.left+x(n),r.top+top/2,n];
      });
      signal.throwIfAborted();issue();s.seek(path.at(-1)[1]);
    }catch(error){s.seek(before);throw error;}
  });
  canvas.onpointerdown=e=>{
    if(s.exporting||!range||e.button!==0||!e.isPrimary||drag||waves.active)return;
    const pointer=e.pointerId;
    const {offsetX:px,offsetY:py}=e;
    canvas.setPointerCapture(e.pointerId);canvas.focus();s.stop();hover=null;
    if(!graph&&e.altKey&&py>=top){
      const target=tracks[Math.floor((py-top+list.scrollTop)/row)];
      const strip=target&&!target.locked&&target.axis==null&&s.clip.strips?.findLast(o=>
        same(o.action,target)&&(o.lane||0)===target.lane&&px>=x(o.start)&&px<x(o.start+o.length*o.repeat));
      if(strip){drag={pointer,strip,start:strip.start,px};canvas.style.cursor='grabbing';return;}
    }
    const handle=nearest(handles,px,py);
    if(handle){if(!s.track()?.locked)drag={pointer,...handle,down:[px,py],origin:dragOrigin()};return;}
    const before={clip:s.clip,frame:s.frame,target:s.current,selection:s.selection};
    const pt=py>=top&&nearest(points,px,py);
    if(pt){
      if(pt.t.locked){s.seek(pt.n);return;}
      const id=keyId(pt.t,pt.n,pt.axis);
      if(e.shiftKey){
        const set=new Set(selection());
        markKey(set,pt,'toggle');
        s.setSelection(set);return;
      }
      // Defer collapsing an existing selection until release. A drag
      // moves the selection, a plain click isolates the hit key.
      const collapse=s.selection.has(id)||s.selection.has(keyId(pt.t,pt.n));
      if(!collapse)s.setSelection(new Set([id]));
      drag={...pt,pointer,before,next:pt.n,collapse:collapse?id:null,down:[px,py],startX:px,startY:py};
      if(recordedGesture){
        drag.trace={path:[[0,pt.n]],values:pt.scalar?[pt.initial]:undefined};
        drag.started=performance.now();
      }
      if(!same(pt.t,s.current))s.select(pt.t.kind,pt.t.target);
      s.seek(pt.n);
      if(drag){drag.origin=dragOrigin();drag.curve=activeCurve(pt.n);}
    }else{
      if(py>=top){
        const subtract=e.ctrlKey||e.metaKey;
        drag={pointer,box:[px,py,px,py],origin:dragOrigin(),subtract,extend:e.shiftKey||subtract};
        return;
      }
      s.setSelection(new Set());
      const frame=inverse(px);
      drag={pointer,before};
      scrub(frame);
      if(recordedGesture&&drag){drag.started=performance.now();drag.trace={path:[[0,s.frame]]};}
    }
  };
  canvas.onpointerleave=()=>{pointerX=undefined;setHover(null);};
  canvas.onpointermove=e=>{
    pointerX=e.clientX;pointerY=e.clientY;
    if(!range||drag&&drag.pointer!==e.pointerId)return;
    if(!drag){
      const px=e.offsetX,py=e.offsetY;
      canvas.style.cursor=nearest(points,px,py)?'grab':nearest(handles,px,py)?'ns-resize':'crosshair';
      setHover(inverse(px));
      return;
    }
    if(drag.strip){
      drag.start=clamp(drag.strip.start+Math.round((e.offsetX-drag.px)/span),0,100000);
      draw();return;
    }
    if(drag.down){
      if(Math.hypot(e.offsetX-drag.down[0],e.offsetY-drag.down[1])<3)return;
      drag.down=null;
    }
    if(drag.box){drag.box.splice(2,2,e.offsetX,e.offsetY);draw();return;}
    if(drag.side){
      drag.handle=[clamp((e.offsetX-drag.baseX)/drag.width,.001,.5),(drag.baseY-e.offsetY)*drag.scalar];
      draw();return;
    }
    if(drag.pan!=null){
      const dx=e.clientX-drag.pan;
      if(drag.anchor!=null)range=frameWindow(s.clip,drag.range,2**(dx/180),drag.anchor);
      else{
        range=moveWindow(s.clip,drag.range,-dx/drag.span);
        if(!graph)list.scrollTop=drag.scroll+drag.y-e.clientY;
      }
      draw();return;
    }
    if(drag.ease){drag.ease[drag.j]=clamp((e.offsetY-drag.low)/(drag.high-drag.low),0,1);draw();}
    else if(drag.n!=null){
      previewMove(e.offsetX-drag.startX,drag.startY-e.offsetY,e.altKey);
    }
    else{
      const n=inverse(e.offsetX);
      scrub(n);
      if(drag?.trace)traceTimeline(drag,s.frame);
    }
  };
  canvas.onpointerup=e=>{
    if(!drag||drag.pointer!==e.pointerId)return;
    const old=changedTarget()?null:drag;cancelDrag();
    if(old?.trace&&old.n==null)recordedGesture?.({op:'drag',target:'timeline.scrub',value:{kind:'value',path:old.trace.path}});
    if(old?.strip&&old.start!==old.strip.start&&s.clip.strips?.includes(old.strip)){
      s.write({...s.clip,strips:s.clip.strips.map(o=>o===old.strip?{...o,start:old.start}:o)});
    }
    if(old?.box){
      const [a,b,c,d]=old.box;
      if(Math.hypot(c-a,d-b)<3){
        if(!old.extend){
          const t=!graph&&tracks[Math.floor((b-top+list.scrollTop)/row)];
          s.setSelection(new Set());
          if(t&&!same(t,s.current))s.select(t.kind,t.target);
          s.seek(inverse(a));
        }
      }else{
        const set=new Set(old.extend?selection():[]);
        for(const p of points)if(!p.t.locked&&(p.px-a)*(p.px-c)<=0&&(p.py-b)*(p.py-d)<=0)
          markKey(set,p,old.subtract?'subtract':'add');
        s.setSelection(set);
      }
    }
    if(old?.down&&old.collapse)s.setSelection(new Set([old.collapse]));
    if(old?.ease&&!old.down&&old.ease.some((v,i)=>v!==(s.key()?.ease?.[i]??i)))s.changeKey({ease:old.ease});
    if(old?.side&&old.handle){
      const t=s.track();
      const {keys}=withCurveHandle(t,s.frame,component,old.side,old.handle);
      s.patchTrack(t,{keys});
    }
    if(old?.n!=null&&(old.n!==old.next||old.value!=null)&&s.key()){
      if(old.trace)recordedGesture?.(keyGesture(old,selection(),viewMode(),component));
      commands.batchEdit({...moveOptions(old),at:old.next});
    }
    draw();
  };
  canvas.onpointercancel=canvas.onlostpointercapture=e=>{if(drag?.pointer===e.pointerId)abortDrag();};
  const observer=new ResizeObserver(()=>draw('all'));observer.observe(canvas);
  return {commands,component(i){component=i;},mode(v){graph=v!=='sheet';valueMode=v==='graph';draw();},sync:draw,dispose(){
    unregisterKeys();unregisterCancel();window.removeEventListener('blur',abortDrag);
    cancelDrag();marks.dispose();waves.dispose();observer.disconnect();
  }};
}
