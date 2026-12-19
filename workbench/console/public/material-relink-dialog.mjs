import {recipeDialog} from './material-recipe-dialog.mjs';
import {materialReferences,matchOriginalNames} from './material-dependencies.mjs';
import {assetPath} from './texture-layout.mjs';

export function manageMaps(doc,origin,bridge){
  const {body,status,show,dialog}=recipeDialog('贴图管理','替换');
  const refs=materialReferences(doc),picked=new Map(),rows=new Map();
  const apply=dialog.querySelector('[type=submit]');
  body.innerHTML=`<small>工程中的材质引用将一起更新，保留原文件，可一次撤销。每批最多 16 张。</small>
    <button type="button">按同名批量匹配</button>
    <input type="file" multiple hidden accept="image/png,image/jpeg,image/webp,.tga" aria-label="批量选择原始贴图">`;
  const bulk=body.querySelector('input');
  const update=(note='')=>{
    for(const [id,{button,label}] of rows){
      button.textContent=picked.has(id)?'取消':'选择';
      label.textContent=picked.has(id)?'→ '+picked.get(id).name:'';
    }
    status.textContent=note+(refs.size?'已选 '+picked.size+' / '+refs.size+' 张':'没有可替换的材质贴图');
    apply.disabled=!picked.size||picked.size>16;
  };
  body.querySelector('button').onclick=()=>bulk.click();
  bulk.onchange=()=>{
    const matches=matchOriginalNames(refs,bulk.files);
    for(const [id,file] of matches)picked.set(id,file);
    const skipped=bulk.files.length-matches.size;
    bulk.value='';
    update(skipped?'名称重复、未匹配或受保护，跳过 '+skipped+' 张。':'');
  };
  for(const {id,asset,uses} of refs.values()){
    const row=document.createElement('div');
    row.className='material-reference';
    row.innerHTML=`<img loading="lazy" width="40" height="40" alt="">
      <details><summary></summary><small></small></details>
      <button type="button">选择</button><input type="file" hidden><small></small>`;
    const button=row.querySelector('button'),file=row.querySelector('input'),label=row.lastChild;
    if(asset)row.querySelector('img').src=assetPath(doc.id,id)+'/preview';
    row.querySelector('summary').textContent=(asset?.name||id)+' ('+uses.length+')';
    row.querySelector('details small').textContent=uses.map(u=>u.location).join('\n');
    const blocked=uses.find(u=>u.blocked)?.blocked;
    if(!asset||blocked){
      button.disabled=true;label.textContent=blocked||'缺少素材';
    }else{
      rows.set(id,{label,button});
      file.accept=bulk.accept;file.setAttribute('aria-label','替换 '+asset.name);
      button.onclick=()=>{if(picked.delete(id))update();else file.click();};
      file.onchange=()=>{
        if(file.files.length)picked.set(id,file.files[0]);
        file.value='';update();
      };
    }
    body.append(row);
  }
  update();
  show(async()=>{
    if(!picked.size||picked.size>16)return false;
    await bridge.importProjectMaps([...picked.values()],origin,{relinks:[...picked.keys()]});
  });
}
