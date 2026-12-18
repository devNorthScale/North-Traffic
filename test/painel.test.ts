import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { hashPassword, seal, unseal, verifyPassword } from '../src/crypto.ts';
import { chunkRange, daysInRange, eachDay, todayIn } from '../src/dates.ts';
import { openDb } from '../src/db.ts';
import { seedDemo } from '../src/demo.ts';
import { MetaError, createMeta, destinationOf, pageKeyOf, pickAction } from '../src/meta.ts';
import type { MetaClient } from '../src/meta.ts';
import { ensurePassword } from '../src/service.ts';
import type { Config } from '../src/config.ts';
import { createSyncer } from '../src/sync.ts';

const KEY = Buffer.alloc(32, 7);
const TOKEN = 'EAAB' + 'x'.repeat(60) + 'wxyz';
const NOW = new Date('2026-11-26T15:00:00Z'); // 12h em São Paulo

/** Meta de mentira: uma conta, dois anúncios, números fixos por dia. */
function fakeMeta(overrides: Partial<MetaClient> = {}): MetaClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    loginUrl(state, redirectUri) {
      return `https://facebook.example/dialog?state=${state}&redirect_uri=${encodeURIComponent(redirectUri)}`;
    },
    async exchangeCode(code) {
      return { token: `curto-${code}`, expiresIn: 3600 };
    },
    async extendToken(token) {
      return { token: `LONGO${token.replace(/[^a-z0-9]/gi, '')}${'x'.repeat(40)}`, expiresIn: 60 * 86_400 };
    },
    usage: () => null,
    async me() {
      return { id: '1', name: 'Usuário do Sistema' };
    },
    async adAccounts() {
      return [
        { id: 'act_111', name: 'Conta Real', currency: 'USD', timezone: 'America/Sao_Paulo', status: 1 },
        { id: 'act_222', name: 'Conta Parada', currency: 'BRL', timezone: 'America/Sao_Paulo', status: 2 },
      ];
    },
    async ads() {
      return [
        { adId: 'a1', campaignId: 'c1', adsetId: 's1', name: 'Anúncio 1', status: 'ACTIVE', destinationUrl: 'https://www.exemplo.com/jv/Front/index.html?utm_source=meta' },
        { adId: 'a2', campaignId: 'c1', adsetId: 's1', name: 'Anúncio 2', status: 'PAUSED', destinationUrl: null },
      ];
    },
    async insights(_token, accountId, since, until) {
      calls.push(`${accountId} ${since}..${until}`);
      return eachDay(since, until).flatMap((date) => [
        { date, campaignId: 'c1', campaignName: 'Campanha 1', adsetId: 's1', adsetName: 'Conjunto 1', adId: 'a1', adName: 'Anúncio 1', spend: 10, impressions: 1000, clicks: 30, linkClicks: 20, landingViews: 16, checkouts: 4, purchases: 1, revenue: 50 },
        { date, campaignId: 'c1', campaignName: 'Campanha 1', adsetId: 's1', adsetName: 'Conjunto 1', adId: 'a2', adName: 'Anúncio 2', spend: 5, impressions: 400, clicks: 8, linkClicks: 5, landingViews: 4, checkouts: 0, purchases: 0, revenue: 0 },
      ]);
    },
    ...overrides,
  };
}

const META = { baseUrl: 'https://graph.example/v1', dialogUrl: 'https://www.facebook.example/v1/dialog/oauth', appId: '', appSecret: '', loginConfigId: '' };

function setup(meta: MetaClient = fakeMeta(), env: NodeJS.ProcessEnv = {}) {
  const cfg: Config = loadConfig(env);
  const db = openDb(':memory:');
  ensurePassword(db, 'senha-de-teste');
  let now = NOW;
  const clock = () => now;
  /** Adianta o relógio do painel. */
  const tick = (minutes: number) => {
    now = new Date(now.getTime() + minutes * 60_000);
  };
  const syncer = createSyncer(db, meta, KEY, cfg.sync, clock);
  const app = buildApp({ cfg, db, meta, key: KEY, syncer, clock });
  let cookie = '';
  async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await app.inject({
      method,
      url,
      headers: { ...(cookie ? { cookie } : {}), ...(method === 'GET' ? {} : { 'x-app': '1', 'content-type': 'application/json' }), ...headers },
      payload: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    const set = res.headers['set-cookie'];
    if (typeof set === 'string') cookie = set.split(';')[0];
    return { status: res.statusCode, body: res.json() };
  }
  const signIn = () => call('POST', '/api/login', { password: 'senha-de-teste' });
  /** Navegação do navegador (GET que pode redirecionar): devolve o status e para onde mandou. */
  async function nav(url: string, withCookie = true) {
    const res = await app.inject({ method: 'GET', url, headers: { host: 'painel.test', ...(withCookie && cookie ? { cookie } : {}) } });
    return { status: res.statusCode, location: String(res.headers.location ?? '') };
  }
  return { cfg, db, app, call, nav, signIn, syncer, tick };
}

// ---------- Peças soltas ----------

test('datas: hoje no fuso da conta, pedaços de 7 dias', () => {
  assert.equal(todayIn('America/Sao_Paulo', new Date('2026-11-27T01:30:00Z')), '2026-11-26');
  assert.equal(todayIn('fuso/invalido', new Date('2026-11-27T01:30:00Z')), '2026-11-27');
  assert.equal(daysInRange('2026-11-20', '2026-11-26'), 7);
  assert.deepEqual(chunkRange('2026-11-01', '2026-11-16', 7), [
    ['2026-11-01', '2026-11-07'],
    ['2026-11-08', '2026-11-14'],
    ['2026-11-15', '2026-11-16'],
  ]);
});

test('token guardado: abre com a mesma chave, falha com outra', () => {
  const sealed = seal(KEY, TOKEN);
  assert.ok(!sealed.includes(TOKEN));
  assert.equal(unseal(KEY, sealed), TOKEN);
  assert.throws(() => unseal(Buffer.alloc(32, 8), sealed));
});

test('senha: confere a certa e recusa a errada', () => {
  const hash = hashPassword('senha-de-teste');
  assert.ok(verifyPassword('senha-de-teste', hash));
  assert.ok(!verifyPassword('outra-senha', hash));
});

test('conversões do Meta: usa um nome só de cada conversão, sem contar em dobro', () => {
  const actions = [
    { action_type: 'offsite_conversion.fb_pixel_purchase', value: '3' },
    { action_type: 'purchase', value: '3' },
    { action_type: 'omni_purchase', value: '3' },
    { action_type: 'link_click', value: '40' },
  ];
  assert.equal(pickAction(actions, ['purchase', 'omni_purchase', 'offsite_conversion.fb_pixel_purchase']), 3);
  assert.equal(pickAction(actions, ['initiate_checkout']), 0);
  assert.equal(pickAction(undefined, ['purchase']), 0);
});

test('página de destino: acha o link em cada formato de criativo e ignora parâmetros', () => {
  assert.equal(destinationOf({ object_story_spec: { link_data: { link: 'https://a.com/x' } } }), 'https://a.com/x');
  assert.equal(destinationOf({ object_story_spec: { video_data: { call_to_action: { value: { link: 'https://a.com/v' } } } } }), 'https://a.com/v');
  assert.equal(destinationOf({ asset_feed_spec: { link_urls: [{ website_url: 'https://a.com/f' }] } }), 'https://a.com/f');
  assert.equal(destinationOf({}), null);
  assert.equal(pageKeyOf('https://www.Exemplo.com/jv/Front/index.html?utm_source=meta&v=2#x'), 'exemplo.com/jv/Front');
  assert.equal(pageKeyOf('https://exemplo.com/jv/Front/'), 'exemplo.com/jv/Front');
  assert.equal(pageKeyOf('exemplo.com'), 'exemplo.com');
  assert.equal(pageKeyOf(null), null);
});

test('cliente do Meta: pagina até o fim, manda o token só no cabeçalho e traduz os erros', async () => {
  const seen: { url: string; auth: string | null }[] = [];
  const pages: Record<string, unknown> = {
    '': { data: [{ id: 'act_1', account_id: '1', name: 'A', currency: 'USD', timezone_name: 'UTC', account_status: 1 }], paging: { cursors: { after: 'p2' }, next: 'x' } },
    p2: { data: [{ id: 'act_2', account_id: '2', name: 'B', currency: 'BRL', timezone_name: 'UTC', account_status: 2 }], paging: { cursors: { after: 'p3' } } },
  };
  const fetchFn = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({ url: url.toString(), auth: new Headers(init?.headers).get('authorization') });
    return new Response(JSON.stringify(pages[url.searchParams.get('after') ?? '']));
  }) as typeof fetch;
  const meta = createMeta(META, fetchFn);
  const accounts = await meta.adAccounts(TOKEN);
  assert.deepEqual(accounts.map((a) => a.id), ['act_1', 'act_2']);
  assert.equal(seen.length, 2);
  assert.ok(seen.every((s) => s.auth === `Bearer ${TOKEN}` && !s.url.includes(TOKEN)));

  const failing = (code: number) => createMeta(META, (async () => new Response(JSON.stringify({ error: { code, message: 'x' } }), { status: 400 })) as typeof fetch);
  await assert.rejects(failing(190).me(TOKEN), (e: MetaError) => e.kind === 'auth');
  await assert.rejects(failing(17).me(TOKEN), (e: MetaError) => e.kind === 'rate');
  await assert.rejects(failing(200).me(TOKEN), (e: MetaError) => e.kind === 'permission');
  const offline = createMeta(META, (async () => {
    throw new Error('ECONNRESET');
  }) as typeof fetch);
  await assert.rejects(offline.me(TOKEN), (e: MetaError) => e.kind === 'network');
});

// ---------- Tela e API ----------

test('sem senha não entra: API fechada, escrita exige o cabeçalho da tela', async () => {
  const t = setup();
  assert.equal((await t.call('GET', '/api/report')).status, 401);
  assert.equal((await t.call('GET', '/api/connections')).status, 401);
  assert.equal((await t.call('POST', '/api/login', { password: 'errada-errada' })).status, 401);
  assert.equal((await t.call('GET', '/api/session')).body.signedIn, false);
  assert.equal((await t.signIn()).status, 200);
  assert.equal((await t.call('GET', '/api/session')).body.signedIn, true);
  assert.equal((await t.call('POST', '/api/sync', {}, { 'x-app': '0' })).status, 403);
  assert.equal((await t.call('POST', '/api/sync', {}, { origin: 'https://outro-site.com' })).status, 403);
  await t.call('POST', '/api/logout');
  assert.equal((await t.call('GET', '/api/report')).status, 401);
});

test('muitas senhas erradas seguidas bloqueiam novas tentativas', async () => {
  const t = setup();
  for (let i = 0; i < 10; i++) assert.equal((await t.call('POST', '/api/login', { password: 'errada-errada' })).status, 401);
  assert.equal((await t.signIn()).status, 429);
});

test('trocar a senha derruba a sessão e passa a valer a nova', async () => {
  const t = setup();
  await t.signIn();
  assert.equal((await t.call('POST', '/api/password', { current: 'nao-e-essa', next: 'nova-senha-1' })).status, 403);
  assert.equal((await t.call('POST', '/api/password', { current: 'senha-de-teste', next: 'curta' })).status, 400);
  assert.equal((await t.call('POST', '/api/password', { current: 'senha-de-teste', next: 'nova-senha-1' })).status, 200);
  assert.equal((await t.call('GET', '/api/report')).status, 401);
  assert.equal((await t.signIn()).status, 401);
  assert.equal((await t.call('POST', '/api/login', { password: 'nova-senha-1' })).status, 200);
});

test('conectar o Meta: lista as contas sem marcar nenhuma e nunca devolve o token', async () => {
  const t = setup();
  await t.signIn();
  assert.equal((await t.call('POST', '/api/connections', { token: 'curto' })).status, 400);
  const res = await t.call('POST', '/api/connections', { token: ` ${TOKEN}\n`, label: 'North' });
  assert.equal(res.status, 200);
  const [conn] = res.body.connections;
  assert.equal(conn.label, 'North');
  assert.equal(conn.tokenHint, 'wxyz');
  assert.deepEqual(conn.accounts.map((a: { id: string; selected: boolean; active: boolean }) => [a.id, a.selected, a.active]), [
    ['act_222', false, false],
    ['act_111', false, true],
  ]);
  assert.ok(!JSON.stringify(res.body).includes(TOKEN));
  const stored = t.db.prepare('SELECT token_enc FROM connections').get() as { token_enc: string };
  assert.ok(!stored.token_enc.includes(TOKEN));
  assert.equal(unseal(KEY, stored.token_enc), TOKEN);
  // Nada marcado: o painel ainda não tem conta.
  assert.deepEqual((await t.call('GET', '/api/overview')).body.accounts, []);
});

test('token recusado pelo Meta vira mensagem clara e nada é gravado', async () => {
  const t = setup(
    fakeMeta({
      async me() {
        throw new MetaError('auth', 'Invalid OAuth access token.', 190);
      },
    }),
  );
  await t.signIn();
  const res = await t.call('POST', '/api/connections', { token: TOKEN });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /recusou o acesso/);
  assert.equal((await t.call('GET', '/api/connections')).body.connections.length, 0);
});

test('marcar uma conta carrega os números; o relatório soma por campanha, anúncio e página', async () => {
  const meta = fakeMeta();
  const t = setup(meta);
  await t.signIn();
  await t.call('POST', '/api/connections', { token: TOKEN });
  await t.call('PUT', '/api/accounts/act_111', { selected: true });
  await t.syncer.run();

  // Primeira carga: 60 dias em pedaços de 7 (9 consultas), do mais recente (hoje no fuso da conta) para o mais antigo.
  assert.equal(meta.calls.length, 9);
  assert.equal(meta.calls[0], 'act_111 2026-11-23..2026-11-26');
  assert.equal(meta.calls.at(-1), 'act_111 2026-09-28..2026-10-04');

  const week = '?since=2026-11-20&until=2026-11-26';
  const byCampaign = (await t.call('GET', `/api/report${week}&group=campaign`)).body;
  assert.equal(byCampaign.rows.length, 1);
  assert.equal(byCampaign.rows[0].name, 'Campanha 1');
  assert.equal(byCampaign.total.spend, 105);
  assert.equal(byCampaign.total.purchases, 7);
  assert.equal(byCampaign.total.revenue, 350);
  assert.equal(byCampaign.total.cpa, 15);
  assert.ok(Math.abs(byCampaign.total.roas - 350 / 105) < 1e-9);
  assert.equal(byCampaign.daily.length, 7);
  assert.equal(byCampaign.previous.spend, 105);
  assert.deepEqual(byCampaign.currencies, ['USD']);

  const byAd = (await t.call('GET', `/api/report${week}&group=ad`)).body;
  assert.deepEqual(byAd.rows.map((r: { name: string; status: string; spend: number }) => [r.name, r.status, r.spend]), [
    ['Anúncio 1', 'ACTIVE', 70],
    ['Anúncio 2', 'PAUSED', 35],
  ]);
  assert.equal(byAd.rows[1].cpa, null); // sem compras não há custo por compra

  const byPage = (await t.call('GET', `/api/report${week}&group=page`)).body;
  assert.deepEqual(byPage.rows.map((r: { key: string; spend: number }) => [r.key, r.spend]), [
    ['exemplo.com/jv/Front', 70],
    ['(sem link)', 35],
  ]);
  // Filtro por página devolve só os anúncios daquela página.
  const filtered = (await t.call('GET', `/api/report${week}&group=ad&page=${encodeURIComponent('exemplo.com/jv/Front')}`)).body;
  assert.deepEqual(filtered.rows.map((r: { name: string }) => r.name), ['Anúncio 1']);

  // Pedir de novo logo em seguida não consulta o Meta: a conta acabou de ser atualizada.
  meta.calls.length = 0;
  await t.syncer.run();
  assert.deepEqual(meta.calls, []);
  const early = (await t.call('POST', '/api/sync')).body;
  assert.equal(early.skipped, 'fresh');
  assert.equal(early.until, new Date(NOW.getTime() + 10 * 60_000).toISOString());
  assert.deepEqual(meta.calls, []);

  // Passado o intervalo mínimo, a rodada relê só os últimos 8 dias e não duplica nada.
  t.tick(11);
  await t.syncer.run();
  assert.deepEqual(meta.calls, ['act_111 2026-11-26..2026-11-26', 'act_111 2026-11-19..2026-11-25']);
  assert.equal((await t.call('GET', `/api/report${week}&group=campaign`)).body.total.spend, 105);

  // Conta desmarcada some do painel, sem apagar os números.
  await t.call('PUT', '/api/accounts/act_111', { selected: false });
  assert.equal((await t.call('GET', `/api/report${week}`)).body.rows.length, 0);
});

test('token revogado depois: a conexão fica em erro e o painel avisa', async () => {
  let revoked = false;
  const t = setup(
    fakeMeta({
      async insights() {
        if (revoked) throw new MetaError('auth', 'Session has expired.', 190);
        return [];
      },
    }),
  );
  await t.signIn();
  const signal = async () => (await t.call('GET', '/api/overview')).body.meta;
  // O sinal acompanha cada passo: nada conectado → conectado sem conta → conectado → recusado.
  assert.equal((await signal()).state, 'off');
  await t.call('POST', '/api/connections', { token: TOKEN });
  assert.equal((await signal()).state, 'warn');
  assert.match((await signal()).detail, /Nenhuma conta marcada/);
  await t.call('PUT', '/api/accounts/act_111', { selected: true });
  await t.syncer.run();
  assert.deepEqual((await t.call('GET', '/api/overview')).body.problems, []);
  const connected = await signal();
  assert.equal(connected.state, 'ok');
  assert.equal(connected.title, 'Conectado ao Facebook');
  assert.match(connected.detail, /1 conta$/);
  assert.ok(connected.checkedAt);
  revoked = true;
  t.tick(11);
  await t.syncer.run();
  const overview = (await t.call('GET', '/api/overview')).body;
  assert.equal(overview.problems.length, 1);
  assert.match(overview.problems[0], /recusou o acesso/);
  assert.equal(overview.meta.state, 'error');
  assert.equal(overview.meta.title, 'Facebook desconectado');
  assert.equal((await t.call('GET', '/api/connections')).body.connections[0].status, 'error');
  // Colar um token novo conserta a conexão.
  revoked = false;
  const id = (await t.call('GET', '/api/connections')).body.connections[0].id;
  assert.equal((await t.call('POST', `/api/connections/${id}/token`, { token: TOKEN })).body.connections[0].status, 'ok');
  // O sinal só volta ao verde quando a busca seguinte no Meta dá certo.
  await t.syncer.run();
  assert.equal((await signal()).state, 'ok');
});

test('remover a conexão apaga contas e números dela', async () => {
  const t = setup();
  await t.signIn();
  const id = (await t.call('POST', '/api/connections', { token: TOKEN })).body.id;
  await t.call('PUT', '/api/accounts/act_111', { selected: true });
  await t.syncer.run();
  assert.ok((t.db.prepare('SELECT COUNT(*) AS n FROM insights').get() as { n: number }).n > 0);
  await t.call('DELETE', `/api/connections/${id}`);
  assert.equal((t.db.prepare('SELECT COUNT(*) AS n FROM insights').get() as { n: number }).n, 0);
  assert.equal((t.db.prepare('SELECT COUNT(*) AS n FROM ad_accounts').get() as { n: number }).n, 0);
});

test('dados de exemplo: entram marcados, não dobram ao repetir e saem inteiros', async () => {
  const t = setup();
  await t.signIn();
  await t.call('POST', '/api/demo', { on: true });
  const first = (await t.call('GET', '/api/report?since=2026-11-20&until=2026-11-26&group=account')).body;
  assert.equal(first.rows.length, 2);
  assert.ok(first.total.spend > 0);
  seedDemo(t.db, NOW);
  const again = (await t.call('GET', '/api/report?since=2026-11-20&until=2026-11-26&group=account')).body;
  assert.equal(again.total.spend, first.total.spend);
  assert.equal((await t.call('GET', '/api/overview')).body.hasDemo, true);
  // Dados de exemplo não contam como conexão com o Facebook.
  const signal = (await t.call('GET', '/api/overview')).body.meta;
  assert.equal(signal.state, 'off');
  assert.match(signal.detail, /dados de exemplo/);
  await t.call('POST', '/api/demo', { on: false });
  assert.equal((await t.call('GET', '/api/overview')).body.accounts.length, 0);
});

// ---------- Entrar com Facebook ----------

const LOGIN_ENV = { META_APP_ID: '123456', META_APP_SECRET: 'segredo-do-app' };
const stateOf = (location: string) => new URL(location).searchParams.get('state') ?? '';

test('cliente do Meta: monta a tela de autorização e troca o código sem mandar cabeçalho de token', async () => {
  const seen: { url: URL; auth: string | null }[] = [];
  const fetchFn = (async (input: URL | string, init?: RequestInit) => {
    seen.push({ url: new URL(String(input)), auth: new Headers(init?.headers).get('authorization') });
    return new Response(JSON.stringify({ access_token: 'TOKEN-NOVO', expires_in: 5183944 }));
  }) as typeof fetch;
  const meta = createMeta({ ...META, appId: '123456', appSecret: 'segredo-do-app' }, fetchFn);

  const dialog = new URL(meta.loginUrl('estado-1', 'https://painel.test/api/meta/callback'));
  assert.equal(dialog.origin + dialog.pathname, 'https://www.facebook.example/v1/dialog/oauth');
  assert.equal(dialog.searchParams.get('client_id'), '123456');
  assert.equal(dialog.searchParams.get('redirect_uri'), 'https://painel.test/api/meta/callback');
  assert.equal(dialog.searchParams.get('state'), 'estado-1');
  assert.equal(dialog.searchParams.get('scope'), 'ads_read'); // só leitura
  assert.ok(!dialog.toString().includes('segredo-do-app'));

  const withConfig = new URL(createMeta({ ...META, appId: '1', appSecret: 's', loginConfigId: '999' }, fetchFn).loginUrl('e', 'https://x/cb'));
  assert.equal(withConfig.searchParams.get('config_id'), '999');
  assert.equal(withConfig.searchParams.get('scope'), null);

  assert.deepEqual(await meta.exchangeCode('codigo-1', 'https://painel.test/api/meta/callback'), { token: 'TOKEN-NOVO', expiresIn: 5183944 });
  assert.equal(seen[0].url.pathname, '/v1/oauth/access_token');
  assert.equal(seen[0].url.searchParams.get('code'), 'codigo-1');
  assert.equal(seen[0].url.searchParams.get('redirect_uri'), 'https://painel.test/api/meta/callback');
  assert.equal(seen[0].auth, null);
  await meta.extendToken('curto');
  assert.equal(seen[1].url.searchParams.get('grant_type'), 'fb_exchange_token');
  assert.equal(seen[1].url.searchParams.get('fb_exchange_token'), 'curto');
});

test('sem aplicativo configurado o botão não existe e a rota recusa', async () => {
  const t = setup();
  await t.signIn();
  assert.equal((await t.call('GET', '/api/connections')).body.metaLogin, false);
  assert.equal((await t.nav('/api/meta/login')).status, 400);
});

test('entrar com Facebook: autoriza, cria a conexão com validade e não devolve o token', async () => {
  const t = setup(fakeMeta(), LOGIN_ENV);
  // Sem sessão, nem começa nem conclui.
  assert.equal((await t.nav('/api/meta/login')).status, 401);
  assert.deepEqual(await t.nav('/api/meta/callback?code=x&state=y'), { status: 302, location: '/' });

  await t.signIn();
  const settings = (await t.call('GET', '/api/connections')).body;
  assert.equal(settings.metaLogin, true);

  const start = await t.nav('/api/meta/login');
  assert.equal(start.status, 302);
  assert.match(start.location, /^https:\/\/facebook\.example\/dialog\?/);
  assert.equal(new URL(start.location).searchParams.get('redirect_uri'), 'http://painel.test/api/meta/callback');

  const done = await t.nav(`/api/meta/callback?code=abc&state=${stateOf(start.location)}`);
  assert.deepEqual(done, { status: 302, location: '/#/ajustes?meta=ok' });

  const body = (await t.call('GET', '/api/connections')).body;
  assert.equal(body.connections.length, 1);
  const [conn] = body.connections;
  assert.equal(conn.source, 'login');
  assert.equal(conn.label, 'Usuário do Sistema');
  assert.equal(conn.tokenExpiresAt, new Date(NOW.getTime() + 60 * 86_400_000).toISOString());
  assert.equal(conn.accounts.length, 2);
  assert.ok(!JSON.stringify(body).includes('LONGO'));
  const stored = t.db.prepare('SELECT token_enc FROM connections').get() as { token_enc: string };
  assert.match(unseal(KEY, stored.token_enc), /^LONGOcurtoabc/); // guardou o token de longa duração, cifrado

  // O mesmo pedido não vale duas vezes.
  const replay = await t.nav(`/api/meta/callback?code=abc&state=${stateOf(start.location)}`);
  assert.match(replay.location, /meta=erro/);
});

test('entrar com Facebook de novo com a mesma pessoa renova o acesso, sem duplicar nem desmarcar contas', async () => {
  const t = setup(fakeMeta(), LOGIN_ENV);
  await t.signIn();
  const first = await t.nav('/api/meta/login');
  await t.nav(`/api/meta/callback?code=um&state=${stateOf(first.location)}`);
  await t.call('PUT', '/api/accounts/act_111', { selected: true });
  await t.syncer.run();
  const id = (await t.call('GET', '/api/connections')).body.connections[0].id;

  const again = await t.nav(`/api/meta/login?connection=${id}`);
  assert.match((await t.nav(`/api/meta/callback?code=dois&state=${stateOf(again.location)}`)).location, /meta=ok/);
  const { connections } = (await t.call('GET', '/api/connections')).body;
  assert.equal(connections.length, 1);
  assert.equal(connections[0].accounts.find((a: { id: string }) => a.id === 'act_111').selected, true);
  assert.match(unseal(KEY, (t.db.prepare('SELECT token_enc FROM connections').get() as { token_enc: string }).token_enc), /^LONGOcurtodois/);
  assert.ok((await t.call('GET', '/api/report?since=2026-11-20&until=2026-11-26')).body.total.spend > 0);
});

test('entrar com Facebook: cancelar, pedido de outra sessão e recusa do Meta voltam com aviso e não gravam nada', async () => {
  const t = setup(
    fakeMeta({
      async exchangeCode(code) {
        if (code === 'ruim') throw new MetaError('other', 'Code has expired.', 100);
        return { token: `curto-${code}`, expiresIn: 3600 };
      },
    }),
    LOGIN_ENV,
  );
  await t.signIn();

  const canceled = await t.nav('/api/meta/login');
  assert.deepEqual(await t.nav(`/api/meta/callback?error=access_denied&state=${stateOf(canceled.location)}`), { status: 302, location: '/#/ajustes?meta=cancelado' });

  assert.match((await t.nav('/api/meta/callback?code=abc&state=inventado')).location, /meta=erro/);

  const refused = await t.nav('/api/meta/login');
  const back = await t.nav(`/api/meta/callback?code=ruim&state=${stateOf(refused.location)}`);
  assert.match(back.location, /meta=erro&msg=/);
  assert.match(decodeURIComponent(back.location), /Code has expired/);

  // Pedido aberto numa sessão não pode ser concluído por outra.
  const mine = await t.nav('/api/meta/login');
  await t.call('POST', '/api/logout');
  await t.signIn();
  assert.match((await t.nav(`/api/meta/callback?code=abc&state=${stateOf(mine.location)}`)).location, /meta=erro/);

  assert.equal((await t.call('GET', '/api/connections')).body.connections.length, 0);
});

test('acesso do Facebook perto de vencer vira aviso no painel', async () => {
  const t = setup(
    fakeMeta({
      async extendToken(token) {
        return { token: `LONGO${token.replace(/[^a-z0-9]/gi, '')}${'x'.repeat(40)}`, expiresIn: 5 * 86_400 };
      },
    }),
    LOGIN_ENV,
  );
  await t.signIn();
  const start = await t.nav('/api/meta/login');
  await t.nav(`/api/meta/callback?code=abc&state=${stateOf(start.location)}`);
  // Sem conta marcada o painel não usa a conexão, então não incomoda.
  assert.deepEqual((await t.call('GET', '/api/overview')).body.problems, []);
  await t.call('PUT', '/api/accounts/act_111', { selected: true });
  await t.syncer.run();
  const { problems, meta } = (await t.call('GET', '/api/overview')).body;
  assert.equal(problems.length, 1);
  assert.match(problems[0], /vence em 5 dias/);
  assert.equal(meta.state, 'warn');
  assert.match(meta.detail, /vence em 5 dias/);
});

test('banco criado pela versão anterior ganha as colunas novas ao abrir, sem perder a conexão', () => {
  const dir = mkdtempSync(join(tmpdir(), 'painel-test-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'antigo.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE connections (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, token_enc TEXT, token_hint TEXT,
    owner_name TEXT, status TEXT NOT NULL DEFAULT 'ok', last_error TEXT, created_at TEXT NOT NULL, checked_at TEXT);
    INSERT INTO connections (kind, label, token_enc, token_hint, created_at) VALUES ('meta', 'Antiga', 'v1:abc', 'wxyz', '2026-11-26T00:00:00Z');`);
  old.close();

  const db = openDb(file);
  const row = db.prepare('SELECT label, source, owner_id, token_expires_at FROM connections').get();
  assert.deepEqual({ ...row }, { label: 'Antiga', source: 'token', owner_id: null, token_expires_at: null });
  db.close();
  // Abrir de novo não tenta aplicar a mudança outra vez.
  openDb(file).close();
});

// ---------- Limite de consultas do Meta ----------

test('cliente do Meta: lê dos cabeçalhos quanto do limite já foi usado', async () => {
  let headers: Record<string, string> = {
    'x-business-use-case-usage': JSON.stringify({ '123': [{ type: 'ads_insights', call_count: 82, total_cputime: 10, total_time: 20, estimated_time_to_regain_access: 12 }] }),
    'x-ad-account-usage': JSON.stringify({ acc_id_util_pct: 40.5 }),
    'x-app-usage': 'isto não é JSON',
  };
  const meta = createMeta(META, (async () => new Response(JSON.stringify({ id: '1', name: 'A' }), { headers })) as typeof fetch);
  assert.equal(meta.usage(), null);
  await meta.me(TOKEN);
  assert.deepEqual(meta.usage(), { pct: 82, regainMinutes: 12 });
  // Resposta sem medidor não reaproveita o número da anterior.
  headers = {};
  await meta.me(TOKEN);
  assert.equal(meta.usage(), null);
});

test('perto do limite do Meta a conta descansa e a carga continua de onde parou', async () => {
  let pct = 10;
  let total = 0;
  const meta = fakeMeta({ usage: () => ({ pct, regainMinutes: 0 }) });
  const insights = meta.insights;
  meta.insights = async (...args) => {
    const rows = await insights(...args);
    if (++total === 3) pct = 80; // a terceira consulta deixa a conta perto do limite
    return rows;
  };
  const t = setup(meta);
  await t.signIn();
  await t.call('POST', '/api/connections', { token: TOKEN });
  await t.call('PUT', '/api/accounts/act_111', { selected: true });
  await t.syncer.run();

  // Parou depois do terceiro pedaço, com o que já leu gravado.
  assert.equal(meta.calls.length, 3);
  const account = () => t.db.prepare("SELECT synced_from, last_sync_at, last_sync_error FROM ad_accounts WHERE id = 'act_111'").get() as { synced_from: string; last_sync_at: string | null; last_sync_error: string | null };
  assert.deepEqual({ ...account() }, { synced_from: '2026-11-09', last_sync_at: null, last_sync_error: null });
  const week = '/api/report?since=2026-11-20&until=2026-11-26&group=campaign';
  assert.equal((await t.call('GET', week)).body.total.spend, 105);
  const waiting = (await t.call('GET', '/api/overview')).body;
  assert.equal(waiting.sync.usagePct, 80);
  assert.equal(waiting.sync.waitUntil, new Date(NOW.getTime() + 5 * 60_000).toISOString());
  assert.equal(waiting.meta.state, 'ok'); // pausa preventiva não é defeito

  // Insistir no botão não consulta o Meta.
  const click = (await t.call('POST', '/api/sync')).body;
  assert.equal(click.skipped, 'limit');
  await t.syncer.run();
  assert.equal(meta.calls.length, 3);

  // Passada a espera, relê os últimos dias e busca só o que faltava para trás.
  pct = 10;
  t.tick(6);
  meta.calls.length = 0;
  await t.syncer.run();
  assert.deepEqual(meta.calls.slice(0, 3), ['act_111 2026-11-26..2026-11-26', 'act_111 2026-11-19..2026-11-25', 'act_111 2026-11-02..2026-11-08']);
  assert.equal(meta.calls.length, 8);
  assert.equal(meta.calls.at(-1), 'act_111 2026-09-28..2026-10-04');
  assert.equal(account().synced_from, '2026-09-28');
  assert.ok(account().last_sync_at);
  assert.equal((await t.call('GET', week)).body.total.spend, 105);
  assert.equal((await t.call('GET', '/api/overview')).body.sync.waitUntil, null);
});

test('recusa do Meta por limite: o painel para de consultar até o horário indicado', async () => {
  let blocked = true;
  const meta = fakeMeta({ usage: () => (blocked ? { pct: 100, regainMinutes: 20 } : { pct: 5, regainMinutes: 0 }) });
  const insights = meta.insights;
  meta.insights = async (...args) => {
    const rows = await insights(...args);
    if (blocked) throw new MetaError('rate', 'There have been too many calls from this ad-account.', 80004);
    return rows;
  };
  const t = setup(meta);
  await t.signIn();
  await t.call('POST', '/api/connections', { token: TOKEN });
  await t.call('PUT', '/api/accounts/act_111', { selected: true });
  await t.call('PUT', '/api/accounts/act_222', { selected: true });
  await t.syncer.run();

  // Uma consulta recusada e mais nenhuma, nem para a outra conta.
  assert.equal(meta.calls.length, 1);
  const overview = (await t.call('GET', '/api/overview')).body;
  assert.equal(overview.sync.waitUntil, new Date(NOW.getTime() + 20 * 60_000).toISOString());
  assert.match(overview.problems.join(' '), /limitou as consultas/);
  assert.equal((await t.call('POST', '/api/sync')).body.skipped, 'limit');
  t.tick(19);
  await t.syncer.run();
  assert.equal(meta.calls.length, 1);

  // Depois do horário, volta sozinho ao normal.
  blocked = false;
  t.tick(2);
  await t.syncer.run();
  assert.equal(meta.calls.length, 1 + 9 + 9);
  const after = (await t.call('GET', '/api/overview')).body;
  assert.deepEqual(after.problems, []);
  assert.equal(after.sync.waitUntil, null);
});
