export const shadingModes=[
  ['smooth','平滑渲染','sphere'],['flat','平直渲染','meshObject'],
  ['auto','自动平滑渲染','settings'],['original','恢复原始法线','undo']
];
function shadingSpec(mode,angle){
  if(mode==='smooth'||mode==='flat')return {mode};
  if(mode==='auto'&&Number.isFinite(angle)&&angle>=0&&angle<=180)return {mode,angle};
  throw Error('请选择有效的着色方式，自动平滑角度应为 0–180°');
}
export function validateObjectShading(value){
  if(value===undefined)return;
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('物体着色格式错误');
  for(const [key,spec] of Object.entries(value)){
    if(!Number.isSafeInteger(Number(key))||String(Number(key))!==key||!spec)throw Error('物体着色目标无效');
    shadingSpec(spec.mode,spec.angle);
  }
}
export function changeObjectShading(paint,{objects,mode,angle=30}){
  if(!Array.isArray(objects)||!objects.length||!objects.every(Number.isSafeInteger))throw Error('请选择物体');
  const values=new Map(Object.entries(paint.objectShading??{}));
  for(const id of objects){
    if(mode==='original')values.delete(String(id));
    else values.set(String(id),shadingSpec(mode,angle));
  }
  if(values.size)paint.objectShading=Object.fromEntries(values);
  else delete paint.objectShading;
}
export function shadingMenu(project,objects,origin){
  const saved=project.document.paint.objectShading??{};
  const current=objects.map(id=>saved[id]);
  const angle=current.every(s=>s?.angle===current[0]?.angle)?current[0]?.angle??30:30;
  return shadingModes.filter(([mode])=>mode!=='original'||current.some(Boolean)).map(([mode,label,icon])=>({
    label,icon,shortcut:[current.every(s=>s?.mode===mode)?'✓':'',mode==='auto'?angle+'°':''].filter(Boolean).join(' '),
    run:()=>project.commands([{op:'shadeObjects',objects,mode,angle}],origin)
  }));
}
