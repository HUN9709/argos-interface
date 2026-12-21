'use strict';

// Credential selection and market access run in the launcher. Only local actions cross this boundary.
(() => {
  const sources = {normal:'로컬 · 정상 수신', gap:'로컬 · 단절과 복구', history:'키움 모의 · 과거 조회', stream:'키움 모의 · 실시간'};
  const reasons = {held:'보유', pending:'미체결', unknown:'미확인', risk:'위험 감시', interest:'관심'};
  const decisions = {
    eligible:'사용 가능', partial:'첫 구간 불완전', gap:'수신 단절', no_ticks:'체결 미수신',
    sequence_conflict:'순서 충돌', volume_mismatch:'누적량 불일치', correction_mismatch:'정정 불일치',
    unconfirmed:'마감까지 미확정', stopped:'관찰 중단', blocked:'필수 종목 누락'
  };
  const revisions = {
    ...decisions, historical:'과거 조회분', correction:'체결 정정', unobserved:'정정 원본 미수신',
    late_confirmation:'기한 초과 확정'
  };
  const auth = {unknown:'미확인', pending:'인증 중', ok:'성공', failed:'실패'};
  const labels = {paste:'Windows 키 입력 대기 중', register:'키 등록 중', history:'5분봉 조회 중', stream:'실시간 구독 중', demo:'로컬 시험 중', verify:'재생 검증 중', idle:'수집 대기'};
  const names = {'005930':'삼성전자', '000660':'SK하이닉스'};
  const symbolLabel = s => names[s] ? names[s] + ' · ' + s : s;
  const int = (n, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max;
  const symbol = s => typeof s === 'string' && /^\d{6}$/.test(s);
  const id = s => typeof s === 'string' && /^[a-f0-9]{32}$/.test(s);
  const list = a => Array.isArray(a) && a.every(symbol) && new Set(a).size === a.length;
  const time = s => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?\+09:00$/.test(s)
    && Number.isFinite(Date.parse(s));
  const stamp = s => s.slice(0,10) + ' ' + s.slice(11,19);
  const precise = s => s.slice(11,19) + '.' + (s.split('+')[0].split('.')[1] || '').padEnd(3,'0').slice(0,3);
  const instant = s => s.slice(0,10) + ' ' + precise(s);
  const ms = n => n == null ? '미측정' : n.toLocaleString('ko-KR') + ' ms';
  const delay = n => Number.isFinite(n) && n >= 0;
  const entry = r => id(r?.run_id) && Object.hasOwn(sources,r.source) && time(r.started);

  function validBar(b) {
    return symbol(b?.symbol) && time(b.occurred) && time(b.collected) && time(b.available)
      && Date.parse(b.occurred) <= Date.parse(b.collected) && Date.parse(b.collected) <= Date.parse(b.available)
      && int(b.version,1) && int(b.low,1) && int(b.high,b.low) && int(b.open,b.low,b.high)
      && int(b.close,b.low,b.high) && int(b.volume) && typeof b.eligible === 'boolean'
      && typeof b.historical === 'boolean' && !(b.eligible && b.historical);
  }

  function validQuality(q) {
    if (!int(q?.observed) || !(q.last_tick_at === null || time(q.last_tick_at))
        || !(q.last_delay_ms === null || delay(q.last_delay_ms))) return false;
    for (const sample of [q.received,q.available,q.confirmation]) {
      if (!int(sample?.count)) return false;
      if (![sample.p50_ms,sample.p95_ms].every(n => sample.count ? delay(n) : n === null)) return false;
      if (sample.count && sample.p50_ms > sample.p95_ms) return false;
    }
    if (q.confirmation.count + q.unconfirmed !== q.observed || q.late > q.confirmation.count) return false;
    return ['late','unconfirmed'].every(key => {
      const rate = q[key + '_rate'];
      return int(q[key],0,q.observed) && (q.observed ? delay(rate) && rate <= 1 : rate === null);
    });
  }

  function validArchive(r) {
    if (r.format === undefined) return true; // The original format has no decision cutoffs.
    const inPlan = row => r.plan.active.includes(row?.symbol) && time(row.occurred);
    return r.format === 'feed.v2' && typeof r.complete === 'boolean' && int(r.segments,1)
      && int(r.last_seq,1) && r.last_seq === r.stats.events && time(r.last_saved_at)
      && r.plan.active.every(code => validQuality(r.quality?.[code]))
      && Array.isArray(r.decisions) && r.decisions.every(d => inPlan(d) && time(d.start) && time(d.deadline)
        && Date.parse(d.start) < Date.parse(d.occurred) && Date.parse(d.occurred) <= Date.parse(d.deadline)
        && int(d.cutoff_seq,0,r.last_seq) && Object.hasOwn(decisions,d.reason) && d.reason !== 'stopped'
        && d.eligible === (d.reason === 'eligible') && (d.bar === null ? !d.eligible :
          validBar(d.bar) && !d.bar.historical && d.bar.eligible === d.eligible
          && d.bar.symbol === d.symbol && d.bar.occurred === d.occurred
          && Date.parse(d.bar.available) <= Date.parse(d.deadline)))
      && Array.isArray(r.interruptions) && r.interruptions.every(d => inPlan(d) && time(d.start)
        && d.reason === 'stopped' && time(d.available) && time(d.deadline) && int(d.seq,1,r.last_seq))
      && Array.isArray(r.revisions) && r.revisions.every(v => inPlan(v) && time(v.available)
        && int(v.version,1) && int(v.seq,1,r.last_seq) && typeof v.after_deadline === 'boolean'
        && Array.isArray(v.affected) && v.affected.every(time)
        && (v.bar == null || (validBar(v.bar) && v.bar.symbol === v.symbol)));
  }

  function validReport(r) {
    if (!entry(r) || !int(r.wait_ms,0,60000) || typeof r.verified !== 'boolean') return false;
    const {stats, plan, bars, gaps, last_tick:tick} = r;
    return list(plan?.active) && list(plan.waiting) && list(plan.missing)
      && plan.active.every(s => Array.isArray(plan.reasons?.[s]) && plan.reasons[s].every(k => Object.hasOwn(reasons,k)))
      && ['events','ticks','bars','missing','duplicates','corrections','gaps'].every(k => int(stats?.[k]))
      && ['p50_ms','p95_ms'].every(k => stats[k] === null || (Number.isFinite(stats[k]) && stats[k] >= 0))
      && (stats.suggested_wait_ms === null || int(stats.suggested_wait_ms))
      && Array.isArray(gaps) && gaps.every(g => time(g?.start) && (g.end === null || time(g.end)))
      && Array.isArray(bars) && bars.length <= stats.bars
      && bars.every(b => validBar(b) && plan.active.includes(b.symbol))
      && (tick === null || (symbol(tick?.symbol) && time(tick.occurred) && int(tick.price,1)))
      && validArchive(r);
  }

  function validState(s) {
    return s?.environment === 'kiwoom-mock' && int(s.revision)
      && s.live?.order_enabled === false && Object.hasOwn(auth,s.live.auth)
      && typeof s.live.subscribed === 'boolean' && typeof s.live.paused_reason === 'string'
      && [s.live.last_tick_at,s.live.last_saved_at].every(t => t === null || time(t))
      && (s.live.last_delay_ms === null || delay(s.live.last_delay_ms))
      && int(s.storage?.bytes) && int(s.storage.limit_bytes,1) && int(s.storage.review_days,1)
      && typeof s.storage.review_due === 'boolean' && s.storage.automatic_delete === false
      && typeof s.account === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(s.account)
      && ['registered','can_register','busy','connected'].every(k => typeof s[k] === 'boolean')
      && Object.hasOwn(labels,s.active) && s.busy === (s.active !== 'idle')
      && typeof s.message === 'string' && typeof s.error === 'string' && list(s.required)
      && Array.isArray(s.recent) && s.recent.every(entry) && (s.report === null || validReport(s.report));
  }

  function options(form, required) {
    const parse = value => value.trim() ? value.trim().split(/[,\s]+/) : [];
    const symbols = parse(form.symbols), risk = parse(form.risk);
    const {capacity, wait_ms} = form;
    if (!list(symbols) || !list(risk) || symbols.length > 20 || risk.length > 20)
      return {error:'각 목록에 중복 없이 6자리 종목 코드를 최대 20개까지 입력하세요.'};
    if (!symbols.length && !risk.length && !required.length) return {error:'관심 종목이나 위험 감시 종목을 입력하세요.'};
    if (!int(capacity,1,20) || !int(wait_ms,0,60000))
      return {error:'구독 한도는 1~20, 입력 대기는 0~60,000ms 사이의 정수를 입력하세요.'};
    const mandatory = new Set([...required,...risk]).size;
    if (mandatory > capacity) return {error:'필수 종목 ' + mandatory + '개를 모두 구독하려면 한도를 늘리세요.'};
    return {symbols, risk, capacity, wait_ms};
  }

  function presetForm(preset, currentRisk) {
    if (!list(preset?.symbols) || !list(preset.risk) || !int(preset.capacity,1,20)) return null;
    const existing = currentRisk.trim() ? currentRisk.trim().split(/[,\s]+/) : [];
    if (!list(existing)) return null;
    const risk = [...new Set([...existing,...preset.risk])];
    if (preset.symbols.length > 20 || risk.length > preset.capacity) return null;
    return {symbols:preset.symbols.join(', '),risk:risk.join(', '),capacity:preset.capacity};
  }

  function command(s, action, form) {
    if (!s) return null;
    const message = {action, revision:s.revision};
    if (action === 'show_paste' || action === 'cancel_paste')
      return s.active === 'paste' && s.busy ? message : null;
    if (action === 'stop') return ['stream','history'].includes(s.active) ? message : null;
    if (s.busy) return null;
    if (action === 'paste' || action === 'register') return s.can_register ? message : null;
    if (action === 'delete') return s.registered ? message : null;
    if (action === 'verify') return s.report ? {...message, run_id:s.report.run_id} : null;
    if (!['demo','history','stream'].includes(action) || (action !== 'demo' && !s.registered)) return null;
    const settings = options(form,s.required);
    if (settings.error) return null;
    if (action === 'demo') {
      if (!['normal','gap'].includes(form.scenario)) return null;
      settings.scenario = form.scenario;
    }
    return {...message, ...settings};
  }

  function filteredBars(bars, code, filter) {
    return bars.filter(b => b.symbol === code && (filter === 'all' || (filter === 'eligible' && b.eligible)
      || (filter === 'excluded' && !b.eligible))).sort((a,b) => Date.parse(a.occurred) - Date.parse(b.occurred));
  }

  function suggestion(report) {
    if (report?.format !== 'feed.v2' || !report.complete
        || !report.plan.active.every(code => report.quality[code].confirmation.count >= 20)) return null;
    return int(report.stats.suggested_wait_ms,0,60000) ? report.stats.suggested_wait_ms : null;
  }

  function connection(s) {
    const live = s.live;
    return {
      auth:auth[live.auth],
      subscription:live.subscribed ? '승인' : s.active === 'stream' ? '승인 대기' : '구독 안 함',
      tick:live.last_tick_at ? instant(live.last_tick_at) : live.subscribed ? '수신 대기' : '수신 없음',
      delay:live.last_tick_at ? ms(live.last_delay_ms) : '미측정',
      saved:live.last_saved_at ? instant(live.last_saved_at) : '저장 없음'
    };
  }

  if (typeof module !== 'undefined') {
    module.exports = {options, command, validState, validReport, filteredBars, precise, connection, suggestion, presetForm};
    return;
  }

  const ui = key => get('feed-' + key);
  const buttons = {paste:'paste', 'cancel-paste':'cancel_paste', register:'register', remove:'delete', sample:'demo', fetch:'history', stream:'stream',
    stop:'stop', replay:'verify'};
  let current = null;
  let selected = '';
  let updating = false;
  let pending = null;
  let chartRows = [];

  function form() {
    return {symbols:ui('symbols').value, risk:ui('risk').value, capacity:ui('capacity').valueAsNumber,
      wait_ms:ui('wait').valueAsNumber, scenario:ui('scenario').value};
  }

  function buttonCommand(key) {
    const action = key === 'paste' && current?.active === 'paste' ? 'show_paste' : buttons[key];
    return command(current,action,form());
  }

  function controls() {
    const blocked = !current || finished || updating;
    ui('preset').hidden = !current?.preset;
    ui('preset').disabled = blocked || current.busy || !presetForm(current.preset,ui('risk').value);
    const pasting = current?.active === 'paste';
    ui('paste').textContent = pasting ? '입력 창 다시 보기' : '키 붙여넣기';
    ui('cancel-paste').hidden = !pasting;
    ui('refresh').disabled = finished || updating;
    get('settings-refresh').disabled = finished || updating;
    for (const field of ['symbols','risk','wait','capacity','scenario'])
      ui(field).disabled = blocked || current.busy;
    for (const key of Object.keys(buttons))
      ui(key).disabled = blocked || !buttonCommand(key);
    ui('history').disabled = blocked || current.busy || !current.recent.length;
    ui('hint').textContent = current ? options(form(),current.required).error || '' : '';
    const choice = form();
    get('settings-symbols').textContent = ui('hint').textContent ||
      '시세 수집 설정 · 관심 ' + (choice.symbols || '없음') + ' · 위험 감시 ' + (choice.risk || '없음')
      + ' · 필수 ' + (current?.required.join(', ') || '없음') + ' · 최대 ' + choice.capacity + '종목';
    const report = current?.report;
    const eligible = report?.format === 'feed.v2' && report.source !== 'history' && report.complete;
    ui('inspect').disabled = blocked || current.busy || !eligible;
    ui('inspect-note').textContent = eligible ? '마감 당시 정보만 사용해 관찰 판단을 확인합니다.'
      : '정상 종료한 체결 기록과 마감 순번이 필요합니다. 과거 조회분은 제외됩니다.';
    const wait = suggestion(current?.report);
    ui('apply').disabled = blocked || current.busy || !int(wait,0,60000) || wait === form().wait_ms;
  }

  function drawConnection(s) {
    const view = s && connection(s);
    ui('order').textContent = s ? '외부 주문·정정·취소 차단' : '외부 주문 권한 미확인';
    ui('order').classList.toggle('feed-alert',!s);
    ui('auth').textContent = view?.auth || '미확인';
    ui('auth').classList.toggle('feed-alert',s?.live.auth === 'failed');
    ui('subscription').textContent = view?.subscription || '미확인';
    ui('last-tick').textContent = view?.tick || '미확인';
    ui('delay').textContent = view?.delay || '미측정';
    ui('last-saved').textContent = view?.saved || '미확인';
    ui('pause').textContent = s?.live.paused_reason || '';
    ui('pause').hidden = !s?.live.paused_reason || s.live.paused_reason === s.error;
    const storage = s?.storage;
    const size = bytes => (bytes / 1048576).toLocaleString('ko-KR',{maximumFractionDigits:2}) + ' MiB';
    ui('storage').textContent = storage ? '기록 저장소 ' + size(storage.bytes) + ' / ' + size(storage.limit_bytes)
      + ' · ' + storage.review_days + '일 보관 점검 · 자동 삭제 안 함'
      + (storage.review_due ? ' · 보관 기간과 남은 공간을 확인하세요.' : '') : '기록 저장소 미확인';
    ui('storage').classList.toggle('feed-warn',!!storage?.review_due);
  }

  function drawControls(s) {
    drawConnection(s);
    ui('account').textContent = '로컬 계좌 별칭 ' + s.account + ' · 시세 조회 전용';
    ui('health').textContent = s.active !== 'stream' ? labels[s.active] : s.live.paused_reason ? '재구독 대기'
      : !s.live.subscribed ? '실시간 연결 확인 중'
      : s.live.last_tick_at ? '실시간 구독 중' : '체결 수신 대기';
    ui('health').classList.toggle('busy',s.busy);
    ui('health').classList.toggle('connected',s.connected);
    if (ui('status').textContent !== s.message) ui('status').textContent = s.message;
    ui('key').textContent = s.registered ? '등록됨' : '미등록';
    ui('key').classList.toggle('feed-ok',s.registered);
    ui('key-info').textContent = s.active === 'paste'
      ? '창이 안 보이면 ‘입력 창 다시 보기’를 누르거나 Alt+Tab으로 ‘ARGOS · 키움 모의투자 키 등록’ 창을 선택하세요.'
      : !s.can_register ? 'Windows에서 디스크 계좌로 실행하면 키를 등록할 수 있습니다.'
      : s.registered ? '이 PC에 키가 저장되어 있습니다. 새 키를 등록하면 기존 키가 교체됩니다.'
      : '키 붙여넣기를 누른 뒤 키움에서 App Key와 App Secret을 하나씩 복사해 Windows 입력 창에 붙여넣으세요.';
    ui('required').textContent = '계좌 필수 종목 ' + (s.required.join(', ') || '없음') +
      ' · 수집 중 보유·미체결이 바뀌면 중지 후 다시 구독하세요.';
  }

  function drawHistory(s) {
    const choices = s.recent.map(r => new Option(stamp(r.started) + ' · ' + sources[r.source],r.run_id));
    if (s.report && !s.recent.some(r => r.run_id === s.report.run_id))
      choices.unshift(new Option(stamp(s.report.started) + ' · ' + sources[s.report.source],s.report.run_id));
    if (!s.report) choices.unshift(new Option(choices.length ? '기록 선택' : '기록 없음',''));
    ui('history').replaceChildren(...choices);
    ui('history').value = s.report?.run_id || '';
  }

  function drawMetrics(report) {
    const s = report.stats;
    function metric(name, value, detail) {
      const item = element('div','');
      item.append(element('dt',name),element('dd',value),element('small',detail));
      return item;
    }
    ui('metrics').replaceChildren(
      metric('수집 이벤트',number(s.events) + '건','체결 틱 ' + number(s.ticks) + '건'),
      metric('기록 5분봉',number(s.bars) + '개','누락 ' + number(s.missing) + '구간'),
      metric('지연 중앙값',ms(s.p50_ms),'체결 → 수신'),
      metric('지연 95백분위',ms(s.p95_ms),'체결 → 수신'),
      metric('단절',number(s.gaps) + '회','종목 ' + report.plan.active.length + '개'),
      metric('중복',number(s.duplicates) + '건','정정 ' + number(s.corrections) + '건')
    );
    const wait = suggestion(report);
    ui('suggestion').textContent = '다음 수집 권장 대기 ' + ms(wait);
    ui('timing-note').textContent = !report.format ? '이전 형식의 기록은 권장 대기를 계산하지 않습니다.'
      : !report.complete ? '수집을 정상 종료한 기록에서만 적용할 수 있습니다.'
      : wait === null ? '종목마다 봉 확정 지연 표본이 20개 이상이고 95백분위가 60,000ms 이하여야 합니다.'
      : '종목별 봉 확정 지연의 95백분위 중 가장 긴 시간입니다. 저장한 기록의 입력 대기는 유지됩니다.';
  }

  function drawPlan(report) {
    const {plan, last_tick:tick, gaps} = report;
    ui('active').replaceChildren(...plan.active.map(s => {
      const item = element('li',symbolLabel(s));
      item.append(element('b',plan.reasons[s].map(reason => reasons[reason]).join(' · ')));
      return item;
    }));
    ui('waiting').textContent = plan.waiting.length ? '대기 ' + plan.waiting.join(', ') : '';
    ui('missing').textContent = plan.missing.length ? '필수 종목 누락 ' + plan.missing.join(', ') : '';
    ui('tick').textContent = tick
      ? '최근 체결 틱 · ' + symbolLabel(tick.symbol) + ' · ' + money(tick.price) + ' · ' + stamp(tick.occurred) : '';
    ui('gaps').hidden = !gaps.length;
    ui('intervals').replaceChildren(...gaps.map(g => element('li',instant(g.start) + ' → '
      + (g.end ? instant(g.end) : '복구 미확인') + ' · ' + (g.reason || '원인 미확인'))));
  }

  // Narrow screens use the same column headings as labels beside each value.
  function fillTable(key, records, columns) {
    const body = ui(key);
    const labels = [...body.closest('table').querySelectorAll('thead th')].map(th => th.textContent);
    body.replaceChildren(...records.map(record => {
      const row = document.createElement('tr');
      if (record.eligible !== undefined) row.dataset.eligible = String(record.eligible);
      for (const value of columns(record)) {
        const cell = row.insertCell();
        cell.dataset.label = labels[cell.cellIndex];
        const [main,detail] = Array.isArray(value) ? value : [value];
        cell.append(main);
        if (detail) cell.append(element('small',detail));
      }
      return row;
    }));
  }

  function drawQuality(report) {
    ui('latency').hidden = !report.format;
    if (!report.format) return;
    const latency = sample => [
      sample.count ? number(sample.p50_ms) + ' / ' + number(sample.p95_ms) : '미측정',
      '표본 ' + number(sample.count) + '개'
    ];
    const rate = (count,ratio) => [ratio === null ? '미측정' : percent(ratio),number(count) + '구간'];
    fillTable('quality',report.plan.active,code => {
      const q = report.quality[code];
      return [
        [symbolLabel(code),q.last_tick_at ? instant(q.last_tick_at) + ' · ' + ms(q.last_delay_ms) : '체결 미수신'],
        latency(q.received),latency(q.available),latency(q.confirmation),number(q.observed) + '개',
        rate(q.late,q.late_rate),rate(q.unconfirmed,q.unconfirmed_rate)
      ];
    });
  }

  function drawDecisions(report, code, filter, reset) {
    ui('fixed').hidden = !report.format;
    if (!report.format) return;
    const period = d => d.start.slice(11,16) + ' ~ ' + d.occurred.slice(11,16);
    const rows = filteredBars(report.decisions,code,filter).reverse();
    if (reset) ui('decision-scroll').scrollTop = 0;
    ui('decision-scroll').hidden = !rows.length;
    ui('no-decisions').textContent = rows.length ? '' : report.source === 'history'
      ? '과거 조회분에는 마감 판정이 없습니다.' : '선택한 조건의 마감 판정이 없습니다.';
    fillTable('decisions',rows,d => {
      const b = d.bar;
      return [
        [period(d),d.start.slice(0,10)],precise(d.deadline),number(d.cutoff_seq),
        d.eligible ? decisions.eligible : ['보류',decisions[d.reason]],b ? 'v' + b.version : '—',
        b ? [b.open,b.high,b.low,b.close].map(number).join(' / ') : '—',b ? number(b.volume) : '—'
      ];
    });
    const stopped = report.interruptions.filter(d => d.symbol === code);
    ui('interruptions').replaceChildren(...stopped.map(d => element('li',d.start.slice(0,10) + ' ' + period(d)
      + ' · ' + precise(d.available) + ' 관찰 중단 · 마감 판정 없음')));
    const changes = report.revisions.filter(v => v.symbol === code);
    ui('changes').hidden = !changes.length;
    ui('revisions').replaceChildren(...changes.map(v => element('li',instant(v.available)
      + ' · 순번 ' + number(v.seq) + ' · v' + v.version + (v.after_deadline ? ' · 마감 후' : '')
      + ' · ' + (Object.hasOwn(revisions,v.reason) ? revisions[v.reason] : '자료 변경')
      + ' · 영향받은 봉 ' + v.affected.map(t => stamp(t).slice(0,16)).join(', ')
      + (v.bar ? ' · 종가 ' + money(v.bar.close) + ' · 거래량 ' + number(v.bar.volume) + '주' : ''))));
  }

  function drawChart() {
    const svg = ui('chart'), width = svg.clientWidth, height = svg.clientHeight;
    if (!width || !chartRows.length) return;
    const bars = chartRows.slice(-Math.max(1,Math.min(60,Math.floor((width-85)/6))));
    const high = Math.max(...bars.map(b => b.high)), low = Math.min(...bars.map(b => b.low));
    const maxVolume = Math.max(1,...bars.map(b => b.volume));
    const ceiling = high === low ? high + 1 : high;
    const floor = high === low ? low - 1 : low;
    const chartWidth = Math.max(width - Math.max(66,number(ceiling).length * 8 + 12),45);
    const step = chartWidth / bars.length, body = Math.min(step * .65,32);
    const y = p => 10 + (ceiling - p) / (ceiling - floor) * (height - 85);
    const fragment = document.createDocumentFragment();
    function mark(tag, attributes, content) {
      const node = document.createElementNS('http://www.w3.org/2000/svg',tag);
      for (const [name,value] of Object.entries(attributes)) node.setAttribute(name,value);
      if (content) node.textContent = content;
      fragment.append(node);
    }
    svg.setAttribute('viewBox','0 0 ' + width + ' ' + height);
    for (let i = 0; i <= 4; i++) {
      const price = ceiling - (ceiling - floor) * i / 4;
      if (!Number.isInteger(price) && ceiling - floor < 4) continue;
      mark('line',{x1:0,x2:chartWidth,y1:y(price),y2:y(price)});
      mark('text',{x:width-1,y:y(price)+4,'text-anchor':'end'},number(Math.round(price)));
    }
    mark('line',{x1:0,x2:chartWidth,y1:height-26,y2:height-26});
    const every = Math.ceil(74 / step);
    const mixed = current.report.format && bars.some(b => b.eligible) && bars.some(b => !b.eligible);
    bars.forEach((b,i) => {
      const center = step * (i + .5);
      const style = b.open === b.close ? 'feed-flat' : b.open > b.close ? 'feed-down' : 'feed-up';
      mark('rect',{x:center-.75,y:y(b.high),width:1.5,height:Math.max(1,y(b.low)-y(b.high)),class:style});
      mark('rect',{x:center-body/2,y:y(Math.max(b.open,b.close)),width:body,
        height:Math.max(2,Math.abs(y(b.open)-y(b.close))),class:style});
      const volume = b.volume / maxVolume * 33;
      mark('rect',{x:center-body/2,y:height-26-volume,width:body,height:volume,class:'feed-volume'});
      if (mixed && !b.eligible) mark('circle',{cx:center,cy:height-68,r:3,class:'feed-omit'});
      if ((bars.length - i - 1) % every === 0 && (i === bars.length-1 || center > 18))
        mark('text',{x:center,y:height-5,'text-anchor':'middle'},b.occurred.slice(11,16));
    });
    svg.replaceChildren(fragment);
    const end = bars[0].occurred.slice(0,10) === bars.at(-1).occurred.slice(0,10)
      ? bars.at(-1).occurred.slice(11,16) : stamp(bars.at(-1).occurred).slice(0,16);
    ui('chart-info').textContent = '최근 ' + bars.length + '개 · ' + stamp(bars[0].occurred).slice(0,16) + ' ~ ' + end
      + (mixed ? ' · 주황색 원은 판단 제외' : '');
  }

  function drawBars(reset = false) {
    const report = current?.report;
    if (!report) return;
    const code = ui('symbol').value, filter = ui('filter').value;
    drawDecisions(report,code,filter,reset);
    chartRows = filteredBars(report.bars,code,filter);
    const empty = !chartRows.length;
    ui('plot').hidden = ui('table').hidden = empty;
    ui('no-bars').hidden = !empty;
    if (empty) {
      ui('rows').replaceChildren();
      ui('chart').replaceChildren();
      ui('no-bars').textContent = !report.bars.length ? '기록된 5분봉이 없습니다.'
        : '해당 종목과 판단 조건에 맞는 5분봉이 없습니다.';
      return;
    }
    const last = chartRows.at(-1);
    ui('last').textContent = money(last.close);
    ui('last-at').textContent = stamp(last.occurred) + ' 종가';
    drawChart();
    ui('explain').textContent = (report.bars.length < report.stats.bars
      ? '전체 ' + number(report.stats.bars) + '개 중 최근 ' + number(report.bars.length) + '개 기준. ' : '')
      + '조건에 맞는 봉 ' + number(chartRows.length) + '개 · ' + (report.format
        ? '과거 조회분과 마감 후 도착한 자료는 당시 판단에서 제외됩니다.' : '마감 순번이 없는 이전 형식의 참고 자료입니다.');
    const formatTime = (timestamp,occurred) => {
      const t = element('time',precise(timestamp));
      t.dateTime = timestamp;
      t.title = stamp(timestamp);
      return [t,timestamp.slice(0,10) !== occurred.slice(0,10) ? timestamp.slice(0,10) : ''];
    };
    fillTable('rows',chartRows.slice().reverse(),b => [
      stamp(b.occurred),number(b.open),number(b.high),number(b.low),number(b.close),number(b.volume),
      formatTime(b.collected,b.occurred),formatTime(b.available,b.occurred),'v' + b.version,
      !report.format ? '참고용' : b.eligible ? '사용 가능' : b.historical ? '조회분 제외' : '사용 제외'
    ]);
    if (reset) ui('scroll').scrollTop = 0;
  }

  function drawReport(r) {
    const reset = ui('result').dataset.runId !== r?.run_id;
    ui('result').dataset.runId = r?.run_id || '';
    ui('source').hidden = ui('result').hidden = ui('data').hidden = !r;
    ui('empty').hidden = !!r;
    ui('symbol').disabled = !r;
    ui('filter').disabled = !r?.format;
    if (!r) {
      chartRows = [];
      return;
    }
    ui('source').textContent = sources[r.source];
    const collecting = current.active === 'stream' || current.active === 'history';
    if (reset) ui('run-id').value = r.run_id;
    ui('summary').textContent = stamp(r.started) + ' 시작 · 입력 대기 ' + ms(r.wait_ms);
    ui('verified').textContent = !r.verified ? '' : !r.format ? '이전 형식 재생 일치'
      : r.complete ? '재생 일치' : '저장 구간만 재생 일치';
    ui('checkpoint').textContent = r.format ? r.format + ' · 저장 구간 ' + number(r.segments)
      + '개 · 마지막 순번 ' + number(r.last_seq) + ' · ' + instant(r.last_saved_at) + ' 저장'
      : '이전 형식 · 마감 순번이 없어 엄격한 판정에서 제외됩니다.';
    ui('continuity').hidden = r.complete !== false;
    ui('continuity').textContent = collecting ? '수집 중간 기록입니다. 마지막 저장 이후의 자료는 아직 반영되지 않았습니다.'
      : '중단된 기록입니다. 마지막 저장 순번 이후는 미확인이며 판단에 사용할 수 없습니다.';
    ui('data').dataset.legacy = String(!r.format);
    drawMetrics(r);
    drawQuality(r);
    drawPlan(r);
    if (reset) {
      ui('symbol').replaceChildren(...r.plan.active.map(code => new Option(symbolLabel(code),code)));
      ui('filter').value = 'all';
      ui('changes').open = ui('gaps').open = false;
    }
    drawBars(reset);
  }

  function error(message) {
    ui('error').textContent = message;
    ui('error').hidden = !message;
    get('settings-error').textContent = message;
    get('settings-status').textContent = ui('status').textContent;
    get('settings-account').textContent = current ? '로컬 계좌 별칭 ' + current.account : '계좌 미확인';
    ui('setup').textContent = !current ? '키 등록 상태 미확인' : current.registered
      ? '모의 키 등록됨 · 선택한 경우에만 키움 모의 서버에 연결합니다.'
      : '미등록 · 증권사 설정에서 모의 키를 등록한 뒤 구독하세요.';
    document.dispatchEvent?.(new CustomEvent('argos:feed',{detail:{
      feed:current, info:current && connection(current), storage:ui('storage').textContent
    }}));
  }

  async function request(body = null, run = '', background = false) {
    if (finished || updating || (background && pending)) return;
    if (['paste','register','delete'].includes(body?.action))
      document.dispatchEvent?.(new CustomEvent('argos:mock54-key-change'));
    const tag = pending = {};
    if (!background) {
      updating = true;
      controls();
    }
    const options = {headers:{'X-Argos-Session':token}, cache:'no-store', signal:AbortSignal.timeout(12000)};
    if (body) {
      options.method = 'POST';
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    try {
      const response = await fetch('/feed' + (run ? '?run_id=' + run : ''),options);
      const data = await response.json();
      if (pending !== tag || finished) return;
      const conflict = response.status === 409;
      const next = conflict ? data.state : data;
      if ((!response.ok && !conflict) || !validState(next) || (run && !conflict && next.report?.run_id !== run))
        throw new Error('feed');
      if (background && current && current.revision === next.revision && !next.busy && !current.busy
          && JSON.stringify(current.preset) === JSON.stringify(next.preset)) return;
      current = next;
      selected = !conflict && !next.busy ? run : '';
      drawControls(next);
      drawHistory(next);
      drawReport(next.report);
      error(conflict ? data.error || '시세 상태가 바뀌었습니다. 요청을 다시 보내지 않았습니다.' : next.error);
    } catch {
      if (pending !== tag) return;
      current = null;
      selected = '';
      ui('health').textContent = '상태 미확인';
      ui('health').classList.remove('connected','busy');
      ui('status').textContent = '';
      drawConnection(null);
      ui('key').textContent = '미확인';
      ui('key').classList.remove('feed-ok');
      ui('key-info').textContent = '현재 키 등록 상태를 확인할 수 없습니다.';
      drawReport(null);
      ui('empty').hidden = true;
      error((body ? '처리 결과를 확인할 수 없습니다. 요청을 다시 보내지 않았습니다. ' :
        '수집 상태나 기록을 확인할 수 없습니다. ') + '상태를 새로고침하세요.');
    } finally {
      if (pending === tag) {
        pending = null;
        updating = false;
        controls();
      }
    }
  }

  function confirmAction(action) {
    const account = current.account;
    if (action === 'cancel_paste') return confirm('계좌 별칭 ' + account + '의 키 입력을 취소하고 Windows 창을 닫을까요?'
      + '\n입력 중인 값은 사라집니다. 이미 저장된 키는 그대로 유지됩니다.');
    if (action === 'paste' || action === 'register') {
      const instruction = action === 'paste'
        ? 'Windows 입력 창이 열리면 키움의 모의투자 APP KEY 관리에서 복사 버튼을 눌러 App Key와 App Secret을 하나씩 붙여넣으세요.'
        : 'Windows 파일 선택 창에서 모의투자용 App Key 파일과 App Secret 파일을 차례로 선택하세요.';
      return confirm(instruction + '\n‘계좌 APP KEY 관리’에서 받은 실전 키나 파일은 사용하지 마세요.'
        + '\n\n로컬 계좌 별칭 ' + account + ' · 이 PC의 Windows 자격 증명 관리자'
        + (current.registered ? '\n기존 키를 새 키로 교체합니다.' : '\n새 키를 저장합니다.')
        + '\n키움의 모의투자 APP KEY 관리에서 발급한 키가 맞습니까?');
    }
    if (action === 'delete') return confirm('계좌 별칭 ' + account + '에 저장한 키를 Windows 자격 증명 관리자에서 삭제할까요?'
      + '\n키움에서 발급한 키와 다운로드한 원본은 그대로 남습니다.');
    if (action === 'stream' || action === 'history') return confirm('계좌 별칭 ' + account + '의 등록 키로 키움 모의 서버에 접속합니다.\n'
      + '주문 없이 국내주식 시세를 수집하고 기록합니다.\n' + (action === 'history' ? '5분봉을 조회할까요?' : '실시간 구독을 시작할까요?'));
    return true;
  }

  if (token === 'offline' || location.protocol === 'file:') {
    ui('account').textContent = '화면 단독 실행';
    ui('health').textContent = '연결 안 됨';
    ui('key').textContent = '미확인';
    ui('status').textContent = '시세를 수집하려면 Argos.exe를 실행하세요.';
    ui('key-info').textContent = '단독 화면에서는 키를 등록하거나 조회할 수 없습니다.';
    return;
  }
  const tabs = ['feed','settings','dashboard','observation','system'];
  const visible = () => tabs.some(tab => !get(tab + '-view').hidden) && !document.hidden;
  const refresh = () => { if (visible()) request(null,selected); };
  for (const tab of tabs) get('show-' + tab).addEventListener('click',refresh);
  document.addEventListener('visibilitychange',refresh);
  ui('refresh').addEventListener('click',refresh);
  get('dash-refresh').addEventListener('click',refresh);
  get('system-refresh').addEventListener('click',refresh);
  get('settings-refresh').addEventListener('click',refresh);
  get('obs-refresh').addEventListener('click',refresh);
  ui('inspect').addEventListener('click',() => {
    if (current?.report && !ui('inspect').disabled)
      document.dispatchEvent(new CustomEvent('argos:inspect',{detail:current.report.run_id}));
  });
  ui('run-id').addEventListener('focus',event => event.target.select());
  for (const key of Object.keys(buttons)) {
    ui(key).addEventListener('click',() => {
      if (updating || finished) return;
      const body = buttonCommand(key);
      if (body && confirmAction(body.action) && current?.revision === body.revision) request(body);
    });
  }
  for (const key of ['symbols','risk','capacity','wait','scenario']) ui(key).addEventListener('input',controls);
  ui('preset').addEventListener('click',() => {
    const preset = presetForm(current?.preset,ui('risk').value);
    if (!preset || updating || finished || current.busy) return;
    if (!confirm('관심 목록을 ' + (preset.symbols || '빈 목록') + '으로 교체합니다. 기존 위험 감시는 유지됩니다.\n입력란에만 반영할까요?')) return;
    for (const key of ['symbols','risk','capacity']) ui(key).value = preset[key];
    controls();
    ui('symbols').focus();
  });
  ui('apply').addEventListener('click',() => {
    const next = suggestion(current?.report);
    if (updating || finished || current?.busy || !int(next,0,60000)) return;
    ui('wait').value = next;
    ui('wait').focus();
    controls();
  });
  ui('history').addEventListener('change',() => {
    if (id(ui('history').value)) request(null,ui('history').value);
  });
  for (const key of ['symbol','filter']) ui(key).addEventListener('change',() => drawBars(true));
  new ResizeObserver(drawChart).observe(ui('chart'));
  let idle = 0;
  setInterval(() => {
    if (current && visible() && (current.busy || ++idle % 4 === 0)) request(null,selected,true);
  },1500);
})();
