import {loftControls} from './loft-controls.mjs';
import {studio} from './studio-runtime.mjs';
import {enhanceSelectMenu} from './paint-select.mjs';
import {modelTemplates} from './model-templates.mjs';
export const objectEditLabels={
  cleanTopology:'清理拓扑',
  knife:'切刀',extrudeEdges:'挤出开放边',subdivideEdges:'细分选中边',dissolveVertices:'融并顶点',dissolveEdges:'融并边',
  duplicateObjects:'复制物体',joinObjects:'合并物体',parentObjects:'设置父级',unparentObjects:'清除父级',
  duplicateFaces:'复制选中面',separateFaces:'按选中面分离',separateMaterial:'按材质分离',separateLoose:'按松散部件分离',
  setOrigin:'设置原点',applyTransform:'应用变换',
  assignMaterial:'指定材质',fillVertices:'封闭开口',fillEdges:'封闭开口',bridgeEdges:'桥接循环边',
  flipNormals:'翻转法线',normalsOutside:'重新计算外侧',normalsInside:'重新计算内侧',
  triangulateFaces:'面三角化',joinTriangles:'三角面转四边面',markSeam:'标记缝合边',clearSeam:'清除缝合边'
};
export function bevelHint(op,result){
  if(result.isolatedUV)return 'UV 已满，新增面已分配独立材质　';
  if(result.temporaryUV)return 'UV 已满，新增面使用临时重叠 UV，绘制前请重新展开　';
  return ['bevel','autoBevel'].includes(op.type)&&result.bevelMm<op.mm*(1-1e-10)?'限宽至 '+Number(result.bevelMm.toPrecision(4))+' mm　':'';
}
import {geometryEditor} from './geometry-editor.mjs';
import {externalTarget} from './geometry-graph.mjs';
export const meshLabels={geometryNodes:'几何节点',bisect:'平面剖切',knifeProject:'轮廓投影切割',multires:'分级雕刻',autoQuad:'自动四边面副本',quadPatch:'局部四边面重划',autoBevel:'倒角修改器',decimate:'简化',curveDeform:'曲线变形',shrinkwrap:'缩裹',vertexBevel:'顶点倒角',gridFill:'栅格填充',...objectEditLabels,deleteObjects:'删除物体',deleteElements:'删除网格元素',editLooseEdges:'编辑松散边',transformGeometry:'混合变换',addPrimitive:'添加网格',extrude:'挤出面区域',inset:'内插面',bevel:'边倒角',loop:'环切并滑移',solidify:'实体化',mirror:'镜像',array:'线性阵列',difference:'布尔差集',union:'布尔并集',intersection:'布尔交集',retopology:'重拓扑',loft:'曲线放样',voxel:'体素重构副本',subdivide:'细分曲面',weightedNormals:'面积加权法线',setNormals:'设置面角法线',dynamic:'动态拓扑雕刻',weld:'按距离合并'};

export function createMeshOperationDialog({request,preview,focus,materials=()=>[]}){
  const dialog=document.createElement('dialog');dialog.className='paint-form-dialog mesh-smoothing-dialog';
  dialog.innerHTML='<form><header><h2></h2></header><div class="paint-form-content"></div><footer class="paint-form-footer"><span role="alert"></span><button type="button" name="preview">预览</button><button type="button" name="cancel">取消</button><button class="primary" type="submit">应用</button></footer></form>';
  document.body.append(dialog);
  const form=dialog.querySelector('form'),content=form.querySelector('.paint-form-content'),status=form.querySelector('[role=alert]');
  let origin,source,index,objects,version=0,pending=false,clear=null,fields={};
  const submit=form.querySelector('[type=submit]');
  let countTimer,countInFlight=false,countQueued=false,failedPreview=false;
  function resetPreview(){
    if(failedPreview){failedPreview=false;submit.disabled=false;}
    clearTimeout(countTimer);countQueued=false;version++;clear?.();clear=null;
    status.title='';status.textContent='';
  }
  function field(name,text,input){
    const label=document.createElement('label');label.append(text,input);content.append(label);fields[name]=input;return input;
  }
  function numeric(name,text,value,step,min,max){
    const input=document.createElement('input');input.type='number';input.value=value;input.required=true;input.step=step;
    if(min!=null)input.min=min;if(max!=null)input.max=max;input.dataset.scrubNumber='';
    field(name,text,input);
  }
  function select(name,text,options,value){
    const input=document.createElement('select');
    for(const [v,label] of options)input.add(new Option(label,String(v)));
    if(value!=null)input.value=value;
    field(name,text,input);enhanceSelectMenu(input);return input;
  }
  function controls(op){
    fields.graph?.dispose();source=op;fields={};
    content.querySelectorAll('label:not([data-history]),[data-loft],[data-uv-warning],.modifier-display-options').forEach(el=>el.remove());
    const creation=op?.type==='addPrimitive';
    form.elements.preview.hidden=form.querySelector('[type=submit]').hidden=!op;
    if(!op)return;
    if(creation){
      numeric('scale','整体比例',op.scale??1,'any',.0001,10000);
      if(['torus','circle','cone','cylinder','sphere'].includes(op.shape))
        numeric('segments','圆周段数',op.segments??48,op.shape==='torus'?2:1,op.shape==='torus'?4:3,128);
      return;
    }
    const {type}=op;
    // UI axes follow Blender's Z-up frame. The project file uses glTF Y-up.
    const axis={X:'X',Y:'Z',Z:'Y'}[op.axis]??'X';
    if(type==='subdivideEdges')numeric('count','切割次数',op.count??1,1,1,64);
    if(type==='dissolveEdges'){
      select('uvMode','UV 处理',[['preserve','保留原 UV'],['interpolate','重新插值断开的 UV']],op.uvMode??'preserve');
      const clean=document.createElement('input');clean.type='checkbox';
      clean.checked=op.useVerts??op.parts.some(p=>p.selected.length>2);
      field('useVerts','清理共线顶点',clean);
      const note=document.createElement('small');
      note.dataset.uvWarning='';
      note.textContent='重新插值会为断开的面分配新 UV，可能改变贴图。标记的接缝和锐边始终保留。';
      content.append(note);
    }
    if(type==='bridgeEdges'){
      numeric('segments','桥接段数',op.segments??1,1,1,64);
      numeric('twist','环偏移（顶点）',op.twist??0,1,-4096,4096);
      select('spacing','插值',[[0,'线性'],[1,'两端加密']],op.ease?1:0);
    }
    if(type==='loft'){
      fields.sections=loftControls(content,op);
      numeric('count','每段采样',op.count??8,1,1,48);
      numeric('segments','截面段数',op.segments??16,1,3,128);
      numeric('twist','扭转角度',op.twist??0,'any',-3600,3600);
      const cap=document.createElement('input');cap.type='checkbox';cap.checked=op.cap!==false;
      field('cap','封闭两端',cap);
    }
    if(type==='subdivide'){
      numeric('viewportLevels','视口细分',op.viewportLevels??op.count??1,1,0,3);
      numeric('count','渲染细分',op.count??1,1,1,3);
      status.textContent='末级细分可在编辑模式下按 Alt 拖动控制点，材质交界处同步移动。';
      if(op.edge)numeric('crease','选中边折痕',op.factor??1,'any',0,1);
    }
    if(type==='autoQuad'){
      numeric('targetFaces','目标四边面（0 自动）',op.targetFaces??0,1,0);
      numeric('curvature','曲率权重',op.curvature??3,'any',0,10);
      for(const [key,label,value] of [['protect','保护锐边和接缝',op.protect!==false],['symmetry','沿 X 对称（以正侧为准）',!!op.symmetry]]){
        const input=document.createElement('input');input.type='checkbox';input.checked=value;field(key,label,input);
      }
      status.textContent='优先保持完整边环，实际面数可能偏离目标。保留原件，在右侧生成副本。';
      form.elements.preview.hidden=true;
    }
    if(type==='quadPatch')status.textContent='配对并重划选区，衔接边缘，保留原 UV';
    if(type==='voxel'){
      numeric('count','最长轴体素数',op.count??32,1,8,128);
      status.textContent='在原件右侧生成独立网格和新 UV，保留原件及其贴图';
      form.elements.preview.hidden=true;
    }
    if(type==='weightedNormals')status.textContent='按相邻面的面积计算顶点法线';
    if(type==='setNormals'){
      numeric('nx','局部 X',op.axis?.[0]??0,'any');
      numeric('ny','局部 Y',-(op.axis?.[2]??0),'any');
      numeric('nz','局部 Z',op.axis?.[1]??1,'any');
    }
    if(type==='bisect')numeric('mm','平面偏移（mm）',op.mm==null?0:op.mm*(axis==='Y'?-1:1),'any');
    if(['bisect','knifeProject','mirror','array','curveDeform'].includes(type))select('axis','局部轴',[['X','X'],['Y','Y'],['Z','Z']],axis);
    if(type==='mirror')select('clip','裁切与合并',[['off','关闭'],['positive','保留正侧'],['negative','保留负侧']],
      op.clip?((axis==='Y')!==!!op.flip?'negative':'positive'):'off');
    if(type==='decimate')numeric('ratio','目标三角面比例（%）',100*(op.factor??.5),'any',.01,100);
    if(type==='autoBevel'){
      numeric('angle','最小夹角（°）',op.angle??30,'any',0,180);
      numeric('mm','倒角宽度（mm）',op.mm??1,'any',.000001);
    }
    if(type==='geometryNodes'){
      const choices=objects.filter(o=>o.id!==op.node).map(o=>[o.id,o.label]);
      const target=select('surface','散布表面 / 切割体',choices,op.cutter??choices[0]?.[0]);
      const show=graph=>target.closest('label').hidden=!externalTarget(graph);
      const shared=document.createElement('input');shared.type='checkbox';
      shared.checked=op.shared??(index==null);
      shared.title='共享网格，单独编辑时分离。关闭后生成一个可编辑网格。';
      field('shared','共享网格实例',shared);
      fields.graph=geometryEditor(content,op.graph,show,materials());
    }
    if(type==='curveDeform'){
      select('path','路径',[['arc','圆弧'],['curve','样条曲线']],op.control?'curve':'arc');
      numeric('angle','圆弧角度（°）',op.angle??45,'any',-360,360);
      numeric('first','样条偏移 1（mm）',op.control?.[0]??20,'any');
      numeric('last','样条偏移 2（mm）',op.control?.[1]??-20,'any');
      const sync=()=>{
        const arc=fields.path.value==='arc';
        fields.angle.parentElement.hidden=!arc;
        fields.first.parentElement.hidden=fields.last.parentElement.hidden=arc;
      };
      fields.path.onchange=sync;sync();
    }
    if(type==='shrinkwrap')numeric('mm','表面偏移（mm）',op.mm??0,'any');
    if(type==='solidify'){
      numeric('mm','厚度（局部 mm）',op.mm??2,'any',0.000001);
      select('direction','方向',[['in','向内'],['both','双向'],['out','向外']],op.direction??'in');
      const rim=document.createElement('input');rim.type='checkbox';rim.checked=op.rim!==false;
      field('rim','封边',rim);
    }
    if(type==='array')numeric('count','数量',op.count??4,1,2,128);
    if(type==='array'||type==='mirror')select('material','副本材质',[['shared','共享材质'],['unique','独立材质槽']],op.uniqueMaterial?'unique':'shared');
    if(['extrude','inset','bevel','mirror','array'].includes(type)){
      const label={extrude:op.axis?op.axis+' 轴距离':'法线距离',inset:'内插宽度',bevel:'倒角宽度',mirror:'镜像平面偏移',array:'间距'}[type];
      numeric('mm',label+'（mm）',op.mm==null?(type==='mirror'?0:10):op.mm*(axis==='Y'&&fields.axis?-1:1),'any',
        type==='bevel'||type==='inset'?0.000001:undefined);
    }
    if(type==='extrude')select('method','挤出方式',[['region','区域'],['normals','沿各顶点法线'],['individual','逐面']],op.method??'region');
    if(type==='vertexBevel'){
      numeric('mm','倒角宽度（mm）',op.mm??1,'any',.000001);
      numeric('segments','段数',op.roundCorners?op.segments??1:1,1,1,32);
    }
    if(type==='gridFill'){
      numeric('count','跨度（0 自动）',op.count??0,1,0);
      numeric('shift','偏移',op.shift??0,1);
    }
    if(type==='inset'){
      numeric('depth','深度（mm）',op.depth??0,'any',-1e7,1e7);
      const outset=document.createElement('input');outset.type='checkbox';outset.checked=!!op.outset;
      field('outset','向外内插',outset);
      const individual=document.createElement('input');individual.type='checkbox';individual.checked=!!op.individual;
      outset.onchange=()=>{if(outset.checked)individual.checked=false;};
      individual.onchange=()=>{if(individual.checked)outset.checked=false;};
      field('individual',index!=null&&!op.regionInset?'逐面内插（旧版非共面时自动启用）':'逐面内插',individual);
    }
    if(type==='weld'){
      numeric('mm','合并距离（局部 mm）',op.mm??studio.weld,'any',0);
      const centroid=document.createElement('input');centroid.type='checkbox';centroid.checked=op.centroid===true;
      field('centroid','向质心合并',centroid);
      const checkbox=document.createElement('input');
      checkbox.type='checkbox';checkbox.checked=op.useUnselected===true;
      checkbox.title='允许选中顶点焊到附近的未选中顶点；关闭向质心合并时保留目标位置';
      field('useUnselected','未选中项',checkbox);
      const sharp=document.createElement('input');
      sharp.type='checkbox';sharp.checked=op.sharpEdges===true;
      sharp.title='在焊缝两侧的自定义法线不连续时保留分离法线，并标记锐边';
      field('sharpEdges','锐边',sharp);
    }
    if(type==='bevel'||type==='autoBevel'){
      numeric('segments','段数',op.segments??1,1,1,32);
      numeric('profile','轮廓（两段及以上）',op.profile??.5,'any',.01,.99);
      const clamp=document.createElement('input');clamp.type='checkbox';
      clamp.checked=op.clampOverlap??(index==null);
      field('clampOverlap','限制重叠',clamp);
    }
    if(type==='loop')numeric('count','切割次数',op.count??1,1,1,64);
    if(type==='loop')numeric('factor','沿边位置（%）',100*(op.factor??.5),'any',.001,99.999);
    if(index==null&&!op.targets&&['extrude','inset','loop','bevel'].includes(type))
      select('scope','编辑范围',[['result','当前网格'],['source','原件及其镜像、阵列副本']],'result');
    if(['autoBevel','decimate','curveDeform','geometryNodes','shrinkwrap','solidify','array','mirror','difference','union','intersection','weightedNormals','subdivide'].includes(type)){
      const group=document.createElement('fieldset');
      group.className='modifier-display-options';group.setAttribute('aria-label','修改器显示');
      fields.display={};
      for(const [key,text] of [['viewport','视口'],['render','渲染'],['edit','编辑'],['cage','控制笼']]){
        const option=document.createElement('label'),control=document.createElement('input');
        control.type='checkbox';control.checked=op.display?.[key]!==false;
        option.append(control,text);group.append(option);fields.display[key]=control;
      }
      content.append(group);
    }
    if(index!=null&&fields.display){
      const enabled=document.createElement('input');enabled.type='checkbox';enabled.checked=!op.disabled;
      field('enabled','启用修改器',enabled);
      select('move','顺序',[[0,'保持位置'],[-1,'上移一层'],[1,'下移一层']],0);
    }
    if(['difference','union','intersection'].includes(type)){
      const repair=document.createElement('input');repair.type='checkbox';repair.checked=!!op.repair;
      repair.title='统一朝向，补平面开口，合并相交壳体。嵌套壳体也会填实。';
      field('repair','封口并合并壳体',repair);
      const robust=document.createElement('input');robust.type='checkbox';robust.checked=!!op.tolerant;
      field('tolerant','失败时体素修复（近似，重建 UV）',robust);
      if(op.cutters?.length>1){
        const group=document.createElement('input');group.type='checkbox';group.checked=true;
        field('collection','使用选中集合（'+op.cutters.length+' 件取并集）',group);
      }
    }
    if(['knifeProject','shrinkwrap','difference','union','intersection'].includes(type)){
      const choices=objects.filter(o=>o.id!==op.node).map(o=>[o.id,o.label]);
      if(op.cutter!=null&&!choices.some(([id])=>id===op.cutter))choices.push([op.cutter,op.cutterName??'物体 '+op.cutter]);
      const picker=select('cutter',type==='shrinkwrap'?'目标表面':type==='knifeProject'?'投影物体':'切割物体',choices,op.cutter);
      if(fields.collection){
        const sync=()=>picker.closest('label').hidden=fields.collection.checked;
        fields.collection.onchange=sync;sync();
      }
    }
  }
  function payload(){
    const op={...source},axis=fields.axis?.value;
    if(axis)op.axis={X:'X',Y:'Z',Z:'Y'}[axis];
    if(fields.mm)op.mm=fields.mm.valueAsNumber*(axis==='Y'?-1:1);
    if(op.type==='weld'&&!(op.mm>0))throw Error('合并距离必须大于零');
    if(fields.clip)Object.assign(op,{clip:fields.clip.value!=='off',flip:(fields.clip.value==='negative')!==(axis==='Y')});
    if(fields.ratio)op.factor=fields.ratio.valueAsNumber/100;
    if(fields.angle)op.angle=fields.angle.valueAsNumber;
    if(fields.path)op.control=fields.path.value==='curve'?[fields.first.valueAsNumber,fields.last.valueAsNumber]:null;
    if(fields.rim)Object.assign(op,{rim:fields.rim.checked,direction:fields.direction.value});
    if(fields.method)op.method=fields.method.value;
    if(fields.uvMode)Object.assign(op,{uvMode:fields.uvMode.value,useVerts:fields.useVerts.checked});
    if(fields.shift)op.shift=fields.shift.valueAsNumber;
    if(fields.individual)Object.assign(op,{individual:fields.individual.checked,outset:fields.outset.checked,depth:fields.depth.valueAsNumber});
    if(fields.centroid)op.centroid=fields.centroid.checked;
    if(fields.sharpEdges)op.sharpEdges=fields.sharpEdges.checked;
    if(fields.useUnselected)op.useUnselected=fields.useUnselected.checked;
    if(fields.spacing)Object.assign(op,{twist:fields.twist.valueAsNumber,ease:fields.spacing.value==='1'});
    if(fields.sections)Object.assign(op,{sections:fields.sections(),twist:fields.twist.valueAsNumber,cap:fields.cap.checked});
    if(fields.crease)op.factor=fields.crease.valueAsNumber;
    if(fields.nx)op.axis=[fields.nx.valueAsNumber,fields.nz.valueAsNumber,-fields.ny.valueAsNumber];
    if(fields.factor)op.factor=fields.factor.valueAsNumber/100;
    if(fields.scale)op.scale=fields.scale.valueAsNumber;
    if(fields.repair)op.repair=fields.repair.checked;
    if(fields.display)op.display=Object.fromEntries(Object.entries(fields.display).map(([name,input])=>[name,input.checked]));
    if(fields.enabled)op.disabled=!fields.enabled.checked;
    if(fields.targetFaces)Object.assign(op,{targetFaces:fields.targetFaces.valueAsNumber,
      curvature:fields.curvature.valueAsNumber,protect:fields.protect.checked,symmetry:fields.symmetry.checked});
    if(fields.viewportLevels)op.viewportLevels=fields.viewportLevels.valueAsNumber;
    if(fields.count)op.count=fields.count.valueAsNumber;
    if(fields.material)op.uniqueMaterial=fields.material.value==='unique';
    if(fields.profile)Object.assign(op,{profile:fields.profile.valueAsNumber,clampOverlap:fields.clampOverlap.checked});
    if(fields.segments)op.segments=fields.segments.valueAsNumber;
    if(fields.graph){
      op.graph=fields.graph.read();op.shared=fields.shared.checked;
      if(externalTarget(op.graph)){
        if(!fields.surface.value)throw Error('请选择散布表面或切割体');
        op.cutter=Number(fields.surface.value);
      }else delete op.cutter;
    }
    if(fields.cutter){
      if(fields.cutter.value==='')throw Error('需要另一个物体作为切割体');
      op.cutter=Number(fields.cutter.value);
      if(fields.tolerant){
        op.tolerant=fields.tolerant.checked;
        op.cutters=fields.collection?.checked?source.cutters:[op.cutter];
        op.cutter=op.cutters[0];
      }
    }
    return {operation:op,index,move:Number(fields.move?.value??0),beforeModifiers:fields.scope?.value==='source',recoverSelection:fields.recover?.checked===true,useCurrentMesh:fields.reset?.checked===true};
  }
  // Coalesce graph changes while the worker runs. Ignore obsolete responses
  // without locking the canvas or losing the focus of a numeric input.
  let graphBusy=false,graphQueued=false;
  async function graphPreview(){
    if(!fields.graph||!dialog.open||pending||!form.checkValidity())return;
    if(graphBusy){graphQueued=true;return;}
    const token=version;
    graphBusy=true;
    try{
      const body=payload();
      status.textContent='正在计算预览…';
      const result=await request(origin,{...body,preview:true,geometryViewer:fields.graph.viewer()});
      if(token!==version||!dialog.open)return;
      clear?.();clear=null;
      clear=preview(body.operation,result.parts);fields.graph.inspect(result.geometryDebug);
      status.textContent=(fields.graph.viewer()?'中间预览　':'组输出　')+result.faceCount+' 个面'+
        (result.paintLayers?.length?'　核对 '+result.paintLayers.length+' 层涂装':'');
    }catch(e){
      if(token===version&&dialog.open){
        clear?.();clear=null;fields.graph.inspect(null);
        status.textContent='预览失败　'+e.message;
      }
    }finally{
      graphBusy=false;
      if(graphQueued){graphQueued=false;void graphPreview();}
    }
  }
  async function apply(isPreview){
    if(isPreview&&fields.graph){clearTimeout(countTimer);return graphPreview();}
    if(!source||pending||(!isPreview&&submit.disabled)||!form.reportValidity())return;
    resetPreview();const token=version;
    try{
      const body=payload();
      if(fields.graph)graphQueued=false;
      pending=isPreview?'preview':'save';
      if(fields.graph)content.inert=true;
      for(const el of form.elements)el.disabled=true;
      if(isPreview)form.elements.cancel.disabled=false;
      status.textContent=isPreview?'正在计算预览…':'正在保存…';
      const result=await request(origin,{...body,preview:isPreview});
      if(token!==version||!dialog.open)return;
      if(isPreview){
        clear=preview(body.operation,result.parts);
        const layers=result.paintLayers??[];
        status.title=layers.length?'请核对高亮区域的涂装\n'+layers.join('、'):'';
        status.textContent=bevelHint(body.operation,result)+(body.operation.type==='weld'?'将合并 '+result.mergedCount+' 个顶点　':'')+
          result.faceCount+' 个面'+(layers.length?'　核对 '+layers.length+' 层涂装':'');
      }
      else dialog.close();
    }catch(e){
      if(token===version){
        failedPreview=isPreview;
        status.textContent=(isPreview?'预览失败　':'')+e.message;
        if(index!=null&&!fields.recover&&e.message.includes('可保留')){
          const input=document.createElement('input');input.type='checkbox';
          field('recover','仅重放仍存在的面（跳过缺失项）',input);
        }
        if(index==null&&source&&!fields.reset&&e.message.includes('操作栈之后源模型已更新')){
          const input=document.createElement('input');input.type='checkbox';field('reset','使用当前网格作为新起点',input);
        }
      }
    }
    finally{if(token===version){
      pending=false;content.inert=false;for(const el of form.elements)el.disabled=false;
      submit.disabled=failedPreview;
    }}
  }
  async function updateCount(){
    if(countInFlight){countQueued=true;return;}
    if(!dialog.open||source?.type!=='weld'||pending||!form.checkValidity())return;
    const token=version;
    countInFlight=true;
    try{
      const result=await request(origin,{...payload(),preview:true,countOnly:true});
      if(dialog.open&&token===version)status.textContent='将合并 '+result.mergedCount+' 个顶点';
    }catch(error){if(dialog.open&&token===version)status.textContent=error.message;}
    finally{
      countInFlight=false;
      if(countQueued){countQueued=false;void updateCount();}
    }
  }
  function scheduleCount(event){
    // Only the calibrated distance is local. A topology or stack change
    // invalidates the preview, and Apply always goes through the worker.
    if(clear?.update&&event?.target===fields.mm&&fields.mm){
      if(!form.checkValidity())return;
      if(clear.update(payload().operation))return;
    }
    if(fields.graph){
      if(pending==='save')return;
      clearTimeout(countTimer);version++;graphQueued=false;
      countTimer=setTimeout(graphPreview,190);return;
    }
    resetPreview();
    if(source?.type!=='weld'||!form.checkValidity())return;
    status.textContent='正在计算合并数量…';
    countTimer=setTimeout(updateCount,120);
  }
  form.oninput=scheduleCount;form.onsubmit=e=>{e.preventDefault();void apply(false);};
  form.elements.preview.onclick=()=>void apply(true);form.elements.cancel.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(pending==='save')e.preventDefault();};
  dialog.onclose=()=>{
    // close is queued. F9 may already have reopened the dialog and requested history.
    if(dialog.open)return;
    fields.graph?.dispose();graphQueued=false;resetPreview();pending=false;content.inert=false;for(const el of form.elements)el.disabled=false;focus();
  };
  return {
    async open(op,context,items,preferred){
      if(dialog.open)return;
      origin=context;objects=items;index=undefined;resetPreview();pending=false;content.inert=false;content.replaceChildren();
      for(const el of form.elements)el.disabled=false;
      const title=meshLabels[op?.type]??'建模操作栈';form.querySelector('h2').textContent=title;dialog.setAttribute('aria-label',title);
      controls(op);dialog.showModal();if(op?.type==='weld'||fields.graph)scheduleCount();
      if(!op){
        const token=version;
        try{
          const steps=await request(context,{history:true});if(!dialog.open||token!==version)return;
          if(!steps.length){status.textContent='当前工程没有网格操作';return;}
          const selector=select('step','操作',steps.map((s,i)=>[i,(i+1)+'  '+(s.disabled?'[停用] ':'')+meshLabels[s.type]+'  '+(items.find(o=>o.id===s.node)?.label??s.nodeName??'物体 '+s.node)]),preferred??steps.length-1);
          selector.closest('label').dataset.history='';
          const choose=()=>{
            resetPreview();index=Number(selector.value);const step=steps[index],added=step.type==='addPrimitive',fixed=['multires','autoQuad','quadPatch','dynamic','voxel','retopology'].includes(step.type)||
              (Object.hasOwn(objectEditLabels,step.type)&&!['subdivideEdges','bridgeEdges','dissolveEdges'].includes(step.type))||['deleteObjects','deleteElements','editLooseEdges','transformGeometry'].includes(step.type);
            controls(fixed?null:step);
            form.elements.preview.disabled=form.querySelector('[type="submit"]').disabled=fixed;
            if(fixed&&!added)status.textContent=meshLabels[step.type]+' · 可通过工程历史撤销';
            if(step.type==='weld'||fields.graph)scheduleCount();
            if(added)status.textContent=modelTemplates[step.shape]+'  游标位置 ('+step.position.join(', ')+')';
          };selector.onchange=choose;choose();
        }catch(e){if(dialog.open)status.textContent=e.message;}
      }
    },
    isOpen:()=>dialog.open,dispose(){fields.graph?.dispose();resetPreview();dialog.remove();}
  };
}
