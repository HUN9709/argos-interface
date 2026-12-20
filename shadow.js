'use strict';

// Compare isolated paper ledgers. Only the server computes trades, costs and counterfactuals.
(() => {
  const scenarios = {normal:'기본 시세', delay:'시세 1초 지연', gap:'데이터 단절'};
  const periods = {validation:'검증', test:'최종 평가'};
  const stages = {analyzed:'분석 대상', candidates:'매수 후보', ready:'시세 준비', proposed:'매수 제안',
    approved:'위험 승인', submitted:'주문 제출', filled:'매수 체결'};
  const labels = {gain:'이익', loss:'손실', flat:'보합', unavailable:'평가 불가'};
  const validText = v => typeof v === 'string' && v.trim().length > 0;
  const integer = v => Number.isSafeInteger(v) && v >= 0;
  const finite = Number.isFinite;
  const time = at => validText(at) && at.endsWith('+09:00') && finite(Date.parse(at));
  const micros = at => Date.parse(at)*1000 + Number((at.match(/\.(\d{1,6})\+/)?.[1] || '').padEnd(6,'0').slice(3));
  const stamp = at => at.slice(5,10).replace('-', '/') + ' ' + at.slice(11,16);
  const signed = n => (n > 0 ? '+' : '') + n.toLocaleString('ko-KR') + '원';
  const rate = (n, showSign = true) => (showSign && n > 0 ? '+' : '') +
    n.toFixed(n !== 0 && Math.abs(n) < .005 ? 5 : 2) + '%';
  const kind = row => row.unavailable ? 'unavailable' : row.net === 0 ? 'flat' : row.net > 0 ? 'gain' : 'loss';

  function filter(rows, symbol, stage, outcome) {
    return rows.filter(row => (!symbol || row.symbol === symbol) && (!stage || row.stage === stage)
      && (!outcome || kind(row) === outcome));
  }

  function tally(rows) {
    const counts = {gain:0, loss:0, flat:0, unavailable:0};
    for (const row of rows) counts[kind(row)]++;
    return counts;
  }

  function validAccount(account, report) {
    const {metrics, funnel, reasons, opportunities, curve} = account;
    const counts = Object.keys(stages).map(key => funnel[key]);
    if (!validText(account.name) || !validText(account.description)
        || !counts.every((n,i) => integer(n) && (!i || counts[i-1] >= n))
        || ![metrics.profit, metrics.return_pct, metrics.mdd_pct, metrics.avg_ms, metrics.p95_ms, metrics.max_ms].every(finite)
        || ![metrics.fees, metrics.taxes, metrics.count].every(integer) || metrics.ai_cost !== 0
        || (metrics.sharpe !== null && !finite(metrics.sharpe)) || metrics.count < funnel.filled
        || !Array.isArray(curve) || curve.length < 2 || !curve.every((p,i) => time(p.at) && integer(p.equity)
          && p.at === report.accounts[0].curve[i].at && (!i || p.at > curve[i-1].at))
        || curve.length !== report.accounts[0].curve.length
        || !Array.isArray(opportunities) || opportunities.length !== funnel.candidates - funnel.filled
        || new Set(opportunities.map(r => r.decision_id)).size !== opportunities.length
        || !Array.isArray(reasons) || !reasons.every(r => validText(r.stage) && validText(r.reason) && integer(r.count))
        || reasons.reduce((n,r) => n+r.count, 0) !== opportunities.length) return false;
    return opportunities.every(r => validText(r.decision_id) && time(r.at) && report.days.includes(r.at.slice(0,10))
      && Object.hasOwn(report.universe, r.symbol) && validText(r.stage) && validText(r.reason)
      && (r.unavailable ? validText(r.unavailable) && r.net === null && r.return_pct === null
        : time(r.entry_at) && time(r.end_at) && time(r.order_at)
          && micros(r.order_at) >= micros(r.at) && micros(r.entry_at) > micros(r.order_at)
          && micros(r.entry_at) < micros(r.end_at) && micros(r.end_at) - micros(r.at) === 300000000
          && integer(r.entry_price) && r.entry_price > 0 && integer(r.end_price) && r.end_price > 0
          && integer(r.fee) && integer(r.tax) && r.net === r.end_price-r.entry_price-r.fee-r.tax && finite(r.return_pct)));
  }

  function validReport(data) {
    try {
      return data.version === 'shadow.v1' && data.source === 'synthetic' && validText(data.run_id)
        && data.external_calls === 0 && data.promoted === false
        && validText(data.input_fingerprint) && Object.hasOwn(scenarios, data.scenario)
        && Object.hasOwn(periods, data.period) && [7,19,43].includes(data.seed)
        && integer(data.initial_cash) && data.initial_cash > 0 && integer(data.fee_bps) && integer(data.tax_bps)
        && Array.isArray(data.days) && data.days.length > 0 && data.days.every((d,i) =>
          /^\d{4}-\d\d-\d\d$/.test(d) && (!i || d > data.days[i-1]))
        && Array.isArray(data.accounts) && data.accounts.map(a => a.id).sort().join(',') === 'A,B,C,D,E,F'
        && data.accounts.every(a => validAccount(a,data));
    } catch {
      return false;
    }
  }

  function curvePath(curve, low, high) {
    return curve.map((p, i) => {
      const y = high > low ? 28 - (p.equity - low) * 26 / (high - low) : 15;
      return (i === 0 || p.continuous === false ? 'M' : 'L') + (i * 84 / (curve.length - 1)).toFixed(2)
        + ' ' + y.toFixed(2);
    }).join(' ');
  }

  if (typeof module !== 'undefined') {
    module.exports = {validReport, curvePath, filter, tally};
    return;
  }

  const ui = id => get('shadow-' + id);
  const shown = (id, text) => {
    ui(id).textContent = text;
    ui(id).hidden = !text;
  };
  const active = () => !ui('view').hidden && !document.hidden;
  const headers = {'X-Argos-Session':token};
  const accountTitle = a => a.id + ' · ' + a.name;
  const filterIds = ['symbol', 'stage', 'outcome'];
  let report, account, busy = false, running = false, auto = true, timer;

  function cell(text, label, amount) {
    const td = element('td', text);
    if (label) td.dataset.label = label;
    if (finite(amount)) profitStyle(td, amount);
    return td;
  }

  function rowButton(tr, label, click) {
    const button = element('button', label);
    button.setAttribute('aria-pressed', 'false');
    const td = cell('');
    td.append(button);
    tr.append(td);
    tr.addEventListener('click', click);
    return button;
  }

  function highlight(body, tr) {
    for (const row of ui(body).children) {
      row.classList.toggle('selected', row === tr);
      row.querySelector('button').setAttribute('aria-pressed', String(row === tr));
    }
  }

  function drawAccounts() {
    const all = report.accounts.flatMap(a => a.curve.map(p => p.equity));
    const low = Math.min(...all), high = Math.max(...all);
    const body = ui('accounts');
    body.replaceChildren();
    for (const a of report.accounts) {
      const tr = element('tr','');
      const button = rowButton(tr, a.name, () => selectAccount(a,tr));
      button.prepend(element('b', a.id));
      button.dataset.account = a.id;
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      const line = document.createElementNS(svg.namespaceURI, 'path');
      line.setAttribute('d', curvePath(a.curve, low, high));
      svg.setAttribute('viewBox', '0 0 84 30');
      svg.setAttribute('aria-hidden', 'true');
      svg.append(line);
      const trend = cell('');
      trend.append(svg);
      const m = a.metrics;
      tr.append(trend, cell(signed(m.profit),'순손익',m.profit), cell(rate(m.return_pct),'순수익률',m.return_pct),
        cell(rate(m.mdd_pct,false),'최대 낙폭'), cell(number(m.count)+'건','체결'));
      body.append(tr);
    }
    const index = report.accounts.findIndex(a => a.opportunities.length);
    const selected = Math.max(0, index);
    selectAccount(report.accounts[selected], body.children[selected]);
  }

  function selectAccount(a, tr) {
    account = a;
    highlight('accounts', tr);
    ui('selected').textContent = ui('name').textContent = accountTitle(a);
    ui('description').textContent = a.description;
    const m = a.metrics;
    const stats = [['수수료와 세금',money(m.fees + m.taxes)], ['샤프지수',m.sharpe === null ? '—' : m.sharpe.toFixed(3)],
      ['평균 판단 시간',m.avg_ms.toFixed(3)+' ms'], ['최대 판단 시간',m.max_ms.toFixed(3)+' ms']];
    ui('stats').replaceChildren(...stats.map(([label, value]) => {
      const group = element('div','');
      group.append(element('dt',label), element('dd',value));
      return group;
    }));
    ui('funnel').replaceChildren(...Object.entries(stages).map(([key,label]) => {
      const item = element('li','');
      item.dataset.stage = key;
      const track = element('span','','track');
      const bar = element('i','');
      bar.style.width = (a.funnel.analyzed ? 100*a.funnel[key]/a.funnel.analyzed : 0) + '%';
      track.append(bar);
      item.append(element('span',label), track, element('b', number(a.funnel[key])+'건'));
      return item;
    }));
    ui('declined').textContent = number(a.opportunities.length) + '건';
    ui('reasons').replaceChildren(...[...a.reasons].sort((x,y) => y.count-x.count).map(r => {
      const item = element('li','');
      item.append(element('small',r.stage), element('span',r.reason), element('b',number(r.count)+'건'));
      return item;
    }));
    const counts = tally(a.opportunities);
    ui('tally').replaceChildren(...Object.entries(counts).map(([key,n]) => {
      const item = element('span',labels[key]+' '+number(n)+'건');
      if (key === 'gain' || key === 'loss') item.className = key === 'gain' ? 'positive' : 'negative';
      return item;
    }));
    ui('symbol').replaceChildren(new Option('전체',''), ...Object.entries(report.universe)
      .map(([code,name]) => new Option(name+' · '+code, code)));
    const stops = [...new Set(a.opportunities.map(r => r.stage))];
    ui('stage').replaceChildren(new Option('전체',''), ...stops.map(stage => new Option(stage,stage)));
    for (const key of [...filterIds,'reset']) ui(key).disabled = !a.opportunities.length;
    resetFilters();
  }

  function showOpportunity(row, tr) {
    highlight('rows', tr);
    const detail = ui('detail');
    const text = report.universe[row.symbol] + ' · ' + stamp(row.at) + ' · ' + row.stage + ' · ' + row.reason;
    const value = row.unavailable ? '평가 불가 · ' + row.unavailable
      : '가상 매수 ' + row.entry_at.slice(11,-6) + ' / ' + money(row.entry_price)
        + ' → 평가 ' + row.end_at.slice(11,-6) + ' / ' + money(row.end_price)
        + ' · 수수료와 세금 ' + money(row.fee + row.tax) + ' · 순손익 ' + signed(row.net);
    detail.replaceChildren(element('strong',text), element('p',value), element('small','판단 ID ' + row.decision_id));
  }

  function drawRows() {
    const rows = filter(account.opportunities, ...filterIds.map(key => ui(key).value));
    const empty = !rows.length;
    ui('matches').textContent = number(account.opportunities.length) + '건 중 ' + number(rows.length) + '건 표시';
    ui('scroll').hidden = ui('detail').hidden = !rows.length;
    shown('empty', empty ? (account.opportunities.length ? '조건에 맞는 미매수 후보가 없습니다.'
      : '선택한 계좌에는 미매수 후보가 없습니다.') : '');
    const body = ui('rows');
    body.replaceChildren();
    ui('detail').replaceChildren();
    for (const r of rows) {
      const tr = element('tr','');
      const button = rowButton(tr,stamp(r.at), () => showOpportunity(r,tr));
      button.setAttribute('aria-label', stamp(r.at) + ' ' + report.universe[r.symbol] + ' 판단 상세');
      tr.append(cell(report.universe[r.symbol]), cell(r.stage), cell(r.reason),
        cell(r.entry_price ? money(r.entry_price) : '—', '가상 매수가'),
        cell(r.end_price ? money(r.end_price) : '—', '다음 종가'),
        cell(r.unavailable ? '평가 불가' : signed(r.net), '가상 순손익', r.net),
        cell(r.unavailable ? '—' : rate(r.return_pct), '순수익률', r.net));
      body.append(tr);
    }
    ui('scroll').scrollTop = 0;
    if (!empty) showOpportunity(rows[0],body.firstElementChild);
  }

  function resetFilters() {
    for (const key of filterIds) ui(key).value = '';
    drawRows();
  }

  function render(data) {
    if (!validReport(data)) throw new Error('invalid report');
    report = data;
    for (const key of ['scenario','period','seed']) ui(key).value = String(data[key]);
    const dates = data.days.length === 1 ? data.days[0] : data.days[0] + ' ~ ' + data.days.at(-1);
    ui('dates').textContent = [scenarios[data.scenario], periods[data.period], dates+' KST', '시드 '+data.seed].join(' · ');
    ui('assumptions').textContent = '초기 자산 ' + money(data.initial_cash) + ' · 수수료 '
      + data.fee_bps/100 + '% · 매도세 ' + data.tax_bps/100 + '%';
    ui('run-id').textContent = data.version + ' · 실행 ID ' + data.run_id + ' · 입력 지문 '
      + data.input_fingerprint.slice(0,12) + (data.model_digest ? ' · 모델 지문 ' + data.model_digest.slice(0,12) : '');
    drawAccounts();
    ui('result').dataset.runId = data.run_id;
    ui('result').hidden = false;
  }

  function controls() {
    for (const key of ['scenario','period','seed','run','history','refresh']) ui(key).disabled = busy || running;
    ui('download').disabled = !report || busy || running;
  }

  function updateHistory(ids, current) {
    ui('history-box').hidden = !ids.length;
    ui('history').replaceChildren(...ids.map((id,i) =>
      new Option((i === 0 ? '최신' : (i+1)+'번째') + ' · ' + id.slice(0,10), id)));
    ui('history').value = current || '';
  }

  async function requestShadow(submit = false, id = '') {
    if (busy) return;
    if (token === 'offline' || location.protocol === 'file:') {
      shown('error','전략 진단을 열려면 Argos.exe를 실행하세요.');
      return;
    }
    clearTimeout(timer);
    busy = true;
    controls();
    shown('error','');
    ui('refresh').hidden = true;
    if (!running) shown('status',submit ? '새 진단을 요청합니다.' : '진단 기록을 확인합니다.');
    let launch = false;
    try {
      const options = {headers, signal:AbortSignal.timeout(20000)};
      if (submit) {
        options.method = 'POST';
        options.headers = {...headers, 'Content-Type':'application/json'};
        options.body = JSON.stringify({scenario:ui('scenario').value, period:ui('period').value, seed:+ui('seed').value});
      }
      const response = await fetch(id ? '/shadow?run_id='+encodeURIComponent(id) : '/shadow', options);
      const state = submit && response.status === 409 ? {status:'running'} : await response.json();
      if ((!response.ok && !(submit && response.status === 409)) ||
          !['idle','running','done','failed'].includes(state.status)) throw new Error('unavailable');
      running = state.status === 'running';
      launch = auto && state.status === 'idle' && !submit && !id;
      auto = false;
      if (!running) updateHistory(state.recent || [],state.report?.run_id);
      if (state.status === 'done') {
        if (id && id !== state.report.run_id) throw new Error('stale report');
        render(state.report);
        shown('status','');
      } else {
        report = account = null;
        ui('result').hidden = true;
        shown('status',running ? '같은 시세로 가상 계좌 6개의 매매 결과를 비교하고 있습니다.' : '');
        if (state.status === 'failed') shown('error',state.error || '진단을 완료할 수 없습니다.');
      }
    } catch {
      auto = running = false;
      report = account = null;
      ui('result').hidden = true;
      shown('status','');
      shown('error',id ? '선택한 진단 기록을 확인할 수 없습니다. 다른 기록을 선택하세요.'
        : '진단 결과를 확인할 수 없습니다. 다시 실행하기 전에 상태를 확인하세요.');
      ui('refresh').hidden = false;
    } finally {
      busy = false;
      controls();
      if (launch) requestShadow(true);
      else if (active() && running) timer = setTimeout(() => requestShadow(),600);
    }
  }

  async function save() {
    if (busy || running || !report) return;
    busy = true;
    controls();
    shown('error','');
    try {
      const response = await fetch('/shadow/export?run_id=' + encodeURIComponent(report.run_id),
        {headers, signal:AbortSignal.timeout(30000)});
      if (!response.ok) throw new Error('export');
      const blob = await response.blob();
      const data = JSON.parse(await blob.text());
      if (data.report?.run_id !== report.run_id || data.report.input_fingerprint !== report.input_fingerprint
          || !data.logs || !data.checksum) throw new Error('unexpected archive');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'argos-shadow-' + report.scenario + '-' + report.run_id.slice(0,12) + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href),15000);
    } catch {
      shown('error','선택한 진단 기록을 저장할 수 없습니다. 실행 상태를 확인하세요.');
      ui('refresh').hidden = false;
    } finally {
      busy = false;
      controls();
    }
  }

  for (const key of ['scenario','period','seed']) ui(key).addEventListener('change', () => {
    if (report) shown('status','아래는 이전 결과입니다. 새 진단을 실행하면 변경한 조건을 적용합니다.');
  });
  for (const key of filterIds) ui(key).addEventListener('change',drawRows);
  ui('reset').addEventListener('click',resetFilters);
  ui('run').addEventListener('click',() => requestShadow(true));
  ui('history').addEventListener('change',() => requestShadow(false,ui('history').value));
  ui('refresh').addEventListener('click',() => requestShadow());
  ui('download').addEventListener('click',save);
  function resume() {
    if (active() && (auto || running)) requestShadow();
    else clearTimeout(timer);
  }
  for (const button of screens) button.addEventListener('click',resume);
  document.addEventListener('visibilitychange',resume);
  controls();
})();
