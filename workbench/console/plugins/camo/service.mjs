// Optional source checkout integration. Only the operator chooses the interpreter
// and configuration. A request can never select a script, executable or path.
import {execFile} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {isAbsolute} from 'node:path';

const execute=promisify(execFile);
const script=fileURLToPath(new URL('../../../../examples/camo-translator/panel.py',import.meta.url));
let busy=false;

export async function handle({req,url,body,revision,action}){
  const python=process.env.ARACHNE_CAMO_PYTHON,settings=process.env.ARACHNE_CAMO_SETTINGS;
  if(!['list','report','check','export'].includes(action))throw Error('未知面板操作');
  if(!python&&action==='list')return {enabled:false};
  if(!python||!isAbsolute(python)||(settings&&!isAbsolute(settings)))throw Error('未配置本地 Camo 适配器');
  if(busy)throw Object.assign(Error('正在处理另一项 Camo 任务'),{status:429});
  const upload=action==='check';
  if(req.headers['content-type']!==(upload?'application/zip':'application/json'))
    throw Object.assign(Error('面板请求类型无效'),{status:415});
  const length=Number(req.headers['content-length']);
  if(upload&&(!Number.isSafeInteger(length)||length<=0||length>512*1024**2))
    throw Object.assign(Error('交接包为空或超过 512 MiB'),{status:413});
  busy=true;
  try{
    const input=upload?Object.fromEntries(url.searchParams):await body(req,8192);
    if(upload||action==='export'){
      const n=Number(input.revision);
      if(typeof input.source!=='string'||!/^[\w-]{1,100}$/.test(input.source)||
         !Number.isSafeInteger(n)||n!==revision(input.source))
        throw Object.assign(Error('工程修订已变化，请重新校验'),{status:409});
      input.revision=n;
    }
    const header=Buffer.from(JSON.stringify({...input,action,length})+'\n');
    if(header.length>8192)throw Error('面板参数过长');
    const args=['-X','utf8',script,...(settings?['--settings',settings]:[])];
    const task=execute(python,args,{windowsHide:true,maxBuffer:8*1024*1024,timeout:960000});
    async function* bytes(){
      yield header;
      if(upload)yield* req.iterator({destroyOnReturn:false});
    }
    const sent=pipeline(bytes(),task.child.stdin).catch(e=>e);
    const {stdout}=await task.catch(e=>{
      let message;
      try{message=JSON.parse(e.stdout).error;}catch{}
      throw Error(message||'本地 Camo 适配器启动或执行失败，请检查 Python、依赖及配置');
    });
    if(await sent)throw Error('交接包传输失败');
    return JSON.parse(stdout);
  }finally{busy=false;}
}
