import assert from 'node:assert/strict';
import {validateVideoReferencePlan,validateVideoReview,readPublishValues} from '../a1-video-review.js';

const task={reference:'/reference.mp4',durationSeconds:6};
const plan={...task,
  firstFrame:[{id:'composition',expected:'数字正面横排，主体俯身点火',critical:true}],
  beats:[{id:'ignite',start:0,end:1,expected:'点火后放下火把',critical:true},
    {id:'reveal',start:4,end:6,expected:'旧年碎落后出现新年',critical:true}],
  checks:[{id:'identity',expected:'保留输入人物与服装',critical:true},
    {id:'sparks',expected:'火星大小',critical:false}]};
const result='https://a1cdn.a1.art/assets/images/result.mp4';
const review={referenceEvidence:'参考视频0、1、4、6秒抽帧已查看',resultEvidence:'本次成片0、1、4、6秒抽帧已查看',
  resultUrl:result,tailEvidence:'实际尾帧保留完整的新年数字。',
  firstFrame:[{id:'composition',status:'pass',evidence:'0秒数字横排，人物俯身'}],
  beats:[{id:'ignite',status:'pass',evidence:'0.7秒点火后火把留在地面'},
    {id:'reveal',status:'pass',evidence:'4.5秒旧年倒塌，5.2秒新年升起'}],
  checks:[{id:'identity',status:'pass',evidence:'脸与原衣服全程一致'},
    {id:'sparks',status:'minor',evidence:'火星略小，不影响动作与主题'}]};
const validate=(plan,review)=>validateVideoReview(plan,review,task,result);
assert.equal(validate(plan,review).passed,true);
assert.throws(()=>validateVideoReferencePlan({...plan,durationSeconds:10},task),/目标秒数/);
assert.throws(()=>validateVideoReferencePlan({...plan,beats:[{...plan.beats[0],end:7}]},task),/时间段/);
assert.throws(()=>validateVideoReferencePlan({...plan,beats:[plan.beats[0]]},task),/尾段核心验收项/);
assert.throws(()=>validate(plan,{...review,firstFrame:[]}),/缺少/);
assert.throws(()=>validate(plan,{...review,referenceEvidence:''}),/证据/);
assert.throws(()=>validate(plan,{...review,beats:[review.beats[0],review.beats[0]]}),/重复/);
for (const status of ['fail','minor','na']) {
  const failed=structuredClone(review);failed.firstFrame[0].status=status;
  assert.equal(validate(plan,failed).passed,false,'核心首帧项不允许以轻微或不适用代替通过');
}
const wrongMotion=structuredClone(review);wrongMotion.beats[1].status='fail';
assert.match(validate(plan,wrongMotion).issues[0],/reveal/);
const continuityPlan=structuredClone(plan);
Object.assign(continuityPlan.beats[1],{rejectWhen:'旧年未倒塌便出现新年',continuous:true});
assert.throws(()=>validate(continuityPlan,review),/连续看片的起止时间/);
const pendingReview=structuredClone(review);
Object.assign(pendingReview.beats[1],{status:'pending',evidence:'只有代表帧，无法确认倒塌和升起的先后'});
assert.deepEqual(validate(continuityPlan,pendingReview),{
  passed:false,issues:['beats.reveal: 只有代表帧，无法确认倒塌和升起的先后'],
});
const continuityReview=structuredClone(review);
Object.assign(continuityReview.beats[1],{observedStart:4.3,observedEnd:5.4});
assert.equal(validate(continuityPlan,continuityReview).passed,false);
Object.assign(continuityReview.beats[1],{observedStart:0,observedEnd:0.1});
assert.equal(validate(continuityPlan,continuityReview).passed,false);
Object.assign(continuityReview.beats[1],{observedStart:4,observedEnd:6});
assert.equal(validate(continuityPlan,continuityReview).passed,true);
assert.deepEqual(readPublishValues([{innerText:'重复选题\n重复选题',getAttribute:()=>null,
  querySelectorAll:()=>[{getAttribute:()=> '重复选题'}]}]),['重复选题']);
console.log('Video review passed: plan validation, evidence, critical gates, and selected-topic values');
