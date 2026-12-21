import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { parseA1Intake, prepareA1Batch, readA1Batch, taskFromA1Intake } from './a1-intake.js';
import { startA1Flow } from './a1-flow.js';
import { startA1NodeFlow } from './a1-node-flow.js';


const text = value => Array.isArray(value) ? value.join('，') : value ?? '';
const cell = value => text(value).replace(/\t|\r?\n/g, ' ');

export async function prepareA1BatchFromN8n({ caseDir, handoffFile } = {}) {
  const envelope = JSON.parse(await readFile(handoffFile, 'utf8'));
  if (envelope['执行入口'] !== 'Codex 流程一') throw Error('交接文件的执行入口不匹配');
  const status = envelope['交接状态'];
  if (status === '跳过' || status === '待确认') {
    return { status, issues: envelope['待确认原因'] ?? [] };
  }
  if (status !== '待 Codex 处理') throw Error('交接状态无效');

  const handoff = envelope['选题数据'];
  const summary = handoff['第一步信息'];
  const root = handoff['主记录ID'];
  const children = handoff['子记录ID'];
  const eligible = children.length ? children : [root];
  const formal = handoff['制作记录ID'] !== undefined;
  const ids = formal ? handoff['制作记录ID'] : eligible;
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length ||
      ids.some(id => !eligible.includes(id))) {
    return { status: '待确认', issues: ['待做记录与主子记录不对应'] };
  }
  const details = new Map((handoff['记录'] ?? []).map(row => [row['记录ID'], row]));
  const references = handoff['参考图片'];
  const handoffDir = dirname(resolve(handoffFile));
  if (!Array.isArray(references) || (formal && references.some(image => !ids.includes(image['来源记录ID'])))) {
    return { status: '待确认', issues: ['参考图与制作记录不对应'] };
  }
  const sources = [];
  const lines = [];
  const issues = [];

  for (const id of ids) {
    const row = details.get(id);
    const title = row?.['选题名称'] || summary['选题名称'];
    const requirement = row?.['承接要求'] ?? (id === root ? handoff['承接要求'] : '');
    const images = references.filter(image => image['来源记录ID'] === id)
      .sort((a, b) => a['构图'] - b['构图']);
    if (formal && (!Array.isArray(row?.['待做构图']) ||
        JSON.stringify(images.map(image => image['构图'])) !== JSON.stringify([...row['待做构图']].sort((a, b) => a - b)))) {
      issues.push(`${id} 的参考图与待做构图不一致`);
      continue;
    }
    if (!title || title === '空' || !requirement || !images.length) {
      issues.push(`${id} 缺少选题名称、承接要求或参考图`);
      continue;
    }
    for (const image of images) {
      const path = image['本地路径'];
      if (formal) {
        const planned = row['构图与参考图']?.find(ref => ref['构图'] === image['构图']);
        if (!planned || planned['来源记录ID'] !== id || planned['附件序号'] !== image['附件序号'] ||
            planned['文件名'] !== image['飞书附件名'] ||
            path !== join(handoffDir, `${id}-构图${image['构图']}${extname(planned['文件名']).toLowerCase()}`)) {
          issues.push(`${id} 构图 ${image['构图']} 的参考图与飞书附件对应不符`);
          continue;
        }
      }
      const info = typeof path === 'string' && isAbsolute(path) ? await stat(path).catch(() => null) : null;
      if (!info?.isFile() || !info.size || (image['字节数'] && info.size !== image['字节数'])) {
        issues.push(`${id} 构图 ${image['构图']} 的参考图缺失或文件大小不符`);
        continue;
      }
      sources.push({ path, recordId: id, composition: image['构图'] });
    }
    const country = text(row?.['国家标签']) || summary['国家'];
    const models = row?.['模特标签'] ?? (id === root ? handoff['模特标签'] : '');
    lines.push([title, '', '', country, '', '', images.map(image => basename(image['本地路径'])).join('<br>'),
      `承接：${requirement}`, models].map(cell).join('\t'));
  }
  if (issues.length) return { status: '待确认', issues };

  const source = lines.join('\n');
  const attachments = sources.map(image => image.path);
  let rows;
  try {
    rows = parseA1Intake(source, attachments);
  } catch (error) {
    return { status: '待确认', issues: [error.message] };
  }
  if (rows.length !== sources.length) return { status: '待确认', issues: ['批次解析后的记录与参考图数量不一致'] };
  const parseIssues = rows.flatMap(row => row.issues.map(issue => `第 ${row.index} 张参考图：${issue}`));
  if (parseIssues.length) return { status: '待确认', issues: parseIssues };

  const batch = await prepareA1Batch({ caseDir, source, attachments });
  if (batch.items.length !== sources.length || batch.items.some((item, index) => item.reference !== sources[index].path)) {
    return { status: '待确认', issues: ['准备后的构图与参考图顺序不一致'] };
  }
  async function startComposition({ recordId, composition, fields, browser, home, tab,
      allowFinalPublish, clickAt, getNativeTab }) {
    const index = sources.findIndex(source => source.recordId === recordId && source.composition === composition);
    if (index < 0) throw Error(`交接中没有 ${recordId} 的构图 ${composition}`);
    const { items } = await readA1Batch(caseDir);
    const row = items[index];
    if (!row || row.reference !== sources[index].path ||
        (fields?.reference !== undefined && fields.reference !== row.reference)) {
      throw Error(`${recordId} 构图 ${composition} 的参考图与交接不符`);
    }
    if (row.done) throw Error(`${recordId} 构图 ${composition} 已发布并核验`);
    if (row.video) {
      const state=JSON.parse(await readFile(row.casePath,'utf8'));
      if (!state.a1Flow || state.a1NodeFlow) {
        return startA1NodeFlow({browser,home,tab,casePath:row.casePath,getNativeTab,allowFinalPublish,
          fields:{...fields,size:fields?.size ?? '9:16',prompt:fields?.videoPrompt ?? fields?.prompt}});
      }
    }
    const resume = row.stage !== '待制作';
    const task = resume ? undefined : taskFromA1Intake(row, fields);
    return startA1Flow({
      browser, home, tab, casePath: row.casePath, task, resume,
      allowFinalPublish, clickAt, getNativeTab,
    });
  }
  return { status, batch, sources, startComposition };
}
