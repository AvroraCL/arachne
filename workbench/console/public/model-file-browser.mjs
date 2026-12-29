import {workspaceIcons} from './workspace-icons.mjs';

const places=[['desktop','桌面'],['documents','文档'],['downloads','下载'],['pictures','图片']];
const collate=new Intl.Collator('zh-CN',{numeric:true,sensitivity:'base'});
const suffix=name=>name.split('.').pop().toLowerCase();

function element(tag,cls,text){
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  if(text)node.textContent=text;
  return node;
}
function button(label,action,icon){
  const node=element('button');node.type='button';node.title=label;node.setAttribute('aria-label',label);
  if(icon)node.innerHTML=workspaceIcons[icon];else node.textContent=label;
  node.onclick=action;return node;
}

// Use directory handles when available. A directory input provides the same tree on other hosts.
function uploadedDirectory(files){
  let root;
  for(const file of files){
    const parts=file.webkitRelativePath.split('/');
    if(parts.length<2)continue;
    root??={name:parts[0],kind:'directory',entries:new Map()};
    let dir=root;
    for(const name of parts.slice(1,-1)){
      if(!dir.entries.has(name))dir.entries.set(name,{name,kind:'directory',entries:new Map()});
      dir=dir.entries.get(name);
    }
    dir.entries.set(file.name,{name:file.name,kind:'file',getFile:()=>file});
  }
  return root;
}

function locationStore(){
  if(!window.indexedDB)return null;
  const request=indexedDB.open('arachne-model-folders',1);
  request.onupgradeneeded=()=>request.result.createObjectStore('locations');
  return new Promise(resolve=>{
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>resolve(null);
  });
}

export function createModelFileBrowser(host,{receive,confirm}){
  const nav=element('nav','model-browser-nav'),side=element('aside','model-browser-side');
  const main=element('div','model-browser-main'),items=element('div','model-browser-entries');
  const note=element('div','model-browser-note');note.setAttribute('role','status');
  const picker=element('input');picker.type='file';picker.webkitdirectory=true;picker.multiple=true;picker.hidden=true;
  const search=element('input');search.type='search';search.placeholder='搜索当前目录';search.setAttribute('aria-label',search.placeholder);
  const path=element('input','model-browser-path');path.type='text';path.spellcheck=false;
  path.setAttribute('aria-label','目录路径');path.placeholder='文件位置';
  path.title='输入已打开目录内的路径（Ctrl+L）';
  const back=button('后退',()=>travel(-1),'chevron'),forward=button('前进',()=>travel(1),'chevron');
  const up=button('上一级',()=>go(trail.slice(0,-1)),'chevron');
  back.className='model-nav-back';up.className='model-nav-up';
  const openFolder=button('打开文件夹',()=>pick(),'folder');
  const refresh=button('刷新目录',()=>{
    // Directory handles are live, but the File and parsed SVG are snapshots.
    // Disable confirmation immediately and validate fresh files as one request.
    if([...selected.values()].some(record=>record.entry.handle))readSelection({refresh:true});
    void load();
  },'refresh');
  const grid=button('网格视图',()=>setList(false),'grid'),list=button('列表视图',()=>setList(true));
  list.innerHTML='<span class="model-list-icon" aria-hidden="true"></span>';
  nav.append(back,forward,up,refresh,openFolder,path,search,grid,list);
  main.append(items,note);host.append(nav,side,main,picker);
  const db=locationStore(),locations=new Map();
  let trail=[],history=[[]],index=0,entries=[],allowed=new Set(),format='',listMode=false,epoch=0;
  let active=false,selected=new Map(),sequence=0,highlight=null,validation=null,pathRequest=0;
  const here=()=>trail.at(-1);
  const available=()=>active&&!host.inert;
  function setList(value){listMode=value;paint();}
  function writeLocation(record){
    if(!record.folder.handle)return;
    db?.then(database=>{if(database){
      const tx=database.transaction('locations','readwrite');
      tx.objectStore('locations').put({name:record.name,handle:record.folder.handle,star:record.star,time:record.time},record.id);
    }}).catch(()=>{});
  }
  function wrap(handle){return {name:handle.name,kind:handle.kind,handle};}
  db?.then(database=>{
    if(!database)return;
    const store=database.transaction('locations').objectStore('locations');
    const cursor=store.openCursor();
    cursor.onsuccess=()=>{
      const row=cursor.result;if(!row)return;
      const v=row.value;
      if(!locations.has(row.key))locations.set(row.key,{...v,id:row.key,folder:wrap(v.handle)});
      row.continue();if(active)paint();
    };
  }).catch(()=>{});
  async function remember(folder,star=false){
    let found=[...locations.values()].find(v=>v.folder===folder);
    if(!found&&folder.handle){
      for(const record of locations.values()){
        if(record.folder.handle&&await folder.handle.isSameEntry(record.folder.handle)){found=record;break;}
      }
    }
    const loc=found??{id:crypto.randomUUID(),folder,name:folder.name,star:false};
    if(star)loc.star=!loc.star;
    loc.time=Date.now();locations.set(loc.id,loc);writeLocation(loc);paint();
  }
  function travel(delta){
    if(!available()||index+delta<0||index+delta>=history.length)return;
    index+=delta;trail=history[index];search.value='';void load();
  }
  function go(next){
    if(!available())return;
    if(next.length===trail.length&&next.every((part,i)=>part===trail[i]))return;
    history=history.slice(0,index+1);history.push(next);index++;trail=next;search.value='';void load();
  }
  async function pick(startIn){
    if(!available())return;
    if(!window.showDirectoryPicker){picker.click();return;}
    const session=sequence;
    try{
      const handle=await window.showDirectoryPicker({id:'arachne-models',mode:'read',...(startIn?{startIn}:{})});
      if(!available()||session!==sequence)return;
      const folder=wrap(handle);go([folder]);await remember(folder);
    }catch(e){
      if(!available()||session!==sequence||e.name==='AbortError')return;
      if(['SecurityError','NotAllowedError','NotSupportedError'].includes(e.name))picker.click();
      else note.textContent=e.message;
    }
  }
  picker.onchange=()=>{
    const root=uploadedDirectory(picker.files);picker.value='';
    if(root&&available()){go([root]);void remember(root);}
  };
  async function visit(record){
    const session=sequence;
    try{
      const handle=record.folder.handle;
      if(handle&&await handle.requestPermission({mode:'read'})!=='granted')return;
      if(!available()||session!==sequence)return;
      go([record.folder]);await remember(record.folder);
    }catch(e){if(available()&&session===sequence)note.textContent=e.message;}
  }
  const folderPath=()=>trail.length?'/'+trail.map(folder=>folder.name).join('/'):'';
  async function navigatePath(){
    const turn=++pathRequest,current=epoch;
    const raw=path.value.trim().replaceAll('\\','/');
    const parts=raw.split('/').filter(Boolean);
    let next=[...trail];
    try{
      if(raw.startsWith('/')||!next.length){
        next=[];
        if(parts.length){
          const rootName=parts.shift();
          const roots=[...locations.values()].filter(loc=>loc.name===rootName);
          const root=trail[0]?.name===rootName?trail[0]:roots.length===1?roots[0].folder:null;
          if(!root)throw Error('请先用「打开文件夹」选择该根目录');
          if(root.handle&&await root.handle.requestPermission({mode:'read'})!=='granted')throw Error('尚未获得该目录的读取权限');
          next.push(root);
        }
      }
      for(const part of parts){
        if(part==='.')continue;
        if(part==='..'){next.pop();continue;}
        const folder=next.at(-1);
        const child=folder?.handle?wrap(await folder.handle.getDirectoryHandle(part)):folder?.entries?.get(part);
        if(child?.kind!=='directory')throw Error('找不到目录');
        next.push(child);
      }
      if(!available()||turn!==pathRequest||epoch!==current)return;
      go(next);path.value=folderPath();path.blur();items.focus();
    }catch(error){
      if(available()&&epoch===current&&turn===pathRequest){
        note.textContent=error instanceof DOMException?'无法打开此路径，请检查目录名称和读取权限。':error.message;
        path.setAttribute('aria-invalid','true');
      }
    }
  }
  path.oninput=()=>{++pathRequest;path.removeAttribute('aria-invalid');};
  path.onkeydown=event=>{
    if(event.key==='Enter'){event.preventDefault();void navigatePath();}
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation();++pathRequest;path.value=folderPath();
      path.removeAttribute('aria-invalid');items.focus();paint();
    }
  };
  async function load(){
    const turn=++epoch,folder=here();entries=[];highlight=null;note.textContent='';
    path.value=folderPath();path.removeAttribute('aria-invalid');
    if(items.contains(document.activeElement))items.focus();
    paint();
    if(!folder)return;
    try{
      const result=[];
      if(folder.handle){for await(const handle of folder.handle.values()){
        if(turn!==epoch)return;
        if(handle.kind==='directory'||allowed.has(suffix(handle.name)))result.push(wrap(handle));
      }}else result.push(...folder.entries.values());
      if(turn!==epoch)return;
      entries=result.filter(v=>v.kind==='directory'||allowed.has(suffix(v.name)))
        .sort((a,b)=>Number(b.kind==='directory')-Number(a.kind==='directory')||collate.compare(a.name,b.name));
      paint();
    }catch(e){if(turn===epoch){paint();note.textContent='无法读取此目录 · '+e.message;}}
  }
  function locationButton(name,action,icon='folder'){
    const node=button(name,action,icon);node.append(element('span','',name));return node;
  }
  function section(title,content,action){
    const part=element('section'),heading=element('div','model-side-heading',title);
    if(action)heading.append(action);
    part.append(heading,...content);side.append(part);
  }
  function drawSide(){
    side.replaceChildren();
    const sorted=[...locations.values()].sort((a,b)=>b.time-a.time);
    const star=button('切换当前目录书签',()=>{if(here())void remember(here(),true);},'star');
    star.disabled=!here();
    const link=v=>locationButton(v.name,()=>visit(v));
    section('书签',sorted.filter(v=>v.star).map(link),star);
    section('位置',[locationButton('文件位置',()=>go([]),'grid'),...(window.showDirectoryPicker?places.map(([id,name])=>locationButton(name,()=>pick(id))):[]),locationButton('打开文件夹',()=>pick())]);
    section('最近目录',sorted.slice(0,8).map(link));
  }
  function uploadName(entry){
    const first=selected.values().next().value;
    if(first?.kind!=='model'||suffix(entry.name)===format||trail[0]!==first.directory[0])return entry.name;
    const root=first.directory;
    if(!root.every((dir,i)=>dir.name===trail[i]?.name))return entry.name;
    return [...trail.slice(root.length).map(dir=>dir.name),entry.name].join('/');
  }
  function isSelectedFile(entry){
    if(entry.kind!=='file')return false;
    const saved=selected.get(uploadName(entry));
    return !!saved&&saved.directory[0]===trail[0]&&saved.directory.length===trail.length&&
      saved.directory.every((dir,i)=>dir.name===trail[i].name);
  }
  function isSelected(entry){
    return entry===highlight||isSelectedFile(entry);
  }
  function showSelection(){
    for(const node of items.children)node.setAttribute('aria-pressed',String(isSelected(node.entry)));
  }
  function readSelection(options){
    const files=[...selected];
    validation=receive(()=>Promise.all(files.map(async ([name,{entry:file}])=>{
      try{
        const source=await (file.handle??file).getFile();
        // Keep only the model-relative name for validation and multipart upload.
        // Wrapping the Blob avoids reading large BINs into JS memory.
        return name===source.name?source:new File([source],name,{type:source.type,lastModified:source.lastModified});
      }
      catch(error){
        if(error.name==='NotFoundError')throw Error('文件已移除，请重新选择：'+file.name);
        throw error;
      }
    })),options);
  }
  function selectEntry(entry,kind){
    highlight=entry;
    if(kind!=='directory'&&!isSelectedFile(entry)){
      if(kind==='model')selected.clear();
      selected.set(uploadName(entry),{entry,directory:trail,kind});
      readSelection();
    }
    showSelection();
  }
  function card(entry,kind,openDirectory){
    const name=entry.name;
    const node=button(name,()=>selectEntry(entry,kind));node.className='model-browser-entry';node.dataset.kind=kind;
    node.entry=entry;
    node.setAttribute('aria-pressed',String(isSelected(entry)));
    async function activate(){
      if(!available())return;
      if(kind==='directory'){openDirectory();return;}
      selectEntry(entry,kind);
      if(kind!=='model')return;
      const pending=validation,turn=epoch;
      if(await pending&&pending===validation&&turn===epoch&&available()&&highlight===entry)confirm();
    }
    node.ondblclick=activate;
    node.onkeydown=event=>{
      if(event.key==='Enter'){
        event.preventDefault();
        if(!event.repeat)void activate();
      }
    };
    const icon=element('span','model-entry-icon');icon.setAttribute('aria-hidden','true');
    if(kind!=='directory')icon.innerHTML=workspaceIcons[kind==='model'?'meshObject':'fileNew'];
    node.replaceChildren(icon,element('span','model-entry-name',name));return node;
  }
  function paint(){
    if(!active)return;
    back.disabled=index===0;forward.disabled=index===history.length-1;up.disabled=refresh.disabled=!here();
    grid.setAttribute('aria-pressed',String(!listMode));list.setAttribute('aria-pressed',String(listMode));
    drawSide();items.replaceChildren();items.classList.toggle('list',listMode);
    const q=search.value.trim().toLocaleLowerCase(),parts=q.split('*').filter(Boolean);
    function matches(name){
      const lower=name.toLocaleLowerCase();
      let start=0;
      for(const part of parts){
        const index=lower.indexOf(part,start);
        if(index<0)return false;
        start=index+part.length;
      }
      return true;
    }
    if(!here()){
      for(const loc of [...locations.values()].sort((a,b)=>b.time-a.time).slice(0,8)){
        if(matches(loc.name))items.append(card(loc.folder,'directory',()=>visit(loc)));
      }
      if(window.showDirectoryPicker)for(const [id,name] of places){
        if(matches(name))items.append(card({name},'directory',()=>pick(id)));
      }
      if(!q&&!window.showDirectoryPicker)items.append(card({name:'打开文件夹'},'directory',()=>pick()));
    }else for(const entry of entries.filter(v=>matches(v.name))){
      const folder=entry.kind==='directory',isModel=suffix(entry.name)===format;
      items.append(card(entry,folder?'directory':isModel?'model':'sidecar',()=>go([...trail,entry])));
    }
    note.textContent=items.childElementCount?'':q?'没有匹配的文件或文件夹':'此目录没有可导入的文件';
  }
  items.tabIndex=-1;
  search.oninput=paint;search.onkeydown=e=>{if(e.key==='Enter')e.preventDefault();};
  host.closest('dialog').addEventListener('keydown',event=>{
    if(!available()||event.defaultPrevented||event.isComposing)return;
    const key=event.key.toLowerCase();
    if(event.ctrlKey&&!event.altKey&&!event.shiftKey&&(key==='f'||key==='l')){
      const field=key==='l'?path:search;
      event.preventDefault();field.focus();field.select();return;
    }
    if(!host.contains(event.target)||event.ctrlKey||event.metaKey)return;
    const editing=event.target.matches('input,textarea,select');
    if(event.altKey&&!event.shiftKey&&key==='arrowleft')back.click();
    else if(event.altKey&&!event.shiftKey&&key==='arrowright')forward.click();
    else if(event.altKey&&!event.shiftKey&&key==='arrowup')up.click();
    else if(!editing&&!event.altKey&&key==='backspace')travel(event.shiftKey?1:-1);
    else if(!editing&&!event.altKey&&!event.shiftKey&&key==='p')up.click();
    else if(!editing&&!event.altKey&&!event.shiftKey&&key==='r')refresh.click();
    else return;
    event.preventDefault();
    if(!host.contains(document.activeElement))search.focus();
  });
  return {
    open(type,accept){
      ++sequence;active=true;format=type;allowed=new Set(accept.split(',').map(s=>s.slice(1)));
      host.hidden=false;selected.clear();search.value='';void load();
    },
    clear(){selected.clear();highlight=null;validation=null;if(active)showSelection();},
    close(){active=false;++sequence;++epoch;host.hidden=true;host.inert=false;}
  };
}
