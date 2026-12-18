import { addDays, eachDay, todayIn } from './dates.ts';
import type { Db } from './db.ts';
import { tx } from './db.ts';
import { pageKeyOf } from './meta.ts';

/**
 * Dados de exemplo: contas, campanhas e números INVENTADOS, para ver as telas antes de ligar o Meta.
 * Os números de um mesmo dia saem sempre iguais (não mudam a cada reinício), e a cada atualização a série avança até hoje.
 */

export const DEMO_LABEL = 'Dados de exemplo';
const DAYS = 60;

interface DemoAd {
  id: string;
  name: string;
  url: string;
  /** Gasto médio por dia, na moeda da conta. */
  budget: number;
  /** Quanto este anúncio converte em relação à média (1 = média). */
  strength: number;
  /** Há quantos dias começou a rodar. */
  age: number;
  status: 'ACTIVE' | 'PAUSED';
}
interface DemoAdset {
  id: string;
  name: string;
  ads: DemoAd[];
}
interface DemoCampaign {
  id: string;
  name: string;
  adsets: DemoAdset[];
}
interface DemoAccount {
  id: string;
  name: string;
  currency: string;
  timezone: string;
  campaigns: DemoCampaign[];
}

const PAGE_A = 'https://oferta-exemplo.com/jv/Front/?utm_source=meta';
const PAGE_B = 'https://oferta-exemplo.com/jv/Front-v2/?utm_source=meta';
const PAGE_C = 'https://teste-exemplo.site/honey/?utm_source=meta';
const PAGE_D = 'https://teste-exemplo.site/honey-b/?utm_source=meta';

const ACCOUNTS: DemoAccount[] = [
  {
    id: 'act_demo1',
    name: 'Exemplo — Conta Principal',
    currency: 'USD',
    timezone: 'America/Sao_Paulo',
    campaigns: [
      {
        id: 'demo_c1',
        name: '[Exemplo] Oferta A | Escala | Público aberto',
        adsets: [
          {
            id: 'demo_s1',
            name: 'EUA 55+ | Aberto',
            ads: [
              { id: 'demo_a1', name: 'Vídeo 01 | Gancho receita', url: PAGE_A, budget: 240, strength: 1.25, age: 60, status: 'ACTIVE' },
              { id: 'demo_a2', name: 'Vídeo 02 | Gancho família', url: PAGE_A, budget: 150, strength: 0.95, age: 60, status: 'ACTIVE' },
              { id: 'demo_a3', name: 'Vídeo 03 | Gancho médico', url: PAGE_B, budget: 110, strength: 1.4, age: 21, status: 'ACTIVE' },
            ],
          },
          {
            id: 'demo_s2',
            name: 'EUA 65+ | Interesses saúde',
            ads: [
              { id: 'demo_a4', name: 'Vídeo 01 | Gancho receita', url: PAGE_A, budget: 95, strength: 1.05, age: 45, status: 'ACTIVE' },
              { id: 'demo_a5', name: 'Imagem 01 | Antes e depois', url: PAGE_A, budget: 60, strength: 0.55, age: 45, status: 'PAUSED' },
            ],
          },
        ],
      },
      {
        id: 'demo_c2',
        name: '[Exemplo] Oferta A | Teste de página v2',
        adsets: [
          {
            id: 'demo_s3',
            name: 'EUA 55+ | Página nova',
            ads: [
              { id: 'demo_a6', name: 'Vídeo 01 | Página v2', url: PAGE_B, budget: 80, strength: 1.3, age: 18, status: 'ACTIVE' },
              { id: 'demo_a7', name: 'Vídeo 02 | Página v2', url: PAGE_B, budget: 70, strength: 1.1, age: 18, status: 'ACTIVE' },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'act_demo2',
    name: 'Exemplo — Conta de Testes',
    currency: 'USD',
    timezone: 'America/Sao_Paulo',
    campaigns: [
      {
        id: 'demo_c3',
        name: '[Exemplo] Oferta B | Teste de domínio',
        adsets: [
          {
            id: 'demo_s4',
            name: 'EUA 50+ | Aberto',
            ads: [
              { id: 'demo_a8', name: 'Vídeo 05 | Domínio teste', url: PAGE_C, budget: 55, strength: 0.8, age: 30, status: 'ACTIVE' },
              { id: 'demo_a9', name: 'Vídeo 05 | Domínio teste B', url: PAGE_D, budget: 55, strength: 1.15, age: 30, status: 'ACTIVE' },
              { id: 'demo_a10', name: 'Vídeo 06 | Domínio teste', url: PAGE_C, budget: 40, strength: 0.4, age: 30, status: 'PAUSED' },
            ],
          },
        ],
      },
    ],
  },
];

/** Gerador de números repetível: a mesma semente dá sempre a mesma sequência. */
function rng(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dayNumbers(ad: DemoAd, date: string) {
  const r = rng(`${ad.id}|${date}`);
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  const weekend = weekday === 0 || weekday === 6 ? 0.85 : 1;
  const spend = Math.round(ad.budget * weekend * (0.75 + r() * 0.5) * 100) / 100;
  const impressions = Math.round((spend / (14 + r() * 8)) * 1000);
  const clicks = Math.round(impressions * (0.012 + r() * 0.01));
  const linkClicks = Math.round(clicks * (0.7 + r() * 0.15));
  const landingViews = Math.round(linkClicks * (0.72 + r() * 0.14));
  const checkouts = Math.round(landingViews * (0.07 + r() * 0.05) * ad.strength);
  const expected = landingViews * 0.021 * ad.strength * (0.6 + r() * 0.8);
  const purchases = Math.floor(expected) + (r() < expected % 1 ? 1 : 0);
  let revenue = 0;
  for (let i = 0; i < purchases; i++) revenue += [44, 64, 97, 97][Math.floor(r() * 4)];
  return { spend, impressions, clicks, linkClicks, landingViews, checkouts, purchases, revenue };
}

export function hasDemo(db: Db): boolean {
  return !!db.prepare("SELECT 1 AS x FROM connections WHERE kind = 'demo'").get();
}

/** Cria (ou atualiza até hoje) a conexão de exemplo, com as contas já marcadas. */
export function seedDemo(db: Db, now: Date): void {
  const iso = now.toISOString();
  tx(db, () => {
    let conn = db.prepare("SELECT id FROM connections WHERE kind = 'demo'").get() as { id: number } | undefined;
    if (!conn) {
      const r = db
        .prepare("INSERT INTO connections (kind, label, owner_name, status, created_at, checked_at) VALUES ('demo', ?, 'Exemplo', 'ok', ?, ?)")
        .run(DEMO_LABEL, iso, iso);
      conn = { id: Number(r.lastInsertRowid) };
    }
    const upAccount = db.prepare(
      `INSERT INTO ad_accounts (id, connection_id, name, currency, timezone, status, selected, synced_from, last_sync_at, last_sync_error)
       VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, NULL)
       ON CONFLICT(id) DO UPDATE SET synced_from = excluded.synced_from, last_sync_at = excluded.last_sync_at, last_sync_error = NULL`,
    );
    const upAd = db.prepare(
      `INSERT INTO ads (ad_id, account_id, campaign_id, campaign_name, adset_id, adset_name, name, status, destination_url, page_key, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(ad_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at`,
    );
    const upInsight = db.prepare(
      `INSERT OR REPLACE INTO insights (account_id, ad_id, date, spend, impressions, clicks, link_clicks, landing_views, checkouts, purchases, revenue)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const account of ACCOUNTS) {
      const today = todayIn(account.timezone, now);
      const first = addDays(today, -(DAYS - 1));
      upAccount.run(account.id, conn.id, account.name, account.currency, account.timezone, first, iso);
      db.prepare('DELETE FROM insights WHERE account_id = ? AND date < ?').run(account.id, first);
      for (const campaign of account.campaigns) {
        for (const adset of campaign.adsets) {
          for (const ad of adset.ads) {
            upAd.run(ad.id, account.id, campaign.id, campaign.name, adset.id, adset.name, ad.name, ad.status, ad.url, pageKeyOf(ad.url), iso);
            const start = addDays(today, -(ad.age - 1));
            // Anúncio pausado parou de gastar há 6 dias.
            const end = ad.status === 'PAUSED' ? addDays(today, -6) : today;
            for (const date of eachDay(start > first ? start : first, end)) {
              const n = dayNumbers(ad, date);
              upInsight.run(account.id, ad.id, date, n.spend, n.impressions, n.clicks, n.linkClicks, n.landingViews, n.checkouts, n.purchases, n.revenue);
            }
          }
        }
      }
    }
  });
}

export function removeDemo(db: Db): void {
  db.prepare("DELETE FROM connections WHERE kind = 'demo'").run();
}
