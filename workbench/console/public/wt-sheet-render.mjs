import {planTriplet,sharedBands,faceAspect,PANEL,GUN,KEEP,TRACK,HARDWARE} from './wt-sheet-plan.mjs';

const ink='#19181f',paper='#fff6f2',silver='#c4c3cc';
const cx=r=>r.x+r.w/2,cy=r=>r.y+r.h/2;
const surface=(w,h)=>new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true});
function polygon(g,color,...points){
  g.beginPath();g.moveTo(points[0],points[1]);
  for(let i=2;i<points.length;i+=2)g.lineTo(points[i],points[i+1]);
  g.closePath();g.fillStyle=color;g.fill();
}
function rectangle(g,color,x,y,w,h){
  g.fillStyle=color;g.fillRect(x,y,w,h);
}
function star(g,x,y,r){
  polygon(g,paper,x,y-r,x+r*.17,y-r*.17,x+r*.8,y,x+r*.17,y+r*.17,x,y+r,x-r*.17,y+r*.17,x-r*.8,y,x-r*.17,y-r*.17);
}
// Both sides use the same physical rear-to-front rhythm. Only ornaments
// reflect. Letters and source art stay upright in each individual view.
function ground(g,sheet,accent){
  const {view,w,h,rear,front}=sheet;
  const s=Math.max(1,front-rear)/8.7;
  rectangle(g,'#302f38',0,0,w,h);
  g.save();
  if(view===1){g.translate(w,0);g.scale(-1,1);}
  if(view===4){g.translate(0,h);g.rotate(-Math.PI/2);}
  const sy=view===4?(w-88)/3.8:s;
  const y=view===4?w/2:h-44-1.63*sy;
  g.translate(rear,y);g.scale(s,sy);
  polygon(g,ink,0,1.8,0,-.66,8.8,-1.52,5.1,1.8);
  polygon(g,accent,0,-.05,7.6,-1.43,5.8,-.73,2.3,-.28,0,.42);
  polygon(g,'#ffffff5c',1.1,-.24,6.5,-1.46,5.5,-1.05);
  polygon(g,ink,.3,.05,6.2,-1.15,4.7,-.39,2.3,-.26);
  polygon(g,accent,-.1,.67,7.4,-.32,6.2,.24,8.1,.12,2.7,1.03,3.4,.66);
  polygon(g,'#0007',-.3,.89,6.45,-.12,4.86,.46,1.3,1.04);
  polygon(g,paper,3.3,.72,7.92,-.06,5.39,.5,5.78,.29);
  polygon(g,ink,.1,1.75,.1,1.1,8.5,.36,9,1.86);
  polygon(g,accent,1.7,.88,5.7,.56,2.1,.88);
  polygon(g,ink,-.1,.15,1.35,.02,.19,.46,2.7,.24,0,.84);
  polygon(g,paper,0,.65,2.23,.2,.75,.58);
  polygon(g,accent,4.9,-.25,8.65,-.78,6.04,-.22,7.5,-.19,2.1,.25);
  polygon(g,paper,5.13,-.24,7.42,-.57,5.76,-.26);
  polygon(g,ink,4.02,.03,7.4,-.39,6.82,-.13);
  for(const [x,y] of [[.73,.32],[5.94,-.23],[6.6,.45]]){
    g.save();g.translate(x,y);g.rotate(-.14);
    g.strokeStyle='#ffefea9a';g.lineWidth=.005;
    g.beginPath();g.arc(0,0,.31,0,Math.PI*2);g.stroke();
    for(let k=0;k<60;k++){
      rectangle(g,'#ffefeaaf',.29,0,k%5?.018:.052,.006);
      g.rotate(Math.PI/30);
    }
    polygon(g,paper,-1.2,.043,.95,-.01,.09,.018);
    star(g,0,0,.092);g.restore();
  }
  if(view===4){
    polygon(g,accent,-.4,-1.7,4.6,-.95,1.75,-.92,2.4,-.4);
    polygon(g,accent,1,1.9,8.4,.63,5.9,1.49,6.7,1.72,2,1.38);
    polygon(g,paper,2.6,1.85,6.7,1.02,4,1.45);
  }
  for(const [x,y] of [[.48,.34],[3.6,-1.04],[5.4,.32],[6.65,-.53]]){
    g.save();g.translate(x,y);g.transform(1,-.16,-.5,1,0,0);
    g.beginPath();
    for(let j=0;j<10;j++)for(let i=0;i<29;i++){
      g.moveTo(i*.034+.014,j*.034);
      g.arc(i*.034,j*.034,.014*(1-i/31),0,2*Math.PI);
    }
    g.fillStyle='#100d1b9c';g.fill();g.restore();
  }
  for(const [x,y] of [[1.24,-.61],[4.45,.16],[6.24,-.32],[.76,.5]]){
    star(g,x,y,.083);star(g,x+.084,y-.045,.032);
  }
  g.restore();
}
function portrait(g,rect,art,box,accent,roof){
  const [l,t,r,b]=box;
  const x=cx(rect),y=cy(rect),u=rect.w/(r-l),v=rect.h/(b-t);
  const left=x-u*(l+r)/2,top=y-v*(t+b)/2;
  const a=rect.w*.5,d=rect.h*.5;
  g.save();g.translate(x,y);
  if(roof){
    // Echo the poster's offset strips outside the protected face.
    g.save();g.imageSmoothingQuality='high';
    g.beginPath();
    g.rect(-3.9*a,-2*d,2.6*a,.32*d);g.rect(-3*a,-1.6*d,1.9*a,.12*d);
    g.rect(1.25*a,.8*d,2.5*a,.45*d);g.rect(1.15*a,1.4*d,2.8*a,.15*d);
    g.clip();g.drawImage(art,left-x-a,top-y,u*1.46,v*1.46);g.restore();
  }
  g.beginPath();g.arc(0,0,Math.max(a,d)*1.92,0,2*Math.PI);
  g.fillStyle=accent;g.fill();g.strokeStyle=paper;g.lineWidth=2;g.stroke();
  // The cut always contains the full marked face. Keep hair and sleeves
  // outside it, clipping them to the ink silhouette in the final pass.
  g.save();
  polygon(g,ink,-a*3.45,d*2,-a*1.38,-d*2.45,a*3.55,-d*2.83,a*1.44,d*2.24);
  g.clip();
  g.imageSmoothingQuality='high';g.drawImage(art,left-x,top-y,u,v);
  g.restore();
  polygon(g,accent,-3.8*a,1.95*d,-1.28*a,-2.48*d,-2.51*a,.07*d);
  polygon(g,paper,1.25*a,2.65*d,3.86*a,-3*d,2.8*a,-.93*d);
  star(g,-a*1.52,-d*.81,.29*d);star(g,1.44*a,d*.58,.15*d);
  g.restore();
}
function lettering(g,r,text,headline,accent,barrel=false){
  if(!text)return;
  const {x,y,w,h}=r;
  g.save();
  if(!barrel){
    polygon(g,ink,x-.085*w,y+h,x,y,x+1.1*w,y,x+w,y+h);
    if(headline){
      polygon(g,ink,x-w*.35,y+h*1.25,x+w*.21,y+h*.15,x+w*1.34,y-h*.21,x+w*.84,y+h*.98);
      polygon(g,silver,x+w*.15,y+h*1.01,x+w*1.31,y+h*.74,x+w*.96,y+h);
    }
  }
  g.beginPath();g.rect(x,y,w,h);g.clip();
  g.font=headline?'italic bold 100px Georgia, serif':'bold 100px Arial, sans-serif';
  const measure=g.measureText(text);
  const l=measure.actualBoundingBoxLeft,sw=l+measure.actualBoundingBoxRight;
  const sh=measure.actualBoundingBoxAscent+measure.actualBoundingBoxDescent;
  if(sw>0&&sh>0){
    g.save();
    g.translate(x+.035*w,y+(headline ? .05 : .18)*h);g.scale(w*.93/sw,h*(headline ? .90 : .64)/sh);
    g.fillStyle=paper;g.fillText(text,l,measure.actualBoundingBoxAscent);
    if(headline&&!barrel&&text.includes(' ')){
      const split=g.measureText(text.slice(0,text.indexOf(' '))).width;
      g.beginPath();g.rect(l+split,0,sw,sh);g.clip();
      g.fillStyle=accent;g.fillText(text,l,measure.actualBoundingBoxAscent);
    }
    g.restore();
  }
  if(!barrel&&headline)polygon(g,accent,x,y+h*.89,x+w*.64,y+h*.37,x+w*.23,y+h*.78);
  else if(!barrel)rectangle(g,accent,x,y,w*.014,h);
  g.restore();
}

export function makeSheets(sheets,art,{box,title,subtitle,accent,code,short,variant=0}){
  const aspect=faceAspect(art,box);
  if(!/^#[0-9a-f]{6}$/i.test(accent)||!title.trim())throw Error('请填写主字并选择主题色');
  const ratio=Math.min(8,Math.max(2.5,Array.from(title).reduce((n,c)=>n+(c.codePointAt(0)>255?1:.56),0)));
  const layouts=planTriplet(sheets,aspect,ratio,variant,{subtitle:!!subtitle,code:!!code});
  const bands=sharedBands(sheets);
  return sheets.map((sheet,index)=>{
    const {w,h,data,view,wheels,scale}=sheet;
    const layout=layouts[index];
    const {face,title:label,aux,stamp,notes,top}=layout;
    const g=surface(w,h);
    ground(g,sheet,accent);
    if(face){
      portrait(g,face,art,box,accent,top);
    }
    const items=[face,label,subtitle&&aux,code&&stamp].filter(Boolean);
    // Letterpress backings can bleed beyond the text. Reserve the other
    // rectangles even when their artwork has not been drawn yet.
    function reserve(rect,draw){
      if(!rect)return;
      g.save();g.beginPath();g.rect(0,0,w,h);
      for(const r of items)if(r!==rect)g.rect(r.x-1,r.y-1,r.w+2,r.h+2);
      g.clip('evenodd');draw();g.restore();
    }
    reserve(label,()=>lettering(g,label,title,true,accent));
    reserve(subtitle&&aux,()=>lettering(g,aux,subtitle,false,accent));
    reserve(code&&stamp,()=>{
      const {x,y,w,h}=stamp;
      polygon(g,accent,x-14,y+h+3,x-3,y-3,x+w+15,y-3,x+w+3,y+h+3);
      lettering(g,stamp,code,true,accent,true);
    });
    const layer=g.getImageData(0,0,w,h);
    rectangle(g,'#282830',0,0,w,h);
    for(const {x,y,r} of wheels){
      g.beginPath();g.arc(x,y,r*.86,0,Math.PI*2);
      g.strokeStyle=accent;g.lineWidth=Math.max(1.5,r*.057);g.stroke();
    }
    const band=bands[index];
    const gear=g.getImageData(0,0,w,h).data;
    rectangle(g,ink,0,0,w,h);
    if(band){
      const x=top?band.y:band.x,b=top?band.h:band.w;
      const stripe=(color,start,length)=>top?rectangle(g,color,0,start,w,length):rectangle(g,color,start,0,length,h);
      stripe(accent,x,b);
      stripe(silver,x,3);stripe(silver,x+b-3,3);
      const end=view===0?w-44-scale*.32:44+scale*.32;
      stripe(silver,end-scale*.07,scale*.14);
      stripe(accent,end-scale*.052,scale*.104);
      if(!top&&short){
        const rw=Math.min(b-10,band.h*2.15);
        lettering(g,{x:x+(b-rw)/2,y:band.y+4,w:rw,h:band.h-8},short,true,accent,true);
      }
    }else if(!top)notes.push('未定位炮管粗段');
    const gun=g.getImageData(0,0,w,h).data;
    const pixels=layer.data;
    for(let i=0;i<data.length;i+=4){
      const cls=data[i];
      if(!cls){pixels[i+3]=0;continue;}
      const gray=cls===TRACK||cls===KEEP?61:cls===HARDWARE?52:0;
      const from=cls===PANEL?pixels:cls===GUN?gun:gear;
      const factor=(.44+data[i+1]/310)*(data[i+3] ? .57 : 1);
      for(let j=0;j<3;j++)pixels[i+j]=(gray||from[i+j])*factor;
    }
    g.putImageData(layer,0,0);
    return {canvas:g.canvas,layout,view,band,scale};
  });
}
