'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {validState, checkTicket, orderAllowed, guide} = require('../broker.js');

const symbol = '005930', other = '000660';
const ticket = {symbol, qty:3, price:90000, scenario:'normal'};
function state() {
  return {
    environment:'local-mock', revision:1, now:2, last_good:1, enabled:true, can_enable:false, can_send:true,
    reason:'모의 서버', fault:'none', needs_reconcile:false, query_pending:false, can_duplicate:false,
    quotes:{[symbol]:{name:'삼성전자',price:90000}, [other]:{name:'SK하이닉스',price:200000}},
    cash:10000000, available:10000000, reserved:0, fees:0, taxes:0, positions:{}, sellable:{},
    orders:[], history:[{at:0,kind:'control',message:'로컬 모의 송신 시작'}],
    counts:{sent:0,fills:0,duplicates:0,queries:0},
    watch:{symbols:[symbol,other],risk:[],capacity:2,subscribed:[symbol,other],required:[],missing:[]}
  };
}

function partial() {
  return {request_id:'R0001',broker_id:'O1',parent_id:null,symbol,side:'BUY',price:90000,qty:3,
    status:'PARTIAL',remaining:2,filled:1,can_cancel:true,can_amend:true,can_fill:true};
}

test('Accept only the isolated mock gateway and consistent ledger, clock and lock fields', () => {
  assert.equal(validState(state()),true);
  for (const change of [
    {environment:'live'}, {revision:1.1}, {fault:'offline'}, {enabled:false},
    {reserved:1}, {sellable:{[symbol]:1}}, {last_good:3}, {watch:null}, {quotes:{}},
    {history:[{at:3,kind:'control',message:'future'}]}, {counts:{}}, {needs_reconcile:true}
  ]) assert.equal(validState({...state(),...change}),false);
});

test('Reject invalid or repeated request rows but accept a partially filled cancellation', () => {
  const s = state();
  const order = partial();
  s.orders = [order];
  assert.equal(validState(s),true);
  for (const change of [{qty:0},{symbol:'wrong'},{filled:2},{status:'other'},{can_fill:1}]) {
    assert.equal(validState({...s,orders:[{...order,...change}]}),false);
  }
  assert.equal(validState({...s,orders:[order,order]}),false);
  s.orders = [{...order,status:'CANCELLED',remaining:0,can_fill:false,can_cancel:false,can_amend:false}];
  assert.equal(validState(s),true);
});

test('Ticket validates integer limits and requires two shares for the lost partial fill scenario', () => {
  const s = state();
  assert.equal(checkTicket(s,ticket).amount,270000);
  for (const change of [{qty:0},{qty:11},{qty:NaN},{qty:1.5},{price:0},{price:0.1},{price:1000001},
    {scenario:'other'},{scenario:'lost_partial',qty:1}]) {
    const result = checkTicket(s,{...ticket,...change});
    assert.equal(result.buy || result.sell,false);
    assert.ok(result.hint);
  }
  assert.equal(checkTicket(s,{...ticket,scenario:'lost_partial',qty:2}).buy,true);
});

test('Buying consumes the floored 10 bps fee, including the delta on amendment', () => {
  const s = state();
  const near = {...ticket,qty:1,price:1999};
  s.available = 1999;
  assert.equal(checkTicket(s,near).buy,false);
  s.available++;
  assert.equal(checkTicket(s,near).buy,true);
  const order = partial();
  s.available = 2001;
  assert.equal(orderAllowed(s,order,'amend',91000),false);
  s.available++;
  assert.equal(orderAllowed(s,order,'amend',91000),true);
  assert.equal(orderAllowed(s,order,'amend',90000),false);
});

test('Holding caps include unfilled buys and opposite orders block the same instrument only', () => {
  const s = state();
  s.positions[symbol] = s.sellable[symbol] = 6;
  s.orders = [partial()];
  assert.equal(checkTicket(s,ticket).buy,false);
  assert.equal(checkTicket(s,{...ticket,qty:2}).buy,true);
  assert.equal(checkTicket(s,ticket).sell,false);
  assert.equal(checkTicket(s,{...ticket,symbol:other}).buy,true);
  s.orders[0].side = 'SELL';
  s.sellable[symbol] = 2;
  assert.equal(checkTicket(s,{...ticket,qty:2}).buy,false);
  assert.equal(checkTicket(s,ticket).sell,false);
  assert.equal(checkTicket(s,{...ticket,qty:2}).sell,true);
});

test('Pausing stops requests while late inbound partial fills stay within the unfilled quantity', () => {
  const s = {...state(),enabled:false,can_send:false,can_enable:true};
  const order = partial();
  assert.equal(checkTicket(s,ticket).buy,false);
  assert.equal(orderAllowed(s,order,'cancel'),false);
  assert.equal(orderAllowed(s,order,'amend',88000),false);
  assert.equal(orderAllowed(s,order,'fill',2),true);
  for (const n of [0,-1,3,1.5,NaN]) assert.equal(orderAllowed(s,order,'fill',n),false);
  assert.equal(orderAllowed(s,{...order,can_fill:false},'fill',1),false);
});

test('Coverage limits gate trading, recovery guidance follows the simulated query lifecycle', () => {
  const s = state();
  s.watch.subscribed = [other];
  assert.equal(checkTicket(s,ticket).buy,false);
  s.watch.missing = [symbol];
  assert.equal(validState(s),false);
  assert.match(guide(s),/구독 한도/);
  s.watch.missing = [];
  s.can_send = false;
  s.fault = 'offline';
  assert.match(guide(s),/연결을 복구/);
  s.query_pending = true;
  s.fault = 'slow';
  assert.match(guide(s),/10초/);
  s.fault = 'none';
  assert.match(guide(s),/1초/);
  s.query_pending = false;
  s.needs_reconcile = true;
  assert.match(guide(s),/계좌 대조/);
});
