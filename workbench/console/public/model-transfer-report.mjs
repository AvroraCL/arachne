// Native examples retain the original zero-based [node, primitive, face]
// coordinates. Older kernels provide these without the optional diagnosis.
const line=value=>value.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g,' ').trim();
export function transferReport(summary,objectNames={}){
  const lines=['模型拓扑或 UV 已改变。是否迁移涂装并更新模型？'];
  const rows=[...summary].sort((a,b)=>Number(!!b.missed)-Number(!!a.missed));
  for(const {material,matched,missed,removed,examples=[],checks=[],tiled} of rows){
    lines.push(line(material)+(tiled?'　沿用原 UDIM 坐标和瓦片':'')+
      '　匹配 '+matched+' 面，未匹配 '+missed+' 面，旧面未复用 '+removed);
    const groups=new Map();
    examples.forEach(([node,primitive,face],i)=>{
      const {object,reason}=checks[i]??{};
      const alias=object&&Object.hasOwn(objectNames,object)&&objectNames[object];
      const label=line(alias||object||'');
      const where=(label?label+'（物体 #'+node+'）':'物体 #'+node)+'，图元 #'+primitive;
      const hint=reason||'请检查模型位置和 UV 接缝';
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
