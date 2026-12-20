'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {chartScale, proposal, rate, result, series, validReport, clockText, preset} = require('../lab.js');

test('Clock controls accumulate the three delays without changing the candle', () => {
  assert.match(clockText(preset('delay')), /10:00:02.*10:00:03.*10:00:04/);
  assert.match(clockText([960,40,21]), /10:00:00\.960.*10:00:01.*10:00:01\.021/);
  assert.deepEqual(preset('normal'), [0,0,0]);
  for (const values of [[-1,1,1], [1.5,0,0], [1,1,299998], [NaN,0,0]]) {
    assert.equal(clockText(values), '');
  }
  assert.equal(validReport({...fixture(), scenario:'delay'}), true);
});

function fixture() {
  const periods = {train:['2026-12-09'], validation:['2026-12-10'], test:['2026-12-11']};
  const seeds = [7, 19, 43];
  const training = seeds.map(seed => ({
    seed, epochs:12, transitions:6, risk_transitions:6, skipped:0, states:2, risk_states:3,
    elapsed_ms:42, model_id:'trade-' + seed, risk_id:'risk-' + seed
  }));
  const runs = [];
  for (const period of ['validation','test']) {
    const at = periods[period][0] + 'T10:00:00+09:00';
    for (const seed of seeds) {
      for (const strategy of ['H','B','E','D','A','C']) {
        runs.push({period, seed, strategy,
          metrics:{return_pct:0, mdd_pct:0, turnover_pct:0, sharpe:null, count:0, fees:0, taxes:0,
            profit:0, ai_cost:0, attempts:6, failures:0, failure_pct:0, p95_ms:0.12},
          curve:[{at, equity:10000000}, {at:at.replace('10:00','10:05'), equity:10000000}],
          trace:[{at, status:'held', intent:'keep', target_bps:null, approved_bps:null, qty:0}]});
      }
    }
  }
  return {run_id:'sample', source:'synthetic', llm:'fixture', scenario:'normal', initial_cash:10000000,
    gate:{promoted:false, criteria:[{name:'실자료', passed:false}], reasons:['합성 자료']},
    periods, seeds, training, runs};
}

test('Select six strategies by seed and period in chart order, including risk and buy-and-hold', () => {
  const report = fixture();
  assert.equal(validReport(report), true);
  const rows = series(report, 'validation', 19);
  assert.deepEqual(rows.map(row => row.strategy), ['A','B','C','D','H','E']);
  assert.ok(rows.every(row => row.period === 'validation' && row.seed === 19));
  assert.throws(() => series(report, 'train', 19));
  report.scenario = 'gap';
  assert.equal(validReport(report), true);
});

test('Missing or duplicated strategies and missing training metadata cannot masquerade as comparisons', () => {
  const report = fixture();
  report.runs[0].strategy = 'C';
  assert.equal(validReport(report), false);
  report.runs.pop();
  assert.equal(validReport(report), false);
  const other = fixture();
  other.training[1].risk_id = '';
  assert.equal(validReport(other), false);
  other.training[1].risk_id = 'restored';
  other.seeds[1] = other.seeds[0];
  assert.equal(validReport(other), false);
});

test('No overlapping time splits, out-of-window decisions or mismatched curve times', () => {
  const report = fixture();
  report.periods.train.push(report.periods.validation[0]);
  assert.equal(validReport(report), false);
  report.periods.train.pop();
  report.runs[0].curve[1].at = '2026-12-10T10:06:00+09:00';
  assert.equal(validReport(report), false);
  const other = fixture();
  other.runs[0].trace[0].at = '2026-12-11T10:00:00+09:00';
  assert.equal(validReport(other), false);
});

test('Reject promotion, non-fixture signals, billing and non-finite metrics in the offline view', () => {
  for (const change of [
    r => r.gate.promoted = true,
    r => r.llm = 'recorded',
    r => r.source = 'live',
    r => r.runs[0].metrics.ai_cost = 100,
    r => r.runs[0].metrics.sharpe = Infinity,
    r => r.runs[0].metrics.p95_ms = NaN,
    r => r.runs[0].metrics.failures = 7
  ]) {
    const report = fixture();
    change(report);
    assert.equal(validReport(report), false);
  }
  assert.equal(validReport(null), false);
});

test('Keep, target zero, missing input, and blocked proposals have different labels', () => {
  assert.equal(proposal({intent:'keep'}), '유지');
  assert.equal(proposal({intent:'target', target_bps:0}), '0%');
  assert.equal(proposal({intent:'target', target_bps:635}), '6.35%');
  assert.equal(proposal({intent:'missing'}), '제안 없음');
  assert.equal(result({status:'blocked', qty:2}), '차단');
  assert.equal(result({status:'filled', qty:2, side:'sell'}), '매도 2주');
  assert.equal(result({status:'unfilled', qty:2, side:'buy'}), '미체결');
});

test('A fill requires an explicit target, valid side, price and hard limits', () => {
  const report = fixture();
  const trade = {status:'filled', intent:'target', target_bps:1000, approved_bps:600,
    qty:2, price:30000, side:'buy'};
  const row = report.runs[0].trace[0];
  Object.assign(row, trade);
  assert.equal(validReport(report), true);
  for (const invalid of [{intent:'keep'}, {side:'hold'}, {qty:0}, {qty:11}, {price:0}, {approved_bps:1001}]) {
    Object.assign(row, trade, invalid);
    assert.equal(validReport(report), false);
  }
});

test('No-trade accounts draw a flat curve with a non-zero axis range and no fabricated number', () => {
  const report = fixture();
  const scale = chartScale(series(report, 'test', 7), report.initial_cash);
  assert.ok(scale.min < 0 && scale.max > 0 && scale.ticks.includes(0));
  assert.ok(scale.values.flat().every(x => x === 0));
  assert.equal(rate(null), '—');
  assert.equal(rate(0, true), '0.00%');
});

test('Shared axis includes positive and negative cumulative returns calculated against initial cash', () => {
  const report = fixture();
  const rows = series(report, 'test', 43);
  rows[0].curve[1].equity += 200000;
  rows[1].curve[1].equity -= 150000;
  const scale = chartScale(rows, report.initial_cash);
  assert.deepEqual(scale.values[0], [0,2]);
  assert.deepEqual(scale.values[1], [0,-1.5]);
  assert.ok(scale.min <= -1.5 && scale.max >= 2);
  assert.equal(rate(scale.values[0][1], true), '+2.00%');
});
