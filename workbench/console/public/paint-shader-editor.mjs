import {worldGraph,worldTypes,mountWorldNode} from './shader-world.mjs';
import {previewOutput,layoutGraph,editAppearance} from './shader-workflow.mjs';
import {materialRampEditor} from './material-ramp-editor.mjs';
import {textureColorSpaces} from './image-color-spaces.mjs';
import {channelSpecs} from './paint-channels.mjs';
import {libraryNodeTypes,compileLibraryMaterial,defaultLibraryMaterial,defaultBrushGraph,evaluateBrushGraph,isBrushImage} from './paint-library.mjs';
import {cutMaterialWires,muteMaterialWires,materialLinkKey,firstMaterialInsertion,insertMaterialNode,rerouteMaterialLinks,copyMaterialNodes,pasteMaterialNodes,duplicateMaterialNodes,removeMaterialNodes,vacantMaterialPosition,parseMaterialClipboard,materialClipboardPrefix,startMaterialLinkDrag,materialLinkTargets,dropMaterialLink} from './material-graph-edit.mjs';
import {canvasDragPan,canvasWheelFactor,dragNodePositions,fitNodeView,marqueeNodeView,nearestNodePort,nodeViewPoint,nodeWireCubic,nodeWireGeometry,zoomCanvasPose} from './uv-selection-geometry.mjs';
import {scrubNumber} from './studio-fields.mjs';
import {wavePatterns,waveProfiles,nodeTypes as materialNodeTypes,portNames as materialPortNames,makeGraphNode,defaultPaintStackGraph,importedMaterialGraph,sourceNodeView,restoreSourceStack,compileNodeGraph,resolveGraphSockets,brushParamRanges,brushImageFields} from './material-graph.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {createContextActions,setShortcutHints} from './area-chrome.mjs';
import {workspaceIcons,optionIcons} from './workspace-icons.mjs';
import {compositionKey} from './text-input.mjs';
import {readNodeClipboard,writeNodeClipboard} from './node-clipboard.mjs';

const labels={...materialPortNames,anisotropy:'各向异性',anisotropyRotation:'旋转（圈）',filmThickness:'厚度 (nm)',filmIor:'薄膜折射率',ior:'折射率',...Object.fromEntries(Object.entries(channelSpecs).map(([k,s])=>[k,s.name])),color:'颜色',value:'数值',a:'A',b:'B',factor:'系数',low:'起点颜色',high:'终点颜色',metallic:'金属度',roughness:'粗糙度',x:'偏移 X',y:'偏移 Y',scale:'缩放',rotation:'旋转',detail:'细节',phase:'相位（弧度）',pattern:'图案',profile:'波形',operation:'运算',asset:'图像',colorSpace:'颜色空间',worldRadius:'三维半径',uvRadius:'二维半径（px）',hardness:'硬度',opacity:'不透明度',flow:'流量',spacing:'间距',smoothing:'平滑',tipAngle:'笔尖角度',roundness:'圆度',scatter:'散布',grain:'纹理深度',tipAsset:'图片笔尖',textureAsset:'笔刷纹理',pressure:'压感不透明度',pressureSize:'压感大小',mirror:'镜像 X',red:'红色',green:'绿色',blue:'蓝色'};
const operations={add:'加',subtract:'减',multiply:'乘',divide:'除',minimum:'最小值',maximum:'最大值',power:'乘方',abs:'绝对值',sqrt:'平方根',sin:'正弦',cos:'余弦',floor:'向下取整',ceil:'向上取整',fract:'小数部分',less:'小于',greater:'大于',modulo:'取余'};
const menus={
  operation:operations,pattern:wavePatterns,profile:waveProfiles,
  vectorOp:{add:'相加',subtract:'相减',multiply:'相乘',divide:'相除',normalize:'归一化',cross:'叉乘',dot:'点乘',length:'长度'},
  mode:{multiply:'正片叠底',screen:'滤色',overlay:'叠加',add:'相加',subtract:'相减',difference:'差值',darken:'变暗',lighten:'变亮',softLight:'柔光'},
  direction:{linear:'线性',radial:'径向',sphere:'球形',diagonal:'对角线'},projection:{xy:'XY',xz:'XZ',yz:'YZ'}
};
// Blender 5.1 node_add_menu_shader.py, restricted to nodes this graph can create.
const wireStroke=kind=>['cut','mute','reroute-cut'].includes(kind);
const nodeMenuGroups=[
  ['输入',['color','uv','coordinates','geometryNormal','fresnel','value','paint','brush']],['输出',['output']],['着色器',['principled','pbr','glass','emission','transparent','mixSurface','addSurface']],
  ['颜色',['ramp','mix','blend','curves','invert','combineColor','separateColor']],['纹理',['image','noise','noise3d','ridgedNoise','turbulence','warpedNoise','wave','checker','brick','voronoi','whiteNoise','gradient']],
  ['实用工具',[['数学',['math','mapRange','clamp']],['矢量',['mapping','mapping3','vectorMath','combineXYZ','separateXYZ','inspectUV']],['法线',['normalMap','normalBlend','bump']]]],['布局',['reroute']]
];
const nodeIcons={reroute:'chain',paint:'fillLayer',color:'colorRange',value:'adjustment',uv:'grid',mapping:'transform',
  wave:'smooth',noise:'rendered',noise3d:'rendered',ridgedNoise:'rendered',turbulence:'rendered',warpedNoise:'rendered',image:'image',separateColor:'colorRange',combineColor:'colorRange',
  mix:'adjustment',math:'plus',ramp:'gradient',pbr:'material',glass:'material',brush:'brush',output:'exportFile'};
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text)e.textContent=text;return e;};
// The world exposes the renderer's existing environment, whose connection is fixed.
export function createShaderEditor({host,read,save,shareGroup,draft:onDraft,busy,importImage,viewAsset,mountSource,mountEnvironment,saveWorld,readTarget=()=>null,historyDirection,onIdle=()=>{},viewKey='',initialView=null,onViewChange=()=>{}}){
  const lifecycle=new AbortController(),signal=lifecycle.signal;let disposed=false;host.classList.add('shader-editor');
  let target=null,nodeTypes=materialNodeTypes,socketSpecs=new Map();
  const nodeWidth=node=>node.type==='reroute'?20:224;
  const portNames={...materialPortNames,x:'X',y:'Y',brush:'笔刷',worldRadius:'三维半径',uvRadius:'二维半径',hardness:'硬度',opacity:'不透明度',flow:'流量',spacing:'间距',smoothing:'平滑',tipAngle:'笔尖角度',roundness:'圆度',scatter:'散布',grain:'纹理深度'};
  let sourceView=null,setup=false;
  const storedGraph=next=>restoreSourceStack(next,sourceView);
  // Uninitialized GLB slots have no image assets to preview until the first
  // transaction extracts their maps. Never send a draft to the primary slot.
  const draft=(graph,at=origin)=>{if(!graph||!target?.source)onDraft(storedGraph(graph),at);};
  const compileMaterialGraph=(graph,assets)=>target?.library==='materials'?compileLibraryMaterial(graph,assets):target?.library==='brushes'?(evaluateBrushGraph(graph),compileNodeGraph(graph,assets)):compileNodeGraph(graph,assets);
  const defaultResourceGraph=()=>target.library==='brushes'?defaultBrushGraph():defaultLibraryMaterial();
  const makeNode=(type,x,y)=>makeGraphNode(graph,type,x,y);
  const currentOrigin=()=>{
    const doc=read(),t=readTarget();
    if(t?.world)return null;
    // The focused stack uses the regular shader operation. Its name still
    // matters when checking a pending edit after a same-revision slot change.
    return doc?{id:doc.id,revision:doc.revision,...(t?.library?{target:{library:t.library,id:t.id}}:t?.slot?{textureSet:t.name}:doc.textureSetName?{activeMaterial:doc.textureSetName}:{})}:null;
  };
  const originCurrent=value=>JSON.stringify(currentOrigin())===JSON.stringify(value);
  const openFilms=new Set();
  let origin=null,graph=null,implicitStack=null,key='',selected=null,selection=new Set(),gesture=null,writing=false,cursor=null,sourceFields;
  const contextMenu=createContextActions('节点上下文菜单',showError);
  const addMenu=createContextActions('添加节点',showError,'shader-node-menu');
  const toolbar=el('div','shader-toolbar'),toggle=el('button','shader-collapse','▾'),title=el('strong','shader-editor-title','着色器编辑器');
  toggle.type='button';toggle.title='折叠着色器编辑器';
  const material=el('span','shader-material'),add=el('button','shader-add','添加'),frame=el('button','','全部显示'),actions=el('select');
  function iconButton(button,icon,label){button.type='button';button.classList.add('shader-icon-button');button.innerHTML=workspaceIcons[icon];button.setAttribute('aria-label',label);button.title=label;return button;}
  iconButton(frame,'fit','全部显示');
  const focus=iconButton(el('button'),'focus','聚焦所选节点'),maximize=iconButton(el('button'),'orthographic','最大化着色器编辑器');
  maximize.setAttribute('aria-pressed','false');
  add.type='button';add.setAttribute('aria-label','添加材质节点');addMenu.bindTrigger(add);
  actions.setAttribute('aria-label','节点操作');actions.append(new Option('节点',''),new Option('复制所选节点 · Shift D','duplicate'),new Option('删除所选节点 · Delete','remove'),new Option('删除并重连 · Ctrl Delete','reconnect'),new Option('还原涂装连接','reset'));actions.options[0].disabled=true;
  actions.options[1].dataset.shortcut='Shift D';actions.options[2].dataset.shortcut='Delete';
  actions.options[3].dataset.shortcut='Ctrl Delete';
  frame.title='显示所有节点 · Home';
  toolbar.append(toggle,title,add,actions,material,frame,focus,maximize);
  const stage=el('div','shader-stage'),world=el('div','shader-world'),wireCanvas=document.createElementNS('http://www.w3.org/2000/svg','svg');wireCanvas.classList.add('shader-wires');
  const wires=document.createElementNS(wireCanvas.namespaceURI,'g');wireCanvas.append(wires);
  const scalarGradient=document.createElementNS(wireCanvas.namespaceURI,'linearGradient');
  scalarGradient.id='shader-scalar-'+crypto.randomUUID();
  for(const [offset,color] of [['0%','#c7c729'],['83%','#a1a1a1']]){
    const stop=document.createElementNS(wireCanvas.namespaceURI,'stop');
    stop.setAttribute('offset',offset);stop.setAttribute('stop-color',color);scalarGradient.append(stop);
  }
  wireCanvas.prepend(scalarGradient);
  wireCanvas.style.setProperty('--scalar-link','url(#'+scalarGradient.id+') #b6b686');
  // Keep the moving wire above group headers while existing wires stay
  // below the nodes. The overlay never participates in socket hit tests.
  const overlay=wireCanvas.cloneNode(false),pendingWires=wires.cloneNode(false);
  overlay.append(pendingWires);overlay.setAttribute('aria-hidden','true');
  stage.append(wireCanvas,world,overlay);stage.tabIndex=0;stage.setAttribute('aria-label','材质节点画布');
  const hint=el('div','editor-status-bar shader-status'),summary=el('span','editor-status-value shader-summary'),help=el('span','editor-shortcut-hints shader-hint'),zoom=el('div','shader-zoom');
  help.setAttribute('aria-hidden','true');
  setShortcutHints(help,[['Shift+A','添加'],['Shift+D','复制'],['Home','全部']]);
  help.title='拖动输入线头改接，放空断开 · Ctrl 拖输出换源 · 拖线时 Alt 交换 · Shift 右键划线重定向 · Ctrl 右键划线切断 · 节点拖到亮线自动插入，Alt 仅移动 · Esc / 右键取消 · Alt 点击输入断开 · Shift 多选 · Shift D 复制 · Home 全部显示';
  const zoomOut=el('button','','−'),zoomValue=el('button','','100%'),zoomIn=el('button','','＋');
  for(const [button,label] of [[zoomOut,'缩小节点画布'],[zoomValue,'节点画布缩放'],[zoomIn,'放大节点画布']]){button.type='button';button.setAttribute('aria-label',label);}
  zoomValue.title='恢复 100%';zoom.append(zoomOut,zoomValue,zoomIn);
  const empty=el('div','shader-welcome'),emptyTitle=el('strong'),emptyHelp=el('span');empty.append(emptyTitle,emptyHelp);
  const error=el('output','shader-error');error.id=host.id==='shader-editor'?'shader-error':(host.id||crypto.randomUUID())+'-error';error.setAttribute('role','status');
  hint.append(summary,help,error,zoom);
  const marquee=el('div','shader-marquee');marquee.hidden=true;world.append(marquee);
  const splitter=el('div','shader-splitter');splitter.tabIndex=0;splitter.setAttribute('role','separator');splitter.setAttribute('aria-label','着色器编辑器高度');splitter.setAttribute('aria-orientation','horizontal');
  host.append(splitter,toolbar,empty,stage,hint);
  enhanceSelectMenu(actions,{menuIcon:optionIcons({'':'meshObject',duplicate:'copy',remove:'trash',reconnect:'chain',reset:'refresh'})});
  const imageFile=el('input');imageFile.type='file';imageFile.accept='image/png';imageFile.hidden=true;host.append(imageFile);let imageTarget=null;
  imageFile.oncancel=()=>{imageTarget=null;};
  imageFile.onchange=async()=>{
    const file=imageFile.files[0],target=imageTarget;imageFile.value='';imageTarget=null;
    if(!file||!target)return;
    try{
      if(!originCurrent(target.origin)||!allowed())throw Error('工程已变化，请重新选择节点图像');
      if(file.size>24*1024*1024)throw Error('PNG 不能超过 24 MiB');
      const ok=await importImage(file,target.node,target.origin);if(ok!==false){key='';sync();showError('');}
    }catch(error){showError(error);}
  };
  let pose={x:16,y:10,scale:1},space=false,collapsed=false,poseProject=null,poseTimer=null;
  try{collapsed=!viewKey&&localStorage.getItem('arachne-shader-collapsed')==='true';const h=Number(localStorage.getItem('arachne-shader-height'));if(h>=160&&h<=700)host.style.height=h+'px';}catch{}
  function rememberPose(){
    clearTimeout(poseTimer);poseTimer=null;if(!poseProject||disposed)return;onViewChange({pose:{...pose},collapsed});
    try{localStorage.setItem('arachne-shader-view-v1:'+poseProject+(viewKey?':'+viewKey:''),JSON.stringify(pose));}catch{}
  }
  let layoutScale;
  function syncPose(){
    // Layout zoom rasterizes node labels and controls at their displayed size in WebKit.
    const scale=pose.scale,resized=layoutScale!==scale;
    if(resized){world.style.zoom=String(scale);layoutScale=scale;}
    world.style.left=pose.x/pose.scale+'px';world.style.top=pose.y/pose.scale+'px';
    for(const layer of [wires,pendingWires])layer.setAttribute('transform',`translate(${pose.x} ${pose.y}) scale(${scale})`);
    if(resized)lines();
    stage.style.backgroundSize=`${Math.max(10,20*pose.scale)}px ${Math.max(10,20*pose.scale)}px`;
    stage.style.backgroundPosition=`${pose.x}px ${pose.y}px`;zoomValue.textContent=Math.round(pose.scale*100)+'%';
    clearTimeout(poseTimer);poseTimer=setTimeout(rememberPose,160);
  }
  // Project history does not store UI selections. A duplicate followed by
  // Delete can traverse the same pair of node lists twice in opposite directions.
  const selections=new Map();
  let selectionHistory=[],historyIndex=0,selectionProject=null;
  const nodeIds=graph=>JSON.stringify(graph.nodes.map(n=>n.id));
  function loadPose(project,documentId){
    if(project===poseProject)return false;
    if(selectionProject!==documentId){
      selections.clear();selectionProject=documentId;
    }else if(poseProject){
      selections.set(poseProject,{selection,selected,selectionHistory,historyIndex});
      if(selections.size>8)selections.delete(selections.keys().next().value);
    }
    const state=selections.get(project);
    selections.delete(project);
    selection=state?.selection??new Set();selected=state?.selected??null;
    selectionHistory=state?.selectionHistory??[];historyIndex=state?.historyIndex??0;
    showError('');
    rememberPose();poseProject=project;pose={x:16,y:10,scale:1};cursor=null;
    if(initialView?.pose&&!loadPose.applied){
      pose={...initialView.pose};collapsed=!!initialView.collapsed;loadPose.applied=true;return !!pose.autoStack;
    }
    try{
      const saved=JSON.parse(localStorage.getItem('arachne-shader-view-v1:'+project+(viewKey?':'+viewKey:'')));
      if(saved&&Number.isFinite(saved.x)&&Number.isFinite(saved.y)&&Number.isFinite(saved.scale)&&Math.abs(saved.x)<=30000&&Math.abs(saved.y)<=30000&&saved.scale>=.01&&saved.scale<=2){
        pose={x:saved.x,y:saved.y,scale:saved.scale};return !!saved.autoStack;
      }
    }catch{}
    return !!project;
  }
  window.addEventListener('pagehide',rememberPose,{signal});

  function point(e){
    const r=stage.getBoundingClientRect();
    return nodeViewPoint(e.clientX-r.left,e.clientY-r.top,pose);
  }
  function showError(e){error.title=error.textContent=e?.message||e||'';error.dataset.tone=e instanceof Error?'error':'info';}
  function allowed(){const t=readTarget();return !!read()&&!busy()&&!writing&&!t?.missing&&!t?.reason&&!t?.world;}
  function portCenter(node,port,direction){
    const button=world.querySelector(`[data-node="${node}"] [data-port="${port}"][data-direction="${direction}"]`);
    if(!button)return null;
    const r=button.getBoundingClientRect(),w=stage.getBoundingClientRect();
    return nodeViewPoint(r.x+r.width/2-w.x,r.y+r.height/2-w.y,pose);
  }
  let wireCubics=[];
  function wirePath([start,controlA,controlB,end]){
    const path=document.createElementNS(wires.namespaceURI,'path');
    path.setAttribute('d',`M${start} C${controlA} ${controlB} ${end}`);
    return path;
  }
  function lines(extra){
    positionGroups();wires.replaceChildren();pendingWires.replaceChildren();wireCubics=[];if(!graph)return;
    const detached=new Set((gesture?.drag?.detached||[]).map(materialLinkKey));
    for(const link of graph.links){
      const key=materialLinkKey(link);if(detached.has(key)&&gesture?.moved)continue;
      const a=portCenter(link.from.node,link.from.port,'out'),b=portCenter(link.to.node,link.to.port,'in');
      if(a&&b){
        const cubic=nodeWireCubic(a,b),path=wirePath(cubic);
        wireCubics.push({key,cubic});
        path.dataset.link=key;path.dataset.type=socketSpecs.get(link.from.node).outputs[link.from.port];
        if(setup&&link.from.port==='normal')path.dataset.type='vector';
        if(setup&&link.from.port==='value'&&link.from.node.startsWith('source-')&&Math.abs(a.y-b.y)>.1)path.dataset.convert='scalar';
        path.classList.toggle('selected',selection.has(link.from.node)||selection.has(link.to.node));
        path.classList.toggle('muted',link.muted===true);
        path.classList.toggle('cut',gesture?.cut?.has(key)||false);
        path.classList.toggle('inserting',!!gesture?.insertion&&materialLinkKey(gesture.insertion.link)===key);
        wires.append(path);
      }
    }
    for(const {a,b} of extra?(Array.isArray(extra)?extra:[extra]):[]){
      const path=wirePath(nodeWireCubic(a,b));path.classList.add('pending');pendingWires.append(path);
    }
    if(wireStroke(gesture?.kind)&&gesture.points.length>1){const path=document.createElementNS(wires.namespaceURI,'path');path.setAttribute('d',gesture.points.map((p,i)=>`${i?'L':'M'}${p.x},${p.y}`).join(' '));path.classList.add('cut-stroke');pendingWires.append(path);}
  }
  async function commit(next,expected=origin,basePatch){
    if(!allowed())return false;
    cancelAnimationFrame(queuedFrame);exitSolo();
    try{if(!originCurrent(expected))throw Error('工程修订或编辑目标已变化，请重新编辑');next=storedGraph(next);compileMaterialGraph(next,read().paint.assets);writing=true;controls();showError('');const ok=await save(next,expected,basePatch);if(ok===false)throw Error(error.textContent||'节点材质未保存');writing=false;key='';sync();showError('');return true;}
    catch(e){showError(e);writing=false;key='';sync();draft(null,expected);return false;}
    finally{writing=false;controls();onIdle();}
  }
  let solo=null,queuedFrame=0;
  function exitSolo(){
    if(!solo)return;
    solo.button.remove();solo=null;draft(null);
  }
  function preview(id){
    if(!allowed()||target?.source||target?.library)return;
    try{
      const next=previewOutput(graph,id,solo?.id===id?solo.index+1:0);
      if(!next)throw Error('此节点没有可预览的输出');
      compileMaterialGraph(next.graph,read().paint.assets);
      const button=solo?.button??el('button','shader-preview-exit');
      button.type='button';button.onclick=()=>{exitSolo();stage.focus();};
      button.textContent='预览 '+(portNames[next.port]||next.port)+'　退出 Esc';
      solo={button,index:next.index,id};stage.append(button);
      draft(next.graph,origin);showError('');
    }catch(e){showError(e);}
  }
  const regroupWarning=()=>graph.nodes.some(n=>selection.has(n.id)&&n.ui?.group?.startsWith('shared_'))
    ?'请先右键将共享组转为独立节点组，再重新分组或加入框架':'';
  function editUI(action,value){
    if(!allowed()||!selection.size||target?.library)return;
    if(action==='group'||action==='frame'){
      const warning=regroupWarning();
      if(warning){showError(warning);return;}
    }
    void commit(editAppearance(graph,selection,action,value,selected));
  }
  function rename(){
    const n=graph.nodes.find(n=>n.id===selected);
    if(!n)return;
    const dialog=el('dialog','shader-style-dialog'),form=el('form');
    const input=el('input'),tint=el('input'),group=el('input'),expected=origin;
    const label=selection.size>1?'所选节点标签':'节点标签';
    input.setAttribute('aria-label',label);tint.setAttribute('aria-label','标题颜色');group.setAttribute('aria-label','分组名称');
    input.placeholder=nodeTypes[n.type].name;input.value=n.ui?.label||'';
    tint.type='color';tint.value=n.ui?.tint||'#425974';let tinted=false;
    tint.oninput=()=>{tinted=true;};
    group.value=n.ui?.title||'';input.maxLength=group.maxLength=60;
    const reset=el('button','','恢复默认颜色');reset.type='button';
    reset.onclick=()=>{tinted=true;tint.disabled=true;};
    form.append(label,input,'标题颜色',tint,reset);
    if(n.ui?.group)form.append('分组名称',group);
    form.append(el('button','','应用'));dialog.append(form);host.append(dialog);
    dialog.onclose=()=>{dialog.remove();stage.focus();};
    form.onsubmit=e=>{
      e.preventDefault();dialog.close();
      if(!originCurrent(expected))return;
      const relabel=input.value.trim()!==(n.ui?.label||'');
      const regroup=n.ui?.group&&group.value.trim()&&group.value.trim()!==n.ui.title;
      if(!relabel&&!regroup&&!tinted)return;
      let next=relabel?editAppearance(graph,selection,'label',input.value.trim()):structuredClone(graph);
      if(tinted)for(const node of next.nodes)if(selection.has(node.id)){
        if(tint.disabled)delete node.ui?.tint;else (node.ui??={}).tint=tint.value;
      }
      if(regroup)next=editAppearance(next,new Set([n.id]),'renameGroup',group.value.trim());
      void commit(next,expected);
    };
    dialog.showModal();input.select();
  }
  async function arrange(){
    try{if(await commit(layoutGraph(graph,sizes())))frameNodes();}
    catch(e){showError(e);}
  }
  function workflowItems(n){
    const items=[],warning=regroupWarning();
    if(!target?.source&&Object.keys(socketSpecs.get(n.id).outputs).length)
      items.push({label:'预览输出',shortcut:'Ctrl Shift 左键',run:()=>preview(n.id)});
    items.push({label:n.ui?.fold?'展开节点':'折叠节点',shortcut:'H',run:()=>editUI('fold')},
      {label:n.ui?.mute?'启用节点':'屏蔽节点',enabled:n.type!=='output',shortcut:'M',run:()=>editUI('mute')},
      {label:'标签与颜色',shortcut:'F2',run:rename},
      {label:'创建节点组',enabled:!warning,title:warning,shortcut:'Ctrl G',run:()=>editUI('group','节点组')},
      {label:'加入框架',enabled:!warning,title:warning,shortcut:'Ctrl J',run:()=>editUI('frame','框架')});
    if(n.ui?.group){
      const children=Object.keys(n.params).filter(k=>!['asset','stops'].includes(k)&&
        !graph.links.some(l=>!l.muted&&l.to.node===n.id&&l.to.port===k)).map(k=>({
        label:(n.ui.expose?.includes(k)?'✓ ':'')+(labels[k]||k),run:()=>editUI('expose',k)
      }));
      if(!n.ui.frame&&children.length&&selection.size===1)items.push({label:'公开参数',children});
      if(shareGroup&&!n.ui.frame&&!target?.library&&!target?.world&&!target?.source){
        const doc=read(),expected=origin,group=n.ui.group;
        const names=[doc.source.material,...Object.keys(doc.paint.textureSets??{})];
        const options=names.filter(name=>name!==(expected.textureSet??doc.source.material)).map(name=>({
          label:name,run:async()=>{
            if(!allowed()||!originCurrent(expected))return;
            try{await shareGroup(group,name,expected);sync();}catch(error){showError(error);}
          }
        }));
        if(options.length)items.push({label:'共享到材质',children:options});
        if(group.startsWith('shared_'))items.push({label:'转为独立节点组',run:()=>{
          const next=structuredClone(graph),local=crypto.randomUUID();
          for(const v of next.nodes)if(v.ui?.group===group)v.ui.group=local;
          return commit(next,expected);
        }});
      }
      items.push({label:n.ui.fold?'展开组':'折叠组',shortcut:'Tab',run:()=>editUI('toggleGroup')},
        {label:'解除分组',shortcut:'Alt G',run:()=>editUI('ungroup')});
    }
    return items;
  }
  function drawGroups(){
    const groups=new Map();
    for(const node of graph?.nodes??[])if(node.ui?.group){
      if(!groups.has(node.ui.group))groups.set(node.ui.group,[]);
      groups.get(node.ui.group).push(node);
    }
    for(const nodes of groups.values()){
      const {ui,id}=nodes[0],frame=el('div','shader-group');
      const title=el('div','shader-group-title',(ui.group.startsWith('shared_')?'共享 / ':'')+(ui.title||(ui.frame?'框架':'节点组')));
      title.dataset.move=id;title.dataset.group=ui.group;
      title.title='拖动整组，按 Tab 展开或折叠';frame.append(title);world.prepend(frame);
      frame.dataset.frame=ui.group;
      frame.members=nodes.map(n=>({n,box:world.querySelector('[data-node="'+n.id+'"]')}));
    }
    positionGroups();
  }
  function positionGroups(){
    for(const frame of world.querySelectorAll('.shader-group')){
      const rects=frame.members.map(({n,box})=>[n.x,n.y,n.x+box.offsetWidth,n.y+box.offsetHeight]);
      const pad=setup?24:14;
      const x=Math.min(...rects.map(r=>r[0]))-pad,y=Math.min(...rects.map(r=>r[1]))-38;
      Object.assign(frame.style,{left:x+'px',top:y+'px',width:Math.max(...rects.map(r=>r[2]))-x+pad+'px',
        height:Math.max(...rects.map(r=>r[3]))-y+pad+'px'});
    }
  }
  function canRemove(){return selection.size>0&&!graph?.nodes.some(node=>selection.has(node.id)&&node.type==='output');}
  function controls(){
    const on=!!graph&&!collapsed,editable=allowed();
    for(const c of [add,actions])c.disabled=!on||!editable;
    for(const c of [add,actions])(c.closest('.custom-select')||c).hidden=!!target?.world;
    frame.disabled=!on;focus.disabled=!on;
    for(const c of world.querySelectorAll('.shader-node input,.shader-node select,.shader-port,.shader-image-open,.shader-ramp-editor button')){
      if(!c.classList.contains('shader-port')&&c.closest('.source-material-fields,.shader-environment-fields'))continue;
      c.disabled=!editable||(c.classList.contains('shader-image-open')&&!importImage);
      if(c.tagName==='SELECT')syncSelectMenu(c);
    }
    actions.options[1].disabled=!graph?.nodes.some(node=>selection.has(node.id)&&node.type!=='output');
    actions.options[2].disabled=actions.options[3].disabled=!canRemove();
    focus.disabled||=!selection.size;maximize.disabled=!read();
    actions.options[4].disabled=!!target?.source;
    const sourceHint=target?.source?.shaderInputs?.length?'原模型材质 · 编辑节点时自动保留原贴图':'原模型材质 · 可编辑节点';
    summary.textContent=target?.source?target.reason||sourceHint:graph?(selection.size?`已选择 ${selection.size} 个节点`:`${graph.nodes.length} 个节点，${graph.links.length} 条连线`):'';
    if(selection.size===1&&graph?.nodes.some(n=>n.type==='glass'&&selection.has(n.id))&&
      !graph.links.some(link=>!link.muted&&selection.has(link.from.node))){
      summary.textContent='将 BSDF 输出连接到「材质输出」的「表面」';
    }
    if(gesture?.kind==='node'&&gesture.moved)moveHint();
    sourceFields?.sync();
    material.title=material.textContent;syncSelectMenu(actions);
  }
  function highlightNode(box){
    box.classList.toggle('selected',selection.has(box.dataset.node));
    box.toggleAttribute('data-active',selection.size>1&&selected===box.dataset.node);
  }
  function select(ids,primary=null){
    selection=new Set(ids);selected=primary||[...selection].at(-1)||null;
    for(const box of world.querySelectorAll('.shader-node'))highlightNode(box);
    controls();lines();
  }
  function sizes(){return Object.fromEntries([...world.querySelectorAll('.shader-node')].map(box=>[box.dataset.node,box.offsetHeight]));}
  function nodeBoxes(nodes,fallback){
    const heights=sizes();
    return nodes.map(({id,x,y,type})=>({id,x,y,type,height:heights[id]||fallback}));
  }
  function reveal(ids){
    const nodes=graph?.nodes.filter(node=>ids.includes(node.id));if(!nodes?.length)return;
    pose=fitNodeView(nodeBoxes(nodes,240),stage.clientWidth,stage.clientHeight,pose,true);
    syncPose();
  }
  async function commitNodes({graph:next,selection:ids=[]},expected=origin){
    const owner=poseProject,from=nodeIds(graph),before={selection,selected};
    if(!await commit(next,expected)||disposed||owner!==poseProject||!graph||!ids.every(id=>graph.nodes.some(n=>n.id===id)))return;
    if(ids.length){select(ids);reveal(ids);}
    selectionHistory.length=historyIndex;
    selectionHistory.push({from,to:nodeIds(graph),before,after:{selection,selected}});
    if(selectionHistory.length>50)selectionHistory.shift();
    historyIndex=selectionHistory.length;
  }
  function restoreSelection(previous){
    if(!selectionHistory.length||previous.nodes.length===graph.nodes.length)return;
    const from=nodeIds(previous),to=nodeIds(graph),direction=historyDirection?.();
    const undo=selectionHistory[historyIndex-1],redo=selectionHistory[historyIndex];
    if((!historyDirection||direction==='undo')&&undo?.to===from&&undo.from===to){
      ({selection,selected}=undo.before);historyIndex--;
    }else if((!historyDirection||direction==='redo')&&redo?.from===from&&redo.to===to){
      ({selection,selected}=redo.after);historyIndex++;
    }
  }
  async function cloneSelection(){
    if(!allowed()||!graph)return;
    try{const result=duplicateMaterialNodes(graph,selection,read().paint.assets);await commitNodes(result);}catch(e){showError(e);}
  }
  function copySelection(cutGraph=null){
    if(!graph||!selection.size||target?.world)return false;
    const fragment=copyMaterialNodes(graph,selection);if(!fragment.nodes.length)return false;
    const text=materialClipboardPrefix+JSON.stringify(fragment);
    if(text.length>128*1024){showError(Error('节点超过剪贴板容量，请分批复制'));return false;}
    const expected=origin,chosen=selection;
    void writeNodeClipboard(window,text).then(written=>{
      if(disposed||origin!==expected||!originCurrent(expected))return;
      if(!written){showError(Error(cutGraph?'剪贴板写入失败，原节点已保留':'系统剪贴板写入失败'));return;}
      if(!cutGraph){showError(`已复制 ${fragment.nodes.length} 个节点`);return;}
      if(gesture||!allowed()||selection!==chosen){showError('编辑状态已变化，已复制并保留原节点');return;}
      void commitNodes({graph:cutGraph},expected);
    });
    return true;
  }
  async function pasteSelection(at=cursor){
    if(!allowed()||!graph)return;
    try{
      const expected=origin,chosen=selection;
      const text=await readNodeClipboard(window);
      if(disposed||gesture)return;
      // A slot round trip can return to the exact same revision. The original
      // graph and selection must still be active when the clipboard responds.
      if(origin!==expected||selection!==chosen||!originCurrent(expected)||!allowed()){
        showError('编辑目标或选择已变化，已取消粘贴');return;
      }
      const result=pasteMaterialNodes(graph,parseMaterialClipboard(text),read().paint.assets,at||{x:(stage.clientWidth/2-pose.x)/pose.scale,y:(50-pose.y)/pose.scale});
      await commitNodes(result);
    }catch(e){showError(e);}
  }
  function editCommand(name){
    if(name==='undo'||name==='redo'){
      if(gesture&&name==='undo'){cancelGesture();return true;}
      return undefined;
    }
    if(!['copy','paste','cut','selectAll'].includes(name))return undefined;
    if(!graph||stage.hidden||gesture)return false;
    if(name==='copy')return copySelection();
    if(name==='selectAll'){select(graph.nodes.map(node=>node.id));return true;}
    if(!allowed())return false;
    if(name==='paste'){void pasteSelection();return true;}
    if(!canRemove())return false;
    try{
      const next=removeMaterialNodes(graph,selection,read().paint.assets);
      return copySelection(next);
    }catch(error){showError(error);return false;}
  }

  function socket(node,port,direction,type,linked=false){
    const dot=el('button','shader-port');dot.type='button';dot.dataset.port=port;dot.dataset.direction=direction;dot.dataset.type=type;
    dot.toggleAttribute('data-linked',linked||direction==='out');
    const label=node.type==='glass'&&port==='surface'?'BSDF':portNames[port];
    dot.title=`${nodeTypes[node.type].name} · ${label}${direction==='in'?'输入':'输出'}`;dot.setAttribute('aria-label',dot.title);return dot;
  }
  function draw(){
    sourceFields?.dispose?.();sourceFields=undefined;
    for(const node of world.querySelectorAll('.shader-node,.shader-group'))node.remove();
    host.classList.toggle('shader-empty',!graph);stage.hidden=!graph||collapsed;empty.hidden=!!graph||collapsed;hint.hidden=!graph||collapsed;host.classList.toggle('shader-collapsed',collapsed);
    toggle.textContent=collapsed?'▸':'▾';toggle.setAttribute('aria-expanded',String(!collapsed));toggle.setAttribute('aria-label',collapsed?'展开着色器编辑器':'折叠着色器编辑器');
    toggle.title=toggle.getAttribute('aria-label');
    socketSpecs=target?.world?new Map(graph.nodes.map(node=>[node.id,worldTypes[node.type]])):graph?resolveGraphSockets(graph):new Map();
    if(graph)for(const node of graph.nodes){
      const spec=socketSpecs.get(node.id),box=el('section','shader-node');box.dataset.node=node.id;box.dataset.type=node.type;box.style.left=node.x+'px';box.style.top=node.y+'px';highlightNode(box);box.setAttribute('aria-label',spec.name+'节点');
      if(node.type==='reroute'){
        box.classList.add('shader-reroute');box.dataset.move=node.id;box.title='重定向 · 拖动移动，单输入可分支输出';
        box.append(socket(node,'input','in',spec.inputs.input,graph.links.some(l=>l.to.node===node.id)),socket(node,'output','out',spec.outputs.output));world.append(box);continue;
      }
      const header=el('div','shader-node-title'),symbol=el('span','shader-node-icon'),name=el('span','shader-node-name',node.ui?.label||spec.name),grip=el('span','shader-node-grip');
      if(node.ui?.mute)box.classList.add('shader-muted');
      if(node.ui?.tint)header.style.background=node.ui.tint;
      symbol.innerHTML=workspaceIcons[{paint:'fillLayer',sourceStack:'fillLayer',image:'image',uv:'grid',mapping:'transform',output:'return',pbr:'material',principled:'material',glass:'material',color:'rendered',value:'settings',math:'settings',mix:'material',ramp:'rendered',brush:'brush',environment:'world',worldOutput:'return'}[node.type]]||workspaceIcons.settings;
      symbol.setAttribute('aria-hidden','true');grip.setAttribute('aria-hidden','true');header.dataset.move=node.id;header.append(symbol,name,grip);box.append(header);
      if(setup){
        const fold=el('button','shader-disclosure',node.ui?.fold?'▸':'⌄');
        fold.type='button';fold.setAttribute('aria-expanded',String(!node.ui?.fold));
        fold.setAttribute('aria-label',(node.ui?.fold?'展开 ':'折叠 ')+name.textContent);
        fold.onpointerdown=e=>e.stopPropagation();
        fold.onclick=()=>{select([node.id]);editUI('fold');};
        symbol.replaceWith(fold);grip.remove();
      }
      const values={...spec.defaults,...node.params},inlineOutputs=new Set(Object.keys(spec.outputs).filter(port=>Object.hasOwn(values,port)&&!Object.hasOwn(spec.inputs,port)));
      const incoming=new Map(graph.links.filter(link=>link.to.node===node.id&&!link.muted).map(link=>[link.to.port,link.from]));
      if(node.type==='sourceStack'){
        const rows=el('div','shader-params');
        header.title='输入为原模型贴图，输出包含绘制层和蒙版';
        for(const [port,type] of Object.entries(spec.inputs)){
          const row=el('div','shader-input-row shader-stack-row');
          row.append(socket(node,port,'in',type,incoming.has(port)),el('span','',portNames[port]),socket(node,port,'out',type));
          if(node.ui?.fold)row.classList.add('shader-fold-row');
          rows.append(row);
        }
        box.append(rows);world.append(box);continue;
      }
      const sourceImage=node.type==='image'&&node.id.startsWith('source-')&&!node.ui?.fold;
      const expandedMap=sourceImage&&setup;
      if(sourceImage)box.classList.add(expandedMap?'shader-map-full':'shader-map');
      const outputs=el('div','shader-outputs');
      for(const [port,type] of Object.entries(spec.outputs))if(!inlineOutputs.has(port)){
        const label=port==='surface'&&['glass','principled'].includes(node.type)?'BSDF':
          node.type==='coordinates'&&port!=='uv'?(port==='point'?'相对原点':'场景坐标'):
          setup&&port==='uv'&&node.type==='mapping'?'矢量':sourceImage&&port==='alpha'?'Alpha':portNames[port];
        const row=el('div','shader-port-row out');row.append(el('span','',label),socket(node,port,'out',type));outputs.append(row);
      }
      if(outputs.children.length)box.append(outputs);
      const params=el('div','shader-params');
      if(target?.world&&node.type!=='worldOutput'){
        params.classList.add('shader-environment-fields');
        if(spec.inputs.surface){
          const row=el('div','shader-input-row');
          row.append(socket(node,'surface','in','surface',true),el('span','','环境'));
          params.append(row);
        }
        mountWorldNode(node.type,params,{doc:read(),save:saveWorld,busy,el,showError});
        if(node.type==='environment')sourceFields=mountEnvironment(params);
        box.append(params);world.append(box);continue;
      }
      const sourceSurface=!setup&&(node.type==='pbr'||node.type==='principled'&&node.id==='pbr')&&target?.source;
      if(sourceSurface){
        const fields=el('div','shader-source-fields');params.append(fields);
        sourceFields=mountSource(fields,target.name);
        if(target.reason){
          for(const [channel,name] of Object.entries(target.source.maps??{})){
            if(name&&!['color','metallic','roughness','transmission'].includes(channel))
              params.append(el('small','source-texture-channel',`${labels[channel]}贴图　${name}`));
          }
          box.append(params);world.append(box);continue;
        }
        for(const [port,row] of Object.entries(sourceFields.rows)){
          if(!spec.inputs[port])continue;
          const wrapper=el('div','shader-source-input');
          row.replaceWith(wrapper);wrapper.append(row,socket(node,port,'in',spec.inputs[port],incoming.has(port)));
        }
      }
      const menuParams=[...Object.keys(menus),'asset','colorSpace','tipAsset','textureAsset'];
      const principled=setup&&node.type==='principled';
      for(const param of menuParams)if(Object.hasOwn(values,param))params.append(parameterRow(param,values[param]));
      const ports=principled?['color','metallic','roughness','alpha','normal','height','ao','emission']:
        setup&&node.type==='normalMap'?['strength','color']:Object.keys(spec.inputs);
      if(setup&&node.type==='output')params.append(el('span','shader-fixed','全部'));
      if(setup&&node.type==='normalMap'){
        params.append(el('span','shader-fixed','切向空间'));
        const convention=el('select');
        convention.append(new Option('OpenGL','gl'),new Option('DirectX','dx'));
        convention.setAttribute('aria-label','法线格式');convention.value=values.flipY?'dx':'gl';
        convention.onchange=()=>{
          const next=structuredClone(graph);
          next.nodes.find(n=>n.id===node.id).params.flipY=convention.value==='dx';
          void commit(next);
        };
        params.append(convention);enhanceSelectMenu(convention);
      }
      if(setup&&node.type==='mapping')params.append(el('span','shader-fixed','类型　点'));
      for(const port of ports){
        const type=spec.inputs[port];
        if(principled&&port==='alpha')params.append(parameterRow('ior',values.ior));
        if(sourceSurface&&sourceFields.rows[port])continue;
        if(sourceImage&&port==='uv'){
          const uv=el('div','shader-map-uv',expandedMap?'矢量':'UV');
          uv.append(socket(node,port,'in',type,incoming.has(port)));
          params.append(uv);continue;
        }
        if(!incoming.has(port)&&Object.hasOwn(values,port)&&!(node.type==='glass'&&port==='normal')){params.append(parameterRow(port,values[port]));continue;}
        const label=setup?(port==='uv'?'矢量':port==='surface'?'表(曲)面':principled&&port==='color'?'基底色':port==='alpha'?'Alpha':portNames[port]):portNames[port];
        const row=el('div','shader-input-row'),caption=el('span','shader-param-name',label),from=incoming.get(port);
        row.append(socket(node,port,'in',type,!!from),caption);
        if(from){
          row.classList.add('shader-linked');const source=graph.nodes.find(n=>n.id===from.node),text=nodeTypes[source.type].name;
          const reference=el('span','shader-link-source',text);reference.title=`来自 ${text} · ${portNames[from.port]}；拖动输入线头改接，放空断开`;row.append(reference);
        }else row.append(el('span','shader-unlinked',node.type==='glass'&&port==='normal'?'默认法线':'未连接'));
        params.append(row);
      }
      if(principled){
        for(const [title,keys] of [['次表面',['subsurface']],['透射',['transmission']],['涂层',['coat','coatRoughness']],['光泽',['sheen','sheenRoughness']]]){
          const group=el('details','shader-film'),id=node.id+'/'+title;
          group.open=openFilms.has(id);group.append(el('summary','',title));
          for(const k of keys)group.append(parameterRow(k,values[k]));
          group.ontoggle=()=>{if(!group.isConnected)return;if(group.open)openFilms.add(id);else openFilms.delete(id);lines();};
          params.append(group);
        }
      }else if(node.type==='principled'){
        const extra=el('details','shader-film');extra.open=openFilms.has(node.id);
        extra.append(el('summary','','表面光学'));
        for(const param of ['coat','coatRoughness','sheen','sheenRoughness','transmission','ior','subsurface'])extra.append(parameterRow(param,values[param]));
        extra.ontoggle=()=>{if(!extra.isConnected)return;if(extra.open)openFilms.add(node.id);else openFilms.delete(node.id);lines();};
        params.append(extra);
      }else if(node.type==='ramp'){
        const expected=structuredClone(origin);
        params.append(materialRampEditor(values,(patch,saveNow)=>{
          if(!allowed()||!box.isConnected||!originCurrent(expected))return;
          const next=structuredClone(graph),n=next.nodes.find(n=>n.id===node.id);
          Object.assign(n.params,patch);
          if(!patch.stops.length)delete n.params.stops;
          if(saveNow){void commit(next,expected);return;}
          draft(JSON.stringify(next)===JSON.stringify(graph)?null:next,expected);
        }));
      }else if(node.type==='glass'){
        const film=el('details','shader-film');
        film.open=openFilms.has(node.id);
        film.append(el('summary','','薄膜干涉'),parameterRow('filmThickness',values.filmThickness),parameterRow('filmIor',values.filmIor));
        film.ontoggle=()=>{
          if(!film.isConnected)return;
          if(film.open)openFilms.add(node.id);else openFilms.delete(node.id);
          lines();
        };
        params.append(parameterRow('anisotropy',values.anisotropy),parameterRow('anisotropyRotation',values.anisotropyRotation),film);
      }else if(setup&&node.type==='mapping'){
        for(const [label,keys] of [['位置',['x','y']],['旋转',['rotation']],['缩放',['scale']]]){
          params.append(el('span','shader-vector-label',label));
          for(const key of keys)params.append(parameterRow(key,values[key]));
        }
      }else if(!(setup&&node.type==='normalMap')){
        for(const [param,value] of Object.entries(values))if(!Object.hasOwn(spec.inputs,param)&&!menuParams.includes(param))params.append(parameterRow(param,value));
      }
      function parameterRow(param,value){
        const row=el('div','shader-parameter-row'),caption=el('span','shader-param-name',labels[param]),inputOrigin=origin&&structuredClone(origin);let input;
        if(setup){
          const aliases=principled?{color:'基底色',alpha:'Alpha',ior:'折射率(IOR)',subsurface:'权重',coat:'权重',coatRoughness:'粗糙度',sheen:'权重',sheenRoughness:'粗糙度',transmission:'权重'}:
            node.type==='mapping'?{x:'X',y:'Y',rotation:'Z (°)',scale:'XY'}:{offsetX:'偏移 X',offsetY:'偏移 Y',offsetZ:'偏移 Z',strength:'强度',colorSpace:'色彩空间'};
          caption.textContent=aliases[param]||labels[param]||param;
        }
        if(menuParams.includes(param)){
          input=el('select');
          if(param==='asset'){
            const key=node.id.slice(7);
            const placeholder=sourceImage&&target?.source?target.source.maps?.[key]||'原模型贴图':'选择素材';
            input.append(new Option(placeholder,''));
            for(const [id,asset] of Object.entries(read().paint.assets)){
              const label=sourceImage?asset.name.replace(/^源材质_/,''):asset.name;
              input.append(new Option(label,id));
            }
          }
          else if(brushImageFields.includes(param)){
            input.append(new Option('无',''));
            for(const [id,asset] of Object.entries(read().paint.assets))if(isBrushImage(asset))input.append(new Option(asset.name,id));
          }
          else if(param==='colorSpace')input.append(...textureColorSpaces.map(([id,label])=>new Option(setup?({srgb:'sRGB',linear:'非彩色'}[id]||label):label,id)));
          else{
            const options=menus[param];
            for(const [id,text] of Object.entries(options))input.append(new Option(text,id));
          }
        }else{
          input=el('input');input.type=typeof value==='boolean'?'checkbox':typeof value==='string'?'color':'number';
          if(input.type==='number'){
            input.step='any';
            if(Number.isFinite(spec.defaults?.[param]))input.dataset.scrubDefault=String(spec.defaults[param]);
            input.dataset.scrubSpeed=['filmThickness','uvRadius','smoothing','tipAngle','roundness','scatter','grain'].includes(param)?'1':param==='rotation'?'.5':'.01';
            const limits=node.type==='brush'?brushParamRanges[param]:node.type==='glass'?({ior:[0,1000],roughness:[0,1],anisotropy:[-1,1],anisotropyRotation:[0,1],filmThickness:[0,100000],filmIor:[1,1000]})[param]:
              ['noise','noise3d','ridgedNoise','turbulence','warpedNoise'].includes(node.type)&&param==='detail'?[0,15]:['factor','metallic','roughness','coat','coatRoughness','sheen','sheenRoughness','transmission','subsurface','height','alpha','ao','red','green','blue'].includes(param)?[0,1]:null;
            if(limits)[input.min,input.max]=limits.map(String);
            if(param==='ior'&&node.type==='glass')input.title='折射率 · 可连接图像的数值输出或数学节点';
            if(param==='anisotropy')input.title='拉伸高光，负值将方向旋转 90°';
            if(param==='filmThickness')input.title='厚度为 0 时关闭薄膜干涉';
          }
        }
        input.value=value;if(input.type==='checkbox')input.checked=value;input.setAttribute('aria-label',`${spec.name} ${labels[param]}`);input.dataset.param=param;row.append(caption,input);
        if(Object.hasOwn(spec.inputs,param))row.append(socket(node,param,'in',spec.inputs[param]));
        if(inlineOutputs.has(param)){row.classList.add('out');row.append(socket(node,param,'out',spec.outputs[param]));}
        input.oninput=()=>{
          cancelAnimationFrame(queuedFrame);
          queuedFrame=requestAnimationFrame(()=>{
            if(!input.isConnected||!originCurrent(inputOrigin)||writing)return;
            try{
              const value=input.type==='checkbox'?input.checked:input.type==='number'?Number(input.value):input.value;
              const next={...graph,nodes:graph.nodes.map(n=>n===node?{...n,params:{...n.params,[param]:value}}:n)};
              const changed=solo?previewOutput(next,solo.id,solo.index).graph:next;
              compileMaterialGraph(changed,read().paint.assets);
              draft(!solo&&value===node.params[param]?null:changed,inputOrigin);showError('');
            }catch(e){showError(e);}
          });
        };
        input.onchange=()=>{
          if(!input.isConnected||!originCurrent(inputOrigin))return;
          const next=structuredClone(graph),n=next.nodes.find(n=>n.id===node.id);
          if(!n)return;
          const value=input.type==='checkbox'?input.checked:input.type==='number'?Number(input.value):input.value;
          n.params[param]=value;
          const basePatch=implicitStack&&node.type==='pbr'&&implicitStack.baseChannels?.[param]!==false?{[param]:value}:undefined;
          void commit(next,inputOrigin,basePatch);
        };
        if(input.type==='number')scrubNumber(caption,input,{key:param,speed:Number(input.dataset.scrubSpeed),canStart:allowed,onDraft:()=>input.oninput()});
        if(input.tagName==='SELECT')enhanceSelectMenu(input);
        return row;
      }
      if(node.type==='image'){
        const asset=read().paint.assets[node.params.asset];
        if(asset){
          const preview=el('button','shader-image-preview');preview.type='button';preview.setAttribute('aria-label','查看节点图像 '+asset.name);
          // Non-color lanes and alpha are independent. A normal or packed
          // map can use all three RGB channels underneath zero opacity.
          const dataMap=node.params.colorSpace==='linear';
          const image=el('img');image.alt='';image.draggable=false;
          image.src='/api/projects/'+read().id+'/paint/assets/'+node.params.asset+(dataMap?'/preview?channels=rgb':'');
          const caption=el('span','',asset.name),dimensions=el('small','',`${asset.width} × ${asset.height}`);preview.append(image,caption,dimensions);preview.title=`${asset.name} · ${asset.width} × ${asset.height}`;
          if(dataMap)preview.title+=' · RGB 数据，点击查看原图';
          preview.onclick=()=>viewAsset?.(node.params.asset,preview);params.append(preview);
        }
        const open=el('button','shader-image-open',asset||sourceImage?'替换图像':'打开图像');open.type='button';open.disabled=!importImage;
        if(sourceImage){
          open.title='替换图像';open.setAttribute('aria-label',open.title);
          open.innerHTML=workspaceIcons.folder||'↥';
        }
        open.onclick=()=>{if(!allowed())return;imageTarget={node:node.id,origin:{...origin}};imageFile.click();};params.append(open);
        if(expandedMap){
          const [file,space,uv]=params.children;
          const strip=el('div','shader-file-strip');
          const thumb=params.querySelector('.shader-image-preview')||el('span','shader-image-symbol');
          if(!asset)thumb.innerHTML=workspaceIcons.image;
          strip.append(thumb,file,open);
          const sampling=['线性','平直','重复','单张图像'].map(text=>el('span','shader-fixed',text));
          params.replaceChildren(strip,...sampling,space,uv);
        }
      }
      if(node.ui?.fold){
        const exposed=new Set(node.ui.expose??[]);
        for(const row of [...params.children]){
          if(row.matches('details'))for(const field of row.querySelectorAll('[data-param]')){
            if(exposed.has(field.dataset.param))params.append(field.closest('.shader-parameter-row'));
          }
          if(!exposed.has(row.querySelector('[data-param]')?.dataset.param)){
            if(row.querySelector('.shader-port'))row.classList.add('shader-fold-row');
            else row.remove();
          }
        }
      }
      if(params.children.length)box.append(params);world.append(box);
    }
    drawGroups();syncPose();requestAnimationFrame(()=>lines());controls();
  }
  function sync(){
    if(disposed)return;
    const doc=read(),resource=readTarget(),next=JSON.stringify([doc?.id,doc?.revision,doc?.textureSetName,resource||doc?.paint.materialGraph,doc?.paint.assets]);
    if(next===key||gesture||writing){controls();return;}
    contextMenu.close();addMenu.close();if(armedWire)armWire(null);
    cancelAnimationFrame(queuedFrame);exitSolo();
    const previousOrigin=origin,previous=key&&graph;
    key=next;target=resource;nodeTypes=target?.world?worldTypes:target?.library?libraryNodeTypes(target.library):materialNodeTypes;
    const original=doc?.source?.material;
    const owner=target?.name||(original==='f_16xl'&&doc.source.format!=='glb'?'示例模型':original)||'';
    const brush=target?.library==='brushes';
    const scope=target?.source?'原模型材质':target?.slot?'纹理集':target?.library?(brush?'笔刷资源':'材质资源'):'主材质';
    material.textContent=target?.world?'工程照明':owner?scope+' · '+owner:'工程输出';material.title=material.textContent;
    emptyTitle.textContent=target?.missing?target.library?'资源不可用':'材质不可用':'材质节点';
    emptyHelp.textContent=target?.missing?target.library?'资源已删除，请撤销删除或选择其他节点目标。':'当前物体没有可显示的材质槽。':'打开工程以编辑材质节点。';
    add.setAttribute('aria-label',target?.library==='brushes'?'添加笔刷节点':'添加材质节点');
    title.textContent=target?.library==='brushes'?'笔刷节点编辑器':'着色器编辑器';
    actions.options[4].textContent=target?.library?'重置节点':'还原涂装连接';
    host.dataset.resource=target?.world?'world':target?.library||'output';
    stage.setAttribute('aria-label',target?.world?'世界环境节点画布':target?.library==='brushes'?'笔刷节点画布':'材质节点画布');
    const slot=target?.slot?target.name:doc?.textureSetName;
    const view=doc?doc.id+(target?.world?':world':target?.library?':'+target.library+':'+target.id:slot&&slot!==doc.primaryMaterial?':slot:'+slot:''):null;
    const changedView=view!==poseProject;
    const frameDefault=loadPose(view,doc?.id);origin=currentOrigin();
    const selectedGraph=resource?resource.graph:doc?.paint.materialGraph;
    const source=target?.source;
    const stackType=g=>g?.nodes.find(node=>node.type==='paint'||node.type==='sourceStack')?.type;
    const previousImplicit=implicitStack,hadPaint=stackType(graph);
    implicitStack=doc&&!selectedGraph&&!source&&!target?.world&&!target?.missing&&!target?.library?
      (target?.slot?doc.paint.textureSets[target.name]:doc.paint):null;
    graph=target?.world?worldGraph:selectedGraph?structuredClone(selectedGraph):source?
      target.reason?defaultLibraryMaterial():importedMaterialGraph(source,doc.paint.sourceMaterials?.[target.name]):
      implicitStack?defaultPaintStackGraph(implicitStack):doc&&target?.library&&!target.missing?defaultResourceGraph():null;
    const wasSetup=setup;
    setup=!!graph?.nodes.some(n=>n.id==='source-mapping'&&n.type==='mapping');
    sourceView=setup?sourceNodeView(graph,source?null:target?.slot?doc.paint.textureSets[target.name]:doc.paint,source):null;
    if(sourceView)graph=sourceView.graph;
    if(!changedView&&previous&&graph)restoreSelection(previous);
    stage.classList.toggle('shader-setup',setup);
    selection=new Set([...selection].filter(id=>graph?.nodes.some(n=>n.id===id)));if(!selection.has(selected))selected=[...selection].at(-1)||null;draw();
    const implicitTopologyChanged=!selectedGraph&&hadPaint!==stackType(graph)&&
      (previousImplicit&&implicitStack||stackType(graph)==='sourceStack');
    if(graph&&(frameDefault||implicitTopologyChanged||wasSetup!==setup))requestAnimationFrame(()=>{
      if(!disposed&&poseProject===view)frameNodes(null,true);
    });
    if(previousOrigin&&JSON.stringify(previousOrigin)!==JSON.stringify(origin))draft(null,previousOrigin);
  }
  function addItems(at){
    function items(entries){
      return entries.flatMap(entry=>{
        if(Array.isArray(entry)){
          const [label,group]=entry,children=items(group);
          return children.length?[{label,children}]:[];
        }
        if(!nodeTypes[entry])return [];
        if(entry==='output')return [{label:nodeTypes.output.name,icon:nodeIcons.output,enabled:false,title:'此节点树已有唯一的输出节点'}];
        return [{label:nodeTypes[entry].name,icon:nodeIcons[entry]||'settings',keywords:entry==='glass'?'glass bsdf 折射 透射':entry,run:()=>addNode(entry,at)}];
      });
    }
    return items(nodeMenuGroups);
  }
  function openAdd(event,at){
    if(allowed()&&graph)addMenu.open(event,null,addItems(at),{search:'搜索可添加的节点'});
  }
  add.onclick=()=>{const rect=add.getBoundingClientRect();openAdd({clientX:rect.left,clientY:rect.bottom},cursor);};
  function canvasAnchor(){
    const rect=stage.getBoundingClientRect();
    return cursor?{clientX:rect.x+pose.x+cursor.x*pose.scale,clientY:rect.y+pose.y+cursor.y*pose.scale}:
      {clientX:rect.x+rect.width/2,clientY:rect.y+rect.height/2};
  }
  function findNode(event){
    contextMenu.open(event,'查找节点',graph.nodes.map(node=>({
      label:nodeTypes[node.type].name,keywords:node.id,icon:nodeIcons[node.type],
      run:()=>{select([node.id]);reveal([node.id]);stage.focus();}
    })),{search:'搜索画布中的节点',focusSearch:true});
  }
  async function addNode(type,at){
    if(!type||!allowed())return;
    try{
      const next=structuredClone(graph),position=vacantMaterialPosition(next.nodes,at||{x:(stage.clientWidth/2-pose.x)/pose.scale,y:(60-pose.y)/pose.scale},sizes());
      const node=makeNode(type,position.x,position.y);next.nodes.push(node);
      await commitNodes({graph:next,selection:[node.id]});
    }catch(e){showError(e);}
  }
  function removeSelection(reconnect=false){
    if(!allowed()||!canRemove())return;
    try{void commitNodes({graph:removeMaterialNodes(graph,selection,read().paint.assets,reconnect)});}
    catch(e){showError(e);}
  }
  actions.onchange=()=>{
    const action=actions.value;actions.value='';syncSelectMenu(actions);if(!allowed())return;
    if(action==='duplicate')void cloneSelection();
    else if(action==='remove'||action==='reconnect')removeSelection(action==='reconnect');
    else if(action==='reset')void commit(target?.library?defaultResourceGraph():null);
  };
  function frameNodes(ids,initial=false){
    const nodes=graph?.nodes.filter(node=>!ids||ids.has(node.id));if(!nodes?.length||!stage.clientWidth||!stage.clientHeight)return;
    const boxes=nodeBoxes(nodes,160);
    // On first open show the stack connections at reading size in a short dock.
    // Explicit Home / frame selection still fit every socket, including the last.
    const stack=initial&&nodes.length<=3&&nodes.some(node=>node.type==='paint');
    if(stack)for(const box of boxes)box.height=Math.min(box.height,110);
    if(setup&&!ids){
      const top=Math.min(...boxes.map(b=>b.y))-38;
      const bottom=Math.max(...boxes.map(b=>b.y+b.height))+24;
      const left=Math.min(...boxes.map(b=>b.x))-24;
      boxes.push({x:left,y:top,height:bottom-top,type:'frame'});
      // Resizing only changes the camera. Keep the first texture readable on
      // open, while explicit Home still frames every node in a short dock.
      const span=bottom-top;
      const minZoom=initial?Math.min(.84,stage.clientHeight/195):0;
      pose=fitNodeView(boxes,stage.clientWidth,Math.max(stage.clientHeight+32,span*minZoom+64),pose);
      if(initial)pose.autoStack=true;
      pose.y=Math.max(5,(stage.clientHeight-span*pose.scale)/2)-top*pose.scale;
      syncPose();return;
    }
    const imported=initial&&nodes.some(node=>node.type==='sourceStack');
    const top=Math.min(...boxes.map(box=>box.y));
    const span=Math.max(...boxes.map(box=>box.y+box.height))-top;
    // Fit the signal path horizontally in a shallow dock. Home still frames
    // every map, and widening/maximizing the dock refits the initial layout.
    const height=stack?Math.max(stage.clientHeight,166):stage.clientHeight;
    pose=fitNodeView(boxes,stage.clientWidth,height,pose);
    if(imported){
      const path=stage.querySelector('.shader-context-path');
      const fit=inset=>{
        const scale=(stage.clientHeight-inset-8)/span;
        return fitNodeView(boxes,stage.clientWidth,span*(scale>=.65?scale:.84)+64,pose);
      };
      pose=fit(8);
      const left=Math.min(...boxes.map(box=>box.x))*pose.scale+pose.x;
      const inset=path&&left<path.offsetLeft+path.offsetWidth+8?path.offsetTop+path.offsetHeight+6:8;
      if(inset>8)pose=fit(inset);
      pose.autoStack=true;
      pose.y=Math.max(inset,(stage.clientHeight-span*pose.scale)/2)-top*pose.scale;
    }else if(stack){
      pose.autoStack=true;
      pose.y=Math.min(pose.y,8-top*pose.scale);
    }
    syncPose();
  }
  function zoomAt(scale,x=stage.clientWidth/2,y=stage.clientHeight/2){
    const [next,[panX,panY]]=zoomCanvasPose(pose.scale,[pose.x,pose.y],scale,.01,1.6,x,y);
    pose={x:panX,y:panY,scale:next};syncPose();
  }
  frame.onclick=()=>frameNodes();focus.onclick=()=>frameNodes(selection);
  zoomOut.onclick=()=>zoomAt(pose.scale/1.2);zoomIn.onclick=()=>zoomAt(pose.scale*1.2);zoomValue.onclick=()=>zoomAt(1);
  maximize.onclick=()=>{
    if(collapsed){collapsed=false;try{localStorage.setItem('arachne-shader-collapsed','false');}catch{}draw();}
    const before={width:stage.clientWidth,height:stage.clientHeight};
    const on=host.toggleAttribute('data-maximized');maximize.setAttribute('aria-pressed',String(on));maximize.setAttribute('aria-label',on?'还原着色器编辑器':'最大化着色器编辑器');maximize.title=maximize.getAttribute('aria-label');
    if(before.width&&before.height){pose.x+=(stage.clientWidth-before.width)/2;pose.y+=(stage.clientHeight-before.height)/2;syncPose();}
    lines();
  };
  toggle.onclick=()=>{if(host.hasAttribute('data-maximized'))maximize.click();collapsed=!collapsed;try{localStorage.setItem('arachne-shader-collapsed',String(collapsed));}catch{}draw();};
  stage.addEventListener('wheel',e=>{
    if(gesture){e.preventDefault();return;}
    if(e.target.closest('input,.custom-select'))return;
    e.preventDefault();
    const r=stage.getBoundingClientRect();
    zoomAt(pose.scale*canvasWheelFactor(e.deltaY,.0015),e.clientX-r.left,e.clientY-r.top);
  },{passive:false});
  function positionNode({node,box},[x,y]){
    node.x=x;node.y=y;
    box.style.left=x+'px';box.style.top=y+'px';
  }
  function cancelGesture(){
    if(!gesture)return;
    const previous=gesture,pointer=gesture.pointer;gesture=null;marquee.hidden=true;
    previous.curves?.dispose();
    if(wireStroke(previous.kind))showError('');
    stage.removeAttribute('data-panning');
    stage.removeAttribute('data-cutting');
    connectionHint();
    if(previous.kind==='pan'){pose=previous.pose;syncPose();}
    if(pointer!==undefined&&stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
    // Restore just the transient edit. Rebuilding the graph here would
    // also end a pre-existing output preview and recreate all its controls.
    if(previous.kind==='node')for(const start of previous.starts)positionNode(start,start.position);
    if(previous.kind==='marquee')select(previous.selection,previous.selected);
    else if(previous.kind!=='pan')lines();
    sync();
  }
  function connectionHint(g){
    if(!g&&stage.hasAttribute('data-connecting'))showError('');
    stage.toggleAttribute('data-connecting',!!g);
    delete stage.dataset.linkState;
    for(const port of world.querySelectorAll('.shader-port')){
      port.toggleAttribute('data-compatible',!!g?.valid?.has(port));port.removeAttribute('data-link-target');port.removeAttribute('data-link-invalid');
    }
  }
  const endpoint=port=>({node:port.closest('.shader-node').dataset.node,port:port.dataset.port});
  function linkTargets(g){
    const ports=[...world.querySelectorAll('.shader-port')].filter(port=>port.dataset.direction===g.direction);
    const valid=materialLinkTargets(graph,g.drag,ports.map(endpoint),g.swap,g.assets);
    g.valid=new Set(ports.filter((_,index)=>valid[index]));
    connectionHint(g);
  }
  function linkTarget(e){
    // Pointer capture delivers releases over toolbars and neighbouring editors too.
    // Only clear canvas is an explicit request to detach the dragged branches.
    const hit=document.elementFromPoint(e.clientX,e.clientY);
    if(!hit||!stage.contains(hit))return {target:null,blank:false};
    const direct=hit.closest('.shader-port');
    if(direct&&world.contains(direct))return {target:direct,blank:false};
    const ports=[...world.querySelectorAll('.shader-port')];
    const index=nearestNodePort(ports.map(port=>port.getBoundingClientRect()),e.clientX,e.clientY);
    const target=ports[index]??null;
    return {target,blank:!target&&(hit===world||hit===stage)};
  }
  function previewLink(g,e){
    if(g.swap!==e.altKey){g.swap=e.altKey;linkTargets(g);}
    const {target,blank}=linkTarget(e),valid=target&&g.valid.has(target);
    const detach=blank&&g.drag.detached.length;
    if(detach&&g.canDetach===undefined){
      try{dropMaterialLink(graph,g.drag,null,false,g.assets);g.canDetach=true;}
      catch{g.canDetach=false;}
    }
    const state=valid?'valid':target?'invalid':!blank?'cancel':detach?'disconnect':'pending';
    if(stage.dataset.linkState!==state||g.hover!==target){
      stage.dataset.linkState=state;g.hover=target;
      if(valid)showError('松开连接 · '+target.getAttribute('aria-label'));
      else if(target)showError(Error('无法连接此插口 · 原连线将保留'));
      else if(!blank)showError(g.drag.detached.length?'松开取消 · 原连线将保留':'松开取消连接');
      else if(detach)showError(Error(g.canDetach?'松开将断开 '+detach+' 条连线 · Esc 取消':'此连接不可断开 · 原连线将保留'));
      else showError('拖到高亮插口 · Esc 取消');
    }
    for(const port of world.querySelectorAll('.shader-port')){port.toggleAttribute('data-link-target',port===target&&!!valid);port.toggleAttribute('data-link-invalid',port===target&&!valid);}
    const end=valid?portCenter(target.closest('.shader-node').dataset.node,target.dataset.port,g.direction):point(e);
    lines(g.kind==='output-link'?g.drag.tos.map(to=>({a:end,b:portCenter(to.node,to.port,'in')})):g.drag.from?{a:g.a,b:end}:{a:end,b:g.b});
  }
  async function saveLinks(next,source){
    if(JSON.stringify(next)===JSON.stringify(graph)){lines();return;}
    // Only a successful rewire moves focus off the previous selection.
    const owner=poseProject;
    if(await commit(next)&&source&&!disposed&&owner===poseProject&&graph?.nodes.some(n=>n.id===source))select([source]);
  }
  function cutCurves(){
    return nodeWireGeometry(wireCubics,pose.scale);
  }
  function moveCut(g,p){
    const last=g.points.at(-1);if(Math.hypot(p.x-last.x,p.y-last.y)*pose.scale<1)return;
    const reroute=g.kind==='reroute-cut';
    for(const {key,x,y} of g.curves.cut(last,p,2/pose.scale,g.cut,reroute)){
      g.cut.add(key);
      if(reroute)g.crossings.push({key,point:{x,y}});
    }
    g.points.push(p);if(g.points.length>2048)g.points.shift();lines();
  }
  function moveHint(){
    summary.textContent=gesture.insertion?'松开插入高亮连线 · Alt 仅移动 · Esc 取消':
      `移动 ${gesture.starts.length} 个节点 · Ctrl 吸附 · Esc 取消`;
  }
  function updateInsertion(altKey){
    if(!gesture.curves)return;
    const previous=gesture.insertion;
    gesture.insertion=altKey?null:nodeInsertion(gesture);
    if(!!previous!==!!gesture.insertion)moveHint();
  }
  function nodeInsertion(g){
    const {node,box}=g.starts[0],width=nodeWidth(node),height=box.offsetHeight;
    const center={x:node.x+width/2,y:node.y+height/2};
    const bounds=[node.x-5,node.y-5,node.x+width+5,node.y+height+5];
    const candidates=g.curves.nearest(center,bounds).map(wire=>wire.key);
    try{
      const link=firstMaterialInsertion(graph,node.id,candidates,read().paint.assets);
      return link?{node:node.id,link}:null;
    }catch{return null;}
  }
  function startPan(e){
    gesture={kind:'pan',pointer:e.pointerId,buttonMask:e.button===1?4:1,x:e.clientX,y:e.clientY,
      pan:[pose.x,pose.y],pose:{...pose}};
    stage.setAttribute('data-panning','');
    // MMB navigation must not blur/commit a text field or activate a node UI.
    e.preventDefault();e.stopPropagation();if(e.button===0)stage.focus();stage.setPointerCapture(e.pointerId);
  }
  function finishPan(){
    const pointer=gesture.pointer;gesture=null;stage.removeAttribute('data-panning');
    if(stage.hasPointerCapture(pointer))stage.releasePointerCapture(pointer);
    sync();
  }
  let suppressContextUntil=0,armedWire=null;
  const wireAction=kind=>kind==='mute'?'屏蔽或恢复连接':kind==='cut'?'切断连接':'添加重定向';
  function armWire(kind){
    armedWire=kind;
    stage.toggleAttribute('data-cutting',!!kind);
    showError(kind?wireAction(kind)+' · 左键划线 · Esc 或右键取消':'');
    if(kind)stage.focus();
  }
  stage.addEventListener('contextmenu',e=>{
    if(gesture&&gesture.button!==2){
      if(!e.ctrlKey||gesture.button===0)cancelGesture();
      suppressContextUntil=performance.now()+500;
    }
    if((solo&&e.ctrlKey&&e.shiftKey)||performance.now()<suppressContextUntil||gesture){
      e.preventDefault();e.stopPropagation();return;
    }
    if(!graph||e.target.closest('input,textarea,select,[contenteditable],.custom-select,.workspace-range-field'))return;
    e.preventDefault();e.stopPropagation();stage.focus({preventScroll:true});
    const node=e.target.closest('.shader-node'),items=[],at=point(e);
    if(node){
      select(selection.has(node.dataset.node)?selection:[node.dataset.node],node.dataset.node);
      if(allowed())items.push(
        {label:'复制所选节点',shortcut:'Shift D',enabled:!actions.options[1].disabled,run:cloneSelection},
        {label:'删除所选节点',shortcut:'Delete',enabled:canRemove(),run:()=>removeSelection()},
        {label:'删除并重连',shortcut:'Ctrl Delete',icon:'chain',enabled:canRemove(),run:()=>removeSelection(true)},null);
      if(allowed()&&!target?.library)items.push(...workflowItems(graph.nodes.find(n=>n.id===node.dataset.node)),null);
      items.push({label:'聚焦所选节点',icon:'focus',run:()=>frameNodes(selection)});
    }else if(allowed()){
      items.push({label:'添加',icon:'plus',shortcut:'Shift A',children:addItems(at),search:'搜索可添加的节点'},
        {label:'粘贴',icon:'paste',shortcut:'Ctrl V',run:()=>pasteSelection(at)},null);
    }
    if(!node){
      items.push({label:'查找',icon:'search',shortcut:'Ctrl F',run:()=>findNode(e)});
      if(allowed())items.push(null,
        {label:'切断连接',icon:'cut',shortcut:'Ctrl 拖动右键',run:()=>armWire('cut')},
        {label:'屏蔽连接',icon:'chain',shortcut:'Ctrl Alt 拖动右键',run:()=>armWire('mute')});
    }
    if(allowed())items.push({label:'自动排列节点',run:arrange});
    items.push({label:'全部显示',icon:'fit',shortcut:'Home',run:()=>frameNodes()});
    contextMenu.open(e,node?(selection.size>1?'已选 '+selection.size+' 个节点':node.getAttribute('aria-label')):'节点',items);
  });
  // A second mouse button does not emit pointerdown while LMB is held.
  stage.addEventListener('mousedown',e=>{if(e.button===2&&gesture&&gesture.button!==2){suppressContextUntil=performance.now()+500;cancelGesture();e.preventDefault();e.stopPropagation();}},true);
  stage.addEventListener('pointerdown',e=>{
    if(e.button===2&&gesture){suppressContextUntil=performance.now()+500;cancelGesture();e.preventDefault();e.stopPropagation();return;}
    if(e.button===2&&armedWire){armWire(null);suppressContextUntil=performance.now()+500;e.preventDefault();return;}
    const kind=e.button===0?armedWire:e.button!==2?null:e.ctrlKey?(e.altKey?'mute':'cut'):e.shiftKey&&!e.altKey?'reroute-cut':null;
    if(kind&&graph&&!gesture&&allowed()&&(armedWire||!e.target.closest('.shader-node'))){
      if(armedWire)armWire(null);
      suppressContextUntil=performance.now()+500;gesture={kind,button:e.button,pointer:e.pointerId,points:[point(e)],curves:cutCurves(),cut:new Set(),crossings:[]};
      showError(wireAction(kind)+(e.button===0?' · Esc 或右键取消':' · Esc 取消'));
      stage.dataset.cutting='';e.preventDefault();e.stopPropagation();stage.focus();stage.setPointerCapture(e.pointerId);return;
    }
    if(e.button===1&&graph&&!gesture)startPan(e);
  },true);
  stage.addEventListener('auxclick',e=>{if(e.button===1){e.preventDefault();e.stopPropagation();}},true);
  stage.addEventListener('pointerdown',e=>{
    if(!graph||gesture||e.defaultPrevented||e.target.closest('.shader-preview-exit,input,select,summary,.custom-select,.workspace-range-field,.shader-image-open,.shader-image-preview,.shader-ramp-editor'))return;
    if(e.button===0&&space){startPan(e);return;}
    if(e.button!==0||!allowed())return;
    cursor=point(e);
    const group=e.target.closest('[data-group]')?.dataset.group;
    const node=group?world.querySelector('[data-node="'+e.target.closest('[data-group]').dataset.move+'"]'):e.target.closest('.shader-node'),port=e.target.closest('.shader-port'),move=e.target.closest('[data-move]');
    if(node&&!group&&(e.ctrlKey||e.metaKey)&&e.shiftKey&&!target?.library){
      suppressContextUntil=performance.now()+500;
      e.preventDefault();stage.focus();preview(node.dataset.node);return;
    }
    if(port){
      const source=node.dataset.node;
      try{
        const output=port.dataset.direction==='out',assets=read().paint.assets;
        const drag=startMaterialLinkDrag(graph,endpoint(port),output,e.ctrlKey);
        if(e.altKey&&!output){e.preventDefault();void saveLinks(dropMaterialLink(graph,drag,null,false,assets),source);return;}
        const {kind,from,to}=drag;
        const next={kind,drag,assets,source,direction:kind==='link'?'in':'out',swap:false,start:{x:e.clientX,y:e.clientY},moved:false};
        if(from)next.a=portCenter(from.node,from.port,'out');
        if(to)next.b=portCenter(to.node,to.port,'in');
        linkTargets(next);gesture=next;
      }catch(error){showError(error);return;}
    }else if(node){
      const id=node.dataset.node;
      const ids=group?graph.nodes.filter(n=>n.ui?.group===group).map(n=>n.id):[id];
      const included=ids.every(n=>selection.has(n));
      if(e.shiftKey){
        const next=new Set(selection);
        for(const member of ids)included?next.delete(member):next.add(member);
        select(next,next.has(id)?id:null);
      }else{
        // Defer narrowing to a plain click until release. A drag of any
        // selected title must still move the entire existing selection.
        select(move&&included?selection:ids,id);
      }
      if(move&&selection.has(id)){
        const starts=graph.nodes.filter(n=>selection.has(n.id)).map(node=>({
          node,position:[node.x,node.y],box:world.querySelector(`[data-node="${node.id}"]`),
        }));
        // Like Blender's node_insert_on_link_flags_set, moving an existing
        // connected node only rearranges it, even when other inputs are free.
        const loose=starts.length===1&&!graph.links.some(link=>link.from.node===id||link.to.node===id);
        gesture={kind:'node',starts,point:cursor,curves:loose?cutCurves():null,insertion:null,
          click:e.shiftKey?null:ids,start:{x:e.clientX,y:e.clientY},moved:false};
      }
    }else gesture={kind:'marquee',start:cursor,selection,selected,initial:e.shiftKey?selection:new Set(),boxes:nodeBoxes(graph.nodes,240)};
    if(!gesture)return;
    gesture.pointer=e.pointerId;e.preventDefault();stage.focus();stage.setPointerCapture(e.pointerId);
  });
  stage.onpointermove=e=>{
    cursor=point(e);if(!gesture||gesture.pointer!==e.pointerId)return;
    if(gesture.button!==2&&(e.buttons&2)){suppressContextUntil=performance.now()+500;cancelGesture();e.preventDefault();return;}
    if(gesture.kind==='pan'){
      if(!(e.buttons&gesture.buttonMask)){finishPan();return;}
      delete pose.autoStack;
      [pose.x,pose.y]=canvasDragPan(gesture,e);syncPose();
    }
    else if(gesture.kind==='node'){
      if(!gesture.moved){
        if(Math.hypot(e.clientX-gesture.start.x,e.clientY-gesture.start.y)<=3)return;
        gesture.moved=true;showError('');controls();
      }
      const positions=dragNodePositions(gesture.starts,gesture.point,cursor,e.ctrlKey);
      gesture.starts.forEach((start,index)=>positionNode(start,positions[index]));
      updateInsertion(e.altKey);lines();
    }else if(gesture.kind==='marquee'){
      const {rect:[left,top,width,height],indices}=marqueeNodeView(gesture.boxes,gesture.start,cursor);
      marquee.hidden=false;Object.assign(marquee.style,{left:left+'px',top:top+'px',width:width+'px',height:height+'px'});
      select(new Set([...gesture.initial,...indices.map(index=>gesture.boxes[index].id)]));
    }else if(wireStroke(gesture.kind))moveCut(gesture,cursor);
    else {gesture.moved||=Math.hypot(e.clientX-gesture.start.x,e.clientY-gesture.start.y)>3;if(gesture.moved)previewLink(gesture,e);}
  };
  stage.onpointerup=e=>{
    if(!gesture||gesture.pointer!==e.pointerId)return;
    if(gesture.kind==='pan'){finishPan();return;}
    if(wireStroke(gesture.kind)&&e.button!==gesture.button||['link','reverse-link','output-link'].includes(gesture.kind)&&e.button!==0)return;
    if(wireStroke(gesture.kind))moveCut(gesture,point(e));
    const g=gesture;gesture=null;marquee.hidden=true;
    g.curves?.dispose();
    stage.removeAttribute('data-cutting');
    connectionHint();
    if(stage.hasPointerCapture(e.pointerId))stage.releasePointerCapture(e.pointerId);
    if(g.kind==='node'){
      if(!g.moved&&g.click){select(g.click,g.click[0]);return;}
      if(g.moved)controls();
      if(g.starts.some(({node,position:[x,y]})=>node.x!==x||node.y!==y)){
        try{void commit(!e.altKey&&g.insertion?insertMaterialNode(graph,g.insertion.node,g.insertion.link,read().paint.assets):graph);}catch(error){showError(error);key='';sync();}
      }
    }else if(['link','reverse-link','output-link'].includes(g.kind)){
      if(!g.moved&&Math.hypot(e.clientX-g.start.x,e.clientY-g.start.y)<=3){select([g.source]);return;}
      const {target,blank}=linkTarget(e);
      if(!target&&!blank){lines();return;}
      try{if(target&&(target.dataset.direction!==g.direction))throw Error('节点插口类型或方向不匹配');void saveLinks(dropMaterialLink(graph,g.drag,target?endpoint(target):null,e.altKey,g.assets),g.source);}catch(error){showError(error);lines();}
    }else if(wireStroke(g.kind)){
      showError('');
      suppressContextUntil=performance.now()+500;
      try{void saveLinks(g.kind==='reroute-cut'?rerouteMaterialLinks(graph,g.crossings,read().paint.assets):(g.kind==='mute'?muteMaterialWires:cutMaterialWires)(graph,g.cut,read().paint.assets));}catch(error){showError(error);lines();}
    }else if(g.kind==='marquee'&&Math.hypot(cursor.x-g.start.x,cursor.y-g.start.y)<3)select(g.initial);
  };
  stage.onpointercancel=e=>{if(gesture?.pointer===e.pointerId)cancelGesture();};
  stage.onlostpointercapture=e=>{if(e.target===stage&&gesture?.pointer===e.pointerId)cancelGesture();};
  stage.onkeydown=e=>{
    if(compositionKey(e)||e.target.closest('input,textarea,select,[contenteditable],.custom-select,.workspace-range-field,.shader-image-open,.shader-image-preview,.shader-ramp-editor'))return;
    const k=e.key.toLowerCase(),modifier=e.metaKey||e.ctrlKey;
    if(gesture&&k!=='escape'){
      e.preventDefault();e.stopPropagation();
      if(k==='alt'&&!e.repeat&&gesture.kind==='node'&&gesture.moved){updateInsertion(true);lines();}
      if(modifier&&k==='z')cancelGesture();
      return;
    }
    if(allowed()&&selection.size&&!target?.library){
      const group=graph.nodes.find(n=>n.id===selected)?.ui?.group;
      if(e.altKey&&k==='g'){if(group)editUI('ungroup');}
      else if(modifier&&k==='g')editUI('group','节点组');
      else if(modifier&&k==='j')editUI('frame','框架');
      else if(k==='tab'&&group)editUI('toggleGroup');
      else if(!modifier&&k==='h')editUI('fold');
      else if(!modifier&&k==='m')editUI('mute');
      else if(k==='f2')rename();
      else return normalKeys(e,k,modifier);
      e.preventDefault();e.stopPropagation();return;
    }
    normalKeys(e,k,modifier);
  };
  function normalKeys(e,k,modifier){
    if(k===' '){space=true;e.preventDefault();}
    if(k==='escape'){if(armedWire)armWire(null);cancelGesture();key='';sync();draft(null);e.preventDefault();}
    if(k==='delete'||k==='backspace'){removeSelection(modifier);e.preventDefault();}
    if(k==='home'){frame.click();e.preventDefault();}
    if(modifier&&!e.shiftKey&&['a','c','v','x'].includes(k)){
      editCommand({a:'selectAll',c:'copy',v:'paste',x:'cut'}[k]);e.preventDefault();
    }
    // Our existing duplicate already retains all incoming links.
    if(e.shiftKey&&!e.altKey&&k==='d'){void cloneSelection();e.preventDefault();}
    if(e.shiftKey&&!modifier&&k==='a'){openAdd(canvasAnchor(),cursor);e.preventDefault();}
    if(graph&&modifier&&!e.shiftKey&&k==='f'){findNode(canvasAnchor());e.preventDefault();}
    if(e.defaultPrevented||!modifier)e.stopPropagation();
  };
  stage.onkeyup=e=>{
    if(e.key===' ')space=false;
    if(e.key==='Alt'&&gesture?.kind==='node'&&gesture.moved){updateInsertion(false);lines();}
  };
  stage.onblur=()=>{space=false;};
  stage.addEventListener('blur',()=>{if(armedWire)armWire(null);});
  window.addEventListener('blur',()=>{space=false;if(armedWire)armWire(null);cancelGesture();},{signal});
  window.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&gesture){
      e.preventDefault();e.stopImmediatePropagation();cancelGesture();return;
    }
    if(e.key==='Escape'&&solo){
      e.preventDefault();e.stopImmediatePropagation();exitSolo();stage.focus();return;
    }
  },{capture:true,signal});
  let resize=null;
  const resizeBounds=()=>[160,Math.max(160,Math.floor(window.innerHeight*.7))];
  function resizeHeight(height){
    const [min,max]=resizeBounds();host.style.height=Math.max(min,Math.min(max,height))+'px';
    splitter.setAttribute('aria-valuemin',String(min));splitter.setAttribute('aria-valuemax',String(max));splitter.setAttribute('aria-valuenow',String(host.offsetHeight));
  }
  function rememberHeight(){try{localStorage.setItem('arachne-shader-height',String(host.offsetHeight));}catch{}}
  splitter.onpointerdown=e=>{if(e.button)return;resize={pointer:e.pointerId,y:e.clientY,h:host.offsetHeight};splitter.setPointerCapture(e.pointerId);e.preventDefault();};
  splitter.onpointermove=e=>{if(resize)resizeHeight(resize.h+resize.y-e.clientY);};
  splitter.onpointerup=e=>{if(!resize)return;resize=null;rememberHeight();if(splitter.hasPointerCapture(e.pointerId))splitter.releasePointerCapture(e.pointerId);};
  function cancelResize(){if(!resize)return;const initial=resize;resize=null;resizeHeight(initial.h);if(splitter.hasPointerCapture(initial.pointer))splitter.releasePointerCapture(initial.pointer);}
  splitter.onpointercancel=cancelResize;splitter.onlostpointercapture=cancelResize;
  splitter.ondblclick=()=>{resizeHeight(310);rememberHeight();};
  splitter.onkeydown=e=>{
    if(e.key==='Escape'&&resize){cancelResize();e.preventDefault();e.stopPropagation();return;}
    const [min,max]=resizeBounds(),target={ArrowUp:host.offsetHeight+24,ArrowDown:host.offsetHeight-24,Home:min,End:max}[e.key];
    if(target===undefined)return;e.preventDefault();e.stopPropagation();resizeHeight(target);rememberHeight();
  };
  const observer=new ResizeObserver(()=>{
    if(pose.autoStack&&!gesture)frameNodes(null,true);
    lines();
  });
  observer.observe(stage);
  return {sync,editCommand,frameAll:()=>frameNodes(),getViewState:()=>({pose:{...pose},collapsed}),dispose(){cancelAnimationFrame(queuedFrame);exitSolo();contextMenu.dispose();addMenu.dispose();rememberPose();cancelGesture();cancelResize();sourceFields?.dispose?.();disposed=true;lifecycle.abort();clearTimeout(poseTimer);observer.disconnect();host.replaceChildren();},isEditing:()=>!!gesture||writing};
}
