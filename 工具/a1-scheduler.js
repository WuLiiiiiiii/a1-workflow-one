import {readFile, readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {readA1Batch,chooseA1Candidate} from './a1-intake.js';

const actions={
  '待制作':'submit','配置中':'submit','试拍已上传':'submit','草稿已绑定':'submit',
  '生成已尝试':'verifyGeneration','首图待目检':'review','待视频目检':'review','成片待目检':'review',
  '精绘已尝试':'verifyRefinement','发布设置已核对':'preparePublish','精绘待目检':'reviewRefinement',
  '视频待发布':'publish','发布已尝试':'verifyDetail',
};
const probes=new Set(['verifyGeneration','verifyRefinement','verifyDetail']);
const starts=new Set(['submit','rework','refine','changeStrategy']);
const automatic=new Set([...probes,'submit','refine','preparePublish']);
const priorities=['verifyDetail','reviewRefinement','publish','choose','preparePublish','review','refine',
  'verifyGeneration','verifyRefinement','submit','rework','changeStrategy','recover'];

// limit 只管站内生成中的数量。浏览器始终串行，每次调用最多推进一个步骤。
export function createA1Scheduler({caseDir,limit=3,pollMs=3000}) {
  if (!Number.isSafeInteger(limit) || limit<1 || !Number.isFinite(pollMs) || pollMs<0)
    throw Error('并发数或续查间隔无效');
  const paused=new Map(), last=new Map();
  let busy=false;
  async function plan() {
    const {items}=await readA1Batch(caseDir);
    const jobs=[],blocked=[];
    let active=0;
    const now=Date.now();
    function add(item,action) {
      const key=item.casePath ?? 'choose-'+item.index;
      const previous=last.get(key);
      const due=previous?.action===action ? previous.at+pollMs : 0;
      const job={key,item,action,due};
      if (paused.has(key) || item.issues.length) blocked.push({...job,reason:paused.get(key) ?? item.issues.join('，')});
      else jobs.push(job);
    }
    for (const row of items) {
      if (row.done) continue;
      const candidates=row.candidates ?? [row];
      const reviewed=c=>['首图待目检','待视频目检'].includes(c.stage) && c.review;
      if (row.candidates && candidates.every(reviewed) && candidates.some(c=>c.review.passed)) {
        add(row,'choose');
        continue;
      }
      for (const item of candidates) {
        let action=actions[item.stage] ?? 'recover';
        if (action==='verifyRefinement' && item.refinementReady) action='preparePublish';
        if (action==='verifyGeneration' || action==='verifyRefinement') active++;
        if (action==='review' && reviewed(item)) {
          if (row.candidates && !candidates.every(reviewed)) continue;
          action=!item.review.passed ? (item.needsStrategy ? 'changeStrategy' : 'rework') :
            item.video ? (item.stage==='成片待目检' ? 'preparePublish' : 'publish') : 'refine';
        }
        add(item,action);
      }
    }
    // 暂停中的生成仍会占用站内容量。
    const eligible=jobs.filter(job=>active<limit || !starts.has(job.action));
    const ready=eligible.filter(job=>job.due<=now);
    // 到期的探针不能一直抢占空位，新提交与复查按上次调度时间轮转。
    const rank=action=>['verifyGeneration','verifyRefinement','submit','rework'].includes(action)
      ? priorities.indexOf('submit') : priorities.indexOf(action);
    ready.sort((a,b)=>rank(a.action)-rank(b.action) ||
      (last.get(a.key)?.at ?? 0)-(last.get(b.key)?.at ?? 0));
    return {next:ready[0] ?? null,active,blocked,completed:items.filter(i=>i.done).length,total:items.length,
      waitMs:eligible.length ? Math.max(0,Math.min(...eligible.map(j=>j.due))-now) : null};
  }

  async function runNext(handlers={}) {
    if (busy) throw Error('当前批次正在操作浏览器');
    busy=true;
    try {
      const snapshot=await plan();
      const job=snapshot.next;
      if (!job) return snapshot;
      const {key,item,action}=job;
      const handler=handlers[action];
      if (!handler && action!=='choose' && !(automatic.has(action) && handlers.bind))
        return {...snapshot,needs:action};
      try {
        let result;
        if (handler) result=await handler(item);
        else if (action==='choose') result=await chooseA1Candidate(caseDir,item.index,{reason:'逐项通过后按评分选优'});
        else {
          const flow=await handlers.bind(item);
          if (action==='submit') result=flow.submit ? await flow.submit() : await flow.generate({submitOnly:true});
          else if (action==='refine') result=await flow.preparePublish(item.resource,{submitOnly:true});
          else if (action==='preparePublish') result=await flow.preparePublish(item.resource);
          else result=await flow[action]({timeoutMs:0,allowRetry:false});
        }
        if (result?.detailReview) paused.set(key,'详情封面待目检');
        else if (result?.ok===false && result.code!=='generation_timeout')
          paused.set(key,result.异常 || '请核验原草稿');
        if (result?.code==='generation_timeout') return {job,pending:true,result};
        return {job,result};
      } catch (error) {
        if (!probes.has(action) || !['generation_timeout','detail_timeout','refine_timeout'].includes(error.code)) {
          paused.set(key,error.message);
          return {job,error:error.message};
        }
        return {job,pending:true};
      } finally {
        last.set(key,{at:Date.now(),action});
      }
    } finally {busy=false;}
  }
  return {plan,runNext,resume:key=>{paused.delete(key);last.delete(key);}};
}

// 按原构图顺序交付。缺项、错项和撞码均不可作为完整批次返回。
export async function checkedDelivery(caseDir) {
  const {items}=await readA1Batch(caseDir);
  const codes=new Set(), results=[];
  for (const item of items) {
    const fail=()=>{throw Error('第 '+item.index+' 项未完成核验、缺少提示词或短码重复');};
    if (item.issues.length || !item.done || !item.casePath) fail();
    const state=JSON.parse(await readFile(item.casePath,'utf8'));
    const flow=state.a1NodeFlow ?? state.a1Flow;
    const detail=flow?.detail ?? flow;
    if (typeof item.shortCode!=='string') fail();
    const code=item.shortCode.slice(-5);
    const prompt=state.a1NodeFlow ? state.publishedVideo?.prompt : flow?.expected?.prompt;
    if (!flow || state.index!==item.index || state.intake?.casePath!==item.casePath || state.intake.reference!==item.reference ||
        state.shortCode!==item.shortCode || flow.stage!=='详情已核验' ||
        (state.a1NodeFlow && (state.publishedVideo?.url!==flow.publish?.url || !flow.versions?.some(v=>v.url===flow.publish?.url && v.prompt===prompt && v.review?.passed))) ||
        !state.detailResourceVerified || !Number.isFinite(detail.publishedVerifiedAt) ||
        !prompt?.trim() || detail.shortCode!==item.shortCode || detail.detailUrl!==item.detailUrl ||
        !/^https:\/\/a1\.art\/zh\/[a-z0-9]{5,8}\/?$/.test(item.detailUrl) ||
        item.detailUrl.split('/').filter(Boolean).at(-1)!==item.shortCode || codes.has(code)) fail();
    codes.add(code);
    results.push({index:item.index,code,prompt,videoPrompt:flow.expected?.video?.prompt,detailUrl:item.detailUrl});
  }
  return results;
}

// 直接检索本机已核验案例，避免维护另一份易过期的提示词副本。
export async function findA1Examples(workDir,{media,theme,audience,topic,limit=3}) {
  if (!media || !Number.isSafeInteger(limit) || limit<1) throw Error('请提供媒体类型和有效数量');
  const found=[];
  for (const dir of await readdir(workDir,{withFileTypes:true})) {
    if (!dir.isDirectory()) continue;
    const root=join(workDir,dir.name);
    const manifest=await readFile(join(root,'批次.json'),'utf8').then(JSON.parse).catch(()=>null);
    for (const item of manifest?.items ?? []) {
      if (item.media!==media || item.theme!==theme || item.audience!==audience) continue;
      const folder=join(root,String(item.index).padStart(2,'0'));
      const choice=item.variants && await readFile(join(folder,'选优.json'),'utf8').then(JSON.parse).catch(()=>null);
      if (item.variants && !choice) continue;
      const path=join(choice ? join(folder,'方案'+choice.variant) : folder,'任务与状态.json');
      const row=await readFile(path,'utf8').then(JSON.parse).catch(()=>null);
      if (!row?.detailResourceVerified || row.index!==item.index || row.intake?.reference!==item.reference) continue;
      const node=row.a1NodeFlow, flow=node ?? row.a1Flow;
      const detail=flow?.detail ?? flow;
      if (flow?.stage!=='详情已核验' || !row.shortCode || row.shortCode!==detail.shortCode ||
          !Number.isFinite(detail.publishedVerifiedAt)) continue;
      const versions=node?.versions ?? flow.videoVersions;
      const selected=versions?.find(v=>v.url===(node?.publish?.url ?? flow.baseVideo));
      const prompt=selected?.videoPrompt ?? selected?.prompt ?? flow.expected?.prompt;
      const before=node ? versions.find(v=>v.url===selected?.baseVersionUrl) : flow.rework?.at(-1);
      const reason=node ? selected?.reason : before?.reason;
      const previousPrompt=before?.previousVideoPrompt ?? before?.previousPrompt ?? before?.prompt;
      if (!prompt || !reason || !previousPrompt || previousPrompt===prompt) continue;
      if (node && !selected?.review?.passed) continue;
      found.push({topic:item.topic,prompt,previousPrompt,reason,verifiedAt:detail.publishedVerifiedAt,code:row.shortCode});
    }
  }
  return found.sort((a,b)=>Number(b.topic===topic)-Number(a.topic===topic) || b.verifiedAt-a.verifiedAt).slice(0,limit);
}
