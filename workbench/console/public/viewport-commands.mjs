import {normalizeSceneCollections,collectionSubtreeIds} from './scene-collections.mjs';

// Temporary viewport commands share the editor's visibility hierarchy and camera.
// Resolve the entire batch before dispatch. Never silently drop a stale ID.
const selection=['select','add','remove','toggle'];
const globalActions=['status','all','invert','clear','show-all','exit-local'];
const actions=new Set([...selection,...globalActions,'list','hide','show','hide-unselected','isolate','frame']);
const fields=new Set(['action','area','ids','names','material','collection','match','selected','visible','limit','offset','model','revision','dryRun']);
const string=v=>typeof v==='string'&&v.trim()&&v.length<=1024;
const integer=v=>Number.isSafeInteger(v)&&v>=0;
const hasFilter=v=>v.ids||v.names||v.match||v.material||v.collection||v.selected||v.visible;
export const viewportReadOnly=v=>v?.action==='status'||v?.action==='list'||v?.dryRun===true;

export function validateViewport(v){
  if(!actions.has(v?.action))throw Error('未知视口命令');
  for(const [key,x] of Object.entries(v)){
    if(!fields.has(key))throw Error('未知视口参数 '+key);
    if(key==='ids'||key==='names'){
      if(!Array.isArray(x)||!x.length||!x.every(key==='ids'?Number.isSafeInteger:string))throw Error('无效物体清单 '+key);
    }else if(['visible','selected','dryRun'].includes(key)){
      if(typeof x!=='boolean')throw Error('需要布尔值 '+key);
    }else if(['limit','offset','revision'].includes(key)){
      if(!integer(x)||key==='limit'&&(x<1||x>500))throw Error('无效参数 '+key+'，每页允许 1–500 个物体');
    }else if(!string(x))throw Error('参数不能为空 '+key);
  }
  if(v.action!=='list'&&(v.limit!=null||v.offset!=null))throw Error('仅 list 支持分页');
  if(globalActions.includes(v.action)&&hasFilter(v))throw Error(v.action+' 不接受物体筛选条件');
  if([...selection,'show'].includes(v.action)&&!hasFilter(v))throw Error('请指定物体 ID、名称或筛选条件');
}

export function resolveViewportTargets(rows,v,sceneCollections){
  const {collections,members}=normalizeSceneCollections(sceneCollections);
  const groups=new Map(collections.map(c=>[c.id,c.name]));
  let allowed;
  if(v.collection){
    const matches=collections.filter(c=>c.id===v.collection||c.name===v.collection);
    if(matches.length!==1)throw Error(matches.length?'合集重名，请使用合集 ID':'找不到合集 '+v.collection);
    allowed=collectionSubtreeIds(collections,matches[0].id);
  }
  const collectionOf=row=>Object.hasOwn(members,row.source)?members[row.source]:null;
  const byId=new Map(rows.map(r=>[r.id,r])),ids=new Set(v.ids);
  for(const id of ids)if(!byId.has(id))throw Error('找不到物体 ID '+id+'，请运行 viewport list');
  if(v.names){
    const names=new Map();
    for(const row of rows)for(const name of new Set([row.name,row.source])){
      if(!names.has(name))names.set(name,row.id);
      else names.set(name,null);
    }
    for(const name of v.names){
      if(!names.has(name))throw Error('找不到物体 '+name);
      if(names.get(name)===null)throw Error('物体重名，请使用 --ids 指定 '+name);
      ids.add(names.get(name));
    }
  }
  const term=v.match?.toLowerCase();
  const targets=(ids.size?[...ids].map(id=>byId.get(id)):rows).filter(row=>
    (!allowed||allowed.has(collectionOf(row)))&&
    (!term||row.name.toLowerCase().includes(term)||row.source.toLowerCase().includes(term))&&
    (!v.material||row.materials.includes(v.material))&&(!v.visible||row.visibility==='visible')&&
    (!v.selected||row.selected));
  if(v.action==='list')return targets.map(row=>{
    const collectionId=collectionOf(row);
    return collectionId?{...row,collectionId,collection:groups.get(collectionId)}:row;
  });
  if(globalActions.includes(v.action)){
    if(v.action==='all'||v.action==='invert')return rows.filter(r=>r.visibility==='visible'&&r.selectable);
    if(v.action==='clear')return rows.filter(r=>r.selected);
    return [];
  }
  const batch=hasFilter(v)?targets:rows.filter(r=>r.selected);
  if(!batch.length)throw Error('未匹配到物体，请查看 viewport list 或先选择物体');
  for(const row of batch){
    if(row.visibility==='excluded')throw Error('物体所在集合已排除，ID '+row.id);
    if(v.action==='show')continue;
    if(row.visibility!=='visible'&&!(v.action==='isolate'&&row.visibility==='outside'&&!row.hidden))
      throw Error('物体不可见，ID '+row.id+'，请先 show 或 exit-local');
    if(!row.selectable&&(selection.includes(v.action)||['isolate','hide-unselected'].includes(v.action)))
      throw Error('物体锁定不可选，ID '+row.id);
  }
  return batch;
}

export function runViewport(areas,doc,v,issue=()=>{}){
  validateViewport(v);
  if(v.revision!=null&&v.revision!==doc.revision)throw Error('工程修订不符，当前为 '+doc.revision);
  const views=areas.editors().filter(e=>e.viewportInfo).map(editor=>({editor,info:editor.viewportInfo()}))
    .filter(({info})=>info.visible);
  const meta={passed:true,project:doc.id,revision:doc.revision,workspace:areas.name};
  if(v.action==='status'&&!v.area&&!v.model)return {...meta,views:views.map(({info})=>info)};
  const matches=v.area?views.filter(({info})=>info.area===v.area):views;
  if(!matches.length)throw Error('找不到可见三维视口，请切至建模工作区并用 viewport status 核对 --area');
  if(matches.length>1)throw Error('有多个视口，请用 --area 指定 '+matches.map(m=>m.info.area).join('、'));
  const [{editor,info}]=matches;
  if(v.model&&info.model!==v.model)throw Error('模型指纹不符，请重新读取物体列表');
  if(v.action==='status')return {...meta,views:[info]};
  if(!info.ready)throw Error('请等待当前工程的三维模型加载完成');
  if(info.mode!=='object')throw Error('请先切换到建模工作区的物体模式');
  const batch=resolveViewportTargets(editor.viewportRows(),v,doc.paint?.sceneCollections);
  if(v.action==='list'){
    const start=v.offset??0,end=start+(v.limit??200);
    return {...meta,...info,matched:batch.length,offset:start,nextOffset:end<batch.length?end:null,objects:batch.slice(start,end)};
  }
  const ids=batch.map(row=>row.id);
  editor.checkViewport(v.action);
  if(v.dryRun)return {...meta,...info,dryRun:true,targets:ids};
  issue();
  editor.applyViewport(v.action,ids);
  return {...meta,...editor.viewportInfo(),targets:ids};
}
