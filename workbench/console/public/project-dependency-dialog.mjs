import {inspectDependencies} from './project-dependencies.mjs';
import {filterSearch,searchTerms} from './search-picker.mjs';
import {setSelectValue} from './paint-select.mjs';

const labels={object:'物体',material:'材质',library:'库材质',image:'贴图',animation:'动画',bone:'骨骼',shape:'形态',
  model:'模型',external:'工程引用',camera:'摄像机',light:'灯光',opacity:'图层'};
const el=(tag,text)=>{const node=document.createElement(tag);node.textContent=text;return node;};
function appendPage(parent,items,render){
  let offset=0;
  function more(){
    const end=Math.min(items.length,offset+100);
    while(offset<end)parent.append(render(items[offset++]));
    if(offset<items.length){
      const next=el('button','显示更多');
      next.onclick=()=>{next.remove();more();};
      parent.append(next);
    }
  }
  more();
}

export function setupDependencies({project,projects,canOpen,closeMenus}){
  const dialog=document.getElementById('dependencies-dialog'),get=s=>dialog.querySelector(s);
  const query=get('input'),type=get('select'),back=get('[data-back]'),list=get('[data-results]'),
    detail=get('[data-detail]'),status=get('output');
  let graph,selection,request;
  const history=[];
  const kind=r=>labels[r.kind]||r.kind;
  function entry(index,via){
    const row=graph.rows[index],button=el('button','');
    button.append(el('small',row.missing?'缺失':kind(row)),el('span',row.name));
    button.title=row.name+'　'+(row.original||row.id);
    if(row.missing)button.classList.add('missing');
    if(via)button.append(el('small',via));
    button.dataset.index=index;
    button.onclick=()=>navigate(index);
    return button;
  }
  function navigate(index,remember=true){
    if(remember&&selection!=null&&selection!==index)history.push(selection);
    selection=index;back.disabled=!history.length;
    list.querySelector('[aria-current]')?.removeAttribute('aria-current');
    list.querySelector('[data-index="'+index+'"]')?.setAttribute('aria-current','true');
    detail.replaceChildren();detail.scrollTop=0;
    const row=graph.rows[index];
    if(!row)return;
    detail.append(el('strong',kind(row)+'　'+row.name));
    if(row.missing)detail.append(el('p','此引用的目标不可用'));
    for(const [label,items] of [['引用',row.uses],['被引用',row.users]]){
      const section=el('section','');
      section.append(el('h3',label+'　'+items.length));
      appendPage(section,items,([id,via])=>entry(id,via));
      detail.append(section);
    }
  }
  function filter(){
    if(!graph)return;
    const rows=graph.rows.filter(r=>!type.value||(type.value==='missing'?r.missing:r.kind===type.value));
    const matches=filterSearch(rows,searchTerms(query.value),r=>kind(r)+' '+r.name+' '+r.id+' '+(r.original??''));
    list.replaceChildren();list.scrollTop=0;
    appendPage(list,matches,r=>entry(r.index));
    if(!matches.length)list.textContent='没有符合条件的项目';
    history.length=0;navigate(matches[0]?.index,false);
    status.textContent='显示 '+matches.length+' / '+graph.rows.length+' 项　共 '+graph.links+' 条引用　缺失 '+graph.missing+' 项';
  }
  back.onclick=()=>navigate(history.pop(),false);
  query.oninput=type.onchange=filter;
  get('[data-close]').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    request?.abort();graph=null;history.length=0;list.replaceChildren();detail.replaceChildren();
  };
  document.getElementById('dependencies-open').onclick=async()=>{
    const doc=project();
    if(!doc||!canOpen())return;
    closeMenus();query.value='';setSelectValue(type,'');back.disabled=true;
    status.textContent='正在读取工程依赖…';dialog.showModal();
    request=new AbortController();
    const {signal}=request;
    try{
      const [res,all]=await Promise.all([fetch('/api/projects/'+doc.id+'/paint/render-objects',{signal}),
        doc.paint.assetLinks?.length?projects():[]]);
      const scene=await res.json();
      if(signal.aborted||!dialog.open)return;
      if(!res.ok)throw Error(scene.error||'读取模型失败');
      if(project()?.id!==doc.id||project()?.revision!==doc.revision)throw Error('工程已变化，请重新打开工程依赖');
      graph=inspectDependencies(doc,scene,all);
      graph.rows.forEach((row,i)=>row.index=i);
      filter();
    }catch(e){if(!signal.aborted)status.textContent=e.message;}
  };
}
