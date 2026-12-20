'use strict';

// The server owns training and all calculations. This view cannot issue an order or promote a model.
(() => {
  const strategies = {
    A:'가격 · 고정', B:'모의 LLM · 고정', C:'가격 · Q 학습',
    D:'모의 LLM · Q 학습', H:'단순 보유', E:'A · 위험 축소'
  };
  const codes = Object.keys(strategies);
  const periods = {train:'훈련', validation:'검증', test:'최종 평가'};
  const scenarios = {normal:'기본 시세', gap:'데이터 단절', delay:'시세 1초 지연'};
  const offsets = ['wait', 'compute', 'submit'];
  const preset = scenario => scenario === 'delay' ? [2000,1000,1000] : [0,0,0];
  function clockText(values) {
    if (values.length !== 3 || !values.every(n => Number.isInteger(n) && n >= 0)
        || values.reduce((a,b) => a+b, 0) >= 300000) return '';
    let ms = 0;
    const times = values.map(n => {
      ms += n;
      return new Date(36000000 + ms).toISOString().slice(11,23).replace(/\.000$/, '');
    });
    return '10시 봉 기준 · 입력 마감 ' + times[0] + ' → 판단 완료 ' + times[1] + ' → 주문 가능 ' + times[2];
  }
  const finite = Number.isFinite;
  const fixed = (n, places = 2) => finite(n) ? n.toFixed(places) : '—';
  const rate = (n, signed = false) => finite(n) ? (signed && n > 0 ? '+' : '') + fixed(n) + '%' : '—';
  const bps = n => finite(n) ? +(n / 100).toFixed(2) + '%' : '—';
  const proposal = row => row.intent === 'keep' ? '유지'
    : row.intent === 'target' ? bps(row.target_bps) : '제안 없음';
  const result = row => row.status === 'filled' && row.qty > 0
    ? (row.side === 'buy' ? '매수 ' : '매도 ') + row.qty + '주'
    : ({blocked:'차단', held:'유지', unfilled:'미체결'})[row.status] || '보류';

  function unbrokenPeriods(dates) {
    let prev = '';
    for (const key of Object.keys(periods)) {
      if (!Array.isArray(dates[key]) || !dates[key].length) return false;
      for (const day of dates[key]) {
        if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)
            || !finite(Date.parse(day)) || day <= prev) return false;
        prev = day;
      }
    }
    return true;
  }

  function series(report, period, seed) {
    const rows = report.runs.filter(run => run.period === period && run.seed === seed);
    if (rows.length !== codes.length) throw new Error('incomplete comparison');
    return codes.map(code => {
      const match = rows.find(run => run.strategy === code);
      if (!match) throw new Error('missing strategy');
      return match;
    });
  }

  function validReport(report) {
    try {
      if (report.source !== 'synthetic' || report.gate.promoted !== false || report.llm !== 'fixture'
          || !Array.isArray(report.gate.reasons) || !Array.isArray(report.gate.criteria)
          || !report.gate.criteria.length || report.gate.criteria.some(c => typeof c.passed !== 'boolean')
          || !Object.hasOwn(scenarios, report.scenario)
          || typeof report.run_id !== 'string' || !report.run_id
          || !finite(report.initial_cash) || report.initial_cash <= 0
          || !unbrokenPeriods(report.periods) || !report.seeds.length
          || report.seeds.length !== new Set(report.seeds).size
          || report.training.length !== report.seeds.length
          || report.runs.length !== 2 * report.seeds.length * codes.length) return false;
      for (const seed of report.seeds) {
        const info = report.training.find(row => row.seed === seed);
        if (!Number.isInteger(seed) || !info || !info.model_id || !info.risk_id
            || ![info.transitions, info.risk_transitions, info.skipped, info.states, info.risk_states,
              info.epochs, info.elapsed_ms].every(n => finite(n) && n >= 0)) return false;
        for (const period of ['validation', 'test']) {
          const runs = series(report, period, seed);
          const times = runs[0].curve.map(p => p.at);
          if (times.length < 2 || !times.every((at, i) => finite(Date.parse(at))
              && report.periods[period].includes(at.slice(0, 10)) && (!i || times[i - 1] < at))) return false;
          for (const run of runs) {
            const m = run.metrics;
            if (![m.return_pct, m.mdd_pct, m.turnover_pct, m.count, m.fees, m.taxes, m.profit,
                  m.attempts, m.failures, m.failure_pct, m.p95_ms].every(finite)
                || (m.sharpe !== null && !finite(m.sharpe)) || m.failures > m.attempts
                || m.mdd_pct < 0 || m.ai_cost !== 0 || !Array.isArray(run.trace)
                || run.curve.length !== times.length || run.curve.some((p, i) =>
                  p.at !== times[i] || !finite(p.equity) || p.equity < 0)) return false;
            for (const t of run.trace) {
              if (!report.periods[period].includes(t.at.slice(0, 10))
                  || t.approved_bps > 1000 || t.qty > 10 || t.qty < 0
                  || (t.status === 'filled' && (t.intent !== 'target' || !['buy','sell'].includes(t.side)
                    || !Number.isInteger(t.qty) || !t.qty || !finite(t.price) || t.price <= 0))) return false;
            }
          }
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  // Shared axes preserve differences between strategies, including an entirely flat session.
  function chartScale(runs, cash) {
    const values = runs.map(run => run.curve.map(p => (p.equity - cash) / cash * 100));
    const high = Math.max(0, ...values.flat());
    const low = Math.min(0, ...values.flat());
    const step = Math.max(.01, (high - low) / 4);
    const magnitude = 10 ** Math.floor(Math.log10(step));
    const unit = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => n * magnitude >= step) * magnitude;
    const bottom = high === low ? -2 : Math.floor(low / unit);
    const top = high === low ? 2 : Math.ceil(high / unit);
    const ticks = Array.from({length:top - bottom + 1}, (_, i) => (bottom + i) * unit);
    return {values, ticks, min:ticks[0], max:ticks.at(-1)};
  }

  if (typeof module !== 'undefined') {
    module.exports = {series, validReport, chartScale, rate, proposal, result, clockText, preset};
    return;
  }

  const ui = id => get('lab-' + id);
  const chart = ui('chart');
  const seed = ui('seed'), period = ui('period'), scenario = ui('scenario');
  const start = ui('run'), download = ui('download');
  const history = ui('history');
  function setTiming(values) {
    offsets.forEach((key, i) => { ui(key).value = values[i]; });
  }

  function showHistory(ids, current) {
    history.replaceChildren(...ids.map((id,i) =>
      new Option((i === 0 ? '최신' : (i+1) + '번째') + ' · ' + id.slice(0,10), id)));
    if (current && ids.includes(current)) history.value = current;
    else history.selectedIndex = -1;
    ui('history-box').hidden = ids.length === 0;
  }
  const active = () => !ui('view').hidden && !document.hidden;
  const shown = (id, message) => {
    const node = ui(id);
    node.textContent = message;
    node.hidden = !message;
  };
  const stamp = at => at.slice(5,10).replace('-', '/') + ' ' + localTime(at).slice(0,5);
  const interval = days => days.length === 1 ? days[0] : days[0] + ' ~ ' + days.at(-1);
  let report, runs, busy = false, running = false, exporting = false, timer, auto = true;
  let selected = 'C', selectPoint;

  function drawGate(gate) {
    ui('decision').textContent = gate.decision;
    ui('criteria').replaceChildren();
    ui('checks').replaceChildren();
    for (const item of gate.criteria) {
      const line = element('li', item.name);
      line.append(element('b', item.passed ? '통과' : '미달', item.passed ? '' : 'missed'));
      ui('criteria').append(line);
      ui('checks').append(element('dt', item.name + ' · ' + item.limit), element('dd', item.actual));
    }
    ui('reasons').replaceChildren(...gate.reasons.map(reason => element('li', reason)));
  }

  function drawTraining() {
    const info = report.training.find(row => row.seed === +seed.value);
    ui('model').textContent = '공유 Q 테이블 · 위험 정책 별도 학습';
    ui('periods').replaceChildren(...Object.keys(periods).map(key => {
      const days = report.periods[key];
      const group = element('div', '', key === period.value ? 'selected' : '');
      group.append(element('dt', periods[key] + ' · ' + days.length + '일'), element('dd', interval(days)));
      return group;
    }));
    drawRows('lab-training', report.training.map(row => [
      row.seed, row.epochs + '회', number(row.transitions), number(row.risk_transitions),
      number(row.skipped), number(row.states), number(row.risk_states), fixed(row.elapsed_ms, 1) + ' ms'
    ]));
    ui('training').children[report.training.indexOf(info)].classList.add('selected');
    ui('ids').replaceChildren(element('dt', '매매 정책'), element('dd', info.model_id),
      element('dt', '위험 축소 정책'), element('dd', info.risk_id));
  }

  function strategyButton(code) {
    const button = element('button', '');
    button.dataset.strategy = code;
    button.append(element('b', code), document.createTextNode(strategies[code]));
    button.setAttribute('aria-pressed', String(code === selected));
    button.addEventListener('click', () => {
      selected = code;
      highlight();
    });
    return button;
  }

  function drawMetrics() {
    const labels = Array.from(ui('metrics').tHead.rows[0].cells, cell => cell.textContent);
    ui('legend').replaceChildren(...codes.map(strategyButton));
    ui('rows').replaceChildren(...runs.map(run => {
      const tr = element('tr', '');
      tr.dataset.strategy = run.strategy;
      const name = element('td', '');
      name.append(strategyButton(run.strategy));
      tr.append(name);
      const m = run.metrics;
      const fields = [rate(m.return_pct, true), rate(m.mdd_pct), fixed(m.sharpe, 3),
        rate(m.turnover_pct), number(m.count) + '건', money(m.fees + m.taxes),
        m.attempts > 0 && finite(m.p95_ms) ? fixed(m.p95_ms, 3) + ' ms' : '—',
        m.attempts > 0 ? rate(m.failure_pct) : '—', money(m.ai_cost)];
      fields.forEach((value, i) => {
        const cell = element('td', value);
        cell.dataset.label = labels[i+1];
        if (!i) profitStyle(cell, m.return_pct);
        tr.append(cell);
      });
      return tr;
    }));
  }

  function drawTrace(run) {
    const m = run.metrics;
    ui('trace-title').textContent = selected + ' · ' + strategies[selected] + ' 판단 기록';
    ui('activity-note').textContent = '순손익 ' + money(m.profit) + ' · 추론 ' + number(m.attempts)
      + '건 중 실패 ' + number(m.failures) + '건';
    function reveal(i) {
      const row = run.trace[i];
      for (const tr of ui('trace').children) {
        const match = +tr.dataset.index === i;
        tr.classList.toggle('selected', match);
        tr.querySelector('button').setAttribute('aria-pressed', String(match));
      }
      ui('reason').replaceChildren(element('b', stamp(row.at) + ' · ' + row.reason),
        element('small', '판단 ID ' + row.decision_id + (row.terminal ? ' · 연속 구간 종료' : '')));
    }
    ui('journal').parentElement.scrollTop = 0;
    ui('trace').replaceChildren(...run.trace.map((row, i) => {
      const tr = element('tr', '');
      tr.dataset.index = i;
      const cell = element('td', '');
      const button = element('button', stamp(row.at));
      button.addEventListener('click', () => reveal(i));
      cell.append(button);
      tr.append(cell);
      for (const value of [report.universe[row.symbol] ?? row.symbol, proposal(row),
          bps(row.approved_bps), result(row), row.price ? money(row.price) : '—',
          money(row.fee + row.tax), finite(row.reward) ? money(row.reward) : '—']) {
        tr.append(element('td', value));
      }
      return tr;
    }));
    if (run.trace.length) reveal(0);
    else ui('reason').textContent = '이 구간의 대표 판단 자료가 없습니다.';
  }

  function svg(tag, attrs, content = '') {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    node.textContent = content;
    return node;
  }

  function drawChart() {
    if (!runs || !chart.clientWidth) return;
    const width = chart.clientWidth, height = chart.clientHeight;
    const pad = 12, left = 50, bottom = height - 26;
    const {values, ticks, min, max} = chartScale(runs, report.initial_cash);
    const idx = codes.indexOf(selected), curve = runs[idx].curve, end = curve.length - 1;
    const spacing = (width - left - pad) / end;
    const x = i => left + spacing * i;
    const y = value => bottom - (value - min) / (max - min) * (bottom - pad);
    chart.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
    chart.replaceChildren();
    ui('gap').hidden = true;
    curve.forEach((point, i) => {
      if (i > 0 && point.continuous === false) {
        ui('gap').hidden = false;
        chart.append(svg('rect', {x:x(i-1), y:pad, width:spacing, height:bottom-pad, class:'gap-mark'}));
      }
    });
    for (const t of ticks) {
      chart.append(svg('line', {x1:left, x2:x(end), y1:y(t), y2:y(t), class:t ? 'grid-mark' : 'grid-zero'}),
        svg('text', {x:left-7, y:y(t)+4, 'text-anchor':'end'}, +t.toFixed(3) + '%'));
    }
    const labels = Math.min(end, width > 590 ? 5 : width > 390 ? 3 : width > 305 ? 2 : 1);
    for (let i=0; i<=labels; i++) {
      const position = Math.round(end*i/labels);
      const when = curve[position].at;
      const anchor = !i ? 'start' : i === labels ? 'end' : 'middle';
      const label = report.periods[period.value].length > 1 ? stamp(when) : localTime(when).slice(0,5);
      chart.append(svg('text', {x:x(position), y:height-4, 'text-anchor':anchor}, label));
    }
    for (const i of [...codes.map((_, i) => i).filter(i => i !== idx), idx]) {
      const points = values[i].map((v, j) => x(j) + ',' + y(v)).join(' ');
      const line = svg('polyline', {points, 'data-strategy':codes[i], class:i === idx ? 'series current' : 'series'});
      if (codes[i] === 'H' || codes[i] === 'E') line.setAttribute('stroke-dasharray', i === 4 ? '6 4' : '3 3');
      chart.append(line);
    }
    const cursor = svg('line', {class:'cursor', y1:pad, y2:bottom});
    const dot = svg('circle', {r:5, 'data-strategy':selected});
    chart.append(cursor, dot);
    let shownIndex;
    selectPoint = pixel => {
      const i = pixel == null ? end : Math.min(end, Math.max(0, Math.round((pixel-left)/spacing)));
      if (i === shownIndex) return;
      shownIndex = i;
      cursor.setAttribute('x1', x(i));
      cursor.setAttribute('x2', x(i));
      dot.setAttribute('cx', x(i));
      dot.setAttribute('cy', y(values[idx][i]));
      const item = curve[i];
      ui('point').replaceChildren(element('small', stamp(item.at)), selected + ' · ' + money(item.equity)
        + ' · ' + rate(values[idx][i], true));
    };
    selectPoint();
    chart.setAttribute('aria-label', '비용 차감 후 누적 수익률. ' + selected + ' ' + strategies[selected]
      + '의 마지막 수익률은 ' + rate(values[idx][end]) + '입니다.');
  }

  chart.addEventListener('pointermove', event => selectPoint?.(event.clientX - chart.getBoundingClientRect().left));
  chart.addEventListener('pointerleave', () => selectPoint?.());
  new ResizeObserver(drawChart).observe(chart);

  function highlight() {
    for (const b of ui('result').querySelectorAll('button[data-strategy]')) {
      b.setAttribute('aria-pressed', String(b.dataset.strategy === selected));
    }
    for (const tr of ui('rows').children) tr.classList.toggle('selected', tr.dataset.strategy === selected);
    drawTrace(runs[codes.indexOf(selected)]);
    drawChart();
  }

  function showPeriod() {
    runs = series(report, period.value, +seed.value);
    ui('scope').textContent = scenarios[report.scenario] + ' · ' + periods[period.value];
    ui('dates').textContent = interval(report.periods[period.value]) + ' KST';
    drawTraining();
    drawMetrics();
    highlight();
  }

  function render(data) {
    if (!validReport(data)) throw new Error('invalid lab result');
    report = data;
    scenario.value = report.scenario;
    const times = report.timing ? offsets.map(key => report.timing[key+'_ms']) : preset(report.scenario);
    setTiming(times);
    const observations = ui('observations');
    if (report.version === 'argos-lab.v1') {
      observations.textContent = '4단계 저장본 · 읽기 전용입니다. 새 실험은 현재 시간 규칙으로 실행합니다.';
    } else {
      const counts = Object.keys(periods).map(key => {
        const row = report.observations[key];
        return periods[key] + ' ' + row.ready + '/' + row.total;
      });
      observations.replaceChildren(element('span', clockText(times)), element('strong', '유효 관찰 · ' + counts.join(' · ')));
    }
    const chosen = +seed.value;
    seed.replaceChildren(...report.seeds.map(n => new Option(String(n), String(n))));
    if (report.seeds.includes(chosen)) seed.value = String(chosen);
    ui('assumptions').textContent = '매일 ' + money(report.initial_cash) + ' · 수수료 '
      + bps(report.fee_bps) + ' · 매도세 ' + bps(report.tax_bps);
    ui('run-id').textContent = report.version + ' · 실행 ID ' + report.run_id;
    drawGate(report.gate);
    showPeriod();
    ui('result').dataset.runId = report.run_id;
    ui('result').dataset.scenario = report.scenario;
    ui('result').hidden = false;
    drawChart();
  }

  function controls() {
    start.disabled = scenario.disabled = busy || running || exporting;
    for (const key of [...offsets, 'history']) ui(key).disabled = start.disabled;
    download.disabled = !report || busy || running || exporting;
    ui('refresh').disabled = busy || exporting;
  }

  function schedule() {
    clearTimeout(timer);
    if (active() && running) timer = setTimeout(() => requestLab(false), 600);
  }

  async function requestLab(submit, runId = '') {
    if (busy || exporting) return;
    if (token === 'offline' || location.protocol === 'file:') {
      shown('error', '강화학습 실험을 열려면 Argos.exe를 실행하세요.');
      return;
    }
    const values = offsets.map(key => ui(key).valueAsNumber);
    if (submit && !clockText(values)) {
      ui('clock').open = true;
      shown('error', '각 시간은 0 이상의 정수로 입력하세요. 합계는 300,000ms 미만이어야 합니다.');
      return;
    }
    clearTimeout(timer);
    busy = true;
    controls();
    ui('refresh').hidden = true;
    shown('error', '');
    if (!running) shown('status', submit ? '새 실험을 요청하고 있습니다.' : '실험 상태 확인 중입니다.');
    let launch = false;
    try {
      const options = {headers:{'X-Argos-Session':token}, signal:AbortSignal.timeout(15000)};
      if (submit) {
        options.method = 'POST';
        options.headers['Content-Type'] = 'application/json';
        const timing = Object.fromEntries(offsets.map((key, i) => [key+'_ms', values[i]]));
        options.body = JSON.stringify({scenario:scenario.value, timing});
      }
      const response = await fetch(runId ? '/lab?run_id=' + encodeURIComponent(runId) : '/lab', options);
      if (submit && response.status === 409) {
        running = true;
        shown('status', '진행 중인 실험을 확인합니다.');
        return;
      }
      const body = await response.json();
      if (!response.ok || !['idle','running','done','failed'].includes(body.status)) throw new Error('lab');
      running = body.status === 'running';
      launch = auto && body.status === 'idle' && !submit;
      auto = false;
      ui('working').hidden = !running;
      if (!running) showHistory(body.recent || [], body.report?.run_id);
      if (body.status === 'done') {
        render(body.report);
        shown('status', '');
      } else {
        report = runs = null;
        ui('result').hidden = true;
        const n = Math.min(100, Math.max(0, Math.round(body.progress || 0)));
        ui('progress').value = n;
        ui('percent').textContent = n + '%';
        shown('status', body.message || '');
        if (body.status === 'failed') shown('error', body.error || '실험이 중지됐습니다.');
      }
    } catch {
      running = false;
      report = runs = null;
      ui('result').hidden = ui('working').hidden = true;
      shown('status', '');
      shown('error', runId ? '저장된 실험을 확인할 수 없습니다. 원본을 보존하고 다른 기록을 선택하세요.'
        : '실험 상태와 결과를 확인할 수 없습니다. 새 실험을 요청하기 전에 상태를 다시 확인하세요.');
      ui('refresh').hidden = false;
    } finally {
      busy = false;
      controls();
      if (launch) requestLab(true);
      else schedule();
    }
  }

  async function save() {
    if (!report || exporting || running || busy) return;
    exporting = true;
    controls();
    shown('error', '');
    try {
      const response = await fetch('/lab/export?run_id=' + encodeURIComponent(report.run_id),
        {headers:{'X-Argos-Session':token}, signal:AbortSignal.timeout(30000)});
      if (!response.ok) throw new Error('export');
      // Save the original bytes, retaining the server's numeric precision for offline verification.
      const file = await response.blob();
      const saved = JSON.parse(await file.text());
      if (saved.summary?.run_id !== report.run_id) throw new Error('stale export');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = 'argos-rl-' + report.scenario + '-' + report.run_id.slice(0,12) + '.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 15000);
    } catch {
      shown('error', '이 실험의 기록을 저장할 수 없습니다. 실행 상태를 다시 확인하세요.');
      ui('refresh').hidden = false;
    } finally {
      exporting = false;
      controls();
    }
  }

  seed.addEventListener('change', showPeriod);
  period.addEventListener('change', showPeriod);
  const changed = () => shown('status', report
    ? '아래는 이전 실험 결과입니다. 새 실험을 실행하면 변경한 입력이 적용됩니다.' : '');
  scenario.addEventListener('change', () => {
    setTiming(preset(scenario.value));
    ui('clock').open = scenario.value === 'delay';
    changed();
  });
  for (const key of offsets) ui(key).addEventListener('input', changed);
  history.addEventListener('change', () => requestLab(false, history.value));
  start.addEventListener('click', () => requestLab(true));
  ui('refresh').addEventListener('click', () => requestLab(false));
  download.addEventListener('click', save);
  function resume() {
    if (active() && (!report || running)) requestLab(false);
    else clearTimeout(timer);
  }
  for (const tab of screens) tab.addEventListener('click', resume);
  document.addEventListener('visibilitychange', resume);
  controls();
})();
