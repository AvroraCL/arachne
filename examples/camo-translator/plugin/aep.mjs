// Preserve AEP 1 command spellings only in the optional Camo profile. The
// service and panel still have one registration, version, digest and switch.
import manifest from './aep.json' with {type:'json'};
import {withTextureContext} from '../../../workbench/console/extension-textures.mjs';

async function execute(command,{args,doc,slots,preview,current,signal,origin,hash}){
  if(command==='camo.textures')return {slots};
  async function call(action,input){
    current();
    const response=await fetch(origin+'/api/plugins/camo/'+action,{method:'POST',signal,redirect:'error',
      headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(input)});
    const value=await response.json();
    if(!response.ok)throw Error(value.error||'调用本地适配器失败');
    current();
    return value;
  }
  if(command==='camo.check'){
    const source=await call('report',{project:args.project});
    return withTextureContext(origin,doc,signal,page=>page.evaluate(async({args,source,preview,hash})=>{
      const {plan,pack}=await import('/api/plugins/camo/entry.mjs?v='+hash);
      const host=window.ctx;
      const job=plan(host,source,args.selection,args.full);
      if(preview)return job;
      if(job.shared.length&&!args.shared)throw Error('请先确认共享图层');
      const blob=await pack(host,job,host.signal,()=>{});
      const query=new URLSearchParams({project:args.project,source:host.id,revision:host.revision,normal:args.normal});
      const response=await fetch('/api/plugins/camo/check?'+query,{method:'POST',body:blob});
      const value=await response.json();
      if(!response.ok)throw Error(value.error);
      return value;
    },{args,source,preview,hash}));
  }
  if(command==='camo.list')return call('list',{});
  if(command==='camo.report')return call('report',args);
  if(command==='camo.export'&&!preview)return call('export',{...args,source:doc.id,revision:doc.revision,check_id:args.check});
  throw Error('请先核对交接包，或用 plugin plan camo.export 预检');
}

export const direct={manifest,execute};
