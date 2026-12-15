import {registry} from './registry.mjs';
import {packageLimit} from './package.mjs';
import {bundledPlugins} from './bundled.mjs';
import {workerSource} from './worker.mjs';

async function upload(req){
  const tooLarge=()=>Object.assign(Error('插件包超过 1 MiB'),{status:413});
  if(Number(req.headers['content-length'])>packageLimit)throw tooLarge();
  const chunks=[];
  let size=0;
  for await(const part of req.iterator({destroyOnReturn:false})){
    size+=part.length;
    if(size>packageLimit)throw tooLarge();
    chunks.push(part);
  }
  return Buffer.concat(chunks,size);
}

export function createPluginHost({data,body,send,revision}){
  const store=registry(data,bundledPlugins());
  const prefix='/api/plugins';
  const matches=url=>url.pathname===prefix||url.pathname.startsWith(prefix+'/');
  async function route(req,res,url){
    const fail=(code,error)=>send(res,code,{error});
    const tail=url.pathname.slice(prefix.length);
    if(req.method==='GET'&&!tail)return send(res,200,store.list());
    const [,id,action]=/^\/([a-z][a-z0-9.-]*)\/([a-z.-]+)$/.exec(tail)??[];
    const p=store.get(id);
    if(req.method==='GET'&&action==='entry.mjs'){
      if(!p?.enabled||p.hash!==url.searchParams.get('v'))return fail(404,'插件未启用或已更新');
      if(!p.builtin&&req.headers['sec-fetch-dest']!=='worker')return fail(403,'用户插件只能由独立 Worker 加载');
      res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin',
        'Content-Security-Policy':"default-src 'none'; script-src 'none'; connect-src 'none'; worker-src 'none'; frame-ancestors 'none'"});
      res.end(p.builtin?p.source:workerSource(p.source));
      return;
    }
    if(req.method!=='POST'||req.headers.origin!=='http://'+req.headers.host)return fail(403,'请从当前工作台管理插件');
    if(tail==='/install'){
      if(req.headers['content-type']!=='application/zip')return fail(415,'需要 ZIP 插件包');
      return send(res,201,store.install(await upload(req)));
    }
    if(!p)return fail(404,'未找到插件');
    if(['enable','disable','uninstall'].includes(action)){
      if(req.headers['content-type']!=='application/json')return fail(415,'需要 JSON');
      const input=await body(req,1024);
      return send(res,200,store.change(id,action,input?.hash));
    }
    if(!p.enabled||!p.builtin||!p.handle)return fail(404,'插件服务不可用');
    send(res,200,await p.handle({action,req,url,body,revision}));
  }
  return {matches,route};
}
