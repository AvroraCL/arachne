import {observe} from './plugin-client.mjs';

// A command can have several entrances (menu, texture panel, split views).
// Bind each to the same catalog entry and only admit one invocation at a time.
const running=new Set();
// Older ZIPs can still return punctuated status lines. Only change the
// displayed message, leaving user labels, plugin metadata and files intact.
export const pluginLabel=name=>String(name??'').replace(/[ \t]*[\u00b7\u2022][ \t]*/gu,' ');
export const pluginMessage=message=>pluginLabel(message)
  .replace(/[，,。 \t]*(?:原(?:工程|项目|文件)(?:未(?:被)?(?:修改|改动|写入|覆盖|更改)|保持不变)|未(?:修改|更改|覆盖)原(?:工程|项目|文件))。?$/u,'').trim();
export function notify(message){
  const status=document.getElementById('status');
  if(status)status.textContent=pluginMessage(message);
}

export function mountPluginButtons({points,add,run,notice=notify}){
  const entries=new Map();
  function remove(id){
    const {controller,element}=entries.get(id);
    controller.abort();element.remove();entries.delete(id);
  }
  function mount(plugin){
    const {id,hash}=plugin;
    const button=document.createElement('button'),controller=new AbortController();
    button.type='button';button.textContent=pluginLabel(plugin.name);
    const element=add(button,plugin)??button;
    entries.set(id,{controller,element,hash});
    button.onclick=async()=>{
      const {signal}=controller;
      if(signal.aborted||running.has(id))return;
      button.closest('.paint-menu')?.removeAttribute('open');
      running.add(id);button.disabled=true;
      try{await run(plugin,signal);}
      catch(error){if(!signal.aborted)notice(error.message);}
      finally{button.disabled=false;running.delete(id);}
    };
    return element;
  }
  const stop=observe(({plugins})=>{
    const enabled=new Map(plugins.filter(p=>p.enabled&&points.includes(p.point)).map(p=>[p.id,p]));
    for(const [id,entry] of entries){
      if(!enabled.has(id)||enabled.get(id).hash!==entry.hash)remove(id);
    }
    let previous;
    for(const [id,plugin] of enabled){
      const element=entries.get(id)?.element??mount(plugin);
      if(previous&&previous.nextElementSibling!==element)previous.after(element);
      previous=element;
    }
  },error=>notice(error.message));
  return ()=>{stop();for(const id of entries.keys())remove(id);};
}
