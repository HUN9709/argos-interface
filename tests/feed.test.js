'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const {options, command, validState, validReport, filteredBars, precise, connection, suggestion} = require('../feed.js');

const read = file => readFileSync(join(__dirname,'..',file),'utf8');
const symbol = '005930', other = '000660';
const run_id = 'a'.repeat(32);
const started = '2026-12-18T09:00:00+09:00';
const collected = '2026-12-18T09:05:00.350000+09:00';
const sample = {symbols:symbol + ', ' + other, risk:symbol, capacity:2, wait_ms:2000, scenario:'gap'};

function report() {
  const bar = {symbol, occurred:'2026-12-18T09:05:00+09:00', collected,
    available:'2026-12-18T09:05:00.365000+09:00', eligible:true, historical:false, version:1,
    open:90000, high:90300, low:90000, close:90300, volume:12};
  return {
    run_id, source:'gap', started, wait_ms:2000, verified:false,
    plan:{active:[symbol,other], waiting:[], missing:[], reasons:{[symbol]:['held','risk','interest'], [other]:['interest']}},
    stats:{events:30, ticks:22, bars:6, gaps:1, duplicates:1, missing:2, corrections:1, p50_ms:250, p95_ms:350, suggested_wait_ms:365},
    gaps:[{start:'2026-12-18T09:05:50+09:00',end:'2026-12-18T09:08:05+09:00'}],
    bars:[bar,{...bar,symbol:other},{...bar,occurred:started,historical:true,eligible:false,version:2}],
    last_tick:{symbol,price:90300,occurred:collected}
  };
}

function state() {
  return {revision:11, account:'test', environment:'kiwoom-mock', registered:false, can_register:true,
    busy:false,active:'idle',connected:false,message:'대기',error:'',required:[symbol],
    live:{auth:'unknown',subscribed:false,last_tick_at:null,last_delay_ms:null,last_saved_at:null,
      paused_reason:'',order_enabled:false},
    storage:{bytes:0,limit_bytes:2**31,review_days:90,review_due:false,automatic_delete:false},
    recent:[{run_id,source:'gap',started}],report:report()};
}

function checkpoint() {
  const r = report();
  const bar = r.bars[0], occurred = bar.occurred, deadline = '2026-12-18T09:05:02+09:00';
  const span = {symbol,day:'2026-12-18',start:started,occurred,deadline};
  const quality = {received:{count:11,p50_ms:250,p95_ms:350},available:{count:11,p50_ms:265,p95_ms:365},
    confirmation:{count:2,p50_ms:210,p95_ms:365},last_tick_at:collected,last_delay_ms:350,
    observed:3,late:0,late_rate:0,unconfirmed:1,unconfirmed_rate:1/3,suggested_wait_ms:null};
  return {...r,format:'feed.v2',complete:true,last_seq:30,segments:1,last_saved_at:'2026-12-18T09:15:10+09:00',
    stats:{...r.stats,suggested_wait_ms:null},quality:{[symbol]:quality,[other]:{...quality}},
    decisions:[{...span,cutoff_seq:12,eligible:true,reason:'eligible',bar},
      {...span,symbol:other,cutoff_seq:12,eligible:false,reason:'unconfirmed',bar:null}],
    interruptions:[],revisions:[]};
}

test('Only read-only mock market state can drive the panel', () => {
  const s = state();
  assert.equal(validState(s),true);
  assert.equal(validState({...s,report:null,recent:[]}),true);
  for (const invalid of [{environment:'live'},{revision:'11'},{busy:true},{registered:1},
    {account:'../A'}, {account:'1234567890'}, {active:'live'}, {required:['bad']},
    {recent:[{run_id:'../path',source:'normal',started}]}])
    assert.equal(validState({...s,...invalid}),false);
});

test('Saved credentials, authentication, subscription, last tick and checkpoint are independent', () => {
  const s = {...state(),registered:true};
  assert.equal(connection(s).auth,'미확인');
  s.active = 'stream';
  s.busy = true;
  s.live.auth = 'pending';
  assert.equal(connection(s).subscription,'승인 대기');
  s.live.auth = 'failed';
  assert.equal(connection(s).auth,'실패');
  Object.assign(s.live,{auth:'ok',subscribed:true,last_saved_at:started});
  assert.equal(validState(s),true);
  assert.deepEqual(connection(s),{auth:'성공',subscription:'승인',tick:'수신 대기',delay:'미측정',saved:'2026-12-18 09:00:00.000'});
  Object.assign(s.live,{last_tick_at:collected,last_delay_ms:350});
  assert.equal(connection(s).tick,'2026-12-18 09:05:00.350');
  assert.equal(connection(s).delay,'350 ms');
  assert.equal(connection(s).saved,'2026-12-18 09:00:00.000');
  s.live.subscribed = false;
  s.live.paused_reason = '연결 단절';
  assert.equal(validState(s),true);
  assert.equal(connection(s).subscription,'승인 대기');
});

test('Do not drive controls with an unlocked gateway, invalid status or unsafe storage contract', () => {
  const s = state();
  for (const value of [{order_enabled:true},{auth:'enabled'},{subscribed:1},{last_tick_at:'09:05'},
    {last_delay_ms:-1},{last_saved_at:'2026'},{paused_reason:3}])
    assert.equal(validState({...s,live:{...s.live,...value}}),false);
  for (const value of [{automatic_delete:true},{limit_bytes:0},{bytes:-1},{review_days:0}])
    assert.equal(validState({...s,storage:{...s.storage,...value}}),false);
});

test('A v2 record keeps the frozen bar, cutoff and reason separate from a later correction', () => {
  const r = checkpoint();
  const d = r.decisions[0];
  r.revisions.push({symbol,seq:17,version:2,available:d.deadline,occurred:d.occurred,
    affected:[d.occurred],after_deadline:true,reason:'correction_mismatch'});
  assert.equal(validReport(r),true);
  assert.equal(filteredBars(r.decisions,symbol,'eligible')[0].bar.version,1);
  assert.equal(filteredBars(r.decisions,other,'excluded')[0].bar,null);
  for (const value of [{cutoff_seq:31},{cutoff_seq:-1},{bar:null},{bar:{...d.bar,symbol:other}},
    {deadline:started},{eligible:false},{reason:'after_cutoff'}])
    assert.equal(validReport({...r,decisions:[{...d,...value}]}),false);
  r.revisions[0].seq = 31;
  assert.equal(validReport(r),false);
});

test('Before cutoff, a stop is recorded separately and cannot invent an eligible decision', () => {
  const r = checkpoint();
  r.interruptions = [{...r.decisions[0],reason:'stopped',seq:30,available:collected}];
  r.decisions = [];
  assert.equal(validReport(r),true);
  assert.deepEqual(filteredBars(r.decisions,symbol,'all'),[]);
  r.interruptions[0].reason = 'eligible';
  assert.equal(validReport(r),false);
});

test('Empty latency samples and undefined rates stay unmeasured, malformed records are rejected', () => {
  const r = checkpoint(), q = r.quality[symbol];
  Object.assign(q,{last_tick_at:null,last_delay_ms:null,observed:0,unconfirmed:0,unconfirmed_rate:null,late_rate:null});
  for (const kind of ['received','available','confirmation']) q[kind] = {count:0,p50_ms:null,p95_ms:null};
  assert.equal(validReport(r),true);
  for (const value of [{late_rate:0},{unconfirmed_rate:1.1},{late:1},{confirmation:{count:0,p50_ms:0,p95_ms:0}},
    {received:{count:1,p50_ms:null,p95_ms:0}},{available:{count:1,p50_ms:-1,p95_ms:1}}])
    assert.equal(validReport({...r,quality:{...r.quality,[symbol]:{...q,...value}}}),false);
  for (const value of [{last_seq:0},{segments:0},{last_saved_at:undefined},{format:'feed.v3'},{quality:{}}])
    assert.equal(validReport({...r,...value}),false);
});

test('A v1 recommendation or an unfinished checkpoint cannot update a new session', () => {
  assert.equal(suggestion({...report(),complete:true}),null);
  const r = checkpoint();
  assert.equal(suggestion(r),null);
  r.stats.suggested_wait_ms = 4110;
  assert.equal(suggestion(r),null);
  for (const q of Object.values(r.quality)) Object.assign(q.confirmation,{count:20,p95_ms:4110});
  assert.equal(suggestion(r),4110);
  assert.equal(suggestion({...r,complete:false}),null);
});

test('An empty live session and historical-only data have no fake latency samples', () => {
  const r = report();
  r.source = 'stream';
  r.bars = [];
  r.last_tick = null;
  r.gaps[0].end = null;
  Object.assign(r.stats,{bars:0,ticks:0,p50_ms:null,p95_ms:null,suggested_wait_ms:null});
  assert.equal(validReport(r),true);
  r.stats.p50_ms = '0ms';
  assert.equal(validReport(r),false);
  assert.equal(precise(started),'09:00:00.000');
  assert.equal(precise(collected),'09:05:00.350');
});

test('Reject impossible candles, lookahead, wrong symbols, missing reasons and invalid versions', () => {
  const r = report();
  for (const invalid of [{symbol:'123456'}, {historical:true}, {high:90001}, {version:0},
    {collected:started}, {available:started}, {volume:-1}, {eligible:1}])
    assert.equal(validReport({...r,bars:[{...r.bars[0],...invalid}]}),false);
  r.plan.reasons[symbol] = ['unknown-label'];
  assert.equal(validReport(r),false);
});

test('Risk and held coverage take precedence, deduplicate overlaps and reject impossible limits', () => {
  assert.deepEqual(options(sample,[symbol]),{symbols:[symbol,other],risk:[symbol],capacity:2,wait_ms:2000});
  assert.ok(!options({...sample,capacity:1},[symbol]).error);
  assert.match(options({...sample,capacity:1,risk:other},[symbol]).error,/필수 종목 2개/);
  for (const change of [{capacity:0},{capacity:21},{capacity:1.5},{wait_ms:-1},{wait_ms:60001},
    {symbols:'005930,005930'},{symbols:'A005930'},{risk:'12345'}, {symbols:'',risk:''}])
    assert.ok(options({...sample,...change},[]).error);
});

test('Key setup points both views to mock keys and excludes live account downloads', () => {
  const panel = read('index.html').split('<h3>모의투자 키</h3>')[1].split('<h3>구독 종목</h3>')[0];
  const guide = read('dashboard.html').split('function setup()')[1].split('function render()')[0];
  assert.match(panel,/id="feed-cancel-paste" hidden disabled>입력 취소/);
  for (const html of [panel,guide]) {
    assert.ok(html.includes('https://openapi.kiwoom.com/mgmt/VOpenApiRegView'));
    assert.match(html,/모의투자 APP KEY 관리/);
    assert.match(html,/계좌 APP KEY 관리.*실전 키나 파일은 사용하지 마세요/);
    assert.match(html,/키 붙여넣기/);
    assert.match(html,/파일로 등록/);
    assert.doesNotMatch(html,/<(?:input|textarea)\b|contenteditable/i);
  }
  assert.doesNotMatch(read('feed.js'),/navigator\.clipboard|clipboardData|\bprompt\s*\(/);
});

test('Native key operations carry only action and revision, never paths or user input', () => {
  const s = state();
  const extra = {input:'unexpected',path:'not-sent.txt',symbol};
  assert.deepEqual(command(s,'paste',extra),{action:'paste',revision:11});
  assert.deepEqual(command(s,'register',extra),{action:'register',revision:11});
  assert.equal(command(s,'delete',extra),null);
  s.registered = true;
  assert.deepEqual(command(s,'paste',extra),{action:'paste',revision:11});
  assert.deepEqual(command(s,'delete',extra),{action:'delete',revision:11});
  s.can_register = false;
  assert.equal(command(s,'paste',extra),null);
  assert.equal(command(s,'register',extra),null);
  for (const op of ['submit','amend','cancel','enable','paper','live','trade'])
    assert.equal(command(s,op,extra),null);
});

test('An open Windows paste dialog locks registration, deletion and data collection until it closes', () => {
  const s = {...state(),active:'paste',busy:true,registered:true};
  assert.equal(validState(s),true);
  assert.equal(validState({...s,busy:false}),false);
  for (const op of ['paste','register','delete','history','stream','demo','verify','stop'])
    assert.equal(command(s,op,sample),null);
  const closed = {...s,active:'idle',busy:false,revision:12};
  assert.equal(validState(closed),true);
  assert.deepEqual(command(closed,'paste'),{action:'paste',revision:12});
});

test('Show and cancel address only the active paste dialog and never carry form values', () => {
  const s = state();
  for (const action of ['show_paste','cancel_paste']) {
    assert.equal(command(null,action),null);
    for (const active of ['idle','register','history','stream','demo','verify'])
      assert.equal(command({...s,active,busy:active !== 'idle'},action,sample),null);
    assert.deepEqual(command({...s,active:'paste',busy:true},action,sample),{action,revision:11});
  }
});

test('Paste controls restore without confirmation, guard cancellation and never retry a stale click', async () => {
  const nodes = {}, posts = [], prompts = [];
  const get = id => nodes[id] ??= {
    value:'', dataset:{}, classList:{toggle(){}}, replaceChildren(){},
    addEventListener(name,fn) { this[name] = fn; }
  };
  const ui = key => get('feed-' + key);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const idle = {...state(),registered:true,report:null,recent:[]};
  const paste = {...idle,active:'paste',busy:true,revision:12};
  let reply = idle, accept = true, status = 200;
  runInNewContext(read('feed.js'),{
    token:'test', finished:false, location:{protocol:'http:'}, document:{addEventListener(){}}, get,
    Option:class {}, ResizeObserver:class {observe(){}}, setInterval(){}, AbortSignal,
    confirm(text) { prompts.push(text); return accept; },
    async fetch(url,opts) {
      assert.equal(url,'/feed');
      if (opts.method === 'POST') posts.push(JSON.parse(opts.body));
      return {status,ok:status === 200,json:async () => reply};
    }
  });
  get('show-feed').click();
  await flush();
  assert.equal(ui('cancel-paste').hidden,true);
  reply = paste;
  ui('paste').click();
  await flush();
  assert.deepEqual(posts,[{action:'paste',revision:11}]);
  assert.equal(ui('paste').textContent,'입력 창 다시 보기');
  assert.match(ui('key-info').textContent,/Alt\+Tab.*ARGOS · 키움 모의투자 키 등록/);
  assert.equal(ui('cancel-paste').hidden,false);
  for (const key of ['paste','cancel-paste']) assert.equal(ui(key).disabled,false);
  for (const key of ['register','remove','sample','fetch','stream','stop','replay'])
    assert.equal(ui(key).disabled,true);
  reply = {...paste,revision:13};
  ui('paste').click();
  await flush();
  assert.deepEqual(posts[1],{action:'show_paste',revision:12});
  assert.equal(prompts.length,1);
  accept = false;
  ui('cancel-paste').click();
  assert.match(prompts[1],/입력 중인 값.*저장된 키/);
  assert.equal(posts.length,2);
  accept = true;
  status = 409;
  reply = {state:{...paste,revision:15},error:'상태 변경'};
  ui('cancel-paste').click();
  ui('cancel-paste').click();
  await flush();
  assert.deepEqual(posts.slice(2),[{action:'cancel_paste',revision:13}]);
  assert.equal(ui('error').textContent,'상태 변경');
  status = 200;
  reply = {...idle,revision:16};
  ui('cancel-paste').click();
  await flush();
  assert.deepEqual(posts[3],{action:'cancel_paste',revision:15});
  assert.equal(ui('paste').textContent,'키 붙여넣기');
  assert.equal(ui('cancel-paste').hidden,true);
  assert.equal(ui('register').disabled,false);
  ui('cancel-paste').click();
  assert.equal(posts.length,4);
});

test('No key is needed for a demo or replay, and no external command can be issued without one', () => {
  const s = state();
  const local = {symbols:[symbol,other],risk:[symbol],capacity:2,wait_ms:2000,revision:11};
  assert.deepEqual(command(s,'demo',sample),{action:'demo',...local,scenario:'gap'});
  assert.deepEqual(command(s,'verify',sample),{action:'verify',revision:11,run_id});
  assert.equal(command(s,'demo',{...sample,scenario:'live'}),null);
  for (const action of ['history','stream']) {
    assert.equal(command(s,action,sample),null);
    assert.deepEqual(command({...s,registered:true},action,{...sample,endpoint:'ignored'}),{action,...local});
  }
});

test('Streaming locks credential mutation, replay and new requests while stop remains explicit', () => {
  const s = state();
  assert.equal(command(s,'stop',sample), null);
  Object.assign(s,{busy:true,active:'stream',registered:true});
  assert.equal(validState(s),true);
  for (const op of ['history','stream','demo','verify','paste','register','delete'])
    assert.equal(command(s,op,sample),null);
  assert.deepEqual(command(s,'stop',sample),{action:'stop',revision:11});
});

test('The plot and table separate later history from eligible bars and preserve raw order', () => {
  const bars = report().bars;
  assert.deepEqual(filteredBars(bars,symbol,'all'),[bars[2],bars[0]]);
  assert.deepEqual(filteredBars(bars,symbol,'eligible'),[bars[0]]);
  assert.deepEqual(filteredBars(bars,symbol,'excluded'),[bars[2]]);
  assert.deepEqual(filteredBars(bars,other,'eligible'),[bars[1]]);
  assert.deepEqual(filteredBars(bars,other,'excluded'),[]);
  assert.equal(bars[0].historical,false);
});
