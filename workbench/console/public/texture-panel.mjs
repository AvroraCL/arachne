import {textureInk,textureLabel,channelSpecs,paintChannels} from './paint-channels.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {sizeLabel,sizes,tileMap,patchTiles,textureLayout,tileFiles,assetPath} from './texture-layout.mjs';
import {paintTile} from './texture-paint.mjs';
import {viewportBrush} from './texture-viewport-brush.mjs';
import {exportTiles} from './texture-output.mjs';
import {projectDocument} from './material-focus.mjs';
import {mountTexturePlugins} from './texture-plugins.mjs';

export function texturePanel(root,project,bridge){
  const panel=document.createElement('div');
  panel.className='texture-pages';
  panel.innerHTML=`<div class="texture-line"><label>分辨率</label><select aria-label="纹理集分辨率"></select>
    <button type="button" aria-expanded="false">UDIM</button></div>
    <div class="texture-line"><label>通道</label><select aria-label="贴图导出通道"></select><button type="button" data-export>导出贴图</button></div>
    <div class="texture-config" hidden>
      <div class="texture-grid"></div>
      <div class="texture-line"><input aria-label="UDIM 编号" type="number" min="1001" max="1999" step="1">
        <input aria-label="瓦片底色" type="color" value="#808080">
        <button type="button" data-add>设置底色</button><button type="button" data-remove>移除</button></div>
      <input type="file" accept="image/png,image/jpeg,image/webp,.tga" hidden multiple aria-label="导入 UDIM 通道贴图">
      <div class="texture-line"><button type="button" data-import>导入 UDIM 底色</button>
        <button type="button" data-paint>绘制瓦片</button><button type="button" data-clear>清理缓存</button></div>
      <div class="texture-line"><button type="button" data-surface aria-pressed="false" title="拖动笔刷跨瓦片绘制，松开保存，Esc 退出">视口绘制</button>
        <label>直径</label><input type="number" min="1" max="512" required value="24" aria-label="视口画笔直径"><span>px</span></div>
      <small>文件名示例　Shell.1001.png<br>未单独设置的通道沿用材质图层。</small>
    </div>
    <output role="status"></output>`;
  root.prepend(panel);
  const find=q=>panel.querySelector(q),size=find('select'),expand=find('[aria-expanded]'),body=find('.texture-config');
  const grid=find('.texture-grid'),number=find('[type=number]'),color=find('[type=color]'),files=find('[type=file]');
  const channel=find('[aria-label="贴图导出通道"]'),status=find('output'),output=find('[data-export]');
  for(const n of sizes)size.add(new Option(n===512?'512 px':sizeLabel(n)+' ('+n+')',n));
  for(const id of paintChannels)channel.add(new Option(textureLabel(id),id));
  [size,channel].forEach(n=>enhanceSelectMenu(n));
  for(const [key,control] of Object.entries({size,channel,expand,number,color,
      apply:find('[data-add]'),remove:find('[data-remove]'),diameter:find('[aria-label="视口画笔直径"]')}))
    control.dataset.flow='texture.'+key;
  let slot,identity,renderKey,locked=false,abort,dead=false;
  const read=()=>projectDocument(project.document);
  const layout=()=>textureLayout(read(),slot);
  const brush=viewportBrush({bridge,button:find('[data-surface]'),diameter:find('[aria-label="视口画笔直径"]'),status,run,
    read:()=>({doc:read(),slot,channel:channel.value,color:color.value,locked})});
  function select(value,loadColor=true){
    number.value=value;
    const tile=tileMap(layout().tiles.find(t=>t.number===value),channel.value);
    if(loadColor&&tile?.color)color.value=tile.color;
    color.title=channelSpecs[channel.value].type==='scalar'?'灰度值 · 读取红色分量':'当前通道颜色';
    for(const btn of grid.children)btn.setAttribute('aria-pressed',+btn.dataset.number===value);
    find('[data-remove]').disabled=!tile||locked;
    find('[data-remove]').textContent=value===1001?'还原':'移除';
  }
  function sync(name){
    const doc=read();
    panel.hidden=!doc||!name;
    if(panel.hidden){plugins.close();brush.disarm();return;}
    if(slot!==name||identity!==doc.id){
      plugins.close();
      brush.disarm();
      abort?.abort();identity=doc.id;slot=name;number.value='1001';status.textContent='';renderKey='';
    }
    const {size:side,tiles}=layout();
    const key=JSON.stringify([slot,side,tiles,locked,body.hidden,channel.value]);
    if(key===renderKey)return;renderKey=key;
    size.value=side;
    size.querySelector('option[value="8192"]').disabled=doc.source.format!=='glb'||!!doc.source.preservedSurface;
    size.title=side===8192?'原生 8K 导出，实时预览最高 4K':'纹理集分辨率';
    for(const n of panel.querySelectorAll('button,select,input'))n.disabled=locked;
    if(abort)output.disabled=false;
    syncSelectMenu(size);syncSelectMenu(channel);
    const items=tiles.some(t=>t.number===1001)?tiles:[{number:1001},...tiles];
    expand.textContent='UDIM '+items.length+(body.hidden?' ▸':' ▾');
    find('[data-import]').textContent='导入 UDIM '+textureLabel(channel.value);
    find('[data-add]').textContent=channel.value==='color'?'设置底色':'设置值';
    find('[data-remove]').title='清除本瓦片当前通道的覆盖';
    if(body.hidden)return;
    grid.replaceChildren();
    for(const item of items){
      const t={number:item.number,...tileMap(item,channel.value)};
      const b=document.createElement('button');b.type='button';b.dataset.number=t.number;b.disabled=locked;
      const swatch=document.createElement('span');
      if(t.asset)swatch.style.backgroundImage='url("'+assetPath(doc.id,t.asset)+'/preview")';
      else if(t.color)swatch.style.background=t.color;
      else swatch.textContent='栈';
      const index=t.number-1001;
      b.title='U '+index%10+' · V '+Math.floor(index/10);
      b.setAttribute('aria-label','瓦片 '+t.number);
      b.append(swatch,String(t.number));b.onclick=()=>select(t.number);grid.append(b);
    }
    select(+number.value,!locked&&!brush.isEditing());
  }
  async function run(fn){
    if(locked||bridge.busy())return;
    locked=true;status.textContent='';sync(slot);
    try{await fn();return true;}catch(e){status.textContent=e.name==='AbortError'?'已取消':e.message;return false;}
    finally{locked=false;abort=null;output.textContent='导出贴图';if(!dead)sync(slot);}
  }
  async function save(next){
    const doc=read();
    if(!doc||doc.id!==identity)throw Error('请重新打开原工程');
    const layout={...doc.paint.textureLayout,[slot]:next};
    if(next.size===4096&&!next.tiles.length)delete layout[slot];
    await project.commands([{op:'textureLayout',layout:Object.keys(layout).length?layout:null}],project.origin());
  }
  function replace(patches){
    return save(patchTiles(layout(),channel.value,patches));
  }
  channel.onchange=()=>{
    color.value=({normal:'#8080ff',metallic:'#000000',alpha:'#ffffff',ao:'#ffffff',emission:'#000000'})[channel.value]||'#808080';
    status.textContent='';sync(slot);
  };
  size.onchange=()=>{const n=+size.value;run(()=>save({...layout(),size:n}));};
  expand.onclick=()=>{body.hidden=!body.hidden;if(body.hidden)brush.disarm();expand.setAttribute('aria-expanded',String(!body.hidden));sync(slot);};
  number.onchange=()=>select(+number.value);
  find('[data-add]').onclick=()=>run(()=>{
    const n=+number.value;
    if(!number.value||!number.validity.valid)throw Error('请输入 1001 到 1999 的整数');
    const value=textureInk(channel.value,color.value);
    return replace([{number:n,color:value}]);
  });
  find('[data-remove]').onclick=()=>run(()=>{
    return replace([{number:+number.value}]);
  });
  find('[data-paint]').onclick=()=>run(async()=>{
    const n=+number.value;
    if(!number.value||!number.validity.valid)throw Error('请输入 1001 到 1999 的整数');
    if(layout().tiles.length>=100&&!layout().tiles.some(t=>t.number===n))throw Error('最多 100 个瓦片');
    const doc=read(),target=slot,origin=project.origin();
    abort=new AbortController();output.disabled=false;output.textContent='取消';
    status.textContent='正在准备 '+n+'，'+textureLabel(channel.value);
    const file=await paintTile(doc,target,n,channel.value,color.value,abort.signal);
    status.textContent='';
    if(!file)return;
    abort.signal.throwIfAborted();output.disabled=true;
    const [uploaded]=await bridge.importProjectMaps([file],origin);
    if(dead||target!==slot||read()?.id!==doc.id)throw Error('已切换纹理集，未绑定贴图');
    await replace([{number:n,asset:uploaded.id}]);
  });
  find('[data-import]').onclick=()=>files.click();
  files.onchange=()=>{
    const picked=[...files.files];files.value='';if(!picked.length)return;
    run(async()=>{
      const ids=tileFiles(picked),target=slot,owner=identity;
      if(new Set([...layout().tiles.map(t=>t.number),...ids]).size>100)throw Error('最多 100 个瓦片');
      const uploaded=await bridge.importProjectMaps(picked,project.origin());
      if(dead||owner!==identity||target!==slot||read()?.id!==owner)throw Error('已切换纹理集，未绑定贴图');
      if(uploaded.length!==ids.length)throw Error('导入数量不匹配');
      number.value=ids[0];
      await replace(uploaded.map((file,i)=>({number:ids[i],asset:file.id})));
    });
  };
  output.onclick=()=>{
    if(abort){abort.abort();return;}
    run(async()=>{
      abort=new AbortController();output.disabled=false;output.textContent='取消导出';
      await exportTiles(read(),slot,channel.value,abort.signal,text=>status.textContent=text);
      status.textContent='导出完成';window.dispatchEvent(new Event('texture-cache-change'));
    });
  };
  const plugins=mountTexturePlugins(body,{read:()=>dead?null:read(),slot:()=>slot,run,
    busy:()=>locked||bridge.busy()||dead,flush:brush.flush,notice:message=>status.textContent=message});
  find('[data-clear]').onclick=()=>run(async()=>{
    const r=await fetch('/api/texture-cache',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    const result=await r.json();
    if(!r.ok||result.disk)throw Error(result.error||'缓存未完全清理');
    window.dispatchEvent(new Event('texture-cache-change'));
    status.textContent='已清理预览缓存';
  });
  return {sync,isEditing:brush.isEditing,flush:brush.flush,setVisible(value){if(!value)brush.disarm();},
    dispose(){dead=true;plugins.dispose();brush.disarm();abort?.abort();}};
}
