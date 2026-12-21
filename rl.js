'use strict';

// 4.6 M–O. Display only results from the local research worker. No execution endpoints.
(() => {
  const strategies = {cash:'현금',hold:'보유',rule:'규칙',ppo:'PPO',recurrent:'Recurrent PPO'};
  const models = {both:'PPO + Recurrent PPO',ppo:'PPO',recurrent:'Recurrent PPO'};
  const kronos = {off:'사용 안 함',small:'Small',base:'Base'};
  const status = {queued:'대기',running:'학습 중',paused:'일시정지',failed:'실패',cancelled:'취소',completed:'완료'};
  const actions = {pause:'일시정지',cancel:'취소',resume:'이어 하기',retry:'다시 시도'};
  const transitions = {queued:['pause','cancel'],running:['pause','cancel'],paused:['resume','cancel'],
    failed:['retry'],cancelled:[],completed:[]};
  const limit = {epochs:[1,100],seed:[1,999999],threads:[1,16],ram_gb:[2,64],vram_gb:[1,24],
    cost_bps:[0,500],slip_bps:[0,200],capital:[100000,1e9]};
  const names = {epochs:'학습 반복 횟수',seed:'무작위 시드',threads:'CPU 스레드',ram_gb:'RAM',vram_gb:'VRAM',
    cost_bps:'왕복 비용',slip_bps:'편도 슬리피지',capital:'일별 원금'};
  const fields = ['source','dataset','symbol','interval','model','width','kronos','device','idle_only',...Object.keys(limit)];
  const int = (v,a=0,b=Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(v) && v>=a && v<=b;
  const text = v => typeof v === 'string' && !!v.trim();
  const idOk = v => text(v) && /^[a-f0-9]{32}$/.test(v);
  const code = v => text(v) && /^[0-9]{6}$/.test(v);
  const flag = v => typeof v === 'boolean';
  const active = job => ['queued','running','paused'].includes(job.status);
  const policy = row => row.strategy==='ppo' || row.strategy==='recurrent';
  const rowName = row => strategies[row.strategy] + (policy(row) && row.fills===0 ? ' (무거래)' : '');
  function validConfig(c) {
    return !!c && code(c.symbol) && (c.source === 'demo' ? c.dataset === '' : c.source === 'history' && idOk(c.dataset))
      && Object.hasOwn(models,c.model) && Object.hasOwn(kronos,c.kronos) && ['cpu','cuda'].includes(c.device)
      && [32,128,256].includes(c.width) && [1,5,15].includes(c.interval)
      && flag(c.idle_only) && Object.entries(limit).every(([k,v]) => int(c[k],...v));
  }
  function validReport(r) {
    if (!r || r.order_enabled!==false || !Array.isArray(r.rows) || !r.rows.length || !text(r.fingerprint) || !int(r.train_days,1)
        || !int(r.eval_days,1) || !Array.isArray(r.warnings) || !r.warnings.every(text)) return false;
    const keys = new Set(r.rows.map(row => row?.strategy));
    return keys.has('hold') && (keys.has('ppo') || keys.has('recurrent')) && keys.size === r.rows.length && r.rows.every(row => !!row &&
      Object.hasOwn(strategies,row.strategy) && Array.isArray(row.days) && row.days.length===r.eval_days &&
      row.days.every((d,i) => text(d?.day) && d.day===r.rows[0].days[i].day && Number.isFinite(d.return_pct)
        && Number.isFinite(d.profit)));
  }
  function validState(s) {
    return s?.order_enabled===false && int(s.revision) && validConfig(s.defaults) && !!s.usage
      && ['ready','cuda','small','base'].every(k=>flag(s.runtime?.[k]))
      && Array.isArray(s.datasets) && s.datasets.every(d=>text(d?.id) && Array.isArray(d.symbols) && d.symbols.every(code))
      && Array.isArray(s.jobs) && new Set(s.jobs.map(j=>j?.id)).size===s.jobs.length
      && s.jobs.every(j=>idOk(j?.id) && Object.hasOwn(status,j.status) && validConfig(j.config)
        && int(j.progress,0,100) && (j.status!=='completed' || validReport(j.report)));
  }
  function issue(s,c,sealed=false) {
    const rt = s.runtime;
    if (!rt.ready) return rt.reason || '이 PC에서 학습 환경을 확인할 수 없습니다.';
    if (!c) return '설정을 확인하세요.';
    if (!sealed && s.jobs.filter(active).length>=12) return '진행 중이거나 멈춘 실험이 12개입니다. 작업이 완료되거나 취소된 뒤 추가하세요.';
    if (!sealed && c.source==='history' && !s.datasets.some(d=>d.id===c.dataset && d.symbols.includes(c.symbol)))
      return '저장된 평가 자료와 해당 종목을 선택하세요.';
    if (c.source==='demo' && c.symbol!==s.defaults.symbol) return '합성 예제의 종목 코드를 확인하세요.';
    for (const [k,[lo,hi]] of Object.entries(limit)) {
      if (!int(c[k],lo,hi)) return names[k] + ' 항목에는 ' + lo.toLocaleString('ko-KR') + '~' +
        hi.toLocaleString('ko-KR') + ' 사이의 정수를 입력하세요.';
    }
    if (!validConfig(c)) return '학습 조건을 확인하세요.';
    if (c.kronos!=='off' && !rt[c.kronos]) return '선택한 Kronos 파일을 확인할 수 없습니다.';
    if (c.device==='cuda' && !rt.cuda) return 'CUDA를 사용할 수 없습니다. CPU로 변경하세요.';
    if (c.device==='cuda' && c.model==='ppo' && c.kronos==='off') return 'PPO 단독 실험에는 CPU를 선택하세요.';
    if (rt.cores && c.threads>rt.cores) return 'CPU 스레드 수가 장치의 한도를 넘습니다.';
    if (rt.ram_gb && c.ram_gb>rt.ram_gb) return 'RAM 한도가 이 PC의 전체 메모리를 넘습니다.';
    if (c.device==='cuda' && c.vram_gb>rt.vram_gb) return 'VRAM 한도가 그래픽카드의 전체 메모리를 넘습니다.';
    return '';
  }
  function allowed(s,job,action) {
    return !!job && transitions[job.status].includes(action)
      && (!['retry','resume'].includes(action) || !issue(s,job.config,true));
  }
  function command(s,action,value) {
    if (!validState(s)) return null;
    const head = {action,revision:s.revision};
    if (action==='submit') return issue(s,value) ? null : {...head,
      config:Object.fromEntries(fields.map(k=>[k,value[k]]))};
    const job = s.jobs.find(j=>j.id===value);
    if (!allowed(s,job,action)) return null;
    return {...head,id:job.id};
  }
  // A second run may be selected only when both the server's condition key and dates match.
  function compatible(a,b) {
    if (a?.status!=='completed' || b?.status!=='completed' || a.id===b.id) return false;
    const x=a.report, y=b.report;
    return validReport(x) && validReport(y) && x.fingerprint===y.fingerprint
      && a.data_id===b.data_id && x.eval_days===y.eval_days && x.train_days===y.train_days
      && ['symbol','interval','seed','epochs','cost_bps','slip_bps','capital','device'].every(k=>a.config[k]===b.config[k])
      && x.rows[0].days.every((d,i)=>d.day===y.rows[0].days[i].day);
  }
  const fmt = (v,unit='',digits=3) => Number.isFinite(v)
    ? v.toLocaleString('ko-KR',{maximumFractionDigits:digits})+unit : '—';
  const pct = v => fmt(v,'%',5);
  const pp = v => fmt(v,'%p',5);
  const duration = seconds => !Number.isFinite(seconds) ? '—' : seconds<60 ? fmt(seconds,'초',1) :
    Math.floor(seconds/60)+'분 '+Math.floor(seconds%60)+'초';
  if (typeof module!=='undefined') {
    module.exports = {validState,validConfig,validReport,command,issue,compatible,fmt,duration,rowName};
    return;
  }

  const ui = id => get('pq-'+id);
  const view = get('rl-view');
  if (!ui('form') || token==='offline' || location.protocol==='file:') return;
  const set = (id,v) => { ui(id).textContent=v ?? ''; };
  const val = id => ui(id).value;
  const on = (id,fn) => ui(id).addEventListener('click',fn);
  const stamp = t => t && Number.isFinite(+new Date(t)) ? clock.format(new Date(t)).slice(5) : '—';
  const gb = v => fmt(v,' GiB',2);
  const filters = ['all','active','failed'];
  let current=null, pending=null, timer=null, activeFilter='all', screen='work', initialized=false;
  let selected=null, comparison=null, exportTask=null;
  function options(id,rows,prefer=val(id)) {
    const picker=ui(id);
    if (picker.options.length!==rows.length || rows.some(([key,title],i)=>
        picker.options[i].value!==key || picker.options[i].textContent!==title)) {
      picker.replaceChildren(...rows.map(([key,title])=>new Option(title,key)));
    }
    if (rows.some(r=>r[0]===prefer)) picker.value=prefer;
    else picker.selectedIndex=0;
  }
  function metrics(container,rows) {
    container.replaceChildren(...rows.map(([title,value])=>{
      const item=element('div','');
      item.append(element('dt',title),element('dd',value ?? '—'));
      return item;
    }));
  }
  function badge(node,key,label) {
    node.textContent=label;
    node.dataset.status=key;
  }
  function config() {
    const c={source:val('source'),model:val('model'),kronos:val('kronos'),device:val('device'),
      width:Number(val('width')),interval:Number(val('interval')),idle_only:ui('idle_only').checked};
    c.symbol=c.source==='demo' ? current.defaults.symbol : val('symbol');
    c.dataset=c.source==='demo' ? '' : val('dataset');
    for (const name of Object.keys(limit)) c[name]=ui(name).valueAsNumber;
    return c;
  }
  function datasets(choose) {
    const previous=choose?.dataset ?? val('dataset');
    options('dataset',current.datasets.map(d=>[d.id,[d.start+' ~ '+d.end,d.source,d.id.slice(0,8)].filter(Boolean).join(' · ')]),previous);
    if (previous && previous!==val('dataset')) ui('dataset').selectedIndex=-1;
    const record=current.datasets.find(d=>d.id===val('dataset'));
    options('symbol',(record?.symbols || []).map(symbol=>[symbol,symbol]),choose?.symbol ?? val('symbol'));
  }
  function populate(c) {
    datasets(c);
    for (const key of ['source','model','width','device','kronos','interval',...Object.keys(limit)]) ui(key).value=c[key];
    ui('idle_only').checked=c.idle_only;
    permissions();
  }
  function permissions() {
    const writing=!!pending?.body;
    const locked=!current || writing || finished;
    ui('form').disabled=locked;
    ui('refresh').disabled=writing || finished;
    ui('reset').disabled=locked;
    ui('export').disabled=!selected || locked || !!exportTask;
    const jobIndex=new Map(current?.jobs.map(j=>[j.id,j]));
    for (const b of ui('jobs').querySelectorAll('button')) {
      const a=b.dataset.rlAction;
      b.disabled=locked || (a!=='open' && !allowed(current,jobIndex.get(b.dataset.id),a));
    }
    if (!current) return;
    const c=config(), rt=current.runtime, demo=c.source==='demo';
    ui('source').options[0].textContent='합성 예제 · '+current.defaults.symbol;
    ui('history').hidden=demo;
    ui('dataset').disabled=demo || !current.datasets.length;
    ui('symbol').disabled=demo || !ui('symbol').options.length;
    set('data-note',demo ? '합성 시세 12거래일 중 앞 8일로 학습하고 뒤 4일로 검증합니다.' :
      current.datasets.length ? '순차 평가를 마친 공개 구간의 시세입니다. 최종 평가 구간은 제외합니다.' :
        '순차 평가를 마친 과거 시세가 없습니다. 합성 예제로 먼저 실행할 수 있습니다.');
    const accel=c.model!=='ppo' || c.kronos!=='off';
    for (const option of ui('kronos').options) if (option.value!=='off') {
      option.disabled=!rt[option.value];
      option.textContent=kronos[option.value]+(option.disabled ? ' · 미설치' : '');
    }
    ui('device').options[1].disabled=!rt.cuda || !accel;
    ui('device').options[1].textContent=rt.cuda ? 'GPU · CUDA' : 'GPU · 사용 불가';
    ui('vram_gb').disabled=c.device!=='cuda';
    set('hint',(c.kronos==='off' ? '' : 'Kronos가 계산한 예측값을 입력에 추가합니다. ')+
      'PPO는 CPU에서 학습합니다.' + (accel ? ' 선택한 장치는 Recurrent PPO와 Kronos에 적용합니다.' : ''));
    set('cost-summary','왕복 '+fmt(c.cost_bps,'bp')+' · 편도 '+fmt(c.slip_bps,'bp'));
    set('budget-summary',fmt(c.threads,'스레드')+' · '+gb(c.ram_gb)+(c.device==='cuda' ? ' · VRAM '+gb(c.vram_gb) : ''));
    set('hardware','이 PC에서 사용할 수 있는 CPU '+fmt(rt.cores,'스레드')+' · RAM '+gb(rt.ram_gb)+
      (rt.cuda ? ' · VRAM '+gb(rt.vram_gb) : ''));
    const error=issue(current,c);
    set('issue',rt.ready ? error : '');
    ui('submit').disabled=!!error || locked;
  }
  function resources(s) {
    const rt=s.runtime,u=s.usage;
    badge(ui('ready'),rt.ready ? 'completed':'failed',rt.ready ? '학습 환경 준비됨' : '환경 확인 필요');
    set('unavailable',rt.ready ? '' : rt.reason || '학습 환경을 준비한 후 새로고침하세요.');
    set('blocked',s.blocked || '');
    set('device-name',[rt.gpu || 'GPU 정보 없음',rt.cuda ? 'CUDA 사용 가능' : 'CPU 전용'].join(' · '));
    const gauges=[['CPU',u.cpu_pct,100,pct],['GPU',u.gpu_pct,100,pct],
      ['RAM',u.ram_gb,rt.ram_gb,gb],['VRAM',u.vram_gb,rt.vram_gb,gb]];
    ui('gauges').replaceChildren(...gauges.map(([name,used,total,format])=>{
      const box=element('div',''), bar=element('div','','bar'), p=element('progress','');
      const valid=Number.isFinite(used) && Number.isFinite(total) && total>0;
      const title=format(used)+(format===gb && total ? ' / '+format(total) : '');
      p.max=valid ? total : 1;
      p.value=valid ? used : 0;
      p.setAttribute('aria-label',name+' 사용량');
      p.setAttribute('aria-valuetext',title);
      p.classList.toggle('pq-alert',valid && used>=total*.85);
      bar.append(element('strong',name),element('span',title));
      box.append(bar,p);
      return box;
    }));
    metrics(ui('usage'),[['경과 시간',duration(u.elapsed_s)],['최대 RAM',gb(u.peak_ram_gb)],['최대 VRAM',gb(u.peak_vram_gb)]]);
  }
  const label = c => c.symbol+' · '+c.interval+'분 · 폭 '+c.width+' · '+models[c.model]+
    (c.kronos!=='off' ? ' + Kronos '+kronos[c.kronos] : '');
  function jobs() {
    const all=current.jobs;
    const old=ui('jobs'), focused=old.contains(document.activeElement) ? document.activeElement.dataset : null;
    set('running','학습 중 '+all.filter(j=>j.status==='running').length+' · 대기 '+all.filter(j=>j.status==='queued').length);
    for (const f of filters) ui('filter-'+f).setAttribute('aria-pressed',String(activeFilter===f));
    const show=all.filter(j=>activeFilter==='all' || (activeFilter==='active' ? active(j) : ['failed','cancelled'].includes(j.status)));
    const priority = j => j.status==='running' ? 0 : active(j) ? 1 : 2;
    show.sort((a,b)=>priority(a)-priority(b));
    set('empty',show.length ? '' : all.length ? '이 상태에 해당하는 작업이 없습니다.' :
      '등록한 작업이 없습니다. 새 실험에서 자료와 학습 조건을 고른 뒤 대기열에 추가하세요.');
    old.replaceChildren(...show.map(j=>{
      const item=element('li',''), heading=element('div','','bar'), tag=element('span','','pq-tag');
      item.dataset.id=j.id;
      item.dataset.status=j.status;
      badge(tag,j.status,status[j.status]+(active(j) ? ' · '+j.progress+'%' : ''));
      heading.append(element('strong',label(j.config)),tag);
      const context=[j.config.source==='demo' ? '합성' : '과거 시세',j.config.epochs+'회', '시드 '+j.config.seed,
        j.config.device.toUpperCase(),stamp(j.created_at)+' KST',j.id.slice(0,8)];
      item.append(heading,element('small',context.join(' · ')));
      if (active(j)) {
        const bar=element('progress','');
        bar.max=100; bar.value=j.progress;
        bar.setAttribute('aria-label',label(j.config)+' 진행률');
        item.append(bar);
      }
      if (j.message) item.append(element('p',j.message,j.status==='failed' ? 'ops-error' : 'pq-msg'));
      if (j.status==='paused' || j.status==='failed') {
        const reason=issue(current,j.config,true);
        if (reason) item.append(element('p',reason,'ops-note'));
      }
      const controls=element('div','','pq-actions');
      for (const a of j.status==='completed' ? ['open'] : transitions[j.status]) {
        const button=element('button', actions[a] || '성과 보기',a==='cancel' ? 'ops-stop' : '');
        button.dataset.rlAction=a;
        button.dataset.id=j.id;
        controls.append(button);
      }
      item.append(controls);
      return item;
    }));
    if (focused) old.querySelector('button[data-id="'+focused.id+'"][data-rl-action="'+focused.rlAction+'"]')?.focus({preventScroll:true});
  }
  const done = () => current?.jobs.filter(j=>j.status==='completed') || [];
  const title = j => stamp(j.created_at)+' · '+label(j.config)+' · '+j.id.slice(0,8);
  const series = () => [
    ...selected.report.rows.map(row=>({row,title:(comparison && policy(row) ? 'A · ' : '')+rowName(row)})),
    ...(comparison?.report.rows || []).filter(policy).map(row=>({row,title:'B · '+rowName(row),second:true}))
  ];
  function table() {
    const rows=series();
    ui('table').replaceChildren(...rows.map(({row:r,title,second})=>{
      const tr=element('tr','',second ? 'pq-compare' : policy(r) ? 'pq-picked' : '');
      const items=[title,pct(r.return_pct),pp(r.excess_hold_pp),pct(r.max_drawdown_pct),fmt(r.profit,'원'),fmt(r.costs,'원'),
        pct(r.turnover_pct),pct(r.exposure_pct),fmt(r.fills,'회'),fmt(r.unfilled,'회')];
      tr.append(...items.map(v=>element('td',v)));
      return tr;
    }));
    const bands=rows.filter(({row})=>row.strategy!=='hold' && Number.isFinite(row.excess_hold_pp));
    const range=Math.max(.0001,...bands.flatMap(({row:r})=>[r.excess_hold_pp,r.ci_low,r.ci_high])
      .filter(Number.isFinite).map(Math.abs))*1.08;
    const position=v=>50+50*v/range;
    ui('bands').replaceChildren(...bands.map(({row:r,title,second})=>{
      const entry=element('div','',second ? 'pq-band pq-compare' : 'pq-band');
      const plot=element('div','','pq-band-plot');
      plot.setAttribute('aria-hidden','true');
      const has=Number.isFinite(r.ci_low) && Number.isFinite(r.ci_high) && r.ci_low<=r.ci_high;
      if (has) {
        const line=element('i','');
        line.style.left=position(r.ci_low)+'%';
        line.style.width=(position(r.ci_high)-position(r.ci_low))+'%';
        plot.append(line);
      }
      const dot=element('b','');
      dot.style.left=position(r.excess_hold_pp)+'%';
      plot.append(dot);
      const value=element('div','','pq-bands-value');
      value.append(element('strong',pp(r.excess_hold_pp)),
        element('small',has ? pp(r.ci_low)+' ~ '+pp(r.ci_high) : '구간 산출 보류'));
      entry.append(element('span',title),plot,value);
      return entry;
    }));
    // Labels are not keys. A second PPO run needs its own series even when names match.
    const traces=rows.filter(x=>policy(x.row));
    options('strategy',traces.map(({row,title,second})=>[(second ? 'B':'A')+row.strategy,title]));
    daily();
  }

  function daily() {
    if (!selected || screen!=='results') return;
    const all=series();
    const target=all.find(s=>((s.second ? 'B':'A')+s.row.strategy)===val('strategy'));
    const traces=[target,all.find(s=>s.row.strategy==='hold'),all.find(s=>s.row.strategy==='rule')].filter(Boolean);
    const colors=['#215bce','#a85b02','#0b7b69'];
    const days=traces[0]?.row.days || [];
    const header=element('tr','');
    header.append(element('th','거래일'),...traces.map(s=>element('th',s.title+' · 수익률 / 손익')));
    ui('days-head').replaceChildren(header);
    ui('days').replaceChildren(...days.map((d,i)=>{
      const row=element('tr','');
      row.append(element('td',d.day),...traces.map(({row:r})=>element('td',
        pct(r.days[i].return_pct)+' / '+fmt(r.days[i].profit,'원'))));
      return row;
    }));
    ui('legend').replaceChildren(...traces.map(({title},i)=>{
      const key=element('span',title), marker=element('i','');
      marker.style.background=colors[i];
      key.prepend(marker);
      return key;
    }));
    if (!days.length) { set('chart','검증 시세가 없습니다.'); return; }
    const values=traces.flatMap(({row:r})=>r.days.map(d=>d.return_pct));
    const lo=Math.min(0,...values), hi=Math.max(0,...values);
    const width=Math.max(204,ui('chart').clientWidth), height=202, left=66, right=width-13;
    const x=i=>days.length===1 ? (left+right)/2 : left+i*(right-left)/(days.length-1);
    const y=v=>lo===hi ? 91 : 14+146*(hi-v)/(hi-lo);
    function svg(name,attrs,content) {
      const n=document.createElementNS('http://www.w3.org/2000/svg',name);
      for (const [k,v] of Object.entries(attrs)) n.setAttribute(k,String(v));
      if (content!==undefined) n.textContent=content;
      return n;
    }
    const chart=svg('svg',{viewBox:'0 0 '+width+' '+height,role:'img','aria-label':'일별 검증 수익률 추이. 아래 일별 표에서 값을 확인할 수 있습니다.'});
    for (const axis of new Set([hi,0,lo])) {
      chart.append(svg('line',{x1:left,y1:y(axis),x2:right,y2:y(axis),stroke:axis===0?'#8fa0b4':'#e2e8ef'}));
      if (axis===0 || Math.abs(y(axis)-y(0))>15) {
        chart.append(svg('text',{x:left-6,y:y(axis)+4,'font-size':11,fill:'#586b81','text-anchor':'end'},fmt(axis,'%',3)));
      }
    }
    const step=Math.max(1,Math.ceil((days.length-1)/Math.max(1,Math.floor((right-left)/65))));
    days.forEach((d,i)=>{
      if (i!==0 && i!==days.length-1 && (i%step || days.length-1-i<step)) return;
      chart.append(svg('text',{x:x(i),y:188,'text-anchor':i===days.length-1 && days.length>1 ? 'end' : 'middle',
        'font-size':11,fill:'#586b81'},d.day.slice(5)));
    });
    for (let k=traces.length-1;k>=0;k--) {
      const trace=traces[k], points=trace.row.days.map((d,i)=>x(i)+','+y(d.return_pct)).join(' ');
      chart.append(svg('polyline',{points,stroke:colors[k],fill:'none','stroke-width':k===0?2.6:1.7,
        'stroke-linejoin':'round','stroke-dasharray':k===1?'6 3':k===2?'2 3':'none'}));
      if (days.length<=36) trace.row.days.forEach((d,i)=>{
        const dot=svg('circle',{cx:x(i),cy:y(d.return_pct),r:k===0?3.5:2.6,fill:colors[k],stroke:'white'});
        dot.append(svg('title',{},d.day+' · '+trace.title+' '+pct(d.return_pct)));
        chart.append(dot);
      });
    }
    ui('chart').replaceChildren(chart);
  }

  function details(j,prefix) {
    const c=j.config, r=j.report, box=element('div','','pq-meta');
    const data=[
      ['작업 번호',j.id],['시작 설정',label(c)],['전체 기간',r.start+' ~ '+r.end],
      ['데이터 출처',c.source==='demo' ? '합성 예제' : r.origin || '과거 시세'],['시드 / 학습 반복',c.seed+' / '+c.epochs+'회'],
      ['원금과 비용',fmt(c.capital,'원')+' · 왕복 '+c.cost_bps+'bp · 편도 '+c.slip_bps+'bp'],
      ['자원 한도',c.threads+'스레드 · RAM '+gb(c.ram_gb)+(c.device==='cuda'?' · VRAM '+gb(c.vram_gb):'')],
      ['소요 시간',duration(r.elapsed_s)],['최대 RAM / VRAM',gb(r.peak_ram_gb)+' / '+gb(r.peak_vram_gb)],
      ['장치',r.device_name],['Python / PyTorch',(r.python || '—')+' / '+(r.torch || '—')],
      ['데이터 식별자',j.data_id],['비교 조건',r.fingerprint],['학습 버전',r.version],['학습 식별자',r.signature]
    ];
    if (r.kronos) data.push(['예측 특성',r.kronos.model+' · '+String(r.kronos.device).toUpperCase()],['예측 모델 식별자',r.kronos.model_id],
      ['예측 수 / 배치 수',fmt(r.kronos.forecasts)+' / '+fmt(r.kronos.batches)],
      ['예측 처리 시간',fmt(r.kronos.elapsed_ms,'ms')],['예측 결과 식별자',r.kronos.forecast_id]);
    const list=element('dl','');
    metrics(list,data);
    box.append(element('h3',prefix+stamp(j.created_at)+' KST'),list);
    for (const net of r.training || []) {
      const detail=element('details',''), summary=element('summary',strategies[net.strategy]+' 학습 기록');
      const dl=element('dl','');
      metrics(dl,[['장치 / 소요 시간',String(net.device).toUpperCase()+' / '+duration(net.seconds)],
        ['단계 수 / 매개변수 수',fmt(net.steps)+' / '+fmt(net.parameters)],['학습 반복 / 복구 지점',fmt(net.epochs)+' / '+fmt(net.resumed_epochs)],
        ['마지막 손실',fmt(net.loss,'',7)],['모델 파일',net.artifact],['SHA-256',net.sha256]]);
      detail.append(summary,dl);
      box.append(detail);
    }
    return box;
  }
  function report(prefer=selected?.id,other=comparison?.id) {
    const completed=done();
    selected=completed.find(j=>j.id===prefer) || completed[0] || null;
    const pairs=completed.filter(j=>compatible(selected,j));
    comparison=pairs.find(j=>j.id===other) || null;
    ui('no-report').hidden=!!selected;
    ui('report').hidden=!selected;
    if (!selected) return;
    options('primary',completed.map(j=>[j.id,title(j)]),selected.id);
    options('secondary',[['','추가 비교 안 함'],...pairs.map(j=>[j.id,title(j)])],comparison?.id || '');
    ui('secondary').disabled=!pairs.length;
    set('match',comparison ? 'A 폭 '+selected.config.width+' · B 폭 '+comparison.config.width+
      ' · 입력 시세와 검증 조건이 같습니다. 현금·보유·규칙 행은 공통입니다. JSON은 A의 결과를 저장합니다.' :
      pairs.length ? '시세·기간·비용·원금·학습 횟수·시드·연산 장치가 같은 실험만 추가할 수 있습니다.' :
      '동일한 입력과 검증 조건의 다른 실험이 없습니다. 조건이 다른 성과는 합산하지 않습니다.');
    const r=selected.report, c=selected.config;
    metrics(ui('facts'),[['자료',c.symbol+' · '+c.interval+'분봉'],['학습 / 검증',r.train_days+'일 / '+r.eval_days+'일'],
      ['검증 기간',r.eval_start+' ~ '+r.end],['비용 / 슬리피지',c.cost_bps+'bp / '+c.slip_bps+'bp']]);
    const warnings=new Map();
    for (const [prefix,list] of [['A',r.warnings],['B',comparison?.report.warnings || []]]) {
      for (const message of list) warnings.set(message,comparison && !warnings.has(message) ? prefix+' · ' : '');
    }
    ui('warnings').replaceChildren(...[...warnings].map(([message,prefix])=>element('li',prefix+message)));
    ui('warnings').hidden=!warnings.size;
    ui('details').className=comparison?'pq-details-pair':'';
    ui('details').replaceChildren(details(selected,comparison?'A · ':''),...(comparison?[details(comparison,'B · ')]:[]));
    table();
  }

  function tab(id,preferred) {
    screen=id;
    for (const k of ['work','results']) {
      ui('tab-'+k).setAttribute('aria-pressed',String(id===k));
      ui(k).hidden=id!==k;
    }
    if (id==='results' && current) report(preferred,preferred ? null : comparison?.id);
    permissions();
  }
  function fail(reason) {
    set('error',reason);
    ui('error').focus({preventScroll:true});
  }
  function stopWatching() {
    clearTimeout(timer);
    pending?.controller.abort();
    pending=null;
  }
  const visible = () => !view.hidden && !document.hidden && !finished;
  function draw(s) {
    const changed=s.revision!==current?.revision;
    current=s;
    if (!initialized) { populate(s.defaults); initialized=true; }
    else datasets();
    resources(s);
    jobs();
    set('updated','갱신 '+clock.format(new Date()).slice(-8)+' KST');
    set('count',done().length);
    if (screen==='results' && changed) report();
  }
  // A manual action may supersede a GET. Never replay a POST, even if the window closes.
  async function request(body=null) {
    if (!visible() || pending?.body) return;
    stopWatching();
    const ticket=pending={body,controller:new AbortController()};
    const timeout=setTimeout(()=>ticket.controller.abort(),45000);
    const opts={cache:'no-store',redirect:'error',mode:'same-origin',signal:ticket.controller.signal,
      headers:{'X-Argos-Session':token}};
    if (body) {
      opts.method='POST';
      opts.headers['Content-Type']='application/json';
      opts.body=JSON.stringify(body);
      permissions();
      set('message','요청을 처리하고 있습니다.');
    }
    set('error','');
    try {
      const response=await fetch('/rl',opts);
      const s=await response.json();
      if (pending!==ticket || !visible()) return;
      set('message','');
      if (!response.ok) {
        if (![400,422].includes(response.status)) current=null;
        fail((s?.error || '요청을 처리할 수 없습니다.')+(current ? '' : ' 새로고침으로 현재 상태를 확인하세요.'));
        return;
      }
      if (!validState(s)) throw new Error('invalid research state');
      draw(s);
      set('message',s.message);
      if (body?.action==='submit') {
        activeFilter='all';
        jobs();
      }
      if (s.error) fail(s.error);
    } catch {
      if (pending!==ticket || !visible()) return;
      current=null;
      set('message','');
      fail('학습 상태를 읽지 못했습니다. 새로고침하세요. 작업을 다시 요청하지 않았습니다.');
    } finally {
      clearTimeout(timeout);
      if (pending===ticket) {
        pending=null;
        permissions();
        if (visible() && current?.jobs.some(j=>['queued','running'].includes(j.status))) {
          timer=setTimeout(()=>request(),2000);
        }
      }
    }
  }

  async function save() {
    if (!selected || !current || !visible() || exportTask) return;
    const id=selected.id;
    const task=exportTask=new AbortController();
    const timeout=setTimeout(()=>task.abort(),60000);
    permissions();
    try {
      const res=await fetch('/rl/export?id='+id,{cache:'no-store',redirect:'error',mode:'same-origin',
        headers:{'X-Argos-Session':token},signal:task.signal});
      if (!res.ok) throw new Error('export rejected');
      const obj=await res.json();
      if (!visible() || task!==exportTask || selected?.id!==id || screen!=='results') return;
      if (obj.order_enabled!==false || obj.job?.id!==id || obj.job?.status!=='completed') throw new Error('unexpected job');
      const url=URL.createObjectURL(new Blob([JSON.stringify(obj)],{type:'application/json'}));
      const a=element('a','');
      a.href=url;
      a.download='argos-rl-'+id+'.json';
      a.click();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
    } catch {
      if (task===exportTask && visible()) fail('결과 파일을 확인할 수 없습니다. 새로고침 후 다시 시도하세요.');
    } finally {
      clearTimeout(timeout);
      if (task===exportTask) { exportTask=null; permissions(); }
    }
  }

  function suspend() {
    stopWatching();
    exportTask?.abort();
    exportTask=null;
    current=null;
    permissions();
  }
  on('refresh',()=>request());
  on('tab-work',()=>tab('work'));
  on('tab-results',()=>tab('results'));
  on('create',()=>tab('work'));
  on('reset',()=>{ if (current) populate(current.defaults); });
  on('submit',()=>{
    if (!current) return;
    const body=command(current,'submit',config());
    if (body) request(body);
    else fail('실험 조건을 확인하세요.');
  });
  ui('form').addEventListener('input',event=>{
    if (!current) return;
    if (event.target===ui('dataset') || event.target===ui('source')) datasets();
    if (val('model')==='ppo' && val('kronos')==='off') ui('device').value='cpu';
    permissions();
  });
  for (const filter of filters) on('filter-'+filter,()=>{
    activeFilter=filter;
    if (current) { jobs(); permissions(); }
  });
  ui('jobs').addEventListener('click',event=>{
    const button=event.target.closest('button[data-rl-action]');
    if (!button || button.disabled || !current) return;
    const {rlAction:action,id}=button.dataset;
    if (action==='open') {
      tab('results',id);
      ui('tab-results').scrollIntoView({block:'center'});
      return;
    }
    const body=command(current,action,id);
    if (!body) { fail('작업 상태가 변경됐습니다. 새로고침하세요.'); return; }
    if (action==='cancel' && !confirm('이 학습 작업을 취소할까요? 완료한 다른 실험은 유지됩니다.')) return;
    request(body);
  });
  ui('primary').addEventListener('change',()=>{ if (current) report(val('primary'),null); });
  ui('secondary').addEventListener('change',()=>{ if (current) report(val('primary'),val('secondary')); });
  ui('strategy').addEventListener('change',daily);
  on('export',save);
  let lastWidth=0;
  new ResizeObserver(()=>{
    const width=ui('chart').clientWidth;
    if (width>0 && width!==lastWidth) { lastWidth=width; daily(); }
  }).observe(ui('chart'));
  for (const button of document.querySelectorAll('.screens [aria-controls]')) button.addEventListener('click',()=>{
    if (button.id==='show-rl') request();
    else if (current || pending || exportTask) suspend();
  });
  document.addEventListener('visibilitychange',()=>{
    if (!visible()) suspend();
    else request();
  });
})();
