'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {validReport, curvePath, filter, tally} = require('../shadow.js');

function fixture() {
  const day = '2026-12-11';
  const at = day + 'T10:00:00+09:00', end = day + 'T10:05:00+09:00';
  return {
    version:'shadow.v1', source:'synthetic', promoted:false, external_calls:0, run_id:'demo',
    input_fingerprint:'fixture', scenario:'delay', period:'test', seed:7, days:[day],
    initial_cash:10000000, fee_bps:10, tax_bps:20, universe:{'005930':'삼성전자'},
    accounts:[...'ABCDEF'].map(id => ({
      id, name:'전략 '+id, description:'모의 계좌',
      metrics:{profit:0,return_pct:0,mdd_pct:0,avg_ms:.1,p95_ms:.2,max_ms:.2,
        fees:0,taxes:0,count:0,ai_cost:0,sharpe:null},
      curve:[{at,equity:10000000},{at:end,equity:10000000}],
      funnel:{analyzed:1,candidates:1,ready:1,proposed:0,approved:0,submitted:0,filled:0},
      reasons:[{stage:'매매 판단', reason:'유지', count:1}],
      opportunities:[{
        decision_id:id+'1', at, symbol:'005930', stage:'매매 판단', reason:'유지',
        order_at:day+'T10:00:04+09:00', entry_at:day+'T10:00:04.000001+09:00',
        end_at:end, entry_price:100000, end_price:101000, fee:201, tax:202,
        net:597, return_pct:100*597/100100, unavailable:null
      }]
    }))
  };
}

test('Report accepts six isolated ledgers with a no-trade policy and undefined Sharpe', () => {
  const data = fixture();
  assert.equal(validReport(data),true);
  data.accounts[4].id = 'F';
  assert.equal(validReport(data),false);
  for (const change of [{promoted:true},{external_calls:1},{source:'live'},{days:[]}]) {
    assert.equal(validReport({...fixture(), ...change}),false);
  }
});

test('Funnel, buy fills and exclusive rejection counts must agree', () => {
  for (const fn of [
    a => a.funnel.approved++,
    a => a.funnel.candidates++,
    a => { a.reasons = []; },
    a => { a.funnel.proposed = a.funnel.approved = a.funnel.submitted = a.funnel.filled = 1; },
    a => a.opportunities.push(a.opportunities[0])
  ]) {
    const data = fixture();
    fn(data.accounts[0]);
    assert.equal(validReport(data),false);
  }
});

test('Entry must follow the order clock and use a separate cost-adjusted 5 minute mark', () => {
  const ref = fixture().accounts[0].opportunities[0];
  for (const change of [{entry_at:ref.order_at},{entry_at:ref.end_at},{entry_at:ref.at},
    {end_at:ref.at},{end_at:'2026-12-11T10:10:00+09:00'},{net:1000},{tax:null}]) {
    const data = fixture();
    Object.assign(data.accounts[0].opportunities[0],change);
    assert.equal(validReport(data),false);
  }
});

test('Unavailable rows must stay unpriced, never reported as break-even', () => {
  const data = fixture();
  const r = data.accounts[0].opportunities[0];
  Object.assign(r,{entry_at:null,entry_price:null,end_price:null,unavailable:'시세 누락',net:null,return_pct:null});
  assert.equal(validReport(data),true);
  r.net = r.return_pct = 0;
  assert.equal(validReport(data),false);
});

test('Symbol, stage and result filters intersect without totaling independent positions', () => {
  const rows = [
    {symbol:'005930',stage:'매매 판단',net:597}, {symbol:'005930',stage:'매매 판단',net:-2},
    {symbol:'005930',stage:'위험 심사',net:0}, {symbol:'000660',stage:'매매 판단',net:-12},
    {symbol:'000660',stage:'시세 준비',net:null,unavailable:'봉 누락'}
  ];
  assert.deepEqual(tally(rows),{gain:1,loss:2,flat:1,unavailable:1});
  assert.deepEqual(filter(rows,'005930','매매 판단','loss'),[rows[1]]);
  assert.deepEqual(filter(rows,'','','unavailable'),[rows[4]]);
  assert.deepEqual(filter(rows,'','위험 심사','gain'),[]);
  assert.deepEqual(tally([]),{gain:0,loss:0,flat:0,unavailable:0});
});

test('Sparklines preserve flat balances and never bridge missing prices', () => {
  const curve = fixture().accounts[0].curve;
  assert.equal(curvePath(curve,10000000,10000000),'M0.00 15.00 L84.00 15.00');
  curve[1].continuous = false;
  assert.equal(curvePath(curve,10000000,10000000),'M0.00 15.00 M84.00 15.00');
});
