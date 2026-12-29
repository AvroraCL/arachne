import {Matrix4,Quaternion,Vector3,Vector2} from 'three';
import {applyModelDeform,modelDeformPlan} from './uv-selection-geometry.mjs';
import {writeVertexPositions,rebuildModelGeometry} from './model-edit-steps.mjs';
import {falloffs,radiusLabel} from './model-proportional.mjs';

const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const point=new Vector3();
function screen(camera,rect,v){
  const p=point.copy(v).project(camera);
  return new Vector2((p.x+1)*rect.width/2,(1-p.y)*rect.height/2);
}

// Source vertex IDs, local mirror planes and transforms belong to one
// object, even when several objects share a material or a GLB mesh.
export function editIslands(primitives,seeds){
  const owners=new Map(),parts=new Map();
  for(const p of primitives){
    const key=p.owner??0;
    if(!owners.has(key))owners.set(key,{primitives:[],seeds:[]});
    const group=owners.get(key);
    group.primitives.push(p);parts.set(p.mesh,group);
  }
  for(const seed of seeds){
    const group=parts.get(seed.mesh);
    if(!group)throw Error('选区所属网格已不可见，请重新选择');
    group.seeds.push(seed);
  }
  return [...owners.values()].filter(g=>g.seeds.length);
}

// The Rust plan is built once per gesture. Every preview starts from the same
// position buffer, including after reversing direction or shrinking the radius.
export function createDeformation({context,primitives,seeds,mode,edit,release,origins,center}){
  const groups=editIslands(primitives,seeds);
  if(!groups.length)throw Error('请先选择可见网格元素');
  if(groups.length>1&&mode.endsWith('Slide'))throw Error('请逐个物体滑移');
  const islands=origins&&Map.groupBy(origins,part=>part.mesh);
  const plans=groups.map(g=>{
    const world=g.primitives[0].object.matrixWorld;
    const plan=modelDeformPlan(g.primitives,g.seeds,mode,world);
    if(!islands)return plan;
    // Rust reports the nearest source vertex, shared across UV seams. Source
    // IDs are object-local, so never look them up outside this owner.
    const shifts=new Map(),inverse=world.clone().invert();
    const anchor=center.clone().applyMatrix4(inverse);
    for(const {mesh,topology} of g.primitives){
      for(const part of islands.get(mesh)??[]){
        const shift=part.origin.clone().applyMatrix4(inverse).sub(anchor);
        for(const i of part.vertices)shifts.set(topology.vertices[i],shift);
      }
    }
    for(const t of plan.targets){
      const n=t.vertices.length,extra=new Float64Array(n*4);
      extra.set(t.distances);
      for(let i=0;i<n;i++)shifts.get(t.seeds[i]).toArray(extra,n+i*3);
      t.distances=extra;
    }
    return plan;
  });
  const targets=plans.flatMap(p=>p.targets),rails=plans[0].rails;
  const byId=new Map(primitives.map(p=>[p.mesh,p.object]));
  const roots=[],frames=targets.map(({mesh,vertices,positions,tracks,distances})=>{
    const object=byId.get(mesh),world=object.matrixWorld.clone(),inverse=world.clone().invert();
    const frame=new Float64Array(55);
    frame.set(world.elements,16);frame.set(inverse.elements,32);
    roots.push(object);
    return {mesh,object,world,inverse,tracks,vertices,frame,geometry:object.geometry,
      source:new Float64Array(positions),positions:new Float64Array(positions),
      extra:rails.length?new Float64Array(positions.length):islands?distances:new Float64Array(distances)};
  });
  function write(f,final=false){
    const geometry=edit(f.object);
    writeVertexPositions(geometry.attributes.position,f);
    rebuildModelGeometry(geometry,{normals:final});
  }
  function restore(){
    for(const f of frames){
      if(f.geometry===f.object.userData.original.geometry)release(f.object);
      else{f.positions.set(f.source);write(f);}
    }
    context.updateModelBounds(roots);
  }
  function finish(accept){
    if(!accept){restore();return null;}
    const targets=[];
    for(const f of frames){
      const vertices=[],positions=[];
      for(let i=0;i<f.vertices.length;i++){
        const j=i*3,p=f.positions,s=f.source;
        if(p[j]===s[j]&&p[j+1]===s[j+1]&&p[j+2]===s[j+2])continue;
        vertices.push(f.vertices[i]);positions.push(p[j],p[j+1],p[j+2]);
      }
      if(vertices.length)targets.push({mesh:f.mesh,vertices,positions});
    }
    if(!targets.length){restore();return null;}
    const step={type:'vertexPositions',targets};
    if(JSON.stringify(step).length>2*1024*1024){
      restore();throw Error('本次移动的顶点过多，请缩小选区或影响半径');
    }
    for(const f of frames)write(f,true);
    context.updateModelBounds(roots);
    return step;
  }
  function soften(delta,pivot,rotation,radius,curve){
    const q=rotation?new Quaternion().setFromRotationMatrix(delta).normalize():null;
    const axis=q?new Vector3(q.x,q.y,q.z).normalize():null;
    const angle=q?2*Math.atan2(Math.hypot(q.x,q.y,q.z),q.w):0;
    for(const f of frames){
      const local=new Matrix4().multiplyMatrices(f.inverse,delta).multiply(f.world);
      f.frame.set(local.elements);
      if(rotation){
        pivot.toArray(f.frame,48);axis.toArray(f.frame,51);
        f.frame[54]=angle>Math.PI?angle-2*Math.PI:angle;
      }
      applyModelDeform(f.source,f.extra,f.frame,radius,islands?curve+8:curve,f.positions);
      write(f);
    }
    context.updateModelBounds(roots);
  }
  function slide(choices,factor){
    for(const f of frames){
      for(const [i,index] of f.tracks.entries()){
        const end=rails[index][choices[index]];
        if(!end)throw Error('此方向没有可滑移的邻边');
        f.extra.set(end,i*3);
      }
      applyModelDeform(f.source,f.extra,f.frame,factor,6,f.positions);
      write(f);
    }
    context.updateModelBounds(roots);
  }
  return {soften,slide,frames,rails,finish};
}

export function proportionalPreview(context,deform,settings,pivot,tool){
  const {canvas}=context,rect=canvas.getBoundingClientRect(),camera=context.getCamera();
  const circle=document.createElement('div');circle.className='model-influence-radius';
  canvas.parentElement.append(circle);
  const right=new Vector3().setFromMatrixColumn(camera.matrixWorld,0);
  const pxPerUnit=v=>Math.max(.001,screen(camera,rect,v).distanceTo(screen(camera,rect,v.clone().add(right))));
  let radius=settings.radius||clamp(Math.min(115,rect.height*.24)/pxPerUnit(pivot),.000001,10000);
  let changed=false;
  const position=new Vector3();
  function display(){
    const {x,y}=screen(camera,rect,position),d=Math.min(50000,2*radius*pxPerUnit(position));
    Object.assign(circle.style,{left:x+'px',top:y+'px',width:d+'px',height:d+'px'});
  }
  position.copy(pivot);display();
  return {get label(){return (settings.connected?'仅相连 · ':'')+falloffs[settings.curve]+' · 半径 '+radiusLabel(radius)+' · 滚轮调节';},
    move(delta){
      position.copy(pivot).applyMatrix4(delta);display();
      deform.soften(delta,pivot,tool==='rotate',radius,settings.curve);
    },
    wheel(event){
      if(!event.deltaY)return;
      const ticks=event.deltaMode===0?clamp(event.deltaY/80,-3,3):Math.sign(event.deltaY);
      radius=clamp(radius*Math.pow(1.18,ticks),.000001,10000);changed=true;
    },
    finish(accept){circle.remove();return {step:deform.finish(accept),radius:changed?radius:null};}
  };
}


// GG keeps the selected chain aligned. Vertex mode chooses an incident edge
// from the cursor direction; F cycles even through nearly end-on edges.
export function slidePreview({context,deform,pointer,edge,notify,finish,consumeFollowup}){
  const {canvas}=context,rect=canvas.getBoundingClientRect(),camera=context.getCamera();
  const start=new Vector2(pointer?.clientX-rect.left,pointer?.clientY-rect.top);
  const events=new AbortController(),{signal}=events,options={capture:true,signal};
  const rails=deform.rails.map(()=>null),choices=new Uint32Array(rails.length);
  for(const {tracks,source,world} of deform.frames)for(const [i,track] of tracks.entries()){
    if(rails[track])continue;
    const project=p=>screen(camera,rect,p.applyMatrix4(world));
    const origin=project(new Vector3().fromArray(source,i*3));
    const paths=[];
    for(const [index,end] of deform.rails[track].entries())if(end){
      const direction=project(new Vector3(...end)).sub(origin);
      paths.push({index,direction,length:direction.length(),axis:direction.clone().normalize()});
    }
    paths.sort((a,b)=>b.length-a.length);rails[track]={origin,paths};
  }
  if(!Number.isFinite(start.x+start.y))start.copy(rails[0].origin);
  const ref=rails.reduce((a,b)=>b.origin.distanceToSquared(start)<a.origin.distanceToSquared(start)?b:a);
  const guides=document.createElementNS('http://www.w3.org/2000/svg','svg');
  guides.classList.add('model-cut-overlay','model-slide-overlay');
  const lines=ref.paths.map(path=>{
    const line=document.createElementNS(guides.namespaceURI,'line');
    const {x,y}=ref.origin;
    for(const [k,v] of Object.entries({x1:x,y1:y,x2:x+path.direction.x,y2:y+path.direction.y}))line.setAttribute(k,v);
    guides.append(line);return line;
  });
  canvas.parentElement.append(guides);
  const delta=new Vector2();
  let entry='',manual=-1,travel=0,factor=0,valid=true,current=ref.paths[0],frame=0,shift=false,snap=false;
  const best=(paths,vector)=>paths.reduce((a,b)=>a.axis.dot(vector)>=b.axis.dot(vector)?a:b);
  function update(){
    cancelAnimationFrame(frame);frame=0;
    const numeric=entry!==''&&entry!=='-'&&entry!=='.'&&entry!=='-.';
    const value=numeric?Number(entry):0;
    valid=!entry||numeric&&Number.isFinite(value)&&Math.abs(value)<1;
    if(manual>=0)current=ref.paths[manual%ref.paths.length];
    else if(delta.lengthSq()>1)current=best(ref.paths,delta);
    else current=ref.paths[0];
    if(entry.startsWith('-'))current=best(ref.paths,current.axis.clone().negate());
    // F changes the rail, not the amount. Once the rail is explicit, use
    // pointer distance so even a foreshortened or opposite edge can slide.
    const progress=manual<0?delta.dot(current.axis)/Math.max(24,current.length):delta.length()/travel;
    let next=numeric?Math.abs(value):progress*(shift?.1:1);
    if(!numeric&&snap)next=Math.round(next*10)/10;
    if(valid)factor=clamp(next,0,.9999);
    for(const [i,rail] of rails.entries()){
      choices[i]=edge||rail===ref?current.index:best(rail.paths,current.axis).index;
    }
    for(const [i,line] of lines.entries())line.classList.toggle('active',ref.paths[i]===current);
    if(valid)deform.slide(choices,factor);
    context.request();notify();
  }
  function stop(e){e.preventDefault();e.stopImmediatePropagation();}
  function confirm(){update();if(valid)finish(true);}
  window.addEventListener('pointermove',e=>{
    stop(e);delta.set(e.clientX-rect.left-start.x,e.clientY-rect.top-start.y);
    shift=e.shiftKey;snap=e.ctrlKey||e.metaKey;
    if(!frame)frame=requestAnimationFrame(update);
  },options);
  window.addEventListener('pointerdown',e=>{
    stop(e);consumeFollowup('pointerup');
    if(e.button===2){consumeFollowup('contextmenu');finish(false);}
    else if(e.button===0)confirm();
  },options);
  window.addEventListener('keydown',e=>{
    stop(e);
    if(e.key==='Escape'||(e.ctrlKey||e.metaKey)&&e.code==='KeyZ'){finish(false);return;}
    if(e.key==='Enter'){confirm();return;}
    if(e.code==='KeyF'&&!e.repeat){
      if(frame)update();
      manual=(ref.paths.indexOf(current)+1)%ref.paths.length;
      if(!travel){
        const alignment=delta.clone().normalize().dot(current.axis);
        travel=alignment>.01?Math.max(24,current.length)/alignment:Math.max(24,ref.paths[manual].length);
      }
      if(entry.startsWith('-'))entry=entry.slice(1);
    }
    if(e.key==='Backspace')entry=entry.slice(0,-1);
    if(e.key==='-')entry=entry.startsWith('-')?entry.slice(1):'-'+entry;
    if(/^\d$/.test(e.key)&&entry.length<9)entry+=e.key;
    if(['.',','].includes(e.key)&&!entry.includes('.'))entry+='.';
    shift=e.shiftKey;snap=e.ctrlKey||e.metaKey;update();
  },options);
  window.addEventListener('keyup',e=>{
    if(['Shift','Control','Meta'].includes(e.key)){stop(e);shift=e.shiftKey;snap=e.ctrlKey||e.metaKey;update();}
  },options);
  for(const name of ['blur','resize','pointercancel'])window.addEventListener(name,()=>finish(false),{signal});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)finish(false);},{signal});
  window.addEventListener('wheel',stop,{capture:true,passive:false,signal});
  return {
    update,
    describe:()=>({tool:edge?'edgeSlide':'vertexSlide',
      label:(edge?'边滑移':'顶点滑移')+' · '+(entry||factor.toFixed(4))+' · F 换边 · Shift 精调 · Enter 确认 · Esc 取消',
      error:valid?'':'滑移系数的绝对值须小于 1'}),
    finish(accept){events.abort();cancelAnimationFrame(frame);guides.remove();return deform.finish(accept&&valid);}
  };
}
