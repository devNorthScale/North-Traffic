-- Banco do Painel de Tráfego. Banco novo nasce deste arquivo; mudanças em bancos já criados ficam em MIGRATIONS (db.ts).

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- O login é único (uma senha para a equipe). Guardamos só o resumo do token de sessão.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- Uma conexão = um token do Meta (ou os dados de exemplo). O token fica cifrado; a tela só vê os últimos caracteres.
CREATE TABLE IF NOT EXISTS connections (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('meta', 'demo')),
  label      TEXT NOT NULL,
  token_enc  TEXT,
  token_hint TEXT,
  owner_name TEXT,
  owner_id   TEXT,                           -- id do usuário do Meta dono do token; evita conexão repetida
  source     TEXT NOT NULL DEFAULT 'token',  -- 'token' (colado) ou 'login' (Entrar com Facebook)
  token_expires_at TEXT,                     -- só para 'login': quando o acesso vence
  status     TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error')),
  last_error TEXT,
  created_at TEXT NOT NULL,
  checked_at TEXT
);

-- Contas de anúncio que cada conexão enxerga. Só as marcadas (selected = 1) são sincronizadas e aparecem no painel.
CREATE TABLE IF NOT EXISTS ad_accounts (
  id              TEXT PRIMARY KEY,            -- "act_123..."
  connection_id   INTEGER NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  name            TEXT NOT NULL,
  currency        TEXT NOT NULL,
  timezone        TEXT NOT NULL,
  status          INTEGER NOT NULL DEFAULT 1,  -- account_status do Meta (1 = ativa)
  selected        INTEGER NOT NULL DEFAULT 0,
  synced_from     TEXT,                        -- primeiro dia já carregado
  last_sync_at    TEXT,
  last_sync_error TEXT
);

-- Anúncios, com os nomes de campanha e conjunto e a página para onde o anúncio manda.
CREATE TABLE IF NOT EXISTS ads (
  ad_id           TEXT PRIMARY KEY,
  account_id      TEXT NOT NULL REFERENCES ad_accounts(id) ON DELETE CASCADE,
  campaign_id     TEXT NOT NULL,
  campaign_name   TEXT NOT NULL,
  adset_id        TEXT NOT NULL,
  adset_name      TEXT NOT NULL,
  name            TEXT NOT NULL,
  status          TEXT,                        -- effective_status do Meta
  destination_url TEXT,
  page_key        TEXT,                        -- domínio + caminho, sem parâmetros: identifica a página
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ads_account ON ads(account_id);

-- Números por anúncio e por dia (dia no fuso da conta, valores na moeda da conta).
CREATE TABLE IF NOT EXISTS insights (
  account_id    TEXT NOT NULL REFERENCES ad_accounts(id) ON DELETE CASCADE,
  ad_id         TEXT NOT NULL,
  date          TEXT NOT NULL,
  spend         REAL NOT NULL DEFAULT 0,
  impressions   INTEGER NOT NULL DEFAULT 0,
  clicks        INTEGER NOT NULL DEFAULT 0,
  link_clicks   INTEGER NOT NULL DEFAULT 0,
  landing_views INTEGER NOT NULL DEFAULT 0,
  checkouts     REAL NOT NULL DEFAULT 0,
  purchases     REAL NOT NULL DEFAULT 0,
  revenue       REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (ad_id, date)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS insights_account_date ON insights(account_id, date);
