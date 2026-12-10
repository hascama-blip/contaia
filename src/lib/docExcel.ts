// ============================================================
//  Lectura LIBRE de un Excel: cada hoja puede ser una cosa distinta
// ============================================================
// Los estudios arman un libro por mes con varias hojas (caso real: "CALCULO DE IMPUESTOS DE OCTUBRE
// 2026" = reportes del PLAME pegados, registro de compras y de ventas del SIRE, recibos de 4ta y su
// hoja de cálculo). Aquí se reconoce cada hoja por su contenido, no por su nombre:
//   · Reportes del PLAME (R01 ingresos · R03 bases · R04 aportes del trabajador): bloques con la
//     cabecera "Documento de Identidad | Apellido Paterno | Apellido Materno | Nombres | Sit." →
//     trabajadores con su ingreso, AFP/ONP y comisión.
//   · R12 "Rentas de Cuarta Categoría - Comprobantes de pago" → recibos por honorarios del periodo.
//   · Hoja con encabezado del SIRE ("CAR SUNAT" + "Serie del CDP") → detalle de ventas o de compras.
//   · Hoja de cálculo del estudio ("IMP. GENERAL A LAS VENTAS", "MONTO A PAGAR"…) → importes rotulados.

import ExcelJS from "exceljs";
import { deConceptos, tipoDocPlame, type DatoTrabajador } from "./plameLectura";
import type { ReciboEntrada } from "./plameHonorarios";

export type Celda = string | number | Date | null;

/** Valor "a la vista" de una celda (resultado de fórmula, texto enriquecido; en celdas combinadas, el de la principal). */
function valor(c: ExcelJS.Cell): Celda {
  const v: any = (c.isMerged && c.master ? c.master : c).value;
  if (v == null) return null;
  if (v instanceof Date || typeof v === "number") return v;
  if (typeof v === "object") {
    if ("result" in v) return v.result instanceof Date || typeof v.result === "number" ? v.result : v.result == null ? null : String(v.result);
    if (Array.isArray(v.richText)) return v.richText.map((x: any) => x.text).join("");
    if ("text" in v) return String(v.text);
    return null;
  }
  return String(v);
}
const texto = (v: Celda) => (v == null ? "" : v instanceof Date ? `${String(v.getUTCDate()).padStart(2, "0")}/${String(v.getUTCMonth() + 1).padStart(2, "0")}/${v.getUTCFullYear()}` : String(v)).trim();
const plano = (v: Celda) => texto(v).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ");
const numero = (v: Celda) => (typeof v === "number" ? v : Number(texto(v).replace(/,/g, "")) || 0);

export interface HojaMatriz { hoja: string; filas: Celda[][] }

const MAX_FILAS = 20000, MAX_COLS = 120;

export async function matricesDeExcel(buf: Buffer | ArrayBuffer): Promise<HojaMatriz[]> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as any);
  return wb.worksheets.slice(0, 40).map((ws) => {
    const filas: Celda[][] = [];
    const nf = Math.min(ws.rowCount, MAX_FILAS), nc = Math.min(ws.columnCount, MAX_COLS);
    for (let i = 1; i <= nf; i++) { const row = ws.getRow(i); const f: Celda[] = []; for (let j = 1; j <= nc; j++) f.push(valor(row.getCell(j))); filas.push(f); }
    return { hoja: ws.name, filas };
  });
}

/** Tabla con encabezado del SIRE dentro de una matriz (hoja de Excel o TXT separado por "|"). */
export function tablaSire(filas: Celda[][]): { columnas: string[]; filas: string[][] } | null {
  const i = filas.slice(0, 40).findIndex((r) => r.some((c) => plano(c).includes("serie del cdp")) && r.some((c) => plano(c).includes("car sunat")));
  if (i < 0) return null;
  let n = filas[i].length; while (n > 0 && !texto(filas[i][n - 1])) n--;
  const columnas = filas[i].slice(0, n).map(texto);
  const iCar = columnas.findIndex((c) => plano(c).includes("car sunat"));
  const datos = filas.slice(i + 1).filter((r) => texto(r[iCar]).length >= 10).map((r) => columnas.map((_, k) => { const v = r[k] ?? null; return typeof v === "number" ? String(Math.round(v * 1e6) / 1e6) : texto(v); }));
  return { columnas, filas: datos };
}

const periodoDe = (filas: Celda[][]): string => {
  for (const r of filas.slice(0, 15)) for (const c of r) { const m = /periodo\s*:?\s*(\d{2})\s*\/\s*(\d{4})/.exec(plano(c)); if (m) return `${m[2]}${m[1]}`; }
  return "";
};
const rucDe = (filas: Celda[][]): string => {
  for (const r of filas.slice(0, 15)) for (const c of r) { const m = /ruc\s*:?\s*((?:10|15|17|20)\d{9})/.exec(plano(c)); if (m) return m[1]; }
  return "";
};

/** Trabajadores de los reportes del PLAME pegados en una hoja (R01, R03, R04…). */
export function trabajadoresDeReportes(filas: Celda[][]): { datos: DatoTrabajador[]; periodo: string; ruc: string } | null {
  const periodo = periodoDe(filas), ruc = rucDe(filas);
  const porDoc = new Map<string, { base: DatoTrabajador; con: Map<string, number> }>();
  for (let r = 0; r < filas.length; r++) {
    for (let c = 2; c < filas[r].length; c++) {
      if (plano(filas[r][c]) !== "apellido paterno" || plano(filas[r][c + 1]) !== "apellido materno") continue;
      // Rótulo de cada columna de datos: lo que dicen las 2 filas de arriba y la de abajo.
      const fin = (() => { let k = c + 4; while (k < filas[r].length && plano(filas[r][k]) !== "documento de identidad") k++; return k; })();
      const rotulo = (k: number) => [filas[r - 1]?.[k], filas[r][k], filas[r + 1]?.[k]].map((x) => plano(x ?? null)).join(" ");
      for (let f = r + 1; f < Math.min(filas.length, r + 600); f++) {
        const tipo = texto(filas[f][c - 2]), doc = texto(filas[f][c - 1]);
        if (!/^\d{1,2}$/.test(tipo) || !/^[0-9A-Za-z]{6,15}$/.test(doc)) { if (f > r + 1 && !tipo && !doc) break; continue; }
        const x = porDoc.get(doc) ?? { base: { numDoc: doc, tipoDoc: tipoDocPlame(tipo), apPaterno: texto(filas[f][c]), apMaterno: texto(filas[f][c + 1]), nombres: texto(filas[f][c + 2]) }, con: new Map<string, number>() };
        if (/baja|sin vinculo/.test(plano(filas[f][c + 3]))) x.base.baja = true;
        for (let k = c + 4; k < fin; k++) {
          const rt = rotulo(k), v = numero(filas[f][k]);
          const poner = (cod: string) => { if (!x.con.has(cod)) x.con.set(cod, v); };
          if (/\bingresos\b/.test(rt) && /devengado/.test(rt) && !/total/.test(rt)) poner("0121");
          else if (/s\.?p\.?p\.? aporte obligatorio/.test(rt)) poner("0608");
          else if (/s\.?p\.?p\.? comision/.test(rt)) poner("0601");
          else if (/s\.?p\.?p\.? seguro/.test(rt)) poner("0606");
          else if (/s\.?n\.?p|19990|\bonp\b/.test(rt) && !/base/.test(rt)) poner("0607");
        }
        porDoc.set(doc, x);
      }
    }
  }
  if (!porDoc.size) return null;
  const datos = Array.from(porDoc.values()).map(({ base, con }) => {
    const d = { ...deConceptos(base.numDoc, con, periodo), ...base };
    return d;
  });
  return { datos, periodo, ruc };
}

/** R12 del PLAME: recibos por honorarios declarados (prestador, comprobante, fechas, monto, retención). */
export function recibosDeR12(filas: Celda[][]): { recibos: ReciboEntrada[]; periodo: string } | null {
  const r = filas.findIndex((f) => f.some((c) => plano(c) === "numero de serie") && f.some((c) => plano(c) === "numero de comprobante"));
  if (r < 0) return null;
  const col = (re: RegExp) => filas[r].findIndex((c) => re.test(plano(c)));
  const cSerie = col(/^numero de serie$/), cNum = col(/^numero de comprobante$/), cEmi = col(/fecha de emision/), cPago = col(/fecha de pago/), cMonto = col(/monto de comprobante/), cRet = col(/retencion renta/), cTipo = col(/tipo de comprobante/);
  const recibos: ReciboEntrada[] = [];
  for (let f = r + 1; f < Math.min(filas.length, r + 3000); f++) {
    const doc = texto(filas[f][1]), serie = texto(filas[f][cSerie]), n = texto(filas[f][cNum]);
    if (!/^\d{8,11}$/.test(doc) || !serie || !n) continue;
    recibos.push({
      fecha: texto(filas[f][cEmi]), td: /credito/.test(plano(filas[f][cTipo])) ? "NC" : "RH", nro: `${serie}-${n.replace(/^0+/, "") || "0"}`, estado: "NO ANULADO", nroDocEmisor: doc, nombre: texto(filas[f][2]),
      moneda: "SOLES", rentaBruta: numero(filas[f][cMonto]), impRenta: cRet >= 0 ? numero(filas[f][cRet]) : 0, pendiente: 0, fechaPago: cPago >= 0 ? texto(filas[f][cPago]) : "",
    });
  }
  return recibos.length ? { recibos, periodo: periodoDe(filas) } : null;
}

/** Hoja de cálculo de impuestos del estudio: importes rotulados (solo se informan, no se dan por declarados). */
export function calculoDelEstudio(filas: Celda[][]): { periodo: string; datos: Record<string, number> } | null {
  const todo = filas.slice(0, 80).map((r) => r.map(plano).join(" | ")).join("\n");
  if (!/imp\.? ?general a las ventas|monto a pagar/.test(todo) || !/saldo a favor|por pagar/.test(todo)) return null;
  const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "se[pt]+iembre", "octubre", "noviembre", "diciembre"];
  let periodo = "";
  const mp = new RegExp(`impuestos mes de\\s+(${MESES.join("|")})\\s+(20\\d{2})`).exec(todo);
  if (mp) periodo = `${mp[2]}${String(MESES.findIndex((m) => new RegExp(`^${m}$`).test(mp[1])) + 1).padStart(2, "0")}`;
  const datos: Record<string, number> = {};
  const ROTULOS: [RegExp, string][] = [
    [/^ventas$/, "IGV de ventas"], [/^compras$/, "IGV de compras"], [/compras no gravadas/, "Compras no gravadas"], [/saldo a favor del periodo anterior/, "Saldo a favor del periodo anterior"],
    [/retenciones del periodo/, "Retenciones del periodo"], [/saldo de retenciones/, "Saldo de retenciones anteriores"], [/percepciones/, "Percepciones"], [/por pagar o saldo a favor/, "IGV por pagar o saldo a favor"],
    [/^renta\b/, "Renta"], [/^essalud/, "EsSalud"], [/^onp|snp/, "ONP"], [/monto a pagar|total a pagar/, "Monto a pagar"],
  ];
  for (const r of filas.slice(0, 80)) {
    const rot = r.map(plano).find((x) => x && !/^[\d.,\- ]+$/.test(x)) ?? "";
    const par = ROTULOS.find(([re]) => re.test(rot));
    if (!par || par[1] in datos) continue;
    const nums = r.filter((x): x is number => typeof x === "number");
    // El importe es el último número de la fila (antes van la base y la tasa).
    if (nums.length) datos[par[1]] = Math.abs(Math.round(nums[nums.length - 1] * 100) / 100);
  }
  return Object.keys(datos).length ? { periodo, datos } : null;
}
