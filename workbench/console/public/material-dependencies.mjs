import {layerLockOwner} from './paint-layer-tree.mjs';

// Enumerate only editable material references. Never rewrite an arbitrary
// matching string, baked projection, text source or composite tile cache.
export function materialReferences({paint,source}){
  const refs=new Map();
  function add(id,location,owner,path,blocked){
    if(typeof id!=='string'||!id)return;
    if(!refs.has(id))refs.set(id,{id,asset:paint.assets[id],uses:[]});
    refs.get(id).uses.push({location,owner,path,blocked});
  }
  function graph(g,name,owner){
    for(const node of g?.nodes??[])if(node.type==='image')
      add(node.params?.asset,name+' / '+(node.label||node.id),{target:node.params,...owner},['asset']);
  }
  for(const [slot,stack] of [[source.material,paint],...Object.entries(paint.textureSets??{})]){
    graph(stack.materialGraph,slot+' / 节点',{slot});
    for(const layer of stack.layers){
      const owner={layer,slot};
      const blocked=layerLockOwner(stack.layers,layer)?'图层已锁定':null;
      const track=(id,label,path,reason)=>add(id,slot+' / '+layer.name+' / '+label,owner,path,blocked||reason);
      track(layer.image,'图像',['image'],layer.text?'请编辑文字图层':null);
      track(layer.mask,'蒙版',['mask'],layer.text?'请编辑文字图层':null);
      for(const [key,id] of Object.entries(layer.maps??{}))
        track(id,key,['maps',key],layer.documentMaps?.[key]?'请编辑图像文档':null);
      for(const field of ['maskEffects','layerEffects'])
        layer[field]?.forEach((effect,i)=>track(effect.asset,'效果 '+(i+1),[field,i,'asset']));
    }
  }
  for(const [library,material] of Object.entries(paint.materials??{}))graph(material.graph,'材质库 / '+material.name,{library});
  for(const [slot,layout] of Object.entries(paint.textureLayout??{})){
    for(const tile of layout.tiles){
      const maps={...tile.maps,color:tile};
      for(const [channel,map] of Object.entries(maps)){
        const layered=tile.layers?.some(l=>l.channel===channel);
        add(map.asset,slot+' / '+tile.number+' / '+channel,{slot,target:map,side:tile.size||layout.size},['asset'],layered?'含笔触，请在瓦片中编辑':null);
      }
    }
  }
  return refs;
}

// Build all patches from one snapshot, including swaps and linked instances.
export function replacementPlan(doc,ids,uploaded){
  if(!Array.isArray(ids)||!ids.length||ids.length!==uploaded.length||new Set(ids).size!==ids.length)
    throw Error('贴图替换列表无效');
  const refs=materialReferences(doc),updates=new Map(),direct=[];
  ids.forEach((id,i)=>{
    const ref=refs.get(id),next=uploaded[i].id;
    if(!ref||!ref.asset)throw Error('找不到原始贴图引用');
    if(id===next)return;
    for(const {location,owner,path,blocked} of ref.uses){
      if(blocked)throw Error(location+'　'+blocked);
      const [field,...keys]=path;
      if(!owner.layer){
        const asset=doc.paint.assets[next];
        if(owner.side&&(owner.side!==asset?.width||owner.side!==asset.height))
          throw Error(location+'　贴图尺寸必须为 '+owner.side+' × '+owner.side);
        direct.push({owner:owner.target,field,next});
        continue;
      }
      if(!updates.has(owner.slot))updates.set(owner.slot,new Map());
      const stack=updates.get(owner.slot),layer=owner.layer;
      if(!stack.has(layer.id))stack.set(layer.id,{op:'update',id:layer.id,patch:{}});
      const {patch}=stack.get(layer.id);
      if(!keys.length){patch[field]=next;continue;}
      patch[field]??=structuredClone(layer[field]);
      const last=keys.pop();
      keys.reduce((item,k)=>item[k],patch[field])[last]=next;
    }
  });
  if(!updates.size&&!direct.length)throw Error('选中的贴图内容没有变化');
  return {updates,direct};
}

export function matchOriginalNames(refs,files){
  const unique=items=>{
    const index=new Map();
    for(const [original,item] of items){
      const name=original.normalize('NFC').toLowerCase();
      index.set(name,index.has(name)?null:item);
    }
    return index;
  };
  const source=unique(Array.from(refs.values(),r=>[r.asset?.name||r.id,r]));
  const picked=unique(Array.from(files,f=>[f.name,f])),matches=new Map();
  for(const [name,file] of picked){
    const ref=source.get(name);
    if(file&&ref?.asset&&!ref.uses.some(u=>u.blocked))matches.set(ref.id,file);
  }
  return matches;
}
