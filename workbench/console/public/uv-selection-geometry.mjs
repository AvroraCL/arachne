import {geometrySurfaceBytes,readGeometryInstances} from './geometry-instance-wire.mjs';
import {bandRows,pbrStride,validMaterialStride} from './material-frame.mjs';
import {modelAttributeFormat} from './model-attribute.mjs';

const wasmURL=new URL('./uv-selection-kernel.wasm',import.meta.url);
const encoder=new TextEncoder(),decoder=new TextDecoder();
let kernel,loadError,heapMiB=4096;
let activeMaterialAssets,initialLimits;
export {heapMiB};
const imports={arachne_material:{asset_dimensions(pointer,length,output){
  if(!activeMaterialAssets)return 0;
  const buffer=kernel.memory.buffer;
  const id=decoder.decode(new Uint8Array(buffer,pointer,length));
  if(!Object.hasOwn(activeMaterialAssets,id))return 0;
  const asset=activeMaterialAssets[id],dimensions=new Float64Array(buffer,output,2);
  dimensions[0]=Number(asset?.width)||0;
  dimensions[1]=Number(asset?.height)||0;
  return 1;
}}};
try{
  const local=wasmURL.protocol==='file:';
  const response=local?null:await fetch(wasmURL);
  const {instance}=local
    ? await WebAssembly.instantiate(await (await import('node:fs/promises')).readFile(wasmURL),imports)
    : await WebAssembly.instantiateStreaming(response,imports);
  kernel=instance.exports;
  const mib=1024**2;
  let memory=Number(response?.headers?.get('X-Arachne-Memory-MiB'))||globalThis.navigator?.deviceMemory*1024||4096;
  if(local){
    const {totalmem}=await import('node:os');
    memory=Math.min(totalmem(),process.constrainedMemory?.()||Infinity)/mib;
    heapMiB=Math.floor((await import('node:v8')).getHeapStatistics().heap_size_limit/mib);
  }
  if(!local)heapMiB=Number(response.headers.get('X-Arachne-Heap-MiB'))||heapMiB;
  kernel.configure_capacity(Math.floor(memory));
  const values=local?process.env.ARACHNE_CAPACITY:response.headers.get('X-Arachne-Capacity');
  if(values)try{initialLimits=JSON.parse(values);}catch{}
}catch(error){loadError=error;}

// A query never reconfigures the kernel. Applying a saved profile replaces the
// snapshot for future work. Keep automatic values separate from explicit limits.
const capacityKeys=['memoryMiB','modelBytes','faces','triangles','archiveMiB','nodes',
  'materialLayers','imageLayers','lights','bones','keys','weights','steps'];
const snapshot=read=>Object.freeze(Object.fromEntries(capacityKeys.map((name,i)=>[name,read(i)])));
export function capacityFor(memoryMiB,heap=heapMiB){
  requireKernel();
  return snapshot(i=>kernel.recommended_limit(i,memoryMiB,heap));
}
export const recommendedCapacity=kernel&&capacityFor(kernel.workbench_limit(0,heapMiB));
export let capacity=recommendedCapacity;
export function applyCapacity(studio={}){
  requireKernel();
  const selected={};
  for(const [i,key] of capacityKeys.entries()){
    const name=key==='modelBytes'?'limitModelMiB':'limit'+key[0].toUpperCase()+key.slice(1);
    const n=studio?.[name];
    kernel.set_capacity_limit(i,Number.isSafeInteger(n)&&n>0&&n<=0xffffffff?n:0);
    if(Number.isSafeInteger(n)&&n>0&&n<=0xffffffff)selected[name]=n;
  }
  capacity=snapshot(i=>kernel.workbench_limit(i,heapMiB));
  return JSON.stringify(selected);
}
if(kernel&&initialLimits)applyCapacity(initialLimits);

function requireKernel(){
  if(!kernel)throw Error('无法加载选区运算内核',{cause:loadError});
}

let coordinatePointer=0,coordinateCapacity=0;
function coordinates(length){
  requireKernel();
  if(length>coordinateCapacity){
    if(coordinatePointer)kernel.release_coordinates(coordinatePointer,coordinateCapacity);
    coordinateCapacity=Math.max(length,coordinateCapacity*2);
    coordinatePointer=kernel.allocate_coordinates(coordinateCapacity);
  }
  return new Float64Array(kernel.memory.buffer,coordinatePointer,length);
}

// The cached source is also used for color sampling. Never modify it in place.
export function previewRGBAChannel(input,output,channel){
  const index=['r','g','b','a'].indexOf(channel);
  if(index<0||input.length%4||input.length!==output.length)throw Error('无效的 RGBA 通道预览');
  const step=1024*1024;
  const scratch=coordinates(Math.ceil(Math.min(step,input.length)/8));
  for(let start=0;start<input.length;start+=step){
    const count=Math.min(step,input.length-start);
    const bytes=new Uint8Array(scratch.buffer,scratch.byteOffset,count);
    bytes.set(input.subarray(start,start+count));
    kernel.preview_channel(scratch.byteOffset,count/4,index);
    output.set(bytes,start);
  }
}

function writePairs(data,offset,points){
  for(const [x,y] of points){data[offset++]=x;data[offset++]=y;}
  return offset;
}

function readPairs(data,offset,count){
  return Array.from({length:count},(_,i)=>[data[offset+2*i],data[offset+2*i+1]]);
}

const viewportCommands=[null,'maximize','front','back','right','left','top','bottom','projection','focus','fit',
  'local','zoomIn','zoomOut','orbitLeft','orbitRight','orbitUp','orbitDown','opposite','hide'];
const cameraMoves={pan:1,zoom:2,opposite:3,orbitLeft:4,orbitRight:5,orbitUp:6,orbitDown:7,orbitDrag:8};

export function viewportNavigationCommand({code,ctrlKey,metaKey,altKey,shiftKey}){
  if(!code)return null;
  requireKernel();
  return withKernelBytes(encoder.encode(code),(pointer,length)=>
    viewportCommands[kernel.viewport_navigation_command(pointer,length,ctrlKey,metaKey||altKey||shiftKey)]);
}

const sidebarUnits=['','m','mm','°'];
export function parseSidebarValue(text,unit){
  if(!text.trim())return NaN;
  requireKernel();
  return withKernelBytes(encoder.encode(text),(pointer,length)=>
    kernel.parse_sidebar_value(pointer,length,sidebarUnits.indexOf(unit)));
}

function cameraPose(camera,apply){
  const data=coordinates(18);
  data.set(camera.eye);
  data.set(camera.target,3);
  data.set(camera.up,6);
  data.set([camera.fov,camera.orthoHeight,Number(camera.projection==='orthographic')],9);
  apply(data,coordinatePointer);
  return {...structuredClone(camera),eye:Array.from(data.subarray(0,3)),target:Array.from(data.subarray(3,6)),
    up:Array.from(data.subarray(6,9)),orthoHeight:data[10],projection:data[11]?'orthographic':'perspective'};
}

export function translateViewportCamera(camera,nextEye){
  const data=coordinates(9);
  data.set(camera.eye);
  data.set(camera.target,3);
  data.set(nextEye,6);
  kernel.translate_viewport_camera(coordinatePointer,coordinatePointer+6*8);
  return {...camera,eye:Array.from(data.subarray(0,3)),target:Array.from(data.subarray(3,6))};
}

export const viewportCameraProjection=(camera,ortho)=>cameraPose(camera,(_,pointer)=>kernel.project_viewport_camera(pointer,ortho));
export const viewportCameraAlignment=(camera,direction,up,ortho=true)=>cameraPose(camera,(data,pointer)=>{
  data.set(direction,12);data.set(up,15);
  kernel.align_viewport_camera(pointer,ortho,pointer+96,pointer+120);
});
export const viewportCameraMove=(camera,command,amount=1,height=1)=>cameraPose(camera,(_,pointer)=>{
  const [x,y]=Array.isArray(amount)?amount:[amount,0];
  kernel.move_viewport_camera(pointer,cameraMoves[command],x,y,height);
});

export function viewportAxisProjection(matrix,items){
  const output=28,data=coordinates(output+24);
  data.set(matrix);
  items.forEach(({component,direction},i)=>data.set([component,direction],16+i*2));
  kernel.project_viewport_axes(coordinatePointer,coordinatePointer+128,coordinatePointer+output*8);
  return data.slice(output);
}

export const processViewportSampling=request=>projectJSON('process_viewport_sampling',request);
export const projectDependencies=request=>projectJSON('project_dependencies',request);
export const planJobViews=request=>projectJSON('plan_job_views',request);
export function renderSamplePercent(sample,total){
  const value=kernel.render_sample_percent(sample,total);
  return value<0?null:value;
}
export const viewportTraceScale=(scale,width,height)=>kernel.viewport_trace_scale(scale,width,height);
export const viewportTracePause=(samples,budget,moving)=>Boolean(kernel.viewport_trace_pause(samples,budget,moving));

export function viewportConvergence({adaptive,noiseThreshold,minSamples,maxSamples}){
  if(!adaptive)return null;
  const output=coordinates(2);
  kernel.viewport_convergence(coordinatePointer,noiseThreshold||0,minSamples||0,maxSamples||0);
  return {threshold:output[0],minimum:output[1]};
}

const viewportPhases=['loading','navigating','sampling','ready'];
export function viewportTraceFrame(samples,compiling,moving,converged,budget,denoiseStart,width,height,draftScale){
  const output=coordinates(5);
  const phase=kernel.viewport_trace_frame(coordinatePointer,samples,compiling,moving,converged,budget,denoiseStart,width,height,draftScale);
  if(!phase)return {phase:'loading'};
  return {phase:viewportPhases[phase],samples:output[0],resolution:output[1]+' × '+output[2],
    draft:Boolean(output[3]),denoised:Boolean(output[4])};
}

export function viewportSampleTile(tile,width,height,columns,rows){
  const output=coordinates(4);
  const state=kernel.viewport_sample_tile(coordinatePointer,tile,width,height,columns,rows);
  return state?{rect:Array.from(output),complete:state===2}:null;
}

const dragKind=type=>type==='loop'?1:type==='extrude'?2:type==='horizontal'?3:type==='rotate'?4:0;
export function meshGuideDirection(type,{cx,cy,ax=0,ay=0,mm=1},pointer){
  const out=coordinates(2);
  return kernel.mesh_guide_direction(coordinatePointer,dragKind(type),pointer.clientX-cx,pointer.clientY-cy,ax,ay,mm)
    ?Array.from(out):null;
}

export function meshDragDelta(type,{cx,cy,ax,ay,mm},start,dx,dy){
  return kernel.mesh_drag_delta(dragKind(type),
    start.clientX-cx,start.clientY-cy,dx,dy,ax,ay,mm);
}

export function meshExpression(text,distance){
  if(!distance)return fieldExpression(text,NaN);
  return withKernelBytes(encoder.encode(text),(p,len)=>kernel.mesh_distance_expression(p,len));
}

export function fieldExpression(text,current){
  requireKernel();
  if(!text||text.length>160)return NaN;
  const source=text.normalize('NFKC').replaceAll('×','*').replaceAll('÷','/').replaceAll('−','-').replaceAll(',','.');
  return withKernelBytes(encoder.encode(source),(p,len)=>kernel.workspace_expression(p,len,current));
}

export function rangePercent(value,min=0,max=100){
  requireKernel();
  return kernel.workspace_range_percent(value,min,max);
}

export function scrubRangeValue(value,delta,span,fine=false){
  requireKernel();
  return kernel.workspace_scrub_value(value,delta,span,fine);
}

export function snapRangeValue(value,min,max,base,step,coarse,fine){
  return kernel.workspace_snap_value(value,min,max,base,step,coarse,fine);
}

export function materialPaintPlane(target,layer,hasMask){
  const match=!!layer&&!target.multiple&&target.layerId===layer.id&&['material','mask'].includes(target.target);
  const plane=kernel.material_paint_plane(match,target.target==='mask',layer?.kind==='paint',hasMask);
  return plane===1?'paint':plane===2?'mask':'view';
}

export function scrubRangeStep({raw,initial,startX,lastX,min,max,step,base,span,moved},x,fine,numeric){
  const result=coordinates(2);
  const outcome=kernel.workspace_scrub_step(coordinatePointer,raw,initial,startX,lastX,x,min,max,step,base,span,moved,fine,numeric);
  return outcome?{raw:result[0],value:result[1],unchanged:outcome===2}:null;
}

export function imageCanvasRotation(angle){
  const data=coordinates(2);
  kernel.image_canvas_rotation(angle,coordinatePointer);
  return [data[0],data[1]];
}

export function fitCanvasScale(width,height,viewWidth,viewHeight,padding=0,maximum=Infinity){
  requireKernel();
  return kernel.fit_canvas(width,height,viewWidth,viewHeight,padding,maximum);
}

export function canvasWheelFactor(delta,sensitivity,mode=0,height=0,exponentLimit=Infinity){
  requireKernel();
  return kernel.canvas_wheel_factor(delta,mode,height,sensitivity,exponentLimit);
}

export function zoomCanvasPose(scale,pan,target,min,max,x=0,y=0){
  const data=coordinates(3);
  data[0]=scale;data[1]=pan[0];data[2]=pan[1];
  kernel.zoom_canvas_pose(coordinatePointer,target,min,max,x,y);
  return [data[0],[data[1],data[2]]];
}

export function canvasDragPan({pan,x,y},event,width=1,height=1){
  const data=coordinates(2);
  kernel.canvas_drag_pan(coordinatePointer,pan[0],pan[1],(event.clientX-x)/width,(event.clientY-y)/height);
  return [data[0],data[1]];
}

export function uvCanvasZoomPercent(scale,{width,height}){
  requireKernel();
  return kernel.uv_canvas_zoom_percent(scale,width,height);
}

export function uvCanvasScale(percent,{width,height}){
  if(typeof percent!=='number')return null;
  requireKernel();
  const scale=kernel.uv_canvas_scale(percent,width,height);
  return Number.isNaN(scale)?null:scale;
}

export function uvCanvasResizeScale(scale,before,after){
  requireKernel();
  return kernel.uv_canvas_resize_scale(scale,before.width,before.height,after.width,after.height);
}

export function fitOrientedCanvasRegion(size,viewport,offset,angle,mirrored,min=0,max=Infinity){
  const data=coordinates(3);
  kernel.fit_oriented_canvas_region(coordinatePointer,...size,...viewport,...offset,angle,mirrored,min,max);
  return [data[0],[data[1],data[2]]];
}

export function renderCanvasPose(size,width,height,zoom,pan,wipe){
  const data=coordinates(9);
  kernel.render_canvas_pose(coordinatePointer,...size,width,height,zoom??NaN,pan[0],pan[1],wipe);
  return {scale:data[0],pan:[data[1],data[2]],width:data[3],height:data[4],
    handle:{x:data[5],top:data[6],height:data[7],visible:Boolean(data[8])}};
}

function copyContactAttribute(output,offset,attribute,components){
  const {array,count,itemSize,normalized,isInterleavedBufferAttribute}=attribute;
  if(!normalized&&!isInterleavedBufferAttribute&&itemSize===components&&array.length===count*components){
    output.set(array,offset);
    return;
  }
  for(let i=0;i<count;i++)for(let axis=0;axis<components;axis++){
    output[offset++]=attribute.getComponent(i,axis);
  }
}

export function viewportUVContactBounds(primitives){
  requireKernel();
  const state=kernel.open_viewport_uv_contacts();
  let capacity=primitives.reduce((length,{geometry})=>Math.max(length,geometry.attributes.uv.count*2),primitives.length*5);
  let pointer=kernel.allocate_coordinates(capacity);
  const buffer=()=>new Float64Array(kernel.memory.buffer,pointer,capacity);
  try{
    for(const {geometry:{attributes:{uv}}} of primitives){
      copyContactAttribute(buffer(),0,uv,2);
      kernel.add_viewport_uv_rectangle(state,pointer,uv.count);
    }
    kernel.prepare_viewport_uv_contacts(state,pointer);
    const candidates=new Uint8Array(kernel.memory.buffer,pointer,primitives.length).slice();
    // Most atlas islands are separated by padding. Only copy model positions
    // and triangle indices for primitives with an opposite UV bound.
    const needed=primitives.reduce((length,{geometry:{attributes:{uv,position},index}},part)=>candidates[part]?
      Math.max(length,16+uv.count*2+position.count*3+Math.ceil((index?.count??0)/2)):length,capacity);
    if(needed>capacity){
      const larger=kernel.allocate_coordinates(needed);
      kernel.release_coordinates(pointer,capacity);
      pointer=larger;capacity=needed;
    }
    for(const [part,mesh] of primitives.entries()){
      if(!candidates[part])continue;
      const {attributes:{uv,position},index}=mesh.geometry;
      const data=buffer(),pos=16+2*uv.count,triangles=pos+3*position.count;
      data.set(mesh.matrixWorld.elements);
      copyContactAttribute(data,16,uv,2);
      copyContactAttribute(data,pos,position,3);
      if(index)copyContactAttribute(new Uint32Array(data.buffer,pointer+8*triangles,index.count),0,index,1);
      kernel.match_viewport_uv_edges(state,part,pointer,pointer+128,uv.count,pointer+pos*8,position.count,pointer+triangles*8,index?.count??0);
    }
    kernel.read_viewport_uv_guards(state,pointer);
    const data=buffer();
    return primitives.map((_,i)=>data[i*5]?Array.from(data.subarray(i*5+1,i*5+5)):null);
  }finally{
    kernel.close_viewport_uv_contacts(state);
    kernel.release_coordinates(pointer,capacity);
  }
}

export function mapImageCanvasPoint(mode,x,y,axes,center,left=0,top=0){
  const data=coordinates(2);
  kernel.map_image_canvas_point(coordinatePointer,mode,x,y,...axes,...center,left,top);
  return [data[0],data[1]];
}

export function imageCanvasVisiblePixels(axes,center,{left,top,right,bottom}){
  const data=coordinates(4);
  kernel.image_canvas_visible_pixels(coordinatePointer,...axes,...center,left,top,right,bottom);
  return readPairs(data,0,2);
}

export const imageCanvasDirection=(angle,cos,sin,sign)=>kernel.image_canvas_direction(angle,cos,sin,sign);

export function imageBrushOutline(aspect,roundness,angle){
  const data=coordinates(3);
  kernel.image_brush_outline(coordinatePointer,aspect,roundness,angle);
  return [data[0],data[1],data[2]];
}

export function imageCanvasMatrix(points,size){
  const data=coordinates(6);
  writePairs(data,0,points);
  kernel.image_canvas_matrix(coordinatePointer,size);
  return Array.from(data);
}

export function snapCanvasAngle(point,anchor,clip=false){
  const data=coordinates(4);
  data.set(point);data.set(anchor,2);
  kernel.snap_canvas_angle(coordinatePointer,clip);
  return [data[0],data[1]];
}

export function shapeDragBounds(start,end,centered,square){
  const data=coordinates(4);
  data.set(start);data.set(end,2);
  kernel.shape_drag_bounds(coordinatePointer,centered,square);
  return readPairs(data,0,2);
}

export function shapeDragPlacement(bounds){
  const data=coordinates(5);
  writePairs(data,0,bounds);
  kernel.shape_drag_placement(coordinatePointer);
  return Array.from(data);
}

export function shapePixelSize(width,height,scale,sx,sy){
  const data=coordinates(2);
  kernel.image_shape_size(width,height,scale,sx,sy,coordinatePointer);
  return [data[0],data[1]];
}

export function modelPivotGeometry(points,bounds){
  const first=10,batch=4096,data=coordinates(first+3*batch);
  const samples=coordinatePointer+first*8;
  data.fill(0,0,first);
  let index=first;
  for(const {x,y,z} of points){
    data[index++]=x;data[index++]=y;data[index++]=z;
    if(index===data.length){
      kernel.accumulate_model_pivot(coordinatePointer,samples,batch,bounds);
      index=first;
    }
  }
  if(index>first)kernel.accumulate_model_pivot(coordinatePointer,samples,(index-first)/3,bounds);
  return Array.from(data.subarray(7,10));
}

export function modelEditPivotGeometry(entries,describe,bounds){
  requireKernel();
  const pivot=kernel.open_edit_model_pivot(bounds),matrixSize=16;
  try{
    let mesh,groups=[];
    function append(){
      const size=groups.reduce((total,indices)=>total+indices.length,0);
      if(!size)return;
      const {world,position,sources,weld,meshId,ownerId}=describe(mesh);
      let welds=sources?null:weld();
      const capacity=Math.min(size,modelReadBatch),selected=new Uint32Array(capacity);
      const format=modelAttributeFormat(position),staging=matrixSize+capacity*3;
      const identity=staging+modelReadWords(format,capacity,true);
      let count=0;
      function submit(indices){
        // Two span words, the picks, and at most two pick counts per ID table.
        const size=indices.length,words=2+size*5;
        const data=coordinates(identity+Math.ceil(words/2)),pointer=coordinatePointer;
        const spanAt=pointer+identity*8,indexAt=spanAt+8,sourceAt=indexAt+size*4;
        new Uint32Array(data.buffer,indexAt,size).set(indices);
        const dense=kernel.viewport_vertex_span(indexAt,size,spanAt);
        const span=new Uint32Array(data.buffer,spanAt,2);
        const first=dense?span[0]:0,rows=dense?span[1]:size,weldAt=sourceAt+rows*4;
        function copyIdentity(table,view){
          if(dense)view.set(table.subarray?.(first,first+rows)??table.slice(first,first+rows));
          else for(let row=0;row<size;row++)view[row]=table[indices[row]];
        }
        if(sources)copyIdentity(sources,new Int32Array(data.buffer,sourceAt,rows));
        if(welds)copyIdentity(welds,new Uint32Array(data.buffer,weldAt,rows));
        data.set(world.elements);
        writeSelectedPositions(data,matrixSize,staging,position,format,indices);
        return kernel.append_edit_model_pivot(pivot,pointer,pointer+matrixSize*8,size,
          dense?indexAt:0,first,sources?sourceAt:0,welds?weldAt:0,rows,meshId,ownerId);
      }
      function flush(){
        const indices=selected.subarray(0,count);
        if(!submit(indices)){
          welds=weld();
          if(!submit(indices))throw Error('无法读取网格顶点的焊接关系');
        }
        count=0;
      }
      for(const indices of groups)for(let start=0;start<indices.length;){
        const end=Math.min(indices.length,start+capacity-count);
        const slice=start===0&&end===indices.length?indices:indices.subarray?.(start,end)??indices.slice(start,end);
        selected.set(slice,count);
        count+=end-start;
        start=end;
        if(count===capacity)flush();
      }
      if(count)flush();
    }
    for(const entry of entries){
      if(!entry)continue;
      if(mesh!==entry.mesh){
        if(groups.length)append();
        mesh=entry.mesh;groups=[];
      }
      groups.push(entry.indices);
    }
    if(groups.length)append();
    const result=coordinates(3);
    kernel.read_edit_model_pivot(pivot,coordinatePointer);
    return Array.from(result);
  }finally{kernel.close_edit_model_pivot(pivot);}
}

const modelTransformModes=['translate','rotate','scale'];

export function modelDeltaGeometry(tool,values,pivot,orientation){
  if(!Array.isArray(values)||values.length!==3||values.some(value=>typeof value!=='number'))return;
  const data=coordinates(26),pointer=coordinatePointer;
  data.set(values,16);
  pivot.toArray(data,19);orientation.toArray(data,22);
  if(kernel.numeric_model_delta(pointer,pointer+128,pointer+152,pointer+176,modelTransformModes.indexOf(tool)))
    return data.subarray(0,16);
}

export function modelConstraintGeometry(projection,view,center,direction){
  const data=coordinates(44),pointer=coordinatePointer;
  data.set(projection,6);data.set(view,22);
  center.toArray(data,38);direction.toArray(data,41);
  if(kernel.clip_model_constraint(pointer,pointer+48,pointer+176,pointer+304,pointer+328))
    return [Array.from(data.subarray(0,3)),Array.from(data.subarray(3,6))];
}

export function prepareLocalModelFrames(entries,identity){
  if(!entries.length)return new Float64Array();
  const data=coordinates(entries.length*32);
  entries.forEach(({basis,world},i)=>{
    data.set((basis??identity).elements,i*32);
    data.set(world.elements,i*32+16);
  });
  kernel.prepare_local_model_frames(coordinatePointer,entries.length);
  return data.slice();
}

export function applyLocalModelFrames(frames,delta,output){
  if(!output.length)return output;
  const start=16+frames.length,data=coordinates(start+output.length),pointer=coordinatePointer;
  data.set(delta.elements);data.set(frames,16);
  kernel.apply_local_model_frames(pointer+start*8,pointer+128,pointer,output.length/16);
  // Bounds and vertex updates may resize the shared WASM buffer.
  output.set(data.subarray(start));
  return output;
}

const modelReadBatch=4096;
const packedPositions=attribute=>!attribute.isInterleavedBufferAttribute&&!attribute.normalized&&
  !attribute.isFloat16BufferAttribute&&attribute.itemSize===3;
const sequentialFormat=attribute=>packedPositions(attribute)?undefined:modelAttributeFormat(attribute);

function modelReadWords(format,count,indexed=false){
  if(!format||!count)return 0;
  const {array,stride}=format,size=stride*array.BYTES_PER_ELEMENT;
  return 3+(indexed?Math.ceil(count/2):0)+Math.ceil(Math.min(array.byteLength,count*size*(indexed?2:1))/8);
}

function readModelPositionBatch(data,offset,staging,format,start,end,indices){
  if(!format||end===start)return false;
  const {array,bits,stride,offset:component,normalized}=format,width=array.BYTES_PER_ELEMENT;
  const layoutAt=data.byteOffset+staging*8,count=end-start,indexAt=layoutAt+24;
  if(indices&&Math.abs(indices[end-1]-indices[start])>=2*count)return false;
  const inputAt=indexAt+(indices?Math.ceil(count/2)*8:0);
  const layout=new Int32Array(data.buffer,layoutAt,6);
  let first=start,rows=count;
  if(indices){
    const selected=start===0&&end===indices.length?indices:indices.subarray?.(start,end)??indices.slice(start,end);
    new Uint32Array(data.buffer,indexAt,count).set(selected);
    if(!kernel.viewport_vertex_span(indexAt,count,layoutAt))return false;
    first=layout[0]>>>0;rows=layout[1]>>>0;
  }
  const bytes=stride*width,firstByte=first*bytes,length=rows*bytes;
  if(firstByte+length>array.byteLength)return false;
  layout.set([first,rows,stride,component,bits,Number(normalized)]);
  new Uint8Array(data.buffer,inputAt,length).set(new Uint8Array(array.buffer,array.byteOffset+firstByte,length));
  kernel.read_model_positions(inputAt,layoutAt,indices?indexAt:0,data.byteOffset+offset*8,count);
  return true;
}

function writeModelPositions(data,offset,staging,attribute,format,start=0,end=attribute.count){
  if(packedPositions(attribute)){
    data.set(start===0&&end===attribute.count?attribute.array:attribute.array.subarray(start*3,end*3),offset);
    return;
  }
  while(start<end){
    const last=Math.min(end,start+modelReadBatch);
    if(readModelPositionBatch(data,offset,staging,format,start,last))offset+=(last-start)*3;
    else for(let i=start;i<last;i++){
      data[offset++]=attribute.getX(i);data[offset++]=attribute.getY(i);data[offset++]=attribute.getZ(i);
    }
    start=last;
  }
}

function writeSelectedPositions(data,offset,staging,attribute,format,indices,start=0,end=indices.length){
  while(start<end){
    const last=Math.min(end,start+modelReadBatch);
    if(readModelPositionBatch(data,offset,staging,format,start,last,indices))offset+=(last-start)*3;
    else for(let i=start;i<last;i++){
      const index=indices[i];
      data[offset++]=attribute.getX(index);data[offset++]=attribute.getY(index);data[offset++]=attribute.getZ(index);
    }
    start=last;
  }
}

export function captureModelVertexPositions(attribute,indices,data=new Float64Array(indices.length*3),offset=0){
  const format=modelAttributeFormat(attribute),batch=Math.min(indices.length,modelReadBatch),staging=batch*3;
  const batchData=format&&batch?coordinates(staging+modelReadWords(format,batch,true)):null;
  for(let start=0;start<indices.length;start+=batch){
    const end=Math.min(indices.length,start+batch),length=(end-start)*3;
    if(batchData&&readModelPositionBatch(batchData,0,staging,format,start,end,indices)){
      data.set(batchData.subarray(0,length),offset);
    }else{
      writeSelectedPositions(data,offset,0,attribute,undefined,indices,start,end);
    }
    offset+=length;
  }
  return data;
}

// Dense packed history steps can be transformed in place. Other attribute
// layouts and older kernels retain the general capture/writeback path.
export function replayModelVertexTransform(attribute,vertices,matrix){
  if(!kernel?.replay_model_vertex_transform||matrix.length!==16||!vertices.length)return false;
  const format=modelAttributeFormat(attribute);
  if(format?.bits!==0||format.stride!==3||format.offset!==0||format.normalized)return false;
  const count=vertices.length,staging=17+Math.ceil(count/2);
  let data=coordinates(staging);
  new Uint32Array(data.buffer,coordinatePointer+17*8,count).set(vertices);
  if(!kernel.viewport_vertex_span(coordinatePointer+17*8,count,coordinatePointer+16*8))return false;
  const [first,rows]=new Uint32Array(data.buffer,coordinatePointer+16*8,2);
  if(first+rows>attribute.count)return false;
  const offset=first*3,length=rows*3,needed=staging+Math.ceil(length/2);
  if(needed>coordinateCapacity){
    data=coordinates(needed);
    new Uint32Array(data.buffer,coordinatePointer+17*8,count).set(vertices);
  }
  const pointsAt=coordinatePointer+staging*8;
  data.set(matrix);
  new Float32Array(data.buffer,pointsAt,length).set(format.array.subarray(offset,offset+length));
  kernel.replay_model_vertex_transform(pointsAt,rows,coordinatePointer+17*8,count,first,coordinatePointer);
  format.array.set(new Float32Array(kernel.memory.buffer,pointsAt,length),offset);
  attribute.needsUpdate=true;
  return true;
}

export function openModelVertexDrag(attribute,vertices){
  const format=modelAttributeFormat(attribute);
  if(!vertices.length||format?.bits!==0||format.stride!==3||format.offset!==0||format.normalized)return null;

  const count=vertices.length,data=coordinates(1+Math.ceil(count/2)),pointer=coordinatePointer;
  new Uint32Array(data.buffer,pointer+8,count).set(vertices);
  if(!kernel.viewport_vertex_span(pointer+8,count,pointer))return null;
  const [first,rows]=new Uint32Array(data.buffer,pointer,2);
  if(first+rows>attribute.count)return null;
  const offset=first*3,length=rows*3,words=Math.ceil(length/2);
  const source=kernel.allocate_coordinates(words);
  let handle;
  try{
    new Float32Array(kernel.memory.buffer,source,length).set(format.array.subarray(offset,offset+length));
    handle=kernel.open_model_vertex_drag(source,rows,pointer+8,count,first);
  }finally{kernel.release_coordinates(source,words);}
  return {
    apply(target,matrix,bounds){
      const data=coordinates(22),pointer=coordinatePointer,boundsAt=pointer+128;
      data.set(matrix.elements);
      if(bounds){bounds.min.toArray(data,16);bounds.max.toArray(data,19);}
      const output=kernel.apply_model_vertex_drag(handle,pointer,bounds?boundsAt:0);
      target.set(new Float32Array(kernel.memory.buffer,output,length),offset);
      if(bounds){bounds.min.fromArray(data,16);bounds.max.fromArray(data,19);}
    },
    dispose(){kernel.close_model_vertex_drag(handle);}
  };
}

export function weldModelPositions(position){
  const count=position.count,outputAt=count*3,staging=outputAt+Math.ceil(count/2),format=sequentialFormat(position);
  if(!count)return new Uint32Array();
  const data=coordinates(staging+modelReadWords(format,Math.min(count,modelReadBatch))),pointer=coordinatePointer;
  writeModelPositions(data,0,staging,position,format);
  const representativeAt=pointer+outputAt*8;
  kernel.weld_model_positions(pointer,count,representativeAt);
  return new Uint32Array(kernel.memory.buffer,representativeAt,count).slice();
}

export function openModelVisibility(root){
  const own=1,original=2,object=4,effective=16,inLocal=32;
  const nodes=[],indices=new Map();
  root.traverse(node=>{indices.set(node,nodes.length);nodes.push(node);});
  const states=new Uint8Array(nodes.length);
  const parents=Int32Array.from(nodes,node=>indices.get(node.parent)??-1);
  for(const [index,node] of nodes.entries()){
    states[index]=(node.visible?own|original:0)|(node.userData.modelingId===undefined?0:object);
  }
  const count = nodes.length, parentBytes = parents.byteLength;
  const ownerWords = count * 2, ownerBytes = ownerWords * Uint32Array.BYTES_PER_ELEMENT;
  const hierarchyData = coordinates(Math.ceil((parentBytes + ownerBytes + states.byteLength) / 8));
  const hierarchyPointer = coordinatePointer;
  const ownersAt = hierarchyPointer + parentBytes, flagsAt = ownersAt + ownerBytes;
  new Int32Array(hierarchyData.buffer, hierarchyPointer, count).set(parents);
  new Uint8Array(hierarchyData.buffer, flagsAt, count).set(states);
  kernel.index_model_owners(hierarchyPointer, flagsAt, count, ownersAt);
  const owners = new Uint32Array(hierarchyData.buffer, ownersAt, ownerWords).slice();
  const actions={init:0,toggle:1,hide:2,show:3,reset:4,isolate:5,leave:6};
  const selectionActions={all:0,invert:1,replace:2,extend:3,subtract:4,assign:5,prune:6,intersect:7,toggle:8};
  const names=['outside','hidden','inherited','visible'];
  let local=false,hasHidden=false;
  function update(action,targets=[]){
    const ids=Array.from(targets,node=>indices.get(node));
    const indicesSize=4*(parents.length+ids.length);
    const data=coordinates(Math.ceil((indicesSize+states.length)/8)),pointer=coordinatePointer;
    const targetsAt=pointer+4*parents.length,statesAt=pointer+indicesSize;
    new Int32Array(data.buffer,pointer,parents.length).set(parents);
    new Uint32Array(data.buffer,targetsAt,ids.length).set(ids);
    const flags=new Uint8Array(data.buffer,statesAt,states.length);
    flags.set(states);
    const result=kernel.update_model_visibility(pointer,statesAt,states.length,targetsAt,ids.length,actions[action],local);
    local=!!(result&1);hasHidden=!!(result&2);
    states.set(flags);
    for(const [index,node] of nodes.entries())node.visible=!!(states[index]&own);
    return !!(result&4);
  }
  function selection(action,previous,active,targets=[]){
    const old=Array.from(previous,node=>indices.get(node)),hits=Array.from(targets,node=>indices.get(node));
    const words=old.length+hits.length+nodes.length+1;
    const data=coordinates(Math.ceil((4*words+states.length)/8)),pointer=coordinatePointer;
    const hitsAt=pointer+4*old.length,outputAt=hitsAt+4*hits.length,statesAt=pointer+4*words;
    new Uint32Array(data.buffer,pointer,old.length).set(old);
    new Uint32Array(data.buffer,hitsAt,hits.length).set(hits);
    new Uint8Array(data.buffer,statesAt,states.length).set(states);
    const count=kernel.plan_model_object_selection(statesAt,states.length,pointer,old.length,hitsAt,hits.length,
      indices.get(active)??0xffffffff,selectionActions[action],outputAt);
    const result=new Uint32Array(kernel.memory.buffer,outputAt,count+1);
    return {active:nodes[result[0]]??null,selected:Array.from(result.subarray(1),index=>nodes[index])};
  }
  function hierarchyTargets(targets, descendants){
    const ids = Array.from(new Set(targets), node => indices.get(node));
    if (!ids.length) return [];
    const data = coordinates(Math.ceil((count * 2 + ids.length) / 2));
    const pointer = coordinatePointer, targetsAt = pointer + parentBytes;
    const outputAt = targetsAt + ids.length * Uint32Array.BYTES_PER_ELEMENT;
    new Int32Array(data.buffer, pointer, count).set(parents);
    new Uint32Array(data.buffer, targetsAt, ids.length).set(ids);
    const length = kernel.plan_model_hierarchy_targets(pointer, count, targetsAt, ids.length, descendants, outputAt);
    return Array.from(new Uint32Array(kernel.memory.buffer, outputAt, length), index => nodes[index]);
  }
  update('init');
  return {update,selection,status:node=>names[states[indices.get(node)]>>6],
    owner: node => nodes[owners[2 * indices.get(node)]] ?? null,
    modeledDepth: node => owners[2 * indices.get(node) + 1], hierarchyTargets,
    visible:node=>!!(states[indices.get(node)]&effective),
    inLocal:node=>!!(states[indices.get(node)]&inLocal),
    get local(){return local;},get hasHidden(){return hasHidden;}};
}

function modelPickWordCount(selection){
  return selection.reduce((size,{indices})=>size+2+indices.length,0);
}

function writeModelPicks(words,selection,row=0){
  for(const {mesh,indices} of selection){
    words[row++]=mesh;words[row++]=indices.length;
    words.set(indices,row);row+=indices.length;
  }
}

// Resolve loose endpoints once per topology load. Work in the owner's local
// coordinates, before any gesture changes the preview buffers.
export function modelWireSources(position,surfaces){
  const rows=[...surfaces,{position}];
  const count=rows.reduce((n,row)=>n+row.position.count,0);
  const formats=rows.map(row=>sequentialFormat(row.position));
  const staging=count*3+Math.ceil(count/2);
  const space=rows.reduce((n,row,i)=>Math.max(n,modelReadWords(formats[i],Math.min(row.position.count,modelReadBatch))),0);
  const data=coordinates(staging+space),at=coordinatePointer,idsAt=at+count*24;
  const ids=new Int32Array(data.buffer,idsAt,count);
  let row=0;
  for(const [i,{position:p,source}] of rows.entries()){
    writeModelPositions(data,row*3,staging,p,formats[i]);
    if(source)ids.set(source,row);
    row+=p.count;
  }
  const start=count-position.count;
  if(!kernel.model_wire_sources(at,idsAt,start,position.count))throw Error('松散边顶点编号超出范围');
  return ids.slice(start);
}

export function openModelAliases(parts){
  const length=parts.reduce((size,{source,weld})=>size+4+(source?.length??0)+(weld?.length??0),0);
  const data=coordinates(Math.max(1,Math.ceil(length/2))),pointer=coordinatePointer;
  const input=new Uint32Array(data.buffer,pointer,length);
  let row=0;
  for(const {mesh,count,source,weld} of parts){
    input.set([mesh,count,source?.length??0,weld?.length??0],row);
    row+=4;
    if(source){input.set(source,row);row+=source.length;}
    if(weld){input.set(weld,row);row+=weld.length;}
  }
  const index=kernel.open_model_aliases(pointer,length);
  if(!index)throw Error('无法读取选区顶点的接缝索引');
  return {
    targets(selection){
      const size=modelPickWordCount(selection);
      if(!size)return [];
      const data=coordinates(Math.ceil(size/2)),pointer=coordinatePointer;
      const seeds=new Uint32Array(data.buffer,pointer,size);
      writeModelPicks(seeds,selection);
      const packed=kernel.model_alias_targets(index,pointer,size);
      const words=Number(packed>>32n),outputAt=Number(packed&0xffffffffn);
      const result=new Uint32Array(kernel.memory.buffer,outputAt,words),targets=[];
      for(let row=0;row<words;){
        const mesh=result[row++],end=result[row]+row+1;
        targets.push({mesh,vertices:Array.from(result.subarray(row+1,end))});
        row=end;
      }
      return targets;
    },
    dispose(){kernel.close_model_aliases(index);}
  };
}

function boundedModelExtents(position,sphere,batch){
  const first=10,staging=first+batch*3,format=sequentialFormat(position);
  const data=coordinates(staging+modelReadWords(format,batch)),pointer=coordinatePointer;
  data.fill(Infinity,0,3);data.fill(-Infinity,3,6);
  for(const radius of sphere?[false,true]:[false]){
    for(let start=0;start<position.count;start+=batch){
      const end=Math.min(start+batch,position.count);
      writeModelPositions(data,first,staging,position,format,start,end);
      kernel.accumulate_model_bounds(pointer,pointer+first*8,end-start,radius,end===position.count);
    }
  }
  return data.subarray(0,10);
}

export function shadeMeshCorners(position,degrees){
  const size=position.count*3,data=coordinates(size+Math.ceil(size/2));
  if(!position.normalized&&position.itemSize===3&&!position.isInterleavedBufferAttribute)data.set(position.array);
  else for(let i=0;i<position.count;i++){
    data[i*3]=position.getX(i);data[i*3+1]=position.getY(i);data[i*3+2]=position.getZ(i);
  }
  const output=coordinatePointer+size*8;
  kernel.shade_mesh_corners(coordinatePointer,output,position.count,degrees);
  return new Float32Array(kernel.memory.buffer,output,size).slice();
}

export function calculateModelGeometry(position,index,morphs,{relative,bounds,sphere,normal}){
  if(!bounds&&!normal)return {};
  // Read back large unedited meshes without growing the shared WASM arena to
  // the size of the full position buffer.
  if(!normal&&!morphs.length&&position.count>modelReadBatch)
    return {bounds:boundedModelExtents(position,sphere,modelReadBatch)};
  const first=10,size=position.count*3,indexCount=normal?(index?.count??0):0;
  const normalAt=first+size,morphAt=normalAt+(normal?size:0);
  const countsAt=morphAt+morphs.reduce((size,attribute)=>size+attribute.count*3,0);
  const staging=countsAt+Math.ceil((morphs.length+indexCount)/2);
  const formats=[position,...morphs].map(attribute=>sequentialFormat(attribute));
  const readWords=(format,attribute)=>modelReadWords(format,Math.min(attribute.count,modelReadBatch));
  const space=morphs.reduce((size,attribute,i)=>Math.max(size,readWords(formats[i+1],attribute)),readWords(formats[0],position));
  const data=coordinates(staging+space),pointer=coordinatePointer;
  writeModelPositions(data,first,staging,position,formats[0]);
  const counts=new Uint32Array(data.buffer,pointer+countsAt*8,morphs.length);
  let offset=morphAt;
  for(const [i,attribute] of morphs.entries()){
    counts[i]=attribute.count;
    writeModelPositions(data,offset,staging,attribute,formats[i+1]);
    offset+=attribute.count*3;
  }
  if(bounds)kernel.calculate_model_bounds(pointer,pointer+first*8,position.count,pointer+morphAt*8,
    counts.byteOffset,counts.length,relative,sphere);
  let normals;
  if(normal){
    const indexAt=counts.byteOffset+counts.byteLength;
    if(index){
      const indices=new Uint32Array(data.buffer,indexAt,indexCount);
      if(!index.normalized&&!index.isInterleavedBufferAttribute&&index.itemSize===1)indices.set(index.array);
      else for(let i=0;i<indexCount;i++)indices[i]=index.getX(i);
    }
    if(kernel.calculate_model_normals(pointer+first*8,pointer+normalAt*8,position.count,indexAt,indexCount,
      Boolean(index),normal.bits,normal.normalized))normals=data.subarray(normalAt,normalAt+size);
  }
  return {bounds:bounds?data.subarray(0,10):null,normals};
}

export function modelDepthGeometry({min,max},eye,forward,orthographic,parts,cornerCosine){
  const first=14,data=coordinates(first+parts.length),pointer=coordinatePointer;
  data.set([min.x,min.y,min.z,max.x,max.y,max.z,eye.x,eye.y,eye.z,forward.x,forward.y,forward.z],2);
  data.set(parts,first);
  if(!kernel.model_depth_range(pointer+16,pointer,pointer+first*8,parts.length/6,orthographic,cornerCosine))return null;
  return {near:data[0],far:data[1]};
}

export function modelWorldBoundsGeometry(parts,bounds,previousParts){
  const first=6,partSize=22,worldAt=first+partSize*parts.length;
  const data=coordinates(worldAt+(previousParts?6*parts.length:0)),pointer=coordinatePointer;
  let offset=first;
  for(const {local,matrix} of parts){
    local.min.toArray(data,offset);local.max.toArray(data,offset+3);
    data.set(matrix.elements,offset+6);
    offset+=partSize;
  }
  const count=kernel.world_model_bounds(pointer,pointer+first*8,parts.length,previousParts?pointer+worldAt*8:0);
  bounds.min.fromArray(data);bounds.max.fromArray(data,3);
  if(!previousParts)return;
  const values=data.subarray(worldAt,worldAt+count*6);
  const result=previousParts.length===values.length?previousParts:new Float64Array(values.length);
  result.set(values);
  return result;
}

export function openViewportWorldBounds(count){
  requireKernel();
  const handle=kernel.open_cached_world_bounds(count);
  return {
    update(parts,bounds){
      const first=6,partSize=22,rowsAt=first+partSize*parts.length;
      const data=coordinates(rowsAt+Math.ceil(parts.length/2)),pointer=coordinatePointer;
      const rows=new Uint32Array(data.buffer,pointer+rowsAt*8,parts.length);
      for(const [entry,{index,local,matrix}] of parts.entries()){
        const offset=first+entry*partSize;
        rows[entry]=index;
        local.min.toArray(data,offset);local.max.toArray(data,offset+3);
        data.set(matrix.elements,offset+6);
      }
      kernel.update_cached_world_bounds(handle,pointer+rowsAt*8,pointer+first*8,parts.length,pointer);
      bounds.min.fromArray(data);bounds.max.fromArray(data,3);
    },
    depth(eye,forward,orthographic,cornerCosine){
      const data=coordinates(8),pointer=coordinatePointer;
      eye.toArray(data);forward.toArray(data,3);
      return kernel.cached_world_depth(handle,pointer,pointer+48,orthographic,cornerCosine)
        ?{near:data[6],far:data[7]}:null;
    },
    dispose(){kernel.close_cached_world_bounds(handle);}
  };
}

export function fitModelBoundsGeometry(bounds,direction,up,width,height,fov){
  const data=coordinates(19),pointer=coordinatePointer;
  bounds.min.toArray(data,7);bounds.max.toArray(data,10);
  direction.toArray(data,13);up.toArray(data,16);
  if(!kernel.fit_model_bounds(pointer,pointer+56,pointer+104,pointer+128,width,height,fov))return null;
  return data.subarray(0,7);
}

export function extendModelVertexBounds(bounds,position,indices,world){
  if(!indices.length)return;
  const first=22,batch=Math.min(modelReadBatch,indices.length),staging=first+batch*3,format=modelAttributeFormat(position);
  const data=coordinates(staging+modelReadWords(format,batch,true)),pointer=coordinatePointer;
  bounds.min.toArray(data);bounds.max.toArray(data,3);
  data.set(world.elements,6);
  for(let start=0;start<indices.length;start+=batch){
    const end=Math.min(start+batch,indices.length);
    writeSelectedPositions(data,first,staging,position,format,indices,start,end);
    kernel.grow_model_focus_bounds(pointer,pointer+48,pointer+first*8,end-start);
  }
  bounds.min.fromArray(data);bounds.max.fromArray(data,3);
}

export function queryNearestModelElement(position,indices,edge,world,camera,{x,y},width,height){
  const first=48,staging=first+3*indices.length,format=modelAttributeFormat(position);
  const data=coordinates(staging+modelReadWords(format,Math.min(modelReadBatch,indices.length),true)),pointer=coordinatePointer;
  data.set(world.elements);
  data.set(camera.matrixWorldInverse.elements,16);
  data.set(camera.projectionMatrix.elements,32);
  writeSelectedPositions(data,first,staging,position,format,indices);
  const stride=edge?2:1;
  const index=kernel.nearest_model_element(pointer+first*8,indices.length/stride,pointer,pointer+128,pointer+256,
    width,height,x,y,edge);
  if(index<0)return [];
  return Array.from(indices.slice(index*stride,(index+1)*stride));
}

// Object word followed by three XYZ/UV corners per triangle. Keep large
// temporary meshes out of the shared high-water-mark gesture buffer.
function componentBuffer(faces,extra,compute){
  requireKernel();
  if(!(faces instanceof Uint32Array)||!faces.length||faces.length%16||faces.length>32000000)throw Error('连通块网格无效或超过 200 万个三角面');
  const count=faces.length/16,words=count*8+Math.ceil(extra/8);
  const ptr=kernel.allocate_coordinates(words);
  try{
    new Uint32Array(kernel.memory.buffer,ptr,faces.length).set(faces);
    return compute(ptr,count);
  }finally{kernel.release_coordinates(ptr,words);}
}
export function materialComponents(faces){
  return componentBuffer(faces,0,(ptr,count)=>{
    if(!kernel.material_components(ptr,count))throw Error('模型包含无效顶点或 UV');
    const rows=new Uint32Array(kernel.memory.buffer,ptr,faces.length),labels=new Uint32Array(count);
    for(let i=0;i<count;i++)labels[i]=rows[i*16];
    return labels;
  });
}
// Four floats per triangle: weakest px/m, distortion, covered and sampled texels.
export function materialPreflight(faces,map,side,[width,height],normal,source){
  if(!(map instanceof Uint8Array)||![256,512,1024,2048,4096].includes(side)||map.length!==side*side||
    ![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=8192)||normal.length!==3||
    !normal.every(Number.isFinite)||!Number.isFinite(source)||source<0)throw Error('预检参数无效');
  return componentBuffer(faces,map.length+faces.length/16*17,(ptr,count)=>{
    const pixels=ptr+faces.byteLength,out=pixels+map.length,flags=out+count*16;
    new Uint8Array(kernel.memory.buffer,pixels,map.length).set(map);
    if(!kernel.material_preflight(ptr,count,pixels,side,out,flags,width,height,...normal,source))
      throw Error('预检失败，请检查顶点坐标或过量重叠的 UV');
    const creases=new Uint8Array(kernel.memory.buffer,flags,count).slice(),shared=new Uint8Array(count);
    for(let i=0;i<count;i++){
      shared[i]=(creases[i]>>3)&1;
      creases[i]&=7;
    }
    return {metrics:new Float32Array(kernel.memory.buffer,out,count*4).slice(),creases,shared};
  });
}
export function componentMask(faces,labels,selected,{width=4096,height=4096,exclude=true,padding=3}={}){
  if(![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=4096)||!Number.isInteger(padding)||padding<0||padding>8||
    labels.length!==faces.length/16||!selected.size)throw Error('请选择连通块并检查蒙版尺寸');
  const length=width*height;
  return componentBuffer(faces,length+8,(ptr,count)=>{
    const rows=new Uint32Array(kernel.memory.buffer,ptr,faces.length);
    for(let i=0;i<count;i++)rows[i*16]=Number(selected.has(labels[i]));
    const out=ptr+faces.byteLength;
    if(!kernel.component_mask(ptr,count,out,width,height,exclude,padding))throw Error('仅支持单个 0–1 UV 区域，请检查越界或大量重叠的面');
    const stats=new DataView(kernel.memory.buffer,out+length,8);
    return {covered:stats.getUint32(0,true),shared:stats.getUint32(4,true),width,height,
      pixels:new Uint8Array(kernel.memory.buffer,out,length).slice()};
  });
}

export function openModelConnectivity(parts){
  const sourceCount=parts.reduce((size,part)=>size+(part.source?.length??0),0);
  const wordCount=parts.reduce((size,part)=>size+5+(part.welds?.length??0)+(part.indices?.length??0),0);
  const space=coordinates(Math.max(1,sourceCount+Math.ceil(wordCount/2))),sourcesAt=coordinatePointer;
  const wordsAt=sourcesAt+sourceCount*8,words=new Uint32Array(space.buffer,wordsAt,wordCount);
  let row=0,offset=0;
  for(const {mesh,count,source,welds,indices} of parts){
    words.set([mesh,count,indices?.length??0xffffffff,Number(Boolean(source)),Number(Boolean(welds))],row);
    row+=5;
    if(source){space.set(source,offset);offset+=source.length;}
    if(welds){words.set(welds,row);row+=welds.length;}
    if(indices){words.set(indices,row);row+=indices.length;}
  }
  const handle=kernel.open_model_connectivity(wordsAt,wordCount,sourcesAt,sourceCount);
  if(!handle)return null;
  return {
    handle,
    select(seeds){
      const length=modelPickWordCount(seeds);
      const data=coordinates(Math.max(1,Math.ceil(length/2))),at=coordinatePointer;
      const rows=new Uint32Array(data.buffer,at,length);
      writeModelPicks(rows,seeds);
      return !!kernel.select_model_components(handle,at,length);
    },
    dispose:()=>kernel.close_model_connectivity(handle)
  };
}

function modelEditElementBatch(geometry, topology, kind, {hits,connectivity,mesh=0}, identity){
  const vertexCount = geometry.attributes.position.count;
  const triangles = Math.floor((geometry.index?.count ?? vertexCount) / 3);
  const edges = kind === 'edge' ? topology?.edgeIndices : null;
  const faces = kind === 'face' ? topology?.faces : null;
  // Visitors can change the selection or topology. Only they need a stable
  // snapshot for resolving the face rows returned by the kernel.
  const rows = faces && (!identity || !(faces instanceof Map)) ? [...faces] : null;
  const faceCount = rows?.length ?? faces?.size;
  const mode = kind === 'vertex' ? 0 : edges ? 1 : kind === 'edge' ? 2 : faces ? 3 : 4;
  const count = kind === 'vertex' ? vertexCount : edges ? edges.length / 2 : kind === 'edge' ? triangles * 3 : faceCount ?? triangles;
  if (!count) return;
  const stride = kind === 'edge' ? 2 : mode === 4 ? 4 : 1;
  const indices = edges ?? (kind === 'vertex' ? null : geometry.index?.array);
  const indexCount = faceCount ?? indices?.length ?? 0, hitCount = hits?.length ?? 0;
  const hitWords = Math.ceil(hitCount / 4);
  const sources = identity?.sources, welds = identity?.welds;
  const sourceCount = faces && identity ? faceCount : sources?.length ?? 0, weldCount = welds?.length ?? 0;
  const data = coordinates(Math.ceil((indexCount + hitWords + count * stride + sourceCount + weldCount) / 2));
  const pointer = coordinatePointer, hitsAt = pointer + indexCount * 4;
  const outputAt = hitsAt + hitWords * 4;
  const sourcesAt = outputAt + count * stride * 4, weldsAt = sourcesAt + sourceCount * 4;
  if (faces) {
    const first = new Uint32Array(data.buffer, pointer, count);
    const ids = identity && new Int32Array(data.buffer, sourcesAt, count);
    let i = 0;
    const write = (face, id) => {
      first[i] = face.triangles[0];
      if (ids) ids[i] = id;
      i++;
    };
    if (rows) for (const [id, face] of rows) write(face, id);
    else faces.forEach(write);
  } else {
    if (indexCount) new Uint32Array(data.buffer, pointer, indexCount).set(indices);
    if (sourceCount) new Int32Array(data.buffer, sourcesAt, sourceCount).set(sources);
  }
  if (hitCount) new Uint8Array(data.buffer, hitsAt, hitCount).set(hits);
  if (weldCount) new Uint32Array(data.buffer, weldsAt, weldCount).set(welds);
  const length = kernel.collect_model_edit_elements(mode, count, pointer, indexCount, hitsAt, hitCount,
    connectivity?.handle??0, identity?.mesh??mesh, outputAt);
  return {mode,stride,faces:rows,length,outputAt,sourcesAt,sourceCount,weldsAt,weldCount};
}

export function visitModelEditElements(geometry, topology, kind, filter, visit){
  const batch=modelEditElementBatch(geometry,topology,kind,filter);
  if(!batch)return;
  const {faces,mode,stride,length,outputAt}=batch;
  // Selection callbacks may use the shared WASM scratch space to resolve vertex welds.
  const result = new Uint32Array(kernel.memory.buffer, outputAt, length).slice();
  for (let row = 0; row < length; row += stride) {
    if (faces) {
      const [id, face] = faces[result[row]];
      visit(face.triangles, id);
    } else if (mode === 4) {
      visit(result.subarray(row + 1, row + stride), result[row]);
    } else {
      visit(result.subarray(row, row + stride));
    }
  }
}

const editActions={add:0,extend:1,subtract:2,invert:3,toggle:5,intersect:6};
export function createModelEditSelection(resolveItem,resolveTargets,entryKind,meshes){
  let handle=0,snapshot=null;
  function allocate(){
    requireKernel();
    return handle||=kernel.open_model_edit_selection();
  }
  function reset(action,capacity=0){
    // Older kernels ignore the hint. Older clients omit it (zero in WASM).
    if(handle||capacity)kernel.reset_model_edit_selection(allocate(),action,capacity);
    snapshot=null;
  }
  // Read these borrowed rows synchronously. Copy them before
  // resolving faces or returning to callers that may grow kernel memory.
  function currentRows(){
    const count=handle&&kernel.model_edit_selection_size(handle);
    if(!count)return null;
    // The selection owns the output until its next snapshot. Keep the
    // offset only, since another kernel call can replace memory.buffer.
    const state=snapshot??={};
    const pointer=state.pointer??=kernel.model_edit_selection_items(handle);
    return new Uint32Array(kernel.memory.buffer,pointer,count*4);
  }
  function resolved(){
    const state=snapshot??={};
    if(state.items)return state;
    const rows=currentRows()?.slice();
    if(!rows){state.items=[];return state;}
    const result=[];
    for(let i=0;i<rows.length;i+=4)
      result.push(state.last&&i===rows.length-4?state.last:resolveItem(rows[i],rows[i+1],rows[i+2],rows[i+3]));
    state.items=result;
    return state;
  }
  function compactRuns(rows){
    // Resolve faces only after copying the records, since topology lookups
    // may grow WASM memory. Keep just the triangle indices in each run.
    for(let i=1;i<rows.length;i+=4)if(rows[i]>1){rows=rows.slice();break;}
    const groups=[];
    for(let start=0;start<rows.length;){
      const mesh=rows[start],kind=Math.min(2,rows[start+1]);
      let end=start+4;
      while(end<rows.length&&rows[end]===mesh&&Math.min(2,rows[end+1])===kind)end+=4;
      let indices;
      if(kind===2){
        const faces=[];
        let size=0;
        for(;start<end;start+=4){
          const face=resolveItem(mesh,rows[start+1],rows[start+2],rows[start+3]).indices;
          faces.push(face);
          size+=face.length;
        }
        indices=new Uint32Array(size);
        let offset=0;
        for(const face of faces){indices.set(face,offset);offset+=face.length;}
      }else{
        indices=new Uint32Array((end-start)/4*(1+kind));
        for(let i=0;start<end;start+=4){
          indices[i++]=rows[start+2];
          if(kind)indices[i++]=rows[start+3];
        }
      }
      groups.push({mesh:meshes[mesh],kind:kind===2?'face':kind?'edge':'vertex',indices});
    }
    return groups;
  }

  function runs(){
    if(!entryKind)return resolved().items;
    const state=snapshot??={};
    if(state.runs)return state.runs;
    const rows=meshes&&!state.items?currentRows():null;
    if(rows)return state.runs=compactRuns(rows);
    const items=resolved().items;
    // Only merge consecutive entries, preserving transparent draw order
    // and the first representative when an authored vertex has UV splits.
    const groups=[];
    for(let start=0;start<items.length;){
      const mesh=items[start].mesh,kind=entryKind(items[start].indices);
      let end=start+1,count=items[start].indices.length;
      while(end<items.length&&items[end].mesh===mesh&&entryKind(items[end].indices)===kind)
        count+=items[end++].indices.length;
      const indices=new Uint32Array(count);
      let offset=0;
      while(start<end){
        const row=items[start++].indices;
        if(row.length<=2)for(let i=0;i<row.length;i++)indices[offset++]=row[i];
        else{indices.set(row,offset);offset+=row.length;}
      }
      groups.push({mesh,kind,indices});
    }
    return state.runs=groups;
  }

  function vertexRuns(){
    const state=snapshot??={};
    if(state.vertices)return state.vertices;
    const entries=runs();
    if(!meshes||!kernel?.compact_model_vertex_picks)return entries;
    // Keep complete triangle and edge indices for drawing. Only the pivot
    // and alias queries can omit later visits to the same local row.
    return state.vertices=entries.map(entry=>{
      const {mesh,indices}=entry,count=mesh.geometry?.attributes.position.count;
      if(!count||indices.length<=count)return entry;
      const at=coordinates(Math.ceil(indices.length/2)).byteOffset;
      new Uint32Array(kernel.memory.buffer,at,indices.length).set(indices);
      const used=kernel.compact_model_vertex_picks(at,indices.length,count);
      if(used<0||used>count)throw Error('选区顶点编号超出范围');
      return {mesh,indices:new Uint32Array(kernel.memory.buffer,at,used).slice()};
    });
  }

  return {
    get size(){return handle&&kernel.model_edit_selection_size(handle);},
    packed(){return currentRows()?.slice()??null;},
    packedByOwner(owners){
      // Count directly in the borrowed buffer. Each saved owner gets its
      // own array so that a small selection cannot pin a whole mesh batch.
      const rows=currentRows(),groups=new Map();
      if(!rows)return groups;
      const parts=owners.map(owner=>{
        let group=groups.get(owner);
        if(!group)groups.set(owner,group={length:0});
        return group;
      });
      for(let i=0;i<rows.length;i+=4)parts[rows[i]].length+=4;
      for(const [owner,group] of groups){
        if(group.length)groups.set(owner,group.rows=new Uint32Array(group.length));
        else groups.delete(owner);
      }
      for(let i=rows.length-4;i>=0;i-=4){
        const group=parts[rows[i]];
        group.length-=4;
        for(let k=0;k<4;k++)group.rows[group.length+k]=rows[i+k];
      }
      return groups;
    },
    key(){
      if(!this.size)return '0';
      // Pointer updates report the same selection throughout a transform.
      const state=snapshot??={};
      return state.key??=String(kernel.model_edit_selection_key(handle));
    },
    runs,vertexRuns,
    values(){return resolved().items.values();},
    last(){
      const state=snapshot??={};
      if(state.items)return state.items.at(-1);
      if(state.last)return state.last;
      const rows=currentRows();
      if(!rows)return;
      const i=rows.length-4;
      return state.last=resolveItem(rows[i],rows[i+1],rows[i+2],rows[i+3]);
    },
    targets(){
      // Each selection mutation replaces the snapshot, even when swapping
      // UV seam representatives leaves the authored selection key unchanged.
      const state=snapshot??={};
      const targets=state.targets??=resolveTargets(vertexRuns());
      return targets.map(({mesh,vertices})=>({mesh,vertices:vertices.slice()}));
    },
    clear(count=0){reset(0,Number.isSafeInteger(count)&&count>0&&count<=0xffffffff?count:0);},
    invert(){reset(1);},
    finishInvert(){reset(2);},
    neighborhood(primitives,owner,kind,action,expand=false,seed,capacity=0){
      const modes={vertex:0,edge:1,face:2,grow:3,shrink:4,loop:5,ring:6,boundary:7};
      if(!seed&&!this.size&&action!=='boundary'||!primitives.length||!Object.hasOwn(modes,action))return false;
      allocate();
      let length=0;
      for(const {topology:t} of primitives){
        if(!t?.faces||!t.faceBoundaries)return false;
        length+=3+t.vertices.length+2*t.faces.size+t.faceBoundaries.length;
      }
      const scratch=coordinates(Math.ceil(length/2)),words=new Uint32Array(scratch.buffer,coordinatePointer,length);
      let i=0;
      for(const {mesh,topology:{vertices,faces,faceBoundaries}} of primitives){
        words.set([mesh,vertices.length,faces.size],i);i+=3;
        words.set(vertices,i);i+=vertices.length;
        for(const [id,face] of faces){words[i++]=id;words[i++]=face.edges.length/2;}
        words.set(faceBoundaries,i);i+=faceBoundaries.length;
      }
      const ok=seed
        ?kernel.pick_model_loop(handle,owner,modes[kind],action==='ring',seed.toggle,seed.a,seed.b,coordinatePointer,length)
        :kernel.change_model_edit_selection(handle,owner,modes[kind],modes[action]+(expand?8:0),coordinatePointer,length,capacity);
      if(!ok)return false;
      snapshot=null;
      return true;
    },
    // Keep removal indices stable until the final material. Older kernels
    // ignore this hint and still apply each primitive immediately.
    batchBox(action,collect){
      const defer=action==='toggle'||action==='subtract';
      if(defer)reset(4);
      let complete=false;
      try{collect();complete=true;}
      finally{
        // A failed intersection must drop partial hits, not trim the selection.
        if(defer||action==='intersect')this.finishBox(complete?action:null);
      }
    },
    finishBox(action){reset(action==='intersect'?3:2);},
    retain(meshes){
      if(!this.size)return;
      if(!meshes.length){reset(0);return;}
      const scratch=coordinates(Math.ceil(meshes.length/2));
      new Uint32Array(scratch.buffer,coordinatePointer,meshes.length).set(meshes);
      kernel.retain_model_edit_meshes(handle,coordinatePointer,meshes.length);
      snapshot=null;
    },
    pick(mesh,owner,kind,first,second,sourceA,weldA,sourceB,weldB,faceId){
      kernel.toggle_model_edit_item(allocate(),mesh,owner,kind,first,second,sourceA??-1,sourceB??-1,weldA??0,weldB??0,faceId??0);
      snapshot=null;
    },
    // Reuse the same identity rules as box selection. Several UV seams may
    // refer to one source element, so add the batch instead of toggling rows.
    addRows(mesh,owner,element,rows,topology,welds,{restore=false}={}){
      const face=element==='face',sources=face?topology?.polygonIds:topology?.vertices;
      if(restore&&(face||rows.length%4))throw Error('选区记录无效');
      const mode=face?(sources?3:4):element==='edge'?1:0;
      const records=mode===4?rows.flatMap(index=>[index,0,0,0]):rows;
      const n=sources?.length??0,m=welds?.length??0;
      // Restore packed vertex and edge records with the same single-pick
      // toggles used for sparse rows, including repeated UV aliases.
      const count=restore?rows.length/4*(1+mode):records.length;
      const state=allocate(),length=count+n+m;
      const buffer=coordinates(Math.ceil(length/2));
      const words=new Uint32Array(buffer.buffer,coordinatePointer,length);
      if(restore){
        for(let i=0,j=0;i<rows.length;i+=4){
          words[j++]=rows[i+2];
          if(mode)words[j++]=rows[i+3];
        }
      }else words.set(records);
      if(n)words.set(sources,count);
      if(m)words.set(welds,count+n);
      const start=coordinatePointer+4*count;
      kernel.select_model_edit_items(state,restore?4:editActions.add,mode,mesh,owner,coordinatePointer,count,start,n,start+n*4,m);
      snapshot=null;
    },
    apply(geometry,topology,kind,filter,action,mesh,owner,sources,welds){
      const batch=modelEditElementBatch(geometry,topology,kind,filter,{mesh,sources,welds});
      if(!batch?.length)return;
      const {mode,length,outputAt,sourcesAt,sourceCount,weldsAt,weldCount}=batch;
      kernel.select_model_edit_items(allocate(),editActions[action],mode,mesh,owner,
        outputAt,length,sourcesAt,sourceCount,weldsAt,weldCount);
      snapshot=null;
    },
    dispose(){
      if(handle)kernel.close_model_edit_selection(handle);
      handle=0;snapshot=null;
    }
  };
}

function modelTopologyInput(primitives,selection){
  let vertexCount=0,wordCount=1,space=0;
  const formats=[];
  for(const {geometry,topology} of primitives){
    const {position}=geometry.attributes;
    const format=sequentialFormat(position);
    formats.push(format);
    space=Math.max(space,modelReadWords(format,Math.min(position.count,modelReadBatch)));
    if(!topology?.faceSpans||topology.vertices.length!==position.count)
      throw Error('原拓扑未就绪，请重新打开工程后重试');
    vertexCount+=position.count;
    wordCount+=5+position.count+topology.faceSpans.length+topology.faceTriangles.length+topology.faceBoundaries.length;
  }
  wordCount+=modelPickWordCount(selection);
  const staging=vertexCount*3+Math.ceil(wordCount/2);
  const data=coordinates(staging+Math.max(16,space)),pointsAt=coordinatePointer;
  const wordsAt=pointsAt+vertexCount*24,words=new Uint32Array(data.buffer,wordsAt,wordCount);
  let row=0,offset=1;
  words[0]=primitives.length;
  for(const [i,{mesh,geometry,topology:{vertices,faceSpans,faceTriangles,faceBoundaries}}] of primitives.entries()){
    const {position}=geometry.attributes;
    writeModelPositions(data,row*3,staging,position,formats[i]);
    row+=position.count;
    words.set([mesh,position.count,faceSpans.length/2,faceTriangles.length,faceBoundaries.length],offset);
    offset+=5;
    words.set(vertices,offset);offset+=vertices.length;
    words.set(faceSpans,offset);offset+=faceSpans.length;
    words.set(faceTriangles,offset);offset+=faceTriangles.length;
    words.set(faceBoundaries,offset);offset+=faceBoundaries.length;
  }
  writeModelPicks(words,selection,offset);
  return {data,staging,wordsAt,wordCount,pointsAt,vertexCount};
}

export function modelDeformPlan(primitives,selection,mode,world){
  const kind=['proportional','connected','vertexSlide','edgeSlide','individual','individualConnected','individualSelected'].indexOf(mode);
  if(kind<0||world?.elements?.length!==16)throw Error('变换类型无效');
  const {data,staging,wordsAt,wordCount,pointsAt,vertexCount}=modelTopologyInput(primitives,selection);
  data.set(world.elements,staging);
  return kernelReply(kernel.model_deform_plan(wordsAt,wordCount,pointsAt,vertexCount,kind,pointsAt+staging*8),readProjectJSON);
}

export function applyModelDeform(source,extra,frame,radius,kind,out){
  const n=source.length;
  if(n%3||out.length!==n||extra.length!==(kind===6?n:kind>=8?n/3*4:n/3)||frame.length!==55)throw Error('变换顶点数量无效');
  const data=coordinates(n+extra.length+55),at=coordinatePointer;
  data.set(source);data.set(extra,n);data.set(frame,n+extra.length);
  kernel.model_deform_apply(at,n/3,at+8*n,at+8*(n+extra.length),radius,kind);
  out.set(data.subarray(0,n));
}

export function smoothModelTopology(primitives,selection,{factor,iterations,axes,keepBoundary}){
  const {wordsAt,wordCount,pointsAt,vertexCount}=modelTopologyInput(primitives,selection);
  const mask=axes.length===3?axes.reduce((bits,enabled,axis)=>enabled?bits|(1<<axis):bits,0):0;
  return kernelReply(kernel.smooth_model_topology(wordsAt,wordCount,pointsAt,vertexCount,
    factor,iterations,mask,Boolean(keepBoundary)),readProjectJSON);
}

export function createModelTransformKernel(tool,view,pivot,{left,top,width,height},pointer,global,local,isLocal,increment){
  const data=coordinates(81),at=coordinatePointer;
  data.set(view.projectionMatrix.elements);
  data.set(view.projectionMatrixInverse.elements,16);
  data.set(view.matrixWorld.elements,32);
  data.set(view.matrixWorldInverse.elements,48);
  data.set([left,top,width,height],64);
  pivot.toArray(data,68);
  data.set([view.near,view.far],71);
  global.toArray(data,73);
  local.toArray(data,77);
  let handle=kernel.open_model_transform(at,at+73*8,modelTransformModes.indexOf(tool),isLocal,
    Boolean(view.isPerspectiveCamera),pointer?.clientX??NaN,pointer?.clientY??NaN);
  if(Number.isFinite(increment))kernel.model_transform_increment(handle,increment);
  return {
    key(key,shift){
      if(!key)return false;
      return withKernelBytes(encoder.encode(key),(bytes,length)=>Boolean(kernel.key_model_transform(handle,bytes,length,shift)));
    },
    move:(x,y,shift,ctrl)=>kernel.move_model_transform(handle,x,y,shift,ctrl),
    modifiers:(shift,ctrl)=>kernel.model_transform_modifiers(handle,shift,ctrl),
    rebase:()=>kernel.model_transform_rebase(handle),
    snap:delta=>kernel.model_transform_snap_delta(handle,delta?.x??NaN,delta?.y??NaN,delta?.z??NaN),
    result(){
      const matrix=coordinates(16);
      if(kernel.model_transform_result(handle,coordinatePointer))return matrix;
    },
    describe:()=>kernelReply(kernel.describe_model_transform(handle),bytes=>JSON.parse(decoder.decode(bytes))),
    guides(){
      const points=coordinates(12);
      const count=kernel.model_transform_guides(handle,coordinatePointer);
      return Array.from({length:count},(_,index)=>points.subarray(index*4,index*4+4));
    },
    dispose(){if(handle)kernel.close_model_transform(handle);handle=0;}
  };
}

const selectionDraftSize=14;
function writeSelectionDraft(data,{region,offset,scale,angle,owner}){
  const image=owner.image;
  data.set(region.rect);
  data.set(offset,4);data.set(scale,6);data[8]=angle;
  data.set(image?[image.x,image.y,image.rotation,...image.stretch]:[0,0,0,1,1],9);
  return Boolean(image);
}

export function dragSelectionDraft(draft,kind,start,end,constrained=false){
  const data=coordinates(selectionDraftSize);
  const image=writeSelectionDraft(data,draft);
  kernel.drag_selection_draft(coordinatePointer,kind==='move'?0:kind==='rotate'?1:2,image,constrained,...start,...end);
  return {offset:[data[4],data[5]],scale:[data[6],data[7]],angle:data[8]};
}

// UI distances are measured in document pixels. Selection coordinates stay
// normalized to the complete editing grid, including margins around a crop.
export function selectionPixelAxes({canvasRect,canvasSize}){
  return canvasSize&&canvasRect?canvasSize.map((size,i)=>size/(canvasRect[i+2]-canvasRect[i])):[4096,4096];
}

export function selectionDraftControls(draft){
  const data=coordinates(selectionDraftSize+15),image=writeSelectionDraft(data,draft);
  kernel.selection_draft_controls(coordinatePointer,coordinatePointer+selectionDraftSize*8,image);
  const axes=selectionPixelAxes(draft.owner);
  return Array.from({length:5},(_,i)=>{
    const values=Array.from(data.subarray(selectionDraftSize+i*3,selectionDraftSize+(i+1)*3));
    return i<2?values.map(n=>n*axes[i]/4096):values;
  });
}

export function selectionDraftPoint(draft,[x,y]){
  const data=coordinates(selectionDraftSize+2);
  writeSelectionDraft(data,draft);
  kernel.selection_draft_point(coordinatePointer,coordinatePointer+selectionDraftSize*8,x,y);
  return [data[selectionDraftSize],data[selectionDraftSize+1]];
}

export function selectionRotationHandle(corners,pivot,{width,height}){
  const data=coordinates(10);
  data.set(pivot,writePairs(data,0,corners));
  kernel.selection_rotation_handle(coordinatePointer,width,height);
  return [data[8],data[9]];
}

export function selectionImageBounds({x,y,size,scale,stretch}){
  const data=coordinates(4);
  kernel.selection_image_bounds(coordinatePointer,x,y,...size,scale,...stretch);
  return Array.from(data);
}

export function selectionImagePatch(draft){
  const data=coordinates(selectionDraftSize+5);
  writeSelectionDraft(data,draft);
  kernel.selection_image_patch(coordinatePointer,coordinatePointer+selectionDraftSize*8);
  const [x,y,rotation,sx,sy]=data.subarray(selectionDraftSize);
  return {x,y,rotation,uvScale:[sx,sy]};
}

export function selectionEllipse(rect){
  const count=192;
  const data=coordinates(count*2);
  kernel.selection_ellipse(coordinatePointer,...rect);
  return readPairs(data,0,count);
}

export function selectionLassoStep(path,cursor,{width,height},finished=false){
  const data=coordinates(4+2*(path.length+1));
  writePairs(data,4,path);
  const counts=kernel.selection_lasso_step(coordinatePointer,path.length,...cursor,width,height,finished);
  const saved=counts&0xffff,shown=counts>>>16;
  const retained=saved<path.length?readPairs(data,4,saved):
    saved>path.length?[...path,[data[4+2*path.length],data[5+2*path.length]]]:path;
  const polygon=retained.slice();
  if(shown>saved)polygon.push([data[4+2*saved],data[5+2*saved]]);
  return {path:retained,region:{rect:Array.from(data.subarray(0,4)),polygon}};
}

export function selectionPolygonCursor(raw,first,last,{width,height},mayClose,snap){
  const data=coordinates(6);
  writePairs(data,0,[raw,first,last]);
  const status=kernel.selection_polygon_cursor(coordinatePointer,width,height,mayClose,snap);
  return {cursor:[data[0],data[1]],close:status===1,append:status===2};
}

export function selectionHasShape(rect,polygon){
  const count=polygon?.length??0,data=coordinates(4+2*count);
  data.set(rect);
  if(count)writePairs(data,4,polygon);
  return Boolean(kernel.selection_has_shape(coordinatePointer,coordinatePointer+32,count));
}

export function liveStrokeWindow(edits,visible,bleed=0,displayed=0,savedStrip=false){
  if(!visible||edits.some(({stroke})=>stroke.symmetry))return;
  const length=7+edits.reduce((total,{stroke})=>total+4+stroke.stamps.length*2,0);
  const data=coordinates(length);
  writePairs(data,3,visible);
  let offset=7;
  for(const {stroke} of edits){
    data[offset++]=stroke.radius;
    data[offset++]=stroke.tip?.tipAsset?1:0;
    data[offset++]=stroke.tip?.scatter??0;
    data[offset++]=stroke.stamps.length;
    offset=writePairs(data,offset,stroke.stamps);
  }
  const dimensions=kernel.plan_live_stroke_window(coordinatePointer,length,bleed,displayed,savedStrip);
  if(dimensions)return Array.from(data.subarray(0,dimensions===4?4:3));
}

export function liveBoundedWindow(bounds,frame,visible,limit){
  const data=coordinates(15);
  data.set(frame,3);
  if(visible)writePairs(data,7,visible);
  if(bounds)data.set(bounds,11);
  if(kernel.plan_live_bounded_window(coordinatePointer,Boolean(bounds),Boolean(visible),limit))
    return Array.from(data.subarray(0,3));
}

export function liveMoveWindow(bounds,offset){
  const data=coordinates(6);
  data.set(bounds);
  data.set(offset,4);
  if(kernel.plan_live_move_window(coordinatePointer))return Array.from(data.subarray(0,3));
}

export function createCurveSession({points,channel,selected}){
  requireKernel();
  const request=(value,call)=>withKernelBytes(encoder.encode(JSON.stringify(value)),call);
  const session=request({points,channel:channel??'rgb',selected},kernel.new_curve_session);
  if(!session)throw Error('无法打开图像曲线');
  const read=result=>result?kernelReply(result,readProjectJSON):null;
  return {
    edit:value=>request(value,(pointer,length)=>kernel.edit_curve_session(session,pointer,length)),
    view:()=>read(kernel.view_curve_session(session)),
    preview:()=>read(kernel.preview_curve_session(session)),
    finish:commit=>read(kernel.finish_curve_session(session,commit)),
    close:()=>kernel.free_curve_session(session)
  };
}

export function materialHistogram(buffer,offset,width,linearize){
  const length=buffer.byteLength,data=coordinates(Math.max(1,Math.ceil(length/8)));
  new Uint8Array(data.buffer,coordinatePointer,length).set(new Uint8Array(buffer));
  return kernelReply(kernel.material_histogram(coordinatePointer,length,offset,width,linearize),readProjectJSON);
}

export function imageHistogramPaths(buffer){
  const length=buffer.byteLength,data=coordinates(Math.max(1,Math.ceil(length/8)));
  new Uint8Array(data.buffer,coordinatePointer,length).set(new Uint8Array(buffer));
  return kernelReply(kernel.image_histogram_paths(coordinatePointer,length),readProjectJSON);
}

export function nodeWireCubic(from,to){
  requireKernel();
  const bend=kernel.node_wire_bend(from.x,to.x);
  return [[from.x,from.y],[from.x+bend,from.y],[to.x-bend,to.y],[to.x,to.y]];
}

function nodeBoxBuffer(boxes,extra){
  const offset=4*boxes.length,data=coordinates(offset+extra);
  boxes.forEach(({x,y,type,height},index)=>{
    const start=4*index;
    data[start]=x;data[start+1]=y;data[start+2]=Number(type==='reroute');data[start+3]=height;
  });
  return {data,offset};
}

export function fitNodeView(boxes,width,height,pose,reveal=false){
  const {data,offset}=nodeBoxBuffer(boxes,3);
  data.set([pose.scale,pose.x,pose.y],offset);
  if(!kernel.fit_node_view(coordinatePointer,boxes.length,coordinatePointer+offset*8,width,height,reveal))return null;
  return {scale:data[offset],x:data[offset+1],y:data[offset+2]};
}

export function marqueeNodeView(boxes,start,point){
  const {data,offset}=nodeBoxBuffer(boxes,4+boxes.length);
  const count=kernel.marquee_node_view(coordinatePointer,boxes.length,coordinatePointer+offset*8,start.x,start.y,point.x,point.y);
  return {rect:Array.from(data.subarray(offset,offset+4)),indices:Array.from(data.subarray(offset+4,offset+4+count))};
}

export function dragNodePositions(starts,start,point,snap){
  const data=coordinates(Math.max(1,starts.length*2));
  starts.forEach(({position},index)=>data.set(position,index*2));
  kernel.drag_nodes(coordinatePointer,starts.length,start.x,start.y,point.x,point.y,snap);
  return readPairs(data,0,starts.length);
}

export function nodeViewPoint(x,y,pose){
  const data=coordinates(2);
  kernel.node_view_point(coordinatePointer,x,y,pose.x,pose.y,pose.scale);
  return {x:data[0],y:data[1]};
}

export function nearestNodePort(rects,x,y){
  const data=coordinates(Math.max(1,rects.length*4));
  rects.forEach(({x,y,width,height},index)=>data.set([x,y,width,height],index*4));
  return kernel.nearest_node_port(coordinatePointer,rects.length,x,y);
}

export function nodeWireGeometry(wires,scale){
  const count=wires.length,length=Math.max(1,4*count),input=coordinates(Math.max(1,count*8));
  const keys=wires.map(wire=>wire.key);
  wires.forEach(({cubic},index)=>writePairs(input,index*8,cubic));
  const handle=kernel.open_node_wires(coordinatePointer,count,scale);
  const read=hits=>{
    const data=coordinates(length);
    return Array.from({length:hits},(_,i)=>{
      const at=i*4;
      return {key:keys[data[at]],x:data[at+1],y:data[at+2],distance:data[at+3]};
    });
  };
  return {
    cut(from,to,tolerance,ignored,locate){
      const data=coordinates(length);
      for(let i=0;i<count;i++)data[i*4]=ignored.has(keys[i])?1:0;
      return read(kernel.trace_node_wires(handle,coordinatePointer,from.x,from.y,to.x,to.y,tolerance,locate));
    },
    nearest(point,bounds){
      coordinates(length);
      return read(kernel.nearest_node_wires(handle,coordinatePointer,point.x,point.y,...bounds));
    },
    dispose(){kernel.close_node_wires(handle);}
  };
}

function warpDescriptor(warp){
  if(!warp)return {kind:3,u:[],v:[],points:[],length:0};
  const kind=warp.mode==='smooth'?2:warp.mode==='mesh'?1:0;
  const u=kind===2?warp.u:[],v=kind===2?warp.v:[];
  const points=kind===2?u.length*v.length:kind===1?9:4;
  if(warp.points.length!==points||(kind===2&&(u.length<2||v.length<2)))throw Error('变形控制点尺寸无效');
  return {kind,u,v,points:warp.points,length:u.length+v.length+points*2};
}

function writeWarp(buffer,offset,{u,v,points}){
  buffer.set(u,offset);buffer.set(v,offset+u.length);
  return writePairs(buffer,offset+u.length+v.length,points);
}

function warpBuffer(warp,count){
  const geometry=warpDescriptor(warp),offset=geometry.length;
  const buffer=coordinates(offset+count*2);
  writeWarp(buffer,0,geometry);
  return {buffer,offset,kind:geometry.kind,nu:geometry.u.length,nv:geometry.v.length};
}

export function validateWarpGeometry(warp){
  return projectJSON('validate_saved_warp',warp??null);
}
export const editWarpMesh=request=>projectJSON('edit_warp_mesh',request);

export function createImageWarpDraft({mode,original}){
  requireKernel();
  const draft=withKernelBytes(encoder.encode(JSON.stringify({mode,original})),(pointer,length)=>
    kernel.new_image_warp(pointer,length));
  if(!draft)throw Error('无法打开图层变形');
  const read=result=>kernelReply(result,readProjectJSON);
  return {
    view:()=>read(kernel.image_warp_view(draft)),
    command:request=>withKernelBytes(encoder.encode(JSON.stringify(request)),(pointer,length)=>
      read(kernel.image_warp_command(draft,pointer,length))),
    move:([x,y],shift)=>read(kernel.move_image_warp(draft,x,y,shift)),
    close:()=>kernel.free_image_warp(draft)
  };
}

export function sampleWarpGeometry(warp,points,inverse,allowOutside){
  const {buffer,offset,kind,nu,nv}=warpBuffer(warp,points.length);
  writePairs(buffer,offset,points);
  kernel.sample_image_warp(coordinatePointer,kind,nu,nv,points.length,inverse,allowOutside);
  return points.map(([x,y],i)=>{
    const at=offset+2*i, u=buffer[at],v=buffer[at+1];
    if(!Number.isNaN(u)||!Number.isNaN(v))return [u,v];
    if(inverse&&!allowOutside||kind===2||!inverse&&!allowOutside&&
       (x< -1e-9||x>1+1e-9||y< -1e-9||y>1+1e-9))return null;
    return undefined;
  });
}

// Interleaved destination UV, saved source UV, homogeneous weight.
export function warpPreviewTriangles(placement,before,after){
  const a=warpDescriptor(before),b=warpDescriptor(after);
  const start=6+a.length+b.length;
  const cells=a.kind===2||b.kind===2?32:a.kind===1||b.kind===1?2:1;
  const capacity=5*6*cells*cells;
  const buffer=coordinates(start+capacity);
  buffer.set(placement);
  writeWarp(buffer,writeWarp(buffer,6,a),b);
  const count=kernel.image_warp_triangles(coordinatePointer,a.kind,a.u.length,a.v.length,b.kind,b.u.length,b.v.length,capacity);
  if(count)return new Float32Array(buffer.subarray(start,start+count*5));
}

export function projectWarpOverlay(warp,index,placement,canvas){
  const geometry=warpDescriptor(warp),{kind,u,v,points}=geometry;
  const lineCount=kernel.image_warp_overlay_lines(kind,u.length,v.length);
  const step=kind===2?33:kind===1?3:4,ringSamples=kind===2?17:0;
  const output=12+geometry.length,linesAt=output+2*points.length,ringAt=linesAt+2*lineCount*step;
  const buffer=coordinates(ringAt+8*ringSamples);
  buffer.set(placement,0);buffer.set(canvas,6);
  writeWarp(buffer,12,geometry);
  const density=kernel.project_image_warp_overlay(coordinatePointer,kind,u.length,v.length,index,step,ringSamples);
  return {density,points:readPairs(buffer,output,points.length),
    lines:Array.from({length:lineCount},(_,i)=>readPairs(buffer,linesAt+2*i*step,step)),
    influence:readPairs(buffer,ringAt,4*ringSamples)};
}

export function warpCssTransform(corners,width,height){
  const data=coordinates(16);
  for(let i=0;i<corners.length;i++)data.set(corners[i],i*2);
  kernel.image_quad_css_transform(coordinatePointer,width,height);
  return Array.from(data);
}

export function imagePlacementGeometry({width,height},{x,y,scale,stretch,rotation}){
  const data=coordinates(12);
  kernel.prepare_image_placement(coordinatePointer,width,height,scale,stretch[0],stretch[1],rotation,x,y);
  const placement=data.slice(0,6),matrix=Array.from(data.subarray(6));
  const map=(points,inverse)=>{
    const buffer=coordinates(6+points.length*2);
    buffer.set(placement);
    writePairs(buffer,6,points);
    kernel.place_image_points(coordinatePointer,points.length,inverse);
    return readPairs(buffer,6,points.length);
  };
  return {matrix,parameters:placement,toCanvas:point=>map([point],false)[0],toLayer:point=>map([point],true)[0],
    toCanvasPoints:points=>map(points,false)};
}

export function mapImageSpaceGeometry(points,from,to){
  const data=coordinates(12+2*points.length);
  data.set(from);data.set(to,6);
  writePairs(data,12,points);
  kernel.map_image_space_points(coordinatePointer,points.length);
  return readPairs(data,12,points.length);
}

export function mapMaskWarpGeometry(points,current,authored,steps,inverse){
  if(!steps.length)return mapImageSpaceGeometry(points,inverse?current:authored,inverse?authored:current);
  const history=steps.map(({space,placement,from,to})=>
    ({space,placement,warps:[warpDescriptor(from),warpDescriptor(to)]}));
  if(inverse)history.reverse();
  const length=12+history.reduce((n,{warps})=>n+18+warps[0].length+warps[1].length,0);
  const data=coordinates(length+2*points.length);
  data.set(current);data.set(authored,6);
  let offset=12;
  for(const {space,placement,warps} of history){
    data.set(space,offset);data.set(placement,offset+6);
    offset+=12;
    for(const warp of warps){
      data[offset++]=warp.kind;data[offset++]=warp.u.length;data[offset++]=warp.v.length;
      offset=writeWarp(data,offset,warp);
    }
  }
  writePairs(data,length,points);
  kernel.map_image_mask_points(coordinatePointer,length,history.length,points.length,inverse);
  return readPairs(data,length,points.length);
}

export function dragWarpGeometry(warp,index,[x,y],start,shift=false){
  const points=warp.points,mode=warp.mode==='skew'?1:warp.mode==='perspective'?2:0;
  const data=coordinates(2*points.length);
  writePairs(data,0,points);
  if(!kernel.drag_image_warp_control(coordinatePointer,points.length,mode,index,x,y,start?.[0]??0,start?.[1]??0,!!start,shift))
    throw Error('变形控制点无效');
  return readPairs(data,0,points.length);
}

export function unionLayoutBounds(entries,pairs=false){
  if(!entries.length)return null;
  const stride=pairs?2:4;
  const data=coordinates(4+stride*entries.length);
  for(let i=0;i<entries.length;i++)data.set(entries[i],4+stride*i);
  kernel.union_image_layout_bounds(coordinatePointer,entries.length,pairs);
  return Array.from(data.subarray(0,4));
}

export function layoutBoundsCenter(bounds){
  const data=coordinates(4);
  data.set(bounds);
  kernel.center_image_layout_bounds(coordinatePointer);
  return [data[0],data[1]];
}

export const layoutAxes=scale=>Array.isArray(scale)?scale:[scale,scale];
export const layoutScale=(x,y)=>x===y&&x>0?x:[x,y];

export function mapLayoutPoints(points,{pivot,offset,scale,angle}){
  if(!points.length)return [];
  const data=coordinates(2*points.length);
  writePairs(data,0,points);
  kernel.transform_image_layout_points(coordinatePointer,points.length,...pivot,...offset,...layoutAxes(scale),angle);
  return readPairs(data,0,points.length);
}

export function mapLayoutBounds(bounds,{pivot,offset,scale,angle}){
  const data=coordinates(4);
  data.set(bounds);
  kernel.transform_image_layout_bounds(coordinatePointer,...pivot,...offset,...layoutAxes(scale),angle);
  return Array.from(data);
}

export function mapLayoutClip(bounds,space){
  const data=coordinates(10);
  data.set(bounds);data.set(space,4);
  kernel.map_image_layout_clip(coordinatePointer);
  return Array.from(data.subarray(0,4));
}

export function snapLayoutAxis(bounds,guides,nearby,axis,limit){
  const data=coordinates(7+guides.length+4*nearby.length);
  data.set(bounds,2);data[6]=limit;data.set(guides,7);
  for(let i=0;i<nearby.length;i++)data.set(nearby[i],7+guides.length+4*i);
  kernel.snap_image_layout_axis(coordinatePointer,guides.length,nearby.length,axis);
  return Number.isNaN(data[0])?null:[data[0],data[1]];
}

const layoutGestureMode={move:0,scale:1,rotate:2,movePixels:3,corner:4,width:5,height:6};
export function imageLayoutGesture(base,kind,start,pointer,shift,snap,pixelAxes){
  const x=snap?.guides?.x??[],y=snap?.guides?.y??[],nearby=snap?.nearby??[];
  // The fixed header matches LayoutGesture, followed by the two guide lists and rectangles.
  const header=19,guideLength=x.length+y.length;
  // Keep the original ABI header and source list. A separate block holds
  // the actual document clip plus two optional pairs of spacing segments.
  const spacing=header+guideLength+4*nearby.length;
  const data=coordinates(spacing+12);
  data.set(snap?.frame??[0,0,1,1],spacing);
  data.fill(NaN,spacing+4);
  const [sx,sy]=layoutAxes(base.scale);
  data.set([...base.offset,sx,base.angle,...base.pivot,...start,...pointer]);
  data[18]=sy;
  const resizing=layoutGestureMode[kind]>=4;
  if(resizing)data.set(snap.bounds,10);
  else if(snap){
    data.set(snap.bounds,10);data.set(snap.tolerance,14);
    data.set(x,header);data.set(y,header+x.length);
    for(let i=0;i<nearby.length;i++)data.set(nearby[i],header+guideLength+4*i);
  }
  kernel.update_image_layout_gesture(coordinatePointer,layoutGestureMode[kind],shift,!resizing&&!!snap,resizing&&!!snap.center,
    coordinatePointer+header*8,x.length,y.length,nearby.length,coordinatePointer+spacing*8,pixelAxes?.[0],pixelAxes?.[1]);
  const distances=[spacing+4,spacing+8].map(i=>Number.isFinite(data[i])?Array.from(data.subarray(i,i+4)):null);
  return {...(distances.some(Boolean)?{distances}:{}),transform:{...base,offset:[data[0],data[1]],scale:layoutScale(data[2],data[18]),angle:data[3]},
    snapped:[data[16],data[17]].map(value=>Number.isNaN(value)?null:value)};
}

export function imageLayoutNudge(axis,sign,shift,pixelAxes){
  const data=coordinates(2);
  kernel.image_layout_nudge(coordinatePointer,axis,sign,shift);
  if(pixelAxes)data[axis]*=4096/pixelAxes[axis];
  return [data[0],data[1]];
}

export const imageLayoutGuide=value=>kernel.image_layout_guide(value);

const numberOrNaN=value=>typeof value==='number'?value:NaN;

export function resolveRenderRegionPixels(bounds,width,height,crop){
  const data=coordinates(6);
  data.set(bounds);
  if(!kernel.resolve_render_region(coordinatePointer,numberOrNaN(width),numberOrNaN(height),crop))
    throw Error('渲染区域与相机画面不一致');
  return {pixels:Array.from(data.subarray(0,4)),output:[data[4],data[5]]};
}

export const documentGeometry={
  validDimensions(width,height){
    requireKernel();
    return !!kernel.valid_document_dimensions(numberOrNaN(width),numberOrNaN(height));
  },
  initialFrame(width,height){
    const data=coordinates(4);
    kernel.initial_document_frame(coordinatePointer,width,height);
    return Array.from(data);
  },
  validFrame(frame){
    if(!Array.isArray(frame)||frame.length!==4)return false;
    const data=coordinates(4);
    data.set(frame.map(numberOrNaN));
    return !!kernel.valid_document_frame(coordinatePointer);
  },
  clip(frame){
    const data=coordinates(4);
    data.set(frame);
    kernel.document_frame_clip(coordinatePointer);
    return Array.from(data);
  },
  resize(frame,mode,oldWidth,oldHeight,{width,height,anchor,left,top}){
    const data=coordinates(4);
    data.set(frame);
    const status=kernel.resize_document_frame(coordinatePointer,mode,oldWidth,oldHeight,
      numberOrNaN(width),numberOrNaN(height),numberOrNaN(anchor),numberOrNaN(left),numberOrNaN(top));
    return {status,frame:status?null:Array.from(data)};
  },
  preview(width,height,frameWidth,frameHeight,resolution){
    const data=coordinates(2);
    kernel.document_preview_dimensions(coordinatePointer,width,height,frameWidth,frameHeight,resolution);
    return [data[0],data[1]];
  },
  thumbnail(width,height,limit){
    const data=coordinates(2);
    kernel.document_thumbnail_dimensions(coordinatePointer,width,height,limit);
    return [data[0],data[1]];
  },
  fit(width,height,limitWidth,limitHeight){
    const data=coordinates(2);
    kernel.fit_document_box(coordinatePointer,width,height,limitWidth,limitHeight);
    return [data[0],data[1]];
  },
  aspect(width,height){
    const data=coordinates(2);
    kernel.document_aspect(coordinatePointer,width,height);
    return [data[0],data[1]];
  },
  proportional(value,other,original){
    requireKernel();
    return kernel.proportional_document_dimension(value,other,original);
  },
  straighten(dx,dy){return kernel.straighten_angle(dx,dy);},
  constrainCrop(rect,width,height,ratio,edges=0){
    const data=coordinates(4);data.set(rect);
    kernel.constrain_crop(coordinatePointer,width,height,ratio,edges);
    return Array.from(data);
  },
  cropPointer(width,height,u,v){
    const data=coordinates(2);
    kernel.document_crop_pointer(coordinatePointer,width,height,u,v);
    return [data[0],data[1]];
  },
  cropDrag(bounds,width,height,x,y,edges){
    const data=coordinates(4);
    data.set(bounds);
    kernel.drag_document_crop(coordinatePointer,width,height,x,y,edges);
    return Array.from(data);
  }
};

function withKernelBytes(bytes,invoke){
  const pointer=kernel.allocate(bytes.length);
  try{
    new Uint8Array(kernel.memory.buffer,pointer,bytes.length).set(bytes);
    return invoke(pointer,bytes.length);
  }finally{kernel.release(pointer,bytes.length);}
}

export function previewMeshIds(image,colors,tolerance){
  return withKernelBytes(encoder.encode(JSON.stringify([colors,tolerance])),(params,len)=>
    withKernelBytes(image.data,(ptr,size)=>{
      if(!kernel.preview_mesh_ids(ptr,size/4,params,len))throw Error('ID 颜色或容差无效');
      image.data.set(new Uint8Array(kernel.memory.buffer,ptr,size));
      return image;
    }));
}

function projectReply(entry,request,read,contents,tail){
  requireKernel();
  const input=encoder.encode(JSON.stringify(request));
  const contentLength=contents?.byteLength??0;
  const inputLength=input.length+contentLength+(tail?.byteLength??0),pointer=kernel.allocate(inputLength);
  try{
    const buffer=new Uint8Array(kernel.memory.buffer,pointer,inputLength);
    buffer.set(input);
    if(contents)buffer.set(contents,input.length);
    if(tail)buffer.set(tail,input.length+contentLength);
    const packed=kernel[entry](pointer,inputLength,input.length,contentLength);
    return kernelReply(packed,read);
  }finally{
    kernel.release(pointer,inputLength);
  }
}

function kernelReply(packed,read){
  const output=Number(packed&0xffffffffn),length=Number(packed>>32n);
  try{return read(new Uint8Array(kernel.memory.buffer,output,length));}
  finally{if(output)kernel.release(output,length);}
}

function readProjectJSON(bytes){
  const result=JSON.parse(decoder.decode(bytes));
  if(result?.error)throw Object.assign(Error(result.error),result.status===undefined?{}:{status:result.status});
  return result;
}

function projectJSON(entry,request,contents,tail){
  return projectReply(entry,request,readProjectJSON,contents,tail);
}

export const planDrawingVector=request=>projectJSON('plan_drawing_vector',request);
export const uvMeshTopology=mesh=>projectJSON('uv_mesh_topology',mesh);
// GLB positions and UVs are known to be exact f32 values on this path.
// Copy into a short-lived aligned allocation, never the long-lived scratch.
export function uvMeshColumns(positions,uv,indices,groups,guide){
  requireKernel();
  const vertices=positions.length/3,corners=indices.length;
  if(!kernel.uv_mesh_columns||vertices!==uv.length/2||!Number.isSafeInteger(vertices)||
      groups&&groups.length!==vertices||corners%3)return;
  const words=positions.length+uv.length+corners+(groups?.length??0);
  if(words>0x3fffffff)throw Error('单个 UV 网格超过内核容量，请按材质分段编辑');
  const size=Math.ceil(words/2),ptr=kernel.allocate_coordinates(size);
  try{
    const data=new Float32Array(kernel.memory.buffer,ptr,5*vertices);
    data.set(positions);data.set(uv,positions.length);
    const ids=new Uint32Array(data.buffer,ptr+data.byteLength,words-data.length);
    ids.set(indices);
    if(groups)ids.set(groups,corners);
    const flags=(groups?1:0)+(guide?2:0);
    return kernelReply(kernel.uv_mesh_columns(ptr,words,vertices,corners,flags),bytes=>{
      if(bytes[0]===123)return readProjectJSON(bytes);
      if(bytes.length<72||decoder.decode(bytes.subarray(0,4))!=='UVC1')throw Error('UV 布局结果无效');
      const n=new DataView(bytes.buffer,bytes.byteOffset,8).getUint32(4,true)*2;
      if(bytes.length!==72+4*(n+corners+corners/3+(guide?0:vertices)))throw Error('UV 布局结果无效');
      const buffer=bytes.slice(72).buffer;
      const columns={uvs:new Float32Array(buffer,0,n),
        corners:new Uint32Array(buffer,4*n,corners),
        islands:new Uint32Array(buffer,4*(n+corners),corners/3),
        pinTopology:decoder.decode(bytes.subarray(8,72))};
      if(!guide)columns.aliases=new Uint32Array(buffer,buffer.byteLength-vertices*4);
      return columns;
    });
  }finally{kernel.release_coordinates(ptr,size);}
}
export const uvSelectionLink=request=>projectJSON('uv_selection_link',request);
export const uvSVGPaths=(size,offset,edges)=>projectReply('uv_svg_paths',[...size,offset],
  bytes=>bytes[0]===123?readProjectJSON(bytes):bytes.slice(),edges);
export const layoutMarking=request=>projectJSON('layout_marking',request);
export const planArrangement=request=>projectJSON('plan_arrangement',request);
// Triangle-only joins and loop inference. One selection flag and three
// (vertex, xyz, uv) rows per face, followed by protected edge pairs.
export function planTriangleQuads(mesh,ids){
  const count=mesh.faces.size;
  if(!kernel?.edit_quad_pairs||count<64||count>capacity.faces)return;
  for(const face of mesh.faces.values())if(face.length!==3)return;
  const sharp=mesh.sharpEdges??[],seams=mesh.seams??[];
  const length=count*19+(sharp.length+seams.length)*2;
  if(length>0xfffffff)return;
  const ptr=kernel.allocate_coordinates(length);
  try{
    const data=new Float64Array(kernel.memory.buffer,ptr,length);
    let k=0;
    for(const [id,face] of mesh.faces){
      data[k++]=ids.has(id)?1:0;
      for(const c of face){
        if((c.id>>>0)!==c.id)return;
        data[k++]=c.id;
        data[k++]=c.p.x;data[k++]=c.p.y;data[k++]=c.p.z;
        data[k++]=c.uv.x;data[k++]=c.uv.y;
      }
    }
    for(const marks of [sharp,seams])for(const edge of marks){
      if(edge.length!==2)return;
      const [a,b]=edge;
      if((a>>>0)!==a||(b>>>0)!==b)return;
      data[k++]=a;data[k++]=b;
    }
    const n=kernel.edit_quad_pairs(ptr,length,count);
    if(n<0||n*2>count)return;
    const rows=new Float64Array(kernel.memory.buffer,ptr,4*n),pairs=new Array(n);
    for(let i=0,j=0;i<n;i++,j+=4)pairs[i]=[rows[j],rows[j+1],rows[j+2],rows[j+3]];
    return {pairs};
  }finally{kernel.release_coordinates(ptr,length);}
}
export const planMeshFaces=request=>projectJSON('plan_mesh_faces',request);
export const looseEdges=request=>projectJSON('loose_edges',request);
export const modelTools=request=>projectJSON('model_tools',request);
export function geometryFields(field,rows){
  return projectReply('geometry_fields',field,bytes=>{
    if(decoder.decode(bytes.subarray(0,8))!=='FIELD001')return readProjectJSON(bytes);
    if((bytes.length-8)*9!==rows.byteLength)throw Error('属性场输出行数不符');
    return new Float64Array(bytes.slice(8).buffer);
  },new Uint8Array(rows.buffer,rows.byteOffset,rows.byteLength));
}
function instanceReply(request,columns){
  const surface=geometrySurfaceBytes(request?.triangles,columns);
  const header=surface?{...request,triangles:[]}:request;
  return projectReply('geometry_instances',header,
    bytes=>bytes[0]===123?readProjectJSON(bytes):readGeometryInstances(bytes,columns),
    surface,Uint8Array.of(columns));
}
export const geometryGraph=request=>request?.op==='scatter'&&kernel?.geometry_instances?
  instanceReply(request,6):projectJSON('geometry_graph',request);
export const geometryNodes=request=>kernel?.geometry_instances?
  instanceReply(request,5):projectJSON('geometry_nodes',request);
export const modifierOrder=request=>projectJSON('modifier_order',request);
export const knifeThrough=request=>projectJSON('knife_through',request);
export const knifeScreen=request=>projectJSON('knife_screen',request);
export const planMeshMaterial=request=>projectJSON('plan_mesh_material',request);
export const convertMarkingUnits=(request,unit)=>projectJSON('convert_marking_units',{request,unit});
export const uvAtlas=request=>projectJSON('uv_atlas',request);
export const inspectUV=(parts,size=[1,1],tiles)=>projectJSON('inspect_uv',{parts,size,tiles});
export const findUVStitches=(candidates,size)=>projectJSON('inspect_uv',{candidates,size});
export const stitchUV=(stitch,size)=>projectJSON('inspect_uv',{stitch,size});
export function transformUVPairs(pairs,matrix){
  const data=coordinates(6+pairs.length);
  data.set(matrix);data.set(pairs,6);
  kernel.transform_uv_pairs(coordinatePointer+48,pairs.length/2,coordinatePointer);
  return data.slice(6);
}

export function createEditorProjectKernel(){
  requireKernel();
  const project=kernel.new_editor_project();
  const apply=request=>withKernelBytes(encoder.encode(JSON.stringify(request)),(pointer,length)=>
    kernelReply(kernel.process_editor_project(project,pointer,length),readProjectJSON));
  return {apply,visit:()=>Number(kernel.editor_project_visit(project))};
}

export function createImageEditorSelectionKernel(saved){
  requireKernel();
  const selection=kernel.new_image_editor_selection();
  const apply=request=>withKernelBytes(encoder.encode(JSON.stringify(request)),(pointer,length)=>
    kernelReply(kernel.process_image_editor_selection(selection,pointer,length),readProjectJSON));
  apply({action:'initialize',saved:saved&&typeof saved==='object'&&!Array.isArray(saved)?saved:null});
  return {apply,close:()=>kernel.free_image_editor_selection(selection)};
}

export function createShaderTargetKernel(saved){
  requireKernel();
  const targets=kernel.new_shader_targets();
  const apply=request=>withKernelBytes(encoder.encode(JSON.stringify(request)),(pointer,length)=>
    kernelReply(kernel.process_shader_targets(targets,pointer,length),readProjectJSON));
  apply({action:'initialize',saved});
  return {apply,close:()=>kernel.free_shader_targets(targets)};
}

export const processPropertyTarget=request=>projectJSON('process_property_target',request);

export function createBrushBindingKernel(){
  requireKernel();
  const binding=kernel.new_brush_binding();
  const apply=request=>withKernelBytes(encoder.encode(JSON.stringify(request)),(pointer,length)=>
    kernelReply(kernel.process_brush_binding(binding,pointer,length),readProjectJSON));
  return {apply,close:()=>kernel.free_brush_binding(binding)};
}

export function validSelectionGeometry(shape,rect,image=false,required=true){
  const {polygon,regions,feather,coverage}=shape;
  if(polygon===undefined&&regions===undefined&&feather===undefined&&coverage===undefined){
    if(rect===undefined)return !required;
    return Array.isArray(rect)&&rect.length===4&&rect.every(value=>typeof value==='number')&&
      Boolean(kernel.valid_selection_rect(...rect));
  }
  return projectJSON('validate_selection_command',{rect,image,polygon,regions,feather,coverage});
}

export function validSelectionOutline(outline){
  if(typeof outline?.size!=='number'||typeof outline.path!=='string')return false;
  const {size,path}=outline,length=path.length;
  const chunk=Math.min(16*1024,length),data=coordinates(Math.max(1,Math.ceil(chunk/8)));
  const bytes=new Uint8Array(data.buffer,coordinatePointer,chunk);
  let offset=0;
  do{
    const {read,written}=encoder.encodeInto(path.slice(offset,offset+chunk),bytes);
    if(!read||read!==written||!kernel.valid_selection_outline_chunk(size,length,coordinatePointer,written))return false;
    offset+=read;
  }while(offset<length);
  return true;
}

export function validSelectionTransformGeometry(value,image=false){
  const {rect,polygon,regions,feather,coverage,offset,scale,angle,pivot,copy,interpolation}=value;
  return projectJSON('validate_selection_command',{rect,image,polygon,regions,feather,coverage,
    transform:{offset,scale,angle,pivot,copy,interpolation}});
}
export const validateSelectionTransform=(value,image=false)=>
  projectJSON('validate_selection_edit',{action:'transform',value,image});
export const validateSavedMaterialSelection=value=>
  projectJSON('validate_selection_edit',{action:'storedMaterial',value});
export const prepareArchivedPaint=(paint,catalog,checkedPanorama)=>projectJSON('restore_archived_paint',{paint,catalog,checkedPanorama});
export const validateSelectionSample=value=>
  projectJSON('validate_selection_edit',{action:'sample',value});

const numericInput=value=>typeof value==='number'?value:NaN;

export function validWorldHitGeometry(hit){
  return Array.isArray(hit)&&hit.length===6&&Boolean(kernel.valid_world_hit(...Array.from(hit,numericInput)));
}

export function validBrushTipGeometry({angle,roundness,scatter,grain,seed}){
  return Boolean(kernel.valid_brush_tip(...[angle,roundness,scatter,grain,seed].map(numericInput)));
}

export const materialStampLimit=kernel?.material_stamp_limit();
export function drawingBrushLimits(gridScale){
  const data=coordinates(2);
  kernel.drawing_brush_limits(coordinatePointer,gridScale);
  return [data[0],data[1]];
}

function validBrushSamples(stamps,breaks,uv){
  const breakCount=breaks?.length??0,stampCount=stamps.length;
  const width=uv?3:7,data=coordinates(breakCount+stampCount*(width+1));
  let length=0;
  for(const index of breaks??[])data[length++]=numericInput(index);
  for(const stamp of stamps){
    if(!Array.isArray(stamp)||stamp.length>width)return false;
    data[length++]=stamp.length;
    for(const value of stamp)data[length++]=numericInput(value);
  }
  return Boolean(kernel.valid_brush_samples(coordinatePointer,length,breakCount,stampCount,uv));
}

export function validBrushPathGeometry(stroke,image,path){
  const {stamps,breaks,uv,mirrorX,pressureMode,radius,hardness,opacity,flow,spacing}=stroke;
  if(!Array.isArray(stamps)||breaks!==undefined&&!Array.isArray(breaks)||
     uv!==undefined&&uv!==true||mirrorX!==undefined&&typeof mirrorX!=='boolean'||
     pressureMode!==undefined&&!['size','both'].includes(pressureMode))return false;
  const breakCount=breaks?.length??0,stampCount=stamps.length;
  if(!kernel.valid_brush_settings(...[radius,hardness,opacity,flow,spacing].map(numericInput),uv===true,image,
    mirrorX!==undefined,pressureMode!==undefined,path,stampCount,breakCount))return false;
  return validBrushSamples(stamps,breaks,uv===true);
}

export function validatePaintStroke(stroke,mask,image=false){
  let header=stroke;
  if(stroke&&typeof stroke==='object'&&!Array.isArray(stroke)){
    const {stamps,breaks,...properties}=stroke;
    header=properties;
    if(Object.hasOwn(stroke,'stamps'))header.stamps=Array.isArray(stamps)?stamps.length:null;
    if(Object.hasOwn(stroke,'breaks'))header.breaks=Array.isArray(breaks)?breaks.length:null;
  }
  const samples=projectJSON('validate_paint_stroke',{stroke:header,mask,image});
  // The header check bounds the sample buffer before packing it.
  if(samples&&!validBrushSamples(stroke.stamps,stroke.breaks,stroke.uv===true))
    throw Error('表面笔触参数无效');
}

export function modelUploadLimit(){
  requireKernel();
  return kernel.model_upload_limit();
}
export const planFileUpload=request=>projectJSON('plan_file_upload',request);
export const inspectGltf=(bytes,attachmentNames)=>projectJSON('inspect_gltf',attachmentNames,bytes);
export const processRenderVisibility=request=>projectJSON('process_render_visibility',request).visibility;
export const normalizeDesktopPreferences=(kind,value)=>projectJSON('process_desktop_preferences',[kind,value]).value;
const portableWorkspaceFields=['format','version','layouts','modeling','material','drawing','animation','kind','id','editor','axis','ratio','first','second'];
export function normalizePortableWorkspace(kind,value){
  requireKernel();
  // Only the portable tree enters the shared kernel. Local editor state can be large.
  const input=encoder.encode(JSON.stringify([kind,value],portableWorkspaceFields));
  return withKernelBytes(input,(pointer,length)=>
    kernelReply(kernel.process_desktop_preferences(pointer,length),readProjectJSON)).value;
}
export const processWorkspaceGeometry=request=>projectJSON('process_workspace_geometry',request).value;
export const processWorkspacePersistence=request=>projectJSON('process_workspace_persistence',request);

export function createDesktopLayoutSync(revision,layout){
  requireKernel();
  // A single sync session is retained for the lifetime of the desktop page.
  const state=kernel.new_desktop_layout_sync();
  const edit=request=>withKernelBytes(encoder.encode(JSON.stringify(request)),(pointer,length)=>
    kernelReply(kernel.edit_desktop_layout(state,pointer,length),readProjectJSON));
  edit({operation:'initialize',revision,layout});
  return {edit,pending:()=>Boolean(kernel.desktop_layout_pending(state))};
}

export function planViewportRestore(id,camera,returnCamera,surface,recent){
  if(typeof id!=='string')return null;
  const number=value=>typeof value==='number'?value:null;
  const vector=value=>Array.isArray(value)?value.map(number):null;
  const pose=value=>value?{projection:typeof value.projection==='string'&&/^[a-z]+$/.test(value.projection)?value.projection:null,
    eye:vector(value.eye),target:vector(value.target),up:vector(value.up),
    fov:number(value.fov),orthoHeight:number(value.orthoHeight)}:null;
  return processWorkspacePersistence({operation:'remember',id:Array.from(encoder.encode(id)),camera:pose(camera),
    returnCamera:pose(returnCamera),recent,surfaceBinding:typeof surface?.binding==='string',
    surfaceName:typeof surface?.name==='string',surfaceObject:typeof surface?.objectId==='number'?surface.objectId:null});
}

export function validDesktopLayoutReply(result){
  requireKernel();
  return kernel.valid_desktop_layout_reply(typeof result?.revision==='number'?result.revision:NaN,result?.layout!==undefined);
}
export const processSearchFilter=request=>projectJSON('process_search_filter',request);
export function dragWorkspaceCorner(start,x,y,{left,top,width,height}){
  const values=coordinates(8);
  values[0]=start.x;values[1]=start.y;values[2]=x;values[3]=y;
  values[4]=left;values[5]=top;values[6]=width;values[7]=height;
  const axis=kernel.workspace_corner_split(coordinatePointer);
  return axis?{axis:axis===1?'x':'y',ratio:values[0]}:null;
}
export const dragWorkspaceDivider=(ratio,offset,extent,snap)=>kernel.workspace_drag_divider(ratio,offset,extent,snap);
export const stepWorkspaceDivider=(ratio,extent,direction,precise)=>kernel.workspace_step_divider(ratio,extent,direction,precise);
export const workspaceDividerBorder=(boundary,edge,cursor,start,end)=>Boolean(kernel.workspace_divider_border(boundary,edge,cursor,start,end));
const menuFocusKeys={ArrowUp:0,ArrowLeft:0,ArrowDown:1,ArrowRight:1,Home:2,End:3};
export const menuFocusIndex=(count,index,key,wrap=false)=>Object.hasOwn(menuFocusKeys,key)
  ?kernel.menu_focus_index(count,index,menuFocusKeys[key],wrap):-1;
export const menuColumnRow=(count,row)=>kernel.menu_focus_index(count,row,4,false);
export const fitMenuAxis=(anchor,viewport,size,margin=6)=>kernel.fit_menu_axis(anchor,viewport,size,margin);
export const chromeMenuTop=(top,bottom,height,viewport)=>kernel.chrome_menu_top(top,bottom,height,viewport);
export const selectMenuWidth=(anchor,viewport,preferred,gap)=>kernel.select_menu_width(anchor,viewport,preferred,gap);
export function selectMenuPosition(rect,width,scrollHeight,preferredHeight,viewportWidth,viewportHeight,gap,alignRight){
  const values=coordinates(10);
  values.set([rect.left,rect.top,rect.right,rect.bottom,width,scrollHeight,preferredHeight,viewportWidth,viewportHeight,gap]);
  kernel.position_select_menu(coordinatePointer,alignRight);
  return {left:values[0],top:values[1],maxHeight:values[2]};
}
export const menuScrollOffset=(offset,top,height,viewport,head)=>kernel.menu_scroll_offset(offset,top,height,viewport,head);
export const processRenderOptions=request=>projectJSON('process_render_options',request).value;
export const processRenderOutput=request=>processRenderOptions({operation:'output',request});
export function shouldReportRenderSample(previous,sample,total,elapsedMs){
  requireKernel();
  return Boolean(kernel.should_report_render_sample(previous,sample,total,elapsedMs));
}
export function openRenderPreferences(initial){
  requireKernel();
  let state=withKernelBytes(encoder.encode(JSON.stringify(initial)),(pointer,length)=>
    kernel.new_render_preferences(pointer,length));
  if(!state)throw Error('渲染设置无效');
  return {
    command(request){
      if(!state)throw Error('渲染设置已关闭');
      return withKernelBytes(encoder.encode(JSON.stringify(request)),(pointer,length)=>
        kernelReply(kernel.command_render_preferences(state,pointer,length),readProjectJSON));
    },
    close(){
      if(state)kernel.free_render_preferences(state);
      state=0;
    }
  };
}
export function iccUploadLimit(){
  requireKernel();
  return kernel.icc_upload_limit();
}
export const checkIccUpload=(header,length)=>projectJSON('check_icc_upload',length,header.subarray(0,128));
export const planDocumentExport=(options,icc)=>projectJSON('plan_document_export',
  {...options,iccLength:icc?.length},icc?Uint8Array.from(icc.header):undefined);
export const drawingPanelPlan=request=>projectJSON('drawing_panel_plan',request);
export function navigatorPolygon(corners){
  const data=coordinates(16);
  data.set(corners.flat());
  const n=kernel.navigator_clip(coordinatePointer);
  return Array.from(data.subarray(0,2*n));
}
export const processWorkingColor=request=>projectJSON('process_working_color',request).value;
export const planImageOpacity=request=>projectJSON('plan_image_opacity',request);
export const planImageLivePatch=request=>projectJSON('plan_image_live_patch',request);
export const planImageFrameHandoff=request=>projectJSON('plan_image_frame_handoff',request);
export const planLiveFrameRequest=request=>projectJSON('plan_live_frame_request',request);
export function createLivePreviewTransport(){
  requireKernel();
  let handle=kernel.new_live_transport();
  const requests=new Map(),requestAt=slot=>handle?requests.get(kernel.live_transport_slot(handle,slot)>>>0):undefined;
  const first=value=>Number(value&0xffffffffn);
  const second=value=>Number(value>>32n);
  return {
    get fast(){return requestAt(0);},
    get pending(){return requestAt(1);},
    get detail(){return requestAt(2);},
    group:()=>kernel.live_transport_group(handle)>>>0,
    submit(request,detail){
      if(!handle)return;
      const result=kernel.submit_live_transport(handle,request.group,detail),id=first(result);
      requests.delete(second(result));
      requests.set(id,request);
      return id;
    },
    take(){
      if(!handle)return;
      const id=kernel.take_fast_live_transport(handle)>>>0;
      if(id)return {id,request:requests.get(id)};
    },
    finish(id){if(handle){kernel.finish_live_transport(handle,id);requests.delete(id);}},
    dropPending(){if(handle)requests.delete(kernel.drop_pending_live_transport(handle)>>>0);},
    retireFast(group=0){
      if(!handle)return;
      const result=kernel.retire_fast_live_transport(handle,group);
      requests.delete(second(result));
      requests.get(first(result))?.controller.abort();
    },
    close(){if(handle){kernel.free_live_transport(handle);handle=0;requests.clear();}}
  };
}
export const preferredLivePreviewSize=(extended,size)=>kernel.preferred_live_preview_size(extended,size);
const liveFrameReplyKinds=['full','tile','saved','draft','invalid'];
export function classifyLiveFrameReply(headers,requestedSize,revision,window,expectedWindow,savedWindow,draft,nativeCanvas){
  const size=headers?.get('X-Paint-Resolution'),rev=headers?.get('X-Paint-Revision');
  return liveFrameReplyKinds[kernel.classify_live_frame_reply(requestedSize,revision,Number(size),Number(rev),
    Boolean(size),Boolean(rev),Boolean(window),headers?.get('X-Paint-Window')===expectedWindow,
    Boolean(savedWindow),Boolean(draft),Boolean(nativeCanvas))];
}
export const canDisplayLiveFrame=(...args)=>Boolean(kernel.can_display_live_frame(...args));
export const validLiveFrameBytes=(...args)=>Boolean(kernel.valid_live_frame_bytes(...args));
export function liveTileRows(window,canvas){
  const data=coordinates(6);
  kernel.plan_live_tile_rows(coordinatePointer,window[0],window[1],window[2],...canvas,window[3]??window[2]);
  return data;
}
export const processImageMoveRun=request=>projectJSON('process_image_move_run',request);
export const planImageLayoutDamage=request=>projectJSON('plan_image_layout_damage',request);
export const planImageAlignment=(items,action,reference)=>projectJSON('plan_image_alignment',{items,action,reference});
export const findSavedLayoutChange=(before,after)=>projectJSON('find_saved_layout_change',{before,after});
export function imageLayoutProperties(){
  requireKernel();
  return kernelReply(kernel.image_layout_properties(),readProjectJSON);
}
export const planImageMoveSource=request=>projectJSON('plan_image_move_source',request);
export const summarizeMoveStrokes=span=>projectJSON('summarize_move_strokes',span);
export function createMoveFramePlan({parts,front,obstacles,stack,interleaved}){
  requireKernel();
  const request={parts,front:[...front.keys()],obstacles,stack:!!stack,interleaved};
  const handle=withKernelBytes(encoder.encode(JSON.stringify(request)),kernel.new_move_frame_plan);
  if(!handle)throw Error('无法准备图层移动预览');
  return {
    painted(index,bounds){
      coordinates(4).set(bounds);
      kernel.move_frame_painted(handle,index,coordinatePointer);
    },
    ready:id=>withKernelBytes(encoder.encode(id),(pointer,length)=>kernel.move_frame_front_ready(handle,pointer,length)),
    readyForRepeat:()=>Boolean(kernel.move_frame_ready_for_repeat(handle)),
    waitingForFront:([x,y])=>Boolean(kernel.move_frame_waiting_for_front(handle,x,y)),
    frame([x,y],viewport){
      coordinates(4).set(viewport);
      const result=kernel.plan_move_frame(handle,x,y,coordinatePointer);
      return result?kernelReply(result,readProjectJSON):null;
    },
    transformed(bounds,viewport){
      const data=coordinates(8);
      data.set(viewport);data.set(bounds,4);
      const result=kernel.plan_transform_frame(handle,coordinatePointer);
      return result?kernelReply(result,readProjectJSON):null;
    },
    close:()=>kernel.free_move_frame_plan(handle)
  };
}
export const processPreviewRequest=request=>projectJSON('process_preview_request',request);
export const processThumbnailPreview=request=>projectJSON('process_thumbnail_preview',request);
export const processStrokeQueue=(request,contents)=>projectJSON('process_stroke_queue',request,contents);
export function strokeQueueLimit(){
  requireKernel();
  return kernel.image_stroke_queue_limit();
}
export function strokeSaveReceiptLimit(){
  requireKernel();
  return kernel.image_stroke_receipt_limit();
}
export function prepareImageOpacityPacket({planes,fill},bytes){
  requireKernel();
  const packetLength=bytes.byteLength;
  const end=withKernelBytes(bytes.subarray(0,4),(pointer,length)=>kernel.opacity_packet_header_end(pointer,length,packetLength));
  if(!end)throw Error('不透明度预览包头无效');
  return projectJSON('prepare_image_opacity_packet',{planes,fill,packetLength},bytes.subarray(4,end));
}
export function opacityPreviewSize({width,height},ratio){
  const output=coordinates(2);
  kernel.opacity_preview_size(width,height,ratio,coordinatePointer);
  return [output[0],output[1]];
}
export const workingColorComponent=(id,value,encode)=>kernel.working_color_component(id,value,encode);
export const paintColorGray=(rgb,gamma)=>kernel.paint_color_gray(rgb,gamma);
export const paintColorRGB=(h,s,v)=>kernel.paint_color_rgb(h,s,v);
export function paintColorHSV(rgb){
  const data=coordinates(3);
  kernel.paint_color_hsv(rgb,coordinatePointer);
  return {h:data[0],s:data[1],v:data[2]};
}
export function writePaintColorPixels(target,operation,...args){
  const length=target.length,pointer=kernel.allocate(length);
  try{
    kernel[operation](...args,pointer);
    target.set(new Uint8Array(kernel.memory.buffer,pointer,length));
  }finally{kernel.release(pointer,length);}
}
export function workingColorTransferTable(id){
  const linearSize=256*4,length=linearSize+65536,pointer=kernel.allocate(length);
  try{
    kernel.working_color_transfer_table(id,pointer);
    const bytes=new Uint8Array(kernel.memory.buffer,pointer,length).slice();
    return {linear:new Float32Array(bytes.buffer,0,256),byte:new Uint8ClampedArray(bytes.buffer,linearSize)};
  }finally{kernel.release(pointer,length);}
}
export const workingColorNeedsDisplay=(id,p3,gamut)=>!!kernel.working_color_needs_display(id,p3,gamut);

export function convertWorkingColorDisplay(target,pixels,id,p3,gamut){
  if(!pixels.length||!workingColorNeedsDisplay(id,p3,gamut)){
    if(target!==pixels)target.set(pixels);
    return;
  }
  const capacity=Math.min(pixels.length,32768*4),pointer=kernel.allocate(capacity);
  try{
    for(let offset=0;offset<pixels.length;offset+=capacity){
      const end=Math.min(offset+capacity,pixels.length),length=end-offset;
      new Uint8Array(kernel.memory.buffer,pointer,length).set(
        pixels.subarray?pixels.subarray(offset,end):pixels.slice(offset,end));
      kernel.convert_working_color_display(id,p3,gamut,pointer,length);
      target.set(new Uint8Array(kernel.memory.buffer,pointer,length),offset);
    }
  }finally{kernel.release(pointer,capacity);}
}
export function sampleLiveMaterialValues(pixels,size,stride,u,v){
  const recordsAt=6*8,bytes=4*pbrStride,data=coordinates(Math.ceil((recordsAt+bytes)/8));
  kernel.plan_live_material_sample(size,stride,u,v,coordinatePointer);
  const records=new Uint8Array(data.buffer,coordinatePointer+recordsAt,bytes);
  for(let i=0;i<4;i++)records.set(pixels.subarray(data[i],data[i]+stride),pbrStride*i);
  return kernelReply(kernel.sample_live_material_values(stride,data[4],data[5],coordinatePointer+recordsAt),readProjectJSON);
}

let materialPointer=0,materialCapacity=0;
function materialBuffer(length){
  requireKernel();
  if(length>materialCapacity){
    if(materialPointer)kernel.release(materialPointer,materialCapacity);
    materialCapacity=length;
    materialPointer=kernel.allocate(length);
  }
  return new Uint8Array(kernel.memory.buffer,materialPointer,length);
}

export function preferredBrushTileSide(radius,feather){
  return kernel.preferred_brush_tile_side(radius,feather);
}

export function brushTileCacheChoice(x,y,current,previous,loading,side){
  const positions=coordinates(8);
  positions.set([x,y,current?.x,current?.y,previous?.x,previous?.y,loading?.x,loading?.y]);
  return kernel.brush_tile_cache_choice(coordinatePointer,side);
}

export function decodeBrushTileReply(buffer,side){
  if(buffer.byteLength<4)throw Error('笔刷底图响应不完整');
  const flags=new DataView(buffer).getUint32(0,true),layout=coordinates(3);
  if(!kernel.describe_brush_tile_reply(buffer.byteLength,flags,side,coordinatePointer))
    throw Error('笔刷底图通道或尺寸无效');
  const [active,below,above,raw,soft]=new Uint32Array(layout.buffer,coordinatePointer,5);
  const plane=(offset,channels)=>offset?new Float32Array(buffer,offset,side*side*channels):null;
  return {active:plane(active,4),below:plane(below,4),above:plane(above,4),raw:plane(raw,1),soft:plane(soft,1)};
}

export function createMaskHistory(width,height,read,write){
  requireKernel();
  const history=kernel.new_mask_history(width,height);
  const rgba=kernel.mask_history_rgba(history);
  function visit(count,transfer,restore){
    const rects=kernel.mask_history_rects(history);
    for(let index=0;index<count;index++){
      const [x,y,w,h]=new Uint32Array(kernel.memory.buffer,rects+index*16,4);
      const image=read(x,y,w,h);
      new Uint8Array(kernel.memory.buffer,rgba,image.data.length).set(image.data);
      transfer(index);
      if(restore){
        image.data.set(new Uint8Array(kernel.memory.buffer,rgba,image.data.length));
        write(image,x,y);
      }
    }
  }
  return {
    state(){
      const flags=kernel.mask_history_state(history);
      return {editing:!!(flags&1),undo:!!(flags&2),redo:!!(flags&4)};
    },
    begin:()=>kernel.begin_mask_edit(history),
    radius:percent=>kernel.mask_brush_radius(history,percent),
    beginStroke:(id,surface,x,y)=>!!kernel.begin_mask_stroke(history,id,surface,x,y),
    moveStroke(id,surface,x,y,radius,dab){
      const count=kernel.extend_mask_stroke(history,id,surface,x,y,radius);
      if(!count)return false;
      const points=new Float64Array(kernel.memory.buffer,kernel.mask_stroke_dabs(history),count*2).slice();
      for(let i=0;i<points.length;i+=2)dab(points[i],points[i+1]);
      return true;
    },
    endStroke:(id,surface)=>!!kernel.end_mask_stroke(history,id,surface),
    remember(left,top,right,bottom){
      const count=kernel.plan_mask_snapshots(history,left,top,right,bottom);
      visit(count,index=>kernel.save_mask_snapshot(history,index),false);
    },
    finish:()=>kernel.finish_mask_edit(history),
    travel(redo){
      const count=kernel.plan_mask_travel(history,redo);
      if(!count)return false;
      visit(count,index=>kernel.exchange_mask_snapshot(history,redo,index),true);
      kernel.finish_mask_travel(history,redo);
      return true;
    },
    close:()=>kernel.free_mask_history(history)
  };
}

export function copyMaskPixels(source,stride,target,rgba=false){
  const count=source.length/stride,outputStride=rgba?4:1;
  if(!Number.isInteger(count)||target.length!==count*outputStride)throw Error('蒙版像素尺寸无效');
  const capacity=Math.min(count,65536),outputAt=capacity*stride;
  if(!capacity)return;
  const bytes=materialBuffer(outputAt+capacity*outputStride),base=bytes.byteOffset;
  for(let first=0;first<count;first+=capacity){
    const length=Math.min(capacity,count-first);
    bytes.set(source.subarray(first*stride,(first+length)*stride));
    kernel.copy_mask_pixels(base,base+outputAt,length,stride,rgba);
    target.set(bytes.subarray(outputAt,outputAt+length*outputStride),first*outputStride);
  }
}

export function selectionBrushMask(rgba){
  if(!rgba.length)return false;
  const strip=Math.min(rgba.length,32768*4),bytes=materialBuffer(strip),base=bytes.byteOffset;
  let visible=false;
  for(let offset=0;offset<rgba.length;offset+=strip){
    const row=rgba.subarray(offset,offset+strip);
    bytes.set(row);
    const hasMask=kernel.selection_brush_mask(base,row.length/4);
    visible=visible||Boolean(hasMask);
    row.set(bytes.subarray(0,row.length));
  }
  return visible;
}

export function writeMaterialSphere(target,settings,maps,environment=0){
  const length=128*128*4;
  if(target.length!==length||settings.length!==8||maps.length!==4||maps.some(m=>m&&m.length!==length))
    throw Error('材质球预览参数无效');
  const flags=maps.reduce((mask,map,i)=>map?mask|(1<<i):mask,0);
  coordinates(9).set([...settings,flags|(environment<<4)]);
  const data=materialBuffer(length*5),base=data.byteOffset;
  maps.forEach((pixels,i)=>{if(pixels)data.set(pixels,length*i);});
  kernel.render_material_sphere(coordinatePointer,base,base+4*length);
  target.set(data.subarray(4*length));
}

export function brushLibraryAsset(rgba,tip){
  const length=rgba.length,count=length/4;
  const bytes=materialBuffer(length+count),base=bytes.byteOffset;
  bytes.set(rgba);
  kernel.brush_library_asset(base,count,base+length,tip);
  return new Uint8Array(bytes.subarray(length));
}

export function writeBrushLibraryPreview(target,settings,tip,texture){
  if(target.length!==200*100*4)throw Error('笔刷预览尺寸无效');
  const {uvRadius,hardness,opacity,flow=1,spacing=.18,scatter=0,tipAngle=0,roundness=100,grain=0}=settings;
  coordinates(9).set([uvRadius,hardness,opacity,flow,spacing,scatter,tipAngle,roundness,grain]);
  const tipLength=tip?.pixels.length??0,textureLength=texture?.pixels.length??0;
  const outputAt=tipLength+textureLength;
  const bytes=materialBuffer(outputAt+target.length),base=bytes.byteOffset;
  if(tip)bytes.set(tip.pixels);
  if(texture)bytes.set(texture.pixels,tipLength);
  kernel.render_brush_library_preview(coordinatePointer,base,tipLength,tip?.width??0,
    base+tipLength,textureLength,texture?.width??0,base+outputAt);
  target.set(new Uint8Array(kernel.memory.buffer,base+outputAt,target.length));
}

export function packLiveTextures(pixels,stride,color,scalar,detail,normal,emission,solo,reuseColor=false){
  const count=pixels.length/stride,capacity=Math.min(count,65536),mapBytes=capacity*4;
  if(!count)return;
  let end=capacity*stride;
  const outputs=[color,scalar,detail,normal,emission];
  const slots=outputs.map(map=>{
    if(!map)return -1;
    const offset=end;end+=mapBytes;return offset;
  });
  const soloAt=end;
  const bytes=materialBuffer(end+(solo?mapBytes:0)),base=bytes.byteOffset;
  const locations=slots.map(slot=>slot<0?0:base+slot);
  for(let first=0;first<count;first+=capacity){
    const length=Math.min(capacity,count-first),input=first*stride,output=first*4,limit=output+length*4;
    if(pixels.copyTo)pixels.copyTo(bytes,input,input+length*stride);
    else bytes.set(pixels.subarray(input,input+length*stride));
    if(detail)bytes.set(detail.subarray(output,limit),slots[2]);
    if(solo)bytes.set(solo.subarray(output,limit),soloAt);
    // Keep the color scratch slot valid for cached kernels that ignore the
    // last argument. Never overwrite an already resident color or its mip chain.
    kernel.pack_live_textures(base,length,stride,...locations,solo?base+soloAt:0,reuseColor&&!solo);
    for(const [index,map] of outputs.entries()){
      if(index===0&&reuseColor&&!solo)continue;
      if(map)map.set(bytes.subarray(slots[index],slots[index]+length*4),output);
    }
  }
}

// One upload per input band. The color output is optional and stays at source
// resolution, while each other output is already reduced and packed for WebGL.
export function packProxyBand(pixels,side,stride,scale,maps,first,rows=null,colorShape=null,nativeFill=false,columns=null){
  const paged=!!pixels.copyTo;
  if(!validMaterialStride(stride)||pixels.length!==(paged?side*side*stride:side*bandRows*stride)||![2,4,8].includes(scale))
    throw Error('材质缩放尺寸无效');
  // Keep the Rust reduction cells aligned to the original atlas. Cropping
  // both input and output avoids copying untouched columns across WASM.
  let left=0,width=side;
  if(rows||columns){
    let [lo,hi]=columns??[side,0];
    if(rows)for(let row=first*bandRows;row<(first+1)*bandRows;row++){
      if(!rows[2*row+1])continue;
      lo=Math.min(lo,rows[2*row]);hi=Math.max(hi,rows[2*row+1]);
    }
    if(!hi)return;
    if(hi-lo<side*.8){
      left=Math.floor(lo/scale)*scale;width=Math.ceil(hi/scale)*scale-left;
    }
  }
  const count=width*bandRows,scaled=count/(scale*scale);
  const size=count*stride;
  let length=size;
  const outputs=[maps.color,maps.scalar,maps.detail,maps.normal,maps.emission];
  const offsets=outputs.map((map,i)=>{
    if(!map)return 0;
    const at=length;length+=(i===0?count:scaled)*4;return at;
  });
  const bytes=materialBuffer(length),ptr=bytes.byteOffset;
  if(width!==side){
    for(let y=0;y<bandRows;y++){
      const start=(((paged?first*bandRows:0)+y)*side+left)*stride;
      if(paged)pixels.copyTo(bytes.subarray(y*width*stride),start,start+width*stride);
      else bytes.set(pixels.subarray(start,start+width*stride),y*width*stride);
    }
  }else if(paged)pixels.copyTo(bytes,first*size,(first+1)*size);
  else bytes.set(pixels);
  if(!kernel.pack_proxy_band(ptr,width,bandRows,stride,scale,...offsets.map(at=>at?ptr+at:0)))
    throw Error('材质分块失败');
  outputs.forEach((map,i)=>{
    if(!map)return;
    const offset=offsets[i],size=(i===0?count:scaled)*4;
    if(i===0&&colorShape){
      const [w,h]=colorShape;
      if(width!==side||![side,side/2].includes(w)||![side,side/2].includes(h))
        throw Error('材质颜色尺寸无效');
      const length=w*h*4*bandRows/side;
      if(length!==size&&!kernel.compact_color_band(ptr+offset,side,bandRows,w<side,h<side,nativeFill))
        throw Error('材质颜色分块失败');
      map.image.data.set(bytes.subarray(offset,offset+length),first*length);
    }else if(width===side)map.image.data.set(bytes.subarray(offset,offset+size),first*size);
    else{
      const step=i===0?1:scale,line=width/step*4;
      for(let y=0;y<bandRows/step;y++){
        const target=((first*bandRows/step+y)*side/step+left/step)*4;
        map.image.data.set(bytes.subarray(offset+y*line,offset+(y+1)*line),target);
      }
    }
  });
}

export function liveChannelFormat(channel,outline=false){
  requireKernel();
  return withKernelBytes(encoder.encode(channel??''),(pointer,length)=>{
    const data=coordinates(2);
    kernel.live_channel_format(pointer,length,outline,coordinatePointer);
    return new Uint32Array(data.buffer,coordinatePointer,4).slice();
  });
}

export function rasterLiveChannel(target,pixels,stride,start,count,offset,components,fill,width,ink){
  const total=pixels.length/stride;
  const capacity=Math.min(count,width?Math.max(1,Math.floor(32768/width))*width:32768);
  const outputAt=(capacity+width*4)*stride;
  const bytes=materialBuffer(outputAt+capacity*4),base=bytes.byteOffset;
  for(let first=start;first<start+count;first+=capacity){
    const length=Math.min(capacity,start+count-first);
    const left=width?Math.max(0,(Math.floor(first/width)-1)*width):first;
    const right=width?Math.min(total,(Math.ceil((first+length)/width)+1)*width):first+length;
    if(pixels.copyTo)pixels.copyTo(bytes,left*stride,right*stride);
    else bytes.set(pixels.subarray(left*stride,right*stride));
    kernel.raster_live_channel(base,right-left,length,stride,first-left,offset,components,fill,width,ink,base+outputAt);
    target.set(bytes.subarray(outputAt,outputAt+length*4),(first-start)*4);
  }
}
export const processRenderLighting=request=>projectJSON('process_render_lighting',request).value;
export function viewportGridFade(radius,eyeHeight,planeHeight){
  requireKernel();
  return kernel.viewport_grid_fade(radius,eyeHeight,planeHeight);
}
export const processRenderCamera=request=>projectJSON('process_render_camera',request).value;
export const processRenderAppearance=request=>projectJSON('process_render_appearance',request).value;
export function sequencePaintSize(edge,slots,animated=false,memoryMiB=capacity.memoryMiB){
  requireKernel();
  return kernel.sequence_paint_size(edge,slots,memoryMiB,animated);
}
export const planRenderTextures=(sizes,limits)=>projectJSON('plan_render_textures',{sizes,limits});
export const planTexturePages=(slots,gpuMiB,maxEdge)=>projectJSON('plan_texture_pages',{slots,gpuMiB,maxEdge});
export function specializeTraceShader(source,mask){
  // Older or cached kernels still have the GLSL guards.
  if(!kernel?.specialize_trace_shader||!Number.isInteger(mask)||mask===0xffff)return source;
  return withKernelBytes(encoder.encode(source),(pointer,length)=>{
    const result=kernel.specialize_trace_shader(pointer,length,mask);
    return result?kernelReply(result,bytes=>decoder.decode(bytes)):source;
  });
}
export function renderTextureShader(source,layers,sequence=false){
  requireKernel();
  return withKernelBytes(encoder.encode(source),(pointer,length)=>
    kernelReply(kernel.render_texture_shader(pointer,length,layers,sequence),readProjectJSON));
}
export function renderDisplayParameters(exposure,gamma,look){
  const data=coordinates(3);
  kernel.resolve_render_display(exposure,gamma,look,coordinatePointer);
  return data;
}
const sourceMaterialSlots=registered=>registered&&{
  materials:registered.materials,transmissionMaterials:registered.transmissionMaterials
};
export const checkSourceMaterials=(records,target,registered)=>projectJSON('process_source_materials',{
  operation:'check',records,target,registered:sourceMaterialSlots(registered)
});
export const editSourceMaterial=(records,target,registered,command)=>projectJSON('process_source_materials',{
  operation:'edit',records:records??{},target,registered:sourceMaterialSlots(registered),command
}).records;
export const checkProjector=projector=>projectJSON('process_source_materials',{operation:'projector',projector});

export function bindModelSteps(model,steps,topology,modelSha256,nativeSteps){
  const bytes=value=>value instanceof Uint8Array?value:encoder.encode(JSON.stringify(value));
  return projectJSON('bind_model_steps',{steps,modelSha256,nativeSteps},bytes(model),topology==null?undefined:bytes(topology));
}

export const modelHistoryFingerprint=state=>projectJSON('model_history_fingerprint',state);
export const planViewportModelReplay=request=>projectJSON('plan_viewport_model_replay',request);

export function validateModelStateGeometry(state,pendingBinding){
  return projectJSON('validate_model_state',state??null,Uint8Array.of(Number(Boolean(pendingBinding))));
}

export const remapGeometryMasks=request=>projectJSON('remap_geometry_masks',request);

export function processSurfaceBindingsGeometry(bindings,inputs,pin){
  const snapshots=encoder.encode(JSON.stringify(bindings));
  const metadata=encoder.encode(JSON.stringify(inputs));
  const run=pin=>projectJSON('process_surface_bindings',{pin},snapshots,metadata);
  if(!pin)return run();
  const plan=run({reproject:pin.reproject,modelingAvailable:Boolean(pin.modeling)});
  return plan.needsModel?run({reproject:pin.reproject,modelingAvailable:true,modeling:pin.modeling}):plan;
}

export const modelGeometryCacheKind=(edited,textureSet,native,preserved,localRegistration)=>
  kernel.model_geometry_cache_kind(edited,textureSet,native,preserved,localRegistration);
export const modelGeometryCacheKey=request=>projectJSON('model_geometry_cache_key',request);
export const planModelCacheFileChecks=files=>projectJSON('plan_model_cache_file_checks',files);
export const planViewportState=request=>projectJSON('plan_viewport_state',request).value;
export function openViewportReadCache(){
  requireKernel();
  let state=kernel.open_viewport_read_cache();
  return {
    command(request){
      if(!state)throw Error('视口缓存已关闭');
      return withKernelBytes(encoder.encode(JSON.stringify(request)),(pointer,length)=>
        kernelReply(kernel.viewport_read_cache_command(state,pointer,length),readProjectJSON));
    },
    close(){
      if(state)kernel.free_viewport_read_cache(state);
      state=0;
    }
  };
}
export const legacyViewportCacheKeys=(sourceSha,material,bound=null)=>
  projectJSON('legacy_viewport_cache_keys',[sourceSha,material,bound]);
export const legacyTopologyCacheTag=model=>projectJSON('legacy_topology_tag',model);
export const checkModelGeometryReport=(bytes,fingerprint,sourceSha256)=>
  projectJSON('check_model_geometry_report',{fingerprint,sourceSha256},bytes);

export function recoverModelStepsGeometry(raw,objects,meshes){
  if(raw==null)return [];
  const filtered=projectJSON('recover_model_steps',{objects,meshes,reuse:typeof raw==='string'},encoder.encode(raw));
  return filtered??JSON.parse(raw);
}

export async function inspectObj(file){
  requireKernel();
  const chunkSize=kernel.obj_inspection_chunk_size();
  const pointer=kernel.allocate(chunkSize),state=kernel.open_obj_inspection();
  try{
    for(let start=0;;start+=chunkSize){
      const end=Math.min(start+chunkSize,file.size);
      const bytes=new Uint8Array(await file.slice(start,end).arrayBuffer());
      new Uint8Array(kernel.memory.buffer,pointer,bytes.length).set(bytes);
      const reply=kernel.inspect_obj_chunk(state,pointer,bytes.length,end===file.size);
      if(reply)return kernelReply(reply,readProjectJSON);
    }
  }finally{
    kernel.close_obj_inspection(state);
    kernel.release(pointer,chunkSize);
  }
}

export function buildProfileMeshes(parts){
  return projectReply('build_profile_meshes',parts,reply=>{
    const view=new DataView(reply.buffer,reply.byteOffset,reply.byteLength);
    const count=view.getUint32(0,true);
    if(!count)throw Error(decoder.decode(reply.subarray(4)));
    // Three.js retains attribute views after the WASM allocation is released.
    const buffer=reply.slice().buffer;
    let offset=4;
    return Array.from({length:count},()=>{
      const vertices=view.getUint32(offset,true),length=view.getUint32(offset+4,true);
      const pivot=[8,16,24].map(at=>view.getFloat64(offset+at,true));
      offset+=32;
      const position=new Float32Array(buffer,offset,vertices*3);offset+=position.byteLength;
      const normal=new Float32Array(buffer,offset,vertices*3);offset+=normal.byteLength;
      const uv=new Float32Array(buffer,offset,vertices*2);offset+=uv.byteLength;
      const ArrayType=vertices>=65536?Uint32Array:Uint16Array;
      const indices=new ArrayType(buffer,offset,length);
      offset+=Math.ceil(indices.byteLength/4)*4;
      return {pivot,position,normal,uv,indices};
    });
  });
}

export function buildProfileGlb(parts){
  return projectReply('build_profile_glb',parts,reply=>{
    if(new DataView(reply.buffer,reply.byteOffset,reply.byteLength).getUint32(0,true)===0)
      throw Error(decoder.decode(reply.subarray(4)));
    return reply.slice();
  });
}

const editSelection=request=>projectJSON('edit_selection',request);
export const planLayerStack=request=>projectJSON('plan_layer_stack',request);
export const planSceneOutline=request=>projectJSON('plan_scene_outline',request);
export const planSmartMaterial=request=>projectJSON('plan_smart_material',request);
export const applyMaterialLayers=request=>projectJSON('apply_material_layers',request);
export const editImageDocument=request=>projectJSON('edit_image_document',request);
export const editDrawingMask=request=>projectJSON('edit_drawing_mask',request);
export const editDrawingStroke=request=>projectJSON('edit_drawing_stroke',request);
export const validateDrawingDocuments=request=>projectJSON('validate_drawing_documents',request);
export const validateDrawingStrokes=request=>projectJSON('validate_drawing_strokes',request);
export const validateStrokeStorage=request=>projectJSON('validate_stroke_storage',request);
export const processDrawingStyle=request=>projectJSON('process_drawing_style',request);
export const processDrawingAdjustment=request=>projectJSON('process_drawing_adjustment',request);
export function textParagraphOrigin(outline,blur,x,y){
  const data=coordinates(2);
  kernel.text_paragraph_origin(outline,blur,x,y,coordinatePointer);
  return [data[0],data[1]];
}
export function drawingLayerDefaults(){
  requireKernel();
  return kernelReply(kernel.drawing_layer_defaults(),readProjectJSON);
}
export const editDrawingLayer=request=>projectJSON('edit_drawing_layer',request);
export function drawingDocumentLimit(){
  requireKernel();
  return kernel.image_document_limit();
}
export const validatePenPath=path=>path!==undefined&&projectJSON('validate_pen_path',path);
export const planImageGradient=request=>projectJSON('plan_image_gradient',request);
export function createGradientDraft(request){
  requireKernel();
  const handle=withKernelBytes(encoder.encode(JSON.stringify(request)),kernel.new_gradient_draft);
  if(!handle)return null;
  const read=result=>result?kernelReply(result,readProjectJSON):null;
  return {
    view:()=>read(kernel.gradient_draft_view(handle)),
    move:([x,y],snap)=>read(kernel.move_gradient_draft(handle,x,y,snap)),
    operation:commit=>read(kernel.gradient_draft_operation(handle,commit)),
    close:()=>kernel.free_gradient_draft(handle)
  };
}
export const planImageFill=request=>projectJSON('plan_image_fill',request);
export const planClipboardEdit=request=>projectJSON('plan_clipboard_edit',request);
export function clipboardPngGeometry(bytes){
  requireKernel();
  return withKernelBytes(bytes,(pointer,length)=>kernelReply(kernel.clipboard_png_size(pointer,length),readProjectJSON));
}
export function inspectDrawingImage(bytes,fileLength,preserveProfile){
  requireKernel();
  return withKernelBytes(bytes,(pointer,length)=>
    kernelReply(kernel.inspect_drawing_image(pointer,length,fileLength,preserveProfile),readProjectJSON));
}
export function supportsDrawingImageSize(width,height){
  requireKernel();
  return Boolean(kernel.supported_drawing_image_size(width,height));
}
export const planImageClone=request=>projectJSON('plan_image_clone',request);
export const planEdgeInspection=request=>projectJSON('plan_edge_inspection',request);
export function createRefinementHistory(){
  requireKernel();
  const history=kernel.new_refinement_history();
  function command(action,{projectId,imageDocumentId,id,revision},selection=null,redo=false){
    const scope={projectId,kind:imageDocumentId?'document':'material',key:imageDocumentId||id||null,revision};
    return withKernelBytes(encoder.encode(JSON.stringify({action,scope,selection,redo})),(pointer,length)=>
      kernelReply(kernel.command_refinement_history(history,pointer,length),readProjectJSON));
  }
  return {
    record:(state,before)=>command('record',state,before),
    status:state=>command('status',state),
    travel:(state,current,redo)=>command('travel',state,current,redo),
    reset:()=>kernel.reset_refinement_history(history),
    close:()=>kernel.free_refinement_history(history)
  };
}
export const imageEdgeContains=([x,y])=>Boolean(kernel.image_edge_contains(x,y));
export function createImageEdgeStroke(request){
  requireKernel();
  const stroke=withKernelBytes(encoder.encode(JSON.stringify(request)),(pointer,length)=>kernel.new_image_edge(pointer,length));
  if(!stroke)return null;
  return {
    append:([x,y])=>kernel.extend_image_edge(stroke,x,y),
    points(){
      const count=kernel.image_edge_point_count(stroke),pointer=kernel.image_edge_points(stroke);
      return readPairs(new Float64Array(kernel.memory.buffer,pointer,count*2),0,count);
    },
    operation:()=>kernelReply(kernel.image_edge_operation(stroke),readProjectJSON),
    close:()=>kernel.free_image_edge(stroke)
  };
}
export function imageCloneMarker(source,target,offset,follow,scale=1,angle=0){
  const data=coordinates(6);
  data.set(source);
  if(follow){data.set(target,2);data.set(offset,4);}
  if(!kernel.clone_image_marker(coordinatePointer,follow,scale,angle))return null;
  return [data[0],data[1]];
}
export function sampleImagePixel(pixels,[width,height],bounds,u,v,radius=0){
  coordinates(4).set(bounds);
  const offset=kernel.image_sample_pixel_offset(coordinatePointer,width,height,u,v);
  if(offset<0)return null;
  if(Number.isInteger(radius)&&radius>=1&&radius<=50){
    const x=(offset/4)%width,y=Math.floor(offset/(4*width)),left=Math.max(0,x-radius),right=Math.min(width,x+radius+1);
    const scratch=new Uint8Array((2*radius+1)**2*4);
    let length=0;
    for(let j=Math.max(0,y-radius);j<=Math.min(height-1,y+radius);j++){
      const row=pixels.subarray((j*width+left)*4,(j*width+right)*4);
      scratch.set(row,length);length+=row.length;
    }
    const color=withKernelBytes(scratch.subarray(0,length),ptr=>kernel.average_image_sample(ptr,length/4));
    return color?kernelReply(color,readProjectJSON):null;
  }
  const result=kernel.format_image_sample(pixels[offset],pixels[offset+1],pixels[offset+2],pixels[offset+3]);
  return result?kernelReply(result,readProjectJSON):null;
}
export const imageShapeHasInk=({fill,stroke,strokeWidth})=>Boolean(kernel.image_shape_has_ink(fill,stroke,strokeWidth));
export function createImageShapeDraft(request){
  requireKernel();
  const draft=withKernelBytes(encoder.encode(JSON.stringify(request)),(pointer,length)=>kernel.new_image_shape(pointer,length));
  if(!draft)return null;
  return {
    update([x,y],centered,square){
      const data=coordinates(9);
      kernel.drag_image_shape(draft,x,y,centered,square,coordinatePointer);
      return Array.from(data);
    },
    operation(){
      const result=kernel.image_shape_operation(draft);
      return result?kernelReply(result,readProjectJSON):null;
    },
    close:()=>kernel.free_image_shape(draft)
  };
}
export function createImagePenSession(signal){
  requireKernel();
  const session=kernel.new_image_pen();
  signal.addEventListener('abort',()=>kernel.free_image_pen(session),{once:true});
  return {
    command:request=>withKernelBytes(encoder.encode(JSON.stringify(request)),(pointer,length)=>
      kernelReply(kernel.image_pen_command(session,pointer,length),readProjectJSON)),
    move:([x,y],dx,dy,snap,alt)=>Boolean(kernel.move_image_pen(session,x,y,dx,dy,snap,alt)),
    clearCursor:()=>Boolean(kernel.clear_image_pen_cursor(session)),
    guide(count,selected){
      const data=coordinates(count*12);
      const result=kernel.render_image_pen(session,coordinatePointer);
      const anchors=Array.from({length:count},(_,i)=>[data[i*6],data[i*6+1]]);
      const controls=selected===null?[]:readPairs(data,selected*6+2,2);
      return {anchors,controls,directions:result&3,curves:readPairs(data,count*6,(result>>2)*3)};
    }
  };
}
export function createCanvasTextDraft(request){
  requireKernel();
  const call=(value,invoke)=>withKernelBytes(encoder.encode(JSON.stringify(value)),invoke);
  const draft=call(request,kernel.new_canvas_text);
  if(!draft)throw Error('无法打开画布文字');
  return {
    command:value=>call(value,(pointer,length)=>kernelReply(kernel.canvas_text_command(draft,pointer,length),readProjectJSON)),
    close:()=>kernel.free_canvas_text(draft)
  };
}
function compileWithMaterialAssets(entry,request,assets){
  if(assets===undefined)return projectJSON(entry,request);
  const previous=activeMaterialAssets;
  activeMaterialAssets=assets;
  try{return projectJSON(entry,{...request,hostAssets:true});}
  finally{activeMaterialAssets=previous;}
}
export const processMaterialGraph=(request,assets)=>compileWithMaterialAssets('process_material_graph',request,assets);
export const processPaintMaterials=(request,assets)=>compileWithMaterialAssets('process_paint_materials',request,assets);
export const processPaintFingerprint=({kind,...fields})=>projectJSON('process_paint_fingerprint',{[kind]:fields})??undefined;
let stackSchema;
export function materialStackSchema(){
  requireKernel();
  return stackSchema??=kernelReply(kernel.material_stack_schema(),readProjectJSON);
}
export function materialMaskPresent({image,base,strokes,effects,explicit}){
  return Boolean(kernel.material_mask_present(image,base??NaN,strokes,effects,explicit));
}
export const validateMaterialStackProperties=request=>projectJSON('validate_material_stack',request);
export const processTextureSets=request=>projectJSON('process_texture_sets',request);
export const processMaterialDelivery=request=>projectJSON('process_material_delivery',request);
export const processPathTraceDelivery=(request,header)=>projectJSON('process_path_trace_delivery',request,header);
export function texturePresetCatalog(){
  requireKernel();
  return kernelReply(kernel.texture_preset_catalog(),readProjectJSON);
}
let graphSchema;
export const materialGraphSchema=()=>graphSchema??=processMaterialGraph({action:'schema',domain:'f_16xl'});
export const processProjectLibrary=request=>projectJSON('process_project_library',request);
export function drawingLayerLimit(){
  requireKernel();
  return kernel.drawing_layer_limit();
}

export const uvSelectionModes=Object.freeze(['replace','add','subtract','intersect']);
export const canvasUVRect=Object.freeze([0,0,1,1]);
export const uvCorners=([left,top,right,bottom])=>[[left,top],[right,top],[right,bottom],[left,bottom]];

export function uvBounds(points){
  const data=coordinates(4+2*points.length);
  let index=4;
  for(const [x,y] of points){data[index++]=x;data[index++]=y;}
  kernel.selection_bounds(coordinatePointer,points.length);
  return [data[0],data[1],data[2],data[3]];
}

export function selectionDragDelta(rect,dx,dy,snapPixels,frame){
  const data=coordinates(frame?8:4);
  data.set(rect);
  if(frame){
    data.set(frame,4);
    kernel.selection_frame_drag(coordinatePointer,dx,dy,snapPixels,coordinatePointer+32);
  }else kernel.selection_drag_delta(coordinatePointer,dx,dy,snapPixels);
  return [data[0],data[1]];
}

export function marqueeGeometry(start,cursor,offset,centered,square,frame,aspect=1){
  const data=coordinates(frame?10:6);
  data.set(start);data.set(offset,2);
  if(frame){
    data.set(frame,6);
    kernel.selection_frame_marquee(coordinatePointer,cursor[0],cursor[1],centered,square,coordinatePointer+48,aspect);
  }else kernel.selection_marquee(coordinatePointer,cursor[0],cursor[1],centered,square);
  return {end:[data[0],data[1]],rect:[data[2],data[3],data[4],data[5]]};
}

export function selectionContours(selection){
  return selection?.regions?.flat()||(selection?.polygon?[selection.polygon]:[]);
}

export function insideSelectionOutline({path,size},[u,v]){
  requireKernel();
  const pointer=kernel.allocate(path.length);
  try{
    // Server-generated marching ants use ASCII commands and decimal coordinates.
    const data=new Uint8Array(kernel.memory.buffer,pointer,path.length);
    const {written}=encoder.encodeInto(path,data);
    return !!kernel.hit_selection_outline(pointer,written,u*size,v*size);
  }finally{kernel.release(pointer,path.length);}
}

export function combineUVSelections(previous,next,mode,nativeFrame){
  if(mode==='replace'||!previous&&mode==='add')return next;
  if(!previous)return null;
  return editSelection({operation:mode,previous,next,nativeFrame});
}

export function offsetUVSelection(selection,[dx,dy]){
  const {rect,polygon,regions,feather}=selection;
  const rings=regions?.flat()??[];
  if(polygon)rings.push(polygon);
  const count=2+rings.reduce((sum,ring)=>sum+ring.length,0);
  const data=coordinates(count*2);
  data.set(rect);
  let index=4;
  for(const ring of rings)for(const [x,y] of ring){data[index++]=x;data[index++]=y;}
  kernel.translate_selection(coordinatePointer,count,dx,dy);
  index=4;
  const unpack=ring=>ring.map(()=>[data[index++],data[index++]]);
  return {rect:[data[0],data[1],data[2],data[3]],
    ...(regions?{regions:regions.map(region=>region.map(unpack))}:{}),
    ...(polygon?{polygon:unpack(polygon)}:{}),...(feather?{feather}:{})};
}

export function transformUVSelection(shape,transform,frame,nativeUV=false){
  return editSelection({operation:'transform',shape,transform,frame,nativeUV});
}

export function nextAvcLevel(width,height,fps,after){
  requireKernel();
  return kernel.next_avc_level(width,height,fps,after);
}

export function mp4Header(spec){
  requireKernel();
  return withKernelBytes(encoder.encode(JSON.stringify(spec)),(p,len)=>kernelReply(kernel.animation_mp4(p,len),bytes=>{
    if(!bytes.length)throw Error('无法封装 MP4，请缩短导出范围');
    return bytes.slice();
  }));
}

export function createExposure(width,height,blur,temporal){
  requireKernel();
  if(![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=0xffffffff))throw Error('动画帧尺寸无效');
  const length=width*height*4;
  let handle=kernel.exposure_new_2d(width,height,blur,temporal);
  if(!handle)throw Error('无法分配帧缓存，请降低输出分辨率');
  const pixels=()=>new Uint8Array(kernel.memory.buffer,kernel.exposure_pixels(handle),length);
  function checkFrame(rgba,output){
    if(!handle)throw Error('动画帧缓存已关闭');
    if(rgba?.length!==length||!(rgba instanceof Uint8Array||rgba instanceof Uint8ClampedArray||
      (!output&&Array.isArray(rgba))))throw Error('动画帧像素数据无效');
  }
  return {
    add(rgba,weight){
      checkFrame(rgba,false);
      if(!Number.isFinite(weight)||weight<0||weight>1)throw Error('动画采样权重无效');
      pixels().set(rgba);kernel.exposure_add(handle,weight);
    },
    finish(rgba,strength,reset){
      checkFrame(rgba,true);
      if(!Number.isFinite(strength))throw Error('跨帧降噪强度无效');
      if(!blur)pixels().set(rgba);
      if(kernel.exposure_resolve){
        const output=kernel.exposure_resolve(handle,strength,reset);
        if(blur||(!reset&&strength>0))rgba.set(new Uint8Array(kernel.memory.buffer,output,length));
      }else{
        kernel.exposure_finish(handle,strength,reset);
        rgba.set(pixels());
      }
    },
    dispose(){if(handle)kernel.exposure_free(handle);handle=0;}
  };
}

// Keep only one small input band in WASM while reducing a packed material.
export function reduceMaterial(pixels,side,target,rows=side){
  const stride=pixels.length/(side*rows),scale=side/target;
  if(rows%bandRows||rows>side||!validMaterialStride(stride)||![512,1024,2048,4096].includes(side)||![1,2,4,8].includes(scale))
    throw Error('材质缩放尺寸无效');
  if(scale===1)return pixels;
  const result=new Uint8Array(target*rows/scale*stride),band=side*stride*bandRows;
  let at=0;
  for(let i=0;i<pixels.length;i+=band){
    withKernelBytes(pixels.subarray(i,i+band),ptr=>{
      const len=kernel.reduce_pbr_band(ptr,side,bandRows,stride,scale);
      if(!len)throw Error('材质分块失败');
      result.set(new Uint8Array(kernel.memory.buffer,ptr,len),at);at+=len;
    });
  }
  return result;
}

export function blendUdimTip({width,height,data},x0,y0,x1,y1,radius,hardness,ink,axes=0,start=1,end=1){
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>8192||height>8192||
      width*height*4!==data.length||!Number.isInteger(hardness)||hardness<0||hardness>100)throw Error('视口笔触区域无效');
  const bytes=materialBuffer(data.length);
  bytes.set(data);
  const ok=axes
    ?kernel.udim_pen_tip(bytes.byteOffset,width,height,x0,y0,x1,y1,radius,hardness,ink,axes,start,end)
    :kernel.udim_round_tip(bytes.byteOffset,width,height,x0,y0,x1,y1,radius,hardness,ink);
  if(!ok)throw Error('视口笔尖参数无效');
  data.set(bytes);
}

// Packed screen triangles and a cropped RGBA brush image. Copy only the
// covered row runs out of WASM so a stroke never pins its scratch buffer.
export function projectUdimStroke(size,triangles,{width,height,data},sampling={}){
  const faces=new Uint8Array(triangles.buffer,triangles.byteOffset,triangles.byteLength);
  return projectReply('project_udim_stroke',{width,height,size,...sampling},bytes=>{
    if(bytes[0]!==0)return readProjectJSON(bytes);
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),tiles=[];
    for(let at=1;at<bytes.length;){
      const number=view.getUint16(at,true),length=view.getUint32(at+2,true);
      at+=6;
      tiles.push({number,runs:new DataView(bytes.slice(at,at+length).buffer)});
      at+=length;
    }
    return tiles;
  },faces,data);
}
export function surfaceQuality(options,triangles,pixels){
  return projectJSON('surface_quality',options,new Uint8Array(triangles.buffer,triangles.byteOffset,triangles.byteLength),pixels);
}

export const planUIGesture=step=>projectJSON('plan_ui_gesture',step);

// Character kernels share the reusable aligned workspace with edit-mode tools.
export function sculptDab(rows,triangles,args,tool){
  if(rows.length%7||triangles.length%3||args.length!==13||!args.every(Number.isFinite))throw Error('雕刻笔触无效');
  const n=rows.length,m=tool===2?triangles.length:0;
  const data=coordinates(n+m+13),at=coordinatePointer;
  data.set(rows);if(m)data.set(triangles,n);data.set(args,n+m);
  kernel.character_dab(at,n/7,at+n*8,m/3,at+(n+m)*8,tool);
  // The kernel can grow linear memory when smoothing across seams.
  rows.set(new Float64Array(kernel.memory.buffer,at,n));
}

export function nearestSegmentWeights(points,bones,radius){
  if(points.length%3||!bones.length||bones.length%6||!(radius>0))throw Error('自动权重输入无效');
  const n=points.length/3,m=bones.length/6,offset=points.length+bones.length;
  const data=coordinates(offset+n*8),at=coordinatePointer;
  data.set(points);data.set(bones,points.length);
  kernel.character_sparse_weights(at,n,at+points.length*8,m,at+offset*8,radius);
  return new Float64Array(kernel.memory.buffer,at+offset*8,n*8).slice();
}

export function subdivideCage(data,corners,stride,levels,shading){
  const count=corners*6*4**(levels-1);
  if(!Number.isInteger(levels)||levels<1||levels>3||stride<3||stride>32||
    data.length!==corners*(stride+1)||count>capacity.faces*6||count*stride>Math.min(48000000,capacity.faces*64))throw Error('细分超出预览预算，请降低级别');
  coordinates(count*stride).set(data);
  if(shading){
    const n=kernel.subdivide_shaded(coordinatePointer,corners,stride,levels,shading.degrees);
    if(n!==count)throw Error('细分网格无效');
    const values=new Float32Array(kernel.memory.buffer,coordinatePointer,n*(stride+3));
    if(shading.values?.length===n*stride&&shading.normals?.length===n*3){
      shading.values.set(values.subarray(0,n*stride));
      shading.normals.set(values.subarray(n*stride));
      return shading.values;
    }
    shading.normals=values.slice(n*stride);
    return values.slice(0,n*stride);
  }
  const n=kernel.subdivide_cage(coordinatePointer,corners,stride,levels);
  if(!n)throw Error('细分网格无效');
  return new Float32Array(new Float64Array(kernel.memory.buffer,coordinatePointer,n*stride));
}

export function weightNeighbors(source,target){
  if(!source.length||source.length%3||target.length%3)throw Error('传递网格无效');
  const data=coordinates(source.length+target.length);
  data.set(source);data.set(target,source.length);
  kernel.weight_neighbors(coordinatePointer,source.length/3,target.length/3);
  const result=new Float64Array(kernel.memory.buffer,coordinatePointer+source.length*8,target.length);
  return Uint32Array.from({length:target.length/3},(_,i)=>result[3*i]);
}

// Scratch is shared with other geometry commands. Copy only the results out,
// and reacquire the memory buffer after any call which can grow the heap.
// Accumulate into a caller-owned tile. No scratch views escape a kernel call.
export function allocateEditUV(cells,count){
  if(![16384,262144].includes(cells.length)||!Number.isSafeInteger(count)||count<1||count>capacity.faces)
    throw Error('新增 UV 岛数量无效或超过网格预算');
  const data=coordinates(cells.length/8+count*3),ptr=data.byteOffset;
  new Uint8Array(data.buffer,ptr,cells.length).set(cells);
  const free=kernel.edit_atlas_allocate(ptr,ptr+cells.length,count,Math.sqrt(cells.length));
  return {tiles:data.slice(cells.length/8),temporary:!free};
}

// Project new triangles and quads in bounded batches. The visitor consumes
// the shared scratch row synchronously, before any further kernel call.
export function projectEditFaces(faces,tiles,layout,size,flipV,visit){
  if(!kernel?.project_edit_faces){
    faces.forEach((face,i)=>visit(face,i));
    return;
  }
  const batch=Math.min(2048,faces.length),data=coordinates(batch*16);
  for(let start=0;start<faces.length;start+=batch){
    const end=Math.min(faces.length,start+batch);
    for(let i=start,at=0;i<end;i++,at+=16){
      const face=faces[i],mapped=layout?.faces.get(face);
      if(mapped?.coords||face.length<3||face.length>4){data[at]=0;continue;}
      const tile=3*(mapped?.slot??i);
      data[at]=face.length;
      data[at+1]=tiles[tile];data[at+2]=tiles[tile+1];data[at+3]=tiles[tile+2];
      for(let j=0,k=at+4;j<face.length;j++){
        const {p}=face[j];
        data[k++]=p.x;data[k++]=p.y;data[k++]=p.z;
      }
    }
    kernel.project_edit_faces(data.byteOffset,end-start,size,flipV);
    for(let i=start,at=0;i<end;i++,at+=16)
      visit(faces[i],i,data[at]?data:null,at+4);
  }
}

export function reserveEditUV(cells,uv,indices){
  const count=indices?.length??uv.length/2;
  if(![16384,262144].includes(cells.length)||count%3)throw Error('网格 UV 三角面数量无效');
  const data=coordinates(2048*6+cells.length/8),ptr=data.byteOffset,dst=ptr+2048*6*8;
  const mask=new Uint8Array(data.buffer,dst,cells.length);
  mask.set(cells);
  for(let start=0;start<count;start+=6144){
    const n=Math.min(count-start,6144);
    for(let i=0;i<n;i++){
      const row=2*(indices?indices[start+i]:start+i);
      data[2*i]=uv[row];data[2*i+1]=uv[row+1];
    }
    if(!kernel.edit_atlas_cells(ptr,n/3,dst,Math.sqrt(cells.length)))throw Error('网格 UV 索引或坐标无效');
  }
  cells.set(mask);
}

// A short rim is cheaper to walk directly. Preserve JS corner objects and
// their traversal order, sending only directed ID pairs to the kernel.
export function editBoundary(faces){
  if(!kernel?.edit_boundary||!Array.isArray(faces)||faces.length<64)return;
  let count=0;
  for(const face of faces)count+=face.length;
  if(!count||count>capacity.triangles*3)return;
  const ptr=coordinates(count).byteOffset;
  const pairs=new Uint32Array(kernel.memory.buffer,ptr,2*count);
  let k=0;
  for(const face of faces)for(let i=0;i<face.length;i++){
    const id=face[i].id;
    if((id>>>0)!==id)return;
    pairs[k++]=id;
    pairs[k++]=face[(i+1)%face.length].id;
  }
  if(!kernel.edit_boundary(ptr,count))throw Error('选区含非流形边或相反的面绕序');
  const flags=new Uint32Array(kernel.memory.buffer,ptr,2*count),rim=[];
  k=1;
  for(const face of faces)for(let i=0;i<face.length;i++,k+=2)
    if(flags[k])rim.push([face[i],face[(i+1)%face.length]]);
  return rim;
}

// Intersect authored seams and sharp edges with one ordered traversal.
// Consume only compacted hits, before the shared scratch buffer is reused.
export function visitMarkedEdges(mesh,origins,limit,visit){
  if(!kernel?.edit_marked_edges||mesh.faces.size<64)return false;
  const seams=mesh.seams??[],sharp=mesh.sharpEdges??[],parents=origins?.size??0;
  const input=parents+seams.length+sharp.length;
  let count=0;
  for(const [id,face] of mesh.faces)if(id<limit)count+=face.length;
  if(!count||Math.max(input,count)>capacity.triangles*3)return false;
  // Reuse the source table across chunks. Keep the batch proportional to
  // that table so rebuilding its lookup maps remains linear in edge count.
  const batch=Math.min(count,Math.max(65536,4*input));
  const ptr=coordinates(input+batch+Math.ceil(batch/8)).byteOffset;
  const masks=ptr+8*(input+batch);
  const rows=()=>new Uint32Array(kernel.memory.buffer,ptr,2*(input+batch));
  let pairs=rows(),k=0;
  for(const list of [origins??[],seams,sharp])for(const [a,b] of list){
    if((a>>>0)!==a||(b>>>0)!==b)return false;
    pairs[k++]=a;pairs[k++]=b;
  }
  function flush(){
    const n=kernel.edit_marked_edges(ptr,parents,seams.length,sharp.length,k/2-input,masks);
    pairs=rows();k=2*input;
    const flags=new Uint8Array(kernel.memory.buffer,masks,n);
    for(let i=0,j=k;i<n;i++,j+=2)visit(pairs[j],pairs[j+1],flags[i]);
  }
  for(const [id,face] of mesh.faces)if(id<limit)for(let i=0;i<face.length;i++){
    const a=face[i].id;
    if((a>>>0)!==a)return false;
    pairs[k++]=a;pairs[k++]=face[(i+1)%face.length].id;
    if(k===pairs.length)flush();
  }
  if(k>2*input)flush();
  return true;
}

// The returned f64 normals borrow the shared scratch space until the
// next kernel call. Sparse IDs and oversized polygons use the JS path.
export function weightedEditNormals(mesh){
  const n=mesh.nextVertex;
  if(!kernel?.edit_weighted_normals||mesh.faces.size<64||!Number.isSafeInteger(n)||n<1||n>12*mesh.faces.size)return;
  const batch=Math.max(4096,Math.min(32768,coordinateCapacity-n*3));
  const data=coordinates(batch+n*3),ptr=data.byteOffset,normals=data.subarray(batch);
  normals.fill(0);
  let k=0;
  const flush=last=>kernel.edit_weighted_normals(ptr,k,ptr+batch*8,n,last);
  for(const face of mesh.faces.values()){
    const size=1+face.length*4;
    if(size>batch)return;
    if(k+size>batch){
      if(!flush(false))return;
      k=0;
    }
    data[k++]=face.length;
    for(const {id,p} of face){
      if((id>>>0)!==id)return;
      data[k++]=id;data[k++]=p.x;data[k++]=p.y;data[k++]=p.z;
    }
  }
  if(flush(true))return normals;
}

export function editVertexIds(xyz){
  if(!xyz.length||xyz.length%3)throw Error("网格坐标数量无效");
  const count=xyz.length/3;
  const data=coordinates(xyz.length+Math.ceil(count/2)),ptr=data.byteOffset,ids=ptr+8*xyz.length;
  data.set(xyz);
  if(!kernel.edit_vertex_ids(ptr,ids,count))throw Error('网格坐标无效');
  return new Uint32Array(kernel.memory.buffer,ids,count).slice();
}

export function packEditTriangles(faces){
  const total=faces.size*3,chunk=Math.min(2048,faces.size);
  const data=coordinates(chunk*39),ptr=data.byteOffset,out=ptr+chunk*27*8;
  const positions=new Float32Array(total*3),normals=new Float32Array(total*3),uv=new Float32Array(total*2);
  let offset=0,k=0;
  for(const face of faces.values()){
    for(let i=0;i<3;i++){
      const c=face[i],n=c.n;
      data[k++]=c.p.x;data[k++]=c.p.y;data[k++]=c.p.z;
      data[k++]=n?.x??0;data[k++]=n?.y??0;data[k++]=n?.z??0;
      data[k++]=c.uv.x;data[k++]=c.uv.y;data[k++]=n?1:0;
    }
    if(k===chunk*27||offset+k/9===total){
      const count=k/9;
      const status=kernel.edit_triangles(ptr,out,count/3);
      if(status)throw Error(status===1?'选区包含退化面':'网格坐标无效');
      const values=new Float32Array(data.buffer,out,count*8);
      positions.set(values.subarray(0,count*3),offset*3);
      normals.set(values.subarray(count*3,count*6),offset*3);
      uv.set(values.subarray(count*6),offset*2);
      offset+=count;k=0;
    }
  }
  return [positions,normals,uv];
}

// The input pose is per primitive. Consume the result before bounds/normals
// reuse the coordinate arena. Keep normalized and interleaved accessors intact.
export function applySkinPose(position,out,{matrices,weights,values,deltas}){
  const n=position.count;
  if(!n)return;
  const size=7*n+matrices.length+weights.length+values.length+deltas.length;
  const data=coordinates(size);
  const packed=a=>a.itemSize===3&&!a.isInterleavedBufferAttribute&&!a.isFloat16BufferAttribute&&!a.normalized;
  if(packed(position))data.set(position.array);
  else for(let i=0;i<n;i++){
    data[i*3]=position.getX(i);data[i*3+1]=position.getY(i);data[i*3+2]=position.getZ(i);
  }
  let cursor=n*7;
  for(const rows of [matrices,weights,values,deltas]){data.set(rows,cursor);cursor+=rows.length;}
  if(!kernel.apply_skin_pose(data.byteOffset,size,n,matrices.length/18,weights.length/2,values.length,deltas.length/5))
    throw Error('蒙皮权重或形态键顶点索引无效');
  if(packed(out))out.array.set(data.subarray(0,n*3));
  else for(let i=0;i<n;i++)out.setXYZ(i,data[i*3],data[i*3+1],data[i*3+2]);
  out.needsUpdate=true;
}

// The output contains one representative per face, then oriented pairs.
// Hash table growth can detach the input view, so re-open memory afterwards.
export function seamTopology(faces,first,end){
  const count=end-first;
  const data=coordinates(count*17),ptr=data.byteOffset,out=ptr+count*15*8;
  let k=0;
  for(let i=first;i<end;i++){
    const {position:p,a,b,c,u,v,x,y,r,s}=faces[i];
    data[k++]=p.getX(a);data[k++]=p.getY(a);data[k++]=p.getZ(a);data[k++]=u;data[k++]=v;
    data[k++]=p.getX(b);data[k++]=p.getY(b);data[k++]=p.getZ(b);data[k++]=u+x;data[k++]=v+y;
    data[k++]=p.getX(c);data[k++]=p.getY(c);data[k++]=p.getZ(c);data[k++]=u+r;data[k++]=v+s;
  }
  const length=kernel.seam_topology(ptr,out,count);
  if(length<count)throw Error('接缝网格坐标无效');
  return new Uint32Array(kernel.memory.buffer,out,length).slice();
}

export function bakeMotionBatch(clip,start,count){
  return projectReply('bake_motion',{clip,start,count},bytes=>decodeMotionChannels(bytes,count));
}
function decodeMotionChannels(bytes,count){
  if(bytes[0]===123)return readProjectJSON(bytes);
  if(bytes.length<8||decoder.decode(bytes.subarray(0,4))!=='TRS1')throw Error('动画烘焙格式错误');
  const end=8+new DataView(bytes.buffer,bytes.byteOffset,8).getUint32(4,true);
  const names=JSON.parse(decoder.decode(bytes.subarray(8,end)));
  const data=new Float64Array(bytes.slice(Math.ceil(end/8)*8).buffer);
  let cursor=0;
  const channels=names.map(([kind,id])=>{
    const stride=kind==='shape'?1:kind==='bone'?7:10;
    const offset=cursor;
    cursor+=stride*count;
    return {kind,id,stride,values:data.subarray(offset,cursor)};
  });
  if(cursor!==data.length)throw Error('动画烘焙长度错误');
  return channels;
}

// SKW1 contains either a packed adjacency table or (vertex, bone, weight)
// records. Read before releasing the reply, never retain a WASM view.
function skinReply(data,action,count,bones,read){
  return kernelReply(kernel.skin_weights(data.byteOffset,data.length,action,count,bones),bytes=>{
    if(bytes[0]===123)return readProjectJSON(bytes);
    if(decoder.decode(bytes.subarray(0,4))!=='SKW1')throw Error('蒙皮权重数据无效');
    return read(bytes.subarray(4));
  });
}
const skinLinks=new WeakMap();
function skinAdjacency(g){
  const a=g.attributes.position,index=g.index,n=a.count,len=index?.count??n;
  const key=[a,a.data??a,(a.data??a).version,n,index,index?.version,len];
  const prior=skinLinks.get(g);
  if(prior&&key.every((v,i)=>v===prior.key[i]))return prior.table;
  const data=coordinates(3*n+len);
  for(let i=0;i<n;i++){
    data[3*i]=a.getX(i);data[3*i+1]=a.getY(i);data[3*i+2]=a.getZ(i);
  }
  for(let i=0;i<len;i++)data[3*n+i]=index?index.getX(i):i;
  const table=skinReply(data,0,n,0,bytes=>new Uint32Array(bytes.slice().buffer));
  skinLinks.set(g,{key,table});
  return table;
}

// Preserve seam links across split primitives for the interactive brush.
// Each segment carries its exclusive end vertex and triangle index count.
export function skinBrushLinks(xyz,meshes){
  const count=xyz.length/3;
  const data=coordinates(xyz.length+meshes.reduce((n,m)=>n+2+(m.geometry.index?.count??m.geometry.attributes.position.count),0));
  data.set(xyz);
  let cursor=xyz.length,start=0;
  for(const {geometry:{index,attributes:{position}}} of meshes){
    const length=index?.count??position.count;
    data[cursor++]=start+position.count;
    data[cursor++]=length;
    for(let i=0;i<length;i++)data[cursor++]=start+(index?index.getX(i):i);
    start+=position.count;
  }
  return skinReply(data,6,count,0,bytes=>new Uint32Array(bytes.slice().buffer));
}

// Bound the temporary transpose to this brush. A dense fallback still
// evaluates every bone, even when the rig exceeds the index budget.
export function skinBrushInfluences(bones,count,painting){
  let entries=count*2,length=bones.length;
  const keys=[];
  for(const b of bones){
    const row=b.id===painting||b.weight?null:Object.keys(b.weights??{});
    entries+=row?.length??count;
    if(entries>1024*1024)return null;
    length+=row?.length??0;
    keys.push(row);
  }
  const data=coordinates(length);
  let cursor=0;
  for(const row of keys){
    data[cursor++]=row?.length??-1;
    if(row)for(const key of row)data[cursor++]=Number(key);
  }
  const table=skinReply(data,7,count,bones.length,bytes=>new Uint32Array(bytes.slice().buffer));
  return i=>{
    const start=count+table[i];
    return table.subarray(start+1,start+1+table[start]);
  };
}

export function sparseWeights(records,count,{action,threshold=0,limit=0,offset=0,meshes,map},emit){
  const code={clean:1,limit:2,smooth:3,transfer:4,bind:5,surface:8}[action];
  const links=code===3?meshes.map(m=>skinAdjacency(m.geometry)):[];
  const keys=records.map(({skin})=>Object.keys(skin?.weights??{}));
  const data=coordinates(4+records.length*3+keys.reduce((n,k)=>n+2*k.length,0)+
    (map?.length??0)+links.reduce((n,t)=>n+t.length,0));
  data.set([threshold,limit,code===5?0xffffffff:capacity.weights,offset]);
  let k=4;
  for(const [j,{skin,locked}] of records.entries()){
    data[k++]=locked?1:0;data[k++]=skin?.weight??0;data[k++]=keys[j].length;
    for(const i of keys[j]){data[k++]=Number(i);data[k++]=skin.weights[i];}
  }
  if(map)data.set(map,k);
  // One offset per vertex. Coincident vertices refer to the same list.
  let base=0,start=0;
  for(const [j,table] of links.entries()){
    const n=meshes[j].geometry.attributes.position.count;
    for(let i=0;i<n;i++)data[k+base+i]=start+table[i];
    for(let i=n;i<table.length;){
      const length=table[i++];data[k+count+start++]=length;
      for(let q=0;q<length;q++)data[k+count+start++]=base+table[i++];
    }
    base+=n;
  }
  skinReply(data,code,count,records.length,bytes=>{
    const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    for(let i=0;i<v.byteLength;i+=16)emit(v.getUint32(i,true),v.getUint32(i+4,true),v.getFloat64(i+8,true));
  });
}

// Avoid btoa(String.fromCharCode(...)) on engines without native toBase64.
export function encodeBase64Block(bytes){
  const n=bytes.length,len=Math.ceil(n/3)*4;
  const data=coordinates(Math.ceil((n+len)/8)),ptr=data.byteOffset;
  const buffer=new Uint8Array(data.buffer,ptr,n+len);
  buffer.set(bytes);
  if(kernel.encode_base64(ptr,n,n+len)!==len)throw Error('数据编码失败');
  return decoder.decode(buffer.subarray(n));
}

// Radiance RLE uses at most two bytes per component plus the scanline header.
export function filterPanorama(source,width,target,mode){
  const height=target/2,pixels=new Uint8Array(target*height*4);
  const rowBytes=mode===2?width*16:mode===1?width*8+4:width*4;
  const band=width<target?height:Math.max(1,Math.floor(1048576/(rowBytes*Math.ceil(width/target))));
  let offset=0,peak=0,id=Infinity;
  for(let start=0;start<height;start+=band){
    const rows=Math.min(band,height-start),length=rows*target*4;
    const input=source.subarray(offset,offset+rowBytes*Math.ceil(rows*width/target));
    const size=16+length+input.length,ptr=coordinates(Math.ceil(size/8)).byteOffset;
    new Uint8Array(kernel.memory.buffer,ptr+16+length,input.length).set(input);
    if(!kernel.panorama_band(ptr,size,width,target,start,rows,mode))throw Error('全景图像素无效或数据不完整');
    const info=new DataView(kernel.memory.buffer,ptr,16),value=info.getFloat64(0,true),at=info.getUint32(8,true);
    if(value>peak||value===peak&&at<id){peak=value;id=at;}
    offset+=info.getUint32(12,true);
    const block=new Uint8Array(kernel.memory.buffer,ptr+16,length);
    if(mode===2)pixels.set(block,start*target*4);
    else for(let i=0;i<rows;i++)pixels.set(block.subarray(i*target*4,(i+1)*target*4),(height-1-start-i)*target*4);
  }
  return {pixels,azimuth:peak?(630-(id%target+.5)*360/target)%360:0,
    elevation:peak?(Math.floor(id/target)+.5)*180/height-90:0};
}

// A GLB view may be edited in place. Only reuse island IDs after checking
// every input that contributes to them, including authored vertex groups.
const islandCache=new WeakMap();
const sameRows=(a,b)=>a===b||!!a&&!!b&&a.length===b.length&&a.every((x,i)=>x===b[i]);
export function packedUVAtlas({parts,...options}){
  let length=0;
  const descriptors=parts.map(({part,positions,uv,indices,groups,selected,seams,matrix})=>{
    if(positions.length!==uv.length/2*3||indices.length%3)throw Error('UV 与顶点索引不匹配');
    const old=islandCache.get(part);
    const cached=!!old&&sameRows(old.groups,groups)&&sameRows(old.positions,positions)&&
      sameRows(old.uv,uv)&&sameRows(old.indices,indices);
    length+=positions.length+uv.length+indices.length+(cached?old.islands.length:0);
    return {vertices:positions.length/3,corners:indices.length,cached,groups,selected,seams,matrix};
  });
  const data=new Float64Array(length);
  let cursor=0;
  for(const [j,{part,positions,uv,indices}] of parts.entries()){
    for(const values of [positions,uv,indices]){data.set(values,cursor);cursor+=values.length;}
    if(descriptors[j].cached){
      const {islands}=islandCache.get(part);
      data.set(islands,cursor);cursor+=islands.length;
    }
  }
  return projectReply('packed_uv_atlas',{parts:descriptors,...options},bytes=>{
    if(bytes[0]===123)return readProjectJSON(bytes);
    const n=parts.reduce((s,p)=>s+p.indices.length,0);
    const tag=decoder.decode(bytes.subarray(0,4)),length=32+16*n+n/3*4;
    if(bytes.length<length||!['UVA1','UVA2','UVA3'].includes(tag))throw Error('UV 布局结果无效');
    const v=new DataView(bytes.buffer,bytes.byteOffset,32);
    const count=v.getUint32(4,true),fixed=v.getUint32(8,true),area=v.getFloat64(24,true);
    const adjusted=v.getUint32(12,true)?[v.getUint32(16,true),v.getUint32(20,true)]:undefined;
    const stride=tag==='UVA3'?40:tag==='UVA2'?32:0;
    if(bytes.length!==length+count*stride)throw Error('UV 布局结果无效');
    let report;
    if(stride){
      const tail=new DataView(bytes.buffer,bytes.byteOffset+length,count*stride);
      report=Array.from({length:count},(_,i)=>{
        const n=k=>tail.getUint32(stride*i+4*k,true);
        return {part:n(0),island:n(1),density:[n(2),n(3)],peak:[n(4)/1000,n(5)/1000],hot:[n(6),n(7)],
          ...stride===40&&{minimum:[n(8),n(9)]}};
      });
    }
    const coords=new Float64Array(bytes.slice(32,32+16*n).buffer);
    let k=32+16*n;
    const result=parts.map(({part,positions,uv,indices,groups},j)=>{
      const end=k+indices.length/3*4;
      if(!descriptors[j].cached)islandCache.set(part,{positions:positions.slice(),uv:uv.slice(),
        indices:indices.slice(),groups:groups?.slice(),islands:new Uint32Array(bytes.slice(k,end).buffer)});
      const at=(k-32-16*n)/4*6;
      k=end;
      return coords.subarray(at,at+indices.length*2);
    });
    return {coords:result,count,fixed,area,adjusted,...report&&{report}};
  },new Uint8Array(data.buffer));
}

// Rust retains the validated motion window. A reply contains just the numeric
// channels and 3x4 matrices unless a cut or draft changes the row layout.
export function openMotionSampler(clip){
  requireKernel();
  let layout,state=withKernelBytes(encoder.encode(JSON.stringify(clip)),(p,n)=>kernel.open_motion(p,n));
  if(!state)return null;
  function decode(bytes){
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const end=view.getUint32(0,true);
    if(end<bytes.length)layout=readProjectJSON(bytes.subarray(end));
    let at=4;
    function numbers(n){
      const data=new Array(n);
      for(let i=0;i<n;i++,at+=8)data[i]=view.getFloat64(at,true);
      return data;
    }
    const result=layout.map(meta=>{
      const row={...meta,values:numbers(meta.values)};
      if(meta.matrix)row.matrix=[numbers(4),numbers(4),numbers(4)];
      return row;
    });
    if(at!==end)throw Error('动画采样长度无效');
    return result;
  }
  return {
    slide(tracks,indices){
      if(!state||!kernel.slide_motion)return false;
      let length=0;
      for(const i of indices){
        const {keys}=tracks[i];
        if(!keys.length||!Array.isArray(keys[0].values))return false;
        length+=2+keys.length*(1+keys[0].values.length);
      }
      const rows=coordinates(length);
      let at=0;
      for(const i of indices){
        const {keys}=tracks[i];
        rows[at++]=i;rows[at++]=keys.length;
        for(const key of keys){
          // Typed arrays would silently coerce missing or non-numeric input.
          if(!Number.isInteger(key.frame)||!Array.isArray(key.values)||key.values.length!==keys[0].values.length)return false;
          rows[at++]=key.frame;
          for(const value of key.values){
            if(!Number.isFinite(value))return false;
            rows[at++]=value||0; // Match JSON encoding of negative zero.
          }
        }
      }
      return !!kernel.slide_motion(state,rows.byteOffset,at);
    },
    curve(axis,count,view,keys){
      if(!state||!kernel.curve_window||!Number.isInteger(axis)||axis<0||axis>=12||
        !Number.isInteger(count)||count<2||count>4096||!Array.isArray(view)||view.length!==2||!view.every(Number.isFinite))return null;
      let result;
      if(keys){
        if(!kernel.sparse_curve_window)return null;
        const masks=coordinates(keys.length);
        for(let n=0;n<keys.length;n++){
          const {channels,values}=keys[n];
          let mask=0,last=-1;
          if(channels){
            for(const i of channels){
              if(!Number.isInteger(i)||i<=last||i>=values.length)return null;
              mask|=1<<i;last=i;
            }
          }else mask=(1<<values.length)-1;
          masks[n]=mask;
        }
        result=kernel.sparse_curve_window(state,axis,count,view[0],view[1],masks.byteOffset,masks.length);
      }else result=kernel.curve_window(state,axis,count,view[0],view[1]);
      return result?kernelReply(result,readProjectJSON):null;
    },
    bake(start,count){
      if(!state)throw Error('动画采样已关闭');
      if(!kernel.bake_window||!Number.isInteger(start)||start<0||start>100000||
        !Number.isInteger(count)||count<1||count>128)return null;
      return kernelReply(kernel.bake_window(state,start,count),bytes=>decodeMotionChannels(bytes,count));
    },
    sample(frame,draft){
      if(!state)throw Error('动画采样已关闭');
      const read=(p,n)=>{
        const reply=kernel.sample_motion(state,frame,p,n);
        return reply?kernelReply(reply,decode):null;
      };
      return draft?withKernelBytes(encoder.encode(JSON.stringify(draft)),read):read(0,0);
    },
    close(){
      if(state)kernel.close_motion(state);
      state=0;layout=null;
    }
  };
}

// Static playback tables. Positions and UVs are read once, even when
// interleaved. Only the small bone/shape palette changes during playback.
export function gpuSurfacePlan(geometry,skin,mode){
  const {position,uv}=geometry.attributes,{index}=geometry;
  const n=position.count,count=index?.count??n,{matrices,weights,deltas}=skin;
  if(!kernel?.gpu_surface_plan||!n||!count||count%3||position.itemSize!==3||
      (uv&&(uv.itemSize!==2||uv.count!==n))||matrices.length%18||weights.length%2||deltas.length%5)return null;
  if(mode===2&&(count>capacity.faces||count*6*(uv?5:3)>Math.min(48000000,capacity.faces*64)))return null;
  const length=n*5+count+matrices.length+weights.length+deltas.length;
  // Bound transient allocations during plan construction, including fan keys.
  if(length>4000000||count*(mode===2?6:1)>1800000)return null;
  const data=coordinates(length);
  let k=0;
  for(let i=0;i<n;i++){
    data[k++]=position.getX(i);data[k++]=position.getY(i);data[k++]=position.getZ(i);
    data[k++]=uv?.getX(i)??0;data[k++]=uv?.getY(i)??0;
  }
  for(let i=0;i<count;i++)data[k++]=index?index.getX(i):i;
  for(const values of [matrices,weights,deltas]){data.set(values,k);k+=values.length;}
  const packed=kernel.gpu_surface_plan(data.byteOffset,length,n,count,matrices.length/18,weights.length/2,mode);
  return packed?kernelReply(packed,bytes=>{
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    let offset=0;
    function take(Type=Float32Array){
      const size=view.getUint32(offset,true)*4;
      offset+=4;
      const values=new Type(bytes.slice(offset,offset+size).buffer);
      offset+=size;
      return values;
    }
    return {source:take(),influence:take(),range:take(),weights:take(),vertex:take(),
      adjacent:take(),uv:take(),index:take(Uint32Array)};
  }):null;
}

export function repeatTriangleIndices(xyz,source,copies,mirror){
  const count=source.length*copies;
  const data=coordinates(Math.ceil((xyz.length+count)/2)),ptr=data.byteOffset;
  new Float32Array(data.buffer,ptr,xyz.length).set(xyz);
  const rows=new Uint32Array(data.buffer,ptr+xyz.byteLength,count);
  rows.set(source);
  const status=kernel.edit_repeat_indices(ptr,xyz.length/3,rows.byteOffset,source.length/3,copies,mirror);
  if(status)throw Error(status===1?'选区包含退化面':'网格索引或坐标无效');
  return rows.slice();
}

// The legacy path still handles desktops running an older cached kernel.
export function viewportCreaseEdges(position,index,aliases,threshold){
  if(!kernel?.viewport_crease_edges)return;
  const count=position.count,n=Math.floor((index?.length??count)/3);
  if(!n)return null;
  const words=7*count+9*n;
  if(!Number.isSafeInteger(count)||count<3||aliases.length!==count||words*4>0xffffffff)
    throw Error('预览线框数据无效');
  const format=sequentialFormat(position),staging=count*3;
  const scratch=staging+modelReadWords(format,Math.min(count,modelReadBatch));
  const data=coordinates(Math.max(scratch,Math.ceil(words/2))),pointer=coordinatePointer;
  writeModelPositions(data,0,staging,position,format);
  const welds=pointer+staging*8,triangles=welds+4*count,out=triangles+12*n;
  new Uint32Array(data.buffer,welds,count).set(aliases);
  const src=new Uint32Array(data.buffer,triangles,3*n);
  if(index)src.set(index.length===src.length?index:index.slice(0,src.length));
  else for(let i=0;i<src.length;i++)src[i]=i;
  const used=kernel.viewport_crease_edges(pointer,welds,count,triangles,n,threshold,out);
  if(used<0||used>6*n)throw Error('预览顶点索引无效');
  return used?new Uint32Array(kernel.memory.buffer,out,used).slice():null;
}

// Returns detached copies. Allocating inside the Rust kernel may grow memory
// and invalidate all views created before the call.
export function viewportEdges(index,vertices,faces=null){
  const n=faces?faces.length:index.length/3;
  if(!n)return new Uint32Array();
  if(!Number.isInteger(n)||!Number.isInteger(vertices)||vertices<1||vertices>0xffffffff||n*36>0xffffffff)
    throw Error('预览线框数据无效');
  const ptr=coordinates(Math.ceil(n*9/2)).byteOffset,out=ptr+12*n;
  const src=new Uint32Array(kernel.memory.buffer,ptr,n*3);
  if(!faces)src.set(index);
  else for(let j=0;j<n;j++){
    const i=faces[j]*3;
    if(i+2>=(index?.length??vertices))throw Error('预览面索引无效');
    for(let k=0;k<3;k++)src[3*j+k]=index?index[i+k]:i+k;
  }
  const used=kernel.viewport_edges(ptr,n,vertices,out);
  if(used<0||used>6*n)throw Error('预览顶点索引无效');
  const data=new Uint32Array(kernel.memory.buffer,out,used);
  // WebGL reserves 0xffff as the 16-bit primitive restart marker.
  return vertices<=65535?new Uint16Array(data):data.slice();
}

// Packed world-space triangles in metres. Each result is two source triangle
// indices, maximum separation, normal dot product, vertex count and clipped XYZ.
export function viewportOverlaps(xyz){
  if(!xyz.length)return new Float64Array();
  if(xyz.length%9)throw Error('三角面数据无效');
  const limit=Math.min(1024*1024,Math.max(4096,xyz.length*2));
  const ptr=coordinates(xyz.length+limit).byteOffset;
  new Float64Array(kernel.memory.buffer,ptr,xyz.length).set(xyz);
  const out=ptr+8*xyz.length;
  const n=kernel.viewport_overlaps(ptr,xyz.length/9,out,limit);
  if(n===-2)throw Error('模型存在无效坐标');
  if(n<0||n>limit)throw Error('交叠过密，请隐藏部分物体后重试');
  return new Float64Array(kernel.memory.buffer,out,n).slice();
}

export function viewportLod(xyz,index,bounds=null,copies=1){
  if(!xyz.length||!index.length||xyz.length%3||index.length%3)return null;
  const withBounds=bounds?.length===6&&kernel.viewport_lod_bounds;
  const ptr=coordinates(Math.ceil((xyz.length+index.length)/2)+(withBounds?3:0)).byteOffset;
  new Float32Array(kernel.memory.buffer,ptr,xyz.length).set(xyz);
  const out=ptr+4*xyz.length;
  new Uint32Array(kernel.memory.buffer,out,index.length).set(index);
  const box=out+4*index.length;
  const n=withBounds?kernel.viewport_lod_bounds(ptr,xyz.length/3,out,index.length/3,box,copies)
    :kernel.viewport_lod(ptr,xyz.length/3,out,index.length/3);
  if(!n||n*3>=index.length*.75)return null;
  if(withBounds)bounds.set(new Float32Array(kernel.memory.buffer,box,6));
  const data=new Uint32Array(kernel.memory.buffer,out,3*n);
  return xyz.length/3<=65535?new Uint16Array(data):data.slice();
}
export const pathStamps=request=>projectJSON('path_stamps',request);
export const coatLayers=request=>projectJSON('coat_layers',request);

// Each cell stores the first covered RGB and the union of all subpixel warnings.
export function auditMaterialBand(band,side,target,counts){
  if(![512,4096].includes(side)||band.length!==side*bandRows*pbrStride||target.length!==512*bandRows*4/(side/512))
    throw Error('PBR 检查分块尺寸无效');
  const pixels=band.length+target.length,bytes=materialBuffer(pixels+16),base=bytes.byteOffset;
  bytes.set(band);
  kernel.audit_material_band(base,side,base+band.length,base+pixels);
  target.set(bytes.subarray(band.length,pixels));
  new Uint32Array(bytes.buffer,base+pixels,4).forEach((n,i)=>counts[i]+=n);
}

// Collect only when profiling. One WASM call per completed sample window,
// never an allocation or a sort on each rendered frame.
export function viewportCadence(intervals,hz=0){
  if(!intervals.length||intervals.length>1000000)throw Error('无效的视口采样数量');
  const scratch=coordinates(intervals.length+8);
  scratch.set(intervals);
  if(!kernel.viewport_cadence(scratch.byteOffset,intervals.length,hz))throw Error('无效的视口采样间隔');
  const [fps,mean,p50,p95,p99,max,late,zero]=scratch.subarray(intervals.length);
  return {samples:intervals.length,fps,mean,p50,p95,p99,max,late:late<0?null:late,zero};
}

export function compositeAnimation(rgba,width,height,nodes){
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||
    width>8192||height>8192||rgba.byteLength!==width*height*4||!Array.isArray(nodes)||nodes.length>128)
    throw Error('动画合成参数无效');
  if(!nodes.length)return;
  const json=new TextEncoder().encode(JSON.stringify(nodes));
  const data=coordinates(Math.ceil((rgba.byteLength+json.length)/8)),ptr=data.byteOffset;
  const bytes=new Uint8Array(data.buffer,ptr,rgba.byteLength+json.length);
  bytes.set(rgba);bytes.set(json,rgba.byteLength);
  if(!kernel.animation_composite(ptr,width,height,json.length))throw Error('动画合成节点参数无效');
  rgba.set(new Uint8Array(kernel.memory.buffer,ptr,rgba.byteLength));
}

export function createMatteFrame(width,height){
  requireKernel();
  const handle=kernel.matte_create(width,height);
  if(!handle)throw Error('遮罩帧尺寸超出范围');
  let closed=false;
  return {
    sample(pixels,weight){
      if(closed||!(pixels instanceof Float32Array)||pixels.length!==width*height*4||
        !Number.isFinite(weight)||weight<0||weight>1)throw Error('遮罩采样无效');
      const a=coordinates(pixels.length/2);
      new Float32Array(a.buffer,a.byteOffset,pixels.length).set(pixels);
      return kernel.matte_sample(handle,a.byteOffset,weight);
    },
    encode(labels){
      if(closed)throw Error('遮罩帧已关闭');
      const json=new TextEncoder().encode(JSON.stringify(labels));
      const a=coordinates(Math.ceil(json.length/8));
      new Uint8Array(a.buffer,a.byteOffset,json.length).set(json);
      const length=kernel.matte_encode(handle,a.byteOffset,json.length);
      if(!length)throw Error('遮罩名称或索引无效');
      return new Blob([new Uint8Array(kernel.memory.buffer,kernel.matte_bytes(handle),length)],{type:'image/x-exr'});
    },
    dispose(){if(!closed)kernel.matte_free(handle);closed=true;}
  };
}

export function modelOriginGroups(count,links){
  const data=coordinates(Math.ceil((count+links.length)/2));
  const ids=new Uint32Array(data.buffer,data.byteOffset,count+links.length);
  ids.set(links,count);
  if(!kernel.model_origin_groups(coordinatePointer+count*4,links.length/2,coordinatePointer,count))
    throw Error('独立原点选区已变化');
  return ids.slice(0,count);
}

export function modelOriginDeltas(delta,offsets){
  const count=offsets.length,start=16+3*count;
  const data=coordinates(start+16*count);
  data.set(delta.elements);
  offsets.forEach((offset,i)=>offset.toArray(data,16+3*i));
  kernel.model_origin_deltas(coordinatePointer,coordinatePointer+128,coordinatePointer+start*8,count);
  return data.slice(start);
}
