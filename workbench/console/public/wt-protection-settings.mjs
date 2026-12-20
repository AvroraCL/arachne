import {collectionSubtreeIds,normalizeSceneCollections} from './scene-collections.mjs';

const key=id=>'arachne.wt-protection.v1.'+id;
export const collectionIds=value=>Array.isArray(value)?value:[value];
export function protectionMembers(doc,collection){
  const {collections,members}=normalizeSceneCollections(doc.paint.sceneCollections);
  const ids=new Set(),names=[];
  for(const id of new Set(collectionIds(collection))){
    const target=collections.find(c=>c.id===id);
    if(!target)throw Error('保护合集已删除，请重新设置原始贴图保护');
    names.push(target.name);
    for(const item of collectionSubtreeIds(collections,id))ids.add(item);
  }
  const objects=Object.keys(members).filter(name=>ids.has(members[name])).sort();
  if(!objects.length)throw Error('保护合集中没有物体');
  return {objects,name:names.join('、')};
}

export function savedProtections(id){
  const data=localStorage.getItem(key(id));
  if(data===null)return [];
  return validateProtections(JSON.parse(data));
}
export function validateProtections(settings){
  if(!Array.isArray(settings)||new Set(settings.map(r=>r?.slot)).size!==settings.length||!settings.every(s=>s&&typeof s.slot==='string'&&
    collectionIds(s.collection).length&&collectionIds(s.collection).every(id=>typeof id==='string'&&id)&&
    Array.isArray(s.objects)&&s.objects.every(name=>typeof name==='string')&&
    /^[a-f0-9]{64}$/.test(s.model)))
    throw Error('原图保护记录损坏');
  return settings;
}
export function saveProtection(id,slot,rule){
  const settings=savedProtections(id).filter(r=>r.slot!==slot);
  if(rule)settings.push({...rule,slot});
  if(settings.length)localStorage.setItem(key(id),JSON.stringify(settings));
  else localStorage.removeItem(key(id));
  window.dispatchEvent(new Event('wt-protection-change'));
}

export function protectionPlan(doc,groups,enabled,settings=savedProtections(doc.id)){
  return settings.filter(rule=>groups.some(g=>g.slot===rule.slot)).map(rule=>{
    if(!enabled)throw Error('存在原图保护规则，请先启用原始贴图保护插件');
    const {objects,name}=protectionMembers(doc,rule.collection);
    if(objects.length!==rule.objects.length||objects.some((n,i)=>rule.objects[i]!==n))
      throw Error(name+' 的成员已变化，请重新预览并应用原图保护');
    return {...rule,name,objects};
  });
}
