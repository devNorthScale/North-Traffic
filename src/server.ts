import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { loadKey } from './crypto.ts';
import { openDb } from './db.ts';
import { seedDemo } from './demo.ts';
import { createMeta } from './meta.ts';
import { ensurePassword } from './service.ts';
import { createSyncer } from './sync.ts';

const cfg = loadConfig();
const db = openDb(cfg.dbFile);
const key = loadKey(cfg.secretKey, cfg.keyFile);
const meta = createMeta(cfg.meta);
const syncer = createSyncer(db, meta, key, cfg.sync);

const generated = ensurePassword(db, cfg.initialPassword);
if (generated) {
  console.log('------------------------------------------------------------');
  console.log(`Senha de entrada do painel: ${generated}`);
  console.log('Anote agora: ela não aparece de novo. Troque em Ajustes.');
  console.log('------------------------------------------------------------');
}

// Dados de exemplo: só quando pedido no .env e ainda não há nenhuma conexão.
if (cfg.demo && !db.prepare('SELECT 1 AS x FROM connections').get()) {
  seedDemo(db, new Date());
  console.log('Dados de exemplo criados (DEMO_DATA=1). Para tirar: Ajustes › Dados de exemplo.');
}

const app = buildApp({ cfg, db, meta, key, syncer });
await app.listen({ host: cfg.host, port: cfg.port });
console.log(`Painel de Tráfego em http://${cfg.host}:${cfg.port}`);

// Busca os números ao iniciar e depois a cada N minutos.
void syncer.run();
setInterval(() => void syncer.run(), cfg.sync.minutes * 60_000);
console.log(`Meta: atualizando as contas marcadas a cada ${cfg.sync.minutes} min.`);

// Quando o limite do Meta interrompe uma busca, o painel espera o horário liberado e continua sozinho de onde parou.
let waiting = false;
setInterval(() => {
  const status = syncer.status();
  if (status.waitUntil) waiting = true;
  else if (waiting && !status.running) {
    waiting = false;
    void syncer.run();
  }
}, 30_000);
