import type { MetaConfig } from './config.ts';

/**
 * Leitura da Marketing API do Meta. O painel só consulta (permissão ads_read): nada aqui cria ou altera campanha.
 * O token vai sempre no cabeçalho, nunca no endereço, para não aparecer em log.
 */

export type MetaErrorKind = 'auth' | 'rate' | 'permission' | 'toobig' | 'network' | 'other';

export class MetaError extends Error {
  kind: MetaErrorKind;
  code: number | undefined;
  constructor(kind: MetaErrorKind, message: string, code?: number) {
    super(message);
    this.kind = kind;
    this.code = code;
  }
}

/** Texto para a tela, sem detalhes técnicos nem o token. */
export function explain(err: unknown): string {
  if (!(err instanceof MetaError)) return 'Erro inesperado ao falar com o Meta.';
  switch (err.kind) {
    case 'auth':
      return 'O Meta recusou o acesso (token inválido, expirado ou revogado). Em Ajustes, reconecte ou cole um token novo.';
    case 'rate':
      return 'O Meta limitou as consultas por enquanto. O painel tenta de novo na próxima atualização.';
    case 'permission':
      return 'O token não tem permissão para ler esta conta. Confira se a conta foi atribuída ao usuário do sistema e se o token tem ads_read.';
    case 'toobig':
      return 'O Meta não conseguiu responder porque a consulta ficou grande demais. O painel tenta de novo em pedaços menores.';
    case 'network':
      return 'Não foi possível conectar ao Meta. Confira a internet do servidor; o painel tenta de novo sozinho.';
    default:
      return `O Meta respondeu com erro${err.code ? ` (código ${err.code})` : ''}: ${err.message}`;
  }
}

export interface MetaAccount {
  id: string; // act_123
  name: string;
  currency: string;
  timezone: string;
  status: number;
}

export interface MetaAd {
  adId: string;
  campaignId: string;
  adsetId: string;
  name: string;
  status: string | null;
  destinationUrl: string | null;
}

export interface MetaInsight {
  date: string;
  campaignId: string;
  campaignName: string;
  adsetId: string;
  adsetName: string;
  adId: string;
  adName: string;
  spend: number;
  impressions: number;
  clicks: number;
  linkClicks: number;
  landingViews: number;
  checkouts: number;
  purchases: number;
  revenue: number;
}

/** Token devolvido pelo "Entrar com Facebook". `expiresIn` em segundos; null quando o Meta não informa validade. */
export interface LoginToken {
  token: string;
  expiresIn: number | null;
}

/** Quanto do limite de consultas o Meta diz que já foi usado, lido dos cabeçalhos de uma resposta. */
export interface MetaUsage {
  /** Maior percentual entre os medidores devolvidos (100 = no limite). */
  pct: number;
  /** Minutos que o Meta estima até liberar de novo. 0 quando não há bloqueio. */
  regainMinutes: number;
}

export interface MetaClient {
  /** Uso do limite informado na última resposta do Meta. null quando a resposta não trouxe medidor. */
  usage(): MetaUsage | null;
  /** Endereço da tela de autorização do Facebook. `state` volta igual no retorno e prova que o pedido saiu daqui. */
  loginUrl(state: string, redirectUri: string): string;
  /** Troca o código que o Facebook devolve por um token. */
  exchangeCode(code: string, redirectUri: string): Promise<LoginToken>;
  /** Troca o token curto (cerca de 1 hora) por um de longa duração (cerca de 60 dias). */
  extendToken(token: string): Promise<LoginToken>;
  me(token: string): Promise<{ id: string; name: string }>;
  adAccounts(token: string): Promise<MetaAccount[]>;
  ads(token: string, accountId: string): Promise<MetaAd[]>;
  insights(token: string, accountId: string, since: string, until: string): Promise<MetaInsight[]>;
}

type Json = Record<string, unknown>;
interface Action {
  action_type?: string;
  value?: string;
}

// O Meta devolve a mesma conversão com mais de um nome. Usamos o primeiro que existir, nesta ordem, para não contar em dobro.
const PURCHASE = ['purchase', 'omni_purchase', 'offsite_conversion.fb_pixel_purchase'];
const CHECKOUT = ['initiate_checkout', 'omni_initiated_checkout', 'offsite_conversion.fb_pixel_initiate_checkout'];
const LANDING = ['landing_page_view', 'omni_landing_page_view'];

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function pickAction(list: unknown, types: string[]): number {
  if (!Array.isArray(list)) return 0;
  for (const type of types) {
    const found = (list as Action[]).find((a) => a?.action_type === type);
    if (found) return num(found.value);
  }
  return 0;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Json) : {});

/** Para onde o anúncio manda. O link fica em lugares diferentes do criativo conforme o formato do anúncio. */
export function destinationOf(creative: unknown): string | null {
  const c = obj(creative);
  const story = obj(c.object_story_spec);
  const link = obj(story.link_data);
  const video = obj(story.video_data);
  const template = obj(story.template_data);
  const cta = (o: Json) => str(obj(obj(o.call_to_action).value).link);
  const feedLinks = obj(c.asset_feed_spec).link_urls;
  const feed = Array.isArray(feedLinks) ? str(obj(feedLinks[0]).website_url) : null;
  const children = Array.isArray(link.child_attachments) ? str(obj(link.child_attachments[0]).link) : null;
  return str(link.link) ?? cta(link) ?? cta(video) ?? str(template.link) ?? cta(template) ?? feed ?? children ?? str(c.link_url) ?? str(c.object_url);
}

/**
 * Identifica a página: domínio + caminho, sem parâmetros, sem "www." e sem "index.html".
 * Dois anúncios com UTMs diferentes para a mesma página ficam com a mesma chave.
 */
export function pageKeyOf(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/index\.html?$/i, '/').replace(/\/+$/, '');
    return host + path;
  } catch {
    return null;
  }
}

/**
 * Lê os medidores de uso que o Meta manda em cada resposta. Há um por tipo de limite (aplicativo, conta de anúncio,
 * relatórios); vale o maior, porque basta um deles estourar para o Meta barrar as consultas.
 */
export function readUsage(headers: Headers): MetaUsage | null {
  let pct = -1;
  let regainMinutes = 0;
  const parse = (name: string): Json => {
    const raw = headers.get(name);
    if (!raw) return {};
    try {
      return obj(JSON.parse(raw));
    } catch {
      return {};
    }
  };
  const see = (...values: unknown[]) => {
    for (const v of values) if (typeof v === 'number' && Number.isFinite(v) && v > pct) pct = v;
  };
  const app = parse('x-app-usage');
  see(app.call_count, app.total_time, app.total_cputime);
  see(parse('x-ad-account-usage').acc_id_util_pct);
  const insights = parse('x-fb-ads-insights-throttle');
  see(insights.app_id_util_pct, insights.acc_id_util_pct);
  for (const list of Object.values(parse('x-business-use-case-usage'))) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const u = obj(item);
      see(u.call_count, u.total_time, u.total_cputime);
      regainMinutes = Math.max(regainMinutes, num(u.estimated_time_to_regain_access));
    }
  }
  return pct < 0 ? null : { pct, regainMinutes };
}

function classify(code: number | undefined, message: string): MetaErrorKind {
  if (code === 190 || code === 102) return 'auth';
  if (code === 4 || code === 17 || code === 32 || code === 613 || (code !== undefined && code >= 80000 && code <= 80014)) return 'rate';
  if (code === 10 || code === 3 || (code !== undefined && code >= 200 && code <= 299)) return 'permission';
  if (code === 1 && /reduce the amount of data/i.test(message)) return 'toobig';
  return 'other';
}

export function createMeta(cfg: MetaConfig, fetchFn: typeof fetch = fetch): MetaClient {
  let lastUsage: MetaUsage | null = null;

  async function get(token: string | null, path: string, params: Record<string, string>): Promise<Json> {
    const url = new URL(`${cfg.baseUrl}/${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    let res: Response;
    try {
      res = await fetchFn(url, { headers: token ? { authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(60_000) });
    } catch {
      throw new MetaError('network', 'Sem resposta do Meta.');
    }
    // Vale também para resposta de erro: é ela que diz quanto tempo esperar quando o limite estoura.
    lastUsage = readUsage(res.headers);
    let body: Json;
    try {
      body = (await res.json()) as Json;
    } catch {
      throw new MetaError('other', `Resposta inesperada do Meta (HTTP ${res.status}).`);
    }
    if (body.error) {
      const e = obj(body.error);
      const code = typeof e.code === 'number' ? e.code : undefined;
      const message = str(e.message) ?? 'Erro sem descrição.';
      throw new MetaError(classify(code, message), message, code);
    }
    if (!res.ok) throw new MetaError('other', `HTTP ${res.status}.`);
    return body;
  }

  /** Lê todas as páginas de uma lista. Se o Meta reclamar do tamanho, tenta de novo com páginas menores. */
  async function all(token: string, path: string, params: Record<string, string>, limit: number, maxPages = 400): Promise<Json[]> {
    const rows: Json[] = [];
    let after: string | undefined;
    let size = limit;
    for (let page = 0; page < maxPages; page++) {
      let body: Json;
      try {
        body = await get(token, path, { ...params, limit: String(size), ...(after ? { after } : {}) });
      } catch (err) {
        if (err instanceof MetaError && err.kind === 'toobig' && size > 10) {
          size = Math.max(10, Math.floor(size / 2));
          page--;
          continue;
        }
        throw err;
      }
      if (Array.isArray(body.data)) rows.push(...(body.data as Json[]));
      const paging = obj(body.paging);
      after = str(obj(paging.cursors).after) ?? undefined;
      if (!paging.next || !after) break;
    }
    return rows;
  }

  const loginToken = (body: Json): LoginToken => {
    const token = str(body.access_token);
    if (!token) throw new MetaError('other', 'O Meta não devolveu um token.');
    return { token, expiresIn: num(body.expires_in) || null };
  };

  return {
    usage: () => lastUsage,

    loginUrl(state, redirectUri) {
      const url = new URL(cfg.dialogUrl);
      url.searchParams.set('client_id', cfg.appId);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('state', state);
      url.searchParams.set('response_type', 'code');
      // Só leitura de anúncios. Aplicativos com "Login do Facebook para Empresas" mandam a configuração em vez da lista.
      if (cfg.loginConfigId) url.searchParams.set('config_id', cfg.loginConfigId);
      else url.searchParams.set('scope', 'ads_read');
      return url.toString();
    },

    async exchangeCode(code, redirectUri) {
      return loginToken(await get(null, 'oauth/access_token', { client_id: cfg.appId, client_secret: cfg.appSecret, redirect_uri: redirectUri, code }));
    },

    async extendToken(token) {
      return loginToken(
        await get(null, 'oauth/access_token', { grant_type: 'fb_exchange_token', client_id: cfg.appId, client_secret: cfg.appSecret, fb_exchange_token: token }),
      );
    },

    async me(token) {
      const body = await get(token, 'me', { fields: 'id,name' });
      return { id: String(body.id ?? ''), name: str(body.name) ?? 'Sem nome' };
    },

    async adAccounts(token) {
      const rows = await all(token, 'me/adaccounts', { fields: 'account_id,name,currency,timezone_name,account_status' }, 200);
      return rows
        .map((r) => ({
          id: str(r.id) ?? `act_${String(r.account_id ?? '')}`,
          name: str(r.name) ?? `Conta ${String(r.account_id ?? '')}`,
          currency: str(r.currency) ?? 'USD',
          timezone: str(r.timezone_name) ?? 'UTC',
          status: num(r.account_status) || 0,
        }))
        .filter((a) => /^act_\d+$/.test(a.id));
    },

    async ads(token, accountId) {
      const fields = 'id,name,effective_status,campaign_id,adset_id,creative{object_story_spec,asset_feed_spec,link_url,object_url}';
      const rows = await all(token, `${accountId}/ads`, { fields }, 100);
      return rows.map((r) => ({
        adId: String(r.id ?? ''),
        campaignId: String(r.campaign_id ?? ''),
        adsetId: String(r.adset_id ?? ''),
        name: str(r.name) ?? '(sem nome)',
        status: str(r.effective_status),
        destinationUrl: destinationOf(r.creative),
      }));
    },

    async insights(token, accountId, since, until) {
      const rows = await all(
        token,
        `${accountId}/insights`,
        {
          level: 'ad',
          time_increment: '1',
          time_range: JSON.stringify({ since, until }),
          // Mesma regra de atribuição do Gerenciador de Anúncios, para os números baterem com o que o gestor vê lá.
          use_unified_attribution_setting: 'true',
          fields: 'campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,inline_link_clicks,actions,action_values',
        },
        500,
      );
      return rows
        .filter((r) => r.ad_id && r.date_start)
        .map((r) => ({
          date: String(r.date_start),
          campaignId: String(r.campaign_id ?? ''),
          campaignName: str(r.campaign_name) ?? '(sem nome)',
          adsetId: String(r.adset_id ?? ''),
          adsetName: str(r.adset_name) ?? '(sem nome)',
          adId: String(r.ad_id),
          adName: str(r.ad_name) ?? '(sem nome)',
          spend: num(r.spend),
          impressions: num(r.impressions),
          clicks: num(r.clicks),
          linkClicks: num(r.inline_link_clicks),
          landingViews: pickAction(r.actions, LANDING),
          checkouts: pickAction(r.actions, CHECKOUT),
          purchases: pickAction(r.actions, PURCHASE),
          revenue: pickAction(r.action_values, PURCHASE),
        }));
    },
  };
}
