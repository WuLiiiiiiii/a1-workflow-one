import {startA1Flow} from './a1-flow.js';
import {sameCoverResource, waitForState} from './a1-ui.js';

const uploadedReference=/^https:\/\/a1cdn\.a1\.art\/assets\/form\/animate\//;

export function startA1DanceFlow(options) {
  return startA1Flow({...options,createDanceControls});
}

function createDanceControls({q,click,text,role,trace}) {
  const preview=()=>q.locator('[class*=video_preview_container-]').filter({visible:true});
  const presets=()=>q.locator('[class*=quickSelect-]').filter({visible:true});
  const tools=()=>preview().locator('[class*=video_switch_wrapper-] [class*=video_change-]');
  const openDance=()=>role('button','动作模仿').filter({visible:true});
  const upload=()=>text('上传视频').filter({visible:true});
  const closePresets=()=>click(()=>role('heading','预览滤镜'));
  const reference=async()=>{
    const clips=await preview().locator('video').evaluateAll(nodes=>nodes.map(video=>({
      url:video.currentSrc || video.getAttribute('src') || '',
      durationSeconds:video.duration, ready:video.readyState>=1 && !video.error,
      label:video.parentElement.querySelector('[class*=video_duration-]')?.textContent?.trim(),
    })));
    if (clips.length>1) throw Error('无法唯一核对动作参考视频');
    return clips[0];
  };
  const expectedLabel=seconds=>`00:${String(seconds).padStart(2,'0')}:00`;
  const matchesDuration=(clip,seconds,all)=>Number.isFinite(clip?.durationSeconds) &&
    Math.round(clip.durationSeconds)===seconds &&
    (all ? /^\d{2}:\d{2}:\d{2}$/.test(clip.label) : clip.label===expectedLabel(seconds));
  const matchesUpload=({file,durationSeconds,mode},saved,current)=>saved?.file===file &&
    saved.durationSeconds===durationSeconds && (mode!=='all' || saved.mode==='all') &&
    current?.ready && uploadedReference.test(current.url) && uploadedReference.test(saved.url) &&
    sameCoverResource(current.url,saved.url) && matchesDuration(current,durationSeconds,saved.mode==='all');

  async function verify(settings,saved) {
    const current=await reference();
    if (!matchesUpload(settings,saved,current)) throw Error('动作参考视频或片段时长与本次任务不符');
    return current;
  }

  async function configure(settings,saved,save) {
    const {file,durationSeconds,mode}=settings;
    let current=await reference();
    if (!current?.url && !await upload().isVisible()) {
      await click(openDance);
      ({current}=await waitForState('upload',{timeoutMs:6000,trace,probe:async()=>{
        const current=await reference();
        return {ok:!!current?.url || await upload().isVisible(),current};
      }}));
    }
    if (matchesUpload(settings,saved,current)) {
      if (await presets().isVisible()) await closePresets();
      return;
    }
    if (current?.url && await presets().isVisible()) await closePresets();
    const target=current?.url ? ()=>tools().first().filter({visible:true}) : upload;
    if (current?.url && await tools().count()!==2) throw Error('未找到动作参考视频的更换控件');
    const before=current?.url;
    await save(null);
    const chooser=q.waitForEvent('filechooser',{timeout:10000});
    chooser.catch(()=>{});
    await click(target);
    await (await chooser).setFiles([file]);
    ({current}=await waitForState('upload',{timeoutMs:20000,trace,probe:async()=>{
      const current=await reference();
      return {ok:!!current?.ready && !!current.url && (!before || !sameCoverResource(current.url,before)),current};
    }}));
    if (!await presets().isVisible()) {
      if (await tools().count()!==2) throw Error('未找到动作参考视频的裁切控件');
      await click(()=>tools().nth(1).filter({visible:true}));
    }
    await presets().waitFor({state:'visible',timeout:6000});
    const preset=()=>presets().getByText(`${durationSeconds}s`,{exact:true}).filter({visible:true});
    const all=mode==='all' || !await preset().isVisible();
    await click(all ? ()=>presets().getByText('All',{exact:true}).filter({visible:true}) : preset);
    await closePresets();
    ({current}=await waitForState('upload',{timeoutMs:45000,trace,probe:async()=>{
      const current=await reference();
      return {ok:!!current?.ready && uploadedReference.test(current.url) &&
        (!before || !sameCoverResource(current.url,before)) && matchesDuration(current,durationSeconds,all),current};
    }}));
    await save({file,durationSeconds,mode:all ? 'all' : 'preset',url:current.url});
  }

  return {configure,verify};
}
