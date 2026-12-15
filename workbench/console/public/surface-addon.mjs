import {activeExtension} from './extension-center.mjs';
import {projectDocument} from './material-focus.mjs';

export function element(parent,tag,text='',cls=''){
  const n=document.createElement(tag);
  n.className=cls;n.textContent=text;parent.append(n);return n;
}
export function field(parent,label,value,type='text'){
  const row=element(parent,'label',label);
  const node=element(row,Array.isArray(type)?'select':'input');
  node.setAttribute('aria-label',label);
  if(Array.isArray(type))for(const option of type)node.add(new Option(option,option));
  else node.type=type;
  if(type==='checkbox')node.checked=value;else node.value=value;
  return node;
}
export function panel({id,label,project,signal:parent}){
  const doc=projectDocument(project.document),slot=project.document.source.material;
  const controller=new AbortController(),{signal}=controller;
  const box=element(document.body,'dialog','','extension-dialog surface-addon');
  box.dataset.addon=id;box.setAttribute('aria-label',label);
  const header=element(box,'header',label),close=element(header,'button','×');
  close.setAttribute('aria-label','关闭');
  const content=element(box,'div','','addon-content');
  const body=element(content,'fieldset'),status=element(box,'pre');
  status.setAttribute('role','status');
  const actions=element(box,'footer');
  function dispose(){
    if(signal.aborted)return;
    controller.abort();box.close();box.remove();
  }
  function current(){
    signal.throwIfAborted();
    const live=project.document;
    if(!activeExtension(id)||live?.id!==doc.id||live.revision!==doc.revision||live.source.material!==slot)
      throw Error('工程或插件已变化，请重新打开');
  }
  async function verify(){
    current();
    const res=await fetch('/api/projects/'+doc.id+'?fields=revision',{signal,cache:'no-store'});
    if(!res.ok||(await res.json()).revision!==doc.revision)throw Error('工程已变化，请重新打开');
    current();
  }
  let busy=false;
  async function run(fn){
    if(busy||signal.aborted)return;
    busy=body.disabled=actions.inert=true;
    try{current();await fn();}
    catch(e){if(!signal.aborted)status.textContent=e.message;}
    finally{busy=body.disabled=actions.inert=false;}
  }
  function action(text,fn,primary=false){
    const b=element(actions,'button',text,primary?'primary':'');
    b.onclick=()=>run(fn);return b;
  }
  close.onclick=dispose;
  box.oncancel=e=>{e.preventDefault();dispose();};box.onclose=dispose;
  parent.addEventListener('abort',dispose,{once:true,signal});
  window.addEventListener('arachne-extensions',()=>{if(!activeExtension(id))dispose();},{signal});
  function style(url){
    const link=element(document.head,'link');
    link.rel='stylesheet';link.href=url;
    signal.addEventListener('abort',()=>link.remove(),{once:true});
  }
  box.showModal();
  return {style,box,body,actions,content,status,signal,dispose,doc,slot,current,verify,run,action};
}
