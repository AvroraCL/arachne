from pathlib import Path
from PIL import Image
from statistics import median
import numpy as np,json,os
out=Path('evidence')
a=json.loads((out/'times.json').read_text())
def rgb(key):
    image=Image.open(out/(key+'.png')).convert('RGB')
    assert image.size==(256,192)
    return np.asarray(image,float)
ref=rgb('official4')
assert ref.std()>10
result={'software':a['software']}
for k in ['official','native']:
    result[k]=median(r['ms'] for r in a['rows'] if r['name'] in [k+str(i) for i in (1,2,3)])
    for i in (3,4):
        d=rgb(k+str(i))-ref
        result[k+str(i)]={'mae':abs(d).mean(),'rmse':np.sqrt((d**2).mean()),'bias':d.mean(),'lid':d[43:49,109:126].mean(),'ground':d[140:190,:55].mean()}
result['pair4']=abs(rgb('native3')-rgb('official3')).mean()
result['jobDelta']=abs(rgb('reference-job')-rgb('official3')).mean()
s=json.dumps(result,indent=2)
print(s)
(out/'metrics.json').write_text(s)
with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as f:
    f.write('### M-01 Windows Vulkan\n\n    '+s.replace('\n','\n    ')+'\n')
assert result['native4']['mae']<15
