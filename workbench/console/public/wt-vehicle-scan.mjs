import {inventory,render,width,height,views} from './wt-assist-core.mjs';
import {auditCrop,hardSteps,auditLayer} from './wt-audit.mjs';

// Reuse the projection across alternative, unsaved masks in headless preflight.
export function placementProbe(engine,scene,view,crop=null,selected=scene.parts.filter(p=>p?.active).map(p=>p.id)){
  return render(engine,scene,{kind:4,selected,view,focus:true,shared:false,front:false,probe:true,crop,
    color:'#ffffff',axis:-1,center:50,band:1,count:1});
}

// Six depth passes per stack, shared by all layers. No atlas is written or kept per view.
export async function scanVehicle(engine,regions,jobs,read,emit,detail=null){
  for(const {slot,layers,protectedNames=[]} of jobs){
    if(detail&&detail.slot!==slot)continue;
    let scene,frames,project;
    try{
      scene=inventory(engine,regions,slot,protectedNames);
      project=(view,crop)=>placementProbe(engine,scene,view,crop);
      frames=views.map((_,view)=>detail&&view!==detail.view?null:project(view));
    }catch(e){emit({slot,skip:e.message,total:layers.length});continue;}
    for(const [index,layer] of layers.entries()){
      if(detail&&index!==detail.index)continue;
      const row={slot,index,name:layer.name};
      if(layer.skip){emit({...row,skip:layer.skip});continue;}
      try{
        const gray=await read(layer,scene.size);
        if(gray.length!==scene.size[0]*scene.size[1])throw Error('蒙版尺寸不匹配');
        const steps=hardSteps(gray,...scene.size);
        const rgba=detail?new Uint8ClampedArray(width*height*4):null;
        const original=detail?new Uint8ClampedArray(rgba.length):null;
        let art=null,crop=null;
        if(detail){
          if(layer.color){
            try{art=await read({asset:layer.color,channel:-1},scene.size);}
            catch{ /* Colour is optional. Keep the registered mask available for inspection. */ }
          }
          if(detail.crop||detail.focus){
            crop=detail.crop??auditCrop(width,height,frames[detail.view],gray);
            if(crop)frames[detail.view]=project(detail.view,crop);
          }
        }
        const results=frames.flatMap((frame,view)=>frame?[{view,...auditLayer(width,height,frame,gray,steps,rgba,original,art)}]:[]);
        emit({...row,results,rgba,original,crop,zoom:crop?.[2]??1,color:!!art});
      }catch(e){emit({...row,skip:e.message});}
    }
  }
}
