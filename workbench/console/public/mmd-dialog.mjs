import {soundtrack} from './animation-audio.mjs';

export async function showMmd(openProject){
  const dialog=document.createElement('dialog');
  dialog.className='paint-form-dialog';
  dialog.id='mmd-import';
  dialog.innerHTML=`<form>
    <header><h2>导入 MMD 工程</h2><button type="button" aria-label="关闭">×</button></header>
    <fieldset class="paint-form-content">
      <label>模型 <input type="file" name="model" required accept=".pmx"></label>
      <label>模型贴图 <input type="file" name="textures" multiple accept=".bmp,.png,.jpg,.jpeg,.tga,.sph,.spa"></label>
      <label>或选模型目录 <input type="file" name="textureFolder" multiple webkitdirectory></label>
      <small>不同文件夹有同名贴图时，选择 PMX 所在目录。将导入目录及子目录中的全部支持格式贴图。</small>
      <label>动作或姿态 <input type="file" name="motion" accept=".vmd,.vpd"></label>
      <label>独立镜头 <input type="file" name="camera" accept=".vmd"></label>
      <label>配乐 <input type="file" name="music" accept="audio/*"></label>
      <label><span><input type="checkbox" name="pack" checked> 配乐随工程保存</span></label>
      <label>帧数（留空全部）<input type="number" name="frames" min="1" max="100000" placeholder="全部"></label>
      <label><span><input type="checkbox" name="physics" checked> 烘焙刚体和关节动画</span></label>
      <small>支持 SPH、SPA 和脸部阴影图 face.sdf.png。按 30 fps 导入。配乐从第一帧开始。取消勾选后音频仅缓存在本机。</small>
    </fieldset>
    <footer class="paint-form-footer"><span role="alert"></span><button class="primary">新建工程</button></footer>
  </form>`;
  const form=dialog.querySelector('form'),fields=form.elements,fieldset=form.querySelector('fieldset');
  const status=form.querySelector('[role=alert]'),submit=form.querySelector('.primary'),close=form.querySelector('header button');
  let pending=false,created=false;
  fields.textures.onchange=()=>{if(fields.textures.files.length)fields.textureFolder.value='';};
  fields.textureFolder.onchange=()=>{if(fields.textureFolder.files.length)fields.textures.value='';};
  close.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(pending)e.preventDefault();};
  form.onsubmit=async event=>{
    event.preventDefault();
    if(pending)return;
    if(created){dialog.close();return;}
    pending=close.disabled=fieldset.disabled=submit.disabled=true;
    try{
      const data=new FormData(),query=new URLSearchParams({physics:fields.physics.checked?'1':'0'});
      const motion=fields.motion.files[0],camera=fields.camera.files[0],music=fields.music.files[0];
      if(fields.frames.value)query.set('frames',fields.frames.value);
      data.append('model',fields.model.files[0]);
      if(motion)data.append(/\.vpd$/i.test(motion.name)?'pose':'motion',motion);
      if(camera)data.append('camera',camera);
      if(fields.textureFolder.files.length){
        let count=0;
        for(const f of fields.textureFolder.files){
          if(!/\.(bmp|png|jpe?g|tga|sph|spa)$/i.test(f.name))continue;
          if(++count>2048)throw Error('目录中贴图超过 2048 张，请单独选择需要的贴图');
          const relative=f.webkitRelativePath;
          data.append('attachment',f,relative.slice(relative.indexOf('/')+1)||f.name);
        }
        if(!count)throw Error('目录中没有支持的贴图');
      }else for(const f of fields.textures.files)data.append('attachment',f);
      if(music){
        status.textContent='正在读取配乐…';
        const player=soundtrack();
        try{
          const pack=fields.pack.checked;
          const track=await player.load(music,1,{embedded:pack});
          data.append('sound',new Blob([JSON.stringify(track)]),'sound.json');
          if(pack)data.append('audio',music,'audio.bin');
        }finally{player.dispose();}
      }
      status.textContent=fields.physics.checked?'正在导入并烘焙物理…':'正在导入…';
      const response=await fetch('/api/projects/mmd?'+query,{method:'POST',body:data,headers:{'X-Arachne-MMD':'1'}});
      const {id,error,report:r}=await response.json();
      if(!response.ok)throw Error(error||'导入失败');
      created=true;
      fieldset.hidden=true;fieldset.style.display='none';submit.textContent='完成';
      status.textContent='正在打开动画工作区…';
      await openProject(id);
      const info=[r.bones+' 根骨骼，'+r.morphs+' 个表情，'+r.frames+' 帧'];
      if(r.physics)info.push('已烘焙 '+r.rigidBodies+' 个刚体、'+r.joints+' 个关节');
      if(r.aliasedBones)info.push('按别名匹配 '+r.aliasedBones+' 根骨骼');
      if(r.ignoredNeutralBones)info.push('跳过 '+r.ignoredNeutralBones+' 条无位移和旋转的未匹配轨道');
      if(r.unmatchedBones){
        const names=r.unmatchedBoneNames?.slice(0,5).join('、');
        info.push(r.unmatchedBones+' 条动作轨道未匹配'+(names?'（'+names+(r.unmatchedBones>5?' 等':'')+'）':''));
      }
      if(r.approximateSkinning)info.push('SDEF / QDEF 已转线性蒙皮');
      if(r.unsupportedMorphs)info.push(r.unsupportedMorphs+' 个材质或 UV 变形未转换');
      if(r.missingTextures.length)info.push('缺少贴图 '+r.missingTextures.slice(0,4).join('、'));
      status.textContent=info.join('。');
    }catch(e){status.textContent=(created?'工程已保存，请从最近工程打开。':'')+e.message;}
    finally{pending=close.disabled=fieldset.disabled=submit.disabled=false;}
  };
  document.body.append(dialog);
  dialog.showModal();
  await new Promise(resolve=>dialog.onclose=resolve);
  dialog.remove();
}
