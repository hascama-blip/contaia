# Censo C.C. "Inmaculada Concepción" — prototipo

Prototipo publicado como página privada en Claude (no está en Render).
Estilo y organización por capas copiados de Radar Tributar·IA.

## Capas (igual que Radar)

| Carpeta | Papel | Equivalente en Radar |
|---|---|---|
| `src/config.js` | Galerías, cuotas, listas y regla de 3 incidencias | mapas ajustables (`REGLAS_CUENTA`, `MAPA_CASILLAS`) |
| `src/plano.js` | **Plano real** (generado desde el PDF con `herramientas/calcar_plano.py`) | — |
| `src/lib/types.js` | Forma de cada documento y etiquetas de estados | `src/lib/types.ts` |
| `src/lib/db.js` | **Única puerta a la base.** Nadie más la toca | `src/lib/db.ts` |
| `src/lib/*.js` | Reglas puras: padrón, pagos, incidencias, validación, exportar | `src/lib/*.ts` |
| `src/api/*.js` | Servicios: validan y escriben con `db.js` | `src/app/api/**/route.ts` |
| `src/components/*.js` | Piezas de interfaz (badges, tablas, formularios, paneles) | `src/components/*.tsx` |
| `src/pages/*.js` | Una pantalla por sección | `src/app/**/page.tsx` |
| `src/main.js` | Arranque, rutas (`#padron`, `#ficha-…`) y derivados | `src/app/layout.tsx` |
| `estilos/tokens.css` | Paleta verde (#0B8A30 · #33BE5B · #62DCB9 · #FFE3B3); cajas en verde profundo | `tailwind.config.ts` |
| `estilos/app.css` | `.card .btn .input .badge`… | `globals.css` |

Regla: una pantalla lee datos del contexto y, para escribir, llama a `api/`.
`api/` valida y llama a `lib/db.js`. Para pasar a Radar o a Postgres solo se
reescribe `lib/db.js` (y `lib/archivos.js` para las fotos).

## Plano (real)

`src/plano.js` es el **plano real** del C.C., calcado del *Mapa de riesgo MR-01*
(agosto 2025) con `herramientas/calcar_plano.py`. Trae 396 stands numerados
1001–1405, cada uno con su galería (A–M; M, K y L son las del perímetro) y su
polígono, más el fondo (muros, SS.HH., escaleras), pasajes y calles.
No se edita a mano: si el plano cambia, se vuelve a correr

    pip install pymupdf shapely
    python3 herramientas/calcar_plano.py MAPA_DE_RIESGO.pdf

El código de un stand es su número del plano (`"1091"`); la galería sale del
plano (`galeriaDeCodigo`). `lib/plano.js` da los stands y el color por estado;
`components/Plano.js` dibuja el SVG, la burbuja con "Ver detalle" y el zoom.

## Documentos

Cada asociado guarda `documentos: [{id, nombre, archivo, tipo, tamano, subidoAt}]`.
El nombre visible sale del archivo (`Contrato_compraventa_1091.pdf` →
"Contrato compraventa 1091") y se puede renombrar. Acepta PDF, fotos y texto;
Word/Excel no (se pide guardarlos como PDF).

## Propietarios (ventas y traspasos)

Un propietario anterior **nunca se borra**. "Registrar venta o traspaso" (en
Stands o en la ficha) llama a `api/stands.js → transferirStand`: el dueño que
sale pasa a `stand.historial` (`{asociadoId, nombre, dni, desde, hasta, motivo,
documento, observacion, por, registradoAt}`, con nombre y DNI copiados) y el
nuevo queda en `propietarioId` desde `propietarioDesde`. Si el anterior se
queda sin stands, su ficha pasa a "Transferido" (sigue en el padrón, fuera del
avance). La línea 1.º → 2.º → actual sale de `lib/propietarios.js`. Quitar un
stand desde la ficha también deja el tramo en el historial.

## Venta de un stand y N° de padrón (regla del libro)
Al registrar una venta (**Registrar venta** en la ficha o en Stands) **no se crea un N° nuevo**:
- Si quien vende se queda **sin stands** (sale del padrón) y quien compra **no tiene N° propio**
  (es nuevo o figura "S/N"), el comprador **hereda el N°** del vendedor (`numero`, `numeroDesde`,
  `numeroHeredadoDe`). El vendedor queda con estado **Transferido**, `numero` vacío y el registro en
  `numeroHistorial` (N°, fecha, a quién lo cedió, stand). Se muestra como **"ex N° 226"** en el padrón,
  la ficha y el buscador, y sigue en el historial del stand.
- Si el comprador ya tiene N° propio, lo conserva; el vendedor queda Transferido con su N° en el historial.
- Si el vendedor **conserva otros stands**, no hay N° que heredar: un comprador nuevo recibe el
  siguiente libre (es el único caso en que aparece un N° nuevo).
Lógica en `src/lib/propietarios.js` (`numeroAHeredar`) y `src/api/stands.js` (`transferirStand`);
etiquetas en `src/lib/padron.js` (`tieneNumero`, `etiquetaNumero`, `numeroCedido`).

## Traspasos anotados en el libro (automático)
Al arrancar, el servidor aplica las ventas que el libro de padrón dejó anotadas (`traspasosAnotadosEnElLibro`
en `servidor/lib/migraciones.js`): si una ficha sin N° trae la nota del importador "Figura en la ficha del
stand XXXX, que hoy está a nombre de N° YYY: verificar traspaso" y la ficha del dueño actual tiene la nota
adhesiva "VENDIÓ…", el stand pasa al comprador, el vendedor queda Transferido en el historial del stand y el
comprador hereda el N° (misma regla que "Registrar venta"). La nota se reemplaza por el registro del traspaso
(fecha de asiento; la fecha real de la venta no está en el libro). Idempotente. Casos del padrón 2026:
stand 1077 (Rojas Guardia → Gutiérrez Oscco, N° 226) y stand 1181 (Huillcas Villa → Pablo Ramos, N° 123).

## Padrón real (importación)

El padrón se cargó desde el Excel transcrito del Libro de Padrón con
`herramientas/importar_padron.py` (252 asociados, 331 stands). El script genera
los documentos en una carpeta fuera del repo (los datos personales no se versionan):

    python3 herramientas/importar_padron.py Padron_Asociados.xlsx /ruta/salida

- N° de asociado "S/N" → `S/N-1`, `S/N-2`… (ids `asn1`…).
- Fichas con observaciones de la transcripción → `revisar: true` (aviso en la
  ficha y filtro "Por revisar" en el Padrón; se quita con "Ya la revisé").
- Un stand en dos fichas (posible traspaso) queda a nombre de la ficha con N°.
- `stand.cuenta` = N° de cuenta de ese stand (columna "N° Cuenta Bco.").
- Pagos: `COBRANZA_DESDE` (config.js) marca desde qué mes se registran; lo
  anterior no cuenta como deuda.

## Consulta de DNI (RENIEC)

Botón «Buscar en RENIEC» junto al DNI (Nueva ficha y Registrar venta → persona
nueva): llena nombres, apellidos, fecha de nacimiento, dirección y distrito, y
si el plan trae la foto del DNI (base64) la sube como "Fotografía tipo carné"
(`fotoComoArchivo`; en la venta se sube apenas se crea la ficha del comprador).
La consulta la hace Radar (`/api/reniec/{dni}`, token de apidni.com en Render);
aquí solo va `CONSULTA_DNI = { url, clave }` en `src/config.js` (`clave` =
`RENIEC_API_KEY` de Radar; solo sirve para consultar DNI). Con `clave: ""` el
botón no aparece. `lib/reniec.js` hace la llamada; `components/BotonReniec.js`
es el botón.

## Datos

Colecciones: `asociados`, `stands` (id = número del plano, p. ej. `1091`; el dueño está en
`propietarioId`, los anteriores en `historial`), `pagos` (id = `1091_2026`, `registros["mantenimiento-09"]`),
`incidencias`. Los registros con `ejemplo: true` se vacían desde **Reportes**.

## Tecnología

React 18 + htm (plantillas `html\`…\`` sin compilación), cargados desde CDN.
PDF de la ficha con jsPDF (se carga al pedir el PDF). **Todas las fichas en un ZIP**: en Padrón, botón "Descargar fichas en PDF (ZIP)" (solo
administración, respeta el filtro activo): `pdfTodasLasFichas` genera el PDF de cada asociado en el navegador
y `src/lib/zip.js` (escritor ZIP sin dependencias, método stored, CRC-32, nombres UTF-8) los empaqueta como
`N° 123 - Apellidos, Nombres.pdf` (o `Sin N°` / `Transferido`) más un `INDICE.csv` (N°, nombre, DNI, archivo). El escudo va además como **marca de agua** centrada detrás del contenido (opacidad 35 %, `GState` de jsPDF).

## Servidor propio en AWS (dominio de GoDaddy)
Carpeta `servidor/`: servidor Node 22 **sin dependencias** que reemplaza lo que da
claude.ai (base de datos, archivos, usuario, avisos en vivo) para correr el portal en
**AWS Lightsail** con **usuario y clave** para la directiva. Pasos completos en
`servidor/GUIA-AWS.md`.
- `servidor.js` — rutas `/api/db/:col`, `/api/archivos` + `/_blob/:id`, `/api/sesion`,
  `/api/usuarios`, `/api/eventos` (SSE) y `/api/reniec/:dni` (token en el servidor).
  Sirve `index.html` inyectando `publico/adaptador.js` (mismo `window.claude`).
- `lib/almacen.js` (JSON por colección, escritura atómica), `lib/sesiones.js` (scrypt +
  cookie firmada, roles admin/admingen/edicion/lectura/seguridad; `seguridad` solo escribe en
  `incidencias` y nunca borra; `admingen` = administración general: todo lo de edición, maneja
  usuarios y descarga todas las fichas, pero no ve dominio, RENIEC, verificación automática,
  expedientes ZIP ni respaldo, no edita la web pública y no toca cuentas `admin`), `lib/reniec.js`
  (apidni con caché).
- `usuarios.js` (crear/listar/clave/rol/borrar) · `importar.js` (carga `semilla.json`).
- **Completar DNI en un Excel**: Padrón → «Completar DNI en un Excel…» (quien puede exportar). Sube un .xlsx con una
  columna titulada "DNI" (o "NRO DNI") y los nombres en la columna de su izquierda; `src/lib/completarDni.js` busca cada nombre
  en el padrón (asociados, inquilinos, cónyuges e hijos; sin importar orden, tildes ni el prefijo "APCCIC-"; ortografía distinta
  o un nombre de más = "parecido", dos personas posibles = no adivina) y se descarga el **mismo archivo** con el DNI como texto
  (`ponerCeldasTexto` en `src/lib/xlsx.js` solo reescribe las filas tocadas; tablas dinámicas, estilos y demás partes quedan
  iguales). No pisa celdas que ya tenían DNI. Ojo: LibreOffice redibuja las tablas dinámicas al abrir y tapa la columna
  vecina; Excel no.
- **Stands de la asociación**: `stand.deAsociacion = true` (con `propietarioId: null`, `asociacionNota` = cómo figura en
  el libro, p. ej. "APCCIC-…", y `asociacionDesde`). Se muestra como **Asociación (stand propio)** en Stands (filtro
  propio), plano (violeta, leyenda "De la asociación"), buscador, pagos, reportes e historial (la asociación es la
  propietaria actual). Se marca uno por uno en el panel del stand (casilla) o de a muchos en Stands → «Stands de la
  asociación…» (admin y admingen): carga el Excel de revisión del libro (`src/lib/xlsx.js`, lector .xlsx sin librerías) y
  toma las filas "STAND DE LA ASOCIACION", o se pegan los números; primero muestra qué pasa con cada stand. Si figuraba a
  nombre de un asociado, éste pasa a `stand.historial` (motivo "Stand de la asociación") y su ficha queda `revisar`.
  Venderlo: «Registrar venta o traspaso» (la asociación queda en el historial). Una ficha nueva no puede tomarlo sin traspaso.
  Al arrancar, `servidor/lib/migraciones.js` marca **una sola vez** (queda anotado en `DATOS/migraciones.json`) los 34
  stands de la revisión del libro 2026 que no tengan un asociado como dueño (los crea si no existían); los que tengan dueño
  no se tocan y quedan para el panel, que muestra a quién pasaría al historial. Cargar el Excel después completa la nota.
  Un stand de la asociación se muestra como **"APCCIC-NOMBRE"** (`nombreEnAsociacion`: la nota del libro o, si no hay, la
  ficha que tuvo antes con el prefijo). `fichaDeAsociacion` ubica esa ficha (por el nombre del libro, sin importar orden ni
  tildes, o la última del historial): el mapa y Stands enlazan a ella («Ver ficha») y la ficha avisa qué stands de la
  asociación figuran a su nombre. Un stand **sin ficha** ya no ofrece «Registrar ficha» en el mapa (se usa «+ Nueva ficha»).
- **Inquilinos** (`stand.inquilino = { nombre, dni, celular }`): quien ocupa un stand sin ser su dueño. En un stand de
  la asociación, la persona que el libro anota como "APCCIC-NOMBRE" **es su inquilino y conserva ese nombre con el prefijo**
  (`inquilinoDeNota` en `src/lib/padron.js`; "APCCIC-LIBRE" o vacío = sin inquilino). Entran al cargar el Excel en Stands →
  «Stands de la asociación…» (el plan muestra «Se registra como inquilino: …»; el stand pasa a *alquilado*; si esa persona
  tiene ficha se copian su DNI y celular; no se pisa a otro inquilino ya anotado) y, **una sola vez al arrancar**
  (`inquilinosDeLaAsociacion`, regla `2026-11-inquilinos-asociacion`), para los stands que ya tenían la nota del libro.
  Los nombres nunca van en el código: salen del Excel o de la base. Se ven en **Padrón → pestaña «Inquilinos»**
  (`src/components/Inquilinos.js`: stand, nombre, DNI, celular, de quién es el stand; filtro "en stands de la asociación";
  tocar una fila abre el stand para completar DNI/celular; «Exportar a Excel (CSV)» baja la lista que se ve), en Stands
  (columna «Inquilino actual») y en la burbuja del plano («Inquilino · stand de la asociación»). «Completar DNI en un
  Excel» y el buscador de stands también los encuentran, con o sin el prefijo.
- **Actualizar con fichas del libro** (solo admin): Padrón → "Actualizar con fichas del libro" o
  Administración → `/portal#actualizar`. Carga un JSON `{ tipo: "censo-fichas-libro", fechaDocumento, fichas[], omitidas[] }`
  con la transcripción de las fichas manuscritas del Libro de Padrón y la foto de cada una (data URL). Motor puro en
  `src/lib/actualizarFichas.js` (la revisión sin guardar usa ops simuladas sobre una copia; aplicar usa
  `src/api/actualizarFichas.js` con las mismas decisiones). Busca por DNI y luego por nombre; identidad (nombres, DNI, N°,
  nacimiento, ingreso) solo se completa si está vacía y las diferencias se muestran; contacto, estado civil, cónyuge, hijos y
  familiares se actualizan. Stands: libre → se asigna; de otra persona y la ficha es de alguien nuevo en el libro (sin N°) o
  con ingreso posterior → **traspaso con `transferirStand`** (el anterior queda en `stand.historial`, hereda N° según la
  regla del padrón); si no, queda "Revisar". Las fichas antiguas (con N°) se procesan antes que las nuevas. Personas nuevas →
  ficha `revisar: true`. La foto queda como documento "Ficha del libro de padrón (foto NN)". Cargar dos veces no duplica.
  El JSON lleva datos personales: **nunca** se sube al repositorio.
  El mismo archivo sirve para los **expedientes de traspaso** que envía la directiva (solicitud de inscripción, contrato,
  testamento…). Cada ficha puede traer, además: `traspaso: { fecha, motivo, documento, observacion }` (los datos de SU
  traspaso: van tal cual al tramo del historial; sin `fecha` se usa la de ingreso y, si tampoco hay, la del día en que se
  carga; con este bloque el stand cambia de dueño aunque la persona ya tuviera N°), `nota` (la observación con que se crea
  la ficha, en vez de la de «foto del libro») y, en `fotos`, un **PDF** (`data:application/pdf;base64,…`) con `titulo`,
  que es el nombre con que queda el documento. Criterio usado: la fecha del traspaso es la de **inscripción en el libro
  padrón** (hasta ese día la asociación reconoce como socio al anterior); las fechas del contrato van en `documento`.
  **Corregir la fecha**: si el expediente ya se había aplicado sin fecha de inscripción (quedó con la del día de la carga)
  y se vuelve a cargar con `traspaso.fecha`, el stand ya es de la persona y se corrige la fecha de ese traspaso
  (`correccionFecha` en el motor; `corregirFechaTraspaso` en `src/api/stands.js`): `propietarioDesde`, el `hasta` del
  último tramo del historial (lo anterior queda en `correcciones` del tramo) y, si heredó el N°, `numeroDesde`,
  `numeroHeredadoDe.fecha` y el `numeroHistorial` de quien lo cedió. Solo aplica si el stand no tenía fecha o si la que
  tiene es la de ese traspaso (el último tramo termina ese día); en otro caso avisa la diferencia y no cambia nada.
- **Numerar a los que no tienen N°** (admin y administración general): Padrón → "Numerar a los sin N°" o
  Administración → `/portal#numerar` (`src/pages/Numerar.js`, plan puro en `src/lib/numeracion.js`, guardado en
  `src/api/numeracion.js`). Lista a los asociados sin N° de verdad (vacío o "S/N-…"), menos los «Transferido». Vienen
  marcados los vigentes con al menos un stand; los demás salen sin marcar y con el motivo. Orden por defecto: fecha de
  ingreso; si falta, la fecha desde la que es suyo su stand más antiguo; si tampoco, el día en que se agregó la ficha
  (`creadoAt`). También por orden de alta o por apellidos. Números consecutivos desde el siguiente al mayor usado alguna
  vez (vigente o en un `numeroHistorial`); los que están en uso se saltan. Cada ficha guarda
  `numeroAsignado: { numero, fecha, modo: "numeracion", orden, antes, referencia, origen, lote, por }` (se ve junto al
  N° en la ficha) y la última tanda se puede descargar en CSV y **deshacer** (`deshacerNumeracion`: vuelve a lo que
  tenía quien conserva ese N°).
- **N° automático al cargar fichas o expedientes** (casilla "Dar N° a los titulares nuevos que lleguen sin número",
  marcada por defecto en "Actualizar con fichas del libro"; `numerarNuevos` en `src/lib/actualizarFichas.js`): quien
  queda como titular de un stand en esa carga (traspaso, stand libre o stand nuevo), con una ficha que no trae N°, y
  al terminar sigue sin N° (no heredó el del vendedor) recibe el siguiente al mayor N° del padrón. Orden: fecha de
  ingreso (si falta, desde cuándo es suyo el stand) y, a igual fecha, el orden de proceso de las fichas. La revisión
  muestra el N° antes de guardar. Se guarda con `aplicarNumeracion` (`modo: "fichas"`), así que la tanda aparece como
  "Última numeración" y se puede deshacer. No entran: las fichas que traen N° o "S/N-…" (es lo que dice el libro) ni
  quien ya tenía su stand de una carga anterior (para esos, "Numerar a los sin N°").
- **Relación del padrón (PDF)**: toda extracción masiva del padrón genera además el listado con la estructura del
  Registro de Padrón de Asociados en hojas sueltas (`src/lib/relacionPadron.js`, A4 horizontal): encabezado de la
  Asociación en cada hoja y las columnas N° ord. · N° cód. asoc. · N° folio · fecha de ingreso · cant. stand · N° stand
  y N° de cuenta bco. (`codigo-cuenta`, 4 por renglón) · apellidos y nombres · fecha de nac. · DNI · dirección · distrito
  · celular, en orden alfabético y sin los «Transferido». Sale junto con "Exportar a Excel (CSV)" del Padrón y con
  "Padrón completo" de Reportes, dentro del ZIP de fichas (`RELACION DEL PADRON.pdf`) y con el botón "Relación del
  padrón (PDF)", que deja elegir el N° del libro y los folios (se recuerdan en el navegador, `localStorage`). El folio
  no es un dato de la ficha: por defecto la relación ocupa los primeros folios y sigue una ficha por folio en el mismo
  orden (folio = hojas de la relación + N° de orden); se puede indicar el primer folio o dejar la columna en blanco.
- **Stand de la asociación, libre**: `asociacionNota` "APCCIC-LIBRE" (o "LIBRE") y sin inquilino (`asociacionLibre` en
  `src/lib/padron.js`): no figura a nombre de nadie, aunque en su historial haya un dueño anterior. Así están el 1097 y,
  por pedido de la directiva (diciembre de 2026), el 1109 (regla de arranque de una sola vez
  `2026-12-stand-1109-asociacion-libre`, `standDeAsociacionLibre` en `servidor/lib/migraciones.js`: si tenía dueño, pasa
  al historial y su ficha queda por revisar).
- **Expedientes de socios nuevos (ZIP)**: Administración → "Expedientes de socios nuevos (ZIP)" →
  `POST /api/importar-expedientes` (admin; `servidor/lib/expedientes.js`, lector ZIP propio sin
  dependencias: directorio central + `inflateRaw`). El ZIP trae **una carpeta por persona**
  llamada `Nombres Apellidos - Puesto 1234` (o `Puestos 1234, 1235 y 1236` / `Puesto sin indicar`;
  puede haber una carpeta raíz encima) con sus PDF/imágenes. Por persona: si ya está en el padrón
  (mismo nombre sin importar orden ni tildes, o apellidos + primer nombre) se le **agregan los
  documentos** con el nombre de cada archivo (sin extensión, p. ej. `01 - Contrato…`); si no, se
  **crea la ficha por revisar** (`revisar:true`, sin N° ni DNI, `origen.expediente`; apellidos = las
  dos últimas palabras agrupando partículas como "del", "Vda. de"). Puestos: sin dueño → se asignan
  (se crea el stand si falta, con la galería del plano); con otro dueño → **no se tocan** y queda la
  observación "registrar el traspaso desde la ficha del stand" (así el comprador hereda el N°).
  Idempotente: repetir un ZIP o subir partes no duplica fichas ni documentos (mismo nombre). Hasta
  200 MB por ZIP y 64 MB por documento. Se ignoran `INDICE.md`, `__MACOSX`, `.DS_Store`.
- Primera configuración sin SSH: con cero usuarios, `login.html` pide el **código de instalación**
  (`CENSO_CODIGO_INSTALACION`) y crea el admin (`POST /api/instalacion`). `publico/admin.html`
  (solo admin): usuarios, dominio (`dominio.txt` → `censo-dominio.path` regenera Caddy), respaldo
  (`/api/exportar`) e importación (`/api/importar`, semilla o respaldo).
- `despliegue/`: `instalar.sh` (Ubuntu 24.04: Node, Caddy HTTPS, systemd, ufw),
  `Caddyfile`, `censo.service`, `censo.env.ejemplo`, `actualizar.sh`, `respaldo.sh`.
- Probar en local: `DATOS=/tmp/censo node servidor/servidor.js` → `http://localhost:3000`.

## Web pública del centro comercial (raíz del dominio)

> **Apagada desde diciembre de 2026** (pedido de la directiva): el dominio es solo el portal del padrón.
> Con la web apagada, `/`, `/ofertas`, `/tiendas`, `/consulta`, `/tienda/:id` y `/editar-sitio` redirigen a
> `/login` (o a `/portal` si ya hay sesión); `/sitio/*`, `/api/publico/*` y las imágenes públicas sin sesión
> responden 404/401, el enlace **Web pública** desaparece de la cabecera del portal, Administración deja de
> mencionarla y la API rechaza (403) cualquier cambio en `tiendas`, `articulos` y `sitio`. No se borra nada:
> el código y los datos (tiendas, artículos, portada, visitas) siguen ahí. Para volver a encenderla:
> `WEB_PUBLICA=si` en `/etc/censo.env` y `sudo systemctl restart censo`. Lo que sigue describe la web
> cuando está encendida.
La raíz `ccinmaculadaconcepcion.com/` es la **web para compradores** (sin sesión); el padrón
privado vive en **`/portal`** y se entra por **`/login`** (`/entrar` redirige).
- **Portada** (`servidor/publico/sitio/index.html` + `sitio.js`): carrusel de fotos
  (autoplay, puntos, flechas), **burbujas de categorías** (Mochilas, Carteras, Cartucheras…)
  que filtran ofertas y tiendas, **Las mejores ofertas** como **carrusel** (hasta 10 afiches;
  caben N tarjetas **enteras** por pantalla, `--n` en CSS: 4 / 3 / 2, nunca se ve una cortada;
  flechas siempre activas, puntos de página, avance automático cada 4 s que se detiene al tocar
  o al salir de pantalla y **vuelve al inicio** al llegar al final; filtros tipo/tienda/orden y
  aviso “Mostrando solo la categoría X · Ver todas” cuando hay filtro de categoría o búsqueda;
  al recargar no se conserva el filtro) terminado en una **burbuja redonda “Ver más”** que lleva a **`/ofertas`**
  (`ofertas.html` + `ofertas.js`: todas las ofertas en rejilla con filtros categoría, tipo,
  tienda, orden y búsqueda; los filtros van en la URL `?cat=&tipo=&tienda=&orden=&q=`), y
  **Tiendas**: las **más visitadas primero** (sello “Más visitada” en las 3 primeras), 8 en la
  portada y burbuja “Ver más tiendas” → **`/tiendas`** (`tiendas.html` + `tiendas.js`, filtro por
  categoría, orden más visitadas / más ofertas / nombre, búsqueda). Ya no hay secciones
  “Novedades” ni “Variedad de artículos”: en la web **solo se publican ofertas y promociones**
  (tipos: oferta, liquidación, campaña, **2 x 1**, **3 x 1**, combo, precio por mayor, lanzamiento;
  2 x 1 / 3 x 1 muestran la cifra “2x1” y cuentan como 50 % / 67 % al ordenar por descuento).
  El precio normal de etiqueta va en el catálogo de la tienda (en el artículo es opcional, sirve
  para el % de descuento). **El afiche tiene dos caras**: el frente muestra la oferta (banda del
  tipo, % o “2x1”, nombre, precios, foto con la pastilla “Ver tienda”); al tocarlo gira y el dorso
  muestra el **perfil de la tienda** (logo, nombre, stand, horario, categorías, descripción) con
  **Preguntar por WhatsApp** (mensaje ya escrito con el nombre, tipo y precio de la oferta) y, solo
  si la tienda cargó su **perfil digital externo** (`contactoUrl`), el botón que lo abre (el perfil
  interno `/tienda/:id` no se enlaza desde el afiche). Volver: botón, clic en el dorso o Esc.
  El carrusel se detiene mientras haya un afiche volteado. Lo compartido (afiche, tarjeta de
  tienda, burbuja, modal, cabecera) vive en `comun.js` (`S.afiche`, `S.afichesInteractivos`,
  `S.tarjetaTienda`, `S.burbujaMas`, `S.modalTienda`, `S.cabecera`).
- **Consulta de asociados por DNI** (`/consulta`, `consulta.html`, enlace "Consulta asociados" en
  cabecera y pie): `GET /api/publico/asociado?dni=12345678` devuelve **solo datos generales** de la
  ficha (N° de asociado, nombres y apellidos, DNI consultado, estado, puestos con galería, fecha de
  ingreso y si está verificado en RENIEC); nunca dirección, teléfonos, correo, nacimiento, familia,
  cuenta, documentos ni observaciones. Tope de **30 consultas cada 10 minutos por IP** (429) para que
  no se puedan barrer DNIs; respuestas `no-store`; la página lleva `noindex`. Si hay dos fichas con el
  mismo DNI se prefiere la vigente (con N° y no transferida). El resultado es **solo la ficha como
  imagen** (`GET /api/publico/ficha?dni=`, `servidor/lib/fichaSvg.js`): SVG con el mismo diseño que el
  PDF del padrón (escudo, identificación, datos personales con foto; **sin** hijos, otros familiares ni
  observaciones), servido como `<img>` no seleccionable ni arrastrable, con marca de agua "VISTA
  PREVIA" y **CONFIDENCIAL** en DNI, dirección, correo, celular y fijo, cónyuge (DNI y nombre) y N° de
  cuenta. Sin scripts, todo escapado, `Content-Security-Policy: default-src 'none'`, mismo tope por IP
  (60 peticiones / 10 min). El JSON de datos generales sigue existiendo (lo usa la página para saber si
  el DNI figura antes de pedir la imagen).
- **Visitas al perfil** (colección `visitas`, solo la escribe el servidor): cada `GET /tienda/:id`
  cuenta una visita por visitante (hash ip+navegador) y hora; los clics al perfil digital externo
  avisan con `POST /api/publico/visita/:id` (beacon). Se guarda total + conteo por día (90 días);
  `/api/db/visitas` no admite escrituras. El editor muestra las visitas en la lista de tiendas.
- **Página de ofertas de la tienda** (`/tienda/:id`, `tienda.html`): logo, nombre, stand, galería,
  horario, categorías, descripción, botón WhatsApp (mensaje prellenado; por artículo con `?art=`),
  botón al **perfil digital externo** si lo cargó, y la rejilla de sus ofertas con “Preguntar por
  WhatsApp”. Ya no muestra la fila de botones (catálogo, QR, cómo llegar, redes): eso vive en el
  perfil digital externo. En la tarjeta de tienda, **Ver ofertas** lleva aquí y **Contactar** abre
  el perfil digital externo (`contactoUrl`, pestaña nueva) y **no aparece** si la tienda no lo
  cargó; “Ver más” de la descripción abre la ventana resumen, cuyo botón final es el perfil
  digital o, sin enlace, “Ver todas sus ofertas”.
- **Editor** (`/editar-sitio`, `editor.html` + `editor.js`): cualquier usuario con permiso de
  edición (enlace **Web pública** en la cabecera del portal y botón flotante “Editar esta web”
  cuando ya entró). Pestañas: datos del centro + carrusel (subir/ordenar/quitar fotos, texto
  y botón por foto), categorías (emoji + nombre, ocultar, ordenar), tiendas y artículos.
  El formulario de tienda es mínimo: nombre, stand, galería (`piso`), logo, horario,
  categorías, descripción, WhatsApp y **enlace al perfil digital** (`contactoUrl`); catálogo,
  QR de pago, redes, teléfono y otros botones ya no se editan (los detalles van en el perfil
  digital externo; si una tienda ya los tenía guardados, se conservan). Todo se guarda al instante.
- **Datos**: colecciones `sitio` (doc `config`: nombre, lema, dirección, horario, WhatsApp,
  `carrusel[]`, `categorias[]`), `tiendas` y `articulos` (mismos `/api/db`). Entran en el
  respaldo/importación. `lib/sitio.js` (`SitioPublico`) arma `GET /api/publico/sitio` y
  `GET /api/publico/tienda/:id` (sin campos internos: `propietarioId`, `notas`) y decide qué
  archivos de `/_blob/:id` pueden verse **sin sesión**: solo los referenciados por el carrusel,
  una tienda o un artículo publicados (el resto sigue exigiendo sesión).

## RENIEC en el padrón (actualizar y verificación masiva)
- En una ficha existente el botón junto al DNI es **«Actualizar desde RENIEC»** (`api/reniec.js`
  → `actualizarDesdeReniec`): guarda directo nombres, apellidos, fecha de nacimiento, dirección y
  distrito, más la foto del DNI si el plan la trae; sella `asociado.reniec.verificadoAt` (insignia
  "RENIEC" en la cabecera y ✓ en el padrón). Con datos simulados no cambia nada.
- Padrón → **«Verificar DNI con RENIEC»** (`VerificacionMasiva.js`): recorre los asociados con DNI
  válido (omite los ya verificados salvo que se marque la casilla), 2 consultas a la vez, barra de
  avance, botón Detener y lista de errores. Las repetidas salen de la caché del servidor.
- Padrón paginado de 25 en 25 (`Paginador.js`, `usePaginacion`).

## Peso de las imágenes y tope de ofertas (web pública)
- El editor **reduce cada imagen en el navegador** antes de subirla (`comprimirImagen` en `editor.js`):
  foto de artículo 1200 px, logo 600 px, QR 800 px (PNG si el original es PNG), carrusel 1920 px (web) y
  1350 px (celular), ícono de categoría 400 px; JPEG al 84–86 %. Una foto de celular de 4 MB queda en
  ~200 KB. El servidor rechaza (400) cualquier imagen pública que pese más de 2,5 MB (`MAX_IMAGEN_BYTES`,
  `validarPublico` con `tamanoArchivo`), por si alguien salta el editor.
- **Máximo 15 artículos en oferta por tienda** (`MAX_OFERTAS_POR_TIENDA`): el formulario muestra
  "Ofertas publicadas de esta tienda: n de 15" y bloquea, y el servidor vuelve a comprobarlo contando
  las ofertas visibles de la tienda (`ofertasDeTienda`). Los artículos sin oferta no tienen tope.

## Sin emojis en la web pública
La web no usa emojis: las categorías base llevan íconos de línea SVG (`ICONOS` en
`servidor/publico/sitio/comun.js`, `S.icono(clave)` / `S.iconoCategoria(c)`), una categoría nueva
muestra su inicial hasta que se le sube imagen, los botones del perfil y el buscador usan los mismos
íconos, y los tipos de oferta se distinguen por color (franja y punto en el chip). Las tarjetas de
tienda muestran la **descripción** recortada a 3 líneas con un "Ver más" que aparece solo cuando
el texto no cabe (medido en pantalla) y abre el resumen de la tienda.

## Tipos de oferta en la web pública
Un artículo en oferta lleva `tipoOferta` (oferta, liquidacion, campana, combo, mayorista, nuevo;
lista `TIPOS_OFERTA` en `servidor/lib/sitio.js`, expuesta como `sitio.tiposOferta`) y una
`etiquetaOferta` libre ("Campaña escolar 2027"). La portada tiene una barra de filtros en "Las mejores
ofertas" (tipo, tienda y orden: mayor descuento, menor/mayor precio, más recientes), cada afiche lleva una franja de color con el tipo y la **tienda** (logo, nombre y
stand) y un botón "Ver todas las ofertas" cuando hay más de 8. Seguridad del servidor: ver
`servidor/GUIA-AWS.md` § 7.

## Validación y datos de ejemplo de la web pública
- **Validación en dos capas**: el editor valida en el navegador (nombre obligatorio, WhatsApp de
  9 dígitos que empiece en 9, enlaces solo `https://`, precio de oferta menor que el normal…) y el
  servidor vuelve a validar cada PUT/PATCH de `tiendas`, `articulos` y `sitio` (`validarPublico` en
  `servidor/lib/sitio.js`; responde 400 con el mensaje). Los enlaces se pasan por `urlSegura`/`S.url`
  antes de pintarse: nunca se renderiza un `javascript:`.
- **Datos de ejemplo** (editor → Portada → "Cargar ejemplos"): genera en el navegador 3 banners
  (web y celular), 8 tiendas con logo, QR de ejemplo y WhatsApp, y 24 artículos con foto y ofertas
  de todos los tipos, marcados `ejemplo: true`. "Quitar ejemplos" los borra junto con sus archivos
  sin tocar lo cargado a mano. Pensado para la exposición a la directiva.

## Revertir un pago
En el cuadro anual (Pagos o pestaña Pagos de la ficha) una cuota pagada (✓) se puede tocar: se abre
el detalle (concepto, monto, medio, operación, fecha, quién lo registró) con **Revertir pago**
(confirmación en dos pasos y motivo opcional). La cuota vuelve a figurar pendiente/vencida y el
pago anulado **no se borra**: queda en `pagos/<stand>_<año>.anulaciones` con quién y cuándo lo
revirtió (`anularPago` en `src/api/pagos.js`, `anularRegistroPago` en `src/lib/db.js`); se lista
bajo el cuadro como "Pagos revertidos este año".

## Estado "Verificado" y observación de lo que falta
Una ficha pasa a **Verificado** automáticamente cuando sus datos se confirman con RENIEC
(botón **Actualizar desde RENIEC**, verificación masiva o la verificación nocturna). Al
arrancar, el servidor aplica la misma regla a las fichas ya verificadas (`lib/migraciones.js`,
idempotente; no toca fichas con discrepancia de apellido). La **observación** de lo que falta
(foto, huella, firma, copia del DNI, celular, dirección, fecha de nacimiento, autorización de
datos) se calcula al vuelo con `faltantes(a)` / `observacionFaltantes(a)` (`src/lib/padron.js`),
así desaparece sola al completar la ficha. Se muestra en la ficha (tarjeta "Estado de la
ficha"), en la lista del padrón ("falta: …") y en el CSV del padrón ("Observación (falta)").

## Verificación automática de DNI (servidor)
`servidor/lib/verificacion.js`: cada madrugada (hora de Lima, por defecto 00:30, `CENSO_VERIFICACION_HORA`)
recorre las fichas con DNI válido y sin `reniec.verificadoAt`, consulta al proveedor y guarda datos
(`camposDesdePersona`) y la foto del DNI solo si la ficha no tiene foto. Se detiene con 429 (límite del
proveedor) o 401 (token) y retoma al día siguiente; un DNI que "no figura" se anota (`reniec.intentos`) y
tras 3 intentos deja de probarse. Estado e historial en `DATOS/verificacion.json`. Rutas admin
`GET/POST /api/verificacion`, `POST /api/verificacion/ejecutar|detener`; panel en Administración.
