import {entryUrl} from './plugin-client.mjs';

function resultFile(file){
  if(!file||typeof file.name!=='string'||!/^[a-zA-Z0-9_-][\w.-]{0,110}\.(png|json|txt)$/i.test(file.name)||
     !(file.blob instanceof Blob)||file.blob.size>128*1024**2||!file.blob.size)throw Error('插件返回的文件无效或超过 128 MiB');
  return file;
}

// No document, project paths or server handles cross into the Worker.
export async function executeWorker(plugin,{context,signal:parent,readPng,verify,download,notice}){
  if(plugin.api===2&&!context.command){
    const {chooseParameters}=await import('./plugin-parameters.mjs');
    const selection=await chooseParameters(plugin,parent);
    if(!selection)return;
    context={...context,...selection};
  }
  const lifetime=new AbortController();
  const signal=AbortSignal.any([parent,lifetime.signal]);
  signal.throwIfAborted();
  const worker=new Worker(entryUrl(plugin),{type:'module',name:plugin.id});
  const task=Promise.withResolvers();
  let reading=false,reads=0;
  const stop=()=>task.reject(signal.reason);
  const timeout=setTimeout(()=>lifetime.abort(Error('插件运行超过 60 秒')),60000);
  signal.addEventListener('abort',stop,{once:true});
  try{
    worker.onerror=e=>{e.preventDefault();task.reject(Error('无法运行插件 '+plugin.name));};
    worker.onmessageerror=()=>task.reject(Error('插件消息无效'));
    worker.onmessage=async({data})=>{
      try{
        signal.throwIfAborted();
        if(data?.type==='failure')throw Error(String(data.error).slice(0,300));
        if(data?.type==='done'){
          if(reading)throw Error('插件未等待纹理读取结束');
          task.resolve(data.result);
          return;
        }
        if(data?.type!=='png'||!Number.isSafeInteger(data.id))throw Error('未知插件消息');
        if(!readPng||!plugin.permissions.includes('texture.read'))throw Error('插件没有读取纹理的权限');
        if(reading||++reads>100||!Number.isSafeInteger(data.number)||typeof data.channel!=='string')
          throw Error('插件只能依次读取当前纹理集的瓦片，每次运行最多 100 张');
        reading=true;
        const blob=await readPng(data.number,data.channel,signal);
        signal.throwIfAborted();
        reading=false;
        worker.postMessage({type:'tile',id:data.id,blob});
      }catch(e){task.reject(e);}
    };
    worker.postMessage({type:'start',context:{...context,api:plugin.api,point:plugin.point}});
    const result=await task.promise;
    worker.terminate();
    await verify?.(signal);
    signal.throwIfAborted();
    if(result?.file){
      if(!plugin.permissions.includes('download'))throw Error('插件没有下载文件的权限');
      const file=resultFile(result.file);
      download(file.blob,file.name);
    }
    notice(typeof result?.message==='string'?result.message.slice(0,300):plugin.name+' 已完成');
  }finally{
    clearTimeout(timeout);
    signal.removeEventListener('abort',stop);
    lifetime.abort();
    worker.terminate();
  }
}
