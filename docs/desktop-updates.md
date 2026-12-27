# 桌面更新与工程兼容

用户入口见[安装手册](../manual/zh/install.md)。本协议覆盖 macOS Apple Silicon 和 Windows x64 桌面工作台。源码版使用 Git。旧版 0.1.0 需手动安装一次带受信公钥的桌面包。发布钥匙、安装包签名和发布授权由维护者管理。

## 更新边界

Rust 桌面管理器持有启动锁，在安装包原有的 Node 运行时中执行安装版的 update-boot.mjs。沿用工作台本地服务、进程退出信号、原生上传工具和 CLI。无独立驻留服务。默认手动检查，在用户允许后才会每日检查或自动暂存，锁定会撤销待切换版本。下载可暂停，重启前不打断编辑器。

| 单元 | 处理 | 保持条件 |
| --- | --- | --- |
| workspace | 按文件下载，按整个版本激活 | Rust 绘制库、工具、CLI、前端、服务及其资源一起验证 |
| 桌面外壳、启动器、Node、浏览器 | 完整安装包 | 更换宿主协议、系统依赖或信任根时保留原安装包和数据备份 |
| 本机工程目录 | 不进入更新包 | 同代存储共享，软件回滚不撤销工程编辑 |
| 后续引擎、素材、插件 | 留在独立命名空间 | 将来按组件 ID、内容摘要、宿主约束和引用计数扩展，当前不独立发布 |

每个安装构建独立保存 updates/<安装构建 UUID>/state.json 及 slots/<构建 UUID>/workspace。暂存前估算可用空间，未变文件优先用写时复制，文件系统不支持时退回普通复制。校验完整文件集合后在同一卷重命名，再以临时文件替换状态。保留原安装版、当前版、待切换版及上一版。其余历史版本可移除。清理缓存会丢弃断点和未完成暂存，不会清理工程。

启动依次执行 select、原生库检查、服务版本与构建 UUID 健康检查、confirm。中途退出留下 trial 时，下次启动放弃该次试运行。启动失败触发 reject，优先恢复上一版，必要时使用安装版。选择历史版本后自动锁定。CLI 只跟随确认后的工作台。健康检查不能代替人工检查视口和作品。状态替换防止半写入的文件被选中，并不保证硬件故障后数据无损。

## 发布协议 1

每个平台、渠道只生成一份可分段的完整工作台包和同名签名索引。文件名形如 `arachne-stable-macos-arm64.arcupdate` 与 `arachne-stable-macos-arm64.json`。渠道 stable 或 preview，平台 macos-arm64 或 windows-x64。版本采用三段数字，预览可加 -alpha.N、-beta.N 或 -rc.N。每次构建使用新 UUID，不复用版本号或覆盖同名标签。

1. 离线包前 4 字节为大端索引长度，随后是 JSON 索引，再按顺序放置各文件独立 gzip 数据。每条记录包括相对路径、原始长度、原始 SHA-256、压缩长度和可执行标记。清单上限 12 MiB，单包上限 1.5 GiB。
2. Ed25519 对 payload 字符串的 UTF-8 字节签名。校验使用安装包内置的 SPKI 公钥，私钥只用于候选签名。校验平台、渠道、宿主、格式能力、存储代、路径和解压限制，拒绝链接与额外文件。校验实现使用 [Node.js Crypto](https://nodejs.org/api/crypto.html)。包签名不替代操作系统签名及公证。
3. 将现有工作台逐文件比对，合并相邻缺失段，发送 HTTPS Range。按索引摘要保存 .part，从已落盘字节继续，核对 Content-Range。若服务器忽略分段，用户可选择完整工作台或导入离线包。错误的内容校验将终止暂存，排除损坏的镜像后重试。显示的增量体积不含索引与 HTTP 开销。
4. 默认使用 [GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases)。稳定版走 latest/download，预览版在最近 30 条发布记录中寻找有对应索引的预发布。包按 download/v<版本> 获取。用户配置的首选和备用 HTTPS 目录优先于 GitHub，镜像须原样托管同名索引与包，支持 Range，切换时先放包再放索引。镜像可延迟更新，无法绕过签名。下载仅接受更高版本，降级需要主动选择保留版本。

### 弱网下载（开发版）

- 同一份已签名清单下，保留原有缓存名和压缩成员边界，每次请求最多 2 MiB。接收数据会刷新 30 秒空闲计时。慢速传输可以超过 90 秒。完整下载遇到不支持 Range 的源时允许从头接收完整响应，增量下载必须匹配请求范围。
- 临时断流时先试未使用的备用源，成功后优先沿用。每段最多重试 4 次，只有一个可用源时依次等待 1、2、4、8 秒。暂停会同时停止等待。重试耗尽后保留缓存，下次按已写入字节续传。不要在准备续传时清理缓存。
- 下载速度与剩余时间按本次新收数据估算。缓存命中不计入速度。镜像提供的文件仍须通过签名和内容校验，校验失败不会激活新版本。
- 策略源码在 `native-paint/update-wasm`。修改策略后用 `cargo run --locked --manifest-path native-paint/build-tools/Cargo.toml -- wasm update-policy` 重建随包模块。现有 0.3.2 客户端首次升级仍使用原有下载逻辑。

## 工程矩阵

| 输入 | 只读检查 | 写入规则 |
| --- | --- | --- |
| v1 / v2，早期无环境记录 | 核对清单并显示可读摘要 | 完整校验通过后导入新 ID，部分交付文件仍需原登记模型 |
| v1 / v2，环境 schema 1、storage 1、format 匹配、API ≤ 2 | 摘要，适用时附几何预览 | 同上，原文件保持不变 |
| 新格式、不兼容环境或不认识的属性 | 仅显示能安全解析的元数据 | 拒绝转换，使用对应版本 |
| 结构不完整、摘要不符、资源损坏 | 检查到损坏即报错 | 禁止导入 |

`arachne-paint-tools inspect-archive FILE` 不登记或展开工程。预览检查清单并按需读取 32 MiB 以内的登记 GLB。完整资源校验在打开副本时执行。新导出文件的报告 editable.environment 保存应用版本、可用时的构建 UUID、OS、架构、引擎指纹、格式、API 和存储代。它记录来源，无法代替对原始安装包、外部资源和 .arcd 的备份。

同一存储代内必须继续支持读写已有本机数据。若要引入破坏性变化，先提升 storage 和宿主协议，分离数据根目录，通过显式升级副本迁移，并追加旧版测试资料。不得让旧启动器自动接受。新增格式先提供读端与回归用例，再开启写端。

## 验证与人工发布

工作目录为 workbench/console，使用 Node 24、稳定 Rust 和项目锁文件。安装依赖及 Playwright Chromium Headless Shell 后执行以下命令。

```sh
node scripts/build-paint-kernel.mjs
node --test tests/update.test.mjs tests/animation.test.mjs
node tests/project-compatibility-integration.mjs
cargo test --locked --release --manifest-path native-paint/Cargo.toml --lib restore_archive --config profile.release.package.arachne_paint.opt-level=1
```

M-01 归档和插件测试各自使用独立的工作目录、服务和端口。至少有 3 个可用逻辑处理器和 6 GiB 内存时，两组测试并行运行。插件联调和空间编辑仍按顺序执行。排查并发问题时设置环境变量 `ARACHNE_SERIAL_COMPAT=1` 即可串行复测。两种方式执行相同的检查。

工作台和 CLI 使用标准 Release 构建。最后一条命令只在编译归档测试程序时把 `arachne_paint` 的优化级别调为 1，保留原有测试和断言。删除末尾的 `--config` 参数及其值即可按默认优化级别复核。

Rust 验证仓库中 M-01、R17、汐羽及两份 Mavic 工程的预览、展开、模型指纹和原文件完整性。M-01 用例固定旧工程的几何和 UV 指纹，检查只读预览无写入，在副本增加动画，导出、重启、重开，对比材质、图层、蒙版、灯光、动画采样及两次 CPU 渲染的 PNG 摘要。只在该回归进程固定随机数。同机前后对照不保证跨平台像素相同。

使用带相同测试公钥的旧安装资源目录和较高版本的稳定渠道包，可另行验证真实启动与网络中断。两条命令都使用临时目录。网络用例需 OpenSSL 和较大变化段，使用本机临时 TLS 源。

```sh
node tests/update-desktop-integration.mjs "$RESOURCES" "$NEW_PACKAGE"
node tests/update-network-integration.mjs "$RESOURCES" "$NEW_PACKAGE"
# 可选第三个参数为用同一临时测试密钥签名、原生库故意损坏的测试包
node tests/update-desktop-integration.mjs "$RESOURCES" "$NEW_PACKAGE" "$BROKEN_TEST_PACKAGE"
```

[候选工作流](../.github/workflows/desktop-updates.yml) 在主分支及 PR 验证 Windows、Ubuntu 和 macOS。日常验证优先使用 Apple 芯片的 Mac。若最近 6 小时内 main 上的任务未获分配就失败，或排队已满 10 分钟，新一轮验证会改用 Intel Mac。Intel 也无法分配时会切回 Apple 芯片。已启动的测试失败或手动取消不会触发切换。

切换只影响新任务，不会重启此前的检查。手动验证可通过 `macos_runner` 指定机器。勾选 `prepare` 时，macOS 验证和签名候选包始终使用 ARM64。以下流程由维护者单独批准。

1. 配置 desktop-signing 环境并设置必需审核人。将 Ed25519 公钥 PEM 放入变量 ARACHNE_UPDATE_PUBLIC_KEY，PKCS#8 PEM 私钥放入秘密 ARACHNE_UPDATE_PRIVATE_KEY。私钥不入仓库、不进入构建步骤。密钥泄露需停止发布并通过可信渠道重新安装换钥的宿主。
2. 将独立的 RSA 审核证书（X.509 PEM）存入环境变量 ARACHNE_REVIEW_CERT。解密私钥仅由审核人在本机保管。审核 main 的提交、版本和日志，手动启动工作流并勾选 prepare。双平台验证通过后在 GitHub 审批签名任务。公开仓库的 Actions 附件仅含加密的 .cms 文件，保留 7 天。工作流无发布写权限。
3. 先用工作流加密步骤日志中的 SHA-256 核对每个 .cms 文件，再用 OpenSSL CMS 解密。命令示例为 `openssl cms -decrypt -binary -inform DER -in 文件.zip.cms -inkey /dev/stdin -out 文件.zip`，从钥匙串通过标准输入提供审核私钥。解密后仍须核对压缩包和安装程序的 .sha256。
4. 核对构建提交、公钥、两个平台的启动、离线包、增量请求、回滚、系统签名和工程回归。正式发布另行人工确认后才可建 v<版本> 标签并附上安装包、校验文件、索引和更新包。预览版必须标记为预发布。若未批准，停止在候选阶段。
