#!/usr/bin/env bash
# Cópia consistente do banco, feita com o painel no ar. Guarda os últimos 14 dias.
# Os tokens do Meta ficam cifrados dentro do banco; a chave (SECRET_KEY) está no .env e NÃO entra nesta cópia.
# Estas cópias ficam na própria VPS: falta enviar para fora dela.
set -euo pipefail

DB=/opt/painel-trafego/data/painel.db
DEST=/var/backups/painel-trafego
[ -f "$DB" ] || { echo "Banco ainda não existe: $DB"; exit 0; }

mkdir -p "$DEST"
chmod 700 "$DEST"
FILE="$DEST/painel-$(date +%F-%H%M).db"
sqlite3 "$DB" ".backup '$FILE'"
gzip -f "$FILE"
find "$DEST" -name 'painel-*.db.gz' -mtime +14 -delete
echo "Backup salvo em $FILE.gz"
