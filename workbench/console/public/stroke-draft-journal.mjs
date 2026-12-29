export const unavailableStrokeJournal='此窗口无法写入恢复草稿。请保留窗口并重试保存。';

export function createStrokeDraftJournal(key){
  let unavailable=false;
  const encodedOperations=new WeakMap();
  function encode({target,expected,pending,material}){
    const entries=pending.map(({operation,requestId,attempted})=>{
      // The queue only journals submitted operations. Their coordinates stay
      // fixed while the request's attempted flag and expected revision change.
      let content=encodedOperations.get(operation);
      if(content===undefined){
        content=JSON.stringify(operation);
        encodedOperations.set(operation,content);
      }
      return `{"operation":${content},"requestId":${JSON.stringify(requestId)},"attempted":${attempted}}`;
    });
    const slot=material===undefined?'':`,"material":${JSON.stringify(material)}`;
    return `{"target":${JSON.stringify(target)},"expected":${expected},"pending":[${entries.join(',')}]${slot}}`;
  }
  return {
    read(id){try{return JSON.parse(sessionStorage.getItem(key(id)));}catch{return null;}},
    write(id,draft){
      if(!id)return;
      try{
        if(draft)sessionStorage.setItem(key(id),encode(draft));
        else sessionStorage.removeItem(key(id));
        unavailable=false;
      }catch{unavailable=!!draft;}
    },
    get unavailable(){return unavailable;}
  };
}
