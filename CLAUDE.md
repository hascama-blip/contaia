# ASENCOIA — Plataforma de diagnóstico tributario SUNAT

Contexto de proyecto para Claude Code. **Leer esto primero** al retomar el trabajo.

## Qué es
App web (Next.js 15 App Router + React 19 + TypeScript + Tailwind) para un estudio contable.
Por cada cliente: consulta estado SUNAT (RUC), SIRE (compras/ventas), buzón
electrónico, lectura de declaraciones (PDF) y comparativo vs SIRE, diagnóstico, dashboard
e **informe de gerencia** (PDF).

Marca: **ASENCO** (azul `brand-700`) + **IA** (negro). Logo cuadrado "A".

## Despliegue
- **Render**, runtime **node**, plan **standard** (2 GB — el buzón usa navegador headless).
- Branch de trabajo y `main` se mantienen iguales (push a ambos).
- Datos en `data/store.json` (JSON local). En Render **sin disco persistente los datos
  se borran en cada deploy** → al probar, recrear el cliente. (Activar disco = plan con disco.)
- Variables clave (Render → Environment): `DECOLECTA_TOKEN`. El **usuario SOL + API
  (client_id/secret)** se **guardan por cliente** (`Cliente.credSire`, setter `setCredSire`)
  y se prellenan; la **Clave SOL NUNCA se guarda** (se escribe en cada consulta).
- **RUC siempre limpio**: `readStore` pasa cada `Cliente.ruc` (y las llaves de `rucsRegistrados`) por `rucLimpio`
  (quita espacios y caracteres invisibles cuando quedan 11 dígitos; se guarda limpio en la siguiente escritura). El alta
  (`POST /api/clientes`) quita espacios antes de validar y `obtenerToken` arma el usuario con el RUC solo en dígitos.
- **RUC único**: no se permite crear dos clientes con el mismo RUC (chequeo en
  `POST /api/clientes` con `getClienteByRuc`, responde 409). Unicidad **global** entre estudios
  (`duenoDeRuc` / `rucsRegistrados`): un RUC tomado por otro estudio no se puede registrar,
  **salvo el supremo y la cuenta "Utilitarios RTP"** (`exentoUnicidadRuc`; sus módulos son propios),
  que pueden registrarlo igual sin adueñarse (no entra al registro global,
  sus copias no bloquean a nadie y borrarlas no libera el RUC del dueño; queda en la bitácora). Un registro
  global que apunte al supremo o a Utilitarios RTP (pudo quedar de antes de la exención) no vale: `duenoDeRuc`
  lo borra y el RUC queda libre para la cuenta que lo gestiona (p. ej. Contabilidad). Regla del dueño: la cuenta
  que gestiona es la DUEÑA; Utilitarios RTP solo tiene copias de apoyo contable. La razón social verificada por
  SUNAT queda **bloqueada** (read-only) en el alta. Export de contactos: `GET /api/clientes/export` (CSV).
- **Editar empresa** (`PATCH /api/clientes/[id]`): lista blanca (razonSocial, email, telefono, negocio, ruc).
  Cambiar el RUC (solo admin) aplica las reglas del alta (duplicado propio, dueño global salvo supremo),
  mueve el registro global y borra los datos SUNAT del RUC anterior (`updateCliente`). La cuenta
  "Utilitarios RTP" edita/elimina desde su lista (`EmpresasRtp.tsx`: RUC con "Consultar SUNAT",
  razón social y Usuario SOL).
- **Despliegue local de prueba** (`deploy/local/`, en `main` desde c7460f2): `sh deploy/local/iniciar.sh` o
  `iniciar.bat` crea `.env` con claves al azar, compila con el Dockerfile de la raíz y deja la web en
  `http://localhost:3000`; Caddy con `tls internal` + `default_sni` publica `https://SITIO_LOCAL` para la red (la
  cookie de sesión es `Secure`: desde otra PC no sirve `http://IP:3000`). Datos en `deploy/local/datos`,
  `NOCTURNA_DESACTIVADA=1` (no vigila buzones ni avisa). Pasos en `deploy/local/LEEME.md`. Paquete compilado para el
  dueño = `git archive` + `.next` sin caché (sin Docker: `npm ci --omit=dev` + `.env.local` + `npm start`).
- Commits terminan con `Co-Authored-By` y `Claude-Session` (ver git log).

## Arquitectura
- **Diagnóstico y hoja de ruta**: ver `ARQUITECTURA.md` (veredicto: monolito OK; la
  cola global de navegadores en `src/lib/navegador.ts` protege la web — `MAX_NAVEGADORES`
  default 2; Fase 2 = migrar a Postgres antes de un lanzamiento masivo).
- `src/lib/db.ts` — store JSON. Entidad `Cliente` con: sunat, documentos (legacy), diagnostico,
  sire[], buzon, declaraciones[]. Setters: setSunatInfo, setSireResumen, setBuzon,
  setDiagnostico, addDeclaracion, deleteDeclaracion.
- `src/lib/types.ts` — tipos de dominio.
- **Detalle SIRE en archivos — por qué Radar estaba lento (dic-2026)**. Medido en producción: `store.json` de **112 MB**, 5
  reinicios del contenedor y 2 «heap out of memory» en 72 h. Causa: `readStore` lee e interpreta el almacén ENTERO en cada
  llamada (sin caché; una pantalla lo llama 3–4 veces) y el 57 % de los datos eran las filas de `Cliente.sireDetalle` (más de
  150,000 comprobantes tras extraer el año de las empresas de RTP); además el archivo se guardaba con sangría (57 % del
  tamaño). Con 128 MB: cada lectura ≈ 1 s con el servidor bloqueado, Clientes 3.1 s, y 5 personas a la vez agotaban la memoria.
  **Ahora** las filas viven en `DATA_DIR/sire-detalle/<clienteId>/<tipo-periodo>.json` (`SIRE_DIR`; `{ filas, noIncluidos }`)
  y `store.json` guarda solo la ficha del bloque (`columnas`, `comprobantes`, `at`, `enArchivo: true`, `nFilas`), sin sangría.
  · Para el código nada cambia: `cliente.sireDetalle[clave].filas` (y `.noIncluidos.filas`) es una propiedad **perezosa**
    (`enlazarSire` en `readStore`): lee el archivo la primera vez que se usa. **NO es enumerable**: al convertir la empresa a
    JSON (respuesta al navegador, props) o copiar con `{ ...bloque }` las filas NO viajan → pedirlas siempre con `bloque.filas`
    (p. ej. `{ ...ni, filas: ni.filas }` en la ruta del Detalle SIRE). Si el archivo falta, `filas` es `undefined` (= «falta
    extraer»), nunca `[]`. Un mes sin movimiento sigue dentro de store.json con `filas: []` y sin archivo.
  · `writeStore` → `externalizarSire`: escribe el archivo de todo bloque que traiga filas en memoria (nuevo o cambiado) ANTES
    de store.json, y no toca el de un bloque sin cambios (`regFilas`/`regNi`, WeakMap en `globalThis`). Así la **migración es
    automática**: la primera escritura tras actualizar saca todas las filas (≈ 2 s) y antes guarda
    `DATA_DIR/store-antes-de-separar-sire.json` (copia del almacén anterior; se puede borrar cuando todo esté verificado).
    `programarMigracionSire` la fuerza en la primera lectura. Un respaldo antiguo restaurado se vuelve a separar solo.
  · `deleteCliente` y el cambio de RUC borran la carpeta de la empresa. El ZIP de respaldo (`backup.ts`) incluye y restaura
    `sire-detalle/`; `respaldo-s3.sh` ya copia todo `/var/data`. ⚠️ El «backup rápido» (solo store.json) ya NO trae las filas.
  Resultado (mismo almacén de 128 MB): store.json 5.7 MB · lectura 1,034 → 35 ms · Clientes 3.1 s → 0.12 s · 25 personas a la
  vez sin caída. Probado: 16 comprobaciones sobre una copia de producción (las filas de los 121 bloques idénticas, el resto del
  almacén idéntico), 10 de rutas (Detalle SIRE, ZIP, ficha, proyección), 3 de respaldo y las 32 de ingresos/compras vs SIRE.
  Desplegado el 28-dic-2026: producción pasó de 112 MB a 10.6 MB (migración en 5 s).
  **Capturas del Visor también fuera del almacén** (revisión pedida por el dueño: «¿hay más información a la que deba hacerse
  lo mismo?»). Cada captura de la extensión (URL, texto y los `datos` crudos de la pantalla de SUNAT, hasta 391 KB) se
  guardaba en `store.visor.capturas`, 200 por usuario (≈ 2.4 MB por usuario activo: el 82 % de lo que quedaba el 2-dic), y
  **ninguna pantalla las lee** (se muestra la matriz, que se calcula al recibir la captura); además cada captura reescribía
  todo el almacén. Ahora `addVisorCaptura` agrega una línea a `DATA_DIR/visor-capturas/<usuario>.jsonl` (`VISOR_DIR`; cola
  por usuario, tope 4 MB / 200 capturas, `datos` de más de 256 KB no se guardan) y NO toca store.json; `listVisorCapturas` /
  `clearVisorCapturas` leen y borran ese archivo; `moverCapturasVisor` migra solo lo que había (misma migración automática).
  Resultado: copia del 2-dic 30 MB → 1.05 MB. Probado: 8 + 6 comprobaciones (migración, orden, ráfaga de 120, ruta real).
  **Lo demás revisado y que NO hace falta mover** (medido en la copia del 2-dic, 104 empresas): buzón 421 KB (hasta 1,000
  mensajes por empresa; `peligrosos` y `urgentes` repiten parte de `mensajes`), bitácora `acciones` 184 KB (tope 5,000 ≈ 2 MB),
  `buzonAdjuntos` 104 KB (solo la ficha; el PDF va en uploads), SIRE resumen 41 KB, vigilancia 39 KB, ITF 20 KB, usuarios
  18 KB, `alertas.enviadas` 16 KB (se poda por fecha), fichas del Detalle SIRE 54 KB. Para ver el reparto real en el servidor:
  `sudo /opt/radar/deploy/peso-almacen.sh` (solo tamaños y cantidades, no muestra datos).
  ⚠️ Pendiente si vuelve a hacer falta: leer el almacén UNA vez por solicitud (hoy 3–4), no repetir `peligrosos`/`urgentes`
  en el buzón y pasar la bitácora a archivo. ⚠️ Regla: nada pesado y creciente debe guardarse dentro de store.json.
- `src/lib/sunat.ts` — consulta RUC. Proveedores: decolecta (default, token), apisnet, oficial SOL, mock. `SUNAT_PROVIDER=auto`.
- `src/lib/sire.ts` — SIRE (OAuth2). Ver detalle abajo.
- `src/lib/buzon.ts` — buzón vía **Playwright** (scraping del portal SOL). Ver abajo.
- `src/lib/declaracion.ts` — lee PDF de declaración mensual (**unpdf**, sin OCR) y la
  **compara con el SIRE** del mismo periodo. (Reemplazó al OCR/tesseract, ya eliminado.)
- `src/lib/declaracionAnual.ts` — lee PDF de **DJ anual (Formulario 710)** y arma el
  **comparativo año vs año** (Estados Financieros + Estado de Resultados). Parser
  "dirigido por casilla" (busca cada código de 3 dígitos y su monto vecino, maneja
  montos pegados al código tipo `78736359`). Detecta ejercicio (RENTA ANUAL YYYY / periodo
  YYYY13), RUC y razón social; resalta variaciones grandes como observaciones y avisa si el
  RUC del PDF ≠ el del cliente (posible cruce). `MAPA CASILLAS_710` (en el archivo) es ajustable.
- `src/lib/ocr.ts` — **OCR (tesseract.js)** para fotos de **deudas tributarias**: extrae texto,
  montos, claves y sugiere tipo de deuda. Panel `DeudasPanel.tsx`, ruta `deudas/route.ts`,
  entidad `Deuda` en types/db. (El OCR se reintrodujo solo para deudas; las DJ siguen por unpdf.)
- `src/lib/clasificacion.ts` — **Compras → cuenta automática**: clasifica cada proveedor por su
  **rubro** (actividad económica de decolecta, `consultarActividad` en sunat.ts) + reglas
  `REGLAS_CUENTA` (ajustables). Memoria **RUC→cuenta** a nivel estudio (`Store.cuentasProveedor`,
  `get/setCuentasProveedor`): lo confirmado se aprende. Panel `ClasificacionPanel.tsx` en Inicio,
  rutas `/api/clasificacion` (+ `/excel` para Contasis). Entrada = Excel del SIRE compras (RCE),
  parseado con `parseSireCompras`.
- `src/lib/cruceSire.ts` + `src/lib/xlsxIO.ts` (**exceljs**) — **Cruce SIRE vs sistema contable
  (Contasis)**: sube los Excel (SIRE RCE/RVIE + libros Contasis), empareja por serie‑número+RUC
  y compara base/IGV/total comprobante por comprobante; descarga el comparativo en Excel.
  Panel `CruceSirePanel.tsx` (suelto en **Inicio** vía `/api/cruce-sire`; también por cliente).
- `src/lib/analisisCompras.ts` — **Análisis de compras para RTP** (Libro Diario → clase 9 por
  función). Lee **todas las pestañas** (`parseLibroDiarioHojas`); agrupa por empresa (celda A1):
  varios meses de una empresa se combinan; un Excel con una pestaña por empresa (p. ej.
  "EGRESOS EMPRESAS OCT") da un análisis por empresa + el **consolidado del grupo**
  (`analizarGrupo`, `porEmpresa` = comparativo). Panel `AnalisisComprasPanel.tsx`
  (`/herramientas/analisis-compras`): con varias empresas abre en la 1.ª y descarga un ZIP con
  **un informe por empresa** (`/api/analisis-compras/por-empresa`, PDF o Excel); el consolidado
  queda como vista opcional.
- `src/lib/conciliacionSire.ts` — **Conciliación SIRE vs contabilidad por empresa** (sección al
  final del mismo módulo, `ConciliacionSireRtp.tsx`, `/api/analisis-compras/conciliacion` + `/excel`
  ZIP por empresa). **El SIRE no se sube**: se toma del módulo **Detalle SIRE** (caché
  `Cliente.sireDetalle["ventas-AAAAMM"]` / `["compras-AAAAMM"]` del cliente del estudio con el mismo
  RUC; periodo = el mes más frecuente del archivo contable o el elegido). Si falta, la UI enlaza a
  `/herramientas/detalle-sire?cliente=&tab=&periodo=` (o a `/clientes/nuevo?ruc=` si no está en
  Clientes) y se pulsa "Volver a conciliar". Subir el SIRE a mano queda como alternativa.
  **Ventas**: SIRE RVIE vs **Registro de Ventas** contable (Excel con una pestaña
  por empresa; empresa en A1, RUC en la fila 2; columnas Fecha · [T/D] · Documento "B002 0005839" ·
  R.U.C. · Afecto · IGV e IPM · Total). Llave = **tipo + serie + número** (las NC usan las mismas
  series que boletas/facturas); NC siempre en negativo en ambos lados. **Compras**: SIRE RCE vs
  Libro Diario (`diarioAComprobantes`: 42/46 = total, 4011 = IGV, resto = base). Cada SIRE se ubica
  en su empresa por RUC → razón social → asignación manual. 2.º paso: sueltos con mismo importe
  (+ tipo/fecha/cliente en ventas, + RUC proveedor en compras) = "Nº distinto". Motor: `cruceSire.ts`.
  **Subdiario aparte** (p. ej. misceláneos, campo `subdiario`, se sube después del análisis): NC u
  otros comprobantes que contabilidad registró fuera del Registro de Ventas y salen "Solo SIRE" se
  buscan por tipo + serie + número (`parseSubdiario`; `aplicarSubdiario`): si el monto cuadra pasan a
  OK (nota "subdiario"), si no, "Dif. montos". Estructura real (subdiario 09 MISCELÁNEOS, formato Libro
  Diario BAPU, una pestaña por empresa "VENT - SET - RTP", empresa en A1): cada asiento aplica la NC
  contra el comprobante original, ambos en la 12121001 — `CCB0010000010` (prefijo **CC** = nota de
  crédito) al Debe y `BVB0010005087`/`FTF…` al Haber. Solo se toman las CC/NC/ND; el otro documento
  del MISMO asiento (Sec. vuelve a 00001 en cada asiento) se muestra como "aplicada a". Avisa si el
  subdiario es de otro periodo que la conciliación. También acepta formato Registro.
  **Compras con REGISTRO DE COMPRAS** (2.ª sección del módulo: `<ConciliacionSireRtp libro="compras" />`, envía
  `libro=compras`): `parseRegistroComprasHojas` (una pestaña por empresa; empresa en A1, RUC en la fila 2, título
  "REGISTRO DE COMPRAS NOVIEMBRE DEL 2026" → `periodoTitulo`; columnas Fecha · Fecha Venc. · [tipo, sin título] ·
  Comprob. "F401 6643" · RUC · Proveedor · Base Imponible ×3 · Adquisiciones no Gravadas · I.G.V. ×3 · Otros · Total;
  la fila de totales no trae Comprob.). Llave = serie + número + RUC del proveedor; base = suma de las 3 bases,
  IGV = suma de los 3. El Registro de Compras manda sobre el Libro Diario (que sigue valiendo si no hay registro).
  **TODAS las pestañas salen como empresa, también las vacías** (pedido del dueño; igual en ventas con
  `parseRegistroVentasHojas(buf, true)`): lo que no está en contabilidad puede estar en el SIRE. Casos: contabilidad
  vacía + SIRE con datos = todo "Solo SIRE"; SIRE descargado SIN movimiento (caché con 0 filas, es válido:
  `sireDesdeDetalle(..., libro)`) = "Sin movimiento" o todo "Solo contable"; sin caché o sin cliente = fila gris
  "Falta descargar el SIRE" / "No está en Clientes" (`faltantes` con comprobantes y total contables; van también al
  Excel resumen y al PDF). Periodo de una pestaña vacía = título de la hoja o el más frecuente de todo el archivo.
  **Compras = solo el mes** (pedido del dueño; `separarMesesAnteriores`, se aplica tras `conciliar` solo en compras):
  las filas "Solo contable" con fecha de emisión de un mes ANTERIOR al periodo (p. ej. recibos de luz/agua de
  octubre registrados en noviembre) salen de la conciliación a `ConciliacionEmpresa.anteriores` (cuadro aparte en
  pantalla, hoja "Meses anteriores" del Excel de la empresa, columnas en el resumen y en el PDF) y se restan de los
  totales contables y de "Solo contable"; así el bloque del mes sirve para verificar que todo lo del mes está
  provisionado. Lo que SÍ está en el SIRE del periodo se queda aunque su fecha sea anterior (ese cruce es válido).
  Caso real: BA nov-2026 = 13 comprobantes del mes + 4 recibos (tipo 14) de octubre por S/ 1,118.68.
  **Análisis de cierre** (`analisisCierre` en `cronogramaSunat.ts`): vencimiento de la DJ mensual
  por último dígito del RUC (cronograma oficial `OFICIAL`, si falta = referencial), días hábiles y
  calendario que quedan desde hoy (Lima) o días de atraso, estado (periodo abierto / en plazo /
  urgente ≤3 hábiles / vence hoy / vencido) + lo que falta regularizar por empresa; va en la UI y
  en el Excel resumen. **Solo aplica al periodo por declarar (mes anterior a hoy) y al mes en curso**
  (`cierreAplica`; el mes en curso se cuenta hasta su vencimiento del mes siguiente, `enCurso`);
  meses pasados → `cierreNoAplica` (solo una nota). **Informe PDF = solo resumen**
  (`conciliacionHtml.ts`, `/api/analisis-compras/conciliacion/pdf`: KPIs + cierre + resumen por
  empresa, A4 horizontal); el detalle comprobante por comprobante va en el Excel ZIP.
  **Excel "sucio" (dic-2026; caso real: 6 archivos `RCE <empresa>.xlsx` y la pantalla se quedaba en «Conciliando…»)**: un
  Excel con formato hasta la última fila o una celda perdida en la última columna (XFD) declara una hoja de 1,048,576 ×
  16,384. Los lectores recorrían la hoja por ese tamaño (`eachRow({ includeEmpty: true })` + `getCell` hasta
  `ws.columnCount`): un archivo de 9 KB tardaba 35 s en `parseLibroDiarioHojas` y uno con 3,000 filas con formato agotaba
  la memoria (el servidor se reinicia). Ahora `src/lib/xlsxIO.ts` tiene la lectura robusta: `cargarLibro` (quita antes,
  con `aligerarXlsx`, las celdas y filas que solo tienen formato de las hojas de más de 3 MB de XML), `matrizDeHoja` (solo
  filas y celdas CON VALOR; fila N = índice N−1; máx. 200 columnas; corta ante un salto de más de 20,000 filas vacías) y
  `leerFilas`. La usan `hojasXlsx` de `conciliacionSire.ts` (además guarda la lectura por archivo: Registro de Ventas y de
  Compras comparten UNA carga) y `parseHoja` de `analisisCompras.ts`. La ruta ya no busca un Libro Diario en un archivo que
  es Registro de Compras ni cuando se concilia solo ventas. Un archivo por empresa cuya hoja se llama "Hoja1" y no trae el
  nombre en A1 toma como empresa el nombre del archivo (sin "RCE "/"RVIE "). Probado: lectura anterior = nueva en 15
  comparaciones; 6 archivos sucios por la ruta = 1.1 s. ⚠️ Regla: ningún lector de Excel debe recorrer `ws.rowCount ×
  ws.columnCount`; usar `matrizDeHoja` o `eachRow`/`eachCell` sin `includeEmpty`.
  **Moneda extranjera: NO se convierte** (corrección del dueño, dic-2026): el SIRE ya entrega base, IGV y total EN SOLES
  (Moneda y Tipo Cambio son informativos). Antes `sireDesdeFilas` multiplicaba esos montos por el tipo de cambio y los
  inflaba; se quitó. Vale para la conciliación SIRE vs contabilidad (ventas y compras), la proyección y Kallpa, que leen
  el detalle con la misma función. El tipo de cambio solo queda como dato informativo en el cruce.
- **Ingresos contables (cuenta 70) vs Detalle SIRE** (dic-2026, pedido del dueño; 3.ª sección del Análisis RTP:
  `IngresosSireRtp.tsx`, `POST /api/analisis-compras/ingresos` con `bloqueoModulo("analisis-rtp")`; **no consulta SUNAT**).
  Entrada = el reporte **«MOVIMIENTOS ACUMULADO POR CUENTAS»** de la cuenta 70 · Ventas que imprime el sistema contable
  (PDF de "Microsoft Print to PDF"; RTP tiene uno de más de 1,000 hojas). Por registro, dos líneas en `pdftotext -layout`:
  `" 1   03   0001 0000314/01/2026 EXAMEN MEDICO"` (Mes · Sub. · Comp. · Sec. de 5 dígitos PEGADO a la Fec. Reg. · Glosa) y
  `"12:00:00a.m. [glosa] [anexo] BVB0030008671  14/01/2026 12:00:00a.m.  [Debe]  Haber"` (Documento = prefijo BV boleta / FT
  factura / CC nota de crédito + serie de 4 + número; importe = VALOR DE VENTA sin IGV; ventas al Haber, NC al Debe: se decide
  por la columna donde termina el importe frente a los títulos «Debe»/«Haber» de esa página). Cada mes cierra con
  `Total del Mes <MES> debe haber`: la lectura se COMPRUEBA contra esos totales (`TotalMes.cuadra`, `resumen.lecturaCuadra`).
  · `src/lib/ingresosPdf.ts` (puro): `leerMovimientosCuenta(texto)`, `leerMovimientosMatriz(rows)` (el mismo reporte en Excel,
    por los títulos de columna; ⚠️ sin muestra real), `unirLecturas`, `conciliarIngresos(lectura, SireMes[])`.
    Llave = **tipo + serie + número** (`partirDocumento`), contra el SIRE de TODOS los meses a la vez (un comprobante registrado
    en un mes y declarado en otro concilia con la observación). Se compara el valor de venta (SIRE = Total CP − IGV; NC en
    negativo en ambos lados) con tolerancia `TOLERANCIA_INGRESO` = S/ 0.10. Varias líneas del mismo comprobante se suman.
    Estados: Conciliado · Diferencia de monto · Solo en contabilidad · **Sin SIRE del mes** (no verificable: falta el SIRE de ese
    mes, NO se cuenta como faltante) · **FALTA REGISTRAR** (está en el SIRE y no en el PDF). Solo se usa la cuenta 70…; lo que
    no es comprobante (ajustes) va a «Otros movimientos».
  · `src/lib/ingresosEntrada.ts`: se sube **un ZIP con todo o varios archivos**, de una o varias empresas (ZIP con carpetas y un
    nivel de ZIP dentro de ZIP; `descomprimirSeguro`; máx. 60 archivos subidos / 400 dentro / 95 MB). Cada archivo se reconoce
    por su contenido: PDF o Excel del reporte (empresa = primera línea del encabezado), **Detalle SIRE de ventas en Excel**
    (el de Radar o la propuesta bajada de SUNAT; hoja con «Serie del CDP»; la hoja «No incluidos / Excluidos» NO se lee) o TXT.
  · `src/lib/ingresosAnalisis.ts`: por empresa (`claveEmpresa` del nombre), el SIRE de cada mes = el SUBIDO en ese envío
    (por razón social o por el RUC del cliente) o, si falta, el guardado en `Cliente.sireDetalle["ventas-AAAAMM"]` del cliente
    con la misma razón social; un guardado antes del cierre del mes (`estadoDetalle`) = «SIRE incompleto» y no se usa. Meses a
    revisar = rango del título («ENERO A NOVIEMBRE 2026») + meses con movimiento + los del SIRE subido.
  · `src/lib/ingresosExcel.ts` (escritura POR FLUJO, `ExcelJS.stream.xlsx.WorkbookWriter`): Resumen (indicadores + cuadro por
    mes + situación del SIRE) · Conciliación · Diferencias de monto · Solo contabilidad · Sin SIRE del mes · Otros movimientos ·
    **FALTAN REGISTRAR (siempre la última hoja)**. Una empresa = un .xlsx; varias = ZIP con uno por empresa + `00-RESUMEN.xlsx`.
    La respuesta trae el archivo en base64 y, para la pantalla, solo los primeros 300 de cada lista.
  Caso real: SAN LUIS MEDIC ene–nov 2026 (8 páginas) = 396 comprobantes (355 BV, 6 FT, 35 CC), Debe 1,050.80 / Haber 11,745.35,
  los 7 «Total del Mes» exactos. Medido: PDF de 1,000 páginas = 8.7 s por la ruta; 55,000 comprobantes = leer 0.4 s, cruzar
  0.3 s, Excel 2 s (305 MB). Probado: 13 + 16 comprobaciones. ⚠️ El SIRE de las pruebas fue armado a partir del PDF: falta la
  primera corrida con el Detalle SIRE real de la empresa y con el PDF grande de RTP.
  De paso: `leerSire` (SIRE subido a mano en la conciliación) ya no lee la hoja «No incluidos / Excluidos» del Excel de Radar.
  **Primera corrida real (22-dic-2026: 7 PDF de RTP, 28.7 MB, 102,201 comprobantes) y lo que se corrigió con ella**:
  BA 4,508 · MBS 14,363 · RTP 46,510 · RTV 14,116 · SCP 6,675 · VIP 15,633 · SLM 396 comprobantes, todos leídos.
  · **Nombre de la empresa**: el reporte dice «RTP SAN CRISTOBAL S.A.C.» y en Clientes figuraba con el nombre de SUNAT,
    «…SOCIEDAD ANONIMA CERRADA» → no la hallaba ("Falta en 11 meses", sin RUC). `claveEmpresa` (analisisCompras.ts) ahora
    quita también las formas societarias escritas completas (`FORMA_SOCIETARIA`) y `buscarEmpresa(nombre, razones)` acepta
    además el nombre comercial tras un guion y, si es la ÚNICA candidata, un nombre recortado (lo avisa). También lo usa la
    conciliación SIRE vs contabilidad cuando no hay RUC. Sin coincidencia: etiqueta «No se halló en Clientes».
  · **Tipo CP «00» en el SIRE** (San Cristóbal VIP: boletas B001-23711 y B001-23716 salían a la vez como «solo en
    contabilidad» y «falta registrar»): SUNAT trae algunos comprobantes sin tipo. Lo que queda suelto en contabilidad se
    empareja por SERIE + NÚMERO contra los del SIRE con tipo «0»/vacío (nunca contra uno con tipo conocido: una boleta y una
    NC pueden compartir serie y número); toma el signo de contabilidad si el importe es el mismo; observación «En el SIRE
    figura con tipo de comprobante «00»». Igual en `conciliar` de ventas (conciliacionSire.ts).
  · **Excel por empresa**: además del ZIP, botón «⬇ Excel» en cada fila y «Excel de esta empresa» en el detalle (se saca en
    el navegador del mismo ZIP con `unzipSync`; la respuesta trae `excel` = nombre del archivo de cada empresa).
  · **Fecha de cada SIRE** (el dueño sospechaba que unos meses eran de hoy y otros venían del guardado): `SireMes.origen` /
    `guardado` → columna «SIRE guardado el» por mes (fecha y hora de Lima + "hoy / ayer / hace N días", ámbar si no es de
    hoy), «SIRE más antiguo» por empresa, y lo mismo en el Excel. El análisis NO consulta SUNAT: para actualizar un mes hay
    que extraerlo en Detalle SIRE con «Refrescar» (en «Rango de meses» lo ya guardado no se vuelve a pedir; ahora lo dice
    con su fecha). Probado: 7 + 7 comprobaciones nuevas, 13 + 16 anteriores sin cambios.
  · **Comprobante que SÍ está en contabilidad y salía «falta registrar»** (RTP: 11,698 por registrar; ejemplo «FTE00121944»
    = factura E001-21944, que en el SIRE figura igual): con las formas de línea conocidas el código se lee bien, así que la
    causa exacta en el PDF de RTP NO se pudo ver (no se tiene ese PDF). Se reforzó por tres lados: (a) el documento ya no se
    toma de una posición fija: se busca en TODO el registro (`RE_DOC` = prefijo BV/FT/CC/NC/ND/FA/BO/TK + serie de 4 +
    número), también pegado a la glosa o al anexo (`RE_DOC_FIN`), partido en dos palabras o en otra línea que el importe, y
    un salto de página ya no corta el registro; (b) **rescate** en `conciliarIngresos`: lo suelto en ambos lados se empareja
    si el documento contable TERMINA en serie + número del SIRE y el valor de venta es el mismo (también los movimientos de
    «Otros»), con la observación «Emparejado por serie, número e importe»; (c) avisos de lectura con EJEMPLOS: documentos no
    reconocidos, movimientos sin documento y «muchos sin emparejar en los dos lados». La pantalla muestra junto a cada
    comprobante cómo figura en el reporte contable. Probado: 8 comprobaciones + 6 formas de línea; el PDF real de SLM da lo
    mismo que antes. ⚠️ Si RTP sigue igual tras desplegar: pedir una página de su PDF o la captura de esos avisos.
  · **CAUSA REAL de los «faltan registrar» falsos (RTP: 11,698; en julio se reconocían 3,135 de 4,979) y lector POR POSICIÓN**:
    en el PDF cada registro es UNA línea y cada dato está en su columna, pero la GLOSA se ve recortada y su texto completo
    sigue en el archivo: si es larga («REVISION TECNICA VEHICULAR…», «ORDEN DE COMPRA N-…»; las cortas tipo
    «FT F007-0013960 /VTA-1» no) se monta sobre las columnas Anexo y Documento, y `pdftotext -layout` revuelve el código del
    comprobante con esa glosa (los importes sí salían: iban a «Otros movimientos»). Además la hora de Fec. Reg. se monta
    sobre el inicio de la glosa (por eso el texto en líneas daba dos líneas por registro). Ahora el lector principal es
    `leerMovimientosPalabras(paginasBBox(buf))`: `pdftotext -bbox` (pdfLayout.ts, por flujo; 1,000 págs = 6 s y 60 MB de
    salida) da cada palabra con su caja; se agrupan por fila (misma altura) y, **como pidió el dueño, para el cruce SOLO
    cuentan las columnas de la derecha**: Documento (palabras en su columna, de letra más chica que la del registro; si no,
    la que tenga forma de comprobante), Fec. Doc., Debe y Haber (importe por su borde derecho: antes del título «Haber» =
    Debe). La glosa no decide nada. `leerMovimientosCuenta` (texto en líneas) queda de respaldo: se usa solo si la lectura
    por posición no cuadra con los «Total del Mes» (`ingresosEntrada.ts`). Medidas del reporte real (puntos): Mes 27.7 ·
    Sub 40.6 · Comp 60 · Sec 84 · fecha 106.6 + hora 147.8 · glosa desde 145.6 · Documento 330 · Fec. Doc. 387.6 · Debe
    termina en 513 · Haber en 574.5 (títulos: Debe 476–496, Haber 535–559).
  · **Total del mes del sistema contable vs SIRE** (pedido del dueño): `ResumenMes.debePdf/haberPdf/netoPdf` = el «Total del
    Mes» que imprime el reporte, y `difTotal` = ese neto − valor de venta del SIRE; columnas Debe · Haber · Total sistema
    contable · Total SIRE · Diferencia y fila de totales, en pantalla y en la hoja Resumen del Excel.
    Dato real de RTP julio-2026: reporte Debe 22,101.94 / Haber 364,376.45 (neto 342,274.51) vs SIRE 342,274.46.
    Probado: lector por posición = lector de texto en el PDF real de SLM (396 movimientos iguales, 7 totales) + glosa larga
    montada sobre Documento (7 comprobaciones); ruta 16; PDF de 1,000 páginas = 10.7 s y 417 MB.
    ⚠️ Falta confirmarlo con el PDF real de RTP (no se tiene): tras desplegar, julio debe dar ~4,979 comprobantes.
  · **Número de comprobante MAL DIGITADO en contabilidad** (pedido del dueño; caso real RTV feb-2026: el SIRE tiene la boleta
    B002-9662 del 25/02 por 29.66 y contabilidad la registró como «BVB0020009668» en el asiento 03-1352 del 26/02; salía
    «falta registrar»). Estado nuevo `num-distinto` = «Registrado con otro número (verificar)», que NO cuenta como faltante.
    En `conciliarIngresos`, tras el cruce exacto: (1) **documento repetido en dos asientos** (`Doc.partes` = un tramo por
    Sub.-Comp.): si la suma no es la del SIRE pero una parte sí, el asiento que sobra se separa (`repetidoDe`; desempate por
    fecha más cercana a la del SIRE); (2) lo suelto en contabilidad se empareja con lo suelto en el SIRE si es el mismo tipo
    y serie, mismo valor de venta (±0.10) y fecha a ≤ 5 días, eligiendo el número más parecido (o misma numeración con otra
    serie). Índice por serie + importe + día y a lo más 60 por día (20,000 sueltos por lado = 3.4 s). La fila muestra el
    comprobante del SIRE, cómo figura en contabilidad (`numeroContable`) y el **asiento** (`asiento` = "Sub.-Comp.", la
    columna «Comprobante» de StarSoft) para ubicarlo; el asiento sale también en las demás listas y en el Excel (columnas
    al final + hoja «Con otro número»). Si el asiento repetido no tiene comprobante libre en el SIRE queda «solo en
    contabilidad» con la nota «Documento repetido…». Probado: 10 comprobaciones + las 51 anteriores + ruta 16.
  · **Comprobante DOS veces en contabilidad y DOS veces en el SIRE** (29-dic-2026; caso real San Cristóbal VIP abr-2026: la
    boleta B001-22327 está en los asientos 03-1101 y 03-1102 y el SIRE la trae con tipo 03 y otra vez con tipo «00»; salía
    a la vez «Documento repetido… solo en contabilidad» y «falta registrar»). Al separar el asiento que sobra
    (`dup|…`), se empareja con la línea del SIRE sin tipo de la misma serie y número si el importe es el mismo: los dos
    concilian, con la nota «está dos veces en contabilidad… y también dos veces en el SIRE: revisar si es un duplicado».
    Si el SIRE la trae una sola vez sigue como «Documento repetido». Probado: 4 comprobaciones + las 38 anteriores.
  · **Desglose de la diferencia de cada mes: de dónde sale** (29-dic-2026, pedido del dueño con su Excel de RTP San
    Cristóbal: «esa diferencia de marzo, ¿cómo la identificas?… desglósala en la hoja uno e indica de dónde sale»).
    `src/lib/ingresosDesglose.ts` (puro): `desglosarDiferencias(conc)` reparte la «Diferencia» de cada mes del cuadro (total
    del mes − SIRE) en renglones con su comprobante, asiento, valores e importe que explica: diferencia de monto · solo en
    contabilidad · registrado en este mes y en el SIRE de otro (+) · en el SIRE de este mes y registrado en otro (−) · falta
    registrar (−) · otro movimiento que no es comprobante (ventas) · gasto con el IGV incluido (compras) · céntimos de
    redondeo de lo conciliado (un renglón por mes) · «Sin identificar» para el resto: **la suma de cada mes SIEMPRE es la
    diferencia del cuadro**. Va en la hoja **Resumen** del Excel, debajo del cuadro por mes (`escribirDesglose`: el importe
    en la misma columna F de la «Diferencia»; máx. 500 renglones por mes, el resto en uno; columnas A y B más anchas) y en
    la pantalla (bloque plegable «Desglose de la diferencia de cada mes», 40 renglones por mes; `desglose` en la respuesta).
    Caso real (RTP ene–nov 2026, 58,202 comprobantes): marzo 60.37 = factura F007-14430 solo en contabilidad 59.32 + dos
    diferencias de 0.11 + 0.83 de céntimos en 49 comprobantes (las 3 NC que «faltan registrar» valen 0); febrero 453.41 =
    6 facturas solo en contabilidad; los 11 meses cuadran sin «sin identificar». Probado: 14 comprobaciones + las 58
    anteriores + ruta 10 + pantalla.
  · **Valor de venta del SIRE = sus columnas de valor, no «Total CP − IGV»** (29-dic-2026; el dueño comparó SUNAT, StarSoft
    y el comparativo: factura F001-234134 de RTP, mar-2026 → SUNAT «BI Gravada 1,639.82 · IGV 295.18», StarSoft 1,639.83 y
    el comparativo decía «Valor SIRE 1,639.72», diferencia 0.11). El SIRE extraído era el mismo que el de SUNAT: lo que
    fallaba era el cálculo. El «Total CP» de esa factura es 1,934.90 (trae 10 céntimos de redondeo del comprobante) y se
    restaba el IGV de ahí. Ahora `parseSireVentas` guarda `CompNorm.valor` = Valor Facturado Exportación + BI Gravada +
    Dscto BI + Mto Exonerado + Mto Inafecto + BI Grav IVAP (sin IGV, ISC, ICBPER ni otros tributos) y `valorSire`
    (ingresosPdf.ts) lo usa en ventas; si la fila no trae esas columnas o vienen en cero con total distinto de cero, cae a
    Total CP − IGV. Compras no cambia (gasto = Total CP − IGV). Efecto esperado en RTP: desaparecen las «diferencias de
    monto» de 0.11–0.15 y bajan los céntimos de redondeo. Probado: 5 comprobaciones + las 72 anteriores.
  · **El mismo reporte sirve para COMPRAS Y GASTOS** (29-dic-2026, pedido del dueño: «estos son los nuevos formatos para el
    análisis de RTP de compras y ventas contra el SIRE… úsalo para las de compras o gastos, con factura, fecha y monto»;
    archivos reales `BA COMPRAS/VENTAS NOVIEMBRE 2026 ACTUALIZADO.pdf` de BREVETES APURIMAC, ene–nov 2026). No es un módulo
    nuevo: la sección pasó a llamarse «Ventas y compras contables (reporte por cuentas) vs Detalle SIRE» (misma ruta
    `/api/analisis-compras/ingresos`, mismo componente). Quedó primero solo en la rama de trabajo; el dueño
    lo aprobó («Pasar a main», 29-dic-2026).
    – El reporte de gastos trae varias cuentas (92, 94, 95, 97) y una columna más, **«C. Cos.»** (centro de costo, entre
      Fec. Doc. y Debe → `MovCuenta.ccosto`); el Anexo va alineado a la derecha de su columna. NO trae el RUC del proveedor.
    – `porLibro` (`ingresosEntrada.ts`) parte cada lectura: cuenta 70 = **ventas**, las demás = **compras**
      (`ContableLeido.libro`); `analizarIngresos` arma una conciliación por empresa Y libro (`ResultadoEmpresa.libro`) y toma
      el SIRE subido o guardado de ese libro (`sireDetalle["compras-AAAAMM"]`). Se pueden subir los dos PDF juntos.
    – `conciliarIngresos(lect, sire, "compras")`: importe = Debe − Haber (valor de compra sin IGV). Prefijos del Documento
      (`PREFIJO_COMPRA`): FT factura · BV boleta · RC recibo de servicios (tipo 14) · CC/NC · ND · TK; "FTE0019654" =
      E001-9654, "RCS5AA76622435" = S5AA-76622435, físico todo dígitos = serie de 3 ("BV0042504" = 004-2504). **No son
      comprobantes del RCE y van aparte, agrupados** (`otrosGrupos`, `GRUPO_OTRO`): HO recibos por honorarios (el mismo
      E001-79 se repite entre personas), VR/TR vouchers de banco (ITF, comisiones, alquileres) y los asientos sin documento.
    – **Cruce por FACTURA + FECHA + MONTO**: como no hay RUC, el comprobante contable es documento + fecha del documento
      (dos proveedores pueden tener el mismo F001-653) y en el SIRE cada proveedor es un comprobante distinto
      (`candidatos`); entre los del SIRE con ese tipo, serie y número se elige: misma fecha y monto → mismo monto → misma
      fecha → el único que queda (`directos`). Monto = valor sin IGV o, si el gasto se registró con el IGV, el total («El
      gasto incluye el IGV»). Fecha distinta con el mismo monto concilia y lo avisa. Siguen valiendo «otro número»,
      «sin SIRE del mes» y «falta registrar» (que aquí advierte: una compra llevada a un activo o a existencias no está en
      este reporte). En compras la «Diferencia» del mes compara solo los comprobantes (el «Total del Mes» incluye
      honorarios y bancos).
    – Voucher de banco cuya glosa empieza con un comprobante ("FT F001-280 / …", `comprobanteEnGlosa`): si ese comprobante
      NO está con su propio documento entra al cruce con la factura de la glosa (nota «Registrado desde el voucher de
      banco…»); si ya está, va al grupo «…cita un comprobante que YA está registrado… revisar» (caso real: 26 vouchers por
      S/ 1,102.20 con importes que no son los de la factura citada).
    Caso real leído: compras = 790 movimientos, los 44 «Total del Mes» exactos, 261 comprobantes (186 FT, 48 RC, 27 BV),
    225 honorarios (S/ 200,502.60), 295 vouchers de banco; ventas = 4,928 líneas, 4,927 comprobantes, 11 totales exactos.
    Probado: 16 comprobaciones (PDF reales + SIRE de compras ARMADO con casos sembrados), 10 por la ruta, pantalla, y las 52
    anteriores de ventas sin cambios. ⚠️ Falta la corrida con el Detalle SIRE de compras REAL: ahí se verá cómo calzan los
    recibos de servicios (tipo 14) y si el gasto va con o sin IGV. El módulo «Registro de Compras (StarSoft) vs SIRE» sigue.
- **Registro de Compras (StarSoft) vs Detalle SIRE de compras** (dic-2026, pedido del dueño; 4.ª sección del Análisis RTP:
  `ComprasSireRtp.tsx`, `POST /api/analisis-compras/compras-sire` con `bloqueoModulo("analisis-rtp")`; **no consulta SUNAT**).
  Entrada = el «REGISTRO DE COMPRAS» que StarSoft exporta a Excel, **una pestaña por MES** (ENE…NOV) de una empresa (caso
  real `RTP COMPRAS ANUALES.xlsx`: 11 hojas, 1,142 comprobantes) o una por empresa; se suben **varios Excel o un ZIP con
  todo**, de una o varias empresas (mismos topes que ingresos; `expandir` de `ingresosEntrada.ts`). Cada hoja: fila 1 razón
  social + "REGISTRO DE COMPRAS ENERO DEL 2026", fila 2 RUC; títulos Fecha · Fecha Venc. · [tipo, sin título] · Comprob.
  "F001 123427" · RUC · Proveedor · Base Imponible ×3 · Adquisiciones no Gravadas · I.G.V. ×3 (o ×4 con «I.G.V. Ley N.° 31556»
  + una columna «Tasa IGV» que NO es importe) · Otros Tributos · Total · Doc. Refe. · T. Camb. · **Comp. Con "04 - 0001" = el
  asiento**; la última fila (sin Comprob.) trae los totales → la lectura se COMPRUEBA contra ella (`RegistroMes.cuadra`).
  · `src/lib/comprasSire.ts` (puro): `leerRegistroCompras(rows, hoja, archivo)`, `partirComprobante` ("001  274" físico,
    "118  2026 167542" DUA = aduana · año · número, "5444901" sin serie), NC (tipo 07) siempre en negativo en los dos lados,
    `conciliarCompras(empresa, ruc, registros, SireMes[], apoyo)` contra el SIRE de TODOS los meses a la vez. Pases: (1) tipo +
    serie + número + RUC · (2) mismo proveedor, serie y número con otro tipo · (3) mismo tipo/serie/número con otro RUC e igual
    total · (4) mismo proveedor, número y total con otra serie · (5) mismo proveedor y total, fecha ≤ 5 días, otro número
    (4 y 5 = `num-distinto`, «verificar»). Se compara TOTAL e IGV con `TOLERANCIA_COMPRA` = S/ 0.10; en moneda extranjera la
    diferencia se explica por el tipo de cambio (el SIRE ya viene en soles). Estados: ok · dif-monto · num-distinto ·
    solo-contable · **sin-sire** (falta el SIRE del mes de emisión, del vencimiento o del registro: no verificable, NO es
    faltante) · falta-registrar. Un comprobante anotado dos veces = «Registrado dos veces». Serie numérica = comprobante
    físico (la propuesta del SIRE normalmente no lo trae). Meses de **apoyo** = anteriores al primer registro en los que se
    emitió algo (hasta 12 atrás): su SIRE solo sirve para encontrar esos comprobantes, lo que falte de ellos no se informa.
  · `src/lib/comprasSireAnalisis.ts`: `leerEntradasCompras` (cada hoja por su contenido: Registro de Compras, Detalle SIRE de
    compras —«Serie del CDP», sin la hoja «Excluidos»— o TXT) y `analizarCompras` (empresa por el RUC de la hoja → Clientes;
    si no, por nombre con `buscarEmpresa`; SIRE de cada mes = el subido o `Cliente.sireDetalle["compras-AAAAMM"]`; guardado
    antes del cierre = «incompleto», no se usa).
  · `src/lib/comprasSireExcel.ts` — **formato pedido por el dueño (su «Cruce SIRE vs Ventas»)**: hoja **Resumen** (1. cuadro
    por mes con FÓRMULAS: Comprob. en SIRE · Están en contabilidad · Faltan · Total SIRE · Total contable · Diferencia · Total
    que falta · IGV que falta · Resultado; 2. compras de contabilidad que no figuran en el SIRE por situación y tipo; 3. cuadre
    con el total del registro; Notas), hoja **Faltan en contabilidad** (A falta registrar · B en contabilidad y no en el SIRE ·
    C diferencias de monto · D con otra serie o número; con asiento y comentario) y hoja **Todos los comprobantes** con filtro.
    Arial, encabezados azul 1F3864, totales E7EBF3, A en rojo claro, B en amarillo. Varias empresas = ZIP + `00-RESUMEN.xlsx`.
  Probado: registro real leído exacto (las 11 filas de totales) + SIRE ARMADO a partir de él con casos sembrados = 20
  comprobaciones; ruta 16 (Excel solo, registro partido en dos Excel + SIRE subido, ZIP con dos empresas, 401, 422); pantalla.
  ⚠️ Falta la primera corrida con el Detalle SIRE de compras real de RTP: ahí se verá cómo trae SUNAT los recibos de
  servicios (tipo 14), los documentos de bancos y la DUA, y habrá que afinar las llaves si no calzan.
  **Primera corrida real (BREVETES APURIMAC ene–nov 2026: 244 en SIRE, 243 en contabilidad, 1 falta)**: recibos tipo 14,
  facturas y bancos calzan. Hallazgo: junio estaba guardado en Detalle SIRE **SIN MOVIMIENTO (0 comprobantes)** y el registro
  de junio tenía 18 → salían como «B. en contabilidad y no en el SIRE» y el dueño no entendía por qué si el cuadro 1 decía
  «completo». Ahora un mes «sin movimiento» cuyo registro SÍ tiene comprobantes es **dudoso** (`MesCompra.dudoso`, `dudosos`
  en `conciliarCompras`): sus comprobantes quedan «no verificables» con la nota «…guardado SIN MOVIMIENTO… vuelve a extraerlo
  con Refrescar», el Resultado del mes sale en rojo («SIRE sin movimiento y N en el registro: volver a extraerlo») y hay un
  aviso. Sin registro ese mes, «sin movimiento» sigue siendo válido. En el Excel, el cuadro 2 une A:C y D:E (el texto se
  cortaba: una celda con "" no deja desbordar). Probado: 7 comprobaciones + las 20 anteriores.
- **Empresas de SIMULACIÓN** (`src/lib/demo.ts`, `demoRutas.ts`, panel `DemoSupremo.tsx` en Supremo,
  `/api/demo`): 4 empresas ficticias (RUC 20 sana, RUC 20 con riesgos, RUC 10 con negocio, RUC 10
  sin negocio) con datos en todos los módulos (SUNAT, SIRE resumen/detalle/estado, buzón, DJ mensual
  vs SIRE, DJ anual, deudas y F36, ITF, diagnóstico, Visor). Id `demo-…`, `Cliente.demo = true`, RUC con
  dígito verificador INVÁLIDO (no existen). Las rutas que consultan SUNAT responden con datos simulados
  (`esClienteDemo` / `demoNoDisponible` / `esRucDemo` en RTT y honorarios); `getSolPass` da la clave por
  cargada; la tarea nocturna las excluye. Ruta nueva que consulte SUNAT → agregar el control demo.
  **Modo grabación** (`Usuario.modoGrabacionHasta`, 12 h, `setModoGrabacion`, acción "grabacion" en
  `/api/demo`): `listClientes(ownerId)` devuelve solo las empresas demo (Clientes, Dashboard,
  buscador, notificaciones, selectores) y `getVisorMatriz` solo sus cuadros. La tarea nocturna usa
  `listClientes(id, { todos: true })` para no perder alertas reales.
  **Acceso para otras cuentas**: el supremo lo habilita por correo (Supremo → Modo simulación → "Dar
  acceso", `/api/supremo/demo-acceso`, `setPermisoDemo`): `Usuario.permisoDemo = true` + plan
  **equipo** sin vencimiento (todos los módulos, sin utilitarios). Esa cuenta ve "Modo simulación" en su
  menú (`/simulacion`) y usa `/api/demo` (crear/regenerar/borrar SUS empresas demo, ids
  `demo-<clave>-<sufijo>`; modo grabación). Las del supremo siguen como `demo-<clave>`.
- **Proyección tributaria** (UTILITARIO, clave `proyeccion`, `/herramientas/proyeccion`; solo supremo o
  cuentas con el utilitario habilitado; `ProyeccionPanel.tsx`). **No consulta SUNAT**: se elige empresa +
  periodo y arma el informe con lo YA generado: (1) SIRE del mes = resumen de la ficha (Reporte analítico,
  `Cliente.sire`) y (2) Detalle SIRE ventas/compras (`Cliente.sireDetalle`). El paso 1 de la pantalla muestra
  qué falta y enlaza a `/clientes/[id]` y a `/herramientas/detalle-sire?cliente=&tab=&periodo=`; al volver a
  la pestaña se vuelve a comprobar. `src/lib/proyeccion.ts` (`armarProyeccion`): análisis del detalle (por
  tipo de comprobante, top 10 clientes/proveedores, NC, moneda extranjera a soles), **cuadre resumen vs
  detalle** y base del cálculo ("resumen" o "detalle"; si no cuadran o falta el resumen, usa el detalle).
  Cálculo en `src/lib/planeamiento.ts` (puro, tipo PDT 621): IGV = débito − crédito − **saldo a favor del
  mes anterior (casilla 145, MANUAL: "No tiene / Sí tiene" + monto)** − percepciones − retenciones → IGV a
  pagar o saldo a favor siguiente; renta = pago a cuenta según régimen (`regimenSugerido` por
  `sunat.tributos`, editable): General coeficiente o 1.5 %, MYPE 1 % hasta 300 UIT del año (`UIT` ajustable)
  y luego coeficiente/1.5 %, RER 1.5 %, Nuevo RUS cuota fija, sin negocio = nada. + vencimiento
  (`analisisCierre`) y recomendaciones. Datos manuales por periodo en `Cliente.planeamiento[AAAAMM]`
  (`setPlaneamiento`); un mes sin datos sugiere el saldo que dejó el anterior. API `/api/proyeccion`
  (GET datos, POST guardar) y `/api/proyeccion/pdf` (informe A4, `proyeccionHtml.ts`), con
  `bloqueoModulo("proyeccion")`. (Antes fue la sección 7 de la ficha; se movió al utilitario.)
  **El saldo a favor solo cubre el IGV, nunca la renta** (corrección del dueño, dic-2026; caso real: MYPE, pago a cuenta
  S/ 41.86 y «(−) Saldo a favor de renta (41.86)» → renta a pagar 0). Antes había un dato «Saldo a favor de renta» (a mano,
  o cargado solo de la casilla 303 del 621 declarado en el Agente Documentos de Kallpa, y `creditosDe621` lo arrastraba) que
  se restaba del pago a cuenta. Se quitó de todo: `calcularPlaneamiento` da `rentaAPagar = pagoACuenta`
  (`saldoFavorRentaAplicado` queda en 0), sin campo ni fila en la pantalla, el PDF, el borrador del PDT 621 (casilla 303) ni
  los créditos de Kallpa. `EntradasPlan.saldoFavorRenta` se conserva solo porque hay periodos guardados; se ignora.
- **Detalle SIRE — NO INCLUIDOS (rechazados) en el mismo Excel**: tras extraer el detalle, el panel hace una
  2.ª consulta (`soloNoIncluidos: true` en `/api/clientes/[id]/sire-detalle` → `consultarNoIncluidosSire` en
  `sire.ts`): ventas = "Propuesta / No incluidos" (comprobantes RECHAZADOS y otros que SUNAT dejó fuera);
  compras = "Excluidos". Se guardan en `Cliente.sireDetalle[clave].noIncluidos` (aparte: NO cuentan en
  conciliaciones ni en la proyección) y el Excel (`/api/sire-detalle/excel`) los pone en otra hoja
  ("Ventas - No incluidos" / "Compras - Excluidos"). Si SUNAT no entrega la lista, el detalle queda igual y
  sale una nota. ⚠️ **Rutas POR CALIBRAR con una empresa real** (Modo diagnóstico las muestra bajo
  "---- no incluidos ----"): candidatas `/rvie/propuesta/web/noincluidos/{periodo}/exportanoincluidos…` y
  `/rce/propuesta/web/excluidos/{periodo}/…`; se fijan con `SIRE_NOINCLUIDOS_VENTAS_PATH` /
  `SIRE_NOINCLUIDOS_COMPRAS_PATH`. `exportarPropuesta(..., { seguirEn4xx: true })` prueba el siguiente
  candidato ante 4xx solo en esta consulta (la propuesta normal no cambió).
  Una lista VACÍA solo se da por cierta si SUNAT respondió 200 (archivo/ticket) o con su código 1070; un
  "no encontrado" genérico = "no confirmado" (nota ámbar, no se guarda). Lo guardado lleva
  `v = VERSION_NO_INCLUIDOS` (2); lo de una versión anterior se vuelve a consultar. Caso real pendiente:
  NC F007-130 (cliente 20429350264) figura como rechazada en SUNAT y la v1 dijo "ninguna".
  **Los no incluidos/excluidos son OPCIONALES y en segundo plano** (pedido del dueño: la extracción tardaba ~5 min
  esperando esa 2.ª consulta, incluso con el detalle ya guardado): ya no se piden solos tras extraer; hay un botón
  "Consultar excluidos / no incluidos" que no bloquea el botón Extraer ni el Excel (`niBusy`, `periodoVisto` evita
  pisar otro mes). Si ya están guardados (v2) salen directo.
- **Detalle SIRE — detalle guardado ANTES del cierre del mes = INCOMPLETO** (dic-2026; caso real RTP San Cristóbal ventas
  202611: el Excel de Radar traía 3,244 comprobantes y terminaba el 23/11; la propuesta bajada de SUNAT, 4,515). El detalle
  se guarda la primera vez y luego se sirve de lo guardado; si se extrajo con el mes abierto, quedaba así para siempre.
  `src/lib/sireDetalleEstado.ts` (puro): `cierreDePeriodo` = día 2 del mes siguiente 00:00 de Lima (SUNAT incorpora los
  comprobantes al día siguiente) y `estadoDetalle(periodo, at)` → `parcial` (guardado antes del cierre), `enCurso` (el mes
  aún no cierra) y la frase del aviso. En `/api/clientes/[id]/sire-detalle`: detalle parcial + llega la Clave SOL → se
  vuelve a extraer SOLO (la respuesta trae `reemplazo` con lo que tenía el guardado); sin clave o si SUNAT falla → se entrega
  lo guardado con `parcial`, `avisoParcial` (y `errorActualizar`) y la pantalla lo muestra en un cuadro rojo. Mes en curso:
  lo extraído en las últimas 6 horas se reutiliza; aviso ámbar "trae lo emitido hasta el día anterior". El ZIP por rango
  marca la fila en rojo ("INCOMPLETO: se guardó el…"), la **conciliación SIRE vs contabilidad no usa un detalle parcial de
  un mes ya cerrado** (faltante `detalle-parcial`: "SIRE incompleto: volver a extraer"; en el mes en curso concilia con un
  aviso) y la proyección lo avisa. Además, en `sire.ts` (por si SUNAT entrega menos de lo debido): `descomprimirSiHaceFalta`
  une TODOS los .txt del ZIP (antes solo el primero), se bajan TODOS los `archivoReporte` del ticket (`unirPartes`, el
  encabezado una sola vez), no se descarga mientras SUNAT diga que el ticket sigue en proceso aunque ya muestre el nombre
  del archivo, y se guarda `informados` (cntCPInformados del ticket) para compararlo con las filas leídas.
  Probado con un SUNAT simulado (`SUNAT_TOKEN_URL` / `SIRE_API_BASE` apuntando a un servidor local): 9 + 12 + 3
  comprobaciones. ⚠️ No se pudo ver la fecha de guardado del caso real ni probar contra SUNAT: si tras volver a extraer
  siguen faltando comprobantes, revisar con Modo diagnóstico el `archivoReporte` del ticket y `informados`.
- **Detalle SIRE — rango de meses → ZIP** (`DetalleSirePanel.tsx`, pestaña "Rango de meses (ZIP)"): Desde/Hasta
  (máx. 24 meses); extrae mes por mes con la misma ruta (`pedirPeriodo`: lo guardado sale al instante, lo demás se
  pide a SUNAT esperando el ticket) y al final llama a `POST /api/sire-detalle/zip` `{ clienteId, tipo, periodos }`,
  que NO consulta SUNAT: arma un Excel por mes desde `Cliente.sireDetalle` (`src/lib/sireDetalleExcel.ts`, el mismo
  de `/api/sire-detalle/excel`) + `00-RESUMEN.xlsx` (comprobantes, Total CP, excluidos, situación). Si un mes
  falla, se vuelve a pulsar y solo se reintenta ese.
- **Detalle SIRE — aviso de demora de SUNAT** (`DetalleSirePanel.tsx`): si la conexión se corta mientras
  SUNAT genera la propuesta, o SUNAT sigue "en proceso" tras el 2.º intento, o el servidor recibe de SUNAT
  `fetch failed`/5xx/429, sale una VENTANA "SUNAT está demorando — Por demoras de carga de SUNAT, las
  descargas del SIRE se están demorando". Los cortes de conexión se reintentan solos (hasta 3 seguidos; SUNAT
  retoma el mismo ticket). Un rechazo de credenciales NO abre la ventana: muestra el error de SUNAT.
- **Conciliación bancaria de 3 vías** (utilitario `conciliacion`, `/herramientas/conciliacion`; reemplazó al
  módulo anterior de extracto PDF + libro banco): `src/lib/conciliacionCaja.ts`, `ConciliacionPanel.tsx`,
  `/api/conciliacion`. Tres cargas en Excel (.xlsx, exceljs): **Contabilidad** (Registro de Ventas StarSoft:
  Fecha · [T/D] · Documento · R.U.C. · Nombre · Total · Referencia), **Caja virtual** (tramas de cobranza: por
  voucher SUBDIARIO+COMPROBANTE una línea de dinero en cuenta 10… —efectivo del día por sede, o una
  transferencia con su N° de operación— y debajo los comprobantes que cancela en cuenta 12…; NC = Debe en 12…)
  y **Bancos** (varios archivos u hojas, una por cuenta; columnas Cargo/Abono o Importe con signo). Cada hoja se
  reconoce por sus encabezados (`tipoDeHoja`), así que un solo Excel con todas las pestañas también sirve.
  Vínculo: comprobante ─(serie+número, `claveDoc`)→ cobro ─→ banco. Cobro→banco (`conciliarTresVias`):
  (A) N° de operación · (A2/A3) nombre del cliente en el concepto del banco + monto, ±3 días (`puntosNombre`,
  tolera la última palabra cortada) · (B) efectivo = depósito de monto exacto en 0–7 días · (C) transferencia misma fecha y
  monto, desempate por nombre del cliente en el concepto; varias iguales = "cuadran en conjunto" · (D) ±3 días ·
  (D2) monto único con abono posterior · (E) efectivo en dos depósitos · (F) depósito tardío. Lo no vinculado =
  **"No conciliado"** (pedido del dueño: no usar "por cobrar" ni reglas de plazo) con motivo; pistas: depósito
  con diferencia (±3 % / S/ 50), "fin de mes" (cobro de los últimos 6 días: el depósito puede estar el mes
  siguiente) e "inicio de mes" (abono de los primeros 6 días: ventas del mes anterior). `porFecha`: por día,
  ventas (contabilidad) vs caja (efectivo + transferencias) y cuánto de esa caja llegó al banco y cuándo.
  **Salida simple en UNA hoja** (pedido del dueño): `unificada` (`FilaUnica`) = la misma fila en tres bloques,
  Contabilidad · Caja virtual · Bancos, con el **punto en común** resaltado en dorado: ★ el comprobante
  (contabilidad ↔ caja) y ◆ el total del cobro + fecha o N° de operación (caja ↔ banco), más las columnas
  "Punto en común" que dicen con qué se concilió. Al final van los abonos del banco sin cobro y los cargos.
  Si una transferencia se concilió solo por fecha y monto y el nombre del banco NO es el del cliente (caso real:
  boleta de CAMPOS RAMIREZ FLAVIO ↔ "ABONO INMEDIATO 002 MARIA D"), la fila queda Conciliada pero con la
  observación "El nombre que trae el banco no es el del cliente… Verificar" (≈ 40 % de las transferencias).
  **Contabilidad también desde el Libro Diario** (`parseDiario`; hoja reconocida por "Sec. | Cuenta | … | Debe |
  Haber"): cada venta es un asiento del subdiario 03 con el comprobante en la 12… ("BVB0010007472": prefijo BV/FT/
  CC + serie + número; Debe = total, NC = Haber), IGV en 40…, ingreso en 70…; la fecha sale de Fec.Doc. (la de la
  cabecera llega con día/mes cruzados). Solo cuentan los asientos con 12…/13… y además 70…/40… (otros subdiarios
  se ignoran con aviso). El Diario NO trae el nombre del cliente: solo, las transferencias iguales del mismo día
  cuadran "en conjunto"; con el Registro además (la casilla 1 acepta los dos) manda el Registro y el Diario hace de
  control cruzado (avisos de faltantes o importes distintos). Caso real: diario oct-2026 = Registro, 1,640 de 1,640.
  **Extracto conciliado** (formato de las conciliaciones manuales del cliente, ej. abril): una hoja por cuenta
  ("Banco <cuenta>") y pestaña en pantalla, con el extracto en el orden del banco + columna CONCILIACIÓN
  (`FilaBanco.conciliacion`) = la glosa del cobro de la caja ("CANCELA BV B0010007472 - TRANS.BBVA RTV ICA",
  "DEP. X VTAS 01/10/2026 EFECTIVO RTV ICA"); cargos: solo sugerencia evidente (`sugerirCargo`: ITF, comisión,
  HABER TLC = haberes), el resto lo completa contabilidad.
  Excel: Conciliación (hoja única) · Banco <cuenta>… · Resumen · Por fecha. Pantalla: pestañas Conciliación (con
  "Solo lo no conciliado" y buscador), Extracto conciliado y Por fecha. Caso real de calibración:
  RTV San Cristóbal oct-2026 (1,640 comprobantes → 1,493 conciliados). Limitación: el N° de operación de la
  caja casi nunca está en el extracto del BBVA y el concepto viene cortado a 28 caracteres.
- **Caja virtual · reportes por sede** (UTILITARIO, clave `caja-virtual`, `/herramientas/caja-virtual`; `src/lib/cajaVirtual.ts`,
  `CajaVirtualPanel.tsx`, `/api/caja-virtual`). Automatiza `cajavirtualvip.com` (web propia del grupo: PHP + jQuery, sin
  captcha; base ajustable con `CAJA_VIRTUAL_URL`). Con UNA sesión baja, de cada sede (cada "lupa" de Consulta Ingreso →
  Totales por Mes) y cada día del rango: el **PDF** y el **Excel** del reporte de ingresos y los archivos de la
  **carpeta pública de Google Drive** de ese día (REPORTE, DEPÓSITO, YAPE).
  Mecánica (leída del JavaScript de la web y probada contra una réplica local; el `diag` del supremo muestra cada paso): ingreso `GET data/clsusuario.php?tarea=1&usuario=&pass=` →
  "true"; selección `…?tarea=2&empresa=&sede=&fecha=DD/MM/AAAA&tc=3.22&nomempresa=&nomsede=&rubro=`; consulta
  `POST data/clsingreso.php tarea=5&cedula=3|2&idresponsable=&fechaini=&fechafinal=&idcorredor=&codempresa=&codrubro=`
  (3 = totales por mes, una fila por sede; 2 = días de esa sede; responde un objeto JavaScript, a veces con llaves sin
  comillas → `leerLista`); PDF `pdf/pdf_reporteIngresoMatriculaResponsablertp.php?idingreso=&respon=&sede=&fechaing=&estadoing=&vempresa=&codrubro=`;
  Excel `caja_reporteingresomatricularesponsableexcelx.php?…`; Drive = `keygoogledrive` de cada día.
  `conectarCaja` usa el navegador (Playwright) SOLO para ingresar y leer los combos dependientes de `index2.php`
  (`#cboEmpresa → #cboRubro → #cboSede`); después todo son pedidos directos con la cookie, que queda en memoria 30 min
  (`sesiones`, ligada al usuario de Radar). `entrar` lee de `caja.php?web=caja_consultaingreso…` el rol, `codempresa`,
  `codrubro` y las rutas de PDF/Excel (así sirve para las otras empresas si su pantalla usa otros nombres).
  Drive sin cuenta: lista con `drive.google.com/embeddedfolderview?id=` y baja con `uc?export=download&id=`;
  `listarDrive` acepta el código o el enlace completo, entra a subcarpetas (2 niveles), reintenta ante 429/5xx y
  distingue no existe / privada / sin código (el motivo sale agrupado en pantalla y en `00-PENDIENTES.txt`).
  **Primera corrida real (nov-2026): OK** — ingreso, 7 empresas con sus rubros y sedes, RTP Andahuaylas oct-2026
  = 26 días y 131 archivos; RTP ATE bajó PDF y Excel de 20 días pero ninguna carpeta de Drive: sus carpetas existen pero están vacías.
  La clave NO se guarda. El navegador arma **un ZIP por sede** día por día (`accion: "dia"` devuelve un ZIP chico;
  3 en paralelo, reintento por día): carpeta `AAAA-MM-DD/` con PDF, Excel y `drive/`, más `00-RESUMEN.csv` y
  `00-PENDIENTES.txt` con lo que no se pudo bajar. Límite: 12 conexiones por hora por usuario.
- **Relación N° de operación ↔ comprobantes** (en Conciliación bancaria: `OperacionesCajaPanel.tsx`,
  `/api/conciliacion/operaciones`, `src/lib/cajaOperaciones.ts`). Entrada = los ZIP de "Caja virtual · reportes por
  sede" (uno por sede; el navegador manda solo el Excel de cada día y los PDF del Drive que no son `REPORTE…`).
  **Excel del día** ("REPORTE DE CAJA DIARIO", `leerReporteCaja`): encabezado en la fila que empieza con "Item."; por
  comprobante: Doc. (FAC/BOL) · Nro. Comprob. · Tipo Pago (EFECTIVO · YAPE · DEPOSITO · VISA · DEV. NOTA CREDITO) ·
  Banco/Fecha Visa · Nro. Operacion (vacío en efectivo; en Visa "AP-442013") · Cobro Total; un comprobante puede
  salir en dos filas. **Voucher del depósito** (`drive/DEPOSITO dd-mm-aaaa.pdf`, escaneado): `paginasDelPdf`
  (`pdftoppm` de poppler-utils —agregado al Dockerfile—; si no está, los JPEG incrustados) → OCR (`crearLector`,
  tesseract "spa"; `TESSDATA_DIR` para usar el modelo local) → `leerVoucher`: BBVA cajero "02/10/2026 11:59:09 2456
  000000041549" + "MONTO DEPOSITADO : S/ 1,630.00"; BBVA ventanilla sin N° (se muestra "CLAVE …"); BCP "OP-0916720".
  `operacionLimpia` quita los ceros de relleno y corrige el primer 0 leído como 9; `numOcr` tolera "1.810.00".
  Regla: **todo el EFECTIVO del día = el depósito del voucher de ese día** (estado Cuadra / Diferencia / Sin voucher,
  con la nota del voucher si explica la diferencia); lo demás sale con el N° de operación del reporte ("Según caja
  virtual"). Excel: Comprobantes por operación · Operaciones · Resumen · Sin operación · Otros documentos del Drive.
  Caso real: RTP Andahuaylas oct-2026 = 26 depósitos leídos, 25 cuadran y 1 con S/ 80 de diferencia explicada en el
  voucher (boleta anulada); RTP ATE = 19 días de efectivo sin voucher (sus carpetas de Drive están vacías).
  **Conciliación en 3 fases con los ZIP + bancos en PDF/Word** (pedido del dueño: contabilidad ↔ caja virtual por
  el COMPROBANTE; caja virtual ↔ bancos por el N° DE OPERACIÓN). En `ConciliacionPanel` la casilla 2 acepta los ZIP
  por sede (todas a la vez) o el Excel de tramas, y la 3 acepta `.xlsx`, `.pdf` y `.docx`.
  · `src/lib/cajaZipCliente.ts` (navegador): `analizarZipCaja` reduce cada ZIP y lo manda a
    `/api/conciliacion/operaciones` POR TANDAS (≤ 5 MB / 8 días), une las partes y guarda el resultado en memoria
    (el mismo ZIP no se vuelve a leer; lo comparte con `OperacionesCajaPanel`). El análisis viaja luego en el campo
    `cajaZip` (JSON) de `/api/conciliacion` (`sanearSedes`).
  · `src/lib/conciliacionEntradas.ts`: `cobrosDeCajaZip` (efectivo = un cobro por día y sede con su `voucher`
    {operacion, fecha, monto, diferencia, obs}; Yape/depósito/Visa = un cobro por N° de operación; "DEV. NOTA
    CREDITO" = aplica la NC; filas con cobro 0 se ignoran) · `movsDePdf` (1.º BCP con `parseEstadoBcp`; si no, lectura
    genérica por líneas `movsDeLineas`, que COMPRUEBA cada fila con la cadena de saldos y, si no puede, lo avisa) ·
    `movsDeWord` (tablas del .docx leídas del XML con fflate —p. ej. FECHA · DESCRIPCIÓN · NUM OP · HORA · CARGO /
    ABONO · SALDO, el formato del utilitario banco-word—; tablas partidas por página se unen; sin tablas = por líneas).
    Fechas sin año ("02-10") = "0000-MM-DD" hasta fijar el año con el periodo del extracto o el de las ventas.
  · Motor (`conciliarTresVias`), reglas para la caja por ZIP (`Cobro.origen === "reporte"`; las tramas no cambian):
    (V1) N° de operación del voucher + monto depositado · (V2) fecha y monto del voucher (0–3 días), prefiriendo la
    oficina del banco de esa sede. El efectivo CON voucher solo se cruza por (V); si el voucher es posterior al último
    movimiento del extracto, lo dice ("figurará en el extracto siguiente"). Efectivo SIN voucher: solo monto exacto en
    0–7 días contra abonos en efectivo y queda con "Verificar" (sin dos depósitos ni depósito tardío). `apto(c, m)`:
    canal del abono (`canal`: efectivo = "DEPOS. EN CTA" / "INGRESO EN EFECTIVO"; billetera = "PLIN QR" / "ABONO
    INMEDIATO"; otro), oficina → sede (`sedeDeOficina`: "OFICINA ANDAH" = ANDAHUAYLAS, por nombre o aprendida de los
    vouchers). **Pagos directos del cliente (Yape, Plin, depósito o transferencia) — regla del dueño: el abono se ve
    en el banco EL MISMO DÍA y por el mismo monto** (`apto(c, m, modo)`: "dia" = misma fecha y monto, pase C;
    "nombre" = ±3 días con el nombre del cliente; "cerca" = otra fecha sin nombre → NO concilia, queda como pista
    "Hay uno del mismo monto el dd/mm"). Un Yape/Plin no se cruza con un depósito en efectivo de oficina; si la caja
    dice BCP y el abono está en el BBVA se concilia con esa observación. Tarjetas (VISA…): solo por N° de operación
    (el procesador abona en lotes; los abonos "COMPAÑIA PERUANA DE MEDIOS DE PAGO" = Niubiz se marcan como
    liquidación de tarjetas). Los Yape con código con letras ("7B1C03CAE9DD") se buscan tal cual.
    Depósito ≠ efectivo del día: la fila concilia con la observación de la diferencia y la nota del voucher. Avisos
    cuando un medio de pago casi no aparece en los extractos (falta esa cuenta).
  · `conciliarArchivos(archivos, extra)`: los ZIP mandan sobre las tramas; un Registro de Ventas con VARIAS empresas
    (una pestaña por empresa, las series se repiten entre empresas) usa solo la que más comprobantes comparte con la
    caja; avisa las series de la contabilidad que no están en la caja subida (falta el ZIP de esa sede) y los cobros
    de comprobantes de numeración anterior al periodo (venta de un mes anterior cobrada en este).
  · **Bancos de RTP = estado de cuenta del BBVA en Excel** ("Consulta de Estado de Cuenta", una pestaña por cuenta:
    8271 dólares, 0550 ahorros, 9157 corriente): ~20 filas de cabecera ("MONEDA: SOLES/DOLARES US"), encabezado FECHA
    OPER. · FECHA VALOR · DESCRIPCIÓN · OFICINA · CAN · N° OPER. · CARGO/ABONO (con signo) · ITF · SALDO CONTABLE; fechas
    "01-10" sin año (se toma el del periodo de las ventas). `tipoDeHoja` busca el encabezado en las primeras 40 filas;
    `parseBanco` une DESCRIPCIÓN · OFICINA, marca `entidad: "BBVA"` y `moneda: "USD"` (la cuenta en dólares se lista
    como "8271 (US$)" y no se cruza). ⚠️ El "N° OPER." del BBVA es el CORRELATIVO de la cuenta (20086, 20088…), no el
    número del voucher (41549) ni el del Yape: con el BBVA la fase caja ↔ banco no puede ser por N° de operación.
  Caso real (oct-2026, RTP SAN CRISTOBAL: Registro de Ventas + ZIP de Andahuaylas y ATE + bancos BBVA): fase 1 = 1,182
  de 1,186 comprobantes cobrados en la caja están en el registro (los otros 4: 3 de numeración anterior y un E001).
  Fase bancos: efectivo de Andahuaylas = 22 de 26 depósitos ubicados en la 9157 por fecha y monto del voucher
  ("OFICINA ANDAH"; los otros 4 vouchers son del 02/11); ATE sin vouchers; de 280 Yape, 33 tienen abono del mismo monto el mismo día
  (0550) y 247 no → falta el extracto de la cuenta de los Yape y el del BCP (17 depósitos), y los ZIP de 3 sedes. Bancos en
  PDF/Word: probados solo con extractos armados; el formato real de RTP es este Excel.
  · **Tickets de pago y cruce por nombre** (nov-2026; EN REVISIÓN por el dueño con el Excel: está en la rama de
    trabajo, **no en `main`** hasta que confirme). La sede sube al Drive `YAPE dd-mm-aaaa.docx` = FOTOS de los
    tickets dentro de un Word (`imagenesDelDocx`; se leen con OCR probando de frente y de costado,
    `lector.leer(img, giro)`). `leerTicket`: Yape ("¡Yapeaste! … Destino Yape · Nro. de operación 19747200"),
    Banco de la Nación → Yape ("Nro. de transferencia 000000000005134"), transferencia BCP ("Número de operación
    01589147"). **La caja virtual anota los ÚLTIMOS 6 dígitos** (747200, 005134, 589147): el ticket calza si algún
    número de la foto TERMINA en la referencia (`operacionesDelDia`: por referencia → un dígito distinto → por monto
    único); queda en `OperacionCaja.ticket` / `Cobro.ticket` y en la columna "Ticket / voucher del Drive". El nombre
    y la placa de cada comprobante salen del PDF del reporte del día (`clientesDeLineas`; el Excel los trae vacíos).
    Motor: el pago directo concilia con el banco solo si el NOMBRE del banco se parece al del cliente en contabilidad
    o en la caja (≥ 2 palabras, tolera una letra; la placa en el concepto vale por 2) o por N° de operación (también
    el completo del ticket); con otro nombre no se considera aunque calcen fecha y monto (pista "con otro nombre").
    Ticket con "Destino: Yape" → no se busca en cuentas de otro banco. Estado nuevo en la hoja única: **"Con
    ticket"** (ámbar) = cobrado y con ticket verificado, falta el extracto de su cuenta (`resumen.ventas.conTicket`).
    Caso real Andahuaylas oct-2026: 119 pagos no efectivo → 92 con ticket (72 dicen destino Yape); los Yape NO se
    abonan en el BBVA (las coincidencias de fecha y monto con la 0550 eran de otros clientes).
  · **Efectivo por día atado por la suma** (también EN REVISIÓN, solo rama de trabajo): pase (S) para el efectivo de la
    caja por ZIP que no se ubicó por su voucher: S1 día = un depósito (0–7 días) · S2 día = 2–3 depósitos del mismo día
    y oficina · S3 2–4 días seguidos = un depósito. Solo se acepta si la sede calza de forma constante (≥ la mitad de
    sus días, mín. 3) o en la oficina ya confirmada de esa sede; si no, queda como "Posible, no se considera" (caso
    real: ATE "calzaba" 5 de 19 días con depósitos de OFICINA AYACU, que son de Ayacucho). Estado **"En duda"** (celeste)
    = efectivo de los últimos 6 días sin depósito o con voucher posterior al extracto (`resumen.ventas.enDuda`). Hoja
    nueva del Excel **"Efectivo por día"** (`ResultadoConciliacion.efectivo`, `FilaEfectivo`): sede · día · suma ·
    voucher · depósito del banco · diferencia · estado · cómo se ató. Dato real: el efectivo de ATE es ~70 % de cada
    "INGRESO EN EFECTIVO · OF.MULTIPLAZA" (cada ~3 días): parece depositarse junto con otra sede o rubro.
- **Planilla · AFP / ONP y honorarios** (UTILITARIO, clave `planilla`, `/herramientas/planilla`; supremo o cuentas con el
  utilitario habilitado; `PlanillaPanel.tsx`, `/api/planilla`). **No consulta SUNAT ni AFPnet.** Reproduce el Excel del estudio
  (`PLANILLA_<mes>_<empresa>.xlsx`: Calculadora · Planilla · AFPnet · Resumen · Tasas). `src/lib/planilla.ts` (puro; la pantalla
  calcula en vivo con `calcularPlanilla`): ingresos afectos = sueldo × días/30 + asignación familiar (10 % RMV) + horas extras
  (valor hora = (sueldo + asig. familiar) / 240; 25 % y 35 %) + otros afectos; aporte = 10 % AFP / 13 % ONP; prima de seguro
  sobre min(ingresos, RMA); comisión sobre flujo (mixta = parte sobre flujo, 0 %); EsSalud 9 % (opción base mínima RMV). Cada
  concepto se redondea a 2 decimales (`r2` = ROUND de Excel). **Tasas por devengue** (`tasasDelPeriodo`, ⚠️ AJUSTABLE): las del
  Excel del estudio = SBS oct–dic 2026 (prima 1.37 %, 1.12 % desde ene-2027; RMA 12,732.70; RMV 1,230 desde oct-2026, antes
  1,130; comisiones Habitat 1.47 · Integra 1.55 · Prima 1.60 · Profuturo 1.69). Fuera de ese trimestre salen como
  "referenciales" y la pantalla abre el cuadro de tasas; se pueden corregir a mano y se guardan por empresa y devengue.
  Se guarda por empresa en `Cliente.planilla` (`setPlanilla`: trabajadores, `tasas[AAAAMM]` solo si difieren de las sugeridas,
  `avisoAfp`); sin empresa elegida calcula y descarga pero no guarda. Entrada: a mano o subiendo el Excel (hoja con «Apellido
  paterno … Régimen pensionario»; `leerPlanillaExcel`; la hoja "Planilla" que se descarga se puede volver a subir).
  Salidas (`src/lib/planillaExcel.ts`): **Planilla en Excel** (Planilla · Resumen por AFP/ONP/EsSalud · AFPnet · Tasas) y
  **Archivo para AFPnet** = carga masiva ("Modelo de archivo para DECLARAR APORTES"): 17 columnas SIN encabezado, solo
  afiliados a AFP numerados desde 1, CUSPP y documento como texto, nombres en mayúsculas sin tildes (`textoCarga`), columna AFP
  vacía. Caso real: FENICROM nov-2026 = archivo idéntico celda por celda al que el estudio subió.
  **Vencimiento de AFPnet** (`VENCE_AFP` = cronograma 2026 para empleadores; si falta el devengue = 5.º día útil del mes
  siguiente, "referencial"): franja en la pantalla (junto al de PLAME por último dígito del RUC), aviso en Notificaciones del
  Inicio desde 7 días antes (cuentas con el utilitario) y **aviso nocturno** (pedido del dueño; bloque 2b de `nocturna.ts`):
  UN mensaje por estudio 3 días antes, 1 día antes y el mismo día, solo con las empresas que marcaron la casilla en el módulo
  (`planilla.avisoAfp`) y tienen afiliados a AFP; lo pausa el interruptor `alertas.cronograma`.
  **Honorarios → PDT PLAME (PS 4ta categoría)** (2.ª pestaña y también dentro de la pantalla de honorarios, botón "Preparar
  archivos PLAME"; `PlamePanel.tsx`, `/api/planilla/plame` con guarda `planilla | comprobantes-xml | honorarios`,
  `src/lib/plameHonorarios.ts` puro): de los recibos ya extraídos (o del «Detalle en Excel», hoja "Detalle"/"Reporte SUNAT",
  `leerDetalleRecibos`) arma `0601AAAAMM<RUC>.ps4` (Estructura 7: `06|RUC|AP.PATERNO|AP.MATERNO|NOMBRES|1|0|`) y `.4ta`
  (Estructura 20: `06|RUC|R|E001|00000016|1500.00|dd/mm/aaaa emisión|dd/mm/aaaa pago|ind. retención|||`), ANSI (latin1), CRLF en
  cada línea. No se exportan ANULADOS, REVERTIDOS ni PENDIENTES DE PAGO (pendiente > 0 en SUNAT; manda la fecha de PAGO, que
  por defecto es la de emisión y se edita), ni los prestadores sin recibos válidos. Indicador de retención = el recibo trae
  retención. Apellidos y nombres se separan solos (`partirNombre`, respeta "DE LA CRUZ") y se corrigen en pantalla. Dólares →
  soles con el T.C. SUNAT. Descarga ZIP (los dos + LEEME) o cada archivo. Caso real: ISOLUCION nov-2026 = 30 recibos → 17
  prestadores y 28 líneas, **idénticos byte a byte** a los archivos que el estudio importó en el PLAME 4.7.
- **Kallpa Green Manager** (`/kallpagreenmanager`; UTILITARIO, clave `kallpa`: supremo o cuentas habilitadas en Supremo; quien lo
  tiene recibe también `planilla`, `proyeccion` y `honorarios` —`modulosDelEstudio`—). Tablero de **5 agentes por empresa** que
  REUTILIZAN los módulos de Radar; **no consulta SUNAT por su cuenta** (`src/lib/kallpa.ts` puro: `estadoKallpa`; `KallpaPanel.tsx`;
  `/api/kallpa` GET estado · POST acciones/documentos). Por defecto muestra el MES EN CURSO.
  1. **Buzón**: solo LEE el estado de la vigilancia 24 h (`Cliente.vigilancia`, `Cliente.buzon`) y enlaza a la ficha para activarla.
  2. **Planilla y honorarios**: resumen de `Cliente.planilla` (devengue por declarar, total por AFP, ONP, EsSalud, vencimiento de
     AFPnet), descarga la planilla y el archivo de AFPnet, enlaza al módulo Planilla (agregar trabajador, días, horas extras) y a
     honorarios → PLAME.
  3. **Proyección (día 25)**: `armarProyeccion` del mes + **créditos del PDT 621 del mes anterior** (`creditosDe621`: saldo a favor
     de IGV = casilla 184 cuando débito − crédito − casilla 145 < 0; percepciones 164; retenciones 165; renta 303 − 312; el lector
     de PDF guarda los montos SIN signo, por eso el "a favor" se deduce) que se llevan a la proyección con un botón
     (`aplicarCreditos` → `setPlaneamiento`) + **saldo de la cuenta de detracciones del Banco de la Nación** informado a mano por
     periodo (`Cliente.kallpa.saldoBn`). `consejoPago`: no sale a pagar · se paga con detracciones · faltan S/ X (cuánto habría que
     comprar con IGV antes de fin de mes para no tocar la caja, con la advertencia de que solo sirve si son compras reales del
     giro; la renta no baja con compras) · falta informar el saldo.
  4. **PDT 621 (fin de mes)**: `borradorPdt621` (casillas 100, 101, 105, 107, 108, 120, 140, 145, 184, 171, 179, 164/165, 189, 301,
     380/315, 312, 303, 307 y total) en pantalla y en Excel (`kallpaExcel.ts`: PDT 621 · Cómo pagar · Fuentes). Es un BORRADOR.
  5. **Documentos**: recibe PDF, Excel, archivos de PLAME / T-Registro o un ZIP (ver abajo; `clasificarDocumento` por el texto): PDT 621 → `addDeclaracion` (ficha, declaración vs
     SIRE y créditos para la proyección); DJ anual 710 → `addDeclaracionAnual`; constancia de pago / NPS → `leerPago` (NPS, tributo,
     periodo, importe); el resto queda registrado. Bandeja en `Cliente.kallpa.documentos` (máx. 200; no se guarda el PDF). PDF de
     otro RUC: solo supremo y empresas demo (igual que en Declaraciones).
  **Agente Documentos con ZIP y trabajadores del PLAME** (pedido del dueño; `src/lib/kallpaDocs.ts` → `procesarDocumentos`,
  `src/lib/plameLectura.ts` puro): se entrega un **ZIP con carpetas** (se abre con `descomprimirSeguro`, un nivel de ZIP dentro de
  ZIP, sin `__MACOSX` ni ocultos; máx. 150 archivos y 80 MB por envío) o archivos sueltos, y cada uno se reconoce y se reparte:
  PDT 621 / DJ anual / pago (como antes) · **PLAME en PDF** (`esPdfPlame` → `leerPlamePdf`: un bloque por trabajador "DNI n°
  APELLIDOS NOMBRES ACTIVO…", régimen "SPP HABITAT…"/"19990", CUSPP y conceptos 0121, 0201, 0601, 0606, 0607, 0608) · **PLAME
  `.rem`** (`0601AAAAMM<RUC>.rem`: tipo doc | N° doc | concepto | devengado | pagado; ONP si 0607, AFP si 0608; comisión 0601 = 0 →
  mixta; con comisión, la AFP se deduce por el % y queda "por confirmar") · **T-Registro** `RP_<RUC>.ide` (apellidos y nombres),
  `.tra` (CUSPP por su forma, remuneración básica), `.per` (tipo de registro 4 = régimen pensionario: 02 ONP, 21 Integra, 23
  Profuturo, 24 Prima, 25 Habitat; tipo 1 con fecha fin = baja) · **Excel de AFPnet** (`leerAfpnetExcel`: CUSPP, documento,
  nombres, remuneración; no dice cuál AFP) · **Excel de planilla** (`leerPlanillaExcel`) · **Detalle de honorarios en Excel** →
  `kallpa.rh[periodo]` para el PLAME. `unirTrabajadores` junta las fuentes por N° de documento (o por nombre si no hay): manda
  la planilla en Excel, luego lo mensual más reciente (PDF / .rem), luego T-Registro y AFPnet; un régimen LEÍDO pisa a uno
  deducido. A la **planilla fija** van básico, asignación familiar, régimen, comisión y CUSPP; los ingresos variables del mes
  (horas extras, bonos) y las bajas NO se cargan, solo se informan. Lo deducido queda en `Trabajador.porConfirmar` (observación
  en Planilla hasta que se cambie el régimen o se pulse "Ya lo revisé"). **Empresa sin planilla → se crea sola; con planilla →
  queda una PROPUESTA** (`kallpa.propuesta`; `compararTrabajadores`: nuevos, con cambios, ausentes) y se aplica con "Actualizar
  la planilla" (`fusionarTrabajadores`: actualiza y agrega, no borra a nadie ni toca días/horas). Archivos de otro RUC (por el
  nombre `0601…<RUC>` o el RUC del PDF): solo supremo y demos. ⚠️ Los formatos `.rem/.ide/.tra/.per` siguen el Anexo 3 de la
  Planilla Electrónica y el PDF es lectura heurística: **probados con archivos ARMADOS (17 comprobaciones), por calibrar con
  PLAME y T-Registro reales**; el Excel de AFPnet y la planilla en Excel sí se probaron con los archivos reales de FENICROM.
  **Agente Documentos LIBRE, calibrado con documentos reales** (pedido del dueño: "que sea libre y se suba cualquier formato,
  pdt, excel, word y zip"; caso real CORPORACION LOOK PERU oct-2026 = 2 ZIP + 1 Excel + 2 PDF → 20 archivos, todos reconocidos).
  Nada se rechaza por su tipo: lo que no se sabe leer (imagen, .doc, texto suelto) queda registrado en la bandeja. El envío es
  SIEMPRE de la empresa elegida (se rechaza lo que trae otro RUC, salvo supremo y demos).
  · **PDF en columnas** (`src/lib/pdfLayout.ts` → `pdftotext -layout` de poppler-utils, ya en el Dockerfile; sin poppler cae a
    unpdf): los formularios de SUNAT son tablas y con unpdf la casilla queda lejos de su monto (el 621 real daba 9 casillas; en
    columnas, 29). `src/lib/docLectura.ts` (puro; `claseSunat` por el texto):
    – **Constancia NPS** (`leerNps`): N° de pago SUNAT, "pago hasta el dd/mm/aaaa", tributos `3121-RENTA…`/`1011-IGV…` con su
      importe y total → `kallpa.nps` (lo que falta pagar; NO es constancia de pago) → Agente PDT 621.
    – **Constancia Formulario 0621 / 0601** (`leerConstanciaFormulario`): N° de orden, periodo, tributos y total; en el 0601 N° de
      trabajadores y de 4ta → `kallpa.declarado[AAAAMM].f621 / .f601` ("ya consta declarado" en el Agente PDT 621 con la
      diferencia contra el borrador; "último PLAME presentado" en el Agente Planilla).
    – **Detalle de casillas del 621** ("PDT IGV - RENTA MENSUAL · DECLARACIÓN PAGO"; `casillasDeLayout`: código de 3 dígitos +
      monto en la misma línea, con signo) → `addDeclaracion` con `detalleVentas`/`detalleCompras`.
    – **Constancia de recepción del RVIE / RCE** (`leerRecepcion`): registros, anotación y totales → `Cliente.sire` del periodo
      (`setSireResumen`, presentado = "Propuesta Aceptada"). "Propuesta de casillas - vista comparada" (CVC): solo se registra.
  · **SIRE en TXT** (`LE<RUC><AAAAMM>00140400…` ventas / `…080400…` compras, separado por "|", con encabezado "CAR SUNAT … Serie
    del CDP") **o en una hoja de Excel** con ese encabezado (`tablaSire` en `src/lib/docExcel.ts`): se valida con
    `sireDesdeDetalle` y va a `Cliente.sireDetalle["ventas|compras-AAAAMM"]` (`setSireDetalleCache`; el TXT manda sobre la hoja).
    Con eso la proyección y el borrador del PDT 621 del mes se arman SIN entrar a SUNAT. Sin constancia de recepción, el resumen
    sale de sumar el detalle (solo si no había uno guardado).
  · **Excel del estudio, hoja por hoja** (`matricesDeExcel`; `.xls` con la librería `xlsx`): reportes del PLAME pegados (R01
    ingresos · R04 "S.P.P. Aporte Obligatorio / Comisión / Seguro"; `trabajadoresDeReportes` busca cada bloque "Documento de
    Identidad | Apellido Paterno | Apellido Materno | Nombres | Sit.") → trabajadores; R12 "Rentas de Cuarta Categoría"
    (`recibosDeR12`) → `kallpa.rh`; hoja de cálculo del estudio (`calculoDelEstudio`) → solo se informa en la bandeja.
  · **Word .docx**: se lee su texto (`leerDocx`) y se trata igual que un PDF.
  · **Régimen y datos del periodo declarado → proyección** (solo si nadie guardó `planeamiento[AAAAMM]`): régimen por el código
    de tributo (`regimenDeTributo`: 3121 MYPE, 3111 General, 3311 RER, 4131 RUS) y, del 621, coeficiente (380), saldo a favor
    anterior (145), percepciones (171 + 168), retenciones (179 + 176) y saldo de renta (303); el mes siguiente los hereda.
  Caso real (15 comprobaciones): SIRE oct = ventas 56 cp / base 20,432.28 / IGV 3,677.78 y compras 88 cp / 7,099.38 / 1,190.29,
  iguales a las constancias; 621 = 29 casillas; planilla = 3 trabajadores y EsSalud S/ 585 = lo declarado en el PLAME; el
  borrador da IGV 2,487.49 frente a 2,479 declarado (el crédito fiscal declarado, 1,199, es mayor que el IGV del SIRE, 1,190.29).
  ⚠️ El PLAME en PDF tipo boletas (R08) y los `.rem`/T-Registro siguen sin muestra real (ver abajo).
  **Agentes AUTÓNOMOS** (pedido del dueño: "que lo saque solo, todo sea autónomo"; `src/lib/kallpaAuto.ts`, llamado desde el
  bloque 2c de `nocturna.ts` con `ejecutarAgentesKallpa(hoy)`; solo empresas con "Gestionar con los agentes" = `kallpa.activo`,
  de cualquier estudio —también las del supremo—, sin demos). **No piden la Clave SOL**: usan la que la empresa guardó CIFRADA
  al activar la vigilancia del buzón (`vigilancia.claveEnc` + SU `vigilancia.solUser`, vence a los 30 días) y, para el SIRE,
  `credSire.clientId/clientSecret` (`autonomiaDe`; la pantalla muestra qué falta). Fases (`fasesDeHoy`):
  · **desde el día 25 → proyección** del mes en curso: extrae el resumen SIRE (`consultarResumenSire`, real), aplica solos los
    créditos del PDT 621 anterior si nadie guardó a mano los datos del periodo, y avisa cuánto sale a pagar y cómo (Excel adjunto).
  · **del 1 al 5 → planilla** del mes que cerró (pedido del dueño: "día 1 o 2, avisar por correo que ya está lista para validar"):
    la calcula con los trabajadores guardados y envía ZIP con la planilla en Excel + archivo de AFPnet; el texto lista lo que hay
    que validar porque viene del mes anterior (`variablesDePlanilla`: días, horas extras, otros ingresos, inicio/cese). No usa SUNAT.
  · **del 1 al 5 → cierre** del mes que cerró: vuelve a extraer el SIRE (mes completo), arma el borrador del PDT 621 y extrae los
    recibos por honorarios (`extraerHonorarios`, navegador) → `.ps4` y `.4ta`; todo en un ZIP. Los recibos quedan en
    `kallpa.rh[AAAAMM]` (últimos 3 periodos) y se bajan desde la pantalla (`accion: "plame"`).
  Cada paso contra SUNAT (`correrPaso`, registro en `kallpa.auto["paso|fase|periodo"]`): una vez por noche, máx. 3 noches
  (`MAX_INTENTOS_AUTO`); un rechazo de accesos o la falta de accesos es definitivo (no insiste con una clave mala) y se avisa con
  el motivo; lo ya hecho no se repite; un aviso por empresa, fase y periodo (`kallpa|fase|id|periodo`). El aviso sale por los
  canales del estudio (`enviarAlerta`: Telegram y/o correo). No consume cupos del plan. Botones "Extraer el SIRE ahora" /
  "Extraer ahora" (honorarios) = lo mismo a pedido (`accion: "ejecutar"`, 6 por hora por empresa). Se cambió el momento del PDT 621:
  ya no es el último día del mes sino el día 1 (con el mes completo). ⚠️ La vigilancia del buzón exige plan Premium/Empresas y
  renovar la clave cada 30 días: sin eso los agentes avisan lo que falta y no extraen. ⚠️ Probado con SUNAT y correo SIMULADOS
  (21 comprobaciones); falta la primera corrida real. ⚠️ Casillas del 621 y lectura de NPS por calibrar con constancias reales.
- **Subidas de más de 10 MB**: Next 15.5 corta en 10 MB todo pedido que pasa por el middleware (el formulario llega
  vacío). `next.config.js` → `experimental.middlewareClientMaxBodySize: "100mb"`. No quitarlo.
- `src/lib/diagnostico.ts` — motor de hallazgos/score (incluye consistencia declaración vs SIRE).
- El informe termina con **"Observaciones para la toma de decisiones"** (consolida SUNAT, deudas,
  buzón, declaración vs SIRE y DJ anual) + sección de **Deudas tributarias**.
- `src/components/SunatPanel.tsx` — panel unificado (credenciales 1 vez): SIRE + buzón, "Extraer todo".
- `src/components/DeclaracionesPanel.tsx` — subir PDF de declaración → confirmar montos → comparar vs SIRE.
- `src/app/clientes/[id]/informe/page.tsx` — informe imprimible (dashboard, contingencias, buzón, SIRE, declaración vs SIRE).
- API: `src/app/api/clientes/[id]/{sire,buzon,sunat,declaraciones,diagnostico}/route.ts`.

### Declaraciones mensuales vs SIRE (`declaracion.ts`)
- **unpdf** (pdf.js serverless) extrae el texto del PDF — solo sirve si el PDF trae capa de
  texto (constancia/Formulario 621). Si es escaneo/imagen, no hay texto → ingreso manual.
- Parser detecta periodo, RUC, formulario y **casillas** (código 3 dígitos → monto).
- `MAPA_CASILLAS` (en el archivo) mapea casillas → ventasBase/ventasIgv/comprasBase/comprasIgv.
  ⚠️ **AJUSTABLE**: calibrar con una constancia real usando **Modo diagnóstico** (devuelve
  texto crudo + casillas detectadas), igual que se hizo con SIRE/buzón.
- UI deja los 4 montos **editables** antes de guardar (el contador confirma/corrige), y
  permite **ingreso manual** sin PDF. `compararDeclaracionSire` marca alerta si |declarado−SIRE| > S/1.

## SUNAT — integraciones (lo más valioso, descubierto a pulso)

### RUC (decolecta)
- Host `api.decolecta.com/v1/sunat/ruc/full?numero=RUC`, `Authorization: Bearer DECOLECTA_TOKEN`.

### SIRE (api-sire.sunat.gob.pe, OAuth2)
- **Credencial**: la genera el contribuyente en SUNAT "API SUNAT / Gestión Credenciales".
  ⚠️ **Alcance debe ser "Desktop"** (no "Web"); con Web el token sale 200 pero el recurso da 401.
  Servicio a habilitar: "MIGE RCE y RVIE - SIRE" (y "Control de mensajes" para el buzón).
- **Token**: POST `https://api-seguridad.sunat.gob.pe/v1/clientessol/{clientId}/oauth2/token/`
  body `grant_type=password&scope=https://api-sire.sunat.gob.pe&client_id&client_secret&username={RUC}{usuarioSOL}&password={claveSOL}`.
- **Base**: `https://api-sire.sunat.gob.pe/v1/contribuyente/migeigv/libros`.
- **Rechazo de accesos**: SUNAT devuelve HTTP 400 `access_denied · "Error en la autenticacion del usuario."` falle lo
  que falle (usuario, clave o API; comprobado con un client_id inventado), así que `obtenerToken` lo traduce a un
  mensaje que lista los tres datos y cómo ubicar cuál (ITF/buzón con la misma clave: si entran, falla el API).
  Antes de enviar limpia espacios de los cuatro datos y pasa el Usuario SOL a mayúsculas. Ojo: el SIRE usa
  `credSire.solUser`; la vigilancia del buzón guarda SU propio usuario y clave (pueden no ser los mismos).
- **codLibro**: **VENTAS (RVIE) = 140000**, **COMPRAS (RCE) = 080000** (confirmado empíricamente; ¡no es lo intuitivo!).
- **Resumen (totales por periodo)** — devuelve el contenido DIRECTO (sin ticket):
  `GET .../rvierce/resumen/web/resumencomprobantes/{periodo}/{codTipoResumen=1}/{codTipoArchivo=0}/exporta?codLibro={codLibro}`
  - `codTipoResumen` debe ser **1 dígito**. **1 = registro/preliminar con datos**.
  - Respuesta = txt con header `Tipo de Documento|Total Documentos|BI Gravado DG|IGV / IPM DG|...|Total CP` (compras)
    o columnas de ventas (`BI Gravada`, `IGV / IPM`, `Valor Facturado Exportación`, `Mto Exonerado`, etc.).
  - Parser: suma por "Total Documentos" (nº cpe), salta fila "Total". Headline = `Total CP`.
  - `1070`/"No se ha encontrado información" = sin movimiento → 0.
  - Ventas suelen estar en USD; el resumen suma "Total CP" tal cual (no convertir).
- **Estado presentado/no presentado por periodo**:
  `GET .../rvierce/padron/web/omisos/{codLibro}/periodos` → **array por ejercicio**:
  `[{ numEjercicio, desEstado, lisPeriodos:[{ perTributario:"YYYYMM", codEstado, desEstado:"Presentado"/"No Presentado" }] }]`.
  Hay que **aplanar `lisPeriodos`** y buscar el `perTributario`; `codEstado 02`=Presentado, `03/04`=No Presentado.
- Endpoints de propuesta/ticket (legacy, ya no usados por defecto): `/rvie/propuesta/web/propuesta/{periodo}/exportapropuesta`,
  estado `consultaestadotickets?perIni=&perFin=&numTicket=`, descarga `archivoreporte`.

### Buzón electrónico (NO tiene API pública → Playwright)
- `playwright-core` + `@sparticuz/chromium` (corre en Render Node sin Docker).
- Flujo en `consultarBuzon`: login SOL (`e-menu.sunat.gob.pe/cl-ti-itmenu/MenuInternet.htm`,
  campos `#txtRuc/#txtUsuario/#txtContrasena`, botón `#btnAceptar`) →
  cerrar campaña "Valida tus datos" (iframe `itadminforuc-modifdatos`, botones **Finalizar** +
  **Continuar sin confirmar**) → clic `<a id="aOpcionBuzon">` → esperar iframe `ol-ti-itvisornoti` →
  `fetch` interno en ese frame:
  `https://ww1.sunat.gob.pe/ol-ti-itvisornoti/visor/listNotiMenPag?tipoMsj=2&codCarpeta=00&codEtiqueta=&page=1&des_asunto=&codMensaje=&tipoOrden=NADA`
  (pagina con `page=N`; rows: `desAsunto`, `fecPublica`, `codMensaje`, `codEtiqueta`).
- Filtra al **mes en curso** (corte = max(inicio de mes, hoy-15d)).
- Clasifica por asunto: **PELIGROSO** (Fiscalización, No Contenciosa) y **URGENTE** (Cobranza, Valores).
  Pendiente: mapear `codEtiqueta` → etiqueta para clasificación exacta (hoy es por palabras del asunto).

## Planes, cupos y pagos
- Planes (`modulos.ts`, textos en `planes.ts`): **Básico** gratis = Reporte analítico + Consultas
  tributarias · **Regular** S/ 9.99 = + Detalle SIRE + Visor · **Premium** S/ 19.99 = + RTT +
  Descarga masiva (500 comprobantes/mes) + seguimiento 24 h del buzón (Telegram/correo, NUEVO) ·
  **Empresas** (`equipo`) a cotizar. Precios de lanzamiento −50 % para las primeras
  `LANZAMIENTO_CUPOS` (100) personas; quien lo obtuvo lo conserva al renovar.
- Cupos (`cupos.ts`): generaciones por **RUC + paso** al mes (Lima): Básico 3, Regular 5, Premium y
  Empresas sin límite (env `CUPO_*`). Solo consume tras éxito (`verificarCupo` → `consumirCupo`).
  SIRE de varios periodos manda un `lote` = 1 generación. Tope de comprobantes (`TOPE_COMPROBANTES_*`).
  Empresas: límites pactados por cuenta (`Usuario.limitesCotizados`, panel del supremo).
- Pagos (`pagos.ts`): `PASARELA` = **izipay** (la del cliente; formulario incrustado REST V4 de
  micuentaweb) · también soporta culqi | mercadopago. Confirmación SIEMPRE del lado
  servidor (cargo Culqi con sk, consulta a la API de MP, firma HMAC de Izipay) → `acreditarPago`
  (idempotente, +30 días; renovar suma; cambiar de plan convierte los días restantes). Webhooks en
  `/api/webhooks/pagos/*` (públicos por el middleware). Sin pasarela configurada, los botones
  vuelven a WhatsApp.

## Seguridad (reglas del sistema)
- **Planes en el servidor**: toda ruta de un módulo de pago empieza con `bloqueoModulo("clave")`
  (`src/lib/acceso.ts`); las páginas usan `exigirModuloPagina`. Al crear una ruta nueva de un
  módulo, agrega la guarda. Solo supremo: `bloqueoSupremo()`.
- **Store**: toda función de `db.ts` que escribe corre dentro de `conBloqueoStore` (candado
  reentrante): no hay pérdidas por escrituras simultáneas. Funciones nuevas que escriban deben
  envolverse igual.
- **Modo diagnóstico**: solo el supremo (`limpiarDiagnostico(body)` tras leer el cuerpo; en rutas con
  formulario — declaraciones mensual y anual — `esSupremo` sobre el campo `diagnostico`). En la interfaz la
  casilla solo se dibuja con `usePuedeDiag()` (SupremoContext): todo panel nuevo debe usarlo.
  Las librerías SUNAT arman la traza (`diag`: pasos, peticiones, respuestas crudas) SIEMPRE: cada ruta llama
  a `ocultarDiag(r)` justo después de la consulta para quitarla (y limpiar el mensaje) si no es el supremo.
  Ruta nueva que devuelva el resultado de una librería SUNAT → llamar a `ocultarDiag`. Los mensajes de error
  de las librerías ya no mencionan el Modo diagnóstico.
- **Opciones del periodo de prueba, solo supremo**: SIRE de ejemplo/simulado (`real !== true` → 400 para
  el resto; botón "Ver ejemplo"), "Probar envío" del buzón, `/api/rtt/probar-webhook`, cargar una DJ
  (mensual o anual) de OTRO RUC (para el resto se rechaza si el PDF trae un RUC y el de la empresa no
  aparece; las empresas demo quedan exentas). La consulta RUC **nunca** da datos simulados por omisión en
  producción (solo con `SUNAT_PROVIDER=mock` / `SUNAT_FORCE_MOCK`). **Pagos en modo prueba** (claves de
  test): solo las cuentas de `PAGOS_PRUEBA_CORREOS` ven la pasarela y se les acredita
  (`puedePagarEnLinea`); para el resto cuenta como no configurada.
- **Límites**: `src/lib/limite.ts` (login por IP y correo, registro, códigos, pagos, Asociación,
  consulta RUC, webhook RTT).
- **Sesiones**: el token lleva `sesionVersion`; restablecer la contraseña cierra las demás
  sesiones; una cuenta rechazada pierde la sesión. Contraseña mínima 8. El cambio de contraseña
  es SOLO desde el login ("Olvidé mi contraseña", código al correo); `/cuenta` redirige y
  `/api/auth/cambiar` responde 410.
- **Secretos**: el client_secret SIRE nunca va al navegador (`ocultarCliente`/`resolverSecreto`
  en `src/lib/secretos.ts`). **Cifrado en disco** (AES-256-GCM, `src/lib/cifrado.ts`): `writeStore`
  cifra `credSire.clientSecret` y `config.{browserWsUrl,rttSecret,capsolverKey,proxyPass}`
  (`serializarStore`) y `readStore` los descifra (`descifrarSecretos`): store.json y backups
  quedan con `v1:…`; en memoria se ven en claro. Llave = VIGILANCIA_KEY (o AUTH_SECRET):
  **no cambiarla** o habrá que volver a ingresar esas credenciales. Sin contraseña supremo por defecto en el código. El panel Supremo y
  el log avisan si falta AUTH_SECRET, VIGILANCIA_KEY, SUPREMO_PASSWORD o APP_URL.
- **Políticas y registro de accesos** (evidencia ante reclamos): el registro exige marcar la
  Política de seguridad y la Declaración de responsabilidad (texto en `src/lib/legal.ts`,
  página pública `/legal`). Constancia por usuario en `Usuario.aceptaciones` (versión, fecha, IP,
  navegador, huella SHA-256 del texto). El token de sesión lleva `t` = versión aceptada; el
  middleware manda a `/aceptar` (API → 403) si no es `TERMINOS_VERSION` (supremo y "solo RTP"
  exentos). Cambiar el texto de forma sustancial → subir `TERMINOS_VERSION` (todos vuelven a
  aceptar). **Registro de accesos**: `getCurrentUser` llama a `anotarPeticion` (una vez por
  petición, con las cabeceras x-pathname/x-metodo/x-query/x-req-id que pone el middleware):
  cada página, cada POST/PUT/DELETE y las lecturas sensibles van a `DATA_DIR/accesos/AAAA-MM.jsonl`
  (`src/lib/registroAccesos.ts`; líneas firmadas con HMAC, 5 años, van en el backup ZIP y la
  restauración no las pisa); login/registro también. ⚠️ El middleware debe quedar en runtime
  **edge**: con `runtime: "nodejs"` (Next 15.5) las subidas de archivos fallan a veces con
  "Response body object should not be disturbed or locked".
  El supremo descarga CSV (accesos por mes/RUC/correo y constancias) en `/api/supremo/accesos`.
- **Una sesión por navegador**: todas las pestañas comparten la cookie. `SesionGuard` (en AppShell,
  con el `uid` de la pantalla) consulta `/api/auth/sesion` al volver a la pestaña y escucha
  `localStorage["radar:sesion"]` (lo escriben login/logout con `anunciarSesion`): si la cuenta
  cambió en otra pestaña, bloquea la pantalla vieja y obliga a recargar. El login navega con
  `window.location.assign` (sin páginas de la cuenta anterior en memoria).
- **Accesos SOL por empresa** (`AccesosSol`): al cambiar de empresa se reinicia todo (usuario, clave,
  API) y además lleva `key={cliente.id}` en las herramientas con selector de empresa; antes "Cargar
  accesos" guardaba los datos de la empresa anterior en la nueva.
- **Datos por estudio**: memorias de cuentas (`memoriasEstudio`), RTT con dueño, bitácora filtrada.
- **Supremo**: con `SUPREMO_2FA=1` el login del supremo pide además un código de 6 dígitos
  (`codigos.ts`, tipo "acceso") que va a `SUPREMO_2FA_CORREO` (correo real; el del supremo es
  genérico) y/o al Telegram vinculado de la cuenta supremo. Sin ningún canal, no bloquea. El login solo redirige a rutas internas (`?next=/…`).
- **Entradas públicas**: avisos de pago con cuerpo ≤ 64 KB y límite por IP; ZIP subidos se
  descomprimen con `descomprimirSeguro` (topes por archivo, total y cantidad); los correos
  escapan nombres y datos del usuario.
- **Registro**: activar la cuenta exige el código del correo **y** la contraseña del registro
  (`/api/auth/verificar`); volver a registrarse con un correo sin verificar reemplaza la contraseña y el
  nombre por los del nuevo intento (nadie deja "pre-registrado" el correo de otra persona).
- **Redirecciones** tras login/aceptar: `rutaInterna()` (`src/lib/rutaInterna.ts`), solo rutas internas y
  sin caracteres de control.
- **PDF desde HTML de la app** (`page.setContent`): abrir el contexto con `contextoPdf(browser)`
  (`navegador.ts`: sin JavaScript y sin red) y escapar/forzar a número todo dato que venga del navegador.
- **RTT**: el RUC debe ser de una empresa del estudio y `rucLogin === ruc` (el reporte se cruza por RUC).
- **Cupos**: una tanda (`lote`) ya contada vale 60 minutos (`loteVigente`); luego cuenta de nuevo.
- **Salida al navegador**: `publicUser` quita hashes de contraseña/códigos/recuperación y el código de
  Telegram; `ocultarCliente` quita también `vigilancia.claveEnc` (solo de la respuesta; en el store sigue).
  El `codMensaje` del buzón (ruta de adjuntos) rechaza solo `/`, `\`, `..` y caracteres de control, porque
  va en el nombre del archivo guardado.
- **Fugas de datos (2.ª revisión)**:
  · Claves SOL del navegador (`sessionStorage`, `solSession.ts`): `borrarClavesSol()` al cerrar sesión, al
    iniciar otra y cuando `SesionGuard` detecta que la sesión cambió (equipos compartidos).
  · Sesión SUNAT en memoria (`sunatSesion.ts`): la llave del caché incluye una huella de la Clave SOL; solo
    quien presenta la misma clave reutiliza la sesión abierta (antes bastaba RUC + usuario).
  · Entrada sin HTTPS (p. ej. `http://IP_PUBLICA`): el middleware redirige a `APP_URL` (308), salvo llamadas
    internas (127.0.0.1) y rutas de máquina con secreto propio (webhooks, tarea nocturna, captura del Visor).
  · Respaldos (`deploy/respaldo-s3.sh`): `umask 077`, carpeta 700 y subida a S3 con `--sse AES256`;
    `/var/data` queda 700 (`entrypoint.sh`).
  · `revisarConfiguracion` (`seguridad.ts`) marca CRÍTICO si AUTH_SECRET / VIGILANCIA_KEY siguen con el texto
    de ejemplo del `.env`.
- ⚠️ **NO TOCAR sin pedido expreso del dueño: vigilancia 24 h del buzón y alertas al celular/correo**
  (servicio plus): `nocturna.ts`, `alertas.ts`, `email.ts`, `/api/alertas`, `/api/clientes/[id]/vigilancia`,
  `/api/consultas/buzon/seguimiento`, `/api/tareas/nocturna`, `VigilanciaBuzonPanel`, `AlertasConfig`. Los
  ajustes de seguridad o de otros módulos no deben cambiar su comportamiento.
  **Cambios pedidos por el dueño (nov-2026)**: (1) Buzón vigilado = UN SOLO aviso por empresa y noche
  (`src/lib/avisosBuzon.ts`, puro: `elegirAvisosBuzon` + `textoAvisoBuzon`): la notificación más reciente con su PDF
  y, si llegaron más, la lista de las otras. Primera lectura tras activar (`VigilanciaBuzon.base` aún sin marcar y sin
  vistos) = solo la ÚLTIMA; las anteriores quedan vistas sin enviarse (antes salían las 12 del buzón por empresa:
  más de 300 mensajes en una noche). Lo de más de `BUZON_ALERTA_MAX_DIAS` (10) días nunca se avisa. (2) Vencimiento
  de la declaración mensual = opcional y POR EMPRESA: solo las marcadas (`Cliente.avisoVencimiento`, ninguna por
  defecto; `setAvisoVencimiento`), lista con casillas en Alertas (`/api/alertas`: `vencimientoEmpresa` /
  `vencimientoTodas`, solo admin del estudio); el interruptor general `alertas.cronograma` sigue como pausa global.
  **Cambios pedidos por el dueño (dic-2026)**: (3) **Revisión forzada por cuenta**: el supremo elige una cuenta y lanza AHORA
  la revisión automática del buzón de todas sus empresas vigiladas (Supremo → "Vigilancia del buzón por cuenta",
  `BuzonSupremo.tsx`, `/api/supremo/buzon` con `bloqueoSupremo`; `revisarBuzonesDeCuenta` en `nocturna.ts`). Es la MISMA
  revisión de cada noche (el cuerpo del bucle pasó tal cual a `revisarBuzonDe`, que devuelve en una frase qué pasó): mismas
  reglas, avisa a la CUENTA lo nuevo, no repite lo ya visto y un rechazo de SUNAT cuenta para las 3 veces que borran la clave.
  Corre en segundo plano con avance en pantalla (`estadoRevisionForzada`, en memoria), una sola a la vez y nunca junto con la
  tarea nocturna (mismo candado `corriendo`). Solo entran las empresas con la vigilancia activa: sin la Clave SOL guardada no
  hay cómo entrar a su buzón. (4) **Clave todo el año para ciertas cuentas** (p. ej. ASENCO): `Usuario.vigilanciaAnual` (casilla
  del mismo panel; `setVigilanciaAnual`); en esas cuentas la clave no vence a los 30 días sino el 31 de diciembre, hora de Lima
  (`src/lib/vigilanciaVence.ts`: `venceVigilancia`, `finDeAnioLima`). Al marcar, las claves ya guardadas pasan a vencer el 31/12;
  al desmarcar, como máximo a 30 días. El 1 de enero la tarea nocturna las borra todas (regla de vencimiento de siempre) y
  envía UN solo aviso por cuenta con la lista de empresas ("Nuevo año: registra otra vez la Clave SOL…", `avisarFinDeAnio`);
  la cuenta debe registrarlas de nuevo en cada ficha. El panel de vigilancia de la ficha muestra el texto según la cuenta
  (`anual` en `/api/clientes/[id]/vigilancia`). Los agentes autónomos de Kallpa usan esa misma clave, así que en esas cuentas
  no se detienen cada 30 días. Probado con SUNAT y correo simulados (19 + 8 + 6 comprobaciones); la lectura real del buzón no
  cambió.
  (5) **La forzada mira desde el día anterior** (pedido del dueño): `revisarBuzonDe(..., desde = desdeAyerLima())` →
  `elegirAvisosBuzon(..., { desde })`: solo se avisa lo que llegó desde ayer 00:00 (Lima) hasta el momento en que se lanza;
  en la primera lectura, a lo más la última y solo si es de ayer u hoy. Con la vigilancia ya en marcha, lo anterior que aún
  se puede avisar (≤ 10 días) NO se marca visto (`SeleccionBuzon.marcar`): lo avisa la revisión de la noche, que no cambió.
  (6) **Carga masiva de claves por Excel** (pedido del dueño: una cuenta con más de 70 empresas; botón "Cargar claves (Excel)"
  de cada cuenta en el mismo panel; `src/lib/vigilanciaMasiva.ts`, `POST` con formulario a `/api/supremo/buzon`, plantilla en
  `?plantilla=1`): columnas RUC · Usuario SOL · Clave SOL (· Razón social), reconocidas por su título en cualquier orden o
  A·B·C·D sin títulos. A cada empresa de ESA cuenta se le activa la vigilancia como desde su ficha (`setVigilancia`: clave
  cifrada, `venceVigilancia` según la cuenta, mensajes ya conocidos como vistos, `aceptadoPor` = el supremo) y el Usuario SOL
  queda en `credSire.solUser` si estaba vacío. Empresas que no están en la cuenta: error, o se crean si se marca la casilla
  (razón social del Excel o de SUNAT; un RUC que es de otra cuenta no se toma; se registra en el dueño global). Exige
  marcar que la cuenta autorizó el guardado y que su plan incluya la vigilancia (si no, la noche borraría las claves). Las
  claves NO se comprueban contra SUNAT al cargar (se verifican en la primera revisión) y nunca vuelven en la respuesta ni
  quedan en claro en disco; el Excel no se guarda. Máx. 500 filas / 5 MB. Probado: 12 + 6 comprobaciones.
  (7) **El Excel de claves puede ser el CUADRO PROPIO del estudio** (caso real: `RUC CLIENTES 2026.xlsx` de ASENCO, 14 hojas;
  `ubicar` en `vigilanciaMasiva.ts`): encabezado en dos filas con celdas combinadas (grupo «CLAVE SOL» sobre RUC · USUARIO ·
  CLAVE), la 1.ª columna «RUC» es solo el N° de orden (la columna del RUC se reconoce por sus DATOS: 11 dígitos), varios pares
  usuario/clave en la misma hoja (SOL, AFP, detracciones/BN, Tribunal Fiscal: se toma el de SUNAT, `T_SOL`/`T_OTRA`) y varias
  hojas. Flujo en dos pasos: al elegir el archivo se pide la **vista previa** (`previa=1`, sin claves: por hoja, empresas
  completas, cuántas son de la cuenta, columnas detectadas; `vistaPrevia` propone las hojas que aportan empresas de la cuenta)
  y luego se cargan las hojas marcadas (`hojas` = JSON de nombres). Mismo RUC con los mismos accesos en otra hoja = se ignora;
  con otros accesos = vale la primera hoja y la fila sale "por revisar". Las empresas del Excel que no son de la cuenta van
  aparte (`fuera`, no son error). Probado con el Excel real: 77 empresas en «CLIENTES ACTIVOS» (C · D · E), claves
  descifradas = las del Excel en las 64 de la cuenta de prueba.
  (8) **Revisión forzada: el avance se consulta liviano** (caso real: la revisión "iba por la 3.ª empresa" y la pantalla dio
  «No se pudo cargar»; el servidor se reinició). Causa: el panel pedía cada 4 s, sin esperar la respuesta anterior, la lista
  completa de cuentas, y esa lista leía el store una vez POR CUENTA (store de ~37 MB y 48 cuentas = 16 s por consulta; se
  acumulaban hasta agotar la memoria). Ahora: `GET /api/supremo/buzon?estado=1` devuelve solo el avance (no lee empresas), el
  panel lo pide cada 5 s encadenado (nunca dos a la vez) y `cuentas()` lee las empresas UNA vez (1.2 s). Si el servidor se
  reinicia a mitad (el avance vive en memoria), el panel lo detecta y ofrece **"Continuar con las que faltan"**
  (`faltantes: true` → `revisarBuzonesDeCuenta(..., { omitirDesde })`: no repite las revisadas BIEN en las últimas 3 horas;
  las que dieron error sí). La fila de cada cuenta muestra "N revisada(s) hace poco", "Revisar solo las N que faltan" y, al
  pulsar "N con error", los motivos agrupados (`errores`). ⚠️ Regla general: ninguna pantalla debe sondear con `setInterval`
  una ruta que lea el store por cada cuenta o empresa.
- **PDF**: usar `./pdfTexto` (adaptador de unpdf 1.x que conserva el formato de texto anterior).
- **Next 15**: `params`, `searchParams`, `cookies()` y `headers()` son asíncronos (usar `await`).
- **Contenedor** (Lightsail, `deploy/`): Dockerfile en dos etapas; la app corre como usuario
  `node` (uid 1000). `deploy/entrypoint.sh` entrega `/var/data` a ese usuario al arrancar y suelta
  root con `setpriv`. `xlsx` 0.18.5 (sin parche en npm) lo usan los utilitarios de conciliación bancaria, StarSoft, ventas-caja y
  comparativo de ingresos (supremo, cuenta RTP y cuentas con el utilitario): pendiente pasarlos a exceljs (`xlsxIO`).

## Hecho
RUC + autollenado · SIRE compras/ventas reales + acumulado + presentado/no presentado ·
buzón (más peligroso aparte) · declaraciones PDF vs SIRE · diagnóstico · dashboard · informe de gerencia
(contingencias, buzón, SIRE, gráficos juntos en una hoja al imprimir) · "Extraer todo"
(SIRE todos los meses del año + buzón mes actual).

## Pendiente / ideas
- Buzón: clasificar por `codEtiqueta` exacto (capturar endpoint de etiquetas).
- Persistencia real (disco Render o BD) para no perder datos entre deploys.
- Autenticación de usuarios (multiusuario) si se requiere.
- Caso límite: SIRE "presentado vacío" — el estado real ya viene de omisos/periodos.

## Convenciones
- `npm run build` debe pasar antes de push. Verificar con: `grep -c "Failed to compile"`.
- Probar cambios SUNAT con **Modo diagnóstico** (cada módulo tiene un probe que muestra
  la respuesta cruda de SUNAT — así calibramos endpoints sin adivinar).
