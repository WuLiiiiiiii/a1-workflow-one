// 仅整理已有证据与持久化状态，不操作站内，也不推断未观察到的发布成功。
import {open, unlink, readFile, writeFile, rename} from 'node:fs/promises';
import {dirname,join} from 'node:path';

// 两个入口共享同一把锁。兼容旧版节点执行留下的锁，不猜测其是否已失效。
export async function withCaseLock(casePath, work) {
  const path=casePath+'.flow-lock';
  const lock=await open(path,'wx');
  try {
    await lock.writeFile(String(process.pid));
    await readFile(casePath+'.node-lock').then(()=>{
      throw Error('存在旧版节点锁，请先核对原执行');
    },error=>{ if (error.code!=='ENOENT') throw error; });
    return await work();
  } finally {
    await lock.close();
    await unlink(path);
  }
}

export function reconcileA1Record(record) {
  const flow=record.a1Flow;
  if (!flow) return record;
  // 旧版发布后修订可能仍携带上轮顶层短码，不能覆盖当前轮进度。
  const previous=flow.publishedRevisions?.at(-1);
  if (previous && !flow.publishedVerifiedAt && !(record.publishedVerifiedAt>previous.at)) return record;
  const code=record.detailUrl?.match(/^https:\/\/a1\.art\/zh\/([a-z0-9]{5,8})\/?$/)?.[1];
  const hasPublishedEvidence=code && code===record.shortCode && Number.isFinite(record.publishedVerifiedAt);
  if (!hasPublishedEvidence) return record;
  const reconciled=structuredClone(record);
  const state=reconciled.a1Flow;
  const verified=record.detailResourceVerified===true || !!state.detailVerification;
  // 顶层人工完成记录优先于中途退出的宏快照；只采用已保存的最终字段。
  Object.assign(state,{
    stage:verified ? '详情已核验' : '发布已尝试',
    detailUrl:record.detailUrl,shortCode:code,
    publishedVerifiedAt:record.publishedVerifiedAt,
    baseImage:record.baseImage ?? state.baseImage,
    refinedImage:record.refinedImage ?? state.refinedImage,
    detailImage:record.detailImage ?? state.detailImage,
    detailVerification:record.detailVerification ?? state.detailVerification,
  });
  state.expected={...state.expected,
    ...(record.finalPrompt && {prompt:record.finalPrompt}),
    ...(record.region && {region:record.region}),
  };
  return reconciled;
}

export async function writeA1State(casePath,state) {
  // 每次合并磁盘上的业务字段，避免旧闭包覆盖其他步骤刚写入的最终记录。
  const latest=JSON.parse(await readFile(casePath,'utf8'));
  const record={...latest,a1Flow:state,receivedAt:state.receivedAt ?? latest.receivedAt,
    executionTrace:latest.executionTrace ?? join(dirname(casePath),'执行跟踪.jsonl')};
  if (state.publishedRevisions?.length && !state.shortCode) {
    for (const key of ['detailUrl','shortCode','publishedVerifiedAt','detailImage','detailVerification','detailResourceVerified','status']) {
      delete record[key];
    }
  }
  if (state.expected) {
    record.finalPrompt=state.expected.prompt;
    record.region=state.expected.region;
  }
  for (const key of ['baseImage','refinedImage','detailUrl','shortCode','publishedVerifiedAt','detailImage','detailVerification']) {
    if (state[key]!==undefined) record[key]=state[key];
  }
  if (state.shortCode) {
    record.detailResourceVerified=state.stage==='详情已核验';
    record.status=state.stage==='详情已核验' ? '已发布并核验' : '已发布，详情资源待核验';
  }
  const temporary=casePath+'.flow-tmp';
  await writeFile(temporary,JSON.stringify(record,null,2)+'\n');
  await rename(temporary,casePath);
  return record;
}
