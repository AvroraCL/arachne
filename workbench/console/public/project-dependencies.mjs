import {projectDependencies} from './uv-selection-geometry.mjs';
import {materialReferences} from './material-dependencies.mjs';
import {projectDocument} from './material-focus.mjs';

// Send identities and uses only. Never serialize geometry, keyframes or pixels.
export function inspectDependencies(document,scene,projects=[]){
  const doc=projectDocument(document),{paint:p,source}=doc,clip=p.animation??{};
  const resources=[],links=[],objects=new Map(),aliases=new Map();
  function add(kind,id,name){
    const key=[kind,String(id)];
    resources.push([key,name||String(id)]);
    return key;
  }
  const connect=(from,to,via)=>links.push([from,to,via]);
  const material=id=>['material',id];
  const slots=new Set([source.material,...Object.keys(p.textureSets??{}),...(scene.materials??[])]);
  for(const {nodeIndex,name,slots:assigned} of scene.objectSlots){
    const object=add('object',nodeIndex,Object.hasOwn(p.objectNames??{},name)?p.objectNames[name]:name);
    aliases.set(object[1],name);
    if(!objects.has(name))objects.set(name,[]);
    objects.get(name).push(object);
    for(const slot of assigned){
      slots.add(slot);
      connect(object,material(slot),'材质槽');
    }
  }
  for(const slot of slots)if(slot)add('material',slot);
  for(const [id,m] of Object.entries(p.materials??{}))add('library',id,m.name);
  for(const [slot,stack] of [[source.material,p],...Object.entries(p.textureSets??{})]){
    for(const layer of stack.layers)if(layer.materialId)
      connect(material(slot),['library',layer.materialId],layer.name||layer.id);
  }
  for(const [id,asset] of Object.entries(p.assets))add('image',id,asset.name);
  for(const [id,{uses}] of materialReferences(doc)){
    for(const {owner,location} of uses)
      connect(owner.library?['library',owner.library]:material(owner.slot),['image',id],location);
  }
  function objectRefs(name){
    if(name==='*')return [add('model','*','整个模型')];
    return objects.get(name)??[['object','?'+name]];
  }
  for(const [kind,list] of [['bone',clip.bones],['shape',clip.shapes]]){
    for(const item of list??[]){
      const key=add(kind,item.id,item.name);
      for(const object of [item.object,...Object.keys(item.bindings??{})])if(object)
        for(const target of objectRefs(object))connect(key,target,'绑定');
    }
  }
  const lights=new Map(p.renderLighting?.lights?.map(l=>[l.id,l.name]));
  const layers=new Map(p.layers.map(l=>[l.id,l.name]));
  function targets(kind,id){
    switch(kind){
      case 'object':return objectRefs(id);
      case 'camera':return [add('camera',id,'活动视图')];
      case 'light':if(lights.has(id))add('light',id,lights.get(id));break;
      case 'opacity':
        if(layers.has(id)){
          add('opacity',id,layers.get(id));
          connect(material(source.material),['opacity',id],'图层');
        }
        break;
      case 'ik':return [['bone',id]];
    }
    return [[kind,id]];
  }
  let next=0;
  function motion(track,label){
    const {kind,target,parent,sourceKind,source:driver}=track;
    const display=kind==='object'?(target==='*'?'整个模型':p.objectNames?.[target]):
      kind==='opacity'?layers.get(target):kind==='light'?lights.get(target):kind==='camera'?'活动视图':null;
    const item=add('animation',next++,label+' / '+(display||target));
    for(const to of targets(kind,target))connect(item,to,'动画目标');
    if(kind==='object'&&parent)for(const to of objectRefs(parent))connect(item,to,'父物体');
    if(sourceKind)for(const to of targets(sourceKind,driver))connect(item,to,'驱动来源');
  }
  for(const track of clip.tracks??[])motion(track,'轨道');
  for(const item of clip.actions??[])motion(item.track,'动作 '+item.name);
  for(const item of clip.strips??[])motion(item.action,'片段 '+item.name);
  for(const driver of clip.drivers??[])motion(driver,'驱动');
  const revisions=new Map(projects.map(item=>[item.id,item.revision]));
  for(const link of p.assetLinks??[]){
    const key=['external',link.id],rev=revisions.get(link.source);
    if(rev!=null)add('external',link.id,link.label+(rev!==link.revision?'（源有更新）':''));
    if(link.kind==='material')connect(material(link.target),key,link.label);
    else for(const name of link.names??[]){
      for(const obj of objectRefs('L'+link.id.slice(0,8)+'_'+name))connect(obj,key,link.label);
    }
  }
  const graph=projectDependencies({resources,links});
  for(const row of graph.rows)if(row.kind==='object')row.original=aliases.get(row.id);
  return graph;
}
