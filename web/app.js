/* Painel de Tráfego — tela. Sem bibliotecas: tudo que vem do Meta (nomes de campanha etc.) entra como texto, nunca como HTML. */
'use strict';

// ---------- Utilidades ----------

const SVG_NS = 'http://www.w3.org/2000/svg';

/** Cria um elemento. `props` aceita class, text, on<evento> e atributos; filhos podem ser nós, textos ou listas. */
function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'open') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

function s(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined) el.setAttribute(k, v);
  return el;
}

/** Marca se o servidor do painel está respondendo, e atualiza o sinal do menu quando isso muda. */
function setOffline(off) {
  if (state.offline === off) return;
  state.offline = off;
  refreshSignal();
}

async function api(method, url, body) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: method === 'GET' ? {} : { 'content-type': 'application/json', 'x-app': '1' },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
  } catch {
    // O navegador não chegou no servidor do painel (programa fechado, VPS fora do ar, sem internet).
    setOffline(true);
    throw new Error('O painel não respondeu. Confira se o programa do painel está aberto e recarregue a página.');
  }
  setOffline(false);
  let data = {};
  try {
    data = await res.json();
  } catch {}
  if (res.status === 401 && url !== '/api/login') {
    state.signedIn = false;
    render();
    throw new Error(data.error || 'Sessão encerrada.');
  }
  if (!res.ok) throw new Error(data.error || 'Algo deu errado. Tente de novo.');
  return data;
}

function toast(message, kind) {
  // O mesmo aviso não se empilha: várias buscas falhando juntas viram um aviso só.
  if ([...document.getElementById('toasts').children].some((t) => t.textContent === message)) return;
  const el = h('div', { class: `toast ${kind || ''}`, text: message, role: kind === 'error' ? 'alert' : 'status' });
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 7000 : 3500);
}
const fail = (err) => toast(err.message, 'error');

// ---------- Formatação (pt-BR) ----------

const nf = (opts) => new Intl.NumberFormat('pt-BR', opts);
const fmtInt = (v) => (v === null || v === undefined ? '—' : nf({ maximumFractionDigits: 0 }).format(v));
const fmtPct = (v) => (v === null || v === undefined ? '—' : nf({ style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v));
const fmtRoas = (v) => (v === null || v === undefined ? '—' : nf({ minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v));
const fmtCompact = (v) => nf({ notation: 'compact', maximumFractionDigits: 1 }).format(v);
function fmtMoney(v, currency) {
  if (v === null || v === undefined) return '—';
  if (!currency || currency === 'MISTO') return nf({ minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);
  try {
    return nf({ style: 'currency', currency }).format(v);
  } catch {
    return `${currency} ${nf({ minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v)}`;
  }
}
const pad = (n) => String(n).padStart(2, '0');
const isoOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseIso = (iso) => new Date(`${iso}T12:00:00`);
const shortDate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const longDate = (iso) => parseIso(iso).toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
function ago(iso) {
  if (!iso) return 'nunca';
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (min < 1) return 'agora há pouco';
  if (min < 60) return `há ${min} min`;
  const hours = Math.round(min / 60);
  return hours < 24 ? `há ${hours} h` : `há ${Math.round(hours / 24)} d`;
}

// ---------- Estado ----------

const PRESETS = [
  { id: 'today', label: 'Hoje', range: (t) => [t, t] },
  { id: 'yesterday', label: 'Ontem', range: (t) => [shift(t, -1), shift(t, -1)] },
  { id: '7d', label: '7 dias', range: (t) => [shift(t, -6), t] },
  { id: '14d', label: '14 dias', range: (t) => [shift(t, -13), t] },
  { id: '30d', label: '30 dias', range: (t) => [shift(t, -29), t] },
  { id: 'month', label: 'Este mês', range: (t) => [`${t.slice(0, 8)}01`, t] },
  { id: 'custom', label: 'Personalizado', range: null },
];
function shift(iso, days) {
  const d = parseIso(iso);
  d.setDate(d.getDate() + days);
  return isoOf(d);
}

const GROUPS = [
  { id: 'campaign', label: 'Campanhas', one: 'Campanha' },
  { id: 'adset', label: 'Conjuntos', one: 'Conjunto' },
  { id: 'ad', label: 'Anúncios', one: 'Anúncio' },
  { id: 'page', label: 'Páginas', one: 'Página' },
  { id: 'account', label: 'Contas', one: 'Conta' },
];

/** Colunas da tabela. `kind` define o formato; `title` explica a conta no cabeçalho. */
const COLUMNS = [
  { id: 'spend', label: 'Gasto', kind: 'money' },
  { id: 'impressions', label: 'Impressões', kind: 'int' },
  { id: 'linkClicks', label: 'Cliques', kind: 'int', title: 'Cliques no link' },
  { id: 'ctr', label: 'CTR', kind: 'pct', title: 'Cliques no link ÷ impressões' },
  { id: 'cpc', label: 'CPC', kind: 'money', title: 'Gasto ÷ cliques no link' },
  { id: 'landingViews', label: 'Vis. da página', kind: 'int', title: 'Visualizações da página de destino' },
  { id: 'connectRate', label: 'Chegada', kind: 'pct', title: 'Visualizações da página ÷ cliques no link' },
  { id: 'checkouts', label: 'Checkouts', kind: 'int', title: 'Finalizações de compra iniciadas' },
  { id: 'purchases', label: 'Compras', kind: 'int', title: 'Compras informadas pelo pixel do Meta' },
  { id: 'cpa', label: 'Custo/compra', kind: 'money', title: 'Gasto ÷ compras' },
  { id: 'revenue', label: 'Receita', kind: 'money', title: 'Valor das compras informado pelo pixel do Meta' },
  { id: 'roas', label: 'ROAS', kind: 'roas', title: 'Receita ÷ gasto' },
];

const CHART_METRICS = [
  { id: 'spend', label: 'Gasto', kind: 'money' },
  { id: 'purchases', label: 'Compras', kind: 'int' },
  { id: 'revenue', label: 'Receita', kind: 'money' },
  { id: 'cpa', label: 'Custo por compra', kind: 'money' },
  { id: 'roas', label: 'ROAS', kind: 'roas' },
];

const today = isoOf(new Date());
const state = {
  signedIn: null,
  overview: null,
  report: null,
  loading: false,
  preset: '7d',
  since: shift(today, -6),
  until: today,
  account: 'all',
  group: 'campaign',
  /** Filtros vindos de clicar numa linha: { campaign, adset, page } com { id, name }. */
  drill: {},
  sort: { col: 'spend', dir: -1 },
  search: '',
  chartMetric: 'spend',
  chartTable: false,
  settings: null,
  showConnect: false,
  /** true quando o navegador não consegue falar com o servidor do painel. */
  offline: false,
};

const formatOf = (kind, currency) => (v) =>
  kind === 'money' ? fmtMoney(v, currency) : kind === 'pct' ? fmtPct(v) : kind === 'roas' ? fmtRoas(v) : fmtInt(v);
const currencyOf = (report) => (report && report.currencies.length === 1 ? report.currencies[0] : 'MISTO');

// ---------- Carregamento ----------

let pollTimer = null;
let reportSeq = 0;

async function loadOverview() {
  state.overview = await api('GET', '/api/overview');
  if (state.account !== 'all' && !state.overview.accounts.some((a) => a.id === state.account)) state.account = 'all';
  schedulePoll();
}

/**
 * Confere o servidor de tempos em tempos. Enquanto ele busca no Meta, a cada 3 s, recarregando os números no fim.
 * Parado, a cada 1 min e só para manter o sinal de conexão em dia: troca o sinal no lugar, sem redesenhar a tela,
 * para não apagar o que a pessoa estiver digitando.
 */
function schedulePoll() {
  clearTimeout(pollTimer);
  const wasRunning = !!(state.overview && state.overview.sync.running);
  pollTimer = setTimeout(
    async () => {
      if (!state.signedIn) return;
      const wasOffline = state.offline;
      try {
        await loadOverview();
      } catch {
        // Servidor fora do ar: api() já marcou no sinal. Continua tentando.
        if (state.signedIn) schedulePoll();
        return;
      }
      const running = state.overview.sync.running;
      // Terminou uma busca no Meta, ou o painel voltou a responder: recarrega os números da tela.
      if ((wasRunning && !running) || wasOffline) {
        try {
          if (route() === 'ajustes') await loadSettings();
          else await loadReport();
        } catch {}
      }
      if (wasRunning || running || wasOffline) render();
      else refreshSignal();
    },
    wasRunning ? 3000 : 60000,
  );
}

async function loadReport() {
  const seq = ++reportSeq;
  state.loading = true;
  renderSoon();
  const params = new URLSearchParams({ since: state.since, until: state.until, account: state.account, group: state.group });
  for (const k of ['campaign', 'adset', 'page']) if (state.drill[k]) params.set(k, state.drill[k].id);
  try {
    const report = await api('GET', `/api/report?${params}`);
    if (seq !== reportSeq) return;
    state.report = report;
  } finally {
    if (seq === reportSeq) state.loading = false;
  }
  render();
}

async function loadSettings() {
  state.settings = await api('GET', '/api/connections');
}

async function syncNow() {
  try {
    const res = await api('POST', '/api/sync');
    await loadOverview();
    render();
    const at = res.until ? new Date(res.until).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
    if (res.skipped === 'fresh') {
      toast(`Os números já estão em dia. Para não gastar o limite do Meta, cada conta é consultada no máximo a cada ${res.gapMinutes} min${at ? `; a próxima busca libera às ${at}` : ''}.`);
    } else if (res.skipped === 'limit') {
      toast(`O painel está respeitando o limite de consultas do Meta${at ? ` e volta a buscar sozinho às ${at}` : ''}.`);
    }
  } catch (err) {
    fail(err);
  }
}

// ---------- Navegação ----------

const route = () => (location.hash.replace(/^#\/?/, '').split('?')[0] === 'ajustes' ? 'ajustes' : 'painel');

/** Depois do "Entrar com Facebook", o servidor volta para #/ajustes?meta=ok|cancelado|erro. Lê o resultado e limpa o endereço. */
function takeMetaReturn() {
  const query = location.hash.split('?')[1];
  if (!query) return null;
  const params = new URLSearchParams(query);
  const result = params.get('meta');
  history.replaceState(null, '', location.pathname + '#/ajustes');
  if (!result) return null;
  if (result === 'ok') return { kind: '', text: 'Conectado com o Facebook. Marque abaixo as contas que quer acompanhar.' };
  if (result === 'cancelado') return { kind: '', text: 'Conexão cancelada: nada mudou.' };
  return { kind: 'error', text: params.get('msg') || 'Não foi possível conectar com o Facebook. Tente de novo.' };
}

async function start() {
  try {
    state.signedIn = (await api('GET', '/api/session')).signedIn;
  } catch {
    state.signedIn = false;
  }
  const metaReturn = takeMetaReturn();
  if (state.signedIn) await enter();
  render();
  if (metaReturn && state.signedIn) toast(metaReturn.text, metaReturn.kind);
}

async function enter() {
  try {
    await loadOverview();
    if (route() === 'ajustes') await loadSettings();
    else await loadReport();
  } catch (err) {
    if (state.signedIn) {
      fail(err);
      schedulePoll();
    }
  }
}

window.addEventListener('hashchange', async () => {
  if (!state.signedIn) return;
  await enter();
  render();
});

let renderQueued = false;
function renderSoon() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    render();
  });
}

function render() {
  const app = document.getElementById('app');
  if (state.signedIn === null) return;
  if (!state.signedIn) return app.replaceChildren(loginView());
  // Guarda o foco do campo de busca para não perder o que a pessoa está digitando.
  const active = document.activeElement;
  const keep = active && active.id === 'search' ? [active.selectionStart, active.selectionEnd] : null;
  app.replaceChildren(shell(route() === 'ajustes' ? settingsView() : dashboardView()));
  if (keep) {
    const input = document.getElementById('search');
    if (input) {
      input.focus();
      input.setSelectionRange(keep[0], keep[1]);
    }
  }
  mountChart();
}

// ---------- Entrar ----------

function loginView() {
  const password = h('input', { class: 'input', type: 'password', id: 'password', autocomplete: 'current-password', required: true });
  const button = h('button', { class: 'btn btn-primary', type: 'submit', text: 'Entrar' });
  const form = h(
    'form',
    {
      class: 'card',
      onsubmit: async (e) => {
        e.preventDefault();
        button.disabled = true;
        try {
          await api('POST', '/api/login', { password: password.value });
          state.signedIn = true;
          await enter();
          render();
        } catch (err) {
          fail(err);
          button.disabled = false;
          password.select();
        }
      },
    },
    brand(),
    h('label', { class: 'field', for: 'password' }, 'Senha do painel', password),
    button,
  );
  setTimeout(() => password.focus(), 0);
  return h('div', { class: 'login' }, form);
}

// ---------- Topo ----------

/** Ícones de traço do menu (24×24). */
const ICONS = {
  campaign: 'M3 11l18-5v12L3 14v-3z M11.6 16.8a3 3 0 1 1-5.8-1.6',
  adset: 'M12 2 2 7l10 5 10-5-10-5z M2 17l10 5 10-5 M2 12l10 5 10-5',
  ad: 'M3 5h18v14H3z M3 15l5-5 4 4 3-3 6 6',
  page: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z M2 12h20 M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z',
  account: 'M3 7h18v13H3z M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2',
  settings: 'M4 21v-7 M4 10V3 M12 21v-9 M12 8V3 M20 21v-5 M20 12V3 M1 14h6 M9 8h6 M17 16h6',
  refresh: 'M21 12a9 9 0 1 1-2.64-6.36 M21 3v6h-6',
  logout: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9',
};
function icon(name) {
  const svg = s('svg', { class: 'icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
  svg.append(s('path', { d: ICONS[name] }));
  return svg;
}

/** O que cada visão mostra, para o subtítulo da página. */
const GROUP_HELP = {
  campaign: 'Gasto e conversões de cada campanha. Clique numa linha para ver os conjuntos dela.',
  adset: 'Gasto e conversões de cada conjunto de anúncios. Clique numa linha para ver os anúncios.',
  ad: 'Cada anúncio, com a situação no Meta e a página para onde ele manda.',
  page: 'Quanto cada página de destino gastou e converteu, somando os anúncios que mandam para ela.',
  account: 'Totais de cada conta de anúncio marcada em Ajustes.',
};
/** Seções do menu lateral: cada item abre o painel já agrupado daquele jeito. */
const MENU = [
  { title: 'Visão geral', items: ['campaign', 'adset', 'ad'] },
  { title: 'Funis e páginas', items: ['page'] },
  { title: 'Contas', items: ['account'] },
];

function goGroup(id) {
  state.group = id;
  state.search = '';
  state.sort = { col: 'spend', dir: -1 };
  // Vindo de Ajustes, a troca de endereço já carrega o relatório; no painel, carrega direto.
  if (route() !== 'painel') location.hash = '#/painel';
  else loadReport().catch(fail);
}

async function signOut() {
  try {
    await api('POST', '/api/logout');
  } catch {}
  state.signedIn = false;
  state.report = null;
  render();
}

function brand() {
  return h(
    'div',
    { class: 'brand' },
    h('img', { src: '/icon.svg', alt: '' }),
    h('div', null, h('div', { class: 'brand-name', text: 'Tráfego' }), h('div', { class: 'brand-sub', text: 'Painel de anúncios' })),
  );
}

/**
 * Sinal de conexão com o Facebook, sempre à vista no menu: bolinha colorida + texto (a cor nunca vai sozinha).
 * Verde = a última busca no Meta deu certo; amarelo = conectado, mas pede atenção; vermelho = o Meta recusou
 * ou o acesso venceu; cinza = nada conectado, ou o próprio painel não respondeu.
 */
function metaSignal() {
  const o = state.overview;
  const m = state.offline
    ? { state: 'off', title: 'Painel sem resposta', detail: 'Confira se o programa do painel está aberto.', checkedAt: null }
    : o && o.meta;
  if (!m) return h('span', { id: 'meta-signal', hidden: true });
  const checked = m.checkedAt ? `Última resposta do Meta: ${ago(m.checkedAt)} (${new Date(m.checkedAt).toLocaleString('pt-BR')}).` : '';
  return h(
    'a',
    { id: 'meta-signal', class: `signal ${m.state}`, href: '#/ajustes', title: `${checked} Clique para abrir Ajustes.`.trim() },
    h('span', { class: 'signal-dot', 'aria-hidden': 'true' }),
    h(
      'span',
      { class: 'signal-text' },
      h('span', { class: 'signal-title', text: m.title }),
      h('span', { class: 'signal-detail', text: m.state === 'ok' && m.checkedAt ? `${m.detail} · conferido ${ago(m.checkedAt)}` : m.detail }),
    ),
  );
}

/** Troca só o sinal, sem redesenhar a tela. */
function refreshSignal() {
  const el = document.getElementById('meta-signal');
  if (el) el.replaceWith(metaSignal());
}

function sidebar() {
  const o = state.overview;
  const syncing = o && o.sync.running;
  const onPanel = route() === 'painel';
  const item = (id) => {
    const g = GROUPS.find((x) => x.id === id);
    return h(
      'a',
      {
        href: '#/painel',
        'aria-current': onPanel && state.group === id ? 'page' : null,
        onclick: (e) => {
          e.preventDefault();
          goGroup(id);
        },
      },
      icon(id),
      g.label,
    );
  };
  return h(
    'aside',
    { class: 'sidebar' },
    brand(),
    metaSignal(),
    h(
      'nav',
      { class: 'menu', 'aria-label': 'Seções' },
      MENU.map((section) => [h('div', { class: 'menu-title', text: section.title }), section.items.map(item)]),
      h('div', { class: 'menu-title', text: 'Configuração' }),
      h('a', { href: '#/ajustes', 'aria-current': onPanel ? null : 'page' }, icon('settings'), 'Ajustes'),
    ),
    h(
      'div',
      { class: 'sidebar-foot' },
      h('button', { class: 'btn btn-accent', type: 'button', disabled: syncing, onclick: syncNow, title: o ? `O painel busca os números sozinho a cada ${o.syncMinutes} min.` : null }, icon('refresh'), syncing ? 'Atualizando…' : 'Atualizar agora'),
      h('div', { class: 'byline', text: 'by NorthScale' }),
      h('button', { class: 'btn-quiet', type: 'button', onclick: signOut }, icon('logout'), 'Sair'),
    ),
  );
}

function pageHeader() {
  const o = state.overview;
  const settings = route() === 'ajustes';
  const group = GROUPS.find((g) => g.id === state.group);
  const syncing = o && o.sync.running;
  const note = !o
    ? ''
    : syncing
      ? `Buscando no Meta${o.sync.total ? ` ${o.sync.done}/${o.sync.total}` : ''}…`
      : o.sync.waitUntil
        ? `Limite do Meta: volta a buscar às ${new Date(o.sync.waitUntil).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
        : o.accounts.length && o.lastSync
          ? `Atualizado ${new Date(o.lastSync).toLocaleTimeString('pt-BR')}`
          : '';
  return h(
    'header',
    { class: 'page-head' },
    h(
      'div',
      null,
      h('h1', { text: settings ? 'Ajustes' : group.label }),
      h('p', { class: 'page-sub', text: settings ? 'Contas do Meta, dados de exemplo e senha do painel.' : GROUP_HELP[group.id] }),
    ),
    note ? h('div', { class: 'page-note', title: o && o.lastSync ? `Última busca no Meta: ${new Date(o.lastSync).toLocaleString('pt-BR')}` : null, text: note }) : null,
  );
}

function shell(view) {
  return h('div', { class: 'layout' }, sidebar(), h('div', { class: 'content' }, pageHeader(), view));
}

// ---------- Painel ----------

function banners() {
  const o = state.overview;
  const out = [];
  if (!o) return out;
  if (o.hasDemo) {
    out.push(
      h(
        'div',
        { class: 'banner', role: 'note' },
        h(
          'div',
          null,
          h('strong', { text: 'Dados de exemplo. ' }),
          'As contas "Exemplo" têm números inventados, só para mostrar as telas. ',
          h('a', { href: '#/ajustes', text: 'Conecte o Meta ou remova o exemplo em Ajustes.' }),
        ),
      ),
    );
  }
  if (o.problems.length) {
    out.push(
      h(
        'div',
        { class: 'banner danger', role: 'alert' },
        h('div', null, h('strong', { text: 'Há contas que não atualizaram:' }), h('ul', null, o.problems.map((p) => h('li', { text: p })))),
      ),
    );
  }
  return out;
}

function dashboardView() {
  const o = state.overview;
  if (o && !o.accounts.length) {
    return h(
      'main',
      null,
      banners(),
      h(
        'div',
        { class: 'card empty-state' },
        h('h3', { text: 'Nenhuma conta de anúncio no painel ainda' }),
        h('p', { text: 'Conecte o Meta com um token e marque as contas que quer acompanhar.' }),
        h('a', { class: 'btn btn-primary', href: '#/ajustes', text: 'Ir para Ajustes' }),
      ),
    );
  }
  const r = state.report;
  if (!r) return h('main', null, banners(), h('div', { class: 'card empty-state', text: 'Carregando…' }));
  const body = h('div', { class: `stack ${state.loading ? 'loading' : ''}` }, tiles(r), chartCard(r), tableCard(r));
  return h('main', null, banners(), filters(), mixedCurrencyNote(r), body);
}

function mixedCurrencyNote(r) {
  if (r.currencies.length < 2) return null;
  return h('div', {
    class: 'banner',
    role: 'note',
    text: `As contas selecionadas usam moedas diferentes (${r.currencies.join(', ')}). Os totais somam valores de moedas diferentes: filtre por conta para ver o total certo.`,
  });
}

function setPeriod(preset, since, until) {
  state.preset = preset;
  state.since = since;
  state.until = until;
  loadReport().catch(fail);
}

function filters() {
  const o = state.overview;
  const custom = state.preset === 'custom';
  const dateInput = (key) =>
    h('input', {
      class: 'input',
      type: 'date',
      value: state[key],
      max: today,
      'aria-label': key === 'since' ? 'De' : 'Até',
      onchange: (e) => {
        if (!e.target.value) return;
        const next = { since: state.since, until: state.until, [key]: e.target.value };
        if (next.since > next.until) next[key === 'since' ? 'until' : 'since'] = e.target.value;
        setPeriod('custom', next.since, next.until);
      },
    });
  const drillChips = ['campaign', 'adset', 'page']
    .filter((k) => state.drill[k])
    .map((k) =>
      h(
        'span',
        { class: 'chip', title: state.drill[k].name },
        h('span', { text: `${{ campaign: 'Campanha', adset: 'Conjunto', page: 'Página' }[k]}: ${state.drill[k].name}` }),
        h('button', {
          type: 'button',
          'aria-label': 'Remover filtro',
          text: '×',
          onclick: () => {
            delete state.drill[k];
            loadReport().catch(fail);
          },
        }),
      ),
    );
  return h(
    'section',
    { class: 'card filters', 'aria-label': 'Filtros' },
    h('span', { class: 'eyebrow', text: 'Período' }),
    h(
      'div',
      { class: 'segmented', role: 'group', 'aria-label': 'Período' },
      PRESETS.map((p) =>
        h('button', {
          type: 'button',
          'aria-pressed': String(state.preset === p.id),
          text: p.label,
          onclick: () => {
            if (p.range) setPeriod(p.id, ...p.range(today));
            else {
              state.preset = 'custom';
              render();
            }
          },
        }),
      ),
    ),
    custom ? h('span', { class: 'custom-range' }, dateInput('since'), 'até', dateInput('until')) : null,
    o && o.accounts.length > 1
      ? h(
          'select',
          {
            class: 'input',
            'aria-label': 'Conta de anúncio',
            onchange: (e) => {
              state.account = e.target.value;
              loadReport().catch(fail);
            },
          },
          h('option', { value: 'all', text: 'Todas as contas' }),
          o.accounts.map((a) => {
            const opt = h('option', { value: a.id, text: a.name });
            opt.selected = a.id === state.account;
            return opt;
          }),
        )
      : null,
    drillChips.length ? h('div', { class: 'chips' }, drillChips) : null,
  );
}

/** Variação contra o período anterior. `better`: 1 = subir é bom, -1 = subir é ruim, 0 = neutro. */
function delta(current, previous, better) {
  if (current === null || previous === null || !previous) return null;
  const change = (current - previous) / previous;
  if (!Number.isFinite(change)) return null;
  const up = change >= 0;
  const cls = better === 0 || Math.abs(change) < 0.0005 ? '' : up === better > 0 ? 'good' : 'bad';
  return h('span', { class: `delta ${cls}`, text: `${up ? '▲' : '▼'} ${nf({ style: 'percent', maximumFractionDigits: 1 }).format(Math.abs(change))}` });
}

function tiles(r) {
  const cur = currencyOf(r);
  const t = r.total;
  const p = r.previous;
  const days = r.daily.length;
  const versus = days === 1 ? 'vs. dia anterior' : `vs. ${days} dias antes`;
  const tile = (label, value, d, extra, title) =>
    h(
      'div',
      { class: 'card tile', title: title || null },
      h('div', { class: 'value', text: value }),
      h('div', { class: 'label', text: label }),
      h('div', { class: 'foot' }, d ? [d, ` ${versus}`] : extra || (p.spend ? '' : 'sem período anterior para comparar')),
    );
  return h(
    'section',
    { class: 'tiles', 'aria-label': 'Números do período' },
    tile('Gasto', fmtMoney(t.spend, cur), delta(t.spend, p.spend, 0)),
    tile('Compras', fmtInt(t.purchases), delta(t.purchases, p.purchases, 1), null, 'Compras informadas pelo pixel do Meta'),
    tile('Custo por compra', fmtMoney(t.cpa, cur), delta(t.cpa, p.cpa, -1), null, 'Gasto ÷ compras'),
    tile('Receita', fmtMoney(t.revenue, cur), delta(t.revenue, p.revenue, 1), null, 'Valor das compras informado pelo pixel do Meta'),
    tile('ROAS', fmtRoas(t.roas), delta(t.roas, p.roas, 1), null, 'Receita ÷ gasto'),
    tile('Cliques no link', fmtInt(t.linkClicks), null, `CPC ${fmtMoney(t.cpc, cur)} · CTR ${fmtPct(t.ctr)}`),
  );
}

// ---------- Gráfico por dia ----------

function chartCard(r) {
  const metric = CHART_METRICS.find((m) => m.id === state.chartMetric);
  const cur = currencyOf(r);
  const unit = metric.kind === 'money' && cur !== 'MISTO' ? ` (${cur})` : '';
  const dailyTable = () => {
    const fmt = (m) => formatOf(m.kind, cur);
    return h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        { class: 'data plain' },
        h('thead', null, h('tr', null, h('th', { text: 'Dia' }), CHART_METRICS.map((m) => h('th', { text: m.label })))),
        h('tbody', null, r.daily.map((d) => h('tr', null, h('td', { text: longDate(d.date) }), CHART_METRICS.map((m) => h('td', { text: fmt(m)(d[m.id]) }))))),
      ),
    );
  };
  return h(
    'section',
    { class: 'card card-pad' },
    h(
      'div',
      { class: 'card-head' },
      h('h2', null, `${metric.label} por dia${unit}`),
      h(
        'div',
        { class: 'form-row' },
        h(
          'div',
          { class: 'segmented', role: 'group', 'aria-label': 'Medida do gráfico' },
          CHART_METRICS.map((m) =>
            h('button', {
              type: 'button',
              'aria-pressed': String(m.id === state.chartMetric),
              text: m.label,
              onclick: () => {
                state.chartMetric = m.id;
                render();
              },
            }),
          ),
        ),
        h('button', {
          class: 'btn btn-small',
          type: 'button',
          'aria-pressed': String(state.chartTable),
          text: state.chartTable ? 'Ver gráfico' : 'Ver em tabela',
          onclick: () => {
            state.chartTable = !state.chartTable;
            render();
          },
        }),
      ),
    ),
    state.chartTable ? dailyTable() : h('div', { class: 'chart', id: 'chart' }),
  );
}

/** Maior valor "redondo" do eixo, para as 4 divisões caírem em números limpos. */
function niceMax(max) {
  if (!(max > 0)) return 1;
  const step = max / 4;
  const pow = 10 ** Math.floor(Math.log10(step));
  const nice = [1, 2, 2.5, 5, 10].find((m) => m * pow >= step) * pow;
  return nice * 4;
}

let chartObserver = null;
function mountChart() {
  const host = document.getElementById('chart');
  if (chartObserver) chartObserver.disconnect();
  if (!host || !state.report) return;
  let lastWidth = 0;
  chartObserver = new ResizeObserver(() => {
    if (Math.abs(host.clientWidth - lastWidth) < 2) return;
    lastWidth = host.clientWidth;
    drawChart(host);
  });
  chartObserver.observe(host);
}

function drawChart(host) {
  const r = state.report;
  const metric = CHART_METRICS.find((m) => m.id === state.chartMetric);
  const cur = currencyOf(r);
  const fmt = formatOf(metric.kind, cur);
  const data = r.daily;
  const W = Math.max(300, host.clientWidth);
  const H = host.clientHeight || 260;
  const m = { top: 14, right: 76, bottom: 26, left: 48 };
  const iw = W - m.left - m.right;
  const ih = H - m.top - m.bottom;
  const values = data.map((d) => d[metric.id]);
  const present = values.filter((v) => v !== null && v !== undefined);
  const max = niceMax(Math.max(0, ...present));
  const x = (i) => m.left + (data.length === 1 ? iw / 2 : (i * iw) / (data.length - 1));
  const y = (v) => m.top + ih - (v / max) * ih;

  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: '0', 'aria-label': `${metric.label} por dia, de ${shortDate(r.since)} a ${shortDate(r.until)}. Use as setas para percorrer os dias.` });

  // Grade e eixo Y: números limpos, discretos.
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    svg.append(s('line', { class: i === 0 ? 'axis' : 'grid', x1: m.left, x2: m.left + iw, y1: y(v), y2: y(v) }));
    const label = s('text', { x: m.left - 8, y: y(v) + 4, 'text-anchor': 'end' });
    label.textContent = metric.kind === 'roas' ? fmtRoas(v) : max >= 10000 ? fmtCompact(v) : nf({ maximumFractionDigits: max < 10 ? 1 : 0 }).format(v);
    svg.append(label);
  }
  // Eixo X: no máximo ~8 datas, sem amontoar.
  const every = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(iw / 70))));
  const lastIndex = data.length - 1;
  data.forEach((d, i) => {
    // Sempre mostra o último dia; some com a data vizinha que ficaria colada nele.
    if (i !== lastIndex && (i % every !== 0 || lastIndex - i < every * 0.7)) return;
    const label = s('text', { x: x(i), y: H - 6, 'text-anchor': 'middle' });
    label.textContent = shortDate(d.date);
    svg.append(label);
  });

  if (!present.length) {
    const empty = s('text', { class: 'empty', x: m.left + iw / 2, y: m.top + ih / 2, 'text-anchor': 'middle' });
    empty.textContent = 'Sem números neste período.';
    svg.append(empty);
    host.replaceChildren(svg);
    return;
  }

  // Linha (quebra onde não há valor, ex.: custo por compra num dia sem compras) e a área embaixo.
  const segments = [];
  let current = [];
  values.forEach((v, i) => {
    if (v === null || v === undefined) {
      if (current.length) segments.push(current);
      current = [];
    } else current.push(i);
  });
  if (current.length) segments.push(current);
  for (const seg of segments) {
    const path = seg.map((i, k) => `${k ? 'L' : 'M'}${x(i).toFixed(1)},${y(values[i]).toFixed(1)}`).join(' ');
    if (seg.length > 1) {
      svg.append(s('path', { class: 'area', d: `${path} L${x(seg[seg.length - 1]).toFixed(1)},${y(0)} L${x(seg[0]).toFixed(1)},${y(0)} Z` }));
      svg.append(s('path', { class: 'line', d: path }));
    } else {
      svg.append(s('circle', { class: 'dot', cx: x(seg[0]), cy: y(values[seg[0]]), r: 4 }));
    }
  }
  // Ponto e valor do último dia com dado: o único rótulo direto.
  const last = values.findLastIndex((v) => v !== null && v !== undefined);
  svg.append(s('circle', { class: 'dot', cx: x(last), cy: y(values[last]), r: 4 }));
  const endLabel = s('text', { class: 'end-label', x: Math.min(x(last) + 9, W - m.right + 9), y: y(values[last]) + 4 });
  endLabel.textContent = fmt(values[last]);
  svg.append(endLabel);

  // Leitura por dia: linha vertical que segue o ponteiro (ou as setas do teclado) e um quadro com todos os números.
  const cross = s('line', { class: 'cross', y1: m.top, y2: m.top + ih, visibility: 'hidden' });
  const mark = s('circle', { class: 'dot', r: 5, visibility: 'hidden' });
  svg.append(cross, mark);
  const tip = h('div', { class: 'tip', hidden: true });
  let index = -1;
  const show = (i) => {
    index = Math.max(0, Math.min(data.length - 1, i));
    const d = data[index];
    const v = values[index];
    cross.setAttribute('x1', x(index));
    cross.setAttribute('x2', x(index));
    cross.setAttribute('visibility', 'visible');
    if (v !== null && v !== undefined) {
      mark.setAttribute('cx', x(index));
      mark.setAttribute('cy', y(v));
      mark.setAttribute('visibility', 'visible');
    } else mark.setAttribute('visibility', 'hidden');
    tip.replaceChildren(
      h('div', { class: 'tip-date', text: longDate(d.date) }),
      h('div', { class: 'tip-row tip-main' }, h('span', null, h('i', { class: 'key' }), metric.label), h('b', { text: fmt(v) })),
      CHART_METRICS.filter((c) => c.id !== metric.id).map((c) => h('div', { class: 'tip-row' }, h('span', { text: c.label }), h('b', { text: formatOf(c.kind, cur)(d[c.id]) }))),
    );
    tip.hidden = false;
    const left = x(index) + 14 + tip.offsetWidth > W ? x(index) - 14 - tip.offsetWidth : x(index) + 14;
    tip.style.left = `${Math.max(0, left)}px`;
    tip.style.top = `${m.top}px`;
  };
  const hide = () => {
    index = -1;
    cross.setAttribute('visibility', 'hidden');
    mark.setAttribute('visibility', 'hidden');
    tip.hidden = true;
  };
  svg.addEventListener('pointermove', (e) => {
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    show(data.length === 1 ? 0 : Math.round(((px - m.left) / iw) * (data.length - 1)));
  });
  svg.addEventListener('pointerleave', hide);
  svg.addEventListener('blur', hide);
  svg.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      show(index < 0 ? data.length - 1 : index + (e.key === 'ArrowRight' ? 1 : -1));
    } else if (e.key === 'Escape') hide();
  });
  host.replaceChildren(svg, tip);
}

// ---------- Tabela ----------

function sortedRows(r) {
  const q = state.search.trim().toLowerCase();
  const rows = q ? r.rows.filter((row) => `${row.name} ${row.context || ''} ${row.url || ''}`.toLowerCase().includes(q)) : r.rows.slice();
  const { col, dir } = state.sort;
  rows.sort((a, b) => {
    if (col === 'name') return a.name.localeCompare(b.name, 'pt-BR') * dir;
    const av = a[col];
    const bv = b[col];
    // Sem valor (—) fica sempre no fim, em qualquer ordem.
    if (av === null && bv === null) return 0;
    if (av === null) return 1;
    if (bv === null) return -1;
    return (av - bv) * dir;
  });
  return rows;
}

const STATUS = { ACTIVE: 'Ativo', PAUSED: 'Pausado', CAMPAIGN_PAUSED: 'Campanha pausada', ADSET_PAUSED: 'Conjunto pausado', ARCHIVED: 'Arquivado', DELETED: 'Excluído', DISAPPROVED: 'Reprovado', PENDING_REVIEW: 'Em análise', WITH_ISSUES: 'Com problemas', IN_PROCESS: 'Processando' };

function drillInto(row) {
  const g = state.group;
  if (g === 'campaign') {
    state.drill.campaign = { id: row.key, name: row.name };
    state.group = 'adset';
  } else if (g === 'adset') {
    state.drill.adset = { id: row.key, name: row.name };
    state.group = 'ad';
  } else if (g === 'page') {
    state.drill.page = { id: row.key, name: row.name };
    state.group = 'ad';
  } else if (g === 'account') {
    state.account = row.key;
    state.group = 'campaign';
  } else return;
  state.search = '';
  state.sort = { col: 'spend', dir: -1 };
  loadReport().catch(fail);
}

function exportCsv(r, rows) {
  const group = GROUPS.find((g) => g.id === r.group);
  const dec = (v, digits) => (v === null || v === undefined ? '' : nf({ minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false }).format(v));
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const header = [group.one, 'Contexto', 'Página de destino', ...COLUMNS.map((c) => c.title || c.label)];
  const lines = rows.map((row) => [
    cell(row.name),
    cell(row.context),
    cell(row.url),
    ...COLUMNS.map((c) => (c.kind === 'int' ? dec(row[c.id], 0) : c.kind === 'pct' ? dec(row[c.id] === null ? null : row[c.id] * 100, 2) : dec(row[c.id], 2))),
  ]);
  // Ponto e vírgula e vírgula decimal: abre direto no Excel em português.
  const csv = '﻿' + [header.map(cell), ...lines].map((l) => l.join(';')).join('\r\n');
  const link = h('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })), download: `painel-${r.group}-${r.since}_${r.until}.csv` });
  document.body.append(link);
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(link.href);
    link.remove();
  }, 1000);
}

function tableCard(r) {
  const cur = currencyOf(r);
  const group = GROUPS.find((g) => g.id === r.group);
  const rows = sortedRows(r);
  const canDrill = r.group !== 'ad';
  const sortBy = (col) => {
    state.sort = state.sort.col === col ? { col, dir: -state.sort.dir } : { col, dir: col === 'name' ? 1 : -1 };
    render();
  };
  const th = (col, label, title) =>
    h(
      'th',
      { 'aria-sort': state.sort.col === col ? (state.sort.dir > 0 ? 'ascending' : 'descending') : null, title: title || null },
      h('button', { type: 'button', onclick: () => sortBy(col) }, label, state.sort.col === col ? (state.sort.dir > 0 ? ' ▲' : ' ▼') : ''),
    );
  const cellFor = (row, c) => h('td', { text: formatOf(c.kind, row.currency === 'MISTO' ? 'MISTO' : cur === 'MISTO' ? row.currency : cur)(row[c.id]) });
  const nameCell = (row) => {
    const sub = [];
    if (row.context) sub.push(h('div', { class: 'cell-sub', text: row.context }));
    if (r.group === 'ad' || r.group === 'page') {
      sub.push(
        h(
          'div',
          { class: 'cell-sub' },
          row.url
            ? h('a', { href: row.url, target: '_blank', rel: 'noopener noreferrer', title: row.url, onclick: (e) => e.stopPropagation(), text: r.group === 'page' ? 'Abrir página ↗' : `→ ${row.url.replace(/^https?:\/\//, '').split('?')[0]}` })
            : 'Página de destino não identificada',
        ),
      );
    }
    if (r.group !== 'ad' && r.group !== 'page') sub.push(h('div', { class: 'cell-sub', text: `${fmtInt(row.ads)} anúncio${row.ads === 1 ? '' : 's'} com números · ${fmtInt(row.activeAds)} ativo${row.activeAds === 1 ? '' : 's'}` }));
    if (r.group === 'page') sub.push(h('div', { class: 'cell-sub', text: `${fmtInt(row.ads)} anúncio${row.ads === 1 ? '' : 's'} · ${fmtInt(row.activeAds)} ativo${row.activeAds === 1 ? '' : 's'}` }));
    const badge = r.group === 'ad' && row.status ? h('span', { class: `state ${row.status === 'ACTIVE' ? 'on' : ''}`, text: STATUS[row.status] || row.status }) : null;
    return h('td', null, h('div', { class: 'cell-name' }, row.name, badge), sub);
  };

  const table = rows.length
    ? h(
        'table',
        { class: 'data' },
        h('thead', null, h('tr', null, th('name', group.one), COLUMNS.map((c) => th(c.id, c.label, c.title)))),
        h(
          'tbody',
          null,
          rows.map((row) =>
            h(
              'tr',
              {
                class: canDrill ? 'clickable' : null,
                tabindex: canDrill ? '0' : null,
                title: canDrill ? 'Clique para detalhar' : null,
                onclick: canDrill ? () => drillInto(row) : null,
                onkeydown: canDrill
                  ? (e) => {
                      if (e.key === 'Enter') drillInto(row);
                    }
                  : null,
              },
              nameCell(row),
              COLUMNS.map((c) => cellFor(row, c)),
            ),
          ),
        ),
        state.search
          ? null
          : h('tfoot', null, h('tr', null, h('td', { text: `Total (${fmtInt(rows.length)})` }), COLUMNS.map((c) => h('td', { text: formatOf(c.kind, cur)(r.total[c.id]) })))),
      )
    : h('div', { class: 'empty-state', text: state.search ? 'Nada encontrado para essa busca.' : 'Sem números neste período para os filtros escolhidos.' });

  return h(
    'section',
    { class: 'card' },
    h(
      'div',
      { class: 'card-pad' },
      h(
        'div',
        { class: 'card-head' },
        h('h2', null, group.label, ' ', h('span', { class: 'sub', text: `${fmtInt(rows.length)} ${rows.length === 1 ? 'linha' : 'linhas'}` })),
        h(
          'div',
          { class: 'table-tools' },
          h('input', {
            class: 'input',
            id: 'search',
            type: 'search',
            placeholder: `Buscar ${group.label.toLowerCase()}…`,
            'aria-label': 'Buscar na tabela',
            value: state.search,
            oninput: (e) => {
              state.search = e.target.value;
              render();
            },
          }),
          h('button', { class: 'btn btn-small', type: 'button', disabled: !rows.length, onclick: () => exportCsv(r, rows), text: 'Baixar CSV' }),
        ),
      ),
      r.group === 'page' ? h('p', { class: 'muted', text: 'Cada linha é uma página de destino (domínio + caminho, sem parâmetros). O painel lê o link direto do anúncio no Meta.' }) : null,
    ),
    h('div', { class: 'table-wrap' }, table),
  );
}

// ---------- Ajustes ----------

function settingsView() {
  const st = state.settings;
  if (!st) return h('main', null, h('div', { class: 'card empty-state', text: 'Carregando…' }));
  const meta = st.connections.filter((c) => c.kind === 'meta');
  const demo = st.connections.find((c) => c.kind === 'demo');

  const apply = (data) => {
    state.settings = { ...state.settings, ...data };
    return loadOverview().then(render);
  };
  const run = (fn, done) => async (e) => {
    const button = e && e.currentTarget;
    if (button) button.disabled = true;
    try {
      await apply(await fn());
      if (done) toast(done);
    } catch (err) {
      fail(err);
      if (button) button.disabled = false;
    }
  };

  const accountList = (c) =>
    c.accounts.length
      ? h(
          'ul',
          { class: 'accounts' },
          c.accounts.map((a) =>
            h(
              'li',
              null,
              h(
                'label',
                null,
                h('input', {
                  type: 'checkbox',
                  checked: a.selected,
                  onchange: (e) => {
                    const on = e.target.checked;
                    api('PUT', `/api/accounts/${encodeURIComponent(a.id)}`, { selected: on })
                      .then(apply)
                      .then(() => toast(on ? `Buscando os números de "${a.name}"…` : `"${a.name}" saiu do painel.`))
                      .catch((err) => {
                        fail(err);
                        e.target.checked = !on;
                      });
                  },
                }),
                h(
                  'div',
                  null,
                  h('div', { class: 'acc-name' }, a.name, a.active ? null : h('span', { class: 'badge', text: 'Conta inativa no Meta' })),
                  h('div', { class: 'acc-meta', text: `${a.id.replace('act_', '')} · ${a.currency} · ${a.selected ? `atualizada ${ago(a.lastSyncAt)}` : 'fora do painel'}` }),
                  a.selected && a.lastSyncError ? h('div', { class: 'acc-error', text: a.lastSyncError }) : null,
                ),
              ),
            ),
          ),
        )
      : h('p', { class: 'muted', text: 'Este token não enxerga nenhuma conta de anúncio. Atribua as contas ao usuário do sistema no Gerenciador de Negócios e clique em "Atualizar lista de contas".' });

  const connectionBlock = (c) =>
    h(
      'div',
      { class: 'conn' },
      h(
        'div',
        { class: 'conn-head' },
        h('h3', { text: c.label }),
        h('span', {
          class: `status ${c.status === 'error' ? 'error' : ''}`,
          text: c.status === 'error' ? 'Acesso recusado' : 'Conectado',
          title: c.checkedAt ? `Última resposta do Meta: ${new Date(c.checkedAt).toLocaleString('pt-BR')}` : null,
        }),
        h('span', {
          class: 'muted',
          text:
            c.source === 'login'
              ? `${c.ownerName ? `${c.ownerName} · ` : ''}pelo Facebook · ${c.tokenExpiresAt ? `acesso até ${new Date(c.tokenExpiresAt).toLocaleDateString('pt-BR')}` : 'sem data de vencimento'}`
              : `${c.ownerName ? `${c.ownerName} · ` : ''}token terminado em ${c.tokenHint || '????'}`,
        }),
        h('span', { class: 'muted', text: `· conferido ${ago(c.checkedAt)}` }),
        h(
          'div',
          { class: 'actions' },
          h('button', { class: 'btn btn-small', type: 'button', text: 'Atualizar lista de contas', onclick: run(() => api('POST', `/api/connections/${c.id}/refresh`), 'Lista de contas atualizada.') }),
          c.source === 'login' && st.metaLogin
            ? h('a', { class: 'btn btn-small', href: `/api/meta/login?connection=${c.id}`, title: 'Renova o acesso pela tela do Facebook. Contas marcadas e números ficam como estão.', text: 'Reconectar' })
            : null,
          h('button', {
            class: 'btn btn-small',
            type: 'button',
            text: 'Trocar token',
            onclick: () => {
              state.replaceFor = state.replaceFor === c.id ? null : c.id;
              render();
            },
          }),
          h('button', {
            class: 'btn btn-small btn-danger',
            type: 'button',
            text: state.confirmRemove === c.id ? 'Confirmar remoção' : 'Remover',
            title: 'Remove a conexão, as contas dela e os números já guardados.',
            onclick: (e) => {
              if (state.confirmRemove !== c.id) {
                state.confirmRemove = c.id;
                render();
                return;
              }
              state.confirmRemove = null;
              run(() => api('DELETE', `/api/connections/${c.id}`), 'Conexão removida.')(e);
            },
          }),
        ),
      ),
      c.status === 'error' && c.lastError ? h('p', { class: 'acc-error', text: c.lastError }) : null,
      state.replaceFor === c.id ? tokenForm(c) : null,
      accountList(c),
    );

  function tokenForm(existing) {
    const token = h('textarea', { class: 'input', id: 'token', spellcheck: 'false', autocomplete: 'off', placeholder: 'EAAB…', required: true });
    const label = existing ? null : h('input', { class: 'input', id: 'label', maxlength: '60', placeholder: 'Ex.: NorthScale' });
    return h(
      'form',
      {
        class: 'form',
        onsubmit: async (e) => {
          e.preventDefault();
          const button = e.submitter;
          if (button) button.disabled = true;
          try {
            const data = existing
              ? await api('POST', `/api/connections/${existing.id}/token`, { token: token.value })
              : await api('POST', '/api/connections', { token: token.value, label: label.value });
            state.showConnect = false;
            state.replaceFor = null;
            await apply(data);
            toast(existing ? 'Token trocado.' : 'Conectado. Marque abaixo as contas que quer acompanhar.');
          } catch (err) {
            fail(err);
            if (button) button.disabled = false;
          }
        },
      },
      existing ? null : h('label', { class: 'field', for: 'label' }, 'Nome desta conexão', h('small', { text: 'Opcional. Serve só para você reconhecer, se houver mais de uma.' }), label),
      h(
        'label',
        { class: 'field', for: 'token' },
        existing ? 'Novo token' : 'Token do Meta',
        h('small', { text: 'Fica guardado cifrado no servidor e não aparece mais na tela. O painel só lê: não altera campanhas.' }),
        token,
      ),
      h(
        'div',
        { class: 'form-row' },
        h('button', { class: 'btn btn-primary', type: 'submit', text: existing ? 'Trocar token' : 'Conectar' }),
        h('button', {
          class: 'btn',
          type: 'button',
          text: 'Cancelar',
          onclick: () => {
            state.showConnect = false;
            state.replaceFor = null;
            render();
          },
        }),
      ),
    );
  }

  const guide = h(
    'details',
    { class: 'guide' },
    h('summary', { text: 'Como gerar o token (uma vez só)' }),
    h(
      'ol',
      null,
      h('li', { text: 'Quem faz: alguém com acesso de administrador ao Gerenciador de Negócios (business.facebook.com).' }),
      h('li', { text: 'Em Configurações do negócio › Usuários › Usuários do sistema, clique em Adicionar e crie um usuário (função Funcionário basta).' }),
      h('li', { text: 'Com o usuário selecionado, clique em Atribuir ativos › Contas de anúncios, marque as contas e dê a permissão "Ver desempenho".' }),
      h('li', { text: 'Clique em Gerar token, escolha o aplicativo do negócio e marque a permissão ads_read. Escolha a validade "Nunca" se aparecer a opção.' }),
      h('li', { text: 'Copie o token e cole aqui. Ele só é mostrado uma vez pelo Meta.' }),
    ),
    h('p', {
      class: 'muted',
      text: 'Se o negócio ainda não tiver um aplicativo, crie um em developers.facebook.com (tipo "Empresa") e vincule ao negócio. Os nomes dos menus do Meta mudam de vez em quando. Conta de outro negócio: peça ao dono para compartilhar a conta com o seu negócio (acesso de parceiro) e atribua ao mesmo usuário do sistema — ela aparece aqui em "Atualizar lista de contas".',
    }),
  );

  const loginHint = h(
    'details',
    { class: 'guide' },
    h('summary', { text: 'Prefere um botão "Entrar com Facebook"?' }),
    h(
      'ol',
      null,
      h('li', { text: 'É ativado uma vez por quem cuida do servidor; depois cada gestor só clica e autoriza.' }),
      h('li', { text: 'No aplicativo do Meta (developers.facebook.com), adicione o produto "Login do Facebook" e cadastre este endereço em "URIs de redirecionamento do OAuth válidos":' }),
      h('li', null, h('code', { text: st.metaRedirect || '' })),
      h('li', { text: 'Copie o ID do aplicativo e a chave secreta para o .env do painel (META_APP_ID e META_APP_SECRET) e reinicie.' }),
    ),
    h('p', {
      class: 'muted',
      text: 'O acesso pelo botão vale cerca de 60 dias e o painel avisa antes de vencer. O token de usuário do sistema, colado aqui, não vence.',
    }),
  );

  const password = () => {
    const current = h('input', { class: 'input', type: 'password', id: 'pw-current', autocomplete: 'current-password', required: true });
    const next = h('input', { class: 'input', type: 'password', id: 'pw-next', autocomplete: 'new-password', minlength: '8', required: true });
    return h(
      'form',
      {
        class: 'form',
        onsubmit: async (e) => {
          e.preventDefault();
          try {
            await api('POST', '/api/password', { current: current.value, next: next.value });
            toast('Senha trocada. Entre de novo com a senha nova.');
            state.signedIn = false;
            render();
          } catch (err) {
            fail(err);
          }
        },
      },
      h('label', { class: 'field', for: 'pw-current' }, 'Senha atual', current),
      h('label', { class: 'field', for: 'pw-next' }, 'Senha nova', h('small', { text: 'Pelo menos 8 caracteres. É uma senha só para a equipe toda; trocar desconecta todo mundo.' }), next),
      h('div', { class: 'form-row' }, h('button', { class: 'btn', type: 'submit', text: 'Trocar senha' })),
    );
  };

  return h(
    'main',
    null,
    h(
      'section',
      { class: 'card card-pad' },
      h(
        'div',
        { class: 'card-head' },
        h('h2', null, 'Contas do Meta ', h('span', { class: 'sub', text: `· o painel busca os números a cada ${state.overview ? state.overview.syncMinutes : 30} min${
          state.overview && state.overview.sync.usagePct != null ? ` · uso do limite do Meta: ${state.overview.sync.usagePct}%` : ''
        }` })),
        state.showConnect
          ? null
          : h(
              'div',
              { class: 'form-row' },
              st.metaLogin ? h('a', { class: 'btn btn-primary', href: '/api/meta/login', text: meta.length ? 'Conectar outra conta do Facebook' : 'Entrar com Facebook' }) : null,
              h('button', {
                class: st.metaLogin ? 'btn' : 'btn btn-primary',
                type: 'button',
                text: st.metaLogin ? 'Colar um token' : meta.length ? 'Conectar outro token' : 'Conectar o Meta',
                onclick: () => {
                  state.showConnect = true;
                  render();
                },
              }),
            ),
      ),
      state.showConnect ? h('div', { class: 'form' }, tokenForm(null), guide, st.metaLogin ? null : loginHint) : null,
      meta.length
        ? meta.map(connectionBlock)
        : state.showConnect
          ? null
          : h('p', {
              class: 'muted',
              text: st.metaLogin
                ? 'Nenhuma conta conectada. Clique em "Entrar com Facebook", autorize na tela do Facebook e marque as contas que quer ver no painel.'
                : 'Nenhum token conectado. Clique em "Conectar o Meta", cole o token e marque as contas que quer ver no painel.',
            }),
      meta.length ? h('p', { class: 'muted', text: `Ao marcar uma conta, o painel carrega os últimos ${st.backfillDays} dias dela. Contas com muitos anúncios podem levar alguns minutos.` }) : null,
    ),
    h(
      'section',
      { class: 'card card-pad' },
      h('div', { class: 'card-head' }, h('h2', { text: 'Dados de exemplo' })),
      h(
        'div',
        { class: 'form' },
        h('p', {
          class: 'muted',
          text: demo ? 'O painel está mostrando duas contas "Exemplo" com números inventados. Remova quando as contas reais estiverem conectadas.' : 'Duas contas de mentira, com números inventados, para ver como as telas funcionam antes de conectar o Meta.',
        }),
        h(
          'div',
          { class: 'form-row' },
          h('button', { class: 'btn', type: 'button', text: demo ? 'Remover dados de exemplo' : 'Adicionar dados de exemplo', onclick: run(() => api('POST', '/api/demo', { on: !demo }), demo ? 'Dados de exemplo removidos.' : 'Dados de exemplo adicionados.') }),
        ),
      ),
    ),
    h('section', { class: 'card card-pad' }, h('div', { class: 'card-head' }, h('h2', { text: 'Senha do painel' })), password()),
  );
}

start();
