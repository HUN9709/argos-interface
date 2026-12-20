'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {safe,canAdd,extend,settings,goodReport,pct} = require('../research-panels.js');

test('연구 화면에는 주문 권한이 없고 최신 버전이 필요하다',()=>{
  const view={order_enabled:false,busy:false,revision:0,error:''};
  assert.ok(safe(view));
  for(const edit of [{order_enabled:true},{order_enabled:0},{busy:0},{revision:-1},{revision:1.5}])
    assert.ok(!safe({...view,...edit}));
});

test('검토를 끝낸 유효한 뉴스 후보만 초안에 넣는다',()=>{
  const result={eligible:true,symbol:'005930',story_id:'a'.repeat(32),
    available_at:'2026-12-18T09:00:00+09:00',expires_at:'2026-12-18T09:10:00+09:00'};
  const now=Date.parse(result.available_at);
  assert.ok(canAdd(result,now));
  for(const t of [now-1,now+600000,NaN]) assert.ok(!canAdd(result,t));
  for(const edit of [{symbol:'삼성전자'},{eligible:false},{story_id:'0'},{expires_at:''}])
    assert.ok(!canAdd({...result,...edit},now));
});

test('초안의 기존 순서와 20종목 제한을 지킨다',()=>{
  assert.equal(extend('','005930'),'005930');
  assert.equal(extend('000660 005930','000660'),'000660, 005930');
  assert.equal(extend('000660,000660','005930'),null);
  assert.equal(extend('000660;','005930'),null);
  const full=Array.from({length:20},(_,i)=>String(100000+i)).join(',');
  assert.equal(extend(full,'005930'),null);
});

test('장중 기록은 실행 ID 3~32개와 유효한 비용만 허용한다',()=>{
  const ids=['a','b','c'].map(x=>x.repeat(32)), costs=[12,10,20,5];
  assert.deepEqual(settings('archive',ids.join('\n'),costs).run_ids,ids);
  for(const value of [ids.slice(1),[...ids,ids[0]],[...ids,'../'],Array(33).fill(ids[1])])
    assert.equal(settings('archive',value.join(' '),costs),null);
  for(const list of [[0,0,0,0],[51,0,0,0],[1,1,-1,1],[1,1001,1,1],[1,1.5,1,1],[1,NaN,1,1]])
    assert.equal(settings('synthetic','',list),null);
  assert.deepEqual(settings('synthetic',ids.join(','),costs).run_ids,[]);
});

test('외부 요청과 실전 승격이 포함된 실험을 거절하고 결측과 0%를 구분한다',()=>{
  const r={run_id:'c'.repeat(32),external_requests:0,promoted:false,periods:{},config:{},
           results:[{strategy:'trade_q',seed:7,period:'test'}]};
  assert.ok(goodReport(r));
  for(const edit of [{promoted:true},{external_requests:1},{results:[]},{run_id:'bad'}])
    assert.ok(!goodReport({...r,...edit}));
  assert.equal(pct(0),'0%');
  assert.equal(pct(null),'—');
});
