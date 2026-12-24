// Parse only accepted native command arguments and their source files.
// This is presentation metadata, not a new modelling DSL or a GUI-key synthesizer.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const partActions=new Set(['add','transform','material','resize','list','check-materials']);
const projectActions=new Set(['create','save','open']);
const vectorFields=new Set(['size','position','rotation','translate']);
const numberFields=new Set(['bevel','radius','degrees','metallic','roughness']);
const booleans=new Set(['json','make-unique','replace']);
const opt=(a,k)=>a.options[k]?.at(-1);

function commandAt(argv){
  return argv.findIndex((v,i)=>(v==='part'&&partActions.has(argv[i+1]))||
    (v==='project'&&projectActions.has(argv[i+1]))||v==='mesh'||v==='material');
}
function optionsAfter(argv,start){
  const options=Object.create(null);
  for(let i=start;i<argv.length;i++){
    const m=/^--([^=]+)(?:=(.*))?$/.exec(argv[i]);
    if(!m)continue;
    const [,name,inline]=m;
    let value=inline;
    if(value===undefined){
      value=booleans.has(name)||i+1===argv.length||argv[i+1].startsWith('--')?true:argv[++i];
    }
    (options[name]??=[]).push(value);
  }
  return options;
}
function decode(k,v){
  if(vectorFields.has(k)){assert(typeof v==='string','expected vector argument '+k);const a=v.split(',').map(Number);assert(a.length===3&&a.every(Number.isFinite),'invalid vector '+k);return a;}
  if(numberFields.has(k)){assert(typeof v==='string'&&v.trim()&&Number.isFinite(Number(v)),'invalid number '+k);return Number(v);}
  return v;
}
async function sourceJson(dir,file){
  assert(typeof file==='string'&&file.length,'missing source argument');
  const resolved=path.resolve(dir,file);
  assert(resolved.startsWith(dir+path.sep),'outside evidence directory');
  return JSON.parse(await fs.readFile(resolved,'utf8'));
}
function checkParts(parts){
  assert(Array.isArray(parts)&&parts.length,'native --from must contain a nonempty array');
  assert(parts.every(p=>p&&typeof p==='object'&&!Array.isArray(p)&&typeof p.name==='string'&&p.name.trim()&&typeof p.shape==='string'&&p.shape.trim()),'invalid native batch part name/shape');
  assert.equal(new Set(parts.map(p=>p.name)).size,parts.length,'nonunique native batch part name');
  return parts;
}

export async function readNativeOperations(commands,dir){
  const operations=[];
  for(const c of commands){
    const argv=c.argv.map(String),i=commandAt(argv),kind=i<0?'unmapped':argv[i]==='mesh'?'mesh':argv.slice(i,i+2).join(' ');
    const options=optionsAfter(argv,i<0?0:i+(argv[i]==='mesh'?1:2));
    const operation={kind,argv,options,targets:[],parameters:{},parts:[]};
    for(const [k,values] of Object.entries(options)){
      if(k==='name')continue;
      operation.parameters[k]=decode(k,values.at(-1));
    }
    if(kind==='part add'){
      if(opt(operation,'from')){
        operation.source=opt(operation,'from');
        operation.parts=checkParts(await sourceJson(dir,operation.source));
      }else if(opt(operation,'name')&&opt(operation,'shape')){
        // Preserve only supplied fields: never present an assumed GUI default.
        operation.parts=[{name:opt(operation,'name'),shape:opt(operation,'shape')}];
      }
      operation.targets=operation.parts.map(p=>p.name);
    }else if(kind.startsWith('part ')){
      operation.targets=(options.name??[]).map(String);
    }else if(kind==='mesh'&&opt(operation,'request')){
      operation.source=opt(operation,'request');
      const req=await sourceJson(dir,operation.source);
      assert(req&&typeof req==='object'&&!Array.isArray(req),'invalid native mesh request');
      operation.request=req;
      // Query/preview receipts remain factual metadata, not teaching mutations.
      operation.readOnly=req.operation==null||req.preview===true;
      // Node indices are not semantic object names; retain the complete request.
    }
    operations.push(operation);
  }
  return operations;
}

export function partDetails(p){
  const details=[p.name+' · '+p.shape];
  if(p.size)details.push('尺寸 '+p.size.join(' × ')+' m');
  if(p.position)details.push('位置 '+p.position.join(', ')+' m');
  if(p.rotation)details.push('旋转 '+p.rotation.join('°, ')+'°');
  if(p.bevel!=null)details.push('圆角 '+p.bevel+' m');
  if(p.radius!=null)details.push('半径 '+p.radius+' m');
  if(p.material!=null){
    const m=p.material,items=[m.name&&'材质 '+m.name,m.color&&'色 '+m.color,m.metallic!=null&&'金属度 '+m.metallic,m.roughness!=null&&'粗糙度 '+m.roughness].filter(Boolean);
    if(items.length)details.push(items.join(' · '));
  }
  return details;
}
