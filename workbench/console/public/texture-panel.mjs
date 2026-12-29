import {recipeExport} from './texture-recipes.mjs';
import {pathControls} from './material-path.mjs';
import {textureInk,textureLabel,channelSpecs,paintChannels} from './paint-channels.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {appendStroke,updateStroke} from './texture-layers.mjs';
import {strokeCache} from './texture-stroke-cache.mjs';
import {updateTextureUsage} from './texture-resources.mjs';
import {sizeLabel,sizes,resizeTile,tileMap,patchTiles,textureLayout,tileFiles,assetPath} from './texture-layout.mjs';
import {paintTile} from './texture-paint.mjs';
import {viewportBrush} from './texture-viewport-brush.mjs';
import {exportTiles} from './texture-output.mjs';
import {projectDocument} from './material-focus.mjs';
import {mountTexturePlugins} from './texture-plugins.mjs';
import {createContextActions} from './area-chrome.mjs';

export function texturePanel(root,project,bridge,visit){
  const panel=document.createElement('fieldset');
  panel.className='texture-pages';
  panel.innerHTML=`<div class="texture-line" data-pages="slots resolution udim output"><label>分辨率</label><select aria-label="纹理集分辨率"></select>
    <button type="button" aria-expanded="false">UDIM</button></div>
    <div class="texture-line" data-pages="slots udim output"><label>通道</label><select aria-label="贴图导出通道"></select></div>
    <div class="texture-line texture-actions" data-pages="output"><button type="button" data-export>导出贴图</button><button type="button" data-template title="自定义导出模板">模板</button></div>
    <div class="texture-channel-list" data-pages="channels" hidden></div>
    <div class="texture-line texture-actions" data-pages="slots"><button type="button" data-sphere>材质球</button><button type="button" data-audit>PBR 检查</button><button type="button" data-manage>贴图管理</button></div>
    <div class="texture-config" hidden>
      <div class="texture-grid"></div>
      <div class="texture-tile-tools">
      <div class="texture-line"><input aria-label="UDIM 编号" type="number" min="1001" max="1999" step="1">
        <input aria-label="瓦片底色" type="color" value="#808080">
        <button type="button" data-add>设置底色</button><button type="button" data-remove>移除</button></div>
      <input type="file" accept="image/png,image/jpeg,image/webp,.tga" hidden multiple aria-label="导入 UDIM 通道贴图">
      <div class="texture-line"><button type="button" data-import>导入 UDIM 底色</button>
        <button type="button" data-paint>绘制瓦片</button><button type="button" data-clear>清理缓存</button></div>
      <div class="texture-line"><label>三维笔刷</label><select aria-label="三维笔刷">
        <option value="paint">绘制</option><option value="path">路径材质</option><option value="clone">仿制 (Alt 取样)</option><option value="smear">涂抹</option>
      </select></div>
      <div class="texture-line" data-mask-tool hidden>
        <span></span>
        <button type="button" data-erase aria-pressed="true" title="在模型上隐藏这条笔触的局部">擦除</button>
        <button type="button" data-restore aria-pressed="false" title="在模型上恢复这条笔触的局部">恢复</button>
      </div>
      <div data-path hidden></div>
      <details data-sync hidden><summary>同步修复通道</summary><div></div></details>
      <div class="texture-line"><button type="button" data-surface aria-pressed="false" title="拖动笔刷跨瓦片绘制，松开保存，Esc 退出">视口绘制</button>
        <label>直径</label><input type="number" min="1" max="512" required value="24" aria-label="视口画笔直径" title="在三维视口按 [ 缩小或 ] 放大画笔"><span>px</span></div>
      <div class="texture-line"><label>不透明度 %</label><input type="number" aria-label="视口画笔不透明度" min="1" max="100" required value="100" data-flow="texture.opacity">
        <label data-hardness>硬度 %</label><input type="number" aria-label="视口画笔硬度" min="0" max="100" required value="100" data-flow="texture.hardness" title="Shift + [ 或 ] 调整硬度"></div>
      <div class="texture-line" data-pen><label>笔压</label>
        <select aria-label="视口画笔压感" data-flow="texture.pressure" title="使用设置中的数位笔压力曲线，鼠标不受影响">
          <option value="none">关闭</option><option value="size">直径</option><option value="opacity">不透明度</option><option value="both">直径和不透明度</option>
        </select></div>
      <div data-strokes></div>
      <small>文件名示例　Shell.1001.png<br>未单独设置的通道沿用材质图层。</small>
      </div>
      <div class="texture-line"><label data-tile-label>当前瓦片</label><select aria-label="当前瓦片分辨率"><option value="">跟随纹理集</option></select></div>
    </div>
    <div class="texture-plugin-actions" data-pages="udim output" hidden></div>
    <output role="status"></output>`;
  root.prepend(panel);
  const find=q=>panel.querySelector(q),size=find('select'),expand=find('[aria-expanded]'),body=find('.texture-config');
  const grid=find('.texture-grid'),number=find('[type=number]'),color=find('[type=color]'),files=find('[type=file]');
  const channel=find('[aria-label="贴图导出通道"]'),status=find('output'),output=find('[data-export]');
  for(const n of sizes)size.add(new Option(n===512?'512 px':sizeLabel(n)+' ('+n+')',n));
  let page='slots';
  const tools=find('.texture-tile-tools'),channelList=find('.texture-channel-list');
  for(const id of paintChannels){
    channel.add(new Option(textureLabel(id),id));
    const b=document.createElement('button');
    b.type='button';b.textContent=textureLabel(id);b.dataset.channel=id;
    b.onclick=()=>{
      if(channel.value===id)return;
      channel.value=id;channel.dispatchEvent(new Event('change'));
    };
    channelList.append(b);
  }
  const resolution=find('[aria-label="当前瓦片分辨率"]');
  for(const n of sizes)resolution.add(new Option(n===512?'512 px':sizeLabel(n)+' ('+n+')',n));
  [size,channel,resolution].forEach(n=>enhanceSelectMenu(n));
  for(const [key,control] of Object.entries({size,channel,expand,number,color,
      apply:find('[data-add]'),remove:find('[data-remove]'),diameter:find('[aria-label="视口画笔直径"]')}))
    control.dataset.flow='texture.'+key;
  let slot,identity,renderKey,locked=false,abort,dead=false,strokeMenu;
  // Project history may already have changed a layer's index on the server.
  // Disable the group without rebuilding rows or losing per-button state.
  // A local job manages its own controls, including the cancel action.
  function busyChanged(){
    const writing=bridge.busy();
    panel.disabled=writing&&!locked;
    panel.setAttribute('aria-busy',String(writing||locked));
    if(writing)strokeMenu?.close();
  }
  const read=()=>projectDocument(project.document);
  const layout=()=>textureLayout(read(),slot);
  find('[data-manage]').onclick=async()=>{
    const {manageMaps}=await import('./material-relink-dialog.mjs');
    if(!dead&&read())manageMaps(read(),project.origin(),bridge);
  };
  for(const key of ['sphere','audit'])find('[data-'+key+']').onclick=async()=>{
    const {reviewMaterial}=await import('./material-review.mjs');
    if(!dead&&read())reviewMaterial(read(),slot,key==='audit');
  };
  const tool=find('[aria-label="三维笔刷"]'),syncChannels=find('[data-sync]'),pressure=find('[data-pen] select');
  const opacity=find('[data-flow="texture.opacity"]'),hardness=find('[data-flow="texture.hardness"]');
  tool.dataset.flow='texture.tool';
  enhanceSelectMenu(tool);
  enhanceSelectMenu(pressure);
  for(const id of paintChannels){
    const label=document.createElement('label'),toggle=document.createElement('input');
    toggle.dataset.flow='texture.sync.'+id;
    toggle.setAttribute('aria-label','同步'+textureLabel(id));
    toggle.type='checkbox';toggle.value=id;label.append(toggle,textureLabel(id));
    syncChannels.querySelector('div').append(label);
  }
  const path=find('[data-path]'),settings=pathControls(path);
  const maskTool=find('[data-mask-tool]'),surface=find('[data-surface]');
  const surfaceLabel=surface.textContent,surfaceHint=surface.title;
  let maskTarget,maskChannel;
  function setMaskMode(reveal){
    if(!maskTarget)return;
    // Replace rather than mutate the target. In-flight strokes keep their mode.
    maskTarget={...maskTarget,reveal};
    maskTool.querySelector('[data-erase]').setAttribute('aria-pressed',String(!reveal));
    maskTool.querySelector('[data-restore]').setAttribute('aria-pressed',String(reveal));
  }
  maskTool.querySelector('[data-erase]').onclick=()=>setMaskMode(false);
  maskTool.querySelector('[data-restore]').onclick=()=>setMaskMode(true);
  function brushOptions(){
    const mode=maskTarget?'paint':tool.value;
    maskTool.hidden=!maskTarget;
    tool.closest('.texture-line').hidden=!!maskTarget;
    surface.textContent=maskTarget?'完成':surfaceLabel;
    surface.title=maskTarget?'退出蒙版编辑 (Esc)':surfaceHint;
    path.hidden=mode!=='path';
    find('[data-pen]').hidden=find('[data-hardness]').hidden=hardness.hidden=!path.hidden;
    syncChannels.hidden=mode==='paint';
  }
  function leaveMask(){
    if(!maskTarget)return;
    maskTarget=maskChannel=null;
    panel.querySelector('[data-editing-mask]')?.removeAttribute('data-editing-mask');
    brushOptions();
  }
  tool.onchange=()=>{
    brush.clearSource();
    brushOptions();
    status.textContent=tool.value==='clone'?'按 Alt 单击取样，拖动仿制':'';
  };
  const patches=strokeCache();
  const releasePatches=event=>{if(event.detail?.cleared)patches.clear();};
  updateTextureUsage(patches,{textures:[],sources:[],get images(){return patches.size;}});
  window.addEventListener('texture-cache-change',releasePatches);
  const brush=viewportBrush({bridge,patches,button:surface,diameter:find('[aria-label="视口画笔直径"]'),opacity,hardness,status,run,onDisarm:leaveMask,
    read:()=>({doc:read(),slot,channel:channel.value,color:color.value,locked,maskTarget,mode:maskTarget?'paint':tool.value,
      pressure:pressure.value,pattern:!maskTarget&&tool.value==='path'?settings():null,
      channels:[...new Set([channel.value,...Array.from(syncChannels.querySelectorAll('input:checked'),n=>n.value)])]})});
  function select(value,loadColor=true){
    number.value=value;
    find('[data-tile-label]').textContent='瓦片 '+value;
    const current=layout().tiles.find(t=>t.number===value);
    resolution.value=current?.size??'';
    resolution.querySelector('[value="8192"]').disabled=size.querySelector('[value="8192"]').disabled;
    syncSelectMenu(resolution);
    const rows=find('[data-strokes]');
    strokeMenu?.close();
    rows.replaceChildren();
    const layers=current?.layers?.filter(l=>l.channel===channel.value)??[];
    if(maskTarget){
      const layer=layers[maskTarget.index];
      if(value!==maskTarget.number||maskChannel!==channel.value||layer?.asset!==maskTarget.asset||!layer.visible||!layer.opacity)
        brush.disarm(false);
    }
    layers.forEach((layer,index)=>{
      const row=document.createElement('div');
      row.className='texture-line';
      row.innerHTML=`<label><input type="checkbox" aria-label="显示笔触"><span></span></label>
        <input type="number" min="0" max="100" required aria-label="笔触不透明度">
        <button type="button" data-mask></button><input type="file" hidden accept="image/png,image/jpeg,image/webp">
        <button type="button" data-actions aria-haspopup="menu" aria-label="笔触操作" title="笔触操作">⋯</button>
        <button type="button" data-delete aria-label="删除笔触">×</button>`;
      const [toggle,opacity,pick]=row.querySelectorAll('input'),mask=row.querySelector('[data-mask]');
      const name=({clone:'仿制',smear:'涂抹',paint:'笔触'})[layer.mode]+' '+(index+1);
      row.querySelector('span').textContent=name;
      row.dataset.strokeIndex=index;
      if(maskTarget?.index===index)row.dataset.editingMask='';
      const change=async (patch,revision)=>{
        if(!row.isConnected||panel.hidden||revision!==undefined&&read()?.revision!==revision){
          status.textContent='笔触已变化，请重新选择';return;
        }
        if(maskTarget&&(patch.duplicate||patch.remove||patch.moveTo!==undefined))brush.disarm(false);
        if(await run(async()=>{
          abort=new AbortController();
          await updateStroke(read(),slot,channel.value,value,index,patch,bridge,abort.signal,patches);
        })){
          const target=patch.moveTo??(patch.duplicate?index+1:index);
          rows.querySelector('[data-stroke-index="'+target+'"]')?.scrollIntoView({block:'nearest'});
        }
      };
      const actions=row.querySelector('[data-actions]');
      function open(event){
        event.preventDefault();event.stopPropagation();
        if(locked||bridge.busy()||!row.isConnected)return;
        strokeMenu??=createContextActions('瓦片笔触操作',error=>status.textContent=error.message);
        const revision=read()?.revision,apply=patch=>()=>change(patch,revision);
        strokeMenu.open(event,name,[
          {label:'在视口编辑蒙版',icon:'brush',enabled:layer.visible&&layer.opacity>0,run:()=>{
            if(!row.isConnected||panel.hidden||locked||bridge.busy()||read()?.revision!==revision){
              status.textContent='笔触已变化，请重新选择';return;
            }
            brush.disarm(false);
            maskChannel=channel.value;
            maskTarget={number:value,index,asset:layer.asset,reveal:false};
            maskTool.querySelector('span').textContent=name+' 蒙版';
            row.dataset.editingMask='';
            setMaskMode(false);brushOptions();brush.arm();
            maskTool.scrollIntoView({block:'nearest'});
          }},
          null,
          {label:'上移一层',icon:'moveUp',enabled:index<layers.length-1,run:apply({moveTo:index+1})},
          {label:'下移一层',icon:'moveDown',enabled:index>0,run:apply({moveTo:index-1})},
          {label:'复制笔触',icon:'copy',run:apply({duplicate:true})},
          null,{label:'删除笔触',icon:'trash',run:apply({remove:true})}
        ],event.type==='click'?{anchor:actions}:{});
      }
      actions.onclick=open;
      row.oncontextmenu=event=>{if(event.target!==opacity)open(event);};
      for(const control of row.querySelectorAll('button,input'))control.disabled=locked;
      toggle.checked=layer.visible;toggle.onchange=()=>change({visible:toggle.checked});
      opacity.value=layer.opacity;opacity.onchange=()=>opacity.reportValidity()&&change({opacity:+opacity.value});
      mask.textContent=layer.mask?'移除蒙版':'加蒙版';
      mask.onclick=()=>layer.mask?change({mask:null}):pick.click();
      pick.onchange=()=>pick.files[0]&&change({mask:pick.files[0]});
      row.querySelector('[data-delete]').onclick=()=>change({remove:true});
      rows.prepend(row);
    });
    const tile=tileMap(current,channel.value);
    if(loadColor&&tile?.color)color.value=textureInk(channel.value,tile.color);
    color.title=channelSpecs[channel.value].type==='scalar'?'灰度值 · 读取红色分量':'当前通道颜色';
    for(const btn of grid.children)btn.setAttribute('aria-pressed',+btn.dataset.number===value);
    find('[data-remove]').disabled=!tile||locked;
    find('[data-remove]').textContent=value===1001?'还原':'移除';
  }
  function sync(name){
    busyChanged();
    const doc=read();
    panel.hidden=!doc||!name;
    if(panel.hidden){plugins.close();brush.disarm();return;}
    if(slot!==name||identity!==doc.id){
      plugins.close();
      brush.disarm();
      abort?.abort();identity=doc.id;slot=name;number.value='1001';status.textContent='';renderKey='';
    }
    const {size:side,tiles}=layout();
    const key=JSON.stringify([slot,side,tiles,locked,page,channel.value]);
    if(key===renderKey)return;renderKey=key;
    size.value=side;
    size.querySelector('option[value="8192"]').disabled=doc.source.format!=='glb'||!!doc.source.preservedSurface;
    size.title=side===8192?'原生 8K 导出，实时预览最高 4K':'纹理集分辨率';
    for(const n of panel.querySelectorAll('button,select,input'))n.disabled=locked;
    output.parentElement.hidden=page!=='output'&&!abort;
    if(abort)output.disabled=false;
    syncSelectMenu(size);syncSelectMenu(channel);
    const items=tiles.some(t=>t.number===1001)?tiles:[{number:1001},...tiles];
    expand.textContent='UDIM '+items.length+(page==='udim'?' ▾':' ▸');
    for(const b of channelList.children)b.setAttribute('aria-pressed',String(b.dataset.channel===channel.value));
    find('[data-import]').textContent='导入 UDIM '+textureLabel(channel.value);
    find('[data-add]').textContent=channel.value==='color'?'设置底色':'设置值';
    find('[data-remove]').title='清除本瓦片当前通道的覆盖';
    if(body.hidden)return;
    grid.replaceChildren();
    for(const item of items){
      const t={number:item.number,...tileMap(item,channel.value)};
      const b=document.createElement('button');b.type='button';b.dataset.number=t.number;b.disabled=locked;
      const swatch=document.createElement('span');
      if(t.asset){
        const spec=channelSpecs[channel.value];
        const mode=spec.type==='scalar'?'red':spec.srgb?'color&edge=128':'rgb';
        swatch.style.backgroundImage='url("'+assetPath(doc.id,t.asset)+'/preview?channels='+mode+'")';
      }else if(t.color)swatch.style.background=textureInk(channel.value,t.color);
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
    try{await fn();return true;}catch(e){
      status.textContent=e.name==='AbortError'?'已取消':e.message;
      if(!dead&&e.name!=='AbortError')status.scrollIntoView({block:'nearest'});
      return false;
    }
    finally{locked=false;abort=null;output.textContent='导出贴图';if(!dead)sync(slot);}
  }
  async function save(next){
    const doc=read();
    if(!doc||doc.id!==identity)throw Error('请重新打开原工程');
    const layout={...doc.paint.textureLayout,[slot]:next};
    if(next.size===4096&&!next.tiles.length)delete layout[slot];
    await project.commands([{op:'textureLayout',layout:Object.keys(layout).length?layout:null}],project.origin());
  }
  function canReplace(ids){
    return !layout().tiles.some(t=>ids.includes(t.number)&&t.layers?.some(l=>l.channel===channel.value))
      ||confirm('替换此通道将移除对应瓦片的独立笔触，可撤销。继续吗？');
  }
  function replace(patches){
    if(!canReplace(patches.map(p=>p.number)))return;
    return save(patchTiles(layout(),channel.value,patches));
  }
  channel.onchange=()=>{
    color.value=({normal:'#8080ff',metallic:'#000000',alpha:'#ffffff',ao:'#ffffff',emission:'#000000'})[channel.value]||'#808080';
    status.textContent='';sync(slot);
  };
  resolution.onchange=()=>{
    const n=+number.value,side=+resolution.value;
    run(()=>save(resizeTile(layout(),n,side)));
  };
  size.onchange=()=>{const n=+size.value;run(()=>save({...layout(),size:n}));};
  // Keep one set of live inputs across pages. In particular, the current
  // channel and tile must also be the ones used for painting and export.
  function show(key){
    if(locked)return false;
    strokeMenu?.close();
    if(page==='udim'&&key!=='udim')brush.disarm();
    page=key;
    for(const group of panel.querySelectorAll('[data-pages]'))group.hidden=!group.dataset.pages.split(' ').includes(key);
    body.hidden=key!=='udim'&&key!=='resolution';
    tools.hidden=key!=='udim';
    expand.hidden=key!=='slots'&&key!=='udim';
    expand.setAttribute('aria-expanded',String(key==='udim'));
    if(slot)sync(slot);
    return true;
  }
  expand.onclick=()=> (visit??show)(page==='udim'?'slots':'udim');
  show(page);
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
    abort=new AbortController();output.parentElement.hidden=false;output.disabled=false;output.textContent='取消';
    status.textContent='正在准备 '+n+'，'+textureLabel(channel.value);
    const overlay=await paintTile(doc,target,n,channel.value,color.value,abort.signal);
    status.textContent='';
    if(!overlay)return;
    abort.signal.throwIfAborted();output.disabled=true;
    const batch=[],key=channel.value;
    const edit=await appendStroke(doc,target,key,n,overlay,'paint',batch,abort.signal);
    if(dead||target!==slot||read()?.id!==doc.id)throw Error('已切换纹理集，未绑定贴图');
    await bridge.importProjectMaps(batch,origin,{slot:target,channel:key,edits:[edit]});
  });
  find('[data-import]').onclick=()=>files.click();
  files.onchange=()=>{
    const picked=[...files.files];files.value='';if(!picked.length)return;
    run(async()=>{
      const ids=tileFiles(picked),target=slot,owner=identity;
      if(new Set([...layout().tiles.map(t=>t.number),...ids]).size>100)throw Error('最多 100 个瓦片');
      if(!canReplace(ids))return;
      // Register and bind the entire batch against the same revision.
      await bridge.importProjectMaps(picked,project.origin(),{slot:target,channel:channel.value,tiles:ids});
      if(!dead&&owner===identity&&target===slot&&read()?.id===owner){
        number.value=ids[0];
        grid.querySelector('[data-number="'+ids[0]+'"]')?.scrollIntoView({block:'nearest'});
      }
    });
  };
  find('[data-template]').onclick=()=>recipeExport(read(),slot,read);
  output.onclick=()=>{
    if(abort){abort.abort();return;}
    run(async()=>{
      abort=new AbortController();output.disabled=false;output.textContent='取消导出';
      await exportTiles(read(),slot,channel.value,abort.signal,text=>status.textContent=text);
      status.textContent='导出完成';window.dispatchEvent(new Event('texture-cache-change'));
    });
  };
  const plugins=mountTexturePlugins(find('.texture-plugin-actions'),{read:()=>dead?null:read(),slot:()=>slot,run,
    busy:()=>locked||bridge.busy()||dead,flush:brush.flush,notice:message=>status.textContent=message});
  find('[data-clear]').onclick=()=>run(async()=>{
    const r=await fetch('/api/texture-cache',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
    const result=await r.json();
    if(!r.ok||result.disk)throw Error(result.error||'缓存未完全清理');
    window.dispatchEvent(new CustomEvent('texture-cache-change',{detail:{cleared:true}}));
    status.textContent='已清理预览缓存';
  });
  return {sync,show,busyChanged,isEditing:brush.isEditing,flush:brush.flush,setVisible(value){if(!value){strokeMenu?.close();brush.disarm();}},
    dispose(){
      dead=true;
      window.removeEventListener('texture-cache-change',releasePatches);
      updateTextureUsage(patches,null);patches.clear();
      plugins.dispose();strokeMenu?.dispose();brush.disarm();abort?.abort();
    }};
}
