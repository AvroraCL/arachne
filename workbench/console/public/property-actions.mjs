import {createContextActions} from './area-chrome.mjs';

const key='arachne-property-favorites-v1';
export function acceptsNumber(input,value){
  if(!Number.isFinite(value))return false;
  // A range silently clamps out-of-range input. Validate as a number first.
  const probe=document.createElement('input');probe.type='number';
  probe.min=input.min||(input.type==='range'?'0':'');
  probe.max=input.max||(input.type==='range'?'100':'');
  probe.step=input.step||'1';probe.defaultValue=input.defaultValue;
  probe.valueAsNumber=value;
  return probe.checkValidity()&&probe.valueAsNumber===value;
}

function identity(input){
  const label=input.getAttribute('aria-label')||input.id||input.name;
  if(!label)return null;
  const area=input.closest('[data-editor]')?.dataset.editor||input.closest('dialog')?.id||'workspace';
  const group=input.closest('details')?.querySelector(':scope > summary')?.textContent.trim()||'';
  return {id:JSON.stringify([area,group,input.dataset.propertyKey||label]),label,group};
}

export function propertyActions(root,{fieldDefault,editable,write,rangeFor,active}){
  let menu,copied=null;
  const favorites=new Set();
  try{
    const list=JSON.parse(localStorage.getItem(key));
    if(Array.isArray(list))for(const id of list)if(typeof id==='string')favorites.add(id);
  }catch{}
  function mark(input){
    const field=input.parentElement;
    const pinned=favorites.size>0&&favorites.has(identity(input)?.id);
    field.toggleAttribute('data-favorite',pinned);
    const value=fieldDefault(input);
    const changed=value!==null&&Number.isFinite(input.valueAsNumber)&&value!==input.valueAsNumber;
    let reset=field.querySelector(':scope > .property-reset');
    if(changed&&!reset){
      reset=document.createElement('button');reset.type='button';reset.className='property-reset';reset.textContent='↶';
      reset.onpointerdown=e=>{e.preventDefault();e.stopPropagation();};
      reset.onclick=e=>{e.preventDefault();e.stopPropagation();write(input,fieldDefault(input));};
      field.append(reset);
    }
    if(reset){
      reset.hidden=!changed;reset.disabled=input.disabled||input.readOnly;
      if(changed){
        const title='还原'+(input.getAttribute('aria-label')||'参数')+'为 '+value;
        if(reset.title!==title){reset.title=title;reset.setAttribute('aria-label',title);}
      }
    }
  }
  function liveFields(){
    return root.querySelectorAll('input.workspace-number-input,input.workspace-range');
  }
  function reveal(input){
    if(!input.isConnected)return;
    for(let group=input.closest('details');group;group=group.parentElement?.closest('details'))group.open=true;
    input.scrollIntoView({block:'center',inline:'nearest'});input.focus({preventScroll:true});
  }
  root.addEventListener('contextmenu',event=>{
    const input=rangeFor(event.target);
    if(!input||active()||event.target.closest('.workspace-range-editor,[data-number-typing]'))return;
    event.preventDefault();event.stopImmediatePropagation();
    const item=identity(input),value=fieldDefault(input),pinned=favorites.has(item?.id);
    const links=[];
    if(favorites.size)for(const field of liveFields()){
      if(field.closest('[hidden],[inert],dialog:not([open])')||field.disabled)continue;
      const ref=identity(field);
      if(!ref||!favorites.has(ref.id))continue;
      links.push({label:[ref.group,ref.label].filter(Boolean).join(' / '),run:()=>reveal(field)});
    }
    menu??=createContextActions('参数操作',error=>console.error(error));
    const paste=()=>write(input,copied);
    menu.open(event,item?.label||'参数',[
      {label:'还原默认值',shortcut:'Backspace',enabled:editable(input)&&value!==null&&value!==input.valueAsNumber,run:()=>write(input,value)},
      {label:'复制参数',enabled:Number.isFinite(input.valueAsNumber),run:()=>{copied=input.valueAsNumber;}},
      {label:'粘贴参数',enabled:editable(input)&&acceptsNumber(input,copied),title:copied===null?'请先复制参数':'已复制 '+copied,run:paste},
      null,{label:pinned?'取消收藏':'收藏参数',enabled:!!item,run:()=>{
        if(pinned)favorites.delete(item.id);else favorites.add(item.id);
        try{localStorage.setItem(key,JSON.stringify([...favorites]));}catch{}
        for(const field of liveFields())mark(field);
      }},
      {label:'已收藏的参数',enabled:links.length>0,children:links}
    ],{host:input.closest('dialog[open]')||document.body});
  },true);
  return mark;
}
