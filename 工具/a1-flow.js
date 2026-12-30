import {access, appendFile, open, readFile, rename, unlink, writeFile} from 'node:fs/promises';
import {dirname, isAbsolute} from 'node:path';
import {act, readControl, waitForState, sameCoverResource, createExecutionTrace} from './a1-ui.js';
import {createA1Macros} from './a1-macros.js';
import {a1InputRolePattern, createA1Inputs} from './a1-inputs.js';
import {reconcileA1Record, writeA1State} from './a1-state.js';
import {createA1RunRecords} from './a1-run-records.js';
import {normalizeA1Audience, normalizeA1Topic, resolveA1Region} from './a1-intake.js';
import {validateVideoReferencePlan, validateVideoReview, readPublishValues} from './a1-video-review.js';
import {validateA1PromptSize} from './a1-prompt.js';

const size = '9:16 (768x1376)';
const rating = 'L1 严格安全';
const topicType = '广告选题';
const publishAudiences = new Set(['亲子家庭','宝宝儿童','单人男性','单人女性','情侣','朋友','单人通用']);
const draftPattern = /^https:\/\/a1\.art\/zh\/build\/[a-z0-9]+\/?$/i;
const detailPattern = /^https:\/\/a1\.art\/zh\/([a-z0-9]{5,8})\/?$/;
const videoQuality = 'HD';
const resultCheckMs = 15000;
const maxVideoReworks = 3;
const videoResource = /^https:\/\/a1cdn\.a1\.art\/assets\/images\//;
const detailCrop = /^https:\/\/a1cdn\.a1\.art\/assets\/crop\//;
const resourceDirectory = url => new URL('.',url).href;
const draftDetail = url => {
  const candidate=url?.replace(/\/build\//,'/');
  return detailPattern.test(candidate) ? candidate : null;
};
const videoTime = /^(\d+)\s*s$/;

function normalizeImagePrompt(text) {
  return typeof text==='string' ? text.replace(/\uFEFF$/,'').replace(/\r\n?/g,'\n').trim() : '';
}

function normalizeVideoPrompt(text) {
  // Slate can display extra line breaks around an empty paragraph and insert zero-width markers.
  return typeof text==='string' ? text.replace(/\uFEFF/g,'').replace(/\r\n?/g,'\n').replace(/\n{3,}/g,'\n\n').trim() : '';
}

function normalizeDancePrompt(text) {
  return text.replace(/\uFEFF$/,'').replace(/\r\n?/g,'\n');
}

function readVideos(nodes, coverArea) {
  const videos=coverArea ? nodes.flatMap(node=>Array.from(node.parentElement.parentElement.querySelectorAll('video'))) : nodes;
  return videos.map(video=>({
    url:video.currentSrc || video.getAttribute('src') || '',
    ready:video.readyState>=2 && !video.error && video.getBoundingClientRect().width>1 &&
      video.getBoundingClientRect().height>1,
    width:video.videoWidth,height:video.videoHeight,durationSeconds:Number.isFinite(video.duration) ? video.duration : null,
    selected:video.closest('[aria-selected],[aria-checked]')?.getAttribute('aria-selected') ??
      video.closest('[aria-selected],[aria-checked]')?.getAttribute('aria-checked'),
  }));
}

async function validatedTask(task, intake) {
  const audience=normalizeA1Audience(task?.audience);
  const required = ['title', 'finalTitle', 'prompt', 'topic', 'reference'];
  if (required.some(key => typeof task?.[key] !== 'string' || !task[key].trim())) throw Error('选题、参考素材、模特或生成参数缺失');
  // 图片建稿前已定好标题和每个槽位的模特文件；发布时直接使用这份配置。
  const title=task.video ? task.title : task.title.trim();
  const finalTitle=task.video ? task.finalTitle : task.finalTitle.trim();
  if (!task.video && /[\r\n\t]/.test(finalTitle)) throw Error('建稿前请提供一行精简的发布标题');
  if (typeof audience!=='string' || !publishAudiences.has(audience)) {
    throw Error(`受众标签须使用页面支持的选项：${[...publishAudiences].join('、')}`);
  }
  if (intake?.reference && task.reference !== intake.reference) throw Error('参考素材与当前构图的案例来源不符');
  const topic=normalizeA1Topic(task.topic);
  if (!topic) throw Error('缺少核心选题名称');
  if (!/^[\x20-\x7e]+$/.test(title) || !/[A-Za-z]/.test(title)) throw Error('生图标题须使用英文');
  let video;
  if (task.dance!==undefined) {
    if (task.video!==undefined) throw Error('同一任务只能选择一种视频制作方式');
    if (![5,6,10,15].includes(task.dance?.durationSeconds) || !/\.mp4$/i.test(task.reference) ||
        (task.dance.mode!==undefined && !['all','15'].includes(task.dance.mode)) ||
        (task.dance.durationSeconds===6 && task.dance.mode!=='all')) {
      throw Error('舞蹈任务需提供本地 MP4 和 5、6、10 或 15 秒的承接时长；6 秒请提供已裁切的参考并选 All');
    }
  }
  if (task.video!==undefined) {
    const {prompt,durationSeconds}=task.video ?? {};
    if (typeof prompt!=='string' || !normalizeVideoPrompt(prompt) || !Number.isSafeInteger(durationSeconds) || durationSeconds<1) {
      throw Error('请提供完整 H3 视频提示词和承接栏的正整数秒数');
    }
    video={prompt:normalizeVideoPrompt(prompt),durationSeconds,quality:videoQuality,
      ...(task.video.referencePlan && {referencePlan:validateVideoReferencePlan(task.video.referencePlan,
        {reference:task.reference,durationSeconds},{requireEnding:false})})};
  }
  const inputs = task.inputs ?? [{name:task.slot, file:task.modelFile}];
  if (!Array.isArray(inputs) || inputs.length<1 || inputs.length>3 ||
       inputs.some(input=>!input || typeof input.name!=='string' || !a1InputRolePattern.test(input.name) ||
        typeof input.file!=='string' || !isAbsolute(input.file)) ||
      new Set(inputs.map(input=>input.name)).size!==inputs.length ||
      inputs.some(input=>input.name==='group') && inputs.length!==1) {
    throw Error('请提供 1 至 3 个名称各异的输入和绝对文件路径，单张合照使用 group');
  }
  if (intake?.inputs?.length && (inputs.length !== intake.inputs.length ||
      inputs.some(({name}, index) => name !== intake.inputs[index].name))) {
    throw Error('模特输入槽位与当前构图的承接标签不符');
  }
  const region=resolveA1Region(task.region,intake?.country);
  if (!Array.isArray(region) || region.length !== 2 || region.some(value => typeof value !== 'string' || !value.trim())) throw Error('请提供地区的两级页面标签');
  if (!['existing','new','auto'].includes(task.topicMode)) throw Error('选题关联方式须为 existing、new 或 auto');
  if (!isAbsolute(task.reference)) throw Error('请绑定本次参考素材绝对路径');
  await Promise.all([access(task.reference), ...inputs.map(input=>access(input.file))]);
  const prompt=task.dance ? task.prompt : (video ? normalizeVideoPrompt : normalizeImagePrompt)(task.prompt);
  if (!prompt) throw Error('缺少完整首帧或图片提示词');
  if (task.theme!=null && typeof task.theme!=='string') throw Error('主题标签须为页面显示的文字');
  return {...task, title, finalTitle, topic, audience, prompt, theme:task.dance ? '舞蹈' : task.theme?.trim() || undefined,
    inputs:inputs.map(({name,file})=>({name,file})), region:[...region], size,
    ...(video && {video})};
}

function uniqueItem(items, test, name) {
  const matches = items.filter(test);
  if (matches.length !== 1) throw Error(`${name}需要唯一可见匹配`);
  return matches[0];
}

async function createDraft(browser, home) {
  const before = new Set((await browser.tabs.list()).map(tab => tab.id));
  const q = home.playwright;
  await act(() => q.getByRole('button',{name:/^创建应用/}));
  const card = q.locator('[class*=optionCard-]').filter({has:q.getByText('表单滤镜',{exact:true})});
  await act(() => card.getByText('创建',{exact:true}));
  const {draft} = await waitForState('detail',{timeoutMs:15000,probe:async()=>{
    const matches = (await browser.tabs.list()).filter(tab=>!before.has(tab.id) && draftPattern.test(tab.url));
    if (matches.length>1) throw Error('发现多个新草稿，先核对地址');
    return {ok:matches.length===1,draft:matches[0]};
  }});
  return browser.tabs.get(draft.id);
}

// 从 CUA 传入现有浏览器句柄。首次只创建一次，创建意图、原地址与发布意图写入同一案例。
export async function startA1Flow({browser,home,tab,casePath,task,allowFinalPublish=false,clickAt,getNativeTab,resume=false,createDanceControls}) {
  const tracePath = dirname(casePath)+'/执行跟踪.jsonl';
  const runRecords=createA1RunRecords(casePath);
  const append = async event=>{
    await appendFile(tracePath,JSON.stringify({item:record?.index ?? null,...event,at:event.at ?? Date.now()})+'\n');
    await runRecords.trace(event);
  };
  let record,state,draft,draftUrl,expected,recoveredDetailTab;
  const save = async (stage,fields={}) => {
    Object.assign(state,fields,{stage,updatedAt:Date.now(),revision:(state.revision ?? 0)+1});
    record=await writeA1State(casePath,state);
    await append({event:'flow_stage',stage,draftUrl:state.draftUrl ?? null});
    await runRecords.checkpoint(state.stage);
  };
  const lockPath=casePath+'.flow-lock';
  const readCase=async()=>JSON.parse(await readFile(casePath,'utf8'));
  const saveDiagnostic=async failure=>{
    // 诊断不代表流程推进，不能让同一案例的只读/未授权检查使原句柄过期。
    const latest=await readCase();
    state.lastFailure=failure;
    const temporary=casePath+'.flow-tmp';
    await writeFile(temporary,JSON.stringify({...latest,a1Flow:{...latest.a1Flow,lastFailure:failure}},null,2)+'\n');
    await rename(temporary,casePath);
  };
  const withLock=async fn=>{
    const lock=await open(lockPath,'wx');
    try {return await fn();}
    finally {await lock.close();await unlink(lockPath);}
  };
  await withLock(async()=>{
    record=await readCase();
    await runRecords.run('bindDraft',record.a1Flow?.stage,bindDraft);
  });
  async function validateMode(task) {
    const checked=await validatedTask(task,record.intake);
    if (Boolean(checked.dance)!==Boolean(createDanceControls)) {
      throw Error('请按案例类型选择舞蹈宏或普通表单宏');
    }
    return checked;
  }
  async function bindDraft() {
    if (resume) {
      const reconciled=reconcileA1Record(record);
      const changed=JSON.stringify(reconciled)!==JSON.stringify(record);
      record=reconciled;
      state=record.a1Flow;
      if (!state) throw Error('本条尚未开始，请按已核对的任务新建');
      if (changed) {
        state.revision=(state.revision ?? 0)+1;
        record=await writeA1State(casePath,state);
        await append({event:'record_reconciled',stage:state.stage,source:'已有发布和最终字段记录'});
        await runRecords.checkpoint(state.stage);
      }
      expected=await validateMode(state.expected);
      const publishing=['发布已尝试','详情已核验'].includes(state.stage);
      if (!publishing && expected.region[0]!==state.expected.region?.[0]) {
        state.expected=expected;
        state.publishSettings=null;
      }
      const detailUrl=publishing ? state.detailUrl ?? draftDetail(state.draftUrl) : null;
      const savedUrl=detailUrl ?? state.draftUrl;
      if (!savedUrl && !tab) throw Error('曾尝试打开草稿，请先在 A1 确认原草稿再绑定');
      draft=tab;
      if (!draft && browser) {
        const pages=await browser.tabs.list();
        const details=detailUrl ? pages.filter(page=>page.url===detailUrl) : [];
        const matches=details.length ? details : pages.filter(page=>page.url===state.draftUrl);
        if (matches.length>1) throw Error('找到多个相同页面，请提供当前标签');
        if (matches.length===1) draft=await browser.tabs.get(matches[0].id);
        else if (savedUrl) {
          draft=await browser.tabs.new();
          await draft.goto(savedUrl);
        }
      }
      if (!draft) throw Error('请定位原草稿或已发布详情并绑定当前标签');
      const current=await draft.url();
      draftUrl=state.draftUrl ?? current;
      const matchingDetail=detailUrl && current.replace(/\/$/,'')===detailUrl.replace(/\/$/,'');
      if (!draftPattern.test(draftUrl) || (current!==draftUrl && !matchingDetail)) throw Error('当前页面与案例记录不符');
      if (!state.draftUrl) {
        await save('草稿已绑定',{draftUrl,draftOpenedAt:Date.now()});
      }
      return;
    }
    if (record.a1Flow || (record.detailUrl && record.shortCode)) {
      throw Error(`案例已有执行记录，请先续查 ${record.detailUrl || record.a1Flow?.draftUrl || '草稿列表'}，勿重复创建或发布`);
    }
    expected=await validateMode(task);
    if (expected.dance) {
      expected.prompt=expected.prompt.replace(/^\s*(?:半身|单人|双人)[：:]\s*/, '');
      if (!expected.prompt.trim()) throw Error('缺少舞蹈提示词正文');
    }
    if (!tab && !(browser && home)) throw Error('请绑定 A1 浏览器及主页，或传入本次草稿标签');
    state={receivedAt:record.receivedAt ?? Date.now(),expected,stage:'任务已核对'};
    if (!tab) await save('创建草稿已尝试');
    draft=tab ?? await createDraft(browser,home);
    draftUrl=await draft.url();
    if (!draftPattern.test(draftUrl)) throw Error('当前页面不是 A1 表单草稿');
    await save('草稿已绑定',{draftUrl,draftOpenedAt:Date.now()});
  }

  const traced = createExecutionTrace(draft,append).tab;
  const q = draft.playwright;
  const role = (name,text,root=q) => root.getByRole(name,{name:text,exact:typeof text==='string'});
  const click = factory => act(factory,{retryAfterInvocation:false});
  const text = label => q.getByText(label,{exact:true});
  const title = () => q.getByPlaceholder('滤镜标题',{exact:true}).and(q.locator('input.arco-input'));
  const video = Boolean(expected.video);
  const dance = Boolean(expected.dance);
  const videoResult = video || dance;
  const danceControls = createDanceControls?.({q,click,text,role,trace:append});
  const danceReference = dance ? {file:expected.reference,durationSeconds:expected.dance.durationSeconds,
    mode:expected.dance.mode} : null;
  const prompt = () => video
    ? q.locator('[class*=scroll-WW94] [data-slate-editor]').filter({visible:true})
    : q.locator('div[contenteditable=true]').and(q.getByRole('textbox'));
  const videoPrompt = () => q.locator('[class*=scroll-pkXb] [data-slate-editor]').filter({visible:true});
  const durationControl = () => q.locator('[title="选择视频生成时长"]').filter({visible:true});
  const durationButton = () => role('button',videoTime,durationControl());
  const quality = () => role('radio',videoQuality);
  const readVideoDuration = async () => {
    if (await durationButton().count()!==1) throw Error('无法确认当前视频时长');
    return Number((await durationButton().evaluate(e=>e.innerText.trim())).match(videoTime)?.[1]);
  };
  const inputs = createA1Inputs({q,click,trace:append,getUploadRecord:name=>state.uploads?.[name],
    getMovePointer: async () => {
      const native = getNativeTab ? await getNativeTab(draft) : draft;
      return typeof native?.move === 'function' ? native.move.bind(native) : null;
    },
  });
  const thumbnail = name => inputs.thumbnail(name);
  const upload = name => inputs.upload(name);
  const preview = () => q.locator('img.gifImage-K0Qj').filter({visible:true});
  const videoPreview = () => q.locator('[class*=result_container-] video').filter({visible:true});
  const videoMatchesTask = ({url,ready,width,height,durationSeconds}) => {
    const targetDuration=expected.video?.durationSeconds ?? expected.dance?.durationSeconds;
    return ready && videoResource.test(url) && height>width && width>0 && Math.abs(width/height-9/16)<0.02 &&
      Number.isFinite(durationSeconds) && (dance ? Math.round(durationSeconds)===targetDuration :
        // A1's 6s preset repeatedly encodes 6.583333s (observed 2026-12-08).
        durationSeconds>=targetDuration-0.5 && durationSeconds<=targetDuration+(targetDuration===6 ? 0.75 : 0.5));
  };
  const readGenerationAssets = async () => (await videoPreview().evaluateAll(readVideos))
    .map(asset=>({...asset,ready:videoMatchesTask(asset)}));
  const panel = () => q.locator('.viewContainer-TIk6');
  const ratio = async () => (await q.domSnapshot()).match(/^\s*- generic: (\d+:\d+ \(\d+x\d+\))$/m)?.[1];
  async function setRatio() {
    const current=await ratio();
    if (!current) throw Error('未读到页面画幅');
    if (current===size) return;
    const option=()=>q.locator('[class*=size_selector_item-]').getByText(size,{exact:true}).filter({visible:true});
    if (!await option().isVisible()) await click(()=>text(current).filter({visible:true}));
    await click(option);
  }
  const assets = locator => locator.evaluateAll(nodes=>nodes.map(i=>({url:i.currentSrc||i.src,ready:i.complete&&i.naturalWidth>0,width:i.naturalWidth,height:i.naturalHeight})));
  const data = locator => locator.evaluate(readControl);
  const normalizePrompt = dance ? normalizeDancePrompt : video ? normalizeVideoPrompt : normalizeImagePrompt;
  const readPrompt = async locator => normalizePrompt(await locator().evaluate(editor=>{
    // An empty Slate editor still renders a placeholder and an invisible caret.
    const placeholder=editor.querySelector('[data-slate-placeholder="true"]');
    const content=editor.querySelector('[data-slate-string="true"]');
    return placeholder && !content ? '' : editor.innerText;
  }));
  const readGeneration = async () => {
    if (dance) await danceControls.verify(danceReference,state.danceUpload);
    const slots=await inputs.names(expected.inputs.map(input=>input.name));
    return {title:await title().evaluate(e=>e.value),
      prompt:await readPrompt(prompt),
      size:await ratio(),slots,
      ...(video && {video:{prompt:await readPrompt(videoPrompt),
        durationSeconds:await readVideoDuration(),quality:await quality().evaluate(e=>e.checked) ? videoQuality : null}})};
  };
  const generateButton = () => {
    const locator=role('button',/^立即尝试/);
    return clickAt ? new Proxy(locator,{get(target,key){
      if(key==='click') return ()=>nativeClick(target);
      const member=Reflect.get(target,key,target);
      return typeof member==='function' ? member.bind(target) : member;
    }}) : locator;
  };
  const makeMacro=()=>createA1Macros({tab:traced,expectedGeneration:{...expected,
    prompt:dance ? normalizePrompt(expected.prompt) : expected.prompt,
    inputs:Object.fromEntries(expected.inputs.map(({name,file})=>[name,file]))},
    ...(state.stage==='生成已尝试' && {generationAttempt:{
      url:draftUrl,before:state.generationBefore ?? [],
      firstClickAt:state.lastGenerationSubmittedAt ?? (state.generationNotInvoked ? state.generationIntentAt : undefined),
      invoked:Boolean(state.lastGenerationSubmittedAt),
      accepted:Boolean(state.generationAcceptedAt),retried:Boolean(state.generationRetryAttemptedAt),
      notInvoked:state.generationNotInvoked===true,
      uploadUrls:Object.fromEntries(Object.entries(state.uploads ?? {}).filter(([,upload])=>upload.url).map(([name,upload])=>[name,upload.url])),
    }}),ui:{
    trace:append,readGeneration,result:preview,thumbnail,upload,generate:generateButton,refine:()=>role('button',/^精绘/),
    buttonSnapshot:async()=>({generate:await data(generateButton())}),
    ...(videoResult && {readGenerationAssets,resultTimeoutMs:240000}),
    readGenerationSubmission:async()=>{
      const busy=(await assets(preview())).some(asset=>/^https:\/\/a1cdn\.a1\.art\/static\/image\/generating_animation\./i.test(asset.url));
      const button=await data(generateButton());
      return busy || button.disabled ? {status:'accepted'} : {status:'unknown'};
    },
    getUploadRecord:name=>state.uploads?.[name],
    recordUploadIntent:(name,file)=>save(state.stage,{uploads:{...state.uploads,[name]:{file}}}),
    recordUploadComplete:(name,file,url)=>save(state.stage,{uploads:{...state.uploads,[name]:{file,url,readyAt:Date.now()}}}),
    recordGenerationIntent:({before})=>save('生成已尝试',{
      generationBefore:before,generationIntentAt:Date.now(),lastGenerationSubmittedAt:null,
      generationAcceptedAt:null,generationRetryAttemptedAt:null,generationNotInvoked:false,
    }),
    recordGenerationSubmitted:async()=>{
      const submitted=Date.now();
      const settingsMs=state.draftOpenedAt ? submitted-state.draftOpenedAt : null;
      await save(state.stage,{firstGenerationSubmittedAt:state.firstGenerationSubmittedAt ?? submitted,
        draftToFirstGenerateMs:state.draftToFirstGenerateMs ?? settingsMs,lastGenerationSubmittedAt:submitted});
      await append({event:'generation_submitted',duration_ms:settingsMs});
    },
    recordGenerationAccepted:()=>save(state.stage,{generationAcceptedAt:Date.now()}),
    recordGenerationNotInvoked:()=>save(state.stage,{generationNotInvoked:true}),
    recordGenerationRetryIntent:at=>save(state.stage,{generationRetryAttemptedAt:at,generationNotInvoked:false}),
    recordGenerationRetry:at=>save(state.stage,{lastGenerationSubmittedAt:at}),
  }});
  let macro=makeMacro();
  const submitGeneration = async submitOnly => {
    const result = await macro.generateAndVerify({submitOnly});
    return submitOnly ? result : verifyGenerated(result);
  };
  const guard = async (...stages) => {
    if (!stages.includes(state.stage)) throw Error(`当前阶段为「${state.stage}」`);
    if (await draft.url()!==draftUrl) throw Error('请回到本次草稿');
  };
  async function nativeClick(locator) {
    if (!clickAt) return click(()=>locator);
    let point;
    try {
      point=await locator.evaluate(e=>{
        const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
        const disabled=e.disabled || e.getAttribute('aria-disabled')==='true' || /(?:^|\s)disabled(?:-|\s|$)/.test(e.className);
        return !disabled && e.contains(document.elementFromPoint(x,y)) ? [x,y] : null;
      });
      if (!point) throw Error('按钮不可用或被遮挡');
    } catch (error) {
      error.actionNotInvoked=true;
      throw error;
    }
    await clickAt(draft,...point);
  }
  let busy=false;
  const sequential = (name,fn) => async (...args) => {
    if (busy) throw Error('本案例有一步正在执行');
    busy=true;
    try {
      return await withLock(async()=>{
        const latest=await readCase();
        if ((latest.a1Flow?.revision ?? 0)!==(state.revision ?? 0)) throw Error('案例已有新进度，请重新读取后继续');
        return runRecords.run(name,state.stage,async()=>{
          try {
            const result=await fn(...args);
            if (state.lastFailure && result?.ok!==false) await saveDiagnostic(null);
            return result;
          } catch (error) {
            const failure={code:error.code ?? 'flow_step_failed',message:String(error.message ?? error),
              details:error.details ?? (error.observed ? {observed:error.observed} : null),stage:state.stage,at:Date.now(),
              recovery:error.code==='input_binding_invalid' ? 'flow.rebindInputs()' :
                ['refine_timeout','refine_submission_unknown'].includes(error.code) ?
                  '在原草稿续查精绘，必要时先在历史中定位本次结果，再调用 flow.verifyRefinement()' :
                  '修复当前字段后在原 flow 对象续查；禁止退回截图点击流程'};
            await saveDiagnostic(failure);
            await append({event:'flow_step_failed',...failure});
            throw error;
          }
        });
      });
    } finally {busy=false;}
  };

  async function verifyGenerated(result) {
    if (!result.ok) return result;
    if (videoResult) {
      const found=uniqueItem(await readGenerationAssets(),asset=>asset.ready &&
        result.关键字段.成品URL.some(url=>sameCoverResource(asset.url,url)),'本次生成视频');
      return recordVideo(found);
    }
    const found=uniqueItem(await assets(preview()),a=>a.ready && a.width===768 && a.height===1376 && result.关键字段.成品URL.some(url=>sameCoverResource(a.url,url)),'本次生成图');
    await recordObservedGeneration();
    await save('首图待目检',{baseImage:found.url});
    return found;
  }
  async function recordVideo({url,ready,width,height,durationSeconds}) {
    const asset={url,ready,width,height,durationSeconds};
    await recordObservedGeneration();
    if (dance) {
      await save('舞蹈成片已核验',{baseVideo:url,videoResult:asset});
      return asset;
    }
    const versions=state.videoVersions ?? [];
    const version={...asset,prompt:expected.prompt,videoPrompt:expected.video.prompt,at:Date.now()};
    await save('成片待目检',{baseVideo:url,videoResult:asset,videoVersions:[...versions,version]});
    return asset;
  }
  async function recordObservedGeneration() {
    const at=Date.now();
    const submittedAt=state.lastGenerationSubmittedAt;
    const duration_ms=Number.isFinite(submittedAt) ? at-submittedAt : null;
    await append({event:'generation_result_observed',at,submittedAt:duration_ms===null ? null : submittedAt,duration_ms});
  }
  async function configureInputs() {
    const switches=()=>q.getByRole('switch').filter({visible:true});
    const desired=expected.inputs.length;
    let count=await switches().count();
    if (count<1 || count>desired) throw Error('当前草稿参考图组件数量与任务不符');
    while (count<desired) {
      await click(()=>role('button','参考图'));
      if (await switches().count()!==count+1) throw Error('新增参考图后未确认新组件');
      count++;
    }
    for (let index=0; index<count; index++) {
      const control=()=>switches().nth(index);
      const checked=await control().evaluate(e=>e.getAttribute('aria-checked'));
      if (checked==='false') await click(control);
      else if (checked!=='true') throw Error('无法确认用户上传开关');
    }
    await inputs.configure(expected.inputs.map(input=>input.name));
  }

  async function configureVideo() {
    if (!await durationControl().isVisible()) {
      await click(()=>text('视频 2.0'));
    }
    await pastePrompt(videoPrompt,expected.video.prompt);
    if (await readVideoDuration()!==expected.video.durationSeconds) {
      await click(durationButton);
      const input=durationControl().locator('input').filter({visible:true});
      await input.fill(String(expected.video.durationSeconds));
      await input.press('Enter');
      if (await readVideoDuration()!==expected.video.durationSeconds) throw Error('页面未接受承接栏的视频秒数');
    }
    if (!await quality().evaluate(e=>e.checked)) {
      await click(()=>q.locator('label').filter({has:quality(),visible:true}));
    }
  }

  const settingsButton=()=>role('button','发布应用').filter({visible:true});
  // 设置表单从确认按钮和两个固定字段定位。Arco 下拉选项可能渲染到表单外。
  const settings=()=>settingsButton().locator(
    'xpath=ancestor::*[.//*[@role="combobox" and contains(@class,"select-YLa2")] and .//*[@role="combobox" and contains(@class,"cascader-tEMA")]][1]');
  const finalTitleInput=()=>panel().getByPlaceholder('滤镜标题',{exact:true}).filter({visible:true});

  async function publishStep(control, run) {
    try {
      return await run();
    } catch (error) {
      const readCount=locator=>Promise.resolve().then(()=>locator().count()).catch(()=>null);
      const [settingsButtons,finalTitles]=await Promise.all([readCount(settingsButton),readCount(finalTitleInput)]);
      error.details={...error.details,control,settingsButtons,finalTitles,
        ...(error.observed && {observed:error.observed}),
        ...(error.actionNotInvoked!==undefined && {actionNotInvoked:error.actionNotInvoked})};
      throw error;
    }
  }

  const visibleMatch=async locator=>await locator.count()===1 && await locator.isVisible();
  const clickPublish=(control,locator)=>publishStep(control,()=>act(()=>locator().filter({visible:true}),{
    name:control,waitForReady:true,retryAfterInvocation:false,
  }));
  const waitPublish=(control,probe)=>publishStep(control,()=>waitForState('publish',{timeoutMs:6000,probe}));
  const publishValues=()=>settings().getByRole('combobox').filter({visible:true}).evaluateAll(readPublishValues);
  const publishOption=value=>role('option',value).filter({visible:true});

  async function selectPublishValue(control,trigger,value) {
    if (!await visibleMatch(publishOption(value))) await clickPublish(control,trigger);
    await clickPublish(`${control} · ${value}`,()=>publishOption(value));
  }

  async function selectPublishTheme(value) {
    const label='选择主题标签';
    try {
      await selectPublishValue(label,()=>role('textbox',label,settings()),value);
    } catch (error) {
      if (error.actionNotInvoked!==true || error.details?.control!==`${label} · ${value}`) throw error;
      const options=[...new Set(await q.getByRole('option').filter({visible:true}).evaluateAll(nodes=>
        nodes.map(node=>node.innerText?.trim()).filter(Boolean)))];
      if (!options.length || options.includes(value)) throw error;
      const unsupported=new Error(`主题标签「${value}」不在 A1 当前选项中；可选：${options.join('、')}`);
      unsupported.code='publish_theme_unsupported';
      unsupported.details={...error.details,theme:value,options};
      unsupported.actionNotInvoked=true;
      throw unsupported;
    }
  }

  async function fillPublishSettings() {
    const values=await publishValues();
    if (!values.includes(rating)) {
      await selectPublishValue('分级',()=>settings().locator('[role=combobox].select-YLa2'),rating);
    }
    if (!values.includes(expected.region.join(' / '))) {
      const levelOne=()=>role('menuitem',expected.region[0]).filter({visible:true});
      const levelTwo=()=>role('menuitem',expected.region[1]).filter({visible:true}).locator('label').filter({visible:true});
      if (!await visibleMatch(levelTwo())) {
        if (!await visibleMatch(levelOne())) await clickPublish('地区下拉',()=>settings().locator('[role=combobox].cascader-tEMA'));
        await clickPublish(`地区 · ${expected.region[0]}`,levelOne);
      }
      await clickPublish(`地区 · ${expected.region[1]}`,levelTwo);
    }
    // Existing associations are not recreated, but missing metadata still needs repair.
    const alreadyAssociated=values.includes(expected.topic);
    const topicFields=[['选题类型',topicType],['受众标签',expected.audience],...(expected.theme ? [['主题标签',expected.theme]] : [])];
    if (alreadyAssociated) {
      const mismatches=topicFields.filter(([,value])=>!values.includes(value)).map(([label,value])=>`${label}=${value}`);
      if (mismatches.length) throw Error(`已有选题「${expected.topic}」的属性与任务不符：${mismatches.join('、')}；为避免改动共享选题，请先核对选题标签再发布`);
    } else {
      const search=()=>role('textbox','选择或输入选题名称')
        .or(q.getByPlaceholder('选择或输入选题名称',{exact:true})).filter({visible:true});
      if (!await visibleMatch(search())) await clickPublish('选题信息',()=>role('heading','选题信息',settings()));
      await publishStep('选题搜索框',()=>act(search,{name:'选题搜索框',
        action:'fill',args:[expected.topic],waitForReady:true,retryAfterInvocation:false}));
      const escaped=expected.topic.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
      const existing=role('option',new RegExp(`^${escaped}(?:\\s+ID:|$)`));
      const noData=text('暂无数据');
      const newOption=role('button',new RegExp(`新建选题「${escaped}」`)).filter({visible:true});
      const visibleExisting=existing.filter({visible:true});
      let emptySince=null;
      const {matched,topicId}=await publishStep(`搜索选题 · ${expected.topic}`,()=>waitForState('topic',{timeoutMs:9000,probe:async()=>{
        const count=await visibleExisting.count();
        if (!dance && count===1) return {ok:true,matched:true};
        if (!dance && count>1) throw Error('有多条同名选题，请指定要关联的选题');
        let incompatible=false;
        if (dance && count>0) {
          const options=await visibleExisting.evaluateAll(nodes=>nodes.map(node=>node.innerText.replace(/\s+/g,' ').trim()));
          const parsed=options.map(label=>label.match(
            /\bID:\s*(\d+)\s+(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?:\.\d+)?\s+(\S+)\s+受众\s+(.+?)(?:\s+主题\s+(.+))?$/))
            .filter(Boolean);
          const matching=parsed.filter(option=>option[3]===topicType && option[4]===expected.audience &&
            option[5]===expected.theme).sort((a,b)=>b[2].localeCompare(a[2]));
          if (matching.length && matching[0][2]===matching[1]?.[2]) {
            throw Error('有多条同名选题，无法唯一匹配本次舞蹈选题');
          }
          if (matching.length) return {ok:true,matched:true,topicId:matching[0][1]};
          if (parsed.length!==count) throw Error('无法核对现有舞蹈选题的属性');
          if (expected.topicMode==='existing') throw Error('现有同名选题的类型、受众或舞蹈标签不符');
          incompatible=true;
        }
        const empty=expected.topicMode!=='existing' && await newOption.count()===1 &&
          (incompatible || (await noData.count()===1 && await noData.isVisible()));
        emptySince=empty ? emptySince ?? Date.now() : null;
        return {ok:emptySince!==null && Date.now()-emptySince>=400,matched:false,count};
      }}));
      if (matched) await clickPublish(`关联选题 · ${expected.topic}`,()=>topicId
        ? role('option',new RegExp(`^${escaped}\\s+ID:\\s*${topicId}\\b`)).filter({visible:true})
        : visibleExisting);
      else {
        if (!video && !allowFinalPublish) throw Error(`本次只留草稿，未新建选题「${expected.topic}」`);
        await clickPublish(`新建选题 · ${expected.topic}`,()=>newOption);
      }
      const fields=[['选择选题类型',topicType],['选择受众标签',expected.audience]];
      for (const [label,value] of fields) {
        const current=await publishValues();
        if (current.includes(value)) continue;
        await selectPublishValue(label,()=>role('textbox',label,settings()),value);
      }
      if (expected.theme && !(await publishValues()).includes(expected.theme)) {
        await selectPublishTheme(expected.theme);
      }
    }
  }

  async function checkSettings() {
    const values=await publishValues();
    const yes=await role('radio','是',settings()).evaluate(e=>e.checked);
    const required=[rating,expected.region.join(' / '),expected.topic,topicType,expected.audience];
    if(expected.theme) required.push(expected.theme);
    const missing=required.filter(value=>!values.includes(value));
    if (!yes) missing.push('是选题滤镜');
    if (await title().evaluate(e=>e.value)!==expected.title) missing.push('英文滤镜标题');
    if (missing.length) throw Error(`发布设置与本次任务不符：${missing.join('、')}`);
    return values;
  }
  async function ensureSettings() {
    if (!await settingsButton().isVisible()) await clickPublish('顶部发布按钮',()=>role('button','发布'));
    await waitPublish('发布设置面板',async()=>{
      const ready=await visibleMatch(settings());
      const radioMatches=ready ? await role('radio','是',settings()).count() : 0;
      return {ok:ready && radioMatches===1,scopeReady:ready,topicRadioMatches:radioMatches};
    });
    try { return await checkSettings(); }
    catch {
      await fillPublishSettings();
      return publishStep('发布设置读回',checkSettings);
    }
  }

  const videoCover = async () => {
    const heading=text('选择一个封面').filter({visible:true});
    const candidates=await heading.evaluateAll(readVideos,true);
    return candidates.find(asset=>asset.selected!=='false' && videoMatchesTask(asset) &&
      sameCoverResource(asset.url,state.baseVideo));
  };
  async function prepareVideoPublish(reviewedVideo) {
    await guard('成片待目检','视频待发布');
    if (!reviewedVideo || !sameCoverResource(reviewedVideo,state.baseVideo)) throw Error('请先目检本次成片');
    await assertVideoReviewed(reviewedVideo);
    await openFinal();
    return state.videoResult;
  }
  async function assertDanceReady(url) {
    const actual=await readGeneration();
    if (actual.title!==expected.title || actual.prompt!==normalizePrompt(expected.prompt) ||
        actual.size!==size || !(await readGenerationAssets()).some(asset=>asset.ready &&
          asset.selected!=='false' && sameCoverResource(asset.url,url))) {
      throw Error('舞蹈滤镜的提示词、参数或当前成片已变化');
    }
  }
  async function verifyFinalVideo(approved) {
    const candidates=(await panel().locator('video').evaluateAll(readVideos)).filter(asset=>asset.url);
    const matches=asset=>videoMatchesTask(asset) && sameCoverResource(asset.url,approved);
    if (candidates.length) return candidates.some(matches);
    // The final dialog can omit its player. The settings step verified the automatic cover.
    return Boolean(state.videoCoverUrl && sameCoverResource(state.videoCoverUrl,approved) &&
      (await readGenerationAssets()).some(matches));
  }

  const videoPlan=()=>validateVideoReferencePlan(expected.video?.referencePlan,
    {reference:expected.reference,durationSeconds:expected.video?.durationSeconds});
  async function assertVideoReviewed(url) {
    const version=(state.videoVersions ?? []).find(item=>sameCoverResource(item.url,url));
    if (!version?.review?.passed || !validateVideoReview(videoPlan(),version.review.checklist,
      {reference:expected.reference,durationSeconds:expected.video.durationSeconds},version.url).passed) {
      throw Error('请先完成首帧、动作和结尾逐项视频质检');
    }
    const actual=await readGeneration();
    if (expected.prompt!==version.prompt || expected.video.prompt!==version.videoPrompt ||
        actual.prompt!==version.prompt || actual.video.prompt!==version.videoPrompt ||
        actual.video.durationSeconds!==expected.video.durationSeconds || actual.video.quality!==videoQuality ||
        actual.size!==size) {
      throw Error('发布前提示词、参数或已质检成片版本不一致');
    }
  }
  const recordReview=sequential('recordReview',async ({url,passed,reason,prompt,score,checklist,selectBest=false}={})=>{
    const stage=state.stage;
    await guard(...(video ? ['成片待目检','视频待发布'] :
      ['首图待目检','精绘已尝试','发布设置已核对','精绘待目检']));
    const refined=stage==='精绘待目检';
    const current=video ? state.baseVideo : refined ? state.refinedImage : state.baseImage;
    if (!url || !sameCoverResource(url,current) || typeof passed!=='boolean') {
      throw Error('请提供本次成品地址和明确的质检结论');
    }
    if (!passed && (typeof reason!=='string' || !reason.trim())) throw Error('请记录具体的质检偏差');
    if (!passed && ['成片待目检','首图待目检'].includes(stage) && !prompt && !(video && (selectBest || (state.rework ?? []).length>=maxVideoReworks))) throw Error('请提供修订后的完整提示词');
    if (passed && (video || refined) && !allowFinalPublish) throw Error('本次未授权发布');
    if (video) {
      if (score!==undefined && (!Number.isFinite(score) || score<0 || score>100)) throw Error('整体还原度须为 0 至 100');
      if (passed) {
        const checked=validateVideoReview(videoPlan(),checklist,
          {reference:expected.reference,durationSeconds:expected.video.durationSeconds},url);
        if (!checked.passed) throw Error(`视频核心项未通过：${checked.issues.join('；')}`);
      }
      const versions=state.videoVersions ?? [{...state.videoResult,url,prompt:expected.prompt,videoPrompt:expected.video.prompt}];
      await save(stage,{videoVersions:versions.map(version=>sameCoverResource(version.url,url)
        ? {...version,review:{passed,reason:reason ?? version.review?.reason ?? null,score:score ?? version.review?.score ?? null,
          ...(checklist && {checklist}),at:Date.now()}} : version)});
    }
    await append({event:'asset_reviewed',stage,url,passed,...(reason && {reason}),...(score!==undefined && {score})});
    return {stage,passed,reason};
  });

  async function readRefinement(timeoutMs) {
    if (state.refinementPreviewUrl) return {url:state.refinementPreviewUrl};
    const {refined}=await waitForState('refine',{timeoutMs,trace:append,probe:async()=>{
      const images=await assets(preview());
      const candidates=images.filter(a=>a.ready && a.width>768 && videoResource.test(a.url) &&
        resourceDirectory(a.url)===resourceDirectory(state.baseImage) &&
        ![state.baseImage,...(state.refinementBefore ?? [])].some(url=>sameCoverResource(a.url,url)));
      const distinct=candidates.filter((asset,index)=>candidates.findIndex(candidate=>
        sameCoverResource(asset.url,candidate.url))===index);
      return {ok:distinct.length===1,refined:distinct[0],candidateCount:distinct.length,
        generating:images.some(a=>/^https:\/\/a1cdn\.a1\.art\/static\/image\/generating_animation\./i.test(a.url))};
    }});
    await save(state.stage,{refinementPreviewUrl:refined.url});
    return refined;
  }

  const flow={tab:draft,draftUrl,get stage(){return state.stage;},get baseImage(){return state.baseImage;},get refinedImage(){return state.refinedImage;},
    inspectInputs:async()=>inputs.read(),
    rebindInputs:sequential('rebindInputs',async()=>{
      await guard('草稿已绑定','试拍已上传');
      await configureInputs();
      const names=await inputs.names(expected.inputs.map(input=>input.name));
      await save(state.stage,{lastFailure:null});
      await append({event:'input_bindings_rebound',names});
      return {names,stage:state.stage};
    }),
    get baseVideo(){return state.baseVideo;},
    get videoVersions(){return structuredClone(state.videoVersions ?? []);},
    setVideoReferencePlan:sequential('setVideoReferencePlan',async plan=>{
      await guard('草稿已绑定','试拍已上传','成片待目检');
      if (!video) throw Error('仅视频任务需要参考拆解表');
      expected.video.referencePlan=validateVideoReferencePlan(plan,
        {reference:expected.reference,durationSeconds:expected.video.durationSeconds});
      await save(state.stage,{expected,videoVersions:(state.videoVersions ?? []).map(({review,...version})=>version)});
      return expected.video.referencePlan;
    }),
    beginPublishedRevision:sequential('beginPublishedRevision',async({reason,task:changes={}}={})=>{
      await guard('详情已核验');
      if (!video || typeof reason!=='string' || !reason.trim()) throw Error('请说明本次已发布视频的修订原因');
      const revised=await validatedTask({...expected,...changes,video:{...expected.video,...changes.video}},record.intake);
      if (revised.reference!==expected.reference || JSON.stringify(revised.inputs)!==JSON.stringify(expected.inputs)) {
        throw Error('修订须保留原参考与模特输入；更换素材请另建明确任务');
      }
      const {publishedRevisions=[],...snapshot}=structuredClone(state);
      const oldRevision=state.revision ?? 0;
      state={revision:oldRevision,receivedAt:state.receivedAt,expected:revised,draftUrl,
        draftOpenedAt:Date.now(),uploads:state.uploads,
        publishedRevisionActive:true,
        publishedRevisions:[...publishedRevisions,{reason,at:Date.now(),snapshot}]};
      expected=revised;
      await save('草稿已绑定');
      macro=makeMacro();
      return {draftUrl,previousDetailUrl:snapshot.detailUrl,stage:state.stage};
    }),
    generate:sequential('generate',async({submitOnly=false}={})=>{
      await guard('草稿已绑定','试拍已上传');
      validateA1PromptSize(expected.prompt);
      if (video) {
        videoPlan();
        validateA1PromptSize(expected.video.prompt);
      }
      await title().fill(expected.title);
      await pastePrompt();
      await configureInputs();
      if (video) {
        await setRatio();
        await configureVideo();
      }
      const uploaded=await macro.prepareUpload(dirname(casePath),expected.inputs);
      if (!uploaded.ok) return uploaded;
      if (!video) await setRatio();
      if (dance) {
        await danceControls.configure(danceReference,state.danceUpload,danceUpload=>save(state.stage,{danceUpload}));
        await waitForState('upload',{timeoutMs:10000,trace:append,probe:async()=>{
          const button=await visibleMatch(generateButton()) ? await data(generateButton()) : null;
          return {ok:!!button?.visible && !button.disabled};
        }});
      }
      if (state.stage!=='试拍已上传') {
        await save('试拍已上传');
      }
      return submitGeneration(submitOnly);
    }),
    verifyGeneration:sequential('verifyGeneration',async({timeoutMs=resultCheckMs,allowRetry=true}={})=>{
      await guard('生成已尝试');
      return verifyGenerated(await macro.verifyGeneration({timeoutMs,allowRetry}));
    }),
    regenerate:sequential('regenerate',async(promptText,reason,{submitOnly=false}={})=>{
      await guard(video ? '成片待目检' : '首图待目检');
      if (video) videoPlan();
      const revised=video ? {
        prompt:normalizeVideoPrompt(promptText?.prompt ?? expected.prompt),
        video:{...expected.video,prompt:normalizeVideoPrompt(promptText?.videoPrompt ?? expected.video.prompt)},
      } : {prompt:normalizeImagePrompt(promptText)};
      const unchanged=revised.prompt===expected.prompt && revised.video?.prompt===expected.video?.prompt;
      if (typeof revised.prompt!=='string' || !revised.prompt.trim() || (video && !revised.video.prompt) || unchanged ||
          typeof reason!=='string' || !reason.trim()) throw Error('请提供本次完整修订词和质检偏差');
      validateA1PromptSize(revised.prompt);
      if (video) validateA1PromptSize(revised.video.prompt);
      const rework=state.rework ?? [];
      if (rework.length>=(video ? maxVideoReworks : 2)) throw Error(video ? '已达到三次视频返工上限，请比较已保存的所有版本并选优' : '已重生两轮，请保留当前结果并说明剩余偏差');
      if (video && !state.videoVersions) {
        await save(state.stage,{videoVersions:[{...state.videoResult,url:state.baseVideo,prompt:expected.prompt,videoPrompt:expected.video.prompt}]});
      }
      Object.assign(expected,revised);
      macro=makeMacro();
      await save('试拍已上传',{expected,rework:[...rework,{reason,at:Date.now()}]});
      await runRecords.trace({event:'rework_requested',reason});
      await pastePrompt();
      if (video) await configureVideo();
      const uploaded=await macro.prepareUpload(dirname(casePath),expected.inputs);
      if (!uploaded.ok) return uploaded;
      if (!video) await setRatio();
      return submitGeneration(submitOnly);
    }),
    verifyRefinement:sequential('verifyRefinement',async({timeoutMs=resultCheckMs}={})=>{
      if (videoResult) throw Error('视频任务使用 verifyGeneration 核验成片');
      await guard('精绘已尝试','发布设置已核对','精绘待目检');
      return readRefinement(timeoutMs);
    }),
    preparePublish:sequential('preparePublish',async (reviewedImage,{submitOnly=false,timeoutMs=resultCheckMs}={})=>{
      if (dance) return publishAsset(reviewedImage);
      if (video) return prepareVideoPublish(reviewedImage);
      await guard('首图待目检','精绘已尝试','发布设置已核对','精绘待目检');
      if (!reviewedImage || !sameCoverResource(reviewedImage,state.baseImage)) throw Error('请先目检本次首图');
      if (state.stage==='首图待目检') {
        const refinementBefore=(await assets(preview())).map(asset=>asset.url).filter(Boolean);
        await save('精绘已尝试',{refinementBefore,refinementPreviewUrl:null,publishSettings:null,
          refinementIntentAt:Date.now(),refinementSubmittedAt:null});
        const draw=await macro.submitRefinement();
        if (!draw.ok) {
          if (draw.actionNotInvoked===true) {
            await save('首图待目检');
            macro=makeMacro();
            return draw;
          }
          const error=new Error(`精绘提交回执不明，续查原草稿：${draw.异常}`);
          error.code='refine_submission_unknown';
          throw error;
        }
        await save('精绘已尝试',{refinementSubmittedAt:Date.now()});
      }
      // 2026-12-22：图片精绘和设置并行。正式任务在精绘完成后直接发布，不比对封面。
      let publishSettings=state.publishSettings;
      if (!publishSettings || (!await settingsButton().isVisible() && !await finalTitleInput().isVisible())) {
        try {
          await append({event:'refinement_settings_started',duringRefinement:!state.refinementPreviewUrl});
          publishSettings=await ensureSettings();
          await save(state.stage==='精绘待目检' ? state.stage : '发布设置已核对',{publishSettings});
        } catch (error) {
          if (!submitOnly) throw error;
          await append({event:'refinement_settings_deferred',reason:error.message,code:error.code});
          return {ok:true,stage:state.stage,settingsIssue:error.message};
        }
      }
      if (submitOnly) return {ok:true,stage:state.stage};
      const refined=await readRefinement(timeoutMs);
      // 保留旧阶段名以便旧案例继续；此阶段已不要求再次目检。
      await save('精绘待目检',{refinedImage:refined.url,publishSettings});
      return allowFinalPublish ? publishAsset(refined.url,publishSettings) : refined;
    }),
    publish:sequential('publish',publishAsset),
    verifyDetail:sequential('verifyDetail',verifyDetail),
    confirmDetailCover:sequential('confirmDetailCover',async({detailUrl,detailTitle,detailImage}={})=>{
      if (videoResult || !['发布已尝试','详情已核验'].includes(state.stage)) throw Error('仅已提交发布的图片支持裁剪封面核验');
      const current=await readDetail(await detailPage());
      if (!current?.cropImages?.includes(detailImage) || current.detailUrl!==detailUrl || current.detailTitle!==detailTitle) {
        throw Error('详情或裁剪封面已有变化，请重新目检当前详情');
      }
      return saveVerifiedDetail({...current,detailImage},'展示封面目检');
    }),
    selectVideoVersion:sequential('selectVideoVersion',async url=>{
      await guard('成片待目检');
      if (!video) throw Error('仅视频任务支持版本选优');
      const version=uniqueItem(state.videoVersions ?? [],candidate=>sameCoverResource(candidate.url,url),'历史成片');
      // Require the selected historical result to be visible before changing the saved prompt.
      const candidates=(await readGenerationAssets()).filter(asset=>asset.ready && asset.selected!=='false');
      if (candidates.length!==1 || !sameCoverResource(candidates[0].url,version.url)) {
        throw Error('请在原草稿中切换到选中的历史成片，再核对资源；当前页面尚未确认该版本');
      }
      Object.assign(expected,{prompt:version.prompt,video:{...expected.video,prompt:version.videoPrompt}});
      await pastePrompt();
      await configureVideo();
      const readback=await readGeneration();
      if (readback.prompt!==expected.prompt || readback.video.prompt!==expected.video.prompt) throw Error('历史版本提示词读回不符');
      macro=makeMacro();
      await save('成片待目检',{expected,baseVideo:version.url,videoResult:candidates[0],selectedVideoVersion:version.url});
      return candidates[0];
    }),
    async reviewAndAdvance(review) {
      const {stage}=await recordReview(review);
      const {url,passed,prompt,reason,selectBest}=review;
      if (!passed) {
        if (!['成片待目检','首图待目检'].includes(stage)) throw Error(`质检未通过，保留原草稿：${reason}`);
        if (video && (selectBest || (state.rework ?? []).length>=maxVideoReworks)) {
          return {selectionRequired:true,versions:flow.videoVersions};
        }
        return flow.regenerate(prompt,reason,{submitOnly:true});
      }
      if (stage==='精绘待目检') return flow.publish(url);
      const prepared=await flow.preparePublish(url);
      if (!video || !prepared?.url) return prepared;
      return flow.publish(url);
    },
  };
  return flow;
  async function publishAsset(asset,checkedSettings) {
    const readyStage=videoResult ? '视频待发布' : '精绘待目检';
    await guard(readyStage,...(dance ? ['舞蹈成片已核验'] : []));
    const approved=videoResult ? state.baseVideo : state.refinedImage;
    if (!allowFinalPublish) throw Error('本次未授权发布');
    if (!asset || !sameCoverResource(asset,approved)) throw Error('请使用本草稿当前的成品');
    if (video) await assertVideoReviewed(approved);
    if (dance) await assertDanceReady(approved);
    await openFinal(checkedSettings);
    const input=finalTitleInput();
    await input.fill(expected.finalTitle);
    const finalButton=role('button','发布',panel());
    const description=panel().getByPlaceholder(/分享一下你对这个(?:图片|视频)的感受吧/);
    const button=await data(finalButton);
    if (!button.visible || button.disabled || await input.evaluate(e=>e.value)!==expected.finalTitle ||
        (await description.count()>0 && (await data(description)).rawValue!=='') ||
        (video && !await verifyFinalVideo(approved))) throw Error('最终发布预览不符');
    await guard(readyStage);
    await save('发布已尝试',{finalTitle:expected.finalTitle});
    try {
      await publishStep('最终发布按钮',()=>nativeClick(finalButton));
    } catch (error) {
      if (error.actionNotInvoked===true) await save(readyStage);
      throw error;
    }
    return verifyDetail({reopen:false});
  }
  async function pastePrompt(locator=prompt,value=expected.prompt) {
    const target=normalizePrompt(value);
    const native=await getNativeTab?.(draft);
    const field=locator===videoPrompt ? '视频生成描述' : '描述想要生成的图片';
    const editor=locator();
    const press=(browserKey,nativeKey)=>native ? native.pressKey(null,nativeKey) : editor.press(browserKey);
    let issue;
    for (const [index,selectAll] of ['Meta+a','ControlOrMeta+A'].entries()) {
      await click(locator);
      const current=await readPrompt(locator);
      if (current && current!==target) {
        await press(selectAll,'super+a');
        await press('Backspace','BackSpace');
        if (await readPrompt(locator) && native?.selectText) {
          // 某些富文本框吞掉 Cmd+A；只用当前新鲜 AX 索引精确选中可见全文。
          const ax=await createExecutionTrace(native,append).tab.getAXState({emit:false});
          const prefix=(await readPrompt(locator)).split('\n').find(line=>line.trim()).slice(0,64);
          const matches=String(ax).split('\n').filter(line=>/text entry area/.test(line) && line.includes(prefix));
          const ids=[...new Set(matches.map(line=>line.match(/(?:^|\s)(\d+) text entry area/)?.[1]).filter(Boolean))];
          if (ids.length===1) {
            const raw=await editor.evaluate(e=>e.innerText);
            await native.selectText(Number(ids[0]),raw);
            await press('Backspace','BackSpace');
          }
        }
        if (await readPrompt(locator)) {
          issue='旧词未清空';
          await append({event:'prompt_input_mismatch',field,attempt:index+1,issue});
          continue;
        }
      }
      if (current!==target) {
        if (native) await native.paste(null,value,{format:'text'});
        else {
          await draft.clipboard.writeText(value);
          await editor.press('ControlOrMeta+V');
        }
      }
      await press('Tab','Tab');
      const actual=await readPrompt(locator);
      if (actual===target) return;
      issue='失焦后正文不同';
      await append({event:'prompt_input_mismatch',field,attempt:index+1,issue,
        expectedLength:target.length,actualLength:actual.length});
    }
    throw Error(`提示词粘贴读回不符（${field}，${issue}）`);
  }
  async function openFinal(checkedSettings) {
    if (await finalTitleInput().isVisible()) return;
    const publishSettings=checkedSettings ?? await ensureSettings();
    if (videoResult) {
      const {cover}=await waitForState('publish',{timeoutMs:15000,trace:append,probe:async()=>{
        const cover=await videoCover();
        return {ok:!!cover,cover};
      }});
      if (['成片待目检','舞蹈成片已核验'].includes(state.stage)) {
        await save('视频待发布',{publishSettings,videoCoverUrl:cover.url});
      }
    }
    await clickPublish('发布应用按钮',settingsButton);
    await waitPublish('最终发布面板',async()=>({ok:await visibleMatch(finalTitleInput())}));
  }

  async function detailPage() {
    const current=await draft.url();
    const url=state.detailUrl ?? draftDetail(draftUrl);
    if (current!==draftUrl || !url || !browser) return draft;
    if (recoveredDetailTab) return recoveredDetailTab;
    const matches=(await browser.tabs.list()).filter(page=>page.url===url);
    if (matches.length>1) throw Error('找到多个相同详情页，请提供当前标签');
    if (matches.length===1) recoveredDetailTab=await browser.tabs.get(matches[0].id);
    else {
      const tab=await browser.tabs.new();
      await tab.goto(url);
      recoveredDetailTab=tab;
    }
    return recoveredDetailTab;
  }

  async function readDetail(tab) {
    const detailUrl=await tab.url();
    const q=tab.playwright;
    const shortCode=detailUrl.match(detailPattern)?.[1];
    if (!shortCode || (state.detailUrl && detailUrl!==state.detailUrl)) return;
    const titles=await q.locator('main h1').filter({visible:true}).evaluateAll(nodes=>
      nodes.map(node=>node.innerText.trim()).filter(Boolean));
    if (titles.length!==1) return;
    const [detailTitle]=titles;
    const sameDraftCode=shortCode===new URL(draftUrl).pathname.split('/').filter(Boolean).at(-1);
    // 中文详情可能翻译标题。裁剪图还需短码与原草稿一致，且由助手目检。
    if (detailTitle!==expected.finalTitle && !sameDraftCode) return;
    const detail={detailUrl,shortCode,detailTitle};
    if (videoResult) {
      const matching=(await q.locator('main video').filter({visible:true}).evaluateAll(readVideos))
        .find(asset=>videoMatchesTask(asset) && sameCoverResource(asset.url,state.baseVideo));
      return {...detail,detailVideo:matching?.url};
    }
    // 只读发布卡片右侧结果；输入预览和“最近生成”历史均不属于详情封面。
    const resultImages=q.locator('main [class*="animation_rightBox-"] img').filter({visible:true});
    const images=(await assets(resultImages)).filter(a=>a.ready && a.url);
    // Publishing can bake a new JPEG in the same app/run directory instead of /assets/crop/.
    // Such a resource is only a manual-review candidate, never an automatic identity match.
    const originals=[state.baseImage,state.refinedImage].filter(Boolean);
    const cropImages=sameDraftCode ? [...new Set(images.map(a=>a.url).filter(url=>detailCrop.test(url) ||
      (videoResource.test(url) && /\.(?:jpe?g|png|webp)$/i.test(new URL(url).pathname) &&
        !originals.some(original=>sameCoverResource(url,original)) &&
        originals.some(original=>resourceDirectory(url)===resourceDirectory(original)))))] : [];
    const matching=images.find(a=>[state.baseImage,state.refinedImage].some(url=>url && sameCoverResource(a.url,url)));
    return {...detail,detailImage:matching?.url,cropImages};
  }

  async function verifyDetail({timeoutMs=35000,reopen=true}={}) {
    if (!['发布已尝试','详情已核验'].includes(state.stage)) throw Error('本案例尚未提交发布');
    await runRecords.detail();
    const tab=reopen ? await detailPage() : draft;
    const {detail}=await waitForState('detail',{timeoutMs,trace:append,probe:async()=>{
      if (tab!==draft && await tab.url()!==(state.detailUrl ?? draftDetail(draftUrl))) return {ok:false};
      const detail=await readDetail(tab);
      return {ok:!!(detail?.detailVideo || detail?.detailImage || detail?.cropImages?.length),detail};
    }});
    const {detailUrl,shortCode,detailTitle,cropImages}=detail;
    if (!detail.detailImage && cropImages?.length) {
      const reviewed=cropImages.find(url=>state.detailImage && ['展示封面目检','裁剪封面目检'].includes(state.detailVerification) &&
        sameCoverResource(url,state.detailImage));
      if (reviewed) return {detailUrl,shortCode};
      const review={detailUrl,shortCode,detailTitle,cropImages,baseImage:state.baseImage,refinedImage:state.refinedImage};
      await save(state.stage,{detailReview:review});
      return {detailReview:review};
    }
    return saveVerifiedDetail(detail,'资源地址匹配');
  }

  async function saveVerifiedDetail(result,detailVerification) {
    const {detailUrl,shortCode,detailTitle,detailImage,detailVideo}=result;
    await save('详情已核验',{publishedRevisionActive:false,detailUrl,shortCode,detailTitle,...(videoResult ? {detailVideo} : {detailImage}),
      detailVerification,detailReview:null,publishedVerifiedAt:state.publishedVerifiedAt ?? Date.now(),detailCheckedAt:Date.now()});
    return {detailUrl,shortCode,...(dance && {prompt:expected.prompt})};
  }
}
