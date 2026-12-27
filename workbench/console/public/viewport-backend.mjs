// Only reviewed modules can enter the renderer. The AEP declaration is a
// feature switch, never a module path, shader, URL or callback.
const adapters=[
  {id:'surface-light',label:'材质测光',load:()=>import('./viewport-surface-light.mjs')}
];

export function previewProviders(extensions){
  const providers=[];
  for(const {id,digest,enabled,manifest} of extensions){
    if(!enabled||!digest||manifest?.api!==1||!manifest.permissions?.includes('material.read'))continue;
    for(const adapter of adapters){
      if(!manifest.commands?.some(c=>c.kind==='inspect'&&c.id==='viewport-'+adapter.id))continue;
      providers.push({adapter,id,digest});
    }
  }
  return providers;
}

export function sameProvider(a,b){
  return !!a&&!!b&&a.id===b.id&&a.digest===b.digest&&a.adapter===b.adapter;
}

// Revision identifies the composite, version identifies in-place texture edits.
// These borrowed objects stay on the host side of the AEP boundary.
export function previewChannels(material,paint,revision){
  function channel(key,component,space='linear',packed){
    // A packed scalar texture can exist even if only its AO channel is in use.
    const absent=packed&&paint?.[key]===material[key]&&paint?.enabled&&!paint.enabled.has(packed);
    const texture=absent?null:material[key]??null;
    const origin=!texture?'missing':paint?.[key]===texture?'edited':'source';
    return {origin,texture,component,space,version:texture?.version,revision:origin==='edited'?revision:null};
  }
  return {
    color:channel('map','rgb','srgb'),
    normal:{...channel('normalMap','rgb'),y:material.normalScale?.y<0?-1:1},
    roughness:channel('roughnessMap','g','linear','roughness'),
    metallic:channel('metalnessMap','b','linear','metallic')
  };
}

// Every viewport owns one slot. Import is asynchronous, drawing is synchronous.
// A late import can never create a renderer for a replaced project or provider.
export function createViewportBackend({request,failed}){
  let current;
  function clear(){
    const old=current;
    current=null;
    old?.instance?.dispose();
  }
  function fail(slot,error){
    if(slot!==current)return;
    clear();
    failed(error);
  }
  function select(provider){
    if(sameProvider(current?.provider,provider))return;
    clear();
    if(!provider)return;
    const slot=current={provider};
    provider.adapter.load().then(module=>{
      if(current!==slot)return;
      slot.instance=module.create();
      request();
    }).catch(error=>fail(slot,error));
  }
  function draw(frame){
    const slot=current;
    if(!slot?.instance)return false;
    try{
      slot.instance.draw(frame);
      return true;
    }catch(error){
      fail(slot,error);
      return false;
    }
  }
  return {select,draw,clear,get active(){return !!current},get ready(){return !!current?.instance}};
}
