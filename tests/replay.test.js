'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../replay.js');
const universe = {'005930':'삼성전자', '000660':'SK하이닉스'};

test('Replay settings preserve interest priority, leading zeros and an empty list', () => {
  const query = value => new URL(R.requestPath('risk', 2, value, universe), 'http://localhost');
  const url = query(' 005930 , 000660 ');
  assert.equal(url.pathname, '/replay');
  assert.deepEqual(Object.fromEntries(url.searchParams),
    {scenario:'risk', capacity:'2', interests:'005930,000660'});
  assert.equal(query('').searchParams.get('interests'), '');
  for (const value of ['005930,005930', '005930,', '005930&capacity=1', '000001', '5930']) {
    assert.throws(() => query(value));
  }
});

test('Unchanged, zero target, positive target and missing proposals remain distinct', () => {
  assert.equal(R.proposal({intent:'keep', target_bps:null}), '유지');
  assert.equal(R.proposal({intent:'target', target_bps:0}), '목표 0%');
  assert.equal(R.proposal({intent:'target', target_bps:1000}), '목표 10%');
  assert.equal(R.proposal({intent:'missing', target_bps:null}), '제안 누락');
  assert.equal(R.proposal({intent:'target', target_bps:null}), '제안 누락');
});

test('Decision status never assumes an execution from a target', () => {
  const row = {intent:'target', target_bps:0, side:'sell', qty:3};
  assert.equal(R.outcome({...row, status:'blocked'}), '주문 차단');
  assert.equal(R.outcome({...row, status:'unfilled'}), '미체결');
  assert.equal(R.outcome({...row, status:'held'}), '주문 없음');
  assert.equal(R.outcome({...row, status:'filled'}), '매도 3주');
});

test('One-symbol deferral, full stop and recovery have distinct messages', () => {
  const row = {symbol:'005930', ready:false, quality:'시세 지연'};
  const frame = {blocked:false, rows:[row]};
  assert.deepEqual(R.issues(frame, universe), ['삼성전자 진입 보류 · 시세 지연']);
  assert.deepEqual(R.issues({...frame, blocked:true, reason:'재대조 필요'}, universe),
    ['전체 신규 주문 차단', '재대조 필요', '삼성전자 진입 보류 · 시세 지연']);
  const recovered = {...row, ready:true, recovered:true};
  assert.deepEqual(R.issues({rows:[recovered]}, universe), ['삼성전자 자료 복구']);
});

const at = '2026-12-17T10:00:00+09:00';
const later = '2026-12-17T10:01:00+09:00';
const bar = {occurred:at, collected:at, available:at, confirmed:true};
const row = {news:[], bars:[bar], status:'held'};

test('Evidence display rejects incomplete bars, late news and inconsistent collection times', () => {
  const frame = {at, rows:[row]};
  assert.ok(R.validFrame(frame));
  for (const patch of [
    {bars:[{...bar, confirmed:false}]},
    {news:[{...bar, collected:later, available:later}]},
    {news:[{...bar, occurred:later}]},
    {bars:[{...bar, available:later}]}
  ]) assert.equal(R.validFrame({at, rows:[{...row, ...patch}]}), false);
  assert.ok(R.validFrame({at:later, rows:[{...row, news:[{...bar, collected:later, available:later}]}]}));
});

test('A fill must follow its decision and cannot coexist with an account block', () => {
  const fill = {...row, status:'filled', side:'buy', qty:3, price:90000, filled_at:later};
  assert.ok(R.validFrame({at, rows:[fill]}));
  assert.equal(R.validFrame({at, rows:[{...fill, filled_at:at}]}), false);
  assert.equal(R.validFrame({at, blocked:true, rows:[fill]}), false);
  assert.equal(R.validFrame({at, rows:[{...fill, price:null}]}), false);
});
