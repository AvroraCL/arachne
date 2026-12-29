// A timeline can store one marker per frame. Camera cuts belong to the
// marker, even if its original shot has since been removed from the scene.
export function shiftMarkers(markers,selected,offset,duplicate=false){
  if(!Number.isInteger(offset))throw Error('时间标记只能移动整帧');
  const fixed=[],moved=[];
  for(const mark of markers){
    if(!selected.has(mark.frame)||duplicate)fixed.push(mark);
    if(selected.has(mark.frame))moved.push({...mark,frame:mark.frame+offset});
  }
  if(!moved.length||moved.length!==selected.size)throw Error('时间标记已变化');
  if(fixed.length+moved.length>2048)throw Error('时间标记超过 2048 个');
  const occupied=new Set(fixed.map(m=>m.frame));
  for(const {frame} of moved){
    if(frame<0||frame>100000)throw Error('时间标记超出 0 – 100000 帧');
    if(occupied.has(frame))throw Error('第 '+frame+' 帧已有标记');
  }
  return {markers:fixed.concat(moved).sort((a,b)=>a.frame-b.frame),selection:new Set(moved.map(m=>m.frame))};
}

export function markerName(text){
  const name=text.trim();
  if(!name)throw Error('请输入标记名称');
  if(/[\u0000-\u001f\u007f-\u009f]/.test(name))throw Error('标记名称不能包含控制字符');
  if(new TextEncoder().encode(name).length>1024)throw Error('标记名称过长，请缩短后重试');
  return name;
}

export function selectedColumns(selection,between){
  if(!selection.size||between&&selection.size<2)return null;
  if(!between)return frame=>selection.has(frame);
  const start=Math.min(...selection),end=Math.max(...selection);
  return frame=>frame>=start&&frame<=end;
}
