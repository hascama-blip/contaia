#!/bin/sh
# Levanta la copia LOCAL de Radar (Linux / macOS). Requiere Docker con "docker compose".
#   sh deploy/local/iniciar.sh            → compila y arranca
#   sh deploy/local/iniciar.sh detener    → la apaga (los datos quedan en deploy/local/datos)
#   sh deploy/local/iniciar.sh registro   → muestra el registro de la app
set -e
cd "$(dirname "$0")"
C="docker compose -f docker-compose.yml"
case "${1:-}" in
  detener) $C down; exit 0 ;;
  registro) $C logs -f --tail 100 web; exit 0 ;;
esac
command -v docker >/dev/null 2>&1 || { echo "Falta Docker. Instálalo: https://docs.docker.com/get-docker/"; exit 1; }
al_azar() { (openssl rand -hex "$1" 2>/dev/null) || (head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'); }
if [ ! -f .env ]; then
  CLAVE="Radar-$(al_azar 5)"
  sed -e "s|^AUTH_SECRET=.*|AUTH_SECRET=$(al_azar 32)|" \
      -e "s|^VIGILANCIA_KEY=.*|VIGILANCIA_KEY=$(al_azar 32)|" \
      -e "s|^SUPREMO_PASSWORD=.*|SUPREMO_PASSWORD=$CLAVE|" .env.ejemplo > .env
  chmod 600 .env
  echo "==> Se creó deploy/local/.env con claves nuevas."
  echo "    Usuario: supremo@radartributaria.com    Contraseña: $CLAVE   (anótala; también está en ese archivo)"
fi
mkdir -p datos
echo "==> Compilando y arrancando (la primera vez tarda de 5 a 15 minutos)…"
$C up -d --build
PUERTO=$(grep -E '^PUERTO_LOCAL=' .env | cut -d= -f2); PUERTO=${PUERTO:-3000}
echo "==> Esperando a que la web responda…"
i=0
until curl -fsS -o /dev/null "http://127.0.0.1:$PUERTO/login" 2>/dev/null; do
  i=$((i + 1)); [ "$i" -gt 60 ] && { echo "No respondió a tiempo. Mira el registro: sh deploy/local/iniciar.sh registro"; exit 1; }
  sleep 3
done
SITIO=$(grep -E '^SITIO_LOCAL=' .env | cut -d= -f2)
echo "==> LISTO.  En esta máquina:  http://localhost:$PUERTO"
[ -n "$SITIO" ] && [ "$SITIO" != "localhost" ] && echo "            Desde la red:     https://$SITIO   (aceptar el aviso del certificado)"
exit 0
