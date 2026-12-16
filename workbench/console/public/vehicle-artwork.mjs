// The language table describes artwork, not geometry. Only a full key can
// bind automatically. F2 lets the artist explicitly assign any listed title.
const normalize=s=>s.toLowerCase().replace(/[\s_.#-]+/g,'');
export function artworkCatalog(entries,tr){
  const byScope=new Map();
  for(const [key,pair] of Object.entries(entries??{})){
    if(!Array.isArray(pair)||pair.length!==2||!pair.every(s=>typeof s==='string'))continue;
    const [scope,name,extra]=key.split('/');
    if(!scope||!name||extra!==undefined)continue;
    const [en,zh]=pair,title=tr(zh,en)||en||zh;
    if(!title)continue;
    if(!byScope.has(scope))byScope.set(scope,[]);
    byScope.get(scope).push({key,title,en,zh,query:normalize(zh)+'|'+normalize(en),
      kind:scope==='decals'?tr('贴花','Decal'):scope==='skin'?tr('涂装','Skin'):tr('专属涂装','Model skin')});
  }
  return unit=>new Map([...(byScope.get(unit)??[]),...(byScope.get('skin')??[]),
    ...(byScope.get('decals')??[])].map(row=>[row.key,row]));
}

export function suggestArtwork(input,artwork,tr,choose){
  if(!artwork.size)return;
  const menu=document.createElement('div');
  menu.className='vehicle-artwork';menu.id='vehicle-artwork';
  menu.setAttribute('role','listbox');
  menu.setAttribute('aria-label',tr('游戏外观名称','Game artwork names'));
  input.setAttribute('role','combobox');
  input.setAttribute('aria-autocomplete','list');
  input.setAttribute('aria-controls',menu.id);
  input.placeholder=tr('手动命名或搜索贴花、涂装','Name or search decals and skins');
  const dialog=input.closest('dialog');
  dialog.append(menu);
  let matches=[],active=-1;
  function position(){
    const rect=input.getBoundingClientRect(),area=dialog.getBoundingClientRect();
    const above=rect.top-area.top>area.bottom-rect.bottom;
    menu.style.left=(rect.left-area.left-1)+'px';
    menu.style.width=Math.max(285,rect.width)+'px';
    menu.style.top=above?'auto':(rect.bottom-area.top+2)+'px';
    menu.style.bottom=above?(area.bottom-rect.top+2)+'px':'auto';
    menu.style.maxHeight=Math.min(224,Math.max(rect.top-area.top,area.bottom-rect.bottom)-10)+'px';
  }
  function append(){
    const start=menu.childElementCount;
    for(const row of matches.slice(start,start+32)){
      const option=document.createElement('div');
      option.id=menu.id+'-'+menu.childElementCount;
      option.setAttribute('role','option');option.setAttribute('aria-selected','false');
      const label=document.createElement('span'),kind=document.createElement('small');
      label.textContent=row.title;kind.textContent=row.kind;
      option.title=[...new Set([row.zh,row.en].filter(Boolean))].join('\n');
      option.append(label,kind);
      option.onmousedown=e=>e.preventDefault();
      option.onclick=()=>choose(row.key);
      menu.append(option);
    }
  }
  function show(){
    active=-1;input.removeAttribute('aria-activedescendant');
    const query=normalize(input.value),seen=new Set();
    matches=[];
    for(const row of artwork.values()){
      if(query&&!row.query.includes(query)||seen.has(row.kind+'|'+row.title))continue;
      seen.add(row.kind+'|'+row.title);matches.push(row);
    }
    menu.replaceChildren();menu.scrollTop=0;menu.hidden=!matches.length;
    input.setAttribute('aria-expanded',String(!menu.hidden));
    if(matches.length){append();position();}
  }
  menu.onscroll=()=>{if(menu.scrollTop+menu.clientHeight>=menu.scrollHeight-50)append();};
  input.addEventListener('input',show);
  input.addEventListener('keydown',e=>{
    if(e.isComposing||menu.hidden)return;
    if(e.key==='Enter'&&active>=0){e.preventDefault();choose(matches[active].key);return;}
    if(!['ArrowDown','ArrowUp'].includes(e.key))return;
    e.preventDefault();
    menu.children[active]?.setAttribute('aria-selected','false');
    active=Math.min(matches.length-1,Math.max(0,active+(e.key==='ArrowDown'?1:-1)));
    if(active>=menu.childElementCount)append();
    const option=menu.children[active];
    option.setAttribute('aria-selected','true');
    input.setAttribute('aria-activedescendant',option.id);
    option.scrollIntoView({block:'nearest'});
  });
  const list=input.closest('.vehicle-part-list');
  const resize=new ResizeObserver(position);
  resize.observe(dialog);
  list.addEventListener('scroll',position);
  input.addEventListener('blur',()=>{menu.remove();resize.disconnect();list.removeEventListener('scroll',position);},{once:true});
  show();
}
