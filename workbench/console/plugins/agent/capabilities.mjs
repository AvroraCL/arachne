import {capabilities as hostCapabilities} from '../compatibility.mjs';
import {APP_VERSION} from '../../public/app-version.mjs';
import path from 'node:path';
import {protocol,hashObject,errorInfo} from './protocol.mjs';
import {readRecord,writeRecord} from './storage.mjs';
import suggestions from '../blender/operator-index.json' with {type:'json'};

// This is a derived index, never authority for loading code or granting access.
// Loading the catalog must not launch a local Python or Blender process.
export function capabilities({repo,plugins,online}){
  const root=path.dirname(repo.paths.jobs);
  const file=path.join(root,'capabilities.json');
  let latest,building=Promise.resolve();
  try{latest=readRecord(root,'capabilities');}catch{}
  async function build(detail){
    const {plugins:entries,errors}=plugins.uiList();
    const items=await Promise.all(entries.map(async p=>{
      const kind=p.kind??(p.builtin?'trusted':'zip');
      let commands=[],error;
      try{commands=await plugins.definitions(p);}catch(e){error=errorInfo(e);}
      const info={...p,kind,commands,ui_only:commands.length===0,executable:online&&p.enabled&&commands.length>0,
        usage:'arachne plugin describe '+p.id+' --json',source_command:'arachne plugin source '+p.id+' --json'};
      if(error)info.error=error;
      if(kind==='blender'){
        const old=Array.isArray(latest?.plugins)?latest.plugins.find(it=>it.id===p.id&&it.hash===p.hash):null;
        if(detail?.id===p.id&&detail.hash===p.hash&&detail.blender){
          const {status,operators,blenderVersion}=detail.blender;
          info.introspection={status,blender_version:blenderVersion,
            operators:operators.map(({id,name,supported})=>({id,name,supported}))};
        }else if(Array.isArray(old?.introspection?.operators)&&
          old.introspection.operators.every(o=>typeof o?.id==='string'&&typeof o.supported==='boolean'))
          info.introspection=old.introspection;
        // Suggestions speed up discovery only. Actual parameters and eligibility
        // are rechecked against the selected, enabled module before execution.
        const pinned=suggestions[p.id];
        if(!p.requires_review){
          if(info.introspection)info.operator_index=info.introspection.operators.filter(o=>o.supported)
            .map(o=>({id:o.id,name:typeof o.name==='string'?o.name:o.id}));
          else if(pinned?.hash===p.hash)info.operator_index=pinned.operators;
        }
        if(!plugins.blenderConfigured||info.introspection&&!info.introspection.operators.some(o=>o.supported))
          info.executable=false;
      }
      return info;
    }));
    items.sort((a,b)=>a.id.localeCompare(b.id));
    const record={protocol,online,host:{version:APP_VERSION,platform:process.platform+'-'+process.arch,capabilities:hostCapabilities},plugins:items,errors,blender_configured:plugins.blenderConfigured,blender_runtime:plugins.blenderProvider};
    const catalog_id=hashObject(record);
    const updated_at=latest?.catalog_id===catalog_id?latest.updated_at:new Date().toISOString();
    latest={...record,catalog_id,updated_at};
    writeRecord(root,'capabilities',latest);
    return latest;
  }
  function sync(detail){
    const yieldIndex=building.then(()=>build(detail));
    building=yieldIndex.catch(()=>{});
    return yieldIndex;
  }
  return {sync,file,get:()=>latest};
}
