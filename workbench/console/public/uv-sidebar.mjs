import {markingLabel} from './uv-marking.mjs';
import {tileOrigin} from './uv-page-navigation.mjs';
import {uvBounds} from './uv-topology.mjs';

export function createUVSidebar({resolution,pages,options,cursor,button,make,toggle,toggles,apply,atlas,arrange,marking,update,fit,frameSelection,actual}){
  const section=(i,title)=>{
    const root=make('details');
    root.open=!options.collapsed?.[title];
    root.append(make('summary','',title));
    root.ontoggle=()=>{
      if(!!options.collapsed?.[title]===!root.open)return;
      options.collapsed={...options.collapsed,[title]:!root.open};update();
    };
    pages.get(i).body.append(root);return root;
  };
  const row=(parent,...items)=>{
    const div=make('div','uv-mirror');div.append(...items);parent.append(div);return div;
  };
  const field=(parent,title,props,change)=>{
    const label=make('label'),input=make('input');
    Object.assign(input,props);input.setAttribute('aria-label',title);
    if(props.type==='checkbox'){
      label.className='model-view-check';label.append(input,title);
    }else label.append(make('span','',title),input);
    parent.append(label);input.onchange=()=>change(input);return input;
  };
  const check=(parent,key,title)=>{
    const input=field(parent,title,{type:'checkbox'},()=>toggle(key));
    if(key==='keepPaint')input.title='UV 1 在同一瓦片内随动。1001 以外仅保留独立贴图和蒙版。';
    toggles.push([input,key]);
  };
  let tilePixels,offset=[0,0];
  const unit=i=>options.pixelUnits?tilePixels??resolution(i):1;
  let bounds,ready=false;
  const transform=section(0,'UV 顶点'),summary=make('div','uv-panel-text');
  transform.append(summary);
  check(transform,'pixelUnits','像素坐标');
  const inputs=['中心 U','中心 V','宽度','高度'].map((name,i)=>
    field(transform,name,{type:'number',step:'any',min:'0'},input=>{
      const value=input.valueAsNumber/unit(i);
      if(ready&&bounds&&Number.isFinite(value)){
        const {center:[u,v],width,height}=bounds;
        if(i===0)apply([value+offset[0]-u,0]);
        if(i===1)apply([0,1+offset[1]-value-v]);
        if(i===2&&value>0&&width)apply([0,0],0,value/width,1,true);
        if(i===3&&value>0&&height)apply([0,0],0,1,value/height,true);
      }
      update();
    }));
  const reflect=row(transform,button('镜像 U',null,()=>apply([0,0],0,-1,1)),button('镜像 V',null,()=>apply([0,0],0,1,-1)));
  const align=button('对齐与分布',null,arrange,'Shift W');
  row(transform,align);check(transform,'keepPaint','移动 UV 时保持涂装');
  const info=section(0,'图像'),source=make('strong'),stats=make('div','uv-panel-text');
  const dimensions=make('div','uv-panel-text');info.append(source,dimensions,stats);
  const active=section(1,'活动工具'),name=make('strong');
  active.append(name);check(active,'snap','像素吸附');check(active,'cursorPivot','以游标为中心');check(active,'link','同步物体选择');
  const layout=section(1,'UV 布局');
  const mark=button('参数化图形',null,marking);
  row(layout,mark);
  const unwrap=button('自动展开',null,()=>atlas('unwrap'),'U'),pack=button('自动打包',null,()=>atlas('pack'),'Ctrl P');
  row(layout,unwrap,pack);
  const scope=make('div','uv-panel-text');layout.append(scope);
  const display=section(2,'显示');
  for(const [key,label] of [['image','贴图'],['overlay','UV 叠加层'],['wire','内部边']])check(display,key,label);
  function slider(parent,key,title,min,max){
    const input=field(parent,title,{type:'number',min,max,step:1,value:options[key]},el=>{
      el.value=options[key];update();
    });
    input.oninput=()=>{
      if(input.value!==''){options[key]=Math.max(min,Math.min(max,Math.round(input.valueAsNumber)));update();}
    };
    if(max===100)input.dataset.scrubSuffix='%';
    return input;
  }
  slider(display,'opacity','贴图强度',0,100);
  slider(display,'wireOpacity','内部线条',0,100);
  const frame=button('聚焦所选',null,frameSelection,'F');
  row(display,button('适应',null,fit,'Home'),button('100%',null,actual),frame);
  const placement=section(2,'二维游标');
  const coords=['游标 U','游标 V'].map((label,i)=>field(placement,label,{type:'number',step:'any'},input=>{
    if(Number.isFinite(input.valueAsNumber))cursor[i]=offset[i]+(i?1-input.valueAsNumber/unit(i):input.valueAsNumber/unit(i));
    update();
  }));
  const setCursor=point=>{cursor.splice(0,2,...point);update();};
  const cursorPage=make('div','uv-panel-text');placement.append(cursorPage);
  const toSelected=button('到所选',null,()=>bounds&&setCursor(bounds.center));
  row(placement,button('原点',null,()=>setCursor([offset[0],offset[1]+1])),button('中心',null,()=>setCursor([offset[0]+.5,offset[1]+.5])),toSelected);
  const grid=section(2,'网格');
  check(grid,'grid','显示网格');check(grid,'fixedGrid','固定细分');
  const divisions=slider(grid,'divisions','细分数',2,128);
  function show(input,value,i){
    const next=value==null?'':String(Number((value*unit(i)).toFixed(options.pixelUnits?2:6)));
    if(input.value!==next&&document.activeElement!==input){
      input.value=next;input.dispatchEvent(new Event('range-ui'));
    }
  }
  return ({mesh,vertices,uvSet,keepPaint,pending,material,tool,tile,side})=>{
    tilePixels=side;
    offset=tileOrigin(options.pixelUnits?tile:undefined);
    cursorPage.hidden=!(tile&&options.pixelUnits);
    cursorPage.textContent=cursorPage.hidden?'':'瓦片 '+tile+' 内的像素坐标';
    dimensions.textContent=tile?'UDIM '+tile+'　'+side+' × '+side+' px':resolution()+' × '+resolution(1)+' px';
    ready=!!mesh&&!pending;
    bounds=vertices.size?uvBounds(mesh.points,vertices):null;
    summary.textContent=bounds?'已选 '+vertices.size+' 个顶点'+(options.pixelUnits&&tile?'　瓦片 '+tile:''):'未选择 UV';
    const values=bounds?[bounds.center[0]-offset[0],1+offset[1]-bounds.center[1],bounds.width,bounds.height]:[];
    inputs.forEach((input,i)=>{
      input.max=String(unit(i)*(keepPaint&&(!tile||options.pixelUnits)?1:i%2?100:10));
      input.dataset.scrubSpeed=options.pixelUnits?'1':'.01';
      input.dataset.scrubDisplayMax=String(unit(i)*Math.max(1,Math.ceil(values[i]??1)));
      input.disabled=!ready||!bounds||(i>=2&&!values[i]);
      show(input,values[i],i);
    });
    for(const b of reflect.children)b.disabled=!ready||!bounds;
    align.disabled=!ready||!bounds;
    source.textContent=material||'未选择纹理集';
    stats.textContent=mesh?mesh.groups[3].length+' 个岛 · '+mesh.groups[2].length+' 个面':'';
    name.textContent=tool;
    frame.disabled=toSelected.disabled=!bounds;
    unwrap.disabled=pack.disabled=!ready;
    mark.disabled=!ready;
    mark.title=markingLabel(vertices.size,uvSet);
    mark.setAttribute('aria-label',mark.title);
    mark.textContent=uvSet?(vertices.size?'选区转图形（UV 1）':'新建图形（UV 1）'):mark.title;
    scope.textContent=options.link?'同步选择时按选中的岛处理。空选时，需勾选「处理整个纹理集」才能应用。':'先选岛可只调整局部，未选时处理全部';
    show(coords[0],cursor[0]-offset[0],0);show(coords[1],1+offset[1]-cursor[1],1);
    divisions.disabled=!options.fixedGrid||!options.grid;
  };
}
