// A single pull-based native tick serves every dirty viewport. Never poll
// an idle window or queue another native request while one is outstanding.
export function createViewportClock(host){
  const pending=new Set();
  let flight=null,retryAt=0;
  const now=()=>host.performance.now();
  function browser(ticket){
    ticket.frame=host.requestAnimationFrame(ticket.draw);
  }
  function finish(token,hz){
    if(token!==flight)return;
    flight=null;
    host.clearTimeout(token.timer);
    const native=Number.isFinite(hz)&&hz>60&&!host.document.hidden;
    if(!native)retryAt=now()+2000;
    const batch=[...pending],time=now();
    pending.clear();
    for(const ticket of batch){
      if(ticket.cancelled)continue;
      if(!native){browser(ticket);continue;}
      try{ticket.draw(time);}catch(error){host.reportError(error);}
    }
  }
  function request(draw,interactive){
    const ticket={draw,frame:null,cancelled:false};
    const bridge=interactive&&host.webkit?.messageHandlers?.arachneViewportFrame;
    if(!bridge||host.document.hidden||now()<retryAt){
      browser(ticket);
      return ticket;
    }
    pending.add(ticket);
    if(!flight){
      const token=flight={};
      token.timer=host.setTimeout(()=>finish(token,0),40);
      try{
        Promise.resolve(bridge.postMessage(null)).then(hz=>finish(token,hz),()=>finish(token,0));
      }catch{finish(token,0);}
    }
    return ticket;
  }
  function cancel(ticket){
    ticket.cancelled=true;
    pending.delete(ticket);
    if(ticket.frame!==null)host.cancelAnimationFrame(ticket.frame);
  }
  return {request,cancel};
}
export const viewportClock=createViewportClock(globalThis);
