import {layoutMarking,convertMarkingUnits} from './uv-selection-geometry.mjs';
import {markingLayer,markKinds,markAnchors,markLimit,markControls,axisSpan,markEdits,
  defaultMark,formatMeasure,pixelSize,markRequest,markingTargets,sameRegion} from './marking-layer.mjs';
import {createMarkingPreview} from './marking-preview.mjs';
import {workspaceIcons as icons} from './workspace-icons.mjs';
import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';

const stylesKey='arachne-mark-styles-1';
const svg={
  plate:'M3 4H17L21 8V16H7L3 12Z',frame:'M3 4H17L21 8V16H7L3 12Z M5 6V11L8 14H19V9L16 6Z',
  bands:'M2 16L7 4H10L5 16Z M8 16L13 4H16L11 16Z M14 16L19 4H22L17 16Z',
  chevron:'M2 4H7L12 10L7 16H2L7 10Z M12 4H17L22 10L17 16H12L17 10Z',
  ellipse:'M3 10A9 6 0 1 0 21 10A9 6 0 1 0 3 10Z',
  ring:'M5 10A7 7 0 1 0 19 10A7 7 0 1 0 5 10Z M8 10A4 4 0 1 0 16 10A4 4 0 1 0 8 10Z',
  arrow:'M2 8H13V3L22 10L13 17V12H2Z',
  ticks:'M2 4H4V16H2Z M6.5 9H8.5V16H6.5Z M11 7H13V16H11Z M15.5 9H17.5V16H15.5Z M20 4H22V16H20Z'
};
const btn=(key,label,icon)=>`<button type="button" data-${key} title="${label}" aria-label="${label}">${icons[icon]}</button>`;
const number=(name,label,min='',max='',step='.1')=>`<label class="mk-number"><span>${label}</span><input name="${name}"
  aria-label="${label}" type="number" data-scrub-number min="${min}" max="${max}" step="${step}" autocomplete="off"></label>`;
const names=['左上','上中','右上','左中','居中','右中','左下','下中','右下'];
const pairs={w:['size',0],h:['size',1],x:['offset',0],y:['offset',1]};
const press=(control,active)=>control.setAttribute('aria-pressed',String(!!active));
const html=`<form novalidate>
  <header>
    ${icons.marking}<h2 id="marking-title">参数化图形</h2><span class="mk-slot"></span>
    <div class="mk-styles">
      <select name="stylePreset" aria-label="套用图形样式"></select>${btn('store','保存当前样式到这台设备','star')}
      ${btn('forget','删除这个本机样式','trash')}
    </div>
    ${btn('close','关闭','close')}
  </header>
  <div class="mk-columns">
    <div class="mk-work">
      <nav aria-label="图形预览">
        <div class="mk-switch">
          <button type="button" data-view="model">模型</button>
          <button type="button" data-view="uv">UV 贴图</button>
          <button type="button" data-view="flat">正视</button>
        </div>
        <span class="mk-stretch"></span>
        <button type="button" data-detail title="加载 4K 贴图底图" aria-pressed="false">4K</button>
        ${btn('guides','辅助线','grid')}${btn('frame','聚焦当前区域 · F','focus')}${btn('fit','适应全部 · Home','fit')}
      </nav>
      <div class="mk-stage">
        <canvas tabindex="0" aria-label="图形画布"></canvas><div class="mk-model" hidden></div>
        <span class="mk-pending" role="status" hidden></span>
        <span class="mk-hint"></span>
      </div>
      <div class="mk-targets">
        <div class="mk-pick">
          <select name="island" aria-label="选择 UV 岛"></select>
          <button type="button" data-append title="开启后单击可追加或移除区域，也可以按住 Shift">${icons.plus}多选</button>
          <div class="mk-mirror">
            <button type="button" data-mirror title="按三维位置、朝向和尺寸找到对侧，自动镜像图形">对侧</button>
            <select name="axis" aria-label="镜像轴" title="关于模型原点镜像">
              <option value="x">X</option><option value="y">Y</option><option value="z">Z</option>
            </select>
          </div>
          <button type="button" data-all title="使用整个 4K 贴图，按像素排版">全图</button>
        </div>
        <div class="mk-chips" role="group" aria-label="目标区域"></div>
        <div class="mk-readout"><span data-panel></span><span data-coverage></span></div>
      </div>
    </div>
    <div class="mk-settings">
      <section>
        <div class="mk-name">
          <input name="title" aria-label="图形图层名称" maxlength="100" autocomplete="off" placeholder="图层名称">
          <label title="图形颜色"><input type="color" name="ink" aria-label="图形颜色"><output data-hex></output></label>
        </div>
        <div class="mk-kinds" role="group" aria-label="图形类型">
          ${Object.entries(markKinds).map(([id,label])=>`<button type="button" data-kind="${id}"><svg viewBox="0 0 24 20" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="${svg[id]}"/></svg>${label}</button>`).join('')}
        </div>
      </section>
      <section>
        <div class="mk-group"><strong>尺寸</strong><div class="mk-switch" aria-label="图形单位">
          <button type="button" data-unit="%" title="相对于可印面，未测得时按贴图">%</button>
          <button type="button" data-unit="mm">毫米</button>
          <button type="button" data-unit="px" title="4096 × 4096 原始 UV 像素">像素</button>
        </div>${btn('reset','恢复当前图形的推荐尺寸和布局','refresh')}</div>
        <div class="mk-row">${number('w','宽度',0)}${btn('chain','锁定宽高比','chainOff')}${number('h','高度',0)}</div>
        <div class="mk-row" data-options="plate frame">
          ${number('cut','切角',0)}
          <button type="button" data-round title="切换圆角">圆角</button>
          <div class="mk-corners" role="group" aria-label="作用角">
            ${['左上','右上','右下','左下'].map((n,i)=>`<button type="button" data-corner="${i}" title="${n}角" aria-label="${n}角"><i></i></button>`).join('')}
          </div>
        </div>
        <div class="mk-row" data-options="frame ring">${number('line','线宽',0)}</div>
        <div class="mk-row" data-options="bands ticks chevron">${number('count','数量',1,64,1)}${number('gap','间距',0)}</div>
        <div class="mk-row" data-options="bands">${number('slant','倾角 °',-75,75,1)}${number('ratio','首条倍数',.1,10)}</div>
        <div class="mk-row" data-options="ticks">${number('majorEvery','主刻度间隔',2,255,1)}</div>
      </section>
      <section>
        <div class="mk-group"><strong>对齐与变换</strong>
          <button type="button" data-flip="X" title="水平镜像当前区域">${icons.mirrorView}水平</button>
          <button type="button" data-flip="Y" title="垂直镜像当前区域">${icons.mirrorView}垂直</button>
        </div>
        <div class="mk-transform">
          <div class="mk-anchor" role="group" aria-label="对齐位置">
            ${markAnchors.map((key,i)=>`<button type="button" data-align="${key}" title="${names[i]}" aria-label="${names[i]}"><i></i></button>`).join('')}
          </div>
          <div class="mk-shift">${number('x','水平偏移')}${number('y','垂直偏移')}</div>
        </div>
        <div class="mk-row">${number('margin','最小边距',0)}${number('rotate','旋转 °',-360,360,1)}</div>
      </section>
      <div class="mk-size-info" aria-live="polite"></div>
    </div>
  </div>
  <footer>
    ${btn('recipe','导出配方 · 用于命令行 draw --from','download')}
    <output role="status" aria-live="polite"></output>
    <button type="button" data-cancel>取消</button><button type="submit" class="primary">创建图形</button>
  </footer>
</form>`;
const issueLabel={overlap:'UV 重叠',partial:'UV 有留空',nonuniform:'表面弯曲或比例不一',shear:'表面倾斜',degenerate:'UV 退化',no_model:'无 GLB 标尺'};
const styleList=()=>{
  try{
    const list=JSON.parse(localStorage.getItem(stylesKey)||'[]');
    if(Array.isArray(list))return list.filter(v=>v&&typeof v.title==='string'&&Object.hasOwn(markKinds,v.mark?.kind)
      &&Array.isArray(v.mark.size)&&/^#[0-9a-f]{6}$/i.test(v.color)).slice(0,32);
  }catch{}
  return [];
};

export function showMarkingDialog({project,slot,layer,regions=[],foreground,parentId,api,onSaved}){
  if(document.querySelector('dialog.mk-dialog[open]'))return;
  const doc=project.document,origin=project.origin(),primary=slot===doc.source.material;
  const stack=(primary?doc.paint:doc.paint.textureSets?.[slot])?.layers??[];
  const editing=markingLayer(layer,doc.paint,slot),glb=doc.source.format==='glb';
  if(layer&&!editing)throw Error('此图层不支持参数化图形编辑');
  if(editing?.blocked)throw Error(editing.blocked);
  const controller=new AbortController(),{signal}=controller;
  const dialog=document.createElement('dialog');
  dialog.className='mk-dialog';
  dialog.setAttribute('aria-labelledby','marking-title');
  dialog.innerHTML=html;
  const one=s=>dialog.querySelector(s),all=s=>[...dialog.querySelectorAll(s)];
  const form=one('form'),field=key=>form.elements.namedItem(key);
  const title=field('title'),ink=field('ink'),chooser=field('island'),library=field('stylePreset');
  const status=one('footer output'),apply=one('[type=submit]'),readout=one('.mk-size-info');
  const notify=(value,error=false)=>{status.textContent=value||'';status.classList.toggle('mk-error',error);};
  const problem=e=>notify(e.message||String(e),true);
  one('.mk-slot').textContent=slot;
  if(layer)one('h2').textContent=editing.convert?'转换为参数化图形':'编辑参数化图形';
  press(one('[data-guides]'),true);
  if(editing)regions=[editing.region];
  if(!regions.length&&!glb)regions=[[0,0,1,1]];
  let mark=structuredClone(editing?.request?.mark??(editing?.convert?{kind:'plate',size:[100,100]}:defaultMark('plate')));
  let auto=!layer,additive=false,aspect=false,writing=false,loading=false,current=0,measureSerial=0;
  let targets=[],islands=[],edits=[],savedStyles=styleList(),usedStyle=null;
  const currentTarget=()=>targets[current];
  const newName=()=>markKinds[mark.kind]+' · 参数化图形';
  title.value=layer?.name??newName();
  ink.value=layer?.values?.color??foreground??'#f5823a';
  ink.disabled=!!layer&&(!layer.channels?.color||!!layer.maps?.color||!!layer.documentMaps?.color);
  one('[data-append]').hidden=!!layer;
  one('.mk-mirror').hidden=!!layer||!glb;
  const available=64-stack.length;
  const max=layer?1:Math.min(markLimit,available);
  const canAdd=()=>!layer&&targets.length<max;
  const endpoint='/api/projects/'+doc.id+'/paint/uv-panels';
  const measurements=(frames,limit=0,mirror)=>api(endpoint,{revision:origin.revision,slot,regions:frames,limit,mirror},signal);
  const close=()=>{if(!writing)dialog.close();};
  dialog.oncancel=e=>{e.preventDefault();close();};
  dialog.onclose=()=>{controller.abort();dialog.remove();};
  one('[data-close]').onclick=close;
  one('[data-cancel]').onclick=close;
  // Modal shortcuts must never dispatch a command to the editor underneath.
  dialog.addEventListener('keydown',e=>{
    if(!['Tab','Escape'].includes(e.key))e.stopPropagation();
    if(e.key==='Enter'&&e.target.matches('input')&&!e.isComposing){
      e.preventDefault();e.target.blur();
    }
  });

  function feedStyles(){
    const previous=usedStyle;
    library.replaceChildren(new Option('套用样式',''));
    const add=(label,styles,prefix)=>{
      if(!styles.length)return;
      const group=document.createElement('optgroup');group.label=label;
      for(const [i,s] of styles.entries())group.append(new Option(s.title,prefix+i));
      library.append(group);
    };
    add('本机收藏',savedStyles,'local:');add('当前纹理集',styles,'layer:');
    if(previous!==null)library.value='local:'+previous;
    one('[data-forget]').hidden=previous===null;
    syncSelectMenu(library);
  }
  const styles=stack.flatMap(l=>{
    const meta=l.maskStrokes?.[0]?.marking;
    return meta&&l.kind==='fill'?[{mark:meta.mark,color:l.values?.color,title:l.name}]:[];
  });
  function store(style){
    const items=style?[style,...savedStyles.filter(s=>s.title!==style.title)].slice(0,32):
      savedStyles.filter((_,i)=>i!==usedStyle);
    try{localStorage.setItem(stylesKey,JSON.stringify(items));}
    catch{notify('无法写入本机收藏，请检查可用存储空间',true);return;}
    savedStyles=items;usedStyle=style?0:null;feedStyles();
    notify(style?'已收藏「'+style.title+'」':'已删除收藏');
  }
  one('[data-store]').onclick=()=>store({title:title.value.trim(),color:ink.value,mark:targetMark(currentTarget())});
  one('[data-forget]').onclick=()=>store(null);
  library.onchange=()=>{
    const [type,id]=library.value.split(':');
    usedStyle=type==='local'?Number(id):null;
    one('[data-forget]').hidden=usedStyle===null;
    const style=(type==='local'?savedStyles:styles)[id];
    if(!style)return;
    mark=structuredClone(style.mark);auto=false;
    if(!layer)title.value=style.title;
    if(!ink.disabled&&style.color)ink.value=style.color;
    for(const target of targets)delete target.flips;
    refresh();
  };
  function targetMark(t){
    const style={...mark};
    for(const key of ['flipX','flipY'])if(t?.reflection?.[key])style[key]=!style[key];
    return {...style,...t?.flips};
  }
  function shape(kind,reset=false){
    const rename=!layer&&title.value===newName(),base=currentTarget(),unit=mark.unit??'%';
    const fresh=defaultMark(kind,base);
    if(!reset){
      for(const key of ['align','margin','offset','rotate','flipX','flipY'])if(key in mark)fresh[key]=mark[key];
    }
    const prior=mark;
    mark=fresh;
    if(base&&unit!=='%'&&(unit!=='mm'||base.mm)){
      mark=convertMarkingUnits(markRequest(base,fresh),unit);
      if(!reset)for(const key of ['margin','offset'])if(key in prior)mark[key]=prior[key];
    }
    if(reset)for(const t of targets)delete t.flips;
    auto=!base;
    if(rename)title.value=newName();
    refresh();
  }
  function updateFields(){
    const shown=markControls(targetMark(currentTarget()),currentTarget());
    for(const el of all('[data-kind]'))press(el,el.dataset.kind===mark.kind);
    for(const el of all('[data-align]'))press(el,el.dataset.align===shown.align);
    for(const el of all('[data-corner]'))press(el,shown.corners[el.dataset.corner]);
    for(const el of all('[data-flip]'))press(el,shown['flip'+el.dataset.flip]);
    for(const el of all('[data-unit]')){
      press(el,el.dataset.unit===shown.unit);
      el.disabled=el.dataset.unit==='mm'&&(!targets.length||targets.some(t=>!t.mm));
      if(el.dataset.unit==='mm')el.title=el.disabled?'请先选择可测量的平面':'按模型毫米数排版';
    }
    press(one('[data-round]'),shown.round);
    press(one('[data-chain]'),aspect);
    one('[data-chain]').innerHTML=aspect?icons.chain:icons.chainOff;
    for(const el of all('[data-options]'))el.hidden=!el.dataset.options.split(' ').includes(mark.kind);
    for(const el of all('input[type=number]')){
      const pair=pairs[el.name],value=pair?shown[pair[0]][pair[1]]:shown[el.name];
      if(value==null||el===document.activeElement)continue;
      const displayed=formatMeasure(value,4);
      if(el.value!==displayed)el.value=displayed;
    }
    one('[data-hex]').textContent=ink.value.toUpperCase();
    one('[data-hex]').parentElement.style.setProperty('--ink',ink.value);
  }

  function removeTarget(i){
    // A pending measurement includes a snapshot of the old list. Ignore
    // its reply if a user has since removed one of those targets.
    if(loading){measureSerial++;loading=false;}
    targets.splice(i,1);
    if(i<=current)current=Math.max(0,current-1);
    syncChips();refresh();
  }
  function syncChips(){
    const chips=one('.mk-chips');chips.replaceChildren();
    if(!targets.length){
      chips.textContent=loading?'正在读取 UV 岛…':'在模型上点选，或在 UV 贴图里框选一块区域';
      return;
    }
    for(const [i,t] of targets.entries()){
      const chip=document.createElement('span'),select=document.createElement('button');
      chip.className='mk-chip';select.type='button';
      select.textContent=(targets.length>1?i+1+'  ':'')+t.label;
      select.title=select.textContent;
      press(select,i===current);
      select.onclick=()=>{current=i;syncChips();refresh();};
      chip.append(select);
      if(targets.length>1){
        const remove=document.createElement('button');remove.type='button';remove.innerHTML=icons.close;
        remove.setAttribute('aria-label','移除 '+t.label);
        remove.onclick=()=>removeTarget(i);
        chip.append(remove);
      }
      chips.append(chip);
    }
    const selected=chips.children[current];
    chips.scrollLeft=selected.offsetLeft-(chips.clientWidth-selected.offsetWidth)/2;
  }
  function refresh(note=''){
    const target=currentTarget(),label=title.value.trim();
    let invalid=loading?'正在测量可印面…':'';
    edits=[];
    if(!loading){
      for(const [i,t] of targets.entries()){
        t.plan=null;
        try{t.plan=layoutMarking(markRequest(t,targetMark(t)));}
        catch(error){invalid||=(targets.length>1?'区域 '+(i+1)+' · ':'')+error.message;}
      }
      if(!label||label.length>100)invalid='图层名称需要 1–100 个字符';
      if(!layer&&(!available||targets.length>available))invalid='当前纹理集还可创建 '+available+' 层';
      if(!invalid&&targets.length)edits=markEdits({targets,title:label,color:ink.value,parentId,layer,convert:editing?.convert});
    }
    const plan=target?.plan,measured=plan?plan.unit==='mm':target?.mm;
    one('[data-panel]').textContent=target?(measured?'可印面  ':'UV 区域  ')+
      (measured?target.mm:target.px).map(v=>formatMeasure(v)).join(' × ')+(measured?' mm':' px'):'';
    one('[data-coverage]').textContent=plan?'覆盖  '+formatMeasure(plan.coverage)+'%':'';
    const size=plan?plan.size.map(v=>formatMeasure(v)).join(' × ')+' '+plan.unit:'';
    const description=target?.surface&&measured?'已避开折边，按实际表面校正':
      measured?'已按模型尺寸校正':target&&mark.unit!=='px'?(issueLabel[target.reason]||'无法测量')+'，按 UV 比例排版':'按 4K 贴图像素排版';
    readout.textContent=target?(size?size+'  ·  ':'')+description:'选择区域后显示可用尺寸';
    const mirror=one('[data-mirror]');
    mirror.disabled=loading||!target?.mm||!canAdd()||mark.unit==='px';
    mirror.title=mark.unit==='px'?'对侧配对请用毫米或百分比':'按三维位置、朝向和尺寸找到对侧，自动镜像图形';
    one('[data-recipe]').disabled=one('[data-store]').disabled=!edits.length;
    apply.disabled=writing||!edits.length;
    apply.textContent=writing?'正在写入…':layer?editing.convert?'替换并转换':'应用更改':targets.length>1?'创建 '+targets.length+' 个图形':'创建图形';
    const prompt=editing?.convert?'应用将替换原来的单个 UV 选区，可撤销':
      layer&&layer.maskStrokes.length>1?'仅修改底图，保留后续笔触':
      layer&&(layer.visible===false||layer.maskEnabled===false)?'原图层或蒙版已隐藏':
      targets.some(t=>t.shared>1)?'共用 UV 的区域只创建一个图形，重叠处会同时着色':
      targets.length>1?'共享尺寸和样式，镜像仅作用于当前区域':'';
    notify(invalid||note||prompt,!!invalid&&!loading);
    updateFields();
    preview.update({islands,targets,current,edits,color:ink.value,previewKey:JSON.stringify(edits)});
  }
  function modify(key,value){
    auto=false;mark={...mark,[key]:value};refresh();
  }
  for(const el of all('[data-kind]'))el.onclick=()=>shape(el.dataset.kind);
  for(const el of all('[data-align]'))el.onclick=()=>{mark.offset=[0,0];modify('align',el.dataset.align);};
  for(const el of all('[data-flip]'))el.onclick=()=>{
    const t=currentTarget(),key='flip'+el.dataset.flip;
    if(t)t.flips={...t.flips,[key]:!targetMark(t)[key]};
    else mark[key]=!mark[key];
    auto=false;refresh();
  };
  for(const el of all('[data-corner]'))el.onclick=()=>{
    const corners=mark.corners?.slice()??[true,true,true,true],i=Number(el.dataset.corner);
    corners[i]=!corners[i];modify('corners',corners);
  };
  one('[data-round]').onclick=()=>modify('round',!mark.round);
  one('[data-chain]').onclick=()=>{aspect=!aspect;updateFields();};
  one('[data-reset]').onclick=()=>shape(mark.kind,true);
  for(const el of all('[data-unit]'))el.onclick=()=>{
    if((mark.unit??'%')===el.dataset.unit)return;
    const target=currentTarget()??{region:[0,0,1,1]};
    try{
      if(!target.mm&&mark.unit==='mm'){
        mark=defaultMark(mark.kind,target);
      }
      const switched=convertMarkingUnits({...markRequest(target,mark),mm:target.mm},el.dataset.unit);
      mark=switched;auto=false;refresh();
    }catch(error){problem(error);}
  };
  for(const el of all('input[type=number]')){
    const change=()=>{
      let n=el.valueAsNumber;
      if(!Number.isFinite(n)){apply.disabled=true;notify('请填写数字',true);return;}
      const pair=pairs[el.name];
      if(!pair){modify(el.name,n);return;}
      const [key,i]=pair,value=(mark[key]??[0,0]).slice();
      if(aspect&&key==='size'&&value[i]>0)value[1-i]*=n/value[i];
      value[i]=n;modify(key,value);
    };
    el.oninput=change;el.onchange=change;
    el.onblur=()=>{if(!Number.isFinite(el.valueAsNumber))refresh();};
  }
  title.oninput=ink.oninput=ink.onchange=()=>refresh();
  one('[data-append]').onclick=e=>{additive=!additive;press(e.currentTarget,additive);};
  one('[data-all]').onclick=()=>void choose([{region:[0,0,1,1],label:'整张贴图'}]);
  function pick(target,extend){
    if(loading||writing)return;
    const i=targets.findIndex(t=>sameRegion(target.region,t.region));
    const add=!layer&&(extend||additive);
    if(i!==-1){
      if(add){removeTarget(i);return;}
      // Keep the chosen panel's measured transform, automatic reflection
      // and any manual flips when reducing a multi-selection to one panel.
      targets=[targets[i]];current=0;syncChips();refresh();return;
    }
    if(add&&!canAdd()){notify('本次最多可创建 '+max+' 个图形',true);return;}
    if(target.region[2]-target.region[0]<1/4096||target.region[3]-target.region[1]<1/4096){notify('框选范围至少需要 1 个像素',true);return;}
    if(add)void choose([...targets,target]);
    else void choose([{...target,flips:currentTarget()?.flips}]);
  }
  chooser.onchange=()=>{
    const selected=islands[Number(chooser.value)];
    if(chooser.value!==''&&selected)pick(selected,false);
    chooser.value='';syncSelectMenu(chooser);
  };
  function islandOptions(){
    chooser.replaceChildren(new Option(islands.length?'选择 UV 岛 · '+islands.length:'框选 UV 区域',''));
    chooser.disabled=!islands.length;
    for(const [i,t] of islands.entries()){
      const option=new Option(t.label+'   '+pixelSize(t.region).map(Math.round).join(' × '),String(i));
      option.dataset.search=t.name;chooser.append(option);
    }
    syncSelectMenu(chooser);
  }
  async function choose(next,init=false){
    const ticket=++measureSerial;
    loading=true;refresh();
    let values;
    try{
      if(glb){
        const result=await measurements(next.map(t=>t.region),init?512:0);
        if(signal.aborted||ticket!==measureSerial)return;
        if(init){
          islands=result.islands.map((t,i)=>({...t,label:(doc.paint.objectNames?.[t.name]||t.name||'UV')+' · '+(i+1)}));
          islandOptions();
        }
        values=result.regions;
      }else{
        values=next.map(t=>({region:t.region,px:pixelSize(t.region),reason:'no_model'}));
      }
      targets=next.map((t,i)=>{
        const exact=islands.filter(item=>item.region.every((v,j)=>v===t.region[j]));
        const shared=Math.max(t.shared??1,exact.length);
        const island=exact[0]??islands.find(item=>sameRegion(item.region,t.region));
        const label=shared>1?'共用 UV · '+shared+' 个岛':island?.label||t.label||'选定区域';
        return {...values[i],label,shared,flips:t.flips,reflection:t.reflection};
      });
      current=Math.max(0,targets.length-1);
      if(auto&&targets.length){mark=defaultMark(mark.kind,currentTarget());auto=false;}
      loading=false;syncChips();refresh();
    }catch(error){
      if(signal.aborted||ticket!==measureSerial)return;
      loading=false;syncChips();refresh();problem(error);
    }
  }
  one('[data-mirror]').onclick=async()=>{
    const base=currentTarget();if(!base?.mm||loading||!canAdd())return;
    const axis=field('axis').value,ticket=++measureSerial;
    loading=true;refresh();
    try{
      const {opposite}=await measurements([base.region],0,axis);
      if(signal.aborted||ticket!==measureSerial)return;
      loading=false;
      if(!targets.includes(base)||!canAdd()){refresh();return;}
      if(!opposite){refresh('没有找到关于 '+axis.toUpperCase()+'=0 对称的同材质平面，可按住 Shift 手动追加');return;}
      if(targets.some(t=>sameRegion(opposite.region,t.region))){refresh('对侧已在选择中');return;}
      const style=targetMark(base),reflection={};
      for(const key of ['flipX','flipY'])reflection[key]=(!!style[key]!==!!mark[key])!==opposite[key];
      const island=islands.find(item=>sameRegion(item.region,opposite.region));
      const label=island?.label||doc.paint.objectNames?.[opposite.name]||opposite.name||'对侧';
      targets.push({...opposite,label,reflection});
      syncChips();refresh('已按 '+axis.toUpperCase()+' 轴配对 · 创建后可分别编辑');
    }catch(error){
      if(signal.aborted||ticket!==measureSerial)return;
      loading=false;refresh();problem(error);
    }
  };
  function move(base,delta,constrain){
    const target=currentTarget();
    if(!base){
      if(!target?.plan)return null;
      return {span:axisSpan(mark.unit??'%',target),offset:mark.offset??[0,0],edges:target.plan.edges,panel:target.plan.panel};
    }
    if(constrain)delta[Math.abs(delta[0])>Math.abs(delta[1])?1:0]=0;
    const style=targetMark(target),margin=(mark.margin||0)*(mark.unit&&mark.unit!=='%'?1:Math.min(...base.panel)/100);
    const offset=base.offset.map((value,i)=>{
      const move=Math.min((base.edges[i+2]-margin)/base.panel[i],Math.max((margin-base.edges[i])/base.panel[i],delta[i]));
      return value+move*base.span[i]*(style[i?'flipY':'flipX']?-1:1);
    });
    modify('offset',offset);
  }
  one('[data-recipe]').onclick=()=>{
    if(!edits.length)return;
    const layers=edits.map((edit,i)=>({region:targets[i].region,name:edit.patch?.name??title.value.trim(),color:ink.value,mark:targetMark(targets[i])}));
    const url=URL.createObjectURL(new Blob([JSON.stringify(layers,null,2)+'\n'],{type:'application/json'}));
    const link=document.createElement('a');link.href=url;link.download='Arachne-marks.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),10000);
    notify('已导出独立图层配方 · 材质槽 '+slot);
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    if(writing||loading||!edits.length||apply.disabled)return;
    writing=true;
    const operations=edits.map(edit=>primary?edit:{op:'textureSet',name:slot,edit});
    const before=new Set(stack.map(l=>l.id));
    dialog.querySelector('.mk-columns').inert=true;
    apply.disabled=true;apply.textContent='正在写入…';
    try{
      const result=await project.commands(operations,origin);
      dialog.close();
      if(project.document?.id!==doc.id)return;
      const next=primary?result.paint:result.paint.textureSets[slot];
      const selected=layer??next.layers.findLast(l=>!before.has(l.id));
      if(!selected)return;
      project.selectTextureSet(slot,selected.id);
      if(primary){project.selectLayer(selected.id);onSaved?.(selected.id,selected.parentId);}
    }catch(error){
      dialog.querySelector('.mk-columns').inert=false;
      writing=false;refresh();problem(error);
    }
  };
  document.body.append(dialog);
  feedStyles();islandOptions();
  if(!layer&&glb)enhanceSelectMenu(field('axis'));
  enhanceSelectMenu(library,{menuClass:'mk-presets'});
  enhanceSelectMenu(chooser,{menuClass:'mk-islands'});
  dialog.showModal();
  const preview=createMarkingPreview({root:dialog,project,doc,slot,layer,signal,pick,move,notice:m=>notify(m,true)});
  preview.setView(regions.length?'uv':glb?'model':'uv');
  void choose(markingTargets(regions),true).then(()=>{
    if(signal.aborted)return;
    if(regions.length&&targets.length)preview.setView('flat');
  });
}
