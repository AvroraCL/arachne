// One bounded native session for a contiguous export. The streaming helper
// exits on EOF, workbench shutdown, idle timeout or a failed frame.
import {spawn} from 'node:child_process';
import {paintToolsExecutable} from './paint-tools.mjs';

let session;
function close(s){
  if(session!==s)return;
  session=null;
  clearTimeout(s.timer);
  s.worker.kill();
}

export function metalSize(width,height){
  if(![width,height].every(n=>Number.isSafeInteger(n)&&n>=16&&n<=8192&&n%2===0)||width*height>8388608)
    throw Error('MetalFX 输出尺寸无效');
  const w=Math.floor(width*2/3),h=Math.floor(height*2/3);
  return {w,h,width,height,bytes:9+w*h*32,out:width*height*8};
}

function start(id,size){
  const worker=spawn(paintToolsExecutable(),['metalfx-stream'],{stdio:['pipe','pipe','pipe']});
  const s={worker,id,size,reader:worker.stdout.iterator({destroyOnReturn:false}),message:''};
  session=s;
  worker.stderr.setEncoding('utf8').on('data',chunk=>s.message=(s.message+chunk).slice(-512));
  worker.on('error',e=>{s.message=e.message;close(s);});
  worker.stdin.on('error',()=>close(s));
  worker.on('close',()=>close(s));
  const init=Buffer.alloc(8);
  [size.w,size.h,size.width,size.height].forEach((n,i)=>init.writeUInt16LE(n,i*2));
  worker.stdin.write(init);
  return s;
}

export async function metalStream(req,res){
  const id=req.headers['x-arachne-metalfx'];
  if(!/^[a-f0-9-]{36}$/.test(id||'')){res.writeHead(403).end();return;}
  if(req.method==='DELETE'){
    if(session?.id===id)close(session);
    res.writeHead(204).end();return;
  }
  if(process.platform!=='darwin'||req.method!=='POST')throw Error('MetalFX 需要 Mac 本机渲染服务');
  const size=metalSize(+req.headers['x-output-width'],+req.headers['x-output-height']);
  if(+req.headers['content-length']!==size.bytes)throw Error('MetalFX 输入尺寸不匹配');
  if(session&&(session.busy||session.id!==id||session.size.width!==size.width||session.size.height!==size.height))
    throw Error('MetalFX 正在处理其他序列');
  const s=session||start(id,size);
  s.busy=true;
  clearTimeout(s.timer);
  s.timer=setTimeout(()=>close(s),90000).unref();
  const abort=()=>{if(!res.writableEnded)close(s);};
  res.once('close',abort);
  try{
    for await(const chunk of req){
      await new Promise((ok,fail)=>s.worker.stdin.write(chunk,err=>err?fail(err):ok()));
    }
    let remaining=size.out;
    while(remaining){
      const {value,done}=await s.reader.next();
      if(done||value.length>remaining)throw Error(s.message.trim()||'MetalFX 不可用，请改用均衡模式');
      if(!res.headersSent)res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':remaining,'Cache-Control':'no-store'});
      res.write(value);
      remaining-=value.length;
    }
    res.end();
    s.busy=false;
    clearTimeout(s.timer);
    s.timer=setTimeout(()=>close(s),120000).unref();
  }catch(error){
    close(s);
    if(res.headersSent)res.destroy();
    else throw error;
  }
}
