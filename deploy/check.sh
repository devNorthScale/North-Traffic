#!/usr/bin/env bash
# Só olha, não muda nada. Mostra o que é preciso saber sobre esta VPS antes de instalar o Painel de Tráfego.
# Não mostra senha, token nem conteúdo de .env.
#   bash /opt/painel-trafego/deploy/check.sh painel.seudominio.com
set -u

DOMAIN="${1:-}"
PORT=4330
title() { printf '\n-- %s\n' "$1"; }
# Programa que escuta numa porta TCP (vazio se ninguém escuta).
owner_of() { ss -ltnpH 2>/dev/null | awk -v p="$1" '{ n = split($4, a, ":"); if (a[n] == p) print $0 }' | grep -o '(("[^"]*"' | tr -d '("' | sort -u | paste -sd, -; }

title "Sistema"
( . /etc/os-release 2>/dev/null && echo "${PRETTY_NAME:-desconhecido}" ) || uname -a
echo "usuário: $(id -un)"
free -m 2>/dev/null | awk 'NR == 2 { print "memória disponível: " $7 " MB de " $2 " MB" }'
df -h / 2>/dev/null | awk 'NR == 2 { print "disco livre: " $4 " de " $2 }'

title "Node (o painel precisa do 24 ou mais novo)"
if command -v node >/dev/null 2>&1; then node -v; else echo "não instalado: o instalador coloca o 24"; fi

title "Quem atende as portas"
WEB80="$(owner_of 80)"
WEB443="$(owner_of 443)"
APP="$(owner_of "$PORT")"
echo "80   (HTTP):   ${WEB80:-ninguém}"
echo "443  (HTTPS):  ${WEB443:-ninguém}"
echo "$PORT (painel): ${APP:-livre}"
echo "SSH: $(ss -ltnpH 2>/dev/null | grep '"sshd"' | awk '{ n = split($4, a, ":"); print a[n] }' | sort -u | paste -sd, -)"

title "Caddy"
CADDY_ACTIVE="$(systemctl is-active caddy 2>/dev/null || true)"
if command -v caddy >/dev/null 2>&1; then
  echo "instalado, serviço: ${CADDY_ACTIVE:-desconhecido}"
  if [ -f /etc/caddy/Caddyfile ]; then
    echo "sites no /etc/caddy/Caddyfile:"
    grep -E '^[^#[:space:]][^{]*\{' /etc/caddy/Caddyfile | sed 's/[[:space:]]*{.*//; s/^/  /' || true
  fi
else
  echo "não instalado"
fi

title "Docker"
if command -v docker >/dev/null 2>&1; then
  docker ps --format '{{.Names}}  |  {{.Image}}  |  {{.Ports}}' 2>/dev/null || echo "instalado, mas não consegui listar"
else
  echo "não instalado"
fi

title "Firewall (ufw)"
if command -v ufw >/dev/null 2>&1; then ufw status 2>/dev/null | head -n 14; else echo "não instalado"; fi

title "Painel"
if [ -f /opt/painel-trafego/.env ]; then echo "já instalado antes (.env existe; o instalador mantém o .env, o banco e a senha)"; else echo "primeira instalação"; fi
echo "serviço: $(systemctl is-active painel-trafego 2>/dev/null || true)"

title "Endereço"
MY_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{ for (i = 1; i <= NF; i++) if ($i == "src") print $(i + 1) }')"
echo "IP desta VPS: ${MY_IP:-não consegui descobrir}"
DNS_OK=1
if [ -n "$DOMAIN" ]; then
  DNS_IP="$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk '{ print $1; exit }')"
  echo "$DOMAIN aponta para: ${DNS_IP:-nada ainda}"
  [ -n "$DNS_IP" ] && [ "$DNS_IP" = "$MY_IP" ] || DNS_OK=0
else
  echo "(passe o endereço do painel para conferir o DNS: bash check.sh painel.seudominio.com)"
fi

title "RESULTADO"
WEB="$(printf '%s\n%s\n' "$WEB80" "$WEB443" | tr ',' '\n' | sort -u | grep -v '^$' | paste -sd, -)"
if [ -n "$APP" ] && [ ! -f /opt/painel-trafego/.env ]; then
  echo "PARE: a porta $PORT já está em uso por \"$APP\". Mande esta saída antes de instalar."
elif [ -z "$WEB" ] || { [ "$WEB" = "caddy" ] && [ "$CADDY_ACTIVE" = "active" ]; }; then
  echo "HTTPS: pode instalar normalmente (bash /opt/painel-trafego/deploy/install.sh $DOMAIN)."
else
  echo "PARE: as portas 80/443 são de outro programa (\"$WEB\"), não do Caddy do sistema."
  echo "O instalador não mexe nele. Mande esta saída antes de instalar."
fi
if [ -n "$DOMAIN" ] && [ "$DNS_OK" = 0 ]; then
  echo "DNS: $DOMAIN ainda não aponta para esta VPS. Crie o registro A e espere propagar; sem isso o HTTPS não sai."
fi
