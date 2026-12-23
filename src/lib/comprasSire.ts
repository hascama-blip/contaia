// ============================================================
//  Registro de Compras contable (StarSoft) vs Detalle SIRE de compras (RCE)
// ============================================================
// Pedido del dueño (dic-2026). Entrada = el «REGISTRO DE COMPRAS» que exporta StarSoft a Excel: una pestaña por
// MES (ENE, FEB…) de una empresa (caso real «RTP COMPRAS ANUALES.xlsx»), o una pestaña por empresa. Cada hoja:
//   fila 1: razón social · "REGISTRO DE COMPRAS ENERO DEL 2026" · fila 2: RUC · "MONEDA NACIONAL"
//   fila 4: Fecha · Fecha Venc. · [tipo, sin título] · Comprob. "F001 123427" · RUC · Proveedor ·
//           Base Imponible ×3 · Adquisiciones no Gravadas · I.G.V. ×3 (o ×4 con «I.G.V. Ley N.° 31556» y una
//           columna «Tasa IGV» que NO es importe) · Otros Tributos y Cargos · Total · Doc. Refe. · Fecha doc.
//           ref. · T. Camb. · Comp. Con "04 - 0001" (el asiento) · Base Refe.
//   última fila (sin Comprob.): los totales de la hoja → con ellos se COMPRUEBA la lectura.
// Se cruza contra el SIRE de compras de TODOS los meses a la vez: un comprobante emitido en un mes y registrado
// en otro concilia igual. Módulo puro: no lee archivos ni consulta SUNAT.

import type { CompNorm } from "./cruceSire";
import type { SireMes } from "./ingresosPdf";

export const TOLERANCIA_COMPRA = 0.1;
export const MESES_LARGO = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Setiembre", "Octubre", "Noviembre", "Diciembre"];
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const sinCeros = (s: string) => s.replace(/^0+/, "") || (s ? "0" : "");
const normH = (v: unknown) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const num = (v: unknown) => { const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/,/g, "").replace(/[^\d.-]/g, "")); return Number.isFinite(n) ? r2(n) : 0; };

const TIPOS: Record<string, string> = {
  "1": "Factura", "2": "Recibo por honorarios", "3": "Boleta", "4": "Liquidación de compra", "5": "Boleto aéreo", "7": "Nota de crédito", "8": "Nota de débito",
  "12": "Ticket", "13": "Documento bancario", "14": "Recibo de servicios", "50": "DUA / DAM", "91": "No domiciliado", "97": "N. crédito no domiciliado", "0": "Otros",
};
export const nombreTipoCompra = (t: string) => TIPOS[t] ?? (t ? `Tipo ${t.padStart(2, "0")}` : "Sin tipo");
/** "202601" → "Enero 2026". */
export const nombrePeriodo = (p: string) => (/^\d{6}$/.test(p) ? `${MESES_LARGO[Number(p.slice(4)) - 1] ?? p.slice(4)} ${p.slice(0, 4)}` : p || "—");
const perDe = (fecha: string) => (/^\d{4}-\d{2}/.test(fecha) ? fecha.slice(0, 4) + fecha.slice(5, 7) : "");

// ---- Lectura del Registro de Compras ---------------------------------------------------------------------------

export interface CompraCont {
  archivo: string; hoja: string; fila: number;
  /** Mes del registro (AAAAMM): la hoja donde está anotado. */
  periodo: string;
  fecha: string; fechaVenc: string;
  tipo: string; serie: string; numero: string;
  /** El comprobante tal como lo escribe el sistema contable ("F001 123427"). */
  comprob: string;
  /** La serie como está escrita en el registro ("001"; `serie` va sin ceros a la izquierda para cruzar). */
  serieTxt: string;
  ruc: string; proveedor: string;
  base: number; noGravado: number; igv: number; otros: number; total: number;
  tc: number;
  /** Asiento del sistema contable ("04-0001" = columna «Comp. Con»). */
  asiento: string;
  docRef: string;
}
export interface Importes { base: number; noGravado: number; igv: number; otros: number; total: number }
export interface RegistroMes {
  archivo: string; hoja: string; empresa: string; ruc: string; periodo: string;
  comprobantes: CompraCont[];
  /** Lo que suman las filas leídas y la fila de totales de la hoja (null si no la trae). */
  suma: Importes; pie: Importes | null;
  /** La suma leída coincide con la fila de totales (null = la hoja no trae totales). */
  cuadra: boolean | null;
}

const MESES_TITULO = ["ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO", "JULIO", "AGOSTO", "SETIEMBRE", "OCTUBRE", "NOVIEMBRE", "DICIEMBRE"];
const fechaCel = (v: unknown): string => {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10);
  const t = String(v ?? "").trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/); if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return "";
};
const filaTitulos = (rows: unknown[][]) => rows.slice(0, 25).findIndex((r) => { const h = (r ?? []).map(normH); return h.some((x) => x.startsWith("comprob")) && h.includes("proveedor") && h.includes("total"); });
/** ¿La hoja es un Registro de Compras (títulos Comprob. · Proveedor · Total)? */
export const esRegistroCompras = (rows: unknown[][]) => filaTitulos(rows) >= 0;

/** Parte "F001 123427", "001  274", "118  2026 167542" (DUA: aduana · año · número) o "5444901" (sin serie). */
export function partirComprobante(doc: string): { serie: string; numero: string } {
  const t = doc.trim().toUpperCase().split(/[\s-]+/).filter(Boolean);
  if (!t.length) return { serie: "", numero: "" };
  if (t.length === 1) {
    const u = t[0];
    if (/^[A-Z][A-Z0-9]{3}\d+$/.test(u)) return { serie: sinCeros(u.slice(0, 4)), numero: sinCeros(u.slice(4)) };
    return { serie: "", numero: sinCeros(u.replace(/\D/g, "")) };
  }
  return { serie: sinCeros(t[0]), numero: sinCeros(t[t.length - 1].replace(/\D/g, "")) };
}

/** Lee UNA hoja del Registro de Compras. Devuelve null si la hoja no lo es. */
export function leerRegistroCompras(rows: unknown[][], hoja: string, archivo: string): RegistroMes | null {
  const ih = filaTitulos(rows);
  if (ih < 0) return null;
  const h = (rows[ih] ?? []).map(normH);
  const col = (p: (x: string) => boolean) => h.findIndex(p);
  const cols = (p: (x: string) => boolean) => h.map((x, i) => (p(x) ? i : -1)).filter((i) => i >= 0);
  const cFecha = col((x) => x === "fecha"), cVenc = col((x) => x.startsWith("fecha venc")), cDoc = col((x) => x.startsWith("comprob"));
  const cTipoT = col((x) => x.includes("t/d") || x === "tipo" || x === "td");
  const cTipo = cTipoT >= 0 ? cTipoT : cDoc - 1; // la columna sin título justo antes de «Comprob.»
  const cRuc = col((x) => x === "ruc" || x.includes("r.u.c")), cNom = col((x) => x === "proveedor");
  const cBases = cols((x) => x.startsWith("base imponible") || x.startsWith("base operaci"));
  const cNoGrav = cols((x) => x.includes("no gravad"));
  const cIgvs = cols((x) => x.startsWith("i.g.v") || x.startsWith("igv")); // «Tasa IGV» no entra: no es un importe
  const cOtros = cols((x) => x.startsWith("otros trib") || x.startsWith("i.s.c") || x === "isc" || x.includes("icbper"));
  const cTotal = col((x) => x === "total");
  const cTc = col((x) => x.startsWith("t. camb") || x.startsWith("t.camb") || x.startsWith("tipo de cambio") || x === "tc");
  const cAsiento = col((x) => x.startsWith("comp. con") || x.startsWith("comp con") || x.startsWith("comp.con"));
  const cRef = col((x) => x.startsWith("doc. refe") || x.startsWith("doc refe"));

  // Encabezado de la hoja: empresa, RUC y periodo del título.
  const arriba = rows.slice(0, ih);
  const celdas = arriba.flat().map((c) => (c instanceof Date ? "" : String(c ?? "").trim())).filter(Boolean);
  const empresa = celdas.find((t) => !/registro de|^fecha\s*:|^hora\s*:|moneda|^p[aá]g/i.test(t) && /[A-Za-z]{3}/.test(t)) ?? "";
  const ruc = celdas.map((t) => t.replace(/\D/g, "")).find((x) => /^(10|15|16|17|20)\d{9}$/.test(x)) ?? "";
  let periodo = "";
  for (const t of celdas) {
    const u = t.toUpperCase().replace(/SEPTIEMBRE/g, "SETIEMBRE");
    if (!u.includes("REGISTRO")) continue;
    const mes = MESES_TITULO.findIndex((m) => u.includes(m)), anio = /\b(20\d{2})\b/.exec(u)?.[1];
    if (mes >= 0 && anio) { periodo = `${anio}${String(mes + 1).padStart(2, "0")}`; break; }
  }

  const comprobantes: CompraCont[] = [];
  const suma: Importes = { base: 0, noGravado: 0, igv: 0, otros: 0, total: 0 };
  let pie: Importes | null = null;
  const importes = (r: unknown[]): Importes => ({
    base: r2(cBases.reduce((a, i) => a + num(r[i]), 0)), noGravado: r2(cNoGrav.reduce((a, i) => a + num(r[i]), 0)),
    igv: r2(cIgvs.reduce((a, i) => a + num(r[i]), 0)), otros: r2(cOtros.reduce((a, i) => a + num(r[i]), 0)), total: num(r[cTotal]),
  });
  rows.slice(ih + 1).forEach((r, k) => {
    if (!r) return;
    const doc = String(r[cDoc] ?? "").trim().toUpperCase().replace(/\s+/g, " ");
    if (!doc) {
      // Fila de totales: sin comprobante ni proveedor, con el total de la hoja.
      if (!String(r[cNom] ?? "").trim() && !fechaCel(r[cFecha]) && typeof r[cTotal] === "number") pie = importes(r);
      return;
    }
    const tipo = sinCeros(String(r[cTipo] ?? "").replace(/\D/g, "")) || "0";
    const { serie, numero } = partirComprobante(doc);
    const imp = importes(r);
    // Notas de crédito: siempre en negativo (así las trae el registro y así se comparan con el SIRE).
    if (tipo === "7" || tipo === "97") for (const kk of ["base", "noGravado", "igv", "otros", "total"] as const) imp[kk] = -Math.abs(imp[kk]);
    for (const kk of ["base", "noGravado", "igv", "otros", "total"] as const) suma[kk] = r2(suma[kk] + imp[kk]);
    comprobantes.push({
      archivo, hoja, fila: ih + 2 + k, periodo: "", fecha: fechaCel(r[cFecha]), fechaVenc: cVenc >= 0 ? fechaCel(r[cVenc]) : "", tipo, serie, numero, comprob: doc, serieTxt: doc.split(/[\s-]+/).length > 1 ? doc.split(/[\s-]+/)[0] : serie,
      ruc: String(r[cRuc] ?? "").replace(/\D/g, ""), proveedor: String(r[cNom] ?? "").trim(), ...imp,
      tc: cTc >= 0 ? Number(r[cTc]) || 0 : 0, asiento: cAsiento >= 0 ? String(r[cAsiento] ?? "").replace(/\s+/g, "") : "", docRef: cRef >= 0 ? String(r[cRef] ?? "").trim() : "",
    });
  });
  if (!periodo) {
    // Sin título: el mes más frecuente entre las fechas de la hoja.
    const cuenta = new Map<string, number>();
    for (const c of comprobantes) { const p = perDe(c.fecha); if (p) cuenta.set(p, (cuenta.get(p) ?? 0) + 1); }
    periodo = Array.from(cuenta).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
  }
  for (const c of comprobantes) c.periodo = periodo;
  const p = pie as Importes | null;
  const cuadra = p ? Math.abs(p.total - suma.total) < 0.03 && Math.abs(p.igv - suma.igv) < 0.03 : null;
  return { archivo, hoja, empresa, ruc, periodo, comprobantes, suma, pie: p, cuadra };
}

// ---- Conciliación ---------------------------------------------------------------------------------------------

export type EstadoCompra = "ok" | "dif-monto" | "num-distinto" | "solo-contable" | "sin-sire" | "falta-registrar";
export const ETIQUETA_COMPRA: Record<EstadoCompra, string> = {
  ok: "Conciliado", "dif-monto": "Diferencia de monto", "num-distinto": "Registrado con otro número (verificar)", "solo-contable": "Solo en contabilidad",
  "sin-sire": "Sin SIRE del mes (no verificable)", "falta-registrar": "FALTA REGISTRAR",
};
export interface FilaCompra {
  estado: EstadoCompra;
  /** El comprobante: el del SIRE cuando existe; si no, el de contabilidad. */
  tipo: string; serie: string; numero: string; ruc: string; proveedor: string;
  // Contabilidad
  comprob: string; fechaContable: string; fechaVenc: string; periodoRegistro: string; asiento: string; hoja: string;
  baseContable: number | null; igvContable: number | null; totalContable: number | null; tc: number;
  /** Cuando se registró con otra serie o número: cómo figura en contabilidad. */
  numeroContable: string;
  // SIRE
  periodoSire: string; fechaSire: string; baseSire: number | null; igvSire: number | null; totalSire: number | null; moneda: string;
  /** Total contable − total SIRE (null si falta uno de los dos). */
  diferencia: number | null; difIgv: number | null;
  obs: string;
}
export interface MesCompra {
  periodo: string; mes: string; sire: SireMes["estado"]; nota: string; origen: "subido" | "guardado" | ""; guardado: string;
  /** Del SIRE de ese mes. */
  nSire: number; totalSire: number; igvSire: number;
  /** De esos, los que están en contabilidad (en cualquier mes del registro). */
  enContab: number; totalContab: number; igvContab: number; difMonto: number; numDistinto: number;
  faltan: number; totalFalta: number; igvFalta: number; baseFalta: number;
  /** Del Registro de Compras de ese mes (la hoja). */
  nRegistro: number; totalRegistro: number; pieRegistro: number | null; registroCuadra: boolean | null; hayRegistro: boolean;
  /** El SIRE del mes está guardado «sin movimiento» pero el registro de ese mes tiene comprobantes: hay que volver a extraerlo. */
  dudoso: boolean;
}
export interface GrupoNoSire { situacion: string; tipo: string; n: number; total: number }
export interface ConciliacionCompras {
  empresa: string; ruc: string; anio: number; periodos: string[];
  filas: FilaCompra[]; porMes: MesCompra[];
  /** Conciliados cuyo comprobante está en el SIRE de un mes ANTERIOR a los registros subidos (suma aparte). */
  anteriores: { n: number; totalSire: number; totalContab: number; igvSire: number; igvContab: number };
  noEnSire: GrupoNoSire[];
  resumen: {
    comprobantesContable: number; totalContable: number; igvContable: number; comprobantesSire: number; totalSire: number; igvSire: number;
    ok: number; difMonto: number; numDistinto: number; soloContable: number; sinSire: number; faltaRegistrar: number;
    totalFalta: number; igvFalta: number; baseFalta: number; totalNoSire: number;
    /** Suma de las filas de totales de las hojas (null si alguna no la trae) y si la lectura coincide con ellas. */
    pieTotal: number | null; lecturaCuadra: boolean; hojas: number;
  };
  avisos: string[];
}

const dias = (a: string, b: string) => (/^\d{4}-\d{2}-\d{2}/.test(a) && /^\d{4}-\d{2}-\d{2}/.test(b) ? Math.abs(Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / 86400000 : 99);
const distintos = (a: string, b: string) => { const n = Math.max(a.length, b.length), x = a.padStart(n, "0"), y = b.padStart(n, "0"); let c = 0; for (let i = 0; i < n; i++) if (x[i] !== y[i]) c++; return c; };
const esNc = (t: string) => t === "7" || t === "97";

/**
 * Cruza los registros de compras de UNA empresa con su SIRE de compras.
 * `sire` trae un elemento por mes; los de `apoyo` (meses anteriores a los registros subidos) solo sirven para
 * encontrar comprobantes emitidos antes: lo que falte de esos meses NO se informa como «falta registrar».
 */
export function conciliarCompras(empresa: string, ruc: string, registros: RegistroMes[], sire: SireMes[], apoyo: Set<string> = new Set()): ConciliacionCompras {
  const avisos: string[] = [];
  const cont = registros.flatMap((r) => r.comprobantes);
  const periodosReg = Array.from(new Set(registros.map((r) => r.periodo).filter(Boolean))).sort();
  const estadoMes = new Map<string, SireMes>(sire.map((s) => [s.periodo, s]));
  // Un mes guardado «sin movimiento» mientras el registro de ESE mes sí tiene comprobantes es sospechoso (caso real:
  // Brevetes Apurímac jun-2026, SIRE con 0 comprobantes y 18 en el registro; los demás meses traían de 17 a 34): lo más
  // probable es que la extracción de ese mes no trajo datos. No se da por bueno: lo de ese mes queda «no verificable».
  const dudosos = new Set(sire.filter((s) => s.estado === "sin-movimiento" && !apoyo.has(s.periodo) && registros.some((r) => r.periodo === s.periodo && r.comprobantes.length > 0)).map((s) => s.periodo));
  const hay = (p: string) => { const e = estadoMes.get(p)?.estado; return e === "ok" || (e === "sin-movimiento" && !dudosos.has(p)); };

  // SIRE de todos los meses: tipo + serie + número + RUC del proveedor.
  interface S { c: CompNorm; periodo: string; total: number; igv: number; base: number; usado: boolean }
  const todos: S[] = [];
  const k4 = new Map<string, S>(), k3 = new Map<string, S[]>(), kSinRuc = new Map<string, S[]>(), kNumRuc = new Map<string, S[]>(), kRucTotal = new Map<string, S[]>();
  const agrega = <K,>(m: Map<K, S[]>, k: K, s: S) => { const l = m.get(k); if (l) l.push(s); else m.set(k, [s]); };
  let repetidos = 0;
  for (const mes of sire) {
    if (mes.estado !== "ok") continue;
    for (const c of mes.comprobantes) {
      const tipo = sinCeros(String(c.tipoDoc ?? "").replace(/\D/g, "")) || "0", serie = sinCeros(String(c.serie ?? "").toUpperCase()), numero = sinCeros(String(c.numero ?? "")), rucP = String(c.rucContraparte ?? "");
      const sg = esNc(tipo) ? -1 : 1, abs = (n: number) => (esNc(tipo) ? sg * Math.abs(n) : n);
      const s: S = { c: { ...c, tipoDoc: tipo, serie, numero }, periodo: mes.periodo, total: r2(abs(c.total)), igv: r2(abs(c.igv)), base: r2(abs(c.baseGravada)), usado: false };
      const llave = `${tipo}|${serie}|${numero}|${rucP}`;
      if (k4.has(llave)) { repetidos++; continue; }
      k4.set(llave, s); todos.push(s);
      agrega(k3, `${serie}|${numero}|${rucP}`, s); agrega(kSinRuc, `${tipo}|${serie}|${numero}`, s); agrega(kNumRuc, `${numero}|${rucP}`, s); agrega(kRucTotal, `${rucP}|${Math.round(s.total)}`, s);
    }
  }
  if (repetidos) avisos.push(`${repetidos} comprobante(s) aparecen en el SIRE de más de un mes: se tomó el primero.`);

  const igual = (a: number, b: number) => Math.abs(a - b) <= TOLERANCIA_COMPRA;
  const libre = (l: S[] | undefined, ok?: (s: S) => boolean) => (l ?? []).find((s) => !s.usado && (!ok || ok(s)));
  const pareja = new Map<CompraCont, { s: S; como: "exacto" | "tipo" | "ruc" | "serie" | "numero" }>();
  const tomar = (c: CompraCont, s: S | undefined, como: "exacto" | "tipo" | "ruc" | "serie" | "numero") => { if (!s) return false; s.usado = true; pareja.set(c, { s, como }); return true; };
  // Mismo comprobante anotado dos veces en contabilidad: el segundo no puede usar el mismo del SIRE.
  const vistos = new Map<string, CompraCont>(); const repetidoDe = new Map<CompraCont, CompraCont>();
  for (const c of cont) { const k = `${c.tipo}|${c.serie}|${c.numero}|${c.ruc}`; const a = vistos.get(k); if (a) repetidoDe.set(c, a); else vistos.set(k, c); }
  const sueltos = () => cont.filter((c) => !pareja.has(c) && !repetidoDe.has(c));
  // 1) exacto · 2) mismo proveedor, serie y número con otro tipo · 3) mismo tipo, serie y número con otro RUC e igual total
  for (const c of sueltos()) { const s = k4.get(`${c.tipo}|${c.serie}|${c.numero}|${c.ruc}`); if (s && !s.usado) tomar(c, s, "exacto"); }
  for (const c of sueltos()) tomar(c, libre(k3.get(`${c.serie}|${c.numero}|${c.ruc}`)), "tipo");
  for (const c of sueltos()) tomar(c, libre(kSinRuc.get(`${c.tipo}|${c.serie}|${c.numero}`), (s) => igual(s.total, c.total)), "ruc");
  // 4) mismo proveedor, número y total, con otra serie
  for (const c of sueltos()) tomar(c, libre(kNumRuc.get(`${c.numero}|${c.ruc}`), (s) => igual(s.total, c.total)), "serie");
  // 5) mismo proveedor, mismo total y fecha cercana, con otro número: posible error de digitación
  {
    const pares: { c: CompraCont; s: S; p: number }[] = [];
    for (const c of sueltos()) {
      if (!c.ruc) continue;
      const sol = Math.round(c.total);
      for (const s of [sol - 1, sol, sol + 1].flatMap((n) => kRucTotal.get(`${c.ruc}|${n}`) ?? [])) {
        if (s.usado || !igual(s.total, c.total)) continue;
        const dd = dias(c.fecha, s.c.fecha); if (dd > 5) continue;
        pares.push({ c, s, p: (s.c.serie === c.serie ? 0 : 20) + distintos(c.numero, s.c.numero) * 10 + dd });
      }
    }
    pares.sort((a, b) => a.p - b.p);
    for (const x of pares) { if (pareja.has(x.c) || x.s.usado) continue; tomar(x.c, x.s, "numero"); }
  }

  const filas: FilaCompra[] = [];
  const mesTxt = (p: string) => nombrePeriodo(p).toLowerCase();
  for (const c of cont) {
    const par = pareja.get(c);
    const f: FilaCompra = {
      estado: "solo-contable", tipo: c.tipo, serie: c.serieTxt || c.serie, numero: c.numero, ruc: c.ruc, proveedor: c.proveedor,
      comprob: c.comprob, fechaContable: c.fecha, fechaVenc: c.fechaVenc, periodoRegistro: c.periodo, asiento: c.asiento, hoja: c.hoja,
      baseContable: c.base, igvContable: c.igv, totalContable: c.total, tc: c.tc, numeroContable: "",
      periodoSire: "", fechaSire: "", baseSire: null, igvSire: null, totalSire: null, moneda: "", diferencia: null, difIgv: null, obs: "",
    };
    if (par) {
      const s = par.s, notas: string[] = [];
      f.tipo = s.c.tipoDoc; f.serie = s.c.serie; f.numero = s.c.numero; f.ruc = s.c.rucContraparte || c.ruc; f.proveedor = s.c.razonSocial || c.proveedor;
      f.periodoSire = s.periodo; f.fechaSire = s.c.fecha; f.baseSire = s.base; f.igvSire = s.igv; f.totalSire = s.total; f.moneda = (s.c.moneda || "").toUpperCase();
      f.diferencia = r2(c.total - s.total); f.difIgv = r2(c.igv - s.igv);
      const difMonto = !igual(c.total, s.total) || !igual(c.igv, s.igv);
      f.estado = par.como === "serie" || par.como === "numero" ? "num-distinto" : difMonto ? "dif-monto" : "ok";
      if (par.como === "serie" || par.como === "numero") {
        f.numeroContable = `${c.serie}${c.serie ? "-" : ""}${c.numero}`;
        notas.push(par.como === "serie" ? `Mismo proveedor, número e importe, pero en contabilidad la serie es «${c.serie || "sin serie"}» y en el SIRE «${s.c.serie}».` : `Mismo proveedor e importe y fecha cercana: en contabilidad figura como ${f.numeroContable} y en el SIRE es ${s.c.serie}-${s.c.numero}. Posible número mal digitado.`);
      }
      if (par.como === "tipo") notas.push(`En contabilidad figura como ${nombreTipoCompra(c.tipo).toLowerCase()} (tipo ${c.tipo.padStart(2, "0")}) y en el SIRE como ${nombreTipoCompra(s.c.tipoDoc).toLowerCase()} (tipo ${s.c.tipoDoc.padStart(2, "0")}).`);
      if (par.como === "ruc") notas.push(`El RUC del proveedor no coincide: contabilidad ${c.ruc || "sin RUC"} y SIRE ${s.c.rucContraparte || "sin RUC"}.`);
      if (difMonto && f.estado !== "num-distinto") {
        const extranjera = f.moneda && f.moneda !== "PEN" && f.moneda !== "SOLES";
        if (!igual(c.total, s.total)) notas.push(`Total contable ${c.total.toFixed(2)} y SIRE ${s.total.toFixed(2)}.`);
        if (!igual(c.igv, s.igv)) notas.push(`IGV contable ${c.igv.toFixed(2)} y SIRE ${s.igv.toFixed(2)}.`);
        if (extranjera) notas.push(`Comprobante en ${f.moneda}: la diferencia puede venir del tipo de cambio${c.tc ? ` (contabilidad usó ${c.tc})` : ""}.`);
      }
      if (s.periodo && c.periodo && s.periodo !== c.periodo) notas.push(`Está en el SIRE de ${mesTxt(s.periodo)} y se registró en ${mesTxt(c.periodo)}.`);
      f.obs = notas.join(" ");
    } else {
      const dup = repetidoDe.get(c);
      // ¿Se puede verificar? Solo si hay SIRE del mes de emisión, del vencimiento y del registro.
      const meses = Array.from(new Set([perDe(c.fecha), perDe(c.fechaVenc), c.periodo].filter(Boolean)));
      const sin = meses.filter((p) => !hay(p));
      if (dup) { f.estado = "solo-contable"; f.obs = `Registrado dos veces: el mismo comprobante ya está en ${dup.hoja ? `la hoja ${dup.hoja}` : "el registro"}${dup.asiento ? `, asiento ${dup.asiento}` : ""}.`; }
      else if (sin.length) {
        const dud = sin.filter((p) => dudosos.has(p)), falt = sin.filter((p) => !dudosos.has(p));
        f.estado = "sin-sire";
        f.obs = [falt.length ? `Falta el Detalle SIRE de compras de ${falt.map(mesTxt).join(" y ")}.` : "", dud.length ? `El Detalle SIRE de ${dud.map(mesTxt).join(" y ")} está guardado SIN MOVIMIENTO aunque el registro tiene comprobantes de ese mes: vuelve a extraerlo con «Refrescar».` : "", "No se puede verificar."].filter(Boolean).join(" ");
      }
      else {
        f.estado = "solo-contable";
        f.obs = /^\d+$/.test(c.serie) && c.tipo !== "50" ? "Serie numérica (comprobante físico): la propuesta del SIRE normalmente no lo trae. Verificar si se agregó al RCE."
          : "No está en el Detalle SIRE: verificar en SUNAT si el comprobante fue emitido y aceptado.";
      }
    }
    filas.push(f);
  }
  // Lo que está en el SIRE y no en contabilidad (solo de los meses de los registros subidos).
  const ultimo = periodosReg[periodosReg.length - 1] ?? "";
  for (const s of todos) {
    if (s.usado || apoyo.has(s.periodo)) continue;
    filas.push({
      estado: "falta-registrar", tipo: s.c.tipoDoc, serie: s.c.serie, numero: s.c.numero, ruc: s.c.rucContraparte, proveedor: s.c.razonSocial,
      comprob: "", fechaContable: "", fechaVenc: "", periodoRegistro: "", asiento: "", hoja: "", baseContable: null, igvContable: null, totalContable: null, tc: 0, numeroContable: "",
      periodoSire: s.periodo, fechaSire: s.c.fecha, baseSire: s.base, igvSire: s.igv, totalSire: s.total, moneda: (s.c.moneda || "").toUpperCase(), diferencia: r2(-s.total), difIgv: r2(-s.igv),
      obs: s.periodo === ultimo ? "Es del último mes subido: puede estar registrado en el mes siguiente." : "",
    });
  }
  const orden: Record<EstadoCompra, number> = { "falta-registrar": 0, "num-distinto": 1, "dif-monto": 2, "solo-contable": 3, "sin-sire": 4, ok: 5 };
  filas.sort((a, b) => orden[a.estado] - orden[b.estado] || (a.periodoSire || a.periodoRegistro).localeCompare(b.periodoSire || b.periodoRegistro) || (a.fechaSire || a.fechaContable).localeCompare(b.fechaSire || b.fechaContable) || a.serie.localeCompare(b.serie) || Number(a.numero) - Number(b.numero));

  // Por mes: los meses de los registros subidos (y los intermedios).
  const periodos: string[] = [];
  if (periodosReg.length) {
    let [a, m] = [Number(periodosReg[0].slice(0, 4)), Number(periodosReg[0].slice(4))];
    const fin = periodosReg[periodosReg.length - 1];
    for (let i = 0; i < 36; i++) { const p = `${a}${String(m).padStart(2, "0")}`; periodos.push(p); if (p >= fin) break; m++; if (m > 12) { m = 1; a++; } }
  }
  for (const s of sire) if (!apoyo.has(s.periodo) && !periodos.includes(s.periodo)) periodos.push(s.periodo);
  periodos.sort();
  const porMes: MesCompra[] = periodos.map((periodo) => {
    const s = estadoMes.get(periodo); const regs = registros.filter((r) => r.periodo === periodo);
    const r: MesCompra = {
      periodo, mes: nombrePeriodo(periodo), sire: s?.estado ?? "falta", dudoso: dudosos.has(periodo), nota: dudosos.has(periodo) ? "SIRE guardado sin movimiento, pero el registro tiene comprobantes: volver a extraerlo" : s?.nota ?? "Falta extraer el Detalle SIRE de compras", origen: s?.origen ?? "", guardado: s?.guardado ?? "",
      nSire: 0, totalSire: 0, igvSire: 0, enContab: 0, totalContab: 0, igvContab: 0, difMonto: 0, numDistinto: 0, faltan: 0, totalFalta: 0, igvFalta: 0, baseFalta: 0,
      nRegistro: regs.reduce((x, g) => x + g.comprobantes.length, 0), totalRegistro: r2(regs.reduce((x, g) => x + g.suma.total, 0)),
      pieRegistro: regs.length && regs.every((g) => g.pie) ? r2(regs.reduce((x, g) => x + (g.pie?.total ?? 0), 0)) : null,
      registroCuadra: regs.length ? (regs.every((g) => g.cuadra !== false) ? (regs.some((g) => g.cuadra === null) ? null : true) : false) : null, hayRegistro: regs.length > 0,
    };
    return r;
  });
  const idx = new Map(porMes.map((r) => [r.periodo, r]));
  for (const s of todos) { const r = idx.get(s.periodo); if (r) { r.nSire++; r.totalSire += s.total; r.igvSire += s.igv; } }
  const anteriores = { n: 0, totalSire: 0, totalContab: 0, igvSire: 0, igvContab: 0 };
  for (const f of filas) {
    if (f.estado === "falta-registrar") { const r = idx.get(f.periodoSire); if (r) { r.faltan++; r.totalFalta += f.totalSire ?? 0; r.igvFalta += f.igvSire ?? 0; r.baseFalta += f.baseSire ?? 0; } continue; }
    if (!f.periodoSire) continue;
    const r = idx.get(f.periodoSire);
    if (!r) { anteriores.n++; anteriores.totalSire += f.totalSire ?? 0; anteriores.totalContab += f.totalContable ?? 0; anteriores.igvSire += f.igvSire ?? 0; anteriores.igvContab += f.igvContable ?? 0; continue; }
    r.enContab++; r.totalContab += f.totalContable ?? 0; r.igvContab += f.igvContable ?? 0;
    if (f.estado === "dif-monto") r.difMonto++; else if (f.estado === "num-distinto") r.numDistinto++;
  }
  for (const r of porMes) for (const k of ["totalSire", "igvSire", "totalContab", "igvContab", "totalFalta", "igvFalta", "baseFalta"] as const) r[k] = r2(r[k]);
  for (const k of ["totalSire", "totalContab", "igvSire", "igvContab"] as const) anteriores[k] = r2(anteriores[k]);

  // Contabilidad que no figura en el SIRE, por situación y tipo de documento.
  const grupos = new Map<string, GrupoNoSire>();
  for (const f of filas) {
    if (f.estado !== "solo-contable" && f.estado !== "sin-sire") continue;
    const situacion = f.estado === "sin-sire" ? "Sin Detalle SIRE del mes (no verificable)" : "Solo en contabilidad", tipo = nombreTipoCompra(f.tipo);
    const g = grupos.get(`${situacion}|${tipo}`) ?? { situacion, tipo, n: 0, total: 0 };
    g.n++; g.total = r2(g.total + (f.totalContable ?? 0)); grupos.set(`${situacion}|${tipo}`, g);
  }
  const noEnSire = Array.from(grupos.values()).sort((a, b) => b.situacion.localeCompare(a.situacion) || a.tipo.localeCompare(b.tipo));

  const de = (e: EstadoCompra) => filas.filter((f) => f.estado === e);
  const falta = de("falta-registrar");
  const delRango = todos.filter((s) => !apoyo.has(s.periodo));
  const pies = registros.map((g) => g.pie);
  const lecturaCuadra = registros.length > 0 && registros.every((g) => g.cuadra !== false);
  for (const g of registros.filter((x) => x.cuadra === false)) avisos.push(`Hoja «${g.hoja}»: lo leído suma total ${g.suma.total.toFixed(2)} / IGV ${g.suma.igv.toFixed(2)} y la fila de totales dice ${g.pie!.total.toFixed(2)} / ${g.pie!.igv.toFixed(2)}. Revisar esa hoja.`);
  const dobles = new Map<string, number>(); for (const g of registros) dobles.set(g.periodo, (dobles.get(g.periodo) ?? 0) + 1);
  for (const [p, n] of dobles) if (n > 1) avisos.push(`Hay ${n} hojas del registro de ${mesTxt(p)}: se sumaron. Si es el mismo mes subido dos veces, sus comprobantes salen como «registrado dos veces».`);
  const sinFecha = cont.filter((c) => !c.fecha).length; if (sinFecha) avisos.push(`${sinFecha} comprobante(s) del registro no traen fecha.`);
  if (repetidoDe.size) avisos.push(`${repetidoDe.size} comprobante(s) están anotados dos veces en el registro de compras (ver «Solo en contabilidad»).`);
  const sinReg = porMes.filter((m) => !m.hayRegistro && m.nSire > 0);
  if (sinReg.length) avisos.push(`No se subió el Registro de Compras de ${sinReg.map((m) => m.mes).join(", ")}: lo del SIRE de ese mes que no esté en otro mes figura como «falta registrar».`);
  for (const m of porMes.filter((x) => x.dudoso)) avisos.push(`El Detalle SIRE de compras de ${m.mes} está guardado SIN MOVIMIENTO (0 comprobantes), pero el Registro de Compras de ese mes tiene ${m.nRegistro}. Lo más probable es que esa extracción no trajo datos: vuelve a extraer ${m.mes} en Detalle SIRE con «Refrescar» y analiza otra vez. Mientras tanto, esos comprobantes figuran como «no verificables».`);
  const sinMes = porMes.filter((m) => m.sire !== "ok" && m.sire !== "sin-movimiento");
  if (sinMes.length) avisos.push(`Falta el Detalle SIRE de compras de ${sinMes.map((m) => m.mes).join(", ")}: lo registrado en esos meses no se puede verificar.`);
  return {
    empresa, ruc, anio: Number((periodosReg[0] ?? "").slice(0, 4)) || 0, periodos, filas, porMes, anteriores, noEnSire,
    resumen: {
      comprobantesContable: cont.length, totalContable: r2(cont.reduce((a, c) => a + c.total, 0)), igvContable: r2(cont.reduce((a, c) => a + c.igv, 0)),
      comprobantesSire: delRango.length, totalSire: r2(delRango.reduce((a, s) => a + s.total, 0)), igvSire: r2(delRango.reduce((a, s) => a + s.igv, 0)),
      ok: de("ok").length, difMonto: de("dif-monto").length, numDistinto: de("num-distinto").length, soloContable: de("solo-contable").length, sinSire: de("sin-sire").length, faltaRegistrar: falta.length,
      totalFalta: r2(falta.reduce((a, f) => a + (f.totalSire ?? 0), 0)), igvFalta: r2(falta.reduce((a, f) => a + (f.igvSire ?? 0), 0)), baseFalta: r2(falta.reduce((a, f) => a + (f.baseSire ?? 0), 0)),
      totalNoSire: r2(noEnSire.reduce((a, g) => a + g.total, 0)),
      pieTotal: pies.length && pies.every(Boolean) ? r2(pies.reduce((a, p) => a + (p?.total ?? 0), 0)) : null, lecturaCuadra, hojas: registros.length,
    },
    avisos,
  };
}
