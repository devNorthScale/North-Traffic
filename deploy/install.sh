#!/usr/bin/env bash
# Instala o Painel de Tráfego numa VPS Ubuntu. Rode como root, com o projeto já em /opt/painel-trafego:
#   bash /opt/painel-trafego/deploy/install.sh painel.seudominio.com
# Pode rodar de novo sem estragar nada: o .env, o banco e a senha existentes são mantidos.
# Convive com outros sites na mesma VPS: só ACRESCENTA um bloco ao Caddyfile e não liga nem desliga o firewall.
# Antes de instalar, rode o check.sh (só olha) e confira o RESULTADO.
#   --sem-proxy   instala o painel e o serviço, mas não toca no Caddy (para quando outro programa cuida do HTTPS).
set -euo pipefail

DOMAIN=""
PROXY=1
for arg in "$@"; do
  case "$arg" in
    --sem-proxy) PROXY=0 ;;
    -*) echo "Opção desconhecida: $arg"; exit 1 ;;
    *) DOMAIN="$arg" ;;
  esac
done
APP_DIR=/opt/painel-trafego
PORT=4330
CADDYFILE=/etc/caddy/Caddyfile

[ "$(id -u)" = 0 ] || { echo "Rode como root."; exit 1; }
[ -n "$DOMAIN" ] || { echo "Uso: bash install.sh <dominio>   (ex.: painel.seudominio.com)"; exit 1; }
case "$DOMAIN" in
  *[!a-zA-Z0-9.-]* | .* | *. | *..*) echo "Endereço inválido: $DOMAIN. Use só o nome, sem https:// nem barra (ex.: painel.seudominio.com)."; exit 1 ;;
  *.*) ;;
  *) echo "Endereço inválido: $DOMAIN (ex.: painel.seudominio.com)."; exit 1 ;;
esac
[ -f "$APP_DIR/package.json" ] || { echo "Copie o projeto para $APP_DIR antes de rodar."; exit 1; }

# Programa que escuta numa porta TCP (vazio se ninguém escuta).
owner_of() { ss -ltnpH 2>/dev/null | awk -v p="$1" '{ n = split($4, a, ":"); if (a[n] == p) print $0 }' | grep -o '(("[^"]*"' | tr -d '("' | sort -u | paste -sd, - || true; }

# Nada é alterado antes destas duas conferências.
APP_OWNER="$(owner_of "$PORT")"
if [ -n "$APP_OWNER" ] && [ ! -f "$APP_DIR/.env" ]; then
  echo "A porta $PORT já está em uso por \"$APP_OWNER\". Nada foi alterado. Pare aqui e avise."
  exit 1
fi
if [ "$PROXY" = 1 ]; then
  WEB_OWNER="$(printf '%s\n%s\n' "$(owner_of 80)" "$(owner_of 443)" | tr ',' '\n' | sort -u | grep -v '^$' | paste -sd, - || true)"
  if [ -n "$WEB_OWNER" ] && { [ "$WEB_OWNER" != "caddy" ] || [ "$(systemctl is-active caddy 2>/dev/null || true)" != "active" ]; }; then
    echo "As portas 80/443 desta VPS são de outro programa (\"$WEB_OWNER\"), não do Caddy do sistema."
    echo "Para não derrubar o que já está no ar, nada foi alterado. Pare aqui e avise."
    exit 1
  fi
fi

echo "== 1/7 Pacotes e firewall"
apt-get update -y
apt-get install -y curl sqlite3 openssl
# O painel só escuta em 127.0.0.1, então não precisa de porta nova. O firewall fica como está:
# se já estiver ligado, garante HTTP e HTTPS; se estiver desligado, não é ligado aqui (poderia cortar outro serviço ou o SSH).
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
  ufw allow 80/tcp
  ufw allow 443/tcp
else
  echo "Firewall (ufw) desligado ou ausente: mantido como está."
fi

echo "== 2/7 Node 24"
node_major() { command -v node >/dev/null 2>&1 && node -p 'process.versions.node.split(".")[0]' || echo 0; }
if [ "$(node_major)" -lt 24 ]; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi
[ "$(node_major)" -ge 24 ] || { echo "O Node instalado é $(node -v 2>/dev/null || echo nenhum); o painel precisa do 24 ou mais novo. Pare aqui e avise."; exit 1; }

echo "== 3/7 Usuário do serviço e dependências"
id painel >/dev/null 2>&1 || useradd --system --home-dir "$APP_DIR" --shell /usr/sbin/nologin painel
mkdir -p "$APP_DIR/data"
(cd "$APP_DIR" && npm install --omit=dev --no-audit --no-fund)

echo "== 4/7 Configuração (.env)"
NEW_PASSWORD=""
if [ -f "$APP_DIR/.env" ]; then
  echo "Já existe um .env; mantido como está."
else
  NEW_PASSWORD="$(openssl rand -hex 8)"
  cat > "$APP_DIR/.env" <<ENVEOF
PORT=$PORT
HOST=127.0.0.1
DB_FILE=data/painel.db
COOKIE_SECURE=1
TRUST_PROXY=1
INITIAL_PASSWORD=$NEW_PASSWORD
SECRET_KEY=$(openssl rand -hex 32)
DEMO_DATA=0
META_API_VERSION=v24.0
META_APP_ID=
META_APP_SECRET=
META_LOGIN_CONFIG_ID=
PUBLIC_URL=https://$DOMAIN
SYNC_MINUTES=30
SYNC_BACKFILL_DAYS=60
SYNC_REFRESH_DAYS=8
SYNC_MIN_GAP_MINUTES=10
ENVEOF
fi
chown -R painel:painel "$APP_DIR"
chmod 600 "$APP_DIR/.env"
chmod 700 "$APP_DIR/data"

echo "== 5/7 Serviço (sobe sozinho e reinicia se cair)"
install -m 644 "$APP_DIR/deploy/painel-trafego.service" /etc/systemd/system/painel-trafego.service
systemctl daemon-reload
systemctl enable painel-trafego
systemctl restart painel-trafego

echo "== 6/7 HTTPS com Caddy"
if [ "$PROXY" = 0 ]; then
  echo "Pulado (--sem-proxy): o Caddy não foi tocado."
else
command -v caddy >/dev/null 2>&1 || apt-get install -y caddy
mkdir -p "$(dirname "$CADDYFILE")"
touch "$CADDYFILE"
if grep -qF "$DOMAIN" "$CADDYFILE"; then
  echo "O Caddyfile já tem $DOMAIN; mantido como está."
else
  BACKUP="$CADDYFILE.antes-do-painel-$(date +%F-%H%M%S)"
  cp "$CADDYFILE" "$BACKUP"
  { echo; sed "s/__DOMAIN__/$DOMAIN/g; s/__PORT__/$PORT/" "$APP_DIR/deploy/Caddyfile"; } >> "$CADDYFILE"
  if caddy validate --config "$CADDYFILE" --adapter caddyfile >/dev/null 2>&1; then
    echo "Bloco de $DOMAIN acrescentado. Cópia do arquivo anterior: $BACKUP"
  else
    cp "$BACKUP" "$CADDYFILE"
    echo "O Caddyfile ficou inválido com o bloco novo; voltei o arquivo anterior. Nada mudou nos outros sites. Pare aqui e avise."
    exit 1
  fi
fi
systemctl enable caddy
systemctl reload caddy || systemctl restart caddy
fi

echo "== 7/7 Backup diário do banco (03h25, guarda 14 dias em /var/backups/painel-trafego)"
install -m 755 "$APP_DIR/deploy/backup.sh" /usr/local/bin/painel-trafego-backup
echo '25 3 * * * root /usr/local/bin/painel-trafego-backup' > /etc/cron.d/painel-trafego-backup

sleep 2
if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null; then
  # A senha inicial só serve para a primeira subida; depois de gravada no banco, sai do .env.
  sed -i 's/^INITIAL_PASSWORD=.*/INITIAL_PASSWORD=/' "$APP_DIR/.env"
  echo
  echo "Pronto. O painel responde na VPS."
  if [ "$PROXY" = 1 ]; then
    echo "Endereço: https://$DOMAIN  (o certificado sai sozinho quando o DNS do domínio apontar para esta VPS)"
  else
    echo "Falta o HTTPS: aponte https://$DOMAIN para 127.0.0.1:$PORT no programa que atende as portas 80/443."
  fi
  if [ -n "$NEW_PASSWORD" ]; then
    echo "Senha de entrada: $NEW_PASSWORD"
    echo "Anote agora: ela não aparece de novo. Troque em Ajustes > Senha do painel."
  else
    echo "A senha de entrada continua a mesma. Esqueceu?  cd $APP_DIR && sudo -u painel npm run senha -- --gerar"
  fi
else
  echo "O painel não respondeu. Veja o motivo com:  journalctl -u painel-trafego -n 50 --no-pager"
  exit 1
fi
