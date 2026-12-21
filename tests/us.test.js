'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {runInNewContext} = require('node:vm');
const {validState,command,parseSymbols,csvURL,display} = require('../us.js');
const html = readFileSync(join(__dirname,'..','index.html'),'utf8');
const js = readFileSync(join(__dirname,'..','us.js'),'utf8');
const day = '2026-12-21';
const at = new Date().toISOString();
const s = {revision:8,enabled:true,registered:{kiwoom:true,alpaca:true},busy:false,active:'idle',
  message:'',error:'',symbols:['AAPL','MSFT'],day,latest:day,fees:null,fx:{rate:'',fee_bps:0,at:null},
  market:{open:true,day:'2026-12-22',label:'정규장'},order_enabled:false,
  accounts:{kiwoom:null,alpaca:null},total:null,bars:[],quotes:[],comparisons:[]};
const account = {suffix:'0X12',cash:'400.15',equity:'500.15',available:null,estimated:true,at,
  positions:[{symbol:'AAPL',qty:'0.5',price:'200',avg:'196.0001'}]};
const bar = {provider:'kiwoom',symbol:'AAPL',day,count:389,missing:1,close:'200',volume:2022};
const quote = {provider:'alpaca',symbol:'AAPL',at,price:'200.02',bid:null,ask:'200.03',stale:true};
const snapshot = {...s,accounts:{kiwoom:null,alpaca:account},
  fx:{rate:'1300',fee_bps:10,at},
  total:{usd:'500.15',krw:'650195',fee:'650',net:'649545',providers:1,local_krw:'10000000',combined_krw:'10650195'},
  bars:[bar,{...bar,provider:'alpaca',close:'200.02',volume:2019}],
  quotes:[quote],comparisons:[{symbol:'AAPL',day,minutes:389,price_gap_bps:'1',volume_gap:-3}]};
const form = {provider:'both',day,symbols:'AAPL, MSFT',confirmed:true};
const zero = {bps:'0',minimum:'0',per_share:'0',extras:'0'};
const plan = {price:'200',qty:1,kiwoom:{...zero,bps:'25'},alpaca:zero};
const costs = {...plan,rows:[
  {provider:'kiwoom',buy:'0.5',sell:'0.5',total:'1',breakeven_bps:'50'},
  {provider:'alpaca',buy:'0',sell:'0',total:'0',breakeven_bps:'0'}]};

test('미국 설정은 모의투자만 제공하며 키 입력과 클립보드 접근을 하지 않는다', () => {
  assert.match(html.split('id="settings-view"')[1].split('</main>')[0],/id="us-panel"/);
  const template = html.split('id="us-content"')[1].split('</template>')[0];
  assert.doesNotMatch(template,/password|textarea|contenteditable|data-action|<form/);
  for (const [_,id] of template.matchAll(/<input[^>]*? id="us-([^"]+)"/g))
    assert.match(id,/^(?:(?:kiwoom|alpaca)-(?:consent|suffix|bps|minimum|per_share|extras)|symbols|rate|fee|consent|day|price|qty)$/);
  assert.doesNotMatch(js,/clipboard|localStorage|sessionStorage|innerHTML|prompt\(|https?:\/\//);
  assert.match(html,/<script src="us.js" defer>/);
});

test('국내 계좌, 주문 가능 상태, 공급자 혼선, 전체 계좌번호를 표시하지 않는다', () => {
  assert.equal(validState(s),true);
  assert.equal(validState(snapshot),true);
  for (const patch of [{order_enabled:true},{active:'trade',busy:true},{busy:true},{revision:-1},
    {market:{...s.market,day:'2026-02-30'}},{bars:[{...bar,provider:'both'}]},
    {accounts:{...s.accounts,alpaca:{...account,suffix:'12345678'}}},
    {registered:{kiwoom:true,alpaca:false}},{quotes:[{...quote,price:'<script>'}]},
    {total:{...snapshot.total,providers:2}},{accounts:{kiwoom:null,alpaca:null}}])
    assert.equal(validState({...snapshot,...patch}),false);
  for (const action of ['buy','sell','submit','order','live','cancel','enable','transfer','show','stop'])
    assert.equal(command(s,action,form),null);
});

test('Windows 키 등록·삭제는 대상과 상태 버전만 전달한다', () => {
  for (const provider of ['kiwoom','alpaca']) for (const action of ['paste','delete']) {
    const fields = {provider,suffix:'1234',secret:'ignored',key:'ignored',url:'ignored'};
    assert.deepEqual(command(s,action,fields),{action,provider,revision:8});
    assert.equal(command({...s,enabled:false},action,fields),null);
  }
  assert.equal(command(s,'paste',form),null);
  assert.equal(command({...s,registered:{kiwoom:false,alpaca:false}},'delete',{provider:'kiwoom'}),null);
});

test('입력 창 다시 표시와 작업 중지만 처리 중 허용한다', () => {
  for (const active of ['paste','history','stream','balance']) {
    const busy = {...s,busy:true,active};
    assert.deepEqual(command(busy,'stop',form),{action:'stop',revision:8});
    assert.deepEqual(command(busy,'show',form),active === 'paste' ? {action:'show',revision:8} : null);
    for (const op of ['history','stream','balance','watch','paste','delete','clear'])
      assert.equal(command(busy,op,form),null);
  }
});

test('조회할 미국 모의 계좌 하나의 끝 4자리와 동의를 모두 요구한다', () => {
  const input = {...form,provider:'alpaca',suffix:'0A21'};
  assert.deepEqual(command(s,'balance',input),{action:'balance',revision:8,provider:'alpaca',suffix:'0A21',confirmed:true});
  for (const change of [{suffix:'12345'},{suffix:'123'},{suffix:'1*23'},{suffix:1234},
    {provider:'kiwoom'},{provider:'both'},{provider:'live'},{confirmed:false},{confirmed:1}])
    assert.equal(command(s,'balance',{...input,...change}),null);
});

test('관심 종목과 환율 설정은 외부 연결이 없어도 유효한 입력만 저장한다', () => {
  const local = {...s,enabled:false};
  assert.deepEqual(command(local,'watch',{symbols:'brk.b, BRK-A aapl'}),
    {action:'watch',revision:8,symbols:['BRK.B','BRK-A','AAPL']});
  for (const input of ['','A,,B','A, a','abc123','ABCDEF','A.AA','A B C D','005930',null])
    assert.equal(parseSymbols(input),null);
  const fx = {rate:'1234.0100',fee_bps:1000};
  assert.deepEqual(command(local,'fx',fx),{action:'fx',revision:8,...fx});
  for (const invalid of [{rate:0},{rate:'0'},{rate:'1.12345'},{rate:'1e2'},{rate:'-1'},
    {fee_bps:-1},{fee_bps:1.2},{fee_bps:1001},{fee_bps:'10'}])
    assert.equal(command(local,'fx',{...fx,...invalid}),null);
  assert.deepEqual(command(local,'clear',form),{action:'clear',revision:8});
});

test('뉴욕 거래일 기준 과거분과 장중 관찰을 구분하고 미등록 출처와 미저장 종목을 막는다', () => {
  for (const provider of ['kiwoom','alpaca','both']) {
    const input = {...form,provider};
    const body = {revision:8,provider,confirmed:true};
    assert.deepEqual(command(s,'history',input),{...body,action:'history',day});
    assert.deepEqual(command(s,'stream',input),{...body,action:'stream'});
  }
  const closed = {...s,market:{...s.market,open:false}};
  assert.equal(command(closed,'stream',form),null);
  assert.equal(command(closed,'history',form).day,day);
  assert.equal(command({...closed,latest:s.market.day},'history',{...form,day:s.market.day}).day,s.market.day);
  for (const invalid of [s.market.day,'2026-12-23','2026-02-31','20261221'])
    assert.equal(command(s,'history',{...form,day:invalid}),null);
  for (const action of ['history','stream']) {
    for (const patch of [{symbols:'META'},{provider:'unknown'},{confirmed:false}])
      assert.equal(command(s,action,{...form,...patch}),null);
    for (const patch of [{enabled:false},{registered:{kiwoom:true,alpaca:false}},{order_enabled:true}])
      assert.equal(command({...s,...patch},action,form),null);
  }
});

test('외부 연결 없이 가격·수량과 양사 비용 입력만 서버로 전송한다', () => {
  const local = {...s,enabled:false};
  const custom = {...plan,alpaca:{bps:'0',per_share:'0.0001',minimum:'0.10',extras:'0.01'}};
  const input = {...custom,approved:true,rows:costs.rows,kiwoom:{...custom.kiwoom,order:'ignored'}};
  assert.deepEqual(command(local,'fees',input),{action:'fees',revision:8,...custom});
  for (const change of [{qty:0},{qty:1.5},{qty:2**53},{price:'-0.1'},{price:'0'},{price:200},{price:'1e6'},
    {kiwoom:null},{alpaca:{...zero,extras:'-1'}},{kiwoom:{...zero,minimum:'1.1234567890123'}}])
    assert.equal(command(local,'fees',{...input,...change}),null);
  assert.equal(command({...s,active:'stream',busy:true},'fees',input),null);
});

test('수수료 비교에는 공급자별 유효한 결과 한 행씩만 허용한다', () => {
  assert.equal(validState({...s,fees:costs}),true);
  const [first,last] = costs.rows;
  for (const rows of [[],[first],[first,first],[first,{...last,total:'-1'}],[first,{...last,provider:'unknown'}]])
    assert.equal(validState({...s,fees:{...costs,rows}}),false);
});

test('CSV 주소에 검증된 공급자·종목·거래일만 포함한다', () => {
  assert.equal(csvURL({...bar,suffix:'1234'}),'/us/bars.csv?provider=kiwoom&symbol=AAPL&day=' + day);
  for (const change of [{count:0},{provider:'both'},{symbol:'../x'},{day:day+'&other=1'}])
    assert.equal(csvURL({...bar,...change}),null);
});

test('누락 금액은 0과 구분하고 긴 소수와 음수의 정밀도를 보존한다', () => {
  assert.equal(display(null,'원'),'—');
  assert.equal(display(0,'원'),'0원');
  assert.equal(display('-123456789012345678.0010',' USD'),'-123,456,789,012,345,678.0010 USD');
});

// Small DOM probe with in-memory responses only. All IDs have to exist in the real HTML.
function probe(initial,token = 'session') {
  const calls = [], nodes = {}, ticks = [];
  const node = (name,content = '') => ({name,textContent:content,value:'',checked:false,disabled:true,
    dataset:{},children:[],classList:{toggle(){}},setAttribute(){},content:{cloneNode:() => ({})},
    append(...items) { this.children.push(...items); },replaceChildren(...items) { this.children = items; },
    addEventListener(event,fn) { this['on' + event] = fn; },
    input(value) { this[typeof value === 'boolean' ? 'checked' : 'value'] = value; this.oninput(); }});
  const get = id => {
    assert.ok(html.includes('id="' + id + '"'),id);
    return nodes[id] ??= node(id);
  };
  const ui = key => get('us-' + key);
  for (const [,id,value] of html.matchAll(/<input id="us-([^"]+)"[^>]+value="([^"]+)"/g))
    ui(id).value = value;
  ui('provider').value = 'kiwoom';
  const document = {...node('document'),hidden:false,querySelectorAll:() => [get('show-settings')]};
  const response = {ok:true,json:async () => initial};
  runInNewContext(js,{get,token,document,element:node,location:{protocol:'http:'},finished:false,
    confirm:() => true,AbortSignal,URLSearchParams,setInterval:fn => ticks.push(fn),
    fetch:async (url,options) => { calls.push({url,options}); return response; }});
  return {ui,get,calls,response,document,tick:ticks[0]};
}
const flushed = () => new Promise(resolve => setImmediate(resolve));

test('정적 화면에서는 모의 계좌 상태 조회도 실행하지 않는다', async () => {
  const {ui,calls} = probe(s,'offline');
  await flushed();
  assert.equal(calls.length,0);
  assert.equal(ui('watch').disabled,true);
  assert.match(ui('status').textContent,/Argos.exe/);
});

test('조회 동의는 변경과 요청 직후 해제하며 재클릭과 재전송을 막는다', async () => {
  const {ui,calls,response} = probe(s);
  await flushed();
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'/us');
  assert.equal(calls[0].options.headers['X-Argos-Session'],'session');
  assert.equal(calls[0].options.mode,'same-origin');
  assert.equal(ui('history').disabled,true);
  ui('consent').input(true);
  assert.equal(ui('history').disabled,false);
  ui('provider').input('both');
  assert.equal(ui('consent').checked,false);
  ui('consent').input(true);
  response.ok = false;
  ui('history').onclick();
  ui('history').onclick();
  await flushed();
  assert.equal(calls.length,2);
  assert.deepEqual(JSON.parse(calls[1].options.body),command(s,'history',form));
  assert.equal(ui('consent').checked,false);
  assert.equal(ui('history').disabled,true);
  assert.match(ui('error').textContent,/재전송하지/);
});

test('추산 순자산, 비용 차감 전후, 국내 연습 계좌 합계와 지연·누락을 구분한다', async () => {
  const {ui,document} = probe(snapshot);
  await flushed();
  assert.match(ui('coverage').textContent,/추산/);
  assert.equal(ui('total').children[3].children[1].textContent,'649,545원');
  assert.equal(ui('combined').children[2].children[1].textContent,'10,650,195원');
  assert.equal(ui('positions').children[0].children[2].children[0],'0.5');
  assert.equal(ui('bars').children.length,2);
  assert.equal(ui('comparisons').children[0].children[4].children[0],'-3');
  assert.equal(ui('quotes').children[0].children[3].children[0],'—');
  assert.match(ui('warning').textContent,/지연.*누락/);
  document.hidden = true;
  document.onvisibilitychange();
  for (const key of ['total','positions','combined']) assert.equal(ui(key).children.length,0);
});

test('새 계좌 확인 중 과거 응답이 도착해도 이전 잔고가 돌아오지 않는다', async () => {
  const {ui,response,calls} = probe(snapshot);
  await flushed();
  let release;
  response.json = () => new Promise(resolve => { release = resolve; });
  ui('refresh').onclick();
  await flushed();
  response.json = async () => ({...s,revision:9,busy:true,active:'balance'});
  ui('kiwoom-suffix').input('0123');
  ui('kiwoom-consent').input(true);
  ui('kiwoom-balance').onclick();
  assert.equal(ui('total').children.length,0);
  assert.equal(ui('kiwoom-consent').checked,false);
  assert.equal(ui('kiwoom-suffix').value,'');
  await flushed();
  release(snapshot);
  await flushed();
  assert.equal(calls.length,3);
  assert.equal(ui('stop').disabled,false);
  assert.equal(ui('total').children.length,0);
  assert.equal(ui('combined').children.length,0);
});

test('계좌 끝 4자리를 바꾸면 해당 계좌의 동의를 취소한다', async () => {
  const {ui,calls} = probe(s);
  await flushed();
  assert.equal(ui('kiwoom-consent').disabled,true);
  ui('kiwoom-suffix').input('0123');
  ui('kiwoom-consent').input(true);
  assert.equal(ui('kiwoom-balance').disabled,false);
  ui('kiwoom-suffix').input('0456');
  assert.equal(ui('kiwoom-consent').checked,false);
  assert.equal(ui('kiwoom-balance').disabled,true);
  assert.equal(calls.length,1);
});

test('확인 후 5분이 지난 잔고가 늦게 전달되어도 보유 종목과 합계를 숨긴다', async () => {
  const expired = {...account,at:new Date(Date.now() - 301000).toISOString()};
  const {ui} = probe({...snapshot,accounts:{kiwoom:null,alpaca:expired}});
  await flushed();
  assert.equal(ui('watch').disabled,false);
  for (const key of ['positions','total','combined']) assert.equal(ui(key).children.length,0);
});

test('예시값은 버튼을 누를 때만 계산하고 편집하면 이전 결과를 숨긴다', async () => {
  const {ui,calls,response} = probe({...s,enabled:false});
  await flushed();
  assert.equal(calls.length,1);
  assert.equal(ui('fees').disabled,false);
  response.json = async () => ({...s,revision:9,fees:costs});
  ui('fees').onclick();
  await flushed();
  assert.deepEqual(JSON.parse(calls[1].options.body),{action:'fees',revision:8,...plan});
  assert.equal(ui('fees-result').hidden,false);
  assert.equal(ui('fee-rows').children[0].children[4].children[0],'50');
  ui('kiwoom-per_share').input('0.01');
  assert.equal(ui('fees-result').hidden,true);
  ui('qty').input('1.2');
  assert.equal(ui('fees').disabled,true);
  assert.equal(calls.length,2);
});

test('첫 공통 종가를 예시에 사용하고 직접 수정한 단가는 새로고침으로 덮어쓰지 않는다', async () => {
  const sample = {...snapshot,comparisons:[{...snapshot.comparisons[0],reference_price:'201.75'}]};
  const {ui,calls} = probe(sample);
  await flushed();
  assert.equal(ui('price').value,'201.75');
  ui('price').input('123.45');
  ui('refresh').onclick();
  await flushed();
  assert.equal(ui('price').value,'123.45');
  ui('reference').onclick();
  assert.equal(ui('price').value,'201.75');
  assert.equal(calls.length,2);
});
