import {pluginMessage} from './plugin-buttons.mjs';
import {projectDocument} from './material-focus.mjs';

async function request(action,fields,signal){
  const reply=await fetch('/api/plugins/agent',{method:'POST',headers:{'Content-Type':'application/json'},
    signal,body:JSON.stringify({action,...fields})});
  const result=await reply.json();
  if(!reply.ok||result.passed===false)throw Error(result.error?.message||'插件执行失败');
  return result;
}
const wait=()=>new Promise(resolve=>setTimeout(resolve,350));
function parameter(key,spec){
  const row=document.createElement('label'),label=document.createElement('span');
  label.textContent=pluginMessage(spec.title||key);
  const field=document.createElement(spec.enum?'select':'input');
  field.name=key;
  if(spec.enum){
    for(const name of spec.enum)field.add(new Option(pluginMessage(name),name));
    if(spec.default===undefined)field.add(new Option('插件默认值',''),0);
    field.value=spec.default??'';
  }else if(spec.type==='boolean'){
    field.type='checkbox';field.checked=Boolean(spec.default);
  }else if(spec.type==='array'){
    field.value=spec.default?.join(', ')??'';
    field.placeholder=spec.minItems+' 个值，用逗号分隔';
  }else{
    field.type='number';field.step=spec.type==='integer'?1:'any';
    if(spec.minimum!==undefined)field.min=spec.minimum;
    if(spec.maximum!==undefined)field.max=spec.maximum;
    field.value=spec.default??'';
  }
  row.append(label,field);
  const initial=field.value;
  function read(){
    if(!field.reportValidity())throw Error('请检查 '+label.textContent);
    if(spec.type==='boolean')return field.checked===Boolean(spec.default)?undefined:field.checked;
    if(field.value===initial||!field.value.trim())return;
    if(spec.enum)return field.value;
    if(spec.type!=='array')return field.valueAsNumber;
    const values=field.value.split(/[,，]/).map(s=>s.trim());
    const parsed=values.map(v=>spec.items.type==='boolean'?({true:true,false:false})[v]:Number(v));
    if(values.length!==spec.minItems||values.some(s=>!s)||parsed.some(n=>typeof n!=='boolean'&&!Number.isFinite(n)))
      throw Error('请检查 '+label.textContent);
    return parsed;
  }
  return {row,read};
}

export async function openBlenderPlugin(plugin,{project,bridge,signal:parent}){
  const dialog=document.createElement('dialog');
  dialog.id='plugin-blender';dialog.className='workbench-picker';
  dialog.setAttribute('aria-labelledby','plugin-blender-title');
  dialog.innerHTML='<header><h2 id="plugin-blender-title"></h2><button data-close>关闭</button></header>'+
    '<section><fieldset disabled><label><span>操作</span><select data-operator></select></label>'+
    '<label><span>输入</span><select data-source><option value="project">当前工程的副本</option>'+
    '<option value="example">示例场景</option></select></label><div data-params></div></fieldset>'+
    '<div data-output hidden><div data-preview hidden></div><nav></nav></div></section>'+
    '<div role="status">正在读取可用操作</div>'+
    '<footer><button data-cancel hidden>取消任务</button><button data-back hidden>返回</button>'+
    '<button data-apply hidden>应用到工程</button><button data-confirm hidden>确认应用</button>'+
    '<button data-run disabled>运行</button></footer>';
  const get=s=>dialog.querySelector(s),op=get('[data-operator]'),source=get('[data-source]'),params=get('[data-params]');
  const status=get('[role=status]'),fieldset=get('fieldset'),output=get('[data-output]'),preview=get('[data-preview]');
  const run=get('[data-run]'),apply=get('[data-apply]'),confirm=get('[data-confirm]'),cancel=get('[data-cancel]');
  const back=get('[data-back]'),close=get('[data-close]'),nav=get('nav');
  const owner=new AbortController(),signal=AbortSignal.any([owner.signal,parent]);
  let working=false,committing=false,fields={},job,view,writeKey;
  const current=()=>projectDocument(project.document);
  const report=text=>{status.textContent=pluginMessage(text);status.hidden=!status.textContent;};
  const fail=e=>{if(!signal.aborted)report(e.message);};
  const closing=()=>{if(committing||working)return;dialog.close();};
  const done=new Promise(resolve=>{
    dialog.onclose=()=>{owner.abort();view?.abort();dialog.remove();resolve();};
  });
  signal.throwIfAborted();
  signal.addEventListener('abort',()=>dialog.close(),{once:true});
  get('h2').textContent=pluginMessage(plugin.name);
  close.onclick=closing;
  dialog.oncancel=e=>{if(working||committing)e.preventDefault();};
  document.body.append(dialog);dialog.showModal();

  function clear(){
    view?.abort();nav.replaceChildren();
    preview.hidden=output.hidden=apply.hidden=back.hidden=confirm.hidden=true;
    fieldset.hidden=run.hidden=false;
    report('');
  }
  function busy(active){
    working=active;
    close.disabled=fieldset.disabled=run.disabled=active;
  }
  async function showResult(result){
    job=result;
    writeKey=crypto.randomUUID();
    fieldset.hidden=run.hidden=true;
    output.hidden=back.hidden=false;
    const glb=result.artifacts.find(a=>a.path==='result.glb');
    const url=path=>'/api/plugins/jobs/'+result.job_id+'/'+path;
    if(glb){
      view=new AbortController();preview.hidden=false;
      try{
        const {previewModel}=await import('./plugin-model-preview.mjs');
        await previewModel(preview,url(glb.path),AbortSignal.any([signal,view.signal]));
      }catch{preview.hidden=true;}
      signal.throwIfAborted();
      apply.hidden=!result.project||preview.hidden||!result.result.apply?.available;
    }
    for(const file of result.artifacts){
      if(!/^result\.(blend|glb|stl|ply|obj|fbx|dxf|bvh|chan|mdd|pc2)$/.test(file.path))continue;
      const a=document.createElement('a');
      a.download=file.path;a.href=url(file.path);
      a.textContent='下载 '+file.path.slice(7).toUpperCase();nav.append(a);
    }
    const summary=result.result.report?.join('，');
    report(summary||((glb&&preview.hidden)?'预览不可用，请下载查看':''));
  }
  async function execute(){
    if(working||committing)return;
    clear();busy(true);job=null;
    try{
      const input={operator:op.value,params:Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.read()]))};
      if(source.value==='project'){
        const strokes=bridge.materialStrokes;
        if(bridge.busy()||strokes?.editing||strokes?.size&&!await strokes.flush())throw Error('请先完成当前编辑');
        const doc=current();
        if(!doc?.id)throw Error('请先打开工程');
        input.project=doc.id;input.if_revision=doc.revision;
      }
      report('正在检查输入');
      const plan=await request('plan',{command:plugin.id+'.run',input},signal);
      if(plan.hash!==plugin.hash)throw Error('插件已更新，请重新打开');
      const key=crypto.randomUUID();
      job=await request('run',{plan_id:plan.plan_id,key},signal);
      cancel.hidden=false;cancel.disabled=false;
      while(!job.terminal){
        report(job.progress?.message||'正在运行');
        await wait();
        job=await request('status',{key},signal);
      }
      cancel.hidden=true;
      const checked=await request('verify',{key},signal);
      await showResult(checked);
    }catch(e){fail(e);}
    finally{busy(false);cancel.hidden=true;}
  }
  cancel.onclick=async()=>{
    cancel.disabled=true;
    try{await request('cancel',{job_id:job.job_id},signal);}
    catch(e){fail(e);}
  };
  apply.onclick=()=>{
    apply.hidden=true;confirm.hidden=false;
    report('替换当前网格和 UV，并合并建模步骤？');
  };
  confirm.onclick=async()=>{
    if(committing||!job?.project)return;
    committing=close.disabled=confirm.disabled=back.disabled=true;
    try{
      const doc=current();
      if(doc.id!==job.project||doc.revision!==job.revision||bridge.busy())throw Error('工程已变化，请重新运行');
      const glb=job.artifacts.find(a=>a.path==='result.glb');
      const saved=await request('apply',{job_id:job.job_id,project:doc.id,if_revision:doc.revision,
        confirm:glb.sha256,key:writeKey},signal);
      if(!saved.terminal||!saved.project_changed)throw Error('请检查工程更新状态');
      report('已应用');
      confirm.hidden=true;
    }catch(e){fail(e);}
    finally{committing=close.disabled=confirm.disabled=back.disabled=false;}
  };
  back.onclick=clear;run.onclick=execute;
  try{
    const info=await request('describe',{id:plugin.id},signal);
    if(info.hash!==plugin.hash)throw Error('插件已变化，请重新打开');
    const operators=info.blender.operators.filter(item=>item.supported);
    if(!operators.length)throw Error('此插件需要在 Blender 界面中操作');
    for(const item of operators)op.add(new Option(pluginMessage(item.name),item.id));
    op.onchange=()=>{
      const selected=operators.find(item=>item.id===op.value);
      fields=Object.fromEntries(Object.entries(selected.params.properties).map(([k,v])=>[k,parameter(k,v)]));
      params.replaceChildren(...Object.values(fields).map(f=>f.row));
      source.value=current()?.id&&!['metarig','curves','armature'].includes(selected.context?.scene)?'project':'example';
      clear();
    };
    op.onchange();busy(false);
  }catch(e){fail(e);}
  return done;
}
