import assert from 'node:assert/strict';
import {createA1Inputs} from '../a1-inputs.js';

function fixture(labels, {images=[], persisted={}, extraOption=false, reorderOnRead=false, hoverHistory=false, familyLabels=['Group']}={}) {
  const state={rows:labels.map((label,index)=>({label,image:images[index] ?? false})),selected:[],clicks:[],menu:null};
  const locator=(read, click=async()=>{})=>({
    filter(){return this;}, count:async()=>read().length,
    evaluate:async fn=>fn(read()[0]),
    evaluateAll:async(fn,arg)=>fn(read(),arg),
    innerText:async()=>read()[0].textContent,
    click,
    nth(index){return locator(()=>[read()[index]],click);},
  });
  const groupAt=index=>({locator:selector=>{
    if(selector==='.label-lczq' || selector==='.trigger-FAT9 .suffix-pqmK') return locator(()=>[{textContent:state.rows[index].label}],async()=>{
      assert.equal(state.historyOpen ?? false,false,'历史面板挡住了角色下拉菜单');
      state.menu=index;
      state.clicks.push('menu');
    });
    if(selector==='img') return locator(()=>state.rows[index].image?[{src:state.rows[index].label}]:[]);
    return locator(()=>selector==='.picture_change-HMBu' && !state.rows[index].image?[]:[{selector}],async()=>{state.selected.push([state.rows[index].label,selector]);});
  }});
  const q={
    getByPlaceholder:()=>locator(()=>[{}],async()=>{}),
    locator:()=>({filter(){return this;},nth:groupAt,evaluateAll:async fn=>{
      const result=fn(state.rows.map(row=>({querySelectorAll:()=>row.label===null?[]:[{textContent:row.label}],
        querySelector:()=>row.image?{}:null})));
      if(reorderOnRead){state.rows.reverse();reorderOnRead=false;}
      return result;
    }}),
    getByText:pattern=>{
      const labels=['Man','Woman','Baby',...familyLabels,'Man 2','Woman 2','Person','Grandma'].filter(label=>pattern.test(label));
      const entries=()=>state.menu===null?[]:[...(extraOption?[{label:labels[0],inside:true}]:[]),...labels.map(label=>({label,inside:false}))];
      const options=locator(()=>entries().map(entry=>({textContent:entry.label,closest:()=>entry.inside?{}:null})));
      options.nth=index=>locator(()=>[{getBoundingClientRect:()=>({top:200,height:24})}],async()=>{
        const chosen=entries()[index];assert.equal(chosen.inside,false);
        state.rows[state.menu].label=chosen.label;state.menu=null;state.clicks.push(chosen.label);
        if (hoverHistory) state.historyOpen=true;
      });
      return options;
    },
  };
  const trace=[];
  const movePointer=hoverHistory ? async ([x,y])=>{
    assert.ok(x<40,'指针移到菜单左侧');
    assert.equal(y,212,'横移期间保持当前高度');
    state.historyOpen=false;
    state.clicks.push('横移');
  } : undefined;
  return {state,trace,adapter:createA1Inputs({q,click:async factory=>(await factory()).click(),
    getMovePointer:async()=>movePointer,trace:async e=>trace.push(e),getUploadRecord:name=>persisted[name]})};
}

// 页面顺序与任务顺序相反，仍上传到正确角色；每次查询重新解析当前顺序。
const swapped=fixture(['Woman','Man']);
assert.deepEqual(await swapped.adapter.configure(['man','woman']),['woman','man']);
assert.equal(swapped.state.clicks.length,0);
await (await swapped.adapter.upload('man')).click();
swapped.state.rows.reverse();
await (await swapped.adapter.upload('woman')).click();
assert.deepEqual(swapped.state.selected.map(([label])=>label),['Man','Woman']);

// 真实下拉菜单支持大小写/编号，忽略上传卡片内同名文字。
const rename=fixture(['Image','图片'],{extraOption:true});
await rename.adapter.configure(['man','woman2']);
assert.deepEqual(await rename.adapter.names(['woman2','man']),['man','woman2']);
assert.deepEqual(rename.state.clicks,['menu','Man','menu','Woman 2']);

const blockedByHistory=fixture(['Image','图片'],{hoverHistory:true});
assert.deepEqual(await blockedByHistory.adapter.configure(['man','woman']),['man','woman']);
assert.deepEqual(blockedByHistory.state.clicks,['menu','Man','横移','menu','Woman']);

// 同类人物使用页面实际存在的语义标签，老年与青年不按位置混绑。
const family=fixture(['Image','Woman']);
await family.adapter.configure(['grandma','woman']);
assert.deepEqual(await family.adapter.names(['grandma','woman']),['grandma','woman']);

for (const familyLabels of [['Family'],['Group'],['Group','Family']]) {
  const group=fixture(['Image'],{familyLabels});
  const label=familyLabels.includes('Family') ? 'Family' : 'Group';
  assert.deepEqual(await group.adapter.configure(['group']),['group']);
  await (await group.adapter.upload('group')).click();
  assert.deepEqual(group.state.clicks,['menu',label]);
  assert.equal(group.state.selected[0][0],label);
}
const alreadyFamily=fixture(['Family'],{images:[true]});
assert.deepEqual(await alreadyFamily.adapter.configure(['group']),['group']);
assert.deepEqual(alreadyFamily.state.clicks,[]);

// 有图/已有记录的未知槽位不得重新命名；重复角色、缺标签不得生成错误映射。
for(const f of [fixture(['Man','Man']),fixture([null]),fixture(['Image'],{images:[true]}),fixture(['Image'],{persisted:{image:{file:'known'}}})]) {
  await assert.rejects(()=>f.adapter.configure(f.state.rows.length===2?['man','woman']:['man']),e=>e.code==='input_binding_invalid');
  assert.equal(f.state.clicks.length,0);
}
const stale=fixture(['Man','Woman'],{reorderOnRead:true});
await assert.rejects(()=>stale.adapter.upload('man'),/重排/);
assert.equal(stale.state.selected.length,0);

// 已上传卡片使用实际“替换图片”入口；错误命名不会覆盖旧图。
const replace=fixture(['Man'],{images:[true]});
await (await replace.adapter.upload('man')).click();
assert.equal(replace.state.selected[0][1],'.picture_change-HMBu');
console.log('PASS input adapter: role order, dropdown, numbered role, duplicate labels, uploaded identity, stale binding, replace control');
