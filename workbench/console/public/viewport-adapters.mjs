// Only reviewed modules in the workbench bundle have access to the render pass.
// Never import a URL, executable or shader supplied by a project or AEP panel.
export const viewportAdapters=Object.freeze([{
  id:'arachne.paint-proof',
  label:'漆面校对',
  fields:[
    {key:'azimuth',label:'太阳方位',min:0,max:360,step:1,unit:'°',value:38},
    {key:'elevation',label:'太阳高度',min:5,max:90,step:1,unit:'°',value:26},
    {key:'intensity',label:'光照强度',min:0,max:8,step:.05,value:3},
    {key:'invertY',label:'反转法线 Y',value:false},
  ],
  async load(context){
    const {createPaintProof}=await import('./viewport-paint-proof.mjs');
    if(!context.signal.aborted)return createPaintProof();
  }
}]);

export function parameters(adapter,values){
  return Object.fromEntries(adapter.fields.map(({key,value,min,max})=>{
    const input=values?.[key];
    if(typeof value==='boolean')return [key,typeof input==='boolean'?input:value];
    return [key,Number.isFinite(input)?Math.max(min,Math.min(max,input)):value];
  }));
}

// Per viewport, with a single owner of the animation clock. An adapter may
// prepare resources asynchronously. Presenting a frame must be synchronous.
export function createViewportAdapters({request,fallback,catalog=viewportAdapters}){
  let current;
  function release(handle){
    try{handle?.dispose?.();}catch(error){console.warn('预览资源回收失败',error);}
  }
  function clear(){
    if(!current)return;
    const previous=current;
    current=undefined;
    previous.lifecycle.abort();
    release(previous.handle);
  }
  function failed(session,error){
    if(session!==current)return;
    clear();
    fallback(error);
  }
  async function prepare(session){
    const {signal}=session.lifecycle;
    try{
      const handle=await session.adapter.load({signal,request:()=>{if(!signal.aborted)request();}});
      if(signal.aborted){release(handle);return;}
      session.handle=handle;
      if(typeof handle?.draw!=='function')throw Error('缺少预览绘制接口');
      request();
    }catch(error){failed(session,error);}
  }
  function select(id,values){
    if(!id){clear();return;}
    const adapter=catalog.find(a=>a.id===id);
    if(!adapter)throw Error('未注册的视口预览');
    const settings=parameters(adapter,values);
    if(current?.adapter===adapter){
      current.settings=settings;
      request();
      return;
    }
    clear();
    current={adapter,settings,lifecycle:new AbortController()};
    void prepare(current);
  }
  function draw(frame){
    const session=current;
    if(!session?.handle)return false;
    try{
      session.handle.draw(frame,session.settings);
      return true;
    }catch(error){
      failed(session,error);
      return false;
    }
  }
  return {select,draw,clear,get id(){return current?.adapter.id;},get ready(){return !!current?.handle;}};
}

const channels={color:'map',metallic:'metalnessMap',roughness:'roughnessMap',normal:'normalMap',
  height:'bumpMap',ao:'aoMap',alpha:'alphaMap',emission:'emissiveMap'};

// Called on demand by a reviewed adapter; texture identity + version are
// sufficient to invalidate an upload even during an uncommitted stroke.
export function viewportChannels(material,original){
  const bindings={};
  for(const [key,prop] of Object.entries(channels)){
    const texture=material[prop];
    if(!texture){bindings[key]={source:'missing'};continue;}
    bindings[key]={texture,version:texture.version,space:texture.colorSpace||'data',
      source:texture===original?.[prop]?'original':'edited'};
    if(key==='normal')bindings[key].scaleY=material.normalScale?.y;
  }
  return bindings;
}

// A panel can choose settings from the host catalog. Never resolve a module
// from a panel message or forward a rendering object over its MessagePort.
export function viewportPreset(message){
  if(message?.type!=='viewport.preset'||Object.getPrototypeOf(message)!==Object.prototype||
     Object.keys(message).some(key=>!['adapter','settings','type'].includes(key)))throw Error('无效的视口预设');
  const {adapter,settings}=message;
  const item=viewportAdapters.find(a=>a.id===adapter);
  if(!item)throw Error('不支持此预览后端');
  if(!settings||Object.getPrototypeOf(settings)!==Object.prototype)throw Error('需要预设参数');
  for(const [key,input] of Object.entries(settings)){
    const spec=item.fields.find(f=>f.key===key);
    if(!spec||(typeof spec.value==='boolean'?typeof input!=='boolean':
       !Number.isFinite(input)||input<spec.min||input>spec.max))throw Error('无效的预设参数');
  }
  return {adapter:item,values:parameters(item,settings)};
}

export function channelMetadata(bindings){
  return Object.fromEntries(Object.entries(bindings).map(([key,{texture,source,space,version,scaleY}])=>
    [key,texture?{source,space,version,scaleY,width:texture.image?.width,height:texture.image?.height}:{source}]));
}
