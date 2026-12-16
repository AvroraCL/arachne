// wt-assets emits one mesh per source object. Fork only materials used by
// different objects; keep the original geometry, UVs and embedded images.
import {vehicleTextureSources} from './vehicle-texture-source.mjs';

export async function independentMaterials(blob,split=true){
  const header=new DataView(await blob.slice(0,20).arrayBuffer());
  const end=20+header.getUint32(12,true);
  if(header.getUint32(0,true)!==0x46546c67||header.getUint32(4,true)!==2||
      header.getUint32(8,true)!==blob.size||header.getUint32(16,true)!==0x4e4f534a||end+8>blob.size)
    throw Error('Invalid preview GLB');
  const doc=JSON.parse(await blob.slice(20,end).text());
  const sources=vehicleTextureSources(doc);
  for(const mat of doc.materials){
    const source=sources.get(mat.name);
    if(source?.normalLoaded)mat.extras.arachneTexture.normalKey=source.normalFrom;
  }
  const owned=new Set(),names=new Set(doc.materials.map(m=>m.name));
  const count=doc.materials.length;
  if(split)for(const node of doc.nodes){
    const local=new Map();
    for(const primitive of doc.meshes[node.mesh].primitives){
      const id=primitive.material;
      if(!local.has(id)){
        let target=id;
        if(owned.has(id)){
          const source=doc.materials[id];
          const base=source.name+' · '+String(node.extras.arachnePart+1).padStart(3,'0');
          let name=base,i=2;
          while(names.has(name))name=base+' '+i++;
          names.add(name);
          target=doc.materials.push({...source,name})-1;
        }
        owned.add(id);local.set(id,target);
      }
      primitive.material=local.get(id);
    }
  }
  if(doc.materials.length===count&&!sources.size)return blob;
  const json=new TextEncoder().encode(JSON.stringify(doc));
  const padding=new Uint8Array((4-json.length%4)%4).fill(32);
  const length=json.length+padding.length;
  header.setUint32(8,20+length+blob.size-end,true);
  header.setUint32(12,length,true);
  return new Blob([header,json,padding,blob.slice(end)],{type:blob.type});
}

export function objectImport(stage,settings,tr,changed){
  const toggle=document.createElement('button');
  toggle.type='button';toggle.hidden=true;toggle.className='vehicle-object-toggle';
  toggle.setAttribute('aria-pressed','false');
  toggle.textContent=tr('按物体导入','Pick objects');
  toggle.title=tr('在视口中点选要导入的物体','Pick objects to import in the viewport');
  settings.prepend(toggle);
  const panel=document.createElement('div');
  panel.className='vehicle-object-tools';panel.hidden=true;
  panel.innerHTML='<div><strong aria-live="polite"></strong><button type="button"></button><button type="button"></button></div>'+
    '<small></small><label><input type="checkbox" checked></label>';
  const [tools,hint,label]=panel.children,[count,solo,clear]=tools.children;
  const split=label.firstElementChild;
  solo.textContent=tr('独显','Solo');clear.textContent=tr('清空','Clear');
  solo.title=tr('只预览已选物体，不改变导入范围','Preview the selection without changing the import');
  label.append(tr('独立材质','Independent materials'));
  label.title=tr('为共用材质的不同物体建立独立材质槽，保留原始 UV','Split shared slots per object and keep the original UVs');
  stage.append(panel);
  let layout,active=false,isolated=false;
  const picked=new Set();
  function show(value){
    active=value;isolated=false;
    toggle.setAttribute('aria-pressed',String(value));panel.hidden=!value;
  }
  function reset(){
    layout=undefined;toggle.hidden=true;picked.clear();show(false);
  }
  toggle.onclick=()=>{show(!active);changed();};
  clear.onclick=()=>{picked.clear();changed();};
  solo.onclick=()=>{isolated=!isolated;changed();};
  return {
    reset,
    suspend(){toggle.hidden=panel.hidden=true;},
    attach(index){
      if(!index.preset||layout!==index.preset)reset();
      layout=index.preset;toggle.hidden=!layout;panel.hidden=!active;
    },
    lock(value){toggle.inert=panel.inert=value;},
    active:()=>active,
    split:()=>active&&split.checked,
    pick(id){
      if(!active)return false;
      if(Number.isSafeInteger(id)){
        if(picked.has(id))picked.delete(id);else picked.add(id);
        changed();
      }
      return true;
    },
    update(groups,ids,masked,editing){
      toggle.disabled=editing;
      if(!active)return null;
      // Intersect the selection with this LOD, preset and enabled textures.
      // Remember absent picks in case the user switches back to a finer LOD.
      const visible=new Set(),textures=[],meshes=[];
      for(const id of ids){
        const group=groups.get(id);
        let included=false;
        for(const mesh of group.object.children){
          const node=mesh.userData.sourceNode;
          if(picked.has(node)&&!masked.has(node)){
            visible.add(node);meshes.push(mesh);included=true;
          }
        }
        if(included)textures.push(id);
      }
      if(!visible.size)isolated=false;
      count.textContent=tr('已选 '+visible.size+' 个',visible.size+' selected');
      clear.disabled=!picked.size;solo.disabled=!visible.size;
      solo.setAttribute('aria-pressed',String(isolated));
      const absent=picked.size-visible.size;
      hint.textContent=absent?tr(absent+' 个不可见，未计入导入',absent+' unavailable and excluded'):
        isolated?tr('再次点击独显返回全景','Click Solo to show all'):
        tr('点击物体多选，再次点击移除','Click to add or remove objects');
      return {visible,textures,meshes,isolated};
    }
  };
}
