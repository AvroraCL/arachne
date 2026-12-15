import fs from 'node:fs/promises';
import path from 'node:path';
import {ensure,sha} from './update-format.mjs';
import {request} from './update-transfer.mjs';
import {limit} from './extension-package.mjs';

export function sourceUrl(value){
  ensure(typeof value==='string','插件地址无效');
  const m=/^github:([\w.-]+)\/([\w.-]+)\/([\w.-]+)$/.exec(value);
  const url=new URL(m?'https://github.com/'+m[1]+'/'+m[2]+'/releases/latest/download/'+m[3]:value);
  ensure(url.protocol==='https:'&&!url.username&&!url.password&&!url.hash,'请输入 HTTPS 链接或 github:作者/仓库/文件');
  return url.href;
}
function resumedLength(res,start,etag){
  if(res.status!==206||res.headers.get('etag')!==etag)return null;
  const range=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get('content-range')??'');
  if(!range)return null;
  const [,first,last,total]=range.map(Number);
  if(!Number.isSafeInteger(total)||first!==start||last<first||last!==total-1)return null;
  return total;
}

// A mismatched partial can be replaced only by a full response. Retrying an
// invalid range must not append an unrelated tail to a previously cached file.
async function transfer(url,signal,fetcher,start,etag){
  if(start){
    const response=await fetcher(url,signal,{Range:'bytes='+start+'-','If-Range':etag}).catch(e=>{
      if(e.status!==416)throw e;
    });
    if(response?.status===200)return {response,start:0};
    if(response){
      const expected=resumedLength(response,start,etag);
      if(expected!==null)return {response,start,expected};
      await response.body?.cancel();
    }
  }
  const response=await fetcher(url,signal,{});
  if(response.status!==200){
    await response.body?.cancel();
    throw Error('下载需要完整响应');
  }
  return {response,start:0};
}

export async function download(source,dir,signal,fetcher=request){
  const url=sourceUrl(source);
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const file=path.join(dir,sha(url)+'.partial'),tag=file+'.etag';
  const etag=await fs.readFile(tag,'utf8').catch(()=>'');
  const cached=/^"[^"\r\n]+"$/.test(etag)?(await fs.stat(file).catch(()=>null))?.size||0:0;
  const {response,start,expected}=await transfer(url,signal,fetcher,cached<limit?cached:0,etag);
  const length=response.headers.get('content-length');
  const end=length===null?expected:start+Number(length);
  if(end!==undefined&&(!Number.isSafeInteger(end)||end<=start||end>limit||
      (expected!==undefined&&end!==expected))){
    await response.body?.cancel();
    throw Error('插件下载长度无效或超过 32 MiB');
  }
  let total=start;
  const out=await fs.open(file,start?'a':'w',0o600);
  try{
    await fs.writeFile(tag,response.headers.get('etag')||'');
    for await(const bytes of response.body){
      signal.throwIfAborted();
      total+=bytes.length;
      ensure(total<=(end??limit),'插件下载超出声明长度或超过 32 MiB');
      await out.writeFile(bytes);
    }
    signal.throwIfAborted();
    ensure(end===undefined||total===end,'插件下载不完整，请重试');
  }finally{await out.close();}
  const data=await fs.readFile(file,'utf8');
  await fs.rm(file,{force:true});await fs.rm(tag,{force:true});
  return data;
}
