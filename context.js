'use strict';

// Opening either panel reads the local archive only. External jobs require one fresh approval.
(() => {
  const guides = {
    'kiwoom-kr':'목록에 없는 업종은 3자리 코드를 입력하세요. 000·100·200은 제외합니다. 현재 지수 응답에는 거래일이 없어 조회 수신 시각을 표시하며 장외 조회는 지연·과거 자료로 구분합니다.',
    'kiwoom-etf':'키움 미국 모의 ETF 시세입니다. 상품 가격과 추종하는 원지수의 수치는 다릅니다.',
    'alpaca-etf':'Alpaca ETF 시세입니다. 상품 가격과 추종하는 원지수의 수치는 다릅니다.',
    'alpaca-index':'Alpaca 원지수입니다. ETF와 구분하며 계정의 지수 데이터 권한이 필요할 수 있습니다.',
    ecb:'ECB 기준환율로 계산한 참고용 원/달러 · 실제 거래용 아님'
  };
  const actions = {current:'현재 지표 조회 중',history:'분봉 수집 중',stream:'실시간 관찰 중',daily:'일별 자료 수집 중'};
  const intervals = {'1m':'1분','1d':'일별',tick:'시점'};
  const csvCodes = ['COMP','NDX','SPX','DJIA','DJX','VIX','USDKRW','001','101','201'];
  const maxBytes = 256 * 1024;
  const text = x => typeof x === 'string';
  const integer = x => Number.isSafeInteger(x) && x >= 0;
  const numeric = x => text(x) && /^-?\d+(?:\.\d+)?$/.test(x);
  const date = x => text(x) && /^\d{4}-\d\d-\d\d$/.test(x)
    && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().startsWith(x);
  const instant = x => text(x) && date(x.slice(0,10)) && /T\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(x)
    && Number.isFinite(Date.parse(x));
  const code = x => text(x) && /^[A-Z0-9:.^_-]{1,24}$/.test(x);
  const distinct = items => new Set(items).size === items.length;
  const list = (items,valid) => Array.isArray(items) && items.every(valid);
  const validId = id => text(id) && /^[0-9a-f]{32}$/.test(id);
  const firstDay = c => c?.source === 'ecb' && date(c.day)
    ? new Date(Date.parse(c.day) - 45 * 86400000).toISOString().slice(0,10) : '';
  const validChoice = c => Object.hasOwn(guides,c?.source) && text(c.label)
    && typeof c.enabled === 'boolean' && typeof c.open === 'boolean' && (c.day === '' || date(c.day))
    && list(c.actions,name => Object.hasOwn(actions,name)) && distinct(c.actions)
    && list(c.items,item => code(item?.code) && text(item.name)) && distinct(c.items.map(i => i.code));
  const validRow = r => validId(r?.id) && (Object.hasOwn(guides,r.source) || ['csv','demo'].includes(r.source))
    && [r.label,r.name,r.kind,r.unit].every(text) && code(r.code) && Object.hasOwn(intervals,r.interval)
    && date(r.day) && instant(r.at) && instant(r.available_at) && Date.parse(r.at) <= Date.parse(r.available_at)
    && numeric(r.price) && +r.price > 0
    && [r.change_pct,r.volatility_pct].every(n => n === null || numeric(n))
    && [r.advances,r.declines,r.unchanged,r.missing].every(n => n === null || integer(n))
    && integer(r.count) && typeof r.stale === 'boolean' && typeof r.exportable === 'boolean';
  function validState(s) {
    return s?.order_enabled === false && integer(s.revision) && instant(s.asof)
      && (s.active === 'idle' || Object.hasOwn(actions,s.active)) && s.busy === (s.active !== 'idle')
      && text(s.message) && text(s.error) && list(s.choices,validChoice) && distinct(s.choices.map(c => c.source))
      && list(s.rows,validRow) && distinct(s.rows.map(r => r.id));
  }

  // Daily imports have exactly four scalar fields. Reject unrelated files before sending anything.
  function inspectCSV(raw) {
    if (!text(raw) || !raw || new TextEncoder().encode(raw).length > maxBytes) return null;
    const lines = raw.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').replace(/\n+$/,'').split('\n');
    const cells = line => line.split(',').map(v => v.replace(/^"([^"]*)"$/,'$1'));
    if (lines.length < 2 || lines.length > 1001 || cells(lines[0]).join(',') !== 'code,day,price,available_at') return null;
    const codes = new Set(), keys = new Set();
    for (const line of lines.slice(1)) {
      const values = cells(line);
      const [id,day,value,available] = values;
      if (values.length !== 4 || !csvCodes.includes(id) || !date(day) || !/^\d{1,13}(?:\.\d{1,12})?$/.test(value)
          || !(+value > 0) || !instant(available) || keys.has(id + day)) return null;
      codes.add(id);
      keys.add(id + day);
    }
    return {count:lines.length - 1,codes:[...codes]};
  }

  function authorized(choice,codes) {
    return choice && list(codes,c => code(c) && (choice.source === 'kiwoom-kr'
      ? /^[012]\d{2}$/.test(c) && !c.endsWith('00') : choice.items.some(i => i.code === c)))
      && codes.length >= 1 && codes.length <= 3 && distinct(codes);
  }
  function command(s,action,form = {}) {
    if (!validState(s) || !form) return null;
    const base = {action,revision:s.revision};
    if (s.busy) return action === 'stop' ? base : null;
    if (action === 'demo') return base;
    if (form.confirmed !== true) return null;
    if (action === 'import') return inspectCSV(form.csv) ? {...base,csv:form.csv,confirmed:true} : null;
    const c = s.choices.find(item => item.source === form.source);
    if (!c?.enabled || !c.actions.includes(action) || !authorized(c,form.codes)
        || (action === 'stream' && !c.open)) return null;
    const body = {...base,source:c.source,codes:[...form.codes],confirmed:true};
    if (action === 'history' || action === 'daily') {
      if (!date(form.day) || !date(c.day) || form.day > c.day || form.day < firstDay(c)) return null;
      body.day = form.day;
    }
    return body;
  }

  const csvURL = r => validId(r?.id) && r.exportable === true ? '/context/bars.csv?id=' + r.id : null;
  const known = s => s.rows.filter(r => Date.parse(r.available_at) <= Date.parse(s.asof)
    && Date.parse(r.at) <= Date.parse(s.asof));
  function dashboard(s) {
    if (!validState(s)) return [];
    const recent = known(s).filter(r => r.source !== 'demo' && r.exportable)
      .sort((a,b) => Date.parse(b.at) - Date.parse(a.at) || Date.parse(b.available_at) - Date.parse(a.available_at));
    const latest = new Map();
    for (const row of recent) {
      const key = row.source + '/' + row.code;
      if (!latest.has(key)) latest.set(key,row);
      if (latest.size === 4) break;
    }
    return [...latest.values()];
  }
  if (typeof module !== 'undefined') {
    module.exports = {validState,command,inspectCSV,csvURL,dashboard};
    return;
  }

  const ui = name => get('context-' + name);
  const dash = name => get('dash-context-' + name);
  ui('panel').append(ui('content').content.cloneNode(true));
  ui('open').addEventListener('click',() => {
    get('show-settings').click();
    ui('panel').focus({preventScroll:true});
    ui('panel').scrollIntoView({block:'start'});
  });
  if (token === 'offline' || location.protocol === 'file:') {
    ui('status').textContent = '시장 환경을 보려면 Argos.exe를 실행하세요.';
    return;
  }

  const settings = () => !get('settings-view').hidden;
  const visible = () => !finished && !document.hidden && (settings() || !get('dashboard-view').hidden);
  const time = at => clock.format(new Date(at));
  const format = n => n === null ? '—' : Number(n).toLocaleString('ko-KR',{maximumFractionDigits:12});
  const pct = n => n === null ? '—' : (Number(n) > 0 ? '+' : '') + format(n) + '%';
  const origin = r => r.source === 'demo' ? '합성 예제' : r.source === 'csv' ? '가져온 CSV' : r.label;
  const status = r => r.source === 'demo' ? '합성' : r.stale ? '지연·과거' : r.exportable ? '저장 자료' : '수신 중 · 미저장';
  const period = r => r.action === 'current' ? '현재 조회' : r.action === 'stream' ? '실시간 관찰' : intervals[r.interval];
  const price = r => format(r.price) + ' ' + r.unit;
  const change = r => pct(r.change_pct) + (r.change_pct === null ? '' : r.interval === '1m' ? ' · 시가 대비' : ' · 전일 대비');
  let current = null, pending = null, downloading = false, file = null;
  let boxes = [], selection = '';
  const chosen = () => current?.choices.find(c => c.source === ui('source').value);

  function renderDashboard(s) {
    const rows = dashboard(s);
    dash('note').textContent = !s ? '저장 자료를 확인할 수 없습니다.' : rows.length
      ? '최근 저장 자료 · 합성 예제 제외 · 한국 시각' + (rows.some(r => r.source === 'ecb') ? ' · ECB 환율은 참고용' : '')
      : '표시할 지표가 없습니다. 합성 예제는 수집 설정에서만 표시됩니다.';
    dash('rows').replaceChildren(...rows.map(r => {
      const item = element('div','');
      const value = element('dd',price(r));
      value.append(element('small',change(r)),element('small',origin(r) + ' · ' + r.kind),
        element('small',time(r.at) + ' · ' + status(r),r.stale ? 'warn' : ''));
      item.append(element('dt',r.name),value);
      return item;
    }));
  }

  function renderRows(s) {
    const rows = s ? known(s) : [];
    ui('results').hidden = !rows.length;
    ui('ecb').hidden = !rows.some(r => r.source === 'ecb');
    ui('asof').textContent = s ? time(s.asof) + ' 한국 시각 기준' : '';
    ui('summary').textContent = !s ? '자료 미확인' : !rows.length ? '사용할 수 있는 저장 자료가 없습니다.'
      : '총 ' + rows.length + '건 · 합성 ' + rows.filter(r => r.source === 'demo').length
      + '건 · 가져온 CSV ' + rows.filter(r => r.source === 'csv').length + '건';
    ui('rows').replaceChildren(...rows.map(r => {
      const row = element('tr','');
      row.dataset.demo = String(r.source === 'demo');
      const name = element('td',r.name + ' · ' + r.code);
      name.append(element('small',origin(r)));
      const stamp = element('td',time(r.at));
      stamp.append(element('small',time(r.available_at)));
      const exportCell = element('td',r.exportable ? '' : '—');
      if (r.exportable) {
        const button = element('button','CSV 저장');
        button.setAttribute('aria-label',[origin(r),r.name,r.day,'CSV 저장'].join(' '));
        button.addEventListener('click',() => download(r));
        exportCell.append(button);
      }
      row.append(name,element('td',r.kind + ' · ' + period(r)),element('td',r.day),
        element('td',price(r)),element('td',pct(r.change_pct)),
        element('td',r.volatility_pct === null ? '—' : format(r.volatility_pct) + '%'),
        element('td',[r.advances,r.declines,r.unchanged].map(format).join(' / ')),
        element('td',[r.count,r.missing].map(format).join(' / ')),stamp,
        element('td',status(r),r.stale ? 'warn' : ''),exportCell);
      return row;
    }));
  }

  function resetApproval() {
    ui('consent').checked = ui('rights').checked = false;
  }
  function forgetFile() {
    file = null;
    ui('file').value = ui('file-note').textContent = '';
    ui('rights').checked = false;
  }
  function selectSource() {
    const c = chosen();
    resetApproval();
    ui('guide').textContent = c ? guides[c.source] : '';
    ui('custom-label').hidden = c?.source !== 'kiwoom-kr';
    ui('custom').value = '';
    ui('day').value = ui('day').max = c?.day || '';
    ui('day').min = firstDay(c);
    ui('day-label').hidden = !c?.actions.some(a => ['history','daily'].includes(a));
    boxes = [];
    ui('items').replaceChildren(...(c?.items || []).map(item => {
      const label = element('label','');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.autocomplete = 'off';
      box.value = item.code;
      box.addEventListener('input',edit);
      boxes.push(box);
      label.append(box,item.name + ' · ' + item.code);
      return label;
    }));
    controls();
  }
  function form(action) {
    if (action === 'import') return {csv:file?.text,confirmed:ui('rights').checked};
    const codes = boxes.filter(b => b.checked).map(b => b.value);
    if (chosen()?.source === 'kiwoom-kr' && ui('custom').value) codes.push(ui('custom').value);
    return {source:ui('source').value,codes,confirmed:ui('consent').checked,day:ui('day').value};
  }
  function controls() {
    const c = chosen();
    const draft = form();
    const idle = current && !current.busy && !pending?.post;
    const ok = authorized(c,draft.codes);
    ui('demo').disabled = ui('file').disabled = !idle;
    ui('refresh').disabled = !!pending;
    ui('rights').disabled = !idle || !file?.text;
    ui('import').disabled = ui('rights').disabled || !ui('rights').checked;
    ui('stop').hidden = !current?.busy;
    ui('stop').disabled = !current?.busy || !!pending?.post;
    ui('source').disabled = ui('picker').disabled = ui('day').disabled = !idle || !c;
    ui('consent').disabled = !idle || !c?.enabled || !ok;
    ui('limit').textContent = '선택한 항목 ' + draft.codes.length + ' / 3';
    for (const box of boxes) box.disabled = !box.checked && draft.codes.length >= 3;
    ui('custom').disabled = !ui('custom').value && draft.codes.length >= 3;
    ui('access').textContent = !c ? '확인 전' : !c.enabled ? '연결 불가'
      : c.actions.includes('stream') ? (c.open ? '정규장' : '정규장 외') : '조회 가능';
    ui('hint').textContent = !c ? '' : [
      !c.enabled && '이 실행 환경에서는 이 출처에 연결할 수 없습니다.',
      !draft.codes.length ? '항목을 1~3개 선택하세요.' : !ok && '중복 또는 잘못된 업종 코드를 확인하세요.',
      !ui('day-label').hidden && (!date(draft.day) || draft.day > c.day || draft.day < firstDay(c))
        && '수집 가능한 기준일을 선택하세요.',
      c.actions.includes('stream') && !c.open && '실시간 관찰은 정규장에만 가능합니다.'
    ].filter(Boolean).join(' ');
    for (const action of Object.keys(actions)) {
      ui(action).hidden = !c?.actions.includes(action);
      ui(action).disabled = !idle || !command(current,action,draft);
    }
  }
  function edit() {
    ui('consent').checked = false;
    controls();
  }
  function render(next) {
    const previous = current;
    current = next;
    if (!next || next.revision !== previous?.revision) {
      resetApproval();
      ui('download').textContent = '';
    }
    const key = JSON.stringify(next?.choices || []);
    if (selection !== key) {
      const source = ui('source').value;
      selection = key;
      ui('source').replaceChildren(...(next?.choices || []).map(c => new Option(c.label,c.source)));
      if (next?.choices.some(c => c.source === source)) ui('source').value = source;
      selectSource();
    }
    ui('status').textContent = next ? [actions[next.active],next.message].filter(Boolean).join(' · ') || '수집 대기'
      : '시장 환경 상태 미확인';
    ui('error').textContent = next?.error || '';
    renderDashboard(next);
    renderRows(next);
  }

  const options = () => ({headers:{'X-Argos-Session':token},cache:'no-store',mode:'same-origin',
    redirect:'error',signal:AbortSignal.timeout(15000)});
  async function download(row) {
    const url = csvURL(row);
    if (downloading || !url || !settings() || !visible() || !current?.rows.includes(row)) return;
    downloading = true;
    ui('download').textContent = '저장한 자료를 읽고 있습니다.';
    try {
      const response = await fetch(url,options());
      if (!response.ok) throw new Error();
      const data = await response.blob();
      if (!settings() || !visible() || !current?.rows.some(r => csvURL(r) === url)) return;
      const link = element('a','');
      link.href = URL.createObjectURL(data);
      link.download = ['market',row.source,row.code.replace(/[^A-Z0-9]/g,'-'),row.day,row.interval].join('-') + '.csv';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href),2000);
      ui('download').textContent = link.download + ' 다운로드를 요청했습니다.';
    } catch {
      ui('download').textContent = '자료를 가져오지 못했습니다. 저장 자료를 새로고침하세요.';
    } finally { downloading = false; }
  }
  async function request(body = null) {
    if (!visible() || (body && !settings()) || pending?.post || (!body && pending)) return;
    const tag = pending = {post:!!body};
    const opts = options();
    if (body) {
      resetApproval();
      if (body.action === 'import') forgetFile();
      opts.method = 'POST';
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
      ui('status').textContent = '요청을 처리하고 있습니다.';
    }
    controls();
    let reason = '시장 환경을 확인하지 못했습니다.';
    try {
      const response = await fetch('/context',opts);
      if (response.status === 409) reason = '시장 환경 상태가 바뀌었습니다.';
      if (response.status === 400) reason = '출처와 수집 조건 또는 CSV 내용을 확인하세요.';
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (pending !== tag || !visible()) return;
      if (!validState(data)) throw new Error();
      render(data);
    } catch {
      if (pending !== tag || !visible()) return;
      render(null);
      forgetFile();
      ui('error').textContent = reason + (body ? ' 재전송하지 않았습니다.' : '') + ' 저장 자료를 새로고침하세요.';
    } finally {
      if (pending === tag) {
        pending = null;
        controls();
      }
    }
  }
  async function readFile() {
    const selected = ui('file').files[0];
    ui('rights').checked = false;
    const tag = file = {};
    controls();
    ui('file-note').textContent = '';
    if (!selected) return;
    try {
      if (selected.size > maxBytes) throw new Error();
      const raw = new TextDecoder('utf-8',{fatal:true}).decode(await selected.arrayBuffer());
      if (tag !== file) return;
      const info = inspectCSV(raw);
      if (!info) throw new Error();
      tag.text = raw;
      ui('file-note').textContent = info.codes.join(', ') + ' · ' + info.count + '행 선택됨';
    } catch {
      if (tag !== file) return;
      forgetFile();
      ui('file-note').textContent = 'UTF-8 파일의 크기와 형식, 지원 코드, 공개 시각을 확인하세요.';
    }
    controls();
  }
  for (const name of [...Object.keys(actions),'demo','stop','import']) {
    ui(name).addEventListener('click',() => {
      const body = command(current,name,form(name));
      if (body) request(body);
    });
  }
  ui('source').addEventListener('change',selectSource);
  ui('file').addEventListener('change',readFile);
  for (const key of ['day','custom']) ui(key).addEventListener('input',edit);
  for (const key of ['consent','rights']) ui(key).addEventListener('input',controls);
  function navigate() {
    resetApproval();
    forgetFile();
    if (!visible()) {
      pending = null;
      render(null);
      controls();
    } else request();
  }
  for (const tab of document.querySelectorAll('.screens [aria-controls]')) tab.addEventListener('click',navigate);
  document.addEventListener('visibilitychange',navigate);
  for (const button of [ui('refresh'),get('settings-refresh'),get('dash-refresh')])
    button.addEventListener('click',() => request());
  let idleTicks = 0;
  setInterval(() => {
    if (current && visible() && !pending && (current.busy || ++idleTicks % 15 === 0)) request();
  },1000);
  if (visible()) request();
})();
