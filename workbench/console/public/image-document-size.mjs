import {documentGeometry} from './uv-selection-geometry.mjs';

// Brush strokes, paths and raster checkpoints share the original 4K editing grid.
// The frame is an unrotated, top-left pixel box on that grid. Document dimensions
// describe the output pixel grid, independently of the material bake.
export const editingSide=4096;
export const {validDimensions,initialFrame,validFrame}=documentGeometry;
export function documentFrame(doc){
  return doc?.frame??initialFrame(doc?.width??editingSide,doc?.height??editingSide);
}
// Keep existing strokes in grid coordinates. New brush settings are in output pixels.
export function brushGridScale(doc){
  return doc?documentFrame(doc)[2]/doc.width:1;
}
export function documentClip(doc){
  return documentGeometry.clip(documentFrame(doc));
}
// A resized board retains its authored frame. Both the native crop and
// paste-in-place anchor must use the same half-open output pixel bounds.
export function clipboardWindow(doc,rect,feather=0){
  if(!doc?.frame)return;
  const [x,y,w,h]=doc.frame,density=Math.max(doc.width,doc.height)>editingSide?2:1;
  if(w*density===doc.width&&h*density===doc.height&&Number.isInteger(x*density)&&Number.isInteger(y*density))return;
  const pad=feather>0?(Math.ceil(3*feather*density)+1)/density:0;
  const axis=(start,end,origin,step,size)=>{
    const edge=n=>Math.min(size,Math.max(0,Math.ceil((n-origin)/step-.5)));
    const first=edge(start*editingSide-pad),last=edge(end*editingSide+pad);
    return [first,last-first,(origin+(first+last)*step/2)/editingSide];
  };
  const [left,width,cx]=axis(rect[0],rect[2],x,w/doc.width,doc.width);
  const [top,height,cy]=axis(rect[1],rect[3],y,h/doc.height,doc.height);
  return {crop:[left,top,width,height],center:[cx,cy]};
}
export function resizedDocument(doc,action,patch){
  const mode=action==='resizeImage'?0:action==='cropCanvas'?1:2;
  const {status,frame}=documentGeometry.resize(documentFrame(doc),mode,doc.width,doc.height,patch);
  if(status)throw Error([null,'宽高须为 1 至 8192 的整数像素','裁切框应位于画布内',
    '请选择画布锚点','此方向超出可绘制范围，请调整锚点或扩边尺寸'][status]);
  return {width:patch.width,height:patch.height,frame};
}

export function imageViewGeometry(doc){
  if(!doc.frame&&doc.width===editingSide&&doc.height===editingSide)return undefined;
  return {width:doc.width,height:doc.height,frame:documentFrame(doc)};
}

export function previewDimensions(doc,resolution){
  if(!doc)return [resolution,resolution];
  const [,,w,h]=documentFrame(doc);
  return documentGeometry.preview(doc.width,doc.height,w,h,resolution);
}

export function thumbnailDimensions(doc,limit){
  return documentGeometry.thumbnail(doc?.width??editingSide,doc?.height??editingSide,limit);
}
