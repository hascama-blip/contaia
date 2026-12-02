# Radar Tributar IA — despliegue local de prueba

Esta carpeta levanta **toda la web** (la misma que corre en producción) en una PC o en un
servidor de la oficina, para probarla sin tocar la web publicada.

## Qué se necesita

- **Docker** con `docker compose` (Windows y Mac: Docker Desktop · Linux: Docker Engine).
- 4 GB de RAM libres y unos 6 GB de disco.
- Internet la primera vez (descarga Node, Chromium y las dependencias). Después, la web
  arranca sin internet; las consultas a SUNAT sí lo necesitan.

## Arrancar (un comando)

Desde la carpeta del proyecto:

| Sistema | Comando |
|---|---|
| Linux / Mac | `sh deploy/local/iniciar.sh` |
| Windows | doble clic en `deploy\local\iniciar.bat` (con Docker Desktop abierto) |

El script:

1. crea `deploy/local/.env` con claves nuevas al azar y **muestra el usuario y la contraseña**
   de la cuenta supremo (también quedan en ese archivo, línea `SUPREMO_PASSWORD`);
2. **compila** la web dentro de Docker (5 a 15 minutos la primera vez);
3. la deja corriendo en **http://localhost:3000**.

Apagar: `sh deploy/local/iniciar.sh detener` (o `iniciar.bat detener`). Ver el registro:
`sh deploy/local/iniciar.sh registro`.

Sin los scripts es lo mismo que:

```
cp deploy/local/.env.ejemplo deploy/local/.env      # y completar AUTH_SECRET, VIGILANCIA_KEY, SUPREMO_PASSWORD
docker compose -f deploy/local/docker-compose.yml up -d --build
```

## Entrar desde otras máquinas de la red

La sesión solo viaja por conexión segura, así que desde otra PC **no** sirve `http://IP:3000`.
Para eso está Caddy, que publica la web con HTTPS y un certificado propio:

1. En `deploy/local/.env` pon la IP (o el nombre) de esta máquina: `SITIO_LOCAL=192.168.1.50`.
2. Vuelve a ejecutar `iniciar.sh` / `iniciar.bat`.
3. Desde la otra PC abre `https://192.168.1.50`. El navegador avisará que el certificado no es
   de confianza (es propio): **Avanzado → Continuar**.

Si el puerto 443 está ocupado, cambia `PUERTO_HTTPS=8443` y entra por `https://192.168.1.50:8443`.

## Dónde quedan los datos

En `deploy/local/datos/` (empresas, archivos subidos, respaldos, registro de accesos). La copia
empieza **vacía**: solo existe la cuenta supremo. Borrar esa carpeta = empezar de cero.

### Probar con una copia de los datos de producción

1. En producción: panel Supremo → **Copia de seguridad** → descargar el ZIP (o copiar `/var/data` del servidor).
2. En la copia local: panel Supremo → **Copia de seguridad** → restaurar ese ZIP.
3. **Reinicia la copia** (`sh deploy/local/iniciar.sh` o `iniciar.bat`). Al restaurar, la sesión se cierra y la
   contraseña del supremo pasa a ser la de producción; al reiniciar vuelve a valer la de `deploy/local/.env`.

Dos advertencias:

- Las credenciales guardadas cifradas (API SIRE, Clave SOL de la vigilancia) **no se podrán leer**
  en la copia, porque se cifran con la `VIGILANCIA_KEY` de producción. Es lo correcto para una
  prueba: se vuelven a escribir a mano si se necesitan. No copies esa llave a una PC de pruebas.
- Deja `NOCTURNA_DESACTIVADA=1` y sin `TELEGRAM_BOT_TOKEN` / `RESEND_API_KEY`: así la copia **no**
  vigila buzones ni envía avisos a los clientes por duplicado.

## Qué funciona en local y qué no

| Funciona igual | Necesita internet | No aplica en local |
|---|---|---|
| Ingreso, empresas, dashboard, informes, PDF | Consulta RUC real (`SUNAT_PROVIDER=decolecta` + `DECOLECTA_TOKEN`) | Pagos en línea (la pasarela llama a una dirección pública) |
| Todos los utilitarios con archivos (conciliaciones, análisis RTP, cruces, Excel) | SIRE, buzón, ITF, descarga masiva, Caja virtual | Avisos por Telegram y correo |
| Empresas de simulación (Supremo → Modo simulación): prueban todos los módulos sin SUNAT | Lectura de vouchers escaneados (la primera vez descarga el lector de texto) | Webhook del RTT |
| Crear trabajadores desde **Equipo** | | Registro de cuentas nuevas y «Olvidé mi contraseña» (necesitan enviar un código por correo) |

Con `SUNAT_PROVIDER=mock` (valor por defecto de la copia) la consulta RUC da datos simulados,
para probar sin token.

## Actualizar la copia

```
git pull
sh deploy/local/iniciar.sh        # vuelve a compilar y reinicia; los datos no se tocan
```

## Sin Docker (usando la web ya compilada)

El paquete ZIP "compilado" trae la carpeta `.next` lista. En una máquina con **Node 22**:

```
npm ci --omit=dev                                  # dependencias de producción
cp deploy/local/.env.ejemplo .env.local            # completar las tres claves; agregar DATA_DIR=./datos-local
                                                   # y dejar APP_URL=http://localhost:3000 (el puerto en que corre)
npm start                                          # http://localhost:3000
```

En Linux, los módulos que usan navegador (buzón, informes en PDF, Caja virtual) y la lectura de
vouchers necesitan además las librerías que instala el `Dockerfile` (Chromium y `poppler-utils`);
en Windows esos módulos pueden no funcionar: por eso se recomienda Docker. Si se cambia el
código hay que volver a compilar: `npm ci && npm run build`.

## Problemas frecuentes

| Síntoma | Causa y solución |
|---|---|
| Ingreso y vuelve al login | Se entró por `http://IP:3000` desde otra PC. Usar `https://IP` (ver arriba) o `http://localhost:3000` en la misma máquina. |
| "port is already allocated" | El puerto 3000 o el 443 está ocupado: cambiar `PUERTO_LOCAL` / `PUERTO_HTTPS` en `.env`. |
| No sé la contraseña del supremo | Está en `deploy/local/.env` (`SUPREMO_PASSWORD`). Al cambiarla ahí y reiniciar, se actualiza. |
| La compilación se queda sin memoria | Dar al menos 4 GB a Docker Desktop (Settings → Resources). |
| El informe en PDF sale en blanco | Falta `APP_URL=http://localhost:3000` en `deploy/local/.env` (ya viene así en `.env.ejemplo`). Corregir y volver a ejecutar el script. |
| No llega el código al registrar una cuenta | La copia no envía correos. Crear las cuentas desde el supremo: menú **Equipo** → agregar trabajador (queda activa al instante). |
| Las consultas a SUNAT fallan | Revisar internet de la máquina; algunas redes de oficina bloquean a SUNAT o exigen proxy. |
