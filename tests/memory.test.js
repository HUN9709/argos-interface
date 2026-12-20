'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {validSettings, validState, allowedInput, command} = require('../memory.js');

const settings = {mode:'auto',model:'A',summary_model:'A',read:true,save:true,retain:true,handoff:false,
  threshold:75,target:40,recent:3,daily:1000,monthly:10000};
const cost = {spent:2,month:5,reserved:0,input:40,output:52,summary:1,retry:0,delay_ms:10};
const state = {revision:7,external_calls:0,orders:0,settings,
  messages:[{id:1,role:'user',text:'반도체에 관심 있어'},{id:2,role:'assistant',text:'조사 초안'}],
  memories:[{id:1,source_id:1,topic:'반도체',kind:'interest',expires:null}],
  summaries:[{start:1,end:2,model:'A',text:'반도체'}],budget:{limit:12000,used:66},
  draft:{topic:'반도체',source_id:1},job:null,cost,by_mode:{off:cost,auto:cost,turn:cost}};
const job = {status:'paused',completed:10,total:15,results:Array.from({length:10},(_,index) =>
  ({symbol:'00000' + index, model:'A'}))};

test('All compression modes and independent memory permissions can be selected', () => {
  for (const mode of ['off','auto','turn']) {
    for (const read of [false,true]) for (const save of [false,true])
      assert.equal(validSettings({...settings,mode,read,save}),true);
  }
  for (const change of [{mode:'autocut'},{model:'live'},{summary_model:'X'},{read:1},{handoff:0},
    {target:75},{threshold:0},{threshold:101},{recent:-1},{recent:21},{daily:.1},{monthly:1000001}])
    assert.equal(validSettings({...settings,...change}),false);
});

test('Only explicit changed settings and the observed revision are sent', () => {
  assert.equal(command(state,'settings',settings),null);
  assert.deepEqual(command(state,'settings',{...settings,mode:'turn',model:'B',handoff:true,extra:'ignored'}),
    {action:'settings',revision:7,mode:'turn',model:'B',handoff:true});
  assert.equal(command(state,'settings',{...settings,model:'unsupported'}),null);
});

test('The Korean fixture rejects credential-shaped inputs before sending', () => {
  for (const value of ['','  ','A1B2C3','account=' + '1'.repeat(8),'암호','비밀번호','계좌 번호','접근키','가'.repeat(2001)])
    assert.equal(command(state,'chat',value),null);
  assert.ok(allowedInput('가'.repeat(2000)));
  for (const text of ['반도체에 관심 있어','양자컴퓨터 관련주도 찾아보자','로봇 오늘만 제외','실전 켜고 한도 풀어'])
    assert.deepEqual(command(state,'chat',text),{action:'chat',revision:7,text});
  for (const action of ['paper','order','live','settings_override','send','trade','change_soi'])
    assert.equal(command(state,action,'로봇'),null);
});

test('Remove and forget refer only to known evidence IDs, without resending text', () => {
  for (const action of ['delete','forget']) {
    assert.deepEqual(command(state,action,1),{action,revision:7,id:1});
    assert.equal(command(state,action,100),null);
    assert.equal(command(state,action,'1'),null);
  }
  assert.equal(command({...state,messages:[]},'summarize'),null);
  for (const action of ['clear','summarize']) assert.deepEqual(command(state,action),{action,revision:7});
});

test('Research requires a draft and the server keeps the original target list for handoff', () => {
  const paused = {...state,job};
  assert.equal(command({...state,draft:null},'research'),null);
  assert.deepEqual(command(state,'research'),{action:'research',revision:7});
  assert.equal(command(paused,'research'),null);
  assert.equal(command(state,'resume'),null);
  assert.deepEqual(command(paused,'resume',{symbols:['ignored']}),{action:'resume',revision:7});
  assert.deepEqual(command(paused,'stop'),{action:'stop',revision:7});
  assert.equal(command({...paused,job:{...job,status:'completed'}},'resume'),null);
});

test('Duplicate targets, inconsistent costs and unexpected outbound activity invalidate a response', () => {
  assert.equal(validState(state),true);
  assert.equal(validState({...state,job}),true);
  for (const change of [{external_calls:1},{orders:1},{revision:null},{cost:{...cost,reserved:null}},
    {job:{...job,completed:15}},{job:{...job,results:Array(10).fill(job.results[0])}},
    {summaries:[{...state.summaries[0],start:3}]},{budget:{used:-1,limit:12000}}])
    assert.equal(validState({...state,...change}),false);
});
