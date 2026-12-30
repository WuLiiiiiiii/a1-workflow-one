import {appendFile, mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {basename, dirname, join} from 'node:path';

const steps = ['核对任务与草稿', '配置并上传试拍模特', '生成并核验试拍', '对照质检与修订', '发布', '详情核验'];
const phases = {
  任务已核对: [0, '进行中'], 创建草稿已尝试: [0, '进行中'], 创建草稿待核验: [0, '进行中'],
  草稿已绑定: [1, '未开始'], 配置中: [1, '未开始'], 试拍已上传: [2, '未开始'],
  生成已尝试: [2, '进行中'], 首图待目检: [3, '未开始'], 成片待目检: [3, '未开始'], 待视频目检: [3, '未开始'],
  精绘已尝试: [3, '进行中'], 发布设置已核对: [3, '进行中'], 精绘待目检: [3, '进行中'],
  舞蹈成片已核验: [4, '未开始'], 视频待发布: [4, '未开始'], 发布已尝试: [4, '进行中'], 详情已核验: [steps.length, '已结束'],
};
const operationSteps = {
  bindDraft:0, rebindInputs:1, generate:1, submit:1, regenerate:3, verifyGeneration:2, retryGeneration:2,
  setVideoReferencePlan:3, prepareReview:3, recordReview:3, preparePublish:3, verifyRefinement:3, selectVideoVersion:3,
  publish:4, verifyDetail:5, confirmDetailCover:5, beginPublishedRevision:3,
};
const traceEvents = new Set([
  'step_end', 'generation_submitted', 'generation_retry_same_draft', 'generation_retry_submitted',
  'generation_result_observed', 'asset_reviewed', 'rework_requested', 'macro_error', 'wait_probe_error', 'wait_timeout',
  'prompt_input_mismatch', 'ax_error',
]);

export function recordsDirectory(casePath) {
  return basename(casePath)==='任务与状态.json' ? dirname(casePath) : casePath+'.执行记录';
}

export async function initializeA1RunRecords(casePath, files=['state.md','log.md']) {
  const directory=recordsDirectory(casePath);
  await mkdir(directory,{recursive:true});
  for (const file of files) {
    const template=await readFile(new URL(`../流程1/${file}`,import.meta.url));
    await writeFile(join(directory,file),template,{flag:'wx',mode:0o600}).catch(error=>{
      if (error.code!=='EEXIST') throw error;
    });
  }
}

export function createA1RunRecords(casePath) {
  const directory = recordsDirectory(casePath);
  const statePath = join(directory,'state.md');
  const logPath = join(directory,'log.md');
  let stage, operation, step, warned=false, lastState;

  async function record(write) {
    try {
      await mkdir(directory,{recursive:true});
      await write();
    } catch (error) {
      // State and log are views of the run. An I/O failure here must not change a submit outcome.
      if (!warned) console.warn(`A1 执行记录写入失败（${directory}）：${error.message}`);
      warned=true;
    }
  }

  async function state(activity, reason) {
    const [current, currentStatus] = phases[stage] ?? [0,'未开始'];
    const rows = steps.map((name,index)=>{
      const base = index<current ? '已结束' : index===current ? currentStatus : '未开始';
      return `| ${name} | ${activity && index===step && base!=='已结束' ? activity : base} |`;
    });
    const content = [`- 流程阶段：${stage ?? '尚未建立'}`, ...(activity ? [`- 当前操作：\`${operation}\``] : []),
      '', '| 步骤 | 状态 |', '| --- | --- |', ...rows].join('\n');
    const detail = reason ? '\n\n'+String(reason).split(/\r?\n/).map(line=>`> ${line}`).join('\n') : '';
    const snapshot = content+detail;
    if (snapshot===lastState) return;
    await record(async()=>{
      await writeFile(statePath+'.tmp',`# 流程 1 执行状态\n\n- 更新时间：${new Date().toISOString()}\n${snapshot}\n`,{mode:0o600});
      await rename(statePath+'.tmp',statePath);
      lastState=snapshot;
    });
  }

  async function log(label, details={}) {
    const fields = Object.entries(details).flatMap(([key,value])=>
      value==null || value==='' ? [] : [`${key}=${JSON.stringify(value)}`]);
    const time = new Date().toISOString();
    const lines = [`- ${time} ${label}`, ...fields.map(field=>`  - ${field}`)].join('\n');
    await record(()=>appendFile(logPath,lines+'\n',{mode:0o600}));
  }

  async function checkpoint(nextStage) {
    if (nextStage===stage) return;
    const previous=stage ?? '尚未建立';
    stage=nextStage;
    step=phases[stage]?.[0] ?? step;
    await log('阶段更新',{操作:operation,从:previous,到:stage});
    await state(operation==='bindDraft' && step!==0 ? undefined : '进行中');
  }

  async function run(name, savedStage, work) {
    operation=name;
    step=operationSteps[name];
    stage=savedStage;
    lastState=undefined;
    const startedAt=Date.now();
    if (name==='bindDraft') await record(()=>initializeA1RunRecords(casePath,['log.md']));
    await log('开始',{操作:name,阶段:stage});
    await state('进行中');
    async function failure(error, pending) {
      const message=String(error?.message ?? error);
      await log(pending ? '待核验' : '失败',{操作:name,阶段:stage,耗时毫秒:Date.now()-startedAt,
        错误码:error?.code,原文:message,后续:pending ? '在原页面核验当前结果' : undefined});
      await state(pending ? '进行中' : '失败',pending ? '结果待在原页面核验，详见 log.md。' : '异常原文见 log.md。');
    }
    try {
      const result=await work();
      if (result?.异常) {
        await failure({message:result.异常,code:result.code},
          Boolean(result.生成核验 && result.生成核验.提交状态!=='未提交' && result.code!=='generation_failed'));
      } else if (result?.passed===false) {
        await log('质检未通过',{操作:name,阶段:stage,原文:result.issues?.join('；') || result.reason});
        await state('失败','质检未通过，按已记录的偏差处理');
      } else {
        await log(result?.ok===false || result?.detailReview ? '待核验' : '操作结束',
          {操作:name,阶段:stage,耗时毫秒:Date.now()-startedAt});
        await state(result?.detailReview ? '进行中' : undefined, result?.detailReview ? '等待目检详情封面。' : undefined);
      }
      return result;
    } catch (error) {
      // 意图已经落盘时，点击回执丢失仍可能表示服务器已接收操作。
      const uncertainSubmit = stage!==savedStage && error?.actionNotInvoked!==true &&
        ((name==='submit' && stage==='生成已尝试') || (name==='publish' && stage==='发布已尝试'));
      const pending = (stage==='生成已尝试' && error?.code==='generation_timeout') ||
        (stage==='发布已尝试' && error?.code==='detail_timeout') ||
        (['精绘已尝试','发布设置已核对'].includes(stage) &&
          ['refine_timeout','refine_submission_unknown'].includes(error?.code)) || uncertainSubmit;
      await failure(error,pending);
      throw error;
    }
  }

  return {run,checkpoint,
    detail:async()=>{step=5; await state('进行中');},
    trace:async event=>{
      if (!traceEvents.has(event.event)) return;
      const {name,macro,code,error,state,passed,reason,attempt,issue,status,duration_ms,waitedMs}=event;
      await log(event.event,{操作:operation,步骤:name ?? macro ?? state,状态:status,耗时毫秒:duration_ms ?? waitedMs,
        错误码:code,原文:error ?? issue ?? reason,质检通过:passed,尝试次数:attempt});
    }};
}
