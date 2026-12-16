import {viewIcons} from './viewport-navigation-icons.mjs';
import {bindViewDrag} from './viewport-navigation.mjs';
import {canvasWheelFactor} from './uv-selection-geometry.mjs';

export function createViewportNavigation(stage,{projection,frame,lock,ready,move,start,end,commit,panFrame,tr=zh=>zh}){
  const nav=document.createElement('div');
  nav.className='viewport-nav';
  nav.setAttribute('role','group');nav.setAttribute('aria-label',tr('视口导航','Viewport navigation'));
  function button(icon,label,title,action){
    const control=document.createElement('button');
    control.type='button';control.title=title;
    if(action)control.onclick=action;
    control.innerHTML=viewIcons[icon];control.setAttribute('aria-label',label);
    nav.append(control);return control;
  }
  const zoomButton=button('zoom',tr('缩放视图','Zoom view'),tr('上下拖动缩放','Drag vertically to zoom'));
  const panButton=button('pan',tr('平移视图','Pan view'),tr('拖动平移','Drag to pan'));
  const frameButton=frame&&button('camera_unselected','相机视图','相机视图 · 小键盘 0',frame);
  const projectionButton=button('perspective',tr('正交视图','Orthographic view'),tr('切换透视／正交 · 小键盘 5','Toggle projection · Numpad 5'),projection);
  const lockButton=lock&&button('unlocked','锁定相机到视图','导航时移动工程相机',lock);
  stage.append(nav);
  const pan=(dx,dy)=>move('pan',[dx,dy]);
  const zoom=(_dx,dy)=>move('zoom',canvasWheelFactor(-dy,2/stage.clientHeight));
  if(panFrame)bindViewDrag(stage,{capture:true,accept:panFrame,ready,start,move:pan,end});
  for(const [control,drag] of [[zoomButton,zoom],[panButton,pan]]){
    bindViewDrag(control,{ready,start,move:drag,end});
    control.addEventListener('keydown',event=>{
      const delta={ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16]}[event.key];
      if(!delta||!ready()||(control===zoomButton&&!delta[1]))return;
      event.preventDefault();event.stopPropagation();
      drag(...delta);commit?.();
    });
  }
  return {nav,frameButton,projectionButton,lockButton};
}
