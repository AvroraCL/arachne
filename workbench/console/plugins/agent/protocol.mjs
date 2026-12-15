import {createHash} from 'node:crypto';

export const protocol='arachne.plugins/2';
export const firstListHint='可以按需求通过网络搜索技能获取工作所需的插件。若需要下载插件，向用户提问获取批准';
export const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
export const sha=value=>createHash('sha256').update(value).digest('hex');
export const validHash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
export function problem(code,message,status=400,extra={}){
  return Object.assign(Error(message),{code,status,...extra});
}
export function check(ok,message='无效的插件参数',field){
  if(!ok)throw problem('invalid_input',message,400,field?{field}:{});
}
export function errorInfo(e){
  const code=typeof e?.code==='string'&&/^[a-z][a-z0-9_]{1,62}$/.test(e.code)?e.code:
    e?.status===409?'conflict':e?.status===404?'not_found':'execution_failed';
  const result={code,message:String(e?.message??'插件执行失败').slice(0,1600),
    retryable:Boolean(e?.retryable??['busy','service_unavailable'].includes(code))};
  for(const key of ['field','expected','actual','job_id','currentRevision','reason','choices','shared','dependency']){
    if(e?.[key]!==undefined)result[key]=e[key];
  }
  return result;
}
export function keysOnly(input,keys){
  check(object(input),'需要 JSON 对象');
  for(const key of Object.keys(input))check(keys.includes(key),'未知字段 '+key,key);
}
export function canonical(value){
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(object(value))return '{'+Object.keys(value).filter(k=>value[k]!==undefined).sort()
    .map(k=>JSON.stringify(k)+':'+canonical(value[k])).join(',')+'}';
  return JSON.stringify(value);
}
export const hashObject=v=>sha(canonical(v));

export function checkProject(input,doc){
  if(!doc||doc.id!==input.project)throw problem('project_missing','请核对工程 ID',404);
  if(input.if_revision!==doc.revision)throw problem('revision_mismatch','工程修订已变化，请重新生成计划',409,
    {field:'if_revision',expected:input.if_revision,actual:doc.revision});
}
export function validateProject(input){
  check(typeof input.project==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(input.project),'项目 ID 无效','project');
  check(Number.isSafeInteger(input.if_revision)&&input.if_revision>=0,'需要非负整数 if_revision','if_revision');
}
export const projectProperties={project:{type:'string',maxLength:100},if_revision:{type:'integer',minimum:0}};
export const receiptSchema={type:'object',required:['job_id','status','terminal','artifacts_published','project_changed','verified'],
  properties:{job_id:{type:'string'},status:{type:'string',enum:['checking','queued','running','cancelling','publishing',
    'committing','succeeded','failed','interrupted','cancelled','verification_failed']},terminal:{type:'boolean'},
    artifacts_published:{type:'boolean'},project_changed:{type:['boolean','null']},verified:{type:['boolean','null']},
    artifacts:{type:'array',items:{type:'object',required:['path','size','sha256']}},error:{type:'object'}}};

const types=new Set(['integer','number','boolean','string','object','array']);
const safeKey=k=>typeof k==='string'&&/^[a-zA-Z][\w-]{0,63}$/.test(k)&&!['constructor','prototype'].includes(k);
function validType(type,v){
  return type==='object'?object(v):type==='array'?Array.isArray(v):type==='integer'?Number.isSafeInteger(v):
    type==='number'?Number.isFinite(v):type===typeof v;
}

// A deliberately small, bounded JSON Schema subset. No remote references,
// expression evaluation, user regular expressions or implicit conversions.
function validateSchema(schema,depth=0){
  check(depth<=5&&object(schema)&&types.has(schema.type),'命令参数类型无效');
  const fields=['type','description'];
  if(schema.type==='object')fields.push('properties','required','additionalProperties');
  else if(schema.type==='array')fields.push('items','maxItems','minItems');
  else{
    fields.push('enum','default');
    if(schema.type==='string')fields.push('minLength','maxLength');
    if(['integer','number'].includes(schema.type))fields.push('minimum','maximum');
  }
  keysOnly(schema,fields);
  if(schema.description!==undefined)check(typeof schema.description==='string'&&schema.description.length<=256);
  if(schema.type==='object'){
    check(schema.additionalProperties===false&&object(schema.properties),'对象需要 properties 和 additionalProperties=false');
    const keys=Object.keys(schema.properties);
    check(keys.length<=48&&keys.every(safeKey),'无效的参数名');
    const required=schema.required??[];
    check(Array.isArray(required)&&required.every(k=>keys.includes(k))&&new Set(required).size===required.length);
    for(const sub of Object.values(schema.properties))validateSchema(sub,depth+1);
  }else if(schema.type==='array')validateSchema(schema.items,depth+1);
  for(const [min,max] of [['minimum','maximum'],['minLength','maxLength'],['minItems','maxItems']]){
    for(const key of [min,max])if(key in schema)check(min==='minimum'?Number.isFinite(schema[key]):
      Number.isSafeInteger(schema[key])&&schema[key]>=0&&schema[key]<=65536);
    if(min in schema&&max in schema)check(schema[min]<=schema[max]);
  }
  if('enum' in schema)check(Array.isArray(schema.enum)&&schema.enum.length>0&&schema.enum.length<=128&&
    schema.enum.every(v=>validType(schema.type,v)),'枚举值不匹配');
  if('default' in schema)validateValue(schema,schema.default);
}
export function validateCommands(commands){
  check(Array.isArray(commands)&&commands.length>=1&&commands.length<=16,'插件 API 2 需要 1 至 16 个命令');
  const ids=new Set();
  for(const command of commands){
    keysOnly(command,['id','description','inputSchema']);
    check(typeof command.id==='string'&&/^[a-z][a-z0-9_-]{0,47}$/.test(command.id)&&!ids.has(command.id),'命令 ID 无效或重复');
    ids.add(command.id);
    check(typeof command.description==='string'&&command.description.trim()&&command.description.length<=256,'缺少命令说明');
    check(command.inputSchema?.type==='object','命令需要对象输入');
    validateSchema(command.inputSchema);
  }
  return commands;
}
export function validateValue(spec,input,field='params'){
  check(validType(spec.type,input),'参数类型错误 '+field,field);
  if(spec.enum)check(spec.enum.includes(input),'不支持的选项 '+field,field);
  if(spec.type==='object'){
    keysOnly(input,Object.keys(spec.properties));
    const output={};
    for(const [key,sub] of Object.entries(spec.properties)){
      const name=field+'.'+key;
      if(Object.hasOwn(input,key))output[key]=validateValue(sub,input[key],name);
      else if('default' in sub)output[key]=sub.default;
      else check(!spec.required?.includes(key),'缺少参数 '+name,name);
    }
    return output;
  }
  if(spec.type==='array'){
    check(input.length>=(spec.minItems??0)&&input.length<=(spec.maxItems??512),'数组长度越界 '+field,field);
    return input.map((element,index)=>validateValue(spec.items,element,field+'.'+index));
  }
  if(spec.type==='string')check(input.length>=(spec.minLength??0)&&input.length<=(spec.maxLength??4096),'文字长度越界 '+field,field);
  if(typeof input==='number')check(input>=(spec.minimum??-Infinity)&&input<=(spec.maximum??Infinity),'数值越界 '+field,field);
  return input;
}
