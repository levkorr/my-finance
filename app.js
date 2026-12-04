'use strict';

// iOS Safari may ignore viewport zoom limits. Block WebKit's page zoom
// gestures as well, without cancelling single-finger scrolling or swipes.
const preventPageZoom = event => {
  if (event.cancelable) event.preventDefault();
};
for (const name of ['gesturestart', 'gesturechange']) {
  document.addEventListener(name, preventPageZoom, { passive: false });
}
for (const name of ['touchstart', 'touchmove']) {
  document.addEventListener(name, event => {
    if (event.touches.length > 1) preventPageZoom(event);
  }, { passive: false });
}
document.addEventListener('dblclick', preventPageZoom, { passive: false });

// Suppress selection and long-press context menus outside editable controls.
// Do not cancel touch or pointer events: scrolling, chart taps and swipes remain native.
function allowTextEditing(target) {
  const element = target instanceof Element ? target : target?.parentElement;
  return Boolean(element && (element.isContentEditable || element.closest('input, textarea, select')));
}
for (const name of ['selectstart', 'contextmenu']) {
  document.addEventListener(name, event => {
    if (!allowTextEditing(event.target) && event.cancelable) event.preventDefault();
  });
}



const $ = s => document.querySelector(s);
const main = $('#main');
const modal = $('#modal');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const uid = () => crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
const today = () => {
  const d = new Date();
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};

const CATEGORY_ICON_CHOICES = ['🍔','🛒','🚕','🚇','☕','🎓','🎬','💊','🏠','🎁','👕','💻','📚','🏋️','✈️','🐈','🧾','💡','📦','🧩'];
const defaultCategories = () => ([
  ['Продукты', '🛒'],
  ['Транспорт', '🚕'],
  ['Кафе', '☕'],
  ['Учёба', '🎓'],
  ['Развлечения', '🎬'],
  ['Другое', '🧩']
].map(([name, icon]) => ({ id: uid(), name, icon, enabled: true })));

const initial = () => ({
  version: 2,
  currency: 'RUB',
  categories: defaultCategories(),
  transactions: []
});

let db, state, tab = 'home', busy = false;

const money = n => new Intl.NumberFormat('ru-RU', { style: 'currency', currency: state.currency, maximumFractionDigits: 2 }).format(n / 100);
const cents = v => Math.round(Number(String(v).replace(',', '.')) * 100);
const valid = n => Number.isSafeInteger(n) && n > 0 && n <= 1e14;
const datefmt = d => d ? new Date(d + 'T12:00:00').toLocaleDateString('ru-RU') : 'Без срока';

function migrate(input) {
  const base = input && typeof input === 'object' ? structuredClone(input) : initial();
  if (!Array.isArray(base.categories)) base.categories = defaultCategories();
  if (!Array.isArray(base.transactions)) base.transactions = [];
  if (!base.currency) base.currency = 'RUB';

  base.categories = base.categories.map((c, i) => ({
    id: typeof c.id === 'string' && c.id ? c.id : uid(),
    name: typeof c.name === 'string' && c.name.trim() ? c.name.trim() : `Категория ${i + 1}`,
    icon: typeof c.icon === 'string' && c.icon.trim() ? c.icon.trim() : (c.name === 'Другое' ? '🧩' : CATEGORY_ICON_CHOICES[i % CATEGORY_ICON_CHOICES.length]),
    enabled: typeof c.enabled === 'boolean' ? c.enabled : true
  }));

  // Templates were retired in v15; all transactions and adjustments remain intact.
  delete base.templates;
  base.transactions = base.transactions.map(t => ({
    id: typeof t.id === 'string' && t.id ? t.id : uid(),
    created: Number.isFinite(t.created) ? t.created : Date.now(),
    type: t.type,
    amount: t.amount,
    date: t.date,
    category: typeof t.category === 'string' ? t.category : '',
    person: typeof t.person === 'string' ? t.person : '',
    due: typeof t.due === 'string' ? t.due : '',
    direction: typeof t.direction === 'string' ? t.direction : '',
    note: typeof t.note === 'string' ? t.note : '',
    ...(typeof t.sourceAccount === 'string' ? {sourceAccount:t.sourceAccount} : {}),
    expectedCompensation: t.type === 'expense' && t.expectedCompensation === true,
    split: Array.isArray(t.split) ? t.split.map(p=>({id:p.id,name:p.name,amount:p.amount})) : [],
    adjustments: Array.isArray(t.adjustments) ? t.adjustments.map(a => ({
      id: typeof a.id === 'string' && a.id ? a.id : uid(),
      amount: a.amount,
      date: a.date,
      ...(a.participantId ? {participantId:a.participantId} : {})
    })) : []
  }));

  base.version = 2;
  return base;
}

function openDB() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('my-finance', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('data');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function read() {
  return new Promise((resolve, reject) => {
    const r = db.transaction('data').objectStore('data').get('state');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function write(data) {
  return new Promise((resolve, reject) => {
    const t = db.transaction('data', 'readwrite');
    t.objectStore('data').put(data, 'state');
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

async function change(fn) {
  if (busy) return false;
  busy = true;
  try {
    const next = structuredClone(state);
    fn(next);
    next.version = 2;
    await write(next);
    state = next;
    render();
    return true;
  } catch (e) {
    alert('Не удалось сохранить: ' + e.message);
    return false;
  } finally {
    busy = false;
  }
}

const catObj = t => state.categories.find(c => c.id === t.category);
const catName = t => catObj(t)?.name || 'Без категории';
const catIcon = t => catObj(t)?.icon || '📁';
const catDisplay = t => `${catIcon(t)} ${catName(t)}`;
const rep = t => (t.adjustments || []).reduce((s, a) => s + a.amount, 0);
const remain = t => t.amount - rep(t);
const splitPeople = t => t.split || [];
const receivedFrom = (t,id) => (t.adjustments||[]).filter(a=>a.participantId===id).reduce((s,a)=>s+a.amount,0);
const shareRemaining = (t,p) => p.amount-receivedFrom(t,p.id);
const splitTotal = t => splitPeople(t).reduce((s,p)=>s+p.amount,0);
const unassignedRefunds = t => (t.adjustments||[]).filter(a=>!a.participantId).reduce((s,a)=>s+a.amount,0);
const pendingAmount = t => t.type !== 'expense' ? 0 : splitPeople(t).length ? splitPeople(t).reduce((s,p)=>s+shareRemaining(t,p),0) : t.expectedCompensation ? remain(t) : 0;
const awaitingCompensation = t => pendingAmount(t)>0;
const types = { expense: 'Расход', debt: 'Долг', income: 'Доход' };
// Self-contained, matching 24px outline icons; no external assets.
const outlineIcon = (paths, className = 'nav-icon') => `<svg class="${className}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
const tabs = [
  ['home', outlineIcon('<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>'), 'Главная'],
  ['stats', outlineIcon('<path d="M12 3v9h9A9 9 0 0 0 12 3Z"/><path d="M8 4a9 9 0 1 0 12 12"/>'), 'Статистика'],
  ['debts', outlineIcon('<circle cx="9" cy="7.5" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2H3zM16 4.6a3 3 0 0 1 0 5.8M18 13a5 5 0 0 1 3 4.6V20h-3"/>'), 'Долги'],
  ['settings', outlineIcon('<path d="m10 3-.6 2.3-1.5.9-2.3-.6-2 3.5 1.7 1.7v1.8l-1.7 1.7 2 3.5 2.3-.6 1.5.9.6 2.9h4l.6-2.9 1.5-.9 2.3.6 2-3.5-1.7-1.7v-1.8l1.7-1.7-2-3.5-2.3.6-1.5-.9L14 3z"/><circle cx="12" cy="12" r="3"/>'), 'Настройки']
];
const plusIcon = outlineIcon('<path d="M12 5v14M5 12h14"/>', 'plus-icon');

function expenseTitle(t) {
  return t.note ? `${catDisplay(t)} — ${t.note}` : catDisplay(t);
}

function item(t, grouped = false, displayAmount = undefined) {
  const label = t.type === 'expense' ? expenseTitle(t) : (t.person || types[t.type]);
  const status = t.type === 'debt'
    ? (remain(t) === 0 ? 'Закрыт' : t.direction === 'given' ? 'Мне должны' : 'Я должен') + (t.due && remain(t) > 0 ? ' · до ' + datefmt(t.due) : '')
    : awaitingCompensation(t)
      ? (rep(t) ? 'Частично возмещено · Должны скомпенсировать' : 'Должны скомпенсировать')
      : t.type === 'expense' && rep(t)
        ? (remain(t) === 0 ? 'Скомпенсировано' : 'Частично возмещено') : '';
  const compensated = t.type === 'expense' && rep(t) > 0 && remain(t) === 0;
  const sub = [grouped === true ? '' : datefmt(t.date), status].filter(Boolean).join(' · ');
  const sign = t.type === 'expense' || (t.type === 'debt' && t.direction === 'given') ? '−' : '+';
  return `<button class="item" data-detail="${esc(t.id)}"><span class="wrap"><strong>${esc(label)}</strong>${sub ? `<small class="${compensated ? 'positive' : ''}">${esc(sub)}</small>` : ''}</span><strong class="item-amount ${sign === '+' ? 'positive' : ''}">${sign}${money(displayAmount ?? (t.type === 'income' ? t.amount : remain(t)))}</strong></button>`;
}

function dayTitle(date) {
  const options = { day: 'numeric', month: 'long' };
  if (date.slice(0, 4) !== today().slice(0, 4)) options.year = 'numeric';
  return new Intl.DateTimeFormat('ru-RU', options).format(new Date(date + 'T12:00:00'));
}

function dailyOperations(ts) {
  if (!ts.length) return '<div class="card empty">Пока нет операций</div>';
  const groups = new Map();
  for (const t of ts) {
    if (!groups.has(t.date)) groups.set(t.date, []);
    groups.get(t.date).push(t);
  }
  return [...groups.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([date, entries]) => {
    const spent = entries.filter(t => t.type === 'expense').reduce((sum, t) => sum + remain(t), 0);
    return `<section class="day-group"><div class="day-header"><h2>${esc(dayTitle(date))}</h2>${spent > 0 ? `<span class="day-total" aria-label="Расходы за день">−${money(spent)}</span>` : ''}</div><div class="card day-card">${entries.map(t => item(t, true)).join('')}</div></section>`;
  }).join('');
}

// Statistics are grouped by the original purchase date, including later refunds.
let statsMonth = today().slice(0, 7), statsMode = 'net';
const statsColors = ['#3478f6','#34c759','#ff9500','#af52de','#ff6482','#5ac8fa','#a2845e','#8e8e93','#ffcc00','#5856d6','#00c7be','#ff453a'];
const statsNamedColors = new Map([['еда','#3478f6'],['авто','#ff9500'],['другое','#af52de'],['одежда','#ff6482'],['транспорт','#34c759'],['переводы','#5ac8fa'],['наличные','#a2845e']]);
const statMonthName = m => {
  const label = new Intl.DateTimeFormat('ru-RU', {month:'long',year:'numeric'}).format(new Date(m+'-01T12:00:00')).replace(/\s*г\.?$/, '');
  return label.charAt(0).toUpperCase()+label.slice(1);
};
function shiftMonth(m, delta) {
  const [y,n] = m.split('-').map(Number);
  const d = new Date(y,n-1+delta,1,12);
  return String(d.getFullYear()).padStart(4,'0')+'-'+String(d.getMonth()+1).padStart(2,'0');
}
function statMonths() {
  const keys = [today().slice(0,7), statsMonth, ...state.transactions.map(t=>t.date.slice(0,7))].sort();
  const result=[];
  for (let m=keys[0];m<=keys[keys.length-1];m=shiftMonth(m,1)) result.push(m);
  return result;
}
const statValue = t => statsMode==='gross' ? t.amount : remain(t);
const statCatKey = t => catObj(t)?.id || '';
function monthlyStats(month, transactions=state.transactions, mode=statsMode) {
  const [y,m] = month.split('-').map(Number);
  const count = new Date(y,m,0,12).getDate();
  const days = Array(count).fill(0), groups = new Map();
  let gross=0, refunded=0, income=0, pending=0;
  for(const t of transactions) {
    if(t.date.slice(0,7)!==month) continue;
    if(t.type==='income') { income+=t.amount; continue; }
    if(t.type!=='expense') continue;
    gross+=t.amount; refunded+=rep(t);
    if(awaitingCompensation(t)) pending+=pendingAmount(t);
    const value=mode==='gross'?t.amount:remain(t);
    days[Number(t.date.slice(8,10))-1]+=value;
    const key=statCatKey(t);
    if(!groups.has(key)) {
      const index=state.categories.findIndex(c=>c.id===key);
      groups.set(key,{key,name:catName(t),icon:catIcon(t),color:statsNamedColors.get(catName(t).toLowerCase())||statsColors[(index<0?7:index)%statsColors.length],value:0});
    }
    groups.get(key).value+=value;
  }
  const net=gross-refunded, total=mode==='gross'?gross:net;
  const categories=[...groups.values()].filter(c=>c.value>0).sort((a,b)=>b.value-a.value||a.name.localeCompare(b.name,'ru'));
  const now=today();
  const elapsed=month===now.slice(0,7)?Math.max(Number(now.slice(8)),...days.map((v,i)=>v>0?i+1:0)):count;
  return {gross,refunded,income,pending,net,total,days,categories,elapsed};
}
function statsDonut(s) {
  const r=94, circumference=2*Math.PI*r;
  let offset=0;
  const arcs=s.categories.map((c,i)=>{
    const len=c.value/s.total*circumference;
    const gap=s.categories.length===1?0:Math.min(3,len*.22);
    const arc=`<circle class="stats-arc" data-stats-cat="${esc(c.key)}" cx="120" cy="120" r="${r}" fill="none" stroke="${c.color}" stroke-width="23" stroke-dasharray="${Math.max(0,len-gap)} ${circumference}" stroke-dashoffset="${-offset-gap/2}" transform="rotate(-90 120 120)"><title>${esc(c.name)}: ${esc(money(c.value))}</title></circle>`;
    offset+=len; return arc;
  }).join('');
  const legend=s.categories.map(c=>`<button class="stats-category" data-stats-cat="${esc(c.key)}"><span class="stats-dot" style="background:${c.color}"></span><span class="stats-cat-name">${esc(c.icon)} ${esc(c.name)}</span><small>${(100*c.value/s.total).toLocaleString('ru-RU',{maximumFractionDigits:1})}%</small><strong>${money(c.value)}</strong></button>`).join('');
  return `<div class="stats-donut"><svg viewBox="0 0 240 240" aria-hidden="true"><circle cx="120" cy="120" r="${r}" fill="none" stroke="var(--bg)" stroke-width="23"/>${arcs}</svg><div class="stats-donut-center"><small>Всего</small><strong>${money(s.total)}</strong><small>${s.total?'100%':'0%'}</small></div></div>${legend||'<div class="empty">Нет расходов за месяц</div>'}`;
}
function statsAxis(n) {
  if(n>=100000) return (n/100000).toLocaleString('ru-RU',{maximumFractionDigits:1})+'к';
  return (n/100).toLocaleString('ru-RU',{maximumFractionDigits:2});
}
function statsBars(s) {
  const highest=Math.max(0,...s.days), raw=Math.max(100,highest/4), magnitude=10**Math.floor(Math.log10(raw));
  const step=([1,2,2.5,5,10].find(v=>v*magnitude>=raw)||10)*magnitude, max=step*4;
  const grid=Array.from({length:5},(_,i)=>`<div class="stats-gridline" style="top:${i*25}%"><small>${statsAxis(max-i*step)}</small></div>`).join('');
  const bars=s.days.map((value,i)=>`<button class="stats-day ${value?'':'stats-zero'}" data-stats-day="${i+1}" aria-label="${i+1} число: ${esc(money(value))}" title="${i+1} число: ${esc(money(value))}"><span class="stats-column" style="height:${value/max*100}%"></span>${i===0||(i+1)%5===0||(i+1===s.days.length && i%5>=2)?`<small class="stats-day-label">${i+1}</small>`:''}</button>`).join('');
  return `<div class="stats-plot"><div class="stats-gridlines">${grid}</div><div class="stats-columns" style="grid-template-columns:repeat(${s.days.length},minmax(0,1fr))">${bars}</div></div><div class="stats-metrics"><div><small>Среднее за день</small><strong>${money(Math.round(s.total/s.elapsed))}</strong></div><div><small>Максимум за день</small><strong>${money(highest)}</strong></div></div>`;
}
function renderStats() {
  const months=statMonths(), s=monthlyStats(statsMonth);
  const arrow=direction=>outlineIcon(direction<0?'<path d="m15 5-7 7 7 7"/>':'<path d="m9 5 7 7-7 7"/>','stats-arrow-icon');
  main.innerHTML=`<h1>Статистика</h1><div class="card stats-month"><button data-stats-shift="-1" aria-label="Предыдущий месяц" ${statsMonth===months[0]?'disabled':''}>${arrow(-1)}</button><select id="stats-month" aria-label="Выбрать месяц">${months.map(m=>`<option value="${m}" ${m===statsMonth?'selected':''}>${esc(statMonthName(m))}</option>`).join('')}</select><button data-stats-shift="1" aria-label="Следующий месяц" ${statsMonth===months[months.length-1]?'disabled':''}>${arrow(1)}</button></div>
    <div class="card stats-summary"><div class="stats-summary-hero"><small>Чистые расходы</small><div class="total" id="stats-net">${money(s.net)}</div></div><div class="stats-summary-rows"><div><span>Всего потрачено</span><strong>${money(s.gross)}</strong></div><div><span>Скомпенсировано</span><strong class="positive">${money(s.refunded)}</strong></div><div><span>Доходы</span><strong class="positive">${money(s.income)}</strong></div><div><span>Должны скомпенсировать</span><strong class="stats-pending">${money(s.pending)}</strong></div></div></div>
    <div class="segments stats-mode" aria-label="Учёт компенсаций">${[['gross','Все расходы'],['net','Чистые расходы']].map(([v,n])=>`<button data-stats-mode="${v}" aria-pressed="${statsMode===v}" class="${statsMode===v?'active':''}">${n}</button>`).join('')}</div>
    <h2>Расходы по категориям</h2><div class="card stats-categories">${statsDonut(s)}</div>
    <h2>Расходы по дням</h2><div class="card stats-daily">${statsBars(s)}</div>`;
}
function statsDrilldown(kind,key) {
  const entries=state.transactions.filter(t=>t.type==='expense'&&t.date.slice(0,7)===statsMonth&&(kind==='day'?Number(t.date.slice(8,10))===Number(key):statCatKey(t)===key)).sort((a,b)=>b.date.localeCompare(a.date)||b.created-a.created);
  const title=kind==='day'?dayTitle(statsMonth+'-'+String(key).padStart(2,'0')):entries.length?catDisplay(entries[0]):'Без категории';
  const sum=entries.reduce((v,t)=>v+statValue(t),0);
  show(`<div class="row"><h2>${esc(title)}</h2><button data-close class="modal-close" aria-label="Закрыть">✕</button></div><div class="stats-summary-hero"><small>${esc(statMonthName(statsMonth))} · ${statsMode==='net'?'Чистые расходы':'Все расходы'}</small><div class="total">${money(sum)}</div></div><div>${entries.map(t=>item(t,kind==='day',statValue(t))).join('')||'<div class="empty">Нет расходов за день</div>'}</div>`);
}

function totals(filter) {
  let exp = 0, comp = 0, inc = 0;
  for (const t of state.transactions) {
    if (t.type === 'expense') {
      if (filter(t.date)) exp += t.amount;
      for (const a of t.adjustments || []) if (filter(a.date)) comp += a.amount;
    } else if (t.type === 'income' && filter(t.date)) {
      inc += t.amount;
    }
  }
  return { exp, comp, inc };
}

function categoryOption(c, selected) {
  return `<option value="${esc(c.id)}" ${selected ? 'selected' : ''}>${esc(c.icon)} ${esc(c.name)}</option>`;
}

// Search, quick notes and shared expenses. All amounts are integer minor units.
const searchIcon=outlineIcon('<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>','tool-svg');
const filterIcon=outlineIcon('<path d="M4 6h16M4 12h16M4 18h16"/><path d="M8 4v4M16 10v4M10 16v4"/>','tool-svg');
const emptyFilters=()=>({from:'',to:'',category:'all',type:'all',status:'all'});
let searchOpen=false,filterOpen=false,searchQuery='',homeFilters=emptyFilters();
const normalize=v=>String(v??'').toLocaleLowerCase('ru').replace(/ё/g,'е').trim();
function matchesHome(t,q=searchQuery,f=homeFilters){
  const text=[t.note,t.person,types[t.type],t.type==='expense'?catName(t):'',...splitPeople(t).map(p=>p.name),money(t.amount),String(t.amount/100),money(remain(t)),String(remain(t)/100)].map(normalize).join(' ');
  const simple=normalize(q);if(simple&&!text.includes(simple)&&!text.replace(/[\s\u00a0\u202f]/g,'').includes(simple.replace(/\s/g,'')))return false;
  if(f.from&&t.date<f.from||f.to&&t.date>f.to)return false;
  if(f.type!=='all'&&t.type!==f.type)return false;
  if(f.category!=='all'&&(t.type!=='expense'||t.category!==f.category))return false;
  if(f.status!=='all'){
    if(t.type!=='expense')return false;
    if(f.status==='pending'&&!awaitingCompensation(t))return false;
    if(f.status==='partial'&&!(rep(t)>0&&remain(t)>0))return false;
    if(f.status==='done'&&remain(t)!==0)return false;
    if(f.status==='normal'&&(rep(t)>0||awaitingCompensation(t)))return false;
  }
  return true;
}
const filtersActive=()=>Object.entries(homeFilters).some(([k,v])=>v!==emptyFilters()[k]);
function homeHeader(){const f=homeFilters;const select=(key,values)=>`<select data-home-filter="${key}">${values.map(([v,n])=>`<option value="${esc(v)}" ${f[key]===v?'selected':''}>${esc(n)}</option>`).join('')}</select>`;return `<div class="row home-heading"><h1>Финансы</h1><div class="head-tools"><button class="tool-icon ${searchOpen?'tool-active':''}" data-search-toggle aria-label="Поиск">${searchIcon}</button><button class="tool-icon ${filtersActive()||filterOpen?'tool-active':''}" data-filter-toggle aria-label="Фильтры">${filterIcon}</button></div></div>${searchOpen?`<input id="home-search" type="search" value="${esc(searchQuery)}" placeholder="Название, комментарий, сумма…" aria-label="Поиск операций" autocomplete="off">`:''}${filterOpen?`<div class="card filter-panel"><div class="row"><strong>Фильтры</strong><button data-filter-reset>Сбросить</button></div><div class="grid"><div><label>С даты</label><input type="date" data-home-filter="from" value="${esc(f.from)}"></div><div><label>По дату</label><input type="date" data-home-filter="to" value="${esc(f.to)}"></div></div><label>Тип операции</label>${select('type',[['all','Все'],...Object.entries(types)])}<label>Категория</label>${select('category',[['all','Все категории'],['','Без категории'],...state.categories.map(c=>[c.id,c.icon+' '+c.name])])}<label>Компенсация</label>${select('status',[['all','Любой статус'],['normal','Обычные расходы'],['pending','Должны скомпенсировать'],['partial','Частично возмещено'],['done','Скомпенсировано']])}<button class="primary" data-filter-apply>Показать операции</button></div>`:''}<div id="search-count"></div>`;}
function updateSearchResults(){const list=$('#home-operations');if(!list)return;const active=searchOpen||filterOpen||filtersActive();const rows=state.transactions.filter(t=>matchesHome(t)).sort((a,b)=>b.date.localeCompare(a.date)||b.created-a.created);$('#home-summary').hidden=active;$('#search-count').innerHTML=active?`<div class="row"><small>Найдено операций: ${rows.length}</small>${filtersActive()?'<button data-filter-reset>Сбросить</button>':''}</div>`:'';list.innerHTML=rows.length?dailyOperations(rows):`<div class="card empty">${active?'Операции не найдены':'Пока нет операций'}</div>`;const btn=$('[data-filter-apply]');if(btn)btn.textContent=`Показать операции (${rows.length})`;}
document.addEventListener('input',e=>{if(e.target.id==='home-search'){searchQuery=e.target.value;updateSearchResults();}});
function quickNotes(category,q=''){const notes=new Map();for(const t of state.transactions){if(t.type!=='expense'||t.category!==category||!t.note.trim())continue;const key=normalize(t.note);if(!key.includes(normalize(q)))continue;const old=notes.get(key)||{note:t.note,n:0,latest:''};old.n++;if(t.date>=old.latest){old.latest=t.date;old.note=t.note;}notes.set(key,old);}return [...notes.values()].sort((a,b)=>b.n-a.n||b.latest.localeCompare(a.latest)).slice(0,6).map(x=>x.note);}
function validateSplit(t){const ps=splitPeople(t),ids=new Set();if(ps.length&&t.type!=='expense')throw Error('Распределение допустимо только для расхода');for(const p of ps){if(typeof p.id!=='string'||!p.id||ids.has(p.id)||typeof p.name!=='string'||!p.name.trim()||!valid(p.amount))throw Error('Некорректная доля');ids.add(p.id);if(receivedFrom(t,p.id)>p.amount)throw Error('Возврат превышает долю');}if(splitTotal(t)+unassignedRefunds(t)>t.amount)throw Error('Доли превышают доступную сумму');if(t.adjustments.some(a=>a.participantId&&!ids.has(a.participantId)))throw Error('Неизвестный участник возврата');}
function pendingSplitCard(t){return `<div class="shared-pending"><button class="item" data-detail="${esc(t.id)}"><span class="wrap"><strong>${esc(expenseTitle(t))}</strong><small>${datefmt(t.date)} · Совместный расход</small></span><strong>${money(pendingAmount(t))}</strong></button>${splitPeople(t).filter(p=>shareRemaining(t,p)>0).map(p=>`<div class="row shared-person"><span class="wrap">${esc(p.name)}<small> ${money(shareRemaining(t,p))}</small></span><button data-pending-person="${esc(p.id)}" data-pending-transaction="${esc(t.id)}">Вернул</button></div>`).join('')}</div>`;}
function splitDetail(t){const ps=splitPeople(t);if(!ps.length)return remain(t)>0?'<button id="edit-split" class="split-action">Разделить расход</button>':'';return `<div class="comp-expect"><div class="row"><strong>Совместный расход</strong><button id="edit-split">Изменить</button></div><small>Твоя доля после всех возвратов: ${money(t.amount-unassignedRefunds(t)-splitTotal(t))}</small>${ps.map(p=>`<div class="row shared-person"><div class="wrap"><strong>${esc(p.name)}</strong><small>${shareRemaining(t,p)===0?'Возвращено':`Осталось ${money(shareRemaining(t,p))}`} · Доля ${money(p.amount)}</small></div>${shareRemaining(t,p)>0?`<button data-pay-person="${esc(p.id)}">Вернул</button>`:'<span class="positive">✓</span>'}</div>`).join('')}<small>${pendingAmount(t)?'Должны вернуть: '+money(pendingAmount(t)):'Все участники вернули деньги'}</small></div>`;}
function splitEditor(id){const t=state.transactions.find(x=>x.id===id);if(!t||t.type!=='expense')return;const locked=t.adjustments.some(a=>a.participantId);if(locked){alert('Чтобы изменить распределение, сначала отмени связанные возвраты в истории операции.');return;}const available=t.amount-unassignedRefunds(t);let mode=splitPeople(t).length?'manual':'equal';let ps=splitPeople(t).length?structuredClone(t.split):[{id:uid(),name:'',amount:0}];const shares=()=>mode==='equal'?ps.map(()=>Math.floor(available/(ps.length+1))):ps.map(p=>cents(String(p.amountInput??p.amount/100)));function capture(){ps.forEach((p,i)=>{p.name=$(`#split-name-${i}`).value;if(mode==='manual')p.amountInput=$(`#split-amount-${i}`).value;});}function refresh(){const a=shares(),sum=a.reduce((s,v)=>s+v,0);$('#split-own').textContent=Number.isFinite(sum)?money(available-sum):'—';$('#split-owed').textContent=Number.isFinite(sum)?money(sum):'—';$('#split-save').disabled=!ps.length||ps.some(p=>!p.name.trim())||a.some(n=>!valid(n))||sum>available;}
function draw(){const amounts=shares();show(`<div class="row"><h2>Разделить расход</h2><button data-close class="modal-close" aria-label="Закрыть">✕</button></div><div class="hero"><small>${esc(expenseTitle(t))}</small><div class="total">${money(t.amount)}</div>${unassignedRefunds(t)?`<small>Ранее возмещено: ${money(unassignedRefunds(t))}</small>`:''}</div><div class="segments"><button id="split-equal" class="${mode==='equal'?'active':''}">Поровну</button><button id="split-manual" class="${mode==='manual'?'active':''}">Вручную</button></div><div class="row"><strong>Я</strong><strong id="split-own"></strong></div>${ps.map((p,i)=>`<div class="row split-person"><input id="split-name-${i}" placeholder="Имя" value="${esc(p.name)}" maxlength="80">${mode==='manual'?`<input id="split-amount-${i}" inputmode="decimal" aria-label="Доля" value="${esc(p.amountInput??p.amount/100)}">`:`<strong>${money(amounts[i])}</strong>`}<button data-remove-person="${i}" class="danger" aria-label="Удалить участника">−</button></div>`).join('')}<button id="add-person">+ Добавить человека</button><div class="row"><small>Должны вернуть</small><strong class="positive" id="split-owed"></strong></div><button id="split-save" class="primary">Сохранить распределение</button>${splitPeople(t).length?'<button id="remove-split" class="danger">Удалить распределение</button>':''}<button id="split-back">Назад</button>`);$('#split-equal').onclick=()=>{capture();mode='equal';draw();};$('#split-manual').onclick=()=>{capture();if(mode==='equal'){const a=shares();ps.forEach((p,i)=>p.amountInput=String(a[i]/100));}mode='manual';draw();};$('#add-person').onclick=()=>{capture();if(ps.length>=30)return;ps.push({id:uid(),name:'',amount:0});draw();};modal.querySelectorAll('[data-remove-person]').forEach(b=>b.onclick=()=>{capture();ps.splice(Number(b.dataset.removePerson),1);draw();});modal.querySelectorAll('.split-person input').forEach(e=>e.oninput=()=>{capture();refresh();});$('#split-back').onclick=()=>detail(id);$('#split-save').onclick=async()=>{capture();refresh();if($('#split-save').disabled)return;const a=shares();if(await change(s=>{const x=s.transactions.find(x=>x.id===id);x.split=ps.map((p,i)=>({id:p.id,name:p.name.trim(),amount:a[i]}));x.expectedCompensation=false;validateSplit(x);}))detail(id);};const remove=$('#remove-split');if(remove)remove.onclick=async()=>{if(confirm('Удалить распределение?')&&await change(s=>{const x=s.transactions.find(x=>x.id===id);x.split=[];x.expectedCompensation=false;}))detail(id);};refresh();}draw();}
function participantPayment(id,pid){const t=state.transactions.find(x=>x.id===id);if(t)adjust(t,pid);}

function render() {
  const ts = [...state.transactions].sort((a, b) => b.date.localeCompare(a.date) || b.created - a.created);
  const debts = ts.filter(t => t.type === 'debt');
  const pending = ts.filter(awaitingCompensation);
  const pendingTotal = pending.reduce((s, t) => s + pendingAmount(t), 0);
  const sum = dir => debts.filter(t => t.direction === dir).reduce((s, t) => s + remain(t), 0);
  $('#nav').innerHTML = tabs.map(([id, i, n]) => `<button data-tab="${id}" class="${tab === id ? 'active' : ''}" ${tab === id ? 'aria-current="page"' : ''}>${i}<span>${n}</span></button>`).join('');

  if (tab === 'home') {
    const { exp, comp, inc } = totals(d => d.slice(0, 7) === today().slice(0, 7));
    main.innerHTML = `${homeHeader()}<div id="home-summary"><div class="card hero"><div class="muted">Чистые расходы за месяц</div><div class="total">${money(exp - comp)}</div><div class="positive">Доходы: ${money(inc)}</div></div><div class="grid"><div class="card"><small>Мне должны</small><h3>${money(sum('given'))}</h3></div><div class="card"><small>Я должен</small><h3>${money(sum('taken'))}</h3></div></div><button class="plus" data-add aria-label="Добавить операцию">${plusIcon}</button></div><div id="home-operations">${dailyOperations(ts)}</div>`;
    updateSearchResults();
  }

  if (tab === 'debts') {
    main.innerHTML = `<div class="row"><h1>Долги</h1><button data-add="debt">+ Добавить</button></div>` +
      ['given', 'taken'].map(d => `<h2>${d === 'given' ? 'Мне должны' : 'Я должен'} · ${money(sum(d))}</h2><div class="card">${debts.filter(t => t.direction === d && remain(t) > 0).map(t => item(t) + (t.due && t.due < today() ? '<small class="negative">Срок истёк</small>' : '')).join('') || '<div class="empty">Нет открытых долгов</div>'}</div>`).join('') +
      `<h2>Должны скомпенсировать · ${money(pendingTotal)}</h2><div class="card">${pending.map(t => splitPeople(t).length ? pendingSplitCard(t) : item(t)).join('') || '<div class="empty">Нет ожидаемых компенсаций</div>'}</div><h2>Закрытые</h2><div class="card">${debts.filter(t => !remain(t)).map(item).join('') || '<div class="empty">Нет закрытых долгов</div>'}</div>`;
  }

  if (tab === 'stats') renderStats();

  if (tab === 'settings') {
    main.innerHTML = `<h1>Настройки</h1><h2>Категории расходов</h2><div class="card">${state.categories.map(c => `<div class="row" style="margin:8px 0"><button data-rename="${esc(c.id)}" style="text-align:left;flex:1;color:var(--text)">${esc(c.icon)} ${esc(c.name)} ✎</button><input aria-label="Показывать ${esc(c.name)}" type="checkbox" data-cat="${esc(c.id)}" ${c.enabled ? 'checked' : ''}></div>`).join('')}<button data-newcat>+ Создать категорию</button><p class="notice">Можешь задать свою иконку для каждой категории. Скрытые категории сохраняются в истории.</p></div><h2>Валюта</h2><div class="card"><select id="currency">${['RUB', 'USD', 'EUR', 'MDL', 'EGP', 'KZT', 'BYN', 'UAH'].map(c => `<option ${c === state.currency ? 'selected' : ''}>${c}</option>`).join('')}</select><p class="notice">Меняет обозначение валюты, не конвертирует суммы.</p></div><h2>Резервные копии</h2><div class="card"><button data-export>Экспорт JSON</button><button data-csv>Экспорт CSV</button><button data-import>Импорт JSON</button><input type="file" id="importfile" accept=".json,application/json" hidden><p class="notice">Данные хранятся на этом устройстве. Регулярно сохраняй резервную копию в «Файлы».</p></div>`;
  }
}

// The entry popup morphs from the actual button position to a centered floating card.
let entryOrigin = null, sheetMotion = null, sheetClosing = false;
let entryTop = null;
function layoutEntryPopup() {
  if (entryTop === null || !modal.open || sheetClosing) return;
  const viewport = window.visualViewport;
  const y = viewport?.offsetTop || 0;
  const h = viewport?.height || window.innerHeight;
  // Keep the initial top unless the visible viewport shrinks (keyboard/rotation).
  const gap = Math.min(24, h / 12);
  const top = Math.max(y + gap, Math.min(entryTop, y + h - gap - Math.min(240, h * .7)));
  modal.style.setProperty('--entry-top', `${top}px`);
  modal.style.setProperty('--entry-room', `${Math.max(1, y + h - gap - top)}px`);
  modal.classList.add('entry-anchored');
}
function clearEntryAnchor() {
  entryTop = null;
  modal.classList.remove('entry-anchored');
  modal.style.removeProperty('--entry-top');
  modal.style.removeProperty('--entry-room');
}
window.addEventListener('resize', layoutEntryPopup);
window.visualViewport?.addEventListener('resize', layoutEntryPopup);
window.visualViewport?.addEventListener('scroll', layoutEntryPopup);
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function sourceButton() {
  return entryOrigin && document.querySelector(entryOrigin.selector);
}
function originFrame() {
  const source = sourceButton();
  const r = source?.getBoundingClientRect() || entryOrigin?.rect;
  const w = modal.offsetWidth, h = modal.offsetHeight;
  // offsetLeft/Top are not reliable for top-layer dialogs; measure untransformed.
  const previous = modal.style.transform;
  modal.style.transform = 'none';
  const m = modal.getBoundingClientRect();
  modal.style.transform = previous;
  if (!r || !w || !h) return {transform:'scale(.12)',borderRadius:'50%',backgroundColor:'var(--blue)'};
  const dx = r.left+r.width/2-m.left-m.width/2;
  const dy = r.top+r.height/2-m.top-m.height/2;
  return {transform:`translate(${dx}px, ${dy}px) scale(${Math.max(.01,r.width/w)}, ${Math.max(.01,r.height/h)})`,borderRadius:'50%',backgroundColor:entryOrigin.round?'var(--blue)':'var(--card)'};
}
function restingFrame() {
  return {transform:'none',borderRadius:'28px',backgroundColor:'var(--card)'};
}
function stopSheetMotion() {
  if (sheetMotion) { sheetMotion.cancel(); sheetMotion = null; }
}
function openEntry(button) {
  if (modal.open || sheetClosing) return;
  const round = button.classList.contains('plus');
  entryOrigin = {selector:round?'main .plus':'main [data-add="debt"]',rect:button.getBoundingClientRect(),round};
  document.body.classList.add(round?'entry-from-plus':'entry-from-debt');
  form(null, button.dataset.add || 'expense');
}
function animateEntryOpen() {
  if (!entryOrigin || reducedMotion() || !modal.animate) return;
  modal.classList.add('entry-opening');
  const a = modal.animate([originFrame(),restingFrame()], {duration:360,easing:'cubic-bezier(.16,1,.3,1)'});
  sheetMotion = a;
  a.onfinish = () => {
    if (sheetMotion === a) {sheetMotion = null; modal.classList.remove('entry-opening');}
  };
}
function finishModalClose() {
  stopSheetMotion();
  modal.classList.remove('entry-opening','entry-closing');
  if (modal.open) modal.close();
  clearEntryAnchor();
  document.body.classList.remove('entry-from-plus','entry-from-debt');
  entryOrigin = null;
  sheetClosing = false;
}
function closeModal() {
  if (!modal.open || sheetClosing) return;
  if (!entryOrigin || reducedMotion() || !modal.animate) { finishModalClose(); return; }
  sheetClosing = true;
  // Continue from the current frame if the user taps outside mid-opening.
  const cs = getComputedStyle(modal);
  const current = {transform:cs.transform,borderRadius:cs.borderRadius,backgroundColor:cs.backgroundColor};
  stopSheetMotion();
  modal.classList.remove('entry-opening');
  modal.classList.add('entry-closing');
  if (modal.contains(document.activeElement)) document.activeElement.blur();
  const a = modal.animate([current,originFrame()], {duration:270,easing:'cubic-bezier(.4,0,.6,1)',fill:'forwards'});
  sheetMotion = a;
  a.onfinish = finishModalClose;
}
// Native dialog retargets backdrop taps to itself. Check both ends of the
// gesture so scrolling or dragging out of a field never dismisses the form.
let backdropPressed = false;
function outsideSheet(e) {
  const r=modal.getBoundingClientRect();
  return e.target===modal && (e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom);
}
modal.addEventListener('pointerdown',e=>{backdropPressed=outsideSheet(e);});
modal.addEventListener('pointercancel',()=>{backdropPressed=false;});
modal.addEventListener('click',e=>{
  if (backdropPressed && outsideSheet(e)) closeModal();
  backdropPressed=false;
});
modal.addEventListener('cancel',e=>{e.preventDefault();closeModal();});

function show(html, kind = "") {
  modal.innerHTML = `<div class="modal-shell ${kind}">${html}</div>`;
  // Focus a non-interactive heading, not the close button or an input.
  // Keep visible keyboard focus for normal navigation.
  const heading = modal.querySelector('h2');
  if (heading) {
    heading.tabIndex = -1;
    heading.setAttribute('autofocus', '');
    heading.classList.add('modal-focus-heading');
  }
  const opening = !modal.open;
  if (opening) {
    modal.showModal();
    if (entryOrigin) {
      // The first form opens centered. Subsequent redraws retain its top edge.
      entryTop = modal.getBoundingClientRect().top;
      layoutEntryPopup();
    }
  }
  modal.scrollTop = 0;
  if (heading && document.activeElement !== heading) heading.focus({ preventScroll: true });
  if (opening) animateEntryOpen();
}

function form(t = null, start = 'expense') {
  let type = t?.type || start;
  const draft = {
    amount: t ? (t.amount / 100).toString() : '',
    date: t?.date || today(),
    category: t?.category || '',
    person: t?.person || '',
    due: t?.due || '',
    direction: t?.direction || 'given',
    note: t?.note || ''
  };

  function capture() {
    for (const k of Object.keys(draft)) {
      const e = modal.querySelector('[name="' + k + '"]');
      if (e) draft[k] = e.value;
    }
  }

  function draw() {
    const cats = state.categories.filter(c => c.enabled || c.id === draft.category);
    show(`<div class="row"><h2>${t ? 'Редактировать' : 'Новая операция'}</h2><button data-close class="modal-close" aria-label="Закрыть">✕</button></div><div class="segments" id="types">${Object.entries(types).map(([k, n]) => `<button type="button" data-type="${k}" ${t && k !== type ? 'disabled' : ''} class="${k === type ? 'active' : ''}">${n}</button>`).join('')}</div><form id="entry"><label>Сумма</label><input class="amount" name="amount" inputmode="decimal" placeholder="0" value="${esc(draft.amount)}" required><label>Дата</label><input type="date" name="date" value="${esc(draft.date)}" required>${type === 'expense' ? `<label>Категория</label><select name="category"><option value="">📁 Без категории</option>${cats.map(c => categoryOption(c, c.id === draft.category)).join('')}</select>` : type === 'debt' ? `<label>Направление</label><select name="direction"><option value="given" ${draft.direction === 'given' ? 'selected' : ''}>Я дал в долг</option><option value="taken" ${draft.direction === 'taken' ? 'selected' : ''}>Я взял в долг</option></select><label>Имя человека</label><input name="person" value="${esc(draft.person)}" required><label>Срок возврата (необязательно)</label><input type="date" name="due" value="${esc(draft.due)}">` : `<label>Источник дохода</label><input name="person" value="${esc(draft.person)}" placeholder="Зарплата, стипендия…">`}<label>Комментарий</label><input name="note" value="${esc(draft.note)}" placeholder="Например: обед, поездка, подписка" autocomplete="off">${type==='expense'?'<div id="quick-notes"></div>':''}<div style="margin-top:20px"><button class="primary">Сохранить</button></div></form>`);

    if(type==='expense'){
      const cat=$('#entry [name="category"]'), note=$('#entry [name="note"]');
      const refresh=()=>{const suggestions=quickNotes(cat.value,note.value);$('#quick-notes').innerHTML=suggestions.length?`<small>Часто используемые</small><div class="quick-chips">${suggestions.map(n=>`<button type="button" data-note="${esc(n)}">${esc(n)}</button>`).join('')}</div>`:'';$('#quick-notes').querySelectorAll('button').forEach(b=>b.onclick=()=>{note.value=b.dataset.note;refresh();});};
      cat.onchange=refresh;note.oninput=refresh;refresh();
    }
    function switchType(k) {
      if (t || k === type) return;
      capture();
      type = k;
      draw();
    }

    modal.querySelectorAll('[data-type]').forEach(b => b.onclick = () => switchType(b.dataset.type));
    let x, y;
    const swipe = modal.querySelector('#types');
    swipe.ontouchstart = e => { x = e.touches[0].clientX; y = e.touches[0].clientY; };
    swipe.ontouchend = e => {
      const dx = e.changedTouches[0].clientX - x;
      const dy = e.changedTouches[0].clientY - y;
      if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) {
        const keys = Object.keys(types);
        switchType(keys[Math.max(0, Math.min(2, keys.indexOf(type) + (dx < 0 ? 1 : -1)))]);
      }
    };

    $('#entry').onsubmit = async e => {
      e.preventDefault();
      capture();
      const amount = cents(draft.amount);
      if (!valid(amount) || amount < (t ? Math.max(rep(t),splitTotal(t)+unassignedRefunds(t)) : 0) || (t?.adjustments || []).some(a => a.date < draft.date)) {
        alert('Проверь сумму: она должна быть положительной и не меньше уже возвращённой.');
        return;
      }
      if (type === 'debt' && !draft.person.trim()) {
        alert('Укажи имя');
        return;
      }
      const obj = {
        id: t?.id || uid(),
        created: t?.created || Date.now(),
        type,
        amount,
        date: draft.date,
        category: type === 'expense' ? draft.category : '',
        person: type === 'expense' ? '' : draft.person.trim(),
        due: type === 'debt' ? draft.due : '',
        direction: type === 'debt' ? draft.direction : '',
        note: draft.note.trim(),
        ...(typeof t?.sourceAccount === 'string' ? {sourceAccount:t.sourceAccount} : {}),
        expectedCompensation: type === 'expense' && t?.expectedCompensation === true,
        split: t?.split || [],
        adjustments: t?.adjustments || []
      };
      if (await change(s => {
        const i = s.transactions.findIndex(v => v.id === obj.id);
        if (i < 0) s.transactions.push(obj);
        else s.transactions[i] = obj;
      })) closeModal();
    };
  }

  draw();
}

const detailUserIcon=outlineIcon('<circle cx="9" cy="7" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 4a3 3 0 0 1 0 6M18 13a5 5 0 0 1 3 5v2"/>','detail-icon');
const detailEditIcon=outlineIcon('<path d="m14 5 5 5M4 20l5-1L21 7l-4-4L5 15z"/>','detail-icon');
const detailDeleteIcon=outlineIcon('<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>','detail-icon');
const refundCalendarIcon=outlineIcon('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>','refund-calendar-icon');
function detail(id) {
  const t = state.transactions.find(x => x.id === id);
  if (!t) return;
  const expense=t.type==='expense', debt=t.type==='debt', shared=expense&&splitPeople(t).length>0;
  const pending=awaitingCompensation(t), paid=rep(t), left=remain(t);
  const status=expense?(left===0?'Скомпенсировано':pending?(paid?'Частично возмещено · Должны скомпенсировать':'Должны скомпенсировать'):paid?'Частично возмещено':''):debt&&left===0?'Долг закрыт':'';
  const caption=expense?catName(t)+(t.note?' — '+t.note:''):(t.person||types[t.type]);
  const history=paid?`<details class="refund-history"><summary>История возвратов · ${t.adjustments.length}</summary>${t.adjustments.map(a=>`<div class="row refund-history-item"><span class="wrap"><strong>${money(a.amount)}</strong><small>${datefmt(a.date)}${a.participantId?' · '+esc(splitPeople(t).find(p=>p.id===a.participantId)?.name||''):''}</small></span><button data-undo="${esc(a.id)}">Отменить</button></div>`).join('')}</details>`:'';
  show(`<div class="row"><h2>${esc(types[t.type])}</h2><button data-close class="modal-close" aria-label="Закрыть">✕</button></div>
  <div class="detail-hero">${expense?`<div class="detail-emoji">${esc(catIcon(t))}</div>`:''}<div class="detail-amount">${money(t.amount)}</div><strong class="wrap">${esc(caption)}</strong><small>${datefmt(t.date)}</small>${status?`<small class="${left===0?'positive':pending?'stats-pending':'positive'}">${esc(status)}</small>`:''}</div>
  ${!expense&&t.note?`<div class="detail-note wrap">${esc(t.note)}</div>`:''}
  ${debt?`<div class="detail-summary"><div class="row"><small>Направление</small><strong>${t.direction==='given'?'Мне должны':'Я должен'}</strong></div><div class="row"><small>Срок возврата</small><strong>${datefmt(t.due)}</strong></div></div>`:''}
  ${t.type!=='income'?`<div class="detail-summary"><div class="row"><small>${expense?'Возмещено':'Возвращено'}</small><strong class="positive">${money(paid)}</strong></div><div class="row"><small>${expense?'Фактический расход':'Остаток долга'}</small><strong>${money(left)}</strong></div>${pending?`<div class="row"><small>Ожидается возврат</small><strong class="stats-pending">${money(pendingAmount(t))}</strong></div>`:''}</div>`:''}
  ${left>0&&!shared&&t.type!=='income'?`<button class="primary detail-primary" data-full>${expense?'Скомпенсировать':'Вернуть долг'}</button>`:''}
  ${expense?(shared?splitDetail(t):left>0?`<button id="edit-split" class="split-action detail-action">${detailUserIcon} Разделить расход</button>`:''):''}
  ${history}<div class="detail-actions"><button data-edit>${detailEditIcon} Редактировать</button><button class="danger" data-delete>${detailDeleteIcon} Удалить</button></div>`, 'detail-shell');
  const splitBtn=$('#edit-split');if(splitBtn)splitBtn.onclick=()=>splitEditor(t.id);
  modal.querySelectorAll('[data-pay-person]').forEach(b=>b.onclick=()=>participantPayment(t.id,b.dataset.payPerson));
  const full=modal.querySelector('[data-full]');if(full)full.onclick=()=>adjust(t);
  modal.querySelector('[data-edit]').onclick=()=>form(t);
  modal.querySelector('[data-delete]').onclick=async()=>{if(confirm('Удалить операцию и историю возвратов?')&&await change(s=>s.transactions=s.transactions.filter(x=>x.id!==id)))closeModal();};
  modal.querySelectorAll('[data-undo]').forEach(b=>b.onclick=async()=>{if(confirm('Отменить этот возврат?')&&await change(s=>{const x=s.transactions.find(x=>x.id===id);x.adjustments=x.adjustments.filter(a=>a.id!==b.dataset.undo);}))detail(id);});
}
function refundPreview(t, amount, limit=remain(t)) {
  const n=cents(amount), ok=valid(n)&&n<=limit;
  return {ok,n,paid:rep(t)+(ok?n:0),left:remain(t)-(ok?n:0)};
}
function adjust(t, participantId = '') {
  const id=t.id, expense=t.type==='expense', person=participantId&&splitPeople(t).find(p=>p.id===participantId);
  if (participantId&&!person || !participantId&&splitPeople(t).length) return;
  const limit=person?shareRemaining(t,person):remain(t);
  if(limit<=0)return;
  const initialDate=today()<t.date?t.date:today();
  show(`<div class="row"><button id="refund-back" type="button" class="modal-close" aria-label="Назад">‹</button><h2>${person?'Возврат от участника':expense?'Компенсация':'Возврат долга'}</h2><button data-close class="modal-close" aria-label="Закрыть">✕</button></div>
  <div class="refund-hero"><small>${person?esc(person.name)+' · Осталось вернуть':expense?'Первоначальный расход':'Первоначальная сумма'}</small><div class="refund-amount">${money(person?limit:t.amount)}</div>${!person&&rep(t)?`<small>Осталось вернуть: ${money(limit)}</small>`:''}</div>
  <form id="adjust" class="refund-form"><label for="refund-amount">Сумма возврата</label><input id="refund-amount" name="amount" inputmode="decimal" value="${limit/100}" required autocomplete="off">
  <div class="refund-percent">${[25,50,100].map(p=>`<button type="button" data-percent="${p}" aria-pressed="${p===100}">${p}%</button>`).join('')}</div>
  <label for="refund-date">Дата возврата</label><div class="refund-date-field">${refundCalendarIcon}<input id="refund-date" name="date" type="date" min="${esc(t.date)}" value="${initialDate}" required><span class="refund-chevron" aria-hidden="true">⌄</span></div>
  <div class="refund-result"><div class="row"><small>Возмещено после возврата</small><strong id="refund-paid" class="positive">${money(rep(t)+limit)}</strong></div><div class="refund-net"><strong>${expense?'Фактический расход':'Остаток долга'}</strong><strong id="refund-left">${money(remain(t)-limit)}</strong></div></div>
  <button id="refund-confirm" class="refund-confirm" type="submit">Подтвердить возврат</button></form>
  ${expense&&!person?`<button type="button" class="refund-expect" role="switch" aria-checked="${t.expectedCompensation===true}" id="refund-expect"><span>Должны скомпенсировать</span><span class="refund-switch" aria-hidden="true"></span></button>`:''}`, 'refund-shell');
  const amount=$('#refund-amount'), date=$('#refund-date'), submit=$('#refund-confirm');
  function refresh(){const r=refundPreview(t,amount.value,limit);$('#refund-paid').textContent=r.ok?money(r.paid):'—';$('#refund-left').textContent=r.ok?money(r.left):'—';submit.disabled=!r.ok||!date.value||date.value<t.date;modal.querySelectorAll('[data-percent]').forEach(b=>b.setAttribute('aria-pressed',String(r.ok&&r.n===Math.round(limit*Number(b.dataset.percent)/100))));}
  amount.oninput=refresh;date.oninput=refresh;date.onchange=refresh;
  modal.querySelectorAll('[data-percent]').forEach(b=>b.onclick=()=>{amount.value=String(Math.round(limit*Number(b.dataset.percent)/100)/100);refresh();});
  $('#refund-back').onclick=()=>detail(id);
  const toggle=$('#refund-expect');if(toggle)toggle.onclick=async()=>{const next=toggle.getAttribute('aria-checked')!=='true';toggle.disabled=true;const ok=await change(s=>{const x=s.transactions.find(x=>x.id===id);if(!x||splitPeople(x).length||remain(x)<=0)throw Error('Операция недоступна');x.expectedCompensation=next;});if(ok)toggle.setAttribute('aria-checked',String(next));toggle.disabled=false;};
  $('#adjust').onsubmit=async e=>{e.preventDefault();const n=cents(amount.value),d=date.value;if(!valid(n)||n>limit||!d||d<t.date){alert('Проверь сумму и дату возврата.');return;}if(await change(s=>{const x=s.transactions.find(x=>x.id===id);if(!x)throw Error('Операция не найдена');const p=participantId&&splitPeople(x).find(p=>p.id===participantId);if(participantId&&!p||!participantId&&splitPeople(x).length||n>(p?shareRemaining(x,p):remain(x))||d<x.date)throw Error('Проверь доступную сумму и дату');x.adjustments.push({id:uid(),amount:n,date:d,...(participantId?{participantId}: {})});validateSplit(x);}))detail(id);};
  refresh();
}

function iconPicker(current) {
  return `<div class="icon-grid">${CATEGORY_ICON_CHOICES.map(icon => `<button type="button" class="iconbtn ${icon === current ? 'selected' : ''}" data-icon="${esc(icon)}">${esc(icon)}</button>`).join('')}</div>`;
}

function category(id) {
  const c = state.categories.find(x => x.id === id);
  let chosenIcon = c?.icon || '📁';
  show(`<div class="row"><h2>${c ? 'Редактировать категорию' : 'Новая категория'}</h2><button data-close class="modal-close" aria-label="Закрыть">✕</button></div><form id="category"><label>Название</label><input name="name" value="${esc(c?.name || '')}" maxlength="60" required><label>Иконка</label><div id="currentIcon" class="notice" style="margin-bottom:8px">Выбрано: <strong>${esc(chosenIcon)}</strong></div>${iconPicker(chosenIcon)}<input type="hidden" name="icon" value="${esc(chosenIcon)}"><div class="actions"><button class="primary">Сохранить</button>${c ? '<button type="button" class="danger" id="deleteCategory">Удалить категорию</button>' : ''}</div></form><p class="notice">Если удалить категорию, старые траты останутся в истории как «Без категории».</p>`);

  modal.querySelectorAll('[data-icon]').forEach(b => b.onclick = () => {
    chosenIcon = b.dataset.icon;
    modal.querySelector('[name="icon"]').value = chosenIcon;
    modal.querySelector('#currentIcon strong').textContent = chosenIcon;
    modal.querySelectorAll('.iconbtn').forEach(x => x.classList.toggle('selected', x.dataset.icon === chosenIcon));
  });

  if (c) {
    const del = modal.querySelector('#deleteCategory');
    del.onclick = async () => {
      if (!confirm('Удалить категорию? У существующих трат она пропадёт из выбора.')) return;
      if (await change(s => {
        s.categories = s.categories.filter(x => x.id !== id);
        s.transactions.forEach(t => { if (t.category === id) t.category = ''; });
      })) closeModal();
    };
  }

  $('#category').onsubmit = async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const name = String(fd.get('name')).trim();
    const icon = String(fd.get('icon') || '📁').trim() || '📁';
    if (!name || state.categories.some(x => x.id !== id && x.name.toLowerCase() === name.toLowerCase())) {
      alert('Название пустое или уже используется');
      return;
    }
    if (await change(s => {
      if (c) {
        const target = s.categories.find(x => x.id === id);
        target.name = name;
        target.icon = icon;
      } else {
        s.categories.push({ id: uid(), name, icon, enabled: true });
      }
    })) closeModal();
  };
}

function download(name, content, mime) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function csv() {
  const q = v => '"' + String(v ?? '').replace(/^[=+@-]/, "'$&").replace(/"/g, '""') + '"';
  const rows = [['Тип', 'Дата', 'Категория', 'Имя', 'Сумма', 'Возвращено', 'Остаток', 'Срок', 'Комментарий', 'Валюта', 'Ожидается компенсация']];
  for (const t of state.transactions) rows.push([types[t.type], t.date, t.type === 'expense' ? catDisplay(t) : '', t.person, t.amount / 100, rep(t) / 100, remain(t) / 100, t.due, t.note, state.currency, pendingAmount(t) / 100]);
  download('finance-' + today() + '.csv', '\ufeff' + rows.map(r => r.map(q).join(';')).join('\r\n'), 'text/csv;charset=utf-8');
}

function validate(s) {
  const str = x => typeof x === 'string';
  const date = x => str(x) && /^\d{4}-\d{2}-\d{2}$/.test(x) && !isNaN(Date.parse(x));
  if (!s || ![1, 2].includes(s.version) || !['RUB', 'USD', 'EUR', 'MDL', 'EGP', 'KZT', 'BYN', 'UAH'].includes(s.currency) || !Array.isArray(s.categories) || !Array.isArray(s.transactions)) throw Error('Неверный формат');
  const migrated = migrate(s);
  const ids = new Set();
  for (const c of migrated.categories) {
    if (!str(c.id) || ids.has(c.id) || !str(c.name) || typeof c.enabled !== 'boolean' || !str(c.icon)) throw Error('Некорректная категория');
    ids.add(c.id);
  }
  ids.clear();
  for (const t of migrated.transactions) {
    if (!str(t.id) || ids.has(t.id) || !Object.hasOwn(types, t.type) || !valid(t.amount) || !date(t.date) || !Number.isFinite(t.created) || !['category', 'person', 'due', 'direction', 'note'].every(k => str(t[k])) || !Array.isArray(t.adjustments) || (t.type === 'debt' && !['given', 'taken'].includes(t.direction)) || (t.due && !date(t.due))) throw Error('Некорректная операция');
    ids.add(t.id);
    const ai = new Set();
    for (const a of t.adjustments) {
      if (!str(a.id) || ai.has(a.id) || !valid(a.amount) || !date(a.date) || a.date < t.date) throw Error('Некорректный возврат');
      ai.add(a.id);
    }
    if (rep(t) > t.amount || (t.type === 'income' && rep(t))) throw Error('Некорректная сумма возврата');
  }
  for(const t of migrated.transactions) validateSplit(t);
  return migrated;
}

document.addEventListener('click', e => {
  if (sheetClosing) return;
  const categoryTarget = e.target.closest('[data-stats-cat]');
  if (categoryTarget) { statsDrilldown('category',categoryTarget.dataset.statsCat); return; }
  const b = e.target.closest('button');
  if (!b) return;
  const d = b.dataset;
  if ('close' in d) closeModal();
  if ('searchToggle' in d) {searchOpen=!searchOpen;if(!searchOpen)searchQuery='';render();if(searchOpen)$('#home-search')?.focus();return;}
  if ('filterToggle' in d) {filterOpen=!filterOpen;render();return;}
  if ('filterReset' in d) {homeFilters=emptyFilters();searchQuery='';render();return;}
  if ('filterApply' in d) {filterOpen=false;render();return;}
  if (d.pendingPerson) participantPayment(d.pendingTransaction,d.pendingPerson);
  if (d.tab) { if(d.tab!=='home'){searchOpen=false;filterOpen=false;searchQuery='';homeFilters=emptyFilters();} tab = d.tab; render(); }
  if (d.statsShift) { const m=shiftMonth(statsMonth,Number(d.statsShift)); if(statMonths().includes(m)){statsMonth=m;renderStats();} }
  if (d.statsMode && ['net','gross'].includes(d.statsMode)) { statsMode=d.statsMode;renderStats(); }
  if (d.statsDay) statsDrilldown('day',d.statsDay);
  if ('add' in d) openEntry(b);
  if (d.detail) detail(d.detail);
  if ('newcat' in d) category();
  if (d.rename) category(d.rename);
  if ('export' in d) download('finance-' + today() + '.json', JSON.stringify(state, null, 2), 'application/json');
  if ('csv' in d) csv();
  if ('import' in d) $('#importfile').click();
});

document.addEventListener('change', async e => {
  const el = e.target;
  if(el.dataset.homeFilter){homeFilters[el.dataset.homeFilter]=el.value;updateSearchResults();}
  if (el.id === 'stats-month' && statMonths().includes(el.value)) { statsMonth=el.value;renderStats(); }
  if (el.id === 'currency') {
    const value = el.value;
    if (confirm('Изменить обозначение валюты без пересчёта сумм?')) await change(s => s.currency = value);
    else render();
  }
  if (el.dataset.cat) {
    const id = el.dataset.cat, checked = el.checked;
    await change(s => s.categories.find(c => c.id === id).enabled = checked);
  }
  if (el.id === 'importfile' && el.files[0]) {
    try {
      const s = validate(JSON.parse(await el.files[0].text()));
      if (confirm('Заменить все текущие данные резервной копией?')) await change(n => Object.assign(n, s));
    } catch (err) {
      alert('Импорт не выполнен: ' + err.message);
    }
    el.value = '';
  }
});

(async () => {
  try {
    db = await openDB();
    const loaded = await read();
    state = loaded ? migrate(loaded) : initial();
    await write(state);
    render();
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(console.warn);
  } catch (e) {
    main.textContent = 'Не удалось открыть локальную базу данных. Открой приложение через HTTPS в Safari. ' + e.message;
  }
})();
