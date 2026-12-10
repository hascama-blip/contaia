// ============================================================
//  Trabajadores desde documentos de PLAME / T-Registro / AFPnet (puro, sin red ni disco)
// ============================================================
// El Agente Documentos de Kallpa recibe lo que el estudio ya tiene de la empresa y de ahí arma la
// PLANILLA FIJA (quién trabaja, cuánto gana, en qué régimen está), para no digitarla:
//   · PLAME, archivos de importación (Anexo 3 de la Planilla Electrónica):
//       0601AAAAMM<RUC>.rem  → tipo doc | N° doc | código de concepto | devengado | pagado |
//                              0121 básico · 0201 asig. familiar · 0607 ONP · 0608 aporte AFP ·
//                              0601 comisión AFP · 0606 prima AFP · 0804 EsSalud
//       0601AAAAMM<RUC>.jor  → jornada (horas ordinarias y sobretiempo): solo informativo
//   · T-Registro, archivos de importación:
//       RP_<RUC>.ide → tipo doc | N° doc | país | f. nacimiento | ap. paterno | ap. materno | nombres | …
//       RP_<RUC>.tra → … | CUSPP | … | remuneración básica | …
//       RP_<RUC>.per → tipo doc | N° doc | país | categoría | tipo de registro | f. inicio | f. fin | indicador |
//                      (tipo de registro 1 = periodo laboral; 4 = régimen pensionario, con su código)
//   · PLAME en PDF (R08 "Trabajador – Datos de boleta de pago" / R01): lectura por texto.
//   · Excel de AFPnet (17 columnas) y Excel de planilla (los lee planillaExcel.ts).
// ⚠️ Los formatos de texto siguen el Anexo 3 publicado por SUNAT; la lectura del PDF es heurística.
// POR CALIBRAR con archivos reales de una empresa: por eso lo que se deduce (no lo que se lee tal
// cual) queda marcado "por confirmar" en cada trabajador y nunca pisa la planilla sin avisar.

import { limpiarTrabajador, tasasDelPeriodo, AFPS, type Regimen, type Trabajador } from "./planilla";
import { partirNombre } from "./plameHonorarios";

/** Lo que una fuente sabe de un trabajador (se une con lo de las demás por N° de documento). */
export interface DatoTrabajador {
  numDoc: string;
  tipoDoc?: number;
  apPaterno?: string;
  apMaterno?: string;
  nombres?: string;
  cuspp?: string;
  sueldo?: number;
  asigFamiliar?: boolean;
  regimen?: Regimen;
  comision?: "Flujo" | "Mixta";
  /** Está en una AFP pero la fuente no dice cuál. */
  afpSinNombre?: boolean;
  /** El régimen se dedujo (p. ej. por el % de comisión), no se leyó. */
  regimenDeducido?: string;
  /** Ingresos del mes que no son básico ni asignación familiar (no se cargan a la planilla fija). */
  variables?: number;
  /** Días laborados del mes (si < 30, el básico leído puede estar prorrateado). */
  dias?: number;
  /** Ya no trabaja (baja / periodo laboral cerrado). */
  baja?: boolean;
}

export interface LecturaTrabajadores { datos: DatoTrabajador[]; periodo?: string; ruc?: string; nota?: string }

const num = (v: unknown): number => {
  const s = String(v ?? "").replace(/[^\d.,-]/g, "");
  if (!s) return 0;
  const dec = Math.max(s.lastIndexOf("."), s.lastIndexOf(","));
  const x = dec >= 0 && s.length - dec - 1 <= 2 ? Number(s.slice(0, dec).replace(/[.,]/g, "") + "." + s.slice(dec + 1)) : Number(s.replace(/[.,]/g, ""));
  return Number.isFinite(x) ? x : 0;
};
const r2 = (x: number) => Math.round((x + 1e-9) * 100) / 100;
const filas = (texto: string): string[][] => texto.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.split("|").map((c) => c.trim()));
const docValido = (s: string) => /^[0-9A-Za-z]{6,15}$/.test(s);

/** Tipo de documento de la Planilla Electrónica (Tabla 3) → código de AFPnet. */
export function tipoDocPlame(cod: string): number {
  const c = String(cod ?? "").replace(/\D/g, "").padStart(2, "0");
  return ({ "01": 0, "04": 1, "07": 4, "09": 9, "22": 7, "23": 6, "24": 8, "26": 10 } as Record<string, number>)[c] ?? 0;
}

/** Régimen pensionario de la Planilla Electrónica (Tabla 11). */
export function regimenPlame(cod: string): Regimen | null {
  const c = String(cod ?? "").replace(/\D/g, "").padStart(2, "0");
  return ({ "02": "ONP", "21": "AFP Integra", "23": "AFP Profuturo", "24": "AFP Prima", "25": "AFP Habitat" } as Record<string, Regimen>)[c] ?? null;
}

/** Datos del nombre del archivo: "0601202611<RUC>.rem" o "RP_<RUC>.ide". */
export function datosDeNombre(nombre: string): { periodo?: string; ruc?: string; ext: string } {
  const base = nombre.split(/[\\/]/).pop() ?? nombre;
  const ext = (/\.([A-Za-z0-9]{2,4})$/.exec(base)?.[1] ?? "").toLowerCase();
  let m = /^0601(\d{4})(\d{2})(\d{11})\./i.exec(base);
  if (m) return { periodo: `${m[1]}${m[2]}`, ruc: m[3], ext };
  m = /^RP_?(\d{11})\./i.exec(base);
  return { ruc: m?.[1], ext };
}

/** A qué AFP corresponde un % de comisión sobre flujo (con las tasas del devengue). */
function afpPorComision(tasa: number, periodo?: string): Regimen | null {
  const t = tasasDelPeriodo(periodo ?? "").tasas;
  const cerca = AFPS.map((a) => ({ a, d: Math.abs(t.regimenes[a].flujo - tasa) })).sort((x, y) => x.d - y.d);
  return cerca[0].d <= 0.0002 && cerca[1].d - cerca[0].d > 0.0002 ? cerca[0].a : null;
}

/** De los conceptos de un trabajador (código → monto) saca sueldo, asignación familiar y régimen. */
export function deConceptos(numDoc: string, con: Map<string, number>, periodo?: string): DatoTrabajador {
  const d: DatoTrabajador = { numDoc };
  const basico = con.get("0121") ?? 0;
  if (basico > 0) d.sueldo = r2(basico);
  d.asigFamiliar = (con.get("0201") ?? 0) > 0;
  let variables = 0;
  for (const [cod, monto] of con) { const n = Number(cod); if (cod !== "0121" && cod !== "0201" && (n < 600 || n >= 900) && monto > 0) variables += monto; }
  if (variables > 0) d.variables = r2(variables);
  const onp = con.get("0607") ?? 0, aporte = con.get("0608") ?? 0, comision = con.get("0601") ?? 0;
  if (onp > 0 && aporte <= 0) d.regimen = "ONP";
  else if (aporte > 0 || comision > 0 || (con.get("0606") ?? 0) > 0) {
    d.afpSinNombre = true;
    d.comision = comision > 0 ? "Flujo" : "Mixta";
    if (comision > 0 && aporte > 0) {
      const tasa = comision / (aporte * 10);
      const afp = afpPorComision(tasa, periodo);
      if (afp) { d.regimen = afp; d.afpSinNombre = false; d.regimenDeducido = `${afp} deducida por la comisión (${(tasa * 100).toFixed(2)} %)`; }
    }
  }
  return d;
}

/** PLAME `.rem`: remuneraciones por trabajador y concepto. */
export function leerRem(texto: string, periodo?: string): DatoTrabajador[] {
  const porDoc = new Map<string, { tipo: string; con: Map<string, number> }>();
  for (const f of filas(texto)) {
    if (f.length < 4 || !docValido(f[1]) || !/^\d{4}$/.test(f[2])) continue;
    const x = porDoc.get(f[1]) ?? { tipo: f[0], con: new Map<string, number>() };
    x.con.set(f[2], (x.con.get(f[2]) ?? 0) + num(f[3]));
    porDoc.set(f[1], x);
  }
  return Array.from(porDoc.entries()).map(([numDoc, x]) => ({ ...deConceptos(numDoc, x.con, periodo), tipoDoc: tipoDocPlame(x.tipo) }));
}

/** T-Registro `.ide`: datos personales (apellidos y nombres). */
export function leerIde(texto: string): DatoTrabajador[] {
  return filas(texto).filter((f) => f.length >= 7 && docValido(f[1]) && /[A-Za-zÑñ]/.test(f[4] + f[6]))
    .map((f) => ({ numDoc: f[1], tipoDoc: tipoDocPlame(f[0]), apPaterno: f[4], apMaterno: f[5], nombres: f[6] }));
}

/** T-Registro `.tra`: CUSPP (se busca por su forma) y remuneración básica. */
export function leerTra(texto: string): DatoTrabajador[] {
  return filas(texto).filter((f) => f.length >= 8 && docValido(f[1])).map((f) => {
    const d: DatoTrabajador = { numDoc: f[1], tipoDoc: tipoDocPlame(f[0]) };
    const cuspp = f.find((c) => /^\d{6}[A-Z]{5}\d$/.test(c.toUpperCase()));
    if (cuspp) d.cuspp = cuspp.toUpperCase();
    const rem = num(f[15]);
    if (/^\d+(\.\d{1,2})?$/.test(f[15] ?? "") && rem >= 100 && rem < 1e6) d.sueldo = r2(rem);
    return d;
  });
}

/** T-Registro `.per`: régimen pensionario vigente y periodo laboral cerrado (baja). */
export function leerPer(texto: string): DatoTrabajador[] {
  const porDoc = new Map<string, DatoTrabajador>();
  // Los registros vienen por fecha: manda el último de cada tipo.
  for (const f of filas(texto)) {
    if (f.length < 8 || !docValido(f[1])) continue;
    const d = porDoc.get(f[1]) ?? { numDoc: f[1], tipoDoc: tipoDocPlame(f[0]) };
    if (f[4] === "4") { const r = regimenPlame(f[7]); if (r) { d.regimen = r; d.afpSinNombre = false; } else if (/^\d+$/.test(f[7])) d.afpSinNombre = undefined; }
    if (f[4] === "1") d.baja = Boolean(f[6]);
    porDoc.set(f[1], d);
  }
  return Array.from(porDoc.values());
}

/** ¿El texto de un PDF es de PLAME / boletas de pago de la planilla electrónica? */
export function esPdfPlame(texto: string): boolean {
  const t = texto.slice(0, 8000).toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  return /\bPLAME\b|PLANILLA ELECTRONICA|DATOS DE BOLETA DE PAGO|\bR0?8\b.*TRABAJADOR|FORMULARIO\D{0,12}0?601\b/.test(t) && !/IGV\s*-?\s*RENTA MENSUAL/.test(t);
}

const TIPO_DOC_PDF: [RegExp, number][] = [[/^DNI|^L\.?E/, 0], [/EXTRANJ|^C\.?E\.?$/, 1], [/PASAP/, 4], [/PTP|PERMISO/, 6], [/CPP/, 10]];

/** PLAME en PDF (R08 / R01, una o varias boletas): un bloque por trabajador. Lectura heurística. */
export function leerPlamePdf(texto: string): LecturaTrabajadores {
  const t = texto.replace(/ /g, " ");
  const plano = t.toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const per = /PERIODO\s*:?\s*(\d{2})\s*[/-]\s*(\d{4})/.exec(plano) ?? /PERIODO\s*:?\s*(\d{4})\s*[/-]?\s*(\d{2})\b/.exec(plano);
  const periodo = per ? (per[1].length === 4 ? `${per[1]}${per[2]}` : `${per[2]}${per[1]}`) : undefined;
  const ruc = /\bRUC\s*:?\s*((?:10|15|17|20)\d{9})\b/.exec(plano)?.[1];
  // Cabecera de cada trabajador: "DNI 44239832 APELLIDOS Y NOMBRES ACTIVO…"
  const cab = /\b(DNI|L\.?E\.?|CARN[E]T? (?:DE )?EXTRANJERIA|C\.?E\.?|PASAPORTE|PTP|CPP)\s+([0-9A-Z]{8,12})\s+([A-ZÑ' .,-]{5,80}?)\s+(ACTIVO|BAJA|SUSPEN|SIN VINCULO|SUBSIDIADO)/g;
  const marcas: { i: number; tipo: string; doc: string; nombre: string; situacion: string }[] = [];
  for (let m = cab.exec(plano); m; m = cab.exec(plano)) marcas.push({ i: m.index, tipo: m[1], doc: m[2], nombre: m[3].trim(), situacion: m[4] });
  const datos: DatoTrabajador[] = [];
  marcas.forEach((mk, k) => {
    const bloque = plano.slice(mk.i, marcas[k + 1]?.i ?? plano.length);
    const con = new Map<string, number>();
    const rc = /\b(0[1-9]\d{2}|[12]\d{3})\b[^\d\n]{3,80}?(\d{1,3}(?:,\d{3})*\.\d{2})/g;
    for (let m = rc.exec(bloque); m; m = rc.exec(bloque)) if (!con.has(m[1])) con.set(m[1], num(m[2]));
    const d = deConceptos(mk.doc, con, periodo);
    d.tipoDoc = TIPO_DOC_PDF.find(([re]) => re.test(mk.tipo))?.[1] ?? 0;
    Object.assign(d, partirNombre(mk.nombre));
    const afp = /\b(?:SPP|AFP)\s+(HABITAT|INTEGRA|PRIMA|PROFUTURO)\b/.exec(bloque)?.[1];
    if (afp) { d.regimen = `AFP ${afp[0]}${afp.slice(1).toLowerCase()}` as Regimen; d.afpSinNombre = false; d.regimenDeducido = undefined; }
    else if (/19990|SISTEMA NACIONAL DE PENSIONES|\bSNP\b|\bONP\b/.test(bloque) && !d.afpSinNombre) d.regimen = "ONP";
    const cuspp = /\b(\d{6}[A-Z]{5}\d)\b/.exec(bloque)?.[1];
    if (cuspp) d.cuspp = cuspp;
    if (mk.situacion === "BAJA" || mk.situacion === "SIN VINCULO") d.baja = true;
    datos.push(d);
  });
  return { datos, periodo, ruc, nota: datos.length ? undefined : "No se reconocieron trabajadores en el PDF (el formato no es el esperado)." };
}

const nombrePlano = (t: { apPaterno?: string; apMaterno?: string; nombres?: string }) =>
  [t.apPaterno, t.apMaterno, t.nombres].filter(Boolean).join(" ").toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-ZÑ ]/g, " ").replace(/\s+/g, " ").trim();

// ---- Unir fuentes → trabajadores de la planilla -------------------------------------

export interface TrabajadoresDetectados {
  trabajadores: Trabajador[];
  /** Los que figuran de baja en los documentos (no se cargan). */
  bajas: string[];
  /** Ingresos variables vistos en el mes (no se cargan a la planilla fija). */
  variables: string[];
}

/** Une lo que dice cada fuente (en orden de prioridad: la primera que trae un dato, manda). */
export function unirTrabajadores(fuentes: DatoTrabajador[][]): TrabajadoresDetectados {
  const porDoc = new Map<string, DatoTrabajador>();
  for (const fuente of fuentes) for (const d of fuente) {
    // Sin N° de documento (pasa en planillas en Excel): se une por apellidos y nombres.
    const k = d.numDoc ? d.numDoc.replace(/^0+(?=\d{8}$)/, "") : `n|${nombrePlano(d)}`;
    if (!d.numDoc && k === "n|") continue;
    const x = porDoc.get(k) ?? { numDoc: d.numDoc };
    for (const [campo, valor] of Object.entries(d) as [keyof DatoTrabajador, unknown][]) {
      if (campo === "numDoc" || valor === undefined || valor === "") continue;
      // Un régimen LEÍDO pisa a uno deducido o a "AFP sin nombre" de otra fuente.
      if (campo === "regimen" && x.regimen && (x.regimenDeducido || x.afpSinNombre) && !d.regimenDeducido) { x.regimen = d.regimen; x.regimenDeducido = undefined; x.afpSinNombre = false; continue; }
      if (x[campo] === undefined) (x as unknown as Record<string, unknown>)[campo] = valor;
    }
    if (x.regimen && !x.regimenDeducido && x.regimen !== "ONP") x.afpSinNombre = false;
    porDoc.set(k, x);
  }
  const out: TrabajadoresDetectados = { trabajadores: [], bajas: [], variables: [] };
  let i = 0;
  for (const d of porDoc.values()) {
    const nombre = [d.apPaterno, d.apMaterno, d.nombres].filter(Boolean).join(" ") || `Doc. ${d.numDoc}`;
    if (d.baja) { out.bajas.push(nombre); continue; }
    if (d.sueldo === undefined && d.regimen === undefined && !d.afpSinNombre && !d.cuspp) continue; // solo nombre: no alcanza para la planilla
    const dudas: string[] = [];
    if (!d.apPaterno || !d.nombres) dudas.push("apellidos y nombres (el archivo no los trae)");
    if (d.afpSinNombre) dudas.push(d.comision === "Mixta" ? "cuál AFP (comisión mixta: el descuento es el mismo, pero AFPnet la necesita)" : "cuál AFP y tipo de comisión");
    else if (d.regimenDeducido) dudas.push(d.regimenDeducido);
    if (d.regimen === undefined && !d.afpSinNombre) dudas.push("régimen pensionario (quedó como ONP)");
    if (d.sueldo === undefined) dudas.push("sueldo básico");
    else if (d.dias !== undefined && d.dias < 30) dudas.push(`sueldo básico (el mes leído tuvo ${d.dias} días: puede estar prorrateado)`);
    if (d.variables) out.variables.push(`${nombre}: S/ ${d.variables.toFixed(2)}`);
    out.trabajadores.push(limpiarTrabajador({
      id: `d${++i}`, apPaterno: d.apPaterno, apMaterno: d.apMaterno, nombres: d.nombres, tipoDoc: d.tipoDoc ?? 0, numDoc: d.numDoc, cuspp: d.cuspp,
      sueldo: d.sueldo ?? 0, asigFamiliar: d.asigFamiliar === true, regimen: d.regimen ?? (d.afpSinNombre ? "AFP Habitat" : "ONP"), comision: d.comision ?? "Flujo",
      porConfirmar: dudas.join("; "),
    }, i));
  }
  return out;
}

const llaveDoc = (t: Trabajador) => (t.numDoc ? `d|${t.numDoc.replace(/^0+(?=\d{8}$)/, "")}` : "");
const llaveNombre = (t: Trabajador) => { const n = nombrePlano(t); return n ? `n|${n}` : ""; };
/** Índice de la planilla por documento y por nombre: un trabajador se reconoce por cualquiera de los dos. */
function indice(lista: Trabajador[]): (t: Trabajador) => Trabajador | undefined {
  const porDoc = new Map<string, Trabajador>(), porNombre = new Map<string, Trabajador>();
  for (const t of lista) { if (llaveDoc(t)) porDoc.set(llaveDoc(t), t); if (llaveNombre(t)) porNombre.set(llaveNombre(t), t); }
  return (t) => {
    const a = porDoc.get(llaveDoc(t));
    if (a) return a;
    const b = porNombre.get(llaveNombre(t));
    // Por nombre solo vale si no contradice el documento (dos personas distintas con el mismo nombre).
    return b && (!b.numDoc || !t.numDoc) ? b : undefined;
  };
}
const quien = (t: Trabajador) => [t.apPaterno, t.apMaterno, t.nombres].filter(Boolean).join(" ") || `Doc. ${t.numDoc}`;

export interface ComparacionPlanilla { nuevos: string[]; cambios: string[]; iguales: number; ausentes: string[] }

/** Qué cambiaría en la planilla guardada si se usan los trabajadores detectados. */
export function compararTrabajadores(actual: Trabajador[], detectados: Trabajador[]): ComparacionPlanilla {
  const buscar = indice(actual);
  const vistos = new Set<Trabajador>();
  const out: ComparacionPlanilla = { nuevos: [], cambios: [], iguales: 0, ausentes: [] };
  for (const d of detectados) {
    const a = buscar(d);
    if (!a) { out.nuevos.push(`${quien(d)} (S/ ${d.sueldo.toFixed(2)}, ${d.regimen})`); continue; }
    vistos.add(a);
    const c: string[] = [];
    if (d.sueldo > 0 && Math.abs(a.sueldo - d.sueldo) > 0.005) c.push(`sueldo ${a.sueldo.toFixed(2)} → ${d.sueldo.toFixed(2)}`);
    if (a.asigFamiliar !== d.asigFamiliar && d.sueldo > 0) c.push(`asignación familiar ${a.asigFamiliar ? "Sí" : "No"} → ${d.asigFamiliar ? "Sí" : "No"}`);
    if (a.regimen !== d.regimen && !/cu[aá]l AFP|r[eé]gimen pensionario/.test(d.porConfirmar ?? "")) c.push(`régimen ${a.regimen} → ${d.regimen}`);
    if (d.cuspp && a.cuspp !== d.cuspp) c.push(a.cuspp ? `CUSPP ${a.cuspp} → ${d.cuspp}` : `CUSPP ${d.cuspp}`);
    if (c.length) out.cambios.push(`${quien(a)}: ${c.join(", ")}`); else out.iguales++;
  }
  for (const a of actual) if (!vistos.has(a)) out.ausentes.push(quien(a));
  return out;
}

/** Aplica los detectados a la planilla: actualiza a los que ya están y agrega a los nuevos (no borra a nadie). */
export function fusionarTrabajadores(actual: Trabajador[], detectados: Trabajador[]): Trabajador[] {
  const out = actual.map((t) => ({ ...t }));
  const buscar = indice(out);
  let n = 0;
  for (const d of detectados) {
    const a = buscar(d);
    if (!a) { out.push({ ...d, id: `k${Date.now().toString(36)}${n++}` }); continue; }
    const sinRegimen = /cu[aá]l AFP|r[eé]gimen pensionario/.test(d.porConfirmar ?? "");
    if (d.sueldo > 0) { a.sueldo = d.sueldo; a.asigFamiliar = d.asigFamiliar; }
    if (!sinRegimen) { a.regimen = d.regimen; a.comision = d.comision; }
    if (d.cuspp) a.cuspp = d.cuspp;
    if (!a.apPaterno && d.apPaterno) { a.apPaterno = d.apPaterno; a.apMaterno = d.apMaterno; a.nombres = d.nombres; }
    if (!a.numDoc && d.numDoc) { a.numDoc = d.numDoc; a.tipoDoc = d.tipoDoc; }
  }
  return out;
}
