export function sameCoverResource(actual, expected) {
  // 已观察本站仅改查询参数；域名和资源路径仍须相同。
  const a = new URL(actual), b = new URL(expected);
  return a.origin === b.origin && a.pathname === b.pathname;
}

export function createExecutionTrace(tab, append) {
  // append由调用方绑定案例JSONL。此代理复用同一tab，不重新getTab。
  const tracedTab = new Proxy(tab, {get(target, key) {
    if (key === 'getAXState') return async (...args) => {
      const start = Date.now();
      try {
        const result = await target.getAXState(...args);
        await append({event:'ax_complete', at:Date.now(), start});
        return result;
      } catch (error) {
        await append({event:'ax_error', at:Date.now(), start, error:String(error)});
        throw error;
      }
    };
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  }});
  return {tab:tracedTab, mark:async (event, fields={}) => append({...fields,event,at:Date.now()})};
}

// P0-2：此函数直接在只读DOM上下文执行，不引用模块变量。
export function readControl(el) {
  const nonempty = v => v != null && String(v).trim() !== '';
  const attrs = ['aria-checked','aria-selected','data-value','data-state'];
  const rawValue = el.value != null ? String(el.value) : String(el.textContent ?? '').trim();
  const values = [...attrs.map(k=>el.getAttribute(k)), el.value, el.textContent?.trim()];
  const value = values.find(nonempty);
  const style = getComputedStyle(el);
  const aria = el.getAttribute('aria-checked');
  const nestedRadio=el.tagName==='LABEL' ? el.querySelector?.('input[type="radio"]') : null;
  return {value:value == null ? 'unknown' : String(value).trim(), rawValue,
    visible:el.getClientRects().length > 0 && style.display !== 'none' && style.visibility !== 'hidden',
    disabled:el.disabled === true || el.getAttribute('aria-disabled') === 'true' || /(?:^|\s)disabled(?:-|\s|$)/.test(el.className || ''),
    checked:aria != null ? aria === 'true' : nestedRadio ? nestedRadio.checked : typeof el.checked === 'boolean' ? el.checked : null,
    opacity:style.opacity,src:el.currentSrc || el.src || null,
    ready:el.tagName === 'IMG' ? el.complete && el.naturalWidth > 0 : null,
    outerHTML:value == null ? String(el.outerHTML || '').slice(0,500) : null};
}

// 仅作重试间隔；完成条件由每轮probe决定。
const retryInterval = ms => new Promise(resolve=>setTimeout(resolve,ms));
export async function act(locate, {timeoutMs=6000,action='click',args=[],name,retryAfterInvocation=true,waitForReady=false}={}) {
  let locator, lastError, invoked=false;
  const deadline=Date.now()+timeoutMs;
  for (let attempt=0;;attempt++) {
    // locator工厂只产生Locator查询，禁止ElementHandle；每次动作重新调用。
    try {
      locator = await locate();
      const count = await locator.count();
      if (count !== 1) throw Error(`count=${count}`);
      if (!await locator.isVisible()) throw Error('hidden');
      const state = await locator.evaluate(readControl);
      if (state.disabled) throw Error('disabled');
      invoked=true;
      return await locator[action](...args, {timeout:Math.max(1,Math.floor(timeoutMs/2))});
    } catch(error) {
      lastError = String(error);
      // 只对确认未派发的定位失败重试；动作超时可能已生效，禁止盲点第二次。
      if ((!retryAfterInvocation && invoked) || !/count=|hidden|disabled|detached|not attached|stale/i.test(lastError)) break;
      if (!waitForReady && attempt>0) break;
      const delay=waitForReady ? Math.min(250,deadline-Date.now()) : Math.min(100,timeoutMs/2);
      if (delay<=0) break;
      await retryInterval(delay);
    }
  }
  const error = new Error(`locator_ambiguous: ${name || action}; ${lastError}`);
  error.code='locator_ambiguous';
  error.actionNotInvoked=!invoked;
  try {
    error.candidates=await locator?.evaluateAll(elements=>elements.slice(0,10).map(el=>({
      html:String(el.outerHTML||'').slice(0,200),visible:el.getClientRects().length>0,
      disabled:el.disabled===true || el.getAttribute('aria-disabled')==='true' || /(?:^|\s)disabled(?:-|\s|$)/.test(el.className||''),
    }))) ?? [];
  } catch {
    error.candidates=[];
  }
  throw error;
}

export async function pageStateSnapshot(tab, {buttons,queueCount}={}) {
  const safe = async fn => {try{return await fn();}catch{return 'unknown';}};
  return {url:await safe(()=>tab.url()),buttons:buttons ? await safe(buttons) : await safe(async()=>
    (await tab.getAXState({emit:false})).split('\n').filter(s=>/button/.test(s)).slice(0,20)),
    queueCount:queueCount ? await safe(queueCount) : 'unknown'};
}

export async function waitForState(state, {probe,timeoutMs=90000,intervalMs=250,snapshot,trace}={}) {
  if (!['input','upload','generation','refine','publish','detail','topic'].includes(state)) throw Error('未知等待信号');
  if (typeof probe !== 'function') throw Error('缺少客观状态探针');
  const start=Date.now();let observed;
  do {
    try { observed=await probe(); } catch(error) {
      error.snapshot=snapshot ? await snapshot() : {url:'unknown',buttons:'unknown',queueCount:'unknown'};
      await trace?.({event:'wait_probe_error',state,error:String(error),snapshot:error.snapshot});throw error;
    }
    if (observed?.ok === true) return {...observed,waitedMs:Date.now()-start};
    if (Date.now()-start >= timeoutMs) break;
    await retryInterval(Math.min(intervalMs,Math.max(1,timeoutMs-(Date.now()-start))));
  } while (true);
  const error=new Error(state==='upload' ? 'upload_timeout' : `${state}_timeout`);
  error.code=error.message;error.snapshot=snapshot ? await snapshot() : {url:'unknown',buttons:'unknown',queueCount:'unknown'};
  error.observed=observed;error.waitedMs=Date.now()-start;
  await trace?.({event:'wait_timeout',state,waitedMs:error.waitedMs,snapshot:error.snapshot});throw error;
}

export async function waitUploaded(scope, {timeoutMs=90000,trace,snapshot,cdnHosts=['a1cdn.a1.art']}={}) {
  if (!scope?.thumbnail || !scope.generate) throw Error('upload_signal_unbound: 缺少缩略图/生成按钮适配器');
  const result=await waitForState('upload',{timeoutMs,trace,snapshot,probe:async()=>{
    const loc=await scope.thumbnail();
    const imgs=await loc.evaluateAll(elements=>elements.map(el=>({src:el.currentSrc||el.src||'',ready:el.complete===true&&el.naturalWidth>0})));
    const uploaded=imgs.length>0 && imgs.every(x=>{try{return x.ready && /^https?:/.test(x.src) && cdnHosts.includes(new URL(x.src).hostname);}catch{return false;}});
    const button=await (await scope.generate()).evaluate(readControl);
    const queue=scope.queueCount ? await scope.queueCount() : null;
    const queueKnown=typeof queue==='number' && Number.isFinite(queue) && queue>=0;
    return {ok:uploaded && button.visible && !button.disabled && (!queueKnown || queue === 0),queueCount:queueKnown ? queue : null,
      sources:imgs.map(x=>x.src)};
  }});
  const thumbnailSrc=result.sources.map(src=>{const u=new URL(src);return u.origin+'/'+u.pathname.split('/').pop();});
  const evidence={event:'uploaded',uploadedAt:Date.now(),thumbnailSrc,queueCount:result.queueCount,waitedMs:result.waitedMs};
  await trace?.(evidence);return evidence;
}
