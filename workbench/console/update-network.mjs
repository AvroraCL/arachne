import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {ensure} from './update-format.mjs';

let compiled;
async function policy(){
  compiled??=fs.readFile(new URL('./public/update-policy.wasm',import.meta.url))
    .then(bytes=>WebAssembly.compile(bytes));
  return new WebAssembly.Instance(await compiled).exports;
}

// This clock measures inactivity, including connection setup. A slow response
// can run indefinitely while real bytes keep arriving.
export async function request(url,signal,headers={},idleMs=30000){
  const idle=new AbortController();
  const combined=AbortSignal.any([signal,idle.signal]);
  const timer=setTimeout(()=>idle.abort(new Error('连接长时间没有收到数据')),idleMs);
  timer.unref();
  try{
    for(let i=0;i<6;i++){
      ensure(new URL(url).protocol==='https:','更新只接受 HTTPS');
      const res=await fetch(url,{signal:combined,redirect:'manual',headers:{...headers,'Accept-Encoding':'identity'}});
      if((res.status===200||res.status===206)&&res.body){
        const reader=res.body.getReader();
        timer.refresh();
        const body=new ReadableStream({
          async pull(stream){
            try{
              const {done,value}=await reader.read();
              if(done){clearTimeout(timer);stream.close();return;}
              if(value.byteLength)timer.refresh();
              stream.enqueue(value);
            }catch(error){
              clearTimeout(timer);
              stream.error(combined.reason??error);
            }
          },
          cancel(reason){clearTimeout(timer);return reader.cancel(reason);}
        });
        return new Response(body,{status:res.status,headers:res.headers});
      }
      await res.body?.cancel();
      const next=res.headers.get('location');
      if(![301,302,303,307,308].includes(res.status)||!next)
        throw Object.assign(Error('更新源返回 '+res.status),{status:res.status});
      url=new URL(next,url).href;
    }
    throw Error('更新源重定向次数过多');
  }catch(error){clearTimeout(timer);throw combined.reason??error;}
}

// Keep the working source first for the remainder of the job. Exhaust
// alternatives before waiting to revisit a temporarily unavailable host.
export async function networkSession(sources,signal,notify){
  const rules=await policy();
  const queue=[...new Set(sources)];
  ensure(queue.length,'未配置下载地址');
  async function attempt(operation){
    const seen=new Set();
    for(let failures=0;;){
      signal.throwIfAborted();
      const source=queue[0];
      seen.add(source);
      try{return await operation(source);}
      catch(error){
        signal.throwIfAborted();
        if(error.local)throw error;
        queue.shift();
        if(rules.retryable(error.status??0))queue.push(source);
        const delay=rules.retry_delay(++failures,!seen.has(queue[0]));
        if(!queue.length)throw error;
        if(delay<0)throw new Error('自动重试未成功，请检查网络后重试。'+error.message,{cause:error});
        notify({retry:failures,delay,switching:source!==queue[0]});
        if(delay)await sleep(delay,undefined,{signal});
      }
    }
  }
  return {rules,attempt};
}

async function cachedLength(file,limit){
  const info=await fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e;});
  ensure(!info||info.isFile(),'缓存异常');
  if(!info)return 0;
  if(info.size<=limit)return info.size;
  await fs.unlink(file);return 0;
}

async function writeRange(response,file,append,limit,signal,onBytes){
  let handle;
  try{
    handle=await fs.open(file,append?'a':'w',0o600);
    let left=limit;
    for await(const block of response.body){
      signal.throwIfAborted();
      ensure(block.length<=left,'下载超出分段大小');
      await handle.writeFile(block).catch(e=>{e.local=true;throw e;});
      left-=block.length;
      onBytes(block.length);
    }
    ensure(!left,'下载中断');
  }catch(error){
    if(!handle)await response.body?.cancel().catch(()=>{});
    if(!handle)error.local=true;
    throw error;
  }finally{await handle?.close().catch(e=>{e.local=true;throw e;});}
}

// One cache file per original group (also reads pre-chunking caches).
// HTTP subranges never change gzip member boundaries or signed offsets.
export async function downloader({urls,signal,progress,fetcher=request},cache,length,total){
  let done=0,received=0,retries=0,sampled=0,reset=false;
  const report=detail=>progress(done+received,total,'download',{retries,...detail});
  const {rules,attempt}=await networkSession(urls,signal,info=>{
    retries++;reset=true;
    report({...info,phase:'retry',retryAt:Date.now()+info.delay});
  });
  rules.reset_meter(performance.now());
  function update(count){
    const now=performance.now();
    received+=count;
    if(count)rules.record_bytes(now,count);
    // A snapshot is sampled on demand by the status endpoint, even if
    // the network has stalled since the last write.
    if(now-sampled>=200||!count){
      sampled=now;
      const remaining=total-done-received;
      report({metrics:()=>{
        const at=performance.now();
        return {speed:Math.round(rules.speed(at)),eta:rules.remaining_seconds(at,remaining)};
      }});
    }
  }
  return async (start,end,full=false)=>{
    const target=path.join(cache,start+'-'+end+'.part');
    const size=end-start;
    received=await cachedLength(target,size);
    update(0);
    while(received<size){
      const stop=rules.range_end(start+received,end);
      await attempt(async url=>{
        const begin=start+received;
        if(begin>=stop)return;
        const res=await fetcher(url,signal,{Range:'bytes='+begin+'-'+(stop-1)});
        let until=stop;
        if(res.status===200&&full){
          // Some mirrors ignore Range. Only a full download may restart at zero.
          received=0;until=end;
        }else if(res.status!==206||res.headers.get('content-range')!=='bytes '+begin+'-'+(stop-1)+'/'+length){
          await res.body?.cancel();
          throw Object.assign(Error('下载源不支持所需分段'),{status:416});
        }
        if(reset){rules.reset_meter(performance.now());reset=false;}
        update(0);
        await writeRange(res,target,received>0,until-start-received,signal,update);
      });
    }
    done+=size;received=0;
    update(0);
    return target;
  };
}
