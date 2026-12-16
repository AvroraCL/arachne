import {Group} from 'three';
import {artworkCatalog,suggestArtwork} from './vehicle-artwork.mjs';
import {vehiclePresets} from './vehicle-presets.mjs';
import {objectImport} from './vehicle-object-import.mjs';
const sourceLabel=id=>'source-node-'+id;
const finishes={Decal:'贴花',Glass:'玻璃',Chrome:'镀铬',Rubber:'橡胶',Metal:'金属',Fabric:'织物',
  Wood:'木纹',Emblem:'徽标',Lettering:'文字',Paint:'涂装',Camo:'迷彩',Stripe:'条纹',Marking:'标记',
  Plastic:'塑料',Leather:'皮革',Texture:'贴图',Material:'材质'};
const validAlias=s=>typeof s==='string'&&/^[\p{L}\p{N} _()（）·-]{1,40}$/u.test(s);
const aliasKey=layout=>'arachne.wt-assets.labels.'+layout;
function readAliases(layout){
  try{
    const stored=JSON.parse(localStorage.getItem(aliasKey(layout))||'[]');
    return new Map(stored.filter(([id,name])=>Number.isSafeInteger(id)&&(validAlias(name)||typeof name?.artwork==='string')));
  }catch{return new Map();}
}
const normalize=s=>s.toLowerCase().replace(/[\s_.#-]+/g,'');
// Name the sample, never infer the object's purpose from a color.
function tint(hex,tr){
  const [r,g,b]=hex.slice(1).match(/../g).map(v=>parseInt(v,16));
  const hi=Math.max(r,g,b),lo=Math.min(r,g,b),range=hi-lo,light=(hi+lo)/2;
  if(range<12){
    const index=[25,60,100,155,195,232,256].findIndex(edge=>light<edge);
    return tr(['黑色','炭灰','深灰','中灰','浅灰','银灰','白色'][index],
      ['Black','Charcoal','Dark gray','Gray','Light gray','Silver','White'][index]);
  }
  const hue=(360+60*(hi===r?(g-b)/range:hi===g?2+(b-r)/range:4+(r-g)/range))%360;
  const i=[15,45,75,150,195,255,290,345,360].findIndex(edge=>hue<edge);
  const color=tr(['红','橙','黄','绿','青','蓝','紫','粉','红'][i],
    ['Red','Orange','Yellow','Green','Cyan','Blue','Purple','Pink','Red'][i]);
  if(range<48)return tr(color+'灰',color+' gray');
  if(i===1&&light<115)return tr('棕色','Brown');
  return tr(color+'色',color);
}

// The plugin emits static primitives in model space. Regroup only the
// disposable preview; an imported GLB retains the original object hierarchy.
function groupTextures(scene){
  const buckets=new Map(),originals=[...scene.children];
  for(const node of originals)node.traverse(mesh=>{
    if(!mesh.isMesh)return;
    mesh.userData.sourceNode=node.userData.arachnePart;
    const ref=mesh.material?.userData.arachneTexture;
    if(!Number.isSafeInteger(ref?.id)||ref.id<0||!Number.isSafeInteger(ref.slot)||
        ref.slot<1||!(ref.key===null||typeof ref.key==='string'))throw Error('Invalid texture group');
    const {id,slot,key}=ref;
    if(!buckets.has(id))buckets.set(id,{key,slots:new Set(),meshes:[]});
    const group=buckets.get(id);
    if(group.key!==key)throw Error('Inconsistent texture group');
    group.slots.add(slot);group.meshes.push(mesh);
  });
  // A single GLTF node can have several primitives with different images.
  // Keep the original geometry, materials and decoded images shared.
  for(const [id,{key,slots,meshes}] of buckets){
    const group=new Group();
    group.name='texture-group-'+id;
    group.userData.arachnePart=id;
    group.userData.arachneAppearance={surface:key?'Texture':'Material',texture:true,
      original:key,slot:id+1,slots:[...slots].sort((a,b)=>a-b)};
    scene.add(group);
    for(const mesh of meshes){
      delete mesh.userData.arachnePart;
      group.attach(mesh);
    }
  }
  for(const node of originals)if(node.parent===scene)scene.remove(node);
}

// Only the current model's drawable groups are indexed. No geometry or
// texture references survive replacement of the preview scene.
export function appearanceGroups(scene){
  const textureLayout=scene.userData.arachneTextureLayout;
  const layout=textureLayout||scene.userData.arachnePartLayout;
  if(!layout)return null; // Older plugin, whole-model import.
  if(textureLayout)groupTextures(scene);
  const preset=textureLayout&&scene.userData.arachnePresetLayout,nodes=new Set();
  const groups=new Map();
  for(const node of scene.children){
    const id=node.userData.arachnePart;
    if(!Number.isSafeInteger(id)||id<0||groups.has(id))return null;
    // Wireframe selection resolves a mesh to its group, including multi-material nodes.
    node.userData.modelingId=id;
    let faces=0,image;
    const byNode=new Map();
    node.traverse(o=>{
      if(!o.isMesh)return;
      o.userData.modelingLabel=node.name;
      if(textureLayout)image??=o.material.map?.image;
      const triangles=(o.geometry.index?.count??o.geometry.attributes.position.count)/3;
      if(preset){
        const source=o.userData.sourceNode;
        if(!Number.isSafeInteger(source)||source<0)throw Error('Invalid source node');
        nodes.add(source);
        o.userData.modelingLabel=sourceLabel(source);
        byNode.set(source,(byNode.get(source)??0)+triangles);
      }
      faces+=triangles;
    });
    if(faces)groups.set(id,{object:node,name:node.name,faces,total:faces,byNode,image,art:node.userData.arachneAppearance});
  }
  return groups.size?{layout,groups,textures:!!textureLayout,preset,nodes}:null;
}

export function vehicleParts(library,tr,onChange,onFocus,stage,settings){
  const root=document.createElement('section');
  root.className='vehicle-parts';root.hidden=true;
  root.innerHTML='<button type="button" aria-expanded="false" class="vehicle-part-toggle"><span></span><small></small></button>'+
    '<div class="vehicle-part-tools"><input type="search"><button type="button"></button><button type="button"></button></div>'+
    '<div class="vehicle-part-list"></div><small class="vehicle-part-note"></small>';
  library.append(root);
  const [toggle,tools,list,note]=root.children,[search,all,none]=tools.children;
  const count=toggle.lastElementChild;
  all.textContent=tr('全选','All');none.textContent=tr('全不选','None');
  const expand=open=>{
    toggle.setAttribute('aria-expanded',String(open));
    root.classList.toggle('expanded',open);
  };
  toggle.onclick=()=>expand(!root.classList.contains('expanded'));
  // null follows all groups at any LOD. An explicit set remembers unavailable
  // IDs, so returning to a more detailed mesh restores the user's selection.
  let item,layout,groups,chosen=null,previous,focus,aliases;
  const rows=new Map();
  let presets,selection;
  const objects=objectImport(stage,settings,tr,()=>sync());
  function applyPreset(rebuild=false){
    const mask=presets?.mask()??[];
    for(const [id,group] of groups){
      const before=group.faces;
      group.faces=group.total;
      for(const source of mask)group.faces-=group.byNode.get(source)??0;
      if(!rebuild&&before===group.faces)continue;
      const row=rows.get(id);
      row.toggleAttribute('data-unavailable',!group.faces);
      describe(id,row);
    }
    filter();sync();
  }
  let catalog=artworkCatalog(null,tr),artwork=new Map();
  function official(id){
    const alias=aliases.get(id);
    return typeof alias==='string'?null:artwork.get(alias?.artwork??groups.get(id).art?.artwork);
  }
  function begin(next){
    selection=null;objects.suspend();
    if(item!==next){
      objects.reset();
      presets?.reset();
      artwork=next?catalog(next.unit):new Map();
      item=next;layout=previous=focus=undefined;chosen=null;search.value='';
    }
    list.querySelector('.vehicle-alias')?.blur();
    groups=null;rows.clear();list.replaceChildren();root.hidden=true;
  }
  function filter(){
    const query=normalize(search.value);
    let matches=0;
    for(const row of rows.values()){
      row.hidden=row.hasAttribute('data-unavailable')||!row.dataset.search.includes(query);
      if(!row.hidden)matches++;
    }
    list.dataset.empty=matches?'':tr('没有匹配项','No matching results');
  }
  search.oninput=filter;
  function describe(id,row){
    const {art,faces,image}=groups.get(id),num=String(id+1).padStart(3,'0');
    const legacy=tr('部件 ','Part ')+num;
    const meta=art&&Object.hasOwn(finishes,art.surface)?art:null;
    const surface=meta?tr(finishes[meta.surface],meta.surface):'';
    const slot=meta?(meta.slots??[meta.slot]).map(n=>'M'+String(n).padStart(2,'0')).join(' · '):'';
    const cell=meta?.cell?'UV '+meta.cell:'';
    const color=/^#[a-f0-9]{6}$/i.test(meta?.swatch)?meta.swatch:'';
    const sample=color?tint(color,tr):'';
    const kind=sample&&meta.surface==='Texture'?sample:surface;
    const fallback=meta?.texture?tr('无底色贴图','No base color')+' · '+slot:[kind,cell||slot].filter(Boolean).join(' · ');
    const entry=official(id),alias=aliases.get(id);
    const name=meta?((typeof alias==='string'&&alias)||entry?.title||meta.original||fallback):legacy;
    const numbered=meta&&!meta.texture;
    const label=numbered?name+' #'+num:name;
    row.querySelector('span').textContent=name;
    row.querySelector('b').textContent=numbered?'#'+num:'';
    const detail=row.querySelector('small');
    detail.textContent=faces.toLocaleString()+tr(' 面',' tris');
    if(meta?.texture&&meta.original)detail.textContent+=' · '+slot;
    const swatch=row.querySelector('i');
    swatch.hidden=!color&&!meta?.texture;swatch.style.backgroundColor=color;
    if(meta?.texture){
      swatch.className='vehicle-texture-thumb';
      swatch.replaceChildren();
      if(image){
        const canvas=document.createElement('canvas');
        canvas.width=canvas.height=48;
        const context=canvas.getContext('2d');
        if(context){
          context.drawImage(image,0,0,48,48);
          swatch.append(canvas);
        }
      }
    }
    row.title=[label,entry&&[entry.kind,entry.zh,entry.en].filter(Boolean).join(' · '),meta?.original&&name!==meta.original?meta.original:'',
      [surface,slot,cell].filter(Boolean).join(' · '),color&&tr('贴图采样 ','Sample ')+sample+' '+color,
      faces.toLocaleString()+tr(' 面',' tris')].filter(Boolean).join('\n');
    row.dataset.search=[label,numbered&&legacy,entry?.zh,entry?.en,meta?.original,meta?.surface,meta?.title,surface,slot,cell,color,sample].filter(Boolean).map(normalize).join('|');
    row.querySelector('input[type=checkbox]').setAttribute('aria-label',tr('导入 ','Include ')+label);
    row.querySelector('.vehicle-part-select').setAttribute('aria-label',label);
    row.querySelector('.vehicle-only').setAttribute('aria-label',tr('仅选','Select only ')+label);
    const edit=row.querySelector('.vehicle-rename');
    edit.hidden=!meta;edit.title=tr('重命名','Rename')+' · F2';
    edit.setAttribute('aria-label',tr('重命名 ','Rename ')+label);
  }
  function rename(id,row){
    if(!groups.get(id)?.art||row.querySelector('.vehicle-alias'))return;
    const input=document.createElement('input');
    input.className='vehicle-alias';input.type='text';input.maxLength=40;
    input.setAttribute('aria-label',tr('外观名称','Appearance name'));
    input.placeholder=tr('留空恢复默认名称','Clear to reset');
    const saved=aliases.get(id);
    input.value=typeof saved==='string'?saved:artwork.get(saved?.artwork)?.title??'';
    const initial=input.value;
    row.prepend(input);input.focus();input.select();
    let cancelled=false,confirmed=false,chosenKey;
    suggestArtwork(input,artwork,tr,key=>{chosenKey=key;input.blur();});
    const validate=()=>{
      const s=input.value.trim();
      input.setCustomValidity(!s||validAlias(s)?'':tr('请使用文字、数字、空格、括号、短横线或下划线','Use letters, numbers, spaces, parentheses, hyphens or underscores'));
    };
    input.oninput=validate;
    input.onkeydown=e=>{
      e.stopPropagation();
      if(e.isComposing||e.defaultPrevented)return;
      if(e.key==='Escape'){e.preventDefault();cancelled=true;input.blur();}
      if(e.key==='Enter'){e.preventDefault();if(input.reportValidity()){confirmed=true;input.blur();}}
    };
    input.onblur=()=>{
      const name=input.value.trim();
      input.remove();
      if(cancelled||rows.get(id)!==row)return;
      // A search fragment is not a rename when the user clicks away.
      if(artwork.size&&!chosenKey&&!confirmed)return;
      if(chosenKey)aliases.set(id,{artwork:chosenKey});
      else if(name===initial||name&&!validAlias(name))return;
      else if(name)aliases.set(id,name);
      else aliases.delete(id);
      try{
        if(aliases.size)localStorage.setItem(aliasKey(layout),JSON.stringify([...aliases]));
        else localStorage.removeItem(aliasKey(layout));
      }catch{note.textContent=tr('名称仅本次有效','Names saved for this session only');}
      describe(id,row);filter();
    };
  }
  function selected(){
    return groups?[...groups.keys()].filter(id=>groups.get(id).faces&&(!chosen||chosen.has(id))):[];
  }
  // Focus is independent of the import set. Only visible groups get an outline.
  function mark(id,current){
    const row=rows.get(id);
    if(!row)return;
    row.classList.toggle('current',current);
    row.querySelector('.vehicle-part-select').setAttribute('aria-pressed',String(current));
  }
  function focusPart(id){
    if(focus!==id)mark(focus,false);
    focus=id;
    mark(id,true);
    onFocus(selection?.meshes??(groups.get(id)?.faces&&(!chosen||chosen.has(id))?groups.get(id).object:undefined));
  }
  function sync(nextFocus=focus){
    const masked=new Set(presets?.mask()),hidden=[...masked].map(sourceLabel),ids=selected();
    selection=objects.update(groups,ids,masked,presets?.editing()??false);
    presets?.lockEditing(objects.active());
    if(selection?.isolated){
      const excluded=new Set();
      for(const id of ids)for(const node of groups.get(id).byNode.keys()){
        if(!selection.visible.has(node))excluded.add(sourceLabel(node));
      }
      hidden.push(...excluded);
    }
    for(const [id,row] of rows){
      const checked=!chosen||chosen.has(id);
      row.querySelector('input[type=checkbox]').checked=checked;
      if(!checked)hidden.push(groups.get(id).name);
    }
    count.textContent=ids.length+' / '+[...groups.values()].filter(g=>g.faces).length;
    const absent=previous?[...previous].filter(id=>!groups.has(id)).length:0;
    note.textContent=selection?tr('只导入已选物体中勾选的贴图表面','Checked surfaces of selected objects only'):
      presets?.editing()?tr('点击模型隐藏物体 · 撤销逐个恢复','Click to hide an object · Undo to restore'):
      absent?tr('当前精度缺少 '+absent+' 个'+(list.classList.contains('by-texture')?'贴图组':'部件'),absent+' groups unavailable at this LOD'):
      artwork.size?tr('点击模型定位 · F2 搜索游戏名称或重命名','Click to locate · F2 search artwork or rename'):
      tr('点击模型定位 · F2 重命名 · 只导入勾选项','Click to locate · F2 rename · Import checked only');
    toggle.title=note.textContent;
    onChange(hidden,selection?.visible.size);
    focusPart(nextFocus);
  }
  all.onclick=()=>{chosen=null;sync();};
  none.onclick=()=>{chosen=new Set();sync();};
  function attach(index){
    if(!index)return;
    if(index.preset)presets??=vehiclePresets(root,tr,applyPreset);
    presets?.attach(index);
    objects.attach(index);
    list.classList.toggle('by-texture',index.textures);
    toggle.firstElementChild.textContent=index.textures?tr('按贴图分组','Texture groups'):tr('外观部件','Appearance parts');
    search.placeholder=index.textures?tr('搜索贴图或材质槽','Search textures or slots'):tr('搜索名称、编号或 UV','Name, number or UV');
    search.setAttribute('aria-label',search.placeholder);
    if(layout===index.layout&&groups&&groups.size===index.groups.size&&
        [...groups.keys()].every(id=>index.groups.has(id))){
      // The textured replacement must not steal focus or scroll the list.
      groups=index.groups;
      applyPreset(true);return;
    }
    if(layout!==index.layout){
      if(chosen)chosen=new Set();
      previous=focus=undefined;
      aliases=readAliases(index.layout);
    }
    list.querySelector('.vehicle-alias')?.blur();
    layout=index.layout;groups=index.groups;
    previous??=new Set();
    rows.clear();
    const fragment=document.createDocumentFragment();
    const sorted=[...groups].sort(([a,x],[b,y])=>index.textures?
      Number(!x.art.original)-Number(!y.art.original)||y.faces-x.faces||a-b:a-b);
    for(const [id] of sorted){
      previous.add(id);
      const row=document.createElement('div');
      row.innerHTML='<input type="checkbox"><button type="button" class="vehicle-part-select" aria-pressed="false"><i></i><span></span><b></b></button>'+
        '<button class="vehicle-rename" type="button"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 14l1-4 8-8 3 3-8 8-4 1zM9 4l3 3"/></svg></button>'+
        '<small></small><button class="vehicle-only" type="button"></button>';
      const box=row.querySelector('input'),only=row.lastElementChild;
      const select=row.querySelector('.vehicle-part-select');
      if(index.textures){
        select.classList.add('vehicle-texture-select');
        select.append(row.querySelector('small'));
      }
      row.onclick=event=>{
        if(event.target.closest('input,.vehicle-rename,.vehicle-only'))return;
        select.focus({preventScroll:true});
        focusPart(id);
      };
      row.querySelector('.vehicle-rename').onclick=()=>rename(id,row);
      row.onkeydown=e=>{if(e.key==='F2'){e.preventDefault();rename(id,row);}};
      only.textContent=tr('仅选','Only');
      only.onclick=()=>{chosen=new Set([id]);sync(id);};
      box.onchange=()=>{
        chosen??=new Set(previous);
        if(box.checked)chosen.add(id);else chosen.delete(id);
        sync();
      };
      rows.set(id,row);fragment.append(row);
    }
    list.replaceChildren(fragment);root.hidden=false;applyPreset(true);
  }
  function locate(object){
    if(root.inert||root.hidden)return;
    if(objects.pick(object?.userData.sourceNode))return;
    if(presets?.pick(object?.userData.sourceNode))return;
    while(object&&object.userData.arachnePart===undefined)object=object.parent;
    const id=object?.userData.arachnePart,row=rows.get(id);
    if(!row){
      if(focus!==undefined)focusPart(undefined);
      return;
    }
    if(search.value){search.value='';filter();}
    expand(true);focusPart(id);
    row.scrollIntoView({block:'nearest'});
    row.querySelector('.vehicle-part-select').focus({preventScroll:true});
  }
  return {root,begin,attach,locate,objects,
    setArtwork:entries=>{catalog=artworkCatalog(entries,tr);},
    canImport:()=>objects.active()?!!selection?.visible.size:groups?selected().length>0:chosen===null&&!presets?.mask().length,
    selection(){
      if(!groups)return null;
      const ids=(selection?.textures??selected()).map(id=>{
        if(!groups.get(id).art)return id;
        const alias=aliases.get(id),entry=official(id);
        if(entry)return {id,artwork:entry.key,language:tr('zh','en')};
        return typeof alias==='string'?{id,alias}:id;
      });
      const preset=presets?.selection(ids,selection?.visible);
      if(preset)return preset;
      if(chosen===null&&ids.every(Number.isInteger))return null;
      return {layout,groups:ids};
    }};
}
