import {catalog} from './catalog.mjs';
import {jobEngine} from './jobs.mjs';
import {protocol,check,keysOnly,problem,object,receiptSchema} from './protocol.mjs';
import {repository} from './storage.mjs';
import {notifications} from './news.mjs';
import {capabilities} from './capabilities.mjs';

const fields={
  news:['ack'],source:['id','hash','offset','limit'],
  list:['available','query'],capabilities:[],context:['project'],describe:['id','operators','operator'],schema:[],enable:['id','hash'],disable:['id','hash'],
  uninstall:['id','hash'],install:['id','hash','zip','manual','approve_download'],plan:['command','input','expected'],run:['plan_id','key'],
  status:['job_id','key'],verify:['job_id','key'],cancel:['job_id','key'],jobs:['project','limit'],
  apply:['job_id','project','if_revision','confirm','key']
};
export function createAgent(options){
  const repo=repository(options.data),online=options.online!==false;
  const closing=new AbortController();
  const plugins=catalog({...options,repo,shutdown:closing.signal});
  let news;
  const index=capabilities({repo,plugins,online});
  const jobs=jobEngine({...options,repo,prepare:plugins.prepare,confirmSource:plugins.confirmSource});
  const ready=plugins.audit().then(async()=>{
    news=notifications(repo,plugins.uiList().plugins,online);
    await Promise.all([index.sync(),jobs.recover()]);
  });
  let mutations=ready;
  function change(input,broadcast=false){
    const work=mutations.then(async()=>{
      closing.signal.throwIfAborted();
      if(input.manual!==undefined)check(typeof input.manual==='boolean','manual 必须为布尔值');
      const channel=!broadcast?'manager':input.manual?'manual-cli':'agent';
      const result=await plugins.change(input,channel);
      if(input.action==='disable'||input.action==='uninstall')jobs.revoke(result.id);
      await index.sync();
      if(input.action==='install'||input.action==='uninstall')news.update(plugins.uiList().plugins);
      if(broadcast)options.onCatalog?.(input.action,result);
      return result;
    });
    mutations=work.catch(()=>{});
    return work;
  }
  function refresh(action,id){
    const work=mutations.then(async()=>{
      closing.signal.throwIfAborted();
      if(id&&['disable','approve','remove','rollback','restore'].includes(action))jobs.revoke('aep.'+id);
      await index.sync();
      news.update(plugins.uiList().plugins);
      options.onCatalog?.(action,{id:id?'aep.'+id:'aep'});
    });
    mutations=work.catch(()=>{});
    return work;
  }
  async function dispatch(req){
    await ready;
    closing.signal.throwIfAborted();
    check(object(req)&&typeof req.action==='string','需要插件请求');
    const {action}=req;
    if(!Object.hasOwn(fields,action))throw problem('unknown_command','不支持该插件命令');
    keysOnly(req,['action','client',...fields[action]]);
    news.validateClient(req.client);
    let value;
    switch(action){
      case 'news':value=news.pending(req.client,req.ack);break;
      case 'source':value=await plugins.source(req);break;
      case 'schema':value={actions:fields,receipt:receiptSchema};break;
      case 'list':value={...await plugins.list(req),catalog_id:index.get().catalog_id,capabilities_path:index.file};break;
      case 'capabilities':value={...index.get(),capabilities_path:index.file};break;
      case 'context':value={context:await plugins.context(req.project)};break;
      case 'describe':
        check((req.operators===undefined||typeof req.operators==='boolean')&&
          (req.operator===undefined||typeof req.operator==='string'&&!req.operators),'请选择一种操作符查询方式');
        value=await plugins.describe(req);
        if(value.blender)await index.sync(value);
        if(req.operators||req.operator!==undefined){
          check(value.blender,'需要已启用的 Blender 插件');
          const list=value.blender.operators;
          const operators=req.operators?list.map(({id,name,supported,reason})=>({id,name,supported,reason})):
            list.filter(item=>item.id===req.operator);
          if(!req.operators&&!operators.length)throw problem('unknown_operator','此插件不包含该操作符',404);
          value={...value,blender:{...value.blender,operators}};
        }
        break;
      case 'install':case 'enable':case 'disable':case 'uninstall':value={plugin:await change(req,true)};break;
      case 'plan':value=await jobs.plan(req);break;
      case 'run':value=await jobs.run(req);break;
      case 'jobs':value=jobs.list(req);break;
      default:value=await jobs[action](req);
    }
    if(!online&&value.terminal===false)value.recovery_required=true;
    return {protocol,action,online,passed:true,...(action==='news'?{}:news.pending(req.client)),...value};
  }
  async function stop(){
    closing.abort(problem('service_unavailable','工作台正在退出',503));
    await Promise.all([jobs.stop(),mutations]);
  }
  return {dispatch,change,refresh,ready,list:plugins.managerList,download:jobs.download,stop};
}
