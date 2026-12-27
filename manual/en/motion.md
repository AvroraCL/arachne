# Animate a camera with two keys

Open a copy of [M-01](assets/M-01.arcd). Start on the two lenses and finish with the serial number in view. Keep the robot still.

## Set up five seconds

In Animation, find the timeline at the bottom. Set Start to 1, End to 120 and the frame rate to 24. Both endpoints count, giving 120 images.

![The current frame field moves the playhead. Start, End and FPS on the right set the duration.](assets/guide-frames.jpg)

Scroll to zoom the ruler, drag with the middle button to pan and press `Home` over the timeline to frame the range. Extra space outside the range does not change the exported duration.

## Record the two views

1. Go to frame 1. In Animation Properties choose Keyframes and target the camera. Center the lenses.
2. Capture the current view, then insert a keyframe. Look for a diamond on the camera track.
3. Move to frame 120 before orbiting to the side with the middle button. Keep the robot centered. Capture again and press `I` over the timeline to insert the second key.

![The first key is in place. Check the blue playhead before reframing so you keep the first view.](assets/guide-motion.jpg)

## Inspect the midpoint

Press Space to play and again to pause. At frame 60, check the feet and antennas. Choose the orbit interpolation to move around the target. If the camera gets too close, pull back at frame 60, capture and key that view, then scrub across the new key.

If both ends look identical, compare the position values at each diamond. Check that you captured the second view and that you moved the playhead before inserting it.

## Use the move in an edit

Export a small test animation first. To add a title, [create a composition](sequence.html#s2), add a 3D scene and set the camera to follow the animation. For a frozen shot, check for a fixed camera override and confirm that the source range covers the move.

Load a sound under Animation Properties → Audio. New tracks include the original file in editable projects and editable deliveries by default. Identical files are stored once. Check what you intend to share before handing over the project. Muting a track only affects playback and mixing.

Choose Local cache only before importing, or move a selected track to local storage to omit its file from the next archive. Keep the source file because clearing browser data removes local copies. Older projects still use their original browser cache. Choose Collect into project in that browser before saving a portable copy. If the cache is gone, Replace audio keeps the start frame, volume and mute setting.

## Long sequences and interrupted exports

Choose PNG 序列 (文件夹) and grant access to an output directory. Arachne writes each frame to a dedicated subfolder using the original frame number. With 断点续渲 enabled, keep both the frames and the checksums folder. Select the same parent directory with the same project revision, camera, frame range and settings. Arachne renders missing or damaged frames again. Temporal denoising requires an uninterrupted render.

If folder access is unavailable, choose PNG 序列 (ZIP). Allow multiple downloads for long sequences. Each archive covers a separate range of frame numbers. Extract them into the same directory.
