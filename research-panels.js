'use strict';

// Public headlines and model experiments never receive order or subscription controls.
(() => {
  const id = value => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
  const code = value => typeof value === 'string' && /^[0-9]{6}$/.test(value);
  const num = (n,d=2) => Number.isFinite(n) ? n.toLocaleString('ko-KR',{maximumFractionDigits:d}) : '—';
  const pct = n => Number.isFinite(n) ? num(n,4) + '%' : '—';
  const safe = s => s && s.order_enabled === false && Number.isSafeInteger(s.revision)
    && s.revision >= 0 && typeof s.busy === 'boolean' && typeof s.error === 'string';
  const canAdd = (result,now) => result?.eligible === true && code(result.symbol)
    && id(result.story_id) && Date.parse(result.available_at) <= now && Date.parse(result.expires_at) > now;
  function extend(old,symbol) {
    const values = old.trim() ? old.trim().split(/[,\s]+/) : [];
    if (!values.every(code) || !code(symbol) || new Set(values).size !== values.length) return null;
    if (!values.includes(symbol)) values.push(symbol);
    return values.length <= 20 ? values.join(', ') : null;
  }
  function settings(source,raw,values) {
    const ids = source === 'archive' && raw.trim() ? raw.trim().split(/[,\s]+/) : [];
    if (!['synthetic','archive'].includes(source) || source === 'archive' && (ids.length < 3 || ids.length > 32
        || !ids.every(id) || new Set(ids).size !== ids.length)) return null;
    if (values.length !== 4 || !values.every(Number.isSafeInteger) || values[0] < 1 || values[0] > 50
        || values.slice(1).some(n => n < 0 || n > 1000)) return null;
    return {source,run_ids:ids,epochs:values[0],fee_bps:values[1],tax_bps:values[2],slippage_bps:values[3]};
  }
  const strategies = {hold:'단순 보유',rule:'고정 규칙',trade_q:'매매 Q',risk_q:'위험 Q'};
  const goodReport = r => r === null || (id(r?.run_id) && r.external_requests === 0 && r.promoted === false
    && r.periods && r.config && Array.isArray(r.results) && r.results.length > 0 && r.results.every(row =>
      Object.hasOwn(strategies,row.strategy) && ['test','validation'].includes(row.period) && Number.isInteger(row.seed)));
  if (typeof module !== 'undefined') {
    module.exports = {safe,canAdd,extend,settings,goodReport,pct};
    return;
  }
  if (token === 'offline' || location.protocol === 'file:' || !get('nr-provider') || !get('rl-source')) return;
  const nr = name => get('nr-'+name);
  const rl = name => get('rl-'+name);
  const stamp = value => Number.isFinite(Date.parse(value)) ? clock.format(new Date(value)) : '시각 미확인';
  function choices(node,pairs,selected=node.value) {
    const values = pairs.map(([key,label]) => new Option(label,String(key)));
    node.replaceChildren(...values);
    if (values.some(o=>o.value===selected)) node.value=selected;
  }
  function endpoint(path,field,validate,show,controls) {
    let current=null, waiting=false, timer=0;
    const api = {state:()=>current,waiting:()=>waiting,read:()=>request(),send:(action,fields={})=>{
      if (current) return request({action,revision:current.revision,...fields});
    }};
    async function request(body) {
      if (finished || waiting) return;
      clearTimeout(timer);
      waiting=true;
      field('error').textContent='';
      controls();
      const opts = {headers:{'X-Argos-Session':token},cache:'no-store',signal:AbortSignal.timeout(12000)};
      if (body) {
        opts.method='POST';
        opts.headers['Content-Type']='application/json';
        opts.body=JSON.stringify(body);
      }
      let reload=false;
      try {
        const response=await fetch('/'+path,opts);
        const data=await response.json();
        if (!response.ok || !safe(data) || !validate(data)) {
          reload=response.status===409;
          field('error').textContent=data.error || '최신 상태를 확인해주세요.';
          current=null;
          return;
        }
        current=data;
        field('error').textContent=data.error;
        show(data);
      } catch {
        current=null;
        field('error').textContent='응답을 확인하지 못했습니다. 요청을 다시 보내지 않았습니다. 상태를 새로고침하세요.';
      } finally {
        waiting=false;
        controls();
        if (current?.busy) timer=setTimeout(api.read,500);
        if (reload) field('message').textContent='상태 새로고침 후 다시 확인하세요.';
      }
    }
    get('show-'+path).addEventListener('click',api.read);
    field('refresh').addEventListener('click',api.read);
    return api;
  }
  const manual = new Map([['codex','Codex · 응답 가져오기'],['claude_code','Claude Code · 응답 가져오기']]);
  let selected='', previousStory='', previousProvider='';
  const provider = () => news.state()?.providers.find(p => p.id === nr('provider').value);
  const story = () => news.state()?.stories.find(item => item.id === selected);
  function newsControls() {
    const s=news.state(), p=provider(), article=story();
    const busy=!s || s.busy || news.waiting();
    const imported=manual.has(nr('provider').value);
    const show=!!s && s.active==='paste';
    const mapping=article && !code(article.symbol);
    nr('refresh').disabled=news.waiting();
    for (const k of ['provider','source','collect','clear','stock','answer']) nr(k).disabled=busy;
    nr('source-note').textContent=s?.sources.find(v=>v.id===nr('source').value)?.external
      ? '가져오기를 누르면 선택한 공개 RSS에서 최신 제목을 조회합니다.' : '인터넷 연결 없이 합성 제목으로 연습합니다.';
    nr('dialog').hidden=!show;
    for (const k of ['show_paste','cancel_paste']) nr(k).disabled=!show || news.waiting();
    nr('keybar').hidden=show || !p?.paid;
    nr('paste').disabled=busy || !p?.can_register;
    nr('paste').textContent=p?.registered ? 'Windows 키 교체' : 'Windows에 키 등록';
    nr('delete').disabled=busy || !p?.registered;
    nr('mapping').hidden=!mapping;
    nr('link').disabled=busy || !mapping || !code(nr('stock').value);
    nr('model').textContent=imported ? '도구를 자동 실행하지 않습니다. 요청문을 검토하고 JSON 응답만 가져오세요.'
      : p ? p.model + (p.paid ? (p.registered ? ' · 키 등록됨 · 유료' : ' · 키 등록 필요') : '') : '';
    nr('manual').hidden=!imported;
    nr('paid').hidden=!p?.paid;
    nr('confirm').disabled=busy || !p?.paid || !p?.registered || !article;
    nr('copy').disabled=busy || !article?.prompt;
    nr('analyze').textContent=imported ? '응답 검증 및 가져오기' : p?.paid ? '유료 분석 1회' : '선택한 제목 분석';
    nr('analyze').disabled=busy || !article || !code(article.symbol) || (imported
      ? !nr('answer').value.trim() : !p?.available || p.paid && (!nr('confirm').checked || s.budget.remaining<1));
    for (const b of nr('results').querySelectorAll('button'))
      b.disabled=busy || !canAdd(s?.results[Number(b.dataset.index)],Date.now());
  }
  function review() {
    const s=news.state(), article=story();
    if (previousStory!==selected || previousProvider!==nr('provider').value) {
      nr('answer').value='';
      nr('confirm').checked=false;
      previousStory=selected;
      previousProvider=nr('provider').value;
    }
    for (const b of nr('inbox').querySelectorAll('button')) b.setAttribute('aria-pressed',String(b.dataset.story===selected));
    nr('symbol').textContent=article?.symbol ? article.name+' · '+article.symbol : article ? '종목 미연결' : '선택 대기';
    nr('title').textContent=article ? article.title : '수집함에서 분석할 제목을 고르세요.';
    nr('meta').textContent=article ? article.source+' · 게시 '+stamp(article.occurred)+' · 수집 '+stamp(article.available) : '';
    nr('prompt').value=article?.prompt || '';
    const costs=s.budget.attempts.map(a=>a.cost_usd).filter(Number.isFinite);
    const unknown=s.budget.attempts.length-costs.length;
    nr('budget').textContent='유료 분석 잔여 '+s.budget.remaining+' / '+s.budget.limit+'회'
      +(costs.length?' · 추정 합계 $'+num(costs.reduce((sum,n)=>sum+n,0),6):'')
      +(unknown?' · 비용 미확인 '+unknown+'건':'');
    nr('memory').textContent='세션 기록 '+s.memory.count+' / '+s.memory.limit+'건';
    newsControls();
  }
  async function transfer(r) {
    const valid=()=>canAdd(r,Date.now()) && news.state()?.results.includes(r) && !news.state().busy
      && !news.waiting() && !get('newsroom-view').hidden;
    if (!valid()) return;
    const field=get('feed-symbols');
    const original=field.value, draft=extend(original,r.symbol);
    if (!draft) {
      nr('feedback').textContent='시세 수집의 코드와 종목 수, 실행 중인 작업을 확인하세요.';
      return;
    }
    const included=original.trim().split(/[,\s]+/).includes(r.symbol);
    const question=included?'은 이미 관심 목록에 있습니다. 시세 수집으로 이동할까요?'
      :'을 다음 시세 수집의 관심 목록에 추가할까요? 자동 구독은 시작되지 않습니다.';
    if (!confirm(r.name+' ('+r.symbol+')'+question)) return;
    try {
      const res=await fetch('/feed',{headers:{'X-Argos-Session':token},cache:'no-store',signal:AbortSignal.timeout(5000)});
      if (!res.ok || (await res.json()).busy!==false || !valid() || field.value!==original) throw Error();
    } catch {
      nr('feedback').textContent='시세 수집이 대기 중이고 후보가 유효한지 확인하세요. 목록을 변경하지 않았습니다.';
      return;
    }
    field.value=draft;
    field.dispatchEvent(new Event('input',{bubbles:true}));
    get('show-feed').click();
  }
  function showNews(s) {
    choices(nr('source'),s.sources.map(x=>[x.id,x.label]));
    choices(nr('provider'),[...s.providers.map(p=>[p.id,p.label]),...manual.entries()]);
    choices(nr('stock'),[['','종목 선택'],...(s.universe||[]).map(x=>[x.symbol,x.name+' · '+x.symbol])],'');
    nr('total').textContent=s.stories.length;
    nr('message').textContent=s.message;
    if (s.busy) nr('confirm').checked=false;
    if (!story()) selected=s.stories.find(x=>code(x.symbol))?.id || s.stories[0]?.id || '';
    const inbox=nr('inbox'), top=inbox.scrollTop;
    inbox.replaceChildren(...s.stories.map(item=>{
      const button=element('button','','rp-item');
      button.dataset.story=item.id;
      button.append(element('span',(item.name||'미연결')+' · '+stamp(item.occurred).slice(5,16)),element('b',item.title));
      button.addEventListener('click',()=>{if (!news.waiting() && !news.state()?.busy) {selected=item.id;review();}});
      return button;
    }));
    inbox.scrollTop=top;
    if (!s.stories.length) inbox.append(element('p','제목이 없습니다. 출처를 고른 뒤 가져오기를 누르세요.','rp-empty'));
    nr('empty').hidden=!!s.results.length;
    nr('results').replaceChildren(...s.results.map((r,i)=>{
      const row=element('article','','rp-candidate');
      const heading=element('div','');
      const tag=r.eligible ? '후보' : '보류';
      heading.append(element('strong',r.name+' · '+r.symbol),
        element('span',tag+' · 점수 '+num(r.score),r.eligible?'rp-seal':'ops-sub'));
      const text=element('div','');
      text.append(element('b',r.model),element('p',r.reason,'ops-note'),
        element('p',(Number.isFinite(r.cost_usd) ? '추정 $'+num(r.cost_usd,6) : '비용 미확인')+
          ' · 입력 '+num(r.input_tokens)+' / 출력 '+num(r.output_tokens)+' 토큰 · 유효 기한 '+stamp(r.expires_at),'ops-note'));
      row.append(heading,text);
      if (r.eligible) {
        const b=element('button','관심 종목에 추가');
        b.dataset.index=String(i);
        b.addEventListener('click',()=>transfer(r));
        row.append(b);
      }
      return row;
    }));
    review();
  }
  const news=endpoint('newsroom',nr,s=>Array.isArray(s.stories) && s.stories.every(x=>id(x.id))
    && Array.isArray(s.results) && Array.isArray(s.providers) && s.memory && s.budget,showNews,newsControls);
  nr('collect').onclick=()=>{selected='';nr('feedback').textContent='';news.send('collect',{source:nr('source').value});};
  nr('source').onchange=newsControls;
  nr('stock').onchange=newsControls;
  nr('provider').onchange=()=>{if(news.state())review();};
  nr('answer').oninput=nr('confirm').onchange=newsControls;
  nr('link').onclick=()=>news.send('link',{story_id:selected,symbol:nr('stock').value});
  nr('clear').onclick=()=>{if(confirm('현재 뉴스 세션의 수집·분석 기록을 지울까요?'))news.send('clear');};
  nr('copy').onclick=async()=>{
    try {await navigator.clipboard.writeText(nr('prompt').value);nr('feedback').textContent='분석 요청문을 복사했습니다.';}
    catch {nr('prompt').select();nr('feedback').textContent='요청문을 선택했습니다. Ctrl+C를 누르세요.';}
  };
  for (const action of ['paste','delete','show_paste','cancel_paste']) {
    nr(action).onclick=()=>{
      if (action==='delete' && !confirm('이 프로필의 선택한 AI 키를 Windows에서 삭제할까요?')) return;
      news.send(action,{provider:news.state().active_provider || nr('provider').value});
    };
  }
  nr('analyze').onclick=()=>{
    const option=nr('provider').value;
    const fields={provider:option,story_id:selected};
    if (manual.has(option)) {
      const answer=nr('answer').value;
      nr('answer').value='';
      news.send('import',{...fields,answer});
    } else {
      const confirmed=nr('confirm').checked && !!provider()?.paid;
      nr('confirm').checked=false;
      news.send('analyze',{...fields,confirmed});
    }
  };
  setInterval(()=>{ if (news.state() && !get('newsroom-view').hidden && !document.hidden) newsControls(); },5000);

  const source = s => s==='archive' ? '장중 기록' : '합성 시세';
  const selection = () => settings(rl('source').value,rl('runs').value,
    ['epochs','fee','tax','slip'].map(name=>rl(name).valueAsNumber));
  function labControls() {
    const s=studio.state(), busy=!s || s.busy || studio.waiting();
    rl('refresh').disabled=studio.waiting();
    rl('stop').disabled=studio.waiting() || !s?.busy;
    rl('train').disabled=busy || !selection();
    for (const k of ['source','epochs','fee','tax','slip','runs']) rl(k).disabled=busy;
    rl('archive').hidden=rl('source').value!=='archive';
    rl('history').disabled=busy || !s.history.length;
    rl('verify').disabled=rl('export').disabled=busy || !s.report;
    rl('rollback').disabled=busy || !s.report || s.selected===s.report.run_id;
    rl('note').textContent=selection()
      ? '1bp는 0.01%입니다. 학습한 정책은 연구용으로만 저장합니다.'
      : '훈련은 1~50회, 비용은 0~1,000bp의 정수로 입력하세요. 장중 기록은 서로 다른 실행 ID 3~32개가 필요합니다.';
  }
  function svgNode(tag,attrs) {
    const item=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for (const [key,value] of Object.entries(attrs)) item.setAttribute(key,String(value));
    return item;
  }
  function compareChart(rows) {
    const largest=Math.max(0.0001,...rows.flatMap(r=>[Math.abs(r.return_pct),r.mdd_pct]));
    const rowEls=rows.map(r=>{
      const row=element('div','','rp-comparison');
      const track=svgNode('svg',{viewBox:'0 0 400 30',preserveAspectRatio:'none','aria-hidden':'true'});
      for (const [v,y,category] of [[r.return_pct,4,r.return_pct<0?'loss':'gain'],[-r.mdd_pct,17,'risk']]) {
        const width=Math.abs(v)*193/largest;
        track.append(svgNode('rect',{x:v<0?200-width:200,y,width,height:9,rx:2,class:'rp-'+category}));
      }
      track.append(svgNode('line',{x1:200,x2:200,y1:0,y2:30,stroke:'currentColor'}));
      row.append(element('strong',strategies[r.strategy]),track,element('b',pct(r.return_pct)),
        element('span',pct(r.mdd_pct)));
      return row;
    });
    const head=element('div','','rp-comparison rp-axis');
    head.append(element('span','전략'),element('span','손실  ←  0  →  수익'),element('span','수익률'),element('span','낙폭'));
    rl('chart').replaceChildren(head,...rowEls);
  }
  function metrics() {
    const r=studio.state()?.report;
    if (!r) return;
    const rows=r.results.filter(x=>x.seed===+rl('seed').value && x.period===rl('period').value);
    compareChart(rows);
    const inactive=rows.filter(row=>row.fills===0).map(row=>strategies[row.strategy]);
    rl('no-trades').hidden=!inactive.length;
    rl('no-trades').textContent=inactive.length
      ? inactive.join(' · ')+' 전략은 이 구간에서 체결이 없었습니다. 수익률 비교 시 거래 횟수도 확인하세요.' : '';
    rl('results').replaceChildren(...rows.map(x=>{
      const tr=element('tr','');
      for (const cell of [strategies[x.strategy],pct(x.return_pct),pct(x.mdd_pct),num(x.sharpe,4),
        num(x.profit)+'원',num(x.fills),num(x.fees)+'원',num(x.taxes)+'원',num(x.slippage)+'원',
        pct(x.turnover_pct),pct(x.unseen_pct),num(x.p95_ms,4)+' ms']) tr.append(element('td',cell));
      return tr;
    }));
  }
  function drawStudio(s) {
    const r=s.report;
    const active=s.history.find(h=>h.run_id===s.selected);
    rl('active').textContent=active?'연구 기준  '+active.model_id.slice(0,10):'선택 모델 없음';
    rl('progress').hidden=!s.busy;
    rl('progress').value=s.progress;
    rl('message').textContent=s.message;
    rl('empty').hidden=!!r;
    rl('report').hidden=!r;
    const options=s.history.map(h=>[h.run_id,(h.run_id===s.selected?'기준 · ':'')+stamp(h.created)
      +' · '+source(h.source)+' · '+h.model_id.slice(0,8)+' · 매매 Q '+pct(h.return_pct)]);
    choices(rl('history'),options.length ? options : [['','저장된 모델이 없습니다.']],r?.run_id || '');
    rl('status').textContent=r ? r.verified ? '재생 일치' : '검증 전' : '';
    rl('version').textContent='';
    if (!r) return;
    const c=r.config;
    rl('version').textContent=[source(r.source), '모델 '+r.model_id.slice(0,12),'입력 '+r.input_id.slice(0,12),
      c.epochs+'회 학습','수수료·세금·슬리피지 '+[c.fee_bps,c.tax_bps,c.slippage_bps].join(' / ')+'bp'].join(' · ');
    choices(rl('seed'),r.seeds.map(seed=>[seed,'시드 '+seed]));
    rl('split').replaceChildren(...[['train','훈련'],['validation','검증'],['test','최종 평가']].map(([key,label])=>{
      const cell=element('div','');
      cell.append(element('dt',label+' · '+r.days[key].length+'일'),element('dd',r.periods[key]+'구간'));
      return cell;
    }));
    const compare=s.comparison ? ' · 기준 대비 매매 Q 중앙값 차이  수익률 '+num(s.comparison.return_pp,4)
      +'%p / 낙폭 '+num(s.comparison.mdd_pp,4)+'%p' : '';
    rl('decision').textContent=r.decision+compare+' · 샤프는 5분 수익률 기준이며 연율화하지 않았습니다. 회색 막대는 최대 낙폭입니다.';
    metrics();
  }
  const studio=endpoint('studio',rl,s=>Array.isArray(s.history) && goodReport(s.report),drawStudio,labControls);
  for (const key of ['source','epochs','fee','tax','slip','runs']) rl(key).oninput=labControls;
  rl('source').onchange=labControls;
  rl('train').onclick=()=>{const draft=selection(); if(draft) studio.send('train',draft);};
  rl('history').onchange=()=>{if (id(rl('history').value)) studio.send('select',{run_id:rl('history').value});};
  rl('stop').onclick=()=>studio.send('stop');
  rl('verify').onclick=()=>studio.send('verify',{run_id:studio.state().report.run_id});
  rl('rollback').onclick=()=>{
    if(confirm('현재 보고 있는 버전을 연구 기준으로 복원할까요? 거래 설정은 그대로 유지됩니다.'))
      studio.send('rollback',{run_id:studio.state().report.run_id});
  };
  rl('period').onchange=rl('seed').onchange=metrics;
  rl('export').onclick=async()=>{
    const rid=studio.state()?.report?.run_id;
    if (!id(rid)) return;
    try {
      const res=await fetch('/studio/export?run_id='+rid,{headers:{'X-Argos-Session':token},
        cache:'no-store',signal:AbortSignal.timeout(15000)});
      if (!res.ok) throw Error();
      const archive=await res.json();
      if (!goodReport(archive.report) || archive.report?.run_id!==rid || studio.state()?.report?.run_id!==rid)
        throw Error();
      const a=element('a','');
      a.href=URL.createObjectURL(new Blob([JSON.stringify(archive)],{type:'application/json'}));
      a.download='argos-studio-'+rid+'.json';
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),3000);
    } catch {
      rl('error').textContent='모델과 입력 기록을 대조할 수 없습니다. 새로고침 후 다시 확인하세요.';
    }
  };
})();
