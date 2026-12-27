// Native examples retain the original zero-based [node, primitive, face]
// coordinates. Older kernels provide these without the optional diagnosis.
const line=value=>value.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,' ').trim();
export function transferExamples(row,objectNames={}){
  return (row.examples??[]).map(([node,primitive,face],i)=>{
    const {object,reason}=row.checks?.[i]??{};
    const alias=object&&Object.hasOwn(objectNames,object)&&objectNames[object];
    return {node,primitive,face,label:line(alias||object||''),material:line(row.material),
      hint:reason||'请检查模型位置和 UV 接缝'};
  });
}
// The denominator is the replacement mesh's painted faces. Removed old
// faces are reported separately. Never round a partial match to 100%.
export function transferCoverage(summary){
  let matched=0,total=0;
  for(const row of summary){
    matched+=row.matched;
    total+=row.matched+row.missed;
  }
  if(!total)return '无待迁移面';
  const rate=Number((matched*100/total).toFixed(2));
  const percent=rate===100&&matched<total?'>99.99':rate===0&&matched?'<0.01':rate;
  return '涂装面匹配 '+matched.toLocaleString('zh-CN')+' / '+total.toLocaleString('zh-CN')+'（'+percent+'%）';
}

export function transferReport(summary,objectNames={},restoredOrder=false,orderChanges={},orderChangeTotal,remappedObjects,unusedTransfers=[]){
  const lines=[restoredOrder?'Blender 改变了物体或材质槽顺序。已核对几何、变换、材质分配和 UV。是否按原工程顺序更新模型？'
    :summary.length?'模型拓扑或 UV 已改变。是否迁移涂装并更新模型？'
    :unusedTransfers.length?'模型材质已核对。是否更新模型？':'动画顶点绑定已核对。是否更新模型？'];
  if(summary.length)lines.push(transferCoverage(summary)+'，涉及 '+summary.length+' 个材质');
  if(unusedTransfers.length){
    const names=unusedTransfers.slice(0,4).map(name=>line(name).slice(0,48)).join('、');
    lines.push('保留未指派材质，不重投射：'+names+(unusedTransfers.length>4?' 等 '+unusedTransfers.length+' 项':''));
  }
  if(remappedObjects)lines.push('将同步迁移 '+remappedObjects+' 个物体的动画顶点绑定');
  if(restoredOrder){
    const entries=Object.entries(orderChanges);
    const count=orderChangeTotal??entries.length;
    if(count)lines.push('改动 '+count+' 个物体');
    else lines.push('仅恢复顺序，顶点与 UV 未改变');
    const actions={positions:'顶点移动，保留原涂装',uv:summary.length?'UV 调整，按下方材质方案迁移':'UV 调整',slots:'恢复材质槽顺序，保留原分配'};
    for(const [node,{object,kind}] of entries.slice(0,8)){
      const alias=Object.hasOwn(objectNames,object)&&objectNames[object];
      const label=line(alias||object).slice(0,48);
      lines.push(label+'（物体 #'+node+'）　'+(actions[kind]||'请检查变更'));
    }
    if(count>8)lines.push('另有 '+(count-8)+' 个物体发生变化');
  }
  const rows=[...summary].sort((a,b)=>Number(!!b.missed)-Number(!!a.missed));
  for(const row of rows){
    const {material,matched,missed,removed,examples=[],tiled}=row;
    if(restoredOrder&&!missed&&!removed&&!examples.length){
      if(tiled)lines.push(line(material)+'　沿用原 UDIM 坐标和瓦片');
      continue;
    }
    lines.push(line(material)+(tiled?'　沿用原 UDIM 坐标和瓦片':'')+
      '　匹配 '+matched+' 面，未匹配 '+missed+' 面，旧面未复用 '+removed);
    const groups=new Map();
    transferExamples(row,objectNames).forEach(({node,primitive,face,label,hint})=>{
      const where=(label?label+'（物体 #'+node+'）':'物体 #'+node)+'，图元 #'+primitive;
      const key=JSON.stringify([node,primitive,hint]);
      if(!groups.has(key))groups.set(key,{where,hint,faces:[]});
      groups.get(key).faces.push('#'+face);
    });
    for(const {where,hint,faces} of groups.values()){
      lines.push(where+'，三角面 '+faces.join('、')+'　'+hint);
    }
    if(examples.length&&missed>examples.length)lines.push('另有 '+(missed-examples.length)+' 面未列出');
  }
  if(summary.some(row=>row.missed))lines.push('编号从 0 开始。未匹配的面可能需要补绘。');
  lines.push(summary.length?'原图层保留，更新后可撤销。':'更新后可撤销。');
  return lines.join('\n');
}
