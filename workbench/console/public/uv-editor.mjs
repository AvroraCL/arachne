import {packSelection,unpackSelection} from './model-selection-history.mjs';
import {actionHints} from './action-hints.mjs';
import {preferenceDefaults} from './paint-preferences.mjs';
import {uvChannelState} from './uv-channel-state.mjs';
import {watchUVPins,pinnedCharts} from './uv-pins.mjs';
import {validUVVertex,textureLayout,tileSize,tileMap} from './texture-layout.mjs';
import {atlasTiles} from './uv-atlas-tiles.mjs';
import {drawingSelectionMenu} from './uv-drawing-pages.mjs';
import {chartTile} from './uv-stitch.mjs';
import {selectionPage,editScope} from './uv-edit-scope.mjs';
import {tilePaintBindings,insideTile} from './uv-tile-paint.mjs';
import {layoutEdges,pixelGrids,navigationPages,pageIslands,centeredPage,pagePosition,pageDimensions,pixelReadout,tileOrigin} from './uv-page-navigation.mjs';
import {uvTexturePages} from './uv-texture-pages.mjs';
import {createEditorSidebar} from './editor-sidebar.mjs';
import {createUVSidebar} from './uv-sidebar.mjs';
import {chromeButton,createContextActions,setShortcutHints} from './area-chrome.mjs';
import {uvTopology,restoreUVSelection,pickUV,pickUVStack,pickUVIsland,uvBounds,uvTransform,readLinkedUV,pairedUVSelection,modelSelectionFromUV} from './uv-topology.mjs';
import {drawUVOverlay,disposeUVOverlay} from './uv-overlay.mjs';
import {createStitchSearch} from './uv-stitch-search.mjs';
import {showUVStitch} from './uv-stitch-dialog.mjs';
import {showUVRelax} from './uv-relax-dialog.mjs';
import {showUVAtlas} from './uv-atlas-dialog.mjs';
import {markLimit} from './marking-layer.mjs';
import {markingLabel,markingRegions} from './uv-marking.mjs';
import {showArrangeDialog} from './arrange-dialog.mjs';
import {createUVInspection} from './uv-inspection.mjs';
import {registerEditorCommands} from './editor-commands.mjs';

// One acknowledged UV write per workspace. Other UV editors keep their own
// selections and only remap them across this exact source transition.
const uvWrites=new WeakMap();
const modelStamp=doc=>{
  const file=doc?.source.reviewSource;
  return [doc?.id,file,doc?.source.files?.[file]];
};
const layoutKey=(doc,name,set)=>JSON.stringify([...modelStamp(doc),name,set]);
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

export function createUVEditor({ctx,bridge,stage,canvas,toolbar,footer,hints,signal,material,followMaterial,view,setView,handHeld,showTiles,resolution}){
  const {project,state}=ctx;
  const options={overlay:true,grid:false,wire:true,image:true,tools:true,panel:false,snap:false,link:false,cursorPivot:false,
    tab:0,pixelUnits:false,fixedGrid:false,divisions:16,opacity:72,wireOpacity:55,keepPaint:false,...state.uvOptions};
  let mode=modes[state.uvMode]?state.uvMode:3,tool='box',mesh=null,sourceKey='',generation=0;
  let selected=new Set(),vertices=new Set(),pointer=null,drag=null,transform=null,pending=false;
  let message='',frame=0,sceneSelection='',lastFollow='',sendingSelection=false,restore=null,faceHighlight=false;
  const cursor=state.uvCursor?.slice()??[0,1],menus=[],overlay=make('canvas','uv-lines');
  overlay.setAttribute('aria-hidden','true');stage.classList.add('uv-stage');
  const rail=make('div','uv-tool-rail'),tools=make('div','uv-tool-buttons');
  const navigation=make('div','uv-nav');
  const notice=make('div','uv-notice'),summary=make('span','uv-count');
  const coordinates=make('span','uv-coordinates');
  footer.prepend(summary);footer.append(coordinates);
  rail.append(tools);stage.append(overlay,rail,navigation,notice);
  const start=make('div','uv-header-group'),switches=make('div','uv-modes'),end=make('div','uv-header-group');
  toolbar.classList.add('uv-toolbar');toolbar.prepend(start);toolbar.append(end);
  const focus=()=>stage.focus({preventScroll:true});
  function toggle(key){
    options[key]=!options[key];
    if(key==='keepPaint')confirmedPage=null;
    if(key==='pinImage'&&!options.pinImage)followMaterial?.(project.document?.source.material);
    if((key==='link'&&options.link)||(key==='pinImage'&&!options.pinImage)){sceneSelection=lastFollow='';readScene();}
    refresh();ctx.onChange();
    if(key==='panel'&&options.panel)frameSidebar.focus();
    else focus();
  }
  const toggles=[];
  function toggleButton(parent,label,icon,key,hint){
    const b=button(label,icon,()=>toggle(key),hint);parent.append(b);toggles.push([b,key]);return b;
  }
  toggleButton(start,'同步选择','chain','link').title='同步三维与 UV 选择 · 物体模式同步物体，编辑模式同步顶点、边和面';
  start.append(switches);
  const modeIcons=['vertexSelect','edgeSelect','faceSelect','uv'];
  const chooseMode=i=>{changeMode(i);focus();};
  const modeButtons=modeIcons.map((icon,i)=>{
    const b=button('UV '+modes[i]+'选择',icon,()=>chooseMode(i),i+1);
    switches.append(b);return b;
  });
  function menu(label,items,cls='uv-main-menu'){
    const list=createContextActions(label,ctx.error);menus.push(list);
    const b=button(label,null,event=>list.open(event,null,items(),{trigger:b}));
    list.bindTrigger(b);b.classList.add(cls);start.append(b);return b;
  }
  const layout=()=>textureLayout(project.document,material());
  const dimensions=n=>pageDimensions(layout(),n,[resolution(),resolution(1)]);
  const pages=()=>navigationPages(mesh,layout());
  const fit=()=>setView(...pagePosition(pages(),view(),aspect()));
  const aspect=()=>resolution(1)/resolution();
  const drawTiles=uvTexturePages(signal,schedule);
  function showPage(n,actual=false){
    setView(...pagePosition([n],view(),aspect(),actual?dimensions(n)[0]:0));
  }
  const actual=()=>{
    const n=centeredPage(view());
    showPage(n&&pages().includes(n)?n:currentPage()??1001,true);
  };
  function pageStatus(){
    const page=centeredPage(view());
    const tile=layout().tiles.find(t=>t.number===page);
    if(tile&&(page>1001||tile.size))return {page,size:dimensions(page)[0]};
  }
  function pageMenu(){
    const tiles=pages();
    if(tiles.length===1)return [];
    const current=centeredPage(view());
    return [{label:'定位瓦片',icon:'grid',search:tiles.length>12?'搜索瓦片编号':undefined,
      children:tiles.map(n=>command('UDIM '+n,()=>showPage(n),dimensions(n).join(' × '),true,n===current?'eye':undefined))}];
  }
  function selectPage(page){
    if(!mesh||pending||drag||transform)return;
    const ids=pageIslands(mesh,page);
    if(!ids.length){message='瓦片 '+page+' 内没有完整的 UV 岛';refresh();return;}
    mode=3;options.overlay=true;setSelection(ids);ctx.onChange();focus();
  }
  function frameSelection(){
    if(!vertices.size)return;
    const {center:[x,y],width,height}=uvBounds(mesh.points,vertices);
    const {extent,width:w,height:h}=view();
    // Center on the exposed canvas only when explicitly framing a selection.
    // Opening the floating sidebar itself must never move the image.
    const covered=options.panel?frameSidebar.panel.offsetWidth:0;
    const usable=Math.max(1,w-covered);
    const zoom=Math.min(40,.84*Math.min(Math.max(usable-88,usable*.7)/(extent*Math.max(.001,width)),
      Math.max(h-40,h*.7)/(extent*aspect()*Math.max(.001,height))));
    setView(zoom,[(.5-x)*extent*zoom-covered/2,(.5-y)*extent*zoom*aspect()]);
  }
  function zoomBy(factor){
    const {zoom,pan}=view(),next=Math.min(40,Math.max(.03,zoom*factor));
    setView(next,pan.map(v=>v*next/zoom));
  }
  const check=(label,key,shortcut)=>command(label,()=>toggle(key),shortcut,true,options[key]?'eye':'hidden');
  const heatmaps=[['stretch','显示拉伸'],['density','显示相对密度'],['minimum','显示细节密度']];
  const viewItems=()=>[command('适应全部',fit,'Home',true,'fit'),command('聚焦所选',frameSelection,'F',!!vertices.size,'focus'),
    command('实际大小',actual,'100%'),...pageMenu(),null,check('工具栏','tools','T'),check('侧栏','panel','N'),
    check('显示网格','grid'),check('显示贴图','image'),check('固定当前贴图','pinImage'),check('显示内部边','wire'),check('显示 UV','overlay','Shift Z'),null,
    command('检查 UV',showInspection,'',!!mesh,'uv'),
    ...heatmaps.map(([key,label])=>
      command(label,()=>inspection.toggle(inspection.active()===key?'off':key),'',!!mesh,inspection.active()===key?'eye':'hidden'))];
  function showInspection(){
    options.panel=true;options.tab=3;options.compact=false;
    refresh();ctx.onChange();focus();
  }
  function selectSeam(action){
    if(!mesh||pending||transform||drag)return;
    const paired=action==='extend'||action==='other';
    if(paired&&(mode!==1||!selected.size))return;
    try{
      const ids=pairedUVSelection(mesh,selected,action);
      if(!ids.length){
        message=paired?'选中的边没有可配对的 UV 接缝':action==='all'?'没有可配对的 UV 接缝':'没有未配对的 UV 边界';
        refresh();return;
      }
      mode=1;options.overlay=true;setSelection(ids);
      if(paired&&selected.size)frameSelection();
      ctx.onChange();focus();
    }catch(error){ctx.error(error);}
  }
  function selectionItems(){
    const available=!!mesh&&!pending&&!drag&&!transform;
    const edge=available&&mode===1&&!!selected.size;
    const page=available&&centeredPage(view()),tiles=page&&pages();
    const inPage=tiles&&tiles.length>1&&tiles.includes(page)?
      [command('选择瓦片 '+page+' 内的岛',()=>selectPage(page),'',true,'uv')]:[];
    return [command('全选',()=>selectAll(true),'A',!!mesh),command('取消选择',()=>selectAll(false),'Alt A',!!selected.size),
      command('反选',invert,'Ctrl I',!!mesh),...inPage,null,command('选择相连 UV',linked,'Ctrl L',!!selected.size),
      command('选择全部 UV 接缝',()=>selectSeam('all'),'',available),
      command('选择未配对边界',()=>selectSeam('unpaired'),'',available),
      command('定位下一处可缝合接缝',()=>findStitch(1),'Alt V',available),
      command('定位上一处可缝合接缝',()=>findStitch(-1),'Alt Shift V',available),
      command('切换到接缝另一侧',()=>selectSeam('other'),'Alt L',edge),
      command('扩选接缝两侧',()=>selectSeam('extend'),'Alt Shift L',edge),
      command('选择固定点',selectPins,'Shift P',!!mesh&&!!pins.size&&!pending,'pin'),
      command('从三维视图读取选区',()=>readScene(true),'',!!project.scene),null,...inspection.items()];
  }
  const atlasSettings={margin:8,angle:60,rotate:true,...state.uvAtlas};
  const selectedEdgeIslands=()=>new Set([...selected].map(i=>mesh.edges[i].island));
  let atlasTransfer;
  function atlas(method,repairIsland,joint=false){
    if(!mesh||drag||transform||pending)return;
    const origin=project.origin(),{layout,triangles}=mesh;
    const repair=repairIsland!==undefined;
    let originalArea=0;
    const edgeIslands=mode===1?selectedEdgeIslands():null;
    let offset=0;
    const picked=layout.map(part=>{
      const local=new Set();
      for(const id of part.islands){
        const triangle=triangles[offset++];
        if(repair){
          if(triangle.island===repairIsland){
            local.add(id);
            const [a,b,c]=triangle.ids.map(index=>mesh.points[index]);
            originalArea+=Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))/2;
          }
          continue;
        }
        // A selected edge belongs to one island, even if one endpoint touches
        // a stationary neighbor. Only vertex selection can span that contact.
        if(mode===3?selected.has(triangle.island):mode===2?selected.has(triangle.face):
          mode===1?edgeIslands.has(triangle.island):triangle.ids.some(v=>vertices.has(v)))local.add(id);
      }
      return [...local];
    });
    const count=picked.reduce((n,ids)=>n+ids.length,0);
    const set=uvSet,before=mesh,snapshot=pins,size=[resolution(),resolution(1)];
    if(repair&&count!==1)return;
    if(joint&&(count<2||count>=mesh.groups[3].length))return;
    const settings=repair||joint?{...atlasSettings,correct:true,normalize:false,keepSize:false}:atlasSettings;
    const tileDimensions=number=>{
      const layout=textureLayout(project.document,material());
      if(!number||number===1001&&!layout.tiles.some(t=>t.number===1001&&t.size))return size;
      const n=tileSize(layout,number);
      return [n,n];
    };
    const paintedTiles=new Map();
    if(!set)for(const tile of textureLayout(project.document,material()).tiles){
      if(tilePaintBindings(tile).length)paintedTiles.set(tile.number,tile);
    }
    showUVAtlas({method,material:material(),linked:options.link,size,settings,focus,signal,layout,set,repair,joint,originalArea,
      tiles:atlasTiles(before),tileDimensions,paintedTiles,
      selection:repair||count&&count<mesh.groups[3].length?picked:null,count,protectedCharts:pinnedCharts(before),
      async request(operation,preview,protect){
        if(mesh!==before||pins!==snapshot||resolution()!==size[0]||resolution(1)!==size[1]||
          tileDimensions(operation.tile).some((n,i)=>n!==operation.size[i]))
          throw Error('UV、贴图尺寸或固定点已变化，请重新打开布局预览');
        if(!preview&&protect)atlasTransfer={before,pins:snapshot,origin,set,material:operation.material};
        try{
          const next={...operation,set};
          return preview?await bridge.editMesh(origin,{operation:next,preview}):await writeUV(origin,next);
        }
        catch(error){if(!preview)atlasTransfer=null;throw error;}
      },
      applied:tile=>{
        options.overlay=true;
        showPage(tile??1001);
        refresh();
      }
    });
  }
  let readingPaint=false;
  async function marking(){
    if(!mesh||pending||transform||drag||bridge.busy()||readingPaint)return;
    const origin=project.origin(),slot=material(),before=mesh,selection=selected;
    try{
      if(mode===3&&selected.size>markLimit)throw Error('一次最多选择 '+markLimit+' 个 UV 岛');
      let paint;
      if(uvSet&&vertices.size){
        readingPaint=true;
        const result=await bridge.editMesh(origin,{preview:true,uvMaterial:slot,uvSet:0,uvEncoding:'uvLayout32'});
        if(signal.aborted)return;
        if(mesh!==before||selected!==selection||pending||transform||drag||project.document?.id!==origin.id||
          project.document.revision!==origin.revision||slot!==material()||result.set!==0||!result.layout)
          throw Error('工程或 UV 选区已变化，请重新创建图形');
        paint=result.layout;
      }
      bridge.openMarking({slot,regions:markingRegions(mesh,mode,selected,vertices,paint)});
    }catch(e){
      // Keep selection errors in the originating editor. A late read must
      // never replace feedback for a new selection or an active transform.
      if(!signal.aborted&&mesh===before&&selected===selection&&!pending&&!transform&&!drag){
        message=e.message;refresh();
      }
    }finally{readingPaint=false;}
  }
  let uvSet=0,sets=[0],channelScope,channelStamp;
  const channels=uvChannelState(state.uvChannel);
  function chooseChannel(set){
    uvSet=set;channels.choose(channelScope,set);
    sync();ctx.onChange();
  }
  // Paint transfer is only defined on TEXCOORD_0. Keep the user's choice
  // when switching channels without constraining a secondary UV set.
  const keepPaint=()=>uvSet===0&&!!options.keepPaint;
  let pageCache,confirmedPage;
  function currentPage(){
    if(!mesh||!vertices.size)return;
    if(pageCache?.vertices!==vertices||pageCache.mesh!==mesh)
      pageCache={vertices,mesh,page:selectionPage(mesh,vertices)};
    return pageCache.page;
  }
  function pagePixels(){
    const page=currentPage();
    if(page>1001){
      const layout=textureLayout(project.document,material());
      if(layout.tiles.some(t=>t.number===page))return {tile:page,side:tileSize(layout,page)};
    }
    return {};
  }
  function scopeForEdit(source){
    let page=currentPage();
    if(!uvSet&&source)page=selectionPage(mesh,source);
    else if(!vertices.size&&keepPaint())page=selectionPage(mesh,vertices);
    const layout=textureLayout(project.document,material());
    try{
      const scope=editScope(layout,page,[resolution(),resolution(1)],keepPaint());
      return {...scope,material:material(),set:uvSet,page};
    }catch(e){message=e.message;refresh();}
  }
  function checkScope(scope,preview=false){
    const {operation,material:name,set,page,size}=scope;
    const layout=textureLayout(project.document,material());
    const side=page>1001&&layout.tiles.some(t=>t.number===page)&&tileSize(layout,page);
    if(name!==material()||set!==uvSet||keepPaint()!==!!(operation.keepPaint||operation.transferTile)||
      size.some((n,i)=>n!==(side||resolution(i))))throw Error('材质、贴图尺寸或保持涂装设置已改变，请重新预览');
    if(preview||!operation.transferTile)return;
    const key=JSON.stringify([project.origin().id,name,page]);
    if(confirmedPage===key)return;
    if(!confirm('仅转移瓦片 '+page+' 的独立贴图和蒙版。共享涂装不会随动，可能错位。继续吗？'))
      throw Error('已取消 UV 修改');
    confirmedPage=key;
  }
  const historyLimit=()=>bridge.preferences?.()?.historyLimit??preferenceDefaults.historyLimit;
  let pins=new Set();
  const pinStore=watchUVPins(signal,(restored,note)=>{
    if(!mesh)return;
    mesh.pins=pins=restored;
    if(!transform&&!drag&&!pending)message=note;
    refresh();
  },historyLimit);
  function pin(flag,all=false){
    if(!mesh||pending||transform||drag||!all&&!vertices.size)return;
    // Previews and seam-search results retain the previous pin snapshot.
    // Never mutate that snapshot in place when editing the local view.
    mesh.pins=pins=all?new Set():new Set(pins);
    if(!all){
      for(const id of vertices)if(flag)pins.add(id);else pins.delete(id);
    }
    message=pinStore.save(pins);
    refresh();
  }
  function selectPins(){
    if(!mesh||pending||transform||drag||!pins.size)return;
    // Shift+P adds pinned vertices. Selections from other modes contain
    // edge, face or island IDs, so keep the existing switch to pinned points.
    const ids=mode===0?[...selected,...pins]:pins;
    if(mode!==0){mode=0;ctx.onChange();}
    setSelection(ids);
  }
  const stitchSearch=createStitchSearch(signal);
  const searching='正在查找可原地缝合的接缝…';
  let searchVersion=0;
  async function findStitch(direction){
    if(!mesh||pending||drag||transform||bridge.busy()||message===searching)return;
    const before=mesh,snapshot=pins,selection=selected,size=[resolution(),resolution(1)],paint=keepPaint();
    const version=++searchVersion;
    message=searching;refresh();
    try{
      const independent=paint?textureLayout(project.document,material()).tiles.filter(t=>tilePaintBindings(t).length).map(t=>t.number):[];
      const scene=project.scene;
      if(unavailableSync(scene))return;
      const owners=options.link&&scene?.mode==='edit'?new Set(scene.selectedIds):null;
      const result=await stitchSearch.find(before,size,paint,independent,owners);
      if(!result||version!==searchVersion||signal.aborted||mesh!==before||pins!==snapshot||selected!==selection||drag||pending||transform||
        size.some((px,i)=>px!==resolution(i))||paint!==keepPaint()||message!==searching)return;
      const {hits,complete}=result;
      if(!hits.length){
        message=complete?'当前没有可原地缝合的同瓦片接缝':'仅检查了部分接缝，尚未找到可原地缝合的位置';
        return;
      }
      const at=mode===1&&selected.size===1?hits.findIndex(([id])=>selected.has(id)):-1;
      const next=at<0?(direction>0?0:hits.length-1):(at+hits.length+direction)%hits.length;
      const [id,ratio]=hits[next];
      mode=1;options.overlay=true;setSelection([id]);ctx.onChange();focus();
      if(selected.has(id)){
        frameSelection();
        message=(complete?'':'部分结果　')+(next+1)+' / '+hits.length+'　密度 '+(100*ratio).toFixed(1)+'%　V 预览缝合　Alt V 下一处';
      }
    }catch(e){if(!signal.aborted)ctx.error(e);}
    finally{if(version===searchVersion&&message===searching)message='';if(!signal.aborted)refresh();}
  }
  function writeUV(origin,operation){
    const prior=restore,before=modelStamp(project.document);
    return bridge.editMesh(origin,{operation},doc=>{
      project.scene?.retainUVSelection?.(origin,doc);
      if(doc.id===origin.id&&doc.revision===origin.revision+1){
        if(prior)prior.target=layoutKey(doc,prior.name,prior.uvSet);
        if(operation.type==='uvCopy'&&prior){
          // Both directions include the exact material, source layout and
          // destination file. An unrelated edit must not switch channels.
          remember(historyChannels,copyKey(prior.source,doc,prior.name),operation.set);
          remember(historyChannels,copyKey(prior.target,project.document,prior.name),operation.from);
        }
        uvWrites.set(project,{before,after:modelStamp(doc),revision:doc.revision});
      }
    });
  }
  function stitch(){
    if(!mesh||pending||drag||transform||bridge.busy())return;
    if(mode!==1||!selected.size){message='请先在边模式选择一条 UV 接缝';refresh();return;}
    const before=mesh,origin=project.origin(),snapshot=pins;
    const scope=scopeForEdit(mesh.groups[3][mesh.edges[selected.values().next().value].island]);
    if(!scope)return;
    const operation={type:'uvEdit',material:scope.material,set:uvSet,...scope.operation};
    try{
      showUVStitch({mesh,ids:[...selected],size:scope.size,signal,focus,...operation,
        async commit(changes){
          const current=project.origin();
          if(current.id!==origin.id||current.revision!==origin.revision||mesh!==before||snapshot!==pins)
            throw Error('工程或固定点已变化，请重新预览缝合');
          checkScope(scope);
          restore={mesh,ids:[...selected],mode,uvSet,name:material()};pending=true;refresh();
          if(pins.size)atlasTransfer={before,pins:snapshot,origin,set:uvSet,material:operation.material};
          try{await writeUV(origin,{...operation,changes});}
          catch(e){atlasTransfer=null;throw e;}
          finally{pending=false;restore=null;if(!signal.aborted)refresh();}
        }
      });
    }catch(e){ctx.error(e);}
  }
  function relax(){
    if(!mesh||pending||drag||transform||bridge.busy())return;
    const before=mesh,origin=project.origin(),snapshot=pins,scope=scopeForEdit();
    if(!scope)return;
    const operation={type:'uvRelax',material:scope.material,set:uvSet,selected:[...vertices],pins:[...pins],...scope.operation};
    showUVRelax({material:operation.material,set:uvSet,tile:operation.tile,layout:mesh.layout,size:scope.size,selected:vertices.size,signal,focus,
      preview:()=>bridge.editMesh(origin,{operation,preview:true,uvSize:scope.size,uvAdaptive:true}),
      async commit(changes){
        const current=project.origin();
        if(current.id!==origin.id||current.revision!==origin.revision||mesh!==before||snapshot!==pins)
          throw Error('工程或固定点已变化，请重新预览松弛');
        checkScope(scope);
        restore={mesh,ids:[...selected],mode,uvSet,name:material()};pending=true;refresh();
        try{
          await writeUV(origin,{type:'uvEdit',set:uvSet,material:operation.material,changes,...scope.operation});
        }finally{pending=false;restore=null;if(!signal.aborted)refresh();}
      }
    });
  }
  async function copySet(){
    const set=sets.length;
    restore={mesh,ids:[...selected],mode,uvSet:set,name:material(),source:sourceKey};pending=true;refresh();
    try{
      const operation={type:'uvCopy',set,from:uvSet,material:material()};
      await writeUV(project.origin(),operation);
      if(!signal.aborted&&restore.target===layoutKey(project.document,material(),set))chooseChannel(set);
    }catch(e){ctx.error(e);}
    finally{pending=false;restore=null;if(!signal.aborted)refresh();}
  }
  let exporting=false;
  function exportMenu(){
    const tiles=pages(),enabled=!!mesh&&!pending&&!transform&&!drag&&!exporting;
    async function output(page,format,scope){
      if(!mesh||pending||transform||drag||exporting)return;
      const before=mesh,name=material(),version=mesh.positionVersion;
      const origin=project.origin();
      exporting=true;
      try{
        const {exportLayouts}=await import('./uv-layout-export.mjs');
        await exportLayouts({mesh:before,name,layout:layout(),base:[resolution(),resolution(1)],page,scope,format,single:tiles.length===1,
          check(){
            signal.throwIfAborted();
            const current=project.origin();
            if(scope&&(selected!==scope.ids||mode!==scope.mode))throw Error('UV 选区已改变，请重新导出');
            if(mesh!==before||material()!==name||version!==mesh.positionVersion||origin.id!==current.id||origin.revision!==current.revision)
              throw Error('UV 数据已改变，请重新导出');
          },progress(n,i,total){message='正在导出 UV '+n+'　'+i+' / '+total;refresh();}
        });
      }catch(e){if(!signal.aborted)ctx.error(e);}
      finally{exporting=false;if(!signal.aborted&&message.startsWith('正在导出 UV ')){message='';refresh();}}
    }
    const createBoard=async(page,selection=false,target=null)=>{
      if(!mesh||pending||transform||drag||exporting||bridge.busy())return;
      const targets=(Array.isArray(page)?page:[page]).map(n=>({page:n,size:dimensions(n)}));
      if(targets.length>1){
        const list=targets.map(t=>'UDIM '+t.page+'　'+t.size.join(' × ')).join('\n');
        if(!confirm('按以下 '+targets.length+' 张瓦片新建透明画板并分别保存选区？可一步撤销。\n\n'+list))return;
      }
      if(!target&&bridge.confirmUVBoard?.()===false)return;
      const origin=project.origin(),before=mesh,slot=material(),set=uvSet;
      const scope={slot,set,mode,ids:selected},version=mesh.positionVersion;
      pending=true;
      try{
        const {rememberBoardGuide,openWithWire}=await import('./uv-drawing-board.mjs');
        const {boardUVReference,wireSignature}=await import('./uv-drawing-reference.mjs');
        const {drawingSelectionPlan,uvSelectionCommand,confirmUVMask:allowMask,captureUVFaces}=await import('./uv-drawing-selection.mjs');
        if(signal.aborted)return;
        const check=()=>{
          if(before!==mesh||version!==mesh.positionVersion||slot!==material()||set!==uvSet||
              selection&&(mode!==scope.mode||scope.ids!==selected)||project.document?.id!==origin.id||
              project.document.revision!==origin.revision||targets.some(t=>dimensions(t.page).some((n,i)=>n!==t.size[i])))
            throw Error('UV 数据已改变，请重试');
        };
        check();
        if(target){
          const image=project.document.paint.imageDocuments?.[target];
          if(!image)throw Error('目标画板已改变');
          const op=uvSelectionCommand(mesh,{...scope,page},target,image,allowMask);
          if(!op)return;
          await project.commands([op],origin);
          message='已保存至「'+image.name+'」的已存选区：'+op.patch.name;
          return;
        }
        const occupied=tiles.length===1?new Set([1001]):new Set();
        const edges=tiles.length===1?new Map([[1001,mesh.edges]]):
          layoutEdges(mesh,targets.length===1?page:undefined,mesh.edges,occupied);
        const plan=drawingSelectionPlan(project.document,mesh,scope,targets,edges,{selection,allowMask});
        if(!plan)return;
        const faces=selection?captureUVFaces(mesh,scope):undefined;
        for(const {prefs} of plan.boards){
          if(faces)prefs.faces=faces;
          const wire=await wireSignature(mesh,edges.get(prefs.page),signal);
          if(signal.aborted)return;
          check();
          prefs.anchor=boardUVReference(project.document,prefs,wire);
        }
        await project.commands(plan.operations,origin);
        let persistent=true;
        for(const entry of plan.boards)
          if(!rememberBoardGuide(JSON.stringify([origin.id,entry.documentId]),entry.prefs))persistent=false;
        if(signal.aborted||project.document?.id!==origin.id)return;
        pending=false;
        const {documentId,layerId,selectionName,prefs}=plan.boards[0];
        const board=project.document.paint.imageDocuments?.[documentId];
        openWithWire(board,{id:origin.id,revision:origin.revision+1,documentId,slot,set,sets,
          page:prefs.page,pages:tiles.filter(n=>occupied.has(n)),size:targets[0].size,
          mesh:before,version,lines:edges.get(prefs.page),wire:prefs.anchor.wire
        },()=>bridge.openImage(documentId,layerId,{uvBoard:true,selectionName}));
        if(!persistent)ctx.error(Error('已创建画板，本机存储不足，UV 参考设置仅在当前窗口生效'));
      }finally{pending=false;if(!signal.aborted)refresh();}
    };
    const board=command('按 UV 新建画板',()=>createBoard(1001),tiles.length===1?dimensions(1001).join(' × '):'',enabled,'image');
    board.title='按贴图尺寸新建透明画板，参考线仅供查看，不修改材质';
    if(tiles.length>1)board.children=tiles.map(n=>command('UDIM '+n,()=>createBoard(n),dimensions(n).join(' × '),enabled));
    const formats=['png','svg'];
    const items=formats.map(format=>{
      const item=command('导出 UV 布局 '+format.toUpperCase(),()=>output(1001,format),'',enabled,'download');
      if(tiles.length>1){
        item.children=[command('全部有线稿的瓦片 (.zip)',()=>output(undefined,format),'',enabled,'download'),null,
          ...tiles.map(n=>command('UDIM '+n,()=>output(n,format),dimensions(n).join(' × '),enabled))];
      }
      return item;
    });
    const canExport=enabled&&selected.size>(mode===0?1:0);
    const children=[];
    for(const format of formats){
      if(children.length)children.push(null);
      for(const outline of mode>=2?[false,true]:[false]){
        const label=(outline?'仅轮廓 ':'线稿 ')+format.toUpperCase();
        children.push(command(label,()=>output(undefined,format,{mode,ids:selected,outline}),'',canExport,'download'));
      }
    }
    const selection=drawingSelectionMenu({mesh,mode,selected,tiles,dimensions,enabled,createBoard,
      documents:project.document?.paint?.imageDocuments});
    return [board,selection,...items,{label:'导出所选 UV',icon:'download',enabled:canExport,children}];
  }
  function editItems(){
    const enabled=!!vertices.size&&!pending;
    const available=!!mesh&&!pending&&!transform&&!drag;
    return [...sets.map(i=>command('UV '+(i+1)+(i?'':'（涂装）'),()=>chooseChannel(i),'',available,i===uvSet?'eye':'uv')),
      command('复制为新 UV 通道',copySet,'',available&&sets.length<8),null,
      command('固定所选顶点',()=>pin(true),'P',available&&enabled,'pin'),
      command('取消固定所选',()=>pin(false),'Alt P',available&&enabled&&!!pins.size),
      command('清除固定点',()=>pin(false,true),'',available&&!!pins.size),
      command('缝合 UV 岛',stitch,'V',available&&mode===1&&enabled&&selected.size<=2),
      command('松弛 UV',relax,'',available),null,
      command('自动展开',()=>atlas('unwrap'),'U',available,'uv'),
      command('自动打包',()=>atlas('pack'),'Ctrl P',available,'grid'),null,
      command('移动',()=>beginTransform('move'),'G',enabled,'move'),command('旋转',()=>beginTransform('rotate'),'R',enabled,'rotate'),
      command('缩放',()=>beginTransform('scale'),'S',enabled,'scale'),null,
      command('顺时针旋转 90°',()=>apply([0,0],Math.PI/2),'',enabled,'rotate'),
      command('沿 U 镜像',()=>apply([0,0],0,-1,1),'',enabled,'mirrorView'),
      command('沿 V 镜像',()=>apply([0,0],0,1,-1),'',enabled,'mirrorView'),
      command('对齐与分布',arrange,'Shift W',enabled,'centerX'),
      uvSet===0?check('移动 UV 时保持涂装','keepPaint'):null,
      null,check('使用二维游标作为变换中心','cursorPivot'),check('吸附到像素','snap'),
      command('游标到所选',()=>{cursor.splice(0,2,...uvBounds(mesh.points,vertices).center);refresh();ctx.onChange();},'',enabled),
      command('游标到原点',()=>{cursor.splice(0,2,0,1);refresh();ctx.onChange();}),null,
      command(markingLabel(vertices.size,uvSet),marking,'',available,'marking'),
      ...exportMenu()];
  }
  const modeItems=()=>[...modes.map((name,i)=>command('UV '+name+'选择',()=>chooseMode(i),
    String(i+1),true,modeIcons[i])),null,check('同步选择','link')];
  const modeMenu=menu('UV 选择模式',modeItems,'uv-mode-menu');
  menu('视图',viewItems);menu('选择',selectionItems);menu('UV',editItems);
  const compact=menu('UV 菜单',()=>[
    {label:'视图',icon:'eye',children:viewItems()},
    {label:'选择',icon:'boxTool',children:selectionItems()},
    ...(!modeMenu.getClientRects().length&&!switches.getClientRects().length?
      [{label:'选择模式',icon:modeIcons[mode],children:modeItems()}]:[]),
    null,...editItems()
  ],'uv-compact-menu');
  compact.textContent='UV';compact.setAttribute('aria-label','UV 菜单');compact.title='视图、选择与 UV 操作';
  registerEditorCommands(ctx,signal,focus,()=>pending||transform||drag?[]:[
    ['UV',editItems()],['UV 选择',selectionItems()],['UV 视图',[
      command('检查 UV',showInspection,'',!!mesh),command('适应全部',fit,'Home'),command('聚焦所选',frameSelection,'F',!!vertices.size),
      ...heatmaps.map(([key,label])=>command(label,()=>inspection.toggle(key),'',!!mesh)),
      command('关闭 UV 热图',()=>inspection.toggle('off'),'',inspection.active()!=='off')
    ]]
  ]);
  const context=createContextActions('UV 操作',ctx.error);menus.push(context);
  const pinImage=toggleButton(toolbar,'固定当前贴图','pin','pinImage');
  pinImage.classList.add('uv-pin-image');
  pinImage.title='固定当前贴图，切换活动材质或选中其他面时保留此纹理集';
  toolbar.insertBefore(pinImage,end);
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
  const frameSidebar=createEditorSidebar({stage,id:'uv-sidebar-'+ctx.areaId,label:'UV 侧栏',tabLabel:'UV 面板',
    entries:[[0,'图像'],[1,'工具'],[2,'视图'],[3,'检查']],settings:options,toggle:()=>toggle('panel'),
    refresh,onChange:ctx.onChange});
  frameSidebar.panel.classList.add('uv-details');
  const inspection=createUVInspection({stage,body:frameSidebar.pages.get(3).body,make,project,signal,refresh,focus,onChange:ctx.onChange,
    read:()=>({mesh,options,material:material(),faces:mode===2?selected:null,busy:pending||!!transform||!!drag,size:[resolution(),resolution(1)]}),
    request:()=>bridge.editMesh(project.origin(),{preview:true,uvMaterial:material(),uvSet,uvInspect:true,uvSize:[resolution(),resolution(1)]}),
    relax,correct:island=>atlas('pack',island),
    joint:()=>atlas('pack',undefined,true),
    selectFaces:(ids,frame=false,extend=false)=>{
      if(extend&&mode===2)ids=[...selected,...ids];
      mode=2;setSelection(ids);ctx.onChange();
      if(frame)frameSelection();
      return !!vertices.size;
    }
  });
  const sidebar=createUVSidebar({resolution,pages:frameSidebar.pages,options,cursor,button,make,toggle,toggles,apply,atlas,arrange,marking,fit,frameSelection,actual,
    update:()=>{refresh();ctx.onChange();}
  });
  let displayedLayout,displayedChannel;
  function schedule(){
    if(frame||signal.aborted)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      const current=view(),doc=project.document,name=material(),opacity=options.image?options.opacity/100:0;
      displayedLayout=doc?.paint?.textureLayout?.[name];displayedChannel=showTiles();
      // An explicit primary page replaces the shared map, including its
      // transparent pixels. Keep the live canvas available to other pages.
      const primary=displayedLayout?.tiles?.find(t=>t.number===1001);
      canvas.style.opacity=displayedChannel&&tileMap(primary,displayedChannel)?0:opacity;
      drawUVOverlay(overlay,current,mesh,mode,selected,vertices,options,drag?.box,cursor,tool,inspection.draw,resolution(),
        g=>drawTiles(g,doc,name,current,opacity,displayedChannel,canvas.dataset.materialInspection?null:canvas));
    });
  }
  function refresh(){
    const action=!transform?'uv':transform.valid?'uvTransform':transform.entry?'uvInputError':'uvOutOfBounds';
    if(ctx.root.dataset.statusAction!==action){
      ctx.root.dataset.statusAction=action;
      setShortcutHints(hints,actionHints(action));
    }
    for(const [b,key] of toggles){
      if(key==='keepPaint'){b.checked=keepPaint();b.disabled=uvSet!==0;}
      else if(b.type==='checkbox')b.checked=options[key];
      else pressed(b,!!options[key]);
    }
    modeButtons.forEach((b,i)=>pressed(b,i===mode));
    if(modeMenu.dataset.mode!==String(mode)){
      modeMenu.dataset.mode=String(mode);
      modeMenu.title='UV 选择模式 · '+modes[mode];
      chromeButton(modeMenu,modeIcons[mode],modeMenu.title);
    }
    for(const [id,b] of toolButtons)pressed(b,id===tool);
    stage.dataset.uvTool=tool;stage.dataset.uvCount=String(selected.size);
    frameSidebar.sync(options.panel);rail.hidden=!options.tools;
    inspection.sync();
    navigation.lastChild.disabled=!vertices.size;
    notice.textContent=pending?'正在更新 UV…':message;notice.hidden=!notice.textContent;
    const single=mesh&&selected.size===1?mesh.nodes[vertices.values().next().value]:null;
    const source=single==null?'':mesh.layout.find(item=>item.node===single)?.name;
    const name=project.document?.paint.objectNames?.[source]||source;
    summary.textContent=mesh?'UV '+(uvSet+1)+(pins.size?' 固定 '+pins.size:'')+'  '+modes[mode]+' '+selected.size+' / '+mesh.groups[mode].length+(name?'  ·  '+name:''):'UV';
    summary.title=summary.textContent;
    if(options.panel)sidebar({mesh,vertices,uvSet,...pagePixels(),keepPaint:keepPaint(),pending:pending||!!transform,material:material(),tool:toolButtons.get(tool).title});
    schedule();
  }
  let skippedHit=null;
  // A fallback mesh has no trustworthy corner IDs. In linked mode, even
  // keeping a previous object selection here would permit a wrong UV write.
  function unavailableSync(scene){
    if(!mesh||!options.link||scene?.mode!=='edit'||scene.projectId!==project.document?.id||
      scene.topologyState==='ready'&&scene.selectComponents)return false;
    setSelection([],false);
    message=scene.topologyState==='loading'?'正在读取网格拓扑，请稍候':'网格拓扑不可用，请关闭同步选择后独立编辑 UV';
    refresh();return true;
  }
  function setSelection(ids,send=true){
    if(send&&unavailableSync(project.scene))return;
    skippedHit=null;
    faceHighlight=false;
    selected=new Set(ids);vertices=new Set();
    for(const i of selected)for(const v of mesh.groups[mode][i])vertices.add(v);
    if(mesh&&!pending)message='';
    refresh();
    const scene=project.scene;
    if(!send||!options.link||!scene||scene.dragging||scene.projectId!==project.document?.id)return;
    sendingSelection=true;
    try{
      if(scene.mode==='object'){
        const nodes=[...new Set([...vertices].map(i=>mesh.nodes[i]))];
        scene.selectMany(nodes,nodes.at(-1)??null);
        // The modeler can reject hidden or locked objects. Keep the selected
        // islands on accepted objects, not every island owned by those objects.
        const accepted=new Set(project.scene?.selectedIds);
        if(nodes.some(id=>!accepted.has(id))){
          setSelection([...selected].filter(i=>accepted.has(mesh.nodes[mesh.groups[mode][i][0]])),false);
          message='已排除隐藏或不可选的物体';refresh();
        }
      }else if(scene.mode==='edit'&&scene.selectComponents&&scene.topologyState==='ready'){
        // A pinned image can show UVs from objects outside Edit mode.
        // Never switch the edit session or deselect unrelated geometry.
        const owners=new Set(scene.selectedIds);
        if(!mesh.layout.some(part=>owners.has(part.node))){
          setSelection([],false);
          message='当前贴图没有编辑中物体的 UV';refresh();return;
        }
        const owner=id=>mesh.nodes[mesh.groups[mode][id][0]];
        const accepted=[...selected].filter(id=>owners.has(owner(id)));
        if(accepted.length!==selected.size){
          setSelection(accepted,false);
          message='已排除编辑范围外的物体';refresh();
        }
        const selection=modelSelectionFromUV(mesh,mode,selected,scene.activeId);
        if(!scene.selectComponents(selection)){
          setSelection([],false);
          message='目标物体已隐藏或不可选';refresh();
        }
      }
    }finally{sendingSelection=false;sceneSelection=lastFollow=signature(project.scene);}
  }
  function signature(scene){
    return JSON.stringify([scene?.owner,scene?.mode,scene?.activeId,scene?.selectedIds,
      scene?.element,scene?.selectionKey,scene?.topologyState]);
  }
  function readScene(force=false){
    const scene=project.scene;
    if(!scene||scene.projectId!==project.document?.id||scene.dragging||sendingSelection||pending)return;
    const next=signature(scene);
    if(!force&&next===sceneSelection)return;
    if(unavailableSync(scene)){sceneSelection=next;return;}
    if(scene.mode==='edit'){
      // Blender's ED_space_image_auto_set follows the active face independently
      // of two-way selection sync. It uses the face's primitive, not slot zero.
      const face=scene.element==='face';
      if(!face&&!force&&!options.link)return;
      const follow=!options.pinImage&&(force||lastFollow!==next);
      lastFollow=next;
      if(follow&&face&&followMaterial?.(scene.activeFaceMaterial?.()))return;
      if(!mesh)return;
      const selection=scene.readComponents?.();
      if(!selection)return;
      const current=['vertex','edge','face'].indexOf(selection.mode);
      if(current<0)return;
      sceneSelection=next;
      if(follow&&!face&&selection.material&&followMaterial?.(selection.material))return;
      // Automatic face highlighting may replace its own previous result,
      // never an independent UV pick on the displayed texture.
      if(!options.link&&!force&&selected.size&&!faceHighlight)return;
      if(!options.link&&!force&&(!selection.parts?.length||selection.material!==material())){
        if(faceHighlight)setSelection([],false);
        return;
      }
      if(mode!==current){mode=current;ctx.onChange();}
      setSelection(readLinkedUV(mesh,selection),false);
      faceHighlight=face&&!options.link;
    }else if(mesh&&scene.mode==='object'&&(options.link||force)){
      sceneSelection=next;
      const nodes=new Set(scene.selectedIds);
      setSelection(allIds(mesh.groups[mode]).filter(i=>nodes.has(mesh.nodes[mesh.groups[mode][i][0]])),false);
    }
  }
  function changeMode(next){
    if(transform||drag||mode===next)return;
    mode=next;ctx.onChange();
    if(!mesh){refresh();return;}
    const groups=mesh.groups[mode];
    setSelection(allIds(groups).filter(i=>groups[i].every(id=>vertices.has(id))),project.scene?.mode==='edit');
  }
  function chooseTool(id){tool=id;refresh();focus();}
  function selectAll(on){if(mesh)setSelection(on?allIds(mesh.groups[mode]):[]);}
  function invert(){if(mesh)setSelection(allIds(mesh.groups[mode]).filter(id=>!selected.has(id)));}
  function linked(){
    if(!mesh||mode===3)return;
    if(mode===1){
      const islands=selectedEdgeIslands();
      setSelection(allIds(mesh.edges).filter(i=>islands.has(mesh.edges[i].island)));
    }else if(mode===2){
      const islands=new Set();
      for(const t of mesh.triangles)if(selected.has(t.face))islands.add(t.island);
      const faces=new Set();
      for(const t of mesh.triangles)if(islands.has(t.island))faces.add(t.face);
      setSelection(faces);
    }else{
      const touched=new Set();
      for(const group of mesh.groups[3])if(group.some(i=>vertices.has(i)))for(const id of group)touched.add(id);
      setSelection(touched);
    }
  }
  // A stitched edge can have two distinct predecessors. Remember both
  // directions only for committed edits, keyed to the exact pair of layouts.
  const historySelections=new Map(),historyChannels=new Map();
  const copyKey=(from,doc,name)=>JSON.stringify([from,...modelStamp(doc),name]);
  function remember(history,key,value){
    history.delete(key);history.set(key,value);
    const limit=2*historyLimit(); // forward and reverse entries for each edit
    while(history.size>limit)history.delete(history.keys().next().value);
  }
  function rememberUV(from,to,ids){
    remember(historySelections,JSON.stringify([from,to,mode]),packSelection(ids)??new Uint32Array());
  }
  function sync(){
    const doc=project.document,name=material();
    const scope=JSON.stringify([doc?.id,name]);
    const stamp=doc?.source.files?.[doc.source.reviewSource];
    if(scope!==channelScope||channelStamp!==stamp){
      channelScope=scope;channelStamp=stamp;uvSet=channels.read(doc?.id,scope,stamp);
    }
    const previous=sourceKey;
    let key=layoutKey(doc,name,uvSet);
    if(key!==previous&&historyChannels.size){
      const channel=historyChannels.get(copyKey(previous,doc,name));
      if(channel!=null){uvSet=channel;key=layoutKey(doc,name,uvSet);}
    }
    if(key===sourceKey){
      if(!drag&&!transform)readScene();
      inspection.sync();
      if(doc?.paint?.textureLayout?.[name]!==displayedLayout||displayedLayout&&displayedChannel!==showTiles())schedule();
      return;
    }
    stitchSearch.cancel();
    if(transform)cancel();
    sourceKey=key;const ticket=++generation;
    let prior=pending?restore:null;
    const write=uvWrites.get(project);
    if(!pending&&!options.link&&mesh&&write&&write.revision===doc?.revision&&
      previous===JSON.stringify([...write.before,name,uvSet])&&key===JSON.stringify([...write.after,name,uvSet])){
      prior={mesh,ids:[...selected],mode,target:key};
    }
    const transfer=atlasTransfer&&atlasTransfer.origin.id===doc?.id&&
      atlasTransfer.origin.revision+1===doc.revision&&atlasTransfer.set===uvSet&&atlasTransfer.material===name?atlasTransfer:null;
    atlasTransfer=null;
    pinStore.detach();pins=new Set();
    mesh=null;skippedHit=null;sceneSelection='';faceHighlight=false;drag=null;selected.clear();vertices.clear();
    const supported=doc?.source.format==='glb'&&!doc.source.preservedSurface;
    message=supported?'正在读取 UV…':'';refresh();
    if(!supported){summary.textContent='UV 预览';return;}
    bridge.editMesh(project.origin(),{preview:true,uvMaterial:name,uvSet,uvEncoding:'uvLayout32'}).then(({layout,sets:available,set,pinTopology})=>{
      if(ticket!==generation||signal.aborted)return;
      sets=available??[0];uvSet=set??0;
      channels.loaded(channelScope,uvSet,stamp);
      sourceKey=layoutKey(doc,name,uvSet);
      mesh=uvTopology(layout);mesh.pins=pins;mesh.pinTopology=pinTopology;message='';
      const saved=!options.link&&unpackSelection(historySelections.get(JSON.stringify([previous,sourceKey,mode])));
      if(prior&&prior.target===sourceKey&&prior.mode===mode){
        sceneSelection=signature(project.scene);
        const ids=restoreUVSelection(prior.mesh,mesh,mode,prior.ids);
        setSelection(ids,false);
        if(!options.link&&previous!==sourceKey){
          rememberUV(sourceKey,previous,prior.ids);
          rememberUV(previous,sourceKey,ids);
        }
      }else if(saved&&saved.every(id=>id<mesh.groups[mode].length)){
        sceneSelection=signature(project.scene);
        setSelection(saved,false);
      }else readScene();
      if(ticket===generation)pinStore.bind(doc.id,name,uvSet,pinTopology,mesh.points.length,transfer&&{...transfer,after:layout});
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
    const scope=scopeForEdit();
    if(!scope)return;
    const {size,operation}=scope;
    const islands=mode===3?selected:null;
    const grids=kind==='move'&&!scope.page&&pixelGrids(mesh,vertices,islands,textureLayout(project.document,scope.material),size);
    const layout=textureLayout(project.document,scope.material);
    scope.cross=kind==='move'&&!!islands&&keepPaint()&&uvSet===0&&layout.tiles.length>1&&
      !!tilePaintBindings(layout.tiles.find(t=>t.number===scope.page)).length;
    const edit=uvTransform(mesh,vertices,scope.cross||operation.udim,size[1]/size[0],islands,scope.cross?undefined:operation.tile);
    const pivot=options.cursorPivot?cursor:edit.center;
    const start=point??[pivot[0]+.15,pivot[1]];
    transform={kind,scope,edit,grids,pivot,start,valid:true,origin:project.origin(),axis:'',entry:'',pixels:!!options.pixelUnits};
    message='移动鼠标或输入数值，'+(kind==='rotate'?'角度':kind==='move'?'X / Y 限轴，P 切换像素':'X / Y 限轴')+'，Enter 确认，Esc 取消';refresh();
  }
  function previewPixels(axis,amount){
    const {edit,grids,scope}=transform;
    if(grids&&!grids[axis]){
      if(transform.entry){edit.restore();transform.valid=false;}
      else cancel();
      message='同一岛或共用顶点跨越不同像素尺寸，请分开选择或用 UV 单位移动';
      refresh();return;
    }
    const distance=amount/scope.size[axis];
    transform.valid=grids?edit.previewPixels(axis,amount,grids[axis]):edit.preview(axis?[0,distance]:[distance,0]);
    if(!transform.entry){void commit();return;}
    if(!transform.valid)message+='，超出贴图范围，调整数值或 Esc 取消';
    refresh();
  }
  function preview(point,event){
    const {kind,start,pivot,edit,axis,entry,pixels,scope:{size}}=transform;
    let dx=point[0]-start[0],dy=point[1]-start[1],a=0,sx=1,sy=1;
    if(entry){
      const amount=Number(entry),label=axis==='y'?'V':axis==='x'||kind==='move'?'U':'UV';
      if(!Number.isFinite(amount)||kind==='scale'&&!amount){
        edit.restore();transform.valid=false;
        message=entry+'　'+(!Number.isFinite(amount)?'继续输入数值':'缩放不能为零');refresh();return;
      }
      dx=dy=0;
      if(kind==='move'){
        message='移动 '+label+'  '+entry+(pixels?' px':' UV')+'　P 切换单位';
        if(pixels)return previewPixels(axis==='y'?1:0,axis==='y'?-amount:amount);
        if(axis==='y')dy=-amount;else dx=amount;
      }else if(kind==='rotate'){
        a=-amount*Math.PI/180;
        message='旋转 '+entry+'°';
      }else{
        if(axis!=='y')sx=amount;if(axis!=='x')sy=amount;
        message='缩放 '+label+'  '+entry+'×';
      }
    }else if(kind==='move'){
      if(event.shiftKey){dx*=.1;dy*=.1;}
      if(options.snap||event.ctrlKey){
        dx=Math.round(dx*size[0])/size[0];dy=Math.round(dy*size[1])/size[1];
      }
      if(axis==='x')dy=0;if(axis==='y')dx=0;
      const distance=(value,i)=>pixels?(value*size[i]).toFixed(1)+' px':value.toFixed(4);
      message='ΔU '+distance(dx,0)+'    ΔV '+distance(-dy,1);
    }else{
      const x=start[0]-pivot[0],y=(start[1]-pivot[1])*(size[1]/size[0]);
      dy*=(size[1]/size[0]);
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
    if(!transform.valid)message=(entry?message+'，':'')+'超出贴图范围，调整数值或 Esc 取消';
    refresh();
  }
  async function commit(rethrow=false){
    if(!transform)return;
    const {edit,origin,valid,scope}=transform;
    if(!valid&&transform.entry)return;
    if(!valid){cancel();message=scope.operation.tile?'已取消，UV 超出瓦片 '+scope.operation.tile:keepPaint()?'保持涂装时，UV 需在 0–1 贴图范围内':'已取消，UV 超出 UDIM 贴图范围';refresh();return;}
    transform=null;drag=null;message='';
    const changes=edit.changes();
    if(!changes.length){edit.restore();refresh();return;}
    const original=mesh;
    restore={mesh,ids:[...selected],mode,uvSet,name:material()};pending=true;refresh();
    try{
      const moved=scope.cross&&changes.flatMap(c=>c.points.map(([,u,v])=>[u,v]));
      const destinationTile=moved?chartTile({points:moved},moved.keys()):scope.page;
      let operation=scope.operation;
      if(scope.cross&&destinationTile!==scope.page){
        checkScope(scope,true);
        if(!destinationTile)throw Error('请将选中的完整 UV 岛移入同一目标瓦片');
        if(!confirm('从 '+scope.page+' 转移独立贴图、笔触和蒙版到 '+destinationTile+'？原瓦片保留，共享涂装不随动。'))
          throw Error('已取消 UV 修改');
        operation={tile:scope.page,destinationTile,size:scope.size,transferTile:true,udim:true,keepPaint:false};
      }else checkScope(scope);
      await writeUV(origin,{type:'uvEdit',set:uvSet,material:scope.material,changes,...operation});
    }catch(error){
      if(original===mesh){edit.restore();message=error.message;}
      if(rethrow)throw error;
    }finally{pending=false;restore=null;if(!signal.aborted)refresh();}
  }
  function apply(offset,angle=0,sx=1,sy=sx,centered=false){
    beginTransform('move');
    if(!transform)return;
    transform.valid=transform.edit.preview(offset,angle,sx,sy,centered?transform.edit.center:transform.pivot);
    void commit();
  }
  function arrange(){
    if(!mesh||!vertices.size||pending||transform||drag||bridge.busy())return;
    if(!options.overlay)toggle('overlay');
    const scope=scopeForEdit();
    if(!scope)return;
    const {size:uvSize,operation}=scope;
    const original=mesh,origin=project.origin(),edit=uvTransform(mesh,vertices,operation.udim,uvSize[1]/uvSize[0],mode===3?selected:null,operation.tile);
    const groups=mode===3?[...selected].map(i=>mesh.groups[3][i]):[...vertices].map(i=>[i]);
    if(mode!==3&&mode!==0&&mode!==1){ctx.error(Error('请切换为岛、顶点或边选择模式'));return;}
    const bounds=groups.map(ids=>{
      const {center:[x,y],width:w,height:h}=uvBounds(mesh.points,ids);
      return [[x-w/2,x+w/2],[y-h/2,y+h/2]];
    });
    const area=([i,j,k])=>{
      const [a,b]=mesh.points[i],[c,d]=mesh.points[j],[x,y]=mesh.points[k];
      return (c-a)*(y-b)-(x-a)*(d-b);
    };
    const related=mesh.triangles.filter(t=>(mode===3?selected.has(t.island):t.ids.some(i=>vertices.has(i)))&&Math.abs(area(t.ids))>1e-12);
    const restore=()=>{if(mesh===original){edit.restore();schedule();}};
    showArrangeDialog({host:stage,uv:true,uvSize,uvTile:scope.page,uvOrigin:tileOrigin(scope.page),kind:mode===3?'UV 岛':'顶点',bounds,active:groups.length-1,cursor,snap:options.snap,
      signal,focus,restore,preview(axis,moves){
        if(mesh!==original||origin.revision!==project.document?.revision)
          throw Error('UV 数据或贴图尺寸已改变，请重新选择');
        checkScope(scope,true);
        edit.restore();edit.prepare();
        const moved=new Map();
        for(const [k,ids] of groups.entries())for(const id of ids){
          if(moved.has(id)){
            if(moved.get(id)!==moves[k])throw Error('所选 UV 岛共用顶点，请分别调整');
            continue;
          }
          const value=mesh.points[id][axis]+moves[k];
          mesh.points[id][axis]=value;moved.set(id,moves[k]);
          if(!validUVVertex(...mesh.points[id],operation.udim,1e-8)||operation.tile&&!insideTile(operation.tile,...mesh.points[id],1e-8))throw Error('超出贴图范围，请调整参照或间距');
        }
        if(related.some(t=>Math.abs(area(t.ids))<1e-12))throw Error('会将面压成直线，请减少选中的顶点');
        schedule();
      },commit(){
        transform={edit,origin,valid:true,scope};
        return commit(true);
      }
    });
  }
  const onCanvas=e=>e.target===stage||e.target===canvas;
  function local(e){
    const r=stage.getBoundingClientRect();return [e.clientX-r.left,e.clientY-r.top];
  }
  function uv([x,y]){
    const {left,top,size,sizeY}=view();return [(x-left)/size,(y-top)/sizeY];
  }
  function pick(point,kind=mode){return pickUV(mesh,kind,point,9/view().size,aspect());}
  function cycleSurface(hits){
    if(!hits.length){setSelection([]);return;}
    let i=hits.findIndex(id=>selected.has(id));
    // When model sync rejects a hidden owner, the next click can still
    // reach selectable surfaces underneath it without unlocking anything.
    if(i<0&&skippedHit?.mode===mode)i=hits.indexOf(skippedHit.id);
    const next=(i+1)%hits.length,id=hits[next];
    setSelection([id]);
    if(!selected.has(id))skippedHit={mode,id};
    else if(hits.length>1){message='重叠'+modes[mode]+' '+(next+1)+' / '+hits.length;refresh();}
  }
  function modify(ids,extend,subtract,toggle=false){
    const next=extend||subtract?new Set(selected):new Set();
    for(const id of ids)if(subtract||extend&&toggle&&next.has(id))next.delete(id);else next.add(id);
    setSelection(next);
  }
  let cancelledContext=false;
  stage.addEventListener('pointerdown',e=>{
    cancelledContext=false;
    if(!onCanvas(e)||handHeld()||e.button===1)return;
    focus();const xy=local(e);pointer=uv(xy);
    if(transform){
      if(e.button===0)void commit();
      else if(e.button===2){cancelledContext=true;cancel();}
      e.preventDefault();return;
    }
    if((e.button===2&&e.shiftKey)||(e.button===0&&tool==='cursor')){
      cursor.splice(0,2,...pointer);refresh();ctx.onChange();return;
    }
    if(e.button!==0||pending||!mesh||!options.overlay)return;
    e.preventDefault();
    const cycle=tool==='box'&&mode>=2&&e.altKey&&!e.shiftKey&&!e.ctrlKey&&!e.metaKey;
    const hit=cycle?-1:pick(pointer);
    if(['move','rotate','scale'].includes(tool)&&!e.shiftKey){
      const center=vertices.size&&(options.cursorPivot?cursor:uvBounds(mesh.points,vertices).center);
      const {size,sizeY}=view();
      const [du,dv]=center?pointer.map((n,i)=>(n-center[i])*(i?sizeY:size)):[Infinity,Infinity];
      const axis=tool==='rotate'?'':Math.abs(dv)<9&&du>10&&du<=68?'x':Math.abs(du)<9&&dv< -10&&dv>=-68?'y':'';
      const onHandle=axis||Math.hypot(du,dv)<10||tool==='rotate'&&Math.abs(Math.hypot(du,dv)-52)<10;
      if(!onHandle&&hit<0){setSelection([]);return;}
      if(!onHandle&&!selected.has(hit)){
        const covered=mode>=2&&selected.size&&pickUVStack(mesh,mode,pointer).some(id=>selected.has(id));
        if(!covered)setSelection([hit]);
      }
      if(!vertices.size)return;
      beginTransform(tool,pointer);
      if(!transform)return;
      transform.axis=axis;
    }
    drag={start:xy,id:e.pointerId,hit,cycle,extend:e.shiftKey,subtract:e.ctrlKey||e.metaKey};
    stage.setPointerCapture(e.pointerId);
  },{signal});
  stage.addEventListener('pointermove',e=>{
    if(!onCanvas(e))return;
    const xy=local(e);pointer=uv(xy);
    coordinates.textContent=options.pixelUnits?pixelReadout(pointer,layout(),[resolution(),resolution(1)]):'U '+pointer[0].toFixed(3)+'   V '+(1-pointer[1]).toFixed(3);
    if(transform){preview(pointer,e);return;}
    if(!drag||drag.id!==e.pointerId)return;
    const [x,y]=drag.start,dx=xy[0]-x,dy=xy[1]-y;
    if(Math.hypot(dx,dy)>3||drag.box){drag.box=[x,y,dx,dy];schedule();}
  },{signal});
  stage.addEventListener('pointerleave',()=>{coordinates.textContent='';},{signal});
  stage.addEventListener('pointerup',e=>{
    if(!drag||drag.id!==e.pointerId)return;
    if(transform){void commit();return;}
    const {extend,subtract,hit,box,cycle,start}=drag;drag=null;
    if(cycle&&!box){cycleSurface(pickUVStack(mesh,mode,uv(start)));return;}
    if(!box){modify(hit<0?[]:[hit],extend,subtract,true);return;}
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
    // Some platforms dispatch contextmenu on release. Do not reselect
    // the surface underneath the button that just cancelled a preview.
    if(cancelledContext){cancelledContext=false;return;}
    if(transform){cancel();return;}
    if(e.shiftKey||pending||!mesh||!options.overlay)return;
    const point=uv(local(e)),hits=mode>=2?pickUVStack(mesh,mode,point):[pick(point)];
    if(hits[0]>=0&&!hits.some(id=>selected.has(id)))setSelection([hits[0]]);
    const ticket=generation,kind=mode,version=mesh.positionVersion;
    const available=()=>ticket===generation&&kind===mode&&mesh?.positionVersion===version&&!pending&&!transform;
    const stack=hits.length>1?[
      command('切换重叠'+modes[mode],()=>available()&&cycleSurface(hits),'Alt 左键'),
      command('选择此处全部重叠'+modes[mode],()=>available()&&setSelection(hits)),null
    ]:[];
    context.open(e,'UV　'+selected.size+' 已选',[...stack,...editItems(),null,...selectionItems()]);
  },{signal});
  function keydown(event){
    const key=event.key.toLowerCase(),mod=event.ctrlKey||event.metaKey;
    if(transform){
      if(key==='escape'||mod&&key==='z')cancel();
      else if(key==='enter'||key===' ')void commit();
      else if(!mod&&!event.altKey){
        const {kind,entry}=transform;
        if(kind!=='rotate'&&key==='c')transform.axis='';
        else if(kind!=='rotate'&&['x','y','u','v'].includes(key)){
          const axis=key==='x'||key==='u'?'x':'y';
          transform.axis=transform.axis===axis?'':axis;
        }else if(kind==='move'&&key==='p')transform.pixels=!transform.pixels;
        else if(key==='backspace')transform.entry=entry.slice(0,-1);
        else if(key==='-')transform.entry=entry.startsWith('-')?entry.slice(1):'-'+entry;
        else if((key==='.'||key===',')&&!entry.includes('.'))transform.entry=entry+'.';
        else if(/^[0-9]$/.test(key)&&entry.length<14)transform.entry=entry+key;
        else return true;
        preview(pointer??transform.start,event);
      }
      return true;
    }
    if((mod&&key==='p')||(!mod&&key==='u')){
      if(!event.repeat)atlas(mod?'pack':'unwrap');
      return true;
    }
    if(!mod&&key==='p'){
      if(!event.repeat){if(event.shiftKey)selectPins();else pin(!event.altKey);}
      return true;
    }
    if(mod&&key!=='i'&&key!=='l')return false;
    if(!mod&&event.altKey&&(key==='v'||event.code==='KeyV')){if(!event.repeat)void findStitch(event.shiftKey?-1:1);return true;}
    if(!mod&&!event.altKey&&!event.shiftKey&&key==='v'){if(!event.repeat)stitch();return true;}
    if(!mod&&event.shiftKey&&key==='w'){if(!event.repeat)arrange();return true;}
    const nudge={arrowleft:[-1,0],arrowright:[1,0],arrowup:[0,-1],arrowdown:[0,1]}[key];
    if(nudge&&vertices.size&&!mod&&!event.altKey){
      if(!event.repeat&&!pending){
        beginTransform('move');
        if(transform)previewPixels(nudge[0]?0:1,(nudge[0]||nudge[1])*(event.shiftKey?10:1));
      }
      return true;
    }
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
    else if(key==='l'&&event.altKey){if(!event.repeat)selectSeam(event.shiftKey?'extend':'other');}
    else if(key==='l'&&mesh&&pointer){
      if(event.repeat||pending||drag||!options.overlay)return true;
      const id=pickUVIsland(mesh,mode,selected,pointer);
      if(id>=0){
        // L adds to the current component selection. Changing modes here
        // would silently discard partial selections on every other island.
        const next=new Set(selected);
        const visit=i=>event.shiftKey?next.delete(i):next.add(i);
        if(mode===0)mesh.groups[3][id].forEach(visit);
        else if(mode===1)mesh.edges.forEach((edge,i)=>{if(edge.island===id)visit(i);});
        else if(mode===2){for(const t of mesh.triangles)if(t.island===id)visit(t.face);}
        else visit(id);
        setSelection(next);
      }
    }else if(['g','r','s'].includes(key))beginTransform({g:'move',r:'rotate',s:'scale'}[key]);
    else return false;
    return true;
  }
  const cancelOnBlur=()=>{if(drag||transform)cancel();};
  stage.addEventListener('blur',cancelOnBlur,{signal});
  window.addEventListener('blur',cancelOnBlur,{signal});
  signal.addEventListener('abort',()=>{cancelAnimationFrame(frame);disposeUVOverlay(overlay);frameSidebar.dispose();menus.forEach(menu=>menu.dispose());});
  refresh();
  return {sync,schedule,refresh,keydown,pageStatus,pinned:()=>!!options.pinImage,pan:()=>tool==='pan',busy:()=>!!drag||!!transform||pending,
    state:()=>({uvOptions:{...options},uvMode:mode,uvChannel:channels.state(channelScope,uvSet,channelStamp),uvCursor:cursor.slice(),uvAtlas:{...atlasSettings}})};
}
