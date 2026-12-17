Arachne Studio / 产品棚拍速查（命令须连接工作台，可全程加 --data-dir 工作台数据目录）
离线速查 arachne studio schema，按需加 parts、draw、camera、lighting、render、mesh 或 all。直接运行 arachne studio schema example > plan.json 生成多材质样例。
已有工程先用 arachne studio inspect --project ID --brief 查 revision、相机、物体编号和材质槽。
从零到成图：在清单中加入 "parts" 数组，运行 arachne studio run --new Product --from plan.json --output product.png --json。
--new 只运行一次。后续用 --project ID，忽略 parts。也可先用 project create --file draft.json --name Product，再用 part add --file draft.json --from parts.json。
parts.json 是数组，例如 [{"name":"Case","shape":"cube","size":[0.36,0.14,0.24],"position":[0,0.07,0]}]。
rotation 按固定世界 X、Y、Z 顺序右手旋转，等价于绕随动局部 Z、Y、X 旋转。[90,0,90] 使局部 +X、+Y、+Z 分别指向世界 +Y、+Z、+X。
part check-materials --glb assembly.glb --json 检查材质引用与空闲槽。view --project ID --views front,hero --compare-materials --output pair.png 在同一暖光和机位下对照灰模（上）与材质（下）。
Y 向上，尺寸为完整边长，单位米，可用 cyclorama 无缝背景、knob 滚花旋钮、ring 圆环、cone 圆锥与 torus 圆环体。立方体和正圆柱可加 "bevel":0.002 做 2 mm 圆角，rotation 为 XYZ 度。project save --file draft.json --output product.arcd 后用 project open product.arcd --json 取 project。
把下面 JSON 保存为 plan.json。slot 要换成实际槽名，objects 使用 inspect 返回的 node。可省略不需要的字段。
{"slot":"Default","layers":[{"fill":{"name":"底漆","color":"#205453","metallic":0.1,"roughness":0.45}},{"name":"色带","rect":[0.36,0.54,0.63,0.57],"color":"#D8A848"},{"text":"S-09","fit":[0.39,0.61,0.58,0.77],"font":"plexMono","color":"#EAE6DC"}],"camera":{"eye":[0.42,0.34,0.62],"target":[0,0.08,0],"fov":30},"lighting":"studio","shading":[{"objects":[0],"mode":"auto","angle":30}],"appearance":{"viewTransform":"AgX","exposure":0},"render":{"width":1200,"height":900,"samples":64,"oidn":true}}
arachne studio run --project ID --from plan.json --preview --json
arachne studio run --project ID --from plan.json --if-revision N --output product.png --json
N 为预览返回的 revision。一次提交可撤销。多材质时改用 slots 数组，各项含 slot、可选 regions 字典和 layers。每槽余量由本机内存决定，见 material slots 的 remainingLayers，一次新增最多 512 层，另有 128 项场景设置。fill 支持 edgeWidth。
返工仅传改动层的完整参数，层内加 "replace":{"name":"槽内唯一层名"} 或 "replace":{"id":"图层ID"} 保持 ID 和顺序。默认追加。studio schema draw 含阵列、刻度、网格、波形实例。
studio inspect 的 bounds 含主体与场景尺寸、灯光基准。layout 的 panels.world 与相机同轴。旋钮正面选 world.normal 指向镜头的圆盘，传 clock 到 ticks.clock。view --focus 物体原名 可局部预览。
左上原点，UV 0..1，rect 和 fit 为左上右下。文字显式 align 按框对齐，省略时居中。layout --project ID --islands --json 可查 UV。用 --regions islands.json 引用命名 region。
相机 fov 为垂直视角（度）。灯光可选 studio、soft、daylight、metal（金属棚拍，四盏可编辑面光），或传自定义对象，灯组 Z 向上，旋转后的 [x,y,z] 对应世界 [x,z,-y]，位置相对场景中心，以场景半对角线为单位。
单改一项可用 studio camera --from camera.json、studio lights --preset soft、studio shade --objects 0,1 --mode auto --angle 45，同样加 --project ID --if-revision N。
独立出图用 render start --project ID --use-project-camera --width 1200 --height 900 --samples 64 --output product.png。
不传 --output 只排队。已有任务用 render status --project ID --job JOB --wait --output product.png 取图。已提交后只重渲用 studio run --render-only --project ID --if-revision N --from plan.json --output new.png。
回执 warnings 会提醒可能重叠的同文图层。修正已有字段可加 --set /camera/fov=30 或 --set '/layers/1/color="#D8A848"'，下标从 0 开始。只在本次生效，确认提交时带上相同参数。--brief 精简回执。
