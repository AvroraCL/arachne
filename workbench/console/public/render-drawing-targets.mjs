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
    const layers=pass==='all'?[]:image.layers.filter(canReplaceFrame).reverse();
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
