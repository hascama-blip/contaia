import crypto from "crypto";
import { strFromU8 } from "fflate";
import { descomprimirSeguro } from "./zip";
import type { SireBloque, SireResumen } from "./types";

// ============================================================
//  Integración SIRE de SUNAT (RVIE ventas + RCE compras)
// ============================================================
//
// El SIRE oficial es ASÍNCRONO: token -> solicitar reporte (devuelve ticket)
// -> consultar estado del ticket -> descargar archivo -> leer totales.
//
// Las credenciales (Clave SOL + client_id/secret) se reciben por consulta y
// NO se persisten; solo se guardan los TOTALES resultantes.
//
// Como las rutas/códigos exactos dependen de la versión del manual SUNAT y no
// se pueden probar a ciegas, todo es configurable por entorno y existe un
// MODO DIAGNÓSTICO que devuelve la respuesta cruda de cada paso para calibrar.

export interface SireParams {
  ruc: string;
  periodo: string; // "YYYYMM"
  solUser: string;
  solPass: string;
  clientId?: string;
  clientSecret?: string;
  /** true = consulta REAL a SUNAT; false = ejemplo simulado. */
  real?: boolean;
  /** Si true, no parsea: devuelve la traza cruda de cada paso. */
  diagnostico?: boolean;
}

export interface SireResultado {
  resumen?: SireResumen;
  diag?: SireDiag;
}

export interface SirePaso {
  paso: string;
  url?: string;
  metodo?: string;
  httpStatus?: number;
  ok: boolean;
  // Fragmento de la respuesta (truncado, sin credenciales).
  respuesta?: string;
}

export interface SireDiag {
  periodo: string;
  pasos: SirePaso[];
}

interface SireConfig {
  tokenUrl: string;
  scope: string;
  apiBase: string;
  exportVentasPath: string;
  exportComprasPath: string;
  // Detalle (propuesta comprobante por comprobante) — RVIE ventas / RCE compras.
  propuestaVentasPath: string;
  propuestaComprasPath: string;
  noIncluidosVentasPath: string;
  noIncluidosComprasPath: string;
  estadoPath: string;
  descargaPath: string;
  codLibroVentas: string;
  codLibroCompras: string;
  omisosPath: string;
  codTipoResumen: string;
  codTipoArchivo: string;
  defClientId: string;
  defClientSecret: string;
  forceMock: boolean;
}

function getConfig(): SireConfig {
  return {
    tokenUrl:
      process.env.SUNAT_TOKEN_URL ??
      "https://api-seguridad.sunat.gob.pe/v1/clientessol",
    scope: process.env.SIRE_SCOPE ?? "https://api-sire.sunat.gob.pe",
    apiBase:
      process.env.SIRE_API_BASE ??
      "https://api-sire.sunat.gob.pe/v1/contribuyente/migeigv/libros",
    // Endpoint de RESUMEN (mismo para ventas/compras, distingue por codLibro).
    // codTipoResumen: -1 = propuesta, -2 = preliminar/registro (lo declarado).
    exportVentasPath:
      process.env.SIRE_EXPORT_VENTAS_PATH ??
      "/rvierce/resumen/web/resumencomprobantes/{periodo}/{codTipoResumen}/{codTipoArchivo}/exporta?codLibro={codLibro}",
    exportComprasPath:
      process.env.SIRE_EXPORT_COMPRAS_PATH ??
      "/rvierce/resumen/web/resumencomprobantes/{periodo}/{codTipoResumen}/{codTipoArchivo}/exporta?codLibro={codLibro}",
    // DETALLE (propuesta): exporta la propuesta comprobante por comprobante. Son
    // endpoints distintos por libro (rvie=ventas, rce=compras) y async (ticket).
    // ⚠️ AJUSTABLE por entorno; calibrar con Modo diagnóstico si SUNAT cambia la ruta.
    propuestaVentasPath:
      process.env.SIRE_PROPUESTA_VENTAS_PATH ??
      "/rvie/propuesta/web/propuesta/{periodo}/exportapropuesta?codTipoArchivo=0",
    // RCE (compras) — verbo EXACTO del manual SIRE Compras v28:
    // exportacioncomprobantepropuesta, con codOrigenEnvio=2 (Servicio web).
    propuestaComprasPath:
      process.env.SIRE_PROPUESTA_COMPRAS_PATH ??
      "/rce/propuesta/web/propuesta/{periodo}/exportacioncomprobantepropuesta?codTipoArchivo=0&codOrigenEnvio=2",
    // NO INCLUIDOS (ventas) / EXCLUIDOS (compras): comprobantes que SUNAT dejó fuera de la
    // propuesta (rechazados, etc.). Mismo flujo async (ticket) que la propuesta.
    // ⚠️ AJUSTABLE por entorno; calibrar con Modo diagnóstico (varía según la versión del manual).
    noIncluidosVentasPath: process.env.SIRE_NOINCLUIDOS_VENTAS_PATH ?? "",
    noIncluidosComprasPath: process.env.SIRE_NOINCLUIDOS_COMPRAS_PATH ?? "",
    estadoPath:
      process.env.SIRE_ESTADO_PATH ??
      "/rvierce/gestionprocesosmasivos/web/masivo/consultaestadotickets?perIni={periodo}&perFin={periodo}&page=1&perPage=20&numTicket={ticket}",
    descargaPath:
      process.env.SIRE_DESCARGA_PATH ??
      "/rvierce/gestionprocesosmasivos/web/masivo/archivoreporte?nomArchivoReporte={nombre}&perTributario={periodo}&codLibro={codLibro}&codTipoArchivoReporte=00",
    // Confirmado empíricamente: 140000 = ventas (RVIE), 080000 = compras (RCE).
    codLibroVentas: process.env.SIRE_COD_LIBRO_VENTAS ?? "140000",
    codLibroCompras: process.env.SIRE_COD_LIBRO_COMPRAS ?? "080000",
    // Estado de presentación por periodo: .../omisos/{codLibro}/periodos
    omisosPath:
      process.env.SIRE_OMISOS_PATH ?? "/rvierce/padron/web/omisos/{codLibro}/periodos",
    // 1 dígito. 1 = resumen del registro (lo declarado, con datos por mes).
    codTipoResumen: process.env.SIRE_COD_TIPO_RESUMEN ?? "1",
    codTipoArchivo: process.env.SIRE_COD_TIPO_ARCHIVO ?? "0",
    defClientId: process.env.SUNAT_SIRE_CLIENT_ID ?? "",
    defClientSecret: process.env.SUNAT_SIRE_CLIENT_SECRET ?? "",
    forceMock: (process.env.SIRE_FORCE_MOCK ?? "false") === "true",
  };
}

export function periodoValido(periodo: string): boolean {
  if (!/^\d{6}$/.test(periodo)) return false;
  const mes = Number(periodo.slice(4, 6));
  return mes >= 1 && mes <= 12;
}

// ---- Utilidades -------------------------------------------------------------

async function leerDetalle(res: Response): Promise<string> {
  try {
    const txt = (await res.text()).trim();
    return txt ? `: ${txt.slice(0, 600)}` : "";
  } catch {
    return "";
  }
}

function trunc(s: string, n = 600): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

// Marcador interno: periodo terminado pero sin comprobantes (mes sin movimiento).
const VACIO = "__VACIO__";
// SUNAT aún está generando el reporte (ticket "En proceso") cuando se agotó el
// tiempo de espera. No es error: el front reintenta (reusa el ticket vía 42209).
const PENDIENTE = "__PENDIENTE__";

// ---- Autenticación oficial (OAuth2 password) -------------------------------

async function obtenerToken(
  cfg: SireConfig,
  ruc: string,
  solUser: string,
  solPass: string,
  clientId: string,
  clientSecret: string,
  diag: SireDiag
): Promise<string> {
  // Se limpia lo que suele colarse al copiar y pegar: espacios al inicio o al final en los cuatro
  // datos, y el Usuario SOL en minúsculas (SUNAT lo maneja siempre en mayúsculas).
  const usuario = solUser.trim().toUpperCase();
  clientId = clientId.trim();
  ruc = ruc.replace(/\D/g, "");
  const url = `${cfg.tokenUrl}/${clientId}/oauth2/token/`;
  const body = new URLSearchParams({
    grant_type: "password",
    scope: cfg.scope,
    client_id: clientId,
    client_secret: clientSecret.trim(),
    username: `${ruc}${usuario}`,
    password: solPass.trim(),
  });
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    const detalle = await leerDetalle(res);
    diag.pasos.push({
      paso: "auth",
      url: `${cfg.tokenUrl}/***/oauth2/token/`,
      metodo: "POST",
      httpStatus: res.status,
      ok: false,
      respuesta: trunc(detalle),
    });
    // SUNAT contesta EXACTAMENTE lo mismo ("access_denied · Error en la autenticacion del usuario")
    // falle el dato que falle: usuario, clave o API (comprobado contra SUNAT con un client_id inventado).
    if (res.status === 400 && /access_denied|autenticacion del usuario/i.test(detalle)) {
      throw new Error(
        `SUNAT rechazó los accesos (RUC ${ruc}, usuario ${usuario}). SUNAT responde lo mismo si falla cualquiera de estos datos: ` +
        `el Usuario SOL, la Clave SOL o el API SIRE (client_id / client_secret, que debe ser el de este mismo RUC y seguir vigente en SUNAT). ` +
        `Para ubicar cuál: consulta el ITF o el buzón de esta empresa con la misma clave. Si entran, el usuario y la clave están bien y lo que falla es el API SIRE; ` +
        `si no entran, vuelve a escribir la Clave SOL en "Accesos del cliente" (botón Cambiar).`
      );
    }
    throw new Error(`autenticación SUNAT (HTTP ${res.status})${detalle}`);
  }
  const json = (await res.json()) as Record<string, any>;
  // Mostramos en diagnóstico el scope/permiso concedido (NO el token) para
  // verificar si el credencial está habilitado para SIRE.
  const meta = {
    scope_solicitado: cfg.scope,
    scope_concedido: json.scope ?? "(no informado)",
    token_type: json.token_type ?? "(no informado)",
    expires_in: json.expires_in ?? "(no informado)",
  };
  diag.pasos.push({
    paso: "auth",
    metodo: "POST",
    httpStatus: 200,
    ok: true,
    respuesta: JSON.stringify(meta),
  });
  if (!json.access_token) throw new Error("autenticación SUNAT sin token");
  return json.access_token as string;
}

// ---- Paso: solicitar reporte (devuelve ticket) -----------------------------

function buildUrl(cfg: SireConfig, path: string, repl: Record<string, string>): string {
  let p = path;
  for (const [k, v] of Object.entries(repl)) {
    p = p.replaceAll(`{${k}}`, encodeURIComponent(v));
  }
  return `${cfg.apiBase}${p}`;
}

async function solicitarTicket(
  cfg: SireConfig,
  token: string,
  periodo: string,
  pathTemplate: string,
  codLibro: string,
  etiqueta: string,
  diag: SireDiag
): Promise<string> {
  const url = buildUrl(cfg, pathTemplate, {
    periodo,
    codTipoResumen: cfg.codTipoResumen,
    codTipoArchivo: cfg.codTipoArchivo,
    codLibro,
  });
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  const txt = await res.text();
  diag.pasos.push({
    paso: `ticket-${etiqueta}`,
    url,
    metodo: "GET",
    httpStatus: res.status,
    ok: res.ok,
    respuesta: trunc(txt),
  });
  if (!res.ok) {
    throw new Error(`solicitud ${etiqueta} (HTTP ${res.status}): ${trunc(txt, 200)}`);
  }
  let data: any = {};
  try {
    data = JSON.parse(txt);
  } catch {
    /* respuesta no-JSON; queda en diag */
  }
  const ticket = data.numTicket ?? data.numticket ?? data.ticket;
  if (!ticket) {
    throw new Error(`solicitud ${etiqueta} sin numTicket (ver diagnóstico)`);
  }
  return String(ticket);
}

// ---- Paso: esperar ticket y obtener nombre de archivo ----------------------

async function esperarArchivo(
  cfg: SireConfig,
  token: string,
  periodo: string,
  ticket: string,
  etiqueta: string,
  diag: SireDiag,
  // true (propuesta): descarga SIEMPRE que exista archivo, aunque el contador
  // de comprobantes venga en 0 (no siempre se puebla en la propuesta).
  descargarSiempre = false,
  // Opcional: recibe metadatos del ticket (codProceso, codTipoArchivoReporte,
  // numTicket, nº comprobantes) para la descarga (servicio 5.17 del manual).
  outMeta?: { codProceso?: string; codTipo?: string; numTicket?: string; comprobantes?: number; nombres?: string[] },
  // true: si al agotar el tiempo SUNAT sigue "En proceso", devuelve PENDIENTE
  // (para que el front reintente) en vez de lanzar error.
  permitirPendiente = false
): Promise<string> {
  const url = buildUrl(cfg, cfg.estadoPath, { periodo, ticket });
  // SUNAT puede tardar en generar el archivo (estado "05 = En proceso").
  const deadline = Date.now() + 95_000;
  let ultima = "";
  while (Date.now() < deadline) {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    const txt = await res.text();
    ultima = txt;
    if (!res.ok) {
      diag.pasos.push({
        paso: `estado-${etiqueta}`,
        url,
        metodo: "GET",
        httpStatus: res.status,
        ok: false,
        respuesta: trunc(txt),
      });
      throw new Error(`estado ${etiqueta} (HTTP ${res.status})`);
    }
    let data: any = {};
    try {
      data = JSON.parse(txt);
    } catch {
      /* ignore */
    }
    const registros: any[] = data.registros ?? data.registro ?? (Array.isArray(data) ? data : []);
    const reg = registros[0] ?? data;
    const det = reg?.detalleTicket ?? {};
    const estado = String(reg?.codEstadoProceso ?? det?.codEstadoEnvio ?? reg?.estado ?? "");
    const desc = String(reg?.desEstadoProceso ?? det?.desEstadoEnvio ?? "");
    const terminado = estado === "06" || /termin/i.test(desc);
    // Nº de comprobantes informados en el periodo (0 = mes sin movimiento).
    const comprobantes =
      Number(det?.cntCPInformados ?? det?.cntFilasvalidada ?? reg?.cntCPInformados ?? 0) || 0;
    // El nombre del archivo viene en el arreglo archivoReporte[0].nomArchivoReporte
    // (un .zip que contiene el .txt indicado en nomArchivoContenido).
    const archRep = Array.isArray(reg?.archivoReporte)
      ? reg.archivoReporte[0]
      : reg?.archivoReporte;
    const nombre =
      archRep?.nomArchivoReporte ??
      det?.nomArchivoReporte ??
      reg?.nomArchivoReporte ??
      archRep?.nomArchivoContenido ??
      reg?.nombreArchivo ??
      null;

    if (terminado) {
      if (outMeta) {
        outMeta.codProceso = String(reg?.codProceso ?? det?.codProceso ?? "");
        // Ojo: el campo de SUNAT trae la errata "codTipoAchivoReporte".
        outMeta.codTipo = String(archRep?.codTipoAchivoReporte ?? archRep?.codTipoArchivoReporte ?? "");
        outMeta.numTicket = ticket;
        outMeta.comprobantes = comprobantes;
        // Todos los archivos del ticket (un reporte grande puede venir en varios).
        outMeta.nombres = (Array.isArray(reg?.archivoReporte) ? reg.archivoReporte : []).map((a: any) => String(a?.nomArchivoReporte ?? "")).filter(Boolean);
      }
      diag.pasos.push({
        paso: `estado-${etiqueta}`,
        url,
        metodo: "GET",
        httpStatus: 200,
        ok: true,
        respuesta: trunc(txt, 2500),
      });
      // Si hay archivo generado, se descarga (la propuesta puede traer
      // cntCPInformados=0 aunque el archivo tenga datos).
      if (nombre && (descargarSiempre || comprobantes > 0)) return String(nombre);
      // Mes sin movimiento: no hay archivo útil que descargar -> totales en 0.
      if (comprobantes === 0) return VACIO;
      if (nombre) return String(nombre);
      throw new Error(`${etiqueta}: proceso terminado pero sin nombre de archivo`);
    }
    // Hay nombre de archivo pero el proceso no figura como terminado. Si SUNAT dice expresamente que SIGUE
    // en proceso, se espera: bajar el archivo ahora puede traerlo a medio generar (detalle incompleto).
    // Solo se baja ya cuando SUNAT no informa ningún estado.
    const sigueEnProceso = /^0[1-5]$/.test(estado) || /proceso|pendiente|cargad|generando|recib/i.test(desc);
    if (nombre && !sigueEnProceso) {
      diag.pasos.push({
        paso: `estado-${etiqueta}`,
        url,
        metodo: "GET",
        httpStatus: 200,
        ok: true,
        respuesta: trunc(txt, 2500),
      });
      return String(nombre);
    }
    if (/(09|error|fallo)/i.test(estado)) {
      throw new Error(`estado ${etiqueta}: proceso con error (${estado})`);
    }
    await new Promise((r) => setTimeout(r, 4000));
  }
  diag.pasos.push({
    paso: `estado-${etiqueta}`,
    url,
    metodo: "GET",
    ok: false,
    respuesta: trunc(ultima, 2500),
  });
  // SUNAT sigue generando el reporte. Si el llamador lo permite, devolvemos
  // PENDIENTE (el front reintentará y reusará este ticket); si no, es error.
  if (permitirPendiente) return PENDIENTE;
  throw new Error(
    `estado ${etiqueta}: SUNAT aún genera el reporte (En proceso). Espera unos segundos y vuelve a Consultar.`
  );
}

// ---- Paso: descargar y parsear --------------------------------------------

async function descargarReporte(
  cfg: SireConfig,
  token: string,
  periodo: string,
  nombre: string,
  codLibro: string,
  etiqueta: string,
  diag: SireDiag
): Promise<string> {
  const url = buildUrl(cfg, cfg.descargaPath, { nombre, periodo, codLibro });
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const detalle = await leerDetalle(res);
    diag.pasos.push({
      paso: `descarga-${etiqueta}`,
      url,
      metodo: "GET",
      httpStatus: res.status,
      ok: false,
      respuesta: trunc(detalle),
    });
    throw new Error(`descarga ${etiqueta} (HTTP ${res.status})`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  const texto = descomprimirSiHaceFalta(buf);
  diag.pasos.push({
    paso: `descarga-${etiqueta}`,
    url,
    metodo: "GET",
    httpStatus: 200,
    ok: true,
    respuesta: trunc(texto, 1200),
  });
  return texto;
}

/** Une varias partes de un mismo reporte (mismo encabezado): el encabezado va una sola vez. */
export function unirPartes(partes: string[]): string {
  const validas = partes.filter((t) => t && t.trim());
  if (validas.length <= 1) return validas[0] ?? "";
  const cab = validas[0].split(/\r?\n/).find((l) => l.trim()) ?? "";
  const out = [validas[0].replace(/\s+$/, "")];
  for (const t of validas.slice(1)) {
    const lineas = t.split(/\r?\n/);
    const i = lineas.findIndex((l) => l.trim());
    // Si la parte repite el encabezado, se quita.
    if (i >= 0 && cab && lineas[i].trim() === cab.trim()) lineas.splice(0, i + 1);
    out.push(lineas.join("\n").replace(/\s+$/, ""));
  }
  return out.filter(Boolean).join("\n");
}

function descomprimirSiHaceFalta(buf: Buffer): string {
  // ZIP empieza con "PK" (0x50 0x4B).
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    try {
      const files = descomprimirSeguro(buf);
      const nombres = Object.keys(files).sort();
      if (!nombres.length) return "";
      // Un reporte grande puede venir partido en varios archivos dentro del ZIP: se unen todos
      // (antes solo se leía el primero y el detalle salía incompleto).
      const textos = nombres.filter((n) => /\.(txt|csv)$/i.test(n));
      const usar = textos.length ? textos : [nombres[0]];
      return unirPartes(usar.map((n) => strFromU8(files[n])));
    } catch {
      return "";
    }
  }
  return buf.toString("utf-8");
}

/**
 * Parsea los totales del archivo de PROPUESTA SUNAT (RVIE/RCE).
 * Formato real (separado por "|", con encabezado), columnas relevantes:
 *   - "BI Gravado DG/DGNG/DNG"  -> base imponible gravada
 *   - "IGV / IPM DG/DGNG/DNG"   -> IGV
 *   - "Valor Adq. NG"           -> no gravado / inafecto-exonerado
 *   - "Total CP"                -> importe total del comprobante
 */
function parseTotales(texto: string): SireBloque {
  const lineas = texto
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lineas.length === 0) {
    throw new Error("reporte vacío");
  }

  const delim = ["|", ";", "\t", ","].find((d) => lineas[0].includes(d)) ?? "|";
  const num = (s: string) => {
    const v = Number(String(s ?? "").replace(/[^\d.-]/g, ""));
    return Number.isNaN(v) ? 0 : v;
  };

  const primera = lineas[0].toLowerCase();
  const esEncabezado =
    primera.includes("total cp") ||
    primera.includes("bi gravado") ||
    primera.startsWith("ruc");

  let colsBase: number[];
  let colsIgv: number[];
  let colTotal: number;
  let colInaf: number;
  // Columna "Total Documentos" del resumen (nº de comprobantes por tipo).
  let colDocs = -1;
  let filas: string[];

  if (esEncabezado) {
    const header = lineas[0].split(delim).map((h) => h.trim().toLowerCase());
    // No deben contar como BASE GRAVADA: no gravadas, exonerado, inafecto,
    // exportación, ni "Valor Adq. NG" (compras no gravadas).
    const noGravable = /no\s*gravad|exoner|inafect|export|adq\.?\s*ng/;
    // Base imponible gravada: cualquier columna con "gravad"/"gravada" que NO
    // sea IGV ni una categoría no gravable. Cubre "BI Gravado DG" (compras),
    // "BI Gravada" / "Base Imponible Gravada" (ventas), DG/DGNG/DNG, etc.
    colsBase = header
      .map((h, i) => (/gravad/.test(h) && !/igv|ipm/.test(h) && !noGravable.test(h) ? i : -1))
      .filter((i) => i >= 0);
    // IGV: toda columna que mencione IGV o IPM.
    colsIgv = header
      .map((h, i) => (/igv|ipm/.test(h) ? i : -1))
      .filter((i) => i >= 0);
    colTotal = header.findIndex((h) => /total\s*cp|importe\s*total/.test(h));
    // Compras: "Valor Adq. NG"; ventas: exonerado/inafecto.
    colInaf = header.findIndex((h) => /valor\s*adq.*ng|exonerad|inafect/.test(h));
    colDocs = header.findIndex((h) => /total\s*documentos/.test(h));
    filas = lineas.slice(1);
  } else {
    // Respaldo: posiciones fijas del formato propuesta SUNAT (línea por CP).
    colsBase = [14, 16, 18];
    colsIgv = [15, 17, 19];
    colTotal = 24;
    colInaf = 20;
    filas = lineas;
  }

  if (colsBase.length === 0 && colTotal < 0) {
    throw new Error(
      "formato de reporte no reconocido"
    );
  }

  const b: SireBloque = {
    comprobantes: 0,
    baseImponible: 0,
    igv: 0,
    inafectoExonerado: 0,
    importeTotal: 0,
  };
  for (const linea of filas) {
    const cols = linea.split(delim);
    if (cols.length < 4) continue; // fila no válida
    const primera = (cols[0] ?? "").trim().toLowerCase();
    // Saltar fila de totales del resumen (evita duplicar).
    if (primera === "total" || primera === "") continue;
    // Nº de comprobantes: por "Total Documentos" (resumen) o 1 por fila.
    b.comprobantes += colDocs >= 0 ? num(cols[colDocs]) : 1;
    for (const c of colsBase) b.baseImponible += num(cols[c]);
    for (const c of colsIgv) b.igv += num(cols[c]);
    if (colInaf >= 0) b.inafectoExonerado += num(cols[colInaf]);
    if (colTotal >= 0) b.importeTotal += num(cols[colTotal]);
  }

  // Sin filas de datos: periodo sin movimiento -> totales en cero.
  if (b.comprobantes === 0) return b;

  if (b.importeTotal === 0) {
    b.importeTotal = b.baseImponible + b.igv + b.inafectoExonerado;
  }
  const r = (n: number) => Math.round(n * 100) / 100;
  return {
    comprobantes: b.comprobantes,
    baseImponible: r(b.baseImponible),
    igv: r(b.igv),
    inafectoExonerado: r(b.inafectoExonerado),
    importeTotal: r(b.importeTotal),
  };
}

// ---- Orquestación oficial --------------------------------------------------

async function flujoOficial(
  params: SireParams,
  cfg: SireConfig,
  clientId: string,
  clientSecret: string
): Promise<SireResultado> {
  const { ruc, periodo, solUser, solPass, diagnostico } = params;
  const diag: SireDiag = { periodo, pasos: [] };

  let token: string;
  try {
    token = await obtenerToken(cfg, ruc, solUser, solPass, clientId, clientSecret, diag);
  } catch (err) {
    if (diagnostico) {
      diag.pasos.push({
        paso: "error",
        ok: false,
        respuesta: err instanceof Error ? err.message : String(err),
      });
      return { diag };
    }
    throw err;
  }

  // El resumen suele devolver el CONTENIDO directo (HTTP 200 con el .txt).
  // Si en cambio devuelve un ticket (JSON numTicket), se usa el flujo asíncrono.
  const fetchResumen = async (
    etiqueta: string,
    pathTemplate: string,
    codLibro: string
  ): Promise<string | null> => {
    const url = buildUrl(cfg, pathTemplate, {
      periodo,
      codTipoResumen: cfg.codTipoResumen,
      codTipoArchivo: cfg.codTipoArchivo,
      codLibro,
    });
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      });
      const txt = await res.text();
      diag.pasos.push({
        paso: `solicitud-${etiqueta}`,
        url,
        metodo: "GET",
        httpStatus: res.status,
        ok: res.ok,
        respuesta: trunc(txt, 900),
      });
      if (!res.ok) {
        // 1070 = sin comprobantes en el periodo -> vacío (cero), no error.
        if (/1070|no se ha encontrado/i.test(txt)) return "";
        throw new Error(`${etiqueta} (HTTP ${res.status}): ${trunc(txt, 150)}`);
      }
      // ¿Ticket asíncrono o contenido directo?
      let ticket = "";
      try {
        const j = JSON.parse(txt);
        ticket = String(j.numTicket ?? j.numticket ?? j.ticket ?? "");
      } catch {
        /* no es JSON -> contenido directo del resumen */
      }
      if (ticket) {
        const nombre = await esperarArchivo(cfg, token, periodo, ticket, etiqueta, diag);
        if (nombre === VACIO) return "";
        return await descargarReporte(cfg, token, periodo, nombre, codLibro, etiqueta, diag);
      }
      return txt;
    } catch (err) {
      diag.pasos.push({
        paso: `error-${etiqueta}`,
        ok: false,
        respuesta: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  };

  // "" = periodo válido sin movimiento; null = error.
  const fV = await fetchResumen("ventas", cfg.exportVentasPath, cfg.codLibroVentas);
  const fC = await fetchResumen("compras", cfg.exportComprasPath, cfg.codLibroCompras);

  // Estado REAL de presentación (endpoint omisos/periodos). Se consulta también
  // en modo diagnóstico para capturar la respuesta cruda y calibrar.
  const presV = await estadoPresentado(cfg, token, cfg.codLibroVentas, periodo, "ventas", diag);
  const presC = await estadoPresentado(cfg, token, cfg.codLibroCompras, periodo, "compras", diag);

  if (diagnostico) {
    return { diag };
  }

  if (fV === null && fC === null) {
    throw new Error("no se pudo obtener ni ventas ni compras");
  }
  const ventas = fV ? parseTotales(fV) : bloqueCero();
  const compras = fC ? parseTotales(fC) : bloqueCero();
  return {
    resumen: {
      periodo,
      ventas,
      compras,
      presentadoVentas: presV === true,
      presentadoCompras: presC === true,
      // No obligado a llevar SIRE (ambos padrones vacíos) → montos "no aplican".
      noObligado: presV === "no-obligado" && presC === "no-obligado",
      fuente: "oficial",
      consultadoAt: new Date().toISOString(),
    },
    diag,
  };
}

function bloqueCero(): SireBloque {
  return { comprobantes: 0, baseImponible: 0, igv: 0, inafectoExonerado: 0, importeTotal: 0 };
}

// ---- Estado de presentación del registro por periodo -----------------------

/** Devuelve si el registro del periodo fue presentado (true), no presentado
 * (false) o desconocido (null). Endpoint: .../omisos/{codLibro}/periodos.
 * Captura la respuesta cruda en el diagnóstico para poder calibrar. */
async function estadoPresentado(
  cfg: SireConfig,
  token: string,
  codLibro: string,
  periodo: string,
  etiqueta: string,
  diag?: SireDiag
): Promise<boolean | "no-obligado" | null> {
  const url = `${cfg.apiBase}${cfg.omisosPath.replace("{codLibro}", codLibro)}`;
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    const txt = await res.text();

    // Contribuyente NO OBLIGADO a llevar SIRE (p. ej. persona natural sin
    // negocio): SUNAT lo indica en la respuesta. No es "desconocido".
    // (Ajustable con Modo diagnóstico si el texto exacto varía.)
    if (/no\s+(se\s+encuentra\s+)?(est[aá]\s+)?obligad|no\s+afecto|sin\s+obligaci[oó]n|no\s+lleva\s+(el\s+)?registro/i.test(txt)) {
      diag?.pasos.push({
        paso: `presentacion-${etiqueta}`,
        url,
        metodo: "GET",
        httpStatus: res.status,
        ok: res.ok,
        respuesta: trunc(`[NO OBLIGADO] ${txt}`, 1800),
      });
      return "no-obligado";
    }

    let data: any = null;
    try {
      data = JSON.parse(txt);
    } catch {
      /* respuesta no-JSON; queda en diagnóstico */
    }

    // Padrón VACÍO (HTTP 200 con []) = contribuyente NO inscrito/obligado en el
    // SIRE (p. ej. persona natural sin negocio). Se marca "no-obligado".
    if (res.ok) {
      const top0: any = Array.isArray(data)
        ? data
        : data?.registros ?? data?.lista ?? data?.periodos ?? data?.listaPeriodos ?? data?.detalle;
      if (Array.isArray(top0) && top0.length === 0) {
        diag?.pasos.push({
          paso: `presentacion-${etiqueta}`,
          url,
          metodo: "GET",
          httpStatus: res.status,
          ok: true,
          respuesta: trunc(`[periodo=${periodo} → padrón vacío = NO OBLIGADO] ${txt}`, 1800),
        });
        return "no-obligado";
      }
    }

    let estado: boolean | null = null;
    let detalle = "sin coincidencia";
    if (data) {
      // La respuesta agrupa por ejercicio: array de años, y cada uno trae
      // lisPeriodos[] con {perTributario, codEstado, desEstado} por mes.
      const top: any[] = Array.isArray(data)
        ? data
        : data.registros ?? data.lista ?? data.periodos ?? data.listaPeriodos ?? data.detalle ?? [];
      const flat: any[] = [];
      for (const item of Array.isArray(top) ? top : []) {
        if (Array.isArray(item?.lisPeriodos)) flat.push(...item.lisPeriodos);
        else if (Array.isArray(item?.periodos)) flat.push(...item.periodos);
        else flat.push(item);
      }
      const soloDigitos = (v: any) => String(v ?? "").replace(/\D/g, "");
      const reg = flat.find((p) => {
        const n = soloDigitos(
          p?.perTributario ?? p?.periodo ?? p?.perPeriodo ?? p?.perTrib ?? p?.numPeriodo
        );
        return n === periodo;
      });
      if (reg) {
        const des = String(
          reg.desEstado ?? reg.descEstado ?? reg.estado ?? reg.desEstadoProceso ?? ""
        ).toLowerCase();
        detalle = `desEstado="${des}"`;
        if (des) estado = des.includes("presentado") && !des.includes("no presentado");
      }
    }

    diag?.pasos.push({
      paso: `presentacion-${etiqueta}`,
      url,
      metodo: "GET",
      httpStatus: res.status,
      ok: res.ok,
      respuesta: trunc(`[periodo=${periodo} → ${estado} (${detalle})] ${txt}`, 1800),
    });
    return estado;
  } catch (e) {
    diag?.pasos.push({
      paso: `presentacion-${etiqueta}`,
      url,
      ok: false,
      respuesta: e instanceof Error ? e.message : String(e),
    });
    return null;
  }
}

// ---- Modo simulado (determinista por RUC + periodo) ------------------------

function simularBloque(seedBuf: Buffer, escala: number): SireBloque {
  const seed = seedBuf[0] + seedBuf[1] * 256 + seedBuf[2] * 65536;
  const base = Math.round((5000 + (seed % 195000)) * escala);
  const igv = Math.round(base * 0.18 * 100) / 100;
  const inaf = Math.round((seed % 4000) * escala);
  const comprobantes = 5 + (seedBuf[3] % 120);
  return {
    comprobantes,
    baseImponible: base,
    igv,
    inafectoExonerado: inaf,
    importeTotal: Math.round((base + igv + inaf) * 100) / 100,
  };
}

function simular(ruc: string, periodo: string): SireResumen {
  const hV = crypto.createHash("md5").update(`${ruc}-${periodo}-ventas`).digest();
  const hC = crypto.createHash("md5").update(`${ruc}-${periodo}-compras`).digest();
  return {
    periodo,
    ventas: simularBloque(hV, 1),
    compras: simularBloque(hC, 0.7),
    presentadoVentas: true,
    presentadoCompras: true,
    fuente: "simulado",
    consultadoAt: new Date().toISOString(),
  };
}

// ---- API pública ------------------------------------------------------------

export async function consultarResumenSire(
  params: SireParams
): Promise<SireResultado> {
  const { ruc, periodo, solUser, solPass } = params;
  if (!/^\d{11}$/.test(ruc)) throw new Error("RUC inválido.");
  if (!periodoValido(periodo)) {
    throw new Error("Periodo inválido (use formato AAAAMM, p. ej. 202606).");
  }

  const cfg = getConfig();

  // El ejemplo (real=false) o el modo forzado devuelven datos simulados.
  if (params.real !== true || cfg.forceMock) {
    return { resumen: simular(ruc, periodo) };
  }

  // Consulta REAL: exige credenciales; NO cae a simulado para no confundir.
  if (!solUser || !solPass) {
    throw new Error(
      "Para el dato real ingresa el Usuario SOL y la Clave SOL (se borran por seguridad tras cada consulta, vuelve a escribir la clave)."
    );
  }

  const clientId = params.clientId || cfg.defClientId;
  const clientSecret = params.clientSecret || cfg.defClientSecret;
  if (!clientId || !clientSecret) {
    throw new Error(
      "Faltan las credenciales de la app SIRE (client_id y client_secret). " +
        "Genéralas en SUNAT SOL o configúralas en la plataforma."
    );
  }

  try {
    return await flujoOficial(params, cfg, clientId, clientSecret);
  } catch (err) {
    const detalle = err instanceof Error ? err.message : String(err);
    console.error("[SIRE] Falló consulta oficial:", detalle);
    throw new Error(`No se pudo obtener el SIRE real — ${detalle}`);
  }
}

/** Estado de presentación de un periodo (sin descargar montos). */
export interface SireEstadoPeriodo {
  periodo: string;
  presentadoVentas: boolean | null;
  presentadoCompras: boolean | null;
}

/**
 * Consulta SOLO el estado presentado/no presentado (RVIE + RCE) para un rango de
 * periodos, sin descargar los resúmenes. Rápido: 1 token + omisos/periodos por
 * libro. Reutiliza el mismo endpoint que ya alimenta el SIRE.
 */
export async function consultarEstadoSire(params: {
  ruc: string;
  periodos: string[];
  solUser: string;
  solPass: string;
  clientId?: string;
  clientSecret?: string;
  diagnostico?: boolean;
}): Promise<{ estados?: SireEstadoPeriodo[]; noObligado?: boolean; diag?: SireDiag }> {
  const { ruc, solUser, solPass } = params;
  if (!/^\d{11}$/.test(ruc)) throw new Error("RUC inválido.");
  const validos = (params.periodos ?? []).filter(periodoValido);
  if (!validos.length) throw new Error("Indica al menos un periodo válido (AAAAMM).");
  if (!solUser || !solPass) throw new Error("Ingresa el Usuario SOL y la Clave SOL.");

  const cfg = getConfig();
  const clientId = params.clientId || cfg.defClientId;
  const clientSecret = params.clientSecret || cfg.defClientSecret;
  if (!clientId || !clientSecret) {
    throw new Error("Faltan las credenciales de la app SIRE (client_id y client_secret).");
  }

  const diag: SireDiag = { periodo: validos.join(","), pasos: [] };
  const token = await obtenerToken(cfg, ruc, solUser, solPass, clientId, clientSecret, diag);
  const estados: SireEstadoPeriodo[] = [];
  let ventasNoObl = false;
  let comprasNoObl = false;
  for (const periodo of validos) {
    const presV = await estadoPresentado(cfg, token, cfg.codLibroVentas, periodo, "ventas", diag);
    const presC = await estadoPresentado(cfg, token, cfg.codLibroCompras, periodo, "compras", diag);
    if (presV === "no-obligado") ventasNoObl = true;
    if (presC === "no-obligado") comprasNoObl = true;
    estados.push({
      periodo,
      presentadoVentas: presV === "no-obligado" ? null : presV,
      presentadoCompras: presC === "no-obligado" ? null : presC,
    });
  }
  // No obligado solo si AMBOS padrones (RVIE y RCE) vienen vacíos (más seguro).
  const noObligado = ventasNoObl && comprasNoObl;
  if (params.diagnostico) return { diag };
  return { estados, noObligado, diag };
}

// ============================================================
//  DETALLE SIRE (propuesta comprobante por comprobante)
// ============================================================
// A diferencia del resumen (totales), la PROPUESTA devuelve el detalle: una
// fila por comprobante con sus columnas (fecha, tipo, serie, número, RUC,
// razón social, base, IGV, total…). Flujo: token → exporta propuesta (ticket)
// → espera archivo → descarga TXT → se devuelve tal cual (columnas + filas).

export interface SireDetalleBloque {
  columnas: string[];
  filas: string[][];
  comprobantes: number;
  /** Comprobantes que SUNAT informó en el ticket (0 = no lo informó). Sirve para detectar un archivo incompleto. */
  informados?: number;
}
export interface SireDetalleResultado {
  periodo: string;
  ventas?: SireDetalleBloque;
  compras?: SireDetalleBloque;
  /** SUNAT aún genera el reporte (ticket "En proceso"): reintentar en unos seg. */
  pendiente?: boolean;
  diag?: SireDiag;
}

/** Exporta la propuesta (detalle). Devuelve el TXT crudo, "" si no hay
 *  movimiento, o null si falló (queda registrado en el diagnóstico). */
async function exportarPropuesta(
  cfg: SireConfig,
  token: string,
  periodo: string,
  pathTemplate: string | string[],
  codLibro: string,
  etiqueta: string,
  diag: SireDiag,
  opts: { seguirEn4xx?: boolean; info?: { informados?: number; archivos?: number } } = {}
): Promise<string | null> {
  const candidatos = Array.isArray(pathTemplate) ? pathTemplate : [pathTemplate];
  // "Sin información" de SUNAT. En las consultas con rutas por calibrar solo vale su código
  // 1070: un "no se ha encontrado" genérico puede ser simplemente que la ruta no existe.
  const sinInfo = (t: string) => (opts.seguirEn4xx ? /\b1070\b/.test(t) : /1070|no se ha encontrado/i.test(t));
  try {
    let res!: Response;
    let txt = "";
    let url = "";
    // Prueba cada endpoint candidato (para RCE hay variantes de verbo); ante
    // 429 reintenta con backoff; ante 5xx pasa al siguiente candidato.
    for (let ci = 0; ci < candidatos.length; ci++) {
      url = buildUrl(cfg, candidatos[ci], { periodo, codLibro });
      for (let intento = 0; intento < 4; intento++) {
        res = await fetch(url, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        });
        txt = await res.text();
        if (res.status !== 429) break;
        diag.pasos.push({
          paso: `propuesta-${etiqueta}`,
          url,
          metodo: "GET",
          httpStatus: 429,
          ok: false,
          respuesta: `429 Too Many Requests — reintento ${intento + 1}/4`,
        });
        if (intento < 3) await new Promise((r) => setTimeout(r, 4000 * (intento + 1)));
      }
      diag.pasos.push({
        paso: `propuesta-${etiqueta}`,
        url,
        metodo: "GET",
        httpStatus: res.status,
        ok: res.ok,
        respuesta: trunc(txt, 1200),
      });
      // 200 o "sin movimiento" → dejar de probar candidatos.
      if (res.ok || sinInfo(txt)) break;
      // 5xx y quedan candidatos → probar el siguiente verbo/endpoint.
      if (res.status >= 500 && ci < candidatos.length - 1) continue;
      // Rutas aún por calibrar (no incluidos): un 4xx de "ruta no existe" también pasa al siguiente.
      if (opts.seguirEn4xx && res.status >= 400 && !/42209/.test(txt) && ci < candidatos.length - 1) continue;
      break;
    }
    if (res.status === 429) {
      throw new Error(`${etiqueta}: SUNAT limitó las solicitudes (429 Too Many Requests). Espera 1–2 minutos y reintenta.`);
    }
    // Baja el archivo por un ticket asíncrono (esperar → descargar). La propuesta
    // vacía (cntCPInformados=0) se trata como periodo sin movimiento (no error).
    const bajarPorTicket = async (ticket: string): Promise<string> => {
      const meta: { codProceso?: string; codTipo?: string; numTicket?: string; comprobantes?: number; nombres?: string[] } = {};
      const nombre = await esperarArchivo(cfg, token, periodo, ticket, etiqueta, diag, true, meta, true);
      if (nombre === VACIO) return "";
      if (nombre === PENDIENTE) return PENDIENTE; // SUNAT sigue generando → el front reintenta
      if (opts.info) opts.info.informados = meta.comprobantes ?? 0;
      try {
        const primero = await descargarPropuesta(cfg, token, periodo, nombre, codLibro, meta, etiqueta, diag);
        // Reporte partido en varios archivos: se bajan todos y se unen.
        const otros = (meta.nombres ?? []).filter((n) => n && n !== nombre);
        if (!otros.length) return primero;
        diag.pasos.push({ paso: `propuesta-${etiqueta}`, ok: true, respuesta: `SUNAT entregó el reporte en ${otros.length + 1} archivos: se descargan y se unen.` });
        const partes = [primero];
        for (const n of otros) partes.push(await descargarPropuesta(cfg, token, periodo, n, codLibro, meta, etiqueta, diag));
        if (opts.info) opts.info.archivos = partes.length;
        return unirPartes(partes);
      } catch (e) {
        if ((meta.comprobantes ?? 0) === 0) {
          diag.pasos.push({ paso: `propuesta-${etiqueta}`, ok: true, respuesta: "Periodo sin comprobantes (cntCPInformados=0): no hay archivo de propuesta que descargar." });
          return "";
        }
        throw e;
      }
    };

    if (!res.ok) {
      if (sinInfo(txt)) return "";
      // 42209: ya hay un proceso de "Generar archivo exportar propuesta" EN CURSO.
      // SUNAT no deja lanzar otro y devuelve el Ticket en el mensaje → reusamos
      // ESE ticket (esperar + descargar) en vez de fallar.
      const mTicket = txt.match(/Ticket:\s*(\d{6,})/i);
      if (/42209/.test(txt) && mTicket) {
        diag.pasos.push({ paso: `propuesta-${etiqueta}`, ok: true, respuesta: `Ya había un proceso en curso; reuso el Ticket ${mTicket[1]}.` });
        return await bajarPorTicket(mTicket[1]);
      }
      throw new Error(`${etiqueta} (HTTP ${res.status}): ${trunc(txt, 150)}`);
    }
    // ¿Ticket asíncrono o contenido directo?
    let ticket = "";
    try {
      const j = JSON.parse(txt);
      ticket = String(j.numTicket ?? j.numticket ?? j.ticket ?? "");
    } catch {
      /* contenido directo */
    }
    if (ticket) return await bajarPorTicket(ticket);
    return txt;
  } catch (err) {
    diag.pasos.push({
      paso: `error-${etiqueta}`,
      ok: false,
      respuesta: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** Descarga el archivo de la PROPUESTA. El endpoint archivoreporte devuelve 500
 *  si los parámetros no son los exactos y estos varían por versión del manual
 *  SUNAT; por eso probamos varias combinaciones hasta obtener el ZIP/TXT. */
async function descargarPropuesta(
  cfg: SireConfig,
  token: string,
  periodo: string,
  nombre: string,
  codLibro: string,
  meta: { codTipo?: string; codProceso?: string; numTicket?: string },
  etiqueta: string,
  diag: SireDiag
): Promise<string> {
  const base = "/rvierce/gestionprocesosmasivos/web/masivo/archivoreporte";
  const codTipo = meta.codTipo || "00";
  const codProceso = meta.codProceso || "10";
  const numTicket = meta.numTicket || "";
  // Endpoint del manual SUNAT v30 (5.17 Descargar archivo): query string. El
  // ejemplo usa 3 params, pero la tabla marca perTributario/codProceso/numTicket
  // como obligatorios: probamos ambas formas hasta obtener el ZIP/TXT.
  const intentos: string[] = [
    "?nomArchivoReporte={nombre}&codTipoArchivoReporte={codTipo}&codLibro={codLibro}&perTributario={periodo}&codProceso={codProceso}&numTicket={numTicket}",
    "?nomArchivoReporte={nombre}&codTipoArchivoReporte={codTipo}&codLibro={codLibro}",
    "?nomArchivoReporte={nombre}&codTipoArchivoReporte=00&codLibro={codLibro}",
    "?nomArchivoReporte={nombre}&codLibro={codLibro}",
  ];
  const override = process.env.SIRE_DESCARGA_PROPUESTA_QUERY;
  if (override) intentos.unshift(override.startsWith("?") ? override : `?${override}`);

  let ultimoStatus = 0;
  for (const q of intentos) {
    const url = buildUrl(cfg, base + q, { nombre, codTipo, codLibro, periodo, codProceso, numTicket });
    try {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      ultimoStatus = res.status;
      const buf = Buffer.from(await res.arrayBuffer());
      const esZip = buf[0] === 0x50 && buf[1] === 0x4b;
      const texto = descomprimirSiHaceFalta(buf);
      const pareceError = !esZip && /<html|error\s*5\d\d|request failed|not found|"cod"\s*:\s*"[45]/i.test(texto.slice(0, 200));
      if (res.ok && texto && !pareceError) {
        diag.pasos.push({ paso: `descarga-${etiqueta}`, url, metodo: "GET", httpStatus: 200, ok: true, respuesta: trunc(texto, 1500) });
        return texto;
      }
      diag.pasos.push({ paso: `descarga-${etiqueta}`, url, metodo: "GET", httpStatus: res.status, ok: false, respuesta: trunc(esZip ? "(zip vacío)" : texto, 300) });
    } catch (e) {
      diag.pasos.push({ paso: `descarga-${etiqueta}`, url, metodo: "GET", ok: false, respuesta: e instanceof Error ? e.message : String(e) });
    }
  }
  throw new Error(`descarga ${etiqueta}: archivoreporte devolvió error (HTTP ${ultimoStatus}). Revisa el diagnóstico.`);
}

/** Convierte el TXT del detalle en columnas + filas (tolerante a encabezado). */
function parseDetalle(texto: string): SireDetalleBloque {
  const lineas = texto.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lineas.length) return { columnas: [], filas: [], comprobantes: 0 };
  const delim = ["|", ";", "\t", ","].find((d) => lineas[0].includes(d)) ?? "|";
  const first = lineas[0];
  const esHeader =
    /[a-zA-ZáéíóúÁÉÍÓÚñÑ]/.test(first) &&
    /ruc|fecha|comprob|serie|igv|base|tipo|raz[oó]n|adquir|proveedor|emisor/i.test(first);
  let columnas: string[];
  let filas: string[][];
  if (esHeader) {
    columnas = first.split(delim).map((s) => s.trim());
    filas = lineas.slice(1).map((l) => l.split(delim).map((c) => c.trim()));
  } else {
    const n = first.split(delim).length;
    columnas = Array.from({ length: n }, (_, i) => `Columna ${i + 1}`);
    filas = lineas.map((l) => l.split(delim).map((c) => c.trim()));
  }
  // Descarta filas de total / vacías.
  filas = filas.filter((f) => {
    const p = (f[0] ?? "").toLowerCase();
    return p !== "total" && p !== "" && f.length >= 3;
  });
  // Normaliza el ancho de cada fila al nº de columnas.
  const ncol = columnas.length;
  filas = filas.map((f) => { const r = f.slice(0, ncol); while (r.length < ncol) r.push(""); return r; });
  // Quita columnas totalmente vacías (el SIRE trae muchas CLU vacías al final).
  if (filas.length > 0) {
    const keep = columnas.map((_, j) => filas.some((f) => (f[j] ?? "").trim() !== ""));
    columnas = columnas.filter((_, j) => keep[j]);
    filas = filas.map((f) => f.filter((_, j) => keep[j]));
  }
  return { columnas, filas, comprobantes: filas.length };
}

/** Extrae el DETALLE SIRE (propuesta) de ventas y/o compras de un periodo. */
export async function consultarDetalleSire(
  params: SireParams & { incluirVentas?: boolean; incluirCompras?: boolean }
): Promise<SireDetalleResultado> {
  const { ruc, periodo, solUser, solPass } = params;
  if (!/^\d{11}$/.test(ruc)) throw new Error("RUC inválido.");
  if (!periodoValido(periodo)) throw new Error("Periodo inválido (use AAAAMM, p. ej. 202606).");
  if (!solUser || !solPass) throw new Error("Ingresa el Usuario SOL y la Clave SOL.");

  const cfg = getConfig();
  const clientId = params.clientId || cfg.defClientId;
  const clientSecret = params.clientSecret || cfg.defClientSecret;
  if (!clientId || !clientSecret) {
    throw new Error("Faltan las credenciales de la app SIRE (client_id y client_secret).");
  }

  const diag: SireDiag = { periodo, pasos: [] };
  let token: string;
  try {
    token = await obtenerToken(cfg, ruc, solUser, solPass, clientId, clientSecret, diag);
  } catch (err) {
    if (params.diagnostico) {
      diag.pasos.push({ paso: "error", ok: false, respuesta: err instanceof Error ? err.message : String(err) });
      return { periodo, diag };
    }
    throw err;
  }

  const incluirVentas = params.incluirVentas !== false;
  const incluirCompras = params.incluirCompras !== false;
  const infoV: { informados?: number; archivos?: number } = {}, infoC: { informados?: number; archivos?: number } = {};
  const tV = incluirVentas
    ? await exportarPropuesta(cfg, token, periodo, cfg.propuestaVentasPath, cfg.codLibroVentas, "ventas", diag, { info: infoV })
    : undefined;
  // RCE (compras): el verbo del endpoint varía según la versión del manual;
  // probamos las variantes conocidas hasta que una responda.
  const comprasCandidatos = [
    cfg.propuestaComprasPath,
    "/rce/propuesta/web/propuesta/{periodo}/exportacioncomprobantepropuesta?codTipoArchivo=0&codOrigenEnvio=1",
  ].filter((v, i, a) => a.indexOf(v) === i);
  const tC = incluirCompras
    ? await exportarPropuesta(cfg, token, periodo, comprasCandidatos, cfg.codLibroCompras, "compras", diag, { info: infoC })
    : undefined;

  if (params.diagnostico) return { periodo, diag };

  // PENDIENTE: SUNAT sigue generando el reporte del tipo pedido → el front
  // reintentará (al reintentar, el pedido devuelve 42209 y se reusa el ticket).
  if ((incluirVentas && tV === PENDIENTE) || (incluirCompras && tC === PENDIENTE)) {
    return { periodo, pendiente: true, diag };
  }

  // Falla solo si TODO lo pedido falló (null). "" = sin movimiento (válido).
  const pedidos = [tV, tC].filter((_x, i) => (i === 0 ? incluirVentas : incluirCompras));
  if (pedidos.length && pedidos.every((x) => x === null)) {
    const hay429 = diag.pasos.some((p) => /429|too many/i.test(String(p.respuesta ?? "")));
    throw new Error(
      hay429
        ? "SUNAT limitó las solicitudes (429 Too Many Requests). Espera 1–2 minutos y vuelve a intentar."
        : "No se pudo obtener el detalle. Vuelve a intentarlo en unos minutos."
    );
  }
  return {
    periodo,
    ventas: tV != null ? { ...parseDetalle(tV), informados: infoV.informados || undefined } : undefined,
    compras: tC != null ? { ...parseDetalle(tC), informados: infoC.informados || undefined } : undefined,
    diag,
  };
}

export function etiquetaPeriodo(periodo: string): string {
  if (!periodoValido(periodo)) return periodo;
  const meses = [
    "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
    "Julio", "Agosto", "Setiembre", "Octubre", "Noviembre", "Diciembre",
  ];
  const anio = periodo.slice(0, 4);
  const mes = Number(periodo.slice(4, 6));
  return `${meses[mes - 1]} ${anio}`;
}

// ============================================================
//  NO INCLUIDOS de la propuesta (comprobantes rechazados / dejados fuera por SUNAT)
// ============================================================
// Ventas (RVIE): "Propuesta / No incluidos" (p. ej. comprobantes RECHAZADOS).
// Compras (RCE): comprobantes "Excluidos" de la propuesta.
// No se mezclan con el detalle: van aparte (otra hoja del mismo Excel).

export interface SireNoIncluidosResultado {
  periodo: string;
  bloque?: SireDetalleBloque;
  /** SUNAT aún genera el archivo → reintentar. */
  pendiente?: boolean;
  /** SUNAT no entregó la lista (ruta por calibrar, servicio no disponible para ese periodo…). */
  noDisponible?: string;
  diag?: SireDiag;
}

export async function consultarNoIncluidosSire(
  params: SireParams & { tipo: "ventas" | "compras" }
): Promise<SireNoIncluidosResultado> {
  const { ruc, periodo, solUser, solPass, tipo } = params;
  if (!/^\d{11}$/.test(ruc)) throw new Error("RUC inválido.");
  if (!periodoValido(periodo)) throw new Error("Periodo inválido (use AAAAMM, p. ej. 202606).");
  if (!solUser || !solPass) throw new Error("Ingresa el Usuario SOL y la Clave SOL.");
  const cfg = getConfig();
  const clientId = params.clientId || cfg.defClientId;
  const clientSecret = params.clientSecret || cfg.defClientSecret;
  if (!clientId || !clientSecret) throw new Error("Faltan las credenciales de la app SIRE (client_id y client_secret).");

  const diag: SireDiag = { periodo, pasos: [] };
  let token: string;
  try {
    token = await obtenerToken(cfg, ruc, solUser, solPass, clientId, clientSecret, diag);
  } catch (err) {
    if (params.diagnostico) {
      diag.pasos.push({ paso: "error", ok: false, respuesta: err instanceof Error ? err.message : String(err) });
      return { periodo, diag };
    }
    throw err;
  }
  // Rutas candidatas (la del entorno primero). Varían según la versión del manual de SUNAT.
  const candidatos = (tipo === "ventas"
    ? [
        cfg.noIncluidosVentasPath,
        "/rvie/propuesta/web/noincluidos/{periodo}/exportanoincluidos?codTipoArchivo=0",
        "/rvie/propuesta/web/noincluidos/{periodo}/exportanoincluidos?mtoTotalDesde=&mtoTotalHasta=&fecDocumento=&codTipoArchivo=0",
      ]
    : [
        cfg.noIncluidosComprasPath,
        "/rce/propuesta/web/excluidos/{periodo}/exportaexcluidos?codTipoArchivo=0&codOrigenEnvio=2",
        "/rce/propuesta/web/excluidos/{periodo}/exportacioncomprobanteexcluido?codTipoArchivo=0&codOrigenEnvio=2",
      ]
  ).filter((v, i, a) => v && a.indexOf(v) === i);
  const etiqueta = tipo === "ventas" ? "no-incluidos-ventas" : "excluidos-compras";
  const t = await exportarPropuesta(cfg, token, periodo, candidatos, tipo === "ventas" ? cfg.codLibroVentas : cfg.codLibroCompras, etiqueta, diag, { seguirEn4xx: true });
  if (params.diagnostico) return { periodo, diag };
  if (t === PENDIENTE) return { periodo, pendiente: true, diag };
  if (t === null) {
    const hay429 = diag.pasos.some((x) => /429|too many/i.test(String(x.respuesta ?? "")));
    return { periodo, diag, noDisponible: hay429 ? "SUNAT limitó las solicitudes; vuelve a intentarlo en 1–2 minutos." : "SUNAT no entregó esta lista para el periodo." };
  }
  // Lista VACÍA: solo se da por cierta si SUNAT respondió bien (200 con archivo o ticket) o con
  // su código 1070 ("sin información"). Un "no encontrado" genérico (p. ej. una ruta que no
  // existe en esta versión de la API) NO significa que no haya rechazados.
  if (t === "") {
    const ult = [...diag.pasos].reverse().find((x) => x.paso === `propuesta-${etiqueta}`);
    const confirmado = Boolean(ult) && (ult!.ok === true || /\b1070\b/.test(String(ult!.respuesta ?? "")));
    if (!confirmado) {
      return { periodo, diag, noDisponible: `SUNAT no confirmó la lista (respondió HTTP ${ult?.httpStatus ?? "desconocido"}). No se puede asegurar que no haya comprobantes fuera de la propuesta.` };
    }
  }
  return { periodo, bloque: parseDetalle(t), diag };
}
