const videoFields = [
  'subject_definitions', 'summary', 'retention_analysis', 'detailed_description',
  'overall_soundscape', 'non_diegetic_music',
];
const sizeExpressions = [
  /(?:画幅|宽高比|长宽比|aspect\s+ratio)\s*:?\s*\d+\s*[:/∶]\s*\d+/i,
  /(?<![\d:.])(?:[1-9]\s*[:∶]\s*[1-9]|(?:16|21)\s*[:∶]\s*(?:9|10)|9\s*[:∶]\s*(?:16|21)|10\s*[:∶]\s*16)(?![\d:.])/,
  /\b\d{3,5}\s*[x×*]\s*\d{3,5}\b/i,
  /竖幅|横幅|方幅|竖屏|横屏|竖版|横版|纵向画面|横向画面/,
];

export function validateA1PromptSize(prompt) {
  const description = prompt.replace(/<d>[\s\S]*?<\/d>|"[^"\n]*"|“[^”\n]*”/gi,'').normalize('NFKC');
  const match = sizeExpressions.map(pattern=>description.match(pattern)).find(Boolean);
  if (match) throw Error(`提示词正文包含画幅或尺寸「${match[0]}」，请在 A1 参数中设置`);
}

export function validateA1VideoPrompt(prompt, inputs) {
  validateA1PromptSize(prompt);
  const body=prompt.trim().normalize('NFKC');
  const fields=[...body.matchAll(/^([a-z_]+):[ \t]*/gm)];
  if (fields[0]?.index!==0 || fields.map(field=>field[1]).join(',')!==videoFields.join(',')) {
    throw Error('视频提示词须按顺序填写 Ref2VA 六个字段');
  }
  const contents=fields.map((field,index)=>body.slice(field.index+field[0].length,fields[index+1]?.index).trim());
  if (contents.some(value=>!value) || !/^\[[^\]\n]+\]/.test(contents[1]) || !/^\[Shot 1\]/.test(contents[3])) {
    throw Error('请填写完整六段提示词、summary 的任务关系和从 [Shot 1] 开始的分镜');
  }
  const tags=/<\s*(Subject|Picture|Audio|Video|Image)\s*(\d+)\s*>/gi;
  const definitions=new Set();
  const nextNumber={subject:1,picture:1};
  const tagKey = match => match[1].toLowerCase()+' '+Number(match[2]);
  for (const line of contents[0].split('\n').filter(line=>line.trim())) {
    const tag=[...line.matchAll(tags)][0];
    const kind=tag?.[1].toLowerCase();
    if (!tag || line.trimStart().indexOf(tag[0])!==0 || !(kind in nextNumber) || Number(tag[2])!==nextNumber[kind]) {
      throw Error('素材定义须逐行使用已绑定图片的 <Subject N> 或 <Picture N>，各自从 1 连续编号');
    }
    nextNumber[kind]++;
    const imageNumbers=[...line.matchAll(/第\s*(\d+)\s*张输入图/g)].map(match=>Number(match[1]));
    if (!imageNumbers.length || imageNumbers.some(number=>number<1 || number>inputs.length)) {
      throw Error(`素材 ${tag[0]} 须注明实际使用的「第 N 张输入图」`);
    }
    definitions.add(tagKey(tag));
  }
  const references=[...body.matchAll(tags)];
  for (const tag of references) {
    if (!definitions.has(tagKey(tag))) throw Error(`提示词引用 ${tag[0]}，当前输入中没有对应绑定`);
  }
  const retained=new Set([...contents[2].matchAll(tags)].map(tagKey));
  if ([...definitions].some(tag=>!retained.has(tag))) throw Error('retention_analysis 须写明每个已定义标签的保留方式');
}
