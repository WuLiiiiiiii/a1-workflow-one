import {withCaseLock} from './a1-state.js';
import {access, readFile, rename, writeFile} from 'node:fs/promises';
import {dirname, isAbsolute, join} from 'node:path';
import {assertChosen, taskFromA1Intake} from './a1-intake.js';
import {readControl, sameCoverResource, waitForState} from './a1-ui.js';
import {videoIssues, prepareVideoComparison, validateVideoReferencePlan, validateVideoReview, readPublishValues} from './a1-video-review.js';
import {createA1RunRecords, recordsDirectory} from './a1-run-records.js';
import {validateA1VideoPrompt} from './a1-prompt.js';

const draftRoute = /^https:\/\/a1\.art\/zh\/build-flow\/[a-z0-9]+\/?$/;
const detailRoute = /^https:\/\/a1\.art\/zh\/([a-z0-9]{5,8})\/?$/;
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const visible = locator => locator.filter({visible:true});
const timeout = {timeout:5000};


function readGraph() {
  const nodes = [...document.querySelectorAll('.react-flow__node')];
  return {
    inputs: nodes.flatMap(node => {
      const input = node.querySelector('[id^="input_"]');
      const source = node.querySelector('.react-flow__handle.source');
      return input && source ? [{id:source.dataset.nodeid, name:input.querySelector('input')?.value || node.innerText.trim()}] : [];
    }),
    generators: nodes.flatMap(node => {
      const generator = node.querySelector('[id^="output_"] input');
      const port = node.querySelector('.react-flow__handle.target, .react-flow__handle.source');
      return generator && port ? [{id:port.dataset.nodeid,name:generator.value}] : [];
    }),
    edges: [...document.querySelectorAll('.react-flow__edge')].map(edge => edge.getAttribute('aria-label')),
  };
}

function readDescription(editor) {
  return [...editor.children].map(paragraph => [...paragraph.querySelectorAll('[data-slate-string]')]
    .map(span => span.textContent).join('')).join('\n');
}

function hasFullDescriptionSelection(editor, description) {
  const selection = getSelection();
  const content = value => value.replace(/[\s\u200B\uFEFF]+/g, '');
  return !!selection && editor.contains(selection.anchorNode) && editor.contains(selection.focusNode) &&
    content(selection.toString()) === content(description);
}

function readReadyInputUrls(images) {
  return images.filter(image => image.complete && image.naturalWidth > 0 &&
    /^https:\/\/a1cdn\.a1\.art\//.test(image.currentSrc)).map(image => image.currentSrc);
}

function readVideos(videos, includeLoading=false) {
  return videos.flatMap(video=>{
    const {videoWidth:width,videoHeight:height,duration:durationSeconds}=video;
    if (video.currentSrc && video.readyState>=2 && Number.isFinite(durationSeconds) &&
        durationSeconds>0 && width>0 && height>0) return [{url:video.currentSrc,width,height,durationSeconds}];
    const url=video.currentSrc || video.src;
    return includeLoading && /^https:\/\/a1cdn\.a1\.art\//.test(url) ? [{url}] : [];
  });
}

function stageTiming(startedAt) {
  const endedAt=Date.now();
  return {startedAt,endedAt,durationMs:endedAt-startedAt};
}

function setReviewResult(version,checklist,result,startedAt) {
  version.review={checklist,...result};
  if (Number.isFinite(startedAt) && startedAt<=Date.now()) {
    (version.timing ??= {}).review=stageTiming(startedAt);
  }
}

function verifiedPublication(state) {
  const detail=state?.detail;
  if (!detail?.shortCode || detailRoute.exec(detail.detailUrl)?.[1]!==detail.shortCode ||
      !Number.isFinite(detail.publishedVerifiedAt) || !state.publish?.url) return null;
  const version=state.versions?.find(candidate=>sameCoverResource(candidate.url,state.publish.url));
  if (!version?.prompt?.trim()) return null;
  const {width,height,durationSeconds}=version.comparison?.measurements ?? version;
  return {...detail,prompt:version.prompt,url:version.url,width,height,durationSeconds,
    settingsDurationSeconds:state.task.durationSeconds,size:state.task.size};
}

export function latestVerifiedNodeVideoPublication(records) {
  const candidates=records.flatMap(record=>[record.publishedVideo,verifiedPublication(record.a1NodeFlow)])
    .filter(publication=>publication?.shortCode && Number.isFinite(publication.publishedVerifiedAt) &&
      typeof publication.url==='string' && publication.prompt?.trim() &&
      detailRoute.exec(publication.detailUrl)?.[1]===publication.shortCode);
  if (new Set(candidates.map(publication=>publication.shortCode)).size>1) {
    throw Error('交付记录对应不同滤镜短码');
  }
  return candidates.sort((a,b)=>b.publishedVerifiedAt-a.publishedVerifiedAt)[0] ?? null;
}

function nodeTaskFromIntake(row, fields) {
  if (row.media!=='视频' || !row.video) throw Error('节点视频宏需要视频承接行');
  const {title,inputs,region,theme,topicMode,audience,topic,reference,video}=taskFromA1Intake(row,{
    ...fields,videoPrompt:fields.prompt,
  });
  return {
    title,region,theme,topicMode,audience,topic,reference,prompt:video.prompt,referencePlan:video.referencePlan,
    durationSeconds:video.durationSeconds,size:row.size ?? fields.size,
    inputs:inputs.map(({name,file})=>({name:fields.names?.[name] ?? name[0].toUpperCase()+name.slice(1),file})),
  };
}

export async function startA1NodeFlow({
  browser, home, tab, getNativeTab, casePath, task, fields = {}, allowFinalPublish = false,
}) {
  if (!isAbsolute(casePath || '') || typeof getNativeTab !== 'function') throw Error('需要案例绝对路径和 CUA 原生标签绑定');
  const readCase = async () => JSON.parse(await readFile(casePath, 'utf8'));
  const runRecords = createA1RunRecords(casePath);

  async function withCase(name, work) {
    return withCaseLock(casePath,async()=>{
      const record = await readCase();
      if (record.a1Flow || (record.shortCode && !record.a1NodeFlow)) throw Error('案例已有其他流程或发布记录');
      const state = record.a1NodeFlow;
      async function save(next, publication=verifiedPublication(next)) {
        const latest = await readCase();
        latest.a1NodeFlow = next;
        if (publication) {
          Object.assign(latest,{
            publishedVideo:publication,detailUrl:publication.detailUrl,shortCode:publication.shortCode,
            publishedVerifiedAt:publication.publishedVerifiedAt,finalPrompt:publication.prompt,baseVideo:publication.url,
            region:next.task.region, detailResourceVerified:true,status:'已发布并核验',
          });
        }
        const temporary = casePath + '.node-tmp';
        await writeFile(temporary, JSON.stringify(latest,null,2)+'\n');
        await rename(temporary,casePath);
        await runRecords.checkpoint(next.stage);
      }
      const stage=state?.publish && !state.detail ? '发布已尝试' : state?.stage;
      return await runRecords.run(name, stage, ()=>work(state, save, record));
    });
  }

  const initial = await withCase('bindDraft', async (state,save,record) => {
    if (state?.draftUrl) return state;
    if (state && !tab) throw Error('草稿创建状态待核验。找到对应的原编辑页后显式传入 tab');
    const config = state?.task ?? task ?? (record.intake && nodeTaskFromIntake(record.intake,fields));
    if (record.intake?.issues?.length || (record.intake?.country && config?.region?.[1]!==record.intake.country) ||
        (record.intake?.reference && config?.reference!==record.intake.reference) ||
        (record.intake?.video && config?.durationSeconds!==record.intake.video.durationSeconds) ||
        (record.intake?.size && config?.size!==record.intake.size)) throw Error('节点任务与承接国家、素材、时长或画幅不符');
    if (!config?.title?.trim() || !config.prompt?.trim() || !/^[1-9]\d*:[1-9]\d*$/.test(config.size) ||
        !isAbsolute(config.reference || '') || !Number.isInteger(config.durationSeconds) || config.durationSeconds<1 ||
        !Array.isArray(config.inputs) || config.inputs.length<1 || config.inputs.length>2) {
      throw Error('需要标题、完整提示词、画幅、目标时长、参考路径和 1–2 张模特图');
    }
    if (new Set(config.inputs.map(input => input.name)).size !== config.inputs.length ||
        config.inputs.some(input => !input.name?.trim() || !isAbsolute(input.file || ''))) {
      throw Error('图片输入须使用不同的页面角色名称及模特图绝对路径');
    }
    validateVideoReferencePlan(config.referencePlan, config);
    validateA1VideoPrompt(config.prompt, config.inputs);
    await Promise.all([config.reference,...config.inputs.map(input => input.file)].map(file=>access(file)));
    const next = state ?? {task:config,versions:[],uploads:{},stage:'创建草稿待核验'};
    if (!tab) {
      if (!browser || !home) throw Error('需要已绑定的 A1 首页');
      const before = new Set((await browser.tabs.list()).map(item=>item.id));
      await home.playwright.getByRole('button',{name:/^创建应用/}).click(timeout);
      const create = home.playwright.locator('.optionCard-YLQb')
        .filter({has:home.playwright.getByText('节点滤镜',{exact:true})}).getByText('创建',{exact:true});
      await create.waitFor({state:'visible',...timeout});
      await save(next);
      await create.click(timeout);
      const {id} = await waitForState('input',{timeoutMs:10000,probe:async()=>{
        const matches = (await browser.tabs.list()).filter(item=>!before.has(item.id)&&draftRoute.test(item.url));
        if (matches.length > 1) throw Error('同时出现多个节点滤镜草稿');
        return {ok:matches.length===1,id:matches[0]?.id};
      }});
      tab = await browser.tabs.get(id);
    }
    const draftUrl = await tab.url();
    if (!draftRoute.test(draftUrl)) throw Error('当前标签不是节点滤镜编辑页');
    Object.assign(next,{draftUrl,stage:'配置中'});
    await save(next);
    return next;
  });

  if (!tab) {
    const detailCandidate=initial.publish
      ? initial.publishedRevisions?.at(-1)?.detail.detailUrl ?? initial.draftUrl.replace('/build-flow/','/')
      : null;
    const matches = (await browser.tabs.list()).filter(item=>
      [initial.draftUrl,initial.detail?.detailUrl,detailCandidate].includes(item.url));
    if (matches.length!==1) throw Error('请绑定当前案例的原编辑页或详情页');
    tab = await browser.tabs.get(matches[0].id);
  }
  const q = tab.playwright;
  const role = (type,name) => visible(q.getByRole(type,{name,exact:typeof name==='string'}));
  const text = value => visible(q.getByText(value,{exact:true}));
  const graph = () => q.evaluate(readGraph);
  const generateButton = () => role('button',/^立即尝试/);
  const isGenerateReady = async button => await button.count()===1 && !(await button.evaluate(readControl)).disabled;
  const generatingAnimation = () => visible(q.locator('img[src^="https://a1cdn.a1.art/static/image/generating_animation."]'));
  const preview = () => role('heading','预览滤镜');
  const previewImages = () => q.locator('.uploaderWrapper-C1XK img');
  const readyInputUrls = () => previewImages().evaluateAll(readReadyInputUrls);

  const allInputsReady = (state,urls) => state.task.inputs.every(({name})=>urls.includes(state.uploads[name]));

  async function openPreview() {
    const blank = await q.locator('.react-flow__pane').evaluate(pane=>{
      const box = pane.getBoundingClientRect();
      for (const fraction of [.72,.82,.62]) {
        const x=Math.round(box.left+box.width*fraction),y=Math.round(box.top+box.height*.68);
        if(document.elementFromPoint(x,y)===pane) return [x,y];
      }
    });
    if (!blank) throw Error('未找到可点击的空白画布');
    await (await getNativeTab(tab)).click(blank);
    await preview().waitFor({state:'visible',...timeout});
  }

  async function configureInputs(state, save, previewUrls) {
    let current = await graph();
    const configured = current.inputs.length===state.task.inputs.length &&
      state.task.inputs.every(({name})=>state.uploads[name] &&
        current.inputs.filter(input=>input.name===name).length===1);
    if (previewUrls===undefined) {
      if (!await preview().isVisible()) {
        // 生成器面板会暂时隐藏缩略图。提交前回预览再核对实际资源。
        if (configured) return current;
        await openPreview();
      }
      previewUrls = Object.keys(state.uploads).length ? await readyInputUrls() : [];
    }
    if (configured && previewUrls.length===state.task.inputs.length && allInputsReady(state,previewUrls)) return current;
    for (const {name,file} of state.task.inputs) {
      current ??= await graph();
      const matches = current.inputs.filter(input=>input.name===name);
      const blanks = current.inputs.filter(input=>input.name==='选择名称');
      if (matches.length>1 || blanks.length>1 || current.inputs.some(input=>
        input.name!=='选择名称' && !state.task.inputs.some(expected=>expected.name===input.name))) {
        throw Error('图片节点的名称或数量与任务要求不一致');
      }
      if (!matches.length) {
        if (!blanks.length) {
          const shortcut = q.locator('.rangeLabel-Mgsi').filter({has:q.getByText('输入',{exact:true})})
            .locator('~ .itemNodeContainer-eXP5').nth(1).locator('[draggable=true]');
          await shortcut.click(timeout);
        }
        await role('button','选择名称').click(timeout);
        await visible(q.locator('.list-paso').getByText(name,{exact:true})).click(timeout);
        current = undefined;
      }

      const emptyInput = q.locator('.emptyNode-Sv4B').filter({has:q.getByText(name,{exact:true})});
      const tile = visible(q.locator('.uploaderWrapper-C1XK')).filter({has:emptyInput});
      const vacancies = await tile.count();
      if (!vacancies && state.uploads[name]) {
        if (!previewUrls.includes(state.uploads[name])) previewUrls=await readyInputUrls();
        if (previewUrls.includes(state.uploads[name])) continue;
      }
      if (vacancies!==1) {
        throw Error(`无法唯一确认 ${name} 的待上传图片槽位`);
      }
      // 上传后角色文字会消失。以本次点击的槽位跟踪缩略图，避免误认其他槽位的资源。
      const slotIndex = await tile.evaluate(element =>
        Array.from(element.parentElement.children).indexOf(element));
      if (slotIndex<0) throw Error(`无法定位 ${name} 的试拍槽位`);
      const previewImage = q.locator('.imageInputWrapper-vmKJ')
        .locator(`:scope > :nth-child(${slotIndex+1}) img`);
      const chooserPromise = q.waitForEvent('filechooser',timeout);
      await tile.locator('.emptyNode-Sv4B').click(timeout).catch(async error=>{
        await chooserPromise.catch(()=>{});
        throw error;
      });
      await (await chooserPromise).setFiles([file]);
      const {url} = await waitForState('upload',{timeoutMs:20000,intervalMs:350,probe:async()=>{
        const [url,...others] = await previewImage.evaluateAll(readReadyInputUrls);
        return {ok:!!url && others.length===0,url};
      }});
      state.uploads[name]=url;
      await save(state);
    }
  }

  async function connectInputs(state, current) {
    current ??= await graph();
    if (!current.generators.length) {
      const shortcut = q.locator('.rangeLabel-Mgsi').filter({has:q.getByText('生成器',{exact:true})})
        .locator('~ .itemNodeContainer-eXP5').filter({has:q.getByText('New',{exact:true})});
      await shortcut.locator('[draggable=true]').click(timeout);
      current = await graph();
    }
    if (current.generators.length!==1 || !/^视频生成器/.test(current.generators[0].name) ||
        current.inputs.length!==state.task.inputs.length) throw Error('图片节点或视频生成器数量不符');
    const generator = current.generators[0];
    for (const {name} of state.task.inputs) {
      const input = current.inputs.find(node=>node.name===name);
      if (!input) throw Error(`缺少 ${name} 图片节点`);
      const edge = `Edge from ${input.id} to ${generator.id}`;
      if (current.edges.includes(edge)) continue;
      const ports = await q.evaluate(({source,target})=>{
        const point = element => {
          const box=element.getBoundingClientRect();
          return [Math.round(box.left+box.width/2),Math.round(box.top+box.height/2)];
        };
        const output=document.querySelector(`.react-flow__handle.source[data-nodeid="${source}"]`);
        const inputs=[...document.querySelectorAll(`.react-flow__handle.target[data-nodeid="${target}"]`)];
        const free=inputs.find(port=>!port.classList.contains('isConnected-aX05'));
        return output&&free ? [point(output),point(free)] : null;
      },{source:input.id,target:generator.id});
      if (!ports) throw Error(`找不到 ${name} 或生成器的空闲图片端口`);
      await (await getNativeTab(tab)).drag(...ports);
      current=await graph();
      if (!current.edges.includes(edge)) throw Error(`${name} 连线未生效`);
    }
    if (current.edges.length!==state.task.inputs.length || state.task.inputs.some(({name})=>
      !current.edges.includes(`Edge from ${current.inputs.find(input=>input.name===name)?.id} to ${generator.id}`))) {
      throw Error('实际连线数量或端点不符');
    }
    return generator;
  }

  async function configureVideo(state,prompt,inputGraph) {
    const generator = await connectInputs(state,inputGraph);
    const multiImage = role('tab','智能多图');
    if (!await multiImage.isVisible()) {
      await role('button',new RegExp('^'+escape(generator.name)+'(?: |$)')).click(timeout);
      await multiImage.waitFor({state:'visible',...timeout});
    }
    if (await multiImage.getAttribute('aria-selected')!=='true') throw Error('请核对视频生成器的智能多图模式');
    const duration = q.locator('.stepper-NiLm .value-npT9');
    const readDuration = async () => Number((await duration.innerText()).trim().match(/^(\d+)s$/)?.[1]);
    let seconds = await readDuration();
    while (seconds!==state.task.durationSeconds) {
      if (!Number.isInteger(seconds)) throw Error('页面时长无法读回');
      const icon=seconds<state.task.durationSeconds ? 'base-add-24px' : 'base-minus-24px';
      await q.locator('.stepper-NiLm button').filter({has:q.locator(`iconpark-icon[name="${icon}"]`)}).click(timeout);
      const {next}=await waitForState('input',{timeoutMs:timeout.timeout,probe:async()=>{
        const next=await readDuration();
        return {ok:Number.isInteger(next) &&
          Math.abs(next-state.task.durationSeconds)<Math.abs(seconds-state.task.durationSeconds),next};
      }});
      seconds=next;
    }
    const sizeCard=visible(q.locator('.card-pjUO').filter({has:text('尺寸')}));
    const ratio=sizeCard.locator('.value-UVyM');
    const ratioMatches = async () => (await ratio.innerText(timeout)).trim()===state.task.size;
    if (!await ratioMatches()) {
      await sizeCard.locator('.build_button-Iad3').click(timeout);
      await text(state.task.size.split(':').join(' : ')).click(timeout);
      await waitForState('input',{timeoutMs:timeout.timeout,probe:async()=>({ok:await ratioMatches()})});
    }

    const editor = q.locator('.textareaContent-JpSX[data-slate-editor]');
    const existingPrompt = await editor.evaluate(readDescription);
    if (existingPrompt===prompt) return;
    await editor.click(timeout);
    const native = await getNativeTab(tab);
    if (existingPrompt.trim()) {
      await editor.press('Meta+a',timeout);
      const fullSelection = () => editor.evaluate(hasFullDescriptionSelection,existingPrompt);
      if (!await fullSelection()) {
        await editor.press('Meta+ArrowUp',timeout);
        await editor.press('Meta+Shift+ArrowDown',timeout);
        if (!await fullSelection()) throw Error('未选中完整旧视频描述');
      }
      await editor.press('Backspace',timeout);
      if ((await editor.evaluate(readDescription)).trim()) throw Error('旧视频描述未清空');
    }
    await native.paste(null,prompt,{format:'text'});
    if (await editor.evaluate(readDescription)!==prompt) throw Error('视频描述读回不符');
  }

  async function prepare(state,save,prompt) {
    if (await tab.url()!==state.draftUrl) throw Error('当前标签与案例草稿不符');
    const title = q.getByPlaceholder('滤镜标题',{exact:true});
    if (await title.evaluate(input=>input.value)!==state.task.title) {
      await title.fill(state.task.title,timeout);
      await title.press('Tab',timeout);
      if (await title.evaluate(input=>input.value)!==state.task.title) throw Error('英文滤镜标题读回不符');
    }
    const inputGraph=await configureInputs(state,save);
    await configureVideo(state,prompt,inputGraph);
    // 同一次画布点击让提示词失焦并打开预览。
    if (!await preview().isVisible()) await openPreview();
    let readyUrls=await readyInputUrls();
    if (!allInputsReady(state,readyUrls)) {
      await configureInputs(state,save,readyUrls);
      readyUrls=undefined;
    }
    await waitForState('upload',{timeoutMs:20000,probe:async()=>{
      const urls=readyUrls ?? await readyInputUrls();
      readyUrls=undefined;
      return {ok:allInputsReady(state,urls) && await isGenerateReady(generateButton())};
    }});
  }

  async function verifyGeneration({timeoutMs=20000}={}) {
    return withCase('verifyGeneration',async (state,save)=>{
      const pending=state.pendingGeneration;
      if (!pending) return state.versions.at(-1) ?? null;
      if (await tab.url()!==state.draftUrl) throw Error('当前标签与案例草稿不符');
      const {asset}=await waitForState('generation',{timeoutMs,intervalMs:800,probe:async()=>{
        const assets=await q.locator('.react-flow__node video').evaluateAll(readVideos,true);
        const fresh=assets.filter(video=>!pending.before.some(url=>sameCoverResource(url,video.url)));
        const candidateUrl=pending.resourceUrl ?? fresh[0]?.url;
        const ambiguous=fresh.some(video=>!sameCoverResource(candidateUrl,video.url));
        if (candidateUrl && !ambiguous) pending.resourceUrl=candidateUrl;
        const asset=fresh.find(video=>video.durationSeconds>0);
        return {ok:!!asset && !ambiguous,asset,ambiguous};
      }}).catch(async error=>{
        if (error.code!=='generation_timeout') throw error;
        if (pending.resourceUrl) await save(state);
        if (error.observed?.ambiguous) error.message='原草稿出现多个新视频资源，请核对本轮生成历史';
        else if (pending.resourceUrl) error.message='A1 已出现本轮视频资源，正在等待可播放，请在原草稿继续核验';
        else error.message='A1 暂未显示本轮视频资源，请核对原草稿生成历史并继续核验';
        throw error;
      });
      if (await tab.url()!==state.draftUrl) throw Error('核验时已离开原草稿');
      const {prompt,reason,baseVersionUrl,attemptedAt}=pending;
      const version={...asset,prompt,reason,...(baseVersionUrl && {baseVersionUrl})};
      const issues=videoIssues(state.task,asset);
      if (issues.length) version.review={passed:false,issues};
      if (Number.isFinite(attemptedAt)) version.timing={generation:stageTiming(attemptedAt)};
      state.versions.push(version);
      delete state.pendingGeneration;
      state.stage='待视频目检';
      await save(state);
      return version;
    });
  }

  async function prepareReview() {
    return withCase('prepareReview',async (state,save)=>{
      const version=state.versions.at(-1);
      if (state.pendingGeneration || !version) throw Error('请先调用 verifyGeneration 核验本轮成片');
      const available=path=>path ? access(path).then(()=>true,()=>false) : false;
      const {reference}=validateVideoReferencePlan(state.task.referencePlan,state.task);
      const reviewDir=join(recordsDirectory(casePath),'视频质检');
      const revision=state.publishedRevisions?.length;
      const versionDir=join(revision ? join(reviewDir,`发布后修订 ${revision}`) : reviewDir,`第 ${state.versions.length} 版`);
      const comparison=version.comparison;
      const videoReady=await available(version.reviewVideoFile);
      if (videoReady && comparison?.measurements && comparison.resultFile===version.reviewVideoFile &&
          comparison.referenceFile===reference && comparison.sheet && comparison.timeline &&
          dirname(comparison.sheet)===versionDir && dirname(comparison.timeline)===versionDir &&
          comparison.resultUrl===version.url) {
        const [sheetReady,timeline]=await Promise.all([
          available(comparison.sheet),
          readFile(comparison.timeline,'utf8').then(JSON.parse).catch(()=>null),
        ]);
        if (sheetReady && timeline?.sheet===comparison.sheet && timeline.timeline===comparison.timeline &&
            timeline.referenceFile===reference && timeline.resultFile===version.reviewVideoFile &&
            timeline.resultUrl===version.url) return comparison;
      }
      if (!await available(reference)) throw Error('找不到原片：'+reference);
      if (!videoReady) {
        if (![state.draftUrl,state.detail?.detailUrl].includes(await tab.url())) {
          throw Error('请绑定本案例原编辑页或已核验的详情页');
        }
        const videos=q.locator('video');
        const sources=await videos.evaluateAll(elements=>elements.map(video=>video.currentSrc));
        const index=sources.findIndex(url=>url && sameCoverResource(url,version.url));
        if (index<0) throw Error('当前页面未加载本轮已核验的成片');
        const result=videos.nth(index);
        const current=await result.evaluate(video=>video.currentSrc);
        if (!current || !sameCoverResource(current,version.url)) throw Error('成片位置已变化，请重试质检准备');
        const file=await result.downloadMedia();
        if (!isAbsolute(file || '') || !await available(file)) throw Error('下载后未取得可读取的成片文件');
        version.reviewVideoFile=file;
        await save(state);
      }
      version.comparison=await prepareVideoComparison({
        task:state.task,version,resultFile:version.reviewVideoFile,outputDir:versionDir,
      });
      await save(state);
      return version.comparison;
    });
  }

  function checkVersion(task,version,checklist) {
    // 以本轮对照表实测值为先，缺失时使用播放器读回。
    const review=validateVideoReview(task.referencePlan,checklist,task,version.url);
    review.issues.push(...videoIssues(task,version.comparison?.measurements ?? version));
    review.passed=review.issues.length===0;
    return review;
  }

  async function recordReview({url,checklist,startedAt,score}) {
    if (score!==undefined && (!Number.isFinite(score) || score<0 || score>100)) throw Error('评分须为 0 至 100');
    return withCase('recordReview',async (state,save)=>{
      const version=state.versions.find(candidate=>candidate.url===url);
      if (!version) throw Error('请提供本案例已核验的试拍资源');
      const result=checkVersion(state.task,version,checklist);
      setReviewResult(version,checklist,result,startedAt);
      version.review.score=score;
      await save(state);
      if (result.passed) await runRecords.trace({event:'asset_reviewed',passed:true});
      return result;
    });
  }

  async function setVideoReferencePlan(plan) {
    return withCase('setVideoReferencePlan',async (state,save)=>{
      if (state.pendingGeneration || state.publish || state.detail) throw Error('请先核验正在处理的生成或发布');
      state.task.referencePlan=validateVideoReferencePlan(plan,state.task);
      state.versions=state.versions.map(({comparison,review,...version})=>version);
      await save(state);
      return state.task.referencePlan;
    });
  }

  async function submit({prompt,reason,baseVersionUrl}={}) {
    return withCase('submit',async (state,save)=>{
      if (state.pendingGeneration) throw Error('存在已点击或状态未知的生成，请调用 verifyGeneration');
      if (state.publish || state.detail) throw Error('发布已开始，请续查发布状态');
      const prior=state.versions.at(-1);
      if (prior && (!reason?.trim() || !prompt?.trim() || prior.prompt===prompt)) throw Error('重拍需提供具体差异及修订后的完整词');
      if (!prior && state.publishedRevisions?.length && !prompt?.trim()) throw Error('请提供发布后修订的完整提示词');
      const history=[...state.versions,...(state.publishedRevisions ?? []).flatMap(revision=>revision.versions)];
      if (baseVersionUrl && !history.some(version=>version.url===baseVersionUrl)) {
        throw Error('返工底稿须为本案例已核验的试拍版本');
      }
      if (prior && state.versions.some(v=>v.prompt===prompt)) throw Error('本轮已试拍过相同提示词，请调整策略或选优');
      const desired=prompt ?? state.task.prompt;
      validateVideoReferencePlan(state.task.referencePlan,state.task);
      validateA1VideoPrompt(desired,state.task.inputs);
      await prepare(state,save,desired);
      const before=await q.locator('video').evaluateAll(videos=>videos.map(video=>video.currentSrc || video.src).filter(Boolean));
      const button=generateButton();
      state.pendingGeneration={before:[...new Set([...before,...history.map(video=>video.url)])],
        prompt:desired,reason:reason ?? state.publishedRevisions?.at(-1)?.reason ?? null,
        baseVersionUrl:baseVersionUrl ?? prior?.url,attemptedAt:Date.now()};
      state.stage='生成已尝试';
      await save(state);
      if (reason) await runRecords.trace({event:'rework_requested',reason});
      if (await tab.url()!==state.draftUrl) throw Error('提交前已离开原草稿');
      await button.click(timeout);
      return {stage:state.stage,draftUrl:state.draftUrl};
    });
  }

  async function retryGeneration({evidence}={}) {
    return withCase('retryGeneration',async(state,save)=>{
      const pending=state.pendingGeneration;
      if (!pending || pending.retryAttemptedAt || pending.resourceUrl || !evidence?.trim() ||
          !Number.isFinite(pending.attemptedAt) || Date.now()-pending.attemptedAt<5000)
        throw Error('须等待至少 5 秒并确认原草稿本轮未入队，限补点一次');
      if (await tab.url()!==state.draftUrl) throw Error('当前标签与案例草稿不符');
      const urls=await q.locator('video').evaluateAll(nodes=>nodes.map(v=>v.currentSrc || v.src).filter(Boolean));
      const button=generateButton();
      if (urls.some(url=>!pending.before.some(old=>sameCoverResource(old,url))) ||
          await generatingAnimation().count() || !await isGenerateReady(button) ||
          !allInputsReady(state,await readyInputUrls()) ||
          await q.locator('.textareaContent-JpSX[data-slate-editor]').evaluate(readDescription)!==pending.prompt)
        throw Error('已有进度或当前输入不符，请先核验原草稿');
      pending.retryEvidence=evidence.trim();
      pending.retryAttemptedAt=Date.now();
      await save(state);
      if (await tab.url()!==state.draftUrl) throw Error('补点前已离开原草稿');
      await button.click(timeout);
      return {stage:state.stage,draftUrl:state.draftUrl};
    });
  }

  const coverLabel = () => text('选择一个封面');
  const publishApp = () => role('button','发布应用');
  const publishButton = () => role('button','发布');
  const rating = 'L1 严格安全';
  const topicType = '广告选题';

  async function preparePublish(state, asset) {
    if (await tab.url()!==state.draftUrl) throw Error('当前标签与案例草稿不符');
    const {topic,region,audience,theme,topicMode}=state.task;
    if (!topic?.trim() || !audience?.trim() || !Array.isArray(region) || region.length!==2 ||
        region.some(value=>!value?.trim())) {
      throw Error('发布缺少选题、受众或两级地区');
    }
    const publishAppButton=publishApp();
    if (!await publishAppButton.isVisible()) {
      await publishButton().click(timeout);
      await publishAppButton.waitFor({state:'visible',...timeout});
    }
    const combos = visible(q.getByRole('combobox'));
    const values = () => combos.evaluateAll(readPublishValues);
    const confirmValue = (control,value)=>waitForState('publish',{timeoutMs:5000,probe:async()=>{
      const current=await control.evaluateAll(readPublishValues);
      return {ok:current.includes(value),current};
    }}).catch(error=>{
      if (error.code==='publish_timeout') error.message='发布字段读回不符：'+value;
      throw error;
    });
    const select = async (trigger,value,control=trigger)=>{
      await trigger.click(timeout);
      await role('option',value).click(timeout);
      await confirmValue(control,value);
    };
    let selected=await values();
    if (!selected.includes(rating)) await select(visible(q.locator('[role=combobox].select-YLa2')),rating);
    const expectedRegion=region.join(' / ');
    if (!selected.includes(expectedRegion)) {
      const regionControl=visible(q.locator('[role=combobox].cascader-tEMA .arco-cascader-view'));
      const group=role('menuitem',region[0]);
      const country=visible(role('menuitem',region[1]).locator('label'));
      if (!await country.isVisible()) {
        if (!await group.isVisible()) await regionControl.click(timeout);
        await group.waitFor({state:'visible',...timeout});
        if (await group.getAttribute('aria-expanded')!=='true') await group.click(timeout);
      }
      await country.waitFor({state:'visible',...timeout});
      await country.click(timeout);
      await confirmValue(visible(q.locator('[role=combobox].cascader-tEMA')),expectedRegion);
    }
    const yes=q.getByRole('radio',{name:'是',exact:true});
    if (!await yes.evaluate(element=>element.checked)) throw Error('请核对「是否为选题滤镜」');
    if (!selected.includes(topic)) {
      const search=role('textbox','选择或输入选题名称');
      await search.click(timeout);
      await search.fill(topic,timeout);
      const existing=role('option',new RegExp('^'+escape(topic)+'(?: ID:|$)'));
      const create=role('button',new RegExp('新建选题「'+escape(topic)+'」'));
      const noData=text('暂无数据');
      const searchError=text('发生了一些错误');
      const canCreateTopic=topicMode==='auto' || topicMode==='new' || topicMode===undefined;
      let emptySince;
      const {matches}=await waitForState('topic',{timeoutMs:9000,probe:async()=>{
        const [matches,empty,canCreate,failed]=await Promise.all([
          existing.count(),noData.isVisible(),create.isVisible(),searchError.isVisible(),
        ]);
        if (matches>1) throw Error(`有多条同名选题「${topic}」，请核对要关联的记录`);
        const createReady=canCreateTopic && empty && canCreate && !failed;
        emptySince=createReady ? (emptySince ?? Date.now()) : undefined;
        const ok=!failed && (matches===1 || (createReady && Date.now()-emptySince>=1200));
        return {ok,matches,empty,canCreate,failed};
      }}).catch(error=>{
        if (error.code!=='topic_timeout') throw error;
        const {empty,canCreate,failed}=error.observed ?? {};
        let message=`等待选题「${topic}」的同名结果超时`;
        if (failed) message=`搜索选题「${topic}」时页面提示「发生了一些错误」`;
        else if (empty) {
          message=`等待选题「${topic}」超时，页面显示「暂无数据」`;
          if (canCreateTopic && !canCreate) message+='，页面未提供新建入口';
        }
        error.message=message;
        throw error;
      });
      if (matches===1) await existing.click(timeout);
      else await create.click(timeout);
      ({current:selected}=await confirmValue(combos,topic));
    }

    const fields=[['选择选题类型',topicType],['选择受众标签',audience]];
    if (theme) fields.push(['选择主题标签',theme]);
    const unset=fields.filter(([,value])=>!selected.includes(value));
    if (unset.length && !await text('发布时创建并关联').isVisible()) {
      throw Error(`已有选题的属性与任务不符：${unset.map(([,value])=>value).join('、')}`);
    }
    for (const [label,value] of unset) {
      const control=combos.filter({has:q.getByPlaceholder(label,{exact:true})});
      await select(role('textbox',label),value,control);
    }
    const checked=await values();
    for (const value of [rating,expectedRegion,topic,...fields.map(([,value])=>value)]) {
      if (!checked.includes(value)) throw Error('发布前设置已变化：'+value);
    }
    const cover=await coverLabel().evaluate(label=>{
      const video=label.parentElement.parentElement.parentElement.querySelector('[class*="select_image"] video');
      return video?.readyState>=2 ? video.currentSrc : null;
    });
    if (!cover || !sameCoverResource(cover,asset.url)) throw Error('发布面板的自动封面与选中版本不一致');
  }

  async function verifyPublished(state,save,timeoutMs) {
    await runRecords.detail();
    const expectedCode=state.detail?.shortCode ?? state.publishedRevisions?.at(-1)?.detail.shortCode;
    const {detailUrl,shortCode}=await waitForState('detail',{timeoutMs,intervalMs:600,probe:async()=>{
      const detailUrl=await tab.url();
      const shortCode=detailRoute.exec(detailUrl)?.[1];
      if (!shortCode || (expectedCode && shortCode!==expectedCode)) return {ok:false};
      const titles=await visible(q.locator('main h1')).evaluateAll(headings=>headings.map(heading=>heading.innerText.trim()));
      const sameDraftCode=shortCode===draftRoute.exec(state.draftUrl)?.[1];
      // A1 可能在中文详情页翻译标题。仍需匹配原短码和播放器里的本次资源。
      if (titles.length!==1 || !titles[0] || (titles[0]!==state.task.title && !sameDraftCode && !expectedCode)) {
        return {ok:false};
      }
      const resources=await visible(q.locator('main [class*="float_video_box-"] video')).evaluateAll(readVideos);
      return {ok:resources.some(video=>sameCoverResource(video.url,state.publish.url) &&
        !videoIssues(state.task,video).length),detailUrl,shortCode};
    }});
    state.detail={detailUrl,shortCode,publishedVerifiedAt:state.detail?.publishedVerifiedAt ?? Date.now()};
    state.stage='详情已核验';
    const publication=verifiedPublication(state);
    if (!publication) throw Error('找不到已核验成片对应的实际提示词');
    await save(state,publication);
    return publication;
  }

  async function publish({url,checklist,startedAt,timeoutMs=15000}={}) {
    if (!allowFinalPublish) throw Error('当前任务停在草稿阶段');
    return withCase('publish',async (state,save,record)=>{
      if (await tab.url()!==state.draftUrl) throw Error('当前标签与案例草稿不符');
      if (state.publish || state.detail) throw Error('本案例已有发布记录，请调用 verifyDetail');
      const version=typeof url==='string' && state.versions.find(candidate=>sameCoverResource(url,candidate.url));
      if (state.pendingGeneration || !version) throw Error('请提供选中的已核验成片');
      await assertChosen(record,state.draftUrl,version.url);
      const review=checkVersion(state.task,version,checklist);
      if (!review.passed) throw Error('成片有未验收项目：'+review.issues.join('、'));
      await runRecords.trace({event:'asset_reviewed',passed:true});
      const score=version.review?.score;
      setReviewResult(version,checklist,review,startedAt);
      version.review.score=score;
      const finalPanel=visible(q.locator('.viewContainer-TIk6')).filter({
        has:q.getByRole('heading',{name:'标题',exact:true}),
      });
      const finalButton=visible(finalPanel.getByRole('button',{name:'发布',exact:true}));
      const resumedConfirmation=await finalButton.isVisible();
      if (!resumedConfirmation) {
        const preparationStartedAt=Date.now();
        try {
          await preparePublish(state,version);
          state.publishSettings={url:version.url,draftUrl:state.draftUrl,confirmedAt:Date.now()};
        } finally {
          const timing=version.timing ??= {};
          (timing.publishPreparation ??= []).push(stageTiming(preparationStartedAt));
          await save(state);
        }
        if (await tab.url()!==state.draftUrl) throw Error('发布前已离开原草稿');
        await publishApp().click(timeout);
        await finalButton.waitFor({state:'visible',...timeout});
      }
      if (state.publishSettings?.url!==version.url || state.publishSettings.draftUrl!==state.draftUrl) throw Error('发布确认弹窗缺少本轮发布设置凭证');
      const previews=await visible(finalPanel.locator('video')).evaluateAll(readVideos,true);
      if ((resumedConfirmation && !previews.length) ||
          previews.some(v=>!sameCoverResource(v.url,version.url))) {
        throw Error('确认窗无法核对本轮视频，请关闭确认窗后重新核验发布设置');
      }
      if (await tab.url()!==state.draftUrl) throw Error('发布前已离开原草稿');
      state.stage='发布已尝试';
      state.publish={url:version.url,checklist,attemptedAt:Date.now()};
      await save(state);
      if (await tab.url()!==state.draftUrl) throw Error('最终确认前已离开原草稿');
      await finalButton.click(timeout);
      return verifyPublished(state,save,timeoutMs);
    });
  }

  const verifyDetail = ({timeoutMs=15000}={})=>withCase('verifyDetail',async (state,save)=>{
    if (!state.publish) throw Error('当前案例尚未发布');
    return verifyPublished(state,save,timeoutMs);
  });

  async function beginPublishedRevision({reason}={}) {
    return withCase('beginPublishedRevision',async (state,save)=>{
      const publication=verifiedPublication(state);
      if (!publication || state.stage!=='详情已核验') throw Error('请先核验当前发布版');
      if (!reason?.trim()) throw Error('请记录本次发布后修订的原因');
      if (await tab.url()!==state.draftUrl) throw Error('请绑定原滤镜编辑页再开始修订');
      const {versions,publish,detail,publishSettings,publishedRevisions=[],...draft}=state;
      const archived={reason,at:Date.now(),versions,publish,detail};
      const next={...draft,versions:[],stage:'配置中',publishedRevisions:[...publishedRevisions,archived]};
      await save(next,publication);
      return {stage:next.stage,draftUrl:next.draftUrl,publishedVideo:publication};
    });
  }

  return {tab,draftUrl:initial.draftUrl,submit,verifyGeneration,retryGeneration,prepareReview,recordReview,setVideoReferencePlan,publish,verifyDetail,beginPublishedRevision,
    inspect:async()=>(await readCase()).a1NodeFlow};
}
