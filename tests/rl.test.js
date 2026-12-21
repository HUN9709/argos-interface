'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {validState,validConfig,validReport,command,issue,compatible,fmt,duration,rowName}=require('../rl.js');
const cfg={source:'demo',dataset:'',symbol:'980001',interval:5,seed:46,epochs:4,model:'both',width:32,
  kronos:'off',device:'cpu',threads:4,ram_gb:8,vram_gb:8,cost_bps:20,slip_bps:2,capital:10000000,idle_only:true};
const runtime={ready:true,cuda:true,gpu:'test',cores:12,ram_gb:32,vram_gb:12,small:true,base:false,reason:''};
const state={revision:4,order_enabled:false,runtime,usage:{},datasets:[],defaults:cfg,jobs:[]};
const id='e'.repeat(32);
const job={id,status:'queued',progress:0,config:cfg,data_id:'data',report:null};
const cmd=(action,status)=>command({...state,jobs:[{...job,status}]},action,id);
const days=[{day:'2026-12-18',profit:15,return_pct:.15},{day:'2026-12-21',profit:-20,return_pct:-.2}];
const report={order_enabled:false,rows:['hold','ppo'].map(strategy=>({strategy,days})),
  eval_days:2,train_days:4,warnings:[],fingerprint:'comparison'};
const complete={...job,status:'completed',report};
const again={...complete,id:'d'.repeat(32)};
const submit=c=>command(state,'submit',{...cfg,...c});

test('RL interface is a local session-only, versioned research tool',()=>{
  const html=readFileSync(join(__dirname,'..','rl-panel.html'),'utf8');
  const src=readFileSync(join(__dirname,'..','rl.js'),'utf8');
  const ids=[...html.matchAll(/ id="([^"]+)"/g)].map(match=>match[1]);
  assert.equal(new Set(ids).size,ids.length);
  assert.ok(ids.every(id=>id.startsWith('pq-')));
  for (const file of ['index.html','studio-panel.html']) {
    const existing=readFileSync(join(__dirname,'..',file),'utf8');
    assert.ok(ids.every(id=>!existing.includes(' id="'+id+'"')));
  }
  assert.deepEqual([...src.matchAll(/fetch\('([^']+)'/g)].map(match=>match[1]),['/rl','/rl/export?id=']);
  assert.doesNotMatch(src,/innerHTML|outerHTML|insertAdjacentHTML|localStorage|sessionStorage|dataset\.action|data-action/);
  assert.doesNotMatch(html,/<form|<script|password|data-action/);
  for (const key of ['submit','export','jobs','model','width','kronos','device','secondary','chart']) assert.ok(ids.includes('pq-'+key));
});

test('Client only submits the selected local settings, without arbitrary user input',()=>{
  assert.equal(validState(state),true);
  assert.deepEqual(submit({broker:'x',path:'anything',token:'secret'}),{revision:4,action:'submit',config:cfg});
  for (const action of ['buy','sell','order','key','stream','export','__proto__']) assert.equal(command(state,action,id),null);
  for (const patch of [{order_enabled:true},{order_enabled:null},{usage:null},{revision:-1},{revision:true},
    {defaults:{}},{jobs:[job,job]},{jobs:[{...job,id:'../path'}]},{jobs:[{...job,status:'sent'}]},
    {jobs:[{...job,progress:101}]},{jobs:[{...complete,report:null}]}]) {
    assert.equal(command({...state,...patch},'submit',cfg),null);
  }
});

test('All integer thresholds reject loose parsing and out-of-range fields',()=>{
  for (const [k,lo,hi] of [['seed',1,999999],['epochs',1,100],['threads',1,16],['ram_gb',2,64],
    ['vram_gb',1,24],['cost_bps',0,500],['slip_bps',0,200],['capital',100000,1e9]]) {
    for (const v of [lo,hi]) assert.ok(validConfig({...cfg,[k]:v}));
    for (const v of [lo-1,hi+1,lo+.1,Infinity,String(hi),null,false]) assert.equal(submit({[k]:v}),null);
  }
  for (const patch of [{source:'account'},{model:'bad'},{interval:3},{device:'gpu'},{kronos:'large'},
    {symbol:'005930'},{dataset:'abc'},{idle_only:1}]) assert.equal(submit(patch),null);
});

test('Policy width is an independent, required integer and comparable across otherwise equal runs',()=>{
  for (const width of [32,128,256]) {
    for (const kronos of ['off','small']) {
      assert.deepEqual(submit({width,kronos}).config,{...cfg,width,kronos});
    }
    const config={...cfg,width};
    assert.ok(compatible(complete,{...again,config}));
    assert.equal(compatible(complete,{...again,config,report:{...report,fingerprint:'other'}}),false);
    assert.ok(command({...state,jobs:[{...job,status:'paused',config}]},'resume',id));
  }
  for (const width of [null,undefined,0,-1,true,32.1,64,512,'128']) {
    assert.equal(submit({width}),null);
    assert.equal(validState({...state,defaults:{...cfg,width}}),false);
  }
});

test('Kronos, CUDA and CPU resource limits are checked before training',()=>{
  assert.ok(submit({kronos:'small',device:'cuda'}));
  assert.ok(submit({model:'ppo',kronos:'small',device:'cuda'}));
  assert.equal(submit({model:'ppo',kronos:'off',device:'cuda'}),null);
  for (const patch of [{threads:13},{ram_gb:33},{device:'cuda',vram_gb:13},{kronos:'base'}]) assert.equal(submit(patch),null);
  assert.ok(submit({device:'cpu',vram_gb:24}));
  const s={...state,runtime:{...runtime,cuda:false}};
  assert.equal(command(s,'submit',{...cfg,device:'cuda'}),null);
  assert.ok(command(s,'submit',cfg));
  assert.match(issue({...s,runtime:{...runtime,ready:false,reason:'미설치'}},cfg),/미설치/);
});

test('Historical experiments require an eligible walk and one of its own symbols',()=>{
  const dataset='3'.repeat(32);
  const s={...state,datasets:[{id:dataset,symbols:['005930']}]};
  const history={...cfg,source:'history',dataset,symbol:'005930'};
  assert.ok(command(s,'submit',history));
  assert.equal(command(state,'submit',history),null);
  assert.equal(command(s,'submit',{...history,symbol:'000660'}),null);
  assert.equal(command(s,'submit',{...history,dataset:'4'.repeat(32)}),null);
  assert.ok(command({...state,jobs:[{...job,config:history,status:'paused'}]},'resume',id));
});

test('Pausing, cancellation, recovery and retry are separate transitions',()=>{
  for (const status of ['queued','running','paused','failed','completed','cancelled']) {
    const allowed={queued:['pause','cancel'],running:['pause','cancel'],paused:['resume','cancel'],
      failed:['retry'],completed:[],cancelled:[]}[status];
    for (const a of ['pause','cancel','resume','retry']) {
      const s={...state,jobs:[{...complete,status}]};
      assert.deepEqual(command(s,a,id),allowed.includes(a) ? {action:a,id,revision:4} : null);
      assert.equal(command(s,a,again.id),null);
    }
  }
  assert.equal(cmd('pause','failed'),null);
});

test('Can cancel when hardware is unavailable but cannot resume or retry',()=>{
  const s={...state,runtime:{...runtime,ready:false},jobs:[{...job,status:'paused'}]};
  assert.ok(command(s,'cancel',id));
  assert.equal(command(s,'resume',id),null);
  assert.equal(command({...s,jobs:[{...job,status:'failed'}]},'retry',id),null);
  assert.equal(command(s,'submit',cfg),null);
});

test('Comparison requires equal fingerprints, input snapshots, periods and costs',()=>{
  assert.ok(compatible(complete,{...again,config:{...cfg,kronos:'small'}}));
  for (const patch of [{id},{status:'failed'},{data_id:'other'},{report:{...report,fingerprint:'x'}},
    {config:{...cfg,cost_bps:21}},{config:{...cfg,seed:47}},{report:{...report,train_days:1}},
    {report:{...report,rows:report.rows.map(r=>({...r,days:[...r.days].reverse()}))}}]) {
    assert.equal(compatible(complete,{...again,...patch}),false);
  }
});

test('Report rejects unordered strategy days, incomplete series, invalid values and duplicate strategies',()=>{
  assert.ok(validReport(report));
  const [first,second]=report.rows;
  for (const patch of [{order_enabled:true},{rows:[]},{rows:[second]},{rows:[first,first]},
    {eval_days:3},{train_days:0},{warnings:[{}]},{rows:[first,{...second,days:[...days].reverse()}]},
    {rows:[first,{...second,days:[days[0],{...days[1],profit:null}]}]}]) assert.equal(validReport({...report,...patch}),false);
});

test('Missing samples are never rendered as zero measurements',()=>{
  assert.equal(fmt(null,' GiB'),'—');
  assert.equal(fmt(0,' GiB'),'0 GiB');
  assert.equal(duration(undefined),'—');
  assert.equal(duration(0),'0초');
  assert.equal(duration(122),'2분 2초');
});

test('Zero fills are explicit for each learned policy and distinct from missing samples',()=>{
  assert.equal(rowName({strategy:'cash',fills:0}),'현금');
  for (const strategy of ['ppo','recurrent']) {
    assert.match(rowName({strategy,fills:0}),/무거래/);
    for (const fills of [undefined,null,1]) assert.doesNotMatch(rowName({strategy,fills}),/무거래/);
  }
});

test('A full queue still accepts operations on its existing jobs',()=>{
  const jobs=Array.from({length:12},(_,i)=>({...job,id:i.toString(16).repeat(32),status:'paused'}));
  const full={...state,jobs};
  assert.equal(command(full,'submit',cfg),null);
  assert.ok(command(full,'resume',jobs[0].id));
  assert.ok(command(full,'cancel',jobs[0].id));
  assert.ok(command({...state,jobs:jobs.slice(1)},'submit',cfg));
});
