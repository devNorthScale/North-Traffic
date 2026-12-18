#!/usr/bin/env bash
# Atualiza o painel depois de copiar os arquivos novos para /opt/painel-trafego. Rode como root:
#   bash /opt/painel-trafego/deploy/update.sh
# Faz backup do banco antes, reinstala as dependências e reinicia o serviço.
set -euo pipefail

APP_DIR=/opt/painel-trafego
[ "$(id -u)" = 0 ] || { echo "Rode como root."; exit 1; }
[ -f "$APP_DIR/.env" ] || { echo "Não achei $APP_DIR/.env. Na primeira vez use o install.sh."; exit 1; }

/usr/local/bin/painel-trafego-backup
(cd "$APP_DIR" && npm install --omit=dev --no-audit --no-fund)
chown -R painel:painel "$APP_DIR"
chmod 600 "$APP_DIR/.env"
install -m 644 "$APP_DIR/deploy/painel-trafego.service" /etc/systemd/system/painel-trafego.service
install -m 755 "$APP_DIR/deploy/backup.sh" /usr/local/bin/painel-trafego-backup
systemctl daemon-reload
systemctl restart painel-trafego

sleep 2
PORT="$(grep -E '^PORT=' "$APP_DIR/.env" | cut -d= -f2)"
if curl -fsS "http://127.0.0.1:${PORT:-4330}/health" >/dev/null; then
  echo "Atualizado. O painel está respondendo."
else
  echo "O painel não respondeu depois da atualização. Veja:  journalctl -u painel-trafego -n 50 --no-pager"
  exit 1
fi
