'use strict';

// This view owns no ledger. Only the isolated gateway can change orders or the clock.
(() => {
  const symbols = ['005930','000660'];
  const scenarios = ['normal','lost_absent','lost_open','lost_partial'];
  const faults = {offline:'연결 단절', expired:'인증 만료', limited:'호출 제한', slow:'조회 지연', incomplete:'조회 누락'};
  const stages = {PENDING:'접수 대기', UNKNOWN:'접수 미확인', OPEN:'접수 완료', PARTIAL:'부분 체결',
    AMENDING:'정정 중', CANCELLING:'취소 중', FILLED:'체결 완료', CANCELLED:'취소 완료',
    REPLACED:'정정 완료', REJECTED:'미접수'};
  const kinds = {send:'전송', accepted:'접수', fill:'체결', duplicate:'중복 통지', cancelled:'취소',
    amended:'정정', rejected:'미접수', query:'조회', reconciled:'대조', lock:'중지', control:'제어'};
  const time = at => at === null ? '기록 없음' : 'T+' + at + '초';
  const int = (n, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max;
  const priceOK = n => int(n,1,1000000);
  const buyHold = amount => amount + Math.floor(amount / 1000);
  const text = value => typeof value === 'string' && !!value.trim();
  const flags = (obj, keys) => keys.every(key => typeof obj?.[key] === 'boolean');
  const symbolList = a => Array.isArray(a) && a.every(s => symbols.includes(s)) && a.length === new Set(a).size;

  function validOrder(o) {
    return text(o?.request_id) && symbols.includes(o.symbol) && ['BUY','SELL'].includes(o.side)
      && Object.hasOwn(stages,o.status) && int(o.qty,1,10) && priceOK(o.price)
      && int(o.remaining,0,o.qty) && int(o.filled,0,o.qty-o.remaining)
      && flags(o,['can_fill','can_cancel','can_amend']);
  }

  function validState(s) {
    return s?.environment === 'local-mock' && int(s.revision) && int(s.now)
      && (s.last_good === null || int(s.last_good,0,s.now))
      && flags(s,['enabled','can_enable','can_send','can_duplicate','query_pending','needs_reconcile'])
      && (s.fault === 'none' || Object.hasOwn(faults,s.fault))
      && ['cash','available','reserved','fees','taxes'].every(k => int(s[k]))
      && s.cash === s.available + s.reserved
      && symbols.every(k => text(s.quotes?.[k]?.name) && priceOK(s.quotes[k].price))
      && ['positions','sellable'].every(k => s[k] && Object.keys(s[k]).every(sym =>
        symbols.includes(sym) && int(s[k][sym],0,10)))
      && symbols.every(k => (s.sellable[k] || 0) <= (s.positions[k] || 0))
      && int(s.watch?.capacity,0,2)
      && ['symbols','risk','subscribed','required','missing'].every(k => symbolList(s.watch[k]))
      && (!s.can_send || (s.enabled && !s.needs_reconcile && s.fault === 'none' && !s.watch.missing.length))
      && Array.isArray(s.orders) && s.orders.every(validOrder)
      && new Set(s.orders.map(o => o.request_id)).size === s.orders.length
      && ['sent','fills','duplicates','queries'].every(k => int(s.counts?.[k]))
      && Array.isArray(s.history) && s.history.every(row => int(row?.at,0,s.now) && text(row.kind) && text(row.message));
  }

  function checkTicket(s, {symbol, qty, price, scenario}) {
    let hint = '';
    const valid = int(qty,1,10) && priceOK(price);
    if (!valid) hint = '수량은 1~10주, 지정가는 1~1,000,000원 사이의 정수로 입력하세요.';
    else if (!scenarios.includes(scenario)) hint = '접수 응답을 선택하세요.';
    else if (scenario === 'lost_partial' && qty < 2) hint = '부분 체결을 시험하려면 2주 이상 주문하세요.';
    else if (!s.watch.subscribed.includes(symbol)) hint = '시세 구독에서 이 종목을 추가하세요.';
    else if (!s.can_send) hint = s.enabled ? '이전 요청의 응답을 기다리고 있습니다.' : '상단에서 서버 상태를 확인하고 전송을 켜세요.';
    const pending = s.orders.filter(o => o.symbol === symbol && o.remaining);
    const exposure = (s.positions[symbol] || 0) + pending.reduce((sum,o) => sum + o.remaining,0);
    const value = price * qty;
    const buy = !hint && !pending.some(o => o.side === 'SELL') && qty + exposure <= 10
      && buyHold(value) <= s.available;
    const sell = !hint && !pending.some(o => o.side === 'BUY') && qty <= (s.sellable[symbol] || 0);
    if (!hint && pending.length) hint = '반대 방향 주문은 잔량이 체결되거나 취소된 뒤에 가능합니다.';
    if (!hint && !buy) hint = '종목당 10주 한도와 수수료를 포함한 주문 가능 금액을 확인하세요.';
    return {buy, sell, amount:valid ? qty * price : null, hint};
  }

  // Exchange fills are inbound notifications even after outbound requests stop.
  function orderAllowed(s, order, action, value) {
    if (action === 'fill') return order.can_fill && int(value,1,order.remaining);
    if (!s.can_send) return false;
    if (action === 'amend') return order.can_amend && priceOK(value) && value !== order.price
      && (order.side === 'SELL' || buyHold(value * order.remaining) - buyHold(order.price * order.remaining) <= s.available);
    return action === 'cancel' && order.can_cancel;
  }

  function guide(s) {
    if (s.watch.missing.length) return '필수 종목이 빠졌습니다. 구독 한도를 높이고 계좌를 대조하세요.';
    if (s.query_pending) return s.fault === 'slow' ? '조회 응답이 10초 지연됩니다. 가상 시계를 진행하세요.'
      : '대조 결과를 받으려면 가상 시계를 1초 진행하세요.';
    if (s.fault !== 'none') return '연결을 복구하고 계좌 대조를 요청하세요.';
    if (s.needs_reconcile) return '계좌 대조를 요청해 미확인 주문과 잔고를 확인하세요.';
    if (s.orders.some(o => ['AMENDING','CANCELLING','PENDING'].includes(o.status))) return '가상 시계를 진행해 접수·정정·취소 결과를 확인하세요.';
    if (!s.enabled && s.can_enable) return '상단에서 전송을 켜면 모의 주문을 보낼 수 있습니다.';
    if (s.orders.some(o => o.can_fill)) return '주문 처리에서 체결 수량을 입력해 부분 체결이나 전량 체결을 시험하세요.';
    return s.can_send ? '주문을 보내고 가상 시계를 1초 진행해 접수를 확인하세요.' : '서버 상태를 확인하세요.';
  }

  if (typeof module !== 'undefined') {
    module.exports = {validState, checkTicket, orderAllowed, guide};
    return;
  }

  const ui = id => get('broker-' + id);
  const offline = token === 'offline' || location.protocol === 'file:';
  let current = null;
  let busy = false;
  let polling = false;
  let serial = 0;

  function controls() {
    const blocked = busy || !current || finished;
    ui('refresh').disabled = offline || busy || finished;
    ui('send').disabled = blocked || (!current.enabled && !current.can_enable);
    for (const item of ui('content').querySelectorAll('input,button,select')) item.disabled = blocked;
    if (blocked) return;
    ui('recover').disabled = current.fault === 'none';
    ui('reconcile').disabled = current.query_pending || ['offline','expired','limited'].includes(current.fault);
    ui('duplicate').disabled = !current.can_duplicate;
    drawTicket();
    ui('list').querySelectorAll('article').forEach((row,i) => orderControls(row,current.orders[i]));
  }

  function form() {
    return {symbol:ui('symbol').value, qty:ui('qty').valueAsNumber, price:ui('price').valueAsNumber, scenario:ui('ack').value};
  }

  function drawTicket() {
    if (!current || busy) return;
    const ticket = form();
    const {buy, sell, amount, hint} = checkTicket(current, ticket);
    const quote = current.quotes[ticket.symbol];
    const sellable = current.sellable[ticket.symbol] || 0;
    ui('quote').textContent = '기준가 ' + money(quote.price) + ' · 매도 가능 ' + sellable + '주';
    ui('buy').disabled = !buy;
    ui('sell').disabled = !sell;
    ui('amount').textContent = amount === null ? '—' : money(amount);
    ui('hint').textContent = hint || '수수료 제외 · 주문당 최대 10주';
  }

  function drawBalances(s) {
    function metric(title, value, extra) {
      const item = element('div','');
      item.append(element('dt',title),element('dd',value),element('small',extra));
      return item;
    }
    ui('balances').replaceChildren(
      metric('현금',money(s.cash),'수수료 ' + money(s.fees)),
      metric('매수 예약',money(s.reserved),'매도세 ' + money(s.taxes)),
      metric('주문 가능',money(s.available),'보유 한도 10주 / 종목'),
      ...symbols.map(k => metric(s.quotes[k].name,(s.positions[k] || 0) + '주','매도 가능 ' + (s.sellable[k] || 0) + '주'))
    );
  }

  function drawWatch(s) {
    const watch = s.watch;
    for (const sym of symbols) {
      ui('watch-' + sym).checked = watch.symbols.includes(sym);
      ui('risk-' + sym).checked = watch.risk.includes(sym);
    }
    ui('capacity').value = watch.capacity;
    const names = list => list.map(k => s.quotes[k].name).join(', ') || '없음';
    ui('subscriptions').textContent = '구독 중 ' + names(watch.subscribed) + '  ·  필수 ' + names(watch.required)
      + '  ·  필수 누락 ' + names(watch.missing);
    ui('subscriptions').classList.toggle('warning', !!watch.missing.length);
  }

  function orderRow(o) {
    const row = element('article','');
    row.dataset.order = o.request_id;
    const title = element('div','','bar');
    const action = o.side === 'BUY' ? '매수' : '매도';
    title.append(element('b',current.quotes[o.symbol].name + ' ' + action + ' ' + o.qty + '주 · ' + money(o.price)),
      element('span',stages[o.status],'broker-badge'));
    row.append(title, element('p','요청 ' + o.request_id + (o.broker_id ? ' · 주문 ' + o.broker_id : '')
      + (o.parent_id ? ' · 원주문 ' + o.parent_id : ''),'broker-references'),
      element('small','체결 ' + o.filled + '주 · 잔량 ' + o.remaining + '주'));
    function input(parent, name, title, limit, value) {
      const label = element('label',title);
      const field = document.createElement('input');
      field.dataset.broker = name;
      Object.assign(field,{type:'number',inputMode:'numeric',min:1,max:limit,step:1,value,required:true});
      label.append(field);
      parent.append(label);
    }
    function button(parent, name, title) {
      const b = element('button',title);
      b.dataset.broker = name;
      parent.append(b);
    }
    if (o.can_fill) {
      const line = element('div','','inline');
      input(line,'qty','체결 수량 (주)',o.remaining,1);
      button(line,'fill','체결 수신 (+1초)');
      row.append(line);
    }
    if (o.can_amend || o.can_cancel) {
      const line = element('div','','inline');
      if (o.can_amend) {
        input(line,'price','정정가 (원)',1000000,o.price);
        button(line,'amend','가격 정정');
      }
      if (o.can_cancel) button(line,'cancel','잔량 취소');
      row.append(line);
    }
    row.addEventListener('input',() => orderControls(row,o));
    row.addEventListener('click',event => {
      const b = event.target.closest('button');
      if (b && !b.disabled) orderControls(row,o,b);
    });
    return row;
  }

  function orderControls(row, order, clicked) {
    if (busy || !current || !row.isConnected) return;
    for (const b of row.querySelectorAll('button')) {
      const action = b.dataset.broker;
      const field = action === 'fill' ? 'qty' : action === 'amend' ? 'price' : null;
      const value = field ? row.querySelector('[data-broker="' + field + '"]').valueAsNumber : null;
      b.disabled = !orderAllowed(current,order,action,value);
      if (clicked === b && !b.disabled) {
        const args = {request_id:order.request_id};
        if (field) args[field] = value;
        request(action,args);
        return;
      }
    }
  }

  function drawHistory(s) {
    const n = s.counts;
    ui('log-count').textContent = '전송 ' + n.sent + ' · 체결 ' + n.fills + ' · 중복 ' + n.duplicates + ' · 조회 ' + n.queries;
    if (!s.history.length) {
      ui('log').replaceChildren(element('p','아직 기록이 없습니다.','empty'));
      return;
    }
    const table = document.createElement('table');
    table.setAttribute('aria-label','가상 시각별 처리 이력 · 최신순');
    const header = table.createTHead().insertRow();
    for (const heading of ['가상 시각','구분','처리 내용']) header.append(element('th',heading));
    const body = table.createTBody();
    for (const record of s.history) {
      const row = body.insertRow();
      row.insertCell().textContent = time(record.at);
      row.insertCell().textContent = kinds[record.kind] || record.kind;
      const detail = row.insertCell();
      detail.dataset.label = '처리 내용';
      detail.textContent = record.message;
    }
    ui('log').replaceChildren(table);
    ui('log').scrollTop = 0;
  }

  function render(s) {
    current = s;
    const warning = s.fault !== 'none' || s.needs_reconcile || !!s.watch.missing.length;
    ui('send').setAttribute('aria-checked',String(s.enabled));
    ui('send').textContent = s.enabled ? '전송 켜짐' : '전송 꺼짐';
    ui('clock').textContent = time(s.now);
    ui('health').textContent = faults[s.fault] || (s.query_pending ? '계좌 조회 중' :
      s.needs_reconcile ? '대조 필요' : s.can_send ? '전송 가능' : s.enabled ? '응답 대기' : '전송 중지');
    ui('health').classList.toggle('warning',warning);
    ui('recovery').classList.toggle('warning',warning);
    ui('guide').textContent = guide(s);
    ui('last').textContent = (s.reason ? s.reason + ' · ' : '') + '마지막 정상 시각 ' + time(s.last_good);
    drawBalances(s);
    drawWatch(s);
    ui('list').replaceChildren(...(s.orders.length ? s.orders.map(orderRow) :
      [element('p','주문을 보내면 접수 상태와 체결 수량이 여기에 표시됩니다.','empty')]));
    drawHistory(s);
    ui('content').hidden = false;
  }

  async function request(action, args = {}, background = false) {
    if (offline || busy || finished || (action && !current)) return;
    // A foreground command supersedes a pending read without ever retrying a POST.
    const id = ++serial;
    let unchanged = false;
    if (background) polling = true;
    else {
      busy = true;
      controls();
    }
    const options = {headers:{'X-Argos-Session':token},cache:'no-store',signal:AbortSignal.timeout(8000)};
    if (action) {
      options.method = 'POST';
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify({action,revision:current.revision,...args});
    }
    try {
      const response = await fetch('/gateway',options);
      const data = await response.json();
      if (id !== serial) return;
      const conflict = response.status === 409;
      const next = conflict ? data.state : data;
      if ((!response.ok && !conflict) || !validState(next)) throw new Error('invalid gateway');
      if (!action && current?.revision === next.revision) {
        unchanged = true;
        if (!background) ui('status').textContent = '';
        return;
      }
      render(next);
      if (action === 'submit' && !conflict) ui('list').scrollTop = 0;
      ui('status').classList.toggle('error',conflict);
      ui('status').textContent = conflict ? data.error || '최신 상태를 확인하세요. 요청을 다시 보내지 않았습니다.' : '';
    } catch {
      if (id !== serial) return;
      current = null;
      ui('content').hidden = true;
      ui('send').setAttribute('aria-checked','false');
      ui('send').textContent = '전송 상태 미확인';
      ui('status').classList.add('error');
      ui('status').textContent = (action ? '처리 결과가 불확실합니다. 요청을 다시 보내지 않았습니다. '
        : '모의 서버 상태를 확인할 수 없습니다. ') + '상태를 새로고침한 뒤 주문 이력을 확인하세요.';
    } finally {
      if (background) polling = false;
      else busy = false;
      if (id === serial && (!background || !unchanged)) controls();
    }
  }

  function refresh() {
    if (!ui('view').hidden && !document.hidden) request();
  }
  if (offline) {
    ui('status').textContent = '화면 단독 실행 중입니다. 로컬 모의 주문을 시험하려면 Argos.exe를 실행하세요.';
    return;
  }
  for (const [code,label] of Object.entries(faults)) ui('fault').add(new Option(label,code));
  ui('refresh').addEventListener('click',refresh);
  ui('send').addEventListener('click',() => request(current.enabled ? 'pause' : 'enable'));
  ui('advance').addEventListener('click',() => request('advance',{seconds:Number(ui('seconds').value)}));
  ui('recover').addEventListener('click',() => request('reconnect'));
  ui('reconcile').addEventListener('click',() => request('reconcile'));
  ui('duplicate').addEventListener('click',() => request('duplicate'));
  ui('inject').addEventListener('click',() => request('fault',{code:ui('fault').value}));
  ui('apply').addEventListener('click',() => request('watch',{
    symbols:symbols.filter(k => ui('watch-' + k).checked),
    risk:symbols.filter(k => ui('risk-' + k).checked),
    capacity:Number(ui('capacity').value)
  }));
  ui('symbol').addEventListener('change',() => {
    ui('price').value = current.quotes[ui('symbol').value].price;
    drawTicket();
  });
  for (const id of ['qty','price','ack']) ui(id).addEventListener('input',drawTicket);
  for (const side of ['buy','sell']) ui(side).addEventListener('click',() => {
    const ticket = form();
    if (current && checkTicket(current,ticket)[side]) request('submit',{...ticket,side:side.toUpperCase()});
  });
  get('show-broker').addEventListener('click',refresh);
  document.addEventListener('visibilitychange',refresh);
  setInterval(() => {
    if (current && !polling && !document.hidden && !ui('view').hidden) request(null,{},true);
  },3000);
  controls();
})();
