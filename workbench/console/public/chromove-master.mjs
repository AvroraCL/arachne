// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
// A placement always references the master by content id. Proxies are disposable.
export function checkMaster(previous,next){
  if(!previous?.width||!previous.height||!next?.width||!next.height)throw Error('无法读取原件尺寸');
  if(next.width*previous.height!==previous.width*next.height)
    throw Error('宽高比不同，请先对齐原画布，避免改变投影范围');
  if(next.width<previous.width)throw Error('新文件的分辨率较低，请选择同尺寸或更清晰的原件');
}
export function sourceWarnings(doc,slots){
  const result=new Map();
  for(const slot of slots){
    const stack=slot===doc?.source?.material?doc.paint:doc?.paint?.textureSets?.[slot];
    const byId=new Map((stack?.layers||[]).map(l=>[l.id,l]));
    for(const layer of byId.values()){
      if(layer.kind!=='decal'||layer.text||!layer.projector)continue;
      let node=layer,hidden=false;
      for(let i=0;node&&i<byId.size;i++,node=byId.get(node.parentId)){
        if(node.visible===false||node.opacity===0){hidden=true;break;}
      }
      const a=doc.paint.assets?.[layer.image];
      if(!hidden&&a?.width&&Math.max(a.width,a.height)<=1024)
        result.set(layer.image,layer.name+' · '+a.width+' × '+a.height);
    }
  }
  return [...result.values()];
}
