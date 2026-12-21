import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {prepareA1Batch} from '../a1-intake.js';
import {createA1Scheduler,checkedDelivery,findA1Examples} from '../a1-scheduler.js';
import {withCaseLock} from '../a1-state.js';

const workDir=await mkdtemp(join(tmpdir(),'a1-schedule-'));
const caseDir=join(workDir,'batch');
try {
  const source=[1,2,3,4].map(i=>['单人男性+动作+镜头'+i+'+图片+原','','','印度','','','a'+i+'.jpg','承接：图片','1、单人、男、青年'].join('\t')).join('\n');
  const attachments=[1,2,3,4].map(i=>join(caseDir,'a'+i+'.jpg'));
  const {items}=await prepareA1Batch({caseDir,source,attachments});
  const queue=createA1Scheduler({caseDir,limit:2,pollMs:60000});
  const store=async(item,stage,fields={})=>{
    const row=JSON.parse(await readFile(item.casePath,'utf8'));
    await writeFile(item.casePath,JSON.stringify({...row,a1Flow:{stage},...fields}));
  };
  const handlers={submit:item=>store(item,'生成已尝试'),bind:()=>({
    verifyGeneration:async args=>{assert.equal(args.timeoutMs,0);return {ok:false,code:'generation_timeout'};},
  })};
  const first=queue.runNext(handlers);
  await assert.rejects(queue.runNext(handlers),/操作浏览器/);
  assert.equal((await first).job.item.index,1);
  assert.equal((await queue.runNext(handlers)).job.item.index,2);
  assert.equal((await queue.runNext(handlers)).job.action,'verifyGeneration');
  await queue.runNext(handlers);
  const full=await queue.plan();
  assert.equal(full.active,2);
  assert.equal(full.next,null);
  assert.ok(full.waitMs>0);
  await store(items[0],'首图待目检');
  assert.equal((await queue.plan()).next.action,'review');
  const broken=await queue.runNext({review(){throw Error('模拟异常');}});
  assert.equal(broken.error,'模拟异常');
  assert.equal((await queue.plan()).next.item.index,3);
  queue.resume(broken.job.key);
  assert.equal((await queue.plan()).next.item.index,1);
  await assert.rejects(checkedDelivery(caseDir),/第 1 项/);
  await withCaseLock(items[0].casePath,async()=>{
    await assert.rejects(withCaseLock(items[0].casePath,async()=>{}),{code:'EEXIST'});
  });
  for (const item of items) {
    const shortCode='abc0'+item.index;
    const detail={shortCode,detailUrl:'https://a1.art/zh/'+shortCode,publishedVerifiedAt:1};
    await store(item,'详情已核验',{...detail,detailResourceVerified:true,
      a1Flow:{stage:'详情已核验',...detail,expected:{prompt:'图'+item.index},
        rework:[{previousPrompt:'原词',reason:'镜头偏低'}]}});
  }
  assert.deepEqual((await checkedDelivery(caseDir)).map(i=>i.code),['abc01','abc02','abc03','abc04']);
  const examples=await findA1Examples(workDir,items[1]);
  assert.equal(examples[0].prompt,'图2');
  assert.equal(examples[0].reason,'镜头偏低');
  assert.deepEqual(await findA1Examples(workDir,{...items[1],theme:'其他'}),[]);
  const restoredPlan=await createA1Scheduler({caseDir}).plan();
  assert.equal(restoredPlan.completed,4);
  assert.equal(restoredPlan.next,null);
  const fourth=JSON.parse(await readFile(items[3].casePath,'utf8'));
  const duplicate={shortCode:'abc01',detailUrl:'https://a1.art/zh/abc01'};
  await writeFile(items[3].casePath,JSON.stringify({...fourth,...duplicate,a1Flow:{...fourth.a1Flow,...duplicate}}));
  await assert.rejects(checkedDelivery(caseDir),/第 4 项/);
  await writeFile(items[3].casePath,await readFile(items[0].casePath));
  await assert.rejects(checkedDelivery(caseDir),/第 4 项/);
  console.log('Scheduler passed: serial dispatch, capacity, fairness, recovery, ordered delivery and locks');
} finally {await rm(workDir,{recursive:true,force:true});}
