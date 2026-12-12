import {chromeButton,createContextActions,setShortcutHints} from './area-chrome.mjs';
import {uvTopology,pickUV,uvBounds,uvTransform} from './uv-topology.mjs';
import {drawUVOverlay,exportUVLayout} from './uv-overlay.mjs';
import {showUVAtlas} from './uv-atlas-dialog.mjs';

const modes=['顶点','边','面','岛'];
const make=(tag,cls='',text='')=>{
  const el=document.createElement(tag);el.className=cls;el.textContent=text;return el;
};
function button(label,icon,run,key){
  const el=make('button','',label);el.type='button';el.title=key?label+' · '+key:label;
  if(icon)chromeButton(el,icon,label);
  el.onclick=run;return el;
}
const pressed=(el,on)=>el.setAttribute('aria-pressed',String(on));
const command=(label,run,shortcut='',enabled=true,icon)=>({label,run,shortcut,enabled,icon});
const allIds=groups=>groups.map((_,i)=>i);

export function createUVEditor({ctx,bridge,stage,canvas,toolbar,footer,hints,signal,material,view,setView,handHeld,layout}){
  const {project,state}=ctx;
  const options={overlay:true,grid:true,wire:true,image:true,tools:true,panel:false,snap:false,link:false,cursorPivot:false,
    opacity:72,wireOpacity:55,...state.uvOptions};
  let mode=modes[state.uvMode]?state.uvMode:3,tool='box',mesh=null,sourceKey='',generation=0;
  let selected=new Set(),vertices=new Set(),pointer=null,drag=null,transform=null,pending=false;
  let message='',frame=0,sceneSelection='',sendingSelection=false,restore=null;
  const cursor=[0,1],menus=[],overlay=make('canvas','uv-lines');
  overlay.setAttribute('aria-hidden','true');stage.classList.add('uv-stage');
  const rail=make('div','uv-tool-rail'),tools=make('div','uv-tool-buttons');
  const navigation=make('div','uv-nav'),panel=make('aside','uv-details');
  const notice=make('div','uv-notice'),summary=make('span','uv-count');
  const coordinates=make('span','uv-coordinates');
  footer.prepend(summary);footer.append(coordinates);
  setShortcutHints(hints,[['中键','平移'],['滚轮','缩放'],['G/R/S','变换'],['N','侧栏']]);
  rail.append(tools);stage.append(overlay,rail,navigation,panel,notice);
  const start=make('div','uv-header-group'),switches=make('div','uv-modes'),end=make('div','uv-header-group');
  toolbar.classList.add('uv-toolbar');toolbar.prepend(start);toolbar.append(end);
  const focus=()=>stage.focus({preventScroll:true});
  function toggle(key){
    options[key]=!options[key];
    if(key==='link'&&options.link){sceneSelection='';readScene();}
    refresh();if(key==='panel')layout();else ctx.onChange();focus();
  }
  const toggles=[];
  function toggleButton(parent,label,icon,key,hint){
    const b=button(label,icon,()=>toggle(key),hint);parent.append(b);toggles.push([b,key]);return b;
  }
  toggleButton(start,'同步物体选择','chain','link');
  start.append(switches);
  const modeButtons=['vertexSelect','edgeSelect','faceSelect','uv'].map((icon,i)=>{
    const b=button('UV '+modes[i]+'选择',icon,()=>{changeMode(i);focus();},i+1);
    switches.append(b);return b;
  });
  function menu(label,items){
    const list=createContextActions(label,ctx.error);menus.push(list);
    const b=button(label,null,()=>{
      const r=b.getBoundingClientRect();list.open({clientX:r.left,clientY:r.bottom},null,items());
    });list.bindTrigger(b);start.append(b);
  }
  const fit=()=>setView(1,[0,0]);
  const actual=()=>setView(4096/view().extent,[0,0]);
  function frameSelection(){
    if(!vertices.size)return;
    const {center:[x,y],width,height}=uvBounds(mesh.points,vertices);
    const {extent}=view(),zoom=Math.min(40,.84/Math.max(.001,width,height));
    setView(zoom,[(.5-x)*extent*zoom,(.5-y)*extent*zoom]);
  }
  function zoomBy(factor){
    const {zoom,pan}=view(),next=Math.min(40,Math.max(.03,zoom*factor));
    setView(next,pan.map(v=>v*next/zoom));
  }
  const check=(label,key,shortcut)=>command(label,()=>toggle(key),shortcut,true,options[key]?'eye':'hidden');
  menu('视图',()=>[command('适应全部',fit,'Home',true,'fit'),command('聚焦所选',frameSelection,'F',!!vertices.size,'focus'),
    command('实际大小',actual,'100%'),null,check('工具栏','tools','T'),check('侧栏','panel','N'),
    check('显示网格','grid'),check('显示贴图','image'),check('显示内部边','wire'),check('显示 UV','overlay','Shift Z')]);
  function selectionItems(){
    return [command('全选',()=>selectAll(true),'A',!!mesh),command('取消选择',()=>selectAll(false),'Alt A',!!selected.size),
      command('反选',invert,'Ctrl I',!!mesh),null,command('选择相连 UV',linked,'Ctrl L',!!selected.size),
      command('选择来自三维视图的物体',()=>readScene(true),'',!!project.scene?.selectedIds.length)];
  }
  const atlasSettings={margin:8,angle:60,rotate:true,...state.uvAtlas};
  function atlas(method){
    if(!mesh||drag||transform||pending)return;
    const origin=project.origin();
    showUVAtlas({method,material:material(),settings:atlasSettings,focus,signal,
      request:(operation,preview)=>bridge.editMesh(origin,{operation,preview}),
      applied:()=>{options.overlay=true;fit();refresh();}
    });
  }
  function editItems(){
    const enabled=!!vertices.size&&!pending;
    const available=!!mesh&&!pending&&!transform&&!drag;
    return [command('自动展开…',()=>atlas('unwrap'),'U',available,'uv'),
      command('自动打包…',()=>atlas('pack'),'Ctrl P',available,'grid'),null,
      command('移动',()=>beginTransform('move'),'G',enabled,'move'),command('旋转',()=>beginTransform('rotate'),'R',enabled,'rotate'),
      command('缩放',()=>beginTransform('scale'),'S',enabled,'scale'),null,
      command('顺时针旋转 90°',()=>apply([0,0],Math.PI/2),'',enabled,'rotate'),
      command('沿 U 镜像',()=>apply([0,0],0,-1,1),'',enabled,'mirrorView'),
      command('沿 V 镜像',()=>apply([0,0],0,1,-1),'',enabled,'mirrorView'),
      null,check('使用二维游标作为变换中心','cursorPivot'),check('吸附到像素','snap'),
      command('游标到所选',()=>{cursor.splice(0,2,...uvBounds(mesh.points,vertices).center);schedule();},'',enabled),
      command('游标到原点',()=>{cursor.splice(0,2,0,1);schedule();}),null,
      command('导出 UV 布局 PNG',()=>exportUVLayout(mesh,material()),'',!!mesh,'download')];
  }
  menu('选择',selectionItems);menu('UV',editItems);
  const context=createContextActions('UV 操作',ctx.error);menus.push(context);
  toggleButton(end,'使用二维游标作为变换中心','pivot','cursorPivot');
  toggleButton(end,'吸附到像素','grid','snap');
  toggleButton(end,'显示贴图','image','image');
  toggleButton(end,'显示 UV 叠加层','uv','overlay','Shift Z');
  toggleButton(end,'UV 侧栏','settings','panel','N');
  const toolButtons=new Map();
  for(const [id,label,icon,key] of [['box','选择框','boxTool','B'],['cursor','二维游标','pivot','Shift 右键'],['move','移动','move','G'],
    ['rotate','旋转','rotate','R'],['scale','缩放','scale','S'],['pan','平移视图','hand','空格']]){
    const b=button(label,icon,()=>chooseTool(id),key);
    tools.append(b);toolButtons.set(id,b);
  }
  navigation.append(button('放大','plus',()=>zoomBy(1.25)),button('缩小','minimize',()=>zoomBy(.8)),
    button('适应全部','fit',fit,'Home'),button('聚焦所选','focus',frameSelection,'F'));
  const title=make('div','uv-panel-title','变换');
  title.append(button('关闭侧栏','close',()=>toggle('panel'),'N'));panel.append(title);
  const panelText=make('div','uv-panel-text');panel.append(panelText);
  const inputs=['U','V'].map((axis,i)=>{
    const label=make('label','','中心 '+axis),input=make('input');
    input.type='number';input.min='0';input.max='1';input.step='any';input.setAttribute('aria-label','中心 '+axis);
    input.onchange=()=>{
      if(!vertices.size||!Number.isFinite(input.valueAsNumber)){refresh();return;}
      const [x,y]=uvBounds(mesh.points,vertices).center;
      apply(i?[0,1-input.valueAsNumber-y]:[input.valueAsNumber-x,0]);
    };
    label.append(input);panel.append(label);return input;
  });
  const reflect=make('div','uv-mirror');
  reflect.append(button('镜像 U',null,()=>apply([0,0],0,-1,1)),button('镜像 V',null,()=>apply([0,0],0,1,-1)));
  panel.append(reflect,make('div','uv-panel-title','显示'));
  for(const [key,name] of [['grid','网格'],['image','贴图'],['overlay','UV 叠加层'],['wire','内部边'],['snap','像素吸附']]){
    const label=make('label','',name),input=make('input');input.type='checkbox';input.onchange=()=>toggle(key);
    label.append(input);panel.append(label);toggles.push([input,key]);
  }
  for(const [key,name] of [['opacity','贴图强度'],['wireOpacity','内部线条']]){
    const label=make('label','',name),input=make('input');
    Object.assign(input,{type:'number',min:'0',max:'100',step:'1',value:String(options[key])});
    input.setAttribute('aria-label',name);input.dataset.scrubSuffix='%';
    input.oninput=()=>{if(input.value!==''){options[key]=Math.max(0,Math.min(100,input.valueAsNumber));refresh();}};
    input.onchange=()=>{input.value=String(options[key]);ctx.onChange();};
    label.append(input);panel.append(label);
  }
  function schedule(){
    if(frame||signal.aborted)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      drawUVOverlay(overlay,view(),mesh,mode,selected,vertices,options,drag?.box,cursor,tool);
    });
  }
  function refresh(){
    for(const [b,key] of toggles)if(b.type==='checkbox')b.checked=options[key];else pressed(b,options[key]);
    modeButtons.forEach((b,i)=>pressed(b,i===mode));
    for(const [id,b] of toolButtons)pressed(b,id===tool);
    stage.dataset.uvTool=tool;
    canvas.style.opacity=options.image?options.opacity/100:0;
    panel.hidden=!options.panel;rail.hidden=!options.tools;
    navigation.hidden=options.panel;navigation.lastChild.disabled=!vertices.size;
    notice.textContent=pending?'正在更新 UV…':message;notice.hidden=!notice.textContent;
    const single=mesh&&selected.size===1?mesh.nodes[vertices.values().next().value]:null;
    const source=single==null?'':mesh.layout.find(item=>item.node===single)?.name;
    const name=project.document?.paint.objectNames?.[source]||source;
    summary.textContent=mesh?modes[mode]+' '+selected.size+' / '+mesh.groups[mode].length+(name?'  ·  '+name:''):'UV';
    summary.title=summary.textContent;
    if(options.panel){
      const center=vertices.size?uvBounds(mesh.points,vertices).center:null;
      panelText.textContent=center?'已选 '+vertices.size+' 个顶点':'未选择 UV';
      inputs.forEach((input,i)=>{
        input.disabled=!center||pending;
        if(document.activeElement!==input){
          input.value=center?String(Number((i?1-center[1]:center[0]).toFixed(6))):'';
          input.dispatchEvent(new Event('range-ui'));
        }
      });
      for(const b of reflect.children)b.disabled=!center||pending;
    }
    schedule();
  }
  function setSelection(ids,send=true){
    selected=new Set(ids);vertices=new Set();
    for(const i of selected)for(const v of mesh.groups[mode][i])vertices.add(v);
    if(mesh&&!pending)message='';
    refresh();
    const scene=project.scene;
    if(send&&options.link&&scene&&scene.mode==='object'&&!scene.dragging){
      const nodes=[...new Set([...vertices].map(i=>mesh.nodes[i]))];
      // Switching the active 3D object emits intermediate scene updates. Do
      // not expand a single UV island to every island on its owner.
      sendingSelection=true;
      try{scene.selectMany(nodes,nodes.at(-1)??null);}
      finally{sendingSelection=false;sceneSelection=JSON.stringify(project.scene?.selectedIds??[]);}
    }
  }
  function readScene(force=false){
    if(!mesh||!project.scene||sendingSelection||pending||!force&&!options.link)return;
    const ids=project.scene.selectedIds,signature=JSON.stringify(ids);
    if(!force&&signature===sceneSelection)return;
    sceneSelection=signature;
    const nodes=new Set(ids);
    setSelection(allIds(mesh.groups[mode]).filter(i=>nodes.has(mesh.nodes[mesh.groups[mode][i][0]])),false);
  }
  function changeMode(next){
    if(transform||drag)return;
    mode=next;ctx.onChange();
    if(!mesh){refresh();return;}
    const groups=mesh.groups[mode];
    setSelection(allIds(groups).filter(i=>groups[i].every(id=>vertices.has(id))),false);
  }
  function chooseTool(id){tool=id;refresh();focus();}
  function selectAll(on){if(mesh)setSelection(on?allIds(mesh.groups[mode]):[]);}
  function invert(){if(mesh)setSelection(allIds(mesh.groups[mode]).filter(id=>!selected.has(id)));}
  function linked(){
    if(!mesh)return;
    const touched=new Set();
    for(const group of mesh.groups[3])if(group.some(i=>vertices.has(i)))for(const id of group)touched.add(id);
    setSelection(allIds(mesh.groups[mode]).filter(i=>mesh.groups[mode][i].every(id=>touched.has(id))));
  }
  function sync(){
    const doc=project.document,name=material();
    const key=JSON.stringify([doc?.id,doc?.source.reviewSource,name]);
    if(key===sourceKey){if(!drag&&!transform)readScene();return;}
    if(transform)cancel();
    sourceKey=key;const ticket=++generation;
    const prior=pending?restore:null;
    mesh=null;sceneSelection='';drag=null;selected.clear();vertices.clear();
    const supported=doc?.source.format==='glb'&&!doc.source.preservedSurface;
    message=supported?'正在读取 UV…':'';refresh();
    if(!supported){summary.textContent='UV 预览';return;}
    bridge.editMesh(project.origin(),{preview:true,uvMaterial:name}).then(({layout})=>{
      if(ticket!==generation||signal.aborted)return;
      mesh=uvTopology(layout);message='';
      if(prior&&prior.name===name&&prior.mode===mode){
        sceneSelection=JSON.stringify(project.scene?.selectedIds??[]);
        setSelection(prior.ids.filter(i=>i<mesh.groups[mode].length),false);
      }
      else readScene();
      refresh();
    }).catch(e=>{
      if(ticket!==generation||signal.aborted)return;
      if(project.document?.revision!==doc.revision){sourceKey='';sync();return;}
      message=e.message;refresh();
    });
  }
  function cancel(){
    transform?.edit.restore();transform=null;drag=null;
    if(mesh)message='';
    refresh();
  }
  function beginTransform(kind,point=pointer){
    if(!vertices.size||pending||transform||bridge.busy())return;
    if(!options.overlay)toggle('overlay');
    focus();
    const edit=uvTransform(mesh,vertices),pivot=options.cursorPivot?cursor:edit.center;
    const start=point??[pivot[0]+.15,pivot[1]];
    transform={kind,edit,pivot,start,valid:true,origin:project.origin(),axis:''};
    message='移动鼠标调整 · X / Y 限制轴向 · 单击确认 · Esc 取消';refresh();
  }
  function preview(point,event){
    const {kind,start,pivot,edit,axis}=transform;
    let dx=point[0]-start[0],dy=point[1]-start[1],a=0,sx=1,sy=1;
    if(kind==='move'){
      if(event.shiftKey){dx*=.1;dy*=.1;}
      if(options.snap||event.ctrlKey){
        dx=Math.round(dx*4096)/4096;dy=Math.round(dy*4096)/4096;
      }
      if(axis==='x')dy=0;if(axis==='y')dx=0;
      message='ΔU '+dx.toFixed(4)+'    ΔV '+(-dy).toFixed(4);
    }else{
      const x=start[0]-pivot[0],y=start[1]-pivot[1];
      if(kind==='rotate'){
        a=Math.atan2(y+dy,x+dx)-Math.atan2(y,x);
        if(event.ctrlKey)a=Math.round(a*12/Math.PI)*Math.PI/12;
        message='旋转 '+(-a*180/Math.PI).toFixed(1)+'°';
      }else{
        let scale=Math.hypot(x,y)<.0001?1+dx:Math.hypot(x+dx,y+dy)/Math.hypot(x,y);
        if(event.ctrlKey)scale=Math.round(scale*10)/10;
        scale=Math.max(.001,scale);
        if(axis!=='y')sx=scale;if(axis!=='x')sy=scale;
        message='缩放 '+scale.toFixed(3);
      }
      dx=dy=0;
    }
    transform.valid=edit.preview([dx,dy],a,sx,sy,pivot);
    if(!transform.valid)message='已超出 0–1 贴图范围 · 移回画布或 Esc 取消';
    refresh();
  }
  async function commit(){
    if(!transform)return;
    const {edit,origin,valid}=transform;
    if(!valid){cancel();message='已取消 · UV 超出 0–1 贴图范围';refresh();return;}
    transform=null;drag=null;message='';
    const changes=edit.changes();
    if(!changes.length){edit.restore();refresh();return;}
    const original=mesh;
    restore={ids:[...selected],mode,name:material()};pending=true;refresh();
    try{
      await bridge.editMesh(origin,{operation:{type:'uvEdit',material:material(),changes}});
    }catch(error){
      if(original===mesh){edit.restore();message=error.message;}
    }finally{pending=false;restore=null;if(!signal.aborted)refresh();}
  }
  function apply(offset,angle=0,sx=1,sy=sx){
    beginTransform('move');
    if(!transform)return;
    transform.valid=transform.edit.preview(offset,angle,sx,sy,transform.pivot);
    void commit();
  }
  const onCanvas=e=>e.target===stage||e.target===canvas;
  function local(e){
    const r=stage.getBoundingClientRect();return [e.clientX-r.left,e.clientY-r.top];
  }
  function uv([x,y]){
    const {left,top,size}=view();return [(x-left)/size,(y-top)/size];
  }
  function pick(point,kind=mode){return pickUV(mesh,kind,point,9/view().size);}
  function modify(ids,extend,subtract){
    const next=extend||subtract?new Set(selected):new Set();
    for(const id of ids)if(subtract||extend&&ids.length===1&&next.has(id))next.delete(id);else next.add(id);
    setSelection(next);
  }
  stage.addEventListener('pointerdown',e=>{
    if(!onCanvas(e)||handHeld()||e.button===1)return;
    focus();const xy=local(e);pointer=uv(xy);
    if(transform){
      if(e.button===0)void commit();
      e.preventDefault();return;
    }
    if((e.button===2&&e.shiftKey)||(e.button===0&&tool==='cursor')){
      cursor.splice(0,2,...pointer);schedule();return;
    }
    if(e.button!==0||pending||!mesh||!options.overlay)return;
    e.preventDefault();
    const hit=pick(pointer);
    if(['move','rotate','scale'].includes(tool)&&!e.shiftKey){
      const center=vertices.size&&(options.cursorPivot?cursor:uvBounds(mesh.points,vertices).center);
      const [du,dv]=center?pointer.map((n,i)=>(n-center[i])*view().size):[Infinity,Infinity];
      const axis=tool==='rotate'?'':Math.abs(dv)<9&&du>10&&du<=68?'x':Math.abs(du)<9&&dv< -10&&dv>=-68?'y':'';
      const onHandle=axis||Math.hypot(du,dv)<10||tool==='rotate'&&Math.abs(Math.hypot(du,dv)-52)<10;
      if(!onHandle&&hit<0){setSelection([]);return;}
      if(!onHandle&&!selected.has(hit))setSelection([hit]);
      if(!vertices.size)return;
      beginTransform(tool,pointer);
      if(!transform)return;
      transform.axis=axis;
    }
    drag={start:xy,id:e.pointerId,hit,extend:e.shiftKey,subtract:e.ctrlKey||e.metaKey};
    stage.setPointerCapture(e.pointerId);
  },{signal});
  stage.addEventListener('pointermove',e=>{
    if(!onCanvas(e))return;
    const xy=local(e);pointer=uv(xy);
    coordinates.textContent='U '+pointer[0].toFixed(3)+'   V '+(1-pointer[1]).toFixed(3);
    if(transform){preview(pointer,e);return;}
    if(!drag||drag.id!==e.pointerId)return;
    const [x,y]=drag.start,dx=xy[0]-x,dy=xy[1]-y;
    if(Math.hypot(dx,dy)>3||drag.box){drag.box=[x,y,dx,dy];schedule();}
  },{signal});
  stage.addEventListener('pointerleave',()=>{coordinates.textContent='';},{signal});
  stage.addEventListener('pointerup',e=>{
    if(!drag||drag.id!==e.pointerId)return;
    if(transform){void commit();return;}
    const {extend,subtract,hit,box}=drag;drag=null;
    if(!box){modify(hit<0?[]:[hit],extend,subtract);return;}
    const [x,y,w,h]=box,[a,b]=uv([x,y]),[c,d]=uv([x+w,y+h]);
    const inside=id=>{
      const [u,v]=mesh.points[id];return (u-a)*(u-c)<=0&&(v-b)*(v-d)<=0;
    };
    modify(allIds(mesh.groups[mode]).filter(i=>mesh.groups[mode][i].some(inside)),extend,subtract);
  },{signal});
  stage.addEventListener('lostpointercapture',e=>{if(drag?.id===e.pointerId)cancel();},{signal});
  stage.addEventListener('contextmenu',e=>{
    if(!onCanvas(e))return;
    e.preventDefault();
    if(e.shiftKey||pending||!mesh||!options.overlay)return;
    if(transform){cancel();return;}
    const id=pick(uv(local(e)));
    if(id>=0&&!selected.has(id))setSelection([id]);
    context.open(e,'UV · '+selected.size+' 已选',[...editItems(),null,...selectionItems()]);
  },{signal});
  function keydown(event){
    const key=event.key.toLowerCase(),mod=event.ctrlKey||event.metaKey;
    if(transform){
      if(key==='escape')cancel();
      else if(key==='enter')void commit();
      else if(key==='x'||key==='y')transform.axis=transform.axis===key?'':key;
      return true;
    }
    if((mod&&key==='p')||(!mod&&key==='u')){
      if(!event.repeat)atlas(mod?'pack':'unwrap');
      return true;
    }
    if(mod&&key!=='i'&&key!=='l')return false;
    if(key==='home')fit();
    else if(key==='f'||event.code==='NumpadDecimal')frameSelection();
    else if(key==='t')toggle('tools');
    else if(key==='n')toggle('panel');
    else if(key==='z'&&event.shiftKey)toggle('overlay');
    else if(key==='b')chooseTool('box');
    else if(key==='h')chooseTool('pan');
    else if(key==='escape')cancel();
    else if(/^[1-4]$/.test(key))changeMode(Number(key)-1);
    else if(key==='a')selectAll(!event.altKey);
    else if(key==='i'&&mod)invert();
    else if(key==='l'&&mod)linked();
    else if(key==='l'&&mesh&&pointer){
      const id=pick(pointer,3);
      if(id>=0){
        if(mode!==3)changeMode(3);
        const next=new Set(selected);
        if(event.shiftKey)next.delete(id);else next.add(id);
        setSelection(next);
      }
    }else if(['g','r','s'].includes(key))beginTransform({g:'move',r:'rotate',s:'scale'}[key]);
    else return false;
    return true;
  }
  window.addEventListener('blur',()=>{if(drag||transform)cancel();},{signal});
  signal.addEventListener('abort',()=>{cancelAnimationFrame(frame);menus.forEach(menu=>menu.dispose());});
  refresh();
  return {sync,schedule,keydown,panelWidth:()=>panel.hidden?0:panel.offsetWidth,pan:()=>tool==='pan',busy:()=>!!drag||!!transform||pending,
    state:()=>({uvOptions:{...options},uvMode:mode,uvAtlas:{...atlasSettings}})};
}
