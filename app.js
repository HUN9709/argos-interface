'use strict';
const get=id=>document.getElementById(id);
const token=document.querySelector('meta[name=stock-session]').content;
const names={controller:'시스템 제어',investment:'투자 분석',data:'데이터',trading:'매매 엔진',ai:'AI 평가'};
const money=n=>n.toLocaleString('ko-KR')+'원';
let state=null, busy=false, finished=false;
function note(text,error=false){
  get('message').textContent=text;
  get('message').classList.toggle('error',error);
}
function paint(){
  const s=state, active=!!s?.paper_enabled, review=!!s?.review;
  get('link').textContent=finished?'앱 종료':s?'로컬 앱 연결됨':'앱 미연결';
  get('status').textContent=active?'모의투자 켜짐':review?'실전 준비 · 거래 꺼짐':'거래 꺼짐';
  get('status').classList.toggle('on',active);
  get('paper').textContent=active?'켜짐':'꺼짐';
  get('review').textContent=review?'준비 화면 닫기':'준비 화면 열기';
  get('paper').setAttribute('aria-checked',String(active));
  get('review').setAttribute('aria-checked',String(review));
  get('preflight').hidden=!review;
  for(const b of document.querySelectorAll('button')){
    const a=b.dataset.action;
    b.disabled=busy||finished||!s||a==='live'||(b.id==='paper'&&review)||(b.id==='review'&&active)
      ||(a==='buy'&&(!active||s.held>=10))||(a==='sell'&&(!active||s.held<=0));
  }
  if(!s)return;
  get('reason').textContent=active?'모의투자를 끈 뒤 실전 준비 항목을 확인할 수 있습니다.':s.live_reason;
  get('cash').textContent=money(s.cash);
  get('held').textContent=s.held+'주';
  get('price').textContent=money(s.price);
  get('count').textContent=s.count+'건';
  get('fills').replaceChildren(...s.receipts.slice().reverse().map(r=>{
    const line=document.createElement('div');line.className='fill';
    line.textContent='#'+r.id+'　모의 '+(r.action==='buy'?'매수':'매도')+' 1주　·　'+money(r.price)+'　·　체결 후 '+r.held+'주';
    return line;
  }));
}
async function request(action){
  if(busy||finished)return;
  busy=true;
  paint();
  try{
    const opts={headers:{'X-Stock-Session':token},signal:AbortSignal.timeout(6000)};
    if(action){
      opts.method='POST';
      opts.headers['Content-Type']='application/json';
      opts.body=JSON.stringify({action,revision:state.revision});
    }
    const response=await fetch(action?'/command':'/state',opts);
    const body=await response.json(), next=action?body.state:body;
    if(!next||typeof next.revision!=='number')throw Error();
    const changed=state?.revision!==next.revision;
    state=next;
    if(!response.ok)note(body.error||'요청을 거부했습니다.',true);
    else if(body.demo)get('out-'+action).textContent=body.demo.summary;
    else if(next.exiting){
      finished=true;
      note('앱을 종료했습니다. 이 창을 닫으세요.');
    }else if(changed||action)note(next.paper_enabled?
      '로컬 모의 주문만 가능합니다. 모의투자를 끄면 신규 주문이 차단됩니다.':
      '신규 주문이 차단되어 있습니다. 모의투자를 켜면 가상 자금으로 시험할 수 있습니다.');
  }catch{
    state=null;
    note('앱과 연결이 끊어졌습니다. 요청을 자동 재전송하지 않습니다. 실행 상태를 확인하세요.',true);
  }finally{busy=false;paint();}
}
for(const [id,name] of Object.entries(names)){
  const row=document.createElement('div');row.className='demo';
  const heading=document.createElement('b');heading.textContent=name;
  const result=document.createElement('span');result.id='out-'+id;result.textContent='실행 대기';result.setAttribute('aria-live','polite');
  const button=document.createElement('button');button.dataset.action=id;
  button.textContent='예제 실행';button.disabled=true;button.setAttribute('aria-label',name+' 예제 실행');
  row.append(heading,result,button);get('demos').append(row);
}
document.addEventListener('click',e=>{
  const b=e.target.closest('button');
  if(!b||b.disabled||!state)return;
  if(b.dataset.action==='exit'&&!confirm('가상 계좌를 초기화하고 앱을 종료할까요?'))return;
  if(b.id==='paper')request(state.paper_enabled?'off':'paper');
  else if(b.id==='review')request(state.review?'off':'review');
  else request(b.dataset.action);
});
if(token==='offline'||location.protocol==='file:'){
  paint();
  note('화면 단독 실행 중입니다. 예시 대시보드를 열거나 Stock.exe로 통합 앱을 실행하세요.');
}else{
  request();
  setInterval(()=>request(),4000);
}
