import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {act,readControl,waitUploaded,waitForState,sameCoverResource,createExecutionTrace} from '../a1-ui.js';
import {createA1Macros} from '../a1-macros.js';

globalThis.getComputedStyle = el => ({display:'block',visibility:'visible',opacity:'1',...el.style});
const locator = (value='', extra={}) => {
  const element={value,textContent:value,tagName:'INPUT',className:'',disabled:false,
    getAttribute:()=>null,getClientRects:()=>[{}],...extra};
  return {evaluate:async fn=>fn(element),isVisible:async()=>true,element};
};
let reads=0;const events=[];
const trace=createExecutionTrace({getAXState:async()=>{reads++;return 'state';}},async e=>events.push(e));
assert.equal(await trace.tab.getAXState(),'state');
assert.equal(reads,1);assert.equal(events[0].event,'ax_complete');
// 发布只由 a1-flow 管理，底层宏不再暴露第二套发布/填表入口。
const core=createA1Macros({tab:{},ui:{}});
assert.equal(core.publish,undefined);
assert.equal(core.fillPublish,undefined);
// P0-2：真实自绘控件的4类最小适配；全空为unknown且不阻塞。
const dom=(attrs={},text='',extra={})=>locator('',{tagName:'DIV',value:undefined,textContent:text,
 getAttribute:key=>attrs[key]??null,outerHTML:'<div></div>',...extra});
assert.equal(await dom({'aria-selected':'true'}).evaluate(readControl).then(x=>x.value),'true');
assert.equal(await dom({'data-value':'L1 严格安全'}).evaluate(readControl).then(x=>x.value),'L1 严格安全');
assert.equal(await dom({},'L1 严格安全').evaluate(readControl).then(x=>x.value),'L1 严格安全');
assert.equal(await dom().evaluate(readControl).then(x=>x.value),'unknown');
// P0-3：同名镜像不得取first；每次工厂解析，重渲染时重新解析一次。
const actionLoc=(count,click=async()=>{})=>({...locator('button'),count:async()=>count,
 evaluateAll:async fn=>fn(Array.from({length:count},()=>({outerHTML:'<button>同名</button>',getClientRects:()=>[{}],getAttribute:()=>null}))),click});
await assert.rejects(()=>act(()=>actionLoc(2),{timeoutMs:1}),e=>e.code==='locator_ambiguous' && e.candidates.length===2 && e.candidates.every(x=>x.html.length<=200));
let resolutions=0,actionClicks=0;
await act(()=>{resolutions++;return actionLoc(1,async()=>{if(resolutions===1)throw Error('detached');actionClicks++;});},{timeoutMs:1});
assert.equal(resolutions,2);assert.equal(actionClicks,1);
let retryClicks=0;
await assert.rejects(()=>act(()=>actionLoc(1,async()=>{retryClicks++;throw Error('timeout');}),{timeoutMs:1}),/locator_ambiguous/);
assert.equal(retryClicks,1);
// P0-1：blob、非本站CDN、按钮禁用、队列非零均不能通过上传门禁。
let thumbnailSrc='blob:local',queue=0;const uploadLog=[];
const uploadScope={thumbnail:()=>({evaluateAll:async fn=>fn([{src:thumbnailSrc,complete:true,naturalWidth:100}])}),
 generate:()=>locator('生成'),queueCount:async()=>queue};
const snap=async()=>({url:'https://a1.art/editor',buttons:['生成'],queueCount:queue});
await assert.rejects(()=>waitUploaded(uploadScope,{timeoutMs:0,snapshot:snap}),e=>e.code==='upload_timeout' && e.snapshot.queueCount===0);
thumbnailSrc='https://evil.test/a1cdn/file.png';
await assert.rejects(()=>waitUploaded(uploadScope,{timeoutMs:0}),/upload_timeout/);
thumbnailSrc='https://a1cdn.a1.art/folder/image.png?secret=value';queue=1;
await assert.rejects(()=>waitUploaded(uploadScope,{timeoutMs:0}),/upload_timeout/);
queue=0;const uploadEvidence=await waitUploaded(uploadScope,{timeoutMs:0,trace:async e=>uploadLog.push(e)});
assert.equal(uploadEvidence.thumbnailSrc[0],'https://a1cdn.a1.art/image.png');
assert.equal(typeof uploadEvidence.uploadedAt,'number');assert.equal(typeof uploadEvidence.waitedMs,'number');
assert.equal(uploadLog[0].event,'uploaded');
await assert.rejects(()=>waitUploaded({...uploadScope,generate:()=>locator('生成',{disabled:true})},{timeoutMs:0}),/upload_timeout/);
assert.equal(typeof (await waitUploaded({...uploadScope,queueCount:async()=>'unknown'},{timeoutMs:0})).uploadedAt,'number');
assert.equal(typeof (await waitUploaded({...uploadScope,queueCount:undefined},{timeoutMs:0})).uploadedAt,'number');
let generationClicks=0;
const missingUpload=createA1Macros({tab:{url:async()=>'',getAXState:async()=>''},ui:{generate:()=>({click:async()=>generationClicks++})}});
assert.equal((await missingUpload.generateAndVerify()).ok,false);assert.equal(generationClicks,0);
let probes=0;
assert.equal((await waitForState('generation',{timeoutMs:50,intervalMs:1,probe:async()=>({ok:++probes===2})})).ok,true);
await assert.rejects(()=>waitForState('detail',{timeoutMs:0,probe:async()=>({ok:false}),snapshot:snap}),e=>e.snapshot.url==='https://a1.art/editor' && e.snapshot.buttons[0]==='生成');

// 上传→首次生成→结果读回的集成假DOM；首点仅一次。
const uploadDir=await fs.mkdtemp('/tmp/a1-upload-');
try{
 await fs.writeFile(uploadDir+'/input.png','fixture');
 let src='https://a1cdn.a1.art/previous.png',resultSrc='https://a1cdn.a1.art/old.png',generateClicks=0;
 const imageLoc=read=>({evaluateAll:async fn=>fn([{src:read(),complete:true,naturalWidth:100,naturalHeight:100}])});
 const generateButton={...actionLoc(1,async()=>{
  generateClicks++;
  resultSrc='https://a1cdn.a1.art/static/image/Invalid-image.10b9049f.png';
 })};
 const signals=[];
 const selection={title:'English Title',prompt:'本次完整提示词',size:'9:16'};
 const observed={...selection,size:'3:4',slots:['baby']};
 const pipeline=createA1Macros({tab:{url:async()=>'https://a1.art/editor',getAXState:async()=>'',playwright:{waitForEvent:async()=>({setFiles:async()=>{src='https://a1cdn.a1.art/upload.png';}})}},
 expectedGeneration:{...selection,inputs:{baby:uploadDir+'/input.png'}},
 ui:{trace:async e=>signals.push(e),upload:()=>actionLoc(1),thumbnail:()=>imageLoc(()=>src),newThumbnail:()=>({}),
  queueCount:async()=>0,generate:()=>generateButton,result:()=>imageLoc(()=>resultSrc),
  readGeneration:async()=>observed}});
 assert.equal((await pipeline.prepareUpload(uploadDir,[{name:'baby',file:'input.png'}])).ok,true);
 assert.match((await pipeline.generateAndVerify()).异常,/生图页比例未确认: 3:4/);
 assert.equal(generateClicks,0);
 observed.size=selection.size;
 const failedGeneration=await pipeline.generateAndVerify();
 assert.equal(failedGeneration.code,'generation_failed');
 assert.equal(generateClicks,1);
 assert.equal((await pipeline.generateAndVerify()).ok,false);assert.equal(generateClicks,1);
 resultSrc='https://a1cdn.a1.art/new.png';
 assert.equal((await pipeline.verifyGeneration()).ok,true);
 assert(signals.some(e=>e.event==='uploaded'&&typeof e.uploadedAt==='number'&&typeof e.waitedMs==='number'));

 const draft='https://a1.art/zh/build/example';
 const oldResult='https://a1cdn.a1.art/old.png';
 const newResult='https://a1cdn.a1.art/result.png';
 const animation='https://a1cdn.a1.art/static/image/generating_animation.ff00dd8c.gif';
 async function recoveryScenario(firstResult, firstError, extraUI={}) {
  const state={url:draft,thumb:'',result:oldResult,clicks:0,events:[],evidence:null,evidenceReads:0,buttonCount:1};
  const macro=createA1Macros({tab:{url:async()=>state.url,getAXState:async()=>'',
   playwright:{waitForEvent:async()=>({setFiles:async()=>{state.thumb='https://a1cdn.a1.art/input.png';}})}},
   ui:{resultTimeoutMs:0,trace:async e=>state.events.push(e),upload:()=>actionLoc(1),
    thumbnail:()=>imageLoc(()=>state.thumb),result:()=>imageLoc(()=>state.result),
    readGenerationSubmission:async()=>{state.evidenceReads++;return state.evidence;},
    generate:()=>actionLoc(state.buttonCount,async()=>{
     state.clicks++;
     if(state.clicks===1 && firstError)throw Error(firstError);
     state.result=state.clicks===1 ? firstResult : newResult;
    }),...extraUI}});
  assert.equal((await macro.prepareUpload(uploadDir,[{name:'man',file:'input.png'}])).ok,true);
  return {state,macro};
 }

 const queued=await recoveryScenario(animation);
 const queuedTimeout=await queued.macro.generateAndVerify();
 assert.equal(queuedTimeout.code,'generation_timeout');
 assert.equal(queuedTimeout.生成核验.提交状态,'已提交');
 assert.match(queuedTimeout.生成核验.后续操作,/继续.*核验/);
 queued.state.evidence={status:'not_submitted',evidence:'与已观察到的入队信号冲突'};
 queued.state.result=oldResult+'?newThumbnail=1';
 assert.equal((await queued.macro.verifyGeneration()).code,'generation_timeout');
 assert.equal(queued.state.clicks,1);
 assert.equal(queued.state.evidenceReads,0);
 queued.state.result=newResult;
 assert.equal((await queued.macro.verifyGeneration()).ok,true);

 const unknown=await recoveryScenario(oldResult,'detached');
 const unknownFirst=await unknown.macro.generateAndVerify();
 assert.equal(unknownFirst.生成核验.提交状态,'已派发，结果未知');
 assert.match(unknownFirst.生成核验.后续操作,/继续在原草稿核验结果，不要再次提交/);
 unknown.state.evidence={status:'not_submitted'};
 assert.equal((await unknown.macro.verifyGeneration()).生成核验.提交状态,'已派发，结果未知');
 assert.equal(unknown.state.clicks,1);
 unknown.state.evidence={status:'not_submitted',evidence:'本次请求明确被拒绝，未入队'};
 unknown.state.url=draft+'-other';
 assert.match((await unknown.macro.verifyGeneration()).异常,/原草稿/);
 assert.equal(unknown.state.clicks,1);
 unknown.state.url=draft;
 const realNow=Date.now;
 const earlyClock=realNow();
 try {
  Date.now=()=>earlyClock+10000;
  const checkOnly=await unknown.macro.verifyGeneration({allowRetry:false});
  assert.equal(checkOnly.code,'generation_timeout');
  assert.equal(unknown.state.clicks,1,'超时后只查回执时不能补点');
  assert.equal((await unknown.macro.verifyGeneration()).ok,true);
 } finally {
  Date.now=realNow;
 }
 assert.equal((await unknown.macro.verifyGeneration()).ok,true);
 assert.equal(unknown.state.clicks,2);
 assert.equal(unknown.state.events.filter(e=>e.event==='generation_retry_same_draft').length,1);
 assert(unknown.state.events.some(e=>e.event==='step_end'&&e.name==='等待A1生成结果'&&typeof e.duration_ms==='number'));

 const failedRetry=await recoveryScenario(oldResult,undefined,{
  recordGenerationRetryIntent:async()=>{failedRetry.state.buttonCount=2;},
 });
 try {
  const started=realNow();
  Date.now=()=>started;
  assert.equal((await failedRetry.macro.generateAndVerify({submitOnly:true})).ok,true);
  Date.now=()=>started+5000;
  const result=await failedRetry.macro.verifyGeneration();
  assert.equal(result.code,'locator_ambiguous');
  assert.equal(result.actionNotInvoked,undefined);
  assert.equal(result.生成核验.提交状态,'已派发，结果未知');
  assert.match(result.生成核验.后续操作,/继续在原草稿核验结果，不要再次提交/);
  assert.equal(failedRetry.state.clicks,1);
 } finally {Date.now=realNow;}
 failedRetry.state.result=newResult;
 assert.equal((await failedRetry.macro.verifyGeneration()).ok,true);
 assert.equal(failedRetry.state.clicks,1);

 const silent=await recoveryScenario(oldResult,undefined,{resultTimeoutMs:6000});
 assert.equal((await silent.macro.generateAndVerify({submitOnly:true})).ok,true);
 silent.state.evidence={status:'not_submitted'};
 const silentRetryStarted=Date.now();
 await silent.macro.verifyGeneration();
 assert.ok(Date.now()-silentRetryStarted>=4900,'未确认提交时须等满5秒再补点');
 assert.equal(silent.state.clicks,2,'5秒后结果区仍空白且按钮可用时补点一次');
 assert.equal(silent.state.clicks,2,'单次补点后仍不得重复提交');

 const blocked=await recoveryScenario(newResult);
 blocked.state.buttonCount=2;
 assert.equal((await blocked.macro.generateAndVerify()).生成核验.提交状态,'未提交');
 assert.equal(blocked.state.clicks,0);

 const unknownVideo=await recoveryScenario(oldResult,undefined,{});
 const videoClick=realNow();
 try {
  Date.now=()=>videoClick;
  await unknownVideo.macro.generateAndVerify({submitOnly:true});
  Date.now=()=>videoClick+60000;
  await unknownVideo.macro.verifyGeneration();
  assert.equal(unknownVideo.state.clicks,2);
 } finally {Date.now=realNow;}

 const retryDelay=await recoveryScenario(oldResult,undefined,{resultTimeoutMs:6000});
 await retryDelay.macro.generateAndVerify({submitOnly:true});
 retryDelay.state.evidence={status:'not_submitted',evidence:'当前任务明确未提交'};
 const retryStarted=Date.now();
 await retryDelay.macro.verifyGeneration();
 assert.ok(Date.now()-retryStarted>=4900,'未确认提交时须等满5秒再补点');
 assert.equal(retryDelay.state.clicks,2);

 let loadingUrl=oldResult;
 const loadingVideo=await recoveryScenario(oldResult,undefined,{
  readGenerationAssets:async()=>[{url:loadingUrl,ready:false}],
 });
 // before 在提交时尚无新地址，随后才收到尚不能播放的地址。
 const videoBefore=await loadingVideo.macro.generateAndVerify({submitOnly:true});
 assert.equal(videoBefore.ok,true);
 loadingUrl='https://a1cdn.a1.art/assets/images/app/new.mp4';
 assert.equal((await loadingVideo.macro.verifyGeneration()).生成核验.提交状态,'已提交');
 assert.equal(loadingVideo.state.clicks,1);
 blocked.state.buttonCount=1;
 assert.equal((await blocked.macro.verifyGeneration()).ok,true);
 assert.equal(blocked.state.clicks,1);
}finally{await fs.rm(uploadDir,{recursive:true,force:true});}
// 同URL重传新增缩略图：不能白等；生成复用上传成功凭证，不再读上传门禁。
const sameUrlDir=await fs.mkdtemp('/tmp/a1-same-url-');
try {
 await fs.writeFile(sameUrlDir+'/input.png','fixture');
 let thumbnails=1,thumbnailReads=0,fullReads=0,gates=0,sameResult='https://a1cdn.a1.art/old-result.png';
 const sameUrl='https://a1cdn.a1.art/same.png';
 const samePipeline=createA1Macros({tab:{url:async()=>'https://a1.art/zh/build/example',getAXState:async()=>{fullReads++;return '';},
 playwright:{waitForEvent:async()=>({setFiles:async()=>{thumbnails++;}})}},ui:{
 trace:async()=>{},upload:()=>actionLoc(1),thumbnail:()=>({evaluateAll:async fn=>{thumbnailReads++;return fn(Array.from({length:thumbnails},()=>({src:sameUrl,complete:true,naturalWidth:10})));}}),
 queueCount:async()=>{gates++;return 0;},generate:()=>actionLoc(1,async()=>{sameResult='https://a1cdn.a1.art/new-result.png';}),
 result:()=>({evaluateAll:async fn=>fn([{src:sameResult,complete:true,naturalWidth:10}])})}});
 const started=Date.now();
 const uploadedSame=await samePipeline.prepareUpload(sameUrlDir,[{name:'man',file:'input.png'}]);
 assert.equal(uploadedSame.ok,true,uploadedSame.异常);assert(Date.now()-started<2000,'同URL上传必须2秒内成功');
 assert.equal(fullReads,0);
 const readsAfterUpload=thumbnailReads,gatesAfterUpload=gates;
 assert.equal((await samePipeline.generateAndVerify()).ok,true);
 assert.equal(thumbnailReads,readsAfterUpload);assert.equal(gates,gatesAfterUpload);
}finally{await fs.rm(sameUrlDir,{recursive:true,force:true});}

// 精绘提交只执行一次，成品等待由完整流程处理。
let refineClicks=0,axReads=0;
const refinement=createA1Macros({tab:{getAXState:async()=>{axReads++;return '';}},ui:{
 refine:()=>actionLoc(1,async()=>{refineClicks++;}),
}});
assert.equal((await refinement.submitRefinement()).ok,true);
assert.equal(axReads,0);
assert.equal((await refinement.submitRefinement()).ok,false);
assert.equal(refineClicks,1);
assert.equal(await dom({},'是',{tagName:'LABEL',querySelector:()=>({checked:true})}).evaluate(readControl).then(x=>x.checked),true);
assert.equal(sameCoverResource('https://a1cdn.a1.art/test.jpeg?thumbnail/500x','https://a1cdn.a1.art/test.jpeg?imageMogr2/format/webp'),true);
assert.equal(sameCoverResource('https://a1cdn.a1.art/other.jpeg','https://a1cdn.a1.art/test.jpeg'),false);
console.log('A1 UI passed: locator guards, upload gate, generation recovery, and single refinement submission');
