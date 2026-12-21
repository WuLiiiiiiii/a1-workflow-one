import {strict as assert} from 'node:assert';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startA1NodeFlow, latestVerifiedNodeVideoPublication} from '../a1-node-flow.js';
import {prepareA1Batch, readA1Batch} from '../a1-intake.js';
import {prepareA1BatchFromN8n} from '../a1-n8n-intake.js';

const folder=await mkdtemp(join(tmpdir(),'a1-node-flow-'));
try {
  const casePath=join(folder,'任务与状态.json');
  const draftUrl='https://a1.art/zh/build-flow/6sl36';
  const detailUrl='https://a1.art/zh/6sl36';
  const oldVideo='https://a1cdn.a1.art/assets/images/old.mp4';
  const newVideo='https://a1cdn.a1.art/assets/images/new.mp4';
  const version={url:newVideo,width:608,height:1088,durationSeconds:6.583};
  let url=draftUrl;
  let candidates=[version];
  let detailTitle='2027 Handshake';
  const locator={
    filter(){return this;},
    evaluateAll:async(read,...args)=>read(candidates.map(candidate=>({
      src:candidate.url,currentSrc:candidate.url,readyState:candidate.durationSeconds ? 2 : 0,
      videoWidth:candidate.width,videoHeight:candidate.height,duration:candidate.durationSeconds,
    })),...args),
    evaluate:async()=>candidates,
    isVisible:async()=>true,
  };
  const tab={url:async()=>url,playwright:{locator:selector=>selector==='main h1'
    ? {...locator,evaluateAll:async()=>[detailTitle]} : locator,getByRole:()=>locator}};
  const source='| 单人男性+短剧剧情+H3驾驭小白牛+视频+原 | 2026-12-11 |   | 多国-测新 | Meta | 巴西 | P3（竞品/社媒普通测新） | 短剧剧情 |   | media3.mp4 | 巴西_1_男_中年_普通_9:16 | 否 |   |   | 承接：2构图，不复刻服装，10s |   |   | 9:16 |';
  const reference=join(folder,'media3.mp4');
  const model=join(folder,'man.jpg');
  await Promise.all([writeFile(reference,'video fixture'),writeFile(model,'model fixture')]);
  const caseDir=join(folder,'batch');
  const batch=await prepareA1Batch({caseDir,source,attachments:[reference]});
  assert.deepEqual(batch.items.map(item=>[item.rowIndex,item.compositionIndex,item.issues]),[[1,1,[]],[1,2,[]]]);
  const current=batch.next;
  assert.equal(current.projectDate,'2026-12-11');
  assert.equal(current.priority,'P3（竞品/社媒普通测新）');
  assert.equal(current.channel,'Meta');
  assert.equal(current.country,'巴西');
  assert.equal(current.sheetTheme,'短剧剧情');
  assert.equal(current.brief,'承接：2构图，不复刻服装，10s');
  assert.deepEqual(current.inputs,[{name:'man',kind:'单人',people:1,sex:'男',age:'中年',source:'巴西_1_男_中年_普通_9:16'}]);
  const referencePlan={reference,durationSeconds:10,
    firstFrame:[{id:'arena',expected:'红闸与土场',critical:true}],
    beats:[{id:'ride',expected:'骑手在牛背上转向',critical:true,start:0,end:10}],
    checks:[{id:'clothes',expected:'沿用模特原衣服',critical:true}]};
  const fullPrompt=[
    'subject_definitions:','<Subject 1>：第 1 张输入图中的骑手。','',
    'summary:','[reference generation] 骑手留在牛背上。','',
    'retention_analysis:','<Subject 1>：attribute_transfer，保持人物身份。','',
    'detailed_description:','[Shot 1] At 00:00.000，<Subject 1> 在牛背上保持平衡。','',
    'overall_soundscape:','人群的欢呼声。','',
    'non_diegetic_music:','N/A',
  ].join('\n');
  const fromIntake=await startA1NodeFlow({casePath:current.casePath,tab,getNativeTab:async()=>{},
    fields:{title:'White Bull Rodeo',prompt:fullPrompt,referencePlan,files:{man:model},topicMode:'new'}});
  assert.deepEqual((await fromIntake.inspect()).task,{
    title:'White Bull Rodeo',region:['拉美','巴西'],theme:'短剧剧情',topicMode:'new',audience:'单人男性',
    topic:'驾驭小白牛',reference,prompt:fullPrompt,referencePlan,durationSeconds:10,size:'9:16',
    inputs:[{name:'Man',file:model}],
  });
  const handoffFile=join(folder,'handoff.json');
  await writeFile(handoffFile,JSON.stringify({
    执行入口:'Codex 流程一',交接状态:'待 Codex 处理',
    选题数据:{
      主记录ID:'rec1',子记录ID:[],
      第一步信息:{选题名称:'单人男性+短剧剧情+H3驾驭小白牛+视频+原',国家:'巴西'},
      承接要求:'1构图，不复刻服装，10s',模特标签:'1、单人、男、中年',
      参考图片:[{来源记录ID:'rec1',构图:1,本地路径:reference}],
    },
  }));
  const handoff=await prepareA1BatchFromN8n({caseDir:join(folder,'handoff'),handoffFile});
  assert.equal(handoff.status,'待 Codex 处理');
  const handoffTask={recordId:'rec1',composition:1,tab,getNativeTab:async()=>{}};
  const handedOff=await handoff.startComposition({...handoffTask,
    fields:{title:'White Bull Rodeo',videoPrompt:fullPrompt,referencePlan,files:{man:model}}});
  assert.equal((await handedOff.inspect()).task.prompt,fullPrompt);
  assert.equal((await handedOff.inspect()).task.size,'9:16');
  const rebound=await handoff.startComposition(handoffTask);
  assert.equal(rebound.draftUrl,draftUrl);

  const afterStart=await readA1Batch(caseDir);
  assert.equal(afterStart.next.stage,'配置中');
  const createdCase=JSON.parse(await readFile(current.casePath,'utf8'));
  createdCase.a1NodeFlow.stage='详情已核验';
  Object.assign(createdCase,{shortCode:'6sl36',detailUrl});
  await writeFile(current.casePath,JSON.stringify(createdCase));
  assert.equal((await readA1Batch(caseDir)).next.compositionIndex,2);

  const state={draftUrl,stage:'生成已尝试',task:{title:'2027 Handshake',region:['拉美','巴西'],durationSeconds:6,size:'9:16'},
    versions:[],pendingGeneration:{prompt:'完整修订词',before:[oldVideo],reason:'修复结尾',attemptedAt:Date.now()}};
  const save=async state=>writeFile(casePath,JSON.stringify({a1NodeFlow:state}));
  const trialTask=(await fromIntake.inspect()).task;
  const modelUrl='https://a1cdn.a1.art/trial.jpg';
  const priorPrompt='原提示词';
  const revision=fullPrompt.replace('在牛背上保持平衡。','在牛背上转向并一直留在画面中。');
  const actions=[];
  let previewOpen=false;
  let editorText=priorPrompt;
  let size='3:4';
  let sizeSelected=false;
  let duration='9s';
  let durationSelected=false;
  let thumbnailReads=0;
  let corruptPaste=false;
  let retrySelection=false;
  let fullSelection=false;
  let generateClicks=0;
  let buttonNotReadyReads=0;
  let animationVisible=false;
  let showNewVideo=true;
  const loadingVideo='https://a1cdn.a1.art/assets/images/loading.mp4';
  const graph={inputs:[{name:'Man',id:'input'}],generators:[{name:'视频生成器1',id:'video'}],
    edges:['Edge from input to video']};
  const target=(label,methods={})=>({
    filter(){return this;},
    isVisible:async()=>true,
    waitFor:async()=>{},
    click:async()=>{actions.push(label);},
    ...methods,
  });
  const editor=target('打开描述框',{
    evaluate:async fn=>fn.name==='readDescription' ? editorText : fullSelection,
    press:async key=>{
      actions.push(key);
      if (key==='Meta+a') fullSelection=!retrySelection;
      if (key==='Meta+Shift+ArrowDown') fullSelection=true;
      if (key==='Backspace') editorText='';
    },
  });
  const trialTab={url:async()=>draftUrl,playwright:{
    evaluate:async()=>graph,
    getByPlaceholder:()=>target('标题',{evaluate:async()=>trialTask.title}),
    getByRole:(role,name)=>({
      '预览滤镜':target('预览',{isVisible:async()=>previewOpen}),
      '设置':target('设置标题'),
      '智能多图':target('多图',{getAttribute:async()=> 'true'}),
    }[name.name]??(role==='button' && String(name.name).includes('立即尝试')
      ? target(String(name.name),{
        count:async()=>1,
        evaluate:async read=>{
          const disabled=buttonNotReadyReads>0;
          buttonNotReadyReads=Math.max(0,buttonNotReadyReads-1);
          return read({disabled,getAttribute:()=>null,className:'',getClientRects:()=>[{}]});
        },
        click:async()=>{
          assert.equal(buttonNotReadyReads,0);
          generateClicks++;
          actions.push(String(name.name));
        },
      })
      : target(String(name.name)))),
    getByText:value=>target(value,{click:async()=>{actions.push(value);sizeSelected=true;}}),
    locator:selector=>({
      '.textareaContent-JpSX[data-slate-editor]':editor,
      '.stepper-NiLm .value-npT9':target('时长',{innerText:async()=>{
        const displayed=duration;
        if (durationSelected) duration='10s';
        return displayed;
      }}),
      '.stepper-NiLm button':target('增加时长',{click:async()=>{
        actions.push('增加时长');
        durationSelected=true;
      }}),
      '.value-UVyM':target('画幅',{innerText:async()=>{
        const displayed=size;
        if (sizeSelected) size='9:16';
        return displayed;
      }}),
      '.card-pjUO':target('尺寸卡片',{
        filter({has,visible}){
          assert.ok(has || visible);
          return this;
        },
        locator:selector=>({
          '.value-UVyM':trialTab.playwright.locator('.value-UVyM'),
          '.build_button-Iad3':target('打开尺寸设置'),
        }[selector]),
      }),
      '.react-flow__pane':target('画布',{evaluate:async()=>[1,2]}),
      '.emptyNode-Sv4B':target('空槽'),
      '.uploaderWrapper-C1XK':target('已上传槽位',{count:async()=>0}),
      '.uploaderWrapper-C1XK img':target('缩略图',{evaluateAll:async()=>{
        thumbnailReads++;
        return previewOpen?[modelUrl]:[];
      }}),
      'img[src^="https://a1cdn.a1.art/static/image/generating_animation."]':target('生成动画',{
        count:async()=>Number(animationVisible && generateClicks>0),
      }),
      'video':target('视频',{evaluateAll:async read=>read(
        showNewVideo && generateClicks>0 ? [{currentSrc:loadingVideo,readyState:0}] : [])}),
    }[selector]),
  }};
  globalThis.getComputedStyle=()=>({display:'block',visibility:'visible'});
  const trialState={draftUrl,stage:'待视频目检',task:trialTask,uploads:{Man:modelUrl},
    versions:[{...version,url:oldVideo,prompt:'较佳词'},{...version,prompt:priorPrompt}]};
  await save(trialState);
  const trial=await startA1NodeFlow({tab:trialTab,casePath,getNativeTab:async()=>({
    paste:async(_,text)=>{actions.push('粘贴');editorText=corruptPaste ? text.slice(0,-1) : text;},
    click:async()=>{actions.push('回预览');previewOpen=true;},
  })});
  const checklist={referenceEvidence:'看过原片',resultEvidence:'看过当前试拍版',resultUrl:newVideo,
    tailEvidence:'实际尾帧只剩土场，骑手已出画。',
    firstFrame:[{id:'arena',status:'pass',evidence:'首帧看到红闸和土场'}],
    beats:[{id:'ride',status:'fail',evidence:'第4秒骑手向前，没有转向'}],
    checks:[{id:'clothes',status:'pass',evidence:'原服装贯穿'}]};
  assert.equal((await trial.recordReview({url:newVideo,checklist})).passed,false);
  assert.deepEqual((await trial.inspect()).versions.at(-1).review.checklist,checklist);
  await assert.rejects(trial.submit({prompt:revision,reason:'修第4秒的转向',baseVersionUrl:'其他成片'}),/底稿/);
  for (const [prompt,error] of [
    ['普通分镜词',/六个字段/],
    [revision+'\n<Video 1> 提供运镜参考。',/没有对应绑定/],
    [revision.replace('第 1 张输入图','第 2 张输入图'),/实际使用/],
    [revision.replace('At 00:00.000，','At 00:00.000，9：16，'),/画幅或尺寸/],
  ]) {
    await assert.rejects(trial.submit({prompt,reason:'修结尾'}),error);
  }
  assert.deepEqual(actions,[]);
  const readyTrial=await trial.submit({prompt:revision,reason:'只修提示词',baseVersionUrl:oldVideo});
  assert.equal(readyTrial.stage,'生成已尝试');
  assert.deepEqual(actions,['增加时长','打开尺寸设置','9 : 16','打开描述框','Meta+a','Backspace','粘贴','回预览','/^立即尝试/']);
  assert.equal(thumbnailReads,1);
  assert.equal((await trial.inspect()).pendingGeneration.prompt,revision);
  assert.equal((await trial.inspect()).pendingGeneration.baseVersionUrl,oldVideo);
  assert.ok((await trial.inspect()).pendingGeneration.before.includes(oldVideo));
  assert.equal((await trial.inspect()).pendingGeneration.retryAttemptedAt,undefined);

  await save(trialState);
  actions.length=0;
  previewOpen=false;
  editorText=priorPrompt;
  corruptPaste=true;
  await assert.rejects(trial.submit({prompt:revision,reason:'只修提示词'}),/视频描述读回不符/);
  assert.deepEqual(actions,['打开描述框','Meta+a','Backspace','粘贴']);
  assert.equal((await trial.inspect()).pendingGeneration,undefined);

  await save(trialState);
  actions.length=0;
  previewOpen=false;
  editorText=priorPrompt;
  corruptPaste=false;
  retrySelection=true;
  generateClicks=0;
  animationVisible=true;
  showNewVideo=false;
  await trial.submit({prompt:revision,reason:'验证未全选时的选区恢复'});
  assert.deepEqual(actions,['打开描述框','Meta+a','Meta+ArrowUp','Meta+Shift+ArrowDown','Backspace','粘贴','回预览','/^立即尝试/']);
  assert.equal((await trial.inspect()).pendingGeneration.prompt,revision);
  assert.equal((await trial.inspect()).pendingGeneration.retryAttemptedAt,undefined);
  animationVisible=false;
  showNewVideo=true;

  const womanFile=join(folder,'woman.jpg');
  await writeFile(womanFile,'second model fixture');
  const secondModelUrl='https://a1cdn.a1.art/second.jpg';
  const inputTask={...trialTask,inputs:[...trialTask.inputs,{name:'Woman',file:womanFile}]};
  const inputGraph={...graph,inputs:[...graph.inputs,{name:'Woman',id:'second-input'}],
    edges:[...graph.edges,'Edge from second-input to video']};
  // 预览槽位顺序与角色配置相反，两个槽都丢失历史试拍图。
  const slots=[{name:'Woman',file:womanFile,url:secondModelUrl},{name:'Man',file:model,url:modelUrl}];
  const uploadActions=[];
  let inputGraphReads=0;
  let slotChecks=0;
  let openingSlot;
  const imageReads=new Map();
  const readSlotImages=index=>{
    const slot=slots[index];
    if (!slot.uploaded) return [];
    const reads=imageReads.get(slot.name) ?? 0;
    imageReads.set(slot.name,reads+1);
    return [{currentSrc:reads ? slot.url : 'blob:https://a1.art/local-preview',complete:true,naturalWidth:320}];
  };
  const findByRoleName=({has})=>({
    ...target('槽位'),
    count:async()=>{
      slotChecks++;
      return slots.filter(slot=>slot.name===has.name && !slot.uploaded).length;
    },
    evaluate:async()=>slots.findIndex(slot=>slot.name===has.name),
    locator:()=>target('打开文件选择器',{click:async()=>{
      openingSlot=slots.find(slot=>slot.name===has.name);
      uploadActions.push(openingSlot.name);
    }}),
  });
  const inputTab={...trialTab,playwright:{...trialTab.playwright,
    evaluate:async()=>{inputGraphReads++;return inputGraph;},
    getByText:name=>({...target(name),name}),
    waitForEvent:async()=>({setFiles:async files=>{
      assert.deepEqual(files,[openingSlot.file]);
      openingSlot.uploaded=true;
    }}),
    locator:selector=>({
      '.emptyNode-Sv4B':{filter:({has})=>has},
      '.uploaderWrapper-C1XK':{filter:({has})=>has ? findByRoleName({has}) : {filter:findByRoleName}},
      '.imageInputWrapper-vmKJ':{locator:child=>{
        const index=Number(child.match(/nth-child\((\d+)\)/)[1])-1;
        return {evaluateAll:async read=>read(readSlotImages(index))};
      }},
      '.uploaderWrapper-C1XK img':{evaluateAll:async read=>read(slots.flatMap((_,i)=>readSlotImages(i)))},
    }[selector]??trialTab.playwright.locator(selector)),
  }};
  await save({...trialState,task:inputTask,uploads:{Man:'https://a1cdn.a1.art/old-man.jpg',Woman:'https://a1cdn.a1.art/old-woman.jpg'}});
  previewOpen=true;
  editorText=revision;
  generateClicks=0;
  buttonNotReadyReads=2;
  const recoveredInputs=await startA1NodeFlow({tab:inputTab,casePath,getNativeTab:async()=>{}});
  await recoveredInputs.submit({prompt:revision,reason:'恢复双人试拍槽位'});
  assert.deepEqual(uploadActions,['Man','Woman']);
  assert.deepEqual((await recoveredInputs.inspect()).uploads,{Man:modelUrl,Woman:secondModelUrl});
  assert.ok([...imageReads.values()].every(reads=>reads>=2));
  assert.equal(generateClicks,1);

  const reusedUploads={Man:modelUrl,Woman:secondModelUrl};
  await save({...trialState,task:inputTask,uploads:reusedUploads});
  uploadActions.length=0;
  actions.length=0;
  inputGraphReads=0;
  slotChecks=0;
  generateClicks=0;
  showNewVideo=false;
  await recoveredInputs.submit({prompt:revision,reason:'复用已就绪的双人试拍图'});
  assert.deepEqual(uploadActions,[]);
  assert.deepEqual(actions,['/^立即尝试/']);
  assert.equal((await recoveredInputs.inspect()).pendingGeneration.retryAttemptedAt,undefined);
  assert.equal(inputGraphReads,1);
  assert.equal(slotChecks,0);
  assert.deepEqual((await recoveredInputs.inspect()).uploads,reusedUploads);

  await assert.rejects(recoveredInputs.retryGeneration(),/未入队/);
  const waiting=await recoveredInputs.inspect();
  waiting.pendingGeneration.attemptedAt-=10000;
  await save(waiting);
  await recoveredInputs.retryGeneration({evidence:'原草稿历史显示提交被拒绝'});
  assert.equal(generateClicks,2);
  await assert.rejects(recoveredInputs.retryGeneration({evidence:'再次尝试'}),/限补点/);
  const reviewPath=join(folder,'另一个案例.json');
  const reviewVideoFile=join(folder,'试拍.mp4');
  await writeFile(reviewVideoFile,'video fixture');
  const reviewTask={...trialTask,reference:join(folder,'缺失原片.mp4')};
  reviewTask.referencePlan={...referencePlan,reference:reviewTask.reference};
  const cacheAt=async directory=>{
    await mkdir(directory,{recursive:true});
    const comparison={sheet:join(directory,'原片与成片对照.jpg'),timeline:join(directory,'抽帧时间.json'),
      referenceFile:reviewTask.reference,resultFile:reviewVideoFile,resultUrl:newVideo,
      measurements:{width:608,height:1088,durationSeconds:10}};
    await writeFile(comparison.sheet,'sheet fixture');
    await writeFile(comparison.timeline,JSON.stringify(comparison));
    return comparison;
  };
  const saveReviewCase=comparison=>writeFile(reviewPath,JSON.stringify({a1NodeFlow:{
    ...trialState,task:reviewTask,versions:[{...version,reviewVideoFile,comparison}],
  }}));
  await saveReviewCase(await cacheAt(join(folder,'视频质检','第 1 版')));
  const isolatedReview=await startA1NodeFlow({tab:trialTab,casePath:reviewPath,getNativeTab:async()=>{}});
  await assert.rejects(isolatedReview.prepareReview(),/找不到原片/);
  const ownCache=await cacheAt(join(reviewPath+'.执行记录','视频质检','第 1 版'));
  await saveReviewCase(ownCache);
  assert.deepEqual(await isolatedReview.prepareReview(),ownCache);
  await writeFile(ownCache.timeline,JSON.stringify({...ownCache,resultUrl:oldVideo}));
  await assert.rejects(isolatedReview.prepareReview(),/找不到原片/);

  await save(state);
  const options={tab,casePath,getNativeTab:async()=>{throw Error('核验不得操作页面');}};
  const flow=await startA1NodeFlow(options);
  await assert.rejects(flow.submit(),/verifyGeneration/);
  await assert.rejects(flow.prepareReview(),/verifyGeneration/);
  candidates=[{...version,url:oldVideo}];
  await assert.rejects(flow.verifyGeneration({timeoutMs:0}),{code:'generation_timeout',message:/暂未显示/});
  assert.match(await readFile(join(folder,'state.md'),'utf8'),/核验试拍 \| 进行中/);
  assert.ok((await flow.inspect()).pendingGeneration);
  candidates=[{url:newVideo}];
  await assert.rejects(flow.verifyGeneration({timeoutMs:0}),{code:'generation_timeout',message:/等待可播放/});
  assert.match(await readFile(join(folder,'log.md'),'utf8'),/等待可播放/);
  assert.equal((await flow.inspect()).pendingGeneration.resourceUrl,newVideo);
  candidates=[{...version,url:loadingVideo}];
  await assert.rejects(flow.verifyGeneration({timeoutMs:0}),{code:'generation_timeout',message:/多个新视频资源/});
  candidates=[version];
  const {timing:generatedTiming,...generated}=await flow.verifyGeneration({timeoutMs:0});
  assert.deepEqual(generated,{...version,prompt:'完整修订词',reason:'修复结尾'});
  assert.equal(generatedTiming.generation.startedAt,state.pendingGeneration.attemptedAt);
  assert.equal(generatedTiming.generation.durationMs,generatedTiming.generation.endedAt-generatedTiming.generation.startedAt);
  assert.equal((await flow.inspect()).stage,'待视频目检');
  assert.equal((await flow.inspect()).versions.length,1);
  await assert.rejects(flow.submit(),/重拍需提供/);
  await assert.rejects(flow.publish(),/草稿/);

  const pending={...await flow.inspect(),publish:{url:newVideo}};
  pending.versions.push({...version,url:oldVideo,prompt:'其他版本'});
  await save(pending);
  url=detailUrl;
  const recovered=await startA1NodeFlow(options);
  await assert.rejects(recovered.submit(),/发布已开始/);
  candidates=[{...version,url:oldVideo}];
  await assert.rejects(recovered.verifyDetail({timeoutMs:0}),/detail_timeout/);
  candidates=[version];
  const verified=await recovered.verifyDetail({timeoutMs:0});
  assert.equal(verified.shortCode,'6sl36');
  assert.equal(verified.detailUrl,detailUrl);
  const record=JSON.parse(await readFile(casePath,'utf8'));
  assert.equal(record.finalPrompt,'完整修订词');
  assert.equal(record.a1NodeFlow.stage,'详情已核验');
  assert.match(await readFile(join(folder,'state.md'),'utf8'),/详情核验 \| 已结束/);
  assert.deepEqual(record.publishedVideo,verified);
  assert.equal((await recovered.verifyDetail({timeoutMs:0})).publishedVerifiedAt,verified.publishedVerifiedAt);

  await assert.rejects(recovered.beginPublishedRevision({reason:'修订结尾'}),/原滤镜编辑页/);
  url=draftUrl;
  await recovered.beginPublishedRevision({reason:'修订结尾'});
  const editing=JSON.parse(await readFile(casePath,'utf8'));
  assert.equal(editing.a1NodeFlow.versions.length,0);
  assert.match(await readFile(join(folder,'state.md'),'utf8'),/配置并上传试拍模特 \| 未开始/);
  assert.equal(editing.a1NodeFlow.publishedRevisions[0].versions.length,2);
  assert.deepEqual(latestVerifiedNodeVideoPublication([editing]),verified);
  await assert.rejects(recovered.submit(),/修订的完整提示词/);
  const updated={...version,url:'https://a1cdn.a1.art/assets/images/updated.mp4',
    prompt:'更新后完整词',comparison:{measurements:{durationSeconds:6.581,width:480,height:864}}};
  editing.a1NodeFlow.versions=[updated];
  editing.a1NodeFlow.publish={url:updated.url};
  await writeFile(casePath,JSON.stringify(editing));
  candidates=[updated];
  detailTitle='2027 握手';
  url='https://a1.art/zh/other';
  await assert.rejects(recovered.verifyDetail({timeoutMs:0}),/detail_timeout/);
  assert.deepEqual(latestVerifiedNodeVideoPublication([JSON.parse(await readFile(casePath,'utf8'))]),verified);
  url=detailUrl;
  assert.equal((await recovered.verifyDetail({timeoutMs:0})).prompt,updated.prompt);
  const latest=latestVerifiedNodeVideoPublication([record,JSON.parse(await readFile(casePath,'utf8'))]);
  assert.equal(latest.url,updated.url);
  assert.equal(latest.durationSeconds,6.581);
  assert.equal(latest.width,480);

  const first={...version,durationSeconds:10,url:oldVideo,prompt:'第一版词'};
  const trialVersions=[first,{...version,prompt:'后续试拍词'}];
  const chooseFirst={draftUrl,stage:'待视频目检',task:trialTask,versions:trialVersions,publishSettings:{url:newVideo}};
  const approvedReview={...structuredClone(checklist),resultUrl:first.url,tailEvidence:'实际尾帧里仍看得到骑手。'};
  Object.assign(approvedReview.beats[0],{status:'pass',evidence:'第4秒骑手在牛背上转向'});
  let publishClicks=0;
  let modalVideos=[first];
  const confirmationPanel={...locator,
    locator:selector=>{assert.equal(selector,'video');return {...locator,evaluateAll:async()=>modalVideos};},
    getByPlaceholder:()=>{assert.fail('最终确认窗无需读取标题');},
    getByRole:(role,{name})=>{
      assert.equal(role,'button');
      assert.equal(name,'发布');
      return {...locator,isVisible:async()=>true,click:async()=>{
        publishClicks++;
        url=detailUrl;
        candidates=[first];
      }};
    },
  };
  const confirmationTab={...tab,playwright:{...tab.playwright,
    locator:selector=>selector==='.viewContainer-TIk6' ? confirmationPanel : tab.playwright.locator(selector),
    getByRole:(_, {name})=>{
      assert.equal(name,'标题');
      return locator;
    },
  }};
  url=draftUrl;
  detailTitle=trialTask.title;
  await save(chooseFirst);
  const publisher=await startA1NodeFlow({...options,tab:confirmationTab,allowFinalPublish:true});
  await assert.rejects(publisher.publish({url:first.url,checklist}),/对应当前选中/);
  await assert.rejects(publisher.publish({url:newVideo,checklist,userAcceptedReason:'自行放行'}),/未验收/);
  await assert.rejects(publisher.publish({url:first.url,checklist:{...approvedReview,tailEvidence:''}}),/实际尾帧/);
  await assert.rejects(publisher.publish({url:first.url,checklist:approvedReview}),/缺少本轮发布设置凭证/);
  assert.equal(publishClicks,0);
  await save({...chooseFirst,publishSettings:{url:first.url}});
  url='https://a1.art/zh/build-flow/wrong';
  await assert.rejects(publisher.publish({url:first.url,checklist:approvedReview}),/草稿/);
  assert.equal(publishClicks,0);
  url=draftUrl;
  for (const bad of [{durationSeconds:6.583},{width:1088,height:608}]) {
    await save({...chooseFirst,versions:[{...first,...bad}],publishSettings:{url:first.url}});
    await assert.rejects(publisher.publish({url:first.url,checklist:approvedReview}),/时长|画幅/);
    assert.equal(publishClicks,0);
  }
  await save({...chooseFirst,publishSettings:{url:first.url,draftUrl}});
  for (const preview of [[],[version]]) {
    modalVideos=preview;
    await assert.rejects(publisher.publish({url:first.url,checklist:approvedReview}),/确认窗/);
    assert.equal(publishClicks,0);
  }
  modalVideos=[first];
  const chosen=await publisher.publish({url:first.url,checklist:approvedReview,timeoutMs:0});
  assert.equal(publishClicks,1);
  assert.equal(chosen.url,first.url);
  assert.equal(chosen.prompt,first.prompt);

  async function publishWithTopic({name,mode,matches,empty,failed,canCreate=true,selectRegion=false,
    alreadyAssociated=false,missingRating=false,wrongCover=false,expectedError}) {
    const path=join(folder,name+'.json');
    await writeFile(path,JSON.stringify({a1NodeFlow:{
      draftUrl,stage:'待视频目检',task:{...trialTask,topicMode:mode},versions:trialVersions,
    }}));
    const clicked=[];
    const regionValue=trialTask.region.join(' / ');
    const values=new Set([...(missingRating ? [] : ['L1 严格安全']),...(selectRegion ? [] : [regionValue])]);
    const topicFields=['广告选题',trialTask.audience,trialTask.theme];
    const fieldByLabel=new Map(['选择选题类型','选择受众标签','选择主题标签'].map((label,i)=>[label,topicFields[i]]));
    if (alreadyAssociated) [trialTask.topic,...topicFields].forEach(value=>values.add(value));
    let associated=alreadyAssociated;
    let creating=false;
    let settingsOpen=false;
    let confirmationOpen=false;
    let address=draftUrl;
    let query='';
    let regionOpen=false;
    let regionExpanded=false;
    let countryReady=false;
    let fieldReads=0;
    const confirmedFields=[];
    const control=(methods={})=>({
      filter(){return this;},
      isVisible:async()=>true,
      waitFor:async()=>{},
      click:async()=>{},
      ...methods,
    });
    const scopedField=value=>control({evaluateAll:async()=>{
      confirmedFields.push(value);
      return values.has(value) ? [value] : [];
    }});
    const topicTab={url:async()=>address,playwright:{
      getByText:label=>({
        '发布时创建并关联':control({isVisible:async()=>creating}),
        '暂无数据':control({isVisible:async()=>empty}),
        '发生了一些错误':control({isVisible:async()=>failed}),
        '选择一个封面':control({evaluate:async()=>wrongCover ? newVideo : first.url}),
      }[label]),
      getByPlaceholder:label=>{
        assert.ok(fieldByLabel.has(label),'发布时应沿用试拍标题');
        return {label};
      },
      locator:selector=>{
        if (selector.includes('cascader')) return selector.includes('.arco-cascader-view')
          ? control({click:async()=>{regionOpen=true;}}) : scopedField(regionValue);
        if (selector.includes('select-YLa2')) return scopedField('L1 严格安全');
        if (selector==='.viewContainer-TIk6') return control({
          locator:()=>control({evaluateAll:async()=>[]}),
          getByPlaceholder:()=>{assert.fail('最终确认窗无需读取标题');},
          getByRole:(role,{name})=>{
            assert.equal(role,'button');
            assert.equal(name,'发布');
            return control({
              isVisible:async()=>confirmationOpen,
              waitFor:async()=>{assert.ok(confirmationOpen && !settingsOpen);},
              click:async()=>{
                assert.ok(confirmationOpen && !settingsOpen);
                clicked.push('发布');
                address=detailUrl;
              },
            });
          },
        });
        return control({evaluateAll:async()=>selector==='main h1' ? [trialTask.title] : [first]});
      },
      getByRole:(role,{name:label}={})=>{
        if (role==='combobox') return control({
          evaluateAll:async()=>{fieldReads++;return [...values];},
          filter({has}={}) {return has ? scopedField(fieldByLabel.get(has.label)) : this;},
        });
        if (role==='radio') return control({evaluate:async()=>true});
        if (role==='heading' && label==='选题信息') throw Error('发布设置无需再次打开选题信息');
        if (role==='menuitem' && label===trialTask.region[0]) return control({
          isVisible:async()=>regionOpen,
          getAttribute:async()=>String(regionExpanded),
          click:async()=>{regionExpanded=true;},
        });
        if (role==='menuitem' && label===trialTask.region[1]) return control({
          locator:()=>control({
            isVisible:async()=>countryReady,
            waitFor:async()=>{assert.ok(regionExpanded);countryReady=true;},
            click:async()=>{assert.ok(countryReady);values.add(regionValue);clicked.push('选国家');},
          }),
        });
        if (label==='选择或输入选题名称') return control({fill:async value=>{
          assert.ok(values.has(regionValue));
          query=value;
        }});
        if (label instanceof RegExp) {
          assert.ok(query===trialTask.topic && label.test(
            role==='option' ? query+' ID:123' : `新建选题「${query}」`,
          ));
          if (role==='option') return control({count:async()=>matches,click:async()=>{
            associated=true;
            clicked.push('关联');
            [query,...topicFields].forEach(value=>values.add(value));
          }});
          return control({isVisible:async()=>canCreate,click:async()=>{
            creating=true;
            clicked.push('新建');
            values.add(query);
          }});
        }
        if (role==='option') return control({click:async()=>{values.add(label);}});
        if (label==='发布应用') return control({
          isVisible:async()=>settingsOpen,
          waitFor:async()=>{assert.ok(settingsOpen);},
          click:async()=>{
            assert.ok(settingsOpen && !confirmationOpen);
            clicked.push('发布应用');
            settingsOpen=false;
            confirmationOpen=true;
          },
        });
        if (label==='发布') return control({
          click:async()=>{
            assert.ok(!settingsOpen && !confirmationOpen);
            settingsOpen=true;
          },
        });
        return control();
      },
    }};
    const flow=await startA1NodeFlow({...options,casePath:path,tab:topicTab,allowFinalPublish:true});
    const reviewStartedAt=Date.now()-10000;
    const publish=()=>flow.publish({url:first.url,checklist:approvedReview,startedAt:reviewStartedAt,timeoutMs:0});
    if (expectedError) {
      await assert.rejects(publish,expectedError);
      assert.deepEqual(clicked,[]);
      const state=await flow.inspect();
      assert.equal(state.publishSettings,undefined);
      assert.equal(state.publish,undefined);
      assert.deepEqual(state.versions[0].review.checklist,approvedReview);
      assert.equal(state.versions[0].timing.review.startedAt,reviewStartedAt);
      return;
    }
    assert.equal((await publish()).shortCode,'6sl36');
    assert.deepEqual(clicked,[...(selectRegion ? ['选国家'] : []),
      ...(alreadyAssociated ? [] : [matches ? '关联' : '新建']),'发布应用','发布']);
    assert.equal(associated,alreadyAssociated || !!matches);
    assert.ok(topicFields.every(value=>values.has(value)));
    assert.equal(fieldReads,2+Number(!alreadyAssociated));
    assert.deepEqual(confirmedFields,[
      ...(missingRating ? ['L1 严格安全'] : []),...(selectRegion ? [regionValue] : []),
      ...(!alreadyAssociated && !matches ? topicFields : []),
    ]);
    const {timing,review}= (await flow.inspect()).versions[0];
    assert.deepEqual(review.checklist,approvedReview);
    assert.equal(timing.review.startedAt,reviewStartedAt);
    assert.equal(timing.publishPreparation.length,1);
    assert.ok(timing.publishPreparation[0].durationMs>=0);
    assert.ok(timing.review.endedAt<=timing.publishPreparation[0].startedAt);
  }
  await Promise.all([
    publishWithTopic({name:'国家与选题已就绪',mode:'auto',alreadyAssociated:true}),
    publishWithTopic({name:'优先复用',mode:'new',matches:1,empty:false,failed:false}),
    publishWithTopic({name:'新建选题',mode:'new',matches:0,empty:true,failed:false}),
    publishWithTopic({name:'默认模式补设置并新建',mode:'auto',matches:0,empty:true,failed:false,selectRegion:true,missingRating:true}),
    publishWithTopic({name:'封面与试拍不符',mode:'auto',alreadyAssociated:true,wrongCover:true,expectedError:/封面与选中版本不一致/}),
    publishWithTopic({name:'多条同名',mode:'new',matches:2,empty:false,failed:false,expectedError:/多条同名选题/}),
    publishWithTopic({name:'空列表',mode:'existing',matches:0,empty:true,failed:false,expectedError:/暂无数据/}),
    publishWithTopic({name:'页面报错',mode:'new',matches:0,empty:true,failed:true,expectedError:/发生了一些错误/}),
    publishWithTopic({name:'无新建入口',mode:'new',matches:0,empty:true,failed:false,canCreate:false,expectedError:/未提供新建入口/}),
  ]);
  console.log('节点视频承接、设置读回、选题搜索、返工留档、去重、原短码更新及较早版本发布通过');
} finally {
  await rm(folder,{recursive:true,force:true});
}
