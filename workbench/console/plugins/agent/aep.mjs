// AEP keeps its own grants, package identity, busy guard and rollback state.
// The common scheduler may inspect or produce a preview. Only the original
// AEP call with a matching revision may commit changes.
import fs from 'node:fs/promises';
import path from 'node:path';
import {nativePolicy} from '../../extension-package.mjs';
import {sourcePage} from './news.mjs';
import {problem,check,hashObject,projectProperties,keysOnly,object} from './protocol.mjs';

const qualified=id=>'aep.'+id;
const digest=p=>p.digest??hashObject(p.manifest);

export function aepCatalog(manager){
  function snapshot(){
    const {api,setup,damaged,sources,plugins}=manager.list(false);
    return {api,setup,damaged,sources,plugins:plugins.map(item=>{
      const {id,manifest}=item;
      return {...item,id:qualified(id),native_id:id,hash:digest(item),kind:'aep',builtin:item.official,
        version:manifest.version,api:manifest.api,name:manifest.name,permissions:manifest.permissions,
        point:manifest.texture?'texture.export':'aep.command',commands:[]};
    })};
  }
  async function source(p,{offset,limit}){
    const entry=manager.get(p.native_id)?.active;
    if(!entry||digest(entry)!==p.hash)throw problem('plugin_changed','请先核对已安装的 AEP 版本',409);
    const m=entry.manifest;
    const file=m.panel??(m.executable?.endsWith('.py')?m.executable:undefined);
    const pkg=await manager.bytes(entry);
    const text=file?Buffer.from(pkg.files[file],'base64').toString('utf8'):JSON.stringify(m,null,2);
    return {...sourcePage(text,{offset,limit}),file:file??'manifest.json'};
  }
  return {snapshot,source};
}

function parameter(field){
  const {type:t,...constraints}=typeof field==='string'?{type:field}:field;
  if(typeof field!=='string')return {...parameter(t),...constraints};
  if(t==='color')return {type:'string',pattern:'^#[0-9a-fA-F]{6}$'};
  if(t==='file')return {type:'object',required:['name','data'],additionalProperties:false,
    properties:{name:{type:'string'},data:{type:'string',contentEncoding:'base64'}}};
  if(t==='array')return {type:t,items:{}};
  return {type:t};
}

export function aepCommands(p){
  return p.manifest.commands.map(c=>{
    const fields=Object.entries(c.parameters??{});
    const params={type:'object',properties:Object.fromEntries(fields.map(([k,v])=>[k,parameter(v)])),
      required:fields.filter(([,v])=>!Object.hasOwn(v,'default')).map(([k])=>k),additionalProperties:false};
    return {id:p.id+'.'+c.id,description:c.label+(c.description?' '+c.description:''),
      execution:'aep-preview',requires:['aep-1'],preview_only:true,
      direct_command:p.native_id+'.'+c.id,
      input_schema:{type:'object',additionalProperties:false,properties:{...projectProperties,params},
        required:['project','if_revision',...(params.required.length?['params']:[])]}};
  });
}

export async function prepareAep(extensions,p,desc,input,signal){
  keysOnly(input,['project','if_revision','params']);
  check(input.params===undefined||object(input.params),'请输入 AEP 命令参数对象');
  const args=input.params??{},name=desc.direct_command.slice(p.native_id.length+1);
  const validated=await nativePolicy({manifest:p.manifest,official:p.official,command:name,args},signal);
  if(validated.args)Object.assign(args,validated.args);
  const request={project:input.project,revision:input.if_revision,command:desc.direct_command,
    args,preview:true,packageDigest:p.digest};
  return {input:{...input,params:args},binding:{digest:p.hash,preview:true},
    summary:{command:desc.direct_command,preview:true,permissions:p.permissions,writes_project:false},
    async run({signal,output}){
      const response=await extensions.preview(request,signal);
      check(response.preview&&!response.committed&&response.revision===input.if_revision,'预览回执无效');
      const {command,inputRevision,revision,preview,previewToken,committed,data,changes}=response;
      // Deliberately omit random execution IDs and elapsed time from the artifact.
      await fs.writeFile(path.join(output,'result.json'),JSON.stringify(
        {command,inputRevision,revision,preview,previewToken,committed,data,changes},null,2),{flag:'wx',signal});
      return {files:['result.json'],preview:true,committed:false,changes:changes?.length??0};
    }};
}
