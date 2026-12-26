import {layerLockOwner} from './paint-layer-tree.mjs';

export function followsSingleFrame(doc,job){
  return job.type==='paint-render'&&!job.renderBookmark&&!job.retryOf&&
    !job.paintSettings?.viewLayer&&!doc.paint.renderRegion?.enabled;
}

// A text layer also has a raster asset. Replacing it would lose editable text.
export function canReplaceFrame(layer){
  return layer?.kind==='image'&&!!layer.asset&&!layer.text&&!layer.embedded&&!layer.writeChannel;
}

export function frameActions(doc,send,dimensions,pass){
  const documents=Object.entries(doc.paint.imageDocuments??{});
  return documents.map(([documentId,image],index)=>{
    const layers=pass==='all'?[]:image.layers.filter(l=>canReplaceFrame(l)&&!l.renderLink?.pick).reverse();
    const children=[{label:pass==='all'?'置入全部通道':'置入为新图层',icon:'plus',run:()=>send({documentId})}];
    if(pass)children.push({label:'置入并关联',icon:'chain',run:()=>send({documentId,link:true})});
    const duplicate=documents.some(([id,item])=>id!==documentId&&item.name===image.name);
    const counts=new Map();
    for(const layer of layers)counts.set(layer.name,(counts.get(layer.name)||0)+1);
    if(layers.length)children.push(null);
    for(const layer of layers){
      const locked=!!layerLockOwner(image.layers,layer);
      const prior=doc.paint.assets?.[layer.asset];
      const mismatch=dimensions&&prior&&prior.width*dimensions[1]!==prior.height*dimensions[0];
      const suffix=counts.get(layer.name)>1?'（从上数第 '+(image.layers.length-image.layers.indexOf(layer))+' 层）':'';
      children.push({label:'替换 '+layer.name+suffix,icon:layer.renderLink?'chain':'image',enabled:!locked&&!mismatch,
        title:locked?'图层或上级组已锁定':mismatch?'宽高比不同，请置入为新图层':'保留位置、变换和蒙版，需要相同宽高比',
        run:()=>send({documentId,layerId:layer.id})});
    }
    return {label:duplicate?image.name+'（画板 '+(index+1)+'）':image.name,icon:'image',shortcut:image.width+' × '+image.height,children};
  });
}

// These are the native geometry attachments. Legacy passesUrl files and
// third-party EXRs can have unrelated channel layouts.
export const drawingPasses=Object.freeze({
  beauty:'成图',normal:'世界法线',depth:'深度',shadow:'主灯遮挡',object:'物体 ID',material:'材质 ID'
});
export function hasDrawingPasses(job){
  return job.type==='paint-render'&&job.paintSettings?.multilayer===true&&!!job.outputUrl&&!job.extensionRenderer;
}
export function selectedPasses(job,passes){
  if(passes===undefined)return ['beauty'];
  if(!Array.isArray(passes)||!passes.length||passes.length>6||new Set(passes).size!==passes.length)
    throw Error('渲染通道列表无效');
  if(passes.length===1&&passes[0]==='all')passes=Object.keys(drawingPasses);
  if(!passes.every(id=>typeof id==='string'&&Object.hasOwn(drawingPasses,id)))
    throw Error('请选择成图、世界法线、深度、主灯遮挡、物体 ID 或材质 ID');
  if(!hasDrawingPasses(job)&&passes.some(id=>id!=='beauty'))
    throw Error('请先使用内置渲染器输出多层 EXR');
  return passes;
}

export function passActions(job,doc,send,size){
  if(!hasDrawingPasses(job))return [];
  const menu=(pass)=>{
    const place=target=>send({...target,passes:[pass]});
    const existing=frameActions(doc,place,size,pass);
    return [
      {label:'新建画板',icon:'image',run:()=>place({})},
      {label:'新建关联画板',icon:'chain',run:()=>place({link:true})},
      ...(existing.length?[null,...existing]:[])
    ];
  };
  return [{label:'分通道送至绘制',icon:'layers',children:[
    {label:'全部通道',icon:'layers',title:'保留成图，另加五个默认隐藏的数据层',children:menu('all')},null,
    ...Object.entries(drawingPasses).slice(1).map(([id,label])=>({label,icon:'image',
      title:({depth:'按本帧深度范围映射，近白远黑',normal:'世界坐标，XYZ 映射到 RGB',shadow:'白色表示主灯被遮挡'})[id]??'不同 ID 显示为不同纯色',
      children:menu(id)}))
  ]}];
}

// A numeric selection is scoped to the originating frame. Subsequent frames
// must resolve its unique name again, since GPU material IDs depend on draw order.
export function renderPick(job,{pick,color,layerId,passes},target){
  if(pick===undefined&&color===undefined)return;
  if(!hasDrawingPasses(job))throw Error('请先使用内置渲染器输出多层 EXR');
  if(layerId!==undefined||passes!==undefined)throw Error('着色选区单独置入新图层');
  if(target?.colorSpace==='linear')throw Error('请在颜色画板上创建着色选区');
  if(!['object','material'].includes(pick?.kind)||Object.keys(pick).length!==2||
      !(Number.isInteger(pick.id)&&pick.id>0&&pick.id<=16777215||typeof pick.name==='string'&&pick.name.length>0&&pick.name.length<=1024))
    throw Error('请选择有效的物体或材质名称或 ID');
  if(color!==undefined&&(typeof color!=='string'||!/^#[0-9a-f]{6}$/i.test(color)))throw Error('请使用 #rrggbb 格式的颜色');
  return pick;
}

// Each matte holds a PNG writer and one 16-bit grayscale/alpha row.
// Linked boards may outlive several edits, so refresh in bounded groups.
export const renderPickLimit=64;

export function renderTints(job,request,target,layerLimit){
  const {pick,picks,color,colors,passes,layerId}=request;
  if(pick===undefined&&picks===undefined&&color===undefined&&colors===undefined)return [];
  if((picks!==undefined||colors!==undefined)&&
      (pick!==undefined||!Array.isArray(picks)||!picks.length||picks.length>renderPickLimit)){
    throw Error('每批请选择 1 到 '+renderPickLimit+' 个物体或材质');
  }
  const list=picks??[pick];
  if(colors!==undefined&&(color!==undefined||!Array.isArray(colors)||colors.length!==list.length))
    throw Error('请指定共用颜色，或为每个目标各指定一个颜色');
  if((target?.layers?.length??1)+list.length>layerLimit)throw Error('目标画板图层数量已达上限');
  const seen=new Set();
  return list.map((item,i)=>{
    const shade=colors===undefined?(color===undefined?'#ff7a26':color):colors[i];
    const targetPick=renderPick(job,{pick:item,color:shade,passes,layerId},target);
    const key=JSON.stringify([targetPick.kind,targetPick.id??targetPick.name]);
    if(seen.has(key))throw Error('同一个目标重复选择');
    seen.add(key);
    return {pick:targetPick,color:shade};
  });
}

export function pickLabel(selection){
  return (selection.kind==='object'?'物体 ':'材质 ')+Array.from(selection.name||'#'+selection.id).slice(0,45).join('');
}

export function linkedPassPlan(targets){
  const passes=new Set(),picks=[],keys=new Map();
  for(const item of targets){
    const {pick,pass}=item.layer.renderLink;
    if(!pick){item.pass=pass??'beauty';passes.add(item.pass);continue;}
    const key=JSON.stringify([pick.kind,pick.name]);
    if(!keys.has(key)){keys.set(key,'pick-'+picks.length);picks.push(pick);}
    item.pass=keys.get(key);
  }
  return {passes:[...passes],picks};
}
