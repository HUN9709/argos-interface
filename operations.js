'use strict';

// A read-only view of the paper account and the fixed observation journal.
// The rehearsal endpoint accepts only a scenario, never an existing decision ID.
(() => {
  const actions = {buy:'매수',sell:'매도',keep:'유지',defer:'보류'};
  const intents = {KEEP:'유지',ABSTAIN:'보류',INCREASE_TO:'증액',EXIT:'청산'};
  const sources = {normal:'합성 · 정상',gap:'합성 · 단절과 복구',stream:'구독 기록'};
  const sourceLabel = r => r.source === 'stream'
    ? r.assessment.live ? '키움 모의 · 실수신 기록' : '구독 기록 · 실수신 검증 제외'
    : sources[r.source];
  const stages = {idle:'관찰 대기',watch:'수집 관찰 중',demo:'합성 관찰 중',rehearse:'로컬 대조 중',
    kiwoom_fixture:'키움 규격 로컬 시험 중',inspect:'기록 평가 중',verify:'판단 재생 중'};
  const scenarios = ['normal','reject','unknown','blocked'];
  const integer = n => Number.isSafeInteger(n) && n >= 0;
  const text = s => typeof s === 'string';
  const code = id => text(id) && /^[0-9a-f]{32}$/.test(id);
  const date = s => text(s) && Number.isFinite(Date.parse(s));
  const entry = r => code(r?.run_id) && Object.hasOwn(sources,r.source) && date(r.started);
  const identified = row => code(row?.decision_id) && /^\d{6}$/.test(row.symbol) && date(row.occurred)
    && date(row.deadline) && integer(row.cutoff_seq) && (row.price === null || integer(row.price))
    && Object.hasOwn(actions,row.action) && Object.hasOwn(intents,row.intent) && text(row.reason)
    && integer(row.approved) && integer(row.requested) && row.approved <= row.requested
    && row.valid === (row.action !== 'defer') && (!row.approved || ['buy','sell'].includes(row.action));

  function validReport(r) {
    const e = r?.evaluation, x = r?.rehearsal;
    return entry(r) && r.order_enabled === false && r.external_requests === 0 && e?.version === 'observation.v1' && e.source === r.source && e.run_id === r.run_id
      && text(e.strategy) && e.external_requests === 0 && e.account && integer(e.account.cash)
      && integer(e.account.available) && integer(e.account.reserved) && Array.isArray(e.unobserved)
      && Array.isArray(e.rows) && e.scheduled === e.rows.length && e.rows.every(identified)
      && e.valid === e.rows.filter(row => row.valid).length && e.deferred === e.scheduled - e.valid
      && e.approved === e.rows.filter(row => row.approved).length && text(r.assessment?.reason)
      && (x === null || (x?.environment === 'local' && x.external_requests === 0 && x.locked === true
        && (!Object.hasOwn(x,'transport') || x.transport === 'loopback')
        && scenarios.includes(x.scenario) && Array.isArray(x.events) && typeof x.reconciled === 'boolean'
        && [x.cash,x.reserved,x.available,x.fees,x.taxes,x.filled,x.qty].every(integer)
        && x.cash === x.reserved + x.available && x.filled <= x.qty && Array.isArray(x.fill_ids)
        && (!x.decision_id || e.rows.some(row => row.decision_id === x.decision_id))));
  }

  function validState(s) {
    return s?.order_enabled === false && integer(s.revision) && Object.hasOwn(stages,s.active)
      && typeof s.busy === 'boolean' && text(s.lock_reason) && text(s.error) && text(s.message)
      && Array.isArray(s.recent) && s.recent.every(entry) && Array.isArray(s.events)
      && (s.report === null || validReport(s.report));
  }

  function command(s,action,value) {
    if (!s || s.order_enabled !== false || !integer(s.revision)) return null;
    const base = {action, revision:s.revision};
    if (action === 'stop') return s.busy && s.active !== 'idle' ? base : null;
    if (s.busy || s.active !== 'idle') return null;
    if ((action === 'demo' && ['normal','gap'].includes(value)) ||
        (['rehearse','kiwoom_fixture'].includes(action) && scenarios.includes(value))) return {...base,scenario:value};
    if (action === 'inspect' && code(value)) return {...base,run_id:value};
    if (action === 'verify' && s.report?.complete && code(s.report?.run_id)) return {...base,run_id:s.report.run_id};
    return null;
  }

  const bySymbol = (rows,symbol,action = '') => rows.filter(row => row.symbol === symbol
    && (!action || row.action === action)).sort((a,b) => Date.parse(a.occurred) - Date.parse(b.occurred));
  const ms = value => Number.isFinite(value) ? value.toLocaleString('ko-KR') + ' ms' : '미측정';
  const won = value => Number.isFinite(value) ? value.toLocaleString('ko-KR') + '원' : '—';
  const qty = value => integer(value) ? value.toLocaleString('ko-KR') + '주' : '—';
  const symbol = value => ({'005930':'삼성전자','000660':'SK하이닉스'}[value] || value) + (['005930','000660'].includes(value) ? ' · ' + value : '');

  function allocation(s) {
    if (!integer(s?.cash) || !integer(s.equity) || !Array.isArray(s.assets)) return null;
    const rows = [{name:'현금',value:s.cash}];
    for (const item of s.assets) {
      if (!integer(item?.held) || !integer(item.price) || !text(item.name)) return null;
      if (item.held) rows.push({name:item.name,value:item.held*item.price});
    }
    if (rows.reduce((n,row) => n+row.value,0) !== s.equity) return null;
    return rows.map(row => ({...row,share:s.equity ? row.value/s.equity : null}));
  }

  const ledgerDay = value => date(value) && new Date(value).toISOString().slice(0,10) === value;

  // The paper ledger already excludes deposits and withdrawals from each daily profit.
  function series(s) {
    if (!Array.isArray(s?.daily) || !ledgerDay(s.day) || !Number.isSafeInteger(s.day_profit)) return [];
    const days = s.daily.slice(-13);
    let previous = '';
    for (const day of days) {
      if (!ledgerDay(day?.day) || previous >= day.day || day.day >= s.day || !Number.isSafeInteger(day.profit)) return [];
      previous = day.day;
    }
    return [...days,{day:s.day,profit:s.day_profit}];
  }

  // The broker's mock ledger is never combined with local rehearsals, trade controls or replay.
  const mockStates = {empty:'저장된 키움 모의 주문 기록이 없습니다.',watching:'새 판단 대기 중',
    pending:'주문 결과 확인 중',blocked:'신규 주문 차단 · 대조 필요',matched:'대조 일치',
    stopped:'검증 중지',partial:'일부 항목 확인 필요'};
  const mockActions = {submit:'매수',amend:'정정',cancel:'취소'};
  const mockOrders = {pending:'대기',accepted:'접수',rejected:'거절',unknown:'미확인',
    filled:'체결',cancelled:'취소',amended:'정정'};
  const masked = id => text(id) && /^[*•…]{1,16}\d{0,4}$/.test(id) ? id : '—';
  const optional = v => v === null || integer(v);
  const mockTime = t => t === null || (date(t) && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d\d:\d\d)$/.test(t));

  function mock54View(s) {
    if (s?.environment !== 'kiwoom-mock' || s.locked !== true || s.account !== 'default'
        || ![undefined,'unverified','switched','verified'].includes(s.account_state)
        || s.strategy !== 'price-volume.5m.v1' || s.symbol !== '005930'
        || !text(s.status) || !Object.hasOwn(mockStates,s.status)
        || ![s.updated,s.last_ok,s.expires_at].every(mockTime)
        || ![s.max_qty,s.max_price,s.max_total,s.filled].every(integer)
        || ![s.reserved,s.fees,s.held,s.available].every(optional)
        || !Array.isArray(s.orders) || s.orders.length > 100
        || (s.status === 'empty' && (s.orders.length || s.filled))) return null;
    const unverified = s.account_state === 'unverified';
    const switched = s.account_state === 'switched';
    if (unverified) {
      return {message:'계좌 확인 전입니다. 키움 잔고 새로고침으로 등록된 모의 계좌를 확인하세요.',
        empty:true,rows:[],balance:{busy:s.balance_busy === true,error:s.balance_error === true,at:null,metrics:[]}};
    }
    const rows = [];
    for (const order of s.orders) {
      if (!text(order?.operation) || !Object.hasOwn(mockActions,order.operation)
          || !text(order.status) || !Object.hasOwn(mockOrders,order.status)
          || order.qty !== 1 || !integer(order.price) || ![0,1].includes(order.filled)
          || !mockTime(order.sent_at ?? null) || !optional(order.execution ?? null)
          || (order.execution && (!order.filled || order.execution > order.price))
          || !code(order.decision_id) || !code(order.request_id)) return null;
      rows.push([order.sent_at ?? null, mockActions[order.operation], mockOrders[order.status], qty(order.qty),
        order.price ? won(order.price) : '—', qty(order.filled), order.execution ? won(order.execution) : '—', masked(order.order_id),
        masked(order.fill_id), order.decision_id + '\n' + order.request_id]);
    }
    // Only fixed Korean notices are displayable. Never echo remote errors or raw identifiers.
    const reason = text(s.reason) && /^[가-힣 ·.,!?()/]{1,160}$/.test(s.reason) ? s.reason : '';
    if (s.status === 'matched' && (!rows.length || s.orders.some(o =>
      !['filled','amended','cancelled'].includes(o.status) &&
      !(o.operation === 'cancel' && o.status === 'accepted')))) return null;
    const message = reason && ['empty','watching','stopped'].includes(s.status)
      ? reason : [mockStates[s.status],reason].filter(Boolean).join(' · ');
    const warn = ['blocked','partial'].includes(s.status) || s.orders.some(o => o.status === 'unknown');
    const balance = typeof s.balance_busy === 'boolean' && typeof s.balance_error === 'boolean'
      && mockTime(s.balance_at) && [s.deposit,s.cash].every(v => v === null || Number.isSafeInteger(v))
      && optional(s.sellable) ? {
        busy:s.balance_busy,error:s.balance_error,at:s.balance_at,
        metrics:[['현재 예수금',won(s.deposit)],['D+2 추정예수금',won(s.cash)],['주문 가능액',won(s.available)],
          ['005930 보유',qty(s.held)],['005930 매도 가능',qty(s.sellable)]]
      } : null;
    if (switched) return {message:'모의 계좌가 변경되었습니다. 이전 계좌의 주문 기록은 숨겼습니다.',
      empty:true,rows:[],balance};
    return {message,warn,rows,empty:s.status === 'empty',
      balance,metrics:[['총 체결',qty(s.filled)],...(balance ? [] : [['보유',qty(s.held)],['주문 가능액',won(s.available)]]),
        ['예약금',won(s.reserved)],['비용',won(s.fees)]],
      limits:[['최대 수량',qty(s.max_qty)],['주당 한도',won(s.max_price)],['총 한도',won(s.max_total)]],
      account:s.account,strategy:s.strategy,symbol:symbol(s.symbol),
      updated:s.updated,last_ok:s.last_ok,expires_at:s.expires_at};
  }

  if (typeof module !== 'undefined') {
    module.exports = {validState, validReport, command, bySymbol, ms, won, allocation, series, mock54View};
    return;
  }

  const obs = key => get('obs-' + key);
  const dash = key => get('dash-' + key);
  const timestamp = value => date(value) ? clock.format(new Date(value)) : '미확인';
  const moment = value => date(value) ? timestamp(value).slice(11) + '.' + new Date(value).getMilliseconds().toString().padStart(3,'0') : '미확인';
  const count = n => integer(n) ? number(n) + '건' : '미확인';
  const online = token !== 'offline' && location.protocol !== 'file:';
  const fields = (node,pairs) => node.replaceChildren(...pairs.map(([label,value,style]) => {
    const item = element('div','');
    item.append(element('dt',label),element('dd',value ?? '—',style));
    return item;
  }));
  let current = null, connectedFeed = null, selected = '', pending = null, sendingCommand = false;
  let selectedRow = '', rendered = null, chartRows = [], inspect = '';
  let dataset = '', preparing = false, healthPending = false;
  const size = n => integer(n) ? (n/1048576).toLocaleString('ko-KR',{maximumFractionDigits:1}) + ' MiB' : '미측정';

  async function health() {
    if (healthPending || finished || (get('dashboard-view').hidden && get('system-view').hidden)) return;
    healthPending = true;
    try {
      const response = await fetch('/operations',{headers:{'X-Argos-Session':token},
        signal:AbortSignal.timeout(5000),cache:'no-store'});
      if (!response.ok) throw Error();
      const {watch:w,backup:b} = await response.json();
      dash('guard').textContent = !w.enabled ? '독립 감시 꺼짐' : w.healthy ? '감시 중' : '응답 확인 필요';
      dash('guard').className = w.healthy ? 'ops-badge' : 'warn';
      fields(dash('resources'),[['앱 CPU · 코어 1개 기준',Number.isFinite(w.cpu) ? w.cpu + '%' : '미측정'],
        ['앱 메모리',size(w.rss)],['디스크 여유',size(w.free)],['마지막 감시 응답',ms(w.age_ms)]]);
      dash('guard-note').textContent = w.enabled ? '자동 복구 ' + w.restarts + ' / 1회 · '
        + (w.recorded ? '최근 알림을 이 PC에 보관합니다.' : '알림을 파일에 기록할 수 없습니다.')
        : '기본 트레이 모드에서 독립 감시를 사용합니다.';
      dash('snapshot').textContent = b.enabled ? '정상 종료 시 자동 저장' : '자동 저장 꺼짐';
      fields(dash('backup-info'),[['최근 저장',b.created ? timestamp(b.created) : '기록 없음'],
        ['보관 중',count(b.count)],['전체 용량',size(b.bytes)]]);
      dash('backup-note').textContent = b.message;
      dash('backup-note').className = ['failed','full'].includes(b.status) ? 'ops-error' : 'ops-note';
      displayLog(dash('alerts'),w.events.slice(0,5),'감시 알림 없음');
      displayLog(get('system-alerts'),w.events,'감시 알림 없음');
    } catch {
      dash('guard').className = 'warn';
      dash('guard').textContent = dash('snapshot').textContent = '상태 미확인';
      for (const key of ['resources','backup-info','alerts','guard-note','backup-note']) dash(key).replaceChildren();
      get('system-alerts').replaceChildren();
    } finally {
      get('system-guard').textContent = dash('guard').textContent;
      get('system-backup').textContent = dash('snapshot').textContent+' · '+dash('backup-note').textContent;
      healthPending = false;
      moduleStatus();
    }
  }

  async function training(download) {
    const rid = current?.report?.run_id;
    if (preparing || finished || !code(rid) || current.busy || !current.report.complete
        || (download && dataset !== rid)) return;
    const headers = {'X-Argos-Session':token,'Content-Type':'application/json'};
    const options = () => ({headers,cache:'no-store',signal:AbortSignal.timeout(10000)});
    const same = () => !finished && current?.report?.run_id === rid;
    preparing = true;
    controls();
    try {
      if (download) {
        const response = await fetch('/training/download?run_id=' + rid,options());
        if (!response.ok) throw Error();
        const data = await response.json();
        if (!same() || data.run_id !== rid || data.external_requests !== 0) throw Error();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));
        link.download = 'argos-training-' + rid + '.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href),2000);
        return;
      }
      dataset = '';
      obs('dataset-counts').replaceChildren();
      obs('dataset-note').textContent = '원본 시세와 판단을 별도 프로세스에서 대조하고 있습니다.';
      let response = await fetch('/training',{...options(),method:'POST',body:JSON.stringify({run_id:rid})});
      while (same() && response.ok) {
        const data = await response.json();
        if (data.run_id !== rid || data.error || !same()) throw Error();
        if (!data.busy) {
          const s = data.summary;
          fields(obs('dataset-counts'),[['전체 판단',count(s.rows)],['보류',count(s.deferred)],
            ['후보',count(s.candidates)],['연습 체결',count(s.local_fills)],['학습 가능 · 5분',count(s.trainable)]]);
          obs('dataset-note').textContent = '이후 가격 확인  ·  ' + ['5m','15m','60m','1d']
            .map((h,i) => ['5분','15분','60분','1거래일'][i] + ' ' + count(s.counts[h])).join('  /  ')
            + '  ·  미확인 값과 합성 시세는 실수신 학습에서 제외됩니다.';
          dataset = rid;
          return;
        }
        await new Promise(resolve => setTimeout(resolve,500));
        if (!same()) return;
        response = await fetch('/training?run_id=' + rid,options());
      }
      throw Error();
    } catch {
      dataset = '';
      if (same()) obs('dataset-note').textContent = '자료 검증이 필요합니다. 저장된 실행과 디스크 프로필을 확인하세요.';
    } finally {
      preparing = false;
      controls();
    }
  }

  function svgMark(parent,tag,attributes,label) {
    const mark = document.createElementNS('http://www.w3.org/2000/svg',tag);
    for (const [key,value] of Object.entries(attributes)) mark.setAttribute(key,value);
    if (label) mark.textContent = label;
    parent.append(mark);
    return mark;
  }

  function drawAllocation(s) {
    const rows = allocation(s);
    const segments = dash('shares');
    const legend = dash('legend');
    segments.replaceChildren();
    legend.replaceChildren();
    dash('ratio').textContent = rows?.[0]?.share == null ? '—' : percent(rows[0].share);
    if (!rows) {
      legend.append(element('dt','현재 자산 내역을 확인할 수 없습니다.'));
      return;
    }
    let accumulated = 0;
    for (const {name,value,share} of rows) {
      if (share != null) {
        svgMark(segments,'circle',{cx:68,cy:68,r:58,pathLength:1,
          'stroke-dasharray':share+' 1','stroke-dashoffset':-accumulated});
        accumulated += share;
      }
      const pair = element('div','');
      pair.append(element('dt',name),element('dd',won(value)),
        element('dd',share == null ? '—' : percent(share)));
      legend.append(pair);
    }
    if (rows.length === 1) legend.append(element('dt',s.equity ? '보유 종목 없음' : '보유 자산 없음','ops-sub'));
  }

  let plottedState, plottedWidth;
  function drawSeries() {
    const svg = dash('series');
    const s = finished ? null : state;
    const width = svg.clientWidth;
    // Keep keyboard focus on the selected bar across unchanged account refreshes.
    if (s === plottedState && width === plottedWidth) return;
    plottedState = s;
    plottedWidth = width;
    const days = series(s);
    svg.replaceChildren();
    if (!width || !days.length) {
      dash('series-note').textContent = '현재 손익을 확인할 수 없습니다.';
      return;
    }
    const highest = Math.max(1,...days.map(d => Math.abs(d.profit)));
    const slot = (width-8)/days.length;
    const bar = Math.min(slot*.6,46);
    svgMark(svg,'line',{x1:0,x2:width,y1:49,y2:49});
    days.forEach(({day,profit},i) => {
      const h = Math.abs(profit)*43/highest;
      const x = 4+(i+.5)*slot;
      const column = svgMark(svg,'rect',{x:x-bar/2,y:profit > 0 ? 49-h : 49,width:bar,height:Math.max(1,h),rx:2,
        class:profit > 0 ? 'gain' : profit < 0 ? 'loss' : '',tabindex:0,role:'img','aria-label':day+' '+won(profit)});
      svgMark(column,'title',{},day+' · '+won(profit));
      const show = () => { dash('series-note').textContent = day+'  ·  순손익 '+won(profit)+(day===state?.day ? '  ·  당일 평가' : '  ·  마감'); };
      column.addEventListener('mouseenter',show);
      column.addEventListener('focus',show);
      if (days.length === 1 || slot > 48 || !i || i === days.length-1)
        svgMark(svg,'text',{x:Math.min(width-22,Math.max(22,x)),y:109},day.slice(5).replace('-','.'));
    });
    dash('series-note').textContent = days.length<2 ? '당일 평가 '+won(days[0].profit)+' · 마감 이력 없음'
      : '최근 '+days.length+'거래일 · 입출금 제외 · '+won(-highest)+' ~ '+won(highest);
  }

  function drawPlot(s) {
    if (dash('allocation').hidden) {
      drawSeries();
      dash('chart-range').textContent = '당일 평가 포함';
    } else {
      drawAllocation(s);
      dash('chart-range').textContent = s ? '미체결 '+count(s.open_orders.length) : '';
    }
  }

  function displayLog(list,items,empty) {
    const rows = items.map(item => {
      const li = element('li','');
      li.append(element('time',timestamp(item.at)),element('span',item.message));
      if (item.delivered === false) li.append(element('strong','알림 대기','warn'));
      return li;
    });
    list.replaceChildren(...(rows.length ? rows : [element('li',empty)]));
  }

  function moduleStatus() {
    if (get('system-view').hidden) return;
    const s = finished ? null : state;
    const feed = finished ? null : connectedFeed;
    const observation = finished ? null : current;
    const services = [
      ['인터페이스','paper',s ? get('link').textContent : '연결 미확인','계좌 상태·비용과 거래 잠금을 표시합니다.'],
      ['운영 제어','dashboard',finished ? '앱 종료' : dash('guard').textContent,
        '독립 감시 응답과 프로세스 종료 여부를 확인합니다.'],
      ['데이터','feed',!feed ? '연결 미확인' : feed.error ? '수집 오류' : feed.live.subscribed ? '모의 구독 중'
        : feed.busy ? '작업 중' : '수집 대기','종목별 체결 시세와 마감 순번을 기록합니다.'],
      ['투자 판단','observation',observation?.error ? '관찰 오류' : stages[observation?.active] || '상태 미확인',
        '확정된 연속 5분봉을 기준으로 후보와 보류 사유를 기록합니다.'],
      ['매매 엔진','broker',s ? get('paper-activity').textContent : '거래 상태 미확인',
        '로컬 모의 계좌의 주문과 예약금을 대조합니다. 외부 주문은 잠겨 있습니다.'],
      ['AI 실험','studio',!observation?.workers ? '작업 미확인' : observation.workers.research ? '연구 실행 중' : '실험 대기',
        '학습 실험실·강화학습·전략 진단 작업을 확인합니다. 모델 선택은 거래 허가를 변경하지 않습니다.']
    ];
    const container = get('system-modules');
    if (!container.children.length) {
      for (const [name,target,,note] of services) {
        const card = element('section','');
        const row = element('div','','bar');
        const go = element('button',name+' →','ops-link');
        go.dataset.go = target;
        row.append(element('h2',name),go);
        card.append(row,element('strong',''),element('p',note,'ops-note'));
        container.append(card);
      }
    }
    services.forEach(([,target,status],i) => {
      const card = container.children[i];
      card.querySelector('button').textContent = get('show-' + target).textContent+' →';
      card.querySelector('strong').textContent = status;
    });
  }

  function paper() {
    const s = finished ? null : state;
    dash('equity').textContent = won(s?.equity);
    dash('day').textContent = (s ? '모의일 ' + s.day + ' · ' : '') + '로컬 원장 · 키움 모의 잔고와 별도';
    fields(dash('money'),[
      ['당일 순손익',won(s?.day_profit),s?.day_profit > 0 ? 'positive' : s?.day_profit < 0 ? 'negative' : ''],
      ['당일 수수료·세금',won(integer(s?.daily_fees) && integer(s.daily_taxes) ? s.daily_fees + s.daily_taxes : null)],
      ['주문 가능',won(s?.available)],['예약금',won(s?.reserved)]
    ]);
    dash('paper').textContent = s?.reason || get('paper-activity').textContent;
    dash('stop').disabled = !s?.paper_enabled || sending;
    if (!get('dashboard-view').hidden) drawPlot(s);
    moduleStatus();
  }

  function market({detail:{feed,info,storage}}) {
    connectedFeed = feed;
    moduleStatus();
    const summary = [
      ['모의 인증',info?.auth || '미확인'],['실시간 구독',info?.subscription || '미확인'],
      ['마지막 체결 수신',info?.tick || '미확인'],['수신 지연',info?.delay || '미측정']
    ];
    fields(dash('feed'),[['모의 키',feed ? feed.registered ? '등록됨' : '미등록' : '미확인'],
      ...summary,['마지막 저장',info?.saved || '미확인']]);
    fields(get('settings-connection'),summary);
    dash('pause').textContent = feed ? feed.error || feed.live.paused_reason : '시세 상태를 확인할 수 없습니다.';
    dash('storage').textContent = storage;
  }

  function dashboard(s) {
    const r = s?.report, e = r?.evaluation;
    const note = dash('latest');
    note.replaceChildren();
    if (!e?.rows.length) {
      note.append(element('p',s ? '아직 판단이 없습니다. 매매 관찰에서 합성 시세로 시작할 수 있습니다.'
        : '최근 판단을 확인하지 못했습니다.','empty'));
    } else {
      const latest = e.rows.reduce((a,b) => a.occurred >= b.occurred ? a : b);
      note.append(element('p',sourceLabel(r) + ' · ' + timestamp(latest.occurred),'ops-note'),
        element('h3',symbol(latest.symbol) + ' · ' + actions[latest.action] + (latest.approved ? ' ' + qty(latest.approved) : '')),
        element('p',latest.reason,'ops-note'));
      const metrics = element('dl','','ops-metrics');
      fields(metrics,[['유효 판단',count(e.valid)],['보류',count(e.deferred)],['주문안',count(e.approved)]]);
      note.append(metrics,element('p',e.strategy + ' · ' + r.assessment.reason,'ops-note'));
    }
    const worker = value => typeof value === 'boolean' ? value ? '실행 중' : '대기' : '미확인';
    fields(dash('workers'),[
      ['관찰 상태',s ? stages[s.active] : '미확인'],['판단 / 연구',worker(s?.workers?.decision) + ' / ' + worker(s?.workers?.research)],
      ['처리 시간 / 지연',ms(r?.elapsed_ms) + ' / ' + ms(r?.lag_ms)],
      ['미저장',count(s?.unsaved)],['누락 구간',integer(r?.missed) ? number(r.missed) + '개' : '미확인']
    ]);
    const empty = s ? '최근 운영 기록이 없습니다.' : '기록 미확인';
    displayLog(dash('events'),(s?.events || []).slice(0,5),empty);
    displayLog(get('system-events'),s?.events || [],empty);
    get('system-observation').textContent = s ? stages[s.active] : '상태 미확인';
    moduleStatus();
  }

  function drawChart() {
    const svg = obs('chart'), width = svg.clientWidth, height = svg.clientHeight;
    svg.replaceChildren();
    if (!width || !chartRows.length) return;
    const bars = chartRows.slice(-Math.max(2,Math.min(60, Math.floor((width - 70) / 9))));
    const prices = bars.filter(b => b.price !== null).map(b => b.price);
    obs('chart-note').textContent = prices.length ? '최근 ' + bars.length + '개 구간 · 주황색은 보류, 빈 구간은 기준가 없음'
      : '마감까지 확인된 기준가가 없습니다.';
    if (!prices.length) return;
    const high = Math.max(...prices), low = Math.min(...prices), range = high - low;
    const x = i => 18 + (width - 90) * (bars.length === 1 ? .5 : i / (bars.length - 1));
    const y = p => range ? 16 + (height - 51) * (high - p) / range : height / 2;
    const mark = (tag,attrs,label) => {
      const node = document.createElementNS('http://www.w3.org/2000/svg',tag);
      for (const [name,value] of Object.entries(attrs)) node.setAttribute(name,value);
      if (label) node.textContent = label;
      svg.append(node);
    };
    for (const p of new Set([high,Math.round(high - range / 2),low])) {
      mark('line',{x1:0,x2:width-64,y1:y(p),y2:y(p)});
      mark('text',{x:width-1,y:y(p)+4,'text-anchor':'end'},number(p));
    }
    const path = [];
    bars.forEach((b,i) => {
      if (b.price === null) return;
      const linked = i > 0 && bars[i-1].price !== null && Date.parse(b.occurred)-Date.parse(bars[i-1].occurred) === 300000;
      path.push((linked ? 'L' : 'M') + x(i) + ' ' + y(b.price));
    });
    mark('path',{d:path.join(' ')});
    bars.forEach((b,i) => {
      const chosen = b.decision_id === selectedRow;
      if (b.price !== null) mark('circle',{cx:x(i),cy:y(b.price),r:chosen ? 5 : 4,
        'data-action':b.action,'data-selected':chosen});
      const stride = Math.max(1,Math.ceil(52 * (bars.length - 1) / (width - 90)));
      if ((bars.length-1-i)%stride === 0) mark('text',{x:x(i),y:height-7,'text-anchor':'middle'},timestamp(b.occurred).slice(11,16));
    });
  }

  function detail(row) {
    selectedRow = row?.decision_id || '';
    const target = obs('detail');
    target.replaceChildren();
    if (row) {
      const e = current.report.evaluation;
      const records = [['판정',actions[row.action] + ' · ' + row.reason],
        ['후보 선정',row.candidate ? row.rank + '위' : '미선정'],
        ['매매 의도',intents[row.intent] + (row.target_bps ? ' · ' + pct(row.target_bps) : '')],
        ['제안 → 승인',qty(row.requested) + ' → ' + qty(row.approved)],
        ['배분 전 가용액',won(row.cash_before)],['예상 수수료 / 세금',won(row.fee) + ' / ' + won(row.tax)],
        ['입력 마감',moment(row.deadline) + ' · 순번 ' + row.cutoff_seq],
        ['수신 / 이용 가능',moment(row.collected) + ' / ' + moment(row.available)],
        ['완료 / 기한',moment(row.completed_at) + ' / ' + moment(row.expires_at)],
        ['수신 → 판단',ms(row.latency_ms)],['판단 ID',row.decision_id]];
      if (row.proposal_reason && row.proposal_reason !== row.reason) records.splice(3,0,['의도 근거',row.proposal_reason]);
      if (row.bar_version) records.splice(2,0,['봉 버전 / 거래량','v' + row.bar_version + ' / ' + qty(row.volume)]);
      const hypothetical = current.report.counterfactuals?.find(h => h.decision_id === row.decision_id);
      if (hypothetical) records.splice(4,0,
        ['사후 가정 · 1주 순손익',hypothetical.net == null ? '평가 불가' : won(hypothetical.net) + ' · 원장 제외'],
        ['첫 유효 틱 → 다음 종가',won(hypothetical.entry) + ' → ' + won(hypothetical.exit)]);
      const held = e.account.positions[row.symbol];
      if (held) records.splice(2,0,['고정 보유량',qty(held)]);
      fields(target,records);
    }
    target.scrollTop = 0;
    for (const button of obs('rows').querySelectorAll('button')) {
      const active = button.dataset.row === selectedRow;
      button.closest('tr').dataset.selected = String(active);
      button.setAttribute('aria-pressed',String(active));
    }
    drawChart();
  }

  function decisions() {
    const symbolCode = obs('symbol').value;
    chartRows = bySymbol(current.report.evaluation.rows,symbolCode);
    const last = chartRows.at(-1);
    obs('close').textContent = last?.price == null ? '기준가 미확인' : won(last.price);
    const rows = bySymbol(chartRows,symbolCode,obs('filter').value).reverse();
    obs('no-match').hidden = !!rows.length;
    obs('scroll').hidden = !rows.length;
    obs('rows').replaceChildren(...rows.map(d => {
      const tr = document.createElement('tr');
      const time = element('button',timestamp(d.occurred).slice(5,16),'ops-link');
      time.dataset.row = d.decision_id;
      time.addEventListener('click',() => detail(d));
      tr.insertCell().append(time);
      tr.append(element('td',number(d.cutoff_seq)),element('td',won(d.price)),element('td',d.candidate ? d.rank + '위' : '—'),
        element('td',actions[d.action],d.action === 'defer' ? 'warn' : d.action),
        element('td',qty(d.requested)),element('td',qty(d.approved)),element('td',d.reason));
      return tr;
    }));
    detail(rows.find(row => row.decision_id === selectedRow) || rows[0]);
  }

  function orders(x) {
    obs('orders').hidden = !x;
    if (!x) return;
    obs('settled').textContent = x.reconciled ? '원장 일치' : x.local_requests ? '대조 필요' : '송신 차단';
    obs('settled').className = x.reconciled ? 'ops-badge' : 'warn';
    obs('alias').textContent = [x.alias,x.transport === 'loopback' && '127.0.0.1 · 외부 주문 차단',x.strategy,x.symbol && symbol(x.symbol),
      '마지막 정상 시각 ' + (x.last_ok == null ? '미확인' : '가상 ' + x.last_ok + '초')].filter(Boolean).join(' · ');
    fields(obs('balance'),[
      ['요청 수량',qty(x.qty)],['체결 / 취소',qty(x.filled) + ' / ' + qty(x.cancelled)],
      ['현금',won(x.cash)],['주문 가능',won(x.available)],['예약금',won(x.reserved)],
      ['수수료·세금',won(x.fees+x.taxes)]
    ]);
    obs('outcome').textContent = x.reason + ' · 중복 통지 ' + count(x.duplicates)
      + ' · 로컬 주문 요청 ' + count(x.local_requests) + ' · 외부 요청 ' + count(x.external_requests)
      + (x.transport === 'loopback' ? ' · 수신 통지 ' + count(x.notifications) : '');
    drawRows('obs-events',x.events.map(event => [
      event.at,event.message,qty(event.cancelled_qty ?? event.qty),won(event.price),won(event.fee),won(event.tax),
      won(event.cash),won(event.reserved),event.order_id ?? '—',event.fill_id ?? '—'
    ]),'로컬 요청을 보내지 않았습니다.');
    fields(obs('trace'),[['판단 ID',x.decision_id],['요청 ID',x.request_id],['주문 번호',x.order_id],
      ['체결 번호',x.fill_ids.join(', ') || '—'],['재시작',x.restarted ? '시험함' : '미실행'],
      ['보유 종목',Object.entries(x.positions).map(([code,n]) => code + ' ' + qty(n)).join(', ') || '없음']]);
  }

  function report(r) {
    const run = r?.run_id || '';
    const reset = run !== obs('result').dataset.runId;
    if (reset) {
      dataset = '';
      obs('dataset-counts').replaceChildren();
      obs('dataset-note').textContent = '종료된 실행에서 후보와 보류 사유를 연결합니다. 합성 자료는 실수신 학습에서 제외됩니다.';
    }
    obs('result').dataset.runId = run;
    obs('result').hidden = !r;
    obs('empty').hidden = !!r;
    obs('source').textContent = '';
    obs('run-id').textContent = run && '실행 ID ' + run;
    obs('decisions').hidden = !r?.evaluation.rows.length;
    orders(r?.rehearsal);
    if (!r) return;
    const e = r.evaluation, a = e.account;
    const status = r.verified ? '재생 일치' : r.complete ? '재생 검증 전' : '저장 구간만 표시';
    obs('source').textContent = [sourceLabel(r),timestamp(r.started) + ' 시작',e.strategy,status].join(' · ');
    fields(obs('metrics'),[['예정',count(e.scheduled)],['유효 판단',count(e.valid)],
      ['유효 비율',e.valid_rate == null ? '미측정' : percent(e.valid_rate)],
      ['보류',count(e.deferred)],['승인 주문안',count(e.approved)],['외부 요청',count(e.external_requests)]]);
    obs('assessment').textContent = r.assessment.reason + ' · 연속 확정 ' + r.assessment.pairs
      + '쌍 · 장중 관찰 ' + (r.observation_passed ? '일치 확인' : '검증 미완료');
    const reasons = Object.entries(e.reasons).map(([reason,n]) => reason + ' ' + count(n));
    obs('reasons').textContent = reasons.length ? '보류 사유 · ' + reasons.join(' / ') : '';
    fields(obs('origin'),[
      ['규격 / 전략',e.version + ' / ' + e.strategy],
      ['관찰 종목',e.plan.active.map(symbol).join(', ')],['미관측 종목',e.unobserved.join(', ') || '없음'],
      ['고정 계좌',a.day + ' · v' + a.version],['현금 / 예약',won(a.cash) + ' / ' + won(a.reserved)],
      ['종목당 상한',qty(a.cap)],['수수료 / 매도세',pct(a.fee_bps) + ' / ' + pct(a.tax_bps)],
      ['저장 구간 / 순번',number(r.segments) + '개 / ' + number(r.last_seq)],
      ['누락 구간',number(r.missed) + '개'],['처리 / 대기',ms(r.elapsed_ms) + ' / ' + ms(r.lag_ms)],
      ['수신 → 판단',count(e.latency.count) + ' · 중앙값 ' + ms(e.latency.p50_ms) + ' · 95백분위 ' + ms(e.latency.p95_ms)]
    ]);
    if (reset) {
      obs('filter').value = '';
      selectedRow = r.rehearsal?.decision_id || '';
      obs('scroll').scrollTop = 0;
    }
    const prior = obs('symbol').value;
    const symbols = [...new Set(e.rows.map(row => row.symbol))];
    obs('symbol').replaceChildren(...symbols.map(s => new Option(symbol(s),s)));
    if (!reset && symbols.includes(prior)) obs('symbol').value = prior;
    else if (r.rehearsal?.symbol) obs('symbol').value = r.rehearsal.symbol;
    if (symbols.length) decisions();
  }

  function controls() {
    const disabled = sendingCommand || finished || !current;
    const busy = disabled || current.busy;
    obs('refresh').disabled = dash('refresh').disabled = sendingCommand || finished;
    for (const key of ['demo','sample','rehearse','kiwoom_fixture','scenario']) obs(key).disabled = busy;
    obs('dataset').disabled = busy || preparing || !current?.report?.complete;
    obs('download').disabled = obs('dataset').disabled || !dataset || dataset !== current?.report?.run_id;
    obs('history').disabled = busy || !current.recent.length;
    obs('verify').disabled = disabled || !command(current,'verify');
    obs('stop').disabled = disabled || !command(current,'stop');
  }

  function draw(s) {
    current = s;
    const r = s?.report;
    obs('health').textContent = s ? stages[s.active] : '상태 미확인';
    obs('status').textContent = s?.message || '';
    obs('lock').textContent = dash('lock').textContent = s?.lock_reason || '주문 허가를 확인하지 못했습니다.';
    if (!get('dashboard-view').hidden || !get('system-view').hidden) dashboard(s);
    if (get('observation-view').hidden) return;
    const signature = JSON.stringify([r?.run_id,r?.last_seq,r?.verified,r?.complete,r?.assessment?.reason,s?.recent]);
    if (s && rendered === signature) return;
    const options = (s?.recent || []).map(item => new Option(timestamp(item.started) + ' · ' + sources[item.source]
      + (item.complete ? '' : ' · 미완료') + ' · ' + item.run_id.slice(-6),item.run_id));
    if (!r || !s.recent.some(entry => entry.run_id === r.run_id))
      options.unshift(new Option(r ? timestamp(r.started) + ' · 현재 관찰' : '기록 없음',r?.run_id || ''));
    obs('history').replaceChildren(...options);
    obs('history').value = r?.run_id || '';
    report(r);
    rendered = signature;
  }

  const visible = () => (!get('observation-view').hidden || !get('dashboard-view').hidden || !get('system-view').hidden) && !document.hidden;

  const mockPanel = get('mock54');
  const refreshBalance = get('mock54-refresh');
  let mockPending = null, balance = null, balanceFailed = false;
  const mockVisible = () => mockPanel.open && !get('observation-view').hidden && !document.hidden && !finished;
  function drawBalance() {
    const mode = mockPanel.dataset?.mode, status = get('mock54-balance-status');
    const totals = get('mock54-balance');
    const failed = balanceFailed || balance?.error;
    refreshBalance.disabled = !!mockPending || mode !== 'default' || !balance || balance.busy;
    status.className = failed ? 'ops-error' : 'ops-note';
    status.textContent = [
      balance?.busy ? '키움 모의 잔고 조회 중입니다.' :
        failed ? '잔고 조회에 실패했습니다. 자동 재요청하지 않습니다. 주문은 잠겨 있습니다.' :
        !balance ? '잔고 조회 기능을 확인할 수 없습니다. 앱 버전과 연결 상태를 확인하세요.' :
        !balance.at ? '저장된 잔고가 없습니다.' : '',
      mode === 'verification' ? '주문 검증 중에는 저장된 잔고만 볼 수 있습니다.' :
        mode !== 'default' ? '기본 프로필의 일반 앱에서 새로고침할 수 있습니다.' : '',
      balance?.at && (failed || balance.busy) ? '아래는 이전 조회 결과입니다.' : ''
    ].filter(Boolean).join(' ');
    totals.hidden = !balance?.at;
    fields(totals,totals.hidden ? [] : [...balance.metrics,['마지막 조회 · 한국 시각',timestamp(balance.at)]]);
  }

  function showMock(view) {
    balance = view?.balance ?? null;
    const status = get('mock54-status');
    status.className = !view || view.warn ? 'ops-error' : 'ops-note';
    status.textContent = view?.message || '키움 모의 주문 기록을 확인할 수 없습니다. 앱 버전과 연결 상태를 확인하세요.';
    get('mock54-result').hidden = !view || view.empty;
    if (!view || view.empty) {
      for (const id of ['metrics','info','limits','orders']) get('mock54-' + id).replaceChildren();
      return;
    }
    fields(get('mock54-metrics'),view.metrics);
    fields(get('mock54-info'),[['환경 · 계좌 별칭','키움 모의 · ' + view.account],
      ['종목',view.symbol],['전략',view.strategy],['마지막 정상',timestamp(view.last_ok)],
      ['기록 시각',timestamp(view.updated)]]);
    fields(get('mock54-limits'),[...view.limits,['승인 기한',timestamp(view.expires_at)],['화면 주문','잠금']]);
    drawRows('mock54-orders',view.rows.map(([stamp,...cells]) => [timestamp(stamp),...cells]),
      '주문 요청 내역이 없습니다.');
  }

  function clearMock() {
    // Discard pending response ownership as well as the already-rendered account.
    mockPending = null;
    balanceFailed = false;
    showMock(null);
    drawBalance();
    get('mock54-status').textContent = '모의 계좌 확인 대기 중';
    get('mock54-balance-status').textContent = '';
  }

  async function loadMock(refresh = false) {
    if (mockPending || !mockVisible()) return;
    if (refresh && (refresh !== true || refreshBalance.disabled || mockPanel.dataset?.mode !== 'default'
        || !balance || balance.busy)) return;
    const tag = mockPending = {};
    refreshBalance.disabled = true;
    const options = {method:'GET',headers:{'X-Argos-Session':token},
      cache:'no-store',redirect:'error',signal:AbortSignal.timeout(refresh ? 12000 : 4000)};
    if (refresh) {
      options.method = 'POST';
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify({action:'refresh'});
      get('mock54-balance-status').textContent = '키움 모의 잔고를 요청했습니다.';
    }
    try {
      const response = await fetch(refresh ? '/mock54/balance' : '/mock54',options);
      const view = response.ok ? mock54View(await response.json()) : null;
      if (tag !== mockPending || !mockVisible()) return;
      if (refresh) {
        if (!view?.balance || ![200,202].includes(response.status)) throw Error();
        balanceFailed = false;
        if (response.status === 202) view.balance.busy = true;
      }
      showMock(view);
    } catch {
      if (tag !== mockPending) return;
      if (refresh) balanceFailed = true;
      showMock(null);
    } finally {
      if (tag === mockPending) {
        mockPending = null;
        if (mockVisible()) drawBalance();
        else clearMock();
      }
    }
  }

  async function load(body = null, run = '', automatic = false) {
    if (finished || sendingCommand || (automatic && pending)) return;
    const requestTag = pending = {};
    sendingCommand = !!body;
    controls();
    const opts = {headers:{'X-Argos-Session':token},cache:'no-store',signal:AbortSignal.timeout(12000)};
    if (body) {
      opts.method = 'POST';
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    let next = null;
    try {
      const response = await fetch('/observation' + (code(run) ? '?run_id=' + run : ''),opts);
      const data = await response.json();
      if (requestTag !== pending || finished) return;
      if (response.status === 409) {
        inspect = '';
        obs('error').textContent = data.error || '관찰 상태가 바뀌었습니다. 요청을 다시 보내지 않았습니다.';
        draw(null);
        return;
      }
      if (!response.ok || !validState(data) || (run && data.report?.run_id !== run)) throw Error();
      selected = run && !data.busy ? run : '';
      obs('error').textContent = data.error;
      draw(data);
      if (inspect && !data.busy) {
        const id = inspect;
        inspect = '';
        if (data.report?.run_id !== id) {
          next = data.recent.some(item => item.run_id === id) ? [null,id] : [command(data,'inspect',id)];
        }
      }
    } catch {
      if (pending !== requestTag) return;
      selected = inspect = '';
      draw(null);
      obs('error').textContent = '관찰 상태를 확인할 수 없습니다. 요청을 재전송하지 않았습니다. 새로고침하세요.';
    } finally {
      if (pending === requestTag) {
        pending = null;
        sendingCommand = false;
        controls();
      }
    }
    if (next) load(...next);
  }

  for (const button of document.querySelectorAll('#dash-chart-modes button')) {
    button.addEventListener('click',() => {
      for (const option of document.querySelectorAll('#dash-chart-modes button')) {
        option.setAttribute('aria-pressed',String(option === button));
        dash(option.dataset.plot).hidden = option !== button;
      }
      drawPlot(finished ? null : state);
    });
  }
  new ResizeObserver(drawSeries).observe(dash('series'));
  if (!online) {
    paper();
    dashboard(null);
    dash('guard').textContent = dash('snapshot').textContent = '앱 미연결';
    get('show-system').addEventListener('click',moduleStatus);
    for (const id of ['obs-status','settings-status','dash-pause']) get(id).textContent = 'Argos.exe를 실행하면 사용할 수 있습니다.';
    return;
  }
  document.addEventListener('argos:paper',paper);
  document.addEventListener('argos:feed',market);
  document.addEventListener('argos:inspect',event => {
    if (!code(event.detail)) return;
    inspect = event.detail;
    get('show-observation').click();
    get('show-observation').focus();
  });
  get('system-refresh').disabled = false;
  get('system-refresh').addEventListener('click',() => request());
  for (const id of ['show-dashboard','show-system','system-refresh']) {
    get(id).addEventListener('click',() => { selected = inspect = ''; paper(); load(); health(); });
  }
  dash('mock54').disabled = false;
  dash('mock54').addEventListener('click',() => {
    get('show-observation').click();
    mockPanel.open = true;
    mockPanel.querySelector('summary').focus({preventScroll:true});
    mockPanel.scrollIntoView({block:'start'});
  });
  document.addEventListener('argos:mock54-scope',drawBalance);
  document.addEventListener('argos:mock54-key-change',clearMock);
  for (const tab of document.querySelectorAll('.screens [aria-controls]')) {
    if (tab.id !== 'show-observation') tab.addEventListener('click',clearMock);
  }
  mockPanel.addEventListener('toggle',() => mockVisible() ? loadMock() : clearMock());
  refreshBalance.addEventListener('click',() => loadMock(true));
  get('show-observation').addEventListener('click',() => { selected = ''; load(); loadMock(); });
  dash('stop').addEventListener('click',() => { if (state?.paper_enabled) request('off'); });
  dash('refresh').addEventListener('click',() => { request(); load(); health(); });
  obs('dataset').addEventListener('click',() => training(false));
  obs('download').addEventListener('click',() => training(true));
  obs('refresh').addEventListener('click',() => { load(null,selected); loadMock(); });
  obs('history').addEventListener('change',() => load(null,obs('history').value));
  for (const [action,key] of [['demo','sample'],['rehearse','scenario'],['kiwoom_fixture','scenario'],['verify'],['stop']]) {
    obs(action).addEventListener('click',() => {
      const body = command(current,action,key && obs(key).value);
      if (body) load(body);
    });
  }
  for (const key of ['symbol','filter']) obs(key).addEventListener('change',() => {
    if (current?.report) { selectedRow = ''; obs('scroll').scrollTop = 0; decisions(); }
  });
  new ResizeObserver(drawChart).observe(obs('chart'));
  document.addEventListener('visibilitychange',() => {
    if (visible()) load(null,selected);
    if (document.hidden) clearMock();
    else loadMock();
  });
  let poll = 0;
  setInterval(() => { if (visible()) health(); loadMock(); },5000);
  setInterval(() => {
    if (visible() && current && (current.busy || ++poll % 6 === 0)) load(null,selected,true);
  },1000);
  // Direct links from the example dashboard can open a screen, never start a command.
  const start = ['#feed','#settings'].includes(location.hash) ? location.hash.slice(1) : 'dashboard';
  get('show-' + start).click();
})();
