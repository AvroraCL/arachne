// The short press selects a tool. Releasing a held key restores the original
// tool, but never switch the brush profile in the middle of a captured stroke.
export function drawingShortcuts({signal,snapshot,restore,busy,painter}){
  let digits,held;
  function number(event){
    const match=/^(?:Digit|Numpad)([0-9])$/.exec(event.code);
    if(!match||event.ctrlKey||event.metaKey||event.altKey){digits=null;return false;}
    if(event.repeat)return true;
    const key=event.shiftKey?'flow':'opacity',digit=Number(match[1]);
    const pair=digits?.key===key&&event.timeStamp-digits.time<650;
    const percent=pair?digits.value*10+digit:digit*10;
    digits=pair?null:{key,value:digit,time:event.timeStamp};
    painter.setSettings({...painter.getSettings(),[key]:(percent||100)/100});
    return true;
  }
  function finish(){
    if(!held?.released||busy())return;
    const previous=held.before,active=held.after;
    held=null;
    if(snapshot().token===active)restore(previous);
  }
  function release(event){
    if(!held||event&&event.code!==held.code)return;
    if(event&&event.timeStamp-held.time<300){held=null;return;}
    held.released=true;
    finish();
  }
  window.addEventListener('keyup',release,{capture:true,signal});
  window.addEventListener('blur',()=>release(),{signal});
  for(const name of ['pointerup','pointercancel','lostpointercapture'])
    window.addEventListener(name,()=>{if(held?.released)queueMicrotask(finish);},{capture:true,signal});
  return {number,finish,reset(){held=digits=null;},
    begin(event,before){
      const after=snapshot().token;
      held=after!==before.token?{before,after,code:event.code,time:event.timeStamp}:null;
    }};
}
