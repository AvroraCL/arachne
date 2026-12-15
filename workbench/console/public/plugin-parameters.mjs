import {pluginLabel,pluginMessage} from './plugin-buttons.mjs';

function parameter(key,spec,required){
  const row=document.createElement('label'),label=document.createElement('span');
  const input=document.createElement(spec.enum?'select':'input');
  label.textContent=pluginMessage(spec.description)||key;
  input.name=key;
  input.setAttribute('aria-label',label.textContent);
  row.append(label,input);
  const hasDefault=Object.hasOwn(spec,'default');
  input.required=required;
  if(spec.enum){
    const choices=spec.enum.filter(value=>{
      if(spec.type==='string')return value.length>=(spec.minLength??0)&&value.length<=(spec.maxLength??4096);
      if(spec.type==='boolean')return true;
      return value>=(spec.minimum??-Infinity)&&value<=(spec.maximum??Infinity);
    });
    if(!hasDefault)input.add(new Option('请选择',''));
    for(const value of choices){
      const text=typeof value==='boolean'?(value?'是':'否'):pluginLabel(value);
      input.add(new Option(text,String(value),false,value===spec.default));
    }
    // Read the original scalar, preserving numeric and boolean enum types.
    return {key,row,read:()=>choices[input.selectedIndex-(hasDefault?0:1)]};
  }
  if(spec.type==='boolean'){
    input.type='checkbox';input.required=false;input.checked=spec.default??false;
    return {key,row,read:()=>(required||hasDefault||input.checked)?input.checked:undefined};
  }
  if(spec.type==='string'){
    input.type='text';
    input.minLength=spec.minLength??0;
    input.maxLength=spec.maxLength??4096;
  }else{
    const integer=spec.type==='integer';
    input.type='number';input.step=integer?'1':'any';
    if(spec.minimum!==undefined)input.min=integer?Math.ceil(spec.minimum):spec.minimum;
    if(spec.maximum!==undefined)input.max=integer?Math.floor(spec.maximum):spec.maximum;
  }
  input.value=spec.default??'';
  return {key,row,read(){
    if(input.value==='')return hasDefault?spec.default:undefined;
    return spec.type==='string'?input.value:input.valueAsNumber;
  }};
}

export async function chooseParameters(plugin,signal){
  signal.throwIfAborted();
  const {commands}=plugin;
  const first=commands[0],properties=Object.entries(first.inputSchema.properties);
  if(commands.length===1&&properties.every(([,rule])=>Object.hasOwn(rule,'default'))){
    return {command:plugin.id+'.'+first.id,params:Object.fromEntries(properties.map(([key,rule])=>[key,rule.default]))};
  }
  if(document.getElementById('plugin-parameters'))throw Error('请先完成当前操作');
  const dialog=document.createElement('dialog');
  dialog.id='plugin-parameters';dialog.className='workbench-picker';
  dialog.setAttribute('aria-labelledby','plugin-parameters-title');
  // Only the host supplies markup. All manifest strings go into text or values.
  dialog.innerHTML='<header><h2 id="plugin-parameters-title"></h2></header>'+
    '<form id="plugin-parameters-form" autocomplete="off">'+
    '<label data-command><span>操作</span><select aria-label="操作"></select></label>'+
    '<div data-fields></div><div role="status" hidden>此操作的复合参数需要通过 CLI 填写</div></form>'+
    '<footer><button type="button" data-cancel>取消</button>'+
    '<button type="submit" form="plugin-parameters-form" data-run>运行</button></footer>';
  const get=q=>dialog.querySelector(q);
  const select=get('select'),fields=get('[data-fields]'),run=get('[data-run]');
  get('h2').textContent=pluginLabel(plugin.name);
  get('[data-command]').hidden=commands.length===1;
  for(const command of commands)select.add(new Option(pluginMessage(command.description)||command.id,command.id));
  let inputs,result;
  function render(){
    const schema=commands[select.selectedIndex].inputSchema;
    const rules=Object.entries(schema.properties);
    run.disabled=rules.some(([,spec])=>spec.type==='object'||spec.type==='array');
    get('[role=status]').hidden=!run.disabled;
    inputs=run.disabled?[]:rules.map(([key,spec])=>parameter(key,spec,schema.required?.includes(key)??false));
    fields.replaceChildren(...inputs.map(field=>field.row));
  }
  select.onchange=render;
  get('form').onsubmit=event=>{
    event.preventDefault();
    if(run.disabled)return;
    const params={};
    for(const field of inputs){
      const value=field.read();
      if(value!==undefined)params[field.key]=value;
    }
    result={command:plugin.id+'.'+select.value,params};
    dialog.close();
  };
  const cancel=()=>dialog.close();
  get('[data-cancel]').onclick=cancel;
  render();
  const closed=new Promise(resolve=>{dialog.onclose=resolve;});
  signal.addEventListener('abort',cancel,{once:true});
  document.body.append(dialog);
  try{
    dialog.showModal();
    await closed;
    signal.throwIfAborted();
    return result;
  }finally{
    signal.removeEventListener('abort',cancel);
    dialog.remove();
  }
}
