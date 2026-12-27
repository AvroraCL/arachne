import {studio,categories,keyCommands} from './studio-runtime.mjs';
import {syncSelectMenu} from './paint-select.mjs';

// Only translate registered UI labels. Never run substitutions on document names,
// layer content, user text, saved command IDs or the automation protocol.
const dictionary=new Map(Object.entries({
  '启动图':'Splash image','选择图片':'Choose image','默认海报':'Default poster',
  '建议比例 2∶1，仅保存在本机':'2:1 recommended. Stored locally.',
  '同时关闭开始界面和恢复上次工程后，直接使用首选模板新建工程。':'Turn off both the splash and resume options to start a new project using your preferred template.',
  '浏览':'Browse','文件':'File','编辑':'Edit','渲染':'Render','窗口':'Window','设置':'Preferences',
  '建模':'Modeling','材质':'Material','绘制':'Painting','动画':'Animation','新建工程':'New Project',
  '自定义':'Custom','新建动画合成':'New Composition','打开工程':'Open Project','打开最近的工程':'Open Recent',
  '清空最近记录':'Clear Recent','保存工程':'Save Project','打开工程文件':'Open Project File','更新工程模型':'Update Model',
  '另存为工程':'Save As','工程详情':'Project Details','导入模型':'Import Model','导入图像':'Import Image',
  '战争雷霆':'War Thunder','SVG 轮廓':'SVG Outline','导出':'Export','导出源材质 GLB':'Export Source GLB','导出工程文件 (.arcd)':'Export Project (.arcd)',
  '下载工程文件':'Download Project','查看副本日志':'Copy Log','撤销':'Undo','重做':'Redo','历史记录':'History',
  '剪切选区':'Cut','合并复制':'Copy Merged','原位粘贴':'Paste in Place','快速收藏':'Quick Favorites','搜索命令':'Search Commands',
  '路径追踪出图':'Render Image','相机批量出图':'Render Cameras','渲染结果':'Render Result','后台任务':'Background Jobs',
  '生成 4K 预览':'Generate 4K Preview','烘焙高模法线':'Bake Normals','渲染设置':'Render Settings','自动预览':'Auto Preview',
  '图层':'Layers','属性':'Properties','素材库':'Asset Library','纹理集':'Texture Sets','工作区布局':'Workspace Layout','重置布局':'Reset Layout',
  '跟随智能体':'Follow Agent','继续跟随':'Resume','跟随中':'Following','自动保存':'Auto Save',
  '启动区域':'Startup workspace','上次使用的区域':'Last workspace','界面密度':'Density','紧凑':'Compact','舒适':'Comfortable',
  '动态效果':'Motion','跟随系统':'System','开启':'On','关闭':'Off','保存设置':'Save Preferences','取消':'Cancel','恢复默认':'Reset',
  '笔压':'Pen pressure','直径和不透明度':'Size and opacity','视口画笔压感':'Viewport brush pressure',
  '直径':'Diameter','不透明度':'Opacity','硬度 %':'Hardness %','不透明度 %':'Opacity %','视口绘制':'Paint in viewport',
  '视口画笔直径':'Brush diameter','视口画笔硬度':'Brush hardness','视口画笔不透明度':'Brush opacity',
  '使用设置中的数位笔压力曲线，鼠标不受影响':'Use the tablet curve in Preferences. Mouse strokes stay unchanged.',
  '导入设置':'Import','导出设置':'Export','自动保存正式工程':'Auto-save project','自动保存间隔':'Auto-save interval',
  '历史记录上限':'Undo steps','反转三维视口缩放方向':'Invert viewport zoom','绕选中物体旋转':'Orbit around selection',
  '无小键盘视图快捷键':'Laptop views','全分辨率预览':'Full resolution preview','材质预览停笔等待':'Preview delay',
  '全局':'Global','全部工作区':'All workspaces','默认操作参考':'Default controls','应用常用键位预设':'Apply keymap preset',
  '套用工作环境':'Workspace preset','插画':'Illustration','涂装':'Texturing','清理贴图缓存':'Clear texture cache',
  '检查模型':'Check Model','恢复为副本':'Recover a Copy','清空操作记录':'Clear activity','复制外部工具路径配置':'Copy tool paths',
  '发布渠道':'Channel','更新方式':'Update policy','稳定版':'Stable','预览版':'Preview','手动检查':'Manual',
  '每天检查':'Daily','自动下载，重启更新':'Download and update on restart','检查更新':'Check for updates',
  '导入离线包':'Import offline package','下载源与本机版本':'Sources and installed versions','首选镜像':'Primary mirror',
  '备用镜像':'Fallback mirror','清理下载缓存':'Clear download cache','应用更新策略':'Apply update policy',
  '锁定当前版本，取消待切换更新':'Pin current version and cancel pending updates',
  '调整工作台的间距、动态效果和启动区域。':'Adjust appearance and startup behavior.',
  '英文覆盖设置、主菜单和工作区入口，未翻译的工具保留中文。':'English covers preferences, menus and workspace tabs. Other tools retain Chinese labels.',
  '点击按键后输入组合键，Esc 取消。预设替换当前自定义键位，保存后生效。':'Click a key and press a shortcut. Escape cancels. Applying a preset replaces custom bindings when saved.',
  '启用后可在「快捷键」中设置前视、右视和顶视的组合键。单按数字仍可切换点、边、面。':'Enable front, side and top shortcuts without a numpad.',
  '关闭自动保存后，编辑仍会写入恢复草稿。':'Recovery drafts are kept even with auto-save off.',
  '每个工程可保留 5–1000 步。调低后，下次编辑或查看工程历史时会清除超出的记录，优先保留最近的撤销步骤。':'5–1000 steps. Reducing this clears older steps when editing or opening history.',
  '开启后，二维画布按文档尺寸更新。材质预览在停笔后按所设时间更新 4K 贴图。':'Use the full canvas size and refine textures after the selected delay.',
  '用于新开动画编辑器。已有关键帧保持原来的插值。':'New animation editors use these defaults. Existing keys are preserved.',
  '作为新视口的初始选项。已有布局中单独设置的吸附优先。':'Saved per-viewport snapping takes priority over these defaults.',
  '预算按需使用。显存按系统允许的额度计算，内存紧张时自动缩减缓存。磁盘缓存独立设置，0 为关闭。烘焙线程修改后需重启服务。':'Allocated on demand. GPU percentages use the system allowance. Low memory reduces cache retention. Disk cache is separate (0 disables it). Restart for bake thread changes.',
  '桌面版在文件对话框中优先使用指定文件夹。网页版的文件位置由浏览器管理。缓存和临时子目录位于工作台数据目录下，重启生效，留空使用默认位置。':'Desktop file dialogs use preferred folders where supported. Browser paths are managed by your browser. Cache and temporary subfolders are relative to local data. Restart to apply.',
  '仅控制通过工作台连接的 UI 操作。独立运行的本机命令行由操作系统管理。操作记录仅保留在本次会话中。':'Controls UI connections. Local CLI processes remain under system control. Activity is session-only.',
  '请在「窗口 → 插件管理」中管理扩展。工具路径仅用于生成本机配置，不自动启动程序。':'Manage extensions in Window → Plugin Manager. Tool paths are copied as configuration only.',
  '备份保留正式保存前的工程描述，引用本工程素材，不替代独立工程包。历史容量为软上限，至少保留最近 5 步。':'Backups reference existing project assets. Keep a portable archive too. The history budget keeps at least five steps.',
  '在这里试笔':'Test pressure here','关闭设置':'Close Preferences','退出':'Exit','视图':'View','物体模式':'Object Mode',
  '添加':'Add','选择':'Select','移动':'Move','旋转':'Rotate','缩放':'Scale','画笔':'Brush','橡皮擦':'Eraser',
  '新建':'New','最近的工程':'Recent Projects','更多':'More','返回当前工程':'Return to project','继续上次会话':'Resume last session'
}));
for(const group of categories){
  if(!dictionary.has(group.zh))dictionary.set(group.zh,group.en);
  for(const f of group.fields){
    dictionary.set(f.zh,f.en);
    for(const [,zh,en] of f.choices??[])if(!dictionary.has(zh))dictionary.set(zh,en);
  }
}
for(const [,,zh,en] of keyCommands)if(!dictionary.has(zh))dictionary.set(zh,en.replaceAll('_',' '));

const originals=new WeakMap();
function translate(root,english){
  const iter=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  for(let node=iter.nextNode();node;node=iter.nextNode()){
    const el=node.parentElement;
    if(el.closest('kbd,svg,#file-recent-options,#welcome-recent-items,output,.studio-log,[data-binding],.select-trigger-label,.custom-select-button'))continue;
    const prev=originals.get(node);
    if(prev&&node.data===prev.en)node.data=prev.zh;
    if(!english)continue;
    const name=node.data.trim();
    const en=el.dataset.en??dictionary.get(name);
    if(!en||!name)continue;
    const text=node.data.replace(name,en);originals.set(node,{zh:node.data,en:text});node.data=text;
  }
  for(const el of root.querySelectorAll('select'))syncSelectMenu(el);
}
export function setupLanguage(){
  let current;
  function update(){
    if(current===studio.locale)return;
    const english=studio.locale==='en';
    if(english||current){
      for(const root of document.querySelectorAll('#settings-dialog,.app-menus,.area-switch,#open-settings,#welcome-card,.project-tools'))translate(root,english);
      document.getElementById('settings-search').placeholder=english?'Find a setting or shortcut':'搜索设置或快捷键';
    }
    current=studio.locale;
  }
  update();window.addEventListener('studio-changed',update);
  document.addEventListener('pointerover',e=>{
    const label=e.target.closest?.('[title]');
    if(!label||studio.tips==='auto'&&studio.locale==='zh')return;
    const zh=label.title,mode=studio.tips==='auto'?studio.locale:studio.tips;
    const text=mode==='off'?'':mode==='en'?dictionary.get(zh)??zh:zh;
    if(zh===text)return;
    label.title=text;
    label.addEventListener('pointerleave',()=>{if(label.title===text)label.title=zh;},{once:true});
  },true);
}
