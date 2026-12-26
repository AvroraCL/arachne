#!/usr/bin/env python3
"""Rebuild the desk from empty Arachne v2 part source; no prepared asset."""
from pathlib import Path
import argparse
import hashlib
import json
import shutil
import struct
import subprocess
import time
import zipfile

ROOT=Path(__file__).resolve().parent
parser=argparse.ArgumentParser()
parser.add_argument('--cli',type=Path,required=True)
parser.add_argument('--output',type=Path,default=ROOT/'stages')
args=parser.parse_args()
cli=args.cli.resolve()
out=args.output.resolve()
out.mkdir(parents=True, exist_ok=False)
src=out/'desk.json'
rows=[]
stage_ops=[]
start=time.monotonic()
def command(*args):
    argv=['--json',*map(str,args)]
    started=time.monotonic()
    value=subprocess.run([str(cli),*argv],cwd=out,text=True,capture_output=True,check=True)
    reply=json.loads(value.stdout)
    stage_ops.append({'argv':argv,'reply':reply,'wallSeconds':round(time.monotonic()-started,4)})
    return reply
def batch(label,parts):
    file=out/f'{label}.parts.json'
    file.write_text(json.dumps(parts,ensure_ascii=False,indent=2)+'\n')
    return command('part','add','--file','desk.json','--from',file.name)
def stage(caption, cue, secs=2.7):
    idx=len(rows)
    base=f'{idx:02d}'
    snapshot=out/f'{base}.json'
    shutil.copy(src,snapshot)
    design=json.loads(snapshot.read_text())
    rec={'index':idx,'timeSec':sum(r['durationSec'] for r in rows),'durationSec':secs,'caption':caption,
         'cue':cue,'source':snapshot.name,'glb':None,'arcd':None,'revision':design['revision'],
         'partCount':len(design['parts']),'commands':list(stage_ops)}
    stage_ops.clear()
    if design['parts']:
        archive=out/f'{base}.arcd'
        command('project','save','--file','desk.json','--output',archive.name)
        rec['save']=stage_ops.pop()
        with zipfile.ZipFile(archive) as z:
            names=[n for n in z.namelist() if n.endswith('/model.glb') or n=='model.glb']
            # Prefer the preserved registration source when also a delivery exists.
            model=next((n for n in names if n.startswith('registration/')),names[0])
            glb=z.read(model)
        assert glb[:4]==b'glTF'
        length,kind=struct.unpack_from('<II',glb,12)
        assert kind==0x4e4f534a
        doc=json.loads(glb[20:20+length])
        assert len(doc['nodes'])==rec['partCount']
        faces=sum(doc['accessors'][p['indices']]['count']//3
                  for n in doc['nodes'] if 'mesh' in n
                  for p in doc['meshes'][n['mesh']]['primitives'])
        path=out/f'{base}.glb'
        path.write_bytes(glb)
        rec.update(glb=path.name,arcd=archive.name,triangles=faces,
                   glbSha256=hashlib.sha256(glb).hexdigest(),assetMember=model)
    rows.append(rec)
    (out/'trajectory.json').write_text(json.dumps(rows,ensure_ascii=False,indent=2)+'\n')
    print(idx,rec['partCount'],rec.get('triangles',0),caption,flush=True)

# All dimensions metres in glTF Y-up, generated and positioned by upstream,
# not rendered meshes hidden/revealed.
def part(name,size,position,bevel=.003):
    return {'name':name,'shape':'cube','size':size,'position':position,'bevel':bevel}

command('project','create','--file','desk.json','--name','北欧木桌')
stage('新建空白工程','project create',1.4)

batch('top',[part('Top',[1,1,1],[0,0.5,0],.005)])
stage('从立方体创建桌面毛坯','part add：立方体',2.1)

command('part','transform','--file','desk.json','--name','Top','--size','1.2,0.045,0.70','--position','0,0.7425,0')
stage('压扁并定位桌面 · 1200 × 700 × 45 mm','part transform：尺寸、位置',3.2)

batch('leg1',[part('Leg-FL',[.065,.72,.065],[-.52,.36,.27])])
stage('添加第一根桌腿 · 65 × 720 × 65 mm','part add：立方体',2.8)

batch('leg3',[part(name,[.065,.72,.065],[x,.36,z]) for name,x,z in [
  ('Leg-FR',.52,.27),('Leg-RL',-.52,-.27),('Leg-RR',.52,-.27)]])
stage('定位其余三根桌腿，使四脚落地','part add：批量定位',3)

batch('long-rails',[part(name,[.985,.09,.030],[0,.675,z],.002) for name,z in [('Apron-Front',.27),('Apron-Rear',-.27)]])
stage('加前后围板，连接桌腿','part add：长围板',2.6)

batch('short-rails',[part(name,[.030,.09,.485],[x,.675,0],.002) for name,x in [('Apron-Left',-.52),('Apron-Right',.52)]])
stage('再加左右围板，完成桌架','part add：短围板',2.6)

command('part','material','--file','desk.json','--name','Top','--material','Honey Oak','--color','#C99D68','--metallic','0','--roughness','.42')
command('part','material','--file','desk.json',
        *sum((['--name',p['name']] for p in json.loads(src.read_text())['parts'] if p['name']!='Top'),[]),
        '--material','Deep Moss','--color','#38483C','--metallic','.05','--roughness','.48')
stage('为桌面与桌架赋予两种材质 · 完成','part material：原木色、墨绿色',4.5)
# Validate last archive reopened independently, by actual native CLI.
reopen=command('part','list','--archive','07.arcd')
assert len(reopen['parts'])==9
(out/'verification.json').write_text(json.dumps({'reopened':reopen,'elapsedSeconds':time.monotonic()-start},ensure_ascii=False,indent=2)+'\n')
print('PASS',out/'trajectory.json')
