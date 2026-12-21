'use strict';

// Local-only research conversation. Render server-confirmed state, never optimistic writes.
(() => {
  const modes = {off:'압축 안 함', auto:'필요할 때만', turn:'매 턴마다'};
  const states = {running:'조사 중',paused:'보류',completed:'완료',stopped:'중지'};
  const flags = ['read','save','retain','handoff'];
  const limits = {threshold:[2,100],target:[1,99],recent:[0,20],daily:[0,1000000],monthly:[0,1000000]};
  const keys = ['mode','model','summary_model',...flags,...Object.keys(limits)];
  const int = value => Number.isSafeInteger(value) && value >= 0;
  const model = value => ['A','B'].includes(value);
  const text = value => typeof value === 'string';
  const cost = value => ['spent','reserved','month','input','output','summary','retry','delay_ms'].every(k => int(value?.[k]));

  function validSettings(p) {
    return Object.hasOwn(modes,p?.mode) && model(p.model) && model(p.summary_model)
      && flags.every(k => typeof p[k] === 'boolean')
      && Object.entries(limits).every(([k,[min,max]]) => int(p[k]) && min <= p[k] && p[k] <= max)
      && p.target < p.threshold;
  }

  function validState(s) {
    const j = s?.job;
    return s?.external_calls === 0 && s.orders === 0 && int(s.revision) && validSettings(s.settings)
      && Array.isArray(s.messages) && s.messages.every(r => int(r?.id) && ['user','assistant'].includes(r.role) && text(r.text))
      && Array.isArray(s.memories) && s.memories.every(m => int(m?.id) && int(m.source_id) && text(m.topic)
        && ['interest','exclude'].includes(m.kind) && (m.expires === null || Number.isFinite(Date.parse(m.expires))))
      && Array.isArray(s.summaries) && s.summaries.every(r => int(r?.start) && int(r.end)
        && r.end >= r.start && text(r.text) && model(r.model))
      && int(s.budget?.used) && Number.isSafeInteger(s.budget.limit) && cost(s.cost)
      && Object.keys(modes).every(k => cost(s.by_mode?.[k]))
      && (s.draft === null || (text(s.draft?.topic) && int(s.draft.source_id)))
      && (j === null || (Object.hasOwn(states,j?.status) && int(j.completed) && j.total === 15
        && j.completed <= j.total && Array.isArray(j.results) && j.results.length === j.completed
        && j.results.every(r => model(r?.model) && /^\d{6}$/.test(r.symbol))
        && new Set(j.results.map(r => r.symbol)).size === j.completed));
  }

  function allowedInput(value) {
    return text(value) && !!value.trim() && value.length <= 2000 && /^[가-힣 .,?!“”‘’'"·]+$/.test(value)
      && !/비밀|인증|토큰|암호|키값|계좌\s*번호|비번|접근키/.test(value);
  }

  function command(s,action,value) {
    if (!s || s.external_calls !== 0 || s.orders !== 0 || !int(s.revision)) return null;
    const base = {action,revision:s.revision};
    const active = ['running','paused'].includes(s.job?.status);
    switch (action) {
      case 'chat': return allowedInput(value) ? {...base,text:value.trim()} : null;
      case 'settings': {
        if (!validSettings(value)) return null;
        const changes = keys.filter(k => value[k] !== s.settings[k]);
        return changes.length ? {...base,...Object.fromEntries(changes.map(k => [k,value[k]]))} : null;
      }
      case 'summarize': return s.messages.length ? base : null;
      case 'clear': return s.messages.length || s.memories.length || s.summaries.length ? base : null;
      case 'forget':
      case 'delete': {
        const records = action === 'forget' ? s.memories : s.messages;
        return int(value) && records.some(r => r.id === value) ? {...base,id:value} : null;
      }
      case 'research': return s.draft && !active ? base : null;
      case 'resume': return s.job?.status === 'paused' ? base : null;
      case 'stop': return active ? base : null;
      default: return null;
    }
  }

  if (typeof module !== 'undefined') {
    module.exports = {validSettings,validState,allowedInput,command};
    return;
  }

  const ui = key => get('mem-' + key);
  const actions = ['apply','send','clear','summarize','research','resume','stop'];
  const form = () => Object.fromEntries(keys.map(key => [key,flags.includes(key) ? ui(key).checked
    : Object.hasOwn(limits,key) ? ui(key).valueAsNumber : ui(key).value]));
  let current = null, pending = null, writing = false, editing = false;
  const format = value => clock.format(typeof value === 'number' ? new Date(value * 1000) : new Date(value));
  const bodyFor = key => {
    if (key === 'apply') return command(current,'settings',form());
    if (key === 'send') return command(current,'chat',ui('text').value);
    return command(current,key);
  };

  function controls() {
    const blocked = !current || writing || finished;
    ui('refresh').disabled = writing || finished;
    ui('text').disabled = ui('settings').disabled = blocked;
    const p = form();
    editing = !!current && keys.some(k => p[k] !== current.settings[k]);
    for (const key of actions) {
      ui(key).disabled = blocked || (editing && !['apply','stop'].includes(key)) || !bodyFor(key);
    }
    for (const button of get('memory-view').querySelectorAll('button[data-item],#mem-examples button')) button.disabled = blocked || editing;
    ui('change').textContent = !editing ? '' : !validSettings(p) ? '숫자 범위와 압축 목표가 시작 비율보다 낮은지 확인하세요.'
      : '변경한 설정을 먼저 적용하세요.';
    const invalid = !!ui('text').value && !allowedInput(ui('text').value);
    const topic = !ui('text').value && current?.draft?.topic;
    ui('theme').disabled = blocked || editing || invalid || ui('text').value.trim().length > 120;
    ui('theme').textContent = (topic ? topic + ' 주제로' : ui('text').value ? '입력한 문장으로' : '운용 레시피에서') + ' 테마 만들기 →';
    ui('text').setAttribute('aria-invalid',String(invalid));
    ui('input-info').textContent = invalid ? '인증값 없이 한글과 문장 부호만 입력하세요.' : '';
    ui('text').setCustomValidity(ui('input-info').textContent);
  }

  function removal(action,id) {
    const button = element('button',action === 'delete' ? '질답 삭제' : '철회','ops-link');
    button.dataset.item = id;
    button.addEventListener('click',() => submit(command(current,action,id)));
    return button;
  }

  function messages(s) {
    const list = ui('messages');
    const end = list.scrollTop + list.clientHeight >= list.scrollHeight - 18;
    const rows = s.messages.map(r => {
      const row = element('li','');
      row.dataset.role = r.role;
      const who = r.role === 'user' ? '나' : '모의 ' + r.model;
      const label = element('div',who + ' · #' + r.id,'bar');
      if (r.role === 'user') label.append(removal('delete',r.id));
      row.append(label,element('p',r.text));
      return row;
    });
    if (!rows.length) {
      const empty = element('li','양자컴퓨터, 반도체, 로봇, 배터리, 인공지능 중 한 주제로 시작할 수 있습니다.');
      empty.dataset.role = 'empty';
      rows.push(empty);
    }
    list.replaceChildren(...rows);
    if (end || writing) list.scrollTop = list.scrollHeight;
    const memory = s.memories.map(m => {
      const row = element('li','');
      const label = element('span',m.topic + (m.kind === 'interest' ? ' · 관심' : ' · 오늘 제외'));
      label.append(element('small','근거 #' + m.source_id + (m.expires ? ' · ' + format(m.expires) + ' 만료' : ' · 만료 없음')));
      row.append(label,removal('forget',m.id));
      return row;
    });
    ui('memories').replaceChildren(...(memory.length ? memory : [element('li',s.settings.read
      ? '현재 사용할 수 있는 기억이 없습니다.' : '장기 기억 읽기가 꺼져 있습니다.')]));
    const latest = s.summaries.at(-1);
    const range = item => '#' + item.start + '–' + item.end;
    ui('history').textContent = '요약 이력 ' + s.summaries.length + '건' + (latest ? ' · 최근 ' + range(latest) : '');
    ui('summaries').replaceChildren(...s.summaries.slice().reverse().map(item => {
      const row = element('li','');
      row.append(element('time',range(item) + ' · 모의 ' + item.model + ' · ' + format(item.at)),element('span',item.text));
      return row;
    }));
  }

  function research(s) {
    const {draft,job,cost} = s, policy = s.settings;
    ui('draft').textContent = draft ? [draft.topic,draft.market,draft.period,'근거 #' + draft.source_id].join(' · ')
      : '연구 주제를 대화에 입력하면 초안이 표시됩니다.';
    ui('status').textContent = job ? states[job.status] : draft ? '시작 대기' : '초안 대기';
    ui('count').textContent = job ? job.completed + ' / ' + job.total + '개 완료' : '시작한 연구 없음';
    ui('transfers').textContent = job ? '인계 ' + job.handoffs + '회' : '';
    ui('progress').value = job?.completed || 0;
    ui('reason').textContent = job?.reason || '';
    ui('details').hidden = !job;
    ui('job').textContent = job ? '연구 ID ' + job.id + ' · 근거 #' + job.source + ' · 마감 ' + format(job.deadline) : '';
    ui('results').replaceChildren(...(job?.results || []).map(r => element('span',r.symbol + ' · ' + r.model)));
    const pairs = [['오늘 확정',number(cost.spent)],['이번 달 확정',number(cost.month)],['미확정 예약',number(cost.reserved)],
      ['오늘 입력 토큰',number(cost.input)],['오늘 출력 토큰',number(cost.output)],['오늘 모의 지연',number(cost.delay_ms) + ' ms']];
    ui('cost').replaceChildren(...pairs.map(([label,value]) => {
      const node = element('div','');
      node.append(element('dt',label),element('dd',value));
      return node;
    }));
    ui('limits').textContent = '하루 한도 ' + number(policy.daily) + ' · 월 한도 ' + number(policy.monthly)
      + ' · 오늘 요약 비용 ' + number(cost.summary) + ' · 오늘 재시도 비용 ' + number(cost.retry);
    drawRows('mem-by-mode',Object.entries(modes).map(([mode,name]) => {
      const c = s.by_mode[mode];
      return [name,...[c.input,c.output,c.spent,c.summary,c.retry,c.reserved].map(number),number(c.delay_ms) + ' ms'];
    }));
  }

  function draw(s) {
    const prior = current;
    current = s;
    if (!s) {
      for (const key of ['messages','memories','summaries','cost','results','by-mode','draft','reason','count','job',
        'policy','budget','mode-label','notice','limits','transfers','scope','permission','history','retention','status'])
        ui(key).replaceChildren();
      ui('progress').value = ui('usage').value = 0;
      return;
    }
    const p = s.settings;
    if (!prior || s.revision !== prior.revision || writing || editing) {
      for (const key of keys) {
        if (flags.includes(key)) ui(key).checked = p[key];
        else ui(key).value = p[key];
      }
    }
    ui('scope').textContent = get('paper-profile').textContent || '로컬 연구 전용';
    ui('retention').textContent = s.temporary || !p.retain ? '원문 임시 보존' : '이 PC에 보존';
    ui('notice').textContent = s.notice;
    ui('mode-label').textContent = '모의 ' + p.model + ' · ' + modes[p.mode];
    ui('policy').textContent = '현재 대화에 적용 · ' + (p.mode === 'off' ? '기존 요약 사용 안 함'
      : '요약 모델 ' + p.summary_model + ' · 최근 ' + p.recent + '쌍 원문 유지') + ' · 외부 전송 차단';
    ui('usage').max = Math.max(1,s.budget.limit);
    ui('usage').value = s.budget.used;
    ui('budget').textContent = '대화 예산 ' + number(s.budget.used) + ' / ' + number(s.budget.limit) + '토큰';
    ui('permission').textContent = '외부 호출 ' + s.external_calls + '건 · 주문 ' + s.orders + '건';
    messages(s);
    research(s);
  }

  function submit(body) {
    if (!body || writing || finished) return;
    let question = '';
    if (body.action === 'clear' || Object.hasOwn(body,'retain'))
      question = '이 대화의 원문·기억·초안·요약을 모두 삭제하고 진행 중인 연구를 중지합니다. 연구 결과와 비용 기록은 유지됩니다. 계속할까요?';
    else if (body.action === 'forget')
      question = '이 주제를 언급한 모든 질답과 연결된 기억·초안 및 대화 요약을 삭제하고 관련 연구를 중지할까요?';
    else if (body.action === 'delete')
      question = '이 질문과 답변, 연결된 기억·초안 및 대화 요약을 삭제하고 관련 연구를 중지할까요?';
    else if (Object.hasOwn(body,'read') && current.summaries.length)
      question = '장기 기억 읽기 설정을 바꾸면 기존 요약이 삭제됩니다. 계속할까요?';
    if (question && !confirm(question)) return;
    if (body.action === 'chat') ui('text').value = '';
    load(body);
  }

  async function load(body = null,automatic = false) {
    if (finished || writing || (automatic && (pending || editing))) return;
    const requestTag = pending = {};
    writing = !!body;
    controls();
    const opts = {headers:{'X-Argos-Session':token},cache:'no-store',signal:AbortSignal.timeout(12000)};
    if (body) {
      opts.method = 'POST';
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    try {
      const response = await fetch('/memory',opts);
      const data = await response.json();
      if (pending !== requestTag || finished) return;
      if (!response.ok || !validState(data)) {
        draw(null);
        ui('error').textContent = ([409,503].includes(response.status) && data.error
          ? data.error : '대화 상태를 확인할 수 없습니다.') + ' 새로고침 후 확인하세요.';
        return;
      }
      if (automatic && editing) return;
      if (!automatic || JSON.stringify(current) !== JSON.stringify(data)) draw(data);
      if (!automatic) ui('error').textContent = '';
    } catch {
      if (pending !== requestTag) return;
      draw(null);
      ui('error').textContent = '대화 상태를 확인할 수 없습니다. 요청을 다시 보내지 않았습니다. 새로고침하세요.';
    } finally {
      if (pending === requestTag) {
        pending = null;
        writing = false;
        controls();
        if (body?.action === 'chat' && current) ui('text').focus();
      }
    }
  }

  if (token === 'offline' || location.protocol === 'file:') {
    ui('notice').textContent = 'Argos.exe를 실행하면 사용할 수 있습니다.';
    return;
  }
  ui('theme').addEventListener('click',() => {
    const text = ui('text').value.trim() || current?.draft?.topic || '';
    document.dispatchEvent(new CustomEvent('argos-theme',{detail:text}));
  });
  ui('text').addEventListener('input',controls);
  ui('text').addEventListener('keydown',event => {
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!ui('send').disabled) ui('send').click();
      else ui('text').reportValidity();
    }
  });
  ui('settings').addEventListener('input',controls);
  for (const button of ui('examples').querySelectorAll('button')) button.addEventListener('click',() => {
    ui('text').value = button.textContent;
    controls();
    ui('text').focus();
  });
  for (const key of actions) ui(key).addEventListener('click',() => submit(bodyFor(key)));
  ui('refresh').addEventListener('click',() => load());
  get('show-memory').addEventListener('click',() => {
    if (!writing) {
      draw(null);
      load();
    }
  });
  const refresh = () => { if (!document.hidden && !get('memory-view').hidden && current) load(null,true); };
  document.addEventListener('visibilitychange',refresh);
  setInterval(refresh,2500);
})();
