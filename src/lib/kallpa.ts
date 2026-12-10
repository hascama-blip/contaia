// ============================================================
//  Kallpa Green Manager — 5 agentes sobre los módulos de Radar
// ============================================================
// /kallpagreenmanager reúne, por empresa, cinco "agentes" que REUTILIZAN lo que
// Radar ya hace (no duplican lógica ni consultan SUNAT por su cuenta):
//   1 · Buzón        → la vigilancia 24 h del buzón (solo se LEE su estado).
//   2 · Planilla     → lib/planilla (AFP/ONP/EsSalud, archivo AFPnet) + honorarios → PLAME.
//   3 · Proyección   → lib/proyeccion (SIRE del mes) + créditos del PDT 621 anterior
//                      + saldo de la cuenta de detracciones (Banco de la Nación) → cómo pagar.
//   4 · PDT 621      → borrador en Excel de lo que irá en el formulario y cuánto se paga.
//   5 · Documentos   → bandeja de PDF (PDT 621, DJ anual, constancias de pago) que alimenta a los demás.
// Este archivo es PURO (sin red ni disco): estado de los agentes y sus reglas.

import type { Cliente, CasillaDeclaracion, DeclaracionMensual } from "./types";
import type { Proyeccion } from "./proyeccion";
import type { ResultadoPlan } from "./planeamiento";
import { compararTrabajadores } from "./plameLectura";
import { AFPS, calcularPlanilla, devenguePorDeclarar, estadoAfp, tasasDelPeriodo, type VenceAfp } from "./planilla";

export type TipoDocumento = "pdt621" | "dj-anual" | "pago" | "nps" | "constancia" | "sire" | "calculo" | "plame" | "tregistro" | "planilla" | "afpnet" | "honorarios" | "otro";
export const TIPO_DOC_LABEL: Record<TipoDocumento, string> = {
  nps: "NPS · número de pago SUNAT",
  constancia: "Constancia de presentación",
  sire: "SIRE (registro / constancia)",
  calculo: "Cálculo del estudio",
  plame: "PLAME",
  tregistro: "T-Registro",
  planilla: "Planilla (Excel)",
  afpnet: "Archivo de AFPnet",
  honorarios: "Recibos por honorarios",
  pdt621: "PDT 621 · declaración mensual",
  "dj-anual": "DJ anual (Formulario 710)",
  pago: "Constancia de pago / NPS",
  otro: "Otro documento",
};

export interface DocumentoKallpa {
  id: string;
  nombre: string;
  tipo: TipoDocumento;
  /** AAAAMM (mensual) o AAAA (anual), si se detectó. */
  periodo?: string;
  /** Lo que se leyó y a quién alimenta ("Saldo a favor S/ 1,200 → Proyección"). */
  nota?: string;
  /** Datos clave leídos (montos, número de orden, NPS…). */
  datos?: Record<string, string | number>;
  at: string;
  por?: string;
}

/** Paso que un agente hace solo contra SUNAT. */
export type PasoAuto = "sire" | "rh";
/** Momento del mes en que trabajan solos: día 25 (proyección), días 1–5 (planilla y cierre del mes anterior). */
export type FaseAuto = "proyeccion" | "planilla" | "cierre";

/** Resultado de un paso automático (`KallpaEmpresa.auto["sire|cierre|202611"]`). */
export interface RegistroAuto {
  at: string;
  ok: boolean;
  intentos: number;
  /** Lo que hizo o por qué no pudo. */
  nota: string;
  /** No tiene sentido reintentar solo (faltan accesos o SUNAT los rechazó). */
  definitivo?: boolean;
}

/** Recibo por honorarios guardado por el agente (lo necesario para armar el PLAME). */
export interface ReciboGuardado {
  fecha: string; td: string; nro: string; estado: string; nroDocEmisor: string; nombre: string; moneda: string;
  rentaBruta: string; impRenta: string; pendiente: string; rentaBrutaSoles?: number | null;
}

export interface NpsGuardado { nps: string; periodo: string; hasta: string; total: number; tributos: { codigo: string; nombre: string; monto: number }[]; at: string }
export interface ConstanciaGuardada {
  orden: string; fecha: string; total: number; tributos: { codigo: string; nombre: string; monto: number }[]; at: string;
  /** Solo PLAME (0601). */
  trabajadores?: number; cuarta?: number;
}

/** Lo que guarda Kallpa por empresa (`Cliente.kallpa`). */
export interface KallpaEmpresa {
  /** Empresa gestionada por los agentes: trabajan solos (día 25 y cierre de mes) y avisan. */
  activo?: boolean;
  /** Corridas automáticas por paso, fase y periodo (se conservan las últimas 30). */
  auto?: Record<string, RegistroAuto>;
  /** NPS (números de pago SUNAT) recibidos: qué hay que pagar, cuánto y hasta cuándo (últimos 24). */
  nps?: NpsGuardado[];
  /** Lo que consta como PRESENTADO por periodo AAAAMM, según las constancias recibidas (últimos 24). */
  declarado?: Record<string, { f621?: ConstanciaGuardada; f601?: ConstanciaGuardada }>;
  /** Trabajadores que el Agente Documentos leyó (PLAME, T-Registro, AFPnet…) y que difieren de la
   *  planilla guardada: esperan a que alguien pulse «Actualizar la planilla». */
  propuesta?: { at: string; origen: string; periodo?: string; trabajadores: import("./planilla").Trabajador[]; bajas?: string[] };
  /** Recibos por honorarios extraídos por el agente, por periodo AAAAMM (últimos 3). */
  rh?: Record<string, { at: string; recibos: ReciboGuardado[] }>;
  /** Saldo de la cuenta de detracciones (Banco de la Nación) informado por periodo AAAAMM. */
  saldoBn?: Record<string, { monto: number; at: string }>;
  documentos?: DocumentoKallpa[];
}

export const MAX_DOCUMENTOS = 200;

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const S = (n: number) => `S/ ${r2(n).toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "setiembre", "octubre", "noviembre", "diciembre"];
export const mesDe = (p: string) => (/^\d{6}$/.test(p) ? `${MESES[Number(p.slice(4)) - 1]} ${p.slice(0, 4)}` : p);
export const periodoAnterior = (p: string) => { const y = Number(p.slice(0, 4)), m = Number(p.slice(4, 6)); return m === 1 ? `${y - 1}12` : `${y}${String(m - 1).padStart(2, "0")}`; };
export const periodoDeHoy = (hoy: string) => hoy.slice(0, 7).replace("-", "");

// ---- Autonomía: con qué accesos trabajan solos y cuándo --------------------------------
// Los agentes NO piden la Clave SOL: usan la que la empresa ya guardó CIFRADA al activar la
// vigilancia 24 h del buzón (vence a los 30 días) y, para el SIRE, el client_id / client_secret
// guardados en la ficha. Solo en empresas marcadas "Gestionar con los agentes".

export interface Autonomia {
  /** Hay Clave SOL guardada y vigente (vigilancia del buzón activa). */
  claveSol: boolean;
  venceClave: string | null;
  /** Hay credenciales de la API SIRE guardadas. */
  apiSire: boolean;
  /** Puede extraer solo: el SIRE / los recibos por honorarios. */
  sire: boolean;
  rh: boolean;
  falta: string[];
}

export function autonomiaDe(c: Cliente, ahoraIso: string): Autonomia {
  const v = c.vigilancia;
  const claveSol = Boolean(v?.activo && v.claveEnc && v.solUser && (!v.venceAt || v.venceAt > ahoraIso));
  const apiSire = Boolean(c.credSire?.clientId && c.credSire?.clientSecret);
  const falta: string[] = [];
  if (!claveSol) falta.push("activar la vigilancia del buzón (ahí se guarda la Clave SOL cifrada)");
  if (!apiSire) falta.push("guardar las credenciales de la API SIRE (client_id y client_secret) extrayendo el SIRE una vez en la ficha");
  return { claveSol, venceClave: v?.activo ? v.venceAt ?? null : null, apiSire, sire: claveSol && apiSire, rh: claveSol, falta };
}

export const MAX_INTENTOS_AUTO = 3;
export const claveAuto = (paso: PasoAuto | "planilla", fase: FaseAuto | "manual", periodo: string) => `${paso}|${fase}|${periodo}`;

/** Qué toca hoy: desde el 25, la proyección del mes; del 1 al 5, la planilla y el cierre del mes anterior. */
export function fasesDeHoy(hoy: string): { fase: FaseAuto; periodo: string }[] {
  const dia = Number(hoy.slice(8, 10)), actual = periodoDeHoy(hoy);
  if (dia >= 25) return [{ fase: "proyeccion", periodo: actual }];
  if (dia <= 5) return [{ fase: "planilla", periodo: periodoAnterior(actual) }, { fase: "cierre", periodo: periodoAnterior(actual) }];
  return [];
}
export const PASOS_DE_FASE: Record<FaseAuto, PasoAuto[]> = { proyeccion: ["sire"], planilla: [], cierre: ["sire", "rh"] };

/** Trabajadores cuyos datos cambian de un mes a otro (lo que hay que validar antes de pagar). */
export function variablesDePlanilla(trabajadores: { apPaterno: string; nombres: string; dias?: number; he25?: number; he35?: number; otros?: number; inicioRl?: string; ceseRl?: string }[]): string[] {
  const out: string[] = [];
  for (const t of trabajadores) {
    const v: string[] = [];
    if ((t.dias ?? 30) < 30) v.push(`${t.dias} días`);
    if ((t.he25 ?? 0) > 0 || (t.he35 ?? 0) > 0) v.push("horas extras");
    if ((t.otros ?? 0) > 0) v.push("otros ingresos");
    if (t.inicioRl === "S") v.push("inicio de relación laboral");
    if (t.ceseRl === "S") v.push("cese");
    if (v.length) out.push(`${t.apPaterno} ${t.nombres}`.trim() + ` (${v.join(", ")})`);
  }
  return out;
}

// ---- Agente 5 → 3: créditos que deja el PDT 621 del mes anterior -----------------
// Casillas del Formulario 621 (IGV – Renta mensual):
//   131 / 178 = débito y crédito fiscal · 145 = saldo a favor del periodo anterior
//   184 = tributo a pagar o SALDO A FAVOR del IGV (pasa a la casilla 145 del mes siguiente)
//   164 = saldo de PERCEPCIONES no aplicadas · 165 = saldo de RETENCIONES no aplicadas
//   312 = pago a cuenta de renta · 303 = saldo a favor de renta del periodo anterior
// El lector de PDF (`declaracion.ts`) guarda los montos SIN signo, así que el "a favor" no se
// toma del signo: se deduce (débito − crédito − saldo anterior < 0) y la 184 da el importe.
// ⚠️ AJUSTABLE: calibrar con una constancia real (Modo diagnóstico de Declaraciones).

export interface CreditosDe621 {
  periodo: string;
  saldoFavorIgv: number;
  percepciones: number;
  retenciones: number;
  saldoFavorRenta: number;
  /** De qué casillas salió cada monto. */
  detalle: string[];
  /** Hay algo que arrastrar al mes siguiente. */
  hay: boolean;
}

export function creditosDe621(d: Pick<DeclaracionMensual, "periodo" | "casillas" | "ventasIgv" | "comprasIgv"> | null | undefined): CreditosDe621 | null {
  if (!d || !Array.isArray(d.casillas) || !d.casillas.length) return null;
  const de = (cod: string): number | null => { const c = d.casillas.find((x: CasillaDeclaracion) => x.codigo === cod); return c ? Math.abs(Number(c.monto) || 0) : null; };
  const detalle: string[] = [];
  const debito = de("131") ?? de("101") ?? Math.abs(d.ventasIgv || 0);
  const credito = de("178") ?? Math.abs(d.comprasIgv || 0);
  const impuesto = r2(debito - credito - (de("145") ?? 0));
  let saldoFavorIgv = 0;
  if (impuesto < -0.5) {
    const c184 = de("184");
    saldoFavorIgv = c184 ? r2(c184) : r2(-impuesto);
    detalle.push(`Saldo a favor de IGV ${S(saldoFavorIgv)} (${c184 ? "casilla 184" : "débito − crédito − saldo anterior"})`);
  }
  const percepciones = r2(de("164") ?? 0);
  if (percepciones) detalle.push(`Percepciones no aplicadas ${S(percepciones)} (casilla 164)`);
  const retenciones = r2(de("165") ?? 0);
  if (retenciones) detalle.push(`Retenciones no aplicadas ${S(retenciones)} (casilla 165)`);
  const c303 = de("303") ?? 0, c312 = de("312") ?? 0;
  const saldoFavorRenta = c303 > c312 + 0.5 ? r2(c303 - c312) : 0;
  if (saldoFavorRenta) detalle.push(`Saldo a favor de renta ${S(saldoFavorRenta)} (casillas 303 − 312)`);
  return { periodo: d.periodo, saldoFavorIgv, percepciones, retenciones, saldoFavorRenta, detalle, hay: detalle.length > 0 };
}

// ---- Agente 3: cómo pagar ---------------------------------------------------------

export interface ConsejoPago {
  /** "sin-pago" | "cubre-bn" | "falta" | "sin-saldo" (no informaron el saldo del BN) | "sin-datos". */
  situacion: "sin-pago" | "cubre-bn" | "falta" | "sin-saldo" | "sin-datos";
  titulo: string;
  puntos: string[];
  /** Lo que falta cubrir con fondos propios (0 si alcanza). */
  falta: number;
  /** Compras gravadas (base, sin IGV) que harían falta este mes para que el IGV baje hasta lo que cubre el BN. */
  comprasParaCubrir: number;
  /** Días que quedan del mes (para comprar o facturar). */
  diasDelMes: number;
}

/** Con el resultado de la proyección y el saldo de detracciones, dice cómo conviene pagar. */
export function consejoPago(r: ResultadoPlan | null, saldoBn: number | null, periodo: string, hoy: string): ConsejoPago {
  const y = Number(periodo.slice(0, 4)), m = Number(periodo.slice(4, 6));
  const finMes = `${y}-${String(m).padStart(2, "0")}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
  const diasDelMes = hoy > finMes ? 0 : Math.round((new Date(`${finMes}T00:00:00Z`).getTime() - new Date(`${hoy}T00:00:00Z`).getTime()) / 86400000);
  if (!r) return { situacion: "sin-datos", titulo: "Falta el SIRE del mes", puntos: ["Extrae el SIRE de ventas y compras del periodo para poder proyectar."], falta: 0, comprasParaCubrir: 0, diasDelMes };
  const puntos: string[] = [];
  if (r.saldoFavorAnterior > 0) puntos.push(`Se aplica el saldo a favor de IGV del mes anterior: ${S(r.saldoFavorAnterior)}.`);
  if (r.percepcionesAplicadas + r.retencionesAplicadas > 0) puntos.push(`Se aplican percepciones/retenciones por ${S(r.percepcionesAplicadas + r.retencionesAplicadas)}.`);
  if (r.saldoFavorRentaAplicado > 0) puntos.push(`Se aplica saldo a favor de renta por ${S(r.saldoFavorRentaAplicado)}.`);
  if (r.totalAPagar <= 0) {
    if (r.saldoFavorSiguiente > 0) puntos.push(`Queda saldo a favor de IGV de ${S(r.saldoFavorSiguiente)} para el mes siguiente.`);
    if (r.saldoPercepcionesSiguiente > 0) puntos.push(`Quedan percepciones/retenciones sin aplicar por ${S(r.saldoPercepcionesSiguiente)}.`);
    return { situacion: "sin-pago", titulo: "Este mes no sale a pagar", puntos, falta: 0, comprasParaCubrir: 0, diasDelMes };
  }
  puntos.push(`Sale a pagar ${S(r.totalAPagar)}: IGV ${S(r.igvAPagar)} + renta ${S(r.rentaAPagar)}.`);
  if (saldoBn == null) {
    puntos.push("Indica el saldo de la cuenta de detracciones (Banco de la Nación) para saber si alcanza para pagar.");
    return { situacion: "sin-saldo", titulo: `Sale a pagar ${S(r.totalAPagar)}`, puntos, falta: r.totalAPagar, comprasParaCubrir: 0, diasDelMes };
  }
  if (saldoBn >= r.totalAPagar) {
    puntos.push(`La cuenta de detracciones tiene ${S(saldoBn)}: alcanza para pagar todo y quedarían ${S(saldoBn - r.totalAPagar)}.`);
    return { situacion: "cubre-bn", titulo: "Se puede pagar con la cuenta de detracciones", puntos, falta: 0, comprasParaCubrir: 0, diasDelMes };
  }
  const falta = r2(r.totalAPagar - saldoBn);
  puntos.push(`La cuenta de detracciones tiene ${S(saldoBn)}: faltan ${S(falta)} que saldrían de la caja de la empresa.`);
  // Solo el IGV baja con compras; el pago a cuenta de renta depende de los ingresos.
  const igvReducible = r2(Math.min(falta, r.igvAPagar));
  const compras = igvReducible > 0 ? r2(igvReducible / 0.18) : 0;
  if (compras > 0 && diasDelMes > 0) {
    puntos.push(`Para no tocar la caja: adelantar compras gravadas que la empresa igual necesite (mercadería, insumos, servicios) por ${S(compras)} + IGV antes de fin de mes (quedan ${diasDelMes} día${diasDelMes === 1 ? "" : "s"}) baja el IGV en ${S(igvReducible)}.`);
    puntos.push("Solo conviene si son compras reales del giro y con comprobante que dé derecho a crédito fiscal; comprar de más para pagar menos tributo descuadra la caja.");
  } else if (compras > 0) {
    puntos.push("El mes ya cerró: no se puede reducir el IGV con más compras; evalúa fraccionar o pagar la diferencia con fondos propios.");
  }
  if (falta > igvReducible) puntos.push(`El pago a cuenta de renta (${S(r.rentaAPagar)}) no baja con compras: depende de los ingresos del mes.`);
  return { situacion: "falta", titulo: `Faltan ${S(falta)} para cubrir el pago`, puntos, falta, comprasParaCubrir: compras, diasDelMes };
}

// ---- Agente 4: borrador del PDT 621 ----------------------------------------------

export interface FilaPdt { seccion: "IGV" | "Renta" | "Total"; casilla: string; concepto: string; monto: number; nota?: string }

/** Lo que iría en el Formulario 621 según la proyección (borrador para revisar, no una declaración). */
export function borradorPdt621(p: Proyeccion): FilaPdt[] {
  const r = p.resultado, s = p.base ? p.calc[p.base] : null;
  if (!r || !s) return [];
  const impuestoMasPerc = r.impuestoResultante > 0 ? r.impuestoResultante : 0;
  return [
    { seccion: "IGV", casilla: "100", concepto: "Ventas netas gravadas (base imponible)", monto: r.ventasBase },
    { seccion: "IGV", casilla: "101", concepto: "IGV de las ventas (débito fiscal)", monto: r.debitoFiscal },
    { seccion: "IGV", casilla: "105", concepto: "Ventas no gravadas / exoneradas / inafectas", monto: r2(s.ventas.inafectoExonerado) },
    { seccion: "IGV", casilla: "107", concepto: "Compras netas gravadas destinadas a ventas gravadas (base)", monto: r.comprasBase },
    { seccion: "IGV", casilla: "108", concepto: "IGV de las compras (crédito fiscal)", monto: r.creditoFiscal },
    { seccion: "IGV", casilla: "120", concepto: "Compras no gravadas", monto: r2(s.compras.inafectoExonerado) },
    { seccion: "IGV", casilla: "140", concepto: "Impuesto resultante o saldo a favor (débito − crédito)", monto: r.tributoResultante, nota: r.tributoResultante < 0 ? "saldo a favor" : undefined },
    { seccion: "IGV", casilla: "145", concepto: "Saldo a favor del periodo anterior", monto: r.saldoFavorAnterior },
    { seccion: "IGV", casilla: "184", concepto: "Tributo a pagar o saldo a favor", monto: r.impuestoResultante, nota: r.impuestoResultante < 0 ? "saldo a favor para el mes siguiente" : undefined },
    { seccion: "IGV", casilla: "171", concepto: "Percepciones aplicadas (del periodo y de periodos anteriores)", monto: r.percepcionesAplicadas },
    { seccion: "IGV", casilla: "179", concepto: "Retenciones aplicadas (del periodo y de periodos anteriores)", monto: r.retencionesAplicadas },
    { seccion: "IGV", casilla: "164 / 165", concepto: "Saldo de percepciones y retenciones no aplicadas", monto: r.saldoPercepcionesSiguiente },
    { seccion: "IGV", casilla: "189", concepto: "IGV — importe a pagar", monto: r.igvAPagar, nota: impuestoMasPerc ? undefined : "no hay IGV por pagar" },
    { seccion: "Renta", casilla: "301", concepto: "Ingresos netos del mes", monto: r.ingresosNetos },
    { seccion: "Renta", casilla: "380 / 315", concepto: `Coeficiente o porcentaje aplicado: ${r.tasaRenta}%`, monto: r.tasaRenta, nota: r.baseTasa },
    { seccion: "Renta", casilla: "312", concepto: "Pago a cuenta de renta (impuesto resultante)", monto: r.pagoACuenta },
    { seccion: "Renta", casilla: "303", concepto: "Saldo a favor de renta aplicado", monto: r.saldoFavorRentaAplicado },
    { seccion: "Renta", casilla: "307", concepto: "Renta — importe a pagar", monto: r.rentaAPagar },
    { seccion: "Total", casilla: "", concepto: "TOTAL A PAGAR EN EL PDT 621 (IGV + renta)", monto: r.totalAPagar },
  ];
}

// ---- Agente 5: qué documento es ---------------------------------------------------

/** Clasifica un PDF por su texto (capa de texto; un escaneo llega vacío = "otro"). */
export function clasificarDocumento(texto: string, nombre = ""): TipoDocumento {
  const t = `${texto.slice(0, 6000)} ${nombre}`.toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  if (/RENTA ANUAL|FORMULARIO\D{0,12}0?710|\b0?710\b.*RENTA|DECLARACION JURADA ANUAL/.test(t)) return "dj-anual";
  if (/\b0?621\b|IGV\s*-?\s*RENTA MENSUAL|PDT\s*621/.test(t)) return "pdt621";
  if (/NUMERO DE PAGO SUNAT|\bNPS\b|CONSTANCIA DE PAGO|BOLETA DE PAGO|\b1662\b|\b1663\b|PAGO DE TRIBUTOS/.test(t)) return "pago";
  return "otro";
}

/** Datos clave de una constancia de pago / NPS (periodo, tributo, importe, número). */
export function leerPago(texto: string): { periodo?: string; datos: Record<string, string | number> } {
  const t = texto.replace(/\s+/g, " ");
  const datos: Record<string, string | number> = {};
  const nps = /(?:N[UÚ]MERO DE PAGO SUNAT|NPS)\D{0,20}(\d{6,14})/i.exec(t); if (nps) datos["NPS"] = nps[1];
  const orden = /(?:N[UÚ]MERO DE ORDEN|N[°º] ?DE ORDEN|ORDEN)\D{0,12}(\d{6,12})/i.exec(t); if (orden) datos["N° de orden"] = orden[1];
  const trib = /(?:C[OÓ]DIGO DE TRIBUTO|TRIBUTO)\D{0,12}(\d{4})/i.exec(t); if (trib) datos["Tributo"] = trib[1];
  const imp = /(?:IMPORTE (?:TOTAL )?(?:A PAGAR|PAGADO)?|TOTAL PAGADO|MONTO PAGADO)\D{0,12}([\d.,]+\.\d{2})/i.exec(t);
  if (imp) datos["Importe"] = Number(imp[1].replace(/,/g, "")) || 0;
  const per = /PER[IÍ]ODO(?: TRIBUTARIO)?\D{0,10}(\d{2})[\/\- ]?(\d{4})\b/i.exec(t) || /PER[IÍ]ODO(?: TRIBUTARIO)?\D{0,10}(\d{4})[\/\- ]?(\d{2})\b/i.exec(t);
  let periodo: string | undefined;
  if (per) { const [a, b] = [per[1], per[2]]; periodo = a.length === 4 ? `${a}${b}` : `${b}${a}`; if (!/^20\d{2}(0[1-9]|1[0-3])$/.test(periodo)) periodo = undefined; }
  return { periodo, datos };
}

// ---- Estado de los 5 agentes --------------------------------------------------------

export type Semaforo = "ok" | "atencion" | "alerta" | "inactivo";

export interface EstadoAgente { semaforo: Semaforo; titulo: string; detalle: string[] }

export interface EstadoKallpa {
  empresa: { id: string; razonSocial: string; ruc: string };
  periodo: string;
  activo: boolean;
  autonomia: Autonomia;
  /** Últimas corridas automáticas de este periodo. */
  auto: { clave: string; paso: string; fase: string; reg: RegistroAuto }[];
  /** Recibos por honorarios que el agente ya extrajo de este periodo. */
  rh: { recibos: number; at: string } | null;
  buzon: EstadoAgente & {
    vigilancia: { activa: boolean; ultimoChequeo: string | null; venceClave: string | null; ultimoError: string | null };
    consultadoAt: string | null;
    mensajes: { fecha: string; asunto: string; nivel: string }[];
    peligrosos: number; urgentes: number; total: number;
  };
  planilla: EstadoAgente & {
    trabajadores: number; afp: number; onp: number; neto: number; costo: number; totalAfp: number; onpAporte: number; essalud: number;
    porAfp: { afp: string; afiliados: number; total: number }[];
    devengue: string; vence: VenceAfp | null; guardadaAt: string | null;
    /** Trabajadores leídos de los documentos que difieren de la planilla guardada. */
    /** Último PLAME (0601) que consta presentado. */
    plame: (ConstanciaGuardada & { periodo: string }) | null;
    propuesta: { at: string; origen: string; total: number; nuevos: string[]; cambios: string[]; ausentes: string[]; bajas: string[]; porConfirmar: number } | null;
    /** Trabajadores de la planilla con datos deducidos por confirmar. */
    porConfirmar: number;
  };
  proyeccion: EstadoAgente & {
    fuentes: Proyeccion["fuentes"]; resultado: ResultadoPlan | null; base: string | null;
    creditos: CreditosDe621 | null; creditosAplicados: boolean; saldoBn: number | null; consejo: ConsejoPago;
    /** Hoy ya es 25 o más del mes del periodo (toca proyectar). */
    toca: boolean;
  };
  pdt: EstadoAgente & {
    filas: FilaPdt[]; total: number | null; cierre: Proyeccion["cierre"];
    /** Lo que ya consta como declarado en el PDT 621 de este periodo (constancia o casillas recibidas). */
    declarado: { orden: string; fecha: string; igv: number | null; renta: number | null; total: number } | null;
    /** NPS recibidos de este periodo: lo que falta pagar y hasta cuándo. */
    nps: (NpsGuardado & { vencido: boolean })[];
  };
  documentos: EstadoAgente & { lista: DocumentoKallpa[]; mensuales: string[]; anuales: string[]; faltaAnterior: boolean };
}

const fechaCorta = (iso?: string | null) => { if (!iso) return ""; const [y, m, d] = iso.slice(0, 10).split("-"); return `${d}/${m}/${y}`; };

/** Arma el tablero de los 5 agentes con lo que la empresa ya tiene guardado en Radar. */
export function estadoKallpa(c: Cliente, periodo: string, hoy: string, p: Proyeccion): EstadoKallpa {
  const k: KallpaEmpresa = c.kallpa ?? {};

  // 1 · Buzón (solo lectura de lo que dejó la vigilancia / la última consulta)
  const v = c.vigilancia ?? null;
  const bz = c.buzon ?? null;
  const mensajes = (bz?.mensajes ?? [...(bz?.peligrosos ?? []), ...(bz?.urgentes ?? [])]).slice().sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
  const nPel = bz?.peligrosos?.length ?? 0, nUrg = bz?.urgentes?.length ?? 0;
  const buzon: EstadoKallpa["buzon"] = {
    semaforo: nPel ? "alerta" : nUrg ? "atencion" : v?.activo ? "ok" : "inactivo",
    titulo: !v?.activo ? "Vigilancia apagada" : nPel ? `${nPel} notificación(es) de riesgo` : nUrg ? `${nUrg} notificación(es) urgente(s)` : "Vigilando el buzón cada noche",
    detalle: [
      v?.activo ? `Última revisión: ${v.ultimoChequeo ? fechaCorta(v.ultimoChequeo) : "aún no corre"}.` : "Actívala en la ficha de la empresa para recibir cada notificación nueva en Telegram y correo.",
      ...(v?.activo && v.venceAt ? [`La Clave SOL guardada vence el ${fechaCorta(v.venceAt)}.`] : []),
      ...(v?.ultimoError ? [`Último error: ${v.ultimoError}`] : []),
      ...(bz ? [`Buzón leído el ${fechaCorta(bz.consultadoAt)}: ${bz.totalMensajes ?? mensajes.length} mensaje(s).`] : ["Aún no se ha leído el buzón de esta empresa."]),
    ],
    vigilancia: { activa: Boolean(v?.activo), ultimoChequeo: v?.ultimoChequeo ?? null, venceClave: v?.venceAt ?? null, ultimoError: v?.ultimoError ?? null },
    consultadoAt: bz?.consultadoAt ?? null,
    mensajes: mensajes.slice(0, 8).map((m) => ({ fecha: m.fecha, asunto: m.asunto, nivel: m.nivel })),
    peligrosos: nPel, urgentes: nUrg, total: bz?.totalMensajes ?? mensajes.length,
  };

  // 2 · Planilla (devengue que toca declarar)
  const dev = devenguePorDeclarar(hoy);
  const pl = c.planilla ?? null;
  const tasas = pl?.tasas?.[dev.periodo] ?? tasasDelPeriodo(dev.periodo).tasas;
  const rp = pl?.trabajadores?.length ? calcularPlanilla(pl.trabajadores, tasas) : null;
  const vence = estadoAfp(dev.periodo, hoy);
  const nAfp = rp?.afp.total.afiliados ?? 0;
  const planilla: EstadoKallpa["planilla"] = {
    semaforo: !rp ? "inactivo" : nAfp && vence && (vence.estado === "vencido" || vence.estado === "vence-hoy") ? "alerta" : rp.avisos.length || (nAfp && vence?.estado === "urgente") ? "atencion" : "ok",
    titulo: !rp ? "Sin planilla registrada" : `${rp.totales.trabajadores} trabajador(es) · neto ${S(rp.totales.neto)}`,
    detalle: !rp ? ["Registra los trabajadores (o sube el Excel de planilla) para calcular AFP, ONP y EsSalud."] : [
      `AFP: ${nAfp} afiliado(s), a pagar ${S(rp.afp.total.total)} · ONP: ${rp.onp.afiliados}, ${S(rp.onp.aporte)} · EsSalud ${S(rp.essalud.aporte)}.`,
      ...(rp.avisos.length ? [`${rp.avisos.length} dato(s) por revisar antes de cargar en AFPnet.`] : []),
    ],
    trabajadores: rp?.totales.trabajadores ?? 0, afp: nAfp, onp: rp?.onp.afiliados ?? 0, neto: rp?.totales.neto ?? 0, costo: rp?.totales.costo ?? 0,
    totalAfp: rp?.afp.total.total ?? 0, onpAporte: rp?.onp.aporte ?? 0, essalud: rp?.essalud.aporte ?? 0,
    porAfp: rp ? AFPS.filter((a) => rp.afp[a].afiliados).map((a) => ({ afp: a, afiliados: rp.afp[a].afiliados, total: rp.afp[a].total })) : [],
    devengue: dev.periodo, vence, guardadaAt: pl?.at ?? null,
    plame: (() => { const ps = Object.entries(k.declarado ?? {}).filter(([, v]) => v.f601).sort((a, b) => b[0].localeCompare(a[0])); return ps.length ? { ...ps[0][1].f601!, periodo: ps[0][0] } : null; })(),
    propuesta: k.propuesta ? (() => {
      const c = compararTrabajadores(pl?.trabajadores ?? [], k.propuesta!.trabajadores);
      return { at: k.propuesta!.at, origen: k.propuesta!.origen, total: k.propuesta!.trabajadores.length, nuevos: c.nuevos, cambios: c.cambios, ausentes: c.ausentes, bajas: k.propuesta!.bajas ?? [], porConfirmar: k.propuesta!.trabajadores.filter((t) => t.porConfirmar).length };
    })() : null,
    porConfirmar: (pl?.trabajadores ?? []).filter((t) => t.porConfirmar).length,
  };
  if (planilla.propuesta && planilla.semaforo !== "alerta") { planilla.semaforo = "atencion"; planilla.detalle.push(`El Agente Documentos leyó ${planilla.propuesta.total} trabajador(es) de ${planilla.propuesta.origen} con diferencias frente a la planilla.`); }

  // 5 · Documentos (antes que 3: lo alimenta)
  const ant = periodoAnterior(periodo);
  const declAnt = (c.declaraciones ?? []).find((d) => d.periodo === ant && !d.noPresento) ?? null;
  const creditos = creditosDe621(declAnt);
  const mensuales = (c.declaraciones ?? []).map((d) => d.periodo).sort().reverse();
  const anuales = (c.declaracionesAnuales ?? []).map((d) => d.ejercicio).sort().reverse();
  const lista = (k.documentos ?? []).slice().sort((a, b) => b.at.localeCompare(a.at));
  const documentos: EstadoKallpa["documentos"] = {
    semaforo: declAnt ? "ok" : "atencion",
    titulo: `${mensuales.length} PDT 621 · ${anuales.length} DJ anual(es) · ${lista.filter((d) => d.tipo === "pago").length} pago(s) · ${lista.filter((d) => ["plame", "tregistro", "planilla", "afpnet"].includes(d.tipo)).length} de planilla`,
    detalle: [
      declAnt ? `PDT 621 de ${mesDe(ant)} recibido: alimenta la proyección de ${mesDe(periodo)}.` : `Falta el PDT 621 de ${mesDe(ant)}: con él se sabe si hay saldo a favor o percepciones por aplicar.`,
      ...(anuales.length ? [`DJ anual más reciente: ${anuales[0]}.`] : ["Aún no hay DJ anual (Formulario 710): sirve para el coeficiente de renta."]),
    ],
    lista: lista.slice(0, 40), mensuales, anuales, faltaAnterior: !declAnt,
  };

  // 3 · Proyección del mes
  const r = p.resultado;
  const saldoBn = k.saldoBn?.[periodo]?.monto ?? null;
  const consejo = consejoPago(r, saldoBn, periodo, hoy);
  const e = p.entradas;
  const creditosAplicados = Boolean(creditos?.hay) && p.guardado
    && Math.abs(e.saldoFavorIgv - (creditos?.saldoFavorIgv ?? 0)) < 0.01 && Math.abs(e.percepciones - (creditos?.percepciones ?? 0)) < 0.01
    && Math.abs(e.retenciones - (creditos?.retenciones ?? 0)) < 0.01 && Math.abs(e.saldoFavorRenta - (creditos?.saldoFavorRenta ?? 0)) < 0.01;
  const toca = hoy >= `${periodo.slice(0, 4)}-${periodo.slice(4)}-25`;
  const proyeccion: EstadoKallpa["proyeccion"] = {
    semaforo: !r ? (toca ? "alerta" : "inactivo") : consejo.situacion === "falta" ? "alerta" : consejo.situacion === "sin-saldo" || (creditos?.hay && !creditosAplicados) ? "atencion" : "ok",
    titulo: !r ? `Falta el SIRE de ${mesDe(periodo)}` : consejo.titulo,
    detalle: [
      ...(!r ? ["Extrae el SIRE del mes (Reporte analítico) o el Detalle SIRE de ventas y compras."] : consejo.puntos),
      ...(creditos?.hay && !creditosAplicados ? [`El PDT 621 de ${mesDe(ant)} dejó créditos sin aplicar a esta proyección: ${creditos.detalle.join(" · ")}.`] : []),
    ],
    fuentes: p.fuentes, resultado: r, base: p.base, creditos, creditosAplicados, saldoBn, consejo, toca,
  };

  // 4 · PDT 621
  const filas = borradorPdt621(p);
  const pdt: EstadoKallpa["pdt"] = {
    semaforo: !r ? "inactivo" : p.cierre && (p.cierre.estado === "vencido" || p.cierre.estado === "vence-hoy") ? "alerta" : p.cierre?.estado === "urgente" ? "atencion" : "ok",
    titulo: !r ? "Sin datos para el borrador" : `Total a pagar ${S(r.totalAPagar)}`,
    detalle: !r ? ["Se arma solo cuando esté el SIRE del mes."] : [
      `IGV ${S(r.igvAPagar)} · renta ${S(r.rentaAPagar)} (${r.baseTasa}).`,
      ...(p.cierre ? [`La declaración de ${mesDe(periodo)} vence el ${fechaCorta(p.cierre.vence)}${p.cierre.oficial ? "" : " (referencial)"}.`] : []),
      ...(p.cuadra ? [] : ["El resumen del SIRE y el detalle no cuadran: revisa antes de declarar."]),
    ],
    filas, total: r?.totalAPagar ?? null, cierre: p.cierre,
    declarado: (() => {
      const f = k.declarado?.[periodo]?.f621;
      const d = (c.declaraciones ?? []).find((x) => x.periodo === periodo && !x.noPresento);
      const cas = (cod: string) => { const x = d?.casillas?.find((y) => y.codigo === cod); return x ? Math.max(0, x.monto) : null; };
      const monto = (cod: string) => f?.tributos.find((t) => t.codigo === cod)?.monto ?? null;
      const igv = monto("1011") ?? cas("188") ?? cas("184"), renta = f?.tributos.find((t) => /^3[13]/.test(t.codigo) && t.codigo !== "3042" && t.codigo !== "3052")?.monto ?? cas("324") ?? cas("304");
      if (!f && igv == null && renta == null) return null;
      return { orden: f?.orden ?? "", fecha: f?.fecha ?? "", igv, renta, total: f?.total ?? r2((igv ?? 0) + (renta ?? 0)) };
    })(),
    nps: (k.nps ?? []).filter((n) => n.periodo === periodo).map((n) => ({ ...n, vencido: Boolean(n.hasta) && n.hasta < hoy })),
  };
  // Ya declarado: el vencimiento dejó de ser una alerta.
  if (pdt.declarado && pdt.semaforo !== "inactivo") pdt.semaforo = "ok";
  if (pdt.declarado) pdt.detalle.unshift(`Ya consta declarado${pdt.declarado.orden ? ` (N° de orden ${pdt.declarado.orden})` : ""}: IGV ${pdt.declarado.igv == null ? "—" : S(pdt.declarado.igv)} · renta ${pdt.declarado.renta == null ? "—" : S(pdt.declarado.renta)} · total ${S(pdt.declarado.total)}.`);
  if (pdt.declarado && r && Math.abs(r.totalAPagar - pdt.declarado.total) > 1) {
    pdt.detalle.push(`El borrador da ${S(r.totalAPagar)} y se declaró ${S(pdt.declarado.total)}: diferencia de ${S(Math.abs(r.totalAPagar - pdt.declarado.total))}${pdt.declarado.igv != null ? ` (IGV del borrador ${S(r.igvAPagar)} frente a ${S(pdt.declarado.igv)} declarado; crédito fiscal según el SIRE ${S(r.creditoFiscal)})` : ""}. Revisa de dónde viene.`);
    if (pdt.semaforo === "ok") pdt.semaforo = "atencion";
  }
  for (const n of pdt.nps) pdt.detalle.push(`NPS ${n.nps}: ${S(n.total)} (${n.tributos.map((t) => t.nombre).join(" + ")}) · ${n.vencido ? `su vigencia terminó el ${fechaCorta(n.hasta)}: si no se pagó, hay que generar otro` : `pagar hasta el ${fechaCorta(n.hasta)}`}.`);
  if (pdt.nps.some((n) => !n.vencido) && pdt.semaforo === "ok") pdt.semaforo = "atencion";

  const auto = Object.entries(k.auto ?? {}).filter(([clave]) => clave.endsWith(`|${periodo}`))
    .map(([clave, reg]) => ({ clave, paso: clave.split("|")[0], fase: clave.split("|")[1], reg })).sort((a, b) => b.reg.at.localeCompare(a.reg.at));
  const rhG = k.rh?.[periodo];
  return {
    empresa: { id: c.id, razonSocial: c.razonSocial, ruc: c.ruc }, periodo, activo: k.activo === true,
    autonomia: autonomiaDe(c, new Date().toISOString()), auto, rh: rhG ? { recibos: rhG.recibos.length, at: rhG.at } : null,
    buzon, planilla, proyeccion, pdt, documentos,
  };
}

/** Texto del aviso: proyección (desde el día 25) y cierre del mes (borrador del PDT 621). */
export function textoAvisoKallpa(tipo: "proyeccion" | "pdt621", e: EstadoKallpa): { titulo: string; texto: string } {
  const mes = mesDe(e.periodo), n = e.empresa.razonSocial;
  const r = e.proyeccion.resultado;
  if (tipo === "proyeccion") {
    if (!r) return { titulo: `${n}: falta el SIRE de ${mes} para proyectar`, texto: `Tocaba la proyección tributaria de ${mes} y no hay SIRE del mes guardado.` };
    return { titulo: `${n} · proyección ${mes}: ${e.proyeccion.consejo.titulo}`, texto: `${e.proyeccion.detalle.slice(0, 5).join(" ")} Excel adjunto con el detalle por casilla.` };
  }
  if (!r) return { titulo: `${n}: no se pudo armar el borrador del PDT 621 de ${mes}`, texto: `No hay SIRE de ${mes} guardado.` };
  return { titulo: `${n} · PDT 621 de ${mes}: total a pagar ${S(r.totalAPagar)}`, texto: `${e.pdt.detalle.join(" ")} Borrador en Excel adjunto, listo para validar.` };
}
