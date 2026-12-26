"""Optional full cabinet with two native topology arrays; baseline unchanged."""
from pathlib import Path
import json,subprocess,os,sys,zipfile,struct,hashlib
p=Path(__file__).resolve().parent;out=p/'array-final';out.mkdir(exist_ok=False)
cli=Path(sys.argv[1]).resolve();data=out/'data';records=[]
def run(*args):
 argv=['--json','--data-dir',str(data),*map(str,args)]
 r=subprocess.run([str(cli),*argv],cwd=out,capture_output=True,text=True,check=True); d=json.loads(r.stdout); records.append(dict(argv=argv,receipt=d));return d
parts=[x for x in json.loads((p/'15.json').read_text())['parts'] if x['name'] not in {'ButtonCoral2','ButtonCoral3','ButtonMint2','ButtonMint3'}]
(out/'parts.json').write_text(json.dumps(parts,indent=2))
run('project','create','--file','seed.json','--name','PIXEL ARCADE / ARRAY')
run('part','add','--file','seed.json','--from','parts.json')
run('project','save','--file','seed.json','--output','seed.arcd')
with zipfile.ZipFile(out/'seed.arcd') as z:
 b=z.read(next(n for n in z.namelist() if n=='registration/model.glb'));l=struct.unpack_from('<I',b,12)[0];g=json.loads(b[20:20+l]); nodes={x['name']:i for i,x in enumerate(g['nodes'])}
opened=run('project','open','seed.arcd');id=opened['project'];rev=opened['revision']
for name in ['ButtonCoral1','ButtonMint1']:
 op=dict(revision=rev,operation=dict(type='array',node=nodes[name],primitive=0,axis='X',mm=93,count=3,uniqueMaterial=False))
 req=out/(name+'.json');req.write_text(json.dumps(op,indent=2)); result=run('--project',id,'mesh','--request',req);rev=result['revision'];print(name,rev,flush=True)
run('--project',id,'project','save','--output','final-array.arcd')
reopen=run('project','open','final-array.arcd')
req=out/'history.json';req.write_text(json.dumps(dict(revision=reopen['revision'],history=True)));history=run('--project',reopen['project'],'mesh','--request',req);assert len(history)==2
env=dict(os.environ,ARACHNE_DATA_DIR=str(data),ARACHNE_ALLOW_EXTERNAL_DATA='1',ARACHNE_PAINT_KERNEL=str(cli.parent/'libarachne_paint.so'),ARACHNE_CLI=str(cli),ARACHNE_CONSOLE=str(cli.parents[3]))
for i,r,filename in [(id,rev,'final-array.glb'),(reopen['project'],reopen['revision'],'final-array-reopened.glb')]:
 subprocess.run(['node',str(p/'native_export.mjs'),i,str(r),str(out/filename)],env=env,check=True)
a=(out/'final-array.glb').read_bytes();b=(out/'final-array-reopened.glb').read_bytes();assert a==b
(out/'receipts.json').write_text(json.dumps(dict(records=records,sha256=hashlib.sha256(a).hexdigest(),reopenEqual=True),indent=2))
