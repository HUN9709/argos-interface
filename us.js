'use strict';

// Only the launcher can open a credential window or contact a paper provider.
(() => {
  const labels = {kiwoom:'키움 미국 모의', alpaca:'Alpaca Paper'};
  const sources = Object.keys(labels);
  const activities = {idle:'대기', paste:'Windows 입력 대기', delete:'키 삭제 중',
    balance:'계좌 확인 중', history:'1분봉 수집 중', stream:'60초 관찰 중'};
  const text = value => typeof value === 'string';
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const decimal = value => text(value) && /^-?\d{1,48}(?:\.\d{1,24})?$/.test(value);
  const amount = value => value === null || decimal(value);
  const suffix = value => text(value) && /^[A-Za-z0-9]{4}$/.test(value);
  const symbol = value => text(value) && /^[A-Z]{1,5}(?:[.-][A-Z])?$/.test(value);
  const list = (rows, valid) => Array.isArray(rows) && rows.every(valid);
  const symbols = codes => list(codes,symbol) && codes.length <= 3 && new Set(codes).size === codes.length;
  const rate = value => text(value) && /^\d{1,6}(?:\.\d{1,4})?$/.test(value) && +value > 0;
  const fee = value => count(value) && value <= 1000;
  const stamp = value => text(value) && /T.*(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
  const date = value => text(value) && /^\d{4}-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
  const validAccount = a => a === null || (suffix(a?.suffix) && stamp(a.at) && typeof a.estimated === 'boolean'
    && [a.cash,a.available,a.equity].every(amount) && list(a.positions,p =>
      symbol(p?.symbol) && decimal(p.qty) && amount(p.avg) && amount(p.price)));
  const validRow = row => sources.includes(row?.provider) && symbol(row.symbol);
  const validBar = row => validRow(row) && date(row.day) && count(row.count)
    && count(row.missing) && amount(row.close) && (count(row.volume) || amount(row.volume));

  const terms = ['bps','minimum','per_share','extras'];
  const unsigned = value => text(value) && /^\d{1,14}(?:\.\d{1,12})?$/.test(value);
  function feeInputs(plan) {
    if (!unsigned(plan?.price) || +plan.price <= 0 || !count(plan.qty) || plan.qty < 1) return null;
    const input = {price:plan.price,qty:plan.qty};
    for (const p of sources) {
      if (!terms.every(key => unsigned(plan[p]?.[key]))) return null;
      input[p] = Object.fromEntries(terms.map(key => [key,plan[p][key]]));
    }
    return input;
  }
  function validFees(plan) {
    return plan === null || (!!feeInputs(plan) && list(plan.rows,r => sources.includes(r?.provider)
      && [r.buy,r.sell,r.total,r.breakeven_bps].every(v => decimal(v) && !v.startsWith('-')))
      && plan.rows.length === 2 && plan.rows[0].provider !== plan.rows[1].provider);
  }

  function validState(s) {
    if (s?.order_enabled !== false || !count(s.revision) || typeof s.enabled !== 'boolean'
        || !Object.hasOwn(activities,s.active) || s.busy !== (s.active !== 'idle')
        || !text(s.message) || !text(s.error) || !symbols(s.symbols) || !(date(s.day) || s.day === '')
        || !(date(s.latest) || s.latest === '') || !validFees(s.fees)
        || typeof s.market?.open !== 'boolean' || !date(s.market.day) || !text(s.market.label)
        || !(s.fx?.rate === '' || rate(s.fx?.rate)) || !fee(s.fx.fee_bps)
        || !(s.fx.at === null || stamp(s.fx.at))) return false;
    if (!sources.every(p => typeof s.registered?.[p] === 'boolean' && validAccount(s.accounts?.[p])
        && (!s.accounts[p] || s.registered[p]))) return false;
    const t = s.total;
    if (t !== null && !(count(t?.providers) && t.providers > 0
        && t.providers <= sources.filter(p => s.accounts[p]).length && decimal(t.usd)
        && [t.krw,t.fee,t.net,t.local_krw,t.combined_krw].every(amount))) return false;
    return list(s.bars,validBar)
      && list(s.quotes,q => validRow(q) && stamp(q.at) && typeof q.stale === 'boolean'
        && [q.price,q.bid,q.ask].every(amount))
      && list(s.comparisons,r => symbol(r?.symbol) && date(r.day) && count(r.minutes)
        && (r.reference_price == null || (unsigned(r.reference_price) && +r.reference_price > 0))
        && (amount(r.price_gap_bps) || Number.isFinite(r.price_gap_bps))
        && (r.volume_gap === null || Number.isSafeInteger(r.volume_gap)));
  }

  function parseSymbols(raw) {
    if (!text(raw)) return null;
    const codes = raw.trim().toUpperCase().split(/\s*,\s*|\s+/);
    return symbols(codes) ? codes : null;
  }

  function ready(s,provider) {
    return s.enabled && (provider === 'both' ? sources.every(p => s.registered[p])
      : sources.includes(provider) && s.registered[provider]);
  }

  // Explicit allowlist. A changed draft never starts a request for the previous watchlist.
  function command(s,action,form = {}) {
    if (!validState(s) || !form) return null;
    const base = {action,revision:s.revision};
    if (s.busy) return action === 'stop' || (action === 'show' && s.active === 'paste') ? base : null;
    if (action === 'clear') return base;
    if (action === 'watch') {
      const codes = parseSymbols(form.symbols);
      return codes ? {...base,symbols:codes} : null;
    }
    if (action === 'fx') return rate(form.rate) && fee(form.fee_bps)
      ? {...base,rate:form.rate,fee_bps:form.fee_bps} : null;
    if (action === 'fees') {
      const input = feeInputs(form);
      return input ? {...base,...input} : null;
    }
    const provider = form.provider;
    if (s.enabled && sources.includes(provider)) {
      if (action === 'paste' || (action === 'delete' && s.registered[provider])) return {...base,provider};
      if (action === 'balance' && s.registered[provider] && form.confirmed === true && suffix(form.suffix)
          && (provider === 'alpaca' || /^\d{4}$/.test(form.suffix)))
        return {...base,provider,suffix:form.suffix.toUpperCase(),confirmed:true};
    }
    if (form.confirmed !== true || !ready(s,provider) || !s.symbols.length
        || parseSymbols(form.symbols)?.join() !== s.symbols.join()) return null;
    if (action === 'history' && date(form.day) && form.day <= s.latest)
      return {...base,provider,day:form.day,confirmed:true};
    if (action === 'stream' && s.market.open) return {...base,provider,confirmed:true};
    return null;
  }

  function csvURL(row) {
    if (!validBar(row) || !row.count) return null;
    return '/us/bars.csv?' + new URLSearchParams({provider:row.provider,symbol:row.symbol,day:row.day});
  }

  // Keep decimal strings exact, including fractional shares, when grouping the integer part.
  function display(value,unit = '') {
    if (value == null) return '—';
    const [whole,fraction] = String(value).split('.');
    return whole.replace(/\B(?=(\d{3})+(?!\d))/g,',') + (fraction ? '.' + fraction : '') + unit;
  }
  if (typeof module !== 'undefined') {
    module.exports = {validState,command,parseSymbols,csvURL,display};
    return;
  }

  const ui = key => get('us-' + key);
  ui('panel').append(ui('content').content.cloneNode(true));
  if (token === 'offline' || location.protocol === 'file:') {
    ui('status').textContent = '미국 모의투자는 Argos.exe에서 사용할 수 있습니다.';
    return;
  }
  const visible = () => !document.hidden && !get('settings-view').hidden && !finished;
  const ny = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',
    day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const moment = at => ny.format(new Date(at));
  const fields = (id,pairs) => ui(id).replaceChildren(...pairs.map(([term,value]) => {
    const item = element('div','');
    item.append(element('dt',term),element('dd',value));
    return item;
  }));
  function table(id,rows) {
    ui(id).replaceChildren(...rows.map(values => {
      const row = element('tr','');
      for (const value of values) {
        const cell = element('td','');
        cell.append(value);
        row.append(cell);
      }
      return row;
    }));
  }

  let current = null, waiting = null, saving = false;
  const approvals = ['consent',...sources.map(p => p + '-consent')];
  function resetApproval() {
    for (const name of approvals) ui(name).checked = false;
  }
  function clearSuffixes() {
    for (const p of sources) ui(p + '-suffix').value = '';
  }
  function expired(account) {
    return account && Date.now() >= Date.parse(account.at) + 300000;
  }
  function balances(s) {
    const rows = [];
    let t = s?.total;
    for (const p of sources) {
      let a = s?.accounts[p];
      if (expired(a)) a = t = null;
      fields(p + '-summary',a ? [['계좌 확인','••••' + a.suffix + ' · ' + moment(a.at) + ' 뉴욕'],
        ['현금',display(a.cash,' USD')],['주문 가능',display(a.available,' USD')],
        [a.estimated ? '추산 순자산 (현금 + 보유주 평가액)' : '순자산',display(a.equity,' USD')]] : [['계좌','미확인']]);
      if (a) for (const pos of a.positions)
        rows.push([labels[p],pos.symbol,display(pos.qty),display(pos.avg),display(pos.price)]);
    }
    ui('holdings').hidden = !rows.length;
    table('positions',rows);
    ui('coverage').textContent = t ? '순자산 합계에 모의 계좌 ' + t.providers + '개를 반영했습니다.'
      + (sources.some(p => s.accounts[p]?.estimated) ? ' 추산 금액이 포함됩니다.' : '')
      : '합산 가능한 계좌가 없습니다. 미확인 금액은 —로 표시합니다.';
    fields('total',t ? [['순자산 합계',display(t.usd,' USD')],['원화 환산',display(t.krw,'원')],
      ['환전 비용',display(t.fee,'원')],['비용 차감 후',display(t.net,'원')]] : []);
    ui('combined-panel').hidden = !t;
    fields('combined',t ? [['국내 연습 계좌',display(t.local_krw,'원')],['미국 모의 계좌',display(t.krw,'원')],
      ['연구용 합계',display(t.combined_krw,'원')]] : []);
  }

  const requestOptions = () => ({headers:{'X-Argos-Session':token},cache:'no-store',mode:'same-origin',
    redirect:'error',signal:AbortSignal.timeout(15000)});
  async function download(row) {
    const url = csvURL(row);
    if (!url || saving || !visible() || !current?.bars.includes(row)) return;
    saving = true;
    ui('download').textContent = '저장된 1분봉을 읽고 있습니다.';
    try {
      const response = await fetch(url,requestOptions());
      if (!response.ok) throw new Error();
      const data = await response.blob();
      if (!visible() || !current?.bars.some(b => csvURL(b) === url)) return;
      const link = element('a','');
      link.href = URL.createObjectURL(data);
      link.download = [row.provider,row.symbol,row.day,'1m.csv'].join('-');
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href),2000);
      ui('download').textContent = link.download + ' 다운로드를 요청했습니다.';
    } catch {
      ui('download').textContent = 'CSV를 가져오지 못했습니다. 미국 상태를 새로고침하세요.';
    } finally { saving = false; }
  }

  function marketData(s) {
    const {quotes,bars,comparisons} = s || {quotes:[],bars:[],comparisons:[]};
    ui('tape').hidden = !quotes.length;
    ui('archive').hidden = !bars.length;
    table('quotes',quotes.map(q => [q.symbol,labels[q.provider],display(q.price),
      display(q.bid),display(q.ask),moment(q.at),q.stale ? '지연' : s.market.open ? '수신' : '장외']));
    table('bars',bars.map(row => {
      const save = element('button','CSV 저장');
      save.dataset.usCsv = row.provider;
      save.setAttribute('aria-label',[labels[row.provider],row.symbol,row.day,'1분봉 CSV 저장'].join(' '));
      save.disabled = !csvURL(row);
      save.addEventListener('click',() => download(row));
      return [row.symbol,labels[row.provider],row.day,display(row.count),display(row.missing),
        display(row.close),display(row.volume),save];
    }));
    table('comparisons',comparisons.map(r => [r.symbol,r.day,display(r.minutes),
      display(r.price_gap_bps),display(r.volume_gap)]));
    if (bars.length && !comparisons.length) {
      const cell = element('td','같은 종목·거래일의 두 출처에 공통 분봉이 있어야 비교할 수 있습니다.','placeholder');
      cell.colSpan = 5;
      const row = element('tr','');
      row.append(cell);
      ui('comparisons').append(row);
    }
    ui('warning').textContent = [
      quotes.some(q => q.stale) && '지연된 시세가 있습니다. 최근 수신 시각을 확인하세요.',
      bars.some(b => b.missing) && '누락된 분봉이 있습니다. 거래량은 수집한 분봉 기준입니다.'
    ].filter(Boolean).join(' ');
  }

  const feeKeys = ['price','qty',...sources.flatMap(p => terms.map(key => p + '-' + key))];
  let customPrice = false;
  function draftFees() {
    const qty = ui('qty').value;
    const input = {price:ui('price').value.trim(),qty:/^\d+$/.test(qty) ? Number(qty) : null};
    for (const p of sources) input[p] = Object.fromEntries(terms.map(key => [key,ui(p + '-' + key).value.trim()]));
    return input;
  }
  function showFees(s,prev) {
    const comparison = s?.comparisons[0];
    const reference = comparison?.reference_price;
    ui('reference').hidden = !reference;
    ui('reference-info').textContent = reference
      ? comparison.symbol + ' · ' + comparison.day + ' 마지막 공통 분의 키움 종가 ' + display(reference,' USD')
      : '';
    const saved = s?.fees;
    if (saved && JSON.stringify(feeInputs(saved)) !== JSON.stringify(feeInputs(prev?.fees))) {
      ui('price').value = saved.price;
      ui('qty').value = String(saved.qty);
      for (const p of sources) for (const key of terms) ui(p + '-' + key).value = saved[p][key];
    } else if (s && !saved && !customPrice) {
      ui('price').value = reference || '200';
    }
    table('fee-rows',(saved?.rows || []).map(r => [labels[r.provider],display(r.buy),display(r.sell),
      display(r.total),display(r.breakeven_bps)]));
  }
  const actions = [['watch'],['fx'],['fees'],['clear'],['stream'],['history'],['show'],['stop'],['stop',null,'stream-stop']];
  for (const p of sources) for (const action of ['paste','delete','balance'])
    actions.push([action,p,p + '-' + action]);
  function prepare(action,provider) {
    if (action === 'fees') return command(current,action,draftFees());
    const rawFee = ui('fee').value;
    return command(current,action,{provider:provider || ui('provider').value,
      suffix:provider && ui(provider + '-suffix').value.trim(),
      confirmed:ui(provider ? provider + '-consent' : 'consent').checked,
      symbols:ui('symbols').value,day:ui('day').value,rate:ui('rate').value.trim(),
      fee_bps:/^\d+$/.test(rawFee) ? Number(rawFee) : null});
  }
  function controls() {
    const s = current;
    const idle = s && !s.busy && !waiting?.post;
    ui('preset').hidden = !symbols(s?.preset?.symbols) || !s?.preset?.symbols?.length;
    ui('preset').disabled = !idle || ui('preset').hidden;
    ui('refresh').disabled = !!waiting;
    ui('show').hidden = s?.active !== 'paste';
    ui('stop').hidden = !s?.busy;
    ui('stream-stop').hidden = s?.active !== 'stream';
    for (const [action,p,key = action] of actions)
      ui(key).disabled = !!waiting?.post || !prepare(action,p);
    for (const p of sources) {
      const enabled = idle && ready(s,p);
      ui(p + '-suffix').disabled = !enabled;
      const value = ui(p + '-suffix').value;
      ui(p + '-consent').disabled = !enabled || !(p === 'kiwoom' ? /^\d{4}$/.test(value) : suffix(value));
    }
    for (const name of ['symbols','rate','fee','provider','day','reference',...feeKeys]) ui(name).disabled = !idle;
    const draft = feeInputs(draftFees());
    const matches = draft && JSON.stringify(draft) === JSON.stringify(feeInputs(s?.fees));
    ui('fees-result').hidden = !matches;
    ui('fees-status').textContent = !s ? '' : !draft ? '가격은 양수, 수량은 양의 정수, 비용은 0 이상으로 입력하세요.'
      : matches ? display(draft.price,' USD') + ' × ' + display(draft.qty,'주') + ' 기준'
      : s.fees ? '입력값이 바뀌었습니다. 다시 계산하세요.' : '로컬 계산 · 외부 조회 없음';
    const codes = parseSymbols(ui('symbols').value);
    const saved = s && codes?.join() === s.symbols.join();
    const source = ui('provider').value;
    ui('consent').disabled = !idle || !saved || !ready(s,source);
    ui('watch-info').textContent = !s ? '' : !codes
      ? '영문 티커 1~3개를 쉼표로 구분해 중복 없이 입력하세요.'
      : saved ? '저장된 종목 · ' + s.symbols.join(', ') : '변경한 관심 종목을 먼저 저장하세요.';
    ui('market-note').textContent = !s ? '' : [
      !s.market.open && '뉴욕 정규장 외에는 실시간 관찰을 시작할 수 없습니다.',
      !s.enabled ? '현재 실행 환경에서는 모의 연결을 사용할 수 없습니다.'
        : !ready(s,source) && '선택한 출처의 모의 키를 먼저 등록하세요.',
      (!date(ui('day').value) || ui('day').value > s.latest) && '뉴욕 정규장이 마감된 거래일을 선택하세요.'
    ].filter(Boolean).join(' ');
  }

  function render(s) {
    const prev = current;
    current = s;
    if (!s || prev?.revision !== s.revision) {
      resetApproval();
      clearSuffixes();
    }
    if (s && prev?.symbols.join() !== s.symbols.join()) ui('symbols').value = s.symbols.join(', ');
    if (s && (!prev || prev.fx.at !== s.fx.at || prev.fx.rate !== s.fx.rate || prev.fx.fee_bps !== s.fx.fee_bps)) {
      ui('rate').value = s.fx.rate;
      ui('fee').value = String(s.fx.fee_bps);
    }
    if (s && !prev) ui('day').value = s.day;
    if (s) ui('day').max = s.latest;
    if (s && !prev && !s.registered.kiwoom && s.registered.alpaca) ui('provider').value = 'alpaca';
    for (const p of sources) {
      const key = ui(p + '-key');
      key.textContent = !s ? '등록 미확인' : s.registered[p] ? '키 등록됨' : '미등록';
      key.dataset.ready = String(!!s?.registered[p]);
    }
    ui('market').textContent = s ? ['뉴욕',s.market.day,s.market.label].join(' · ') : '뉴욕 정규장 확인 전';
    ui('market').classList.toggle('warn',!!s && !s.market.open);
    ui('status').textContent = s ? [activities[s.active],s.message].filter(Boolean).join(' · ') : '미국 상태 미확인';
    ui('error').textContent = s?.error || '';
    ui('fx-info').textContent = (s?.fx.at ? '적용 기준 · ' + display(s.fx.rate,'원/USD') + ' · '
      + s.fx.fee_bps + 'bp · ' + moment(s.fx.at) + ' 뉴욕. ' : '수동 환율 미설정. ')
      + '1bp는 0.01%입니다. 실제 환전은 발생하지 않습니다.';
    if (!s || prev?.revision !== s.revision) ui('download').textContent = '';
    balances(s);
    marketData(s);
    showFees(s,prev);
  }

  async function request(body = null) {
    if (!visible() || waiting?.post || (!body && waiting)) return;
    const tag = waiting = {post:!!body};
    const opts = requestOptions();
    if (body) {
      resetApproval();
      clearSuffixes();
      if (['paste','delete','balance','clear'].includes(body.action)) balances(null);
      opts.method = 'POST';
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
      ui('status').textContent = '요청을 처리하고 있습니다.';
    }
    controls();
    let reason = '미국 상태를 새로고침하세요.';
    try {
      const response = await fetch('/us',opts);
      if (response.status === 409) reason = '다른 작업으로 상태가 바뀌었습니다. ' + reason;
      if (response.status === 400) reason = '요청이 거부됐습니다. 종목·거래일과 입력값을 확인하고 ' + reason;
      const data = await response.json();
      if (tag !== waiting || !visible()) return;
      if (!response.ok || !validState(data)) throw new Error();
      render(data);
    } catch {
      if (tag !== waiting || !visible()) return;
      render(null);
      ui('error').textContent = reason + (body ? ' 요청은 재전송하지 않았습니다.' : '');
    } finally {
      if (tag === waiting) {
        waiting = null;
        controls();
      }
    }
  }

  for (const [action,p,key = action] of actions) {
    ui(key).addEventListener('click',() => {
      const body = prepare(action,p);
      if (!body || waiting?.post) return;
      if (action === 'delete' && !confirm(labels[p] + ' 키를 이 PC의 Windows 자격 증명 관리자에서 삭제할까요?')) return;
      if (action === 'paste' && !confirm(labels[p] + ' 모의 키를 Windows 창에서 '
        + (current.registered[p] ? '교체' : '등록') + '할까요? 실전 키는 사용하지 마세요.')) return;
      request(body);
    });
  }
  ui('preset').addEventListener('click',() => {
    if (!visible() || current?.busy || waiting || !symbols(current?.preset?.symbols)
        || !current.preset.symbols.length) return;
    ui('symbols').value = current.preset.symbols.join(', ');
    resetApproval();
    controls();
  });
  ui('reference').addEventListener('click',() => {
    const price = current?.comparisons[0]?.reference_price;
    if (!price) return;
    ui('price').value = price;
    customPrice = true;
    controls();
  });
  for (const key of [...approvals,'symbols','provider','day','rate','fee',...feeKeys,...sources.map(p => p + '-suffix')]) {
    ui(key).addEventListener('input',() => {
      if (key === 'price') customPrice = true;
      if (['symbols','provider','day'].includes(key)) ui('consent').checked = false;
      if (key.endsWith('-suffix')) ui(key.replace('-suffix','-consent')).checked = false;
      controls();
    });
  }
  function refresh() {
    if (visible()) request();
    else {
      waiting = null;
      render(null);
      controls();
    }
  }
  for (const tab of document.querySelectorAll('.screens [aria-controls]')) tab.addEventListener('click',refresh);
  document.addEventListener('visibilitychange',refresh);
  ui('refresh').addEventListener('click',refresh);
  get('settings-refresh').addEventListener('click',refresh);
  let idle = 0;
  setInterval(() => {
    if (!current || !visible()) return;
    const outdated = sources.some(p => expired(current.accounts[p]));
    if (outdated) balances(current);
    if (!waiting && (outdated || current.busy || ++idle % 10 === 0)) request();
  },1000);
  if (visible()) refresh();
})();
