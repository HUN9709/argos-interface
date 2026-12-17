'use strict';

// Local, read-only playback. Account actions remain exclusively in app.js.
(() => {
  function symbols(value) {
    return value.trim() ? value.split(',').map(item => item.trim()) : [];
  }

  function requestPath(scenario, capacity, value, universe) {
    const codes = symbols(value);
    if (codes.some(code => !/^[0-9]{6}$/.test(code) || (universe && !Object.hasOwn(universe, code)))) {
      throw new Error('목록에 있는 6자리 종목 코드를 쉼표로 구분해 주세요.');
    }
    if (new Set(codes).size !== codes.length) throw new Error('중복된 관심 종목을 제거해 주세요.');
    const params = new URLSearchParams({scenario, capacity, interests:codes.join(',')});
    return '/replay?' + params;
  }

  function proposal(row) {
    if (row.intent === 'keep') return '유지';
    if (row.intent === 'target' && Number.isInteger(row.target_bps)) return '목표 ' + row.target_bps / 100 + '%';
    return '제안 누락';
  }

  function outcome(row) {
    if (row.status === 'filled') return (row.side === 'buy' ? '매수 ' : '매도 ') + row.qty + '주';
    if (row.status === 'blocked') return '주문 차단';
    if (row.status === 'unfilled') return '미체결';
    return row.status === 'held' ? '주문 없음' : '보류';
  }

  function issues(frame, universe) {
    const lines = [];
    if (frame.blocked) lines.push('전체 신규 주문 차단');
    if (frame.reason) lines.push(frame.reason);
    for (const row of frame.rows) {
      const name = universe[row.symbol];
      if (!row.ready) lines.push(name + ' 진입 보류 · ' + (row.quality || '자료 보충 필요'));
      else if (row.recovered) lines.push(name + ' 자료 복구');
    }
    return lines;
  }

  // The raw export can include later events. Only the point-in-time rows are evidence.
  function validFrame(frame) {
    const at = Date.parse(frame.at);
    const visible = item => Date.parse(item.occurred) <= Date.parse(item.collected)
      && Date.parse(item.collected) <= Date.parse(item.available) && Date.parse(item.available) <= at;
    return frame.rows.length > 0 && frame.rows.every(row =>
      row.news.every(visible) && row.bars.every(item => item.confirmed === true && visible(item))
      && (row.status !== 'filled' || (!frame.blocked && Date.parse(row.filled_at) > at
        && ['buy', 'sell'].includes(row.side) && row.price > 0 && row.qty > 0)));
  }

  if (typeof module !== 'undefined') {
    module.exports = {symbols, requestPath, proposal, outcome, issues, validFrame};
    return;
  }

  let report = null;
  let index = 0;
  let symbol = null;
  let timer = null;
  const scenario = get('replay-scenario');
  const capacity = get('replay-capacity');
  const interests = get('replay-interests');
  const run = get('replay-run');
  const download = get('replay-download');
  const result = get('replay-result');
  const play = get('replay-play');
  const timeline = get('replay-timeline');
  const rows = get('replay-orders');
  const wake = (node, text) => {
    node.textContent = text;
    node.hidden = !text;
  };
  const shortTime = value => localTime(value).slice(0, 5);
  const amount = value => Number.isFinite(value) ? money(value) : '평가 보류';
  const name = code => report.universe[code] || code;
  const metric = (label, value, detail, delta = 0) => {
    const group = document.createElement('div');
    const dd = element('dd', value);
    profitStyle(dd, delta);
    group.append(element('dt', label), dd);
    if (detail) dd.append(element('small', detail));
    return group;
  };

  function edit() {
    const selected = symbols(interests.value);
    for (const pick of get('replay-picks').children) {
      pick.setAttribute('aria-pressed', String(selected.includes(pick.dataset.code)));
    }
    wake(get('replay-error'), '');
    const changed = !report || report.scenario !== scenario.value || report.capacity !== +capacity.value
      || report.interests.join(',') !== selected.join(',');
    wake(get('replay-status'), changed ? '변경한 조건은 다시 재생할 때 적용됩니다.' : '');
  }

  function drawSettings() {
    const picks = Object.entries(report.universe).map(([code, label]) => {
      const pick = element('button', label);
      pick.append(element('small', code));
      pick.dataset.code = code;
      pick.addEventListener('click', () => {
        const codes = symbols(interests.value);
        interests.value = (codes.includes(code) ? codes.filter(c => c !== code) : [...codes, code]).join(',');
        edit();
      });
      return pick;
    });
    get('replay-picks').replaceChildren(...picks);
    edit();
  }

  function drawReport() {
    const s = report;
    get('replay-market').textContent = s.market + ' · ' + s.day + ' KST';
    get('replay-config').textContent = scenario.selectedOptions[0].textContent + ' · 최대 ' + s.capacity + '종목 구독';
    get('replay-run-id').textContent = s.version + ' · 실행 ID ' + s.run_id;
    get('replay-initial').textContent = '시작 자산 ' + money(s.initial_cash) + ' · 최종 손익 ' + amount(s.final.profit);
    get('replay-costs').textContent = '판단 후 거래 가능한 가격으로 체결합니다. 모의 수수료 ' + pct(s.fee_bps)
      + '와 매도세 ' + pct(s.tax_bps) + '를 반영한 결과입니다.';
    timeline.replaceChildren(...s.frames.map((frame, i) => {
      const button = element('button', shortTime(frame.at));
      const fills = frame.rows.filter(r => r.status === 'filled').length;
      const info = frame.blocked ? '전체 차단' : frame.rows.some(r => !r.ready) ? '일부 보류'
        : frame.rows.some(r => r.recovered) ? '자료 복구' : fills ? fills + '건 체결' : '체결 없음';
      button.append(element('small', info, frame.blocked ? 'warn' : ''));
      button.dataset.frame = i;
      button.addEventListener('click', () => select(i));
      return button;
    }));
    result.dataset.scenario = s.scenario;
    result.dataset.runId = s.run_id;
    symbol = null;
    drawFrame(0);
  }

  function drawSoi(frame) {
    const groups = [];
    for (const [label, codes, style] of [
      ['구독', frame.active, 'active'], ['대기', frame.waiting, 'waiting'], ['필수 누락', frame.missing, 'warn']
    ]) {
      if (!codes.length) continue;
      const group = element('div', '', style);
      group.append(element('b', label + ' ' + codes.length));
      for (const code of codes) {
        const roles = frame.rows.find(row => row.symbol === code)?.roles || [];
        const item = element('span', name(code));
        if (roles.length) item.append(element('small', roles.join('·')));
        group.append(item);
      }
      groups.push(group);
    }
    get('replay-soi').replaceChildren(...groups);
    const hint = get('replay-issues');
    hint.classList.toggle('recovered', !frame.blocked && frame.rows.every(row => row.ready));
    wake(hint, issues(frame, report.universe).join('  /  '));
  }

  function decision(frame, row) {
    const tr = document.createElement('tr');
    const code = row.symbol;
    const button = element('button', name(code));
    button.dataset.symbol = code;
    button.setAttribute('aria-controls', 'replay-inputs');
    button.append(element('small', code));
    button.addEventListener('click', () => {
      pause();
      drawInputs(code);
      get('replay-inputs').scrollIntoView({block:'nearest'});
      get('replay-name').focus({preventScroll:true});
    });
    const asset = document.createElement('td');
    asset.append(button);
    const rank = frame.candidates.indexOf(code) + 1;
    if (rank) asset.append(element('span', '후보 ' + rank));
    const intent = element('td', proposal(row), row.intent === 'missing' ? 'warn' : '');
    intent.append(element('small', row.reason));
    const filled = row.status === 'filled';
    const action = element('td', outcome(row), filled ? row.side : row.status === 'blocked' ? 'warn' : '');
    if (row.reason !== row.detail) action.append(element('small', row.detail));
    const price = element('td', filled ? money(row.price) : '—');
    if (filled) price.append(element('small', localTime(row.filled_at)));
    const change = (frame.before.positions[code] || 0) + ' → ' + (frame.after.positions[code] || 0) + '주';
    tr.append(asset, intent, action, price, element('td', money(row.fee + row.tax)), element('td', change));
    return tr;
  }

  function drawInputs(code) {
    const frame = report.frames[index];
    const row = frame.rows.find(r => r.symbol === code);
    symbol = code;
    for (const button of rows.querySelectorAll('[data-symbol]')) {
      button.setAttribute('aria-pressed', String(button.dataset.symbol === code));
    }
    get('replay-name').textContent = name(code) + ' · ' + shortTime(frame.at) + ' 판단 근거';
    const quality = get('replay-quality');
    quality.classList.toggle('warn', !row.ready);
    const info = [row.recovered ? '자료 복구' : row.ready ? '자료 정상' : '자료 보충 필요', row.quality];
    if (row.gaps.length) info.push('누락 번호 ' + row.gaps.join(', '));
    info.push('중복 ' + row.duplicates + '건');
    quality.textContent = info.filter(Boolean).join(' · ');
    get('replay-evidence').replaceChildren(
      metric('전략 제안', proposal(row), row.reason),
      metric('실행 결과', outcome(row), row.detail),
      metric('체결 단가', row.price == null ? '—' : money(row.price), row.filled_at ? localTime(row.filled_at) : ''),
      metric('체결 비용', money(row.fee + row.tax), '수수료 ' + money(row.fee) + ' · 세금 ' + money(row.tax))
    );
    const times = item => [item.occurred, item.collected, item.available].map(localTime);
    drawRows('replay-bars', row.bars.map(bar => [
      ...times(bar), ...[bar.open, bar.high, bar.low, bar.close].map(money), number(bar.volume) + '주'
    ]), '이 시각에 이용할 수 있는 확정 봉이 없습니다.');
    drawRows('replay-news', row.news.map(item => [item.title, ...times(item)]),
      '이 시각에 이용할 수 있는 뉴스가 없습니다.');
    get('replay-reference').textContent = '판단 ID ' + row.decision_id + (row.order_id ? ' · 주문 ID ' + row.order_id : '')
      + (row.tick_id ? ' · 체결 자료 ID ' + row.tick_id : '');
  }

  function drawFrame(i) {
    index = i;
    const frame = report.frames[i];
    const after = frame.after;
    for (const b of timeline.children) b.setAttribute('aria-pressed', String(+b.dataset.frame === i));
    get('replay-prev').disabled = i === 0;
    get('replay-next').disabled = i === report.frames.length - 1;
    get('replay-stamp').textContent = shortTime(frame.at) + ' 판단을 반영한 계좌';
    const stale = frame.stale?.length > 0;
    get('replay-account').replaceChildren(
      metric('평가 자산', amount(after.equity), stale ? '일부 이전 시세 사용' : ''),
      metric('누적 손익', amount(after.profit), stale ? '잠정 손익' : '', after.profit),
      metric('보유 현금', money(after.cash)),
      metric('누적 수수료와 세금', money(after.fees + after.taxes)),
      metric('누적 체결', number(after.count) + '건')
    );
    drawSoi(frame);
    rows.replaceChildren(...frame.rows.map(row => decision(frame, row)));
    drawInputs(symbol || frame.candidates[0] || frame.rows[0].symbol);
  }

  function pause() {
    clearInterval(timer);
    timer = null;
    play.textContent = '자동 진행';
    play.setAttribute('aria-pressed', 'false');
  }

  function select(i) {
    pause();
    drawFrame(i);
  }

  play.addEventListener('click', () => {
    if (timer !== null) return pause();
    if (index === report.frames.length - 1) drawFrame(0);
    play.textContent = '일시 정지';
    play.setAttribute('aria-pressed', 'true');
    timer = setInterval(() => {
      drawFrame(index + 1);
      if (index === report.frames.length - 1) pause();
    }, 3000);
  });
  get('replay-next').addEventListener('click', () => select(index + 1));
  get('replay-prev').addEventListener('click', () => select(index - 1));
  get('replay-back').addEventListener('click', () => {
    pause();
    get('replay-decisions').scrollIntoView();
    rows.querySelector('[aria-pressed=true]').focus({preventScroll:true});
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

  async function load() {
    if (run.disabled) return;
    pause();
    let path;
    try {
      path = requestPath(scenario.value, capacity.value, interests.value, report?.universe);
    } catch (error) {
      wake(get('replay-error'), error.message);
      interests.focus();
      return;
    }
    result.hidden = true;
    download.disabled = true;
    if (token === 'offline' || location.protocol === 'file:') {
      return wake(get('replay-error'), '전략을 재생하려면 Argos.exe를 실행하세요.');
    }
    const inputs = [run, scenario, capacity, interests, ...get('replay-picks').children];
    for (const input of inputs) input.disabled = true;
    wake(get('replay-error'), '');
    wake(get('replay-status'), '가상 시세와 주문을 재생하고 있습니다.');
    try {
      const response = await fetch(path, {headers:{'X-Argos-Session':token}, signal:AbortSignal.timeout(10000)});
      const body = await response.json();
      if (!response.ok) {
        wake(get('replay-error'), body.error || '재생 조건과 앱 연결을 확인해 주세요.');
        return;
      }
      if (!body.frames.length || !body.frames.every(validFrame)) {
        wake(get('replay-error'), '시각이나 체결 정보가 일치하지 않아 재생을 중지했습니다.');
        return;
      }
      report = body;
      drawSettings();
      drawReport();
      result.hidden = false;
      download.disabled = false;
    } catch {
      wake(get('replay-error'), '재생 기록을 불러오지 못했습니다. 앱 연결을 확인하고 다시 재생해 주세요.');
    } finally {
      wake(get('replay-status'), '');
      for (const input of inputs) input.disabled = false;
    }
  }

  for (const input of [scenario, capacity, interests]) input.addEventListener('input', edit);
  interests.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) load(); });
  run.addEventListener('click', load);
  download.addEventListener('click', () => {
    const file = new Blob([JSON.stringify(report, null, 2)], {type:'application/json'});
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = 'argos-' + report.day + '-' + report.scenario + '-' + report.run_id.slice(0, 12) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 15000);
  });

  for (const screen of ['paper', 'replay']) {
    get('show-' + screen).addEventListener('click', () => {
      for (const id of ['paper', 'replay']) {
        get('show-' + id).setAttribute('aria-pressed', String(id === screen));
        get(id + '-view').hidden = id !== screen;
      }
      document.title = screen === 'paper' ? 'ARGOS · 모의투자' : 'ARGOS · 전략 재생';
      if (screen === 'paper') pause();
      else if (!report) load();
    });
  }
})();
