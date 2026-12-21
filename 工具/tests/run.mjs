import {spawnSync} from 'node:child_process';
import {readdirSync} from 'node:fs';
import {join} from 'node:path';

const dir=import.meta.dirname;
function run(command,args) {
  const result=spawnSync(command,args,{stdio:'inherit',env:{...process.env,PYTHONUTF8:'1'}});
  if (result.error) throw result.error;
  if (result.status!==0) process.exit(result.status ?? 1);
}
for (const file of readdirSync(dir).sort()) {
  if (/^test_.*\.mjs$/.test(file)) run(process.execPath,[join(dir,file)]);
}
run(process.env.PYTHON || 'python3',['-B',join(dir,'test_stats.py')]);
