import assert from 'node:assert/strict';
import {after,test} from 'node:test';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startA1Flow} from '../a1-flow.js';
import {startA1DanceFlow} from '../a1-dance-flow.js';
import {parseA1Intake, prepareA1Batch, readA1Batch, taskFromA1Intake} from '../a1-intake.js';

globalThis.getComputedStyle=()=>({display:'block',visibility:'visible'});
const root=await mkdtemp(join(tmpdir(),'a1-flow-'));
const original='https://a1cdn.a1.art/assets/images/app/run/original.jpg';
const refined='https://a1cdn.a1.art/assets/images/app/run/refined.jpg';
const cropped='https://a1cdn.a1.art/assets/crop/app/run/cover.jpg';
const clip='https://a1cdn.a1.art/assets/images/app/run/video.mp4';
const danceReference='https://a1cdn.a1.art/assets/form/animate/reference.mp4';
const page={draft:'https://a1.art/zh/build/abc12',detail:'https://a1.art/zh/abc12'};
const saved=async file=>JSON.parse(await readFile(file,'utf8'));

function site({wrongSize=false,wrongCover=false,loseGenerationReply=false,loseUploadReply=false,noExistingTopic=false,
  deferGeneration=false,video=false,dance=false,wrongVideoQuality=false,post=true,omitFinalVideo=false,detailTitle,detailCrop=false,pasteFaults=0,
  initialPrompt='已有文本',inputCrop=false,swallowSelectAll=false,selectedTopic=false,settingsDelay=0,blockRegion=false,
  blockSettings=false,losePublishReply=false,hideGenerate=false,familyLabel='Group',deferRefinement=false,
  loseRefinementReply=false,hideRefinement=false,themeOptions=[],uploadReadyReads=0,generateReadyReads=0,
  danceSourceDuration=18.18,danceTopics=[]}={}) {
  let remainingUploadReads=uploadReadyReads;
  let remainingGenerateReads=generateReadyReads;
  const state={url:page.draft,ratio:'3:4 (864x1152)',slots:[{name:'Image',thumb:''}],switches:[true],
    editorTitle:'',prompt:initialPrompt,promptSelected:false,clipboard:'',finalTitle:'',uploadIndex:null,uploadedFiles:[],generationTimes:[],regionLabelClicks:0,
    base:'',cover:'',post,settingsOpen:false,finalOpen:false,createClicks:0,uploadCount:0,generateClicks:0,refineClicks:0,publishClicks:0,topicClicks:0,newTopicClicks:0,axReads:0,
    videoEnabled:false,videoPrompt:'已有文本',seconds:5,editingSeconds:false,hd:false,videoUrl:'',
    settingsClicks:0,settingsReadyAt:0,regionMenu:false,regionLevelTwo:false,topicOpen:false,blockRegion,blockSettings,hideGenerate,
    published:false,detailVisits:[],
    danceEnabled:false,danceUrl:'',danceSeconds:0,danceToolsOpen:false,danceUploadFile:null,danceUploads:0,
    danceChoices:[],finalVideoReads:0,danceSavePending:0,
    settings:['L1 严格安全','南亚 / 印度',video?'自由的飞翔':'Dradra测试','广告选题',
      video?'宝宝儿童':'单人男性',video?'短剧剧情':'耍帅']};
  const loc=(read=()=>[{}],actions={})=>({
    count:async()=>read().length,isVisible:async()=>read().length>0,
    evaluate:async fn=>{assert.equal(read().length,1);return fn(el(read()[0]));},
    evaluateAll:async (fn,arg)=>fn(read().map(el),arg),click:async()=>actions.click?.(),fill:async value=>actions.fill?.(value),
    press:async key=>actions.press?.(key),and(){return this;},filter(){return this;},...actions.methods
  });
  const el=(properties={})=>({className:'',getClientRects:()=>[{}],getAttribute:()=>null,...properties});
  const img=(url,tag=false)=>url?[{src:url,complete:true,naturalWidth:tag ? 1142 : 768,naturalHeight:tag ? 2048 : 1376,
    closest:()=>({querySelector:()=>tag?{}:null})}]:[];
  const media=url=>url?[{currentSrc:url,readyState:4,videoWidth:608,videoHeight:1088,duration:state.mediaDuration ?? 10.125,
    getBoundingClientRect:()=>({width:200,height:350}),closest:()=>null}]:[];
  const applyPaste=(key,value)=>{
    state[key]+=value;
    if (pasteFaults>0) {
      state[key]+=value;
      pasteFaults--;
    }
  };
  const editor=key=>loc(()=>[{
    innerText:state[key] ? state[key]+'\uFEFF' : '描述想要生成的图片\n\uFEFF\n',
    querySelector:selector=>selector.includes('placeholder')===!state[key] ? {} : null,
  }],{click:()=>{state.focusedEditor=key;},press:keyPress=>{
    if(/\+a$/i.test(keyPress) && !swallowSelectAll)state.promptSelected=true;
    if(keyPress==='Backspace' && state.promptSelected) {
      state[key]='';
      state.promptSelected=false;
    }
    if(keyPress.endsWith('+V')) applyPaste(key,state.clipboard);
  }});
  const nativeActions=[];
  const nativeTab={
    async getAXState() { return `60 text entry area (settable) ${state[state.focusedEditor]}\nThe focused UI element is 60 text entry area (settable) ${state[state.focusedEditor]}`; },
    async selectText(index,value) {
      assert.equal(index,60);
      assert.equal(value,state[state.focusedEditor]+'\uFEFF');
      nativeActions.push('selectText');
      state.promptSelected=true;
    },
    async paste(index,value,options) {
      assert.equal(index,null);
      assert.deepEqual(options,{format:'text'});
      nativeActions.push('paste');
      applyPaste(state.focusedEditor,value);
    },
    async pressKey(index,key) {
      assert.equal(index,null);
      nativeActions.push(key);
      if (key==='Tab') state.focusedEditor=null;
      else await editor(state.focusedEditor).press({ 'super+a':'Meta+a', BackSpace:'Backspace' }[key]);
    },
  };
  const field=(key)=>loc(()=>[{value:state[key]}],{fill:value=>{state[key]=value;}});
  const settingsReady=()=>state.settingsOpen && Date.now()>=state.settingsReadyAt;
  const role=(kind,{name}={})=>{
    if(kind==='combobox')return loc(()=>{
      state.settingsReads=(state.settingsReads ?? 0)+1;
      return state.topicClicks || state.newTopicClicks || selectedTopic ? state.settings.map(innerText=>({
        innerText:selectedTopic ? innerText+'\n'+innerText : innerText,
        querySelectorAll:()=>[{getAttribute:()=>innerText}],
      })) : [];
    });
    if(kind==='radio')return loc(()=>[{checked:name==='HD'?state.hd:true}]);
    if(kind==='button'&&name==='动作模仿')return loc(()=>dance?[{}]:[],{click:()=>{state.danceEnabled=true;}});
    if(kind==='heading'&&name==='预览滤镜')return loc(()=>[{}],{click:()=>{state.danceToolsOpen=false;}});
    if(kind==='option'&&name instanceof RegExp && danceTopics.length) {
      const matches=danceTopics.filter(label=>name.test(label));
      return loc(()=>matches.map(innerText=>({innerText})),{click:()=>{
        assert.equal(matches.length,1);
        state.selectedDanceTopic=matches[0];
        if (matches[0].endsWith('主题 舞蹈')) state.settings.push('舞蹈');
        state.topicClicks++;
      }});
    }
    if(kind==='option'&&name instanceof RegExp)return loc(()=>noExistingTopic?[]:[{}],{click:()=>{state.topicClicks++;}});
    if(kind==='textbox'&&name==='选择主题标签')return loc(()=>[{}],{click:()=>{state.themeMenu=true;}});
    if(kind==='option'&&(name===undefined || name==='亲子' || themeOptions.includes(name)))return loc(()=>state.themeMenu?themeOptions.filter(label=>name===undefined || name===label)
      .map(innerText=>({innerText})):[],{click:()=>{state.settings.push(name);state.themeMenu=false;}});
    if(kind==='button'&&name instanceof RegExp&&name.test('新建选题「Dradra测试」'))return loc(
      ()=>noExistingTopic || danceTopics.length ? [{}] : [],{click:()=>{state.newTopicClicks++;}});
    if(kind==='button'&&name==='参考图')return loc(()=>[{}],{click:()=>{state.switches.push(false);}});
    if(kind==='switch')return loc(()=>state.switches.map(()=>({})),{methods:{nth:index=>loc(
      ()=>[{getAttribute:key=>key==='aria-checked'?String(state.switches[index]):null}],{click:()=>{
        state.switches[index]=true;
        state.slots.unshift({name:'图片',thumb:''});
      }})}});
    if(kind==='button'&&name==='发布')return loc(()=>[{}],{click:()=>{
      state.settingsClicks++;
      state.settingsOpen=!state.blockSettings;
      state.settingsReadyAt=Date.now()+settingsDelay;
    }});
    if(kind==='button'&&name==='发布应用')return loc(()=>settingsReady()?[{}]:[],{
      click:()=>{state.finalOpen=true;},methods:{locator:selector=>{
        assert.match(selector,/^xpath=ancestor/);
        return {...loc(()=>settingsReady()?[{}]:[]),getByRole:role,locator:playwright.locator,
          getByPlaceholder:()=>loc(()=>state.topicOpen?[{}]:[])};
      }},
    });
    if(kind==='menuitem'&&name==='南亚')return loc(()=>state.regionMenu?[{}]:[],{click:()=>{state.regionLevelTwo=true;}});
    if(kind==='menuitem'&&name==='印度')return loc(()=>state.regionLevelTwo?[{}]:[],{methods:{locator:selector=>{
      assert.equal(selector,'label');
      return loc(()=>state.regionLevelTwo && !state.blockRegion?[{}]:[],{click:()=>{state.regionLabelClicks++;}});
    }}});
    if(kind==='button'&&name instanceof RegExp&&name.test('立即尝试 1'))return loc(()=>{
      if (state.danceSavePending>0) {
        state.danceSavePending--;
        return [{className:'disabled-uploading'}];
      }
      if (remainingGenerateReads<=0) return [{}];
      remainingGenerateReads--;
      state.delayedGenerateReads=(state.delayedGenerateReads ?? 0)+1;
      return [{className:'disabled-uploading'}];
    },{methods:{count:async()=>state.hideGenerate?0:1},click:()=>{
      assert.equal(remainingUploadReads,0);
      assert.equal(remainingGenerateReads,0);
      assert.equal(state.danceSavePending,0);
      state.generateClicks++;
      state.generationTimes.push(Date.now());
      if (!deferGeneration) {
        if (video || dance) state.videoUrl=clip;
        else state.base=state.generateClicks===1?original:original.replace('original','rework');
      }
      if (loseGenerationReply) throw Error('模拟点击后连接丢失');
    }});
    if(kind==='button'&&name instanceof RegExp&&name.test('精绘 1'))return loc(()=>(state.hideRefinement ?? hideRefinement)?[]:[{}],{click:()=>{
      state.refineClicks++;
      if (!deferRefinement) state.cover=refined;
      if (loseRefinementReply) throw Error('模拟精绘提交后连接中断');
    }});
    if(kind==='heading'&&name==='选题信息')return loc(()=>settingsReady()?[{}]:[],{click:()=>{state.topicOpen=true;}});
    if(kind==='textbox' && name==='选择或输入选题名称')return loc(()=>state.topicOpen?[{}]:[],{methods:{or(){return this;}}});
    return loc();
  };
  const playwright={
    locator(selector) {
      if(selector.includes('cascader-tEMA'))return loc(()=>settingsReady()?[{}]:[],{click:()=>{state.regionMenu=true;}});
      if(selector.includes('contenteditable') || selector.includes('scroll-WW94'))return editor('prompt');
      if(selector.includes('scroll-pkXb'))return editor('videoPrompt');
      if(selector.includes('video_preview_container-'))return loc(()=>state.danceUrl?[{}]:[],{methods:{
        locator:query=>query==='video' ? loc(()=>{
          if (state.danceCdnReads>0 && --state.danceCdnReads===0) state.danceUrl=danceReference;
          return state.danceUrl?[{
            currentSrc:state.danceUrl,readyState:4,duration:state.danceSeconds,
            parentElement:{querySelector:()=>({textContent:state.danceLabel})}
          }]:[];
        }) : loc(()=>[{},{}],{methods:{
          first:()=>loc(()=>[{}],{click:()=>{state.choosingDance=true;}}),
          nth:index=>loc(()=>index===1?[{}]:[],{click:()=>{state.danceToolsOpen=true;}}),
        }}),
      }});
      if(selector.includes('quickSelect-'))return loc(()=>state.danceToolsOpen?[{}]:[],{methods:{
        waitFor:async()=>assert.equal(state.danceToolsOpen,true),
        getByText:label=>loc(()=>label==='All' || Number.parseInt(label,10)<=danceSourceDuration ? [{}] : [],{click:()=>{
          state.danceChoices.push(label);
          const seconds=Number.parseInt(label,10);
          state.danceSeconds=label==='All' ? danceSourceDuration : seconds+0.1;
          state.danceLabel=label==='All' ? '00:14:24' : `00:${String(seconds).padStart(2,'0')}:00`;
          state.danceSavePending=2;
          state.danceCdnReads=2;
          state.danceUrl='blob:https://a1.art/dance-selected';
        }}),
      }});
      if(selector==='[title="选择视频生成时长"]')return loc(()=>state.videoEnabled?[{}]:[],{methods:{
        getByRole:()=>loc(()=>state.editingSeconds?[]:[{innerText:state.seconds+'s'}],{click:()=>{state.editingSeconds=true;}}),
        locator:()=>loc(()=>state.editingSeconds?[{}]:[],{fill:value=>{state.seconds=Number(value);},press:key=>{
          assert.equal(key,'Enter');
          state.editingSeconds=false;
        }}),
      }});
      if(selector==='label')return loc(()=>[{}],{click:()=>{state.hd=!wrongVideoQuality;}});
      if(selector==='main video' || selector.includes('result_container-'))return loc(()=>media(state.videoUrl));
      if(selector.includes('group_item'))return loc(()=>state.slots.map(slot=>({
        querySelectorAll:query=>query==='.label-lczq'?[{textContent:slot.name}]:[],
        querySelector:query=>query==='img'&&slot.thumb?{}:null,
      })),{methods:{nth:index=>({locator:query=>{
        if(query==='.label-lczq' || query==='.trigger-FAT9 .suffix-pqmK')return loc(()=>[{innerText:state.slots[index].name}],{
          click:()=>{state.roleMenu=index;},methods:{innerText:async()=>state.slots[index].name}});
        if(query==='img')return loc(()=>img(state.slots[index].thumb).map(image=>{
          if (remainingUploadReads<=0) return image;
          remainingUploadReads--;
          state.delayedThumbnailReads=(state.delayedThumbnailReads ?? 0)+1;
          return {...image,complete:false};
        }));
        if(query==='.picture_change-HMBu')return loc(()=>state.slots[index].thumb?[{}]:[],{click:()=>{state.uploadIndex=index;}});
        return loc(()=>state.slots[index].thumb?[]:[{}],{click:()=>{state.uploadIndex=index;}});
      }})}});
      if(selector.includes('gifImage'))return loc(()=>img(state.cover || state.base,!!state.cover));
      if(selector.includes('image_container'))return loc(()=>img(state.cover,true));
      if(selector.includes('size_selector_item'))return loc(()=>[{}],{methods:{
        getByText:()=>loc(()=>[{}],{click:()=>{if(!wrongSize)state.ratio='9:16 (768x1376)';}}),
      }});
      if(selector.includes('viewContainer'))return {
        getByPlaceholder:text=>text==='滤镜标题'?loc(()=>state.finalOpen?[{value:state.finalTitle}]:[],{
          fill:value=>{state.finalTitle=value;}}):loc(()=>state.post?[{value:''}]:[]),
        getByRole:kind=>{
          assert.equal(kind,'button');
          return loc(()=>[{disabled:state.finalPublishDisabled}],{click:()=>{
            state.publishClicks++;
            state.published=true;
            state.finalOpen=false;state.settingsOpen=false;
            if (losePublishReply) throw Error('模拟发布已受理但连接丢失');
            state.url=page.detail;
          }});
        },
        locator:selector=>loc(()=>{
          if (selector!=='video') return img(wrongCover?original:state.cover);
          state.finalVideoReads++;
          return media(omitFinalVideo?'':wrongCover?clip.replace('video','other'):state.videoUrl);
        })};
      if(selector.startsWith('main img'))return loc(()=>[
        ...(inputCrop && selector==='main img' ? img(cropped,true) : []),
        ...(detailCrop ? img(detailCrop===true?cropped:detailCrop,true) : []),
        ...img(state.base),
      ]);
      if(selector.includes('animation_rightBox-'))return loc(()=>img(detailCrop===true?cropped:detailCrop || state.base));
      if(selector==='main h1')return loc(()=>state.url===page.detail?[{innerText:detailTitle ?? state.finalTitle}]:[]);
      return loc();
    },
    getByRole:role,getByText:text=>{
      if(text instanceof RegExp) {
        const choices=['Man','Woman','Baby','Boy','Girl','Person',familyLabel,'Man2','Woman2','Baby2','Boy2','Girl2','Person2','Man3','Woman3','Baby3','Boy3','Girl3','Person3'].filter(name=>text.test(name));
        return loc(()=>state.roleMenu===undefined?[]:choices.map(()=>({closest:()=>null})),{methods:{nth:index=>loc(()=>[{}],{click:()=>{
          state.slots[state.roleMenu].name=choices[index].toLowerCase();delete state.roleMenu;
        }})}});
      }
      if(text==='视频 2.0')return loc(()=>[{}],{click:()=>{state.videoEnabled=true;}});
      if(text==='上传视频')return loc(()=>state.danceEnabled&&!state.danceUrl?[{}]:[],{click:()=>{state.choosingDance=true;}});
      if(text==='选择一个封面')return loc(()=>state.settingsOpen?[{parentElement:{parentElement:{querySelectorAll:()=>media(state.videoUrl)}}}]:[]);
      return loc(()=>text==='暂无数据'&&!noExistingTopic?[]:[{}]);
    },getByPlaceholder:()=>loc(()=>state.finalOpen?[{value:state.editorTitle},{value:state.finalTitle}]:[{value:state.editorTitle}],{
      methods:{and:()=>field('editorTitle')},
    }),
    domSnapshot:async()=>`- generic: ${state.ratio}`,
    waitForEvent:async()=>({setFiles:async files=>{
      if (state.choosingDance) {
        state.choosingDance=false;
        state.danceUploadFile=files[0];
        state.danceUploads++;
        state.danceUrl='blob:https://a1.art/dance-reference';
        state.danceSeconds=danceSourceDuration;
        state.danceLabel='00:05:00';
        state.danceToolsOpen=true;
        return;
      }
      assert.notEqual(state.uploadIndex,null);
      const slot=state.slots[state.uploadIndex];
      state.uploadedFiles.push([slot.name,files[0]]);
      slot.thumb='https://a1cdn.a1.art/thumbnail'+ ++state.uploadCount+'.jpg';
      if (loseUploadReply && state.uploadCount===1) throw Error('模拟上传后连接丢失');
    }}),
  };
  const tab={id:'draft',url:async()=>state.url,getAXState:async()=>{state.axReads++;return '';},playwright,clipboard:{writeText:async value=>{state.clipboard=value;}}};
  const home={id:'home',playwright:{getByRole:()=>loc(),getByText:()=>loc(),locator:()=>({filter(){return this;},getByText:()=>loc(()=>[{}],{click:()=>{state.createClicks++;}})})}};
  let recoveredDetailUrl;
  const detailTab={id:'detail',url:async()=>recoveredDetailUrl,goto:async url=>{
    recoveredDetailUrl=url;
    state.detailVisits.push(url);
  },playwright:{...playwright,locator:selector=>{
    if (selector==='main h1') return loc(()=>state.published?[{innerText:state.finalTitle}]:[]);
    if (selector.includes('animation_rightBox-')) return loc(()=>img(state.detailAsset ?? state.base));
    return playwright.locator(selector);
  }}};
  const browser={tabs:{
    list:async()=>[
      ...(state.createClicks?[{id:'draft',url:state.url}]:[{id:'home',url:'https://a1.art/zh'}]),
      ...(recoveredDetailUrl?[{id:'detail',url:recoveredDetailUrl}]:[]),
    ],
    get:async id=>id==='detail'?detailTab:tab,
    new:async()=>detailTab,
  }};
  return {state,browser,home,tab,nativeTab,nativeActions};
}

const reference=join(root,'reference.png'),modelFile=join(root,'model.png');
await Promise.all([writeFile(reference,'reference fixture'),writeFile(modelFile,'model fixture')]);
const task={title:'Car Window',finalTitle:'墨镜抬眼',prompt:'单人在车窗后抬眼。',topic:'Dradra测试',theme:'耍帅',audience:'单人男性',
  slot:'man',region:['南亚','印度'],topicMode:'existing',reference,modelFile};
async function scenario(name,options) {
  const casePath=join(root,name+'.json');
  await writeFile(casePath,'{}');
  const mock=site(options);
  const {state,browser,home,tab,nativeTab,nativeActions}=mock;
  const start=options.dance ? startA1DanceFlow : startA1Flow;
  return {state,casePath,nativeTab,nativeActions,
    start:(fields=task,clickAt,getNativeTab)=>start({browser,home,casePath,task:fields,allowFinalPublish:true,clickAt,getNativeTab}),
    resume:(allowFinalPublish=true)=>start({browser,tab,casePath,resume:true,allowFinalPublish})};
}

after(()=>rm(root,{recursive:true,force:true}));

test('舞蹈滤镜上传、时长核对、直发和详情续查',async()=>{
  const referenceVideo=join(root,'dance.mp4');
  await writeFile(referenceVideo,'dance fixture');
  const preferredTopic='Dradra测试 ID: 123 2026-12-28 18:52:57.0 广告选题 受众 单人男性 主题 舞蹈';
  const danceRun=await scenario('dance',{dance:true,deferGeneration:true,omitFinalVideo:true,danceTopics:[
    'Dradra测试 ID: 125 2026-12-29 18:52:57.0 广告选题 受众 单人男性 主题 耍帅',
    'Dradra测试 ID: 121 2026-12-08 10:20:51.0 广告选题 受众 单人男性 主题 舞蹈',
    'Dradra测试 ID: 124 2026-12-29 18:52:57.0 广告选题 受众 宝宝儿童 主题 舞蹈',
    preferredTopic,
  ]});
  const danceTask={...task,reference:referenceVideo,title:'Dance Test',finalTitle:'Dance Test',
    prompt:'  人物，保留空格与原标点。',theme:undefined,dance:{durationSeconds:15}};
  await assert.rejects(()=>danceRun.start({...danceTask,dance:{durationSeconds:12}}),/承接时长/);
  const danceFlow=await danceRun.start(danceTask);
  assert.equal((await danceFlow.generate({submitOnly:true})).ok,true);
  assert.equal(danceRun.state.danceUploadFile,referenceVideo);
  assert.deepEqual(danceRun.state.danceChoices,['15s']);
  assert.equal(danceRun.state.prompt,danceTask.prompt);
  assert.equal(danceRun.state.generateClicks,1);
  assert.deepEqual((await saved(danceRun.casePath)).a1Flow.danceUpload,
    {file:referenceVideo,url:danceReference,durationSeconds:15,mode:'preset'});
  const restoredDance=await danceRun.resume();
  danceRun.state.videoUrl=clip;
  danceRun.state.mediaDuration=15.2;
  assert.equal((await restoredDance.verifyGeneration({timeoutMs:0})).url,clip);
  assert.equal(restoredDance.stage,'舞蹈成片已核验');
  danceRun.state.danceUrl=danceReference.replace('reference','other');
  await assert.rejects(()=>restoredDance.publish(clip),/动作参考视频/);
  danceRun.state.danceUrl=danceReference;
  assert.equal(danceRun.state.publishClicks,0);
  const previewDance=await danceRun.resume(false);
  await assert.rejects(()=>previewDance.publish(clip),/未授权发布/);
  danceRun.state.finalPublishDisabled=true;
  await assert.rejects(()=>restoredDance.publish(clip),/最终发布预览不符/);
  assert.equal(danceRun.state.finalOpen,true);
  assert.equal(danceRun.state.publishClicks,0);
  danceRun.state.finalPublishDisabled=false;
  const publishedDance=await restoredDance.publish(clip);
  assert.deepEqual(publishedDance,{detailUrl:page.detail,shortCode:'abc12',prompt:danceTask.prompt});
  const finishedDance=await danceRun.resume();
  assert.deepEqual(await finishedDance.verifyDetail({timeoutMs:0}),publishedDance);
  await assert.rejects(()=>finishedDance.publish(clip),/当前阶段/);
  assert.equal(danceRun.state.publishClicks,1);
  assert.equal(danceRun.state.selectedDanceTopic,preferredTopic);
  assert.ok((await saved(danceRun.casePath)).a1Flow.publishSettings.includes('舞蹈'));
  assert.equal(danceRun.state.finalVideoReads,0);
  assert.equal(danceRun.state.refineClicks,0);
  assert.equal(danceRun.state.danceUploads,1);
  const wrongTopic=await scenario('dance-new-topic',{
    dance:true,themeOptions:['舞蹈'],danceTopics:[
      'Dradra测试 ID: 125 2026-12-29 18:52:57.0 广告选题 受众 单人男性 主题 耍帅',
    ],
  });
  const doublePrompt='保留两人的原有外貌。';
  const newDance=await wrongTopic.start({...danceTask,prompt:`双人：\n${doublePrompt}`,topicMode:'new'});
  assert.equal((await newDance.generate({submitOnly:true})).ok,true);
  assert.equal(wrongTopic.state.prompt,doublePrompt);
  wrongTopic.state.mediaDuration=15.2;
  assert.equal((await newDance.verifyGeneration({timeoutMs:0})).url,clip);
  assert.equal((await newDance.publish(clip)).prompt,doublePrompt);
  assert.equal(wrongTopic.state.topicClicks,0);
  assert.equal(wrongTopic.state.newTopicClicks,1);
  assert.ok((await saved(wrongTopic.casePath)).a1Flow.publishSettings.includes('舞蹈'));

  const shortDance=await scenario('dance-all',{dance:true,deferGeneration:true,danceSourceDuration:14.813});
  const singlePrompt='保留人物原有外貌。';
  const shortFlow=await shortDance.start({...danceTask,prompt:`单人：${singlePrompt}`});
  assert.equal((await shortFlow.generate({submitOnly:true})).ok,true);
  assert.equal(shortDance.state.prompt,singlePrompt);
  assert.deepEqual(shortDance.state.danceChoices,['All']);
  assert.equal(shortDance.state.danceUploads,1);
  assert.deepEqual((await saved(shortDance.casePath)).a1Flow.danceUpload,
    {file:referenceVideo,url:danceReference,durationSeconds:15,mode:'all'});
  shortDance.state.videoUrl=clip;
  shortDance.state.mediaDuration=14.933;
  assert.equal((await (await shortDance.resume()).verifyGeneration({timeoutMs:0})).url,clip);
});

test('普通表单滤镜流程',async()=>{
  const good=await scenario('happy',{deferGeneration:true,initialPrompt:'',inputCrop:true,settingsDelay:350,
    uploadReadyReads:2,generateReadyReads:2});
  const familyAlias=await scenario('family-alias',{});
  await familyAlias.start({...task,audience:'家庭'});
  assert.equal((await saved(familyAlias.casePath)).a1Flow.expected.audience,'亲子家庭');
  const brokenPaste=await scenario('broken-paste',{pasteFaults:2});
  const brokenPasteFlow=await brokenPaste.start();
  await assert.rejects(()=>brokenPasteFlow.generate({submitOnly:true}),/提示词粘贴读回不符/);
  assert.match(await readFile(join(brokenPaste.casePath+'.执行记录','state.md'),'utf8'),/上传试拍模特 \| 失败/);
  assert.match(await readFile(join(brokenPaste.casePath+'.执行记录','log.md'),'utf8'),/提示词粘贴读回不符/);
  assert.equal(brokenPaste.state.uploadCount,0);
  assert.equal(brokenPaste.state.generateClicks,0);
  await assert.rejects(()=>good.start({...task,title:'中文标题'}),/英文/);
  assert.equal(good.state.createClicks,0);
  const flow=await good.start(task,undefined,async ()=>good.nativeTab);
  assert.equal((await saved(good.casePath)).a1Flow.draftUrl,page.draft);
  await assert.rejects(good.start,/已有执行记录/);
  assert.equal(good.state.createClicks,1);
  assert.equal((await flow.generate({submitOnly:true})).ok,true);
  const submitted=(await saved(good.casePath)).a1Flow;
  assert.equal(submitted.stage,'生成已尝试');
  assert.equal(good.state.delayedThumbnailReads,2);
  assert.equal(good.state.delayedGenerateReads,2);
  assert.ok(good.state.generationTimes[0]-submitted.uploads.man.readyAt<5000);
  assert.equal(good.state.prompt,task.prompt);
  assert.deepEqual(good.nativeActions,['paste','Tab']);
  assert.equal((await flow.verifyGeneration({timeoutMs:0})).ok,false);
  assert.match(await readFile(join(good.casePath+'.执行记录','state.md'),'utf8'),/核验试拍 \| 进行中/);
  assert.equal(good.state.generateClicks,1);
  const swallowed=await scenario('swallowed-select-all',{swallowSelectAll:true});
  const swallowedFlow=await swallowed.start(task,undefined,async()=>swallowed.nativeTab);
  assert.equal((await swallowedFlow.generate({submitOnly:true})).ok,true);
  assert.equal(swallowed.state.prompt,task.prompt);
  assert(swallowed.nativeActions.includes('selectText'));
  good.state.base=original;
  const first=await flow.verifyGeneration({timeoutMs:20});
  assert.equal(first.url,original,JSON.stringify(first));
  assert.equal(good.state.generateClicks,1);
  await assert.rejects(()=>flow.preparePublish(refined),/目检/);
  assert.equal(good.state.refineClicks,0);
  await assert.rejects(()=>flow.reviewAndAdvance({url:refined,passed:true}),/质检结论/);
  const enhanced=await flow.reviewAndAdvance({url:first.url,passed:true});
  assert.equal(good.state.topicClicks,1);
  assert.equal(good.state.regionLabelClicks,1);
  assert.equal(good.state.settingsClicks,1);
  assert.equal(good.state.refineClicks,1);
  assert.deepEqual(await flow.reviewAndAdvance({url:enhanced.url,passed:true}),{detailUrl:page.detail,shortCode:'abc12'});
  assert.equal((await saved(good.casePath)).shortCode,'abc12');
  assert.equal((await saved(good.casePath)).a1Flow.detailImage,original);
  assert.match(await readFile(join(good.casePath+'.执行记录','state.md'),'utf8'),/详情核验 \| 已结束/);
  await assert.rejects(()=>flow.publish(enhanced.url),/当前阶段/);
  assert.equal(good.state.publishClicks,1);

  const badRatio=await scenario('bad-ratio',{wrongSize:true});
  const wrongRatioFlow=await badRatio.start();
  assert.match((await wrongRatioFlow.generate()).异常,/比例未确认/);
  assert.equal(badRatio.state.generateClicks,0);
  assert.equal((await saved(badRatio.casePath)).a1Flow.stage,'试拍已上传');
  badRatio.state.ratio='9:16 (768x1376)';
  assert.equal((await wrongRatioFlow.generate()).url,original);
  assert.equal(badRatio.state.uploadCount,1);

  const nativeRatio=await scenario('native-click-ratio',{wrongSize:true});
  const nativeRatioFlow=await nativeRatio.start(task,()=>assert.fail('画幅选项不应走原生点击'));
  assert.match((await nativeRatioFlow.generate()).异常,/比例未确认/);
  assert.equal(nativeRatio.state.generateClicks,0);

  const badCover=await scenario('bad-cover',{wrongCover:true});
  const wrongCoverFlow=await badCover.start();
  const wrongCoverFirst=await wrongCoverFlow.generate();
  await wrongCoverFlow.preparePublish(wrongCoverFirst.url);
  await assert.rejects(()=>wrongCoverFlow.publish(refined),/最终发布预览不符/);
  assert.equal(badCover.state.publishClicks,0);

  const files=await Promise.all(['woman','man','baby','group'].map(async name=>{
    const file=join(root,name+'.jpg');
    await writeFile(file,name);
    return {name,file};
  }));
  const reordered=await scenario('reordered-inputs');
  reordered.state.slots=[{name:'Man',thumb:''},{name:'Woman',thumb:''}];
  reordered.state.switches=[true,true];
  const reorderedFlow=await reordered.start({...task,inputs:files.slice(0,2)});
  assert.deepEqual((await reorderedFlow.inspectInputs()).map(row=>row.name),['man','woman']);
  await reorderedFlow.rebindInputs();
  assert.equal(reordered.state.uploadCount,0);
  assert.equal(reordered.state.generateClicks,0);
  assert.equal((await reorderedFlow.generate()).url,original);
  assert.deepEqual(reordered.state.uploadedFiles.map(([name,file])=>[name.toLowerCase(),file]),
    files.slice(0,2).map(({name,file})=>[name,file]));
  assert.equal(reordered.state.axReads,0,'字段/资源验证已完成，不应再读取整页 AX');
  const duplicate=await scenario('duplicate-inputs');
  duplicate.state.slots=[{name:'Man',thumb:''},{name:'Man',thumb:''}];
  duplicate.state.switches=[true,true];
  const duplicateFlow=await duplicate.start({...task,inputs:files.slice(0,2)});
  await assert.rejects(()=>duplicateFlow.generate(),/角色重名/);
  assert.equal(duplicate.state.uploadCount,0);
  assert.equal(duplicate.state.generateClicks,0);
  assert.equal((await saved(duplicate.casePath)).a1Flow.lastFailure.recovery,'flow.rebindInputs()');
  duplicate.state.slots[1].name='Woman';
  await duplicateFlow.rebindInputs();
  assert.equal((await saved(duplicate.casePath)).a1Flow.lastFailure,null);
  for (const [label,inputs] of [['double',files.slice(0,2)],['triple',files.slice(0,3)],['group',[files[3]]]]) {
    const mock=await scenario(label);
    const flow=await mock.start({...task,inputs});
    assert.equal((await flow.generate()).url,original);
    assert.equal(mock.state.switches.length,inputs.length);
    assert.deepEqual(mock.state.uploadedFiles,inputs.map(({name,file})=>[name,file]));
    const persisted=await saved(mock.casePath);
    assert.ok(Number.isFinite(persisted.a1Flow.draftToFirstGenerateMs));
    assert.equal(persisted.a1Flow.stage,'首图待目检');
  }
  const familyInput=await scenario('family-input',{familyLabel:'Family'});
  const familyFlow=await familyInput.start({...task,inputs:[files[3]],audience:'亲子家庭'});
  assert.equal((await familyFlow.generate()).url,original);
  assert.deepEqual(familyInput.state.uploadedFiles,[['family',files[3].file]]);
  assert.equal((await saved(familyInput.casePath)).a1Flow.expected.inputs[0].name,'group');

  const lost=await scenario('lost-generation-reply',{loseGenerationReply:true});
  const flowWithLostReply=await lost.start({...task,inputs:files.slice(0,2)});
  assert.equal((await flowWithLostReply.generate()).ok,false);
  assert.equal((await saved(lost.casePath)).a1Flow.stage,'生成已尝试');
  const restored=await lost.resume();
  assert.equal((await restored.verifyGeneration()).url,original);
  assert.equal(lost.state.generateClicks,1);
  assert.equal(lost.state.uploadCount,2);
  assert.equal((await saved(lost.casePath)).a1Flow.draftToFirstGenerateMs,undefined);
  assert.equal((await saved(lost.casePath)).a1Flow.lastGenerationSubmittedAt,null);
  const recoveredCover=await restored.preparePublish(restored.baseImage);
  assert.deepEqual(await restored.publish(recoveredCover.url),{detailUrl:page.detail,shortCode:'abc12'});
  await assert.rejects(()=>flowWithLostReply.verifyGeneration(),/已有新进度/);
  const afterPublish=await lost.resume();
  assert.equal((await afterPublish.verifyDetail()).shortCode,'abc12');
  assert.equal(lost.state.publishClicks,1);

  const noGenerateClick=await scenario('generation-click-not-invoked',{hideGenerate:true});
  const noGenerateClickFlow=await noGenerateClick.start();
  assert.equal((await noGenerateClickFlow.generate()).actionNotInvoked,true);
  assert.equal(noGenerateClick.state.generateClicks,0);
  assert.equal((await saved(noGenerateClick.casePath)).a1Flow.generationNotInvoked,true);
  noGenerateClick.state.hideGenerate=false;
  assert.equal((await (await noGenerateClick.resume()).verifyGeneration()).url,original);
  assert.equal(noGenerateClick.state.generateClicks,1);

  const pendingRefine=await scenario('reopen-after-refine-timeout',{deferRefinement:true});
  const pendingFlow=await pendingRefine.start();
  const pendingImage=await pendingFlow.generate();
  assert.deepEqual(await pendingFlow.preparePublish(pendingImage.url,{submitOnly:true}),{ok:true,stage:'精绘已尝试'});
  await assert.rejects(()=>pendingFlow.verifyRefinement({timeoutMs:0}),/refine_timeout/);
  const pendingState=(await saved(pendingRefine.casePath)).a1Flow;
  assert.equal(pendingState.stage,'精绘已尝试');
  assert.equal(pendingState.refinementPreviewUrl,null);
  assert.ok(Number.isFinite(pendingState.refinementSubmittedAt));
  assert.equal(pendingRefine.state.settingsClicks,0);
  assert.match(await readFile(join(pendingRefine.casePath+'.执行记录','state.md'),'utf8'),/对照质检与修订 \| 进行中/);
  const retryRead=await pendingRefine.resume();
  pendingRefine.state.cover=refined.replace('/run/','/another-run/');
  await assert.rejects(()=>retryRead.verifyRefinement({timeoutMs:0}),/refine_timeout/);
  pendingRefine.state.cover=refined;
  assert.equal((await retryRead.verifyRefinement({timeoutMs:0})).url,refined);
  assert.equal((await retryRead.preparePublish(pendingImage.url)).url,refined);
  assert.equal(pendingRefine.state.refineClicks,1);

  const lostRefine=await scenario('lost-refine-reply',{loseRefinementReply:true});
  const lostRefineFlow=await lostRefine.start();
  const lostRefineImage=await lostRefineFlow.generate();
  await assert.rejects(()=>lostRefineFlow.preparePublish(lostRefineImage.url),e=>e.code==='refine_submission_unknown');
  const restoredRefine=await lostRefine.resume();
  assert.equal((await restoredRefine.verifyRefinement({timeoutMs:0})).url,refined);
  assert.equal((await restoredRefine.preparePublish(lostRefineImage.url)).url,refined);
  assert.equal(lostRefine.state.refineClicks,1);

  const skippedRefine=await scenario('refine-button-missing',{hideRefinement:true});
  const retryRefine=await skippedRefine.start();
  const skippedRefineImage=await retryRefine.generate();
  assert.equal((await retryRefine.preparePublish(skippedRefineImage.url)).actionNotInvoked,true);
  assert.equal(skippedRefine.state.refineClicks,0);
  assert.equal(retryRefine.stage,'首图待目检');
  skippedRefine.state.hideRefinement=false;
  assert.equal((await retryRefine.preparePublish(skippedRefineImage.url)).url,refined);
  assert.equal(skippedRefine.state.refineClicks,1);

  const stoppedAfterRefine=await scenario('reopen-after-refine',{blockSettings:true});
  const stoppedFlow=await stoppedAfterRefine.start();
  const stoppedImage=await stoppedFlow.generate();
  await assert.rejects(()=>stoppedFlow.preparePublish(stoppedImage.url),/publish_timeout/);
  assert.equal((await saved(stoppedAfterRefine.casePath)).a1Flow.refinementPreviewUrl,refined);
  stoppedAfterRefine.state.blockSettings=false;
  const resumedRefine=await stoppedAfterRefine.resume();
  assert.equal((await resumedRefine.preparePublish(stoppedImage.url)).url,refined);
  assert.deepEqual(await resumedRefine.publish(refined),{detailUrl:page.detail,shortCode:'abc12'});
  assert.equal(stoppedAfterRefine.state.generateClicks,1);
  assert.equal(stoppedAfterRefine.state.refineClicks,1);

  const lostPublish=await scenario('lost-publish-reply',{losePublishReply:true});
  const lostPublishFlow=await lostPublish.start();
  const lostPublishImage=await lostPublishFlow.generate();
  await lostPublishFlow.preparePublish(lostPublishImage.url);
  await assert.rejects(()=>lostPublishFlow.publish(refined),/模拟发布已受理但连接丢失/);
  const publication=(await saved(lostPublish.casePath)).a1Flow;
  assert.equal(publication.stage,'发布已尝试');
  assert.equal(publication.detailUrl,undefined);
  const resumedPublish=await lostPublish.resume();
  lostPublish.state.detailAsset=original.replace('/app/run/','/other/run/');
  await assert.rejects(()=>resumedPublish.verifyDetail({timeoutMs:0}),/detail_timeout/);
  assert.equal((await saved(lostPublish.casePath)).shortCode,undefined);
  await assert.rejects(()=>resumedPublish.publish(refined),/当前阶段/);
  lostPublish.state.detailAsset=refined;
  assert.deepEqual(await resumedPublish.verifyDetail(),{detailUrl:page.detail,shortCode:'abc12'});
  assert.deepEqual(lostPublish.state.detailVisits,[page.detail]);
  assert.equal(lostPublish.state.publishClicks,1);

  const lostUpload=await scenario('lost-upload-reply',{loseUploadReply:true});
  const firstUpload=await lostUpload.start({...task,inputs:files.slice(0,2)});
  assert.equal((await firstUpload.generate()).ok,false);
  const recoveredUpload=await lostUpload.resume();
  assert.equal((await recoveredUpload.generate()).url,original);
  assert.deepEqual(lostUpload.state.uploadedFiles,files.slice(0,2).map(({name,file})=>[name,file]));

  const rework=await scenario('rework');
  const firstPass=await rework.start();
  await firstPass.generate();
  const revisedPrompt='单人在车窗后向上看。';
  assert.equal((await firstPass.regenerate(revisedPrompt,'眼神方向不符',{submitOnly:true})).ok,true);
  assert.equal(rework.state.prompt,revisedPrompt);
  const revised=await firstPass.verifyGeneration({timeoutMs:20});
  assert.match(revised.url,/rework/);
  assert.equal(rework.state.uploadCount,1);
  assert.equal(rework.state.generateClicks,2);
  assert.equal((await saved(rework.casePath)).a1Flow.rework.length,1);
  const newTopic=await scenario('new-topic',{noExistingTopic:true});
  const newTopicFlow=await newTopic.start({...task,topicMode:'auto'});
  const newTopicFirst=await newTopicFlow.generate();
  await newTopicFlow.preparePublish(newTopicFirst.url);
  assert.equal(newTopic.state.newTopicClicks,1);

  const titles=[
    '情侣+情侣写真+黑白情侣俏皮鬼脸合影+图片+原',
    '情侣+情侣写真+金色浮雕情侣大理石雕刻合影+图片+原',
    '情侣+情侣写真+花卉彩色线稿情侣依偎婚礼海报+图片+原',
    '单人通用+新品类探索+撕纸眼眸与卡通人物拼贴海报+图片+原',
    '情侣+情侣写真+印度婚礼人潮中情侣甜蜜对望+图片+原',
  ];
  const columns=title=>[title,'P3（竞品/社媒普通测新）','2026/11/30','印度','Meta','情侣写真','image.png',
    '素材：1组视频3张图片<br>模特：3组模特<br>承接：复刻构图 服饰 动作<br>模版：自由发挥 需要教程',
    '', '@崔瑞昊','1、单人、女、青年,1、单人、男、青年'];
  const line=title=>'| '+columns(title).join(' | ')+' |';
  const source=['流程 1','',line(titles[0]),'| --- | --- | --- |',...titles.slice(1).map(line)].join('\n');
  const attachments=titles.map((_,i)=>join(root,i===0?'image.png':`image (${i}).png`));
  const rows=parseA1Intake(source,attachments);
  assert.deepEqual(rows.map(row=>row.reference),attachments);
  assert.deepEqual(rows.map(row=>row.inputs.map(slot=>slot.name)),titles.map(()=>['woman','man']));
  assert.ok(rows.every(row=>row.issues.length===0 && row.country==='印度' && row.version==='原' && row.media==='图片'));
  assert.equal(rows[3].audience,'单人通用');
  assert.equal(rows[3].theme,'新品类探索');
  assert.equal(rows[3].sheetTheme,'情侣写真');
  assert.ok(rows[0].brief.includes('3组模特'));
  const plan=taskFromA1Intake(rows[3],{title:'Torn Paper',prompt:'撕纸拼贴。',files:{woman:files[0].file,man:files[1].file}});
  assert.deepEqual(plan.inputs,files.slice(0,2));
  assert.equal(plan.reference,attachments[3]);
  const [mexicoRow]=parseA1Intake(line(titles[0]).replace(' | 印度 | ',' | 墨西哥 | '),[attachments[0]]);
  assert.deepEqual(mexicoRow.region,['西语地区','墨西哥']);
  const mexicoForm=await scenario('mexico-form-region');
  await mexicoForm.start({...task,region:['北美/欧洲','墨西哥']});
  assert.deepEqual((await saved(mexicoForm.casePath)).a1Flow.expected.region,mexicoRow.region);
  const tsv=columns(titles[0]);
  const babyLine='| 宝宝儿童+宝宝儿童写真+连体衣萌宝坐豪车+视频+原 | P3（竞品/社媒普通测新） | 2026/12/04 | 印度 | Meta | 宝宝儿童写真 | image.png,image.png | 素材：1组视频3张图片<br>模特：3组模特<br>承接：复刻构图、服装<br>模版：通用 |  | @滕格 | 1、单人、宝宝 |';
  const babyAttachments=[join(root,'image (41).png'),join(root,'image (40).png')];
  const babyBatch=await prepareA1Batch({caseDir:join(root,'baby-batch'),source:babyLine,attachments:babyAttachments});
  assert.deepEqual(babyBatch.items.map(item=>item.reference),babyAttachments);
  assert.deepEqual(babyBatch.items.map(item=>[item.rowIndex,item.referenceIndex]),[[1,1],[1,2]]);
  assert.ok(babyBatch.items.every(item=>item.media==='图片' && item.sourceMedia==='视频' && !item.video &&
    item.requirements==='复刻构图、服装' && item.source===babyLine && item.issues.length===0 && item.inputs[0].name==='baby'));
  assert.ok(parseA1Intake(babyLine,babyAttachments.slice(0,1)).every(item=>item.issues.includes('缺少唯一对应的参考图')));
  tsv[10]='1、单人、男、青年，1、单人、女、青年，1、单人、宝宝、男';
  assert.deepEqual(parseA1Intake(tsv.join('\t'),attachments)[0].inputs.map(slot=>slot.name),['man','woman','baby']);
  tsv[10]='3、单人、男、青年';
  assert.deepEqual(parseA1Intake(tsv.join('\t'),attachments)[0].inputs.map(slot=>slot.name),['man','man2','man3']);
  tsv[10]='1、三人合照';
  assert.deepEqual(parseA1Intake(tsv.join('\t'),attachments)[0].inputs.map(({name,people})=>[name,people]),[['group',3]]);
  tsv[10]='1、单人、男';
  assert.match(parseA1Intake(tsv.join('\t'),attachments)[0].issues[0],/性别和年龄/);
  assert.ok(parseA1Intake(source,attachments.slice(0,4)).every(row=>row.issues.includes('缺少唯一对应的参考图')));

  const batch=await prepareA1Batch({caseDir:join(root,'batch'),source,attachments});
  assert.equal(batch.next.index,1);
  const batchItemDir=join(root,'batch','01');
  assert.match(await readFile(join(batchItemDir,'state.md'),'utf8'),/核对任务与草稿 \| 未开始/);
  assert.match(await readFile(join(batchItemDir,'log.md'),'utf8'),/## 时间线/);
  const batchSite=site({detailCrop:true, detailTitle:'测试滤镜', pasteFaults:1});
  for (const attachment of attachments) await writeFile(attachment,'reference fixture');
  const batchFlow=await startA1Flow({browser:batchSite.browser,home:batchSite.home,casePath:batch.next.casePath,
    task:{...task,inputs:files.slice(0,2),reference:batch.next.reference},allowFinalPublish:true});
  const batchFirst=await batchFlow.generate();
  const batchCover=await batchFlow.preparePublish(batchFirst.url);
  assert.equal(batchSite.state.prompt,task.prompt);
  const {detailReview}=await batchFlow.publish(batchCover.url);
  assert.equal(detailReview.detailTitle,'测试滤镜');
  assert.match(await readFile(join(batchItemDir,'state.md'),'utf8'),/详情核验 \| 进行中/);
  assert.deepEqual(detailReview.cropImages,[cropped]);
  assert.equal((await readA1Batch(join(root,'batch'))).next.index,1);
  const cropFlow=await startA1Flow({tab:batchSite.tab,casePath:batch.next.casePath,resume:true,allowFinalPublish:true});
  await assert.rejects(()=>cropFlow.confirmDetailCover({...detailReview,detailImage:original}),/重新目检/);
  await assert.rejects(()=>cropFlow.publish(batchCover.url),/发布已尝试/);
  assert.deepEqual(await cropFlow.confirmDetailCover({...detailReview,detailImage:cropped}),{detailUrl:page.detail,shortCode:'abc12'});
  assert.deepEqual(await cropFlow.verifyDetail(),{detailUrl:page.detail,shortCode:'abc12'});
  assert.equal(batchSite.state.publishClicks,1);
  const reopened=await readA1Batch(join(root,'batch'));
  assert.equal(reopened.items[0].shortCode,'abc12');
  assert.equal(reopened.next.index,2);
  const sameBatch=await prepareA1Batch({caseDir:join(root,'batch'),source,attachments});
  assert.equal(sameBatch.next.index,2);

  const bakedCover='https://a1cdn.a1.art/assets/images/app/run/published-cover.jpeg';
  const baked=await scenario('baked-detail-cover',{detailCrop:bakedCover});
  const bakedFlow=await baked.start();
  const bakedFirst=await bakedFlow.generate();
  const bakedRefined=await bakedFlow.preparePublish(bakedFirst.url);
  const bakedReview=(await bakedFlow.publish(bakedRefined.url)).detailReview;
  assert.deepEqual(bakedReview.cropImages,[bakedCover]);
  assert.equal((await saved(baked.casePath)).a1Flow.stage,'发布已尝试');
  await assert.rejects(()=>bakedFlow.confirmDetailCover({...bakedReview,detailImage:original}),/重新目检/);
  await assert.rejects(()=>bakedFlow.confirmDetailCover({...bakedReview,detailImage:bakedCover.replace('/app/run/','/another/run/')}),/重新目检/);
  assert.deepEqual(await bakedFlow.confirmDetailCover({...bakedReview,detailImage:bakedCover}),{detailUrl:page.detail,shortCode:'abc12'});
  assert.equal(baked.state.publishClicks,1);

  const referenceVideo=join(root,'11月26日 (3)(1).mp4');
  await writeFile(referenceVideo,'reference video fixture');
  const videoLine='| 宝宝儿童+短剧剧情+UsgenH3自由的飞翔+视频+竞 | P3（竞品/社媒普通测新） | 短剧剧情 | 竞品 | 印度 | Google | 2026/11/30 | @王晓宇 | @王晓宇 | 印度测新 | 18 | 1、单人、宝宝、男 |  | 2026/11/27 | 11月26日 (3)(1).mp4 | 素材：1条广告1视频<br>模特：1视频1模特<br>承接：1构图，10s，不复刻服饰<br>模板：参考右侧视频 | 生产中 |';
  const [videoRow]=parseA1Intake(videoLine,[referenceVideo]);
  assert.deepEqual(videoRow.issues,[]);
  assert.equal(videoRow.topic,'自由的飞翔');
  const [redCarpetRow]=parseA1Intake(videoLine.replace('UsgenH3自由的飞翔','H3情侣红毯登场'),[referenceVideo]);
  assert.equal(redCarpetRow.topic,'情侣红毯登场');
  assert.match(redCarpetRow.title,/H3情侣红毯登场/);
  assert.equal(parseA1Intake(videoLine.replace('UsgenH3自由的飞翔','UsgenH3Red Carpet'),[referenceVideo])[0].topic,'Red Carpet');
  assert.equal(parseA1Intake(videoLine.replace('UsgenH3自由的飞翔','H30摄影棚'),[referenceVideo])[0].topic,'H30摄影棚');
  assert.equal(parseA1Intake(videoLine.replace('UsgenH3自由的飞翔','飞越H3广场'),[referenceVideo])[0].topic,'飞越H3广场');
  assert.equal(videoRow.country,'印度');
  assert.equal(videoRow.channel,'Google');
  assert.deepEqual(videoRow.inputs.map(input=>input.name),['baby']);
  assert.deepEqual(videoRow.video,{requirements:'1构图，10s，不复刻服饰',durationSeconds:10,compositionCount:1});
  assert.match(parseA1Intake(videoLine,[])[0].issues[0],/参考视频/);
  assert.match(parseA1Intake(videoLine.replace('10s','5–10s'),[referenceVideo])[0].issues[0],/成片秒数/);
  assert.match(parseA1Intake(videoLine.replace('10s','10.5s'),[referenceVideo])[0].issues[0],/成片秒数/);
  const videoBatch=await prepareA1Batch({caseDir:join(root,'video-batch'),
    source:videoLine.replace('1构图','2构图'),attachments:[referenceVideo]});
  assert.deepEqual(videoBatch.items.map(({rowIndex,compositionIndex})=>[rowIndex,compositionIndex]),[[1,1],[1,2]]);
  assert.notEqual(videoBatch.items[0].casePath,videoBatch.items[1].casePath);
  const videoTask=taskFromA1Intake(videoRow,{title:'Sunset Seagull Ride',prompt:'海鸥背上的宝宝。',
    videoPrompt:'海鸥掠过浪尖。\n\n海风和浪声。',files:{baby:modelFile}});
  const videoPlanFixture=durationSeconds=>({reference:referenceVideo,durationSeconds,
    firstFrame:[{id:'pose',expected:'宝宝坐在海鸥背上，海面全景',critical:true}],
    beats:[{id:'flight',start:0,end:durationSeconds,expected:'海鸥掠过浪尖持续前飞',critical:true}],
    checks:[{id:'identity',expected:'同一宝宝和原服装',critical:true}]});
  const checklist={referenceEvidence:'已查看测试参考首尾帧',resultEvidence:'已查看测试成片首尾帧',
    resultUrl:clip,tailEvidence:'实际尾帧保留向前飞行的海鸥和宝宝。',
    firstFrame:[{id:'pose',status:'pass',evidence:'0秒宝宝坐在海鸥背上，海面全景'}],
    beats:[{id:'flight',status:'pass',evidence:'0至10秒海鸥持续向前飞过浪尖'}],
    checks:[{id:'identity',status:'pass',evidence:'全程宝宝身份和服装保持'}]};
  const noPlan=await scenario('video-missing-reference-plan',{video:true});
  const noPlanFlow=await noPlan.start(videoTask);
  await assert.rejects(()=>noPlanFlow.generate({submitOnly:true}),/视频拆解表/);
  assert.equal(noPlan.state.generateClicks,0);
  videoTask.video.referencePlan=videoPlanFixture(10);

  const sixSecondRun=await scenario('video-six-second-padding',{video:true,deferGeneration:true});
  const sixSecondFlow=await sixSecondRun.start({...videoTask,video:{...videoTask.video,durationSeconds:6,referencePlan:videoPlanFixture(6)}});
  assert.equal((await sixSecondFlow.generate({submitOnly:true})).ok,true);
  sixSecondRun.state.videoUrl=clip;
  sixSecondRun.state.mediaDuration=6.9;
  assert.equal((await sixSecondFlow.verifyGeneration({timeoutMs:0})).code,'generation_timeout');
  sixSecondRun.state.mediaDuration=6.583333;
  assert.equal((await sixSecondFlow.verifyGeneration({timeoutMs:0})).durationSeconds,6.583333);
  assert.equal(sixSecondRun.state.seconds,6);

  const videoRun=await scenario('video',{video:true,deferGeneration:true,post:false,omitFinalVideo:true,detailTitle:'标题A'});
  videoRun.state.videoUrl=clip.replace('video','old');
  const videoFlow=await videoRun.start({...videoTask,topic:'H3.0：自由的飞翔'});
  assert.equal((await videoFlow.generate({submitOnly:true})).ok,true);
  assert.equal(videoRun.state.videoEnabled,true);
  assert.equal(videoRun.state.prompt,videoTask.prompt);
  assert.equal(videoRun.state.videoPrompt,videoTask.video.prompt);
  assert.equal(videoRun.state.seconds,10);
  assert.equal(videoRun.state.hd,true);
  const restoredVideo=await videoRun.resume();
  const pendingVideo=await restoredVideo.verifyGeneration({timeoutMs:0});
  assert.equal(pendingVideo.code,'generation_timeout');
  assert.equal(pendingVideo.生成核验.已原页重试,false);
  assert.equal(videoRun.state.generateClicks,1);
  videoRun.state.videoUrl=clip;
  const firstVideo=await restoredVideo.verifyGeneration({timeoutMs:0});
  assert.deepEqual(firstVideo,{url:clip,ready:true,width:608,height:1088,durationSeconds:10.125});
  await assert.rejects(()=>restoredVideo.preparePublish(clip),/视频质检/);
  await assert.rejects(()=>restoredVideo.reviewAndAdvance({url:clip,passed:true,score:100}),/证据/);
  const badChecklist=structuredClone(checklist);
  badChecklist.firstFrame[0].status='fail';
  await assert.rejects(()=>restoredVideo.reviewAndAdvance({url:clip,passed:true,score:100,checklist:badChecklist}),/核心项/);
  assert.equal(videoRun.state.publishClicks,0);
  await assert.rejects(()=>restoredVideo.preparePublish(clip.replace('video','other')),/目检/);
  const previewOnly=await videoRun.resume(false);
  await assert.rejects(()=>previewOnly.reviewAndAdvance({url:clip,passed:true}),/未授权发布/);
  assert.equal(videoRun.state.settingsOpen,false);
  assert.equal(videoRun.state.publishClicks,0);
  const revisedVideoPrompt=videoTask.video.prompt+' 镜头保持平视。';
  assert.equal((await restoredVideo.reviewAndAdvance({
    url:clip,passed:false,reason:'镜头高度有偏差',prompt:{prompt:videoTask.prompt,videoPrompt:revisedVideoPrompt},
  })).ok,true);
  assert.equal(restoredVideo.stage,'生成已尝试');
  assert.equal(videoRun.state.generateClicks,2);
  assert.equal(videoRun.state.publishClicks,0);
  assert.equal(videoRun.state.videoPrompt,revisedVideoPrompt);
  const revisedClip=clip.replace('video','revised');
  videoRun.state.videoUrl=revisedClip;
  assert.equal((await restoredVideo.verifyGeneration({timeoutMs:0})).url,revisedClip);
  assert.equal(restoredVideo.videoVersions.length,2);
  assert.equal(restoredVideo.videoVersions[0].videoPrompt,videoTask.video.prompt);
  for (let round=2;round<=3;round++) {
    const current=videoRun.state.videoUrl;
    assert.equal((await restoredVideo.reviewAndAdvance({url:current,passed:false,score:91-round,
      reason:'整体效果仍有差异',prompt:{prompt:videoTask.prompt,videoPrompt:revisedVideoPrompt+round}})).ok,true);
    videoRun.state.videoUrl=clip.replace('video','round'+round);
    await restoredVideo.verifyGeneration({timeoutMs:0});
  }
  const selection=await restoredVideo.reviewAndAdvance({url:videoRun.state.videoUrl,passed:false,score:87,reason:'整体退步'});
  assert.equal(selection.selectionRequired,true);
  assert.equal(selection.versions.length,4);
  assert.equal(videoRun.state.generateClicks,4);
  await assert.rejects(()=>restoredVideo.selectVideoVersion(revisedClip),/切换/);
  videoRun.state.videoUrl=revisedClip;
  assert.equal((await restoredVideo.selectVideoVersion(revisedClip)).url,revisedClip);
  const revisedChecklist={...checklist,resultUrl:revisedClip};
  assert.equal(videoRun.state.videoPrompt,revisedVideoPrompt);
  videoRun.state.videoPrompt+=' 未经质检的手动修改';
  await assert.rejects(()=>restoredVideo.reviewAndAdvance({url:revisedClip,passed:true,checklist:revisedChecklist}),/不一致/);
  assert.equal(videoRun.state.publishClicks,0);
  videoRun.state.videoPrompt=revisedVideoPrompt;
  assert.deepEqual(await restoredVideo.reviewAndAdvance({url:revisedClip,passed:true,checklist:revisedChecklist}),{detailUrl:page.detail,shortCode:'abc12'});
  assert.equal(videoRun.state.refineClicks,0);
  assert.equal(videoRun.state.post,false);
  assert.equal(videoRun.state.publishClicks,1);
  const publishedVideo=(await saved(videoRun.casePath)).a1Flow;
  assert.equal(publishedVideo.detailVideo,revisedClip);
  assert.equal(publishedVideo.detailTitle,'标题A');
  assert.equal(publishedVideo.expected.topic,'自由的飞翔');
  await assert.rejects(()=>restoredVideo.publish(revisedClip),/详情已核验/);
  videoRun.state.url=page.draft;
  const begun=await restoredVideo.beginPublishedRevision({reason:'用户要求改进前飞动作'});
  assert.equal(begun.previousDetailUrl,page.detail);
  const revisionState=(await saved(videoRun.casePath)).a1Flow;
  assert.equal(revisionState.stage,'草稿已绑定');
  assert.equal(revisionState.publishedRevisions[0].snapshot.detailVideo,revisedClip);
  assert.equal(revisionState.rework,undefined);
  await assert.rejects(()=>restoredVideo.beginPublishedRevision({reason:'不得重复开启同一修订'}),/当前阶段/);
  const resumedRevision=await videoRun.resume();
  assert.equal(resumedRevision.stage,'草稿已绑定');
  assert.equal((await resumedRevision.generate({submitOnly:true})).ok,true);
  const updatedClip=clip.replace('video','updated');
  videoRun.state.videoUrl=updatedClip;
  assert.equal((await resumedRevision.verifyGeneration({timeoutMs:0})).url,updatedClip);
  await assert.rejects(()=>resumedRevision.preparePublish(updatedClip),/视频质检/);
  assert.deepEqual(await resumedRevision.reviewAndAdvance({url:updatedClip,passed:true,checklist:{...checklist,resultUrl:updatedClip}}),{detailUrl:page.detail,shortCode:'abc12'});
  const updatedState=(await saved(videoRun.casePath)).a1Flow;
  assert.equal(updatedState.detailVideo,updatedClip);
  assert.equal(updatedState.publishedRevisions[0].snapshot.detailVideo,revisedClip);
  const existingTopicRun=await scenario('existing-topic-duplicate-render',{selectedTopic:true});
  const existingTopicFlow=await existingTopicRun.start();
  const existingTopicImage=await existingTopicFlow.generate();
  await existingTopicFlow.preparePublish(existingTopicImage.url);
  assert.equal(existingTopicRun.state.settingsReads,2);
  assert.equal(existingTopicRun.state.topicClicks,0);
  assert.equal(existingTopicRun.state.regionLabelClicks,0);
  const mismatchedTopicRun=await scenario('existing-topic-mismatched-audience',{selectedTopic:true});
  const mismatchedTopicFlow=await mismatchedTopicRun.start({...task,audience:'情侣'});
  const mismatchedTopicImage=await mismatchedTopicFlow.generate();
  await assert.rejects(()=>mismatchedTopicFlow.preparePublish(mismatchedTopicImage.url),/已有选题.*受众标签/);
  assert.equal(mismatchedTopicRun.state.topicClicks,0);
  assert.equal(mismatchedTopicRun.state.newTopicClicks,0);
  assert.equal(mismatchedTopicRun.state.publishClicks,0);

  const blockedRegion=await scenario('missing-region-option',{blockRegion:true});
  const blockedRegionFlow=await blockedRegion.start();
  const blockedRegionImage=await blockedRegionFlow.generate();
  await assert.rejects(()=>blockedRegionFlow.preparePublish(blockedRegionImage.url),/地区 · 印度/);
  const blockedState=(await saved(blockedRegion.casePath)).a1Flow;
  assert.equal(blockedState.stage,'精绘已尝试');
  assert.equal(blockedState.lastFailure.details.control,'地区 · 印度');
  assert.equal(blockedState.lastFailure.details.settingsButtons,1);
  assert.equal(blockedState.lastFailure.details.actionNotInvoked,true);
  assert.equal(blockedRegion.state.publishClicks,0);
  blockedRegion.state.blockRegion=false;
  const recoveredRegionCover=await blockedRegionFlow.preparePublish(blockedRegionImage.url);
  assert.equal(recoveredRegionCover.url,refined);
  assert.equal(blockedRegion.state.settingsClicks,1);
  assert.equal(blockedRegion.state.refineClicks,1);
  assert.equal(blockedRegion.state.regionLabelClicks,1);
  assert.equal((await saved(blockedRegion.casePath)).a1Flow.lastFailure,null);

  for (const [name,theme] of [['supported','棚拍'],['blank','  '],['unsupported','亲子']]) {
    const mock=await scenario('publish-theme-'+name,{noExistingTopic:true,themeOptions:['黑白摄影','棚拍']});
    mock.state.settings=mock.state.settings.filter(value=>value!=='耍帅');
    const flow=await mock.start({...task,topicMode:'auto',theme});
    const image=await flow.generate();
    if (name==='unsupported') {
      await assert.rejects(()=>flow.preparePublish(image.url),error=>
        error.code==='publish_theme_unsupported' && error.details.options.includes('棚拍'));
      assert.equal(mock.state.publishClicks,0);
      assert.equal(mock.state.refineClicks,1);
    } else {
      assert.equal((await flow.preparePublish(image.url)).url,refined);
      assert.equal(mock.state.settings.includes('棚拍'),name==='supported');
    }
  }

  const lowQuality=await scenario('video-sd',{video:true,wrongVideoQuality:true});
  const lowQualityFlow=await lowQuality.start(videoTask);
  assert.equal((await lowQualityFlow.generate()).ok,false);
  assert.equal(lowQuality.state.generateClicks,0);
});
