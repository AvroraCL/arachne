// Only the current model's drawable groups are indexed. No geometry or
// texture references survive replacement of the preview scene.
export function appearanceGroups(scene){
  const layout=scene.userData.arachnePartLayout;
  if(!layout)return null; // Older plugin, whole-model import.
  const groups=new Map();
  for(const node of scene.children){
    const id=node.userData.arachnePart;
    if(!Number.isSafeInteger(id)||id<0||groups.has(id))return null;
    let faces=0;
    node.traverse(o=>{
      if(!o.isMesh)return;
      o.userData.modelingLabel=node.name;
      faces+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3;
    });
    if(faces)groups.set(id,{name:node.name,faces});
  }
  return groups.size?{layout,groups}:null;
}

export function vehicleParts(library,tr,onChange){
  const root=document.createElement('section');
  root.className='vehicle-parts';root.hidden=true;
  root.innerHTML='<button type="button" aria-expanded="false" class="vehicle-part-toggle"><span></span><small></small></button>'+
    '<div class="vehicle-part-tools"><input type="search"><button type="button"></button><button type="button"></button></div>'+
    '<div class="vehicle-part-list"></div><small class="vehicle-part-note"></small>';
  library.append(root);
  const [toggle,tools,list,note]=root.children,[search,all,none]=tools.children;
  const count=toggle.lastElementChild;
  toggle.firstElementChild.textContent=tr('外观部件','Appearance parts');
  search.placeholder=tr('搜索部件编号','Find part number');
  search.setAttribute('aria-label',search.placeholder);
  all.textContent=tr('全选','All');none.textContent=tr('全不选','None');
  const expand=open=>{
    toggle.setAttribute('aria-expanded',String(open));
    root.classList.toggle('expanded',open);
  };
  toggle.onclick=()=>expand(!root.classList.contains('expanded'));
  // null follows all groups at any LOD. An explicit set remembers unavailable
  // IDs, so returning to a more detailed mesh restores the user's selection.
  let item,layout,groups,chosen=null,previous,focus;
  const rows=new Map();
  function begin(next){
    if(item!==next){
      item=next;layout=previous=focus=undefined;chosen=null;search.value='';
    }
    groups=null;rows.clear();list.replaceChildren();root.hidden=true;
  }
  function filter(){
    const query=search.value.trim().toLowerCase();
    let matches=0;
    for(const row of rows.values()){
      row.hidden=!row.querySelector('span').textContent.toLowerCase().includes(query);
      if(!row.hidden)matches++;
    }
    list.dataset.empty=matches?'':tr('没有匹配的部件','No matching parts');
  }
  search.oninput=filter;
  function selected(){
    return groups?[...groups.keys()].filter(id=>!chosen||chosen.has(id)):[];
  }
  function sync(){
    const hidden=[],ids=selected();
    for(const [id,row] of rows){
      const checked=!chosen||chosen.has(id);
      row.querySelector('input').checked=checked;
      row.classList.toggle('current',focus===id);
      if(!checked)hidden.push(groups.get(id).name);
    }
    count.textContent=ids.length+' / '+groups.size;
    const absent=previous?[...previous].filter(id=>!groups.has(id)).length:0;
    note.textContent=absent?tr('当前精度缺少 '+absent+' 个部件',absent+' parts unavailable at this LOD'):
      tr('点击模型定位部件 · 只导入勾选项','Click model to locate · Import checked only');
    toggle.title=note.textContent;
    onChange(hidden);
  }
  all.onclick=()=>{chosen=null;sync();};
  none.onclick=()=>{chosen=new Set();sync();};
  function attach(index){
    if(!index)return;
    if(layout===index.layout&&groups&&groups.size===index.groups.size&&
        [...groups.keys()].every(id=>index.groups.has(id))){
      // The textured replacement must not steal focus or scroll the list.
      sync();return;
    }
    if(layout!==index.layout){
      if(chosen)chosen=new Set();
      previous=focus=undefined;
    }
    layout=index.layout;groups=index.groups;
    previous??=new Set();
    rows.clear();
    const fragment=document.createDocumentFragment();
    for(const [id,group] of [...groups].sort(([a],[b])=>a-b)){
      previous.add(id);
      const row=document.createElement('div');
      row.innerHTML='<label><input type="checkbox"><span></span></label><small></small><button type="button"></button>';
      const box=row.querySelector('input'),only=row.lastElementChild;
      const label=tr('部件 ','Part ')+String(id+1).padStart(3,'0');
      row.querySelector('span').textContent=label;
      row.querySelector('small').textContent=group.faces.toLocaleString()+tr(' 面',' tris');
      only.textContent=tr('仅选','Only');
      only.setAttribute('aria-label',tr('仅选','Select only ')+label);
      only.onclick=()=>{focus=id;chosen=new Set([id]);sync();};
      box.onchange=()=>{
        focus=id;chosen??=new Set(previous);
        if(box.checked)chosen.add(id);else chosen.delete(id);
        sync();
      };
      rows.set(id,row);fragment.append(row);
    }
    list.replaceChildren(fragment);root.hidden=false;filter();sync();
  }
  function locate(object){
    if(root.inert||root.hidden)return;
    while(object&&object.userData.arachnePart===undefined)object=object.parent;
    const id=object?.userData.arachnePart,row=rows.get(id);
    if(!row)return;
    focus=id;search.value='';expand(true);filter();sync();
    row.scrollIntoView({block:'nearest'});
  }
  return {root,begin,attach,locate,
    canImport:()=>chosen===null||selected().length>0,
    selection:()=>chosen===null?null:{layout,groups:selected()}};
}
