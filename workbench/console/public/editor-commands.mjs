// A panel contributes its live menu items, not a second set of operators.
// Only the hovered (or last focused) area contributes to the search dialog.
const providers=new WeakMap();
const terms=[
  ['顶点倒角','bevel vertices vertex chamfer'],['栅格填充','grid fill 网格填充'],['拓扑检查','mesh diagnostics non-manifold 非流形'],
  ['倒角修改器','bevel modifier'],['缩裹','shrinkwrap 贴合'],['简化','decimate 减面'],['曲线变形','curve bend'],
  ['指定材质','assign material 分配材质 赋予材质 新建材质 独立副本'],
  ['复制','duplicate copy'],['分离','separate split'],['合并','join merge'],['三角化','triangulate'],['转四边','tris to quads'],
  ['法线','normals flip recalculate'],['缝合边','seam'],['原点','origin'],['应用变换','apply transforms'],['底面贴地','ground floor'],
  ['清除变换','clear transforms'],['父级','parent'],['对齐与分布','align distribute 分布 等距 间距 对齐'],
  ['平直渲染','shade flat'],['平滑','smooth'],['按距离合并','merge by distance weld 焊接'],
  ['倒角','bevel'],['环切','loop cut'],['内插','inset'],['挤出','extrude'],['阵列','array'],['镜像','mirror'],
  ['差集','boolean difference'],['删除','delete remove'],['隐藏','hide'],['显示全部','unhide'],['按名称','select by name'],
  ['活动相机','camera 摄像机'],['摄像机','camera 相机'],['侧边栏','sidebar 侧栏'],
  ['自动展开','unwrap'],['自动打包','pack islands 校正比例 纹素密度'],['检查 UV','inspect stretch 拉伸 重叠'],
  ['密度','texel density'],['重叠','overlap'],['拉伸','stretch'],['参数化图形','parametric shape marking 精密标识 标记'],
  ['封闭开口','fill face 补面 封口 填充'],['桥接循环边','bridge edge loops'],
  ['切刀','knife cut 切割'],['融并顶点','dissolve vertices 溶解顶点'],['融并边','dissolve edges 溶解边'],
  ['顶点滑移','vertex slide 顶点滑动'],['边滑移','edge slide 边滑动'],['比例编辑','proportional editing 软选择'],
  ['立方体','cube'],['平面','plane'],['棱角球','icosphere 二十面体球'],['UV 球体','sphere'],['圆锥体','cone'],
  ['圆环体','torus'],['圆盘','circle'],['圆柱体','cylinder'],['网格','mesh'],['图层','layer']
];

export function registerEditorCommands(ctx,signal,focus,read){
  const {root,project}=ctx;
  if(!root)return;
  const provider={project,read,focus,error:ctx.error};
  providers.set(root,provider);
  const clear=()=>{if(providers.get(root)===provider)providers.delete(root);};
  signal?.addEventListener('abort',clear,{once:true});
  return clear;
}

export function flattenCommands(groups){
  const entries=[];
  function visit(group,items){
    for(const item of items){
      if(!item||!item.label)continue;
      const prepare=item.enabled===false;
      if(prepare&&(!item.reason||typeof item.prepare!=='function'||item.children))continue;
      if(Array.isArray(item.children)){
        visit(group+' › '+item.label,item.children);
      }else if(prepare||typeof item.run==='function'){
        const name=item.label,path=group+' '+name;
        const keywords=terms.filter(([key])=>path.includes(key)).map(row=>row[1]);
        const shortcut=item.shortcut||'';
        entries.push({name,group,shortcut,run:prepare?item.prepare:item.run,
          reason:prepare?item.reason:null,
          search:[name,group,group.replaceAll(' › ','')+name,item.keys,shortcut,shortcut.replaceAll(' ','+'),...keywords].join(' ')});
      }
    }
  }
  for(const [group,items] of groups)visit(group,items);
  return entries;
}

export function currentEditorCommands(){
  const root=document.querySelector('.editor-area:hover')??document.activeElement?.closest('.editor-area')??
    document.querySelector('.editor-area[data-active-area]');
  // Include one live layer stack and timeline in the workspace, preferring the
  // hovered instance when the user has split an editor. Never use suspended tabs.
  const roots=[root];
  for(const kind of ['layers','timeline']){
    if(root?.dataset.editor===kind)continue;
    const peer=document.querySelector('.editor-area[data-editor="'+kind+'"]:not([inert] *)');
    if(peer)roots.push(peer);
  }
  const unique=new Map();
  for(const area of roots)for(const command of commandsForArea(area)){
    const id=JSON.stringify([command.group,command.name]);
    if(!unique.has(id))unique.set(id,{...command,id});
  }
  return [...unique.values()];
}

function commandsForArea(root){
  const provider=providers.get(root);
  if(!provider||!root.getClientRects().length||root.closest('[inert]'))return [];
  const {project,read,focus,error}=provider,doc=project.document;
  if(!doc)return [];
  const valid=()=>providers.get(root)===provider&&root.isConnected&&doc.id===project.document?.id&&doc.revision===project.document?.revision;
  return flattenCommands(read()).map(entry=>({...entry,valid,invoke(){
    if(!valid()){error(Error('工程已变化，请重新搜索命令'));return;}
    focus?.();
    try{Promise.resolve(entry.run()).catch(error);}catch(e){error(e);}
  }}));
}
