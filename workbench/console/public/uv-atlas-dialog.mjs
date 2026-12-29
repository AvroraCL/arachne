import {enhanceSelectMenu,syncSelectMenu} from './paint-select.mjs';
import {showAtlasReport} from './uv-atlas-report.mjs';

// On a plain pack every moved chart has the same pixel scale. Summed
// triangle areas include the same stacked corners on both sides.
function layoutArea(layout){
  let total=0;
  for(const {vertices,corners} of layout){
    for(let i=0;i<corners.length;i+=3){
      const [x,y]=vertices[corners[i]],[a,b]=vertices[corners[i+1]],[c,d]=vertices[corners[i+2]];
      total+=Math.abs((a-x)*(d-y)-(b-y)*(c-x));
    }
  }
  return total/2;
}

// Preview a complete texture set including islands held in place. A settings change invalidates Apply until
// that exact preview has returned from the mesh worker.
export function showUVAtlas({method,material,linked=false,size=[4096,4096],request,signal,focus,settings,applied,layout,selection,count,repair,joint=false,originalArea,protectedCharts,set=0,tiles,tileDimensions,paintedTiles=new Map()}){
  const unwrap=method==='unwrap',targeted=joint||repair;
  const tileControls=tiles||paintedTiles.has(1001);
  const title=joint?'联合校正':repair?'校正整岛':unwrap?'自动展开':'自动打包';
  const dialog=document.createElement('dialog');
  dialog.className='paint-form-dialog uv-atlas-dialog';
  dialog.setAttribute('aria-label',title);
  dialog.innerHTML=`<form>
    <header><h2>${title}</h2><span></span></header>
    <div class="uv-atlas-body">
      <div class="uv-atlas-view">
        <canvas width="768" height="768" aria-label="UV 布局预览"></canvas>
        <div class="uv-atlas-report" hidden></div>
      </div>
      <section>
        <strong></strong>
        <p>${joint?'一起校正所选的 '+count+' 个岛并在空隙中排列。未选的岛保持原位。':repair?'在空隙中尽量保留当前岛的贴图面积，其他岛保持原位。':unwrap?'按转角和缝合边切分网格，展开后自动排列。':'在可用空间内排列。需要减少拉伸时，勾选校正岛比例。'}</p>
        ${linked&&!targeted&&(!count||selection)?'<label>处理整个纹理集<input type="checkbox" name="allUV"></label>':''}
        <fieldset>
          ${!linked&&selection&&!targeted?'<label>只处理选中的 '+count+' 个岛<input type="checkbox" name="partial" checked></label>':''}
          ${selection&&!targeted&&!unwrap&&count>1?'<label title="一起排列选中的岛，优先保留原密度。空间不足时一起缩小。">局部互让<input type="checkbox" name="share"></label>':''}
          ${protectedCharts?'<label>保留含固定点的 '+protectedCharts.count+' 个岛<input type="checkbox" name="protect" checked></label>':''}
          ${joint||selection&&!repair&&!unwrap&&count>1?'<label class="uv-recover" hidden title="利用剩余空隙尽量恢复各岛的原始大小，岛间相对密度可能不同">逐岛利用余量<input type="checkbox" name="recover" checked></label>':''}
          ${tiles?'<label>处理瓦片<select name="tile" aria-label="处理瓦片"></select></label>':''}
          ${tileControls?`<label hidden title="将当前瓦片的独立贴图、图层及蒙版转移到新坐标，保留原资产"><span>转移独立贴图</span><input type="checkbox" name="transferTile" checked></label>
              <label hidden><span></span><input type="checkbox" name="confirmTile"></label>`:''}
          ${unwrap?'<label>切分角度 (°)<input name="angle" type="number" min="1" max="85" required></label>':''}
          ${unwrap?'<button type="button" name="lowStretch" title="将切分角度降至最多 48°，关闭整岛比例校正。可能产生更多 UV 岛。">低拉伸预设</button>':''}
          <label>岛间距 (px)<input name="margin" type="number" min="1" max="128" required></label>
          ${targeted?'':'<label title="完整布局比较不同排列，局部打包尝试复用原空位，最多处理 256 个移动岛">紧凑打包<input type="checkbox" name="compact"></label>'}
          <label>允许旋转<input type="checkbox" name="rotate"></label>
          <label title="按三维表面的实际比例，整体校正每个岛的拉伸和倾斜">校正岛比例<input type="checkbox" name="correct"></label>
          <label title="相同的表面面积分配相同的贴图面积">统一纹素密度<input type="checkbox" name="normalize"></label>
          ${unwrap?'':'<label title="空间不足时停止打包，不缩小 UV">保持原尺寸<input type="checkbox" name="keepSize"></label>'}
        </fieldset>
        <output aria-live="polite"></output>
        <p class="uv-atlas-warning"></p>
      </section>
    </div>
    <footer class="paint-form-footer"><span role="alert"></span><button type="button">取消</button><button type="submit">应用</button></footer>
  </form>`;
  document.body.append(dialog);
  dialog.querySelector('strong').textContent=material;
  const form=dialog.querySelector('form'),fields=form.elements,canvas=form.querySelector('canvas');
  function dimensions(current,tile){
    form.querySelector('header span').textContent=(tile?'UDIM '+tile+'　':'')+current.join(' × ');
    const aspect=current[0]/current[1];
    canvas.width=Math.max(1,Math.round(768*Math.min(1,aspect)));
    canvas.height=Math.max(1,Math.round(768*Math.min(1,1/aspect)));
    canvas.style.justifySelf='center';
    canvas.style.width=Math.min(1,aspect)*100+'%';
  }
  dimensions(size);
  if(tiles)enhanceSelectMenu(fields.tile);
  const report=form.querySelector('.uv-atlas-report');
  const help=form.querySelector('.uv-atlas-body section p'),description=help.textContent;
  const output=form.querySelector('output'),error=form.querySelector('[role=alert]');
  const cancel=form.querySelector('footer [type=button]'),apply=form.querySelector('[type=submit]');
  fields.margin.value=settings.margin;fields.rotate.checked=settings.rotate;
  let priorArea;
  if(fields.compact)fields.compact.checked=settings.compact!==false;
  fields.correct.checked=!!settings.correct;
  fields.normalize.checked=!!settings.normalize;
  if(unwrap)fields.angle.value=settings.angle;
  else fields.keepSize.checked=!settings.normalize&&!settings.correct&&!!settings.keepSize;
  if(targeted)for(const key of ['correct','normalize'])fields[key].closest('label').remove();
  if(repair)fields.keepSize.closest('label').remove();
  let ticket=0,timer,writing=false,ready=null;
  // Orthographic projection onto a seed plane stretches by 1 / cos(angle).
  // 48° is the largest integral angle below the inspector's 1.5× threshold.
  let previousCut,changingPreset=false;
  if(unwrap)fields.lowStretch.onclick=()=>{
    changingPreset=true;
    try{
      if(previousCut){
        fields.angle.value=previousCut.angle;fields.correct.checked=previousCut.correct;
        previousCut=null;
      }else{
        previousCut={angle:fields.angle.value,correct:fields.correct.checked};
        fields.angle.value=Math.min(48,Math.max(1,fields.angle.valueAsNumber||48));
        fields.correct.checked=false;
      }
      fields.angle.dispatchEvent(new Event('input',{bubbles:true}));
    }finally{changingPreset=false;}
  };
  let tileScope,frameSettings;
  // The CLI rejects rotations and stretch correction on tangent maps.
  // A normal pack can use a safe temporary configuration instead of
  // opening on an error. Keep the user's choices for other UDIM tiles.
  function lockFrame(active){
    if(active===!!frameSettings)return;
    if(active)frameSettings={rotate:fields.rotate.checked,correct:fields.correct.checked};
    for(const key of ['rotate','correct']){
      fields[key].disabled=active;
      fields[key].checked=active?false:frameSettings[key];
    }
    if(!active)frameSettings=null;
  }
  function chooseTile(op,event){
    const target=event?.target,select=fields.tile,accept=fields.confirmTile;
    const warning=form.querySelector('.uv-atlas-warning');
    const reset=target===fields.partial||target===fields.allUV||target===fields.protect;
    if(tiles&&(!tileScope||reset)){
      tileScope=tiles(op.selection);
      select.replaceChildren(...tileScope.options.map(n=>new Option(String(n),String(n))));
      if(tileScope.outside||tileScope.options.some(n=>n!==1001))
        select.add(new Option('集中至 1001','flatten'));
      select.disabled=select.length===1;
      syncSelectMenu(select);
    }
    if(reset||target===select)fields.transferTile.checked=true;
    if(reset||target===select||target===fields.transferTile)accept.checked=false;
    const flatten=select?.value==='flatten',number=flatten||!tiles?1001:Number(select.value);
    op.tile=number;
    op.size=tileDimensions(number);
    dimensions(op.size,number);
    if(flatten)op.flatten=true;
    else if(tiles&&(tileScope.options.length>1||tileScope.outside))op.selection=tileScope.select(number);
    const independent=!flatten&&paintedTiles.has(number);
    fields.transferTile.closest('label').hidden=!independent;
    if(independent&&fields.transferTile.checked)op.transferTile=true;
    if(!targeted&&!unwrap){
      lockFrame(!!(op.transferTile&&paintedTiles.get(number)?.maps?.normal?.asset));
      op.rotate=fields.rotate.checked;
    }
    const uvOnly=number>1001||flatten;
    const confirm=flatten||(!set&&uvOnly)||independent&&!op.transferTile;
    const label=accept.closest('label');
    label.hidden=!confirm;
    if(confirm)label.querySelector('span').textContent=set?'确认集中至 1001':op.transferTile?
      '确认共享涂装不随动':number===1001&&!flatten?'确认独立贴图不动':'仅改 UV，不转移涂装';
    if(uvOnly&&!set)op.keepPaint=false;
    warning.textContent=flatten?'将处理范围内的岛移至 1001。':'仅处理完全位于 '+number+' 的岛。';
    if(!flatten&&tileScope?.outside)warning.textContent+=tileScope.outside+' 个跨界岛留在原位。';
    if(set)warning.textContent+='仅更改 UV '+(set+1)+'。';
    else if(uvOnly)warning.textContent+=op.transferTile?
      '独立贴图、图层和蒙版会重新采样。共享涂装不动，可能错位。':'贴图、蒙版和笔触留在原处，可能与模型错位。';
    else warning.textContent+=!independent?'涂装随主瓦片内的 UV 调整。':op.transferTile?
      '共享涂装随 UV 调整，独立贴图、图层和蒙版会重新采样。':'独立贴图和蒙版不动，可能错位。';
    return !confirm||accept.checked;
  }
  function update(event){
    if(unwrap){
      if(!changingPreset&&(event?.target===fields.angle||event?.target===fields.correct))previousCut=null;
      fields.lowStretch.textContent=previousCut?'还原切分设置':'低拉伸预设';
      fields.lowStretch.disabled=!previousCut&&fields.angle.validity.valid&&fields.angle.valueAsNumber<=48&&!fields.correct.checked;
    }
    clearTimeout(timer);
    const id=++ticket;
    ready=null;apply.disabled=true;error.textContent='';
    report.hidden=true;report.replaceChildren();
    canvas.style.opacity='.4';
    const warning=form.querySelector('.uv-atlas-warning');
    const partial=targeted||(fields.allUV?!fields.allUV.checked:fields.partial?.checked),protect=!!fields.protect?.checked;
    if(fields.allUV&&!count){
      // An empty synced selection must never become a full-material write.
      form.querySelector('fieldset').disabled=partial;
      if(partial){
        dimensions(size);
        drawAtlas(canvas,null,layout,null,[0,0]);
        canvas.style.opacity='1';
        output.textContent='未选中 UV 岛';
        warning.textContent='请返回选择 UV，或勾选「处理整个纹理集」。后者包含隐藏和未参与编辑的物体。';
        return;
      }
    }
    warning.textContent=(partial||protect?'橙色岛将移动，灰色岛保留原位。':'作用于当前纹理集的全部 UV。')+
      (set?'本次调整仅更改 UV '+(set+1)+'，不转移涂装。':'贴图、蒙版和笔触会随模型表面重新定位。');
    if(!form.checkValidity()){output.textContent='请检查输入范围';return;}
    output.textContent='正在计算布局…';
    const op={type:'uvAtlas',method,material,size,margin:fields.margin.valueAsNumber,rotate:fields.rotate.checked};
    if(partial)op.selection=selection;
    if(repair)op.repair=true;
    if(protect){
      op.selection=protectedCharts.selection(op.selection);
      if(!op.selection.some(ids=>ids.length)){
        canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);
        output.textContent=partial?'选中的岛均含固定点':'全部 UV 岛均含固定点';
        error.textContent='没有可移动的岛。请检查选区或取消保留固定点。';
        return;
      }
    }
    const confirmed=!tileControls||chooseTile(op,event);
    if(fields.allUV)warning.prepend(partial?'仅处理选区涉及的 '+count+' 个完整岛。':'范围包含隐藏和未参与编辑的物体。');
    if(protectedCharts&&!protect)warning.append('本次忽略固定点，重新切缝可能使固定点失效。');
    if(joint){
      if(op.selection.reduce((sum,ids)=>sum+ids.length,0)<2){
        canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);
        output.textContent='剩余可移动岛不足两个';
        error.textContent='请检查选区或固定点。';
        return;
      }
      op.share=true;
      op.keepSize=fields.keepSize.checked;
    }
    if(fields.share){
      const moving=op.selection?.reduce((sum,ids)=>sum+ids.length,0)??0;
      fields.share.disabled=!partial||moving<2;
      if(fields.share.disabled||event?.target===fields.normalize&&fields.normalize.checked)fields.share.checked=false;
      if(fields.share.checked){
        fields.normalize.checked=false;
        op.share=true;
      }
    }
    help.textContent=frameSettings?'保持法线方向，暂不旋转或校正。':
      fields.share?.checked?'只移动选中的岛，优先保留原密度。勾选校正岛比例可减少拉伸。':description;
    if(unwrap)op.angle=fields.angle.valueAsNumber;
    else if(!targeted){
      if(event?.target===fields.keepSize&&fields.keepSize.checked){
        fields.normalize.checked=false;
        if(!op.share)fields.correct.checked=false;
      }
      if(fields.normalize.checked||fields.correct.checked&&!op.share)fields.keepSize.checked=false;
      op.keepSize=fields.keepSize.checked;
    }
    op.normalize=!targeted&&fields.normalize.checked;op.correct=targeted||fields.correct.checked;
    if(fields.compact){
      const hidden=!!op.selection&&(unwrap||op.correct||op.normalize);
      fields.compact.closest('label').hidden=hidden;
      if(!hidden&&fields.compact.checked)op.compact=true;
    }
    if(fields.recover){
      fields.recover.closest('label').hidden=!op.share;
      fields.recover.disabled=!!op.keepSize;
      if(op.share&&!op.keepSize&&fields.recover.checked)op.recover=true;
    }
    timer=setTimeout(async()=>{
      try{
        const result=await request(op,true,protect);
        if(id!==ticket)return;
        const offset=(op.tile??1001)-1001;
        const origin=[offset%10,-Math.floor(offset/10)];
        drawAtlas(canvas,result.coords,layout,op.selection,origin);
        output.textContent=result.fixed?'移动 '+result.count+' 岛，固定 '+result.fixed+' 岛':
          result.count+' 个 UV 岛 · 占用 '+(result.area*100).toFixed(1)+'%';
        if(!result.fixed&&!unwrap&&!op.correct&&!op.normalize){
          priorArea??=layoutArea(layout);
          if(priorArea>0){
            const density=100*Math.sqrt(result.area/priorArea);
            output.append(document.createElement('br'),'像素密度为原来的 '+density.toFixed(1)+'%');
            if(density<99.95)form.querySelector('.uv-atlas-warning').textContent+='勾选保持原尺寸可禁止缩小。';
          }
        }
        if(op.compact&&result.count>256)form.querySelector('.uv-atlas-warning').textContent+='超过 256 个岛，已使用快速排列。';
        if(result.adjusted)output.append(document.createElement('br'),'拉伸 ≥ 1.5 倍的三角面 '+result.adjusted.join(' → '));
        if(unwrap&&result.adjusted?.[1]>result.adjusted?.[0])
          form.querySelector('.uv-atlas-warning').textContent+='高拉伸面增加，建议减小切分角度。';
        if(result.report?.length){
          showAtlasReport(report,result.report,layout,result.coords,canvas,origin);
          if((op.compact||op.share)&&!op.keepSize&&result.report.some(({density:[a,b]})=>b<a)){
            form.querySelector('.uv-atlas-warning').textContent+='部分岛平均密度降低，勾选保持原尺寸可禁止缩小。';
          }
        }
        if(repair&&originalArea>0){
          const percent=Math.round(result.area/originalArea*100);
          output.append(document.createElement('br'),percent<1?'校正后面积不足原来的 1%':'校正后面积约为原来的 '+percent+'%');
          if(percent<100)form.querySelector('.uv-atlas-warning').textContent+='岛面积缩小，贴图细节可能减少。';
        }
        canvas.style.opacity='1';
        if(op.compact&&op.selection&&result.coords.every((points,p)=>{
          const {vertices,corners}=layout[p];
          return points.every(([u,v],i)=>{
            const [x,y]=vertices[corners[i]];
            return Math.fround(u)===x&&Math.fround(v)===y;
          });
        })){
          output.textContent='当前布局已符合间距，无需移动';
          return;
        }
        if(result.tileWarning)form.querySelector('.uv-atlas-warning').textContent+=result.tileWarning;
        if(confirmed){ready={op,protect};apply.disabled=false;}
      }catch(e){if(id===ticket){output.textContent='';error.textContent=e.message;}}
    },120);
  }
  form.oninput=update;
  form.onsubmit=async event=>{
    event.preventDefault();
    if(writing||!ready)return;
    writing=true;apply.disabled=cancel.disabled=form.querySelector('fieldset').disabled=true;
    if(fields.allUV)fields.allUV.disabled=true;
    output.textContent='正在写入 UV…';error.textContent='';
    try{
      const {op,protect}=ready;
      await request(op,false,protect);
      if(signal.aborted)return;
      settings.margin=op.margin;settings.rotate=frameSettings?.rotate??op.rotate;
      if(fields.compact&&!op.selection)settings.compact=fields.compact.checked;
      settings.normalize=op.normalize;settings.correct=frameSettings?.correct??op.correct;
      if(unwrap)settings.angle=op.angle;else settings.keepSize=op.keepSize;
      dialog.close();applied(op.tile);
    }catch(e){
      report.hidden=true;report.replaceChildren();
      writing=false;apply.disabled=cancel.disabled=form.querySelector('fieldset').disabled=false;
      if(fields.allUV)fields.allUV.disabled=false;
      output.textContent='';error.textContent=e.message;
    }
  };
  cancel.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(writing)e.preventDefault();};
  const close=()=>dialog.close();
  signal.addEventListener('abort',close,{once:true});
  dialog.onclose=()=>{
    ticket++;clearTimeout(timer);signal.removeEventListener('abort',close);
    dialog.remove();if(!signal.aborted)focus();
  };
  dialog.showModal();update();
}

function drawAtlas(canvas,parts,layout,selection,[left,top]){
  const g=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
  g.clearRect(0,0,w,h);
  g.strokeStyle='#363636';g.lineWidth=1;g.beginPath();
  for(let i=1;i<16;i++){
    const t=i/16;
    g.moveTo(0,t*h);g.lineTo(w,t*h);g.moveTo(t*w,0);g.lineTo(t*w,h);
  }
  g.stroke();
  const picked=selection?.map(ids=>new Set(ids));
  for(const fixed of picked?[true,false]:[!parts]){
    for(const [k,part] of layout.entries()){
      const coords=parts?.[k];
      const point=i=>coords?coords[i]:part.vertices[part.corners[i]];
      g.beginPath();
      for(let i=0;i<part.corners.length;i+=3){
        if(picked&&picked[k].has(part.islands[i/3])===fixed)continue;
        const [u,v]=point(i);g.moveTo((u-left)*w,(v-top)*h);
        for(let j=1;j<3;j++){const [x,y]=point(i+j);g.lineTo((x-left)*w,(y-top)*h);}
        g.closePath();
      }
      g.fillStyle=fixed?'#373737':'#61472f';g.fill();
      g.strokeStyle=fixed?'#a1a1a198':'#ffb66fab';g.lineWidth=1.3;g.stroke();
    }
  }
}
