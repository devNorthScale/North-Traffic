import { unseal } from './crypto.ts';
import { addDays, chunkRange, todayIn } from './dates.ts';
import type { Db } from './db.ts';
import { tx } from './db.ts';
import { hasDemo, seedDemo } from './demo.ts';
import { MetaError, explain, pageKeyOf } from './meta.ts';
import type { MetaClient } from './meta.ts';
import type { SyncConfig } from './config.ts';

/**
 * Cuidado com o limite de consultas do Meta. O painel nunca insiste:
 *  - uma conta já atualizada só é consultada de novo depois de `minGapMinutes`, por mais que cliquem em "Atualizar agora";
 *  - cada resposta do Meta traz o quanto do limite já foi usado; ao passar de USAGE_STOP a conta descansa;
 *  - se o Meta chegar a recusar por limite, tudo para até o horário que ele indicar (insistir aumenta o bloqueio);
 *  - a primeira carga é gravada pedaço a pedaço, do mais recente para o mais antigo, e continua de onde parou.
 */
const USAGE_STOP = 75;
const MIN_WAIT_MINUTES = 5;

interface AccountRow {
  id: string;
  name: string;
  timezone: string;
  synced_from: string | null;
  last_sync_at: string | null;
  last_sync_error: string | null;
  connection_id: number;
  token_enc: string | null;
}

export interface SyncStatus {
  running: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  /** Conta sendo lida agora. */
  current: string | null;
  done: number;
  total: number;
  /** Uso do limite do Meta na última resposta, em %. null enquanto o Meta não informar. */
  usagePct: number | null;
  /** O painel está esperando o limite do Meta baixar e só volta a consultar depois deste horário. */
  waitUntil: string | null;
}

export interface SyncDue {
  /** Contas do Meta marcadas. */
  accounts: number;
  /** Quantas delas seriam consultadas se a busca rodasse agora. */
  due: number;
  /** Espera imposta pelo limite do Meta, se houver. */
  waitUntil: string | null;
  /** Quando a primeira conta em dia pode ser consultada de novo. */
  nextAt: string | null;
}

export interface Syncer {
  status(): SyncStatus;
  /** O que uma busca faria agora, sem consultar o Meta. */
  due(): SyncDue;
  /** Dispara uma atualização. Se já houver uma em andamento, ela roda mais uma vez ao terminar e devolve a mesma promessa. */
  run(): Promise<void>;
}

/**
 * Lê uma conta do Meta e grava no banco. O intervalo relido é apagado e regravado, para refletir ajustes do Meta.
 * Devolve false quando parou antes do fim porque `shouldStop` pediu; o que já foi lido fica gravado.
 */
export async function syncAccount(
  db: Db,
  meta: MetaClient,
  token: string,
  account: AccountRow,
  cfg: SyncConfig,
  now: Date,
  shouldStop: () => boolean = () => false,
): Promise<boolean> {
  const today = todayIn(account.timezone, now);
  const backfillStart = addDays(today, -(cfg.backfillDays - 1));
  const refreshStart = addDays(today, -(cfg.refreshDays - 1));
  const iso = now.toISOString();

  // Do mais recente para o mais antigo: se o limite do Meta interromper, os dias que mais interessam já entraram
  // e `synced_from` marca até onde a carga chegou, para a próxima rodada buscar só o que falta.
  const newestFirst = (from: string, to: string) => (from <= to ? chunkRange(from, to, 7).reverse() : []);
  let ranges: [string, string][];
  if (!account.synced_from) {
    ranges = newestFirst(backfillStart, today);
  } else {
    const covered = account.synced_from < refreshStart ? account.synced_from : refreshStart;
    ranges = [...newestFirst(refreshStart, today), ...newestFirst(backfillStart, addDays(covered, -1))];
  }

  const upAd = db.prepare(
    `INSERT INTO ads (ad_id, account_id, campaign_id, campaign_name, adset_id, adset_name, name, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(ad_id) DO UPDATE SET campaign_id = excluded.campaign_id, campaign_name = excluded.campaign_name,
       adset_id = excluded.adset_id, adset_name = excluded.adset_name, name = excluded.name, updated_at = excluded.updated_at`,
  );
  const insert = db.prepare(
    `INSERT OR REPLACE INTO insights (account_id, ad_id, date, spend, impressions, clicks, link_clicks, landing_views, checkouts, purchases, revenue)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const clear = db.prepare('DELETE FROM insights WHERE account_id = ? AND date BETWEEN ? AND ?');
  const reach = db.prepare('UPDATE ad_accounts SET synced_from = ? WHERE id = ? AND (synced_from IS NULL OR synced_from > ?)');

  for (const [from, to] of ranges) {
    const rows = await meta.insights(token, account.id, from, to);
    tx(db, () => {
      clear.run(account.id, from, to);
      for (const r of rows) {
        upAd.run(r.adId, account.id, r.campaignId, r.campaignName, r.adsetId, r.adsetName, r.adName, iso);
        insert.run(account.id, r.adId, r.date, r.spend, r.impressions, r.clicks, r.linkClicks, r.landingViews, r.checkouts, r.purchases, r.revenue);
      }
      reach.run(from, account.id, from);
    });
    if (shouldStop()) return false;
  }

  db.prepare('UPDATE ad_accounts SET last_sync_at = ?, last_sync_error = NULL WHERE id = ?').run(iso, account.id);

  // Situação e página de destino de cada anúncio. Só interessa para anúncios que já têm números.
  // Se esta parte falhar, os números acima continuam valendo: fica só o aviso na conta.
  try {
    const ads = await meta.ads(token, account.id);
    const setDetails = db.prepare('UPDATE ads SET status = ?, destination_url = ?, page_key = ?, name = ?, updated_at = ? WHERE ad_id = ? AND account_id = ?');
    tx(db, () => {
      for (const ad of ads) setDetails.run(ad.status, ad.destinationUrl, pageKeyOf(ad.destinationUrl), ad.name, iso, ad.adId, account.id);
    });
  } catch (err) {
    if (err instanceof MetaError && (err.kind === 'auth' || err.kind === 'rate')) throw err;
    if (!(err instanceof MetaError)) throw err;
    db.prepare('UPDATE ad_accounts SET last_sync_error = ? WHERE id = ?').run(
      `Números atualizados, mas não deu para ler as páginas de destino dos anúncios. ${explain(err)}`,
      account.id,
    );
  }
  return true;
}

export function createSyncer(db: Db, meta: MetaClient, key: Buffer, cfg: SyncConfig, clock: () => Date = () => new Date()): Syncer {
  const state = { running: false, startedAt: null as string | null, finishedAt: null as string | null, current: null as string | null, done: 0, total: 0, usagePct: null as number | null };
  let active: Promise<void> | null = null;
  let again = false;
  /** Depois de uma recusa do Meta por limite: nenhuma consulta antes deste instante. */
  let pausedUntil = 0;
  /** Contas que chegaram perto do limite: cada uma descansa até o instante guardado aqui. */
  const holdUntil = new Map<string, number>();
  const gapMs = cfg.minGapMinutes * 60_000;

  const selected = () =>
    db
      .prepare(
        `SELECT a.id, a.name, a.timezone, a.synced_from, a.last_sync_at, a.last_sync_error, a.connection_id, c.token_enc
         FROM ad_accounts a JOIN connections c ON c.id = a.connection_id
         WHERE a.selected = 1 AND c.kind = 'meta'
         ORDER BY a.last_sync_at IS NOT NULL, a.last_sync_at, a.name`,
      )
      .all() as unknown as AccountRow[];

  /** Em dia: atualizada há pouco e sem erro. Consultar de novo só gastaria o limite. */
  const freshUntil = (a: AccountRow) => (a.last_sync_at && !a.last_sync_error ? Date.parse(a.last_sync_at) + gapMs : 0);
  const isDue = (a: AccountRow, nowMs: number) => (holdUntil.get(a.id) ?? 0) <= nowMs && freshUntil(a) <= nowMs;

  /** Lê o medidor da última resposta do Meta e diz quantos minutos esperar antes de consultar de novo. */
  function readUsage(): { over: boolean; waitMs: number } {
    const usage = meta.usage();
    if (usage) state.usagePct = Math.round(usage.pct);
    return { over: !!usage && usage.pct >= USAGE_STOP, waitMs: Math.max(usage?.regainMinutes ?? 0, MIN_WAIT_MINUTES) * 60_000 };
  }

  function waitingUntil(nowMs: number): number {
    if (pausedUntil > nowMs) return pausedUntil;
    let soonest = 0;
    for (const at of holdUntil.values()) if (at > nowMs && (!soonest || at < soonest)) soonest = at;
    return soonest;
  }

  async function runAll() {
    const now = clock();
    if (hasDemo(db)) seedDemo(db, now);
    state.total = 0;
    state.done = 0;

    const nowMs = now.getTime();
    for (const [id, at] of holdUntil) if (at <= nowMs) holdUntil.delete(id);
    if (pausedUntil > nowMs) return;

    const accounts = selected().filter((a) => isDue(a, nowMs));
    state.total = accounts.length;

    const setError = db.prepare('UPDATE ad_accounts SET last_sync_error = ? WHERE id = ?');
    const badConnections = new Set<number>();
    for (const account of accounts) {
      state.current = account.name;
      try {
        if (badConnections.has(account.connection_id)) {
          setError.run('Não atualizada: o token desta conexão foi recusado pelo Meta.', account.id);
        } else {
          if (!account.token_enc) throw new MetaError('auth', 'Conexão sem token.');
          let token: string;
          try {
            token = unseal(key, account.token_enc);
          } catch {
            throw new MetaError('auth', 'Não foi possível abrir o token guardado (a chave do servidor mudou).');
          }
          const finished = await syncAccount(db, meta, token, account, cfg, clock(), () => readUsage().over);
          db.prepare("UPDATE connections SET status = 'ok', last_error = NULL, checked_at = ? WHERE id = ?").run(clock().toISOString(), account.connection_id);
          // Perto do limite: esta conta descansa e as outras seguem, porque o Meta conta o uso por conta de anúncio.
          const usage = readUsage();
          if (!finished || usage.over) holdUntil.set(account.id, clock().getTime() + usage.waitMs);
        }
      } catch (err) {
        const message = explain(err);
        setError.run(message, account.id);
        if (err instanceof MetaError && err.kind === 'auth') {
          badConnections.add(account.connection_id);
          db.prepare("UPDATE connections SET status = 'error', last_error = ?, checked_at = ? WHERE id = ?").run(message, clock().toISOString(), account.connection_id);
        }
        if (!(err instanceof MetaError)) console.error('Sincronização:', err);
        // O Meta recusou por limite: para tudo até o horário que ele indicou. Insistir só aumenta o bloqueio.
        if (err instanceof MetaError && err.kind === 'rate') {
          pausedUntil = clock().getTime() + readUsage().waitMs;
          break;
        }
      }
      state.done++;
    }
  }

  return {
    status() {
      const wait = waitingUntil(clock().getTime());
      return { ...state, waitUntil: wait ? new Date(wait).toISOString() : null };
    },
    due() {
      const nowMs = clock().getTime();
      const accounts = selected();
      const wait = waitingUntil(nowMs);
      const fresh = accounts.map(freshUntil).filter((at) => at > nowMs);
      return {
        accounts: accounts.length,
        due: pausedUntil > nowMs ? 0 : accounts.filter((a) => isDue(a, nowMs)).length,
        waitUntil: wait ? new Date(wait).toISOString() : null,
        nextAt: fresh.length ? new Date(Math.min(...fresh)).toISOString() : null,
      };
    },
    run() {
      if (active) {
        // Pedido no meio de uma rodada (conta recém-marcada, por exemplo): roda mais uma vez no fim.
        // Não gasta limite à toa: a rodada extra pula as contas que acabaram de ser atualizadas.
        again = true;
        return active;
      }
      state.running = true;
      state.startedAt = clock().toISOString();
      active = (async () => {
        do {
          again = false;
          await runAll();
        } while (again);
      })()
        .catch((err) => console.error('Sincronização falhou:', err))
        .finally(() => {
          state.running = false;
          state.current = null;
          state.finishedAt = clock().toISOString();
          active = null;
        });
      return active;
    },
  };
}
