#!/usr/bin/env bash
# Instala o servidor do E-System Remote Access numa VM Ubuntu (Oracle Cloud).
# Uso, dentro da VM:
#   curl -fsSL https://raw.githubusercontent.com/patrickptkk9-hub/E-System-Remote-Access/main/server/instalar.sh | sudo bash
set -euo pipefail

REPO_RAW="https://raw.githubusercontent.com/patrickptkk9-hub/E-System-Remote-Access/main/server"
DIR=/opt/esystem-server
PORT=21200
TURN_MIN=50000
TURN_MAX=50100

if [ "$(id -u)" != 0 ]; then echo "Rode com sudo."; exit 1; fi

echo "==> Instalando programas"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl ca-certificates coturn iptables-persistent
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 18 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi

echo "==> Baixando o servidor"
mkdir -p "$DIR/data"
curl -fsSL "$REPO_RAW/server.js" -o "$DIR/server.js"
curl -fsSL "$REPO_RAW/package.json" -o "$DIR/package.json"
cd "$DIR" && npm install --omit=dev --no-audit --no-fund

PUBLIC_IP=$(curl -fsS https://api.ipify.org || hostname -I | awk '{print $1}')
PRIVATE_IP=$(hostname -I | awk '{print $1}')

if [ -f "$DIR/turn.env" ]; then
  . "$DIR/turn.env"
else
  TURN_PASS=$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 20)
  echo "TURN_PASS=$TURN_PASS" > "$DIR/turn.env"
fi

echo "==> Configurando o TURN (para quando a conexão direta não funcionar)"
cat > /etc/turnserver.conf <<EOF
listening-port=3478
external-ip=$PUBLIC_IP/$PRIVATE_IP
min-port=$TURN_MIN
max-port=$TURN_MAX
realm=esystem
lt-cred-mech
user=esystem:$TURN_PASS
fingerprint
no-cli
no-tls
no-dtls
EOF
sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn || true
systemctl enable coturn
systemctl restart coturn

echo "==> Criando o serviço"
cat > /etc/systemd/system/esystem-server.service <<EOF
[Unit]
Description=E-System Remote Access - servidor
After=network.target

[Service]
WorkingDirectory=$DIR
Environment=PORT=$PORT
Environment=DATA_DIR=$DIR/data
Environment=TURN_URL=turn:$PUBLIC_IP:3478?transport=udp,turn:$PUBLIC_IP:3478?transport=tcp
Environment=TURN_USER=esystem
Environment=TURN_PASS=$TURN_PASS
ExecStart=$(command -v node) $DIR/server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable esystem-server
systemctl restart esystem-server

echo "==> Liberando as portas no firewall da VM"
add_rule() { iptables -C INPUT "$@" 2>/dev/null || iptables -I INPUT 1 "$@"; }
add_rule -p tcp --dport $PORT -j ACCEPT
add_rule -p tcp --dport 3478 -j ACCEPT
add_rule -p udp --dport 3478 -j ACCEPT
add_rule -p udp --dport $TURN_MIN:$TURN_MAX -j ACCEPT
netfilter-persistent save

sleep 1
echo
echo "============================================================"
echo " Servidor instalado."
echo " Endereço para o app:  $PUBLIC_IP"
echo
echo " Falta só liberar as portas no painel da Oracle Cloud:"
echo "  Rede > Redes virtuais na nuvem > sua VCN > Lista de segurança"
echo "  > Adicionar regras de entrada (Origem 0.0.0.0/0):"
echo "    TCP  $PORT"
echo "    TCP  3478"
echo "    UDP  3478"
echo "    UDP  $TURN_MIN-$TURN_MAX"
echo
echo " Teste no navegador: http://$PUBLIC_IP:$PORT"
echo "============================================================"
