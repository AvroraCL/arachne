import {studio} from './studio-runtime.mjs';
// The texture panel owns this adapter. Only bundled modules run in the UI realm.
import {textureLayout,tileMap} from './texture-layout.mjs';
import {paintChannels} from './paint-channels.mjs';
import {tilePng,downloadTexture} from './texture-output.mjs';

import {observe,entryUrl} from './plugin-client.mjs';
import {executeWorker} from './plugin-worker.mjs';

// Only expose stable identifiers and channel metadata. Keep the document and its
// writable layer stacks in the host, including the primary (unfocused) material.
export function textureContext({read,slot,run,signal}){
  const doc=read(),{id,revision}=doc;
  const names=Object.freeze([...new Set([doc.source.material,slot,
    ...Object.keys(doc.paint.textureSets??{}),...Object.keys(doc.paint.textureLayout??{})].filter(Boolean))]);
  function current(){
    signal.throwIfAborted();
    const live=read();
    if(live?.id!==id||live?.revision!==revision)throw Error('工程或修订已变化，请重新导出');
  }
  function layout(name){
    current();
    if(!names.includes(name))throw Error('未知纹理集 · '+name);
    const {size,tiles}=textureLayout(doc,name);
    return {size,tiles:tiles.map(t=>({number:t.number,
      channels:paintChannels.filter(key=>tileMap(t,key))}))};
  }
  async function png(name,number,channel,abort){
    current();
    if(!names.includes(name)||!Number.isInteger(number)||number<1001||number>1999||!paintChannels.includes(channel))
      throw Error('纹理集、瓦片或通道无效');
    const combined=abort?AbortSignal.any([signal,abort]):signal;
    combined.throwIfAborted();
    const blob=await tilePng(doc,name,number,channel,combined);
    combined.throwIfAborted();current();
    return blob;
  }
  async function verify(abort){
    current();
    const reply=await fetch('/api/projects/'+encodeURIComponent(id)+'?fields=revision',
      {signal:abort?AbortSignal.any([signal,abort]):signal,cache:'no-store'});
    if(!reply.ok||(await reply.json()).revision!==revision)throw Error('无法确认导出修订，已取消。请刷新工程');
    current();
  }
  return Object.freeze({api:1,id,revision,slot,names,layout,png,current,verify,run,signal,download:downloadTexture});
}

export function mountTexturePlugins(body,host){
  const rows=new Map();
  let opening=false,active;
  function add(plugin){
    const line=document.createElement('div'),button=document.createElement('button');
    line.className='texture-line';button.type='button';button.textContent=plugin.name;
    // Bundled entries retain the workbench's existing shortcuts and visibility preferences.
    button.dataset.flow=(plugin.builtin?'texture.':'texture.plugin.')+plugin.id;
    line.append(button);body.append(line);
    rows.set(plugin.id,{line,hash:plugin.hash});
    button.onclick=async()=>{
      if((plugin.builtin&&studio[plugin.id]===false)||opening||host.busy()||!host.read())return;
      opening=true;
      active?.controller.abort();
      active={id:plugin.id,controller:new AbortController()};
      const {signal}=active.controller;
      try{
        await host.flush();
        if(signal.aborted||!host.read())return;
        const context=textureContext({...host,slot:host.slot(),signal});
        if(!plugin.builtin)return await context.run(async()=>{
          context.current();
          const {id,revision,slot,download}=context,layout=context.layout(slot);
          const allowed=new Set([1001,...layout.tiles.map(t=>t.number)]);
          await executeWorker(plugin,{context:{id,revision,slot,layout},signal,download,notice:host.notice,
            verify:context.verify,
            readPng(number,channel,jobSignal){
              if(!allowed.has(number))throw Error('瓦片不属于当前纹理集');
              return context.png(slot,number,channel,jobSignal);
            }});
        });
        const module=await import(entryUrl(plugin));
        context.current();
        await module.open(context);
      }catch(error){if(!signal.aborted)host.notice(error.message);}
      finally{opening=false;}
    };
  }
  const close=()=>active?.controller.abort();
  const unsubscribe=observe(({plugins})=>{
    const visible=plugins.filter(p=>p.enabled&&p.api===1&&p.point==='texture.export');
    for(const [id,row] of rows){
      if(visible.some(p=>p.id===id&&p.hash===row.hash))continue;
      if(active?.id===id)close();
      row.line.remove();rows.delete(id);
    }
    for(const p of visible)if(!rows.has(p.id))add(p);
  },error=>host.notice(error.message));
  return {close,dispose(){unsubscribe();close();}};
}
