import {compositionKey} from './text-input.mjs';
import {menuFocusIndex,processSearchFilter} from './uv-selection-geometry.mjs';

const locale=new Intl.DateTimeFormat().resolvedOptions().locale;
const localeCasing=/^(az|lt|tr)(?:-|$)/i.test(locale);
const localizedSearch=value=>value.normalize('NFKC').toLocaleLowerCase();
const unpairedSurrogate=/[\uD800-\uDFFF]/u;

function encodeSearchCodeUnits(text){
  // A marker before each code unit keeps substring matches aligned with UTF-16.
  let encoded='';
  for(let index=0;index<text.length;index++)encoded+='u'+text.charCodeAt(index).toString(16).padStart(4,'0');
  return encoded;
}

export function searchTerms(value){
  if(unpairedSurrogate.test(value))return localizedSearch(value).trim().split(/\s+/).filter(Boolean);
  return processSearchFilter({action:'terms',text:localeCasing?localizedSearch(value):value,normalized:localeCasing});
}

export function filterSearch(items,terms,label){
  if(!terms.length||!items.length)return items;
  const labels=items.map(label);
  // Older project and library records can contain unpaired UTF-16 surrogates.
  // Carry their code units through the UTF-8 bridge without replacing characters.
  const useCodeUnits=terms.some(term=>unpairedSurrogate.test(term))||labels.some(text=>unpairedSurrogate.test(text));
  const entries=useCodeUnits?labels.map(text=>encodeSearchCodeUnits(localizedSearch(text))):localeCasing?labels.map(localizedSearch):labels;
  const needles=useCodeUnits?terms.map(encodeSearchCodeUnits):terms;
  return processSearchFilter({action:'filter',terms:needles,entries,normalized:localeCasing||useCodeUnits}).map(index=>items[index]);
}

export const matchesSearch=(value,terms)=>filterSearch([value],terms,item=>item).length>0;

export function createSearchPicker({input,list,message,onSelect,onActive=()=>{}}){
  let rows=[],active=-1;

  function select(index,{scroll=false}={}){
    if(active>=0)rows[active]?.setAttribute('aria-selected','false');
    active=index;
    const row=rows[active];
    if(row){
      row.setAttribute('aria-selected','true');
      input.setAttribute('aria-activedescendant',row.id);
      if(scroll)row.scrollIntoView({block:'nearest'});
    }else input.removeAttribute('aria-activedescendant');
    onActive(row?.dataset.value);
  }

  function setItems(items,emptyMessage){
    rows=items.map(({value,content,label},index)=>{
      const row=document.createElement('div');
      row.id=list.id+'-item-'+index;
      row.className='picker-row';
      row.dataset.value=value;
      row.setAttribute('role','option');
      row.setAttribute('aria-selected','false');
      if(label)row.setAttribute('aria-label',label);
      row.append(...content);
      return row;
    });
    list.replaceChildren(...rows);
    list.scrollTop=0;
    list.hidden=!rows.length;
    input.setAttribute('aria-expanded',String(!list.hidden));
    message.textContent=rows.length?'':emptyMessage;
    active=-1;
    select(rows.length?0:-1);
  }

  input.addEventListener('keydown',event=>{
    if(compositionKey(event)||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||!rows.length)return;
    if(event.key==='Enter'){
      event.preventDefault();
      if(active>=0)onSelect(rows[active].dataset.value);
    }else if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();
      select(menuFocusIndex(rows.length,active,event.key),{scroll:true});
    }
  });
  list.addEventListener('mousedown',event=>{
    if(event.button===0&&event.target.closest('.picker-row'))event.preventDefault();
  });
  list.addEventListener('click',event=>{
    const row=event.target.closest('.picker-row');
    if(!row)return;
    select(rows.indexOf(row));
    onSelect(row.dataset.value);
  });

  function selectValue(value){
    const index=rows.findIndex(row=>row.dataset.value===value);
    if(index>=0)select(index,{scroll:true});
  }
  return {setItems,selectValue,activeValue:()=>rows[active]?.dataset.value};
}
