import type { SQLInputValue } from 'node:sqlite';
import { hashPassword, newToken, randomPassword, seal, sha256, verifyPassword } from './crypto.ts';
import { addDays, daysInRange, eachDay, isDate } from './dates.ts';
import type { Db } from './db.ts';
import { tx } from './db.ts';
import { DEMO_LABEL } from './demo.ts';
import { MetaError, explain } from './meta.ts';
import type { MetaClient } from './meta.ts';

/** Erro com mensagem pronta para a tela. */
export class UserError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---------- Login único ----------

const SESSION_DAYS = 30;
export const MIN_PASSWORD = 8;

const getSetting = (db: Db, key: string) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
const setSetting = (db: Db, key: string, value: string) =>
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);

export function setPassword(db: Db, password: string): void {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw new UserError(`A senha precisa ter pelo menos ${MIN_PASSWORD} caracteres.`);
  if (password.length > 200) throw new UserError('Senha longa demais.');
  tx(db, () => {
    setSetting(db, 'password', hashPassword(password));
    // Trocar a senha derruba todas as sessões abertas.
    db.prepare('DELETE FROM sessions').run();
  });
}

/**
 * Garante que existe uma senha. Na primeira vez usa a do .env (INITIAL_PASSWORD) ou gera uma.
 * Devolve a senha gerada, para o servidor mostrar uma única vez no console.
 */
export function ensurePassword(db: Db, initial: string): string | null {
  if (getSetting(db, 'password')) return null;
  if (initial.length >= MIN_PASSWORD) {
    setPassword(db, initial);
    return null;
  }
  const generated = randomPassword();
  setPassword(db, generated);
  return generated;
}

export function login(db: Db, password: unknown, now: Date): { token: string; expires: Date } {
  const stored = getSetting(db, 'password');
  if (typeof password !== 'string' || !stored || !verifyPassword(password, stored)) throw new UserError('Senha incorreta.', 401);
  const token = newToken();
  const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now.toISOString());
  db.prepare('INSERT INTO sessions (token_hash, created_at, expires_at) VALUES (?, ?, ?)').run(sha256(token), now.toISOString(), expires.toISOString());
  return { token, expires };
}

export function sessionValid(db: Db, token: string | undefined, now: Date): boolean {
  if (!token) return false;
  return !!db.prepare('SELECT 1 AS x FROM sessions WHERE token_hash = ? AND expires_at > ?').get(sha256(token), now.toISOString());
}

export function logout(db: Db, token: string | undefined): void {
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
}

export function changePassword(db: Db, current: unknown, next: unknown): void {
  const stored = getSetting(db, 'password');
  if (typeof current !== 'string' || !stored || !verifyPassword(current, stored)) throw new UserError('A senha atual não confere.', 403);
  setPassword(db, String(next ?? ''));
}

// ---------- Conexões e contas ----------

export interface AccountView {
  id: string;
  name: string;
  currency: string;
  timezone: string;
  active: boolean;
  selected: boolean;
  lastSyncAt: string | null;
  lastSyncError: string | null;
}

export interface ConnectionView {
  id: number;
  kind: 'meta' | 'demo';
  label: string;
  ownerName: string | null;
  tokenHint: string | null;
  /** 'token' = colado em Ajustes; 'login' = veio do "Entrar com Facebook". */
  source: 'token' | 'login';
  /** Quando o acesso do Facebook vence. null = sem validade conhecida. */
  tokenExpiresAt: string | null;
  status: 'ok' | 'error';
  lastError: string | null;
  checkedAt: string | null;
  accounts: AccountView[];
}

export function listConnections(db: Db): ConnectionView[] {
  const accounts = db
    .prepare('SELECT id, connection_id, name, currency, timezone, status, selected, last_sync_at, last_sync_error FROM ad_accounts ORDER BY selected DESC, name')
    .all() as unknown as {
    id: string;
    connection_id: number;
    name: string;
    currency: string;
    timezone: string;
    status: number;
    selected: number;
    last_sync_at: string | null;
    last_sync_error: string | null;
  }[];
  const connections = db
    .prepare('SELECT id, kind, label, owner_name, token_hint, source, token_expires_at, status, last_error, checked_at FROM connections ORDER BY id')
    .all() as unknown as {
    id: number;
    kind: 'meta' | 'demo';
    label: string;
    owner_name: string | null;
    token_hint: string | null;
    source: 'token' | 'login';
    token_expires_at: string | null;
    status: 'ok' | 'error';
    last_error: string | null;
    checked_at: string | null;
  }[];
  return connections.map((c) => ({
    id: c.id,
    kind: c.kind,
    label: c.label,
    ownerName: c.owner_name,
    tokenHint: c.token_hint,
    source: c.source,
    tokenExpiresAt: c.token_expires_at,
    status: c.status,
    lastError: c.last_error,
    checkedAt: c.checked_at,
    accounts: accounts
      .filter((a) => a.connection_id === c.id)
      .map((a) => ({
        id: a.id,
        name: a.name,
        currency: a.currency,
        timezone: a.timezone,
        active: a.status === 1,
        selected: a.selected === 1,
        lastSyncAt: a.last_sync_at,
        lastSyncError: a.last_sync_error,
      })),
  }));
}

const cleanToken = (token: unknown) => (typeof token === 'string' ? token.replace(/\s+/g, '') : '');

/** Confere o token no Meta e devolve dono e contas. Erros viram mensagem para a tela. */
async function inspectToken(meta: MetaClient, token: string, pasted = true) {
  if (pasted && (token.length < 20 || token.length > 1000 || !/^[A-Za-z0-9_|.-]+$/.test(token))) {
    throw new UserError('Isso não parece um token do Meta. Copie o token inteiro, sem espaços.');
  }
  try {
    const me = await meta.me(token);
    const accounts = await meta.adAccounts(token);
    return { me, accounts };
  } catch (err) {
    if (err instanceof MetaError) throw new UserError(explain(err), err.kind === 'network' || err.kind === 'rate' ? 503 : 400);
    throw err;
  }
}

/** Grava as contas que o token enxerga. Conta que já existia em outra conexão passa para esta, mantendo marcação e números. */
function storeAccounts(db: Db, connectionId: number, accounts: Awaited<ReturnType<MetaClient['adAccounts']>>) {
  const up = db.prepare(
    `INSERT INTO ad_accounts (id, connection_id, name, currency, timezone, status) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET connection_id = excluded.connection_id, name = excluded.name, currency = excluded.currency,
       timezone = excluded.timezone, status = excluded.status`,
  );
  for (const a of accounts) up.run(a.id, connectionId, a.name, a.currency, a.timezone, a.status);
}

export async function addConnection(db: Db, meta: MetaClient, key: Buffer, input: { label?: unknown; token?: unknown }, now: Date): Promise<number> {
  const token = cleanToken(input.token);
  const { me, accounts } = await inspectToken(meta, token);
  const label = (typeof input.label === 'string' ? input.label.trim().slice(0, 60) : '') || me.name;
  const iso = now.toISOString();
  return tx(db, () => {
    const r = db
      .prepare(
        "INSERT INTO connections (kind, label, token_enc, token_hint, owner_name, owner_id, source, status, created_at, checked_at) VALUES ('meta', ?, ?, ?, ?, ?, 'token', 'ok', ?, ?)",
      )
      .run(label, seal(key, token), token.slice(-4), me.name, me.id, iso, iso);
    const id = Number(r.lastInsertRowid);
    storeAccounts(db, id, accounts);
    return id;
  });
}

/**
 * Grava o acesso que veio do "Entrar com Facebook". Se a mesma pessoa já tinha uma conexão (ou se o pedido foi
 * "Reconectar"), o token é trocado nela: contas marcadas e números ficam como estão. Senão, nasce uma conexão nova.
 */
export async function connectWithLogin(
  db: Db,
  meta: MetaClient,
  key: Buffer,
  input: { token: string; expiresIn: number | null; connectionId: number | null },
  now: Date,
): Promise<{ id: number; created: boolean }> {
  const { me, accounts } = await inspectToken(meta, input.token, false);
  const iso = now.toISOString();
  const expires = input.expiresIn ? new Date(now.getTime() + input.expiresIn * 1000).toISOString() : null;
  return tx(db, () => {
    const existing =
      (input.connectionId !== null
        ? (db.prepare("SELECT id FROM connections WHERE id = ? AND kind = 'meta'").get(input.connectionId) as { id: number } | undefined)
        : undefined) ?? (db.prepare("SELECT id FROM connections WHERE kind = 'meta' AND owner_id = ? ORDER BY id LIMIT 1").get(me.id) as { id: number } | undefined);
    if (existing) {
      db.prepare(
        "UPDATE connections SET token_enc = ?, token_hint = ?, owner_name = ?, owner_id = ?, source = 'login', token_expires_at = ?, status = 'ok', last_error = NULL, checked_at = ? WHERE id = ?",
      ).run(seal(key, input.token), input.token.slice(-4), me.name, me.id, expires, iso, existing.id);
      storeAccounts(db, existing.id, accounts);
      return { id: existing.id, created: false };
    }
    const r = db
      .prepare(
        "INSERT INTO connections (kind, label, token_enc, token_hint, owner_name, owner_id, source, token_expires_at, status, created_at, checked_at) VALUES ('meta', ?, ?, ?, ?, ?, 'login', ?, 'ok', ?, ?)",
      )
      .run(me.name, seal(key, input.token), input.token.slice(-4), me.name, me.id, expires, iso, iso);
    const id = Number(r.lastInsertRowid);
    storeAccounts(db, id, accounts);
    return { id, created: true };
  });
}

function metaConnection(db: Db, id: number) {
  const row = db.prepare("SELECT id, token_enc FROM connections WHERE id = ? AND kind = 'meta'").get(id) as { id: number; token_enc: string | null } | undefined;
  if (!row) throw new UserError('Conexão não encontrada.', 404);
  return row;
}

/** Troca o token de uma conexão (por exemplo, quando o antigo foi revogado). Contas e números são mantidos. */
export async function replaceToken(db: Db, meta: MetaClient, key: Buffer, id: number, rawToken: unknown, now: Date): Promise<void> {
  metaConnection(db, id);
  const token = cleanToken(rawToken);
  const { me, accounts } = await inspectToken(meta, token);
  tx(db, () => {
    db.prepare(
      "UPDATE connections SET token_enc = ?, token_hint = ?, owner_name = ?, owner_id = ?, source = 'token', token_expires_at = NULL, status = 'ok', last_error = NULL, checked_at = ? WHERE id = ?",
    ).run(seal(key, token), token.slice(-4), me.name, me.id, now.toISOString(), id);
    storeAccounts(db, id, accounts);
  });
}

/** Busca de novo a lista de contas da conexão (para aparecer uma conta recém-compartilhada). */
export async function refreshConnection(db: Db, meta: MetaClient, token: string, id: number, now: Date): Promise<void> {
  metaConnection(db, id);
  try {
    const accounts = await meta.adAccounts(token);
    tx(db, () => {
      storeAccounts(db, id, accounts);
      db.prepare("UPDATE connections SET status = 'ok', last_error = NULL, checked_at = ? WHERE id = ?").run(now.toISOString(), id);
    });
  } catch (err) {
    if (!(err instanceof MetaError)) throw err;
    if (err.kind === 'auth') db.prepare("UPDATE connections SET status = 'error', last_error = ?, checked_at = ? WHERE id = ?").run(explain(err), now.toISOString(), id);
    throw new UserError(explain(err), err.kind === 'network' || err.kind === 'rate' ? 503 : 400);
  }
}

export function sealedTokenOf(db: Db, id: number): string {
  const enc = metaConnection(db, id).token_enc;
  if (!enc) throw new UserError('Esta conexão está sem token. Reconecte ou cole um novo.', 400);
  return enc;
}

export function removeConnection(db: Db, id: number): void {
  const r = db.prepare('DELETE FROM connections WHERE id = ?').run(id);
  if (!r.changes) throw new UserError('Conexão não encontrada.', 404);
}

export function setAccountSelected(db: Db, accountId: string, selected: boolean): void {
  const r = db.prepare('UPDATE ad_accounts SET selected = ? WHERE id = ?').run(selected ? 1 : 0, accountId);
  if (!r.changes) throw new UserError('Conta não encontrada.', 404);
}

// ---------- Relatório ----------

export type Group = 'account' | 'campaign' | 'adset' | 'ad' | 'page';
const GROUPS: Group[] = ['account', 'campaign', 'adset', 'ad', 'page'];
export const NO_PAGE = '(sem link)';

export interface ReportQuery {
  since?: unknown;
  until?: unknown;
  account?: unknown;
  group?: unknown;
  campaign?: unknown;
  adset?: unknown;
  page?: unknown;
}

export interface Metrics {
  spend: number;
  impressions: number;
  clicks: number;
  linkClicks: number;
  landingViews: number;
  checkouts: number;
  purchases: number;
  revenue: number;
  /** Cliques no link ÷ impressões. */
  ctr: number | null;
  /** Gasto ÷ cliques no link. */
  cpc: number | null;
  /** Gasto por mil impressões. */
  cpm: number | null;
  /** Gasto ÷ compras. */
  cpa: number | null;
  /** Receita ÷ gasto. */
  roas: number | null;
  /** Visualizações da página ÷ cliques no link. */
  connectRate: number | null;
  /** Compras ÷ visualizações da página. */
  pageConversion: number | null;
}

export interface ReportRow extends Metrics {
  key: string;
  name: string;
  /** Linha de contexto abaixo do nome (campanha, conjunto, conta). */
  context: string | null;
  currency: string;
  ads: number;
  activeAds: number;
  status: string | null;
  url: string | null;
}

type Sums = Pick<Metrics, 'spend' | 'impressions' | 'clicks' | 'linkClicks' | 'landingViews' | 'checkouts' | 'purchases' | 'revenue'>;
const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
const round2 = (n: number) => Math.round(n * 100) / 100;

export function withRatios(s: Sums): Metrics {
  const spend = round2(s.spend);
  const revenue = round2(s.revenue);
  return {
    ...s,
    spend,
    revenue,
    ctr: ratio(s.linkClicks, s.impressions),
    cpc: ratio(spend, s.linkClicks),
    cpm: s.impressions > 0 ? (spend / s.impressions) * 1000 : null,
    cpa: ratio(spend, s.purchases),
    roas: ratio(revenue, spend),
    connectRate: ratio(s.landingViews, s.linkClicks),
    pageConversion: ratio(s.purchases, s.landingViews),
  };
}

const SUMS = `COALESCE(SUM(i.spend), 0) AS spend, COALESCE(SUM(i.impressions), 0) AS impressions, COALESCE(SUM(i.clicks), 0) AS clicks,
  COALESCE(SUM(i.link_clicks), 0) AS linkClicks, COALESCE(SUM(i.landing_views), 0) AS landingViews, COALESCE(SUM(i.checkouts), 0) AS checkouts,
  COALESCE(SUM(i.purchases), 0) AS purchases, COALESCE(SUM(i.revenue), 0) AS revenue`;
const FROM = `FROM insights i JOIN ad_accounts a ON a.id = i.account_id LEFT JOIN ads d ON d.ad_id = i.ad_id`;

const SHAPES: Record<Group, { key: string; name: string; context: string }> = {
  account: { key: 'a.id', name: 'MIN(a.name)', context: 'NULL' },
  campaign: { key: "COALESCE(d.campaign_id, '?')", name: "COALESCE(MIN(d.campaign_name), '(campanha desconhecida)')", context: 'MIN(a.name)' },
  adset: { key: "COALESCE(d.adset_id, '?')", name: "COALESCE(MIN(d.adset_name), '(conjunto desconhecido)')", context: 'MIN(d.campaign_name)' },
  ad: { key: 'i.ad_id', name: "COALESCE(MIN(d.name), '(anúncio desconhecido)')", context: "MIN(d.campaign_name) || ' › ' || MIN(d.adset_name)" },
  page: { key: `COALESCE(d.page_key, '${NO_PAGE}')`, name: `COALESCE(d.page_key, '${NO_PAGE}')`, context: 'NULL' },
};

export function report(db: Db, q: ReportQuery, today: string) {
  const until = isDate(q.until) ? q.until : today;
  const since = isDate(q.since) && q.since <= until ? q.since : addDays(until, -6);
  if (daysInRange(since, until) > 366) throw new UserError('Escolha um período de até 366 dias.');
  const group = GROUPS.includes(q.group as Group) ? (q.group as Group) : 'campaign';
  const text = (v: unknown) => (typeof v === 'string' && v && v.length <= 300 ? v : null);

  const where: string[] = ['a.selected = 1'];
  const args: SQLInputValue[] = [];
  const account = text(q.account);
  if (account && account !== 'all') {
    where.push('i.account_id = ?');
    args.push(account);
  }
  const campaign = text(q.campaign);
  if (campaign) {
    where.push('d.campaign_id = ?');
    args.push(campaign);
  }
  const adset = text(q.adset);
  if (adset) {
    where.push('d.adset_id = ?');
    args.push(adset);
  }
  const page = text(q.page);
  if (page === NO_PAGE) where.push('d.page_key IS NULL');
  else if (page) {
    where.push('d.page_key = ?');
    args.push(page);
  }
  const filter = where.join(' AND ');
  const range = 'i.date BETWEEN ? AND ?';

  const shape = SHAPES[group];
  const rows = db
    .prepare(
      `SELECT ${shape.key} AS key, ${shape.name} AS name, ${shape.context} AS context,
         CASE WHEN COUNT(DISTINCT a.currency) = 1 THEN MIN(a.currency) ELSE 'MISTO' END AS currency,
         COUNT(DISTINCT i.ad_id) AS ads, COUNT(DISTINCT CASE WHEN d.status = 'ACTIVE' THEN i.ad_id END) AS activeAds,
         ${group === 'ad' ? 'MIN(d.status)' : 'NULL'} AS status,
         ${group === 'ad' || group === 'page' ? 'MIN(d.destination_url)' : 'NULL'} AS url,
         ${SUMS}
       ${FROM} WHERE ${filter} AND ${range} GROUP BY 1 ORDER BY spend DESC LIMIT 2000`,
    )
    .all(...args, since, until) as unknown as (Sums & Omit<ReportRow, keyof Metrics>)[];

  const totalOf = (from: string, to: string) =>
    db.prepare(`SELECT ${SUMS}, COUNT(DISTINCT a.currency) AS currencies ${FROM} WHERE ${filter} AND ${range}`).get(...args, from, to) as unknown as Sums & {
      currencies: number;
    };
  const total = totalOf(since, until);
  const length = daysInRange(since, until);
  const previous = totalOf(addDays(since, -length), addDays(since, -1));

  const byDay = new Map(
    (db.prepare(`SELECT i.date AS date, ${SUMS} ${FROM} WHERE ${filter} AND ${range} GROUP BY i.date`).all(...args, since, until) as unknown as (Sums & { date: string })[]).map(
      (r) => [r.date, r],
    ),
  );
  const zero: Sums = { spend: 0, impressions: 0, clicks: 0, linkClicks: 0, landingViews: 0, checkouts: 0, purchases: 0, revenue: 0 };
  const daily = eachDay(since, until).map((date) => ({ date, ...withRatios(byDay.get(date) ?? zero) }));

  const currencies = (
    db.prepare(`SELECT DISTINCT a.currency AS currency ${FROM} WHERE ${filter} AND ${range} ORDER BY 1`).all(...args, since, until) as unknown as { currency: string }[]
  ).map((r) => r.currency);

  return {
    since,
    until,
    group,
    currencies,
    total: withRatios(total),
    previous: { since: addDays(since, -length), until: addDays(since, -1), ...withRatios(previous) },
    daily,
    rows: rows.map((r) => ({ ...r, ...withRatios(r) })) as ReportRow[],
  };
}

/** O que a tela precisa para montar os filtros e os avisos. */
/** A partir de quantos dias do vencimento o painel começa a avisar. */
const EXPIRY_WARNING_DAYS = 7;

/** O sinal de conexão com o Facebook que fica sempre à vista na tela. */
export interface MetaSignal {
  /** ok = conectado; warn = conectado, mas pede atenção; error = o Meta recusou ou o acesso venceu; off = nada conectado. */
  state: 'ok' | 'warn' | 'error' | 'off';
  title: string;
  detail: string;
  /** Última vez que o Meta respondeu a esta conexão (a mais antiga, se houver várias). */
  checkedAt: string | null;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Resume as conexões do Meta num sinal só. "Conectado" aqui quer dizer que a última conversa com o Meta deu certo:
 * o estado vem do que o Meta respondeu na última busca, não de o token apenas existir no banco.
 */
export function metaSignal(connections: ConnectionView[], now: Date = new Date()): MetaSignal {
  const metas = connections.filter((c) => c.kind === 'meta');
  if (!metas.length) {
    const demo = connections.some((c) => c.kind === 'demo');
    return { state: 'off', title: 'Facebook não conectado', detail: demo ? 'Mostrando só dados de exemplo.' : 'Conecte em Ajustes.', checkedAt: null };
  }
  const checks = metas.map((c) => c.checkedAt).filter((v): v is string => !!v).sort();
  const checkedAt = checks.length === metas.length ? checks[0] : null;
  const daysLeft = (c: ConnectionView) => (c.tokenExpiresAt ? Math.ceil((Date.parse(c.tokenExpiresAt) - now.getTime()) / 86_400_000) : null);
  const of = metas.length > 1 ? ` (${metas.length} conexões)` : '';

  const refused = metas.filter((c) => c.status === 'error');
  if (refused.length) {
    return {
      state: 'error',
      title: 'Facebook desconectado',
      detail: metas.length > 1 ? `${refused.length} de ${metas.length} conexões recusadas. Reconecte em Ajustes.` : 'O Meta recusou o acesso. Reconecte em Ajustes.',
      checkedAt,
    };
  }
  const expired = metas.filter((c) => (daysLeft(c) ?? 1) <= 0);
  if (expired.length) return { state: 'error', title: 'Acesso do Facebook vencido', detail: `Reconecte em Ajustes${of}.`, checkedAt };

  const selected = metas.flatMap((c) => c.accounts.filter((a) => a.selected));
  const soonest = metas.map(daysLeft).filter((d): d is number => d !== null).sort((a, b) => a - b)[0];
  if (soonest !== undefined && soonest <= EXPIRY_WARNING_DAYS) {
    return { state: 'warn', title: 'Conectado ao Facebook', detail: `O acesso vence em ${plural(soonest, 'dia', 'dias')}. Reconecte em Ajustes.`, checkedAt };
  }
  if (!selected.length) return { state: 'warn', title: 'Conectado ao Facebook', detail: 'Nenhuma conta marcada ainda. Marque em Ajustes.', checkedAt };
  const failing = selected.filter((a) => a.lastSyncError);
  if (failing.length) {
    return { state: 'warn', title: 'Conectado ao Facebook', detail: `${plural(failing.length, 'conta não atualizou', 'contas não atualizaram')} na última busca.`, checkedAt };
  }
  const owner = metas.length === 1 ? metas[0].ownerName : null;
  return { state: 'ok', title: 'Conectado ao Facebook', detail: `${owner ? `${owner} · ` : ''}${plural(selected.length, 'conta', 'contas')}${of}`, checkedAt };
}

export function overview(db: Db, now: Date = new Date()) {
  const connections = listConnections(db);
  const accounts = connections.flatMap((c) => c.accounts.filter((a) => a.selected).map((a) => ({ id: a.id, name: a.name, currency: a.currency, demo: c.kind === 'demo' })));
  const lastSync = (db.prepare('SELECT MAX(last_sync_at) AS at FROM ad_accounts WHERE selected = 1').get() as { at: string | null }).at;
  const expiring = connections.flatMap((c) => {
    if (c.status === 'error' || !c.tokenExpiresAt || !c.accounts.some((a) => a.selected)) return [];
    const days = Math.ceil((Date.parse(c.tokenExpiresAt) - now.getTime()) / 86_400_000);
    if (days > EXPIRY_WARNING_DAYS) return [];
    return [
      days <= 0
        ? `${c.label}: o acesso do Facebook venceu. Reconecte em Ajustes para os números voltarem a atualizar.`
        : `${c.label}: o acesso do Facebook vence em ${days} dia${days === 1 ? '' : 's'}. Reconecte em Ajustes antes disso.`,
    ];
  });
  const problems = connections.flatMap((c) => [
    ...(c.status === 'error' ? [`${c.label}: ${c.lastError ?? 'conexão com erro.'}`] : []),
    ...c.accounts.filter((a) => a.selected && a.lastSyncError && c.status !== 'error').map((a) => `${a.name}: ${a.lastSyncError}`),
  ]);
  return {
    hasDemo: connections.some((c) => c.kind === 'demo'),
    hasMeta: connections.some((c) => c.kind === 'meta'),
    demoLabel: DEMO_LABEL,
    meta: metaSignal(connections, now),
    accounts,
    lastSync,
    problems: [...problems, ...expiring],
  };
}
