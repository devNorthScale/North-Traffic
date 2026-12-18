import { loadConfig } from './config.ts';
import { loadKey, randomPassword } from './crypto.ts';
import { openDb } from './db.ts';
import { createMeta } from './meta.ts';
import { UserError, listConnections, setPassword } from './service.ts';
import { createSyncer } from './sync.ts';

/**
 * Comandos de manutenção:
 *   npm run senha -- <nova senha>     troca a senha de entrada (derruba as sessões abertas)
 *   npm run senha -- --gerar          cria uma senha aleatória e mostra uma vez
 *   npm run sync                      busca os números do Meta agora e mostra a situação de cada conta
 */
const [command, arg] = process.argv.slice(2);
const cfg = loadConfig();
const db = openDb(cfg.dbFile);

try {
  if (command === 'senha') {
    const password = arg === '--gerar' ? randomPassword() : arg;
    if (!password) throw new UserError('Uso: npm run senha -- <nova senha>   ou   npm run senha -- --gerar');
    setPassword(db, password);
    console.log(arg === '--gerar' ? `Senha nova do painel: ${password}` : 'Senha trocada.');
  } else if (command === 'sync') {
    const syncer = createSyncer(db, createMeta(cfg.meta), loadKey(cfg.secretKey, cfg.keyFile), cfg.sync);
    await syncer.run();
    for (const c of listConnections(db)) {
      for (const a of c.accounts.filter((x) => x.selected)) {
        console.log(`${a.lastSyncError ? 'ERRO' : 'ok  '}  ${a.name} (${a.id})${a.lastSyncError ? ` — ${a.lastSyncError}` : ''}`);
      }
    }
  } else {
    console.log('Comandos: senha, sync. Veja o README.');
    process.exitCode = 1;
  }
} catch (err) {
  console.error(err instanceof UserError ? err.message : err);
  process.exitCode = 1;
}
