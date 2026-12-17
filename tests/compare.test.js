'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../compare.js');

const config = {provider:'openai', mode:'sequential', weight:30};
const at = '2026-12-17T10:00:00+09:00';
const later = '2026-12-17T10:00:01+09:00';
const symbol = '005930';
const event = {event_id:'plant', symbol, occurred:at, collected:at, available:at};
const primary = {event_id:'plant', symbol, status:'ok', score:-0.8,
  eligible:true, available_at:at, candidate_expires_at:later};
const shadow = {...primary, score:0.35};
const row = {primary, shadow, symbol, status:'filled', side:'buy', qty:10, price:90100,
  review:{passed:true}, proposal:{intent:'target',target_bps:1000}, filled_at:later};
const events = [{...event, evidence:[event]}];
const frame = {at, events, rows:[row], candidates:[symbol]};

test('Model comparison sends only a versioned local command and explicit recipe options', () => {
  const dirty = {...config, api_key:'dummy', side:'buy', model:'extra', size:500};
  assert.deepEqual(C.command('preview', 2, dirty, 'normal'),
    {...config, action:'preview',version:2,scenario:'normal'});
  for (const action of ['buy', 'sell', 'live', 'paper', 'retry', 'unknown']) {
    assert.throws(() => C.command(action, 2, config, 'normal'));
  }
});

test('Fault scenarios can be previewed but not applied', () => {
  for (const scenario of ['timeout','invalid','expired','mismatch']) {
    assert.equal(C.command('preview', 2, config, scenario).scenario, scenario);
    assert.throws(() => C.command('apply', 2, config, scenario));
  }
  assert.equal(C.command('rollback', 2, config, 'normal').version, 2);
  assert.throws(() => C.command('apply', -1, config, 'normal'));
});

test('Provider and policy allowlists preserve weight bounds and reject invalid combinations', () => {
  for (const weight of [0,100]) {
    assert.equal(C.command('apply', 1, {...config, weight}, 'normal').weight, weight);
  }
  for (const patch of [{weight:101},{weight:10.5},{weight:-1},{weight:'30'},{weight:NaN},
    {provider:'unknown'},{provider:'toString'},{mode:'unknown'}]) {
    assert.throws(() => C.command('apply', 1, {...config, ...patch}, 'normal'));
  }
  assert.ok(C.same(config, {...config}));
  for (const patch of [{provider:'anthropic'},{weight:20},{mode:'weighted'}]) {
    assert.ok(!C.same(config, {...config,...patch}));
  }
  assert.equal(C.describe({...config,provider:'anthropic',mode:'weighted'}), 'Claude · 가중 조율 · 선정 30%');
});

test('Score display distinguishes abstention from zero and reports signed values', () => {
  assert.equal(C.score(0), '0.00');
  assert.equal(C.score(-0.8), '-0.80');
  assert.equal(C.score(0.18), '+0.18');
  assert.equal(C.score(0.32), '+0.32');
  for (const invalid of [NaN, Infinity, 1.01, '0.2', null, undefined]) assert.equal(C.score(invalid), '—');
});

test('Expired and missing inputs cannot present active candidate status', () => {
  assert.equal(C.signalLabel(primary, at), '후보');
  assert.equal(C.signalLabel(primary, later), '후보 만료');
  assert.equal(C.signalLabel({...primary,current:false}, at), '후보 만료');
  assert.equal(C.signalLabel({...primary,eligible:false}, at), '미선정');
  assert.equal(C.signalLabel({...primary,status:'abstain'}, at), '판단 보류');
  assert.equal(C.signalLabel(null, at), '입력 없음');
  assert.equal(C.idea(null), '제안 없음');
  assert.equal(C.idea({intent:'target',target_bps:0}), '목표 0%');
  assert.equal(C.idea({intent:'keep'}), '유지');
});

test('Both signals must refer to the same visible event and symbol', () => {
  assert.ok(C.validFrame(frame));
  for (const patch of [{symbol:'000660'},{event_id:'other'},{available_at:later},{score:4}]) {
    assert.ok(!C.validFrame({...frame, rows:[{...row, shadow:{...shadow,...patch}}]}));
  }
  for (const patch of [{event_id:'other'},{symbol:'000660'},{collected:later},{available:later}]) {
    assert.ok(!C.validFrame({...frame, events:[{...event, evidence:[{...event,...patch}]}]}));
  }
});

test('A shadow signal, a hold, a failed review or a same-time print cannot back a buy', () => {
  for (const patch of [{primary:null},{primary:{...primary,current:false}},{shadow:{...shadow,order_id:'bad'}},
    {proposal:{intent:'keep'}},{proposal:{intent:'target',target_bps:0}},
    {review:{passed:false}},{filled_at:at},{qty:0}]) {
    assert.ok(!C.validFrame({...frame, rows:[{...row,...patch}]}));
  }
  assert.ok(!C.validFrame({...frame,candidates:[]}));
  assert.ok(!C.validFrame({...frame,blocked:true}));
  assert.ok(C.validFrame({...frame,rows:[{...row,primary:null,shadow:null,status:'held'}]}));
});
