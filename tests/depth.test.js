'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {command,validState,validConfig,bytes,defaults,kinds,codes,replay} = require('../depth.js');

const settings = {max_gb:50,free_gb:5,book_days:90,tick_days:365,bar_days:365,levels:10,sample_ms:0,
  codec:'zstd',on_full:'stop'};
const b = {id:'a',source:'demo',symbol:'005930',day:'2026-12-18',pinned:false};
const state = {revision:12,order_enabled:false,busy:false,active:'idle',enabled:true,jevenabled:false,can_key:true,
  storage:{bytes:9876,free:1e10,expired_bytes:30,can_choose:false},settings,symbols:['005930'],
  batches:[b,{...b,id:'b',day:'2026-12-17'},{...b,id:'c',symbol:'000660'},{...b,id:'d',source:'kiwoom'}],
  runs:[],presets:[],result:null};
const input = {ids:['a','b'],config:defaults,model:'rule'};
const header = action => ({action,revision:12});

test('Depth has a single local endpoint, no provider key field, and no HTML from data', () => {
  const source = readFileSync(join(__dirname,'..','depth.js'),'utf8');
  const html = readFileSync(join(__dirname,'..','depth-panel.html'),'utf8');
  assert.deepEqual([...source.matchAll(/fetch\('([^']+)'/g)].map(m => m[1]),['/depth']);
  assert.doesNotMatch(source,/innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage/);
  assert.doesNotMatch(html,/<script|<form|data-action=|type="password"/);
  const ids = [...html.matchAll(/id="(dp-[^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length,new Set(ids).size);
  for (const key of ['archive','storage','study','result']) assert.ok(ids.includes('dp-tab-' + key));
});

test('Unsafe, stale or incomplete research state cannot drive a request', () => {
  assert.equal(validState(state),true);
  assert.deepEqual(command(state,'demo',{account:1}),header('demo'));
  for (const patch of [{order_enabled:true},{order_enabled:null},{revision:-1},{symbols:['AAPL']},{batches:[{...b,source:'live'}]},
    {settings:{}},{storage:{}},{runs:[{id:'r'}]},{result:{run_id:'r'}}]) assert.equal(command({...state,...patch},'demo'),null);
  for (const name of ['buy','live','send','order','__proto__','stop']) assert.equal(command(state,name),null);
});

test('A running stream accepts only an explicit stop', () => {
  const s = {...state,busy:true,active:'stream'};
  assert.deepEqual(command(s,'stop'),header('stop'));
  for (const name of ['verify','analyze','backup','demo','jev_key']) assert.equal(command(s,name),null);
  assert.equal(command({...s,active:'analyze'},'stop'),null);
});

test('Stream requires a supported profile, unique KRX codes, time bounds and explicit consent', () => {
  const p = {symbols:codes(' 005930,  000660 '),seconds:60,confirmed:true};
  assert.deepEqual(command(state,'stream',{...p,key:'ignored'}),{...header('stream'),...p});
  for (const change of [{confirmed:1},{seconds:9},{seconds:23401},{seconds:11.3},{symbols:['KR:005930']},
    {symbols:['005930','005930']},{symbols:[]},{symbols:Array.from({length:21},(_,i) => String(111111+i))}]) {
    assert.equal(command(state,'stream',{...p,...change}),null);
  }
  assert.equal(command({...state,enabled:false},'stream',p),null);
});

test('Policy whitelist and folder controls are bounded and never send a browser path', () => {
  assert.deepEqual(command(state,'settings',{settings:{...settings,path:'ignored'}}),{...header('settings'),settings});
  for (const change of [{levels:2},{sample_ms:30},{max_gb:5001},{free_gb:0},{bar_days:3651},{tick_days:2.5},
    {book_days:0},{codec:'gzip'},{on_full:'delete'}]) assert.equal(command(state,'settings',{settings:{...settings,...change}}),null);
  assert.equal(command(state,'folder'),null);
  const first = {...state,storage:{...state.storage,can_choose:true}};
  assert.deepEqual(command(first,'folder',{path:'ignored'}),header('folder'));
  assert.equal(bytes(1e9),'1 GB');
  assert.equal(bytes(0),'0 B');
  assert.equal(bytes(null),'—');
});

test('Pinning is scoped, pruning needs actual expired bytes and explicit consent', () => {
  assert.deepEqual(command(state,'pin',{ids:['a'],pinned:true}),{...header('pin'),ids:['a'],pinned:true});
  assert.equal(command(state,'pin',{ids:['e'],pinned:true}),null);
  assert.equal(command(state,'prune'),null);
  assert.equal(command({...state,storage:{...state.storage,expired_bytes:0}},'prune',{confirmed:true}),null);
  assert.deepEqual(command(state,'prune',{confirmed:true}),{...header('prune'),confirmed:true});
  for (const name of ['backup','verify']) assert.deepEqual(command(state,name),header(name));
});

test('Automatic cleanup requires explicit opt-in when switching and sends only the policy', () => {
  const next = {...settings,on_full:'oldest'};
  const payload = {...header('settings'),settings:next};
  assert.equal(command(state,'settings',{settings:next}),null);
  assert.equal(command(state,'settings',{settings:next,confirmed:1}),null);
  assert.deepEqual(command(state,'settings',{settings:next,confirmed:true}),payload);
  assert.deepEqual(command({...state,settings:next},'settings',{settings:next}),payload);
});

test('Import enforces payload bytes before posting, with server-side content validation', () => {
  assert.deepEqual(command(state,'import',{text:'{}',path:'ignored'}),{...header('import'),text:'{}'});
  for (const value of ['',null,'  ','가'.repeat(1500000)]) assert.equal(command(state,'import',{text:value}),null);
});

test('Six independent bar limits and observation/execution parameters match the lab', () => {
  assert.equal(validConfig(defaults),true);
  assert.equal(Object.keys(kinds).length,6);
  for (const [bar,[,max]] of Object.entries(kinds)) {
    assert.equal(validConfig({...defaults,bar,size:max}),true);
    assert.equal(validConfig({...defaults,bar,size:max+1}),false);
  }
  for (const patch of [{bar:'__proto__'},{size:0},{decision_s:0},{window:1},{horizon_s:0},{min_hold_s:86401},
    {cooldown_s:-1},{cost_bps:1001},{qty:0},{latency_ms:60001},{capital:999},{max_age_ms:90},{context_s:3601}]) {
    assert.equal(validConfig({...defaults,...patch}),false);
  }
  assert.equal(validConfig({...defaults,bar:'minute',size:1,decision_s:42,context_s:0}),true);
});

test('Replay selection cannot mix sources, symbols, unlisted or duplicate IDs', () => {
  for (const ids of [[],['a','c'],['a','d'],['a','a'],['z']]) assert.equal(command(state,'analyze',{...input,ids}),null);
  const many = Array.from({length:121},(_,i) => ({...b,id:'b' + i}));
  assert.equal(command({...state,batches:many},'analyze',{...input,ids:many.map(row => row.id)}),null);
  const a = {...b,ticks:50,books:50,start:1,end:11,levels:10,sample_ms:0};
  for (const patch of [{start:11},{sample_ms:100},{levels:5},{pruned:true},{ticks:300000}]) {
    const other = {...a,id:'b',start:12,end:19,...patch};
    assert.equal(command({...state,batches:[a,other]},'analyze',input),null);
  }
  assert.deepEqual(command(state,'analyze',{...input,answers:'ignored',confirmed:true,config:{...defaults,key:'ignored'}}),
    {...header('analyze'),...input,answers:'',confirmed:false});
});

test('Local model replay accepts only the response schema with bounded record count', () => {
  const row = {ts:1797811200000,action:'BUY',latency_ms:100};
  const answers = JSON.stringify([row]);
  assert.deepEqual(command(state,'analyze',{...input,model:'replay',answers}),
    {...header('analyze'),...input,model:'replay',answers,confirmed:false});
  for (const raw of ['','null','{}','[]','[',JSON.stringify(Array(1001).fill(row)),JSON.stringify([{...row,token:'ignored'}]),
    JSON.stringify([{...row,action:'ORDER'}]),JSON.stringify([{...row,latency_ms:-1}])]) assert.equal(replay(raw),null);
});

test('Paid comparison requires a key, confirmation, never includes replay answers or secrets', () => {
  const s = {...state,jevenabled:true};
  const p = {...input,model:'jev',answers:'ignored',confirmed:true};
  assert.equal(command(state,'analyze',p),null);
  assert.equal(command(s,'analyze',{...p,confirmed:false}),null);
  assert.deepEqual(command(s,'analyze',{...p,secret:'ignored'}),{...header('analyze'),...p,answers:''});
  assert.equal(command(s,'jev_delete'),null);
  assert.deepEqual(command(s,'jev_delete',{confirmed:true}),{...header('jev_delete'),confirmed:true});
  assert.equal(command({...state,can_key:false},'jev_key'),null);
  assert.deepEqual(command(state,'jev_key',{secret:'ignored'}),header('jev_key'));
});

test('Saved result controls are bound to the current run and cannot trigger any experiment', () => {
  const result = {run_id:'r',model:'jev',symbol:b.symbol,config:defaults,profile:{},summary:{},bars:[],comparison:[]};
  const s = {...state,result,runs:[{id:'r',model:'jev',symbol:b.symbol}]};
  assert.deepEqual(command(s,'show',{run_id:'r',confirmed:true}),{...header('show'),run_id:'r'});
  assert.equal(command(s,'show',{run_id:'old'}),null);
  assert.deepEqual(command(s,'save_recipe',{run_id:'r',name:'단기',model:'jev'}),{...header('save_recipe'),run_id:'r',name:'단기'});
  assert.equal(command(s,'save_recipe',{run_id:'old',name:'단기'}),null);
  assert.equal(command(s,'save_recipe',{run_id:'r',name:'a'.repeat(33)}),null);
});
