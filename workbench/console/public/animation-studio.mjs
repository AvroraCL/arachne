import {enhanceSelectMenu} from './paint-select.mjs';
import {audioTracks,rate,soundWindow,soundEdit,cutToFrame} from './animation-audio.mjs';
import {poseKeys,reflected,blendAt,capturePose,applyPose} from './animation-edit.mjs';
import {skinOf,editSkin} from './skin-weights.mjs';
import {addJoint,moveJoint,reparent} from './character-rig.mjs';
import {same} from './animation-session.mjs';

import {toonLook} from './toon-look.mjs';
import {propertyRail} from './property-rail.mjs';

const sections=[
  ['keys','关键帧','keyframe'],['rig','绑定','bone'],['shapes','形态','shapeKeys'],
  ['nla','动作','actionStrip'],['driver','驱动','driver'],['sound','音频','waveform'],
  ['toon','卡通','material'],['io','交换','drawSwapColors']
];
export function mountStudio(ctx,s,inspector,actions,groups,{button,field,select,num,el}){
  const rail=propertyRail(ctx,'动画',sections,key=>visit(key),'motion-tabs');
  const panel=el('div','motion-inspector motion-studio editor-scroll');
  panel.hidden=true;rail.main.append(inspector,actions,panel);
  let selectedRig,selectedSurface;
  let tab='keys',currentBone,currentShape,currentStrip=0,currentDriver=0,brush,oldClip,oldId,oldTarget;
  let currentClip=0,currentAction=0,oldFrame,currentPose=0,oldPreview;
  let packAudio=true;
  // Most rig controls depend only on the selected bone and the clip.
  // Refresh on a seek for animated IK influence or pending local edits.
  let refreshRig=false;
  const edited=()=>{refreshRig=true;};
  panel.addEventListener('input',edited,true);
  panel.addEventListener('change',edited,true);
  const settings={limit:4,threshold:.01,blend:.10,radius:36,value:1,amount:.015,axis:0,normalize:true,smooth:false,mirror:false};
  const closeBrush=()=>{if(brush){brush.close();brush=null;s.preview();}};
  const visit=key=>{
    if(s.posePreview)s.previewPose(null);
    closeBrush();tab=key;s.setBindingEdit(key==='rig');panel.scrollTop=0;
    rail.select(key);
    inspector.hidden=key!=='keys';panel.hidden=!inspector.hidden;
    if(key==='rig'&&s.clip.bones?.length&&s.current.kind!=='bone'){
      const active=s.current.kind==='object'&&s.clip.bones.find(b=>b.object===s.current.target);
      s.select('bone',active?.id||s.clip.bones.find(b=>b.id===currentBone)?.id||s.clip.bones[0].id);
    }
    if(key!=='keys')show();
  };
  visit('keys');
  const tip=text=>panel.append(el('p','motion-tip',text));
  const heading=text=>panel.append(el('h4','',text));
  const row=(...controls)=>{const r=el('div','motion-controls');r.append(...controls);panel.append(r);};
  const act=(text,fn,primary=false)=>button(text,async()=>{
    try{await fn();}catch(e){s.error(e);}
  },primary?'motion-primary':'');
  const pick=(label,options,value,change)=>field(panel,label,select(label,options,value,change));
  const scalar=(label,value,min,max,step,fn)=>field(panel,label,num(label,value,min,max,step,fn));
  const input=(label,value,fn)=>{
    const n=el('input','');n.type='text';n.setAttribute('aria-label',label);n.value=value;
    n.onchange=()=>fn(n.value.trim());field(panel,label,n);return n;
  };
  const view=()=>{const v=s.getView();if(!v)throw Error('请先载入视口');return v;};
  const save=patch=>s.write({...s.clip,...patch});
  function editTrack(kind,id){s.select(kind,id);visit('keys');}
  function weightTools(){
    pick('笔刷模式',[[0,'绘制'],[1,'平滑']],+settings.smooth,v=>settings.smooth=!!+v);
    pick('自动归一化',[[1,'开启'],[0,'关闭']],+settings.normalize,v=>settings.normalize=!!+v);
    pick('左右镜像',[['off','关闭'],[0,'X 轴'],[1,'Y 轴'],[2,'Z 轴']],settings.mirror?settings.axis:'off',v=>{
      settings.mirror=v!=='off';if(settings.mirror)settings.axis=+v;
    });
  }
  function rig(shape){
    const prop=shape?'shapes':'bones',kind=shape?'shape':'bone',word=shape?'形态键':'骨骼';
    const items=s.clip[prop]||[],objects=s.entries('object').filter(([id])=>id!=='*');
    const rigs=s.clip.armatures||[],chosen=items.find(o=>o.id===(shape?currentShape:currentBone));
    const rigId=selectedRig??chosen?.armature??(items.length?items[0].armature||'':rigs[0]?.id||'');
    const arm=rigs.find(a=>a.id===rigId);
    const members=shape?items:items.filter(b=>(b.armature||'')===rigId);
    const active=members.includes(chosen)?chosen:members[0];
    const skins=shape?[]:objects.filter(([id])=>active&&skinOf(active,id));
    const source=skins.some(([id])=>id===settings.mesh)?settings.mesh:active?.object;
    const skin=shape?active:active&&skinOf(active,source);
    const mirrorBone=()=>settings.mirror&&reflected(active,members);
    const remember=id=>{if(shape)currentShape=id;else currentBone=id;};
    if(brush){
      heading(active.name);
      tip(shape?'拖动绘制形态，Shift 擦除。':'在当前姿态上绘制，蓝色权重低，红色高。Shift 擦除，中键旋转。');
      scalar('半径 px',settings.radius,2,300,1,x=>settings.radius=x);
      if(shape)scalar('法线偏移',settings.amount,-10,10,.001,x=>settings.amount=x);
      else scalar('笔刷权重',settings.value,0,1,.01,x=>settings.value=x);
      if(!shape)weightTools();
      row(act('应用笔触',async()=>{
        const other=!shape&&mirrorBone();
        if(!shape&&settings.mirror&&(!other||!skinOf(other,source)))throw Error('请使用 .L / .R 或左、右命名配对骨骼');
        const data=shape?items.map(o=>o===active?{...o,deltas:brush.edits}:o):brush.weights(items,other);
        if(await save({[prop]:data})){closeBrush();show();}
      },true),act('取消绘制',()=>{closeBrush();show();}));
      return;
    }
    if(!objects.length){tip('请选择有网格的工程');return;}
    const updateArm=patch=>save({armatures:rigs.map(a=>a===arm?{...a,...patch}:a)});
    if(!shape){
      const chooseRig=id=>{
        selectedRig=id;
        const b=items.find(o=>(o.armature||'')===id);
        if(b){currentBone=b.id;s.select('bone',b.id);}
        else if(s.current.kind==='bone')s.select('object',objects[0][0]);
        show();
      };
      const choices=rigs.map(a=>[a.id,a.name]);
      if(items.some(b=>!b.armature)||!rigs.length)choices.unshift(['','未分组']);
      pick('骨架',choices,rigId,chooseRig);
      const create=async adopt=>{
        const id=crypto.randomUUID(),name='骨架 '+(rigs.length+1);
        const bones=adopt?items.map(b=>b.armature?b:{...b,armature:id}):items;
        if(await save({armatures:[...rigs,{id,name,collections:[]}],bones}))chooseRig(id);
      };
      row(act('新建骨架',()=>create(false)),...(!arm&&members.length?[act('收纳未分组骨骼',()=>create(true))]:[]),
        ...(arm&&!members.length?[act('删除空骨架',async()=>{
          const rest=rigs.filter(a=>a!==arm);
          if(await save({armatures:rest}))chooseRig(items.length?items[0].armature||'':rest[0]?.id||'');
        })]:[]));
      if(arm)input('骨架名称',arm.name,name=>name&&updateArm({name}));
    }
    let target=s.current.kind==='object'&&s.current.target!=='*'?s.current.target:active?.object||objects[0][0];
    pick('绑定物体',objects,target,id=>target=id);
    row(act('新建'+word,async()=>{
      const id=crypto.randomUUID(),label=objects.find(o=>o[0]===target)[1];
      const item={id,object:target,name:label+' '+word+' '+(items.filter(o=>o.object===target).length+1)};
      if(shape)item.deltas={};
      else Object.assign(item,view().animationBounds(target),{armature:rigId,local:true,chain:0,parent:'',weight:items.some(b=>skinOf(b,target))?0:1,weights:{}});
      remember(id);
      const values=shape?[0]:[0,0,0,0,0,0],track={kind,target:id,keys:[{frame:s.frame,values,interpolation:'smooth'}]};
      if(await save({[prop]:[...items,item],tracks:[...s.clip.tracks,track]}))s.select(kind,id);
    },true));
    if(!active){tip(shape?'新建后在模型上刷出形变，再为影响值插帧。':'骨骼以零件包围盒的长轴为初始方向。');return;}
    const change=patch=>save({[prop]:items.map(o=>o===active?{...o,...patch}:o)});
    const changeSkin=patch=>change(source===active.object?patch:{bindings:{...active.bindings,[source]:{...skin,...patch}}});
    heading(word+'设置');
    pick('当前'+word,members.map(o=>{
      let depth=0,b=o;
      while(b?.parent&&depth<12){depth++;b=members.find(p=>p.id===b.parent);}
      return [o.id,'　'.repeat(depth)+o.name];
    }),active.id,id=>{remember(id);s.select(kind,id);show();});
    input(word+'名称',active.name,name=>name&&change({name}));
    tip('绑定于 '+(objects.find(o=>o[0]===active.object)?.[1]||active.object));
    if(!shape){
      async function append(operation){
        const next=addJoint(s.clip,active,operation,s.frame,settings.axis);
        if(await s.write(next)){s.select('bone',next.bones.at(-1).id);s.setBindingEdit(true);show();}
      }
      row(act(s.bindingEdit?'切换到姿态':'编辑骨架',()=>{
        s.select('bone',active.id);s.setBindingEdit(!s.bindingEdit);show();
      }),act('挤出骨骼',()=>append('extrude')),act('镜像骨骼',()=>append('mirror')));
      if(s.bindingEdit)tip('拖动橙色端点调整骨骼，按 E 从末端继续挤出。');
      else row(act('移动 G',()=>s.transform('translate')),act('旋转 R',()=>s.transform('rotate')),act('插入关键帧',()=>s.save()));
      if(arm){
        const groups=arm.collections||[],group=groups.find(g=>g.id===active.collection);
        const patchGroup=patch=>updateArm({collections:groups.map(c=>c===group?{...c,...patch}:c)});
        pick('骨骼集合',[['','未分组'],...groups.map(g=>[g.id,g.name])],active.collection||'',collection=>change({collection}));
        row(act('新建集合',()=>{
          const id=crypto.randomUUID(),collection={id,name:'集合 '+(groups.length+1)};
          return save({armatures:rigs.map(a=>a===arm?{...a,collections:[...groups,collection]}:a),
            bones:items.map(b=>b===active?{...b,collection:id}:b)});
        }),...(group?[act(group.hidden?'显示集合':'隐藏集合',()=>patchGroup({hidden:!group.hidden})),act('解散集合',()=>save({
          armatures:rigs.map(a=>a===arm?{...a,collections:groups.filter(g=>g!==group)}:a),
          bones:items.map(b=>b.armature===rigId&&b.collection===group.id?{...b,collection:''}:b)
        }))]:[]));
        if(group)input('集合名称',group.name,name=>name&&patchGroup({name}));
      }
      const descendants=new Set([active.id]);
      for(const b of members)if(descendants.has(b.parent))descendants.add(b.id);
      pick('父骨骼',[['','无'],...members.filter(b=>!descendants.has(b.id)).map(o=>[o.id,o.name])],active.parent||'',parent=>save({bones:reparent(items,active.id,parent)}));
      pick('姿态坐标',[[0,'父级轴向'],[1,'骨骼局部']],+!!active.local,v=>change({local:!!+v}));
      if(active.local)scalar('滚转 °',active.roll??0,-360,360,1,roll=>change({roll}));
      for(const [prop,label] of [['head','头部'],['tail','尾部']]){
        const line=el('div','motion-controls');
        active[prop].forEach((v,i)=>{
          const n=num(label+' '+'XYZ'[i],v,-100000,100000,.001,x=>{
            const p=active[prop].slice();p[i]=x;save({bones:moveJoint(items,active.id,prop,p)});
          });
          line.append(n);
        });
        field(panel,label+' XYZ',line);
      }
      const ids=new Set(s.joints.has(active.id)?s.joints:[active.id]);
      const pose=(op,all=false)=>s.write(poseKeys(s.clip,s.frame,op==='key'?s.keyPose():s.pose,all?new Set(members.map(b=>b.id)):ids,op,settings.axis));
      heading('蒙皮与权重');
      pick('权重网格',skins,source,id=>{settings.mesh=id;show();});
      scalar('过渡范围 %',settings.blend*100,1,100,1,x=>settings.blend=x/100);
      row(act('自动分配权重',async()=>{
        if(items.some(b=>!b.weightLocked&&Object.keys(skinOf(b,source)?.weights||{}).length)
          &&!confirm('重新分配该物体未锁定的权重？可撤销。'))return;
        const bones=editSkin(items,source,subset=>view().automaticWeights(subset,source,settings.blend));
        if(await save({bones})){s.setBindingEdit(false);show();}
      },true),act('绘制权重',()=>beginPaint()));
      tip('按骨段距离分配，保留锁定权重。镜像骨骼使用下方的镜像轴。');
      scalar('清理阈值',settings.threshold,0,1,.001,v=>settings.threshold=v);
      scalar('最大影响数',settings.limit,1,256,1,v=>settings.limit=v);
      const targets=objects.filter(([id])=>id!==source);
      let dest=targets[0]?.[0];
      const manage=(action,surface=false)=>{
        if(action==='transfer'&&items.some(b=>skinOf(b,dest))&&!confirm('替换目标网格未锁定的权重？'))return;
        return save({bones:view().manageWeights(items,source,{action,surface,target:dest,threshold:settings.threshold,limit:settings.limit})});
      };
      row(act('清理权重',()=>manage('clean')),act('平滑权重',()=>manage('smooth')),act('限制影响数',()=>manage('limit')));
      if(targets.length){
        pick('传递到',targets,dest,id=>dest=id);
        row(act('按表面传递权重',()=>manage('transfer',true)),act('按最近顶点传递权重',()=>manage('transfer')));
      }
      heading('姿态　已选 '+ids.size);
      tip('在视口点选骨骼，Shift 加选。镜像按左 / 右或 .L / .R 配对。');
      row(act('所选插帧',()=>pose('key'),true),act('全部插帧',()=>pose('key',true)));
      pick('姿态镜像轴',[[0,'X'],[1,'Y'],[2,'Z']],settings.axis,v=>settings.axis=+v);
      row(act('镜像姿态',()=>pose('mirror')),act('重置姿态',()=>pose('reset')));
      heading('姿态资产库');
      const poses=s.clip.poses||[];
      currentPose=Math.min(currentPose,Math.max(0,poses.length-1));
      const asset=poses[currentPose];
      row(act('保存当前姿态',()=>{
        if(s.posePreview)throw Error('请先应用或退出预览');
        const entry=capturePose(s.clip,s.frame,s.pose,'姿态 '+(poses.length+1)+' · 第 '+s.frame+' 帧');
        currentPose=poses.length;
        return save({poses:[...poses,entry]});
      }));
      if(asset){
        pick('姿态资产',poses.map((p,i)=>[i,p.name]),currentPose,v=>{
          currentPose=+v;if(s.posePreview)s.previewPose(poses[currentPose]);show();
        });
        input('姿态名称',asset.name,name=>name&&save({poses:poses.map(p=>p===asset?{...p,name}:p)}));
        row(act(s.posePreview?'退出预览':'预览姿态',()=>s.previewPose(s.posePreview?null:asset)),
          act('应用并插帧',()=>s.write(applyPose(s.clip,s.frame,asset)),true),
          act('删除姿态',()=>save({poses:poses.filter(p=>p!==asset)})));
      }
      heading('反向运动学 (IK)');
      scalar('IK 链长',active.chain||0,0,16,1,chain=>{
        const tracks=s.clip.tracks.slice();
        if(chain&&!tracks.some(o=>o.kind==='ik'&&o.target===active.id))
          tracks.push({kind:'ik',target:active.id,keys:[{frame:s.frame,values:active.tail,interpolation:'linear'}]});
        save({bones:items.map(o=>o===active?{...o,chain}:o),tracks});
      });
      if(active.chain){
        refreshRig=true;
        const mixes=active.mixes||{};
        let mix=blendAt(active,s.frame);
        scalar('IK 影响',mix,0,1,.01,v=>{mix=v;});
        row(act('记录 IK 影响',()=>change({mixes:{...mixes,[s.frame]:mix}})),
          act('应用固定影响',()=>change({mixes:{},blend:mix})));
        tip('0 为 FK，1 为 IK。记录不同帧可平滑切换。固定影响会移除混合关键帧。');
      }
      if(active.chain===2){
        const pole=active.pole||active.head;
        const line=el('div','motion-controls');
        for(const [i,x] of pole.entries())line.append(num('极向目标 '+'XYZ'[i],x,-100000,100000,.001,v=>{
          const p=pole.slice();p[i]=v;change({pole:p});
        }));
        field(panel,'极向目标 XYZ',line);
        const [lo,hi]=active.bend||[0,180];
        scalar('最小弯曲 °',lo,0,hi,.1,v=>change({bend:[v,hi]}));
        scalar('最大弯曲 °',hi,lo,180,.1,v=>change({bend:[lo,v]}));
        row(act('恢复自由弯曲',()=>change({pole:undefined,bend:undefined})));
      }
      row(act('编辑 FK',()=>editTrack('bone',active.id)),...(active.chain?[act('编辑 IK',()=>editTrack('ik',active.id))]:[]));
    }else{
      row(act('编辑形态影响',()=>editTrack(kind,active.id)));
      tip('默认影响为 0。给形态影响插入 0 和 1 两个关键帧，预览从原形到雕刻结果的变化。');
    }
    const data=shape?'deltas':'weights';
    heading((shape?'形态雕刻':'权重绘制')+'　'+Object.keys(skin[data]||{}).length+' 顶点');
    scalar('半径 px',settings.radius,2,300,1,x=>settings.radius=x);
    if(shape)scalar('法线偏移',settings.amount,-10,10,.001,x=>settings.amount=x);
    else scalar('笔刷权重',settings.value,0,1,.01,x=>settings.value=x);
    if(!shape){
      row(act(active.weightLocked?'解锁权重':'锁定权重',()=>change({weightLocked:!active.weightLocked})));
      if(!active.weightLocked){
        scalar('默认权重',skin.weight,0,1,.01,weight=>changeSkin({weight}));
        weightTools();
      }
    }
    function beginPaint(){
      if(!shape&&active.weightLocked)throw Error('请先解锁权重');
      s.stop();s.setBindingEdit(false);
      const v=view();
      // Follow live slider changes without retaining this rig on the shared settings.
      const tools=Object.create(settings);
      tools.error=s.error;
      tools.preview=fn=>fn(items,mirrorBone());
      v.animationTools(null);if(shape)v.animationFrame(null);
      try{brush=v.animationBrush(shape?active:{...active,...skin,object:source},shape,tools);show();}
      catch(e){s.preview();throw e;}
    }
    if(shape)row(act('绘制形态',beginPaint,true),act('清空笔触',()=>change({[data]:{}})));
    else if(!active.weightLocked)row(act('清空笔触',()=>changeSkin({[data]:{}})));
    row(act('删除'+word,async()=>{
      if(!shape&&items.some(b=>b.parent===active.id))throw Error('请先解除子骨骼的父级');
      if(!confirm('删除「'+active.name+'」及关联的动画？'))return;
      const removed=(type,id)=>id===active.id&&(type===kind||!shape&&type==='ik');
      const keep=o=>!removed(o.kind,o.target);
      const poses=shape?s.clip.poses:s.clip.poses?.map(p=>{
        const joints={...p.joints};delete joints[active.id];return {...p,joints};
      }).filter(p=>Object.keys(p.joints).length);
      if(await save({poses,[prop]:items.filter(o=>o!==active),tracks:s.clip.tracks.filter(keep),
        actions:(s.clip.actions||[]).filter(o=>keep(o.track)),strips:(s.clip.strips||[]).filter(o=>keep(o.action)),
        drivers:(s.clip.drivers||[]).filter(o=>keep(o)&&!removed(o.sourceKind,o.source))})){
        s.select('object',active.object);
      }
    }));
  }
  function nla(){
    const list=s.clip.strips||[],t=s.track();
    const library=s.clip.actions||[];
    currentAction=Math.max(0,Math.min(currentAction,library.length-1));
    const entry=library[currentAction];
    heading('动作库');
    if(t)row(act('保存当前轨道为动作',()=>{
      const track=structuredClone(t);delete track.parent;
      currentAction=library.length;
      save({actions:[...library,{name:s.title(t)+' · '+(library.length+1),track}]});
    }));
    if(entry){
      pick('库中动作',library.map((a,i)=>[i,a.name]),currentAction,n=>{currentAction=+n;show();});
      input('动作名称',entry.name,name=>name&&save({actions:library.map(a=>a===entry?{...a,name}:a)}));
      row(act('插入动作',()=>{
        const action=structuredClone(entry.track);
        // Selection can point to a joint before its first track is keyed.
        if(s.current.kind===action.kind&&s.current.target)action.target=s.current.target;
        let tracks=s.clip.tracks;
        if(!tracks.some(x=>same(x,action))){
          // The new base track also drives every frame outside the strip.
          const key={frame:s.frame,interpolation:'linear',values:[...s.initial(action)]};
          tracks=[...tracks,{kind:action.kind,target:action.target,keys:[key]}];
        }
        currentStrip=list.length;
        const length=action.keys.at(-1).frame-action.keys[0].frame+1;
        save({tracks,strips:[...list,{action,name:entry.name,lane:0,start:s.frame,length,repeat:1,influence:1,add:false,muted:false}]});
      },true),act('移除库中动作',()=>save({actions:library.filter(a=>a!==entry)})));
    }
    heading('非线性动画 (NLA)');
    if(t){
      tip('当前轨道　'+s.title(t));
      row(act('从当前轨道创建片段',()=>{
        const action=structuredClone(t);delete action.parent;
        const length=action.keys.at(-1).frame-action.keys[0].frame+1;
        currentStrip=list.length;
        save({strips:[...list,{name:s.title(t)+' · '+(list.length+1),action,start:s.frame,length,repeat:1,influence:1,add:false,muted:false}]});
      },true));
    }else tip('先在摄影表选择已有关键帧的轨道');
    if(!list.length)return;
    currentStrip=Math.min(currentStrip,list.length-1);
    const item=list[currentStrip],patch=p=>save({strips:list.map(o=>o===item?{...o,...p}:o)});
    pick('动作片段',list.map((o,i)=>[i,(o.muted?'○ ':'')+o.name]),currentStrip,n=>{currentStrip=+n;show();});
    input('片段名称',item.name,name=>name&&patch({name}));
    scalar('混合轨道',(item.lane||0)+1,1,32,1,v=>patch({lane:v-1}));
    scalar('淡入帧数',item.fadeIn||0,0,100000,1,fadeIn=>patch({fadeIn}));
    scalar('淡出帧数',item.fadeOut||0,0,100000,1,fadeOut=>patch({fadeOut}));
    scalar('片段起点',item.start,0,100000,1,start=>patch({start}));
    scalar('单次帧数',item.length,1,100001,1,length=>patch({length}));
    scalar('重复次数',item.repeat,1,1000,1,repeat=>patch({repeat}));
    scalar('混合权重',item.influence,0,1,.01,influence=>patch({influence}));
    pick('混合方式',[[0,'替换'],[1,'叠加位移']],+item.add,v=>patch({add:!!+v}));
    row(act(item.muted?'启用片段':'静音片段',()=>patch({muted:!item.muted})),act('复制到当前帧',()=>{
      currentStrip=list.length;save({strips:[...list,{...item,start:s.frame,name:item.name+' 副本'}]});
    }),act('删除片段',()=>save({strips:list.filter(o=>o!==item)})));
    const move=step=>{
      const strips=list.slice();
      strips.splice(currentStrip,1);currentStrip+=step;strips.splice(currentStrip,0,item);
      save({strips});
    };
    if(list.length>1){
      const before=act('上移',()=>move(-1)),after=act('下移',()=>move(1));
      before.disabled=!currentStrip;after.disabled=currentStrip===list.length-1;
      row(before,after);
    }
    tip('从低轨到高轨混合。同轨按列表顺序。高轨淡入时与下方重叠片段交叉过渡。Alt 拖动片段移帧。');
    if(!s.clip.tracks.some(t=>same(t,item.action)))tip('原轨道已移除，片段暂停生效。');
  }
  function drivers(){
    const tracks=s.clip.tracks,list=s.clip.drivers||[];
    if(!tracks.length){tip('先插入关键帧，再设置驱动器。');return;}
    const options=tracks.flatMap((t,j)=>groups[t.kind].map(([label,i])=>[j+'/'+i,s.title(t)+'　'+label]));
    const pickIndex=(kind,target,index)=>tracks.findIndex(t=>t.kind===kind&&t.target===target)+'/'+index;
    const resolve=id=>{const [j,i]=id.split('/').map(Number);return {...tracks[j],index:i};};
    currentDriver=Math.min(currentDriver,list.length);
    const item=list[currentDriver];
    pick('驱动器',[...list.map((o,i)=>[i,(o.muted?'○ ':'')+s.title(o)+'　'+o.expression]),[list.length,'新建驱动器']],currentDriver,v=>{currentDriver=+v;show();});
    let src=item?pickIndex(item.sourceKind,item.source,item.sourceIndex):options[0][0];
    let dst=item?pickIndex(item.kind,item.target,item.index):Math.max(0,tracks.indexOf(s.track()))+'/0';
    let expr=item?.expression||'x';
    pick('输入 x',options,src,v=>src=v);pick('输出通道',options,dst,v=>dst=v);
    input('表达式',expr,v=>expr=v);
    tip('支持 x、frame、time（秒）、pi、sin、cos、abs 和四则运算。例：sin(time * pi) * 30');
    row(act('应用驱动',()=>{
      const from=resolve(src),to=resolve(dst);
      if(!from.kind||!to.kind||to.locked)throw Error('请选择有效输入和未锁定的输出');
      const drivers=list.slice();
      drivers[currentDriver]={kind:to.kind,target:to.target,index:to.index,expression:expr,
        sourceKind:from.kind,source:from.target,sourceIndex:from.index,muted:false};
      save({drivers});
    },true));
    if(item)row(act(item.muted?'启用驱动':'静音驱动',()=>save({drivers:list.map(d=>d===item?{...d,muted:!d.muted}:d)})),
      act('删除驱动',()=>save({drivers:list.filter(d=>d!==item)})));
  }
  function files(text,accept,fn,multiple=false,after){
    const file=el('input','');file.type='file';file.accept=accept;file.hidden=true;file.multiple=multiple;
    file.setAttribute('aria-label',text+'文件');
    file.onchange=async()=>{
      const files=Array.from(file.files);if(!files.length)return;
      file.value='';
      const revision=s.document.revision,id=s.document.id;
      try{
        const result=await fn(files);
        if(result&&s.document.id===id&&s.document.revision===revision){
          if(await save(result))after?.();
        }
        else if(result)throw Error('工程已变化，请重新导入');
      }catch(e){s.error(e);}
    };
    panel.append(file);return act(text,()=>file.click(),true);
  }
  function sound(){
    const tracks=audioTracks(s.clip);
    const update=sounds=>save({audio:undefined,sounds});
    const destination=()=>packAudio?s.document:undefined;
    pick('导入方式',[[1,'随工程保存'],[0,'仅本机缓存']],+packAudio,v=>packAudio=!!+v);
    row(files('载入音频','audio/*',async files=>{
      if(tracks.length+files.length>16)throw Error('最多支持 16 条音轨');
      const sounds=tracks.slice(),start=s.frame,project=destination();
      for(const f of files)sounds.push(await s.audio.load(f,start,{project}));
      return {audio:undefined,sounds};
    },true,()=>s.focusSound(tracks.length)));
    if(tracks.length){
      const currentSound=s.soundIndex;
      const a=tracks[currentSound];
      pick('当前音轨',tracks.map((t,i)=>[i,(i+1)+'　'+t.name]),currentSound,v=>s.focusSound(+v));
      const patch=p=>update(tracks.map(t=>t===a?{...a,...p}:t));
      const trim=soundWindow(a);
      heading(a.name+'　'+(trim.length/rate).toFixed(3)+' s　'+(a.packed?'随工程保存':'仅本机'));
      scalar('音频起点',a.start,-100000,100000,1,start=>patch({start}));
      scalar('音量',a.volume,0,1,.01,volume=>patch({volume}));
      row(act(a.muted?'取消静音':'静音',()=>patch({muted:!a.muted})),act('移除音频',()=>update(tracks.filter(t=>t!==a))));
      const seconds=(label,key,limit)=>scalar(label,trim[key]/rate,0,Math.max(0,limit/rate),.001,value=>{
        try{patch({cut:soundEdit(a,{[key]:Math.round(value*rate)})});}catch(e){s.error(e);}
      });
      seconds('裁去开头 (s)','head',trim.head+trim.length-1);
      seconds('裁去结尾 (s)','tail',trim.tail+trim.length-1);
      seconds('淡入 (s)','fadeIn',trim.length-trim.fadeOut);
      seconds('淡出 (s)','fadeOut',trim.length-trim.fadeIn);
      const enter=act('设为入点',()=>patch(cutToFrame(a,'head',s.frame,s.clip.fps)));
      const exit=act('设为出点',()=>patch(cutToFrame(a,'tail',s.frame,s.clip.fps)));
      const reset=act('重置裁切',()=>patch({cut:undefined}));
      enter.title='裁去当前帧之前的声音';exit.title='保留到当前帧结束';
      reset.title='恢复整段音频并清除淡入淡出，保留音轨起点';reset.disabled=!a.cut;
      row(enter,exit,reset);
      const replace=files('替换音频','audio/*',async([file])=>{
        const t=await s.audio.load(file,a.start,{project:a.packed?s.document:undefined});
        // Relinking a cached track must not silently share it with the project.
        const cut=a.cut&&t.id===a.id?a.cut:undefined;
        return {audio:undefined,sounds:tracks.map(old=>old===a?{...t,volume:a.volume,muted:a.muted,cut}:old)};
      });
      const collect=act(a.packed?'转为仅本机':'收集到工程',async()=>{
        const {id,revision}=s.document;
        const t=await s.audio.changeStorage(s.document,a);
        if(s.document?.id!==id||s.document.revision!==revision)throw Error('工程已变化，请重新选择音轨');
        await patch(t);
      });
      row(collect,replace);
    }
    tip('可多选文件从当前帧开始混音。随工程保存会将原音频写入交付包，分享前请检查。仅本机的音频可手动收集。');
  }
  function clipRanges(){
    const {clips=[],start,end,preview}=s.clip;
    heading('glTF 动画片段');
    currentClip=Math.max(0,Math.min(currentClip,clips.length-1));
    const active=clips[currentClip];
    const add=async()=>{
      const names=new Set(clips.map(c=>c.name));
      let n=clips.length+1;
      while(names.has('Clip '+n))n++;
      const [first,last]=preview||[s.frame,end];
      currentClip=clips.length;
      await save({clips:[...clips,{name:'Clip '+n,start:first,end:last}]});
    };
    if(active){
      pick('当前片段',clips.map((c,i)=>[i,c.name+'　'+c.start+'–'+c.end]),currentClip,v=>{
        currentClip=+v;s.stop();s.seek(clips[currentClip].start);show();
      });
      const update=patch=>save({clips:clips.map(c=>c===active?{...c,...patch}:c)});
      const name=input('片段名称',active.name,value=>{
        if(!value||clips.some(c=>c!==active&&c.name===value)){
          name.value=active.name;s.error(Error('动画片段名称不能为空或重复'));return;
        }
        if(value!==active.name)update({name:value});
      });
      scalar('片段起始帧',active.start,start,active.end,1,v=>update({start:v}));
      scalar('片段结束帧',active.end,active.start,end,1,v=>update({end:v}));
      row(act('播放片段',()=>s.playClip(active)),act('移除片段',()=>save({clips:clips.filter(c=>c!==active)})));
    }
    row(act(preview?'从预览范围添加片段':'从当前帧添加片段',add));
    tip(active?'glTF 将导出 '+clips.length+' 个独立片段。移除片段会保留关键帧。FBX 仍导出整条时间轴。':
      '未分段时导出整条时间轴。添加片段后，glTF 只导出已命名的范围。');
  }
  function exchange(){
    heading('交换物体与骨骼动作');
    row(files('导入动画','.glb,.gltf,.fbx,.bin',async files=>{
      const {readMotion}=await import('./animation-exchange.mjs');
      const result=await readMotion(files,s);
      if(!confirm(result.summary))return;
      return result.patch;
    },true));
    if(s.clip.bones?.length)row(files('动作重定向','.glb,.gltf,.fbx,.bin',async files=>{
      const {readMotion}=await import('./animation-exchange.mjs');
      return readMotion(files,s,true);
    },true));
    const output=(type,full=false)=>async()=>{
      const {writeMotion}=await import('./animation-exchange.mjs');
      const clip=s.clip;
      const blob=await writeMotion(clip,type,full?await view().animationBindData(clip):null);
      const a=el('a','');a.download=(full?'Arachne-rig.':'Arachne-motion.')+type;a.href=URL.createObjectURL(blob);a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),60000);
    };
    row(act('导出 glTF',output('gltf')),act('导出 FBX',output('fbx')));
    tip('按名称匹配变换通道。导入 glTF 时可同时选择配套的 .bin。');
    heading('交付绑定模型');
    row(act('绑定模型 glTF',output('gltf',true),true),act('绑定模型 FBX',output('fbx',true)));
    tip('包含网格、骨架、蒙皮、形态键和逐帧烘焙的动作。材质贴图和音频需单独交付。');
    clipRanges();
  }
  function toon(){
    const look=s.clip.toon??{...toonLook(),enabled:false};
    const set=patch=>save({toon:{...look,...patch}});
    pick('卡通着色',[[1,'开启'],[0,'关闭']],+look.enabled,v=>set({enabled:!!+v}));
    tip('用于材质预览和实时材质动画导出。路径追踪使用原材质。');
    if(!look.enabled)return;
    const slider=(key,title,max=3,min=0,step=.01)=>scalar(title,look[key],min,max,step,v=>set({[key]:v}));
    heading('光影');
    slider('bands','明暗层数',6,2,1);
    slider('lightAngle','主光方向 °',180,-180,1);
    slider('shadow','阴影强度',1);
    slider('outline','描边宽度 px',6);
    slider('distanceFade','远景衰减',1);
    heading('材质');
    const names=[...new Set([...Object.keys(look.materials),...s.getView()?.animationMaterials?.()||[]])].filter(Boolean);
    if(!names.includes(selectedSurface))selectedSurface=names[0];
    if(selectedSurface){
      pick('当前材质',names.map(n=>[n,n]),selectedSurface,n=>{selectedSurface=n;show();});
      const name=selectedSurface;
      const surface=Object.hasOwn(look.materials,name)?look.materials[name]:{role:'standard',width:1};
      const edit=patch=>set({materials:{...look.materials,[name]:{...surface,...patch}}});
      pick('材质类型',[['standard','常规'],['skin','皮肤'],['face','脸部'],['hair','头发'],['eye','眼睛']],surface.role,role=>edit({role}));
      scalar('描边倍率',surface.width,0,8,.05,width=>edit({width}));
    }
    pick('头部骨骼',[['','固定方向'],...(s.clip.bones||[]).map(b=>[b.id,b.name])],look.head,head=>set({head}));
    slider('face','脸部 SDF 阴影',1);
    slider('hair','头发高光');
    slider('eye','眼睛高光');
    slider('rim','边缘光');
    heading('后期合成');
    slider('bloom','辉光');
    slider('aperture','景深强度');
    slider('focus','对焦距离',10000);
    tip('对焦距离为 0 时跟随镜头目标。');
    slider('fringe','色差 px');
    row(act('重置光影和后期',()=>set(toonLook(look.head,look.materials))));
  }
  function show(){
    refreshRig=false;oldFrame=s.frame;
    panel.replaceChildren();
    if(tab==='rig'||tab==='shapes')rig(tab==='shapes');
    if(tab==='nla')nla();
    if(tab==='driver')drivers();
    if(tab==='sound')sound();
    if(tab==='toon')toon();
    if(tab==='io')exchange();
    panel.querySelectorAll('select').forEach(n=>enhanceSelectMenu(n));
  }
  const extrudeKey=e=>{
    if(tab!=='rig'||!s.bindingEdit||brush||s.playing||s.exporting||e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||
      e.code!=='KeyE'||(!e.target.matches('canvas')&&!e.target.closest('.motion-studio button'))||!panel.isConnected||!panel.getClientRects().length)return;
    const b=panel.querySelector('[aria-label="挤出骨骼"]');
    if(b){e.preventDefault();e.stopImmediatePropagation();if(!e.repeat)b.click();}
  };
  window.addEventListener('keydown',extrudeKey,true);
  return {sync(reason){
    if(reason==='sound'){if(tab!=='sound')visit('sound');else show();return;}
    if(oldId!==s.document?.id){oldId=s.document?.id;selectedRig=undefined;currentBone=currentShape=null;currentClip=currentDriver=currentStrip=currentPose=0;}
    const seek=tab==='rig'&&!brush&&!s.playing&&oldFrame!==s.frame;
    if(seek)oldFrame=s.frame;
    if(oldPreview!==s.posePreview||oldClip!==s.clip||oldTarget!==s.current||brush&&(s.playing||s.exporting)||seek&&refreshRig){
      oldPreview=s.posePreview;oldFrame=s.frame;
      closeBrush();oldClip=s.clip;oldTarget=s.current;
      if(['bone','ik'].includes(oldTarget.kind)){
        currentBone=oldTarget.target;selectedRig=s.clip.bones?.find(b=>b.id===currentBone)?.armature??'';
      }
      if(oldTarget.kind==='shape')currentShape=oldTarget.target;
      if(tab!=='keys')show();
    }
  },dispose(){window.removeEventListener('keydown',extrudeKey,true);closeBrush();s.setBindingEdit(false);rail.dispose();}};
}
