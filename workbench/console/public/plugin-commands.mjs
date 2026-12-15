import {observe} from './plugin-client.mjs';
import {executeWorker} from './plugin-worker.mjs';

async function projects(signal){
  const r=await fetch('/api/projects',{signal,cache:'no-store'});
  if(!r.ok)throw Error('无法读取工程列表');
  return (await r.json()).map(({id,name,revision})=>({id,name,revision}));
}

function download(blob,name){
  const url=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=url;a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}

export function mountCommands(anchor){
  const buttons=new Map();
  const notify=message=>{
    const slot=document.getElementById('status');
    if(slot)slot.textContent=message;
  };
  function add(p){
    const button=document.createElement('button'),controller=new AbortController();
    const {signal}=controller;
    buttons.set(p.id,{button,controller,hash:p.hash});
    button.type='button';button.textContent=p.name;button.title='插件 · '+p.id;
    button.dataset.pluginCommand=p.id;
    anchor.before(button);
    button.onclick=async()=>{
      button.closest('details')?.removeAttribute('open');
      button.disabled=true;
      try{
        const context={};
        if(p.permissions.includes('projects.list'))context.projects=await projects(signal);
        await executeWorker(p,{context,signal,download,notice:notify});
      }catch(e){if(!signal.aborted)notify(e.message);}
      finally{button.disabled=false;}
    };
  }
  return observe(({plugins})=>{
    const commands=plugins.filter(p=>p.enabled&&p.api===1&&p.point==='workspace.command');
    for(const [id,item] of buttons){
      if(commands.some(p=>p.id===id&&p.hash===item.hash))continue;
      item.controller.abort();item.button.remove();buttons.delete(id);
    }
    for(const p of commands)if(!buttons.has(p.id))add(p);
  },e=>notify(e.message));
}
