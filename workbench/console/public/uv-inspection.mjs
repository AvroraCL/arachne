// Keep the worker's triangle order and map hits back to authored polygon IDs.
const tests=[
  ['stretch','拉伸 ≥ 1.5 倍','同一面的最大和最小缩放比例'],
  ['overlap','重叠','有真实面积的交叠，不含共边和点接触'],
  ['outside','超出贴图','超出主贴图或已配置的 UDIM 瓦片'],
  ['crossing','跨瓦片','一个三角面占用多张瓦片，不含仅接触边界的面'],
  ['flat','退化','UV 或模型上的面积为零'],
  ['mirrored','镜像','UV 方向反转，可能是有意镜像']
];
const layers={off:'关闭',stretch:'拉伸',density:'相对密度',minimum:'细节'};
const colors=['#324daf','#3178d7','#28b4ce','#34bf93','#7fc659','#e3c342','#ed852f','#df4436','#b31f46','#c543b0'];

export function classifyUV(mesh,result){
  if(result.stretch.length!==mesh.triangles.length||result.density.length!==mesh.triangles.length)
    throw Error('网格与 UV 不一致，请重新加载');
  const hits=Object.fromEntries(tests.map(([name])=>[name,new Set()]));
  const islands=new Map();
  for(const [i,ratio] of result.stretch.entries()){
    if(!ratio)hits.flat.add(mesh.triangles[i].face);
    else if(ratio>=1500){
      const {island,face}=mesh.triangles[i];
      hits.stretch.add(face);
      if(!islands.has(island))islands.set(island,{island,faces:new Set(),peak:ratio});
      const issue=islands.get(island);
      issue.faces.add(face);issue.peak=Math.max(issue.peak,ratio);
    }
  }
  for(const key of ['overlap','outside','mirrored','crossing']){
    for(const i of result[key]??[])hits[key].add(mesh.triangles[i].face);
  }
  // A chart can contain many triangulated polygons. Collapse duplicates
  // before presenting one navigable entry per affected island.
  hits.regions=[...islands.values()].sort((a,b)=>b.peak-a.peak||a.island-b.island);
  return hits;
}

// Bound the complexity of each Canvas fill even if most of an atlas shares a bin.
export function inspectionPaths(mesh,result,mode,target){
  const paths=colors.map(()=>[]),counts=new Uint32Array(colors.length);
  const stretch=mode==='stretch';
  for(const [i,value] of result[mode].entries()){
    // Stretch 1x..3x, density 0.5x..2x around the area's RMS density.
    const bin=mode==='minimum'?(value<target/2?8:value<target?6:value<target*2?3:2):
      !value?9:stretch?Math.min(8,Math.round(Math.log2(value/1000)*5)):
      Math.max(0,Math.min(8,Math.round(4+Math.log2(value/1000)*4)));
    const group=paths[bin],[a,b,c]=mesh.triangles[i].ids;
    if(counts[bin]++%512===0)group.push(new Path2D());
    const path=group.at(-1),p=mesh.points[a],q=mesh.points[b],r=mesh.points[c];
    // Keep mirrored overlaps from cancelling under the nonzero fill rule.
    const flip=(q[0]-p[0])*(r[1]-p[1])<(r[0]-p[0])*(q[1]-p[1]);
    path.moveTo(...p);path.lineTo(...(flip?r:q));path.lineTo(...(flip?q:r));path.closePath();
  }
  return paths;
}

export function createUVInspection({stage,body,make,read,project,request,signal,refresh,focus,selectFaces,relax,correct,joint,onChange}){
  const section=title=>{
    const block=make('details');block.open=true;
    block.append(make('summary','',title));body.append(block);return block;
  };
  const scale=section('表面分布'),controls=make('div','uv-mirror');
  const status=make('div','uv-panel-text'),audit=section('选择问题面');
  const buttons=new Map(),actions=new Map();
  const overlay=make('div','uv-inspection-legend');
  overlay.hidden=true;stage.append(overlay);
  const left=make('span'),right=make('span'),bar=make('i');
  bar.style.background='linear-gradient(to right,'+colors.slice(0,9).join(',')+')';
  overlay.append(left,bar,right);
  const warning=make('div','uv-panel-text');
  let mesh=null,steps='',source=null,result=null,hits=null,waiting=null,error='',generation=0;
  let shown='',paths=null,extent='';
  const active=()=>read().options.heatmap??'off';
  for(const [key,title] of Object.entries(layers)){
    const b=make('button','',title);b.type='button';b.onclick=()=>toggle(key);
    controls.append(b);buttons.set(key,b);
  }
  const limit=make('label','uv-mirror','目标 px/m'),input=make('input');
  Object.assign(input,{type:'number',min:1,max:100000,step:1,value:500});
  limit.title='按采样最稀疏的方向估算。例：4 mm 细线需要 2 个像素，目标设为 500 px/m。';
  input.onchange=()=>{if(!input.value||!input.validity.valid)input.value=500;shown='';refresh();};
  limit.append(input);
  const low=make('button','uv-issue');
  low.type='button';
  low.onclick=()=>{if(hits?.low?.size&&!read().busy){selectFaces([...hits.low]);focus();}};
  scale.append(controls,status,limit,low);
  for(const [key,label,title] of tests){
    const b=make('button','uv-issue',label),count=make('span','','—');
    b.type='button';b.title=title;b.append(count);b.onclick=()=>pick(key);
    actions.set(key,{b,count});audit.append(b);
  }
  const navigation=make('div','uv-mirror uv-issue-nav');
  let region=-1,batch=null;
  function locate(index,preview,extend=false){
    if(!hits?.regions.length||read().busy)return;
    region=(index+hits.regions.length)%hits.regions.length;
    const {options}=read();
    options.overlay=true;
    const accepted=selectFaces([...hits.regions[region].faces],true,extend);
    if(extend&&accepted){
      // Count only faces accepted by the modeler. A selection token is
      // replaced on every selection change, even if the size is unchanged.
      const faces=read().faces,ids=new Set();
      if(faces)for(const t of mesh.triangles)if(faces.has(t.face))ids.add(t.island);
      batch=ids.size>=2&&ids.size<mesh.groups[3].length?{faces,count:ids.size}:null;
      refresh();
    }
    // A hidden object can reject every face. An empty relaxation selection
    // would instead edit the entire material.
    if(accepted&&preview)preview(hits.regions[region].island);
    else focus();
  }
  const locateButton=(label,title,action)=>{
    const b=make('button','',label);
    b.type='button';b.title=title;b.setAttribute('aria-label',title);b.onclick=action;
    navigation.append(b);return b;
  };
  const back=locateButton('‹','上一个高拉伸岛',e=>locate(region<0?-1:region-1,null,e.shiftKey));
  const current=locateButton('','定位高拉伸岛',e=>locate(Math.max(region,0),null,e.shiftKey));
  const forward=locateButton('›','下一个高拉伸岛',e=>locate(region+1,null,e.shiftKey));
  for(const b of [back,forward])b.title+='，按住 Shift 追加到面选区';
  const local=locateButton('松弛此处','预览当前岛高拉伸面的松弛',()=>locate(Math.max(region,0),relax));
  const repair=locateButton('校正整岛','预览当前岛的比例校正和重新打包',()=>locate(Math.max(region,0),correct));
  const tools=make('div','uv-mirror');
  navigation.append(tools);tools.append(local,repair);
  const together=locateButton('','联合校正所选岛',()=>{
    if(batch&&batch.faces===read().faces&&!read().busy)joint();
  });
  together.style.gridColumn='1 / -1';together.hidden=true;
  actions.get('stretch').b.after(navigation);
  const retry=make('button','','重新检查');
  retry.type='button';retry.onclick=()=>{reset();refresh();};
  audit.append(warning,retry);

  function reset(){
    generation++;waiting=result=hits=paths=null;error=shown='';region=-1;batch=null;
  }
  function signature(doc){
    const layout=doc?.paint?.textureLayout?.[read().material];
    return JSON.stringify([doc?.modeling?.steps??[],layout?.size,layout?.tiles?.map(t=>[t.number,t.size])]);
  }
  function sync(){
    const state=read(),doc=project.document;
    const size=state.size.join('×');
    if(batch&&batch.faces!==state.faces)batch=null;
    if(mesh!==state.mesh||extent!==size){
      mesh=state.mesh;extent=size;source=null;reset();
    }
    const mode=active(),visible=state.options.panel&&state.options.tab===3;
    if(!buttons.has(mode)){state.options.heatmap='off';return sync();}
    if((visible||mode!=='off'||result)&&doc!==source){
      const next=signature(doc);
      if(steps!==next||waiting||error){steps=next;reset();}
      source=doc;
    }
    if((visible||mode!=='off')&&mesh&&!result&&!error&&!waiting&&!state.busy)void fetchResult();
    const target=input.valueAsNumber||500;
    if(mode==='minimum'&&result&&hits.target!==target){
      hits.target=target;hits.low=new Set();
      result.minimum.forEach((v,i)=>{if(v<target)hits.low.add(mesh.triangles[i].face);});
    }
    if(visible){
      limit.hidden=low.hidden=mode!=='minimum';
      low.disabled=state.busy||!hits?.low?.size;
      low.textContent='选择低于目标的面 · '+(hits?.low?.size??'—');
      for(const [key,b] of buttons)b.setAttribute('aria-pressed',String(mode===key));
      status.textContent=error||(!mesh?'暂无网格':waiting?'正在检查 UV…':result?
        (result.pageCount>1?result.pageCount+' 张瓦片':size)+'　平均 '+Number(result.texels.toFixed(1))+' px/m':'等待编辑完成');
      const missing=result?.missingTiles??[];
      const notices=[];
      if(result&&!result.complete)notices.push('重叠检查未完成，只列出已定位的面。');
      if(missing.length)notices.push('未配置 '+missing.slice(0,4).join('、')+(missing.length>4?' 等瓦片':'')+'。');
      if(result?.pageCount>1&&hits?.outside.size)notices.push('超出贴图的面按主贴图估算。');
      warning.textContent=notices.join('')||'镜像或重叠也可用于复用贴图。';
      for(const [key,{b,count}] of actions){
        if(key==='crossing')b.hidden=!hits?.crossing.size;
        b.disabled=state.busy||!hits?.[key].size;
        count.textContent=hits?hits[key].size:'—';
      }
      navigation.hidden=!hits?.regions.length;
      if(!navigation.hidden){
        const selectedRegion=hits.regions[region];
        current.textContent=selectedRegion?(region+1)+' / '+hits.regions.length+'　'+
          (selectedRegion.peak===65535?'≥65.535':Number((selectedRegion.peak/1000).toFixed(3)))+'×':'定位最严重处';
        current.title=selectedRegion?'定位此岛的 '+selectedRegion.faces.size+' 个高拉伸面':'按最大拉伸从高到低逐岛定位';
        current.title+='，按住 Shift 追加到面选区';
        together.hidden=!batch;
        if(batch)together.textContent='联合校正 '+batch.count+' 个岛';
        for(const b of navigation.querySelectorAll('button'))
          b.disabled=state.busy||hits.regions.length===1&&b!==current&&b.parentElement===navigation;
      }
      retry.disabled=!!waiting||state.busy||!mesh;
    }
    const show=mode!=='off'&&result&&state.options.overlay&&!state.busy;
    overlay.hidden=!show;
    if(show&&shown!==mode){
      shown=mode;paths=inspectionPaths(mesh,result,mode,target);
      const detail=mode==='minimum';
      bar.style.background=detail?'linear-gradient(to right,#b31f46 25%,#ed852f 25% 50%,#34bf93 50% 75%,#28b4ce 75%)':
        'linear-gradient(to right,'+colors.slice(0,9).join(',')+')';
      left.textContent=detail?'不足 '+target:mode==='stretch'?'拉伸 1×':'密度 ½×';
      right.textContent=detail?'达标 px/m':mode==='stretch'?'3×+':'2×+';
    }
  }
  function draw(g){
    if(!paths||overlay.hidden)return;
    g.save();g.globalAlpha=.86;
    for(const [i,group] of paths.entries()){
      g.fillStyle=colors[i];
      for(const path of group)g.fill(path);
    }
    g.restore();
  }
  async function fetchResult(){
    if(waiting)return waiting;
    if(result)return result;
    const id=++generation;
    source=project.document;steps=signature(source);
    waiting=Promise.resolve().then(request).then(data=>{
      if(id!==generation||signal.aborted)return;
      if(data.size?.join('×')!==extent||data.minimum?.length!==mesh.triangles.length)
        throw Error('UV 检查尺寸不一致，请刷新工作台');
      hits=classifyUV(mesh,data);result=data;error='';
      return data;
    }).catch(e=>{if(id===generation)error=e.message;}).finally(()=>{
      if(id===generation&&!signal.aborted){waiting=null;refresh();}
    });
    return waiting;
  }
  function toggle(key){
    const {options}=read();
    options.heatmap=key;
    if(key!=='off')options.overlay=true;
    if(error)reset();
    refresh();onChange();focus();
  }
  async function pick(key){
    const state=read();
    if(!state.mesh||state.busy)return;
    if(error)reset();
    const data=await fetchResult();
    if(signal.aborted||read().mesh!==state.mesh||read().busy)return;
    if(data&&hits?.[key].size){
      if(key==='stretch')region=-1;
      state.options.overlay=true;selectFaces([...hits[key]],['stretch','outside','crossing'].includes(key));
    }else{
      state.options.panel=true;state.options.tab=3;state.options.compact=false;refresh();onChange();
    }
    focus();
  }
  function items(){
    const state=read();
    return tests.map(([key,title])=>({label:'选择'+title,run:()=>pick(key),enabled:!!state.mesh&&!state.busy&&(!hits||!!hits[key].size)}));
  }
  return {sync,draw,items,toggle,active};
}
