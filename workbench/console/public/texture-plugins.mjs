// Only bundled modules run in the UI realm.
import {projectDocument} from './material-focus.mjs';
import {textureLayout,tileMap} from './texture-layout.mjs';
import {paintChannels} from './paint-channels.mjs';
import {tilePng,downloadTexture} from './texture-output.mjs';

import {entryUrl} from './plugin-client.mjs';
import {mountPluginButtons,notify,pluginMessage} from './plugin-buttons.mjs';
import {executeWorker} from './plugin-worker.mjs';

// Only expose stable identifiers and channel metadata. Keep the document and its
// writable layer stacks in the host, including the primary (unfocused) material.
export function textureContext({read,slot,run,signal,api=1}){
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
    if(!names.includes(name))throw Error('未知纹理集 '+name);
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
  return Object.freeze({api,id,revision,slot,names,layout,png,current,verify,run,signal,download:downloadTexture});
}

function textureRunner(host){
  let active,opening=false;
  const close=()=>active?.abort();
  async function open(plugin,parent,report){
    const project=host.read()?.id,slot=host.slot();
    if(!project||!slot)throw Error('请先选择纹理集');
    if(opening||host.busy())throw Error('请先完成当前操作');
    opening=true;close();
    active=new AbortController();
    const signal=AbortSignal.any([parent,active.signal]);
    try{
      await host.flush();
      if(signal.aborted||project!==host.read()?.id||slot!==host.slot())return;
      if(plugin.kind==='aep')return (await import('./extension-center.mjs')).openAep(plugin,signal);
      const context=textureContext({...host,slot,signal,api:plugin.api});
      if(plugin.builtin){
        const module=await import(entryUrl(plugin));
        context.current();
        return await module.open(context);
      }
      return await context.run(async()=>{
        context.current();
        const {id,revision,download}=context,layout=context.layout(slot);
        const allowed=new Set([1001,...layout.tiles.map(t=>t.number)]);
        await executeWorker(plugin,{context:{id,revision,slot,layout},signal,download,
          notice(message){host.notice(pluginMessage(message));report?.(message);},
          verify:context.verify,
          readPng(number,channel,jobSignal){
            if(!allowed.has(number))throw Error('瓦片不属于当前纹理集');
            return context.png(slot,number,channel,jobSignal);
          }}).catch(error=>{
            // The texture panel catches task errors locally. Also notify the
            // initiating viewport, which can be in a different visible area.
            if(signal.aborted)throw error;
            const message=pluginMessage(error.message);
            report?.(message);
            if(message!==error.message)throw Error(message,{cause:error});
            throw error;
          });
      });
    }finally{opening=false;}
  }
  return {open,close};
}

const panels=new Map();
export function mountTexturePlugins(body,host){
  const {open,close}=textureRunner(host);
  panels.set(host,open);
  const unsubscribe=mountPluginButtons({
    points:['texture.export'],notice:message=>host.notice(pluginMessage(message)),run:open,
    add(button,plugin){
      const line=document.createElement('div');
      line.className='texture-line';
      button.dataset.flow=(plugin.builtin?'texture.':'texture.plugin.')+plugin.id;
      line.append(button);body.append(line);
      return line;
    }
  });
  return {close,dispose(){panels.delete(host);unsubscribe();close();}};
}

// Reuse an open texture panel's brush flush, lock and cancellation. A viewport
// without a texture editor can still export the selected material in place.
export function viewportTextureRunner(project,bridge){
  const read=()=>projectDocument(project.document);
  const slot=()=>project.document?.source.material;
  const fallback=textureRunner({
    read,slot,busy:bridge.busy,notice:notify,
    async flush(){
      const strokes=bridge.materialStrokes;
      if(strokes.editing||strokes.size&&!await strokes.flush())throw Error('请先保存当前笔触');
    },
    async run(task){
      if(bridge.busy())return;
      try{await task();return true;}
      catch(error){if(error.name!=='AbortError')notify(error.message);return false;}
    }
  });
  return (plugin,signal)=>{
    for(const [host,open] of panels){
      if(host.read()?.id===read()?.id&&host.slot()===slot())return open(plugin,signal,notify);
    }
    return fallback.open(plugin,signal);
  };
}
