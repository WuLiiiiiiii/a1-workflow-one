import {execFile} from 'node:child_process';
import {access, mkdir, writeFile} from 'node:fs/promises';
import {isAbsolute, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {sameCoverResource} from './a1-ui.js';

const groups = ['firstFrame', 'beats', 'checks'];
const text = value => typeof value === 'string' && value.trim().length > 0;
const renderComparison = fileURLToPath(new URL('./a1-video-compare.swift',import.meta.url));

export function validateVideoReferencePlan(plan, {reference, durationSeconds}, {requireEnding=true}={}) {
  if (!plan || plan.reference !== reference || plan.durationSeconds !== durationSeconds) {
    throw Error('请先保存与本条参考素材、目标秒数一致的视频拆解表');
  }
  for (const group of groups) {
    if (!Array.isArray(plan[group]) || !plan[group].length) throw Error(`视频拆解表缺少 ${group}`);
    const ids = new Set();
    for (const item of plan[group]) {
      if (!text(item?.id) || ids.has(item.id) || !text(item.expected) || typeof item.critical !== 'boolean') {
        throw Error(`视频拆解表 ${group} 需唯一 id、具体 expected 和 critical`);
      }
      if (item.rejectWhen!==undefined && !text(item.rejectWhen)) throw Error(`请填写 ${group}.${item.id} 的不通过条件`);
      if (item.continuous!==undefined && (group!=='beats' || typeof item.continuous!=='boolean')) {
        throw Error('continuous 仅用于标记需要连续检查的动作段');
      }
      ids.add(item.id);
      if (group === 'beats' && (!Number.isFinite(item.start) || !Number.isFinite(item.end) ||
          item.start < 0 || item.end <= item.start || item.end > durationSeconds)) {
        throw Error('视频拆解时间段必须落在目标时长内');
      }
      if (group === 'beats' && (item.referenceStart!==undefined || item.referenceEnd!==undefined) &&
          (!Number.isFinite(item.referenceStart) || !Number.isFinite(item.referenceEnd) ||
            item.referenceStart<0 || item.referenceEnd<=item.referenceStart)) {
        throw Error('原片时间段需同时填写有效的 referenceStart 和 referenceEnd');
      }
    }
  }
  if (!plan.firstFrame.some(item => item.critical) || !plan.beats.some(item => item.critical)) {
    throw Error('首帧和动作时间段都必须明确核心验收项');
  }
  if (requireEnding && !plan.beats.some(item=>item.critical && item.end===durationSeconds)) {
    throw Error('视频拆解表须有覆盖到目标时长终点的尾段核心验收项');
  }
  return structuredClone(plan);
}

export async function prepareVideoComparison({task,version,resultFile,outputDir}) {
  const {reference,durationSeconds,beats}=validateVideoReferencePlan(task.referencePlan,task);
  if (![reference,resultFile,outputDir].every(path=>typeof path==='string' && isAbsolute(path))) {
    throw Error('视频检视需要原片、成片及输出目录的绝对路径');
  }
  await Promise.all([reference,resultFile].map(path=>access(path).catch(error=>{
    throw Error('无法读取视频文件：'+path,{cause:error});
  })));
  await mkdir(outputDir,{recursive:true});
  const sheet=join(outputDir,'原片与成片对照.jpg');
  const timeline=join(outputDir,'抽帧时间.json');
  const points=[{target:0,label:'首帧'}];
  for (const {id,start,end,referenceStart,referenceEnd,continuous} of beats) {
    const samples=continuous
      ? [[0,'起点'],[0.25,'前段'],[0.5,'中点'],[0.75,'后段'],[1,'终点']]
      : [[0,'起点'],[0.5,'中点'],[1,'终点']];
    for (const [position,label] of samples) {
      const target=start+(end-start)*position;
      const source=referenceStart===undefined ? undefined : referenceStart+(referenceEnd-referenceStart)*position;
      points.push({target,reference:source,label:`${id} ${label}`});
    }
  }
  points.sort((a,b)=>a.target-b.target);
  points.push({target:durationSeconds,tail:true,label:'实际尾帧'});
  let report;
  try {
    const {stdout}=await promisify(execFile)('/usr/bin/swift',[
      renderComparison,reference,resultFile,sheet,JSON.stringify({durationSeconds,points}),
    ],{timeout:60000});
    report=JSON.parse(stdout);
  } catch (error) {
    throw Error('视频对照图生成失败：'+(error.stdout?.trim() || error.stderr?.trim() || error.message),{cause:error});
  }
  const measurements={durationSeconds:report.resultDurationSeconds,width:report.resultWidth,height:report.resultHeight};
  const comparison={sheet,timeline,referenceFile:reference,resultFile,resultUrl:version.url,measurements};
  await writeFile(timeline,JSON.stringify({...comparison,targetDurationSeconds:durationSeconds,...report},null,2)+'\n');
  return comparison;
}

// 与表单入口沿用相同的编码尾部容差。画幅按目标比例检查，允许少量像素取整。
export function videoIssues(task,asset) {
  const {width,height,durationSeconds:actual}=asset ?? {};
  const [w,h]=task.size.split(':').map(Number);
  const target=task.durationSeconds;
  const issues=[];
  if (![width,height,w,h].every(n=>Number.isFinite(n) && n>0) || Math.abs(width/height-w/h)>=0.02)
    issues.push('成片画幅不符，目标 '+task.size+'，实测 '+width+'×'+height);
  if (!Number.isFinite(actual) || actual<target-0.5 || actual>target+(target===6 ? 0.75 : 0.5))
    issues.push('成片时长不符，目标 '+target+' 秒，实测 '+actual+' 秒');
  return issues;
}

export function validateVideoReview(plan, review, task, resultUrl) {
  validateVideoReferencePlan(plan, task);
  if (!review || !text(review.referenceEvidence) || !text(review.resultEvidence)) {
    throw Error('视频质检需记录实际查看的参考与成片证据');
  }
  if (!URL.canParse(review.resultUrl) || !URL.canParse(resultUrl) || !sameCoverResource(review.resultUrl,resultUrl)) {
    throw Error('视频质检记录必须对应当前选中的成片资源');
  }
  if (!text(review.tailEvidence)) throw Error('视频质检需记录实际尾帧的画面证据');
  const issues = [];
  for (const group of groups) {
    const observed = review[group];
    if (!Array.isArray(observed)) throw Error(`视频质检缺少 ${group} 逐项观察`);
    const ids = observed.map(item => item.id);
    if (new Set(ids).size !== ids.length || ids.some(id => !plan[group].some(item => item.id === id))) {
      throw Error(`视频质检 ${group} 含重复或未知验收项`);
    }
    for (const expected of plan[group]) {
      const actual = observed.find(item => item.id === expected.id);
      if (!actual || !['pass','minor','fail','pending','na'].includes(actual.status) || !text(actual.evidence)) {
        throw Error(`视频质检缺少 ${group}.${expected.id} 的结论和实际画面证据`);
      }
      if (expected.continuous && !['na','pending'].includes(actual.status) &&
          (!Number.isFinite(actual.observedStart) || !Number.isFinite(actual.observedEnd) ||
            actual.observedStart<0 || actual.observedEnd<=actual.observedStart)) {
        throw Error(`视频质检 ${group}.${expected.id} 需记录实际连续看片的起止时间`);
      }
      if (expected.continuous && actual.status==='pass' &&
          (actual.observedStart>expected.start || actual.observedEnd<expected.end)) {
        issues.push(group+'.'+expected.id+' 连续看片未覆盖 '+expected.start+'–'+expected.end+' 秒');
      }
      if (['fail','pending'].includes(actual.status) || (expected.critical && actual.status !== 'pass')) {
        issues.push(`${group}.${expected.id}: ${actual.evidence}`);
      }
    }
  }
  return {passed: issues.length === 0, issues};
}

// A1 的已选项可能在 innerText 中重复渲染；使用选项自身的 title 和独立文本行。
export function readPublishValues(nodes) {
  return [...new Set(nodes.flatMap(node => [
    node.innerText || '', node.getAttribute?.('title') || '',
    ...Array.from(node.querySelectorAll?.('[title]') || []).map(child => child.getAttribute('title') || ''),
  ]).flatMap(value => value.split('\n')).map(value => value.trim()).filter(Boolean))];
}
