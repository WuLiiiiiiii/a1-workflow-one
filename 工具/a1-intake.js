import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {basename, isAbsolute, join} from 'node:path';
import {initializeA1RunRecords} from './a1-run-records.js';

const audiences = new Set(['亲子家庭','宝宝儿童','单人男性','单人女性','情侣','朋友','单人通用']);
const audienceAliases = new Map([['家庭','亲子家庭']]);
const regionGroups = new Map([['印度','南亚'],['巴西','拉美'],['墨西哥','西语地区']]);
export function normalizeA1Audience(value) {
  return audienceAliases.get(value) ?? value;
}

export function resolveA1Region(region, country) {
  if (Array.isArray(region) && region.length===2 && region[1]==='墨西哥') {
    return [regionGroups.get('墨西哥'),'墨西哥'];
  }
  return region===undefined && regionGroups.has(country) ? [regionGroups.get(country),country] : region;
}
const columnFields = ['priority','projectDate','country','channel','sheetTheme','referenceLabel','brief'];
const shortColumns = [1,2,3,4,5,6,7];
const projectColumns = [1,6,4,5,2,14,15];
const videoColumns = [6,1,5,4,7,9,14];

export function normalizeA1Topic(value) {
  const topic=value.trim();
  // UsgenH3 also appears directly before English topic names in copied project titles.
  return topic.replace(/^(?:Usgen\s*H3(?:\.\d+)*(?![\d.])|H3(?:\.\d+)*(?=$|[\s_：:—–\-\p{Script=Han}]))[\s_：:—–\-]*/iu,'').trim();
}

function modelTags(value) {
  const tags = value.split(/<br\s*\/?>|[,，]/i).map(tag=>tag.trim()).filter(Boolean);
  if (!tags.length) throw Error('缺少模特标签');
  const inputs = [];
  const appearances = new Map();
  const groups = /^(?:男女合照|双人合照|三人合照|合照)$/;
  for (const tag of tags) {
    const compact = /^[^_]+_1_(男|女)_([^_]+)_普通_[1-9]\d*:[1-9]\d*$/.exec(tag);
    const [quantity,kind,...details] = compact
      ? ['1','单人',compact[1],compact[2]]
      : tag.split('、').map(s=>s.trim());
    const count = Number(quantity);
    if (!/^[1-3]$/.test(quantity) || (kind!=='单人' && !groups.test(kind))) throw Error(`无法读懂模特标签「${tag}」`);
    const sex = details.filter(s=>s==='男' || s==='女');
    const age = details.filter(s=>/^(?:青年|成年|中年|老年|老人|宝宝|婴儿|儿童|幼儿|少年|[0-9]+(?:[-–—至][0-9]+)?岁(?:以上)?)$/.test(s));
    if (kind!=='单人') {
      if (tags.length!==1 || count!==1) throw Error('请明确每个上传格对应哪张照片');
      const people = kind==='三人合照' ? 3 : kind==='合照' ? null : 2;
      return [{name:'group',kind,people,sex,age,source:tag}];
    }
    const baby=/^(宝宝|婴儿)$/.test(age[0] ?? '');
    if (age.length!==1 || details.length!==age.length+sex.length || (sex.length!==1 && !(baby && sex.length===0))) {
      throw Error(`请补充或核对「${tag}」的性别和年龄标签`);
    }
    const name = baby ? 'baby' :
      /儿童|幼儿|少年/.test(age[0]) ? (sex[0]==='男'?'boy':'girl') : (sex[0]==='男'?'man':'woman');
    for (let index=0; index<count; index++) {
      const number=(appearances.get(name) ?? 0)+1;
      appearances.set(name,number);
      inputs.push({name:number===1 ? name : name+number,kind,people:1,sex:sex[0] ?? null,age:age[0],source:tag});
    }
  }
  if (inputs.length>3) throw Error('该行超过三个单人输入，请核对上传方式');
  return inputs;
}

function cellsOf(line) {
  const values = line.includes('\t') ? line.split('\t') : line.trim().replace(/^\||\|$/g,'').split('|');
  return values.map(cell=>cell.trim());
}

function handoffOf(brief) {
  const handoff=brief?.split(/<br\s*\/?>/i).find(line=>/^\s*承接\s*[:：]/.test(line)) ?? '';
  return handoff.replace(/^\s*承接\s*[:：]\s*/, '').trim();
}

function mediaOf(path) {
  if (/\.(?:png|jpe?g|webp|heic|heif|gif|avif|bmp|tiff?)$/i.test(path)) return '图片';
  if (/\.(?:mp4|mov|webm|m4v|avi|mkv|mpeg|mpg|wmv|3gp)$/i.test(path)) return '视频';
  return null;
}

function videoRequirements(requirements, issues) {
  const seconds=[...requirements.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:秒|s\b)/gi)].map(match=>Number(match[1]));
  const counts=[...requirements.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:个)?\s*构图/g)].map(match=>Number(match[1]));
  const durationRange=/\d\s*(?:[-–—~～至到/]|或)\s*\d+\s*(?:秒|s\b)/i.test(requirements);
  const countRange=/\d\s*(?:[-–—~～至到/]|或)\s*\d+\s*(?:个)?\s*构图/.test(requirements);
  if (seconds.length!==1 || !Number.isSafeInteger(seconds[0]) || seconds[0]<1 || durationRange) issues.push('请核对承接栏的成片秒数');
  if (counts.length && (counts.length!==1 || !Number.isSafeInteger(counts[0]) || counts[0]<1 || countRange)) {
    issues.push('请核对承接栏的构图数');
  }
  return {requirements,durationSeconds:seconds[0] ?? null,compositionCount:counts[0] ?? 1};
}

export function parseA1Intake(source, attachments=[]) {
  if (typeof source!=='string' || !Array.isArray(attachments) || attachments.some(path=>typeof path!=='string' || !isAbsolute(path))) {
    throw Error('请传入飞书原文及按用户给出顺序排列的附件绝对路径');
  }
  const rows=[];
  const lines=source.split(/\r?\n/);
  for (const [offset,line] of lines.entries()) {
    const cells=cellsOf(line);
    const title=cells[0];
    const [rawAudience,theme,rawTopic,sourceMedia,version,...extra]=title.split(/[+＋]/).map(s=>s.trim());
    const audience=normalizeA1Audience(rawAudience);
    if (!rawTopic || !sourceMedia || !version) continue;
    const videoLayout=sourceMedia==='视频' && cells.length>=18 && /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(cells[1]);
    const projectLayout=cells.length>=16 && (sourceMedia==='视频' || /^(?:素材|模特|承接|模[板版])\s*[:：]/.test(cells[15]));
    const columns=videoLayout ? videoColumns : projectLayout ? projectColumns : shortColumns;
    const fields=Object.fromEntries(columnFields.map((field,index)=>[field,cells[columns[index]]]));
    const topic=normalizeA1Topic(rawTopic);
    const row={index:rows.length+1,sourceLine:offset+1,source:line,title,audience,theme,topic,sourceMedia,version,
      ...fields,inputs:[],issues:[]};
    rows.push(row);
    if (extra.length || !audiences.has(audience) || !['图片','视频'].includes(sourceMedia) || !['原','通用','竞'].includes(version)) {
      row.issues.push('请核对项目名中的受众、素材类型和版本');
    }
    if (!row.topic) row.issues.push('缺少核心选题名称');
    if (!row.country) row.issues.push('缺少项目国家');
    const region=resolveA1Region(undefined,row.country);
    if (region) row.region=region;
    if (videoLayout && cells[17]) {
      const size=cells[17].replace(/\s/g,'');
      if (/^[1-9]\d*:[1-9]\d*$/.test(size)) row.size=size;
      else row.issues.push('请核对视频画幅');
    }
    const rawTags=projectLayout ? cells[videoLayout?10:11]
      : cells.find((cell,index)=>index>7 && /[1-3]、(?:单人|[男女双三人]*合照)/.test(cell));
    try {row.inputs=modelTags(rawTags ?? '');}
    catch (error) {row.issues.push(error.message);}
    row.requirements=handoffOf(row.brief);
  }
  if (!rows.length) throw Error('没有读到项目行，支持飞书复制的制表符表格和 Markdown 表格');

  const references=rows.flatMap(row=>{
    const label=row.referenceLabel ?? '';
    const names=label.split(/<br\s*\/?>|[,，、]/i).map(name=>name.trim()).filter(Boolean);
    const multipleImages=names.length>1 && names.every(name=>mediaOf(name)==='图片');
    const entries=multipleImages ? names : [label];
    return entries.map((name,index)=>({row,name,...(multipleImages && {referenceIndex:index+1})}));
  });
  // 飞书可能将同名图片保存为不同本地文件。只在整批附件数量一致时依据用户顺序匹配。
  const repeatedLabel=references.length>1 && mediaOf(references[0].name)==='图片' &&
    references.every(({name})=>name===references[0].name);
  const ordered=repeatedLabel && attachments.length===references.length &&
    attachments.every(path=>mediaOf(path)==='图片') && new Set(attachments).size===attachments.length;
  const used=new Set();
  return references.map(({row,name,referenceIndex},index)=>{
    const exact=attachments.filter(path=>basename(path)===name);
    const reference=ordered ? attachments[index] : !repeatedLabel && exact.length===1 ? exact[0] : null;
    const requirements=row.requirements;
    const media=/\d+(?:\.\d+)?\s*(?:秒|s\b)|(?:制作|生成|复刻|输出)\s*(?:短)?视频|(?:^|[，。；,\s])(?:短)?视频(?:[，。；,\s]|$)/i.test(requirements) ? '视频' :
      /(?:制作|生成|复刻|输出)\s*(?:图片|照片|静态图)|^(?:图片|照片|静态图)(?:[，。；,\s]|$)/.test(requirements) ? '图片' :
      mediaOf(reference ?? name) ?? row.sourceMedia;
    const item={...row,index:index+1,media,issues:[...row.issues],
      ...((referenceIndex || media==='视频') && {rowIndex:row.index}),...(referenceIndex && {referenceIndex})};
    if (media==='视频') {
      item.video=videoRequirements(requirements,item.issues);
      if (reference && mediaOf(reference)==='图片') item.issues.push('缺少唯一对应的参考视频');
    }
    if (!reference || used.has(reference)) {
      item.issues.push(media==='视频' ? '缺少唯一对应的参考视频' : '缺少唯一对应的参考图');
      return item;
    }
    used.add(reference);
    item.reference=reference;
    item.referenceMatch=ordered ? '用户提供顺序' : '文件名';
    return item;
  });
}

export async function prepareA1Batch({caseDir,source,attachments,receivedAt=Date.now()}) {
  if (!isAbsolute(caseDir)) throw Error('案例目录须为绝对路径');
  const rows=parseA1Intake(source,attachments);
  await mkdir(caseDir,{recursive:true});
  const manifest=join(caseDir,'批次.json');
  const items=[];
  for (const row of rows) {
    const count=row.issues.length ? 1 : row.video?.compositionCount ?? 1;
    for (let compositionIndex=1; compositionIndex<=count; compositionIndex++) {
      const index=items.length+1;
      items.push({...row,index,...(row.video && {rowIndex:row.rowIndex ?? row.index,compositionIndex}),
        casePath:join(caseDir,String(index).padStart(2,'0'),'任务与状态.json')});
    }
  }
  const batch={receivedAt,source,attachments,items};
  // 批次清单先写入，条目文件可按清单幂等补建，已有进度从原文件读取。
  try {await writeFile(manifest,JSON.stringify(batch,null,2)+'\n',{flag:'wx'});}
  catch (error) {
    if (error.code!=='EEXIST') throw error;
    const saved=JSON.parse(await readFile(manifest,'utf8'));
    if (saved.source!==source || JSON.stringify(saved.attachments)!==JSON.stringify(attachments)) {
      throw Error('此目录已有另一批项目，请使用原案例或为新批次选择新目录');
    }
  }
  return readA1Batch(caseDir);
}

// 反推词与模特挑选仍由本次任务提供，业务字段直接沿用对应飞书行。
export function taskFromA1Intake(row,{title,finalTitle=title,prompt,videoPrompt,referencePlan,files,region=row.region,
  theme=row.theme,topicMode='auto'}={}) {
  if (row.issues.length) throw Error(`第 ${row.index} 行：${row.issues.join('，')}`);
  const inputs=row.inputs.map(({name})=>({name,file:files?.[name]}));
  if (inputs.some(({file})=>typeof file!=='string' || !isAbsolute(file))) throw Error('请按本行槽位名称绑定已核对的试拍图');
  region=resolveA1Region(region,row.country);
  if (!region) throw Error(`请在 A1 中核对「${row.country}」的地区路径`);
  const video=row.video && {prompt:videoPrompt,durationSeconds:row.video.durationSeconds,
    ...(referencePlan && {referencePlan})};
  return {title,finalTitle,prompt,inputs,region,theme,topicMode,...(video && {video}),
    audience:row.audience,topic:row.topic,reference:row.reference};
}

export async function readA1Batch(caseDir) {
  const batch=JSON.parse(await readFile(join(caseDir,'批次.json'),'utf8'));
  const items=[];
  for (const item of batch.items) {
    await mkdir(join(caseDir,String(item.index).padStart(2,'0')),{recursive:true});
    try {
      await writeFile(item.casePath,JSON.stringify({receivedAt:batch.receivedAt,index:item.index,intake:item},null,2)+'\n',{flag:'wx'});
    } catch (error) {
      if (error.code!=='EEXIST') throw error;
    }
    const state=JSON.parse(await readFile(item.casePath,'utf8'));
    const flow=state.a1NodeFlow ?? state.a1Flow;
    if (!flow) await initializeA1RunRecords(item.casePath).catch(error=>{
      console.warn(`A1 执行记录初始化失败（${item.casePath}）：${error.message}`);
    });
    const done=flow?.stage==='详情已核验' && !!state.shortCode && flow.publishedRevisionActive!==true;
    items.push({...item,stage:flow?.stage ?? '待制作',draftUrl:flow?.draftUrl ?? null,
      detailUrl:state.detailUrl ?? null,shortCode:done ? state.shortCode : null,done,
      draftToFirstGenerateMs:flow?.draftToFirstGenerateMs ?? null});
  }
  const next=items.find(item=>!item.done && !item.issues.length) ?? null;
  return {...batch,items,next};
}
