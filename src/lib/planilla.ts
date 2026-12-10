// ============================================================
//  Planilla · AFP / ONP / EsSalud (cálculo puro, sin red ni disco)
// ============================================================
// Reproduce el Excel del estudio ("PLANILLA_<mes>_<empresa>.xlsx": hojas
// Calculadora · Planilla · AFPnet · Resumen · Tasas):
//   ingresos afectos = sueldo + asignación familiar (10 % RMV) + otros afectos
//     (con asistencia: sueldo × días/30 + horas extras; valor hora = (sueldo + asig. familiar) / 240,
//      25 % de sobretasa las dos primeras horas y 35 % las siguientes; con 30 días y sin horas extras = el Excel)
//   aporte           = ingresos × 10 % (AFP) o 13 % (ONP)
//   prima de seguro  = min(ingresos, RMA) × prima           (solo AFP)
//   comisión         = ingresos × comisión sobre flujo      (mixta = parte sobre flujo, hoy 0 %)
//   EsSalud          = ingresos × 9 % (opción: base mínima RMV)
// Cada concepto se redondea a 2 decimales, igual que PLAME y AFPnet.
// De aquí sale también el archivo de CARGA MASIVA de AFPnet (17 columnas, sin
// encabezado, solo afiliados a AFP numerados desde 1) y el vencimiento de AFPnet.

export const REGIMENES = ["ONP", "AFP Habitat", "AFP Integra", "AFP Prima", "AFP Profuturo"] as const;
export type Regimen = (typeof REGIMENES)[number];
export const AFPS = REGIMENES.filter((r) => r !== "ONP") as Exclude<Regimen, "ONP">[];

export interface TasaRegimen {
  /** Aporte obligatorio al fondo (AFP 10 %, ONP 13 %). */
  aporte: number;
  /** Prima de seguro (invalidez, sobrevivencia y sepelio); tope RMA. */
  prima: number;
  /** Comisión sobre flujo (remuneración). */
  flujo: number;
  /** Comisión mixta: parte sobre flujo (0 % desde 2023; la de saldo se cobra del fondo). */
  mixta: number;
  /** Comisión anual sobre saldo (informativa, no va en la boleta). */
  saldo: number;
}

export interface Tasas {
  regimenes: Record<Regimen, TasaRegimen>;
  /** Remuneración Máxima Asegurable (tope de la prima de seguro). */
  rma: number;
  /** EsSalud, aporte del empleador. */
  essalud: number;
  /** Remuneración Mínima Vital (la asignación familiar es su 10 %). */
  rmv: number;
  /** Sí = si los ingresos son menores a la RMV, EsSalud se calcula sobre la RMV. */
  essaludBaseMinima: boolean;
}

// ---- Tasas por periodo de devengue -------------------------------------------
// Fuente: hoja "Tasas" del Excel del estudio (SBS, devengue noviembre 2026,
// revisado el 03/12/2026). ⚠️ AJUSTABLE: la SBS publica comisiones y prima cada
// trimestre y la RMA cada trimestre; al cambiar, agregar aquí el tramo nuevo. En
// la pantalla las tasas se pueden corregir a mano antes de calcular.
const COMISIONES: Record<Exclude<Regimen, "ONP">, { flujo: number; saldo: number }> = {
  "AFP Habitat": { flujo: 0.0147, saldo: 0.0125 },
  "AFP Integra": { flujo: 0.0155, saldo: 0.0078 },
  "AFP Prima": { flujo: 0.016, saldo: 0.0125 },
  "AFP Profuturo": { flujo: 0.0169, saldo: 0.0068 },
};
/** Prima de seguro desde el devengue indicado (AAAAMM). */
const PRIMA_DESDE: [string, number][] = [["000000", 0.0137], ["202701", 0.0112]];
/** RMV desde el devengue indicado (AAAAMM). */
const RMV_DESDE: [string, number][] = [["000000", 1130], ["202610", 1230]];
/** RMA desde el devengue indicado (AAAAMM). Solo está confirmado oct–dic 2026. */
const RMA_DESDE: [string, number][] = [["000000", 12732.7]];
/** Trimestre con las tasas verificadas contra la SBS. */
const TASAS_VERIFICADAS = { desde: "202610", hasta: "202612" };

const desde = (tabla: [string, number][], periodo: string) => {
  let v = tabla[0][1];
  for (const [p, x] of tabla) if (periodo >= p) v = x;
  return v;
};

export function periodoLimpio(p: string): string {
  const s = String(p ?? "").replace(/\D/g, "");
  return /^\d{4}(0[1-9]|1[0-2])$/.test(s) ? s : "";
}

/** Tasas sugeridas para un devengue (AAAAMM). `verificadas` = el periodo está en el trimestre revisado. */
export function tasasDelPeriodo(periodo: string): { tasas: Tasas; verificadas: boolean; nota: string } {
  const p = periodoLimpio(periodo) || TASAS_VERIFICADAS.hasta;
  const prima = desde(PRIMA_DESDE, p);
  const regimenes = { ONP: { aporte: 0.13, prima: 0, flujo: 0, mixta: 0, saldo: 0 } } as Record<Regimen, TasaRegimen>;
  for (const a of AFPS) regimenes[a] = { aporte: 0.1, prima, flujo: COMISIONES[a].flujo, mixta: 0, saldo: COMISIONES[a].saldo };
  const verificadas = p >= TASAS_VERIFICADAS.desde && p <= TASAS_VERIFICADAS.hasta;
  return {
    tasas: { regimenes, rma: desde(RMA_DESDE, p), essalud: 0.09, rmv: desde(RMV_DESDE, p), essaludBaseMinima: false },
    verificadas,
    nota: verificadas
      ? "Tasas de la SBS para el trimestre octubre–diciembre 2026 (aporte 10 %, prima de seguro 1.37 %, RMA S/ 12,732.70)."
      : "Tasas referenciales: este periodo está fuera del trimestre verificado (oct–dic 2026). Revise en la SBS las comisiones, la prima de seguro y la RMA, y corríjalas aquí si cambiaron.",
  };
}

const n = (v: unknown, min = 0, max = 1e9): number => {
  const x = typeof v === "number" ? v : Number(String(v ?? "").replace(/[^\d.,-]/g, "").replace(/,(?=\d{3}\b)/g, "").replace(",", "."));
  return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : 0;
};

/** Tasas recibidas del navegador: solo números dentro de rango (lo demás, la sugerida). */
export function limpiarTasas(v: any, periodo: string): Tasas {
  const base = tasasDelPeriodo(periodo).tasas;
  if (!v || typeof v !== "object") return base;
  const pct = (x: unknown, d: number) => (x == null || x === "" ? d : n(x, 0, 0.5));
  const regimenes = {} as Record<Regimen, TasaRegimen>;
  for (const r of REGIMENES) {
    const e = v.regimenes?.[r] ?? {};
    const b = base.regimenes[r];
    regimenes[r] = { aporte: pct(e.aporte, b.aporte), prima: pct(e.prima, b.prima), flujo: pct(e.flujo, b.flujo), mixta: pct(e.mixta, b.mixta), saldo: pct(e.saldo, b.saldo) };
  }
  return {
    regimenes,
    rma: v.rma == null || v.rma === "" ? base.rma : n(v.rma, 0, 1e6),
    essalud: pct(v.essalud, base.essalud),
    rmv: v.rmv == null || v.rmv === "" ? base.rmv : n(v.rmv, 0, 1e5),
    essaludBaseMinima: v.essaludBaseMinima === true,
  };
}

export function tasasIguales(a: Tasas, b: Tasas): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// ---- Trabajadores -------------------------------------------------------------

/** Tipos de documento del "Modelo de archivo para DECLARAR APORTES en AFPnet". */
export const TIPOS_DOC: { nombre: string; codigo: number }[] = [
  { nombre: "DNI", codigo: 0 },
  { nombre: "Carnet de Extranjería", codigo: 1 },
  { nombre: "Carnet Militar y Policial", codigo: 2 },
  { nombre: "Libreta Adolescente Trabajador", codigo: 3 },
  { nombre: "Pasaporte", codigo: 4 },
  { nombre: "Inexistente / Afilia", codigo: 5 },
  { nombre: "Permiso Temporal de Permanencia", codigo: 6 },
  { nombre: "Carné de Relaciones Exteriores", codigo: 7 },
  { nombre: "Cédula de Identidad de Extranjero", codigo: 8 },
  { nombre: "Carné Solicitante de Refugio", codigo: 9 },
  { nombre: "Carné de Permiso Temporal de Permanencia", codigo: 10 },
];
/** Excepción de aportar ("" = existe obligación de aportar). */
export const EXCEPCIONES: { codigo: string; nombre: string }[] = [
  { codigo: "", nombre: "Aporta (sin excepción)" },
  { codigo: "L", nombre: "L · Licencia sin goce de haber" },
  { codigo: "U", nombre: "U · Subsidio pagado por EsSalud" },
  { codigo: "J", nombre: "J · Pensionado por jubilación" },
  { codigo: "I", nombre: "I · Pensionado por invalidez" },
  { codigo: "P", nombre: "P · Aporte postergado (inicio de RL tras el cierre)" },
  { codigo: "O", nombre: "O · Otro motivo sin remuneración" },
];
export const TIPOS_TRABAJO: { codigo: string; nombre: string }[] = [
  { codigo: "N", nombre: "N · Dependiente normal" },
  { codigo: "C", nombre: "C · Construcción" },
  { codigo: "M", nombre: "M · Minería" },
  { codigo: "P", nombre: "P · Pesquero" },
];

export interface Trabajador {
  id: string;
  apPaterno: string;
  apMaterno: string;
  nombres: string;
  /** Código AFPnet del tipo de documento (0 = DNI). */
  tipoDoc: number;
  numDoc: string;
  /** Código Único del SPP (solo AFP). */
  cuspp: string;
  sueldo: number;
  asigFamiliar: boolean;
  /** Días trabajados (remunerados) del mes, de 30. */
  dias: number;
  /** Horas extras del mes con sobretasa de 25 % y de 35 %. */
  he25: number;
  he35: number;
  /** Otros ingresos afectos del mes (bonos, comisiones…). */
  otros: number;
  regimen: Regimen;
  comision: "Flujo" | "Mixta";
  /** Datos AFPnet: relación laboral vigente, inició / cesó en el mes. */
  rlVigente: "S" | "N";
  inicioRl: "S" | "N";
  ceseRl: "S" | "N";
  excepcion: string;
  tipoTrabajo: string;
  /** Dato que el Agente Documentos dedujo y falta confirmar (sale como observación hasta que se confirme). */
  porConfirmar?: string;
}

const texto = (v: unknown, max = 60) => String(v ?? "").replace(/[\u0000-\u001f\u007f|]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const sn = (v: unknown, def: "S" | "N"): "S" | "N" => { const s = String(v ?? "").trim().toUpperCase(); return s === "S" || s === "SI" || s === "SÍ" ? "S" : s === "N" || s === "NO" ? "N" : def; };

export function regimenDe(v: unknown): Regimen {
  const s = String(v ?? "").toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  if (/HABITAT/.test(s)) return "AFP Habitat";
  if (/INTEGRA/.test(s)) return "AFP Integra";
  if (/PROFUTURO/.test(s)) return "AFP Profuturo";
  if (/PRIMA/.test(s)) return "AFP Prima";
  return "ONP";
}

export function tipoDocDe(v: unknown): number {
  if (typeof v === "number" && TIPOS_DOC.some((t) => t.codigo === v)) return v;
  const s = String(v ?? "").trim();
  if (/^\d{1,2}$/.test(s) && TIPOS_DOC.some((t) => t.codigo === Number(s))) return Number(s);
  const k = s.toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  if (!k || k === "DNI") return 0;
  if (/EXTRANJER/.test(k) && /CARN/.test(k)) return 1;
  if (/MILITAR|POLICIAL/.test(k)) return 2;
  if (/ADOLESCENTE/.test(k)) return 3;
  if (/PASAPORTE/.test(k)) return 4;
  if (/PTP|PERMISO TEMPORAL/.test(k)) return /CARN/.test(k) ? 10 : 6;
  if (/RELACIONES/.test(k)) return 7;
  if (/CEDULA/.test(k)) return 8;
  if (/REFUGIO/.test(k)) return 9;
  return 0;
}

/** Trabajador recibido del navegador o de un Excel: campos conocidos, acotados y limpios. */
export function limpiarTrabajador(v: any, i = 0): Trabajador {
  const regimen = regimenDe(v?.regimen);
  const exc = String(v?.excepcion ?? "").trim().toUpperCase().slice(0, 1);
  const tt = String(v?.tipoTrabajo ?? "").trim().toUpperCase().slice(0, 1);
  return {
    id: texto(v?.id, 24).replace(/[^\w-]/g, "") || `t${i + 1}`,
    apPaterno: texto(v?.apPaterno), apMaterno: texto(v?.apMaterno), nombres: texto(v?.nombres),
    tipoDoc: tipoDocDe(v?.tipoDoc),
    numDoc: texto(v?.numDoc, 15).replace(/[^0-9A-Za-z]/g, ""),
    cuspp: texto(v?.cuspp, 12).replace(/[^0-9A-Za-z]/g, "").toUpperCase(),
    sueldo: n(v?.sueldo, 0, 1e6),
    asigFamiliar: v?.asigFamiliar === true || /^s[ií]$/i.test(String(v?.asigFamiliar ?? "").trim()),
    dias: v?.dias == null || v?.dias === "" ? 30 : Math.round(n(v.dias, 0, 30) * 100) / 100,
    he25: Math.round(n(v?.he25, 0, 300) * 100) / 100, he35: Math.round(n(v?.he35, 0, 300) * 100) / 100,
    otros: n(v?.otros, 0, 1e6),
    regimen,
    comision: /mixta/i.test(String(v?.comision ?? "")) ? "Mixta" : "Flujo",
    rlVigente: sn(v?.rlVigente, "S"), inicioRl: sn(v?.inicioRl, "N"), ceseRl: sn(v?.ceseRl, "N"),
    excepcion: EXCEPCIONES.some((e) => e.codigo === exc) ? exc : "",
    tipoTrabajo: TIPOS_TRABAJO.some((t) => t.codigo === tt) ? tt : "N",
    ...(texto(v?.porConfirmar, 200) ? { porConfirmar: texto(v?.porConfirmar, 200) } : {}),
  };
}

export const MAX_TRABAJADORES = 500;

export function limpiarTrabajadores(v: unknown): Trabajador[] {
  if (!Array.isArray(v)) return [];
  const vistos = new Set<string>();
  return v.slice(0, MAX_TRABAJADORES).map((t, i) => {
    const x = limpiarTrabajador(t, i);
    while (vistos.has(x.id)) x.id = `${x.id}x`;
    vistos.add(x.id);
    return x;
  });
}

export function trabajadorVacio(id: string): Trabajador {
  return limpiarTrabajador({ id, regimen: "ONP" });
}

// ---- Cálculo ------------------------------------------------------------------

/** Redondeo a 2 decimales como ROUND de Excel (mitad hacia arriba, sin el error binario de 1.005). */
export const r2 = (x: number): number => (x < 0 ? -r2(-x) : Math.round((x + 1e-9) * 100) / 100);

/** Horas de la jornada mensual (30 días × 8 horas): divisor del valor hora. */
export const HORAS_MES = 240;

export interface CalculoTrabajador {
  /** Fila con datos para calcular (sueldo y régimen); si no, todo en 0 y `vacio`. */
  vacio: boolean;
  /** Sueldo básico de los días trabajados (sueldo × días / 30). */
  basico: number;
  /** Importe de las horas extras (25 % y 35 %). */
  horasExtras: number;
  ingresos: number;
  asigFamiliar: number;
  aporte: number;
  prima: number;
  comision: number;
  descuento: number;
  neto: number;
  essalud: number;
  costo: number;
  tasaAporte: number;
  tasaPrima: number;
  tasaComision: number;
}

export function calcularTrabajador(t: Trabajador, tasas: Tasas): CalculoTrabajador {
  const tr = tasas.regimenes[t.regimen];
  const af = t.asigFamiliar ? r2(tasas.rmv * 0.1) : 0;
  const dias = t.dias ?? 30;
  const basico = dias >= 30 ? t.sueldo : r2((t.sueldo * dias) / 30);
  const valorHora = (t.sueldo + af) / HORAS_MES;
  const horasExtras = r2(valorHora * 1.25 * (t.he25 ?? 0) + valorHora * 1.35 * (t.he35 ?? 0));
  const ingresos = r2(basico + af + horasExtras + t.otros);
  const afp = t.regimen !== "ONP";
  const tasaComision = !afp ? 0 : t.comision === "Mixta" ? tr.mixta : tr.flujo;
  const aporte = r2(ingresos * tr.aporte);
  const prima = afp ? r2(Math.min(ingresos, tasas.rma) * tr.prima) : 0;
  const comision = r2(ingresos * tasaComision);
  const descuento = r2(aporte + prima + comision);
  const baseEs = tasas.essaludBaseMinima && ingresos > 0 ? Math.max(ingresos, tasas.rmv) : ingresos;
  const essalud = r2(baseEs * tasas.essalud);
  return {
    vacio: !(t.sueldo > 0 || t.otros > 0 || t.asigFamiliar),
    basico, horasExtras, ingresos, asigFamiliar: af, aporte, prima, comision, descuento, neto: r2(ingresos - descuento), essalud, costo: r2(ingresos + essalud),
    tasaAporte: tr.aporte, tasaPrima: afp ? tr.prima : 0, tasaComision,
  };
}

export interface FilaPlanilla { t: Trabajador; c: CalculoTrabajador; observaciones: string[] }

export interface ResumenAfp { afiliados: number; remuneracion: number; aporte: number; prima: number; comision: number; total: number }

export interface ResultadoPlanilla {
  filas: FilaPlanilla[];
  totales: { trabajadores: number; sueldo: number; basico: number; horasExtras: number; otros: number; ingresos: number; aporte: number; prima: number; comision: number; descuento: number; neto: number; essalud: number; costo: number };
  /** Una planilla por AFP (así se declara y paga en AFPnet) + el total. */
  afp: Record<Exclude<Regimen, "ONP">, ResumenAfp> & { total: ResumenAfp };
  onp: { afiliados: number; remuneracion: number; aporte: number };
  essalud: { trabajadores: number; ingresos: number; aporte: number };
  /** Filas del archivo de carga masiva de AFPnet. */
  afpnet: FilaAfpnet[];
  /** Lo que impide o pone en riesgo la carga (por trabajador y generales). */
  avisos: string[];
}

/** Fila del "Modelo de archivo para DECLARAR APORTES en AFPnet" (17 columnas, sin encabezado). */
export interface FilaAfpnet {
  secuencia: number;
  cuspp: string;
  tipoDoc: number;
  numDoc: string;
  apPaterno: string;
  apMaterno: string;
  nombres: string;
  rlVigente: "S" | "N";
  inicioRl: "S" | "N";
  ceseRl: "S" | "N";
  excepcion: string;
  remuneracion: number;
  /** Aportes voluntarios (con fin previsional, sin fin previsional, del empleador): no se manejan aquí = 0. */
  volConFin: number;
  volSinFin: number;
  volEmpleador: number;
  tipoTrabajo: string;
  /** "AFP": conviene dejarla en blanco (AFPnet la toma del CUSPP). */
  afp: string;
}

/** Texto para los archivos de carga: mayúsculas, sin tildes (la Ñ se conserva). */
export function textoCarga(s: string): string {
  return String(s ?? "")
    .toUpperCase()
    .replace(/Ñ/g, "\u0001")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/\u0001/g, "Ñ")
    .replace(/[^A-Z0-9Ñ' .-]/g, " ").replace(/\s+/g, " ").trim();
}

const nombreDe = (t: Trabajador) => [t.apPaterno, t.apMaterno, t.nombres].filter(Boolean).join(" ") || "(sin nombre)";

function observar(t: Trabajador, c: CalculoTrabajador, tasas: Tasas): string[] {
  const o: string[] = [];
  if (t.porConfirmar) o.push(`Por confirmar: ${t.porConfirmar}`);
  if (!t.apPaterno || !t.nombres) o.push("Falta apellido paterno o nombres");
  if (!t.numDoc) o.push("Falta el N° de documento");
  else if (t.tipoDoc === 0 && !/^\d{8}$/.test(t.numDoc)) o.push("El DNI debe tener 8 dígitos");
  if (t.regimen !== "ONP") {
    if (!t.cuspp) o.push("Falta el CUSPP (AFPnet lo exige)");
    else if (!/^[0-9]{6}[A-Z]{5}[0-9]$/.test(t.cuspp)) o.push("El CUSPP no tiene el formato de 12 caracteres (6 dígitos, 5 letras, 1 dígito)");
    if (t.excepcion && c.ingresos > 0) o.push(`Tiene excepción de aportar (${t.excepcion}) y remuneración mayor a 0: revise`);
    if (!t.excepcion && c.ingresos === 0) o.push("Sin remuneración y sin excepción de aportar: indique el motivo (L, U, O…)");
    if (c.ingresos > tasas.rma) o.push("Supera la RMA: la prima de seguro se calcula sobre el tope");
  }
  if (c.ingresos > 0 && c.ingresos < tasas.rmv && !t.excepcion && (t.dias ?? 30) >= 30) o.push(`Ingresos menores a la RMV (S/ ${tasas.rmv.toFixed(2)}): verifique jornada parcial o días trabajados`);
  return o;
}

export function calcularPlanilla(trabajadores: Trabajador[], tasas: Tasas): ResultadoPlanilla {
  const filas: FilaPlanilla[] = trabajadores.map((t) => { const c = calcularTrabajador(t, tasas); return { t, c, observaciones: observar(t, c, tasas) }; });
  const tot = { trabajadores: filas.length, sueldo: 0, basico: 0, horasExtras: 0, otros: 0, ingresos: 0, aporte: 0, prima: 0, comision: 0, descuento: 0, neto: 0, essalud: 0, costo: 0 };
  const vacio = (): ResumenAfp => ({ afiliados: 0, remuneracion: 0, aporte: 0, prima: 0, comision: 0, total: 0 });
  const afp = { total: vacio() } as ResultadoPlanilla["afp"];
  for (const a of AFPS) afp[a] = vacio();
  const onp = { afiliados: 0, remuneracion: 0, aporte: 0 };
  const afpnet: FilaAfpnet[] = [];
  const avisos: string[] = [];
  const docs = new Map<string, number>();
  for (const f of filas) {
    const { t, c } = f;
    tot.sueldo += t.sueldo; tot.basico += c.basico; tot.horasExtras += c.horasExtras; tot.otros += t.otros; tot.ingresos += c.ingresos; tot.aporte += c.aporte; tot.prima += c.prima;
    tot.comision += c.comision; tot.descuento += c.descuento; tot.neto += c.neto; tot.essalud += c.essalud; tot.costo += c.costo;
    if (t.numDoc) docs.set(`${t.tipoDoc}|${t.numDoc}`, (docs.get(`${t.tipoDoc}|${t.numDoc}`) ?? 0) + 1);
    if (t.regimen === "ONP") { onp.afiliados++; onp.remuneracion += c.ingresos; onp.aporte += c.aporte; continue; }
    for (const g of [afp[t.regimen], afp.total]) { g.afiliados++; g.remuneracion += c.ingresos; g.aporte += c.aporte; g.prima += c.prima; g.comision += c.comision; g.total += c.descuento; }
    afpnet.push({
      secuencia: afpnet.length + 1, cuspp: t.cuspp, tipoDoc: t.tipoDoc, numDoc: t.numDoc,
      apPaterno: textoCarga(t.apPaterno), apMaterno: textoCarga(t.apMaterno), nombres: textoCarga(t.nombres),
      rlVigente: t.rlVigente, inicioRl: t.inicioRl, ceseRl: t.ceseRl, excepcion: t.excepcion,
      remuneracion: c.ingresos, volConFin: 0, volSinFin: 0, volEmpleador: 0, tipoTrabajo: t.tipoTrabajo || "N", afp: "",
    });
  }
  for (const k of Object.keys(tot) as (keyof typeof tot)[]) if (k !== "trabajadores") tot[k] = r2(tot[k]);
  for (const g of [...AFPS.map((a) => afp[a]), afp.total]) { g.remuneracion = r2(g.remuneracion); g.aporte = r2(g.aporte); g.prima = r2(g.prima); g.comision = r2(g.comision); g.total = r2(g.total); }
  onp.remuneracion = r2(onp.remuneracion); onp.aporte = r2(onp.aporte);
  for (const f of filas) {
    if (f.t.numDoc && (docs.get(`${f.t.tipoDoc}|${f.t.numDoc}`) ?? 0) > 1) f.observaciones.push("Documento repetido en la planilla");
    for (const o of f.observaciones) avisos.push(`${nombreDe(f.t)}: ${o}`);
  }
  return { filas, totales: tot, afp, onp, essalud: { trabajadores: filas.length, ingresos: tot.ingresos, aporte: tot.essalud }, afpnet, avisos };
}

// ---- Vencimiento de AFPnet -----------------------------------------------------
// La planilla de aportes se declara y paga en AFPnet dentro de los 5 primeros
// días ÚTILES del mes siguiente al devengue. `VENCE_AFP` guarda las fechas
// publicadas por las AFP (cronograma 2026 para empleadores); si un devengue no
// está, se calcula el 5.º día útil (sin feriados móviles) y se marca referencial.

/** Devengue (AAAAMM) → último día para declarar y pagar en AFPnet (AAAA-MM-DD). */
export const VENCE_AFP: Record<string, string> = {
  "202601": "2026-02-06", "202602": "2026-03-06", "202603": "2026-04-09", "202604": "2026-05-08",
  "202605": "2026-06-05", "202606": "2026-07-07", "202607": "2026-08-10", "202608": "2026-09-07",
  "202609": "2026-10-07", "202610": "2026-11-06", "202611": "2026-12-07", "202612": "2027-01-08",
};

const FERIADOS_FIJOS = ["01-01", "05-01", "06-07", "06-29", "07-23", "07-28", "07-29", "08-06", "08-30", "10-08", "11-01", "12-08", "12-09", "12-25"];
const isoDe = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const deIso = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const esHabil = (d: Date) => d.getDay() !== 0 && d.getDay() !== 6 && !FERIADOS_FIJOS.includes(isoDe(d).slice(5));

export function vencimientoAfp(periodo: string): { fecha: string; oficial: boolean } | null {
  const p = periodoLimpio(periodo);
  if (!p) return null;
  if (VENCE_AFP[p]) return { fecha: VENCE_AFP[p], oficial: true };
  const d = new Date(Number(p.slice(0, 4)), Number(p.slice(4)), 1); // día 1 del mes siguiente
  for (let utiles = 0; ; d.setDate(d.getDate() + 1)) if (esHabil(d) && ++utiles === 5) break;
  return { fecha: isoDe(d), oficial: false };
}

export type EstadoVence = "en-plazo" | "urgente" | "vence-hoy" | "vencido";

export interface VenceAfp {
  periodo: string;
  fecha: string;
  oficial: boolean;
  /** Días calendario que faltan (0 = hoy; negativo = días de atraso). */
  dias: number;
  /** Días útiles que quedan contando hoy (0 si ya venció). */
  habiles: number;
  estado: EstadoVence;
}

/** Situación del vencimiento de AFPnet de un devengue (`hoy` AAAA-MM-DD, hora de Lima). */
export function estadoAfp(periodo: string, hoy: string): VenceAfp | null {
  const v = vencimientoAfp(periodo);
  if (!v) return null;
  const dias = Math.round((deIso(v.fecha).getTime() - deIso(hoy).getTime()) / 86400000);
  let habiles = 0;
  if (dias >= 0) for (let d = deIso(hoy); d <= deIso(v.fecha); d.setDate(d.getDate() + 1)) if (esHabil(d)) habiles++;
  const estado: EstadoVence = dias < 0 ? "vencido" : dias === 0 ? "vence-hoy" : dias <= 3 ? "urgente" : "en-plazo";
  return { periodo: periodoLimpio(periodo), fecha: v.fecha, oficial: v.oficial, dias, habiles, estado };
}

/** Devengue que toca declarar: el mes anterior a hoy; si ya venció hace más de un día, el mes en curso. */
export function devenguePorDeclarar(hoy: string): VenceAfp {
  const [y, m] = hoy.split("-").map(Number);
  const ant = new Date(y, m - 2, 1);
  const pAnt = `${ant.getFullYear()}${String(ant.getMonth() + 1).padStart(2, "0")}`;
  const a = estadoAfp(pAnt, hoy)!;
  return a.dias >= -1 ? a : estadoAfp(`${y}${String(m).padStart(2, "0")}`, hoy)!;
}

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "setiembre", "octubre", "noviembre", "diciembre"];
export const nombrePeriodo = (p: string) => { const s = periodoLimpio(p); return s ? `${MESES[Number(s.slice(4)) - 1]} ${s.slice(0, 4)}` : p; };
export const fechaCorta = (iso: string) => { const [y, m, d] = iso.split("-"); return `${d}/${m}/${y}`; };

/** Frase del vencimiento: "vence en 3 días (07/12/2026)". */
export function fraseVence(v: VenceAfp): string {
  const f = fechaCorta(v.fecha);
  if (v.estado === "vencido") return `venció el ${f} (hace ${-v.dias} día${v.dias === -1 ? "" : "s"})`;
  if (v.estado === "vence-hoy") return `vence HOY (${f})`;
  return `vence el ${f} (en ${v.dias} día${v.dias === 1 ? "" : "s"}, ${v.habiles} útil${v.habiles === 1 ? "" : "es"})`;
}

// ---- Lo que se guarda por empresa ---------------------------------------------

export interface PlanillaEmpresa {
  trabajadores: Trabajador[];
  /** Tasas corregidas a mano por devengue (AAAAMM); si no hay, las sugeridas. */
  tasas?: Record<string, Tasas>;
  /** Avisar el vencimiento de AFPnet de esta empresa (Telegram / correo del estudio). */
  avisoAfp?: boolean;
  at?: string;
}
