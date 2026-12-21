'use strict';

// Research is read-only with respect to accounts and orders. The UI never receives a provider key.
(() => {
  const kinds = {second:['초',3600],minute:['분',60],tick:['틱',100000],volume:['주',1e9],
    value:['원 · 거래대금',1e12],range:['원 · 가격 범위',1e8]};
  const sources = {demo:'합성',kiwoom:'키움 모의',import:'파일'};
  const models = {rule:'규칙 기반',replay:'응답 재생',jev:'Jev'};
  const activity = {demo:'예제 생성',import:'파일 검사와 반입',stream:'모의 시세 수집',folder:'저장 위치 선택',
    backup:'증분 백업',verify:'무결성 검사',analyze:'모의 실험',jev_key:'키 등록',prune:'만료 자료 정리'};
  const observation = {
    window:['관찰 범위 (봉)',3,2,500],context_s:['보조 시간봉 (초)',30,0,3600],
    decision_s:['판단 간격 (초)',5,1,3600],horizon_s:['예측 평가 간격 (초)',20,1,86400],
    min_hold_s:['최소 보유 (초)',10,0,86400],cooldown_s:['재진입 대기 (초)',5,0,86400]
  };
  const execution = {
    qty:['1회 수량 (주)',10,1,10000],capital:['연구 원금 (원)',10000000,1000,1e12],
    cost_bps:['왕복 비용 (bp)',20,0,1000],latency_ms:['지연 (ms)',300,0,60000],
    max_age_ms:['호가 유효 시간 (ms)',3000,100,60000]
  };
  const controls = {...observation,...execution};
  const defaults = {bar:'second',size:5,...Object.fromEntries(Object.entries(controls).map(([k,v]) => [k,v[1]]))};
  const policy = {max_gb:[1,5000],free_gb:[1,1000],book_days:[1,3650],tick_days:[1,3650],bar_days:[1,3650]};
  const choices = {levels:[1,5,10],sample_ms:[0,100,500,1000],codec:['zstd','none'],on_full:['stop','warn','oldest']};
  const onFull = {stop:'중지',warn:'사전 경고 후 중지',oldest:'오래된 자료부터 자동 정리'};
  const autoConfirm = '새 시세 저장 중 한도나 최소 여유 공간에 닿으면 가장 오래된 미보호 기록부터 자동 삭제합니다. 보관일이 남은 기록도 정리됩니다. 실험 입력과 백업은 유지합니다.';
  const needsConfirm = (s,settings) => settings?.on_full === 'oldest' && s.settings.on_full !== 'oldest';
  const text = v => typeof v === 'string' && !!v.trim();
  const int = (v,min=0,max=Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(v) && v >= min && v <= max;
  const pick = (v,keys) => Object.fromEntries(Object.keys(keys).map(k => [k,v[k]]));
  const unique = (list,max) => Array.isArray(list) && list.length > 0 && list.length <= max && new Set(list).size === list.length;
  const symbol = v => text(v) && /^\d{6}$/.test(v);
  const codes = raw => raw.trim().split(/[\s,]+/).filter(Boolean);
  const group = b => [b.source,b.symbol,b.levels,b.sample_ms].join('/');
  const sampling = b => fmt(b.levels,'단계') + ' · ' + (b.sample_ms ? fmt(b.sample_ms,'ms') : '모든 변경');
  const groupName = b => b.symbol + ' · ' + sources[b.source] + ' · ' + sampling(b);
  function batchIssue(items) {
    if (!items.length) return '원본을 선택하세요.';
    if (items.some(b => b.pruned)) return '일부 정리된 원본은 분석할 수 없습니다.';
    if (items.reduce((n,b) => n + b.ticks + b.books,0) > 300000) return '한 번에 체결과 호가를 합쳐 최대 30만 건까지 분석할 수 있습니다.';
    const sorted = [...items].sort((a,b) => a.start - b.start);
    if (sorted.some((b,i) => i && b.start <= sorted[i-1].end)) return '수신 구간이 겹칩니다. 같은 시간대의 원본은 하나만 선택하세요.';
    return '';
  }
  const nameOK = v => text(v) && v.length <= 32;
  function validConfig(c) {
    return !!c && Object.hasOwn(kinds,c.bar) && int(c.size,1,kinds[c.bar][1])
      && Object.entries(controls).every(([k,[,,min,max]]) => int(c[k],min,max));
  }
  function validSettings(s) {
    return !!s && Object.entries(policy).every(([k,r]) => int(s[k],...r))
      && Object.entries(choices).every(([k,vs]) => vs.includes(s[k]));
  }
  function validState(s) {
    return s?.order_enabled === false && int(s.revision) && typeof s.busy === 'boolean'
      && validSettings(s.settings) && int(s.storage?.bytes) && int(s.storage.free) && int(s.storage.expired_bytes)
      && Array.isArray(s.symbols) && s.symbols.every(symbol)
      && Array.isArray(s.batches) && s.batches.every(b => text(b?.id) && symbol(b.symbol) && text(b.day)
        && Object.hasOwn(sources,b.source) && typeof b.pinned === 'boolean')
      && Array.isArray(s.presets) && s.presets.every(p => text(p?.id) && text(p.name) && validConfig(p.config))
      && Array.isArray(s.runs) && s.runs.every(r => text(r?.id) && symbol(r.symbol) && Object.hasOwn(models,r.model))
      && (!s.result || (text(s.result.run_id) && validConfig(s.result.config) && Object.hasOwn(models,s.result.model)
        && symbol(s.result.symbol) && Array.isArray(s.result.comparison) && Array.isArray(s.result.bars)
        && !!s.result.summary && !!s.result.profile && s.result.order_enabled !== true));
  }
  function replay(raw) {
    if (!text(raw) || new TextEncoder().encode(raw).length > 200000) return null;
    try {
      const rows = JSON.parse(raw);
      if (!Array.isArray(rows) || !rows.length || rows.length > 1000 || !rows.every(r => int(r?.ts,1) && int(r.latency_ms,0,60000)
        && ['BUY','SELL','HOLD'].includes(r.action) && Object.keys(r).length === 3)) return null;
      return unique(rows.map(r => r.ts),1000) ? raw : null;
    } catch { return null; }
  }
  function command(s,action,p={}) {
    if (!validState(s) || !p || s.busy !== (action === 'stop')) return null;
    const head = {action,revision:s.revision};
    const {ids,confirmed,config,model,run_id} = p;
    switch (action) {
      case 'demo': case 'backup': case 'verify': return head;
      case 'stop': return s.active === 'stream' ? head : null;
      case 'folder': return s.storage.can_choose === true ? head : null;
      case 'jev_key': return s.can_key === true ? head : null;
      case 'jev_delete': return s.jevenabled === true && confirmed === true ? {...head,confirmed} : null;
      case 'stream': return s.enabled === true && confirmed === true && unique(p.symbols,20)
        && p.symbols.every(symbol) && int(p.seconds,10,23400) ? {...head,symbols:p.symbols,seconds:p.seconds,confirmed} : null;
      case 'settings': return validSettings(p.settings) && (!needsConfirm(s,p.settings) || confirmed === true)
        ? {...head,settings:pick(p.settings,{...policy,...choices})} : null;
      case 'import': return text(p.text) && new TextEncoder().encode(p.text).length <= 4 * 1024 * 1024 ? {...head,text:p.text} : null;
      case 'prune': return s.storage.expired_bytes > 0 && confirmed === true ? {...head,confirmed} : null;
      case 'show': return s.runs.some(r => r.id === run_id) ? {...head,run_id} : null;
      case 'save_recipe': return !!s.result && s.result.run_id === run_id && nameOK(p.name) ? {...head,run_id,name:p.name} : null;
      case 'pin':
      case 'analyze': {
        if (!unique(ids,120)) return null;
        const batches = s.batches.filter(b => ids.includes(b.id));
        if (batches.length !== ids.length || !batches.every(b => group(b) === group(batches[0]))) return null;
        if (action === 'pin') return typeof p.pinned === 'boolean' ? {...head,ids,pinned:p.pinned} : null;
        if (batchIssue(batches) || !validConfig(config) || !Object.hasOwn(models,model)) return null;
        if (model === 'jev' && (s.jevenabled !== true || confirmed !== true)) return null;
        const answers = model === 'replay' ? replay(p.answers) : '';
        return answers === null ? null : {...head,ids,config:pick(config,defaults),model,answers,confirmed:model === 'jev'};
      }
      default: return null;
    }
  }
  const fmt = (v,unit='') => Number.isFinite(v)
    ? v.toLocaleString('ko-KR',{maximumFractionDigits:Math.abs(v)<1 ? 6 : 3}) + unit : '—';
  function bytes(n) {
    if (!Number.isFinite(n) || n < 0) return '—';
    const i = n ? Math.max(0,Math.min(4,Math.floor(Math.log10(n)/3))) : 0;
    return fmt(+(n / 1000 ** i).toFixed(2),' ' + ['B','KB','MB','GB','TB'][i]);
  }
  if (typeof module !== 'undefined') {
    module.exports = {validState,command,validConfig,defaults,bytes,kinds,codes,replay};
    return;
  }

  const ui = id => get('dp-' + id);
  if (!ui('work') || token === 'offline' || location.protocol === 'file:') return;
  const set = (id,value) => { ui(id).textContent = value; };
  const val = id => ui(id).value.trim();
  const click = (id,fn) => ui(id).addEventListener('click',fn);
  const change = (id,fn) => ui(id).addEventListener('change',fn);
  const enable = (id,on) => { ui(id).disabled = !on; };
  const stamp = t => t && Number.isFinite(+new Date(t)) ? clock.format(new Date(t)).slice(5) : '—';
  const currentView = get('depth-view');
  let current = null, pending = null, timer = null;
  let selected = new Set();
  const rows = () => current.batches.filter(b => group(b) === val('source'));
  const picked = () => rows().filter(b => selected.has(b.id));
  const options = (id,items,empty) => {
    const previous = val(id);
    const select = ui(id);
    select.replaceChildren();
    if (!items.length || id === 'presets') select.add(new Option(empty,''));
    for (const [key,label] of items) select.add(new Option(label,key));
    if (items.some(([key]) => key === previous)) select.value = previous;
    select.disabled = !items.length;
  };
  function fail(message) {
    set('error',message);
    if (message) ui('error').focus();
  }
  function metrics(id,items) {
    ui(id).replaceChildren(...items.map(([label,value]) => {
      const div = element('div','');
      div.append(element('dt',label),element('dd',value));
      return div;
    }));
  }
  function empty(id,n,label) {
    const tr = element('tr','');
    const td = element('td',label,'placeholder');
    td.colSpan = n;
    tr.append(td);
    ui(id).replaceChildren(tr);
  }
  function toggle(ids,selectedId,button,panel) {
    for (const id of ids) {
      ui(button(id)).setAttribute('aria-pressed',String(id === selectedId));
      ui(panel(id)).hidden = id !== selectedId;
    }
  }
  const tabs = ['archive','storage','study','result'];
  const methods = ['demo','stream','import'];
  function tab(id) {
    toggle(tabs,id,k => 'tab-' + k,k => k);
    if (id !== 'study') ui('jev-consent').checked = false;
    if (id !== 'archive') ui('consent').checked = false;
    permissions();
    if (currentView.getBoundingClientRect().top < 0) currentView.scrollIntoView();
  }
  function makeFields(id,schema) {
    for (const [key,[label,,min,max]] of Object.entries(schema)) {
      const parent = element('label',label,'dp-field');
      const input = document.createElement('input');
      Object.assign(input,{type:'number',step:'1',min,max,id:'dp-' + key});
      parent.append(input);
      ui(id).append(parent);
    }
  }
  function unit() {
    const [name,max] = kinds[val('bar')];
    set('size-unit','봉 간격 (' + name + ')');
    ui('size').max = max;
  }
  const setForm = (value,keys) => {
    for (const key of Object.keys(keys)) ui(key).value = value[key];
  };
  function preset(config) {
    setForm(config,defaults);
    unit();
    ui('jev-consent').checked = false;
    permissions();
  }
  function numbers(keys) {
    return Object.fromEntries(Object.keys(keys).map(key => [key,val(key) ? Number(val(key)) : NaN]));
  }
  const settings = () => ({...numbers({...policy,levels:0,sample_ms:0}),codec:val('codec'),on_full:val('on_full')});
  const experiment = () => ({config:{...numbers({...controls,size:0}),bar:val('bar')},ids:[...selected],
    model:val('model'),answers:val('answers'),confirmed:ui('jev-consent').checked});
  const stream = () => ({symbols:codes(val('symbols')),seconds:ui('seconds').valueAsNumber,confirmed:ui('consent').checked});
  function permissions() {
    if (!current) return;
    const model = val('model');
    ui('replay-form').hidden = model !== 'replay';
    ui('jev-form').hidden = model !== 'jev';
    enable('jev-consent',current.jevenabled === true);
    enable('stream',command(current,'stream',stream()));
    enable('consent',current.enabled === true);
    const ok = command(current,'analyze',experiment());
    enable('analyze',ok);
    set('analyze-note',ok ? '' : batchIssue(picked()) || (!validConfig(experiment().config)
      ? '설정 범위를 확인하세요.' : model === 'jev' ? '키 등록과 이번 실행 동의가 필요합니다.'
        : model === 'replay' ? '재생할 응답 배열을 확인하세요.' : ''));
    enable('save',!!current.result && nameOK(val('name')));
  }
  function selection() {
    const chosen = picked();
    const n = chosen.length;
    const total = rows().length;
    ui('all').checked = n > 0 && n === Math.min(total,120);
    ui('all').indeterminate = n > 0 && !ui('all').checked;
    enable('all',total > 0);
    set('selected',fmt(n) + '개 선택' + (total > 120 ? ' · 최대 120개' : ''));
    for (const input of ui('batches').querySelectorAll('input')) {
      input.checked = selected.has(input.value);
      input.disabled = !input.checked && n >= 120;
    }
    enable('pin',chosen.some(b => !b.pinned));
    enable('unpin',chosen.some(b => b.pinned));
    const issue = batchIssue(chosen);
    enable('go-study',!issue);
    set('selection-error',n > 0 ? issue : '');
    const days = [...new Set(chosen.map(b => b.day))].sort();
    const sum = k => chosen.reduce((a,b) => a+b[k],0);
    metrics('data',n ? [['출처와 종목',groupName(chosen[0])],['선택 기간',days[0] + (days.length > 1 ? ' ~ ' + days.at(-1) : '')],
      ['원본 / 거래일',fmt(n,'개') + ' / ' + fmt(days.length,'일')],['체결 / 호가',fmt(sum('ticks')) + ' / ' + fmt(sum('books'))]]
      : [['원본','수집·기록에서 선택하세요.']]);
    ui('jev-consent').checked = false;
    permissions();
  }
  function batches(selectGroup) {
    const all = rows();
    selected = new Set((selectGroup ? all.slice(0,120) : all.filter(b => selected.has(b.id))).map(b => b.id));
    ui('batches').replaceChildren();
    if (!all.length) empty('batches',10,'저장한 원본이 없습니다. 합성 예제로 시작해 보세요.');
    for (const b of all) {
      const tr = element('tr','');
      const checkbox = document.createElement('input');
      Object.assign(checkbox,{type:'checkbox',value:b.id});
      checkbox.setAttribute('aria-label',b.day + ' ' + groupName(b) + ' ' + stamp(b.created_at) + ' 선택');
      const td = element('td','');
      td.append(checkbox);
      tr.append(td);
      const protection = [b.pinned && '수동',b.protected && '실험'].filter(Boolean).join(' · ') || '—';
      const time = stamp(b.start).slice(-8) + ' ~ ' + stamp(b.end).slice(-8);
      for (const value of [b.day + ' · ' + time,sources[b.source],b.symbol,fmt(b.ticks),fmt(b.books),sampling(b),
        bytes(b.bytes),protection,b.pruned ? '일부 정리됨' : '보관 중']) {
        tr.append(element('td',value));
      }
      tr.title = '생성 시각 ' + stamp(b.created_at) + ' KST';
      ui('batches').append(tr);
    }
    selection();
  }
  function storage(s) {
    const {levels,sample_ms,max_gb,free_gb} = s.settings;
    const {path,free,expired_bytes,count,can_choose} = s.storage;
    const used = s.storage.bytes + (s.storage.backup_bytes || 0);
    setForm(s.settings,{...policy,...choices});
    ui('auto-note').hidden = s.settings.on_full !== 'oldest';
    set('method',levels + '단계 · ' + (sample_ms ? sample_ms + 'ms' : '모든 변경'));
    set('used',bytes(used));
    set('budget','/ ' + fmt(max_gb,' GB'));
    ui('meter').max = max_gb * 1e9;
    ui('meter').value = used;
    ui('meter').classList.toggle('dp-high',!!s.storage.warning);
    const warning = s.storage.warning ? '저장 한도와 디스크 여유 공간을 확인하세요. 한도 도달 시 ' + onFull[s.settings.on_full] : '';
    set('capacity',warning);
    set('warning',warning);
    metrics('quota',[['원본·봉 / 백업',bytes(s.storage.bytes) + ' / ' + bytes(s.storage.backup_bytes)],
      ['디스크 여유',bytes(free)],['남겨 둘 공간',fmt(free_gb,' GB')],['만료 자료',bytes(expired_bytes)],
      ['한도 도달 시',onFull[s.settings.on_full]]]);
    set('expired',bytes(expired_bytes));
    set('path',path);
    metrics('disk',[['합계 / 한도',bytes(used) + ' / ' + fmt(max_gb,' GB')],
      ['원본과 봉',bytes(s.storage.bytes)],['백업 사용량',bytes(s.storage.backup_bytes)],
      ['디스크 여유',bytes(free)],['저장 항목',fmt(count,'개')],
      ['위치 변경',can_choose ? '새 자료 저장 전 가능' : '현재 위치 사용'],['백업 위치','저장소의 backup 폴더']]);
    metrics('cleanup',[['삭제한 기록',fmt(s.storage.auto_removed,'개')],['확보한 용량',bytes(s.storage.auto_bytes)],
      ['마지막 자동 정리',s.storage.last_cleanup ? stamp(s.storage.last_cleanup) + ' KST' : '이력 없음']]);
    enable('prune',expired_bytes > 0);
    enable('folder',can_choose === true);
  }
  function svg(tag,attrs,label) {
    const node = document.createElementNS('http://www.w3.org/2000/svg',tag);
    for (const [k,v] of Object.entries(attrs)) node.setAttribute(k,String(v));
    if (label !== undefined) node.textContent = label;
    return node;
  }
  function chart(bars) {
    const root = ui('chart');
    root.replaceChildren();
    ui('chart-caption').replaceChildren();
    if (!bars.length) { root.textContent = '마감한 봉이 없습니다.'; return; }
    const plot = svg('svg',{viewBox:'0 0 480 215',role:'img','aria-label':'최근 ' + bars.length + '개 봉의 가격과 거래량'});
    const high = Math.max(...bars.map(b => b.high));
    const low = Math.min(...bars.map(b => b.low));
    const maxV = Math.max(1,...bars.map(b => b.volume));
    const sy = p => high === low ? 83 : 12 + (high - p)/(high - low)*142;
    const step = 400/bars.length;
    const w = Math.min(15,step*.65);
    for (const ratio of (high === low ? [0] : [1,.5,0])) {
      const p = low + (high-low)*ratio;
      plot.append(svg('line',{x1:0,x2:401,y1:sy(p),y2:sy(p),stroke:'#e8edf3'}),
        svg('text',{x:477,y:sy(p)+4,'text-anchor':'end','font-size':12,fill:'#526781'},fmt(p)));
    }
    bars.forEach((b,i) => {
      const x = (i+.5)*step;
      const color = b.open < b.close ? '#c43f55' : b.open > b.close ? '#316cc8' : '#657690';
      const h = b.volume / maxV * 40;
      const mark = svg('g',{fill:color});
      mark.append(svg('title',{},stamp(b.end) + ' KST · 시 ' + fmt(b.open) + ' 고 ' + fmt(b.high) + ' 저 ' + fmt(b.low)
        + ' 종 ' + fmt(b.close) + ' · ' + fmt(b.volume,'주') + ' · ' + fmt(b.ticks,'틱')),
        svg('line',{x1:x,x2:x,y1:sy(b.high),y2:sy(b.low),stroke:color,'stroke-width':1.4}),
        svg('rect',{x:x-w/2,y:sy(Math.max(b.open,b.close)),width:w,height:Math.max(1,Math.abs(sy(b.open)-sy(b.close)))}),
        svg('rect',{x:x-w/2,y:211-h,width:w,height:h,opacity:.55}));
      plot.append(mark);
    });
    plot.append(svg('text',{x:477,y:210,'font-size':12,'text-anchor':'end',fill:'#526781'},'거래량'));
    root.append(plot);
    ui('chart-caption').append(element('span',stamp(bars[0].start)),element('span',stamp(bars.at(-1).end) + ' KST'));
  }
  function ladder(f) {
    const {asks=[],bids=[],volume_profile=[]} = f;
    const limit = Math.max(1,...asks.concat(bids).map(x => x[1]));
    const peak = Math.max(1,...volume_profile.map(x => x.volume));
    const meter = (max,value) => {
      const progress = document.createElement('progress');
      Object.assign(progress,{max,value});
      progress.setAttribute('aria-hidden','true');
      return progress;
    };
    const level = (price,qty,ask) => {
      const row = element('div','','dp-level ' + (ask ? 'dp-ask' : 'dp-bid'));
      row.append(meter(limit,qty),element('span',ask ? fmt(qty) : ''),element('b',fmt(price)),element('span',ask ? '' : fmt(qty)));
      return row;
    };
    const header = element('div','','dp-level ops-sub');
    header.append(element('span','매도 잔량'),element('b','호가 (원)'),element('span','매수 잔량'));
    ui('ladder').replaceChildren(header,...[...asks].reverse().map(a => level(...a,true)),...bids.map(b => level(...b,false)));
    if (!asks.length && !bids.length) set('ladder','사용 가능한 호가가 없습니다.');
    ui('volume').replaceChildren(...volume_profile.map(({price,volume}) => {
      const row = element('div','','dp-level dp-amount');
      row.append(element('span',fmt(price,'원')),meter(peak,volume),element('span',fmt(volume,'주')));
      return row;
    }));
    if (!volume_profile.length) set('volume','사용 가능한 가격대가 없습니다.');
  }
  function report(r) {
    ui('empty').hidden = !!r;
    ui('report').hidden = !r;
    if (!r) { ui('output').value = ''; return; }
    const {config:c,profile:p,summary:v,bars} = r;
    const f = r.features || {};
    const pct = n => fmt(n,'%');
    const bp = n => fmt(n,' bp');
    const won = n => fmt(n,'원');
    const qty = n => fmt(n,'주');
    const bar = fmt(c.size) + kinds[c.bar][0];
    set('heading',r.symbol + ' · ' + models[r.model] + ' · ' + bar);
    const ids = r.batch_ids || [];
    const data = current.batches.filter(b => ids.includes(b.id));
    const days = data.map(b => b.day).sort();
    set('period',(days.length === ids.length && days.length ? sources[data[0].source] + ' · ' + days[0] + ' ~ ' + days.at(-1)
      : '지난 실험') + ' · ' + fmt(p.days,'거래일') + ' · 판단 ' + fmt(c.decision_s,'초') + ' · 왕복 ' + bp(c.cost_bps));
    set('chart-label',bar + ' · 최근 ' + fmt(bars.length,'개'));
    chart(bars);
    set('asof',f.ts ? stamp(f.ts) + ' KST' : '—');
    ladder(f);
    metrics('profile',[['체결 / 호가',fmt(p.ticks) + ' / ' + fmt(p.books)],['거래량 / 거래대금',qty(p.volume) + ' / ' + won(p.turnover)],
      ['분당 체결',fmt(p.ticks_per_minute,'건')],['평균 스프레드',bp(p.mean_spread_bps)],['틱 변동성',bp(p.volatility_bps)],
      ['평균 양측 잔량',qty(p.mean_depth)],['자료 공백',fmt(p.gaps,'회')],
      ['중복 / 지연',fmt(p.duplicates,'건') + ' / ' + fmt(p.stale,'건')]]);
    metrics('prices',[['최우선 매수 / 매도',won(f.bid) + ' / ' + won(f.ask)],['스프레드',won(f.spread) + ' / ' + bp(f.spread_bps)],
      ['미시가격',won(f.microprice)],['거래량 가중 평균가',won(f.vwap)]]);
    metrics('flows',[['매수 / 매도 잔량',qty(f.bid_depth) + ' / ' + qty(f.ask_depth)],
      ['매수 / 매도 잔량 변화',pct(f.bid_change_pct) + ' / ' + pct(f.ask_change_pct)],['잔량 불균형 (OBI)',fmt(f.obi)],
      ['순유입 (OFI)',qty(f.ofi)],['체결강도',pct(f.strength)],['매수 충격 · ' + qty(c.qty),bp(f.buy_impact_bps)],
      ['매도 충격 · ' + qty(c.qty),bp(f.sell_impact_bps)]]);
    metrics('summary',[['일평균 수익률',pct(v.return_pct)],['최악 일중 낙폭',pct(v.mdd_pct)],['누적 손익',won(v.profit)],
      ['비용',won(v.fees)],['회전율',pct(v.turnover_pct)],['방향 적중률',pct(v.accuracy_pct)],['마감 봉',fmt(v.bars)],
      ['판단',fmt(v.decisions)],['보류',fmt(v.abstained)],['신호',fmt(v.signals)],['지연 만료',fmt(v.latency_expired)],
      ['매수 / 매도',fmt(v.buys) + ' / ' + fmt(v.sells)],['체결',fmt(v.fills)],['미체결',fmt(v.unfilled)],
      ['제약으로 보류',fmt(v.suppressed)],['수익 거래일',fmt(v.positive_days,'일')]]);
    set('summary-reason',v.reason || '');
    ui('history').replaceChildren();
    const side = {BUY:'매수',SELL:'매도',HOLD:'유지'};
    for (const event of [...(v.history || [])].reverse()) {
      const tr = element('tr','');
      for (const value of [stamp(event.ts),side[event.action] || '보류',qty(event.held),fmt(event.latency_ms,'ms')]) {
        tr.append(element('td',value));
      }
      ui('history').append(tr);
    }
    if (!v.history?.length) empty('history',4,'판단 내역이 없습니다.');
    metrics('settings-used',[['차트',bar],...Object.entries(controls).map(([k,[label]]) => [label,fmt(c[k])])]);
    ui('answer-panel').hidden = r.model === 'rule';
    set('call-count','모델 응답 ' + fmt(r.answers?.length ?? 0,'건') + ' · 외부 요청 ' + fmt(r.calls ?? 0,'회'));
    ui('output').value = JSON.stringify(r.answers || []);
    enable('copy',r.answers?.length);
    set('copied','');
    set('reason',r.reason || '');
    set('split','탐색 ' + fmt(r.split?.train_days,'일') + ' · 검증 ' + fmt(r.split?.test_days,'일')
      + (r.split?.test_start ? ' · ' + stamp(r.split.test_start).slice(0,5) + '부터' : ''));
    ui('compare').replaceChildren();
    if (!r.comparison.length) empty('compare',7,'비교할 결과가 없습니다.');
    for (const item of r.comparison) {
      const {train,test,id,label} = item;
      const tr = element('tr','',id === r.best ? 'dp-best' : '');
      const name = id === 'model' ? models[r.model] : label;
      for (const value of [(id === r.best ? '선정 · ' : '') + name,pct(train?.return_pct),pct(test?.return_pct),
        pct(test?.mdd_pct),fmt(test?.fills),pct(test?.turnover_pct),test ? test.reason || '검증 완료' : '검증 미실시']) {
        tr.append(element('td',value));
      }
      ui('compare').append(tr);
    }
  }
  function draw(s,action,previous) {
    ui('progress').hidden = !s.busy;
    if (s.busy) {
      set('activity',(activity[s.active] || '처리') + ' 중');
      set('counts',s.active === 'stream' ? '체결 ' + fmt(s.progress?.ticks,'건') + ' · 호가 ' + fmt(s.progress?.books,'건')
        : '작업이 끝나면 결과를 표시합니다.');
      ui('stop').hidden = s.active !== 'stream';
      return;
    }
    storage(s);
    set('total',fmt(s.batches.length,'개'));
    set('stream-detail',s.enabled ? '국내 모의 프로필로 10초~23,400초 동안 구독합니다. 계좌 조회나 주문은 없습니다.'
      : 'Windows 기본 프로필에서 키움 국내 모의 키 등록 후 수집할 수 있습니다.');
    enable('from-soi',s.symbols.length);
    set('key-state',s.jevenabled ? '등록됨' : s.can_key ? '미등록' : '이 환경에서 등록 불가');
    enable('key',s.can_key === true);
    enable('delete',s.jevenabled === true);
    const last = val('source');
    options('source',[...new Map(s.batches.map(b => [group(b),groupName(b)]))],'자료 없음');
    if (['demo','stream','import'].includes(action)) {
      const old = new Set(previous?.batches.map(b => b.id));
      const added = s.batches.filter(b => !old.has(b.id));
      if (added.length) {
        ui('source').value = group(added[0]);
        selected = new Set(added.filter(b => group(b) === val('source')).slice(0,120).map(b => b.id));
      }
    } else if (last !== val('source')) selected.clear();
    batches(false);
    options('runs',s.runs.map(r => [r.id,r.symbol + ' · ' + models[r.model] + ' · ' + stamp(r.created_at)]),'실험 기록 없음');
    enable('show',s.runs.length);
    if (s.result) ui('runs').value = s.result.run_id;
    options('presets',s.presets.map(p => [p.id,p.name]),'직접 설정');
    report(s.result);
    if (s.error) return;
    if (action === 'save_recipe') {
      ui('name').value = '';
      permissions();
    }
    if (s.result && ['analyze','show'].includes(action)) tab('result');
  }

  // Poll only the read endpoint while a job is running. A timed-out command must never be retried.
  async function request(body=null,action=body?.action,previous=current) {
    if (pending || currentView.hidden || finished) return;
    clearTimeout(timer);
    const ticket = pending = {};
    const options = {cache:'no-store',redirect:'error',mode:'same-origin',
      headers:{'X-Argos-Session':token},signal:AbortSignal.timeout(180000)};
    if (body) {
      options.method = 'POST';
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    ui('work').disabled = ui('reload').disabled = ui('stop').disabled = true;
    ui('consent').checked = ui('jev-consent').checked = false;
    set('error','');
    if (body) set('message','요청을 처리하고 있습니다.');
    const stale = () => pending !== ticket || currentView.hidden || finished;
    try {
      const response = await fetch('/depth',options);
      if (stale()) return;
      const s = await response.json();
      if (stale()) return;
      set('message','');
      if (!response.ok) {
        if (response.status !== 400 && response.status !== 422) current = null;
        fail((s.error || '요청을 처리할 수 없습니다.') + (!current ? ' 새로고침 후 확인하세요.' : ''));
        return;
      }
      if (!validState(s)) throw new Error('invalid response');
      current = s;
      draw(s,action,previous);
      set('message',s.message || '');
      if (s.error) fail(s.error);
      if (s.busy) timer = setTimeout(() => request(null,action || s.active,previous),750);
    } catch {
      if (stale()) return;
      current = null;
      set('message','');
      fail('결과를 확인할 수 없습니다. 요청을 다시 보내지 않았습니다. 새로고침으로 상태를 확인하세요.');
    } finally {
      if (pending === ticket) {
        pending = null;
        ui('reload').disabled = finished;
        ui('work').disabled = !current || current.busy || finished;
        ui('stop').disabled = !current?.busy || current.active !== 'stream' || finished;
        if (current && !current.busy) permissions();
      }
    }
  }
  function submit(action,p) {
    if (!current || pending || finished || currentView.hidden) return;
    const body = command(current,action,p);
    if (body) request(body);
    else fail('선택한 자료와 입력 범위를 확인하세요. 상태가 바뀌었다면 새로고침하세요.');
  }

  makeFields('observation',observation);
  makeFields('execution',execution);
  preset(defaults);
  for (const id of tabs) click('tab-' + id,() => tab(id));
  for (const [id,target] of Object.entries({'go-storage':'storage','go-archive':'archive','change-data':'archive',
    'go-study':'study','go-run':'study'})) click(id,() => tab(target));
  for (const id of methods) click('src-' + id,() => {
    ui('consent').checked = false;
    toggle(methods,id,k => 'src-' + k,k => k + '-form');
    permissions();
  });
  click('reload',() => request());
  for (const id of ['demo','stop','folder','verify','backup']) click(id,() => submit(id));
  click('from-soi',() => {
    ui('symbols').value = current.symbols.slice(0,20).join(', ');
    set('message',current.symbols.length > 20 ? '관심 목록의 첫 20개 종목을 불러왔습니다.' : '관심 목록을 불러왔습니다.');
    ui('consent').checked = false;
    permissions();
  });
  ui('stream-form').addEventListener('input',event => {
    if (event.target !== ui('consent')) ui('consent').checked = false;
    permissions();
  });
  click('stream',() => submit('stream',stream()));
  change('file',() => {
    const file = ui('file').files[0];
    const ok = file && file.size && file.size <= 4 * 1024 * 1024;
    enable('import',ok);
    set('file-help',ok ? bytes(file.size) + ' · 계좌나 인증값이 없는 파일인지 확인하세요.'
      : '비어 있지 않은 4 MiB 이하의 JSONL 파일을 선택하세요.');
  });
  click('import',async () => {
    const file = ui('file').files[0];
    if (!file || !file.size || file.size > 4 * 1024 * 1024) return;
    enable('import',false);
    const before = current;
    try {
      const raw = await file.text();
      if (before === current && file === ui('file').files[0]) submit('import',{text:raw});
    } catch { fail('선택한 파일을 읽을 수 없습니다.'); }
    finally { if (file === ui('file').files[0]) ui('file').value = ''; }
  });
  change('source',() => batches(false));
  change('all',() => {
    selected = new Set(ui('all').checked ? rows().slice(0,120).map(b => b.id) : []);
    selection();
  });
  change('batches',event => {
    if (event.target.checked) selected.add(event.target.value);
    else selected.delete(event.target.value);
    selection();
  });
  for (const id of ['pin','unpin']) click(id,() => submit('pin',{ids:[...selected],pinned:id === 'pin'}));
  click('revert',() => storage(current));
  change('on_full',() => { ui('auto-note').hidden = val('on_full') !== 'oldest'; });
  click('settings',() => {
    if (![...ui('storage').querySelectorAll('input')].every(input => input.reportValidity())) return;
    const next = settings();
    if (!validSettings(next)) { fail('저장 한도와 최소 여유 공간, 보관 기간을 확인하세요.'); return; }
    const confirmed = needsConfirm(current,next) && confirm(autoConfirm);
    if (needsConfirm(current,next) && !confirmed) return;
    submit('settings',{settings:next,confirmed});
  });
  click('prune',() => {
    if (confirm('보호하지 않은 만료 자료 ' + bytes(current.storage.expired_bytes) + '를 정리할까요? 되돌릴 수 없습니다.')) {
      submit('prune',{confirmed:true});
    }
  });
  click('defaults',() => { ui('presets').value = ''; preset(defaults); });
  change('presets',() => preset(current.presets.find(p => p.id === val('presets'))?.config || defaults));
  ui('study').addEventListener('input',event => {
    if (event.target !== ui('jev-consent')) ui('jev-consent').checked = false;
    const key = event.target.id.slice(3);
    if (Object.hasOwn(defaults,key)) ui('presets').value = '';
    if (key === 'bar') unit();
    permissions();
  });
  click('key',() => submit('jev_key'));
  click('delete',() => { if (confirm('이 프로필의 Jev 키를 삭제할까요?')) submit('jev_delete',{confirmed:true}); });
  click('analyze',() => submit('analyze',experiment()));
  click('show',() => submit('show',{run_id:val('runs')}));
  ui('name').addEventListener('input',permissions);
  click('save',() => submit('save_recipe',{run_id:current.result?.run_id,name:val('name')}));
  click('copy',async () => {
    try {
      await navigator.clipboard.writeText(ui('output').value);
      set('copied','응답을 복사했습니다.');
    } catch {
      ui('output').select();
      set('copied','선택된 내용을 직접 복사하세요.');
    }
  });
  for (const button of document.querySelectorAll('.screens [aria-controls]')) button.addEventListener('click',() => {
    if (button.id === 'show-depth') { request(); return; }
    clearTimeout(timer);
    current = pending = null;
    ui('reload').disabled = false;
    ui('stop').disabled = ui('work').disabled = true;
    ui('jev-consent').checked = ui('consent').checked = false;
    ui('file').value = ui('answers').value = ui('output').value = '';
    ui('model').value = 'rule';
    ui('import').disabled = true;
  });
})();
