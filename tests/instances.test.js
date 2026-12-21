'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {command,validState,codes,eligible,targets} = require('../instances.js');
const {presetForm} = require('../feed.js');

const a = 'US:IONQ', b = 'KR:005930';
const theme = {id:'t-theme@1',name:'관심주',symbols:[a,b],members:[],latest:true};
const rule = {id:'rule',name:'가격·거래량',markets:['KR','US'],intervals:[1,5,15]};
const q = {id:'q-table',name:'매매 Q',markets:['KR'],intervals:[5]};
const recipe = {id:'r-1@2',name:'관찰',theme_id:theme.id,market:'US',interval:1,policy_id:rule.id,overrides:{}};
const account = {id:'replay-kiwoom',name:'미국 저장 자료',market:'US',available:true,cost_bps:0};
const run = {id:'obs-1',name:'연구',recipe_id:recipe.id,account_id:account.id,status:'running',symbols:[a],results:[]};
const state = {order_enabled:false,revision:2,accounts:[account],themes:[theme],draft:null,
  recipes:[recipe],instances:[run],watch:[{symbol:a,waiting:false,reasons:['직접 등록']}],
  catalog:[],topics:['양자컴퓨터'],policies:[rule,q]};
const id = 'request-001';
const head = action => ({action,revision:2,request_id:id});
const send = (action,data,s = state) => command(s,action,data,id);
const start = {recipe_id:recipe.id,account_id:account.id,symbols:[a],capital:10000,cost_bps:35};
const themeBody = {text:'미국 양자컴퓨터',market:'US',name:'',base:'',include:[],exclude:[]};
const read = file => readFileSync(join(__dirname,'..',file),'utf8');

test('주문 잠금, 결과 대상, 계좌와 버전을 확인한 뒤에만 명령을 만든다',() => {
  assert.ok(validState(state));
  for (const invalid of [{order_enabled:true},{revision:'1'},{accounts:[account,account]},
    {instances:[{...run,results:[{symbol:b,order_enabled:false}]}]},
    {instances:[{...run,results:[{symbol:a,order_enabled:true}]}]},
    {instances:[{...run,status:'trading'}]},{policies:[{...q,intervals:[60]}]}]) {
    const value = {...state,...invalid};
    assert.ok(!validState(value));
    assert.equal(send('start',start,value),null);
  }
  assert.equal(command(state,'start',start,'?bad'),null);
});

test('채팅 인계는 입력값을 복사하며 초안에는 주제와 후보 조건만 들어간다',() => {
  assert.match(read('memory.js'),/argos-theme/);
  const values = {...themeBody,include:codes('IONQ, qbts RGTI')};
  assert.deepEqual(values.include,['IONQ','QBTS','RGTI']);
  assert.deepEqual(send('theme_draft',{...values,account_id:account.id,order:true}),{...head('theme_draft'),...values});
  for (const patch of [{text:'계좌번호'}, {include:['12345678']},{market:'all'},{base:'old'}])
    assert.equal(send('theme_draft',{...values,...patch}),null);
});

test('빈 초안, 바뀐 초안과 적용 여부가 분명하지 않은 저장을 거절한다',() => {
  const data = {draft_id:'draft1',apply:false};
  const ready = {...state,draft:{id:'draft1',symbols:[a],members:[]}};
  assert.equal(send('theme_save',data),null);
  assert.equal(send('theme_save',data,{...ready,draft:{...ready.draft,symbols:[]}}),null);
  assert.equal(send('theme_save',{...data,apply:'false'},ready),null);
  assert.equal(send('theme_save',{...data,draft_id:'draft2'},ready),null);
  assert.deepEqual(send('theme_save',{...data,order:true},ready),{...head('theme_save'),...data});
});

test('테마 복제·직접 관심·관심 반영은 독립적으로 동작하고 보관된 테마를 수정하지 않는다',() => {
  for (const [action,input] of [['theme_apply',{theme:theme.id,apply:true}],
    ['theme_manual',{symbol:a,apply:false}],['theme_clone',{theme:theme.id,name:'복제'}],
    ['theme_archive',{theme:theme.id}]])
    assert.deepEqual(send(action,{...input,keys:'discarded'}),{...head(action),...input});
  assert.equal(send('theme_apply',{theme:theme.id,apply:true},{...state,themes:[{...theme,archived:true}]}),null);
  assert.equal(send('theme_manual',{symbol:'12345678',apply:true}),null);
});

test('수집 목록은 배정된 시장만 지정하고 국내 기존 위험 감시 입력을 보존한다',() => {
  assert.equal(send('sync',{market:'KR'}),null);
  assert.equal(send('sync',{market:'US'},{...state,watch:[{...state.watch[0],waiting:true}]}),null);
  assert.deepEqual(send('sync',{market:'US',symbols:[b]}),{...head('sync'),market:'US'});
  const preset = {capacity:20,symbols:['005930'],risk:['000660']};
  assert.deepEqual(presetForm(preset,'005380, 000660'),{capacity:20,symbols:'005930',risk:'005380, 000660'});
  assert.equal(presetForm({...preset,capacity:1},'005380'),null);
  assert.equal(presetForm({...preset,symbols:['12345678']},''),null);
  assert.equal(presetForm(null,''),null);
});

test('국내 5분 Q 정책을 다른 주기와 미국 종목의 기본·개별 정책으로 선택할 수 없다',() => {
  assert.deepEqual(eligible(state,'KR',5),[rule,q]);
  assert.deepEqual(eligible(state,'KR',1),[rule]);
  assert.deepEqual(eligible(state,'US',5),[rule]);
  assert.deepEqual(targets(state,theme.id,'US'),[a]);
  const special = {interval:5,policy_id:q.id};
  assert.equal(send('recipe_save',{...recipe,...special}),null);
  assert.equal(send('recipe_save',{...recipe,overrides:{[a]:special}}),null);
  assert.equal(send('recipe_save',{...recipe,overrides:{[b]:special}}),null);
  const result = send('recipe_save',{...recipe,market:'KR',overrides:{[b]:{...special,order:true}}});
  assert.deepEqual(result.overrides,{[b]:special});
});

test('레시피 복제는 원본 ID를 참조하지 않으며 수정은 최신 버전만 허용한다',() => {
  const older = {...recipe,id:'r-1@1'};
  const s = {...state,recipes:[older,recipe]};
  assert.equal(send('recipe_save',{...recipe,base_id:older.id},s),null);
  assert.equal(send('recipe_save',{...recipe,base_id:recipe.id},s).base_id,recipe.id);
  const copy = send('recipe_save',older,s);
  assert.equal(copy.base_id,undefined);
  assert.equal(copy.id,undefined);
  assert.equal(copy.theme_id,theme.id);
});

test('시작은 서버가 확인한 계좌와 레시피의 부분집합으로만 가능하다',() => {
  assert.deepEqual(send('start',{...start,live:true,key:'discarded'}),{...head('start'),...start});
  for (const patch of [{symbols:[]},{symbols:[b]},{symbols:[a,a]},{symbols:['US:OTHER']},{capital:99},
    {capital:1e9+1},{cost_bps:-1},{cost_bps:0.2},{cost_bps:1001},{account_id:'unknown'}])
    assert.equal(send('start',{...start,...patch}),null);
  for (const patch of [{market:'KR'},{available:false}])
    assert.equal(send('start',start,{...state,accounts:[{...account,...patch}]}),null);
});

test('정지, 재개, 보관은 해당 실행 ID로 한정하며 재평가는 관찰 중에만 가능하다',() => {
  const input = {instance_id:run.id};
  const halted = {...state,instances:[{...run,status:'stopped'}]};
  for (const action of ['stop','refresh']) {
    assert.deepEqual(send(action,{...input,symbols:[b],account_id:'other'}),{...head(action),...input});
    assert.equal(send(action,input,halted),null);
  }
  for (const action of ['resume','archive']) {
    assert.equal(send(action,input),null);
    assert.deepEqual(send(action,input,halted),{...head(action),...input});
  }
  for (const action of ['order','register','buy','sell','cancel','stream','history','automatic'])
    assert.equal(send(action,input),null);
});

test('세부 화면 ID가 고유하며 입력과 응답을 HTML, 브라우저 저장소나 외부 주소에 쓰지 않는다',() => {
  const panel = read('instances-panel.html');
  const script = read('instances.js');
  const ids = [...panel.matchAll(/ id="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size,ids.length);
  assert.doesNotMatch(panel,/data-action=|type="password"|onsubmit|onclick/);
  assert.doesNotMatch(script,/localStorage|sessionStorage|innerHTML|https?:\/\//);
  for (const [,id] of script.matchAll(/\b(?:ui|set|click|change|val)\('([a-z-]+)'\)/g))
    assert(ids.includes('ix-' + id),id);
});
