# Animation and video editing

Make a short turntable, cut to a second camera and export a cover. Start with a working copy of [M-01](m01.html). The Chinese labels below match the desktop controls.

Start with a [five-second camera move](motion.html) or [check an MMD import](mmd.html).

## Animate a camera

1. Open Animation (动画). Set the frame rate and start and end frames in the timeline. At 24 fps, frames 1 through 120 give five seconds.
2. Choose Camera (摄像机) as the animation target. Frame the model in the viewport, sample the view (采集当前视角) and insert a keyframe (插入关键帧).
3. Move to the last frame, change the view, sample it and insert another keyframe. Press Space to preview. For a full orbit, try 创建 360° 转台 on a separate copy.

## Make a cut

Choose File → New Animation Composition (文件 → 新建动画合成). In the video sequence, choose ＋ 三维场景. Select the shot and set its camera (机位). Use 跟随动画 for the animated camera, or choose a saved view for a fixed angle.

Add a second shot and choose a different camera. Use 前移 and 后移 to change the order. Source start and end (源起始帧 and 源结束帧) select the part of the animation shown. Duration (时长) controls how many frames it occupies in the sequence. Check the last frame of one shot and the first frame of the next.

## Add a title and export

- Choose ＋ 文字 or ＋ 图片 to add an overlay. Select it and adjust its position, scale or opacity at the intended frame. Scrub to check the keyframes.
- Pause on the frame you want and choose 导出封面 to save a still.
- Check the frame rate and dimensions in 合成设置. Choose MP4, WebM or a PNG sequence and use 导出动画. Play the exported file to check the cuts and sound. A PNG sequence contains images only.

## Bind a part and inspect its weights

1. In Animation → Binding (绑定), choose New Armature (新建骨架), pick the part under 绑定物体 and choose 新建骨骼.
2. In Edit Armature (编辑骨架), drag the orange endpoints to the joints. Press `E` to extend a chain from the tip. Return to pose mode (切换到姿态).
3. Select the mesh under 权重网格. Automatic weights (自动分配权重) replace unlocked weights on that mesh. Save a copy before trying this on a hand-painted rig.
4. Bend the joint and inspect the weights. Red means strong influence and blue means weak influence. Hold Shift while painting to erase. If a nearby part moves unexpectedly, check the selected mesh and bone before repainting.
