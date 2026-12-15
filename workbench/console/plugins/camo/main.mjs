// Texture plugin API 1. The workbench owns the document, brush and PNG compositor.

const limit=512*1024**2;
const channels=['color','metallic','roughness','normal'];
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');

function validate(report){
  if(typeof report?.vehicle!=='string'||!report.vehicle||!Array.isArray(report.slots)||!report.slots.length||
      report.slots.some(s=>typeof s?.name!=='string'||!Array.isArray(s.tiles)||
        new Set(s.tiles).size!==s.tiles.length||s.tiles.some(t=>!Number.isInteger(t)||t<1001||t>1999)))
    throw Error('无法识别准备报告');
}

export async function readReport(file){
  if(!file||file.size>64*1024**2)throw Error('请选择不超过 64 MiB 的 prepare-report.json');
  const bytes=await file.arrayBuffer();
  const report=JSON.parse(new TextDecoder().decode(bytes));
  validate(report);
  return {report,hash:hex(await crypto.subtle.digest('SHA-256',bytes))};
}

export function plan(host,source,selection,full){
  const rows=[],taken=new Set(),shared=[];
  for(const [index,s] of source.report.slots.entries()){
    const name=selection[index];
    if(!name)continue;
    if(!s.game_texture||!s.tiles.length)throw Error('材质槽没有游戏贴图绑定或瓦片 · '+s.name);
    if(taken.has(name))throw Error('重复映射纹理集 · '+name);
    taken.add(name);
    const {size,tiles}=host.layout(name);
    if(s.tiles.length>100)throw Error('当前纹理集超过 100 个瓦片 · '+name);
    const numbers=new Set(s.tiles);
    const extra=tiles.filter(t=>!numbers.has(t.number));
    if(extra.length)throw Error(name+' 包含报告之外的瓦片 '+extra.map(x=>x.number).join('、')+'，请核对 UV 和槽名');
    const base=s.tiles.filter(n=>!tiles.find(t=>t.number===n)?.channels.includes('color'));
    if(s.tiles.length>1&&base.length)shared.push(name+' · '+base.join('、'));
    rows.push({index,slot:s.name,source:name,size,tiles:s.tiles});
  }
  if(!rows.length)throw Error('请至少选择一个已绑定的材质槽');
  return {format:'camo-arachne/1',project:host.id,revision:host.revision,vehicle:source.report.vehicle,
    reportSha256:source.hash,channels:full?channels:['color'],rows,shared};
}

// One channel of one slot in memory, plus the already compressed PNG files.
export async function pack(host,job,signal,progress){
  const {Zip,ZipPassThrough}=await import('three/addons/libs/fflate.module.js');
  const chunks=[];
  let error,total=0;
  const zip=new Zip((err,data)=>{if(err)error=err;else{total+=data.length;chunks.push(data);}});
  function check(){
    signal.throwIfAborted();
    host.current();
    if(host.id!==job.project||host.revision!==job.revision)throw Error('工程或修订已变化，请重新导出');
    if(error)throw error;
    if(total>limit)throw Error('超过 512 MiB，请分批勾选材质槽或降低分辨率');
  }
  function add(name,bytes){
    check();
    const entry=new ZipPassThrough(name);
    zip.add(entry);entry.push(bytes,true);
    check();
  }
  add('manifest.json',new TextEncoder().encode(JSON.stringify(job)));
  for(const row of job.rows){
    const layout=host.layout(row.source);
    for(const channel of job.channels){
      let fallback;
      for(const number of row.tiles){
        check();
        progress(row.source+' · '+number+' · '+channel);
        const tile=layout.tiles.find(t=>t.number===number);
        const get=()=>host.png(row.source,number,channel,signal);
        const blob=await (tile?.channels.includes(channel)?get():(fallback??=get()));
        if(blob.size+total>limit)throw Error('超过 512 MiB，请分批选择材质槽或降低分辨率');
        add('s'+row.index+'/'+channel+'.'+number+'.png',new Uint8Array(await blob.arrayBuffer()));
      }
    }
  }
  await host.verify(signal);
  zip.end();check();
  return new Blob(chunks,{type:'application/zip'});
}

async function request(action,params,signal,blob){
  const query=blob?'?'+new URLSearchParams(params):'';
  const response=await fetch('/api/plugins/camo/'+action+query,{method:'POST',signal,
    headers:{'Content-Type':blob?'application/zip':'application/json'},body:blob??JSON.stringify(params)});
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'Camo 请求失败');
  return result;
}

export async function open(host){
  const dialog=document.createElement('dialog');
  dialog.setAttribute('aria-label','Camo Translator');
  dialog.style.cssText='font:14px/1.55 system-ui;color:#edf0f4;background:#22252b;border:1px solid #555e69;border-radius:12px;padding:22px;width:min(560px,85vw);max-height:80vh;overflow:auto;color-scheme:dark';
  dialog.innerHTML='<strong style="font-size:18px">Camo Translator</strong>'+
    '<p data-local hidden><label>本地项目　<select data-project><option value="">从文件读取</option></select></label></p>'+
    '<p data-manual>选择与当前模型配套的 prepare-report.json。请保留原 UV 和材质槽。<br><input type="file" accept=".json"></p>'+
    '<p data-meta></p><div data-rows></div>'+
    '<p><label><input type="checkbox" data-full> 同时导出金属度、粗糙度和法线</label></p>'+
    '<p data-settings hidden><label>DDS 尺寸　<select data-size></select></label>　'+
    '<label data-convention hidden>输入法线　<select data-normal><option value="flip-green">OpenGL</option><option value="keep">DirectX</option></select></label></p>'+
    '<p data-warning style="color:#f7c587;overflow-wrap:anywhere"></p>'+
    '<label data-accept hidden><input type="checkbox"> 确认这些底色瓦片使用共享图层</label>'+
    '<p role="status" style="overflow-wrap:anywhere;white-space:pre-line"></p>'+
    '<div style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap"><button type="button" data-cancel>关闭</button>'+
    '<button type="button" data-build disabled>导出交接包</button><button type="button" data-check hidden>校验并发送</button>'+
    '<button type="button" data-publish hidden>生成 DDS 和 BLK</button></div>';
  const get=q=>dialog.querySelector(q),build=get('[data-build]'),cancel=get('[data-cancel]'),
    warning=get('[data-warning]'),accept=get('[data-accept]'),agree=accept.querySelector('input'),
    status=get('[role=status]'),rows=get('[data-rows]'),pick=get('[type=file]'),full=get('[data-full]'),
    project=get('[data-project]'),size=get('[data-size]'),normal=get('[data-normal]'),
    check=get('[data-check]'),publish=get('[data-publish]');
  for(const n of [512,1024,2048,4096,8192])size.add(new Option(n+' px',n,false,n===4096));
  const lifetime=new AbortController(),life=AbortSignal.any([host.signal,lifetime.signal]);
  let source,job,controls=[],controller,receipt,loading=false;
  const update=()=>{
    job=null;receipt=null;build.disabled=check.disabled=true;publish.hidden=true;
    status.textContent='';warning.textContent='';accept.hidden=true;
    get('[data-settings]').hidden=check.hidden=!project.value;
    get('[data-convention]').hidden=!full.checked;
    if(!source)return;
    try{
      job=plan(host,source,controls.map(c=>c.value),full.checked);
      accept.hidden=!job.shared.length;
      if(job.shared.length)warning.textContent='未独立设置底色，将沿用共享图层。'+job.shared.join(' / ');
      build.disabled=check.disabled=!accept.hidden&&!agree.checked;
    }catch(e){status.textContent=e.message;}
  };
  async function select(){
    if(loading||controller)return;
    const local=project.value;
    get('[data-manual]').hidden=!!local;
    source=null;controls=[];rows.replaceChildren();get('[data-meta]').textContent='';agree.checked=false;update();
    if(!local&&!pick.files.length)return;
    loading=project.disabled=pick.disabled=true;
    try{
      const input=local?await request('report',{project:local},life):await readReport(pick.files[0]);
      life.throwIfAborted();
      validate(input.report);source=input;
      const scale=input.report.scale??input.report.uv2_overlaps?.scale_percent;
      get('[data-meta]').textContent=input.report.vehicle+' · r'+host.revision+(scale?' · '+scale+'%':'')+'　对应的 Arachne 纹理集';
      for(const s of source.report.slots){
        const line=document.createElement('label'),list=document.createElement('select');
        line.style.cssText='display:flex;justify-content:space-between;gap:12px;margin:9px 0;overflow-wrap:anywhere';
        list.style.cssText='max-width:48%;min-width:130px';
        line.append(document.createTextNode(s.name+' · '+s.tiles.length+' 张'),list);
        rows.append(line);controls.push(list);
        list.disabled=!s.game_texture||!s.tiles.length;
        list.add(new Option(list.disabled?'未绑定或空槽':'跳过',''));
        if(!list.disabled)for(const n of host.names)list.add(new Option(n,n));
        if(!list.disabled&&host.names.includes(s.name))list.value=s.name;
        list.onchange=()=>{agree.checked=false;update();};
      }
      update();
    }catch(e){status.textContent=e.message;}
    finally{loading=project.disabled=pick.disabled=false;}
  }
  pick.onchange=project.onchange=select;
  full.onchange=agree.onchange=normal.onchange=size.onchange=update;
  dialog.onclose=()=>{lifetime.abort();dialog.remove();};
  host.signal.addEventListener('abort',()=>dialog.close(),{once:true,signal:lifetime.signal});
  cancel.onclick=()=>controller?controller.abort():dialog.close();
  async function perform(action){
    if(controller||!job||build.disabled||loading)return;
    const snapshot=job,params={project:project.value,source:host.id,revision:host.revision,
      normal:full.checked?normal.value:'flip-green'};
    controller=new AbortController();
    const signal=AbortSignal.any([life,controller.signal]);
    const buttons=[pick,project,size,normal,full,agree,build,check,publish,...controls].filter(x=>!x.disabled);
    buttons.forEach(x=>x.disabled=true);
    const writing=action==='export';
    cancel.disabled=writing;cancel.textContent=writing?'生成中…':'取消';
    dialog.oncancel=e=>{if(writing)e.preventDefault();};
    try{
      const ok=await host.run(async()=>{
        try{
          if(writing){
            await host.verify(signal);
            status.textContent='Camo Translator 正在重投影贴图…';
            const r=await request('export',{...params,package:receipt.package,check_id:receipt.check_id,size:+size.value},signal);
            status.textContent='已生成 '+r.files.join('、')+'\n'+r.skin+'\n冲突 '+r.conflict_pixels+
              ' 像素，缺失 UV2 '+r.missing_uv2_pixels+' 像素，共享原 UV '+r.shared_uv_pixels+' 像素。';
            publish.hidden=true;receipt=null;
            return;
          }
          publish.hidden=true;receipt=null;
          const blob=await pack(host,snapshot,signal,s=>status.textContent=s);
          signal.throwIfAborted();
          if(action==='check'){
            status.textContent='正在校验贴图…';
            receipt=await request('check',params,signal,blob);
            status.textContent=receipt.png_count+' 张 PNG 已校验，交接包已存入 inbox/'+receipt.package+
              (receipt.skipped.length?'\n跳过 '+receipt.skipped.join('、'):'');
            publish.hidden=false;
          }else{
            const key=snapshot.rows.map(x=>x.index).join('-').slice(0,40);
            const name='Camo-r'+snapshot.revision+'-s'+key+'.zip';
            host.download(blob,name);
            status.textContent='已请求下载 '+name+'。保存到工作区的 inbox 目录。';
          }
        }catch(e){status.textContent=e.name==='AbortError'?'已取消':e.message;throw e;}
      });
      if(ok===undefined)status.textContent='工作台忙，请稍后再试';
    }finally{
      controller=null;buttons.forEach(x=>x.disabled=false);
      cancel.disabled=false;cancel.textContent='关闭';dialog.oncancel=null;
    }
  }
  build.onclick=()=>perform('download');
  check.onclick=()=>perform('check');
  publish.onclick=()=>perform('export');
  document.body.append(dialog);dialog.showModal();
  try{
    const local=await request('list',{},life);
    if(local.enabled){
      for(const name of local.projects)project.add(new Option(name,name));
      get('[data-local]').hidden=false;
    }
  }catch(e){
    if(!source&&!life.aborted)status.textContent='本地连接不可用，仍可用文件交接。'+e.message;
  }
}
