'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const {validState, validReport, command, bySymbol, ms, won, allocation, series, mock54View} = require('../operations.js');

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

test('Six keyboard-accessible groups resolve all seventeen screens with one default dashboard', () => {
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(m=>m[1]);
  assert.equal(new Set(ids).size,ids.length);
  const tabs = [...html.matchAll(/id="show-(\w+)" aria-pressed="(\w+)" aria-controls="([^"]+)"/g)];
  assert.equal(tabs.length,17);
  assert.deepEqual(tabs.filter(m => m[2] === 'true').map(m=>m[1]),['dashboard']);
  const sections = html.split('<nav class="screens"')[1].split('</nav>')[0];
  assert.deepEqual([...sections.matchAll(/role="group" aria-label="([^"]+)"/g)].map(m=>m[1]),
    ['대시보드','매매','연구','AI 스튜디오','시스템','설정']);
  for (const tab of tabs) {
    assert.ok(ids.includes(tab[3]),tab[3]);
    assert.equal(tab[3],tab[1]+'-view');
    assert.equal(html.includes('id="' + tab[3] + '" hidden'),tab[1] !== 'dashboard');
  }
  for (const key of ['NEWSROOM','STUDIO','INSTANCES','DEPTH','RL','EXTRA_HEAD'])
    assert.equal(html.split('<!--ARGOS_' + key + '-->').length,2);
  for (const [,target] of html.matchAll(/data-go="(\w+)"/g)) assert.ok(ids.includes('show-' + target));
});

test('Asset ring uses only the paper ledger valuation and omits unheld instruments', () => {
  const s = {cash:300, reserved:200, equity:600, assets:[
    {name:'A',held:3,price:100},{name:'B',held:0,price:3500}]};
  assert.deepEqual(allocation(s),[{name:'현금',value:300,share:.5},{name:'A',value:300,share:.5}]);
  assert.equal(allocation({...s,equity:0}),null);
  assert.equal(allocation({...s,assets:[{name:'A',held:3,price:null}]}),null);
  assert.equal(allocation(null),null);
  assert.deepEqual(allocation({cash:0,equity:0,assets:[]}),[{name:'현금',value:0,share:null}]);
});

test('Daily series excludes cash movement, retains losses and never fills missing dates', () => {
  const s = {day:'2026-12-21',day_profit:20,daily:[
    {day:'2026-12-17',profit:0,net_flow:900},{day:'2026-12-18',profit:-30}]};
  assert.deepEqual(series(s).map(({day,profit})=>[day,profit]),
    [['2026-12-17',0],['2026-12-18',-30],['2026-12-21',20]]);
  assert.deepEqual(series({...s,day_profit:null}),[]);
  assert.deepEqual(series({...s,day:'2027-02-30'}),[]);
  assert.deepEqual(series({...s,daily:[{day:'01',profit:0}]}),[]);
  assert.deepEqual(series({...s,daily:[...s.daily].reverse()}),[]);
  assert.deepEqual(series({...s,day:s.daily[1].day}),[]);
  assert.equal(series({...s,daily:[]}).length,1);
  assert.equal(series(null).length,0);
});

test('Only settings offers native Kiwoom key management and the historical connection test', () => {
  const settings = html.split('id="settings-view"')[1].split('</main>')[0];
  const feed = html.split('id="feed-view"')[1].split('</main>')[0];
  for (const name of ['paste','cancel-paste','register','remove','key','fetch']) {
    assert.ok(settings.includes('id="feed-' + name + '"'));
    assert.ok(!feed.includes('id="feed-' + name + '"'));
  }
  assert.match(feed,/id="feed-settings" data-go="settings"/);
  for (const target of ['memory','newsroom','system']) assert.ok(settings.includes('data-go="' + target + '"'));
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

const mockOrder = {operation:'submit',status:'filled',qty:1,price:178000,filled:1,
  decision_id:'a'.repeat(32),request_id:'b'.repeat(32),order_id:'****1234',fill_id:'****5678'};
const mockLedger = {environment:'kiwoom-mock',locked:true,status:'matched',account:'default',
  strategy:'price-volume.5m.v1',symbol:'005930',reason:'주문과 체결이 일치합니다.',
  updated:started,last_ok:started,expires_at:started,max_qty:2,max_price:200000,max_total:400000,
  reserved:0,fees:null,held:1,filled:1,available:300000,orders:[mockOrder]};

test('Mock account reconciliation is a separate read-only panel with no trading controls', () => {
  const section = html.split('id="observation-view"')[1].split('</main>')[0].split('id="mock54"')[1].split('</details>')[0];
  assert.match(section,/조회 전용/);
  assert.match(section,/id="mock54-refresh".*disabled>키움 잔고 새로고침/);
  assert.equal(section.match(/<button/g).length,1);
  assert.doesNotMatch(section,/<form|<input|data-action|data-go/);
  assert.equal(command(state,'mock54','normal'),null);
  const view = mock54View(mockLedger);
  assert.equal(view.warn,false);
  assert.match(view.message,/대조 일치/);
  assert.deepEqual(view.rows[0].slice(0,9),[null,'매수','체결','1주','178,000원','1주','—','****1234','****5678']);
  const matched = mock54View({...mockLedger,orders:[
    {...mockOrder,execution:177000,sent_at:started},
    {...mockOrder,operation:'submit',status:'amended',filled:0},
    {...mockOrder,operation:'amend',status:'cancelled',filled:0},
    {...mockOrder,operation:'cancel',status:'accepted',price:0,filled:0}
  ]});
  assert.equal(matched.rows[0][0],started);
  assert.equal(matched.rows[0][6],'177,000원');
  assert.equal(matched.rows[3][2],'접수');
  assert.deepEqual(Object.fromEntries(view.metrics),
    {'총 체결':'1주','보유':'1주','주문 가능액':'300,000원','예약금':'0원','비용':'—'});
  assert.equal(Object.fromEntries(view.limits)['총 한도'],'400,000원');
});

test('Empty, stopped, blocked, pending and unknown broker reports remain distinct', () => {
  assert.equal(mock54View({...mockLedger,status:'empty',orders:[],filled:0,updated:null,last_ok:null}).empty,true);
  assert.equal(mock54View({...mockLedger,status:'empty'}),null);
  assert.match(mock54View({...mockLedger,status:'blocked'}).message,/신규 주문 차단/);
  for (const status of ['watching','stopped','partial','pending']) {
    assert.equal(mock54View({...mockLedger,status}).empty,false);
  }
  const result = mock54View({...mockLedger,status:'pending',orders:[
    {...mockOrder,operation:'amend',status:'amended',filled:0},
    {...mockOrder,operation:'cancel',status:'unknown',filled:0,price:0}
  ]});
  assert.equal(result.warn,true);
  assert.deepEqual(result.rows[1].slice(1,5),['취소','미확인','1주','—']);
});

test('Mock receipts never expose raw order IDs, private fields or untrusted prose', () => {
  const view = mock54View({...mockLedger,reason:'API secret 12345678',credential:'private-token',
    orders:[{...mockOrder,order_id:'123456789',fill_id:'**12345678'}]});
  assert.deepEqual(view.rows[0].slice(7,9),['—','—']);
  assert.doesNotMatch(JSON.stringify(view),/12345678|private-token|secret/);
});

test('Mock display refuses an unlocked endpoint, unrelated profile, or malformed quantities', () => {
  for (const values of [null,{environment:'live'},{locked:false},{account:'12345678'},{symbol:'000660'},
    {strategy:'other'},{status:'constructor'},{updated:'today'},{fees:-1},{available:'0'},{orders:[null]},
    {orders:[]},{orders:[{...mockOrder,status:'unknown'}]},{orders:[{...mockOrder,status:'pending'}]},
    {orders:[{...mockOrder,qty:2}]},{orders:[{...mockOrder,operation:'sell'}]},
    {orders:[{...mockOrder,filled:2}]},{orders:[{...mockOrder,execution:190000}]},
    {orders:[{...mockOrder,sent_at:'today'}]},{orders:[{...mockOrder,request_id:'unknown'}]}]) {
    assert.equal(mock54View(values && {...mockLedger,...values}),null);
  }
});

const balanceSnapshot = {...mockLedger,deposit:123456,cash:0,sellable:1,balance_at:started,
  balance_busy:false,balance_error:false};

test('Broker snapshot separates deposit, D+2, buying power and per-symbol position from local balances', () => {
  const view = mock54View({...balanceSnapshot,status:'empty',orders:[],filled:0});
  assert.equal(view.empty,true);
  assert.deepEqual(Object.fromEntries(view.balance.metrics),
    {'현재 예수금':'123,456원','D+2 추정예수금':'0원','주문 가능액':'300,000원','005930 보유':'1주','005930 매도 가능':'1주'});
  assert.equal(view.balance.at,started);
  assert.equal(mock54View({...balanceSnapshot,cash:-400}).balance.metrics[1][1],'-400원');
  assert.equal(mock54View({...balanceSnapshot,deposit:null}).balance.metrics[0][1],'—');
  for (const invalid of [{balance_error:'false'},{balance_busy:null},{balance_at:'today'},{deposit:'100'},{sellable:-1}])
    assert.equal(mock54View({...balanceSnapshot,...invalid}).balance,null);
  assert.equal(mock54View(mockLedger).balance,null);
});

function mockBrowser() {
  const calls = [], nodes = {};
  const get = id => nodes[id] ??= {
    click() {}, // opening the initial dashboard is outside this probe
    addEventListener(name,fn) { this['on' + name] = fn; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; }
  };
  const document = {addEventListener(name,fn) { this['on' + name] = fn; },querySelectorAll:() => [],hidden:false,
    createElementNS:() => ({setAttribute(){}})};
  const response = {ok:true,status:200,json:async () => mockLedger};
  runInNewContext(readFileSync(join(__dirname,'..','operations.js'),'utf8'),{
    token:'session',finished:false,location:{protocol:'http:',hash:''},document,get,
    state:{cash:250,equity:1000,assets:[{name:'삼성전자',held:1,price:750}],open_orders:[]},
    number:String,percent:n => n * 100 + '%',
    clock:new Intl.DateTimeFormat('ko-KR'),AbortSignal,ResizeObserver:class {observe(){}},setInterval(){},
    element:() => ({append(){}}),drawRows:(id,rows) => get(id).replaceChildren(...rows),
    async fetch(url,options) {
      calls.push({url,options});
      return response;
    }
  });
  return {get,calls,document,response,panel:get('mock54'),refresh:get('mock54-refresh')};
}

test('Updating paper asset allocation leaves the broker balance intact', async () => {
  const {get,document,panel,response} = mockBrowser();
  get('system-view').hidden = true;
  panel.open = true;
  response.json = async () => balanceSnapshot;
  await panel.ontoggle();
  const prior = get('mock54-balance').children;
  document['onargos:paper']();
  assert.equal(get('dash-ratio').textContent,'25%');
  assert.equal(get('dash-shares').children.length,2);
  assert.equal(get('mock54-balance').children,prior);
});

test('The account state controls which values and orders are visible after key replacement', async () => {
  const {get,panel,response,refresh,calls} = mockBrowser();
  panel.open = true;
  panel.dataset = {mode:'default'};
  for (const account_state of ['verified','unverified','switched']) {
    response.json = async () => ({...balanceSnapshot,account_state});
    await panel.ontoggle();
    assert.equal(refresh.disabled,false);
    assert.equal(get('mock54-orders').children.length,account_state === 'verified' ? 1 : 0);
    assert.equal(get('mock54-balance').children.length,account_state === 'unverified' ? 0 : 6);
  }
  assert.match(get('mock54-status').textContent,/이전 계좌/);
  assert.equal(calls.every(c => c.options.method === 'GET'),true);
  assert.equal(mock54View({...balanceSnapshot,account_state:'other'}),null);
});

test('A stale fetch cannot restore a previous account after a key change or a closed panel', async () => {
  const {get,document,panel,response,refresh} = mockBrowser();
  panel.open = true;
  panel.dataset = {mode:'default'};
  response.json = async () => balanceSnapshot;
  await panel.ontoggle();
  let release;
  const old = new Promise(resolve => { release = resolve; });
  response.json = () => old;
  const pending = panel.ontoggle();
  await Promise.resolve();
  document['onargos:mock54-key-change']();
  assert.equal(get('mock54-orders').children.length,0);
  assert.equal(get('mock54-balance').children.length,0);
  assert.equal(refresh.disabled,true);
  response.json = async () => ({...balanceSnapshot,account_state:'unverified'});
  await panel.ontoggle();
  release(balanceSnapshot);
  await pending;
  assert.equal(get('mock54-orders').children.length,0);
  assert.equal(get('mock54-balance').children.length,0);
  assert.equal(refresh.disabled,false);
  response.json = async () => balanceSnapshot;
  await panel.ontoggle();
  panel.open = false;
  await panel.ontoggle();
  assert.equal(get('mock54-orders').children.length,0);
  assert.equal(get('mock54-balance').children.length,0);
});

test('Only an expanded visible panel reads the local ledger and failed reads clear old totals', async () => {
  const {get,calls,document,response,panel,refresh} = mockBrowser();
  await panel.ontoggle();
  panel.open = true;
  document.hidden = true;
  await panel.ontoggle();
  document.hidden = false;
  get('observation-view').hidden = true;
  await panel.ontoggle();
  assert.equal(calls.length,0);
  get('observation-view').hidden = false;
  await panel.ontoggle();
  assert.equal(get('mock54-result').hidden,false);
  assert.equal(get('mock54-orders').children.length,1);
  assert.equal(get('mock54-metrics').children.length,5);
  assert.equal(refresh.disabled,true);
  response.ok = false;
  await panel.ontoggle();
  assert.equal(get('mock54-result').hidden,true);
  assert.equal(get('mock54-metrics').children.length,0);
  assert.equal(get('mock54-orders').children.length,0);
  assert.equal(calls.length,2);
  for (const {url,options} of calls) {
    assert.equal(url,'/mock54');
    assert.equal(options.method,'GET');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers['X-Argos-Session'],'session');
    assert.equal(options.body,undefined);
  }
});

test('Balance refresh requires one explicit click on the default session and cannot submit an order', async () => {
  const {get,calls,response,panel,refresh} = mockBrowser();
  panel.open = true;
  panel.dataset = {mode:'verification'};
  response.json = async () => balanceSnapshot;
  await panel.ontoggle();
  assert.equal(refresh.disabled,true);
  await refresh.onclick();
  assert.equal(calls.length,1);
  panel.dataset.mode = 'default';
  await panel.ontoggle();
  assert.equal(refresh.disabled,false);
  assert.equal(get('mock54-balance').children.length,6);
  response.status = 202;
  await Promise.all([refresh.onclick(),refresh.onclick()]);
  assert.equal(refresh.disabled,true);
  await refresh.onclick();
  assert.equal(calls.length,3);
  assert.equal(calls[2].url,'/mock54/balance');
  const {options} = calls[2];
  assert.equal(options.method,'POST');
  assert.equal(options.headers['X-Argos-Session'],'session');
  assert.equal(options.headers['Content-Type'],'application/json');
  assert.deepEqual(JSON.parse(options.body),{action:'refresh'});
  response.status = 200;
  response.json = async () => ({...balanceSnapshot,balance_busy:true});
  await panel.ontoggle();
  assert.equal(refresh.disabled,true);
  response.json = async () => balanceSnapshot;
  await panel.ontoggle();
  assert.equal(refresh.disabled,false);
  assert.equal(calls.filter(c => c.options.method === 'POST').length,1);
});

test('A failed broker read never retries through the automatic local poll', async () => {
  const {get,calls,response,panel,refresh} = mockBrowser();
  panel.open = true;
  panel.dataset = {mode:'default'};
  response.json = async () => balanceSnapshot;
  await panel.ontoggle();
  response.ok = false;
  await refresh.onclick();
  assert.equal(refresh.disabled,true);
  assert.match(get('mock54-balance-status').textContent,/실패/);
  assert.equal(get('mock54-balance').hidden,true);
  response.ok = true;
  await panel.ontoggle();
  assert.match(get('mock54-balance-status').textContent,/이전 조회 결과/);
  assert.deepEqual(calls.map(c => c.options.method),['GET','POST','GET']);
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
