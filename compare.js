'use strict';

// Local experiment controls. Nothing in this module sends a paper account command.
(() => {
  const providers = {openai:'GPT', anthropic:'Claude'};
  const modes = {sequential:'순차 판단', weighted:'가중 조율'};
  const scenarios = {normal:'정상 응답', timeout:'응답 시간 초과', invalid:'응답 형식 오류',
    expired:'신호와 후보 만료', mismatch:'보정 기준 불일치'};
  const kinds = {disclosure:'공시', news:'뉴스', sns:'SNS'};

  function same(a, b) {
    return a.provider === b.provider && a.mode === b.mode && a.weight === b.weight;
  }

  function command(action, version, config, scenario) {
    const {provider, mode, weight} = config;
    if (!['preview', 'apply', 'rollback'].includes(action)
        || !Number.isSafeInteger(version) || version < 0
        || !Object.hasOwn(providers, provider) || !Object.hasOwn(modes, mode)
        || !Object.hasOwn(scenarios, scenario) || (action === 'apply' && scenario !== 'normal')
        || !Number.isInteger(weight) || weight < 0 || weight > 100) {
      throw new Error('모델, 심사 방식과 적용 버전을 확인하세요.');
    }
    return {action, version, provider, mode, weight, scenario};
  }

  function score(n) {
    return Number.isFinite(n) && Math.abs(n) <= 1 ? (n > 0 ? '+' : '') + n.toFixed(2) : '—';
  }

  function describe(config) {
    return providers[config.provider] + ' · ' + modes[config.mode]
      + (config.mode === 'weighted' ? ' · 선정 ' + config.weight + '%' : '');
  }

  function idea(proposal) {
    if (proposal?.intent === 'keep') return '유지';
    if (proposal?.intent === 'target' && Number.isInteger(proposal.target_bps)) {
      return '목표 ' + (proposal.target_bps / 100) + '%';
    }
    return '제안 없음';
  }

  function signalLabel(signal, at) {
    if (!signal) return '입력 없음';
    if (signal.status !== 'ok') return '판단 보류';
    if (!signal.eligible) return '미선정';
    if (signal.current === false || Date.parse(signal.candidate_expires_at) <= Date.parse(at)) return '후보 만료';
    return '후보';
  }

  function validFrame(frame) {
    const at = Date.parse(frame.at);
    const visible = e => Date.parse(e.occurred) <= Date.parse(e.collected)
      && Date.parse(e.collected) <= Date.parse(e.available) && Date.parse(e.available) <= at;
    return Number.isFinite(at) && frame.events.every(event => visible(event)
      && event.evidence.every(item => visible(item) && item.symbol === event.symbol
        && item.event_id === event.event_id))
      && frame.rows.length > 0 && frame.rows.every(row => {
        const {primary, shadow} = row;
        if (primary && shadow && primary.event_id !== shadow.event_id) return false;
        if (shadow?.order_id) return false;
        if (![primary, shadow].every(s => !s || (s.symbol === row.symbol
            && (s.status === 'abstain' || (s.status === 'ok' && score(s.score) !== '—'
            && Date.parse(s.available_at) <= at))))) return false;
        return row.status !== 'filled' || (!frame.blocked && Date.parse(row.filled_at) > at && row.qty > 0 && row.price > 0
          && (row.side === 'sell' || (row.side === 'buy' && signalLabel(primary, frame.at) === '후보'
            && frame.candidates.includes(row.symbol) && row.review.passed && row.proposal.intent === 'target'
            && row.proposal.target_bps > 0)));
      });
  }

  if (typeof module !== 'undefined') {
    module.exports = {same, command, score, describe, idea, signalLabel, validFrame};
    return;
  }

  const ui = id => get('compare-' + id);
  const provider = ui('provider'), mode = ui('mode'), weight = ui('weight'), scenario = ui('scenario');
  const draft = () => ({provider:provider.value, mode:mode.value, weight:weight.valueAsNumber});
  const clockTime = t => t ? localTime(t) : '—';
  const stamp = t => clockTime(t).slice(0, 5);
  const show = (id, text) => {
    ui(id).textContent = text;
    ui(id).hidden = !text;
  };
  let session = null;
  let preview = false;
  let busy = false;
  let stale = false;
  let index = 0;
  let symbol = '005930';

  function settings() {
    const weighted = mode.value === 'weighted';
    const w = weight.valueAsNumber;
    const normal = scenario.value === 'normal';
    ui('weights').hidden = !weighted;
    ui('selection-share').textContent = w + '%';
    ui('trade-share').textContent = (100 - w) + '%';
    weight.setAttribute('aria-valuetext', '선정 ' + w + '%, 매매 ' + (100 - w) + '%');
    const locked = busy || stale || !session;
    ui('reload').disabled = busy;
    for (const item of [provider, mode, scenario, ui('preview')]) item.disabled = locked;
    weight.disabled = locked || !weighted;
    ui('apply').disabled = locked || !normal ||
      (same(draft(), session.active) && session.history_status?.recalculable !== false);
    ui('rollback').disabled = locked || !session.can_rollback;
    ui('download').disabled = busy || !session || ui('result').hidden;
    ui('guidance').textContent = (weighted
      ? '종목·기준 시각·예측 구간·보정 기준이 같을 때만 점수를 합산합니다. 관망과 한도는 유지합니다.'
      : '선정 모델이 후보를 고르고 5분봉 규칙이 매매를 제안합니다. 두 점수를 합산하지 않습니다.')
      + (normal ? ' 적용과 복원은 새 실험에만 반영됩니다.' : ' 장애 시나리오는 미리 보기에서만 실행됩니다.');
  }

  function edit() {
    settings();
    if (session) {
      const dirty = !same(draft(), session.report.config) || scenario.value !== session.report.scenario;
      show('status', dirty ? '조건을 변경했습니다. 결과를 갱신하려면 미리 보기를 누르세요.' : '');
    }
  }

  function drawSettings() {
    const {version, active, history, report} = session;
    const {config, recipe, shadow_recipe:shadowRecipe} = report;
    provider.value = config.provider;
    mode.value = config.mode;
    weight.value = config.weight;
    scenario.value = report.scenario;
    ui('version').textContent = '적용본 v' + version;
    const readOnly = session.history_status?.recalculable === false;
    ui('active').textContent = describe(active) + (readOnly ? ' · 이전 버전 조회 전용' : '');
    ui('versions').hidden = false;
    const actions = {initial:'초기', default:'초기', apply:'적용', rollback:'복원'};
    drawRows('compare-history', history.slice().reverse().map(h =>
      ['v' + h.version, actions[h.action] || h.action, providers[h.provider], modes[h.mode],
       h.mode === 'weighted' ? h.weight + '%' : '—']), '적용 이력이 없습니다.');
    drawRows('compare-recipes', [recipe, shadowRecipe].map((r, i) => [
      i ? '비교 전용' : '선정', r.model, 'v' + r.version, r.prompt_id, r.calibration_id,
      r.horizon_seconds + '초', r.ttl_seconds + '초', r.candidate_ttl_seconds + '초'
    ]), '');
    ui('config').textContent = (preview ? '미리 보기' : '적용본') + ' · ' + describe(config);
    ui('day').textContent = scenarios[report.scenario] + ' · ' + report.frames[0].at.slice(0, 10) + ' KST';
    ui('run-id').textContent = report.execution_id
      ? '실행 ID ' + report.execution_id + ' · 입력 지문 ' + report.input_fingerprint.slice(0, 12)
      : '이전 기록 ID ' + report.run_id;
    Object.assign(ui('result').dataset, {scenario:report.scenario, runId:report.run_id, version});
    ui('timeline').replaceChildren(...report.frames.map((frame, i) => {
      const button = element('button', stamp(frame.at));
      button.dataset.step = i;
      button.append(element('small', frame.rows.filter(r => r.status === 'filled').length + '건 체결'));
      button.addEventListener('click', () => drawFrame(i));
      return button;
    }));
    symbol = '005930';
    drawFrame(0);
  }

  function drawModel(id, recipe, signal) {
    const shadow = id === 'shadow';
    const frame = session.report.frames[index];
    const label = signalLabel(signal, frame.at);
    const selected = (shadow ? frame.shadow_candidates : frame.candidates).includes(symbol);
    const heading = element('h3', providers[recipe.provider] + (shadow ? ' · 비교 전용' : ' · 종목 선정'));
    const line = element('div', '', 'compare-value');
    const value = element('strong', signal?.status === 'ok' ? score(signal.score) : '—');
    if (signal?.status === 'ok') profitStyle(value, signal.score);
    const note = label === '후보' && !selected ? '순위 밖' : label;
    line.append(value, element('b', note, selected ? 'accepted' : ''));
    const reason = label === '후보 만료' ? '후보 자격의 유효 시간이 지났습니다.' : signal?.reason;
    const content = [heading, line, element('p', reason || '이 시각에 사용 가능한 사건이 없습니다.')];
    if (signal) {
      content.push(element('small', '기준 ' + clockTime(signal.as_of) + ' · 응답 ' + clockTime(signal.available_at)));
      content.push(element('small', '신호 만료 ' + clockTime(signal.expires_at)
        + ' · 후보 만료 ' + clockTime(signal.candidate_expires_at)));
      if (signal.status === 'ok' && Date.parse(signal.expires_at) <= Date.parse(frame.at)) {
        content.push(element('small', '방향 신호 만료 · 원래 점수 표시', 'warn'));
      }
      if (signal.calibration_id !== recipe.calibration_id) {
        content.push(element('small', '실험 보정 기준 ' + signal.calibration_id, 'warn'));
      }
    }
    content.push(element('small', recipe.model + (shadow ? ' · 주문 권한 없음' : '')));
    ui(id).replaceChildren(...content);
  }

  function decisionText(row) {
    if (row.status === 'filled') return (row.side === 'buy' ? '매수 ' : '매도 ') + row.qty + '주';
    return {unfilled:'미체결', held:'유지', blocked:'주문 없음'}[row.status] || '보류';
  }

  function drawDecision(row) {
    const {recipe, shadow_recipe, config} = session.report;
    drawModel('primary', recipe, row.primary);
    drawModel('shadow', shadow_recipe, row.shadow);
    const weighted = config.mode === 'weighted';
    ui('stage').textContent = (weighted ? '가중 점수' : '순차 판단') + ' · ' + idea(row.proposal);
    ui('score').textContent = weighted ? score(row.review.score) : score(row.trade_score);
    ui('pass').textContent = row.review.passed ? '다음 심사' : '보류';
    ui('pass').className = row.review.passed ? 'accepted' : 'warn';
    ui('formula').textContent = weighted
      ? '선정 ' + config.weight + '% + 매매 ' + (100 - config.weight) + '% · 기준 +0.20 · 매매 점수 ' + score(row.trade_score)
      : '매매 점수 · ' + row.proposal.reason;
    ui('review').textContent = row.review.reason;
    ui('order').textContent = decisionText(row) + ' · ' + row.detail;
  }

  function drawEvidence(frame, row, name) {
    ui('event-name').textContent = name + ' · ' + stamp(frame.at) + ' 입력 근거';
    const stories = frame.events.filter(e => e.symbol === row.symbol);
    const blocks = [];
    const seen = time => (time.slice(0, 10) === frame.at.slice(0, 10) ? '' : time.slice(0, 10) + ' ') + clockTime(time);
    for (const item of stories) {
      const heading = element('div', '', 'bar');
      const used = item.event_id === row.primary?.event_id || item.event_id === row.shadow?.event_id;
      heading.append(element('b', item.title), element('small', (used ? '분석 입력 · ' : '') + '사건 ID ' + item.event_id));
      const list = element('ul', '', 'compare-source-list');
      for (const source of item.evidence) {
        const li = element('li', '');
        const title = element('span', '');
        title.append(element('b', kinds[source.kind] || source.kind), document.createTextNode(source.source));
        if (source.title !== item.title) title.append(element('small', source.title));
        li.append(title, element('span', '발생 ' + seen(source.occurred)), element('span', '수집 ' + seen(source.collected)),
          element('span', '이용 가능 ' + seen(source.available)));
        list.append(li);
      }
      const group = element('div', '', 'compare-event');
      group.append(heading, list);
      if (item.evidence.length > 1) group.append(element('small', '같은 사건 ID의 원자료 ' + item.evidence.length + '건을 하나로 묶었습니다.'));
      blocks.push(group);
    }
    ui('evidence').replaceChildren(...(blocks.length ? blocks : [element('p', '이 시각에 확인된 사건이 없습니다.', 'empty')]));
  }

  function drawAccount(frame) {
    const {after} = frame;
    const {final, baseline} = session.report;
    ui('ledger').textContent = stamp(frame.at) + ' 판단과 체결';
    ui('account').replaceChildren(...[
      ['평가 자산', money(after.equity)], ['누적 손익', money(after.profit), after.profit],
      ['보유 현금', money(after.cash)], ['누적 비용', money(after.fees + after.taxes)], ['누적 체결', after.count + '건']
    ].map(([label, value, delta]) => {
      const metric = element('div', '');
      const dd = element('dd', value);
      profitStyle(dd, delta || 0);
      metric.append(element('dt', label), dd);
      return metric;
    }));
    ui('totals').textContent = '전체 재생 최종 손익 · 모델 선정 ' + money(final.profit)
      + ' / 가격·거래량 기준선 ' + money(baseline.profit);
  }

  function drawRowsOfFrame(frame) {
    ui('rows').replaceChildren(...frame.rows.map(row => {
      const tr = element('tr', '');
      const pick = element('button', session.report.universe[row.symbol]);
      pick.dataset.pick = row.symbol;
      pick.append(element('small', row.symbol));
      pick.addEventListener('click', () => {
        selectSymbol(row.symbol);
        ui('picks').scrollIntoView({block:'start'});
        ui('picks').querySelector('[aria-pressed=true]').focus({preventScroll:true});
      });
      const first = element('td', '');
      first.append(pick);
      const decision = element('td', row.review.passed ? '다음 심사' : '보류');
      decision.append(element('small', row.review.reason));
      const trade = element('td', decisionText(row), row.status === 'filled' ? row.side : '');
      if (row.status === 'filled') trade.append(element('small', money(row.price) + ' · ' + clockTime(row.filled_at)));
      const result = s => s?.status === 'ok' && signalLabel(s, frame.at) !== '후보 만료'
        ? score(s.score) : signalLabel(s, frame.at);
      tr.append(first, element('td', result(row.primary)), element('td', result(row.shadow)),
        element('td', idea(row.proposal)), decision, trade, element('td', money(row.fee + row.tax)));
      return tr;
    }));
  }

  function selectSymbol(code) {
    const {frames, universe} = session.report;
    const frame = frames[index];
    const selected = frame.rows.find(r => r.symbol === code) || frame.rows[0];
    symbol = selected.symbol;
    for (const button of ui('result').querySelectorAll('[data-pick]')) {
      button.setAttribute('aria-pressed', String(button.dataset.pick === symbol));
    }
    drawDecision(selected);
    drawEvidence(frame, selected, universe[symbol]);
  }

  function drawFrame(i) {
    index = i;
    const frame = session.report.frames[i];
    for (const b of ui('timeline').children) b.setAttribute('aria-pressed', String(+b.dataset.step === i));
    ui('picks').replaceChildren(...frame.rows.map(row => {
      const button = element('button', session.report.universe[row.symbol]);
      button.dataset.pick = row.symbol;
      button.addEventListener('click', () => selectSymbol(row.symbol));
      return button;
    }));
    ui('merges').textContent = '전체 사건 ' + frame.events.length + '건 · 중복 ' + frame.duplicates + '건 병합';
    drawAccount(frame);
    drawRowsOfFrame(frame);
    selectSymbol(symbol);
  }

  async function requestReport(action) {
    if (busy || (action && (stale || !session))) return;
    if (token === 'offline' || location.protocol === 'file:') {
      show('error', '모델을 비교하려면 Argos.exe를 실행하세요.');
      return;
    }
    const modifying = action === 'apply' || action === 'rollback';
    const previous = session?.version;
    busy = true;
    settings();
    show('status', '두 모델의 모의 응답을 대조하고 있습니다.');
    show('error', '');
    try {
      const options = {headers:{'X-Argos-Session':token}, signal:AbortSignal.timeout(10000)};
      if (action) {
        options.method = 'POST';
        options.headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(command(action, previous, draft(), scenario.value));
      }
      const response = await fetch('/compare', options);
      const body = await response.json();
      if (!response.ok) {
        stale = response.status === 409 || modifying;
        show('error', (body.error || '모델 비교 요청이 거절됐습니다.') + (stale ? ' 적용본을 다시 불러오세요.' : ''));
        show('status', '');
        return;
      }
      const {report} = body;
      if (!report.frames.length || !report.frames.every(validFrame)
          || report.recipe.provider === report.shadow_recipe.provider
          || (modifying && body.version <= previous)) {
        stale = true;
        show('error', '모델, 입력 시각 또는 체결을 대조할 수 없습니다. 적용본을 다시 불러오세요.');
        show('status', '');
        return;
      }
      preview = action === 'preview';
      stale = false;
      session = body;
      drawSettings();
      ui('result').hidden = false;
      show('status', preview ? '미리 보기 결과입니다. 적용본은 그대로 유지됩니다.'
        : modifying ? '새 버전으로 재생했습니다. 기존 판단과 체결은 유지됩니다.'
        : body.history_status?.reason || '');
    } catch {
      stale = true;
      show('status', '');
      show('error', '결과를 확인하지 못했습니다. 재전송하지 않고 중지했습니다. 적용본을 다시 불러오세요.');
    } finally {
      busy = false;
      if (stale) ui('result').hidden = true;
      settings();
    }
  }

  get('show-compare').addEventListener('click', () => { if (!session) requestReport(); });
  ui('reload').addEventListener('click', () => requestReport());
  for (const control of [provider, mode, weight, scenario]) control.addEventListener('input', edit);
  for (const action of ['preview', 'apply', 'rollback']) {
    ui(action).addEventListener('click', () => requestReport(action));
  }
  ui('download').addEventListener('click', () => {
    const file = new Blob([JSON.stringify(session.report, null, 2)], {type:'application/json'});
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = 'argos-models-' + (session.report.execution_id || session.report.run_id).slice(0, 12) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 15000);
  });
})();
