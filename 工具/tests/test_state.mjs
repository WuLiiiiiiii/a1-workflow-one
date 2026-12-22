import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {reconcileA1Record,writeA1State} from '../a1-state.js';

const root=await mkdtemp(join(tmpdir(),'a1-state-'));
try {
  const record={receivedAt:1,publishedVerifiedAt:10,shortCode:'abc12',detailUrl:'https://a1.art/zh/abc12',
    finalPrompt:'最终提示词',region:['拉美','巴西'],baseImage:'base',refinedImage:'refined',
    detailResourceVerified:false,a1Flow:{stage:'草稿已绑定',revision:2,expected:{prompt:'首版词',region:['南美洲','巴西']}}};
  const pending=reconcileA1Record(record);
  assert.equal(pending.a1Flow.stage,'发布已尝试');
  assert.equal(pending.a1Flow.expected.prompt,'最终提示词');
  assert.deepEqual(pending.a1Flow.expected.region,['拉美','巴西']);
  assert.equal(record.a1Flow.stage,'草稿已绑定');
  const checked=reconcileA1Record({...record,detailResourceVerified:true});
  assert.equal(checked.a1Flow.stage,'详情已核验');
  const mismatch={...record,shortCode:'wrong'};
  assert.deepEqual(reconcileA1Record(mismatch),mismatch);
  const file=join(root,'case.json');
  await writeFile(file,JSON.stringify({...record,concurrentField:'保留其他步骤的记录'}));
  await writeA1State(file,{...checked.a1Flow,expected:{prompt:'更新词',region:['拉美','巴西']}});
  const saved=JSON.parse(await readFile(file,'utf8'));
  assert.equal(saved.concurrentField,'保留其他步骤的记录');
  assert.equal(saved.finalPrompt,'更新词');
  assert.equal(saved.detailResourceVerified,true);
  assert.equal(saved.publishedVerifiedAt,10);
  assert.equal(saved.executionTrace,join(root,'执行跟踪.jsonl'));
  assert.equal(saved.a1Flow.stage,'详情已核验');
  const revisionFile=join(root,'revision.json');
  await writeFile(revisionFile,JSON.stringify({shortCode:'abc12',detailUrl:'https://a1.art/zh/abc12',publishedVerifiedAt:10,
    detailResourceVerified:true,finalPrompt:'旧词',baseImage:'旧图',a1Flow:{stage:'草稿已绑定',publishedRevisionActive:true,expected:{prompt:'新词'}}}));
  const active=JSON.parse(await readFile(revisionFile));
  const reconciledRevision=reconcileA1Record(active);
  assert.equal(reconciledRevision.a1Flow.stage,'草稿已绑定');
  const {publishedRevisionActive,...legacyFlow}=active.a1Flow;
  const legacy={...active,a1Flow:{...legacyFlow,
    publishedRevisions:[{snapshot:{publishedVerifiedAt:active.publishedVerifiedAt}}]}};
  assert.equal(reconcileA1Record(legacy).a1Flow.stage,'草稿已绑定');
  assert.equal(reconcileA1Record(legacy).a1Flow.expected.prompt,'新词');
  await writeA1State(revisionFile,reconciledRevision.a1Flow);
  const revisionSaved=JSON.parse(await readFile(revisionFile));
  assert.equal(revisionSaved.shortCode,undefined);
  assert.equal(revisionSaved.detailUrl,undefined);
  assert.equal(revisionSaved.finalPrompt,'新词');
  console.log('State passed: published reconciliation, pending detail preserved, final fields synchronized, concurrent fields retained');
} finally {await rm(root,{recursive:true,force:true});}
