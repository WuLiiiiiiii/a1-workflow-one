import {access} from 'node:fs/promises';
import {constants} from 'node:fs';
import {resolve} from 'node:path';
import {act, readControl, waitUploaded, waitForState, pageStateSnapshot} from './a1-ui.js';
/* A1 CUA 底层宏。通过 cua_repl 加载；不在 shell 中操作浏览器。
 * createA1Macros({tab, ui, expectedGeneration})。
 * ui 必须来自本任务新鲜页面观察；传 locator/locator 工厂，不传旧 AX 编号。
 * 业务入口统一为 startA1Flow；此模块仅供流程封装与回归测试调用。
 * 没有绑定时明确失败，不猜控件；CSS禁用也拦截。
 * 启动步骤见 ../流程1/README.md 的「启动宏」；自动封面只读，不点击。
 */

export function createA1Macros({tab, ui, expectedGeneration, generationAttempt}) {
  let generation = generationAttempt && {...generationAttempt};
  let refinementAttempted = false;
  let checkingGeneration = false;
  let at = '尚未执行';
  const verifiedUploads = new Map(Object.entries(generationAttempt?.uploadUrls ?? {}).map(([name,url])=>[name,[url]]));
  const trace = event => ui.trace ? ui.trace(event) : Promise.resolve();
  const snapshot = () => pageStateSnapshot(tab,{buttons:ui.buttonSnapshot,queueCount:ui.queueCount});
  const step = async (label, fn) => {
    at = label; const start=Date.now(); let status='ok';
    try { return await fn(); } catch(e) {status='error';throw e;} finally {
      const duration_ms=Date.now()-start;
      await trace({event:'step_end',name:label,status,duration_ms});
      if(duration_ms>=180000) await trace({event:'step_slow',name:label,duration_ms,tokenCount:null});
    }
  };
  let uploadNames=[], uploadsVerified=false;
  const uploaded = async () => {
    if(!uploadNames.length || !ui.generate) throw Error('upload_signal_unbound');
    for(const name of uploadNames) await waitUploaded({thumbnail:()=>ui.thumbnail(name),generate:()=>need('generate'),queueCount:ui.queueCount},
      {trace,snapshot,timeoutMs:ui.uploadTimeoutMs ?? 90000});
  };
  const resource = url => url.split(/[?#]/,1)[0];
  async function markAccepted(submission) {
    if (submission.accepted) return;
    submission.accepted=true;
    await ui.recordGenerationAccepted?.();
  }
  async function probeAssets(state, readAssets, before, submission) {
    const result=await readAssets();
    const fresh=result.filter(x=>x.url && !x.url.startsWith('blob:') && !before.some(url=>resource(url)===resource(x.url)));
    // 视频地址往往先到、可播放状态后到；已收到新成品地址即视为本次提交已受理。
    if (submission && fresh.some(x=>/^https:\/\/a1cdn\.a1\.art\/assets\/images\//i.test(x.url))) {
      await markAccepted(submission);
    }
    if (submission && fresh.some(x=>/^https:\/\/a1cdn\.a1\.art\/static\/image\/generating_animation\./i.test(x.url))) {
      await markAccepted(submission);
    }
    const failed=fresh.filter(x=>x.ready && /^https:\/\/a1cdn\.a1\.art\/static\/image\/Invalid-image\./i.test(x.url));
    const done=fresh.filter(x=>x.ready && !/^https:\/\/a1cdn\.a1\.art\/static\/image\//i.test(x.url));
    if (!done.length && failed.length) {
      if(submission) await markAccepted(submission);
      const error = new Error('A1 结果显示请重新生成，未取得成品');
      error.code = `${state}_failed`;
      throw error;
    }
    return {ok:done.length>0,assets:done};
  }
  const waitAssets = (state, readAssets, before, timeoutMs=ui.resultTimeoutMs ?? 120000, submission) =>
    waitForState(state,{timeoutMs,trace,snapshot,probe:()=>probeAssets(state,readAssets,before,submission)});
  const generationAssets = ui.readGenerationAssets ?? (()=>images(ui.result(0)));
  const generationResult = signal => ({状态:'已生成，待视觉质检',成品URL:signal.assets.map(x=>x.url)});
  const waitGeneration = (submission,timeoutMs=ui.resultTimeoutMs ?? 120000,retryEvidence) => step('等待A1生成结果',async()=>{
    const deadline=Date.now()+timeoutMs;
    let signal=await waitForState('generation',{timeoutMs,trace,snapshot,probe:async()=>{
      const result=await probeAssets('generation',generationAssets,submission.before,submission);
      if (result.ok || submission.accepted || submission.retried) return result;
      const evidence=submission.notInvoked ? {status:'not_submitted',evidence:'点击未调用'}
        : await ui.readGenerationSubmission?.();
      if (evidence?.status==='accepted') {
        await markAccepted(submission);
        return result;
      }
      if (!retryEvidence) return result;
      const button=need('generate');
      if (!submission.notInvoked && Date.now()<(submission.firstClickAt ?? Infinity)+5000) return result;
      return await button.count()===1 && await button.isVisible() && await enabled(button)
        ? {ok:true,retry:retryEvidence} : result;
    }});
    if (signal.retry) {
      if (await tab.url()!==submission.url) throw Error('请回到原草稿核验本次生成');
      await preflightGeneration();
      const latest=await probeAssets('generation',generationAssets,submission.before,submission);
      // 补点前再次确认；按钮可用、等待超时都不证明未提交。
      const evidence=submission.notInvoked ? null : await ui.readGenerationSubmission?.();
      if (!latest.ok && !submission.accepted && evidence?.status==='accepted') await markAccepted(submission);
      if (!latest.ok && !submission.accepted && retryEvidence) {
        submission.retried=true;
        submission.notInvoked=false;
        await ui.recordGenerationRetryIntent?.(Date.now());
        await trace({event:'generation_retry_same_draft',url:submission.url,evidence:signal.retry});
        try { await step('原草稿重新提交生成',()=>clickGenerate(submission)); }
        catch(error) { submission.notInvoked=error.actionNotInvoked===true; throw error; }
        const at=Date.now();
        await ui.recordGenerationRetry?.(at);
        await trace({event:'generation_retry_submitted',at});
      }
      signal=latest.ok ? latest : await waitAssets('generation',generationAssets,submission.before,
        Math.max(0,deadline-Date.now()),submission);
    }
    await markAccepted(submission);
    return generationResult(signal);
  });
  async function preflightGeneration() {
    if (!expectedGeneration) return;
    await step('生成前核对标题、提示词、比例和模特', async () => {
      const {title, prompt, size, inputs, video} = expectedGeneration;
      const observed = await ui.readGeneration();
      if (!/^[\x20-\x7e]+$/.test(title) || !/[A-Za-z]/.test(title) || observed.title !== title) {
        throw new Error('生图页英文标题未确认');
      }
      if (!prompt || observed.prompt !== prompt) throw new Error('生图提示词与本次完整提示词不符');
      if (!size || observed.size !== size) throw new Error(`生图页比例未确认: ${observed.size ?? 'unknown'}`);
      if (video && (observed.video?.prompt!==video.prompt || observed.video.durationSeconds!==video.durationSeconds ||
          observed.video.quality!==video.quality)) {
        throw new Error('H3 视频提示词、时长或 HD 清晰度与本次任务不符');
      }
      const observedSlots = new Set(observed.slots);
      const modelSlots = Object.keys(inputs);
      if (modelSlots.length !== verifiedUploads.size || modelSlots.length !== observed.slots?.length ||
          modelSlots.some(name => !observedSlots.has(name))) throw new Error('模特槽位与本次任务不符');
      for (const name of Object.keys(inputs)) {
        const current = await images(ui.thumbnail(name));
        const verified = verifiedUploads.get(name);
        if (!verified?.length || current.length !== verified.length ||
            current.some((image, index) => !image.ready || image.url !== verified[index])) {
          throw new Error(`模特 ${name} 的上传缩略图与本次记录不符`);
        }
      }
      await trace({event:'generation_preflight_ok',title,size,slots:observed.slots,
        ...(video && {video:{durationSeconds:video.durationSeconds,quality:video.quality}})});
    });
  }
  async function clickGenerate(submission) {
    await act(async()=>{
      if (await tab.url()!==submission.url) throw Error('生成操作已离开原草稿');
      submission.firstClickAt ??= Date.now();
      return need('generate');
    },{retryAfterInvocation:false});
  }
  const need = key => {
    if (!ui[key]) throw new Error(`缺少当前页面绑定: ${key}`);
    return ui[key]();
  };
  // 本站用CSS类disabled-*禁用按钮，原生isEnabled()不足以判定可提交。
  const enabled = locator => locator.evaluate(el => !el.disabled &&
    el.getAttribute('aria-disabled') !== 'true' &&
    !/(?:^|\s)disabled(?:-|\s|$)/.test(el.className || ''));
  async function images(locator) {
    return (await locator).evaluateAll(elements => elements.map(el => ({
      url: el.currentSrc || el.src || '',
      ready: el.complete === true && el.naturalWidth > 0,
      width: el.naturalWidth, height: el.naturalHeight,
    })));
  }
  async function run(name, fn) {
    const start = Date.now();
    at = name;
    try {
      const fields = await fn();
      const ok = fields.状态 !== '进行中';
      return {ok, 成功标志:ok, 关键字段:fields, 异常:null,
        时间戳:{开始:start, 结束:Date.now()}, 宏:name};
    } catch (e) {
      // 仅最外层收口；异常后不继续点击、不换 index、不重传或重提。
      const currentSnapshot=e.snapshot || await snapshot();
      await trace({event:'macro_error',macro:name,code:e.code||null,error:String(e),snapshot:currentSnapshot});
      const recovery=['generateAndVerify','verifyGeneration'].includes(name) && generation ? {
        原草稿URL:generation.url,
        提交状态:generation.accepted ? '已提交' : generation.notInvoked ? '未提交' : '未知',
        已原页重试:generation.retried,
        后续操作:generation.accepted ? '继续在原草稿核验结果，不要再次提交' :
          generation.notInvoked ? '确认点击未调用，可在原草稿补点一次' :
          '状态未知，继续在原草稿核验；按钮恢复可用或等待变久都不能作为补点依据',
      } : undefined;
      return {ok:false, 成功标志:false, 停在哪:at, 最后状态:currentSnapshot, 状态说明:'故障时实时快照，unknown表示当前信号不可读',
        ...(recovery ? {生成核验:recovery} : {}),
        ...(e.actionNotInvoked===true && {actionNotInvoked:true}),
        code:e.code||null,candidates:e.candidates||null,
        异常:String(e.message || e), 时间戳:{开始:start, 结束:Date.now()}, 宏:name};
    }
  }
  return {
    // 图 = [{name:'man', file:'输入图-61-1.png'}, ...]。
    // ui.upload(name) 与 ui.thumbnail(name) 必须绑定同一可见输入组件。
    async prepareUpload(directory, files) {
      return run('prepareUpload', async () => {
        if (!Array.isArray(files) || !files.length) throw new Error('图片清单为空');
        if(typeof ui.trace!=='function')throw Error('缺少执行跟踪落盘绑定，禁止上传');
        uploadNames=[]; uploadsVerified=false;
        verifiedUploads.clear();
        for (const item of files) {
          const file = resolve(directory, item.file);
          if (expectedGeneration && expectedGeneration.inputs[item.name] !== file) {
            throw new Error(`模特文件与本次 ${item.name} 槽位不符`);
          }
          await access(file,constants.R_OK);
          if (!ui.upload || !ui.thumbnail) throw new Error('缺少上传组件绑定');
          const current = await images(ui.thumbnail(item.name));
          const before = current.map(x => x.url);
          const persisted = await ui.getUploadRecord?.(item.name);
          if (persisted) {
            if (persisted.file !== file) throw Error(`模特 ${item.name} 与已记录的上传文件不符`);
            const ready = current.length === 1 && current[0].ready &&
              current[0].url.startsWith('https://a1cdn.a1.art/');
            if (!ready || (persisted.url && persisted.url !== current[0].url)) {
              throw Error(`请核验 ${item.name} 原槽位的上传状态，页面未确认本次文件`);
            }
            if (!persisted.url) await ui.recordUploadComplete?.(item.name, file, current[0].url);
            verifiedUploads.set(item.name, [current[0].url]);
            uploadNames.push(item.name);
            continue;
          }
          if (ui.recordUploadIntent && before.length) throw Error(`模特 ${item.name} 槽位已有未确认图片`);
          await step(`上传 ${item.name}: 选择文件`, async () => {
            const chooser = tab.playwright.waitForEvent('filechooser', {timeout:6000});
            // 立即消化并发 promise 的未处理拒绝；下面仍 await 原 promise，失败即退出。
            chooser.catch(() => {});
            await act(()=>ui.upload(item.name),{retryAfterInvocation:false});
            const fileChooser = await chooser;
            await ui.recordUploadIntent?.(item.name, file);
            await fileChooser.setFiles([file]);
          });
          const uploadedSlot = await step(`上传 ${item.name}: 等待CDN缩略图`, () => waitForState('upload', {
            timeoutMs:ui.uploadTimeoutMs ?? 90000,trace,snapshot,probe:async()=>{
              const loaded=await images(ui.thumbnail(item.name));
              return {urls:loaded.map(image => image.url), ok:loaded.length>0 && loaded.every(x=>{
                try{return x.ready && (!before.includes(x.url) || loaded.length>before.length) && new URL(x.url).hostname==='a1cdn.a1.art' && /^https?:/.test(x.url);}catch{return false;}
              })};
            }
          }));
          await ui.recordUploadComplete?.(item.name, file, uploadedSlot.urls[0]);
          verifiedUploads.set(item.name, uploadedSlot.urls);
          uploadNames.push(item.name);
        }
        await step('核验全部上传与生成按钮及已知队列',uploaded);
        uploadsVerified=true;
        return {已上传数:uploadNames.length};
      });
    },
    async generateAndVerify({submitOnly=false}={}) {
      return run('generateAndVerify',async()=>{
        if(generation || checkingGeneration) throw Error('已有生成尝试，请用 verifyGeneration 在原草稿核验');
        if (!uploadsVerified) throw Error('upload_signal_unbound: 尚无本次上传核验成功记录');
        checkingGeneration=true;
        try {
          const url=await tab.url();
          if (!url || (ui.draftUrl && ui.draftUrl!==url)) throw Error('未确认当前草稿地址');
          const before=(await generationAssets()).map(x=>x.url).filter(Boolean);
          await preflightGeneration();
          await ui.recordGenerationIntent?.({before});
          const submission={before,url,accepted:false,notInvoked:false,retried:false};
          generation=submission;
          try { await step('提交生成',()=>clickGenerate(submission)); }
          catch(error) {
            submission.notInvoked=error.actionNotInvoked===true;
            if (submission.notInvoked) await ui.recordGenerationNotInvoked?.();
            throw error;
          }
          await ui.recordGenerationSubmitted?.();
          if(submitOnly) return {状态:expectedGeneration?.video ? '已点击生成，待确认成片' : '已点击生成，待确认出图'};
          return await waitGeneration(submission);
        } finally { checkingGeneration=false; }
      });
    },
    async verifyGeneration({timeoutMs}={}) {
      return run('verifyGeneration',async()=>{
        const submitted=generation;
        if(!submitted)throw Error('无本次生成提交记录');
        if(checkingGeneration)throw Error('正在核验本次生成，请等待');
        checkingGeneration=true;
        try {
          if(await tab.url()!==submitted.url)throw Error('请回到原草稿核验本次生成');
          return await waitGeneration(submitted,timeoutMs);
        } finally { checkingGeneration=false; }
      });
    },
    async retryGeneration({evidence,timeoutMs}={}) {
      return run('retryGeneration',async()=>{
        const submitted=generation;
        if (!submitted || checkingGeneration || submitted.accepted || submitted.retried) throw Error('当前轮次不可补点');
        const proof=submitted.notInvoked ? '点击未调用' : typeof evidence==='string' && evidence.trim();
        if (!proof) throw Error('请提供原草稿未入队的证据');
        if (await tab.url()!==submitted.url) throw Error('请回到原草稿核验本次生成');
        checkingGeneration=true;
        try { return await waitGeneration(submitted,timeoutMs,proof); }
        finally { checkingGeneration=false; }
      });
    },
    async submitRefinement() {
      return run('submitRefinement', async () => {
        if (refinementAttempted) throw Error('已有精绘尝试，请在原草稿核验结果');
        if (!ui.refine) throw Error('缺少精绘按钮绑定');
        refinementAttempted = true;
        try {
          await step('提交精绘 1', () => act(ui.refine,{retryAfterInvocation:false}));
        } catch (error) {
          if (error.actionNotInvoked===true) refinementAttempted=false;
          throw error;
        }
        return {图片数:1, 状态:'已提交精绘，可填写发布信息'};
      });
    },
  };
}
