import {element} from './surface-addon.mjs';

// Keep normalized coordinates in source space so a single mark survives
// plate changes, mirrored viewpoints and rotations of the artwork.
export function markSubject(box,art,subject,commit){
  const dialog=element(box,'dialog','','wt-subject');
  dialog.setAttribute('aria-label','框选五官');
  element(dialog,'strong','拖框圈住双眼和嘴');
  element(dialog,'p','框内须落在同一安全板面。框外的发梢和衣服可以跨缝。');
  const canvas=element(dialog,'canvas'),g=canvas.getContext('2d');
  canvas.width=art.width;canvas.height=art.height;
  const row=element(dialog,'div','','assist-row');
  const cancel=element(row,'button','取消'),ok=element(row,'button','确认范围');
  cancel.type=ok.type='button';
  let start,rect=subject;
  function draw(){
    g.putImageData(art,0,0);
    ok.disabled=!rect;
    if(!rect)return;
    const [x,y,r,b]=rect.map((v,i)=>v*(i%2?art.height:art.width));
    g.beginPath();g.rect(0,0,art.width,art.height);g.rect(x,y,r-x,b-y);
    g.fillStyle='#111a';g.fill('evenodd');
    g.strokeStyle='#3cf5e9';g.lineWidth=2*art.width/canvas.getBoundingClientRect().width;
    g.strokeRect(x,y,r-x,b-y);
    ok.disabled=r-x<2||b-y<2;
  }
  function coords(e){
    const r=canvas.getBoundingClientRect();
    return [(e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height].map(v=>Math.max(0,Math.min(1,v)));
  }
  canvas.onpointerdown=e=>{
    if(e.button!==0||start)return;
    canvas.setPointerCapture(e.pointerId);
    start=coords(e);
  };
  canvas.onpointermove=e=>{
    if(!start||!canvas.hasPointerCapture(e.pointerId))return;
    const [x,y]=start,[a,b]=coords(e);
    rect=[Math.min(x,a),Math.min(y,b),Math.max(x,a),Math.max(y,b)];
    draw();
  };
  canvas.onpointerup=e=>{canvas.onpointermove(e);start=null;};
  canvas.onpointercancel=()=>{start=null;rect=subject;draw();};
  cancel.onclick=()=>dialog.close();
  ok.onclick=()=>{dialog.close();commit(rect);};
  dialog.onclose=()=>dialog.remove();
  dialog.showModal();draw();
}
