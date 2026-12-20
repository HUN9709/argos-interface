'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {validState, validReport, command, bySymbol, ms, won} = require('../operations.js');

const html = readFileSync(join(__dirname,'..','index.html'),'utf8');
const run_id = 'a'.repeat(32);
const source = 'normal', started = '2026-12-18T09:00:00+09:00';
const row = {symbol:'005930',decision_id:'b'.repeat(32),occurred:started,deadline:started,
  cutoff_seq:1,price:92000,action:'buy',intent:'INCREASE_TO',valid:true,approved:2,requested:4,reason:'한도'};
const evaluation = {run_id,source,version:'observation.v1',strategy:'price-volume.5m.v1',
  account:{cash:1000,available:990,reserved:10,positions:{}},unobserved:[],external_requests:0,
  rows:[row],scheduled:1,valid:1,deferred:0,approved:1};
const report = {run_id,source,started,complete:true,evaluation,assessment:{reason:'합성'},
  rehearsal:null,order_enabled:false,external_requests:0};
const state = {revision:3,order_enabled:false,lock_reason:'차단',message:'',error:'',events:[],
  active:'idle',busy:false,recent:[{run_id,source,started}],report};

test('Every integrated navigation target resolves once and the paper tab remains the only default', () => {
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  const tabs = [...html.matchAll(/id="show-(\w+)" aria-pressed="(\w+)" aria-controls="([^"]+)"/g)];
  assert.equal(tabs.length,11);
  assert.deepEqual(tabs.filter(m => m[2] === 'true').map(m=>m[1]),['paper']);
  for (const tab of tabs) assert.ok(ids.includes(tab[3]),tab[3]);
  for (const [,target] of html.matchAll(/data-go="(\w+)"/g)) assert.ok(ids.includes('show-' + target));
});

test('Only settings offers native key management and the historical connection test', () => {
  const settings = html.split('id="settings-view"')[1].split('</main>')[0];
  const feed = html.split('id="feed-view"')[1].split('</main>')[0];
  for (const name of ['paste','cancel-paste','register','remove','key','fetch']) {
    assert.ok(settings.includes('id="feed-' + name + '"'));
    assert.ok(!feed.includes('id="feed-' + name + '"'));
  }
  assert.match(feed,/id="feed-settings" data-go="settings"/);
  assert.doesNotMatch(settings,/<input|textarea|contenteditable|data-action/);
  assert.match(settings,/실전 계좌.*잠금/);
});

test('An unsafe state, cross-run record or unexpected approval cannot drive the view', () => {
  assert.equal(validState(state),true);
  assert.equal(validState({...state,report:null}),true);
  for (const unsafe of [{order_enabled:true},{revision:-1},{active:'send'},{recent:[{run_id:'../'}]}])
    assert.equal(validState({...state,...unsafe}),false);
  for (const change of [{run_id:'c'.repeat(32)},{order_enabled:true},{external_requests:1}])
    assert.equal(validReport({...report,...change}),false);
  for (const change of [{external_requests:2},{version:'old'},{deferred:2},{scheduled:3},{approved:0},
    {rows:[{...row,action:'keep'}]},{rows:[{...row,approved:5}]},{rows:[{...row,decision_id:'x'}]}])
    assert.equal(validReport({...report,evaluation:{...evaluation,...change}}),false);
});

test('Rehearsal requires a locked local account and a judgment from this run', () => {
  const rehearsal = {scenario:'normal',environment:'local',external_requests:0,locked:true,events:[],
    decision_id:row.decision_id,reconciled:true,qty:2,filled:2,cash:500,reserved:50,available:450,
    fees:2,taxes:0,fill_ids:['F1','F2']};
  assert.equal(validReport({...report,rehearsal}),true);
  for (const change of [{locked:false},{environment:'kiwoom-mock'},{external_requests:1},{filled:3},
    {decision_id:'d'.repeat(32)},{available:500}])
    assert.equal(validReport({...report,rehearsal:{...rehearsal,...change}}),false);
});

test('A rehearsal takes a fresh local scenario and never resubmits a stored decision', () => {
  for (const scenario of ['normal','reject','unknown','blocked'])
    assert.deepEqual(command(state,'rehearse',scenario),{action:'rehearse',revision:3,scenario});
  assert.deepEqual(command(state,'demo','gap'),{action:'demo',revision:3,scenario:'gap'});
  assert.deepEqual(command(state,'verify','ignored'),{action:'verify',revision:3,run_id});
  assert.deepEqual(command(state,'inspect',run_id),{action:'inspect',revision:3,run_id});
  assert.equal(command(state,'inspect','../'),null);
  assert.equal(command({...state,report:{...report,complete:false}},'verify'),null);
  for (const action of ['live','buy','submit','amend','cancel','stream','rehearse','stop'])
    assert.equal(command(state,action,row.decision_id),null);
});

test('Kiwoom fixture can only use a fresh local case and never select a destination', () => {
  assert.deepEqual(command(state,'kiwoom_fixture','normal'), {action:'kiwoom_fixture',scenario:'normal',revision:3});
  for (const unsafe of [run_id, 'live', 'http://localhost', {scenario:'normal',run_id}])
    assert.equal(command(state,'kiwoom_fixture',unsafe),null);
  assert.equal(command({...state,order_enabled:true},'kiwoom_fixture','normal'),null);
  assert.equal(validState({...state,busy:true,active:'kiwoom_fixture'}),true);
});

test('Watchdog and dataset controls are visible only in their assigned panels', () => {
  const dashboard = html.split('id="dashboard-view"')[1].split('</main>')[0];
  const observe = html.split('id="observation-view"')[1].split('</main>')[0];
  for (const el of ['dash-guard','dash-snapshot','dash-resources','dash-alerts']) {
    assert.ok(dashboard.includes('id="' + el + '"'));
    assert.ok(!observe.includes('id="' + el + '"'));
  }
  for (const el of ['obs-kiwoom_fixture','obs-dataset','obs-download'])
    assert.ok(observe.includes('id="' + el + '" disabled'));
});

test('Stop remains available when busy and no other command is admitted', () => {
  for (const active of ['watch','demo','rehearse','kiwoom_fixture','inspect','verify']) {
    const busy = {...state,busy:true,active};
    assert.deepEqual(command(busy,'stop'),{action:'stop',revision:3});
    for (const action of ['demo','rehearse','kiwoom_fixture','inspect','verify']) assert.equal(command(busy,action,'normal'),null);
  }
});

test('A missing quote, receipt time or hypothetical return never becomes a zero measurement', () => {
  const missed = {...row,occurred:'2026-12-18T09:05:00+09:00',action:'defer',price:null};
  const rows = [missed,row,{...row,symbol:'000660'}];
  assert.deepEqual(bySymbol(rows,row.symbol),[row,missed]);
  assert.deepEqual(bySymbol(rows,row.symbol,'defer'),[missed]);
  assert.equal(rows[0],missed);
  assert.equal(ms(null),'미측정');
  assert.equal(ms(0),'0 ms');
  assert.equal(won(null),'—');
  assert.equal(won(0),'0원');
});
