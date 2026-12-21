'use strict';

// Every edit is scoped to the displayed server revision. Catalog/recipe IDs are opaque.
(() => {
  const markets = {KR:'국내',US:'미국',both:'국내 + 미국'};
  const periods = [1,5,15];
  const states = {running:'관찰 중',paused:'일시정지',stopped:'중지됨'};
  const text = item => typeof item === 'string' && !!item.trim();
  const integer = (x,min,max) => Number.isSafeInteger(x) && x >= min && x <= max;
  const list = (items,test) => Array.isArray(items) && items.every(test);
  const symbols = items => list(items,text) && new Set(items).size === items.length;
  const named = (items,test) => list(items,x => text(x?.id) && text(x?.name) && test(x))
    && new Set(items.map(x => x.id)).size === items.length;
  const byId = (items,id) => items.find(item => item.id === id);
  const validMarket = m => m === 'KR' || m === 'US';
  const version = id => Number(id?.split('@')[1]) || 1;
  const family = id => id?.split('@')[0];
  const label = item => item.name + ' · v' + version(item.id);
  const active = items => items.filter(x => !x.archived);
  const latest = (items,id) => !items.some(x => family(x.id) === family(id) && version(x.id) > version(id));
  const matches = (item,m) => item.startsWith(m + ':');
  const eligible = (s,m,t) => s.policies.filter(p => p.markets.includes(m) && p.intervals.includes(t));
  const permitted = (s,m,row) => row && periods.includes(row.interval)
    && !!byId(eligible(s,m,row.interval),row.policy_id);
  const targets = (s,id,m) => (byId(s.themes,id)?.symbols || []).filter(symbol => matches(symbol,m));
  const codes = value => value.toUpperCase().split(/[\s,]+/).filter(Boolean);
  const nameOK = name => text(name) && /^[가-힣a-zA-Z0-9 ._()·-]{1,32}$/.test(name);
  const validTopic = value => text(value) && value.length <= 120 && !/계좌\s*번호|인증|토큰|비밀|비번|암호|[A-Za-z0-9_-]{20,}|\d{7}/i.test(value);
  const validCodes = values => symbols(values) && values.length <= 40
    && values.every(x => /^(?:(?:KR|US):)?(?:\d{6}|[A-Z]{1,5}(?:[.-][A-Z])?)$/.test(x));
  function validState(s) {
    return s?.order_enabled === false && integer(s.revision,0,Number.MAX_SAFE_INTEGER)
      && named(s.accounts,a => validMarket(a.market) && typeof a.available === 'boolean' && integer(a.cost_bps,0,1000))
      && named(s.policies,p => list(p.markets,validMarket) && list(p.intervals,t => periods.includes(t)))
      && named(s.themes,t => symbols(t.symbols) && Array.isArray(t.members))
      && (!s.draft || (text(s.draft.id) && symbols(s.draft.symbols) && Array.isArray(s.draft.members)))
      && Array.isArray(s.catalog) && Array.isArray(s.topics)
      && list(s.watch,w => text(w?.symbol) && Array.isArray(w.reasons))
      && named(s.recipes,r => validMarket(r.market) && text(r.theme_id) && periods.includes(r.interval) && text(r.policy_id))
      && named(s.instances,i => Object.hasOwn(states,i.status) && symbols(i.symbols)
        && text(i.account_id) && text(i.recipe_id)
        && list(i.results,r => i.symbols.includes(r?.symbol) && r.order_enabled === false));
  }
  function command(s,action,p,request_id) {
    if (!validState(s) || !text(request_id) || !/^[a-zA-Z0-9_-]{8,64}$/.test(request_id) || !p) return null;
    const head = {action,revision:s.revision,request_id};
    const theme = byId(active(s.themes),p.theme);
    const recipe = byId(active(s.recipes),p.recipe_id);
    const instance = byId(s.instances,p.instance_id);
    switch (action) {
      case 'theme_draft': {
        const {text,market,include,exclude,base,name} = p;
        return validTopic(text) && (market === '' || Object.hasOwn(markets,market))
          && validCodes(include) && validCodes(exclude) && (!base || byId(active(s.themes),base)?.latest)
          && (!name || nameOK(name)) ? {...head,text,market,include,exclude,base,name} : null;
      }
      case 'theme_save': return s.draft?.symbols.length && s.draft.id === p.draft_id && typeof p.apply === 'boolean'
        ? {...head,draft_id:p.draft_id,apply:p.apply} : null;
      case 'theme_apply': return theme && typeof p.apply === 'boolean' ? {...head,theme:theme.id,apply:p.apply} : null;
      case 'theme_clone': return theme && nameOK(p.name) ? {...head,theme:theme.id,name:p.name} : null;
      case 'theme_archive': return theme?.latest ? {...head,theme:theme.id} : null;
      case 'theme_manual': return validCodes([p.symbol]) && typeof p.apply === 'boolean'
        ? {...head,symbol:p.symbol,apply:p.apply} : null;
      case 'sync': return validMarket(p.market) && s.watch.some(w => matches(w.symbol,p.market) && !w.waiting)
        ? {...head,market:p.market} : null;
      case 'recipe_save': {
        const {name,theme_id,market,interval,policy_id,base_id} = p;
        const selected = targets(s,theme_id,market);
        if (!nameOK(name) || !byId(active(s.themes),theme_id) || !selected.length || !permitted(s,market,p)
            || (base_id && (!byId(active(s.recipes),base_id) || !latest(s.recipes,base_id)))) return null;
        const overrides = {};
        for (const [symbol,choice] of Object.entries(p.overrides || {})) {
          if (!selected.includes(symbol) || !permitted(s,market,choice)) return null;
          overrides[symbol] = {interval:choice.interval,policy_id:choice.policy_id};
        }
        return {...head,name,theme_id,market,interval,policy_id,overrides,...(base_id ? {base_id} : {})};
      }
      case 'recipe_archive': return recipe ? {...head,recipe_id:recipe.id} : null;
      case 'start': {
        const account = byId(s.accounts,p.account_id);
        if (!recipe || !account?.available || account.market !== recipe.market
            || !symbols(p.symbols) || !p.symbols.length || p.symbols.length > 20 || !integer(p.capital,100,1e9)
            || !integer(p.cost_bps,0,1000)) return null;
        const selected = targets(s,recipe.theme_id,recipe.market);
        if (!p.symbols.every(code => selected.includes(code))) return null;
        return {...head,recipe_id:recipe.id,account_id:account.id,symbols:p.symbols,capital:p.capital,cost_bps:p.cost_bps};
      }
      case 'stop':
      case 'resume':
      case 'refresh':
      case 'archive':
        if (!instance || (action === 'archive' && instance.status !== 'stopped') ||
            (action === 'refresh' && instance.status !== 'running') ||
            (action === 'stop' && instance.status === 'stopped') ||
            (action === 'resume' && instance.status === 'running')) return null;
        return {...head,instance_id:instance.id};
      default: return null;
    }
  }
  if (typeof module !== 'undefined') {
    module.exports = {validState,command,codes,eligible,targets};
    return;
  }

  const ui = key => get('ix-' + key);
  if (!ui('work') || token === 'offline' || location.protocol === 'file:') return;
  const view = get('instances-view');
  const steps = ['themes','recipes','runs'];
  const symbolName = symbol => byCode(symbol)?.name || '';
  const byCode = symbol => current.catalog.find(item => item.symbol === symbol);
  const short = code => code.split(':').at(-1);
  const codesText = list => list.map(short).join(', ');
  const set = (key,value) => { ui(key).textContent = value; };
  const stamp = value => value && Number.isFinite(Date.parse(value)) ? clock.format(new Date(value)) : '—';
  const description = text => element('p',text,'ops-note');
  const tag = text => element('span',text,'ix-tag');
  const group = (style,...children) => {
    const div = element('div','',style);
    div.append(...children);
    return div;
  };
  const button = (title,fn,style = '') => {
    const node = element('button',title,style);
    node.addEventListener('click',fn);
    return node;
  };
  const change = (id,fn) => ui(id).addEventListener('change',fn);
  const click = (id,fn) => ui(id).addEventListener('click',fn);
  const val = id => ui(id).value.trim();
  const options = (select,items,value) => {
    select.replaceChildren(...items.map(([id,name]) => new Option(name,id)));
    if (value && items.some(([id]) => id === value)) select.value = value;
    select.disabled = !items.length;
  };
  const entry = (term,value) => group('',element('dt',term),element('dd',value));
  const cellRow = (values,cell = 'td') => {
    const row = element('tr','');
    for (const value of values) {
      const el = element(cell,'');
      el.append(value ?? '—');
      row.append(el);
    }
    return row;
  };
  const ask = message => confirm(message + '\n기존 보유 내역에는 영향을 주지 않습니다.');
  let current = null, pending = null, themeBase = '', recipeBase = '', hasDraft = false;
  const editing = () => !ui('work').disabled && !view.hidden && current && !finished;

  function step(key,focus = true) {
    for (const id of steps) {
      ui(id).hidden = key !== id;
      ui('tab-' + id).setAttribute('aria-pressed',String(id === key));
    }
    if (focus) {
      ui('tab-' + key).focus({preventScroll:true});
      view.scrollIntoView({block:'start'});
    }
  }
  function fail(message) {
    set('error',message);
    ui('error').focus();
  }

  function themeForm() {
    return {text:val('text'),market:val('market'),name:val('theme-name'),
      include:codes(val('include')),exclude:codes(val('exclude')),base:themeBase};
  }
  function invalidate() {
    hasDraft = false;
    ui('draft').hidden = true;
    ui('preview').disabled = ui('suggest').disabled = !val('text');
  }
  function fillTheme(theme,topic = '') {
    themeBase = theme?.id || '';
    set('creator',theme ? label(theme) + ' 수정' : '새 테마 만들기');
    ui('text').value = theme?.topic || topic;
    ui('market').value = theme?.market || '';
    ui('theme-name').value = theme?.name || '';
    for (const k of ['include','exclude']) ui(k).value = (theme?.[k] || []).join(', ');
    invalidate();
  }
  function memberLine(m) {
    const line = element('li','');
    line.append(group('bar',element('strong',(m.name || short(m.symbol)) + ' · ' + m.symbol),tag(m.manual ? '직접 포함' : '후보')),
      description([m.reason,stamp(m.known_at)].filter(Boolean).join(' · ')));
    return line;
  }
  function showDraft(d) {
    hasDraft = true;
    ui('draft').hidden = false;
    set('draft-title',d.name + ' · ' + d.symbols.length + '종목');
    set('delta','새 관심 ' + d.added.length + '개');
    const info = [['공유',d.shared],['해제 검토',d.removed],['수집 대기',d.waiting]];
    set('impact',info.filter(([,rows]) => rows.length).map(([name,rows]) => name + ' ' + codesText(rows)).join(' · '));
    set('held',d.held.map(x => [x.symbol,x.reason].join(' ')).join(' · ') || (!d.symbols.length ? '저장할 종목이 없습니다.' : ''));
    ui('members').replaceChildren(...d.members.map(memberLine));
    ui('save').disabled = ui('apply').disabled = !d.symbols.length;
    ui('draft').scrollIntoView({block:'nearest'});
  }
  function themeCard(t) {
    const inspect = element('details','');
    const list = element('ul','','ix-list');
    list.append(...t.members.map(memberLine));
    inspect.append(element('summary','종목별 근거'),list);
    const actions = group('ix-actions',
      button('레시피 만들기',() => { fillRecipe(null,t.id); step('recipes'); },'ops-primary'),
      button(t.applied ? 'SOI 해제' : 'SOI 반영',() => {
        if (ask(label(t) + '의 관심 등록을 ' + (t.applied ? '해제' : '반영') + '할까요?'))
          submit('theme_apply',{theme:t.id,apply:!t.applied});
      }));
    if (t.latest) actions.append(button('수정',() => { fillTheme(t); ui('text').focus(); }));
    actions.append(button('복제',() => {
      const name = prompt('복제한 테마의 이름을 입력하세요.',t.name.slice(0,28) + ' 복사');
      if (name !== null) submit('theme_clone',{theme:t.id,name:name.trim()});
    }));
    if (t.latest) actions.append(button('보관',() => {
      if (ask(t.name + '의 모든 버전을 보관하고 이 테마의 관심 등록을 해제할까요?'))
        submit('theme_archive',{theme:t.id});
    },'ix-muted'));
    const card = group('ix-card',group('bar',element('strong',label(t)),tag(t.applied ? 'SOI 반영' : '저장됨')),
      description(markets[t.market] + ' · ' + codesText(t.symbols)),inspect,actions);
    card.dataset.theme = t.id;
    return card;
  }
  function showThemes() {
    const items = active(current.themes).filter(t => t.latest || t.applied || ui('old-themes').checked);
    ui('theme-list').replaceChildren(...(items.length ? items.slice().reverse().map(themeCard) :
      [group('ix-empty',element('strong','저장한 테마가 없습니다.'),description('관심 주제의 후보를 확인하고 테마로 저장하세요.'))]));
  }
  function showWatch() {
    const {watch} = current;
    set('usage',['KR','US'].map(m => markets[m] + ' ' + watch.filter(w => matches(w.symbol,m)).length + '개').join(' · '));
    ui('watch').replaceChildren(...watch.map(w => cellRow([
      [w.name,w.symbol].filter(Boolean).join(' · '),w.reasons.join(' · '),
      tag(w.waiting ? '대기' : w.required ? '필수 감시' : '배정'),stamp(w.last_at),
      button(w.manual ? '직접 등록 해제' : '직접 등록',() => submit('theme_manual',{symbol:w.symbol,apply:!w.manual}),'ops-link')
    ])));
    if (!watch.length) {
      const row = cellRow(['테마를 반영하거나 종목 코드를 직접 등록하세요.']);
      row.firstChild.colSpan = 5;
      ui('watch').append(row);
    }
    for (const market of ['KR','US']) {
      ui('sync-' + market).disabled = !watch.some(w => matches(w.symbol,market) && !w.waiting);
    }
  }
  function periodOptions(el,value) {
    options(el,periods.map(t => [String(t),t + '분봉']),String(value));
  }
  function policies(el,interval,value) {
    const rows = eligible(current,val('region'),Number(interval));
    options(el,rows.map(p => [p.id,p.name]),value);
    if (value && !byId(rows,value)) el.selectedIndex = -1;
  }
  function policyInfo(policy) {
    if (!policy) return [];
    const role = {trade:'매매',risk:'규칙과 위험 관리',rule:'고정 규칙'};
    const action = {keep:'유지',enter:'진입',exit:'청산',veto:'거절',half:'절반',pass:'통과'};
    const info = policy.training;
    const rows = [['방식',policy.algorithm],['역할',role[policy.role]],['입력',policy.features],
      ['행동',policy.actions?.map(a => action[a] || a).join(' · ')],
      ['지원 시장',policy.markets.map(m => markets[m]).join(', ')],['지원 주기',policy.intervals.map(x => x + '분').join(', ')],
      ['학습 마감일',info?.through],['학습 반복',info?.epochs],['학습 실행',policy.run_id],
      ['모델',policy.model_id],['시드',policy.seed],['산출물 해시',policy.digest]];
    return rows.filter(([,x]) => x != null && x !== '').map(([k,x]) => entry(k,x));
  }
  function meta() {
    const policy = byId(current.policies,val('policy'));
    ui('meta').replaceChildren(...policyInfo(policy));
    ui('policy-meta').hidden = !policy;
  }
  function overrideRow(symbol,choice) {
    const check = element('input','');
    check.type = 'checkbox';
    check.value = symbol;
    check.checked = !!choice;
    const label = element('label','','ix-check');
    label.append(check,[short(symbol),symbolName(symbol)].filter(Boolean).join(' · '));
    const interval = element('select','');
    const policy = element('select','');
    interval.setAttribute('aria-label',symbol + ' 개별 주기');
    policy.setAttribute('aria-label',symbol + ' 개별 정책');
    function toggle() {
      interval.hidden = policy.hidden = !check.checked;
      if (!check.checked) return;
      periodOptions(interval,choice?.interval || val('interval'));
      policies(policy,interval.value,choice?.policy_id || val('policy'));
    }
    check.addEventListener('change',toggle);
    interval.addEventListener('change',() => policies(policy,interval.value));
    toggle();
    return group('ix-override',label,interval,policy);
  }
  function selectPeriod(recipe) {
    policies(ui('policy'),val('interval'),recipe?.policy_id);
    meta();
  }
  function selectRegion(recipe) {
    periodOptions(ui('interval'),recipe?.interval || 5);
    selectPeriod(recipe);
    const items = targets(current,val('theme'),val('region'));
    set('target-count',items.length + '종목');
    ui('overrides').replaceChildren(...items.map(symbol => overrideRow(symbol,recipe?.overrides?.[symbol])));
    ui('recipe-save').disabled = !items.length;
  }
  function selectTheme(recipe) {
    const rows = ['KR','US'].filter(m => targets(current,val('theme'),m).length);
    options(ui('region'),rows.map(m => [m,markets[m]]),recipe?.market);
    selectRegion(recipe);
  }
  function fillRecipe(recipe,themeId,copy = false) {
    recipeBase = copy ? '' : recipe?.id || '';
    const themes = active(current.themes);
    set('editor',recipeBase ? label(recipe) + ' 수정' : copy ? '레시피 복제' : '새 레시피');
    set('recipe-save',recipeBase ? '새 버전 저장' : '레시피 저장');
    options(ui('theme'),themes.map(t => [t.id,label(t)]),recipe?.theme_id || themeId);
    if (recipe && !byId(themes,recipe.theme_id)) ui('theme').selectedIndex = -1;
    const theme = byId(themes,val('theme'));
    ui('name').value = (copy ? recipe.name.slice(0,28) + ' 복사' : recipe?.name || theme?.name || '').slice(0,32);
    selectTheme(recipe);
  }
  function readRecipe() {
    const overrides = {};
    for (const row of ui('overrides').children) {
      const check = row.querySelector('input');
      const [interval,policy] = row.querySelectorAll('select');
      if (check.checked) overrides[check.value] = {interval:Number(interval.value),policy_id:policy.value};
    }
    return {name:val('name'),theme_id:val('theme'),market:val('region'),interval:Number(val('interval')),
      policy_id:val('policy'),overrides,base_id:recipeBase};
  }
  function policyText(rule) {
    return rule.interval + '분 · ' + (byId(current.policies,rule.policy_id)?.name
      || (rule.policy?.name ? rule.policy.name + ' (기록)' : '정책 확인 필요'));
  }
  function recipeCard(r) {
    const theme = byId(current.themes,r.theme_id);
    const connect = button('계좌 연결',() => { fillRun(r); step('runs'); },'ops-primary');
    connect.disabled = !theme || theme.archived;
    const actions = group('ix-actions',connect);
    const edit = copy => { fillRecipe(r,null,copy); ui('name').focus(); };
    const newest = latest(current.recipes,r.id);
    if (newest) actions.append(button('수정',() => edit(false)));
    actions.append(button('복제',() => edit(true)));
    if (newest) actions.append(button('보관',() => {
      if (ask(r.name + ' 레시피를 보관할까요?')) submit('recipe_archive',{recipe_id:r.id});
    },'ix-muted'));
    const card = group('ix-card',group('bar',element('strong',label(r)),tag(markets[r.market])),
      description((theme ? label(theme) + (theme.archived ? ' (보관됨)' : '') : '테마 확인 필요') + ' / ' + policyText(r)));
    for (const [sym,row] of Object.entries(r.overrides || {})) card.append(description(short(sym) + ' · ' + policyText(row)));
    card.append(actions);
    card.dataset.recipe = r.id;
    return card;
  }
  function showRecipes() {
    const items = active(current.recipes).filter(r => ui('old-recipes').checked || latest(current.recipes,r.id));
    ui('recipe-list').replaceChildren(...(items.length ? items.slice().reverse().map(recipeCard) :
      [group('ix-empty',element('strong','저장한 레시피가 없습니다.'),description('테마를 선택하고 첫 레시피를 저장하세요.'))]));
  }

  const selected = () => [...ui('symbols').querySelectorAll('input:checked')].map(box => box.value);
  function watchForm() {
    return {recipe_id:val('recipe'),account_id:val('account'),symbols:selected(),
      capital:ui('capital').valueAsNumber,cost_bps:ui('cost').valueAsNumber};
  }
  function split() {
    const form = watchForm();
    const enabled = command(current,'start',form,'validate');
    ui('start').disabled = !enabled;
    const unit = byId(current.accounts,form.account_id)?.market === 'KR' ? '원' : ' USD';
    set('split',enabled ? form.symbols.length + '종목 · 종목당 약 ' + number(Math.floor(form.capital / form.symbols.length)) + unit
      : !form.symbols.length ? '레시피와 종목을 선택하세요.' : '계좌, 연구 원금과 비용을 확인하세요.');
  }
  function selectAccount() {
    const account = byId(current.accounts,val('account'));
    const domestic = account?.market === 'KR';
    ui('cost').value = account?.cost_bps ?? '';
    ui('capital').value = !account ? '' : domestic ? 10000000 : 10000;
    set('unit','연구 원금 (' + (domestic ? '원' : '달러') + ')');
    set('availability',!account ? '저장한 레시피를 선택하세요.' : !account.available ? account.reason
      : (account.id.startsWith('replay-') ? '계좌 연결 없이 저장된 시세를 재생합니다.' : '확인된 계좌의 보유 내역과 연구 원장을 구분합니다.')
        + (!domestic ? ' 거래 비용은 가정값입니다. 적용할 요율을 확인하세요.' : ''));
    ui('availability').classList.toggle('warn',!!account && !account.available);
    split();
  }
  function selectRecipe(accountId) {
    const recipe = byId(current.recipes,val('recipe'));
    const market = recipe?.market;
    const accounts = current.accounts.filter(a => a.market === market);
    options(ui('account'),accounts.map(a => [a.id,a.name + (!a.available ? ' · 확인 필요' : '')]),accountId);
    const items = targets(current,recipe?.theme_id,market);
    ui('symbols').replaceChildren(...items.map(sym => {
      const control = element('input','');
      control.type = 'checkbox';
      control.value = sym;
      control.checked = true;
      const name = element('label','','ix-check');
      name.append(control,short(sym) + ' · ' + (recipe.overrides?.[sym] || recipe).interval + '분');
      return name;
    }));
    selectAccount();
  }
  function fillRun(recipe) {
    const recipes = active(current.recipes).filter(r => byId(active(current.themes),r.theme_id));
    options(ui('recipe'),recipes.map(r => [r.id,label(r)]),recipe?.id);
    selectRecipe();
  }

  function runCard(i) {
    const account = byId(current.accounts,i.account_id);
    const recipe = byId(current.recipes,i.recipe_id);
    const actions = group('ix-actions');
    const add = (name,action,style = '') => actions.append(button(name,() => {
      if (action === 'archive' && !ask('이 관찰을 보관할까요?')) return;
      submit(action,{instance_id:i.id});
    },style));
    if (i.status === 'running') add('저장 시세 재평가','refresh','ops-primary');
    else add('다시 시작','resume','ops-primary');
    if (i.status !== 'stopped') add('중지','stop','ops-stop');
    else add('보관','archive');
    const card = group('ix-card',group('bar',element('strong',account?.name || '계좌 미확인'),tag(states[i.status])),
      description((recipe ? label(recipe) : i.name) + ' · ' + codesText(i.symbols) + ' · ' + i.cost_bps + 'bp'),
      description(i.reason || ''),actions);
    card.dataset.instance = i.id;
    return card;
  }
  const amount = value => value == null ? '—' : String(value).replace(/^-?\d+/,prefix => prefix.replace(/\B(?=(\d{3})+(?!\d))/g,','));
  function detail(i,r) {
    const info = element('details','');
    const text = x => [stamp(x.at),x.signal,x.reason,'연구 보유 ' + amount(x.held) + '주'].join(' · ');
    info.append(element('summary',short(r.symbol) + ' · ' + policyText(r) + ' · 판단 ' + (r.decisions || 0) + '건'),
      description('판단 시각 ' + stamp(r.at) + ' · 평가 시세 ' + stamp(r.valued_at) + ' · 계좌 기준 ' + stamp(r.account_asof)),
      description('원금 ' + amount(r.capital) + ' · 현금 ' + amount(r.cash) + ' · 평가 ' + amount(r.equity)
        + ' · 비용 ' + amount(r.fees) + ' ' + (r.currency || '') + ' · 모의 체결 ' + (r.fills || 0) + '건'),
      description('시세 출처 ' + (r.source || i.source || '미확인') + ' · 입력 ID ' + (r.input_id || '—')));
    if (r.policy?.training) {
      const dl = element('dl','','ops-list');
      dl.append(...policyInfo(r.policy));
      info.append(dl);
    }
    if (r.history?.length) {
      const history = element('ol','','ops-log');
      history.append(...r.history.slice().reverse().map(x => element('li',text(x))));
      info.append(history);
    }
    return info;
  }
  function showRuns() {
    const items = active(current.instances).slice().reverse();
    set('summary',items.filter(i => i.status === 'running').length + '개 관찰 중');
    ui('run-list').replaceChildren(...(items.length ? items.map(runCard) :
      [group('ix-empty',element('strong','아직 시작한 관찰이 없습니다.'),description('같은 레시피로 여러 계좌를 따로 관찰할 수 있습니다.'))]));
    const results = ui('results');
    results.replaceChildren();
    if (!items.length) results.append(description('관찰을 시작하면 계좌별 결과가 여기에 표시됩니다.'));
    for (const i of items) {
      const name = byId(current.accounts,i.account_id)?.name || '계좌 미확인';
      const meta = [stamp(i.updated_at),'연구 원금 ' + amount(i.capital),i.cost_bps + 'bp',i.id];
      const box = group('ops-rule',group('bar',element('h3',name + ' · ' + i.name),tag(states[i.status])),description(meta.join(' · ')));
      if (i.reason) box.append(description(i.reason));
      if (i.results.length) {
        const table = element('table','');
        table.append(cellRow(['종목','시세 출처','판단 시각 (한국)','계좌 보유','연구 보유','연구 수익률','판단','근거'],'th'));
        for (const r of i.results) {
          const pct = Number.isFinite(r.return_pct) ? r.return_pct.toLocaleString('ko-KR',{maximumFractionDigits:4}) + '%' : '—';
          table.append(cellRow([short(r.symbol),r.source || i.source || '—',stamp(r.at),amount(r.account_held),amount(r.held),
            pct,r.signal,r.reason]));
        }
        const scroll = group('scroll',table);
        scroll.tabIndex = 0;
        scroll.setAttribute('role','region');
        scroll.setAttribute('aria-label',name + ' 연구 결과');
        box.append(scroll,...i.results.map(r => detail(i,r)));
      }
      results.append(box);
    }
  }

  function draw(action) {
    set('count-themes',active(current.themes).filter(t => t.latest).length);
    set('count-recipes',active(current.recipes).filter(r => latest(current.recipes,r.id)).length);
    set('count-runs',active(current.instances).length);
    ui('topics').replaceChildren(...current.topics.map(name => button(name,() => {
      ui('text').value = name;
      invalidate();
      ui('market').focus();
    })));
    ui('catalog').replaceChildren(...current.catalog.map(c => new Option(c.name,c.symbol)));
    showThemes();
    showWatch();
    showRecipes();
    showRuns();
    if (action === 'theme_draft') showDraft(current.draft);
    else {
      invalidate();
      if (!action || ['theme_save','theme_archive'].includes(action)) fillTheme(null);
    }
    if (!action || ['theme_save','theme_clone','theme_archive','recipe_save','recipe_archive'].includes(action)) {
      fillRecipe(null,active(current.themes).at(-1)?.id);
      fillRun(active(current.recipes).at(-1));
    }
    if (action === 'theme_manual') ui('manual').value = '';
    if (action === 'theme_save' || action === 'theme_clone') ui('theme-list').scrollTop = 0;
    if (action === 'recipe_save') ui('recipe-list').scrollTop = 0;
    if (action === 'start') ui('run-list').scrollTop = 0;
    if (ui('runs').hidden && !action) step('themes',false);
  }
  const messages = {
    theme_draft:'후보와 근거를 확인하고 저장 방식을 선택하세요.',
    theme_save:'테마를 저장했습니다. 저장한 테마에서 레시피를 만들 수 있습니다.',
    theme_apply:'관심 등록을 변경했습니다.',theme_manual:'직접 등록 상태를 변경했습니다.',
    theme_clone:'테마를 복제했습니다.',theme_archive:'테마를 보관했습니다.',
    recipe_save:'레시피를 저장했습니다. 계좌를 선택해 관찰을 시작하세요.',recipe_archive:'레시피를 보관했습니다.',
    start:'독립 연구 원장으로 관찰을 시작했습니다.',refresh:'저장된 시세로 다시 평가했습니다.',
    stop:'관찰을 중지했습니다.',resume:'관찰을 다시 시작했습니다.',archive:'관찰을 보관했습니다.'
  };
  async function pollSuggestion(ticket,opts) {
    const path = '/instances/suggest';
    const response = await fetch(path,opts);
    if (!response.ok) return response;
    const job = (await response.json()).job_id;
    if (typeof job !== 'string' || !/^[a-zA-Z0-9_-]{8,64}$/.test(job)) throw new Error('invalid job');
    const stop = performance.now() + 90000;
    const query = {headers:{'X-Argos-Session':token},cache:'no-store',mode:'same-origin',redirect:'error',
      signal:AbortSignal.timeout(90000)};
    while (pending === ticket && !view.hidden && !finished && performance.now() < stop) {
      await new Promise(resolve => setTimeout(resolve,500));
      if (pending !== ticket || view.hidden || finished) return null;
      const status = await fetch(path + '?id=' + job,query);
      if (status.status !== 202) return status;
      if ((await status.json()).busy !== true) throw new Error('invalid job status');
    }
    throw new Error('expired');
  }
  async function request(body = null,suggest = false) {
    if (pending || view.hidden || finished) return;
    const ticket = pending = {};
    const opts = {cache:'no-store',redirect:'error',mode:'same-origin',
      headers:{'X-Argos-Session':token},signal:AbortSignal.timeout(30000)};
    if (body) {
      opts.method = 'POST';
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    ui('work').disabled = ui('reload').disabled = true;
    set('error','');
    set('msg',suggest ? '로컬 AI가 후보를 검토합니다. 최대 90초 동안 기다립니다.'
      : body ? '처리 중입니다.' : '설정을 읽고 있습니다.');
    try {
      const response = suggest ? await pollSuggestion(ticket,opts) : await fetch('/instances',opts);
      if (pending !== ticket || finished || view.hidden) return;
      const data = await response.json();
      if (pending !== ticket || finished || view.hidden) return;
      if (!response.ok) {
        if (response.status !== 400 && response.status !== 422 && !(suggest && response.status >= 500)) current = null;
        set('msg','');
        fail((data.error || '요청을 처리할 수 없습니다.') + (!current ? ' 새로고침 후 변경 사항을 확인하세요.' : ''));
        return;
      }
      if (!validState(data) || (suggest && !data.draft)) throw new Error('invalid response');
      current = data;
      draw(body?.action);
      if (ticket.topic != null) {
        fillTheme(null,ticket.topic);
        ui('text').focus();
      }
      const notice = body?.action === 'sync' ? (body.market === 'KR' ? '시세 수집' : '연결 설정의 미국 모의투자') +
        ' 화면에서 레시피 관심 목록을 불러오세요.' : messages[body?.action] || '설정 버전 ' + data.revision + ' · 시세 수집은 별도 화면에서 직접 시작합니다.';
      set('msg',notice);
      if (data.watch_blocked) fail('필수 감시 대상을 모두 배정하지 못했습니다. 수집 한도를 확인하세요.');
    } catch {
      if (pending !== ticket) return;
      current = null;
      set('msg','');
      fail('처리 결과를 확인할 수 없습니다. 다시 보내지 않았습니다. 새로고침하세요.');
    } finally {
      if (pending === ticket) {
        pending = null;
        ui('reload').disabled = false;
        ui('work').disabled = !current || finished;
      }
    }
  }
  function submit(action,values,suggest = false) {
    if (!editing() || pending) return;
    const body = command(current,action,values,crypto.randomUUID());
    if (!body) {
      fail('입력한 주제, 이름과 종목 코드 또는 선택한 설정을 확인하세요. 바뀐 내용은 새로고침 후 다시 확인할 수 있습니다.');
      return;
    }
    if (action === 'theme_draft') invalidate();
    request(body,suggest);
  }

  for (const tab of steps) click('tab-' + tab,() => step(tab));
  for (const key of ['text','market','theme-name','include','exclude']) ui(key).addEventListener('input',invalidate);
  ui('text').addEventListener('keydown',event => {
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) ui('preview').click();
  });
  click('new',() => { fillTheme(null); ui('text').focus(); });
  click('preview',() => submit('theme_draft',themeForm()));
  click('suggest',() => submit('theme_draft',themeForm(),true));
  for (const mode of ['save','apply']) click(mode,() => {
    if (hasDraft) submit('theme_save',{draft_id:current.draft?.id,apply:mode === 'apply'});
  });
  click('add',() => submit('theme_manual',{symbol:val('manual').toUpperCase(),apply:true}));
  for (const market of ['KR','US']) click('sync-' + market,() => submit('sync',{market}));
  change('old-themes',showThemes);
  change('old-recipes',showRecipes);
  click('create-theme',() => step('themes'));
  click('create-recipe',() => step('recipes'));
  click('reset',() => fillRecipe(null));
  click('recipe-save',() => submit('recipe_save',readRecipe()));
  change('theme',() => selectTheme());
  change('region',() => selectRegion());
  change('interval',() => selectPeriod());
  change('policy',meta);
  change('recipe',() => selectRecipe());
  change('account',selectAccount);
  click('all',() => {
    for (const box of ui('symbols').querySelectorAll('input')) box.checked = true;
    split();
  });
  for (const id of ['symbols','capital','cost']) ui(id).addEventListener('input',split);
  click('start',() => submit('start',watchForm()));
  click('reload',() => request());
  for (const tab of document.querySelectorAll('.screens [aria-controls]')) tab.addEventListener('click',() => {
    if (tab.id === 'show-instances') { request(); return; }
    pending = current = null;
    ui('work').disabled = true;
    ui('reload').disabled = false;
    fillTheme(null);
    for (const key of ['run-list','results','watch','members']) ui(key).replaceChildren();
  });
  document.addEventListener('argos-theme',event => {
    if (finished || typeof event.detail !== 'string' || event.detail.length > 120) return;
    get('show-instances').click();
    step('themes');
    const ticket = pending;
    if (ticket) ticket.topic = event.detail;
  });
})();
