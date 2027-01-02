import {packGroup,unpackGroup,groupParameters} from './geometry-groups.mjs';
import {canvasDragPan,canvasWheelFactor,dragNodePositions,fitNodeView,marqueeNodeView,nearestNodePort,
  nodeViewPoint,nodeWireCubic,zoomCanvasPose} from './uv-selection-geometry.mjs';
import {columns,fromChain,graphPlan,makeNode,types,zoneParams} from './geometry-graph.mjs';

const el=(tag,className='',textContent='')=>Object.assign(document.createElement(tag),{className,textContent});
function button(parent,label,title,action){
  const b=el('button','',label);b.type='button';b.title=title;b.setAttribute('aria-label',title);
  b.onclick=action;parent.append(b);return b;
}
const domainNames={corner:'面角',instance:'实例',vertex:'顶点',face:'面',surface:'散布候选点'};
const svg=name=>document.createElementNS('http://www.w3.org/2000/svg',name);
const fmt=n=>String(+n.toFixed(4));
function inspect(info,panel){
  const previous=panel.querySelector('select')?.value;
  panel.replaceChildren();
  if(!info)return;
  panel.append(el('div','',info.faces+' 面　'+info.instances+' 实例　'+info.ms.toFixed(2)+' ms'));
  if(info.steps!=null)panel.append(el('small','',info.steps+' 步，复用 '+(info.resumed??0)+' 步'));
  const picker=el('select'),wrap=el('div','gn-table');
  picker.setAttribute('aria-label','检查属性');
  const tables=info.tables??[info];
  for(const [i,{domain,samples,id,output}] of tables.entries()){
    const label=(output?'输出':'')+domainNames[domain]+(id?' / '+id:'')+'　前 '+samples.length+' 项';
    picker.add(new Option(label,i));
  }
  if(previous!=null&&+previous<tables.length)picker.value=previous;
  function render(){
    const {samples,output}=tables[+picker.value],table=el('table'),header=table.insertRow();
    const value=output?[]:['值'];
    for(const name of ['索引',...value,...columns.slice(0,8)])header.append(el('th','',name));
    for(const [r,v] of samples){
      const line=table.insertRow();
      for(const num of [r[8],...(output?[]:[v]),...r.slice(0,8)])line.insertCell().textContent=fmt(num);
    }
    wrap.replaceChildren(table);
  }
  picker.oninput=e=>{e.stopPropagation();render();};
  render();panel.append(picker,wrap,el('small','','位置相对原物体中心，单位 mm。输出采样取首个实例，属性场耗时计入使用它的节点。'));
}
export function geometryEditor(parent,initial,onChange,materials=[]){
  let graph=initial?.version===2?structuredClone(initial):fromChain(initial);
  let pose={x:0,y:0,scale:1},serial=0,gesture,viewer,selected=new Set(),pending,debug;
  const undo=[],redo=[],cards=new Map(),sockets=new Map();
  const root=el('section','geometry-editor'),bar=el('div','gn-bar'),stage=el('div','shader-stage');
  const world=el('div','shader-world'),wires=svg('svg'),box=el('div','gn-box');
  const panel=el('div','gn-inspect'),hint=el('span','gn-hint'),menu=el('div','gn-add'),search=el('input'),list=el('div');
  stage.tabIndex=0;stage.setAttribute('aria-label','几何节点画布');
  wires.classList.add('shader-wires');box.hidden=menu.hidden=true;
  world.append(wires,box);stage.append(world);root.append(bar,stage,menu);parent.append(root,panel);
  const node=id=>graph.nodes.find(n=>n.id===id);
  const ports=()=>[...sockets.values()];
  const notice=msg=>{hint.textContent=msg||'中键平移　滚轮缩放　拖动插槽连线　右键断开';};
  const point=e=>{
    const r=stage.getBoundingClientRect();
    return nodeViewPoint(e.clientX-r.left,e.clientY-r.top,pose);
  };
  const boxes=()=>graph.nodes.map(n=>({x:n.position[0],y:n.position[1],type:n.type,height:cards.get(n.id).offsetHeight}));
  function sync(){
    world.style.transform='translate('+pose.x+'px,'+pose.y+'px) scale('+pose.scale+')';
    stage.style.backgroundPosition=pose.x+'px '+pose.y+'px';
    stage.style.backgroundSize=Math.max(6,20*pose.scale)+'px '+Math.max(6,20*pose.scale)+'px';
  }
  function fit(){
    const {clientWidth:w,clientHeight:h}=stage;
    if(!w||!h)return;
    pose=fitNodeView(boxes(),w,h,pose)??pose;sync();wire();
  }
  function push(before){
    undo.push(before);if(undo.length>64)undo.shift();redo.length=0;
  }
  function changed(){
    debug=null;showInfo();onChange(graph);root.dispatchEvent(new Event('input',{bubbles:true}));
  }
  function edit(fn){
    const before=structuredClone(graph);
    try{fn();graphPlan(graph,null,true);}
    catch(e){graph=before;draw();notice(e.message);return;}
    debug=null;push(before);draw();changed();
  }
  function restore(src,dst){
    if(!src.length)return;
    debug=null;dst.push(graph);graph=src.pop();selected.clear();viewer=undefined;draw();changed();
  }
  function remove(){
    const ids=new Set([...selected].filter(id=>!['source','output'].includes(node(id)?.type)));
    if(!ids.size)return;
    edit(()=>{
      graph.nodes=graph.nodes.filter(n=>!ids.has(n.id));
      graph.links=graph.links.filter(l=>!ids.has(l.from)&&!ids.has(l.to));
      if(ids.has(viewer))viewer=undefined;
      selected.clear();
    });
  }
  function fresh(){let id;do{id='n'+(++serial);}while(node(id));return id;}
  function add(type,asset){
    menu.hidden=true;stage.focus();
    const id=fresh();
    const active=selected.size===1?node([...selected][0]):null;
    const after=active&&types[active.type].output==='geometry'&&types[type].inputs.geometry;
    const position=after?[active.position[0]+292,active.position[1]]:
      [(stage.clientWidth*.5-pose.x)/pose.scale-112,(stage.clientHeight*.5-pose.y)/pose.scale-55];
    edit(()=>{
      if(after){
        const links=graph.links.filter(l=>l.from===active.id);
        if(links.length===1){
          links[0].from=id;
          for(const n of graph.nodes)if(n.position[0]>=position[0]-12)n.position[0]+=292;
        }else position[1]+=190;
        graph.links.push({from:active.id,to:id,input:'geometry'});
      }else{
        while(graph.nodes.some(n=>Math.abs(n.position[0]-position[0])<235&&Math.abs(n.position[1]-position[1])<135))position[1]+=150;
      }
      graph.nodes.push(asset?{...asset,id,position}:makeNode(type,id,position));
      if(type==='material'&&materials.length)graph.nodes.at(-1).material=materials[0];
      selected=new Set([id]);
      if(type==='curveMesh'||type==='curveArray'){
        const [x,y]=position;
        function attach(kind,to,input,dx,dy){
          const from=fresh();
          graph.nodes.push(makeNode(kind,from,[x+dx,y+dy]));
          graph.links.push({from,to,input});return from;
        }
        const resample=attach('resample',id,'curve',-292,250);
        attach('curve',resample,'curve',-584,250);
        if(type==='curveMesh')attach('profile',id,'profile',-292,400);
      }
    });
    fit();
  }
  function filter(){
    list.replaceChildren();
    for(const [key,t] of Object.entries(types)){
      if(['source','output','group'].includes(key)||!(t.label+key).toLowerCase().includes(search.value.trim().toLowerCase()))continue;
      const b=button(list,t.label,'添加'+t.label,()=>add(key));b.dataset.kind=t.output;
    }
  }
  function openMenu(){
    menu.hidden=false;search.value='';filter();search.focus();
  }
  search.type='search';search.placeholder='搜索节点';search.setAttribute('aria-label','搜索节点');
  search.oninput=e=>{e.stopPropagation();filter();};
  search.onkeydown=e=>{
    if(e.key==='Enter'){e.preventDefault();list.firstChild?.click();}
    if(e.key==='Escape'){e.preventDefault();menu.hidden=true;stage.focus();}
  };
  menu.append(search,list);
  button(bar,'＋ 添加','添加节点 (Shift+A)',()=>menu.hidden?openMenu():menu.hidden=true);
  button(bar,'适配','显示全部 (Home)',fit);
  button(bar,'移除','移除选中节点 (Delete)',remove);
  button(bar,'撤销','撤销节点编辑',()=>restore(undo,redo));
  button(bar,'重做','重做节点编辑',()=>restore(redo,undo));
  function groupSelected(){
    edit(()=>{
      const group=packGroup(graph,selected,fresh());viewer=undefined;selected=new Set([group.id]);
    });fit();
  }
  function splitSelected(){
    const group=selected.size===1&&node([...selected][0]);
    if(group?.type!=='group'){notice('请先选中一个节点组');return;}
    edit(()=>{selected=unpackGroup(graph,group,fresh);viewer=undefined;});fit();
  }
  button(bar,'成组','选中节点成组 (Ctrl+G)',groupSelected);
  button(bar,'解组','解组 (Ctrl+Alt+G)',splitSelected);
  function download(data,name){
    const a=el('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));
    a.download=name+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
  button(bar,'保存','保存节点资产',()=>{
    try{graphPlan(graph);}catch(e){notice(e.message);return;}
    download(graph,'Arachne-geometry');
  });
  button(bar,'载入','载入节点资产',()=>{
    const file=el('input');file.type='file';file.accept='.json';
    file.onchange=async()=>{
      try{
        if(file.files[0].size>1024*1024)throw Error('节点文件过大');
        const data=JSON.parse(await file.files[0].text()),next=data.version===1?fromChain(data.nodes):data;
        if(!root.isConnected||parent.inert)return;
        if(data.kind==='geometryGroup'&&data.group?.type==='group'){
          add('group',data.group);return;
        }
        graphPlan(next);
        edit(()=>{graph=next;selected.clear();viewer=undefined;});fit();
      }catch(e){notice('无法载入　'+e.message);}
    };
    file.click();
  });
  const final=button(bar,'查看输出','返回最终输出',()=>view(undefined));
  bar.append(hint);
  function view(id){
    viewer=id===viewer?undefined:id;showInfo();changed();
  }
  function showInfo(){
    final.hidden=!viewer;
    for(const [id,card] of cards){
      const info=debug?.nodes.find(i=>i.id===id);
      card.querySelector('small').textContent=info?(info.cached?'缓存':info.ms.toFixed(2)+' ms'):'';
      card.querySelector('.gn-view')?.setAttribute('aria-pressed',String(id===viewer));
    }
    const info=debug?.nodes.find(i=>i.id===debug.viewer);
    inspect(info,panel);
    if(info&&node(info.id))panel.prepend(el('strong','gn-caption',(viewer?'仅预览　':'检查　')+types[node(info.id).type].label));
    if(viewer)panel.append(el('small','gn-warn','应用时使用组输出'));
  }
  function port(card,n,input,label,kind){
    const r=el('div','gn-row',label);
    const b=button(r,'',types[n.type].label+' '+label+(input?' 输入':' 输出'),e=>{
      if(e.detail===0)connect(b);
    });
    b.className='shader-port';b.dataset.type=({field:'scalar',geometry:'surface'})[kind]??kind;
    b.dataset.node=n.id;b.dataset.input=input;
    r.classList.toggle('gn-out',!input);
    sockets.set(n.id+':'+input,b);card.append(r);
  }
  function disconnect(b){
    const {node:id,input}=b.dataset;
    edit(()=>graph.links=graph.links.filter(l=>input?l.to!==id||l.input!==input:l.from!==id));
  }
  function cancelLink(){
    pending=null;stage.removeAttribute('data-connecting');
    for(const b of ports())b.removeAttribute('data-compatible');
    wire();
  }
  function connect(b){
    if(!pending){
      pending=b;stage.dataset.connecting='';
      for(const t of ports())t.toggleAttribute('data-compatible',t.dataset.type===b.dataset.type&&!!t.dataset.input!==!!b.dataset.input);
      notice('选择匹配的插槽　Esc 取消');return;
    }
    const a=pending;cancelLink();notice();
    if(b===a)return;
    if(!!b.dataset.input===!!a.dataset.input||b.dataset.type!==a.dataset.type){notice('请连接同类型的输入和输出');return;}
    const [out,into]=a.dataset.input?[b,a]:[a,b],from=out.dataset.node,{node:to,input}=into.dataset;
    edit(()=>{
      graph.links=graph.links.filter(l=>l.to!==to||l.input!==input);
      graph.links.push({from,to,input});
    });
  }
  function param(card,n,key,[label,def,min,max,step]){
    if(key==='material'&&materials.length)min=Object.fromEntries([...new Set([n[key],...materials].filter(Boolean))].map(v=>[v,v]));
    const line=el('label','',label),choice=typeof min==='object',c=el(choice?'select':'input');
    if(choice)for(const [value,text] of Object.entries(min))c.add(new Option(text,value));
    else if(typeof def==='string'){
      c.type='text';c.required=true;c.maxLength=4096;
      if(key==='points')c.title='按 X,Y,Z 输入毫米坐标，各点用分号分隔';
    }
    else if(typeof def==='boolean'){c.type='checkbox';c.checked=n[key];}
    else{
      c.type='number';c.required=true;c.step=step??'any';if(min!=null)c.min=min;if(max!=null)c.max=max;
    }
    c.value=String(n[key]);c.setAttribute('aria-label',types[n.type].label+' '+label);
    let before;
    c.oninput=e=>{
      e.stopPropagation();before??=structuredClone(graph);
      n[key]=typeof def==='boolean'?c.checked:typeof def==='number'?Number(c.value):c.value;
      changed();
    };
    c.onchange=()=>{if(before)push(before);before=null;};
    c.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();c.blur();stage.focus();}};
    line.append(c);card.append(line);
  }
  let publishing;
  function groupControls(card,group){
    const mode=el('select');
    mode.setAttribute('aria-label','节点组计算方式');
    for(const [key,title] of [['','普通组'],['repeat','循环区域'],['simulation','模拟区域']])mode.add(new Option(title,key));
    mode.value=group.zone??'';
    mode.oninput=e=>e.stopPropagation();
    mode.onchange=()=>edit(()=>{
      if(mode.value)group.zone=mode.value;else delete group.zone;
      for(const [key,[,value]] of Object.entries(zoneParams[group.zone]??{}))group[key]??=value;
    });
    card.append(mode);
    for(const [key,spec] of Object.entries(zoneParams[group.zone]??{}))param(card,group,key,spec);
    const tools=el('div','gn-group-tools');
    button(tools,'公开参数','设置公开参数',()=>{publishing=publishing===group.id?null:group.id;draw();fit();});
    button(tools,'导出组','导出节点组',()=>{
      try{graphPlan(group.graph);download({kind:'geometryGroup',version:2,group},'Arachne-group');}
      catch(e){notice(e.message);}
    });
    card.append(tools);
    if(publishing!==group.id){
      for(const {node:child,key,spec} of groupParameters(group))param(card,child,key,spec);
      return;
    }
    const list=el('div','gn-published');
    for(const {node:child,spec,path} of groupParameters(group,true)){
      const label=el('label','',types[child.type].label+' '+spec[0]),c=el('input');
      c.type='checkbox';c.checked=group.published.includes(path);c.title=path;
      c.oninput=e=>{
        e.stopPropagation();
        edit(()=>group.published=c.checked?[...group.published,path]:group.published.filter(k=>k!==path));
      };
      label.append(c);list.append(label);
    }
    card.append(list);
  }
  function place(){
    for(const n of graph.nodes){
      const c=cards.get(n.id);c.style.left=n.position[0]+'px';c.style.top=n.position[1]+'px';
      c.classList.toggle('selected',selected.has(n.id));
    }
  }
  function draw(){
    pending=null;gesture=null;box.hidden=true;stage.removeAttribute('data-connecting');
    for(const c of cards.values())c.remove();
    cards.clear();sockets.clear();notice();
    for(const n of graph.nodes){
      const spec=types[n.type],card=el('div','shader-node'),title=el('div','shader-node-title',spec.label);
      cards.set(n.id,card);card.dataset.type=n.type;card.dataset.id=n.id;
      title.append(el('small'));
      if(spec.output==='geometry')button(title,'◉','预览'+spec.label,()=>view(n.id)).className='gn-view';
      card.append(title);
      if(spec.output)port(card,n,'',({geometry:'几何',vector:'向量',field:'数值',curve:'曲线',profile:'截面'})[spec.output],spec.output);
      for(const [input,[label,kind]] of Object.entries(spec.inputs))port(card,n,input,label,kind);
      for(const [k,p] of Object.entries(spec.params))param(card,n,k,p);
      if(n.type==='group')groupControls(card,n);
      world.append(card);
    }
    for(const l of graph.links){
      sockets.get(l.from+':').dataset.linked='';sockets.get(l.to+':'+l.input).dataset.linked='';
    }
    place();wire();showInfo();
  }
  function wire(cursor){
    wires.replaceChildren();
    const origin=stage.getBoundingClientRect();
    function pos(b){
      const r=b.getBoundingClientRect();
      return nodeViewPoint(r.left+r.width/2-origin.left,r.top+r.height/2-origin.top,pose);
    }
    function path(a,b,type){
      const [p,q,r,s]=nodeWireCubic(a,b),line=svg('path');
      line.setAttribute('d','M'+p+' C'+q+' '+r+' '+s);line.dataset.type=type;wires.append(line);
    }
    for(const l of graph.links){
      const b=sockets.get(l.from+':');path(pos(b),pos(sockets.get(l.to+':'+l.input)),b.dataset.type);
    }
    if(cursor&&pending){
      const p=pos(pending),reverse=!!pending.dataset.input;
      path(reverse?cursor:p,reverse?p:cursor,pending.dataset.type);
    }
  }
  stage.onwheel=e=>{
    e.preventDefault();const r=stage.getBoundingClientRect();
    const [scale,[x,y]]=zoomCanvasPose(pose.scale,[pose.x,pose.y],pose.scale*canvasWheelFactor(e.deltaY,.0015),.05,1.8,e.clientX-r.left,e.clientY-r.top);
    pose={x,y,scale};sync();
  };
  stage.oncontextmenu=e=>{
    if(e.target.closest('input,select'))return;
    e.preventDefault();const b=e.target.closest('.shader-port');
    if(b)disconnect(b);else if(pending)cancelLink();else openMenu();
  };
  stage.onpointerdown=e=>{
    menu.hidden=true;
    if(e.button>1||e.button===0&&e.target.closest('input,label,select,.gn-view,.gn-group-tools'))return;
    e.preventDefault();stage.focus();const start=point(e);
    const port=e.target.closest('.shader-port'),card=e.target.closest('.shader-node');
    if(e.button===1)gesture={mode:'pan',pan:[pose.x,pose.y],x:e.clientX,y:e.clientY};
    else if(port){
      if(pending){connect(port);return;}
      connect(port);gesture={mode:'wire',start};
    }else{
      if(pending){cancelLink();notice();return;}
      if(card){
        const id=card.dataset.id;
        if(e.shiftKey&&selected.has(id))selected.delete(id);
        else{if(!e.shiftKey&&!selected.has(id))selected.clear();selected.add(id);}
        gesture={mode:'move',start,starts:structuredClone(graph.nodes.filter(n=>selected.has(n.id))),before:structuredClone(graph)};
      }else{
        if(!e.shiftKey)selected.clear();
        gesture={mode:'box',start,boxes:boxes(),initial:[...selected]};
      }
      place();
    }
    stage.setPointerCapture(e.pointerId);
  };
  stage.onpointermove=e=>{
    if(!gesture&&!pending)return;
    const g=gesture,p=point(e);
    if(!g){if(pending)wire(p);return;}
    if(g.mode==='pan'){[pose.x,pose.y]=canvasDragPan(g,e);sync();}
    if(g.mode==='wire')wire(p);
    if(g.mode==='move'){
      const coords=dragNodePositions(g.starts,g.start,p,e.ctrlKey);
      g.starts.forEach(({id},i)=>node(id).position=coords[i]);place();wire();
    }
    if(g.mode==='box'){
      const {rect:[x,y,w,h],indices}=marqueeNodeView(g.boxes,g.start,p);
      box.hidden=false;Object.assign(box.style,{left:x+'px',top:y+'px',width:w+'px',height:h+'px'});
      selected=new Set([...g.initial,...indices.map(i=>graph.nodes[i].id)]);place();
    }
  };
  stage.onpointerup=e=>{
    const g=gesture;gesture=null;box.hidden=true;
    if(g?.mode==='move'&&JSON.stringify(g.before)!==JSON.stringify(graph))push(g.before);
    if(g?.mode!=='wire'||!pending)return;
    const all=ports(),hit=document.elementFromPoint(e.clientX,e.clientY);
    const b=hit?.closest('.geometry-editor .shader-port')??all[nearestNodePort(all.map(p=>p.getBoundingClientRect()),e.clientX,e.clientY)];
    if(b&&b!==pending)connect(b);
    else if(!b){const a=pending;cancelLink();if(a.dataset.input&&[stage,world].includes(hit))disconnect(a);}
  };
  stage.onpointercancel=()=>{gesture=null;box.hidden=true;cancelLink();};
  root.onkeydown=e=>{
    if(e.target.closest('input,select'))return;
    const k=e.key.toLowerCase(),mod=e.ctrlKey||e.metaKey;
    if(k==='escape'&&(pending||!menu.hidden)){menu.hidden=true;cancelLink();notice();}
    else if(k==='a'&&e.shiftKey)openMenu();
    else if(k==='a'&&mod){selected=new Set(cards.keys());place();}
    else if(k==='g'&&mod)e.altKey?splitSelected():groupSelected();
    else if(k==='home')fit();
    else if(k==='delete'||k==='backspace')remove();
    else if(k==='z'&&mod)e.shiftKey?restore(redo,undo):restore(undo,redo);
    else return;
    e.preventDefault();e.stopPropagation();
  };
  draw();onChange(graph);
  const observer=new ResizeObserver(()=>{if(stage.isConnected)fit();});observer.observe(stage);
  return {read:()=>structuredClone(graph),viewer:()=>viewer,
    inspect(data){debug=data;showInfo();},
    dispose(){observer.disconnect();root.remove();panel.remove();}};
}
