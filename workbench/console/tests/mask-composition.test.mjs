import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {pythonExecutable} from '../python-runtime.mjs';

test('mask blending interpolates in grayscale and post-effect paint cannot reveal protected texels',()=>{
  const script=`
from types import SimpleNamespace
from unittest.mock import patch
from paint_worker import blend_mask_value, mask_effects, mask_coverage
from paint_kernel import material_mask_blend_kernel
import json
import numpy as np

surface = SimpleNamespace(allowed=np.array([True, True, False]),
                          low=[0,0,0], high=[1,1,1],
                          xyz=np.array([[0,0,1],[0,0,1],[0,0,1]]))
ids = np.arange(3)
def rounded(result): return result.round(3).astype(float).tolist()
curves = {}
for mode in ('replace','multiply','add','subtract','max','min'):
    result = mask_effects(np.array([.8,.4,.25]), [
        dict(kind='invert', opacity=.5, blend=mode)
    ], False, surface, ids)
    curves[mode] = rounded(result)
height = dict(kind='height', opacity=1, axis='z', center=.5, feather=.1, blend='replace')
strokes = (np.array([0,2]), np.array([1.,1.]), np.array([0.,1.]))
uv = np.zeros(3)
before = mask_coverage((None,strokes,.5,[height],False,True),surface,ids,uv,uv)
after = mask_coverage((None,strokes,.5,[height],True,True),surface,ids,uv,uv)

native=material_mask_blend_kernel()
if native is not None:
    rng=np.random.default_rng(931)
    modes=('replace','multiply','add','subtract','max','min')
    for before_dtype in (np.float32,np.float64):
        a=rng.random(1610).astype(before_dtype)[::-2]
        for value_dtype in (np.float32,np.float64):
            b=rng.random(1610).astype(value_dtype)[1::2]
            for value in (None,b,b[:1],value_dtype(.83),.2867536742):
                source=1-a if value is None else value
                for opacity in (0.,.45397123,1.):
                    for mode in modes:
                        expected=a*(1-opacity)+blend_mask_value(a,source,mode)*opacity
                        actual=native(a,value,mode,opacity)
                        assert actual.dtype==expected.dtype
                        np.testing.assert_array_equal(actual,expected,err_msg=(before_dtype,value_dtype,mode,opacity))

    for temp in (np.float32,np.float64):
        left=np.array([-0.,0.,np.nan,np.inf,-np.inf,.3],dtype=temp)
        right=np.array([0.,-0.,.4,np.inf,np.inf,np.nan],dtype=temp)
        surface.allowed=np.ones(len(left),dtype=bool)
        for mode in modes:
            effect=dict(kind='anchor',opacity=.4,blend=mode)
            args=([effect],True,surface,np.arange(len(left)),lambda *_:right)
            with np.errstate(invalid='ignore'):
                with patch('paint_worker.material_mask_blend_kernel',return_value=None):
                    reference=mask_effects(left.copy(),*args)
                actual=mask_effects(left.copy(),*args)
            np.testing.assert_array_equal(actual,reference,err_msg=mode)
            np.testing.assert_array_equal(np.signbit(actual[actual==0]),np.signbit(reference[reference==0]),
                                          err_msg=mode)
print(json.dumps(dict(curves=curves,before=rounded(before),after=rounded(after))))
`;
  const result=JSON.parse(execFileSync(pythonExecutable(),['-B','-X','utf8','-c',script],
    {cwd:new URL('..',import.meta.url),encoding:'utf8'}));
  assert.deepEqual(result,{
    curves:{replace:[.5,.5,.25],multiply:[.48,.32,.25],add:[.9,.7,.25],
      subtract:[.7,.2,.25],max:[.8,.5,.25],min:[.5,.4,.25]},
    before:[1,1,0],after:[0,1,0]
  });
});
