// The editor owns the gesture and its commit. No pointer listeners, path
// allocation or script imports in ordinary sessions.
export let recordedGesture=null;
export let playingGestures=false;
export function setGesturePlayback(active){playingGestures=active;}
export function listenGestures(callback,signal){
  recordedGesture=callback;
  signal.addEventListener('abort',()=>{if(recordedGesture===callback)recordedGesture=null;},{once:true});
}

// A confirmed modal can still be awaiting the authoritative native response
// while stop arrives. Keep successful discrete actions within their own session.
const pendingRecordings=new Map();
export function trackRecordedAction(task){
  const owner=recordedGesture;if(!owner)return;
  let tasks=pendingRecordings.get(owner);
  if(!tasks){tasks=new Set();pendingRecordings.set(owner,tasks);}
  tasks.add(task);
  const done=()=>{tasks.delete(task);if(!tasks.size)pendingRecordings.delete(owner);};
  void task.then(done,done);
}
export async function settleRecordedActions(signal){
  const owner=recordedGesture;
  // The callback identity prevents late responses from leaking to a new session.
  for(;;){
    signal.throwIfAborted();
    const tasks=pendingRecordings.get(owner);if(!tasks?.size)return;
    let abort;
    try{
      await Promise.race([Promise.allSettled([...tasks]),new Promise((_,reject)=>{
        abort=()=>reject(signal.reason);signal.addEventListener('abort',abort,{once:true});
      })]);
    }finally{signal.removeEventListener('abort',abort);}
  }
}
const bindings=new WeakMap();
export function bindGesture(face,id,run){
  face.dataset.flow=id;
  bindings.set(face,run);
}
export const gestureFor=face=>bindings.get(face);

// Keep the first and last transform exactly. Thin only intermediate preview
// matrices on long drags. The final transform is always committed once.
export function traceTransform(owner,initial,values){
  if(!recordedGesture)return;
  const now=performance.now();
  owner.recording??={start:now,path:[[0,...initial]]};
  const {start,path}=owner.recording;
  if(path.length>=512)path.splice(1,511,...path.slice(1).filter((_,i)=>i%2));
  path.push([Math.round(now-start),...values]);
}
