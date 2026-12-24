// SPDX-License-Identifier: GPL-3.0-only
import {element,field} from './surface-addon.mjs';
import {vehicleMaps,printBLK} from './wt-delivery-plan.mjs';
import {modelData,packPreset,readPreset,validateFleet,checkPlane,fingerprint} from './wt-fleet-files.mjs';
import {downloadTexture} from './texture-output.mjs';
import {activeExtension} from './extension-center.mjs';

export function openFleet(ui,recipe,verifyProtection){
  const {doc,signal}=ui;
  const dialog=element(ui.box,'dialog','','extension-dialog wt-fleet');
  const top=element(dialog,'header','多车型交付');
  const body=element(dialog,'fieldset'),tools=element(body,'div','','wt-toolbar');
  const content=element(body,'div'),note=element(dialog,'pre','从当前导出设置开始，或打开单车 JSON / 多车型预设包。');
  const footer=element(dialog,'footer');
  let preset,files={},index=0,busy=false,result,base,view;
  const enabled=()=>activeExtension('wt-protect');
  function message(text,error=false){note.textContent=text;note.classList.toggle('wt-error',error);}
  async function run(fn){
    if(busy)return;
    busy=body.disabled=footer.inert=true;
    try{await fn();}catch(e){message(e.message,true);}
    finally{busy=body.disabled=footer.inert=false;}
  }
  function button(parent,name,click){
    const b=element(parent,'button',name);
    b.type='button';b.onclick=()=>run(click);return b;
  }
  function picker(parent,name,accept,receive,multiple=false){
    const input=element(parent,'input');
    input.type='file';input.accept=accept;input.multiple=multiple;input.hidden=true;
    input.onchange=()=>{const list=[...input.files];input.value='';if(list.length)run(()=>receive(list));};
    return button(parent,name,()=>input.click());
  }
  function close(){
    if(!busy){dialog.close();dialog.remove();}
  }
  button(top,'×',close);
  dialog.oncancel=e=>{e.preventDefault();close();};
  function load({preset:p,files:sources}){
    const {fleet,...skin}=p.skin;
    const b=validateFleet(doc,{...p,skin,version:1},enabled());
    verifyProtection(skin,b);
    base=b;
    preset={...p,version:2,skin:{...skin,fleet:fleet??{confirmed:false,assets:[],vehicles:[]}}};
    files=sources;index=0;view=null;result=null;
    render();
  }
  button(tools,'使用当前设置',()=>load({preset:recipe(),files:{}}));
  picker(tools,'打开预设','.json,.zip',async ([file])=>load(await readPreset(file,doc,enabled())));
  const add=picker(tools,'添加车型 BLK','.blk',async list=>{
    const vehicles=preset.skin.fleet.vehicles,added=[];
    if(vehicles.length+list.length>24)throw Error('最多添加 24 辆适配车型');
    const seen=new Set([base.name,...vehicles.map(v=>v.id)].map(v=>v.toLowerCase()));
    for(const f of list){
      const id=f.name.replace(/\.blk$/i,'');
      if(f.size>1048576||seen.has(id.toLowerCase()))throw Error('BLK 重复或超过 1 MiB · '+id);
      seen.add(id.toLowerCase());
      const template=await f.text();
      try{vehicleMaps(template);}catch(e){throw Error(id+' · '+e.message+'，请检查原始游戏模板');}
      added.push({id,template,confirmed:false});
    }
    vehicles.push(...added);index=vehicles.length;result=null;render();
  },true);
  add.disabled=true;
  const preview=button(footer,'模型对照',async()=>{
    const {previewFleet}=await import('./wt-fleet-preview.mjs');
    view=await previewFleet(dialog,preset,files,base,index,result,view);
  });
  const save=button(footer,'保存预设包',async()=>{
    const data=await pack();
    downloadTexture(data,base.name+'.preset.zip');
    message('已生成独立预设包。请与原工程一起保存。');
  });
  const submit=button(footer,'导出三维涂装包',async()=>{
    const body=await pack();
    message('正在按当前修订合成、回读并核对各车型，请稍候…');
    const res=await fetch('/api/projects/'+doc.id+'/delivery/fleet?revision='+doc.revision,{
      method:'POST',signal,body,headers:{'X-Arachne-Panel':'wt-skin','Content-Type':'application/zip'}});
    if(!res.ok)throw Error((await res.json()).error||'导出失败');
    const blob=await res.blob();
    await ui.verify();check();
    result=blob;
    const ready=res.headers.get('X-Arachne-Ready')==='true',review=Number(res.headers.get('X-Arachne-Review'));
    downloadTexture(blob,base.name+(ready?'-skins':'-trial')+'.zip');
    message('已导出 '+(preset.skin.fleet.vehicles.length+1)+' 辆 · '+(ready?'待游戏验收':'映射待确认，仅供试导')+
      (review?' · '+review+' 张专用图更新，请复核 N 图、Alpha 与接缝':'')+'。可打开模型对照查看颜色。');
  });
  submit.className='primary';
  preview.disabled=save.disabled=submit.disabled=true;
  function check(){
    const plan=validateFleet(doc,preset,enabled());
    verifyProtection(preset.skin,plan);
    return plan;
  }
  async function pack(){
    await ui.verify();check();
    return packPreset(preset,files);
  }
  async function bind(a,documentId){
    if(!documentId){
      delete a.documentId;delete a.imageSha256;delete a.keepAlpha;
      return;
    }
    const image=doc.paint.imageDocuments[documentId];
    const [w,h]=checkPlane(files[a.sha256+'.dds']);
    if(w!==image.width||h!==image.height)throw Error('需要 '+w+' × '+h+' 的图像文档');
    const res=await fetch('/api/projects/'+doc.id+'/paint/image-export',{method:'POST',signal,
      headers:{'Content-Type':'application/json'},body:JSON.stringify({documentId,revision:doc.revision,pngDepth:8})});
    if(res.status!==200)throw Error('无法核对图像，请重开面板');
    const imageSha256=await fingerprint(await res.arrayBuffer());
    await ui.verify();
    Object.assign(a,{documentId,imageSha256,keepAlpha:!/_n(_dmg)?\.dds$/i.test(a.file)});
  }
  function render(){
    const fleet=preset.skin.fleet,all=[fleet,...fleet.vehicles],v=all[index];
    const mappings=all.map((item,i)=>i?vehicleMaps(item.template).entries:base.maps);
    const refs=new Set(mappings.flat().map(m=>m.to));
    fleet.assets=fleet.assets.filter(a=>refs.has(a.file));
    content.replaceChildren();add.disabled=false;
    const nav=element(content,'div','','wt-toolbar');
    const ids=[base.name,...fleet.vehicles.map(x=>x.id)];
    const list=field(nav,'车型',ids[index],ids);
    list.onchange=()=>{index=list.selectedIndex;render();};
    if(index)button(nav,'移除适配',()=>{fleet.vehicles.splice(index-1,1);index=0;result=null;render();});
    picker(nav,v.model?'更换模型':'参考模型 ZIP','.zip',async ([f])=>{
      const data=await modelData(f),hash=await fingerprint(data);
      files[hash+'.model']=data;v.model=hash;v.confirmed=false;render();
    });
    preview.disabled=!v.model;
    const confirmed=field(content,'已核对完整载具 ID、源名和指令',v.confirmed===true,'checkbox');
    confirmed.onchange=()=>{v.confirmed=confirmed.checked;refresh();};
    const unique=[...new Set(mappings[index].map(e=>e.to))];
    const docs=Object.entries(doc.paint.imageDocuments??{});
    for(const name of unique){
      const row=element(content,'div','','wt-fleet-file');
      const info=element(row,'div'),users=ids.filter((_,i)=>mappings[i].some(m=>m.to===name));
      const title=element(info,'span',name);title.title=name;
      const channels=mappings[index].filter(m=>m.to===name);
      const desc=element(info,'small',(users.length===1?'独立':users.length+' 车共用')+' · '+channels.map(e=>e.type).join(' + '));
      desc.title=users.join('\n')+'\n'+channels.map(e=>e.from+' → '+e.to).join('\n');
      const a=fleet.assets.find(x=>x.file===name);
      if(base.files.includes(name))element(row,'small','主车材质');
      else {
        const source=element(row,'div');
        if(a){
          const select=element(source,'select');
          select.setAttribute('aria-label',name+' 图像文档');
          select.add(new Option('锁定原件',''));
          const [w,h]=checkPlane(files[a.sha256+'.dds']);
          for(const [id,d] of docs)if(d.width===w&&d.height===h)select.add(new Option(d.name,id));
          select.value=a.documentId??'';
          select.onchange=()=>run(async()=>{
            try{await bind(a,select.value);result=null;}finally{render();}
          });
          if(a.documentId){
            const alpha=field(source,'保留原 Alpha',a.keepAlpha===true,'checkbox');
            if(/_n(_dmg)?\.dds$/i.test(name))alpha.parentElement.hidden=true;
            alpha.onchange=()=>{a.keepAlpha=alpha.checked;delete a.imageSha256;result=null;render();};
            if(a.imageSha256){
              button(source,'立即用文档替换',()=>{delete a.imageSha256;result=null;render();});
            }else element(source,'small','按文档重建 · 需复核');
          }
        }
        picker(source,a?'换原件':'选择 DDS','.dds',async ([file])=>{
          if(file.size>86*1024*1024)throw Error('DDS 过大');
          const data=new Uint8Array(await file.arrayBuffer());
          checkPlane(data);
          const sha256=await fingerprint(data);
          files[sha256+'.dds']=data;
          fleet.assets=fleet.assets.filter(x=>x!==a);
          fleet.assets.push({file:name,sha256});
          for(let i=1;i<all.length;i++)if(mappings[i].some(m=>m.to===name))all[i].confirmed=false;
          result=null;render();
        });
      }
      if(index){
        const edit=element(row,'details');
        element(edit,'summary','映射');
        for(const m of channels){
          const input=field(edit,m.from+' · '+m.type,name);
          input.title='填写共用的文件名，或为此车型指定独立 DDS 文件名';
          const options=element(edit,'datalist');
          options.id='target-'+crypto.randomUUID();input.setAttribute('list',options.id);
          for(const file of refs)options.append(new Option(file,file));
          input.onchange=()=>run(()=>{
            const value=input.value.trim();
            input.value=name;
            const template=printBLK(mappings[index].map(map=>map===m?{...map,to:value}:map));
            if(/["\r\n]/.test(value))throw Error('文件名包含无效字符');
            vehicleMaps(template);
            v.template=template;v.confirmed=false;result=null;render();
          });
        }
      }
    }
    refresh();
  }
  function refresh(){
    submit.disabled=save.disabled=true;
    if(!preset.skin.fleet.vehicles.length){message('添加其他车型的 BLK。主车设置已固定，可重新选取。');return;}
    try{
      const p=check();
      save.disabled=submit.disabled=false;
      submit.textContent=p.installReady?'导出游戏包':'导出试用包';
      message([p.vehicles.length+1+' 辆 · '+p.files.length+' 张 DDS · 专用图默认锁定，可绑定文档或立即替换',...p.warnings].join('\n'));
    }catch(e){message(e.message,true);}
  }
  dialog.showModal();
}
