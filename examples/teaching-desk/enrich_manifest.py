#!/usr/bin/env python3
"""Decorate native table capture manifest using only actual CLI receipts."""
import json,re,sys,os
from pathlib import Path
source=Path(sys.argv[1]).resolve(); trajectory=Path(sys.argv[2]).resolve(); output=Path(sys.argv[3]).resolve()
d=json.loads(source.read_text());stages=json.loads(trajectory.read_text())
assert len(d['frames'])==80 and sum(f['duration_ms'] for f in d['frames'])==10000
d['title']='北欧木桌';d['chapter']='从毛坯到桌架';d['number']='01'
d['hero'].update(image=os.path.relpath(source.parent/d['hero']['image'], output.parent),title='北欧木桌',closing='桌子完成',
                 description='桌面、四腿、四块围板 · 共 9 个可编辑部件',
                 footer='实际 Arachne CLI 与原生渲染 · 8 个阶段')
titles=['新建空白工程','创建桌面毛坯','调整桌面尺寸与高度','添加第一根桌腿','补齐其余三根桌腿','添加前后围板','添加左右围板','逐件赋予材质']
labels=['新建工程','立方体桌面','桌面变换','第一根桌腿','四脚定位','前后围板','左右围板','材质赋值']
for f in d['frames']:
    i=f['stageIndex']; stage=stages[i]; cmd=stage['commands'][0]['argv']
    f['image']=os.path.relpath(source.parent/f['image'], output.parent)
    f['title']=titles[i];f['mode']='CLI · 建模';f['axis']='Y 向上';f['cueType']='CLI 参数（不是 Blender 按键）'
    if not i:f['selection']=''
    f['progress']=(f['index']+1)/70 if f['index']<70 else 1
    if f.get('type')=='hero':
        f['hero_title']='北欧木桌';f['closing']='桌子完成'
        f['description']=d['hero']['description'];f['footer']=d['hero']['footer']
        continue
    family=cmd[2].upper()
    keys=[{'key':family,'label':labels[i]}]
    if i==0:
        assert '--name' in cmd
        keys.append({'key':'--name','label':'北欧木桌'})
    elif i==2:
        assert '--size' in cmd and '--position' in cmd
        match=re.search(r'transition-(\d+)\.png$',f['image'])
        if match:
            actual=stage['transition'][int(match[1])-1]
            size=actual['size'];position=actual['position']
            f['command']=[actual['command']]
        else:
            size=[float(x) for x in cmd[cmd.index('--size')+1].split(',')]
            position=[float(x) for x in cmd[cmd.index('--position')+1].split(',')]
        # CLI size order X,Y,Z; user-facing order width, thickness, depth.
        dims=' × '.join(f'{v*1000:.2f}'.rstrip('0').rstrip('.') for v in size)
        keys.extend([{'key':'--size','label':f'{dims} mm','typed':True},
                     {'key':'--position','label':f'Y = {position[1]*1000:.2f} mm'}])
    elif i==7:
        assert len(stage['commands'])==2
        for receipt in stage['commands']:
            argv=receipt['argv'];material=argv[argv.index('--material')+1];color=argv[argv.index('--color')+1]
            keys.append({'key':color,'label':material})
    else:
        assert '--from' in cmd
        fname=cmd[cmd.index('--from')+1]
        # Known actual part descriptor file; label records the exact JSON path.
        keys.append({'key':'--from','label':fname})
    f['keys']=keys
    # Timeline uses native post-state snapshots and explicit intermediate CLI samples;
    # active information is a spotlight, not a fictional keyboard cue sequence.
    f['active']=1 if i==2 and match else len(keys)-1
    f['cue_age_ms']=200
    f['hud']={'key':'SIZE' if i==2 else family,
              'title':labels[i],
              'status':(f'高度 Y {float(size[1])*1000:.1f} mm' if i==2 else f'{stage["partCount"]} 部件 · r{stage["revision"]}'),
              'confirm':f.get('kind')!='native-transform'}
    if i==2:f['hud']['confirm']=not bool(match)
output.write_text(json.dumps(d,ensure_ascii=False,indent=2))
