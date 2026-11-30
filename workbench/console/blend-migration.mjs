import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {ROOT,DATA,atomic,forkProject,list,projectDir,read} from './store.mjs';
import {blenderExecutable,blenderScriptArgs} from './blender-runtime.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {installGlbRegistration} from './model-registration.mjs';
import {verifyPaint} from './paint.mjs';
import {registeredViewportModel} from './viewport.mjs';
import {readModelMetadata} from './model-binding.mjs';
import {surfaceBindingKey,validateSurfaceBindings} from './paint-surface-bindings.mjs';
import {legacyHistoryBaseline,rebindLegacyHistory} from './public/uv-selection-geometry.mjs';
import {rebindMigratedPaint} from './stroke-compaction.mjs';

const execute=promisify(execFile),active=new Map();
export const isLegacyPaint=doc=>doc.workflowType==='pbr_paint'&&doc.source.bindingVersion===2&&
  doc.source.format!=='glb'&&path.extname(doc.source.reviewSource).toLowerCase()==='.blend';
const json=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const conflict=doc=>Object.assign(Error('旧工程在迁移期间发生修改，请重新迁移当前修订'),
  {status:409,currentRevision:doc.revision});

function rebind(snapshot,glbMetadata,topology,meta){
  const history={modeling:snapshot.modeling,bindings:snapshot.paint.surfaceBindings};
  if(history.bindings)validateSurfaceBindings(snapshot.paint);
  const next=rebindLegacyHistory({history,oldSha:meta.rawGlbSha256,newSha:meta.source_sha256},glbMetadata,topology);
  if(next.modeling)snapshot.modeling=next.modeling;
  if(next.bindings){
    const bindings=Object.entries(next.bindings).map(([old,state])=>[old,surfaceBindingKey(state),state]);
    snapshot.paint=rebindMigratedPaint(snapshot.paint,bindings);
    validateSurfaceBindings(snapshot.paint);
  }
}

async function migrate(doc,signal){
  await verifyPaint(doc,{signal});
  const {source}=doc,record=await json(path.join(source.cacheRun,'geometry_report.json'));
  const legacyUV=record.uv_before_sha256,sourceSha256=source.files[source.reviewSource];
  if(record.uv_unchanged!==true||!/^[a-f0-9]{64}$/.test(legacyUV)||record.uv_after_sha256!==legacyUV)
    throw Error('旧工程的原 UV 尚未通过登记校验');
  const baselineSha256=legacyHistoryBaseline({modeling:doc.modeling,bindings:doc.paint.surfaceBindings});
  let baseline;
  if(baselineSha256)try{
    const model=registeredViewportModel(doc);
    if(model.sha256===baselineSha256)baseline=model.file;
  }catch{}
  const scratch=await fs.mkdtemp(path.join(DATA,'.blend-migration-'));
  try{
    const converted=path.join(scratch,'converted'),staging=path.join(scratch,'registration');
    const input=path.join(scratch,'blend-input.json'),registration=path.join(scratch,'registration-input.json');
    const settings=await json(path.join(source.cacheRun,'resolved_config.json'));
    atomic(input,{source:source.reviewSource,out:converted,material:source.material,settings});
    try{
      await execute(blenderExecutable(),blenderScriptArgs(path.join(ROOT,'blend_migrate.py'),[input]),
        {cwd:ROOT,windowsHide:true,signal,timeout:10*60_000,maxBuffer:4*1024*1024});
    }catch(error){
      signal.throwIfAborted();
      const lines=(error.stderr||'').trim().split(/\r?\n/);
      const reason=lines.reverse().find(line=>line.startsWith('ValueError: '))?.slice(12);
      throw Error(reason||'旧模型转换失败。请确认本机 Blender 可用，原工程未修改。');
    }
    await fs.mkdir(staging);
    atomic(registration,{input:converted,out:staging,source,sourceSha256,base:doc.paint.base,baselineSha256,baseline});
    try{
      await execute(paintToolsExecutable(),['install-legacy-glb',registration,'--owned'],
        {cwd:ROOT,windowsHide:true,signal,timeout:10*60_000,maxBuffer:256*1024});
    }catch(error){
      signal.throwIfAborted();
      throw Error(error.stderr?.trim().split(/\r?\n/).at(-1)||'无法登记迁移后的模型；原工程未修改');
    }
    const meta=await json(path.join(staging,'metadata.json'));
    const snapshot=structuredClone(doc);
    if(baselineSha256){
      rebind(snapshot,readModelMetadata(path.join(staging,'model.glb')),
        await fs.readFile(path.join(staging,'topology.json')),meta);
    }
    const assets=path.join(scratch,'paint-assets.json');
    const hasAssets=Object.keys(snapshot.paint.assets).length>0;
    if(hasAssets)atomic(assets,{source:path.join(projectDir(doc.id),'assets'),assets:snapshot.paint.assets});
    const current=read(doc.id);
    if(current.revision!==doc.revision)throw conflict(current);
    return await installGlbRegistration(staging,async native=>{
      signal.throwIfAborted();
      snapshot.source=native.source;
      snapshot.migration={version:1,projectId:doc.id,revision:doc.revision,legacyModelSha256:sourceSha256,legacyUvSha256:legacyUV};
      const latest=read(doc.id);
      if(latest.revision!==doc.revision)throw conflict(latest);
      return forkProject(doc.id,snapshot,doc.name.slice(0,94)+' · GLB',hasAssets?async destination=>{
        try{
          await execute(paintToolsExecutable(),['copy-migrated-assets',assets,destination,'--owned'],
            {cwd:ROOT,windowsHide:true,signal,timeout:10*60_000,maxBuffer:256*1024});
        }catch(error){
          signal.throwIfAborted();
          throw Error(error.stderr?.trim().split(/\r?\n/).at(-1)||'无法复制迁移后的涂装素材；原工程未修改');
        }
        signal.throwIfAborted();
        const after=read(doc.id);
        if(after.revision!==doc.revision)throw conflict(after);
      }:undefined);
    });
  }finally{await fs.rm(scratch,{recursive:true,force:true});}
}

export async function migrateBlendProject(doc){
  if(!isLegacyPaint(doc))throw Error('当前工程已经使用原生模型，或没有可迁移的旧模型登记');
  const pending=active.get(doc.id);
  if(pending){
    if(pending.revision===doc.revision)return pending.promise;
    throw Object.assign(Error('旧工程正在迁移，请稍后再试'),{status:409});
  }
  for(const item of list()){
    if(item.workflowType!=='pbr_paint')continue;
    const candidate=read(item.id),previous=candidate.migration;
    if(candidate.source.format==='glb'&&previous?.projectId===doc.id&&previous.revision===doc.revision)
      return candidate;
  }
  const controller=new AbortController();
  const promise=migrate(doc,controller.signal).finally(()=>active.delete(doc.id));
  active.set(doc.id,{controller,revision:doc.revision,promise});
  return promise;
}

export const hasBlendMigrations=()=>active.size>0;
export function stopBlendMigrations(){for(const {controller} of active.values())controller.abort();}
