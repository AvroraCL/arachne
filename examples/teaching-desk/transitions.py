#!/usr/bin/env python3
"""Native intermediate geometry for the exact tabletop transform; no synthetic mesh."""
from pathlib import Path
import argparse,json,subprocess,shutil,hashlib,zipfile,time
p=argparse.ArgumentParser()
p.add_argument('--cli',type=Path,required=True)
p.add_argument('--stages',type=Path,default=Path(__file__).resolve().parent/'stages')
a=p.parse_args(); cli=a.cli.resolve(); d=a.stages.resolve()
trajectory=d/'trajectory.json'; rows=json.loads(trajectory.read_text())
assert len(rows)==8
steps=[]
def run(*parts):
    start=time.monotonic()
    argv=['--json',*parts]
    done=subprocess.run([str(cli),*argv],cwd=d,capture_output=True,text=True,check=True)
    return {'argv':argv,'reply':json.loads(done.stdout),'wallSeconds':round(time.monotonic()-start,4)}
for i in range(1,8):
    frac=i/8; name=f'02-t{i}'
    src=d/(name+'.json'); archive=d/(name+'.arcd'); glb=d/(name+'.glb')
    shutil.copyfile(d/'01.json',src)
    size=[1+.2*frac,1-.955*frac,1-.3*frac]
    pos=[0,.5+.2425*frac,0]
    transform=run('part','transform','--file',src.name,'--name','Top','--size',','.join(format(x,'.9f') for x in size),
                  '--position',','.join(format(x,'.9f') for x in pos))
    save=run('project','save','--file',src.name,'--output',archive.name)
    with zipfile.ZipFile(archive) as z:
        names=[n for n in z.namelist() if n.endswith('/model.glb') or n=='model.glb']
        member=next((n for n in names if n.startswith('registration/')),names[0])
        payload=z.read(member)
    glb.write_bytes(payload)
    steps.append({'fraction':frac,'glb':glb.name,'arcd':archive.name,'source':src.name,'size':size,'position':pos,'command':transform,'save':save,'sha256':hashlib.sha256(payload).hexdigest()})
    print(name,frac,len(payload),flush=True)
rows[2]['transition']=steps
trajectory.write_text(json.dumps(rows,ensure_ascii=False,indent=2)+'\n')
print('PASS native tabletop intermediates',len(steps))
