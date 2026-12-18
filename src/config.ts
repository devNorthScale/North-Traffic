import { existsSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const envFile = resolve(ROOT, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

export interface MetaConfig {
  /** Ex.: https://graph.facebook.com/v24.0 */
  baseUrl: string;
  /** Tela de autorização do Facebook. Ex.: https://www.facebook.com/v24.0/dialog/oauth */
  dialogUrl: string;
  /** Aplicativo do Meta usado no botão "Entrar com Facebook". Sem os dois, o botão não aparece. */
  appId: string;
  appSecret: string;
  /** Só para aplicativos que usam "Login do Facebook para Empresas": o ID da configuração criada lá. */
  loginConfigId: string;
}

export interface SyncConfig {
  /** Intervalo entre atualizações automáticas, em minutos. */
  minutes: number;
  /** Primeira carga de uma conta: dias para trás. */
  backfillDays: number;
  /** Cada atualização relê estes últimos dias (o Meta ajusta conversões com atraso). */
  refreshDays: number;
  /** Uma conta já atualizada só é consultada de novo depois destes minutos, mesmo que peçam antes. */
  minGapMinutes: number;
}

export interface Config {
  port: number;
  host: string;
  dbFile: string;
  /** Onde fica a chave dos tokens quando SECRET_KEY não está no .env. */
  keyFile: string;
  secretKey: string;
  cookieSecure: boolean;
  trustProxy: boolean;
  initialPassword: string;
  demo: boolean;
  /** Endereço público do painel (https://painel.dominio.com). Vazio = usa o endereço da própria requisição. */
  publicUrl: string;
  meta: MetaConfig;
  sync: SyncConfig;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dbFile = env.DB_FILE || 'data/painel.db';
  const abs = (p: string) => (isAbsolute(p) ? p : resolve(ROOT, p));
  const raw = (env.META_API_VERSION || 'v24.0').trim();
  const version = /^v\d+\.\d+$/.test(raw) ? raw : 'v24.0';
  const minutes = Math.max(10, Number(env.SYNC_MINUTES) || 30);
  return {
    port: Number(env.PORT) || 4330,
    host: env.HOST || '127.0.0.1',
    dbFile: abs(dbFile),
    keyFile: resolve(dirname(abs(dbFile)), 'secret.key'),
    secretKey: (env.SECRET_KEY || '').trim(),
    cookieSecure: env.COOKIE_SECURE === '1',
    trustProxy: env.TRUST_PROXY === '1',
    initialPassword: env.INITIAL_PASSWORD || '',
    demo: env.DEMO_DATA === '1',
    publicUrl: (env.PUBLIC_URL || '').trim().replace(/\/+$/, ''),
    meta: {
      baseUrl: `https://graph.facebook.com/${version}`,
      dialogUrl: `https://www.facebook.com/${version}/dialog/oauth`,
      appId: (env.META_APP_ID || '').trim(),
      appSecret: (env.META_APP_SECRET || '').trim(),
      loginConfigId: (env.META_LOGIN_CONFIG_ID || '').trim(),
    },
    sync: {
      minutes,
      backfillDays: Math.min(365, Math.max(1, Number(env.SYNC_BACKFILL_DAYS) || 60)),
      refreshDays: Math.min(30, Math.max(1, Number(env.SYNC_REFRESH_DAYS) || 8)),
      // Sempre menor que o intervalo automático, senão a busca de rotina pularia a conta.
      minGapMinutes: Math.min(minutes - 2, Math.max(5, Number(env.SYNC_MIN_GAP_MINUTES) || 10)),
    },
  };
}
