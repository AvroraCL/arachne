// A UDIM tile can share the same image with a different tile or a material
// layer. Rewrite only these bindings, never the registered asset globally.
export function tilePaintBindings(tile){
  const references=[];
  function add(target,key){
    if(target?.[key])references.push([target,key]);
  }
  add(tile,'asset');
  for(const map of Object.values(tile?.maps??{}))add(map,'asset');
  for(const layer of tile?.layers??[])for(const key of ['asset','source','mask'])add(layer,key);
  return references;
}

export function tilePaintWarning(tile,{method,rotate,correct}){
  if(tile?.maps?.normal?.asset&&(method==='unwrap'||rotate||correct)){
    return '独立法线贴图需要保持切线方向。请使用打包并关闭旋转和比例校正。';
  }
}
