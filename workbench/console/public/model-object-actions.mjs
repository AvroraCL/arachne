import {outlineSelectable} from './scene-outline.mjs';
import {studio} from './studio-runtime.mjs';
import {objectEditLabels} from './mesh-operation-dialog.mjs';
import {showAssignMaterial} from './assign-material.mjs';

const copy='duplicateObjects',faces='duplicateFaces';
const applyChoices=[
  ['location','位置'],['rotation','旋转'],['scale','缩放'],['rotationScale','旋转和缩放'],['all','全部变换']
];
const originChoices=[['bounds','原点到几何边界中心'],['cursor','原点到三维游标'],['world','原点到世界原点']];
const parents=[['parentObjects','设置父级 · 保持变换','Ctrl P'],['unparentObjects','清除父级 · 保持变换','Alt P']];
const parts=[['separateFaces','选中面'],['separateMaterial','按材质'],['separateLoose','按松散部件']];
const faceCommands=new Set([faces,'separateFaces','flipNormals','normalsOutside','normalsInside','triangulateFaces','joinTriangles']);
const edgeCommands=new Set(['extrudeEdges','subdivideEdges','markSeam','clearSeam','fillEdges','bridgeEdges','dissolveEdges']);

export function createObjectActions({openMesh,read,project,bridge,view,menu,setMode,focus,onError,signal}){
  function available(){
    const {modelState,mode,disposed}=read(),source=project.document?.source;
    return !disposed&&!!modelState&&!modelState.dragging&&!bridge.busy()&&!project.sceneElement&&
      (mode==='object'||mode==='edit')&&source?.format==='glb'&&!source.preservedSurface&&view.dataset.state==='ready';
  }
  function action(type,label,icon,shortcut='',option){
    const {modelState:s,mode,selectedElement}=read(),origin=project.origin();
    const node=s?.activeId,nodes=s?.selectedIds??[];
    const needs=faceCommands.has(type)||type==='assignMaterial'&&mode==='edit'?'face':edgeCommands.has(type)?'edge':['fillVertices','dissolveVertices'].includes(type)?'vertex':null;
    const convert=type==='dissolveEdges'||type==='dissolveVertices';
    const enabled=available()&&Number.isInteger(node)&&node>=0&&
      (type!=='knife'||mode==='edit'&&s.topologyState==='ready')&&
      (!needs||mode==='edit'&&(convert||selectedElement===needs)&&s.elementCount&&s.topologyState==='ready')&&
      (!['joinObjects','parentObjects'].includes(type)||nodes.length>1);
    function check(){
      const now=read();
      if(!enabled||!available()||now.mode!==mode||s.binding!==now.modelState.binding||
          s.selectionKey!==now.modelState.selectionKey||now.selectedElement!==selectedElement||
          project.document.id!==origin?.id||project.document.revision!==origin.revision)
        throw Error(needs?'请切换到'+(needs==='face'?'面':needs==='vertex'?'点':'边')+'选择模式并选中元素':'请选择可编辑的网格物体');
    }
    return {label,icon,shortcut,enabled:!!enabled,run:async()=>{
      check();
      const {modeler,weld}=read();
      await weld.finish();check();
      const operation={type,node,nodes};
      if(option&&type!=='assignMaterial')operation.mode=option;
      if(type==='setOrigin'&&option==='cursor')operation.offset=project.document.paint.sceneCursor??[0,0,0];
      if(needs){
        const selection=convert?modeler.deletion(null,needs):modeler.deletion();
        if(selection?.mode!==needs)throw Error('请检查网格选区');
        operation.parts=selection.parts;
      }
      async function save(offset,edit=operation,useCurrentMesh=false){
        check();
        if(offset)edit.offset=offset;
        await bridge.editMesh(origin,{operation:edit,...useCurrentMesh&&{useCurrentMesh}},doc=>{
          if(project.document?.id!==origin.id)return;
          if(doc.meshSelection.object&&mode==='edit')setMode('object');
          modeler.reselectMesh(doc);focus();
        });
      }
      if(['bridgeEdges','subdivideEdges'].includes(type)&&openMesh)return openMesh(operation);
      if(type==='knife'){
        const started=modeler.beginKnife(read().lastPointer,part=>{
          operation.parts=Array.isArray(part)?part:[part];void save().catch(onError);
        });
        if(!started)throw Error('请在编辑模式中选择网格，等待拓扑加载完成');
      }else if(type==='assignMaterial'){
        const inputs=(needs?[node]:nodes).map(id=>modeler.inspectObject(id));
        const current=[...new Set(inputs.flatMap(info=>info?.materials.map(m=>m.name)??[]))];
        return showAssignMaterial({doc:project.document,current,objects:nodes.length,faces:needs?s.elementCount:0,
          slot:option,focus,signal,action:(options,reset)=>save(null,{...operation,...options},reset)});
      }else if(type===copy||type===faces||type==='extrudeEdges'){
        if(type==='extrudeEdges')operation.nodes=[node];
        else if(studio.inPlace)return save([0,0,0]);
        const started=modeler.beginDuplicate(operation,read().lastPointer,offset=>void save(offset).catch(onError));
        if(!started)throw Error('请在可见的三维视口中复制所选网格');
      }else if(type==='dissolveEdges'&&openMesh){
        try{await save();}
        catch(error){
          if(!error.message?.includes('UV 不连续'))throw error;
          check();return openMesh(operation);
        }
      }else await save();
    }};
  }
  const transform=()=>applyChoices.map(([id,label])=>action('applyTransform',label,'transform','',id));
  const origins=()=>originChoices.map(([id,label])=>action('setOrigin',label,'cursor','',id));
  const hierarchy=()=>parents.map(([id,label,key])=>action(id,label,'collection',key));
  const separate=()=>parts.map(([id,label])=>action(id,label,'meshObject'));
  const elementAction=(type,key='')=>action(type,objectEditLabels[type],edgeCommands.has(type)?'edgeSelect':'faceSelect',key);
  const normals=()=>[elementAction('flipNormals'),elementAction('normalsOutside','Shift N'),elementAction('normalsInside','Ctrl Shift N')];
  const fill=()=>elementAction(read().selectedElement==='vertex'?'fillVertices':'fillEdges','F');
  const knife=()=>action('knife','切刀','editMode','K');
  function slide(){
    const {selectedElement,modelState}=read(),edge=selectedElement==='edge';
    return {label:edge?'边滑移':'顶点滑移',shortcut:'G G',icon:edge?'edgeSelect':'vertex',
      enabled:available()&&!!modelState?.elementCount&&modelState.topologyState==='ready',run:async()=>{
        const {weld,modeler,lastPointer}=read();await weld.finish();
        if(available())modeler.beginSlide(lastPointer);
      }};
  }
  const dissolveChoices=()=>[elementAction('dissolveVertices'),elementAction('dissolveEdges')];
  const dissolve=()=>read().selectedElement==='face'?null:
    elementAction(read().selectedElement==='vertex'?'dissolveVertices':'dissolveEdges','Ctrl X');
  const extrudeEdge=()=>elementAction('extrudeEdges','E');
  const edgeItems=()=>[extrudeEdge(),elementAction('subdivideEdges'),fill(),elementAction('bridgeEdges'),null,elementAction('markSeam'),elementAction('clearSeam')];
  const copyItem=()=>action(read().mode==='edit'?faces:copy,read().mode==='edit'?'复制选中面':'复制物体','copy','Shift D');
  const joinItem=()=>action('joinObjects','合并到活动物体','meshObject','Ctrl J');
  const assignItem=slot=>action('assignMaterial','指定材质','material','',slot);
  function layout(kind,label,icon,shortcut=''){
    return {label,icon,shortcut,enabled:available()&&!!read().modelState?.selectedIds.length,run:()=>{
      if(!available())throw Error('请先选择物体');
      return read().modeler.objectLayout(view,kind);
    }};
  }
  const clear=()=>[layout('position','清除位置','move','Alt G'),layout('rotation','清除旋转','rotate','Alt R'),
    layout('scale','清除缩放','scale','Alt S')];
  function group(label,icon,children,shortcut=''){
    return {label,icon,children,shortcut,enabled:children.some(item=>item.enabled)};
  }
  function items(){
    return read().mode==='edit'?[copyItem(),group('分离','meshObject',separate(),'P'),knife(),
      ...(read().selectedElement==='face'?[]:[slide(),dissolve()]),
      ...(read().selectedElement==='edge'?edgeItems():read().selectedElement==='face'?[
        assignItem(),group('法线','faceSelect',normals(),'Alt N'),elementAction('triangulateFaces','Ctrl T'),elementAction('joinTriangles','Alt J')
      ]:[fill()])]:[
      copyItem(),joinItem(),assignItem(),group('父子关系','collection',hierarchy()),
      group('设置原点','pivot',origins()),group('应用变换','transform',transform(),'Ctrl A'),
      group('清除变换','undo',clear()),layout('arrange','对齐与分布','centerX'),layout('ground','底面贴地','endY')
    ];
  }
  function open(title,items){
    const rect=view.getBoundingClientRect();
    menu.open(read().lastPointer??{clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2},title,items);
  }
  function shortcut(event){
    if(!event.target.matches('canvas')||read().modeler.isDragging()||project.sceneElement)return false;
    const {mode}=read(),mod=event.metaKey||event.ctrlKey;
    let run;
    if(!mod&&!event.altKey&&event.shiftKey&&event.code==='KeyD')run=copyItem().run;
    if(mode==='object'&&!event.shiftKey){
      if(mod&&!event.altKey&&event.code==='KeyJ')run=joinItem().run;
      if(mod&&!event.altKey&&event.code==='KeyA')run=()=>open('应用变换',transform());
      if(mod&&!event.altKey&&event.code==='KeyP')run=hierarchy()[0].run;
      if(!mod&&event.altKey&&event.code==='KeyP')run=hierarchy()[1].run;
      if(!mod&&event.altKey&&['KeyG','KeyR','KeyS'].includes(event.code))run=clear()[['KeyG','KeyR','KeyS'].indexOf(event.code)].run;
    }
    if(mode==='edit'){
      if(!mod&&!event.shiftKey&&!event.altKey&&event.code==='KeyK')run=knife().run;
      if(mod&&!event.shiftKey&&!event.altKey&&event.code==='KeyX')run=dissolve()?.run;
      if(!mod&&!event.shiftKey&&!event.altKey&&event.code==='KeyF'&&read().selectedElement!=='face')run=fill().run;
      if(!mod&&!event.shiftKey&&!event.altKey&&event.code==='KeyP')run=()=>open('分离',separate());
      if(!mod&&!event.shiftKey&&event.altKey&&event.code==='KeyN')run=()=>open('法线',normals());
      if(event.shiftKey&&!event.altKey&&event.code==='KeyN')run=normals()[mod?2:1].run;
      if(mod&&!event.shiftKey&&!event.altKey&&event.code==='KeyT')run=elementAction('triangulateFaces').run;
      if(!mod&&!event.shiftKey&&event.altKey&&event.code==='KeyJ')run=elementAction('joinTriangles').run;
      if(mod&&!event.shiftKey&&!event.altKey&&event.code==='KeyE')run=()=>open('边',edgeItems());
    }
    if(!run)return false;
    event.preventDefault();event.stopPropagation();
    if(!event.repeat)void Promise.resolve().then(run).catch(onError);
    return true;
  }
  function fromOutline(type,ids,active){
    if(!ids?.length||read().modeler.isDragging())return;
    if(!available())throw Error('请选择可编辑的网格物体');
    const {visibility,blockedIds}=read().modelState;
    if(!ids.every(id=>outlineSelectable(id,visibility,blockedIds)))throw Error('选择中包含隐藏或不可选的物体');
    if(read().mode!=='object')setMode('object');
    read().modeler.setObjectSelection(ids,ids.includes(active)?active:ids.at(-1));
    focus();
    if(!ids.every(id=>read().modelState.selectedIds.includes(id)))throw Error('选择中包含隐藏或不可选的物体');
    return action(type,objectEditLabels[type]).run();
  }
  return {items,extrudeEdge,shortcut,fromOutline,available,assignItem,dissolve,dissolveChoices};
}
