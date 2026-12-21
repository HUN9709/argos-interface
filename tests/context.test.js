'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {join} = require('node:path');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const {validState,command,inspectCSV,csvURL,dashboard} = require('../context.js');
const html = readFileSync(join(__dirname,'..','index.html'),'utf8');
const script = readFileSync(join(__dirname,'..','context.js'),'utf8');
const day = '2026-12-18';
const asof = '2026-12-19T00:00:00+00:00';
const choice = (source,codes,actions) => ({source,label:source,enabled:true,open:false,day,
  items:codes.map(code => ({code,name:code})),actions});
const kr = choice('kiwoom-kr',['001','101','201','013'],['current','history','stream']);
const choices = [kr,choice('kiwoom-etf',['QQQ','ONEQ'],['history','stream']),
  choice('alpaca-etf',['QQQ','ONEQ'],['history','stream']),
  choice('alpaca-index',['NDX','VIX'],['current','history','stream']),choice('ecb',['USDKRW'],['daily'])];
const row = {id:'a'.repeat(32),source:'kiwoom-kr',label:'키움 국내 모의',code:'001',name:'코스피',
  kind:'지수',unit:'pt',interval:'1m',day,at:day+'T06:29:00Z',available_at:day+'T06:30:00Z',
  price:'2500.4',change_pct:'0.50',volatility_pct:'0.12',advances:320,declines:120,unchanged:20,
  count:382,missing:0,stale:true,exportable:true};
const state = {revision:3,order_enabled:false,busy:false,active:'idle',message:'',error:'',asof,choices,rows:[row]};
const input = {source:kr.source,codes:['001'],day,confirmed:true};
const header = 'code,day,price,available_at';
const line = 'COMP,2026-12-18,21000.5,2026-12-19T08:00:00+09:00';
const csv = [header,line].join('\n');

test('시장 환경은 별도 설정 섹션과 조회 전용 대시보드로 연결된다', () => {
  assert.match(html.split('id="settings-view"')[1].split('</main>')[0],/id="context-panel"/);
  const card = html.split('id="dash-context"')[1].split('</section>')[0];
  assert.match(card,/id="context-open"/);
  assert.doesNotMatch(card,/data-action|<input|<select/);
  assert.doesNotMatch(script,/localStorage|sessionStorage|innerHTML|https?:\/\//);
  assert.match(html,/ECB 기준환율로 계산한 참고용 원\/달러/);
});

test('주문 허용, 출처 혼선, 잘못된 행과 중복 자료 ID는 거부한다', () => {
  assert.equal(validState(state),true);
  for (const patch of [{order_enabled:true},{busy:true},{active:'order'},{revision:-1},{asof:'today'},
    {choices:[kr,kr]},{choices:[{...kr,actions:['buy']}]},{rows:[row,row]},
    {rows:[{...row,available_at:'2026-12-17T15:59:59Z'}]},{rows:[{...row,source:'live'}]},
    {rows:[{...row,price:'0'}]},{rows:[{...row,id:'../'}]}])
    assert.equal(validState({...state,...patch}),false);
});

test('동의 후 국내 3자리 업종을 추가하며 중복·미허용 코드와 네 번째 항목을 거부한다', () => {
  const codes = ['001','013','239'];
  assert.deepEqual(command(state,'current',{...input,codes,order:'buy',key:'unused'}),
    {action:'current',revision:3,source:'kiwoom-kr',codes,confirmed:true});
  for (const invalid of [[],['001','001'],['000'],['100'],['200'],['300'],['1'],['ABC'],['VIX'],[...codes,'201']])
    assert.equal(command(state,'current',{...input,codes:invalid}),null);
  for (const patch of [{confirmed:false},{confirmed:1},{source:'unknown'}])
    assert.equal(command(state,'current',{...input,...patch}),null);
  assert.equal(command({...state,choices:[{...kr,enabled:false}]},'current',input),null);
});

test('정규장 외에는 실시간 관찰만 막고 과거분에는 마지막 마감일을 적용한다', () => {
  assert.equal(command(state,'stream',input),null);
  assert.equal(command(state,'history',input).day,day);
  for (const value of ['2026-02-31','2026-12-19','']) assert.equal(command(state,'history',{...input,day:value}),null);
  const open = {...state,choices:[{...kr,open:true}]};
  assert.deepEqual(command(open,'stream',input),{action:'stream',revision:3,source:'kiwoom-kr',codes:['001'],confirmed:true});
  assert.equal(command(state,'current',input).day,undefined);
});

test('지수와 추종 ETF는 섞지 않고 ECB 일별 요청은 원/달러 한 가지로 제한한다', () => {
  for (const source of ['kiwoom-etf','alpaca-etf']) {
    assert.equal(command(state,'history',{...input,source,codes:['QQQ']}).source,source);
    assert.equal(command(state,'history',{...input,source,codes:['NDX']}),null);
  }
  const index = {...input,source:'alpaca-index'};
  assert.equal(command(state,'current',{...index,codes:['VIX']}).source,index.source);
  assert.equal(command(state,'history',{...index,codes:['QQQ']}),null);
  const ecb = {...input,source:'ecb',codes:['USDKRW']};
  assert.deepEqual(command(state,'daily',ecb),{action:'daily',revision:3,...ecb});
  assert.equal(command(state,'daily',{...ecb,day:'2026-11-02'}),null);
  assert.equal(command(state,'current',ecb),null);
});

test('합성 예제와 중지에는 수집 조건·사용자 입력·키가 전달되지 않는다', () => {
  assert.deepEqual(command(state,'demo',input),{action:'demo',revision:3});
  const active = {...state,busy:true,active:'history'};
  assert.deepEqual(command(active,'stop',input),{action:'stop',revision:3});
  for (const action of ['demo','history','import','stream','current','daily'])
    assert.equal(command(active,action,input),null);
  for (const action of ['stop','buy','order','submit','live']) assert.equal(command(state,action,input),null);
});

test('일별 CSV는 권한과 시간대가 있는 공개 시각을 확인하고 지정 필드만 요청한다', () => {
  assert.deepEqual(inspectCSV('\uFEFF' + csv.replace('\n','\r\n') + '\r\n'),{count:1,codes:['COMP']});
  assert.deepEqual(command(state,'import',{...input,csv,filename:'private.csv'}),{action:'import',revision:3,csv,confirmed:true});
  assert.equal(command(state,'import',{csv}),null);
  for (const value of [header,csv.replace('COMP','AAPL'),csv.replace('21000.5','-1'),csv.replace('+09:00',''),
    csv.replace('available_at','timestamp'),csv + '\n' + line,csv + ',secret','a'.repeat(256*1024+1),
    header + '\n' + (line + '\n').repeat(1001)]) assert.equal(inspectCSV(value),null);
});

test('대시보드는 합성과 아직 공개되지 않은 값을 빼고 출처별 최신 자료만 표시한다', () => {
  const sample = {...row,id:'b'.repeat(32),source:'demo'};
  const future = {...row,id:'c'.repeat(32),available_at:'2026-12-19T01:00:00Z'};
  const older = {...row,id:'d'.repeat(32),at:day+'T04:00:00Z'};
  const local = {...row,id:'e'.repeat(32),source:'csv'};
  assert.deepEqual(dashboard({...state,rows:[older,sample,future,row,local]}),[row,local]);
  assert.deepEqual(dashboard({...state,rows:[sample]}),[]);
  assert.equal(csvURL(row),'/context/bars.csv?id=' + row.id);
  assert.equal(csvURL({...row,id:'../bad'}),null);
  assert.equal(csvURL({...row,exportable:false}),null);
});

test('실시간 미저장 미리보기는 대시보드에 올리지 않고 CSV도 제한한다', () => {
  const preview = {...row,interval:'tick',action:'stream',exportable:false};
  const collecting = {...state,rows:[preview],busy:true,active:'stream'};
  assert.equal(validState(collecting),true);
  assert.deepEqual(dashboard(collecting),[]);
  assert.equal(csvURL(preview),null);
  assert.deepEqual(command(collecting,'stop'),{action:'stop',revision:3});
});

function probe(token = 'session') {
  const calls = [], nodes = {};
  const node = (name,textContent='') => ({name,textContent,checked:false,hidden:false,disabled:true,
    children:[],dataset:{},value:'',content:{cloneNode:() => ({})},setAttribute(){},
    append(...items){ this.children.push(...items); },
    replaceChildren(...items){ this.children = items; if (name === 'context-source') this.value = items[0]?.value || ''; },
    addEventListener(event,fn){ this['on'+event] = fn; },
    check(){ this.checked = true; this.oninput(); }});
  const get = id => {
    assert.ok(html.includes('id="' + id + '"'),id);
    return nodes[id] ??= node(id);
  };
  const ui = key => get('context-' + key);
  const document = {...node('document'),querySelectorAll:() => [get('show-settings')],createElement:node};
  const response = {ok:true,json:async () => state};
  get('settings-view').hidden = true;
  runInNewContext(script,{token,element:node,get,document,finished:false,location:{protocol:'http:'},
    TextEncoder,TextDecoder,AbortSignal,clock:new Intl.DateTimeFormat('ko-KR'),setInterval(){},
    Option:function(label,value) { this.value = value; },
    fetch:async (url,options) => { calls.push({url,options}); return response; }});
  function enter() {
    get('dashboard-view').hidden = true;
    get('settings-view').hidden = false;
    get('show-settings').onclick();
  }
  return {ui,get,document,calls,response,enter};
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('단독 파일 화면에서는 로컬 조회와 모든 수집을 시작하지 않는다', async () => {
  const {ui,calls} = probe('offline');
  await flush();
  assert.equal(calls.length,0);
  assert.match(ui('status').textContent,/Argos.exe/);
});

test('대시보드와 설정을 열면 로컬 GET만 실행하며 변경 또는 1회 요청 후 동의를 지운다', async () => {
  const {ui,get,calls,enter} = probe();
  await flush();
  assert.equal(get('dash-context-rows').children.length,1);
  enter();
  await flush();
  assert.equal(calls.length,2);
  assert.ok(calls.every(c => c.url === '/context' && !c.options.method && c.options.mode === 'same-origin'
    && c.options.headers['X-Argos-Session'] === 'session'));
  ui('items').children[0].children[0].check();
  assert.equal(ui('current').disabled,true);
  ui('consent').check();
  assert.equal(ui('current').disabled,false);
  ui('day').oninput();
  assert.equal(ui('consent').checked,false);
  ui('consent').check();
  ui('current').onclick();
  ui('current').onclick();
  await flush();
  assert.equal(ui('consent').checked,false);
  assert.equal(calls.length,3);
  assert.deepEqual(JSON.parse(calls[2].options.body),command(state,'current',input));
});

test('권한 없는 CSV는 전송하지 않고 파일을 교체하거나 탭을 닫으면 권한 확인을 해제한다', async () => {
  const {ui,document,calls,enter} = probe();
  await flush();
  enter();
  await flush();
  ui('file').files = [{size:csv.length,arrayBuffer:async () => new TextEncoder().encode(csv).buffer}];
  await ui('file').onchange();
  assert.equal(ui('import').disabled,true);
  ui('rights').check();
  assert.equal(ui('import').disabled,false);
  await ui('file').onchange();
  assert.equal(ui('rights').checked,false);
  ui('rights').check();
  document.hidden = true;
  document.onvisibilitychange();
  assert.equal(ui('import').disabled,true);
  assert.equal(ui('rights').checked,false);
  assert.equal(calls.length,2);
});

test('응답 오류 시 저장 자료와 수집 권한을 비우고 재전송하지 않는다', async () => {
  const {ui,get,enter,calls,response} = probe();
  await flush();
  enter();
  await flush();
  response.ok = false;
  response.status = 409;
  ui('demo').onclick();
  await flush();
  assert.equal(calls.length,3);
  assert.equal(ui('demo').disabled,true);
  assert.equal(ui('rows').children.length,0);
  assert.equal(get('dash-context-rows').children.length,0);
  assert.match(ui('error').textContent,/재전송하지/);
});
