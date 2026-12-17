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
  for (const metric of ['cash', 'equity', 'reserved', 'available', 'profit', 'realized', 'fees']) {
    get(metric).textContent = money(s[metric]);
  }
  for (const metric of ['profit', 'realized']) profitStyle(get(metric), s[metric]);
  get('storage').textContent = s.storage === 'disk'
    ? '잔고와 체결 내역은 이 PC에 저장됩니다. 재시작 시 거래는 꺼집니다.'
    : '임시 계좌 · 앱 종료 시 거래 내역과 잔고가 초기화됩니다.';
  drawAllocation(s);

  const selector = get('symbol');
  const selected = selector.value;
  const options = s.assets.map(a => new Option(a.name + '　' + a.symbol, a.symbol));
  selector.replaceChildren(...options);
  if (s.pending) {
    selector.value = s.pending.symbol;
    get('qty').value = s.pending.qty;
    get('delayed').checked = false;
  } else if (s.assets.some(a => a.symbol === selected)) selector.value = selected;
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

  get('count').textContent = number(s.count) + '건';
  get('empty').hidden = !!s.count;
  get('empty').textContent = '주문이 체결되면 여기에 표시됩니다.';
  get('records').hidden = !s.count;
  get('fills').replaceChildren(...s.receipts.slice().reverse().map(r => {
    const row = document.createElement('tr');
    const asset = s.assets.find(a => a.symbol === r.symbol);
    const name = element('td', asset?.name || r.symbol);
    if (asset) name.append(element('small', r.symbol));
    const timestamp = new Date(r.timestamp);
    row.append(element('td', Number.isNaN(+timestamp) ? r.timestamp : clock.format(timestamp)), name,
      element('td', r.action === 'buy' ? '매수' : '매도', r.action),
      element('td', number(r.qty) + '주'), element('td', money(r.price)), element('td', money(r.qty * r.price)),
      element('td', money(r.fee)), element('td', number(r.held) + '주'));
    return row;
  }));
}

function drawOrder() {
  const asset = state?.assets.find(a => a.symbol === get('symbol').value);
  const pending = state?.pending;
  const delayed = get('delayed').checked;
  const qty = get('qty').valueAsNumber;
  const valid = Number.isInteger(qty) && qty >= 1 && qty <= 10;
  const amount = asset && valid ? asset.price * qty : null;
  const locked = !asset || finished || sending || state.review || !!pending;
  const canTrade = !locked && state.paper_enabled && valid;
  const buy = asset ? Math.max(0, Math.min(asset.cap - asset.held, Math.floor(state.available / asset.price))) : 0;
  const sell = asset?.sellable ?? 0;
  get('price').textContent = asset ? money(asset.price) : '—';
  get('held').textContent = asset ? '보유 ' + asset.held + '주' : '보유 —';
  get('amount').textContent = amount === null ? '—' : money(amount);
  get('limits').textContent = asset ? '매수 가능 ' + buy + '주 · 매도 가능 ' + sell + '주 · 비용 0원' : '종목별 보유 상한 10주 · 비용 0원';
  get('symbol').disabled = get('qty').disabled = locked;
  get('delayed').disabled = locked || !state.paper_enabled;
  get('timing').textContent = pending ? '예약 대기 중' : delayed ? '30초 후 한 번' : '고정가 즉시 체결';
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
  buyButton.textContent = delayed ? '매수 예약' : '모의 매수';
  sellButton.textContent = delayed ? '매도 예약' : '모의 매도';
  buyButton.disabled = !canTrade || qty > buy;
  sellButton.disabled = !canTrade || qty > sell;
  const hint = get('order-note');
  hint.classList.toggle('error', !locked && (!valid || (qty > buy && qty > sell)));
  if (finished) hint.textContent = '앱이 종료되었습니다.';
  else if (!asset) hint.textContent = '로컬 앱을 연결해야 주문할 수 있습니다.';
  else if (sending) hint.textContent = '요청을 처리하고 있습니다.';
  else if (state.review) hint.textContent = '실전 준비 항목을 닫아 주세요.';
  else if (pending) hint.textContent = '예약금 없이 대기하며 실행할 때 잔고와 한도를 확인합니다.';
  else if (!valid) hint.textContent = '1~10주 사이의 정수를 입력하세요.';
  else if (!state.paper_enabled) hint.textContent = '모의투자를 켜면 주문할 수 있습니다.';
  else if (qty > buy && qty > sell) hint.textContent = '주문 가능 수량을 초과했습니다.';
  else if (delayed) hint.textContent = '예약 버튼을 누르면 30초 뒤 한 번만 주문합니다.';
  else hint.textContent = '종목별 보유 상한 ' + asset.cap + '주 · 가상 체결';
}

function paint() {
  const active = !!state?.paper_enabled;
  const review = !!state?.review;
  const locked = sending || finished || !state;
  get('link').textContent = finished ? '앱 종료' : state?.tray ? '트레이 실행 중' : state ? '로컬 앱 연결됨' : '앱 미연결';
  get('link').classList.toggle('connected', !!state && !finished);
  get('background').hidden = !state || finished;
  if (!active) get('delayed').checked = false;
  get('status').textContent = active ? '거래 켜짐' : '거래 꺼짐';
  get('review-label').textContent = review ? '준비 항목 닫기' : '준비 항목';
  get('paper').setAttribute('aria-checked', String(active));
  get('review').setAttribute('aria-expanded', String(review));
  get('paper').disabled = locked || review;
  get('review').disabled = locked || active;
  get('preflight').hidden = !review;
  if (review) get('reason').textContent = state.live_reason;
  for (const b of document.querySelectorAll('[data-action]')) {
    b.disabled = locked || b.dataset.action === 'live';
  }
  if (state && state !== drawn) {
    drawAccount(state);
    drawn = state;
  }
  drawOrder();
}

async function request(action) {
  if (sending || finished || (!action && polling)) return;
  const requestController = new AbortController();
  const timeout = setTimeout(() => requestController.abort(), 6000);
  const opts = {headers:{'X-Argos-Session':token}, signal:requestController.signal};
  if (action) {
    // A user command can interrupt a background refresh. Never retry commands.
    polling?.abort();
    polling = null;
    const payload = {action, revision:state.revision};
    if (action === 'buy' || action === 'sell') {
      payload.symbol = get('symbol').value;
      payload.qty = get('qty').valueAsNumber;
      if (get('delayed').checked) payload.delay = 30;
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
      || state?.pending?.due_at !== next.pending?.due_at || state?.tray !== next.tray;
    if (changed || action) state = next;
    if (!response.ok) note(body.error || '요청을 거부했습니다.', true);
    else if (body.demo) get('out-' + action).textContent = body.demo.summary;
    else if (next.exiting) {
      finished = true;
      note('앱을 종료했습니다. 이 창을 닫으세요.');
    } else if ((action || changed) && next.notice) {
      note(next.notice);
    } else if (next.pending && (action || changed)) {
      note('예약한 모의 주문을 기다리고 있습니다.');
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
get('qty').addEventListener('input', drawOrder);
get('symbol').addEventListener('change', drawOrder);
get('delayed').addEventListener('change', drawOrder);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && token !== 'offline' && location.protocol !== 'file:') request();
});
document.addEventListener('click', event => {
  const b = event.target.closest('button');
  if (!b || b.disabled || !state) return;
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
  else if (b.dataset.action) request(b.dataset.action);
});

if (token === 'offline' || location.protocol === 'file:') {
  paint();
  note('화면 단독 실행 중입니다. 모의투자를 사용하려면 Argos.exe를 실행하세요.');
} else {
  request();
  setInterval(() => request(), 4000);
}
