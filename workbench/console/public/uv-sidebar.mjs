import {uvBounds} from './uv-topology.mjs';

export function createUVSidebar({panel,options,cursor,button,make,toggle,toggles,apply,atlas,update,fit,frameSelection,actual}){
  const pages=make('div','uv-pages'),tabs=make('div','uv-tabs');
  panel.setAttribute('aria-label','UV 侧栏');
  tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','UV 面板');
  tabs.setAttribute('aria-orientation','vertical');
  tabs.append(button('关闭侧栏','close',()=>toggle('panel'),'N'));
  panel.append(pages,tabs);
  const sections=['图像','工具','视图'].map((name,i)=>{
    const tab=button(name,null,()=>{options.tab=i;update();});
    tab.setAttribute('role','tab');tabs.append(tab);
    const page=make('div','uv-page');page.setAttribute('role','tabpanel');page.setAttribute('aria-label',name);
    pages.append(page);
    tab.onkeydown=e=>{
      if(!['ArrowUp','ArrowDown'].includes(e.key))return;
      e.stopPropagation();e.preventDefault();
      const next=sections[(i+(e.key==='ArrowDown'?1:2))%3].tab;
      next.click();next.focus();
    };
    return {tab,page};
  });
  const section=(i,title)=>{
    const root=make('details');
    root.open=!options.collapsed?.[title];
    root.append(make('summary','',title));
    root.ontoggle=()=>{
      if(!!options.collapsed?.[title]===!root.open)return;
      options.collapsed={...options.collapsed,[title]:!root.open};update();
    };
    const body=make('div','uv-fields');root.append(body);sections[i].page.append(root);return body;
  };
  const row=(parent,...items)=>{
    const div=make('div','uv-mirror');div.append(...items);parent.append(div);return div;
  };
  const field=(parent,title,props,change)=>{
    const label=make('label','',title),input=make('input');
    Object.assign(input,props);input.setAttribute('aria-label',title);
    label.append(input);parent.append(label);input.onchange=()=>change(input);return input;
  };
  const check=(parent,key,title)=>{
    const input=field(parent,title,{type:'checkbox'},()=>toggle(key));
    toggles.push([input,key]);
  };
  const unit=()=>options.pixelUnits?4096:1;
  let bounds,ready=false;
  const transform=section(0,'UV 顶点'),summary=make('div','uv-panel-text');
  transform.append(summary);
  check(transform,'pixelUnits','像素坐标');
  const inputs=['中心 U','中心 V','宽度','高度'].map((name,i)=>
    field(transform,name,{type:'number',step:'any',min:'0'},input=>{
      const value=input.valueAsNumber/unit();
      if(ready&&bounds&&Number.isFinite(value)){
        const {center:[u,v],width,height}=bounds;
        if(i===0)apply([value-u,0]);
        if(i===1)apply([0,1-value-v]);
        if(i===2&&value>0&&width)apply([0,0],0,value/width,1,true);
        if(i===3&&value>0&&height)apply([0,0],0,1,value/height,true);
      }
      update();
    }));
  const reflect=row(transform,button('镜像 U',null,()=>apply([0,0],0,-1,1)),button('镜像 V',null,()=>apply([0,0],0,1,-1)));
  const info=section(0,'图像'),source=make('strong'),stats=make('div','uv-panel-text');
  info.append(source,make('div','uv-panel-text','4096 × 4096 px'),stats);
  const active=section(1,'活动工具'),name=make('strong');
  active.append(name);check(active,'snap','像素吸附');check(active,'cursorPivot','以游标为中心');check(active,'link','同步物体选择');
  const layout=section(1,'UV 布局');
  const unwrap=button('自动展开…',null,()=>atlas('unwrap'),'U'),pack=button('自动打包…',null,()=>atlas('pack'),'Ctrl P');
  row(layout,unwrap,pack);
  layout.append(make('div','uv-panel-text','作用于当前纹理集的全部 UV'));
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
    if(Number.isFinite(input.valueAsNumber))cursor[i]=i?1-input.valueAsNumber/unit():input.valueAsNumber/unit();
    update();
  }));
  const setCursor=point=>{cursor.splice(0,2,...point);update();};
  const toSelected=button('到所选',null,()=>bounds&&setCursor(bounds.center));
  row(placement,button('原点',null,()=>setCursor([0,1])),button('中心',null,()=>setCursor([.5,.5])),toSelected);
  const grid=section(2,'网格');
  check(grid,'grid','显示网格');check(grid,'fixedGrid','固定细分');
  const divisions=slider(grid,'divisions','细分数',2,128);
  function show(input,value){
    const next=value==null?'':String(Number((value*unit()).toFixed(options.pixelUnits?2:6)));
    if(input.value!==next&&document.activeElement!==input){
      input.value=next;input.dispatchEvent(new Event('range-ui'));
    }
  }
  return ({mesh,vertices,pending,material,tool})=>{
    sections.forEach(({tab,page},i)=>{
      page.hidden=i!==options.tab;
      tab.setAttribute('aria-selected',String(!page.hidden));tab.tabIndex=page.hidden?-1:0;
    });
    ready=!!mesh&&!pending;
    bounds=vertices.size?uvBounds(mesh.points,vertices):null;
    summary.textContent=bounds?'已选 '+vertices.size+' 个顶点':'未选择 UV';
    const values=bounds?[bounds.center[0],1-bounds.center[1],bounds.width,bounds.height]:[];
    inputs.forEach((input,i)=>{
      input.max=String(unit());input.disabled=!ready||!bounds||(i>=2&&!values[i]);
      show(input,values[i]);
    });
    for(const b of reflect.children)b.disabled=!ready||!bounds;
    source.textContent=material||'未选择纹理集';
    stats.textContent=mesh?mesh.groups[3].length+' 个岛 · '+mesh.groups[2].length+' 个面':'';
    name.textContent=tool;
    frame.disabled=toSelected.disabled=!bounds;
    unwrap.disabled=pack.disabled=!ready;
    show(coords[0],cursor[0]);show(coords[1],1-cursor[1]);
    divisions.disabled=!options.fixedGrid||!options.grid;
  };
}
