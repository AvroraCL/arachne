import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';

test('developer cache maintenance on an isolated Cargo target',{skip:process.platform!=='darwin'},()=>{
  execFileSync('/usr/bin/python3',['-I','-B',join(import.meta.dirname,'dev-clean.py')],{stdio:'inherit'});
});
