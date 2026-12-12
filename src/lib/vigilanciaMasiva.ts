// ============================================================
//  Carga MASIVA de claves para la vigilancia del buzón (solo supremo)
// ============================================================
// Pedido del dueño: una cuenta con más de 70 empresas no puede registrar la Clave SOL una por una.
// El supremo sube un Excel de esa cuenta con RUC · Usuario SOL · Clave SOL (· Razón social) y a cada
// empresa se le activa la vigilancia del buzón, igual que si la cuenta la activara en su ficha:
// la clave se guarda CIFRADA y vence a los 30 días, o el 31 de diciembre si la cuenta es "todo el año".
//   · Las claves NO se validan contra SUNAT al cargar (serían 70 ingresos seguidos): se comprueban en la
//     primera revisión; una clave mal escrita se rechaza y a la tercera vez se borra, como siempre.
//   · El Excel se procesa en memoria: no se guarda ni se devuelve ninguna clave.
//   · Empresas que aún no están en la cuenta: se crean solo si se pide, con las mismas reglas del alta
//     (un RUC por cuenta; un RUC que ya es de otra cuenta no se puede tomar).

import ExcelJS from "exceljs";
import type { Usuario } from "./types";
import { cifrar } from "./cifrado";
import { planEfectivo } from "./auth";
import { planIncluye } from "./modulos";
import { createCliente, duenoDeRuc, getClienteByRuc, registrarRucGlobal, setCredSire, setVigilancia } from "./db";
import { esRucDemo } from "./demo";
import { consultarSunat } from "./sunat";
import { venceVigilancia } from "./vigilanciaVence";

export const MAX_FILAS_CLAVES = 500;

export interface FilaClave { hoja: string; fila: number; ruc: string; usuario: string; clave: string; razonSocial: string }
/** `fuera` = la empresa del Excel no es de la cuenta (no es un error de la fila: simplemente no se carga). */
export interface ResultadoFila { hoja: string; fila: number; ruc: string; razonSocial: string; ok: boolean; fuera?: boolean; resultado: string }
export interface ResumenCarga { activadas: number; actualizadas: number; creadas: number; errores: number; fuera: number; vence: string; filas: ResultadoFila[] }
/** Una hoja del Excel con su tabla de claves ya ubicada. `columnas` = letras de Excel, para mostrarlas. */
export interface HojaClaves { hoja: string; filas: FilaClave[]; columnas: { ruc: string; usuario: string; clave: string; razon: string }; cabecera: number }

const plano = (v: unknown) => String(v ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();

function texto(c: ExcelJS.Cell): string {
  let v: any = c.value;
  if (v == null) return "";
  if (typeof v === "object" && !(v instanceof Date)) {
    if ("result" in v) v = v.result;
    else if (Array.isArray(v.richText)) return v.richText.map((x: any) => x.text).join("");
    else if ("text" in v) return String(v.text);
    else return "";
    if (v == null || typeof v === "object") return "";
  }
  if (v instanceof Date) return "";
  if (typeof v === "number") {
    // Una celda numérica con formato de ceros ("00000000") conserva los ceros que se ven en Excel.
    const ceros = /^0{2,}$/.exec(String(c.numFmt ?? ""));
    const t = Number.isInteger(v) ? String(v) : String(v);
    return ceros ? t.padStart(ceros[0].length, "0") : t;
  }
  return String(v);
}

const letra = (j: number) => { let s = ""; for (let n = j + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const ES_RUC = /^(10|15|16|17|20)\d{9}$/;
const soloDigitos = (t: string) => (/^[\d\s.\-']+$/.test(t) ? t.replace(/\D/g, "") : "");
const T_USUARIO = /usuario|^user/, T_CLAVE = /clave|contrasen|password|^pass/, T_RAZON = /razon social|contribuyente|empresa|nombre|cliente|denominacion/;
// Otros accesos que suelen estar en el mismo cuadro del estudio: no son la Clave SOL.
const T_OTRA = /afp|\bbn\b|banco|nacion|detrac|tribunal|\btf\b|sunarp|essalud|mpv|sunafil|reniec|correo|electronic|osce|municip/;
const T_SOL = /\bsol\b|sunat/;
// Celdas de relleno que no son un dato ("NO", "-", "X"…).
const vacio = (t: string) => !t || /^(-+|\.+|x|no|n\/?a|s\/?c|ninguno|no tiene)$/i.test(t);

/**
 * Ubica la tabla de claves dentro de una hoja, sin depender de su forma:
 *   · el encabezado puede estar en cualquiera de las primeras filas y en DOS niveles (p. ej. el grupo «CLAVE SOL»
 *     encima de RUC · USUARIO · CLAVE), con celdas combinadas;
 *   · la columna del RUC se reconoce por sus DATOS (11 dígitos), no por su título: en los cuadros de los estudios
 *     la primera columna suele titularse «RUC» y traer solo el número de orden;
 *   · si hay varios pares usuario/clave (SOL, AFP, detracciones, Tribunal Fiscal…) se toma el de SUNAT.
 */
function ubicar(m: string[][]): { cab: number; ruc: number; usuario: number; clave: number; razon: number } | null {
  const alto = m.length, ancho = m.reduce((a, r) => Math.max(a, r.length), 0);
  if (!alto || !ancho) return null;
  const T = m.slice(0, 25).map((r) => r.map(plano));
  // Fila de títulos: la más profunda de las primeras seguidas que nombran usuario y clave.
  let cab = -1;
  for (let i = 0; i < T.length; i++) {
    if (T[i].some((x) => T_USUARIO.test(x)) && T[i].some((x) => T_CLAVE.test(x) && !T_USUARIO.test(x))) { cab = i; while (cab + 1 < T.length && T[cab + 1].some((x) => T_USUARIO.test(x)) && T[cab + 1].some((x) => T_CLAVE.test(x))) cab++; break; }
  }
  // Sin columna de usuario: al menos una de clave.
  let sinUsuario = false;
  if (cab < 0) { cab = T.findIndex((r) => r.some((x) => T_CLAVE.test(x)) && r.some((x) => /\bruc\b/.test(x))); sinUsuario = cab >= 0; }
  const desde = cab + 1;
  // Columnas cuyo contenido son RUC.
  const nRuc: number[] = [], nLleno: number[] = [];
  for (let j = 0; j < ancho; j++) {
    let r = 0, ll = 0;
    for (let i = desde; i < alto; i++) { const t = (m[i][j] ?? "").trim(); if (!t) continue; ll++; if (ES_RUC.test(soloDigitos(t))) r++; }
    nRuc.push(r); nLleno.push(ll);
  }
  const colsRuc = nRuc.map((r, j) => (r >= 1 && r * 2 >= nLleno[j] ? j : -1)).filter((j) => j >= 0);
  if (!colsRuc.length) return null;
  const rucCerca = (u: number) => colsRuc.filter((j) => j < u).pop() ?? colsRuc[0];
  if (cab < 0) {
    // Sin títulos: RUC · Usuario · Clave · Razón social en columnas seguidas.
    const r = colsRuc[0];
    return { cab: -1, ruc: r, usuario: r + 1, clave: r + 2, razon: r + 3 < ancho ? r + 3 : -1 };
  }
  const tit = T[cab];
  // Título del grupo: lo que dicen las filas de arriba sobre esa columna.
  const grupo = (j: number) => { const o: string[] = []; for (let i = cab - 1; i >= Math.max(0, cab - 3); i--) { const x = T[i][j] ?? ""; if (x && x !== tit[j] && !o.includes(x)) o.push(x); } return o.join(" "); };
  let usuario = -1, clave = -1;
  if (sinUsuario) {
    clave = tit.findIndex((x) => T_CLAVE.test(x));
  } else {
    let mejor = -Infinity;
    for (let u = 0; u < ancho; u++) {
      if (!T_USUARIO.test(tit[u] ?? "")) continue;
      let k = -1;
      for (let j = u + 1; j <= u + 3 && j < ancho; j++) if (T_CLAVE.test(tit[j] ?? "") && !T_USUARIO.test(tit[j])) { k = j; break; }
      if (k < 0) for (let j = u - 1; j >= Math.max(0, u - 2); j--) if (T_CLAVE.test(tit[j] ?? "") && !T_USUARIO.test(tit[j])) { k = j; break; }
      if (k < 0) continue;
      const rotulo = `${tit[u]} ${tit[k]} ${grupo(u)} ${grupo(k)}`;
      let p = -u / 1000; // a igualdad, el de más a la izquierda
      if (T_SOL.test(rotulo)) p += 100;
      if (T_OTRA.test(rotulo)) p -= 100;
      if (colsRuc.includes(u - 1) || colsRuc.includes(Math.min(u, k) - 1)) p += 40;
      // Cuántas filas con RUC traen de verdad usuario y clave en ese par.
      const r = rucCerca(u); let con = 0, tot = 0;
      for (let i = desde; i < alto; i++) { if (!ES_RUC.test(soloDigitos((m[i][r] ?? "").trim()))) continue; tot++; if (!vacio((m[i][u] ?? "").trim()) && !vacio((m[i][k] ?? "").trim())) con++; }
      p += tot ? (con / tot) * 30 : 0;
      if (p > mejor) { mejor = p; usuario = u; clave = k; }
    }
    if (usuario < 0) return null;
  }
  const ruc = usuario >= 0 ? rucCerca(usuario) : rucCerca(clave);
  let razon = -1;
  for (let j = 0; j < ancho && razon < 0; j++) if (j !== ruc && j !== usuario && j !== clave && T_RAZON.test(tit[j] ?? "") && !T_USUARIO.test(tit[j]) && !T_CLAVE.test(tit[j])) razon = j;
  return { cab, ruc, usuario, clave, razon };
}

/**
 * Lee el Excel de claves. Acepta la plantilla (RUC · Usuario SOL · Clave SOL · Razón social) y los cuadros
 * propios de cada estudio: varias hojas, encabezado en dos filas, columnas en cualquier orden.
 * Devuelve una entrada por hoja que tenga RUC, usuario y clave.
 */
export async function leerExcelClaves(buf: Buffer | ArrayBuffer): Promise<{ hojas: HojaClaves[]; avisos: string[] }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as any);
  const avisos: string[] = [];
  const hojas: HojaClaves[] = [];
  for (const ws of wb.worksheets.slice(0, 60)) {
    if (ws.state && ws.state !== "visible") continue;
    const nf = Math.min(ws.rowCount, 3000), nc = Math.min(ws.columnCount, 80);
    const m: string[][] = [];
    for (let i = 1; i <= nf; i++) { const row = ws.getRow(i); const f: string[] = []; for (let j = 1; j <= nc; j++) f.push(texto(row.getCell(j))); m.push(f); }
    const u = ubicar(m);
    if (!u) continue;
    const filas: FilaClave[] = [];
    for (let i = u.cab + 1; i < m.length; i++) {
      const cr = (m[i][u.ruc] ?? "").trim(), d = cr.replace(/\D/g, "");
      const usuario = u.usuario >= 0 ? (m[i][u.usuario] ?? "").replace(/\s+/g, "").toUpperCase() : "";
      const clave = (m[i][u.clave] ?? "").trim();
      // Sin RUC en la fila (títulos, totales, filas en blanco): no es una empresa.
      if (!ES_RUC.test(soloDigitos(cr)) && !(d.length >= 5 && d.length <= 13 && !vacio(usuario) && !vacio(clave))) continue;
      if (filas.length >= MAX_FILAS_CLAVES) { avisos.push(`Hoja «${ws.name}»: solo se leyeron las primeras ${MAX_FILAS_CLAVES} filas.`); break; }
      filas.push({ hoja: ws.name, fila: i + 1, ruc: soloDigitos(cr) || d, usuario: vacio(usuario) ? "" : usuario, clave: vacio(clave) ? "" : clave, razonSocial: u.razon >= 0 ? (m[i][u.razon] ?? "").replace(/\s+/g, " ").trim().slice(0, 160) : "" });
    }
    if (!filas.length) continue;
    if (u.usuario < 0) avisos.push(`Hoja «${ws.name}»: no se encontró la columna del Usuario SOL.`);
    hojas.push({ hoja: ws.name, filas, cabecera: u.cab + 1, columnas: { ruc: letra(u.ruc), usuario: u.usuario >= 0 ? letra(u.usuario) : "", clave: letra(u.clave), razon: u.razon >= 0 ? letra(u.razon) : "" } });
  }
  if (!hojas.length) avisos.push("No se encontró ninguna hoja con RUC, usuario y clave. El Excel debe tener esas tres columnas (los RUC de 11 dígitos).");
  return { hojas, avisos };
}

export interface VistaHoja { hoja: string; cabecera: number; columnas: HojaClaves["columnas"]; filas: number; completas: number; incompletas: number; rucsCuenta: string[]; fuera: number; sugerida: boolean }
export interface VistaPrevia { hojas: VistaHoja[]; empresas: { ruc: string; razonSocial: string; vigilada: boolean }[] }

/** Qué trae cada hoja frente a las empresas de la cuenta (sin claves): para elegir las hojas antes de cargar. */
export function vistaPrevia(hojas: HojaClaves[], empresas: { ruc: string; razonSocial: string; vigilada: boolean }[]): VistaPrevia {
  const deCuenta = new Set(empresas.map((e) => e.ruc));
  const cubiertos = new Set<string>();
  const out: VistaHoja[] = hojas.map((h) => {
    const completas = h.filas.filter((f) => ES_RUC.test(f.ruc) && f.usuario && f.clave);
    const rucs = Array.from(new Set(completas.map((f) => f.ruc)));
    const rucsCuenta = rucs.filter((r) => deCuenta.has(r));
    // Se propone la hoja que aporta empresas de la cuenta que las hojas anteriores no traían.
    const aporta = rucsCuenta.some((r) => !cubiertos.has(r));
    if (aporta) rucsCuenta.forEach((r) => cubiertos.add(r));
    return { hoja: h.hoja, cabecera: h.cabecera, columnas: h.columnas, filas: h.filas.length, completas: rucs.length, incompletas: h.filas.length - completas.length, rucsCuenta, fuera: rucs.length - rucsCuenta.length, sugerida: aporta };
  });
  // Cuenta sin ninguna de esas empresas todavía: se propone la primera hoja con datos.
  if (!out.some((h) => h.sugerida) && out.length) out[0].sugerida = true;
  return { hojas: out, empresas };
}

/** Plantilla para llenar: columnas como texto, para que Excel no quite ceros ni cambie las claves. */
export async function plantillaClaves(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Claves");
  ws.columns = [{ header: "RUC", width: 16 }, { header: "Usuario SOL", width: 18 }, { header: "Clave SOL", width: 20 }, { header: "Razón social (solo si la empresa aún no está en la cuenta)", width: 58 }];
  ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF102B4D" } };
  for (let i = 1; i <= 4; i++) ws.getColumn(i).numFmt = "@";
  ws.views = [{ state: "frozen", ySplit: 1 }];
  const ay = wb.addWorksheet("Cómo llenarla");
  ay.columns = [{ width: 110 }];
  for (const l of [
    "Una fila por empresa: RUC (11 dígitos), Usuario SOL y Clave SOL tal como se escriben en SUNAT.",
    "Las tres columnas están en formato TEXTO para que Excel no cambie nada: no les quites ese formato (una clave solo de números perdería sus ceros).",
    "La clave distingue mayúsculas de minúsculas: cópiala exacta, sin espacios al inicio ni al final.",
    "La razón social solo hace falta si la empresa todavía no está registrada en la cuenta.",
    "Al subirla, cada clave se guarda cifrada para vigilar el buzón de esa empresa. Este archivo no se guarda en la plataforma: bórralo de tu equipo después de usarlo.",
  ]) ay.addRow([l]).alignment = { wrapText: true };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Activa (o actualiza) la vigilancia del buzón de cada fila en la cuenta indicada. `supremoId` queda como quien lo cargó. */
export async function cargarClaves(cuenta: Usuario, filas: FilaClave[], supremoId: string, opc: { crear: boolean }): Promise<ResumenCarga | { error: string }> {
  if (!planIncluye(planEfectivo(cuenta), "premium")) {
    return { error: `La cuenta ${cuenta.nombre || cuenta.email} no tiene un plan con vigilancia del buzón (Premium o Empresas): si se cargan las claves, la revisión de la noche las borraría. Cámbiale el plan primero.` };
  }
  const ahora = new Date();
  const vence = venceVigilancia(cuenta.vigilanciaAnual === true, ahora);
  const out: ResumenCarga = { activadas: 0, actualizadas: 0, creadas: 0, errores: 0, fuera: 0, vence, filas: [] };
  const fueraDe = new Set<string>();
  const vistos = new Map<string, FilaClave>();
  for (const f of filas) {
    const fin = (ok: boolean, resultado: string, razonSocial = f.razonSocial) => { out.filas.push({ hoja: f.hoja, fila: f.fila, ruc: f.ruc, razonSocial, ok, resultado }); if (!ok) out.errores++; };
    if (!/^\d{11}$/.test(f.ruc)) { fin(false, "El RUC debe tener 11 dígitos."); continue; }
    if (!f.usuario) { fin(false, "Falta el Usuario SOL."); continue; }
    if (!f.clave) { fin(false, "Falta la Clave SOL."); continue; }
    if (f.usuario.length > 30 || f.clave.length > 60) { fin(false, "Usuario o clave demasiado largos: revisa la fila."); continue; }
    if (fueraDe.has(f.ruc)) continue; // ya se dijo que esa empresa no es de la cuenta
    const antes = vistos.get(f.ruc);
    if (antes) {
      // El mismo RUC con los mismos accesos en otra hoja o fila no es un error: ya se cargó.
      if (antes.usuario === f.usuario && antes.clave === f.clave) continue;
      fin(false, `RUC repetido con OTRO usuario o clave: se usó lo de ${antes.hoja ? `la hoja «${antes.hoja}», ` : ""}fila ${antes.fila}. Revisa cuál es el vigente.`); continue;
    }
    vistos.set(f.ruc, f);
    if (esRucDemo(f.ruc)) { fin(false, "RUC de simulación: no se vigila."); continue; }
    try {
      let c = await getClienteByRuc(f.ruc, cuenta.id);
      let creada = false;
      if (!c) {
        if (!opc.crear) { fueraDe.add(f.ruc); vistos.delete(f.ruc); out.fuera++; out.filas.push({ hoja: f.hoja, fila: f.fila, ruc: f.ruc, razonSocial: f.razonSocial, ok: false, fuera: true, resultado: "No es una empresa de esta cuenta: no se cargó." }); continue; }
        const dueno = await duenoDeRuc(f.ruc);
        if (dueno && dueno.studioId !== cuenta.id) { fin(false, `El RUC ya está registrado por otra cuenta${dueno.ownerNombre ? ` (${dueno.ownerNombre})` : ""}: no se puede agregar a esta.`); continue; }
        // Razón social: la del Excel o, si no viene, la de SUNAT.
        let razon = f.razonSocial, sunat = null;
        if (!razon) { try { sunat = await consultarSunat(f.ruc); razon = sunat?.razonSocial ?? ""; } catch { /* sin consulta: se pide en el Excel */ } }
        if (!razon) { fin(false, "La empresa no está en la cuenta y no se pudo obtener su razón social: escríbela en el Excel."); continue; }
        c = await createCliente({ razonSocial: razon, ruc: f.ruc, email: "", telefono: "", sunat, ownerId: cuenta.id });
        await registrarRucGlobal(c.ruc, cuenta.id, c.id, cuenta.nombre).catch(() => {});
        creada = true; out.creadas++;
      }
      const yaTenia = c.vigilancia?.activo === true;
      // Mensajes ya conocidos: no se vuelven a avisar (igual que al activar desde la ficha).
      const conocidos = Array.from(new Set([...(c.vigilancia?.vistos ?? []), ...((c.buzon?.mensajes ?? []).map((m) => m.id).filter(Boolean))]));
      await setVigilancia(c.id, { activo: true, solUser: f.usuario, claveEnc: cifrar(f.clave), guardadaAt: ahora.toISOString(), venceAt: vence, aceptadoPor: supremoId, vistos: conocidos, erroresSeguidos: 0 });
      // El Usuario SOL queda también en la ficha (sin la clave) para que los demás módulos lo propongan.
      if (!c.credSire?.solUser) await setCredSire(c.id, { solUser: f.usuario, clientId: c.credSire?.clientId ?? "", clientSecret: c.credSire?.clientSecret ?? "", guardadoAt: ahora.toISOString() }).catch(() => null);
      if (yaTenia) out.actualizadas++; else out.activadas++;
      fin(true, creada ? "Empresa creada y vigilancia activada." : yaTenia ? "Clave actualizada (ya tenía la vigilancia)." : "Vigilancia activada.", c.razonSocial);
    } catch (e) { fin(false, `No se pudo cargar: ${e instanceof Error ? e.message : "error"}`); }
  }
  return out;
}
