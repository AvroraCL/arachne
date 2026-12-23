import {createEditorSidebar} from './editor-sidebar.mjs';
import {mountViewportPlugins} from './plugin-viewport.mjs';
import {syncSelectMenu} from './paint-select.mjs';
import {workspaceIcons} from './workspace-icons.mjs';
import {axisField} from './workspace-range.mjs';

const element=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text??''});

export function createModelViewportSidebar({stage,areaId,project,bridge,viewport,state,read,readItem,beginField,setLock,setTool,setOperation,navigate,readView,changeView,moveCursor,readCollections,setCollectionVisible,onChange,error}){
  let open=state.sidebarOpen===true;
  const settings={tab:state.sidebarTab,compact:state.sidebarCompact,width:state.sidebarWidth};
  const orders=['XYZ','XZY','YXZ','YZX','ZXY','ZYX'];
  let order=orders.includes(state.sidebarEulerOrder)?state.sidebarEulerOrder:'XYZ',rotationChoice;
  let editingTarget=null,draft=null;
  const sidebar=createEditorSidebar({stage,id:'model-sidebar-'+areaId,label:'建模侧栏',tabLabel:'侧栏分类',
    entries:[['item','项目'],['tool','工具'],['view','视图']],settings,toggle,refresh,onChange});
  const {pages}=sidebar;
  const unmountPlugins=mountViewportPlugins(sidebar,{areaId,project,bridge,viewport});
  function group(key,title){
    const box=element('details'),heading=element('summary',title);box.open=true;box.append(heading);
    pages.get(key).body.append(box);return box;
  }
  function row(group,label,control){
    const line=element('label');line.append(element('span',label),control);group.append(line);return control;
  }
  function choice(group,label,entries,change){
    const select=element('select');
    select.setAttribute('aria-label','侧栏'+label);
    for(const [value,title] of entries)select.add(new Option(title,value));
    select.onchange=()=>change(select.value);return row(group,label,select);
  }
  const item=group('item','变换'),fields=[];
  sidebar.pages.get('item').button.dataset.flow='viewport.sidebar.item';
  item.querySelector('summary').dataset.flow='viewport.sidebar.transform';
  item.open=state.sidebarTransformOpen!==false;item.ontoggle=onChange;
  function finish(cancel){
    const current=draft;draft=null;current?.edit.finish(cancel);
  }
  for(const [kind,title] of [['position','位置'],['rotation','旋转'],['scale','缩放'],['dimensions','尺寸']]){
    const group=element('fieldset'),locks=[];group.className='model-vector';
    group.append(element('legend',title));item.append(group);
    const inputs=['X','Y','Z'].map((axis,index)=>{
      const input=element('input');input.type='number';input.step='any';
      input.dataset.scrubNumber='';input.dataset.scrubSpeed=kind==='rotation'?'.5':'.01';
      if(kind!=='dimensions')input.dataset.scrubDefault=kind==='scale'?'1':'0';
      input.dataset.scrubSnap=kind==='rotation'?'5':'.1';
      if(kind==='scale')input.dataset.scrubDecimals='3';
      if(kind==='rotation')input.dataset.scrubSuffix='°';
      input.title=kind==='rotation'?'欧拉角（度）':title;
      input.setAttribute('aria-label','侧栏'+title+' '+axis);
      input.onfocus=()=>{editingTarget=readItem(order)?.key;};
      function preview(){
        if(!Number.isFinite(input.valueAsNumber)||
           input.dataset.flowExpected&&input.dataset.flowExpected!==input.dataset.flow)return false;
        if(!draft){
          const target=readItem(order);
          if(!target?.editable||target.key!==editingTarget)return false;
          const edit=beginField(target,kind,index,order);if(!edit)return false;
          draft={input,edit};
        }
        if(draft.input!==input)return false;
        draft.edit.preview(input.valueAsNumber);return true;
      }
      input.oninput=()=>{
        if(input.closest('[data-dragging]'))try{if(preview())refresh();}catch{/* The release validates the final value. */}
      };
      input.onchange=()=>{
        try{finish(!preview());}catch(failure){finish(true);error(failure);}
        refresh(true);
      };
      input.addEventListener('workspace-range-cancel',()=>{finish(true);refresh(true);});
      const line=element('div');line.className='model-axis-row';group.append(line);
      line.append(axisField(axis,input));
      if(kind!=='dimensions'){
        const button=element('button'),bit={position:0,rotation:3,scale:6}[kind]+index;
        button.type='button';button.className='model-axis-lock';button.setAttribute('aria-label','锁定'+title+' '+axis);
        button.onclick=async()=>{
          const target=readItem(order);if(!target?.editable)return;
          button.disabled=true;
          try{await setLock(target,bit,!(target.locks&(1<<bit)));}catch(failure){error(failure);}
          finally{refresh(true);}
        };
        line.append(button);locks.push({button,bit,title,axis});
      }
      return input;
    });
    fields.push({group,kind,inputs,locks});
    if(kind==='rotation'){
      rotationChoice=choice(item,'旋转顺序',orders.map(value=>[value,value+' 欧拉']),value=>{order=value;refresh(true);onChange();});
      rotationChoice.closest('label').classList.add('model-euler-order');
      rotationChoice.value=order;
    }
  }
  const tools=group('tool','活动工具');
  const tool=choice(tools,'工具',read().tools,setTool);
  const operation=choice(tools,'框选方式',read().operations,setOperation);
  const view=group('view','视图');
  const optics={};
  function numberField(parent,label,suffix,speed,commit,axis=false){
    const input=element('input');input.type='number';input.step='any';input.dataset.scrubNumber='';
    input.dataset.scrubSpeed=speed;input.dataset.scrubSuffix=suffix;
    input.setAttribute('aria-label','侧栏'+label);
    input.onchange=async()=>{
      try{await commit(input.valueAsNumber);}catch(failure){error(failure);}
      refresh(true);
    };
    if(axis){
      parent.append(axisField(label,input));return input;
    }
    return row(parent,label,input);
  }
  for(const [key,label,unit,speed] of [['lens','焦距',' mm','.5'],['near','裁剪起始','','.01'],['far','结束','','1']]){
    optics[key]=numberField(view,label,unit,speed,value=>changeView(key,value));
  }
  function checkbox(parent,label,change){
    const input=element('input');input.type='checkbox';input.onchange=()=>{change(input.checked);refresh();};
    const line=element('label');line.className='model-view-check';line.append(input,document.createTextNode(label));parent.append(line);return input;
  }
  const autoClip=checkbox(view,'自动裁剪范围',enabled=>changeView(enabled?'autoClip':'near',readView().near));
  const lock=element('details');lock.className='model-view-lock';lock.open=true;lock.append(element('summary','视图锁定'));view.append(lock);
  const cameraLock=checkbox(lock,'摄像机到视图方位',value=>changeView('cameraLock',value));
  const orbitLock=checkbox(lock,'锁定环绕旋转',value=>changeView('orbitLock',value));
  const cursor=group('view','3D 游标'),location=element('fieldset');location.className='model-vector';location.append(element('legend','位置'));cursor.append(location);
  const cursorFields=['X','Y','Z'].map((axis,index)=>{
    const input=numberField(location,axis,'','.01',value=>moveCursor(index,value),true);input.setAttribute('aria-label','三维游标位置 '+axis);return input;
  });
  const collections=group('view','集合'),collectionRows=element('div');collections.open=false;collections.append(collectionRows);
  let collectionKey;
  function syncCollections(){
    if(!collections.open)return;
    const list=readCollections(),key=JSON.stringify(list);
    if(key===collectionKey)return;
    collectionKey=key;collectionRows.replaceChildren();
    if(!list.length)collectionRows.append(element('p','场景中没有集合'));
    for(const {id,name,visible,disabled} of list){
      const input=checkbox(collectionRows,name,value=>setCollectionVisible(id,value));input.checked=visible;input.disabled=disabled;
    }
  }
  collections.ontoggle=syncCollections;
  const annotations=group('view','标注');annotations.open=false;
  const showMarks=checkbox(annotations,'显示视口标注',value=>changeView('annotations',value));
  const navigation=group('view','视图导航');navigation.open=false;
  const projection=choice(navigation,'投影',[['perspective','透视'],['orthographic','正交']],value=>{
    if(value!==read().projection)navigate('projection');
    refresh();
  });
  for(const [command,title] of [['fit','适应整个模型'],['focus','聚焦所选']]){
    const button=element('button',title);button.type='button';button.onclick=()=>navigate(command);
    button.dataset.command=command;navigation.append(button);
  }
  function toggle(){
    if(!read().modeling)return;
    open=!open;refresh();onChange();
    if(open)sidebar.focus();
    else stage.querySelector('canvas')?.focus({preventScroll:true});
  }
  function refresh(force=false){
    const s=read(),show=s.modeling&&open;
    const {tab,compact}=settings;
    const target=show&&!compact&&tab==='item'?readItem(order):null;
    // IDs identify the selected node, not just a reusable input DOM element.
    // Rotation values depend on the current Euler order; expose only XYZ.
    for(const {kind,inputs} of fields)for(const [i,input] of inputs.entries()){
      if(target?.editable&&target.id===s.flowObject&&Number.isSafeInteger(target.id)&&
         ['position','rotation','dimensions'].includes(kind)&&(kind!=='rotation'||order==='XYZ'))
        input.dataset.flow='viewport.item.'+target.id+'.'+kind+'.'+'xyz'[i];
      else delete input.dataset.flow;
    }
    sidebar.sync(show,s.modeling,tab==='item'&&!target);
    if(!show||compact)return;
    if(tab==='item'){
      item.hidden=!target;
      rotationChoice.closest('label').hidden=!target?.rotation;
      const distanceSuffix=target?readView().distanceSuffix:'';
      for(const {group,kind,inputs,locks} of fields){
        group.hidden=!target?.[kind];
        if(group.hidden)continue;
        for(const {button,bit,title,axis} of locks){
          button.hidden=!target.editable;button.disabled=s.locked;
          const pressed=!!(target.locks&(1<<bit));
          if(button.getAttribute('aria-pressed')!==String(pressed)){
            button.setAttribute('aria-pressed',String(pressed));button.innerHTML=workspaceIcons[pressed?'lock':'unlock'];
            button.title=(pressed?'解锁':'锁定')+title+' '+axis;
          }
        }
        inputs.forEach((input,i)=>{
          if((kind==='position'||kind==='dimensions')&&input.dataset.scrubSuffix!==distanceSuffix){
            input.dataset.scrubSuffix=distanceSuffix;input.dispatchEvent(new Event('range-ui'));
          }
          input.disabled=!target.editable||s.locked&&draft?.input!==input||kind==='dimensions'&&!target.dimensions[i];
          if(draft?.input!==input&&(force||!input.closest('[data-editing],[data-number-typing]')||editingTarget!==target.key)){
            const value=Number(target[kind][i].toFixed(6));
            if(input.value===''||input.valueAsNumber!==value)input.value=String(value);
          }
        });
      }
    }else if(tab==='tool'){
      tool.value=s.tool;operation.value=s.operation;tool.disabled=operation.disabled=s.locked;
      operation.closest('label').hidden=s.tool!=='select';
      syncSelectMenu(tool);syncSelectMenu(operation);
    }else{
      const settings=readView();
      for(const input of [optics.near,optics.far,...cursorFields]){
        if(input.dataset.scrubSuffix!==settings.distanceSuffix){input.dataset.scrubSuffix=settings.distanceSuffix;input.dispatchEvent(new Event('range-ui'));}
      }
      function syncNumber(input,value,disabled){
        input.disabled=disabled;
        if(Number.isFinite(value)&&(force||!input.closest('[data-dragging],[data-editing],[data-number-typing]'))){
          const next=Number(value.toPrecision(7));if(input.valueAsNumber!==next)input.value=String(next);
        }
      }
      for(const [key,input] of Object.entries(optics))syncNumber(input,settings[key],s.locked||(key==='lens'&&(settings.cameraFrame||s.projection==='orthographic')));
      autoClip.checked=!settings.manualClip;autoClip.disabled=s.locked;
      cameraLock.checked=settings.cameraLocked;cameraLock.disabled=s.locked||!settings.canLockCamera;
      orbitLock.checked=settings.orbitLocked;orbitLock.disabled=s.locked||settings.cameraFrame;
      showMarks.checked=settings.showMarks;syncCollections();
      cursorFields.forEach((input,i)=>syncNumber(input,settings.cursor[i],s.locked));
      projection.value=s.projection;projection.disabled=s.locked;
      syncSelectMenu(projection);
      for(const b of navigation.querySelectorAll('button[data-command]'))b.disabled=s.locked||(b.dataset.command==='focus'&&!s.hasSelection);
    }
  }
  refresh();
  return {refresh,toggle,dispose(){unmountPlugins();finish(true);sidebar.dispose();},refreshView(){if(open&&!settings.compact&&settings.tab==='view')refresh();},getState:()=>({sidebarOpen:open,sidebarCompact:settings.compact,sidebarTab:settings.tab,sidebarWidth:settings.width,sidebarEulerOrder:order,sidebarTransformOpen:item.open})};
}
