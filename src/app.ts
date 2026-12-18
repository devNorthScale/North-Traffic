import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Fastify from 'fastify';
import type { FastifyRequest } from 'fastify';
import { ROOT } from './config.ts';
import type { Config } from './config.ts';
import { newToken, sha256, unseal } from './crypto.ts';
import { todayIn } from './dates.ts';
import type { Db } from './db.ts';
import { removeDemo, seedDemo } from './demo.ts';
import { explain } from './meta.ts';
import type { MetaClient } from './meta.ts';
import {
  UserError,
  addConnection,
  changePassword,
  connectWithLogin,
  listConnections,
  login,
  logout,
  overview,
  refreshConnection,
  removeConnection,
  replaceToken,
  report,
  sealedTokenOf,
  sessionValid,
  setAccountSelected,
} from './service.ts';
import type { ReportQuery } from './service.ts';
import type { Syncer } from './sync.ts';

const COOKIE = 'pt_session';
const WEB = resolve(ROOT, 'web');
const PAGES: Record<string, [file: string, type: string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};
// As fontes vêm do Google Fonts; sem internet para lá, a tela usa as fontes do sistema.
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
  "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

/** Quanto tempo a pessoa tem para autorizar na tela do Facebook depois de clicar em "Entrar com Facebook". */
const META_LOGIN_MS = 10 * 60 * 1000;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX = 10;
/** Fuso usado para "hoje" quando a tela não manda o período. */
const DEFAULT_TZ = 'America/Sao_Paulo';

export interface Deps {
  cfg: Config;
  db: Db;
  meta: MetaClient;
  key: Buffer;
  syncer: Syncer;
  clock?: () => Date;
}

export function buildApp({ cfg, db, meta, key, syncer, clock = () => new Date() }: Deps) {
  const app = Fastify({ bodyLimit: 64 * 1024, trustProxy: cfg.trustProxy });
  const attempts = new Map<string, number[]>();
  /** Pedidos de "Entrar com Facebook" em andamento: só quem começou (mesma sessão) consegue concluir. */
  const metaLogins = new Map<string, { session: string; connection: number | null; expires: number }>();
  const metaLoginOn = !!(cfg.meta.appId && cfg.meta.appSecret);
  /** Endereço de retorno. Tem de ser idêntico ao cadastrado no aplicativo do Meta. */
  const redirectUri = (req: FastifyRequest) => `${cfg.publicUrl || `${req.protocol}://${req.headers.host}`}/api/meta/callback`;

  const tokenOf = (req: FastifyRequest) => {
    for (const part of (req.headers.cookie ?? '').split(';')) {
      const [name, ...rest] = part.trim().split('=');
      if (name === COOKIE) return rest.join('=');
    }
    return undefined;
  };
  const cookie = (value: string, expires: Date) =>
    `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Expires=${expires.toUTCString()}${cfg.cookieSecure ? '; Secure' : ''}`;
  const body = <T>(req: FastifyRequest) => (req.body && typeof req.body === 'object' ? req.body : {}) as T;
  const idOf = (req: FastifyRequest) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isInteger(id) || id < 1) throw new UserError('Conexão não encontrada.', 404);
    return id;
  };

  app.addHook('onRequest', async (req, reply) => {
    reply.header('Content-Security-Policy', CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    if (!req.url.startsWith('/api/')) return;
    reply.header('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      // Escritas só valem vindas da própria tela: outro site não consegue enviar este header nem esta origem.
      const origin = req.headers.origin;
      if (origin) {
        let host = '';
        try {
          host = new URL(origin).host;
        } catch {}
        if (host !== req.headers.host) return reply.code(403).send({ error: 'Requisição não permitida.' });
      }
      if (req.headers['x-app'] !== '1') return reply.code(403).send({ error: 'Requisição não permitida.' });
    }
    // Tudo em /api exige sessão, menos entrar e conferir a sessão. O retorno do Facebook confere a sessão por conta
    // própria, para mandar a pessoa à tela de entrada em vez de mostrar um erro cru.
    const open = req.url === '/api/login' || req.url === '/api/session' || req.url.startsWith('/api/meta/callback');
    if (!open && !sessionValid(db, tokenOf(req), clock())) return reply.code(401).send({ error: 'Entre com a senha do painel.' });
  });

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof UserError) return reply.code(err.status).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: 'A requisição não pôde ser processada.' });
    console.error(err);
    return reply.code(500).send({ error: 'Algo deu errado. Tente de novo.' });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'Não encontrado.' }));

  // ---------- Tela ----------

  for (const [url, [file, type]] of Object.entries(PAGES)) {
    // O ícone pode ficar em cache; tela, script e estilo são conferidos a cada visita para a atualização valer na hora.
    const cache = url === '/icon.svg' ? 'public, max-age=86400' : 'no-cache';
    app.get(url, (_req, reply) => reply.header('Cache-Control', cache).type(type).send(readFileSync(resolve(WEB, file))));
  }
  // Usado pelos scripts de instalação para saber se o serviço subiu.
  app.get('/health', () => ({ ok: true }));

  // ---------- Sessão ----------

  app.post('/api/login', (req, reply) => {
    const now = clock();
    const recent = (attempts.get(req.ip) ?? []).filter((t) => now.getTime() - t < LOGIN_WINDOW_MS);
    if (recent.length >= LOGIN_MAX) {
      attempts.set(req.ip, recent);
      throw new UserError('Muitas tentativas. Espere alguns minutos e tente de novo.', 429);
    }
    try {
      const session = login(db, body<{ password?: unknown }>(req).password, now);
      attempts.delete(req.ip);
      reply.header('Set-Cookie', cookie(session.token, session.expires));
      return { ok: true };
    } catch (err) {
      attempts.set(req.ip, [...recent, now.getTime()]);
      throw err;
    }
  });

  app.post('/api/logout', (req, reply) => {
    logout(db, tokenOf(req));
    reply.header('Set-Cookie', cookie('', new Date(0)));
    return { ok: true };
  });

  app.get('/api/session', (req) => ({ signedIn: sessionValid(db, tokenOf(req), clock()) }));

  app.post('/api/password', (req, reply) => {
    const { current, next } = body<{ current?: unknown; next?: unknown }>(req);
    changePassword(db, current, next);
    // A troca derruba todas as sessões, inclusive esta: a tela volta para o login.
    reply.header('Set-Cookie', cookie('', new Date(0)));
    return { ok: true };
  });

  // ---------- Painel ----------

  app.get('/api/overview', () => ({ ...overview(db, clock()), sync: syncer.status(), syncMinutes: cfg.sync.minutes }));

  app.get('/api/report', (req) => report(db, req.query as ReportQuery, todayIn(DEFAULT_TZ, clock())));

  app.post('/api/sync', () => {
    // Clicar várias vezes não vira consulta repetida no Meta: se não há conta para buscar agora, só explica o motivo.
    const due = syncer.due();
    if (!syncer.status().running && due.accounts > 0 && due.due === 0) {
      const limit = !!due.waitUntil;
      return { sync: syncer.status(), skipped: limit ? 'limit' : 'fresh', until: limit ? due.waitUntil : due.nextAt, gapMinutes: cfg.sync.minGapMinutes };
    }
    void syncer.run();
    return { sync: syncer.status() };
  });

  // ---------- Ajustes ----------

  app.get('/api/connections', (req) => ({
    connections: listConnections(db),
    sync: syncer.status(),
    backfillDays: cfg.sync.backfillDays,
    metaLogin: metaLoginOn,
    metaRedirect: redirectUri(req),
  }));

  // ---------- Entrar com Facebook ----------

  app.get('/api/meta/login', (req, reply) => {
    if (!metaLoginOn) throw new UserError('O botão "Entrar com Facebook" não está ativado neste servidor. Use o token.', 400);
    const now = clock().getTime();
    for (const [state, pending] of metaLogins) if (pending.expires < now) metaLogins.delete(state);
    const connection = Number((req.query as { connection?: string }).connection);
    const state = newToken();
    metaLogins.set(state, {
      session: sha256(tokenOf(req) ?? ''),
      connection: Number.isInteger(connection) && connection > 0 ? connection : null,
      expires: now + META_LOGIN_MS,
    });
    return reply.redirect(meta.loginUrl(state, redirectUri(req)));
  });

  app.get('/api/meta/callback', async (req, reply) => {
    const q = req.query as { code?: string; state?: string; error?: string };
    const back = (result: 'ok' | 'cancelado' | 'erro', message?: string) =>
      reply.redirect(`/#/ajustes?meta=${result}${message ? `&msg=${encodeURIComponent(message)}` : ''}`);
    if (!sessionValid(db, tokenOf(req), clock())) return reply.redirect('/');

    const pending = typeof q.state === 'string' ? metaLogins.get(q.state) : undefined;
    if (typeof q.state === 'string') metaLogins.delete(q.state);
    if (!pending || pending.expires < clock().getTime() || pending.session !== sha256(tokenOf(req) ?? '')) {
      return back('erro', 'O pedido de conexão expirou ou não começou nesta tela. Clique em "Entrar com Facebook" de novo.');
    }
    if (q.error || typeof q.code !== 'string' || !q.code) return back('cancelado');

    try {
      const short = await meta.exchangeCode(q.code, redirectUri(req));
      // O token que chega dura cerca de 1 hora; a troca abaixo leva para cerca de 60 dias.
      let token = short;
      try {
        token = await meta.extendToken(short.token);
      } catch (err) {
        console.error(`Meta: não foi possível estender o acesso (${explain(err)}). Seguindo com o token curto.`);
      }
      await connectWithLogin(db, meta, key, { token: token.token, expiresIn: token.expiresIn, connectionId: pending.connection }, clock());
      void syncer.run();
      return back('ok');
    } catch (err) {
      if (!(err instanceof UserError)) console.error('Meta: retorno do "Entrar com Facebook" falhou:', explain(err));
      return back('erro', err instanceof UserError ? err.message : explain(err));
    }
  });

  app.post('/api/connections', async (req) => {
    const id = await addConnection(db, meta, key, body<{ label?: unknown; token?: unknown }>(req), clock());
    return { id, connections: listConnections(db) };
  });

  app.post('/api/connections/:id/token', async (req) => {
    await replaceToken(db, meta, key, idOf(req), body<{ token?: unknown }>(req).token, clock());
    return { connections: listConnections(db) };
  });

  app.post('/api/connections/:id/refresh', async (req) => {
    const id = idOf(req);
    let token: string;
    try {
      token = unseal(key, sealedTokenOf(db, id));
    } catch (err) {
      if (err instanceof UserError) throw err;
      throw new UserError('Não foi possível abrir o token guardado (a chave do servidor mudou). Cole o token de novo.');
    }
    await refreshConnection(db, meta, token, id, clock());
    return { connections: listConnections(db) };
  });

  app.delete('/api/connections/:id', (req) => {
    removeConnection(db, idOf(req));
    return { connections: listConnections(db) };
  });

  app.put('/api/accounts/:id', (req) => {
    const { selected } = body<{ selected?: unknown }>(req);
    setAccountSelected(db, (req.params as { id: string }).id, selected === true);
    // Conta recém-marcada: busca os números já, sem esperar o próximo horário.
    if (selected === true) void syncer.run();
    return { connections: listConnections(db), sync: syncer.status() };
  });

  app.post('/api/demo', (req) => {
    if (body<{ on?: unknown }>(req).on === true) seedDemo(db, clock());
    else removeDemo(db);
    return { connections: listConnections(db) };
  });

  return app;
}
