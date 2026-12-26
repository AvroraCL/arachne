// Presentation derives only from operation records and their supplied context.
// No lesson-specific object names, authored titles, generated geometry or guessed keys.
import {modelTemplates} from '../../public/model-templates.mjs';
const ACTION={scale:'缩放',translate:'移动',move:'移动',rotate:'旋转',duplicate:'复制',duplicateObjects:'复制','part add':'添加部件','part transform':'变换部件','part material':'设置材质','part resize':'调整尺寸',mesh:'网格编辑',add:'添加部件',create:'创建部件'};
const SHAPE={cube:'立方体',box:'方块',cylinder:'圆柱',sphere:'球体',cone:'圆锥',plane:'平面',torus:'圆环',ring:'带孔圆环',knob:'旋钮',capsule:'胶囊体',prism:'棱柱'};
const LABEL={size:'尺寸',position:'位置',rotation:'旋转',translate:'移动',degrees:'角度',bevel:'圆角',radius:'半径',material:'材质',color:'颜色',metallic:'金属度',roughness:'粗糙度',pivot:'轴心',axis:'轴',value:'参数'};
const STATUS={verified:'真实操作 · 已核验',equivalent:'等效操作 · 非原始键序',candidate:'界面候选 · 未核验',unsupported:'无已核验直接界面映射',unknown:'原生记录 · 界面未核验'};
const format=x=>typeof x==='number'?(Number.isFinite(x)?String(Math.abs(x)<1e-10?0:Number(x.toPrecision(8))):null):typeof x==='string'?x:typeof x==='boolean'?String(x):null;
const present=x=>x!==undefined&&x!==null;
const vector=(v,sep)=>Array.isArray(v)&&v.length&&v.every(x=>format(x)!==null)?v.map(format).join(sep):null;
function line(field,value){
  if(!present(value))return null;
  const label=LABEL[field]??field;
  if(field==='material'&&typeof value==='object'&&!Array.isArray(value)){
    const items=[present(value.name)?format(value.name):null,...['color','metallic','roughness'].map(k=>line(k,value[k]))].filter(Boolean);
    return items.length?'材质 '+items.join(' · '):null;
  }
  const unit=['size','position','translate','bevel','radius'].includes(field)?' m':field==='rotation'||field==='degrees'?'°':'';
  let v=Array.isArray(value)?vector(value,field==='size'?' × ':field==='rotation'?'°, ':', '):format(value);
  if(v===null&&typeof value==='object')v=JSON.stringify(value);
  return v===null?null:label+' '+v+unit;
}
const fields=['size','position','rotation','translate','degrees','bevel','radius','material','color','metallic','roughness','pivot'];
const details=p=>fields.map(f=>line(f,p?.[f])).filter(Boolean);
const validAxis=x=>typeof x==='string'&&/^[XYZ]$/.test(x.toUpperCase())?x.toUpperCase():null;
const idOf=x=>typeof x==='string'||typeof x==='number'?x:x?.id??x?.name??null;
const same=(a,b)=>a===b||(present(a)&&present(b)&&String(a)===String(b));
function objects(v){return Array.isArray(v)?v:Array.isArray(v?.parts)?v.parts:[]}
function resolve(val,states){
  if(!present(val))return null;
  if(Array.isArray(val)){const x=val.map(a=>resolve(a,states)).filter(Boolean);return x.length?x.join('、'):null;}
  const id=idOf(val),match=states.find(p=>same(p.id,id)||same(p.name,id));
  return match?.name??val?.name??(present(id)?String(id):null);
}
function geometryDelta(previous,next,selection){
  const a=objects(previous),b=objects(next),id=idOf(selection);
  const old=a.find(p=>same(id,p.id??p.name)),cur=b.find(p=>same(id,p.id??p.name));
  if(!old||!cur)return [];
  const out=[];
  for(const k of ['size','center','position','rotation']){
    const p=old[k],q=cur[k];
    if(!Array.isArray(p)||!Array.isArray(q)||p.length!==3||q.length!==3||![...p,...q].every(Number.isFinite))continue;
    const changed=q.some((x,i)=>Math.abs(x-p[i])>1e-7);
    if(changed)out.push((k==='center'?'中心':k==='size'&&cur.measurement==='world-aabb'?'世界包围盒尺寸':LABEL[k])+' '+vector(p,k==='size'?' × ':', ')+' → '+vector(q,k==='size'?' × ':', ')+(k==='rotation'?'°':' m'));
  }
  return out;
}
function describe(op){
  const kind=op.kind??op.tool??op.type??null;
  const base=ACTION[kind]??(kind?String(kind):null);
  const axis=validAxis(op.axis),val=format(op.value);
  if(op.duplicate===true || kind==='duplicateObjects'||kind==='duplicate'){
    const description=axis&&val!==null?'复制并沿 '+axis+' 轴移动 '+val+' m':'复制部件';
    return {title:description,lines:axis&&val!==null?[axis+' 轴偏移 '+val+' m']:details(op.parameters??op)};
  }
  if(['scale','translate','move','rotate'].includes(kind)){
    const title=axis?'沿 '+axis+' 轴'+(kind==='rotate'?'旋转':base):base;
    const unit=kind==='scale'?'倍':kind==='rotate'?'°':' m';
    const text=axis&&val!==null?axis+' '+base+' '+val+unit:val!==null?base+' '+val+unit:null;
    return {title,lines:text?[text]:details(op.parameters??op)};
  }
  const params=op.parameters??op.options??{};
  if(kind==='mesh'&&op.request?.operation){
    const native=op.request.operation;
    return {title:'网格编辑 · '+(ACTION[native.type]??native.type??'原生操作'),lines:Object.entries(native).filter(([k])=>k!=='type').map(([k,v])=>line(k,v)).filter(Boolean)};
  }
  return {title:base,lines:details(params)};
}
function statusOf(input){
  const explicit=input.truthStatus;
  if(Object.hasOwn(STATUS,explicit)){
    // A caller declares a verified/equivalent proof only after the evidence
    // contract. It must supply a key sequence; missing proof cannot promote.
    if(explicit==='verified'&&!input.proof&&!input.receipt)return 'unknown';
    if(explicit==='equivalent'&&!Array.isArray(input.keys))return 'unknown';
    return explicit;
  }
  return 'unknown';
}
export function deriveTeaching(input={}){
  const raw=input.operation??input.operations??input.receipt?.request?.body?.operation??[];
  const operations=(Array.isArray(raw)?raw:[raw]).filter(x=>x&&typeof x==='object'&&!x.readOnly);
  const parts=input.parts??operations.flatMap(x=>x.parts??[]);
  const states=[...objects(input.next),...objects(input.previous),...parts];
  const select=input.selection??{};
  const active=select.active??select.activeId??operations.at(-1)?.activeId??operations.at(-1)?.targets??null;
  const source=select.source??select.sourceId??(operations.at(-1)?.duplicate?operations.at(-1)?.sourceId:null);
  const activeLabel=resolve(active,states),sourceLabel=resolve(source,states);
  const status=statusOf(input),keys=['verified','equivalent'].includes(status)&&Array.isArray(input.keys)&&input.keys.every(k=>typeof k==='string')?[...input.keys]:[];
  const descriptions=operations.map(describe);
  let title=descriptions[0]?.title??null;
  if(descriptions.length>1){
    const titles=[...new Set(descriptions.map(x=>x.title).filter(Boolean))];
    title=titles.length===1?titles[0]:titles.join(' / ')||null;
  }
  const addOnly=operations.length>0&&operations.every(o=>['part add','add','create'].includes(o.kind??o.tool??o.type));
  const selected=parts.find(p=>same(p.name,idOf(active))||same(p.id,idOf(active)))??(parts.length===1?parts[0]:null);
  if(addOnly&&selected){
    const p=selected;
    title='添加 '+(SHAPE[p.shape]??p.shape??'部件')+(p.name?' · '+p.name:'');
  }else if(addOnly&&parts.length>1)title='添加 '+parts.length+' 个部件';
  const menuCandidate=addOnly&&selected&&status==='candidate'&&Object.hasOwn(modelTemplates,selected.shape)?['物体模式','添加','网格',modelTemplates[selected.shape]]:null;
  const batchCount=addOnly&&parts.length>1?parts.length:null;
  const partLines=parts.map(p=>({name:p.name??p.id??null,shape:p.shape??null,lines:details(p)}));
  const delta=geometryDelta(input.previous,input.next,active);
  const all=[...descriptions.flatMap(d=>d.lines),...(selected?details(selected):[]),...delta];
  const parameterLines=[...new Set(all)];
  return {title,cue:parameterLines[0]??null,parameterLines,activeLabel,sourceLabel,truthStatus:status,truthLabel:STATUS[status],keys,operations,parts,partLines,menuCandidate,batchCount};
}
