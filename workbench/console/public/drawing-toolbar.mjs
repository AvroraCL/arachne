import {chromeButton} from './area-chrome.mjs';
import {workspaceIcons} from './workspace-icons.mjs';
import {groupDrawingTools} from './image-tool-groups.mjs';

const preference='arachne-drawing-toolbar-v1';
const changed='arachne-drawing-toolbar-change';
const array=value=>Array.isArray(value)?value:[];

// A preference can outlive a tool. Ignore stale entries and add new tools once.
export function toolbarLayout(ids,value){
  const order=[...new Set([...array(value?.order).filter(id=>ids.includes(id)),...ids])];
  const hidden=new Set(array(value?.hidden));
  return {order,hidden:order.filter(id=>hidden.has(id)),collapse:value?.collapse!==false};
}

function element(tag,cls='',text=''){
  const node=document.createElement(tag);
  node.className=cls;node.textContent=text;
  return node;
}
function button(label,run,icon){
  const node=element('button','',label);
  node.type='button';node.onclick=run;
  return icon?chromeButton(node,icon,label):node;
}

export function installDrawingToolbar(rail,list,sections,families,signal,onError){
  const tools=new Map();
  for(const [section,buttons] of sections){
    for(const [id,node] of Object.entries(buttons)){
      tools.set(id,{node,section});
    }
  }
  const ids=[...tools.keys()];
  const updateFamilies=groupDrawingTools(families,signal,onError);
  let layout;
  function render(value){
    layout=toolbarLayout(ids,value);
    const fragment=document.createDocumentFragment(),hidden=element('div');
    // Hidden controls still receive shortcut clicks and bubble through the
    // original text-edit commit handler. Never clone or disable a live tool.
    hidden.hidden=true;
    let group;
    for(const id of layout.order){
      const {node,section}=tools.get(id);
      if(layout.hidden.includes(id)){hidden.append(node);continue;}
      if(group?.getAttribute('aria-label')!==section){
        group=element('div','document-tool-group');
        group.setAttribute('role','group');group.setAttribute('aria-label',section);
        fragment.append(group);
      }
      group.append(node);
    }
    list.replaceChildren(fragment,hidden);
    updateFamilies(layout.collapse);
  }
  function read(){
    let saved;
    try{saved=JSON.parse(localStorage.getItem(preference));}catch{}
    render(saved);
  }
  function apply(next){
    window.dispatchEvent(new CustomEvent(changed,{detail:next}));
    try{localStorage.setItem(preference,JSON.stringify(next));}
    catch{onError(Error('无法保存工具栏布局，仅在本次使用时生效'));}
  }
  window.addEventListener(changed,event=>render(event.detail),{signal});
  window.addEventListener('storage',event=>{if(!event.key||event.key===preference)read();},{signal});
  read();
  const edit=button('自定义工具栏',()=>editLayout(tools,layout,apply,signal),'more');
  edit.classList.add('drawing-toolbar-edit');edit.setAttribute('aria-haspopup','dialog');
  rail.append(edit);
}

function editLayout(tools,layout,apply,signal){
  const dialog=element('dialog','image-size-dialog drawing-toolbar-dialog');
  dialog.setAttribute('aria-label','自定义工具栏');
  const form=element('form'),heading=element('h3','','自定义工具栏');
  const count=element('span'),list=element('div','drawing-toolbar-rows');
  const merge=element('input'),option=element('label'),footer=element('footer');
  merge.type='checkbox';option.append(merge,'合并相邻的同类工具');
  heading.append(count);
  const rows=new Map();
  let order,dragging,marker;
  function update(){
    let visible=0;
    for(const [index,id] of order.entries()){
      const {row,up,down}=rows.get(id);
      up.disabled=index===0;down.disabled=index===order.length-1;
      if(!row.hasAttribute('data-off'))visible++;
    }
    count.textContent='已显示 '+visible+' / '+order.length;
  }
  function visibility(id,visible){
    const {row,eye}=rows.get(id);
    row.toggleAttribute('data-off',!visible);
    eye.setAttribute('aria-pressed',String(visible));
    eye.innerHTML=visible?workspaceIcons.eye:workspaceIcons.hidden;
    eye.title=(visible?'隐藏':'显示')+tools.get(id).node.getAttribute('aria-label');
  }
  function load(value){
    order=[...value.order];merge.checked=value.collapse;
    for(const id of order){
      visibility(id,!value.hidden.includes(id));
      list.append(rows.get(id).row);
    }
    update();list.scrollTop=0;
  }
  function move(id,index){
    const from=order.indexOf(id);
    if(index<0||index>=order.length||index===from)return;
    order.splice(from,1);order.splice(index,0,id);
    const {row,eye}=rows.get(id),focus=document.activeElement;
    list.insertBefore(row,rows.get(order[index+1])?.row??null);
    update();
    if(row.contains(focus))(focus.disabled?eye:focus).focus({preventScroll:true});
    row.scrollIntoView({block:'nearest'});
  }
  function clearDrag(){
    marker?.removeAttribute('data-drop');marker=null;dragging=null;
  }
  function dropSide(row,event){
    const rect=row.getBoundingClientRect();
    return event.clientY<rect.top+rect.height/2?'before':'after';
  }
  for(const [id,{node}] of tools){
    const name=node.getAttribute('aria-label');
    const row=element('div','drawing-toolbar-row');
    row.draggable=true;row.setAttribute('role','group');row.setAttribute('aria-label',name);
    const grip=element('span');grip.innerHTML=workspaceIcons.grip;
    const eye=button('显示 '+name,()=>{visibility(id,row.hasAttribute('data-off'));update();});
    eye.setAttribute('aria-label','显示 '+name);
    const up=button('上移 '+name,()=>move(id,order.indexOf(id)-1),'moveUp');
    const down=button('下移 '+name,()=>move(id,order.indexOf(id)+1),'moveDown');
    up.setAttribute('aria-keyshortcuts','Alt+ArrowUp');down.setAttribute('aria-keyshortcuts','Alt+ArrowDown');
    up.title+=' (Alt+↑)';down.title+=' (Alt+↓)';
    const shortcut=element('span','',node.getAttribute('aria-keyshortcuts')?.split(' ')[0]??'');
    const icon=element('span');icon.append(node.querySelector('svg').cloneNode(true));
    row.append(grip,eye,icon,element('span','',name),shortcut,up,down);
    rows.set(id,{row,eye,up,down});
    row.onkeydown=e=>{
      if(!e.altKey||!['ArrowUp','ArrowDown'].includes(e.key))return;
      e.preventDefault();e.stopPropagation();
      move(id,order.indexOf(id)+(e.key==='ArrowUp'?-1:1));
    };
    row.ondragstart=e=>{
      dragging=id;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',name);
    };
    row.ondragover=e=>{
      if(!dragging)return;
      e.preventDefault();e.dataTransfer.dropEffect='move';
      if(marker!==row)marker?.removeAttribute('data-drop');
      marker=row;row.dataset.drop=dropSide(row,e);
    };
    row.ondrop=e=>{
      if(!dragging)return;
      e.preventDefault();e.stopPropagation();
      const target=order.indexOf(id)+(dropSide(row,e)==='after'?1:0);
      move(dragging,target-(order.indexOf(dragging)<target?1:0));
      clearDrag();
    };
    row.ondragend=clearDrag;
  }
  const reset=button('恢复默认',()=>load(toolbarLayout([...tools.keys()])));
  const save=button('应用',()=>{
    apply({order,hidden:order.filter(id=>rows.get(id).row.hasAttribute('data-off')),collapse:merge.checked});
    dialog.close();
  });
  save.className='primary';
  footer.append(reset,button('取消',()=>dialog.close()),save);
  form.append(heading,element('p','','拖动排序，点击眼睛切换显示。隐藏后仍可用快捷键。'),list,option,footer);
  dialog.append(form);document.body.append(dialog);load(layout);
  const close=()=>dialog.close();
  signal.addEventListener('abort',close,{once:true});
  dialog.onclose=()=>{signal.removeEventListener('abort',close);dialog.remove();};
  dialog.showModal();
}
