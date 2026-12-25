# 接口验证计划、用例与实测记录

**ARA-VV-001　修订 1.0　2026-12-24　公开评审稿**

基准为 [Arachne 0.4.0 · f5f94a6f](https://github.com/AvroraCL/arachne/commit/f5f94a6f4ed64bb1efff66158b6766100438b8c5)。以下为 [#46 作者提供的验证记录](https://github.com/AvroraCL/arachne/pull/46)，仅覆盖该提交及所列测试环境。面向[接口需求](requirements.zh-CN.md)及[设计和追踪表](design.zh-CN.md#4-需求的可追踪性)，不作为全产品合格性报告。

**本轮结论。** 对下列接口场景按隔离环境复测通过。常规 Node 测试 181 项，Camo 专项 4 项，MCP Python 测试 7 项，HTTP 脚本 34 项检查，以及 4 个独立集成脚本。各组覆盖有交叉，不合并为需求覆盖率。第 4 节保留失败与后续补证范围。

## 1 验证计划

**目标。** 确认宿主和调用端对字段、修订、授权、回执终态、持久化和文件验证的理解一致。优先覆盖错误写入、重复提交、失效授权与误交付风险。检查顺序为构建与环境核对、接口级测试、独立实例集成、输出和偏差复核。

**条件。** Windows x64，系统内部版本 26300，Node.js 24.24.0，npm 11.6.2，Cargo 1.100.1，Python 3.12.7，MCP 1.29.0，Pillow 13.0.0，Edge 159.0.4402.78，Camo Translator CLI 0.6.0。服务使用回环临时端口和隔离数据目录。样本包括新建平面、立方体、[M-01](../../examples/m01/M-01.arcd)、合成色块、临时插件和测试发行包。无须连接真实模型提供方。

**判定。** 对照第 3 节逐项核对响应与后续可见状态。自动断言脚本必须正常退出且目标用例未被跳过。未完成、受理、模拟、静态检查分别标明。结果不符时保留实际值与环境，复核前置条件，再重新执行受影响用例。工程和安装状态只在测试目录内修改。

## 2 准备与复现

从指定提交检出干净副本。依照[开发说明](../development.zh-CN.md)准备编译器。依赖按锁文件安装，构建原生工具。以下为可重放的 PowerShell 命令，命令中的标准工具名可替换为本机绝对路径。

```powershell
npm --prefix workbench/console ci --ignore-scripts --no-audit --no-fund
cargo run --locked --manifest-path workbench/console/native-paint/build-tools/Cargo.toml -- native
Set-Location workbench/console
```

### 2.1 常规测试 U 和 Camo 专项 C

U 组在未设置 `ARACHNE_CAMO_PYTHON`、`ARACHNE_CAMO_CLI`、`ARACHNE_CAMO_SETTINGS` 的独立进程内运行。不要让可选适配器配置改变普通工作台测试的前提。

```powershell
$names = @(
  'agent-bridge', 'agent-events', 'agent-http', 'agent-loop',
  'agent-providers', 'animation-composition', 'chromove-wt-plan', 'cli-activity',
  'extension-design', 'extensions', 'file-upload', 'job-recovery',
  'paint-delivery-jobs', 'plugin-agent', 'plugin-model-guard', 'plugin-news',
  'plugin-runtime', 'plugins', 'project-storage-frame', 'project-transaction',
  'service-owner', 'update', 'wt-fleet'
)
$cases = $names | ForEach-Object { "tests/$_.test.mjs" }
node --test --test-concurrency=3 --test-reporter=tap @cases
```

C 组在另一进程中为 `ARACHNE_CAMO_PYTHON` 和 `ARACHNE_CAMO_CLI` 分别指定含 Pillow 的 Python 及 0.6.x CLI 的绝对路径。测试自己创建临时配置和素材。若显示 SKIP，应补齐依赖后再次执行。

```powershell
node --test --test-reporter=tap tests/camo-agent.test.mjs
```

### 2.2 真实调用链 I 和网关 M

在 `workbench/console` 中执行。`ARACHNE_BROWSER` 指向兼容浏览器，`ARACHNE_NODE` 为 Node 绝对路径。Python 环境提供 Pillow 和 MCP SDK。AEP 脚本未传 `--browser`，实际验证含后台渲染和 CLI，不含该参数启用的插件管理面板场景。

```powershell
node tests/plugin-cli-integration.mjs
node tests/extensions-integration.mjs
node tests/cli-follow-integration.mjs
node tests/cli-delivery-integration.mjs
Set-Location ../../examples/agent
python -X utf8 -m unittest -v test_compact test_plugin_mcp
```

| 记录 | 执行入口 | 实际结果 |
|---|---|---|
| U | 上述 23 个 Node 测试文件 | 181 通过，0 失败，0 跳过 |
| C | [Camo 适配](../../workbench/console/tests/camo-agent.test.mjs) | 4 通过，0 失败，0 跳过 |
| I1 | [插件 CLI](../../workbench/console/tests/plugin-cli-integration.mjs) | 退出 0。离线与在线、安装启停、能力目录、Worker、重放、回读和重启验证通过 |
| I2 | [AEP](../../workbench/console/tests/extensions-integration.mjs) | 退出 0。M-01 审批、预览、修改与撤销、回滚、RPC、渲染、移除与恢复通过。检查 160 × 128 PNG、摘要和 4096 × 4096 纹理 |
| I3 | [CLI 跟随](../../workbench/console/tests/cli-follow-integration.mjs) | 退出 0。真实工作台页面上的隔离目录、工程切换、在线提交、重连与手动暂停通过 |
| I4 | [CLI 交付](../../workbench/console/tests/cli-delivery-integration.mjs) | 退出 0。失联协作页、199 笔重放、重开 PNG 一致、GLB 摘要和贴图尺寸通过。8K 样本为 219816 字节，内嵌图 8192 × 8192 |
| M | [精简工具](../../examples/agent/test_compact.py)和[完整会话](../../examples/agent/test_plugin_mcp.py) | 7 通过。包含实际 stdio 握手、插件状态变化、文件回读、同键复用及拒绝覆盖 |
| H | 本文附录的独立 HTTP 检查 | 34 项检查通过。新工程编辑、撤销、重做依次得到修订 0、1、2、3，合成修改到 4 |

## 3 逐接口用例与证据

`U` 后的名称对应上面的 `tests/<名称>.test.mjs`。`H` 后的数字是附录脚本输出顺序。每行两条需求均在 [IRS](requirements.zh-CN.md) 定义，含源码和调用端的反向关系见 [IDD 第 4 章](design.zh-CN.md#4-需求的可追踪性)。本表只对写明的场景给出结论。

| 用例与需求 | 操作与预期 | 本次观察和证据 |
|---|---|---|
| TC-01 / R-01a、R-01b | 正常查询健康，带异源头及错误构建重试，另尝试重复占用目录。应限制来源、构建和写入者 | H1–4 得到 200、403、415、409，构建错误码为 `conflict`。U `service-owner` 通过独占和异常退出释放检查 |
| TC-02 / R-02a、R-02b | 建工程并核对修订，发非 ZIP 到检查入口。测试上传恰好达到上限、超限和截断 | H5–6 为 201、200，H26 为 415。U `file-upload` 验证暂存、顺序与超限拒绝。I4 保存并重开工程，导出 PNG 字节一致。未专门执行真实磁盘不足场景 |
| TC-03 / R-03a、R-03b | 新增填充层，按旧修订重发，再传空数组，检查修订并撤销、重做。重复同一批笔触不应重复写入 | H7–12 为 200、409、400、200、200、200。拒绝后修订仍为 1。I4 重放 199 笔全部跳过，改输入后拒绝 |
| TC-04 / R-04a、R-04b | 两个工程间切换订阅，断线重连并暂停。无邀请尝试连接，模拟窗口无响应并取消 | I3、I4 通过，H17 为 403。U `cli-activity` 排除预览和空操作。只读事件不覆盖编辑游标另审查 `publishPluginEvent` |
| TC-05 / R-05a、R-05b | 缺确认或预览均应拒绝。读取任务列表、提交备份并按 ID 查询。另核对渲染完成后的文件 | H13–15 两次 400 后列表仍空。H33–34 为 202、200，首次读取状态为 `running`。I2 检查渲染完成和 PNG，U `job-recovery` 检查发布与恢复 |
| TC-06 / R-06a、R-06b | 核对内核代际，拆分 UTF-8 和长度头，注入空帧及越界帧，模拟工程和历史替换中断 | H1 得到 API 2。U `project-storage-frame`、`project-transaction` 通过。错版库拒绝条件经源码审查，未替换真实库 |
| TC-07 / R-07a、R-07b | 用不兼容平台、重复命令和越权清单安装。合法 ZIP 启用后执行，停用后不得调用 | U `plugins`、`plugin-agent` 和 I1 通过，初始停用、旧版能力保留、缺授权拒绝得到覆盖 |
| TC-08 / R-08a、R-08b | 暂存、审批、预览、换参数或换包再提交，最后用原参数和有效令牌提交并撤销 | H23 可查清单，U `extensions` 与 I2 通过。任务预览 `project_changed:false`，直接提交推进一次修订，回滚后恢复旧版本 |
| TC-09 / R-09a、R-09b | 分别查定义与目录，提交非法字段、无引用查询、过期计划和同键异输入，复验产物异常及重启状态 | H18–22 为 415、200、200、400、400。定义有 18 个动作，能力目录含 `host,plugins,catalog_id`。U `plugin-agent` 和 I1 通过重放、冲突、过期、取消与回读 |
| TC-10 / R-10a、R-10b | 比较精简和完整工具，握手后导出单文件。重用键，改写同名目标再请求交付 | M 通过。目标内容不同时拒绝覆盖。执行键首字符差异按两端 schema 审查，见 F-07 |
| TC-11 / R-11a、R-11b | 停用时读配置，启用后的服务层用模拟提供方检查脱敏、事件、等待审批时人工编辑及分叉回滚 | H27 为 403。U `agent-http`、`agent-loop`、`agent-bridge`、`agent-events` 通过。人工修改后未派发旧写入 |
| TC-12 / R-12a、R-12b | 缺面板头请求计划，构造共享表面、局部覆盖和冲突目的地，未确认时应不可安装 | H16 为 403。U `wt-fleet`、`chromove-wt-plan` 通过，显式确认前 `installReady:false`。报告发布条件经源码审查 |
| TC-13 / R-13a、R-13b | 往返合成并拒绝损坏素材。先成功更新，再用旧修订更新。显式停用 video 后再次提交 | U `animation-composition` 通过。H28–32 为 200、409、200、400、200，拒绝后仍为修订 4 |
| TC-14 / R-14a、R-14b | 查状态、异源请求更新。以测试发行包模拟平台不符、下载中断、启动未确认 | H24、H25 为 200、403。U `update` 验证拒绝、续传与回退，未切换真实安装 |
| TC-15 / R-15a、R-15b | 普通宿主和已登记适配器分别核对入口。变更 Camo 报告、修订或纹理，检查拒绝。比较模型节点顺序和父子关系 | U `plugins`、`plugin-model-guard` 和 C 通过。Blender 完整写回前提经源码审查，未执行真实 Blender 写回 |

## 4 偏差、复测和保留项

| 编号 | 首次观察 | 处理及结论 |
|---|---|---|
| V-01 | 未构建原生工具时，首轮 97 项中 69 通过、16 失败、12 跳过 | 依锁文件编译当前上游的工具、库和 CLI，再扩大范围执行 U、C。没有修改应用或上游断言 |
| V-02 | 未配可选依赖时 Camo 集成被跳过。尝试 0.2.2 返回版本不支持。把解释器环境传给整个套件又使普通宿主的 Camo 列表检查返回 400 | 改用 0.6.0 后专项正常。普通宿主与 Camo 专项以独立进程复测，U 181/181，C 4/4。未声称两种配置混跑通过 |
| V-03 | 扩展 HTTP 检查时错误假定新目录已停用视频，首次修改实际返回 200 | 改为先测可写与旧修订，再调用停用动作并验证写入被拒绝。最终 H 全部通过 |

**尚未确认。** 本次未运行完整仓库套件、跨平台 CI、真实模型服务、Blender 完整写回、真实游戏安装或生产更新。自动浏览器测试不能替代创作者对画面、操作体验与专业交付质量的确认。后续涉及这些路径的 PR 应引用对应 TC，记录独立验证环境和证据。未执行的部分不作通过判定。

## 附录 A　HTTP 检查脚本

将下列代码保存为工作区外的 `http-smoke.mjs`，在已构建的 `workbench/console` 目录用 Node.js 24 执行该文件。脚本选择新端口和临时目录，退出时只清理此次创建的目录。普通源码配置下要求视频扩展初始可用、智能体初始停用。任务首次读取的具体进度随机器而变，断言只检查标识和任务类型。

<details>
<summary>展开 34 项 HTTP 检查的完整脚本</summary>

```js
// Run from workbench/console after building the matching CLI and native kernel.
import {strict as assert} from 'node:assert';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {setTimeout as pause} from 'node:timers/promises';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const socket=createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const port=socket.address().port;
await new Promise(ok=>socket.close(ok));
const base='http://127.0.0.1:'+port;
const dir=await mkdtemp(path.join(os.tmpdir(),'arachne-contract-'));
const child=spawn(process.execPath,['server.mjs','--port',String(port)],{
  stdio:['pipe','ignore','pipe'],windowsHide:true,
  env:{...process.env,ARACHNE_DATA_DIR:dir,ARACHNE_ALLOW_EXTERNAL_DATA:'1',
    ARACHNE_SERVICE_STDIN:'1',ARACHNE_NODE:process.execPath,ARACHNE_PLUGIN_PROFILE:'0'}});
let errors='';
child.stderr.setEncoding('utf8').on('data',s=>{errors+=s});
const done=once(child,'exit');
let id='',count=0;
async function request(title,route,status,body,headers={},check=()=>true){
  const response=await fetch(base+route,{
    method:body==null?'GET':'POST',
    headers:{origin:base,...(body==null?{}:{'content-type':'application/json'}),...headers},
    body:body==null?undefined:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  const result=await response.json();
  assert.equal(response.status,status,title+' '+JSON.stringify(result).slice(0,300));
  assert.ok(check(result),title+' '+JSON.stringify(result).slice(0,300));
  console.log('PASS',++count,title,status,route.replace('/'+id+'/','/{id}/').replace('/'+id+'?','/{id}?'));
  return result;
}
try{
  for(let i=0;i<200;i++){
    if(child.exitCode!=null) throw Error('Service exited '+errors);
    if(await fetch(base+'/api/health').then(r=>r.ok,()=>false))break;
    await pause(100);
  }
  const h=await request('health','/api/health',200,null,{},r=>r.product==='Arachne'&&r.ok&&r.localOnly&&r.nativeRuntime.api===2);
  console.log('version',h.version,'package',h.packageVersion,'native api',h.nativeRuntime.api);
  await request('origin','/api/health',403,null,{origin:'https://example.invalid'});
  await request('type','/api/projects',415,{},{'content-type':'text/plain'});
  await request('client build','/api/cli/material',409,{version:'other',project:'p1',data:'example'},{},r=>r.code==='conflict');
  const d=await request('create','/api/projects',201,{workflowType:'pbr_paint',modelTemplate:'plane',name:'Contract smoke'},{},r=>r.id&&Number.isInteger(r.revision));
  id=d.id;
  const p='/api/projects/'+id;
  const head=()=>request('revision',p+'?fields=revision',200);
  assert.equal((await head()).revision,d.revision);
  const op={op:'add',kind:'fill',patch:{name:'Sea',values:{color:'#386d87',metallic:0.2,roughness:0.6}}};
  const change={revision:d.revision,operations:[op]};
  const w=await request('add',p+'/paint/commands?receipt=1',200,change,{'x-arachne-client':'arachne-cli'},r=>r.revision===d.revision+1&&r.createdLayers.length===1);
  await request('stale',p+'/paint/commands?receipt=1',409,change,{},r=>r.currentRevision===w.revision);
  await request('empty',p+'/paint/commands',400,{revision:w.revision,operations:[]});
  assert.equal((await head()).revision,w.revision);
  const u=await request('undo',p+'/paint/undo?receipt=1',200,{revision:w.revision,steps:1},{},r=>r.revision===w.revision+1);
  const rr=await request('redo',p+'/paint/redo?receipt=1',200,{revision:u.revision,steps:1},{},r=>r.revision===u.revision+1);
  console.log('revisions',d.revision,w.revision,u.revision,rr.revision);
  await request('unconfirmed',p+'/paint/export',400,{revision:rr.revision,confirmed:false});
  await request('no preview',p+'/paint/export',400,{revision:rr.revision,confirmed:true});
  await request('jobs',p+'/jobs',200,null,{},r=>Array.isArray(r)&&r.length===0);
  await request('WT panel',p+'/delivery/plan',403,{revision:rr.revision});
  await request('no UI invite',p+'/ui/connect',403);
  await request('wrong agent body type','/api/plugins/agent',415,{action:'schema'},{'content-type':'application/json; charset=utf-8'});
  const s=await request('schema','/api/plugins/agent',200,{action:'schema'},{},r=>r.protocol==='arachne.plugins/2'&&r.passed&&r.online&&r.actions.run.join(',')==='plan_id,key'&&r.receipt.required.includes('verified'));
  console.log('actions',Object.keys(s.actions).join(','));
  const c=await request('capabilities','/api/plugins/agent',200,{action:'capabilities'},{},r=>r.host.capabilities.includes('aep-1')&&Array.isArray(r.plugins)&&typeof r.catalog_id==='string');
  console.log('catalog fields',Object.keys(c).join(','));
  await request('unknown field','/api/plugins/agent',400,{action:'schema',extra:1},{},r=>!r.passed&&r.error.code==='invalid_input'&&r.error.field==='extra');
  await request('missing job','/api/plugins/agent',400,{action:'status'},{},r=>!r.passed&&r.error.code==='invalid_input');
  await request('AEP client','/api/extensions',200,{action:'list'},{'x-arachne-panel':'extensions'},r=>Array.isArray(r.plugins));
  await request('update status','/api/updates',200,null,{},r=>typeof r.enabled==='boolean');
  await request('no remote update','/api/updates',403,{action:'check'},{origin:'https://example.invalid'});
  await request('archive media','/api/archive-inspect',415,{});
  await request('agent disabled','/api/agent/config',403);
  const comp=await request('video patch',p+'/composition/patch?revision='+rr.revision,200,{name:'Test'},{},v=>v.revision===rr.revision+1&&v.composition.name==='Test');
  await request('stale video',p+'/composition/patch?revision='+rr.revision,409,{name:'Stale'});
  await request('disable video','/api/extensions',200,{action:'disable',id:'video'},{'x-arachne-panel':'extensions'});
  await request('video disabled',p+'/composition/patch?revision='+comp.revision,400,{name:'Blocked'});
  assert.equal((await head()).revision,comp.revision);
  const b=await request('accept backup',p+'/paint/backup',202,{revision:comp.revision},{},v=>v.id&&v.revision===comp.revision);
  const job=await request('read accepted job',p+'/jobs/'+b.id,200,null,{},v=>v.id===b.id&&v.type==='paint-backup');
  console.log('backup status on first read',job.status);
  console.log('PASS total',count);
} finally {
  child.stdin.end();
  const timer=setTimeout(()=>child.kill(),6000);
  await done;
  clearTimeout(timer);
  await rm(dir,{recursive:true,force:true,maxRetries:5});
}
```

</details>
