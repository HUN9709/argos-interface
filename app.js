'use strict';

const get = id => document.getElementById(id);
const token = document.querySelector('meta[name=argos-session]').content;
const names = {controller:'시스템 제어', investment:'투자 분석', data:'데이터', trading:'매매 엔진', ai:'AI 평가'};
const number = n => n.toLocaleString('ko-KR');
const money = n => number(n) + '원';
const percent = n => +(n * 100).toFixed(1) + '%';
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone:'Asia/Seoul', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'
});
let state = null;
let finished = false;
let sending = false;
let polling = null;
let drawn = null;

function note(message, error = false) {
  get('message').textContent = message;
  get('message').classList.toggle('error', error);
}

function element(tag, label, style = '') {
  const node = document.createElement(tag);
  node.textContent = label;
  node.className = style;
  return node;
}

function profitStyle(node, amount) {
  node.classList.toggle('positive', amount > 0);
  node.classList.toggle('negative', amount < 0);
}

function drawAllocation(s) {
  const parts = [['현금', s.cash], ...s.assets.map(asset => [asset.name, asset.held * asset.price])];
  const segments = get('segments');
  const weights = get('weights');
  segments.replaceChildren();
  weights.replaceChildren();
  let offset = 0;
  for (const [name, value] of parts) {
    const share = s.equity ? value / s.equity : 0;
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    for (const [key, attr] of Object.entries({
      cx:50, cy:50, r:41, pathLength:1, 'stroke-dasharray':share + ' 1', 'stroke-dashoffset':-offset
    })) circle.setAttribute(key, attr);
    segments.append(circle);
    offset += share;
    const row = element('li', name);
    row.append(element('b', percent(share)));
    weights.append(row);
  }
  get('cash-ratio').textContent = percent(s.equity ? s.cash / s.equity : 0);
}

function drawAccount(s) {
  for (const metric of ['cash', 'equity', 'reserved', 'available', 'profit', 'realized', 'fees',
    'day_profit', 'daily_fees', 'daily_taxes', 'taxes', 'previous_close', 'daily_flow',
    'withdrawable', 'unsettled', 'net_flow']) {
    get(metric).textContent = money(s[metric]);
  }
  get('day').textContent = '모의일 ' + s.day;
  get('scenario-day').textContent = s.day;
  for (const metric of ['profit', 'realized', 'day_profit']) profitStyle(get(metric), s[metric]);
  get('storage').textContent = s.storage === 'disk'
    ? '잔고와 체결 내역은 이 PC에 저장됩니다. 재시작 시 거래는 꺼집니다.'
    : '임시 계좌 · 앱 종료 시 거래 내역과 잔고가 초기화됩니다.';
  drawAllocation(s);

  for (const selector of [get('symbol'), get('test-symbol')]) {
    const selected = selector.value;
    selector.replaceChildren(...s.assets.map(a => new Option(a.name + '　' + a.symbol, a.symbol)));
    if (s.assets.some(a => a.symbol === selected)) selector.value = selected;
  }
  if (s.pending) {
    get('symbol').value = s.pending.symbol;
    get('qty').value = s.pending.qty;
    get('immediate').checked = true;
  }
  get('positions').replaceChildren(...s.assets.map(asset => {
    const row = document.createElement('tr');
    const name = element('td', asset.name);
    name.append(element('small', asset.symbol));
    const value = asset.price * asset.held;
    const pnl = element('td', number(value - asset.cost), 'detail');
    profitStyle(pnl, value - asset.cost);
    row.append(name, element('td', asset.held + '주'), element('td', number(asset.cost), 'detail'), element('td', number(value)), pnl);
    return row;
  }));
  const watched = (s.soi?.active || []).map(code => {
    const reasons = ['보유', '미체결', '미확인'].filter(role => s.soi.roles[role].includes(code));
    if (!reasons.length) return '';
    return (s.assets.find(a => a.symbol === code)?.name || code) + ' (' + reasons.join('·') + ')';
  }).filter(Boolean);
  get('paper-soi').textContent = '필수 감시 · ' + (watched.join(', ') || '보유, 미체결 또는 미확인 종목이 없습니다.');

  get('count').textContent = number(s.count) + '건';
  get('empty').hidden = !!s.count;
  get('empty').textContent = '주문이 체결되면 여기에 표시됩니다.';
  get('records').hidden = !s.count;
  get('fills').replaceChildren(...s.receipts.slice().reverse().map(r => {
    const row = document.createElement('tr');
    const asset = s.assets.find(a => a.symbol === r.symbol);
    const name = element('td', asset?.name || r.symbol);
    if (asset) name.append(element('small', r.symbol));
    row.append(element('td', r.day + ' · ' + localTime(r.timestamp), 'date'), name,
      element('td', (r.owner === 'external' ? '외부 ' : '') + side(r.action), r.action),
      element('td', number(r.qty) + '주'), element('td', money(r.price)), element('td', money(r.qty * r.price)),
      element('td', money(r.fee)), element('td', money(r.tax)), element('td', number(r.held) + '주'), element('td', r.settle_day));
    return row;
  }));
  drawRows('movements', s.movements.slice().reverse().map(m =>
    [m.day, localTime(m.timestamp), m.amount > 0 ? '입금' : '출금', money(Math.abs(m.amount)), money(m.cash_after)]),
  '아직 입출금 내역이 없습니다.');
  drawRows('settlements', s.settlements.map(r =>
    [r.day, money(r.buy), money(r.sell), money(r.net)]), '예정된 결제가 없습니다.');
  drawRows('daily', s.daily.slice().reverse().map(d =>
    [d.day, money(d.equity), money(d.net_flow), money(d.fees), money(d.taxes), money(d.profit)]),
  '모의 시나리오에서 다음 거래일로 이동하면 마감 내역이 표시됩니다.');
  drawOpenOrders(s);
  drawScenarios(s);
}

const side = action => action === 'buy' ? '매수' : '매도';
const pct = bps => number(bps / 100) + '%';

function localTime(value) {
  const date = new Date(value);
  return Number.isNaN(+date) ? value : clock.format(date).slice(-8);
}

function drawRows(id, rows, empty) {
  const tbody = get(id);
  if (!rows.length) {
    const message = element('td', empty, 'placeholder');
    message.colSpan = tbody.closest('table').tHead.rows[0].cells.length;
    const row = document.createElement('tr');
    row.append(message);
    tbody.replaceChildren(row);
    return;
  }
  tbody.replaceChildren(...rows.map(values => {
    const row = document.createElement('tr');
    row.append(...values.map(value => element('td', value)));
    return row;
  }));
}

function drawOpenOrders(s) {
  const orders = s.open_orders;
  get('open-count').textContent = orders.length + '건';
  get('orders-wrap').hidden = !orders.length;
  get('open-note').textContent = !orders.length ? '직접 체결을 선택하면 현금 또는 주식을 먼저 예약합니다.'
    : s.locked ? '계좌 대조가 끝날 때까지 예약을 유지합니다.'
    : !s.paper_enabled ? '미체결 주문을 처리하려면 모의투자를 켜세요.'
    : '취소 요청 중에도 체결될 수 있습니다. 취소를 확정하면 잔량이 해제됩니다.';
  get('open-orders').replaceChildren(...orders.map(o => {
    const asset = s.assets.find(a => a.symbol === o.symbol);
    const buying = o.action === 'buy';
    const gross = o.remaining * o.price;
    const held = buying ? money(gross + Math.floor(gross * o.fee_bps / 10000)) : o.remaining + '주';
    const external = o.owner === 'external';
    const cancelling = o.status === 'CANCELLING';
    const unknown = o.status === 'UNKNOWN';
    const crossed = asset && (buying ? asset.price <= o.price : asset.price >= o.price);
    const row = document.createElement('tr');
    const name = element('td', asset?.name || o.symbol);
    name.append(element('b', ' ' + side(o.action), o.action), element('small', o.day + ' · #' + o.request_id.slice(-6)));
    const status = unknown ? '결과 미확인' : cancelling ? '취소 요청 중' : o.remaining < o.qty ? '부분 체결' : '미체결';
    const badge = element('td', (external ? '외부 · ' : '') + status, unknown || cancelling ? 'warn' : '');
    const controls = element('td', '', 'processing');
    const buttons = element('div', '', 'inline');
    function add(action, label, qty) {
      const b = element('button', label);
      b.dataset.action = action;
      b.dataset.requestId = o.request_id;
      if (qty) b.dataset.qty = qty;
      buttons.append(b);
    }
    if (!unknown) {
      if (crossed) {
        if (o.remaining > 1) add('fill', '1주 체결', 1);
        add('fill', o.remaining === 1 ? '1주 체결' : '잔량 체결', o.remaining);
      } else buttons.append(element('small', '지정가 조건 미충족'));
      if (!external) {
        if (cancelling) add('confirm_cancel', '취소 확정');
        else add('request_cancel', '취소 요청');
      }
    } else buttons.append(element('small', '계좌 대조 필요'));
    controls.append(buttons);
    const limit = element('td', money(o.price));
    if (asset && asset.price !== o.price) limit.append(element('small', '현재 ' + money(asset.price)));
    row.append(name, badge, limit, element('td', o.remaining + ' / ' + o.qty + '주'), element('td', held), controls);
    return row;
  }));
}

function drawScenarios(s) {
  get('stop').hidden = !s.locked && !s.reason;
  get('stop-reason').textContent = s.reason || '대조가 끝난 뒤 모의투자를 다시 켜세요.';
  get('lock-label').textContent = s.locked ? '신규 주문 잠금' : '모의투자 중지';
  const costButton = document.querySelector('[data-action=costs]');
  const enabled = !!(s.fee_bps || s.tax_bps);
  get('policy').textContent = enabled ? '수수료 ' + pct(s.fee_bps) + ' · 매도세 ' + pct(s.tax_bps) : '거래비용 0원';
  costButton.setAttribute('aria-pressed', String(enabled));
  costButton.textContent = enabled ? '비용 끄기' : '수수료 0.1% · 매도세 0.2% 적용';
  get('recovery-note').textContent = s.locked ? s.reason + ' 계좌 대조 후 직접 재개하세요.'
    : '계좌 대조 후 거래는 꺼진 상태로 남습니다. 잔고와 주문을 확인한 뒤 직접 재개하세요.';
  get('events').replaceChildren(...s.events.map(e => {
    const item = document.createElement('li');
    item.append(element('time', localTime(e.timestamp)), element('span', e.message));
    return item;
  }));
}

function drawOrder() {
  const asset = state?.assets.find(a => a.symbol === get('symbol').value);
  const pending = state?.pending;
  const delayed = get('delayed').checked;
  const staged = get('staged').checked;
  const qty = get('qty').valueAsNumber;
  const valid = Number.isInteger(qty) && qty >= 1 && qty <= 10;
  const amount = asset && valid ? asset.price * qty : null;
  const locked = !asset || finished || sending || state.review || !!pending || state.locked;
  const canTrade = !locked && state.paper_enabled && valid;
  const open = state?.open_orders.filter(o => o.symbol === asset?.symbol) || [];
  const wait = open.some(o => o.owner === 'external' || o.status !== 'OPEN');
  const buy = wait ? 0 : asset?.buyable ?? 0;
  const sell = wait ? 0 : asset?.sellable ?? 0;
  get('price').textContent = asset ? money(asset.price) : '—';
  get('held').textContent = asset ? '보유 ' + asset.held + '주' : '보유 —';
  get('amount').textContent = amount === null ? '—' : money(amount);
  get('limits').textContent = asset ? '매수 가능 ' + buy + '주 · 매도 가능 ' + sell + '주 · ' + get('policy').textContent : '종목별 보유 상한 10주';
  get('symbol').disabled = get('qty').disabled = locked;
  for (const choice of document.querySelectorAll('[name=timing]')) choice.disabled = locked || !state.paper_enabled;
  get('timing').textContent = pending ? '예약 대기 중' : delayed ? '30초 후 한 번' : staged ? '지정가 · 직접 체결' : '즉시 체결';
  get('pending').hidden = !pending;
  document.querySelector('[data-action=cancel]').disabled = !pending || sending || finished;
  if (pending) {
    const due = new Date(pending.due_at);
    const side = pending.action === 'buy' ? '매수' : '매도';
    get('pending-order').textContent = (asset?.name || pending.symbol) + ' ' + pending.qty + '주 ' + side;
    get('due').textContent = Number.isNaN(+due) ? '예약 시각 확인 중' : clock.format(due).slice(5) + ' 예정 · 한국 시간';
  }
  get('more').disabled = locked || (valid && qty >= 10);
  get('less').disabled = locked || (valid && qty <= 1);
  const buyButton = document.querySelector('[data-action=buy]');
  const sellButton = document.querySelector('[data-action=sell]');
  buyButton.textContent = delayed ? '매수 예약' : staged ? '매수 접수' : '모의 매수';
  sellButton.textContent = delayed ? '매도 예약' : staged ? '매도 접수' : '모의 매도';
  buyButton.disabled = !canTrade || qty > buy;
  sellButton.disabled = !canTrade || qty > sell;
  const hint = get('order-note');
  hint.classList.toggle('error', !locked && (!valid || (qty > buy && qty > sell)));
  if (finished) hint.textContent = '앱이 종료되었습니다.';
  else if (!asset) hint.textContent = '로컬 앱을 연결해야 주문할 수 있습니다.';
  else if (sending) hint.textContent = '요청을 처리하고 있습니다.';
  else if (state.review) hint.textContent = '실전 준비 항목을 닫아 주세요.';
  else if (state.locked) hint.textContent = '계좌 대조가 필요합니다.';
  else if (pending) hint.textContent = '예약금 없이 대기하며 실행할 때 잔고와 한도를 확인합니다.';
  else if (!valid) hint.textContent = '1~10주 사이의 정수를 입력하세요.';
  else if (!state.paper_enabled) hint.textContent = '모의투자를 켜면 주문할 수 있습니다.';
  else if (wait) hint.textContent = '해당 종목의 외부 주문 또는 취소 요청을 먼저 처리하세요.';
  else if (qty > buy && qty > sell) hint.textContent = open.length ? '미체결 잔량과 주문 가능 수량을 확인하세요.' : '주문 가능 수량을 초과했습니다.';
  else if (delayed) hint.textContent = '예약 버튼을 누르면 30초 뒤 한 번만 주문합니다.';
  else if (staged) hint.textContent = '현재가로 접수 후 미체결 주문에서 직접 처리하세요.';
  else hint.textContent = '종목별 보유 상한 ' + asset.cap + '주 · 가상 체결';
}

function drawControls() {
  const blocked = !state || sending || finished;
  const readOnly = blocked || state.review || state.pending || state.locked;
  const trading = !readOnly && state.paper_enabled;
  for (const id of ['quote-price', 'cash-amount']) get(id).disabled = !!readOnly;
  for (const id of ['test-symbol', 'test-qty', 'test-side']) get(id).disabled = !trading;
  get('audit').disabled = blocked || !!state?.pending || !!state?.review;
  get('resume').disabled = !!readOnly || trading;
  const cash = get('cash-amount').valueAsNumber;
  const quote = get('quote-price').valueAsNumber;
  const qty = get('test-qty').valueAsNumber;
  const asset = state?.assets.find(a => a.symbol === get('test-symbol').value);
  get('test-hint').textContent = trading && asset ? '현재가 ' + money(asset.price) + ' · 1~10주' : '모의투자를 켜야 시험할 수 있습니다.';
  for (const b of document.querySelectorAll('[data-action]')) {
    switch (b.dataset.action) {
      case 'live': b.disabled = true; break;
      case 'cash':
        b.disabled = readOnly || !Number.isSafeInteger(cash) || !get('cash-amount').validity.valid
          || (b.dataset.sign === '-1' && cash > state.withdrawable);
        break;
      case 'quote':
        b.disabled = readOnly || !Number.isSafeInteger(quote) || !get('quote-price').validity.valid;
        break;
      case 'costs':
      case 'next_day': b.disabled = !!readOnly; break;
      case 'reconcile': b.disabled = get('audit').disabled; break;
      case 'external':
      case 'unknown':
        b.disabled = !trading || !asset || !Number.isInteger(qty) || qty < 1 || qty > 10;
        break;
      case 'fill':
      case 'request_cancel':
      case 'confirm_cancel': b.disabled = !trading; break;
      case 'buy':
      case 'sell':
      case 'cancel': break; // drawOrder also checks the selected asset and quantity.
      default: b.disabled = blocked;
    }
  }
}

function paint() {
  const active = !!state?.paper_enabled;
  const review = !!state?.review;
  const locked = sending || finished || !state;
  get('link').textContent = finished ? '앱 종료' : state?.tray ? '트레이 실행 중' : state ? '로컬 앱 연결됨' : '앱 미연결';
  get('link').classList.toggle('connected', !!state && !finished);
  get('paper-activity').textContent = finished ? '앱이 종료되었습니다.' : !state ? '모의 계좌 상태를 확인할 수 없습니다.'
    : state.locked ? '모의 계좌 신규 주문 잠금 중' : state.pending ? '모의 계좌에서 예약 주문 대기 중'
    : active ? '모의 계좌의 거래는 계속 켜져 있습니다.' : '모의 계좌 거래 꺼짐';
  get('compare-activity').textContent = get('paper-activity').textContent;
  get('lab-activity').textContent = get('paper-activity').textContent;
  get('shadow-activity').textContent = get('paper-activity').textContent;
  get('background').hidden = !state || finished;
  if (!active) get('immediate').checked = true;
  get('status').textContent = active ? '거래 켜짐' : '거래 꺼짐';
  get('review-label').textContent = review ? '준비 항목 닫기' : '준비 항목';
  get('paper').setAttribute('aria-checked', String(active));
  get('review').setAttribute('aria-expanded', String(review));
  get('paper').disabled = locked || review || (!active && state.locked);
  get('review').disabled = locked || active || (!review && state.locked);
  get('preflight').hidden = !review;
  if (review) get('reason').textContent = state.live_reason;
  if (state && state !== drawn) {
    drawAccount(state);
    drawn = state;
  }
  drawControls();
  drawOrder();
  document.dispatchEvent(new Event('argos:paper'));
}

async function request(action, fields = {}) {
  if (sending || finished || (!action && polling)) return;
  const requestController = new AbortController();
  const timeout = setTimeout(() => requestController.abort(), 6000);
  const opts = {headers:{'X-Argos-Session':token}, signal:requestController.signal};
  if (action) {
    // A user command can interrupt a background refresh. Never retry commands.
    polling?.abort();
    polling = null;
    const payload = {action, revision:state.revision, ...fields};
    if (action === 'buy' || action === 'sell') {
      payload.symbol = get('symbol').value;
      payload.qty = get('qty').valueAsNumber;
      if (get('delayed').checked) payload.delay = 30;
      if (get('staged').checked) payload.staged = true;
    }
    opts.method = 'POST';
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(payload);
    sending = true;
    paint();
  } else polling = requestController;
  try {
    const response = await fetch(action ? '/command' : '/state', opts);
    const body = await response.json();
    if (!action && polling !== requestController) return;
    const next = action ? body.state : body;
    if (!next || typeof next.revision !== 'number' || !Array.isArray(next.assets)) throw Error();
    const changed = state?.revision !== next.revision || state?.notice !== next.notice
      || state?.pending?.due_at !== next.pending?.due_at || state?.tray !== next.tray
      || state?.locked !== next.locked || state?.reason !== next.reason;
    if (changed || action) state = next;
    if (response.ok && action === 'cash') get('cash-amount').value = '';
    if (response.ok && action === 'quote') {
      get('quote-price').value = '';
      get('repricing').open = false;
    }
    if (!response.ok) note(body.error || '요청을 거부했습니다.', true);
    else if (body.demo) get('out-' + action).textContent = body.demo.summary;
    else if (next.exiting) {
      finished = true;
      note('앱을 종료했습니다. 이 창을 닫으세요.');
    } else if ((action || changed) && next.notice) {
      note(next.notice);
    } else if (next.pending && (action || changed)) {
      note('예약한 모의 주문을 기다리고 있습니다.');
    } else if ((action === 'buy' || action === 'sell') && get('staged').checked) {
      note('지정가 주문을 접수했습니다. 미체결 주문에서 직접 처리하세요.');
    } else if (action === 'buy' || action === 'sell') {
      const last = next.receipts.at(-1);
      note(last ? last.symbol + ' · ' + last.qty + '주 모의 ' + (action === 'buy' ? '매수' : '매도') + ' 체결 · ' + money(last.price * last.qty)
        : '모의 주문 결과를 확인하세요.');
    } else if (changed || action) {
      note(next.review ? '준비 항목 확인 중에는 모의 주문도 중지됩니다.' : next.paper_enabled
        ? '가상 계좌에서만 주문합니다. 모의투자를 끄면 신규 주문이 차단됩니다.'
        : next.storage === 'disk' ? '앱을 다시 열면 잔고와 체결 내역이 복원되고 거래는 꺼진 상태로 시작합니다.'
        : '거래가 꺼져 있습니다. 모의투자를 켜면 가상 자금으로 주문할 수 있습니다.');
    }
  } catch {
    if (!action && polling !== requestController) return;
    state = null;
    note('연결이 끊겼습니다. 마지막 표시값은 최신 잔고와 다를 수 있습니다. 주문을 재전송하지 않습니다.', true);
  } finally {
    clearTimeout(timeout);
    if (action) sending = false;
    if (polling === requestController) polling = null;
    paint();
  }
}

for (const [id, name] of Object.entries(names)) {
  const row = element('div', '', 'demo');
  const result = element('span', '실행 대기');
  result.id = 'out-' + id;
  result.setAttribute('aria-live', 'polite');
  const button = element('button', '예제 실행');
  button.dataset.action = id;
  button.disabled = true;
  button.setAttribute('aria-label', name + ' 예제 실행');
  row.append(element('b', name), result, button);
  get('demos').append(row);
}
const screens = document.querySelectorAll('.screens [aria-controls]');
function showClock() {
  const stamp = new Date();
  get('session-time').textContent = clock.format(stamp).replace(/-/g,'.') + ' KST';
  get('session-time').dateTime = stamp.toISOString();
}
showClock();
setInterval(showClock,1000);
for (const button of screens) {
  const target = get(button.getAttribute('aria-controls'));
  if (!target.querySelector('h1')) {
    target.append(element('h1',button.textContent),element('p','이 화면은 새 버전의 Argos.exe에서 열 수 있습니다.','ops-note'));
  }
  button.addEventListener('click', () => {
    for (const tab of screens) {
      tab.setAttribute('aria-pressed', String(tab === button));
      const view = get(tab.getAttribute('aria-controls'));
      view.hidden = tab !== button;
      if (!view.hidden) document.title = 'ARGOS · ' + view.querySelector('h1').textContent;
    }
    window.scrollTo(0,0);
    if (matchMedia('(max-width:1090px)').matches && document.activeElement === button) {
      target.setAttribute('tabindex','-1');
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'start'});
    }
  });
  button.addEventListener('keydown',event => {
    const index = [...screens].indexOf(button);
    const key = {ArrowUp:index-1,ArrowDown:index+1,ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:screens.length-1};
    if (event.altKey || event.ctrlKey || event.metaKey || !Object.hasOwn(key,event.key)) return;
    event.preventDefault();
    screens[(key[event.key]+screens.length)%screens.length].focus();
  });
}
get('qty').addEventListener('input', drawOrder);
get('symbol').addEventListener('change', () => {
  get('quote-price').value = '';
  get('repricing').open = false;
  drawControls();
  drawOrder();
});
for (const choice of document.querySelectorAll('[name=timing]')) choice.addEventListener('change', drawOrder);
for (const id of ['quote-price', 'cash-amount', 'test-qty', 'test-symbol']) get(id).addEventListener('input', drawControls);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && token !== 'offline' && location.protocol !== 'file:') request();
});
document.addEventListener('click', event => {
  const b = event.target.closest('button');
  if (!b || b.disabled) return;
  if (b.dataset.go) {
    const tab = get('show-' + b.dataset.go);
    tab.click();
    const view = get(tab.getAttribute('aria-controls'));
    view.setAttribute('tabindex','-1');
    view.focus({preventScroll:true});
    view.scrollIntoView({block:'start'});
    return;
  }
  if (b.dataset.view) {
    for (const tab of document.querySelectorAll('[data-view]')) {
      tab.setAttribute('aria-pressed', String(tab === b));
      get(tab.dataset.view).hidden = tab !== b;
    }
    return;
  }
  if (!state) return;
  if (b.id === 'less' || b.id === 'more') {
    const qty = get('qty');
    qty.value = qty.validity.valid && qty.value ? qty.valueAsNumber + (b.id === 'more' ? 1 : -1) : 1;
    drawOrder();
    return;
  }
  if (b.dataset.action === 'exit') {
    const warning = state.pending ? '대기 중인 예약 주문이 취소됩니다. ' : '';
    const question = state.storage === 'disk'
      ? '잔고와 내역을 저장한 상태로 앱을 종료할까요?' : '임시 모의 계좌를 초기화하고 앱을 종료할까요?';
    if (!confirm(warning + question)) return;
  }
  if (b.id === 'paper') request(state.paper_enabled ? 'off' : 'paper');
  else if (b.id === 'review') request(state.review ? 'off' : 'review');
  else if (b.id === 'audit') request('reconcile');
  else if (b.id === 'resume') request('paper');
  else if (b.dataset.action) {
    const action = b.dataset.action;
    const fields = {};
    if (action === 'cash') {
      fields.amount = get('cash-amount').valueAsNumber * Number(b.dataset.sign);
      if (!confirm('모의 계좌에서 ' + money(Math.abs(fields.amount)) + (fields.amount > 0 ? ' 입금' : ' 출금') + '을 기록할까요?')) return;
    } else if (action === 'quote') {
      fields.symbol = get('symbol').value;
      fields.price = get('quote-price').valueAsNumber;
    } else if (action === 'external' || action === 'unknown') {
      fields.symbol = get('test-symbol').value;
      fields.qty = get('test-qty').valueAsNumber;
      fields.side = get('test-side').value;
    } else if (action === 'costs') {
      fields.enabled = !state.fee_bps && !state.tax_bps;
    } else if (action === 'next_day') {
      if (!confirm(state.day + ' 거래를 마감하고 다음 평일로 이동할까요? 거래는 꺼지고 미체결 주문은 유지됩니다. 날짜는 되돌릴 수 없습니다.')) return;
    } else if (b.dataset.requestId) {
      fields.request_id = b.dataset.requestId;
      if (action === 'fill') fields.qty = Number(b.dataset.qty);
    }
    request(action, fields);
  }
});

async function showProfile() {
  const profile = get('paper-profile');
  try {
    const response = await fetch('/scope', {headers:{'X-Argos-Session':token}, signal:AbortSignal.timeout(6000)});
    if (!response.ok) throw new Error('profile');
    const {owner, account, environment, temporary, mock54} = await response.json();
    if (environment !== 'local-paper' || !owner || !account) throw new Error('profile');
    get('mock54-banner').hidden = mock54 !== true;
    get('session-lock').textContent = mock54 === true ? '브라우저 주문 잠금' : '외부 주문 잠금';
    get('mock54').dataset.mode = mock54 === true ? 'verification'
      : owner === 'local' && account === 'default' && temporary === false
        && (mock54 === undefined || mock54 === false) ? 'default' : 'unavailable';
    document.dispatchEvent(new CustomEvent('argos:mock54-scope'));
    profile.textContent = '로컬 모의 · 사용자 ' + owner + ' · 계좌 ' + account
      + (temporary ? ' · 임시 계좌' : '');
  } catch {
    profile.textContent = '모의 계좌 정보를 확인할 수 없습니다.';
  }
  get('dash-account').textContent = profile.textContent;
  profile.hidden = false;
}

if (token === 'offline' || location.protocol === 'file:') {
  paint();
  note('화면 단독 실행 중입니다. 모의투자를 사용하려면 Argos.exe를 실행하세요.');
} else {
  showProfile();
  request();
  setInterval(() => request(), 4000);
}
