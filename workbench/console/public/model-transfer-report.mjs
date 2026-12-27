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
export function transferReport(summary,objectNames={},restoredOrder=false,orderChanges={}){
  const lines=[restoredOrder?'Blender 改变了物体或材质槽顺序。已核对几何、变换、材质分配和 UV。是否按原工程顺序更新模型？'
    :'模型拓扑或 UV 已改变。是否迁移涂装并更新模型？'];
  if(restoredOrder){
    const entries=Object.entries(orderChanges);
    const actions={positions:'顶点移动，保留原涂装',uv:'UV 调整，按下方材质方案迁移',slots:'恢复材质槽顺序，保留原分配'};
    for(const [node,{object,kind}] of entries.slice(0,8)){
      const alias=Object.hasOwn(objectNames,object)&&objectNames[object];
      const label=line(alias||object).slice(0,48);
      lines.push(label+'（物体 #'+node+'）　'+(actions[kind]||'请检查变更'));
    }
    if(entries.length>8)lines.push('另有 '+(entries.length-8)+' 个物体发生变化');
  }
  const rows=[...summary].sort((a,b)=>Number(!!b.missed)-Number(!!a.missed));
  for(const row of rows){
    const {material,matched,missed,removed,examples=[],tiled}=row;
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
  lines.push('原图层保留，更新后可撤销。');
  return lines.join('\n');
}
