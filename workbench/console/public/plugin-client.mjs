// One catalog for the whole page, shared by the manager and extension points.
const subscribers=new Set();
let catalog,bus,sequence=0;
// CLI lifecycle changes originate outside BroadcastChannel.
globalThis.addEventListener?.('arachne-plugin-catalog',()=>{
  if(subscribers.size)refresh().catch(()=>{});
});
globalThis.addEventListener?.('arachne-extensions',()=>{
  if(subscribers.size)refresh().catch(()=>{});
});
function publish(next){
  catalog=next;
  for(const update of subscribers)update(catalog);
}
async function request(path,body){
  const zip=body instanceof Blob;
  const response=await fetch('/api/plugins'+path,{cache:'no-store',...(body===undefined?{}:{
    method:'POST',headers:{'Content-Type':zip?'application/zip':'application/json'},
    body:zip?body:JSON.stringify(body)
  })});
  const result=await response.json();
  if(!response.ok)throw Object.assign(Error(result.error||'插件请求失败'),{code:result.code,status:response.status});
  return result;
}
export async function refresh(){
  const turn=++sequence;
  const next=await request('');
  if(turn!==sequence)return;
  if(!Array.isArray(next.plugins))throw Error('插件目录无效');
  publish(next);
}
export function observe(update,error){
  subscribers.add(update);
  if(!bus&&typeof BroadcastChannel!=='undefined'){
    bus=new BroadcastChannel('arachne-plugin-catalog');
    bus.onmessage=()=>refresh().catch(error);
  }
  if(catalog)update(catalog);else if(subscribers.size===1)refresh().catch(error);
  return ()=>subscribers.delete(update);
}
export async function manage(action,plugin){
  const installed=action==='install';
  const result=await request(installed?'/install':'/'+plugin.id+'/'+action,installed?plugin:{hash:plugin.hash});
  // The mutation has committed. Drop stale reads and revoke disabled actions
  // immediately even if the following catalog refresh loses its connection.
  sequence++;
  bus?.postMessage('refresh');
  const plugins=(catalog?.plugins??[]).filter(p=>p.id!==result.id);
  if(action!=='uninstall')plugins.push(result);
  publish({...catalog,plugins});
  try{await refresh();return result;}
  catch{return {...result,refreshFailed:true};}
}
export const entryUrl=p=>'/api/plugins/'+encodeURIComponent(p.id)+'/entry.mjs?v='+encodeURIComponent(p.hash);
