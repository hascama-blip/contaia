// ============================================================
//  Planilla · AFP / ONP — archivos Excel (exceljs)
// ============================================================
//  · excelAfpnet      → archivo de CARGA MASIVA de AFPnet ("Modelo de archivo para
//                       DECLARAR APORTES"): 17 columnas, SIN encabezado, solo AFP.
//  · excelPlanilla    → planilla calculada: Planilla · Resumen · AFPnet · Tasas.
//                       La hoja "Planilla" se puede volver a subir (leerPlanillaExcel).
//  · leerPlanillaExcel→ trabajadores desde el Excel del estudio (hoja "Planilla").
//  · leerDetalleRecibos → recibos por honorarios desde el "Detalle en Excel" del
//                       módulo de honorarios (hoja "Detalle" / "Reporte SUNAT").

import ExcelJS from "exceljs";
import {
  AFPS, REGIMENES, TIPOS_DOC, EXCEPCIONES, TIPOS_TRABAJO, limpiarTrabajador, nombrePeriodo, fechaCorta, fraseVence,
  type FilaAfpnet, type ResultadoPlanilla, type Tasas, type Trabajador, type VenceAfp, MAX_TRABAJADORES,
} from "./planilla";
import type { ReciboEntrada } from "./plameHonorarios";

const NUM = "#,##0.00";
const PCT = "0.00%";
const AZUL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1D4ED8" } };
const GRIS: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
const AMARILLO: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF9C3" } };
const BLANCO = { bold: true, color: { argb: "FFFFFFFF" } };

/** Archivo que se sube a AFPnet: sin encabezado, documento y CUSPP como texto. */
export async function excelAfpnet(filas: FilaAfpnet[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Hoja1");
  ws.columns = [8, 15, 8, 12, 16, 16, 22, 6, 6, 6, 6, 14, 10, 10, 10, 6, 6].map((width) => ({ width }));
  for (const f of filas) {
    const row = ws.addRow([
      f.secuencia, f.cuspp, f.tipoDoc, f.numDoc, f.apPaterno, f.apMaterno, f.nombres, f.rlVigente, f.inicioRl, f.ceseRl,
      f.excepcion || null, f.remuneracion, f.volConFin, f.volSinFin, f.volEmpleador, f.tipoTrabajo, f.afp || null,
    ]);
    row.getCell(2).numFmt = "@";
    row.getCell(4).numFmt = "@";
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export interface DatosPlanillaExcel {
  razonSocial: string;
  ruc: string;
  periodo: string;
  tasas: Tasas;
  resultado: ResultadoPlanilla;
  vence: VenceAfp | null;
  /** Vencimiento de PLAME (ONP + EsSalud) según el último dígito del RUC, si se conoce. */
  vencePlame?: { fecha: string; oficial: boolean } | null;
  notaTasas?: string;
}

// Encabezados de la hoja "Planilla": los mismos que reconoce `leerPlanillaExcel`.
const CAB_PLANILLA = [
  "N°", "Apellido paterno", "Apellido materno", "Nombres", "Tipo de documento", "N° de documento", "CUSPP (solo AFP)",
  "Sueldo básico (S/.)", "Asig. familiar (Sí/No)", "Días trabajados (de 30)", "Horas extras 25 %", "Horas extras 35 %", "Otros ingresos afectos (S/.)", "Régimen pensionario", "Tipo comisión (Flujo/Mixta)",
  "Relación laboral vigente (S/N)", "Inició RL en el mes (S/N)", "Cesó RL en el mes (S/N)", "Excepción de aportar (L/U/J/I/P/O)", "Tipo de trabajo (N/C/M/P)",
  "Básico del mes (S/.)", "Horas extras (S/.)", "Total ingresos afectos (S/.)", "Aporte obligatorio (S/.)", "Prima de seguro (S/.)", "Comisión AFP (S/.)", "Total descuento trabajador (S/.)",
  "Neto a pagar (S/.)", "EsSalud empleador (S/.)", "Costo total empleador (S/.)", "Observaciones",
];

export async function excelPlanilla(d: DatosPlanillaExcel): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Radar Tributario";
  const { resultado: r, tasas } = d;
  const tipoDoc = (c: number) => TIPOS_DOC.find((t) => t.codigo === c)?.nombre ?? "DNI";

  // ---------- Planilla ----------
  const ws = wb.addWorksheet("Planilla", { views: [{ state: "frozen", ySplit: 4, xSplit: 4 }] });
  ws.columns = [5, 18, 18, 24, 16, 14, 16, 13, 10, 10, 9, 9, 13, 15, 11, 10, 10, 10, 11, 10, 13, 12, 14, 13, 12, 12, 14, 13, 13, 14, 60].map((width) => ({ width }));
  const DINERO = [8, 13, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30];
  ws.addRow([`PLANILLA MENSUAL — ${d.razonSocial || "(empresa)"}${d.ruc ? ` · RUC ${d.ruc}` : ""}`]).font = { bold: true, size: 13, color: { argb: "FF1D4ED8" } };
  ws.addRow([`Devengue ${nombrePeriodo(d.periodo)} · descuentos AFP / ONP, EsSalud y datos para AFPnet. Las columnas amarillas son los datos; el resto se calcula.`]).font = { color: { argb: "FF64748B" } };
  ws.addRow([]);
  const cab = ws.addRow(CAB_PLANILLA);
  cab.font = BLANCO; cab.fill = AZUL; cab.alignment = { vertical: "middle", wrapText: true }; cab.height = 44;
  r.filas.forEach((f, i) => {
    const { t, c } = f;
    const afp = t.regimen !== "ONP";
    const row = ws.addRow([
      i + 1, t.apPaterno, t.apMaterno, t.nombres, tipoDoc(t.tipoDoc), t.numDoc, afp ? t.cuspp : "",
      t.sueldo, t.asigFamiliar ? "Sí" : "No", t.dias, t.he25, t.he35, t.otros, t.regimen, afp ? t.comision : "",
      afp ? t.rlVigente : "", afp ? t.inicioRl : "", afp ? t.ceseRl : "", afp ? t.excepcion : "", afp ? t.tipoTrabajo : "",
      c.basico, c.horasExtras, c.ingresos, c.aporte, c.prima, c.comision, c.descuento, c.neto, c.essalud, c.costo, f.observaciones.join(" · "),
    ]);
    row.getCell(6).numFmt = "@"; row.getCell(7).numFmt = "@";
    for (const k of DINERO) row.getCell(k).numFmt = NUM;
    for (let k = 2; k <= 20; k++) row.getCell(k).fill = AMARILLO;
    if (f.observaciones.length) row.getCell(31).font = { color: { argb: "FFB45309" } };
  });
  const T = r.totales;
  const tot = ws.addRow(["", "TOTALES", "", "", "", "", "", T.sueldo, "", "", "", "", T.otros, "", "", "", "", "", "", "", T.basico, T.horasExtras, T.ingresos, T.aporte, T.prima, T.comision, T.descuento, T.neto, T.essalud, T.costo]);
  tot.font = { bold: true }; tot.fill = GRIS;
  for (const k of DINERO) tot.getCell(k).numFmt = NUM;

  // ---------- Resumen ----------
  const rs = wb.addWorksheet("Resumen");
  rs.columns = [52, 16, 16, 16, 16, 16].map((width) => ({ width }));
  rs.addRow(["RESUMEN DE APORTES PREVISIONALES — AFPnet / ONP / EsSalud"]).font = { bold: true, size: 13, color: { argb: "FF1D4ED8" } };
  rs.addRow(["Compare el cuadro 1 con la 'Planilla de Declaración y Pago de Aportes Previsionales' que muestra AFPnet antes de pagar."]).font = { color: { argb: "FF64748B" } };
  rs.addRow([]);
  rs.addRow(["Nombre o razón social", d.razonSocial]);
  rs.addRow(["RUC", d.ruc]).getCell(2).numFmt = "@";
  rs.addRow(["Periodo de devengue", nombrePeriodo(d.periodo)]);
  if (d.vence) rs.addRow(["Vencimiento AFPnet (declaración y pago)", `${fechaCorta(d.vence.fecha)}${d.vence.oficial ? "" : " (referencial: 5.º día útil)"} — ${fraseVence(d.vence)}`]);
  if (d.vencePlame) rs.addRow(["Vencimiento PLAME (ONP y EsSalud, por último dígito del RUC)", `${fechaCorta(d.vencePlame.fecha)}${d.vencePlame.oficial ? "" : " (referencial)"}`]);
  rs.addRow([]);
  const sec = (t: string) => { const x = rs.addRow([t]); x.font = { bold: true, size: 12 }; return x; };
  const dinero = (row: ExcelJS.Row, desde = 2) => { for (let k = desde; k <= 6; k++) if (typeof row.getCell(k).value === "number") row.getCell(k).numFmt = NUM; return row; };

  sec("1. Sistema Privado de Pensiones — una planilla por AFP (se declara y paga en AFPnet)");
  const h = rs.addRow(["Concepto", ...AFPS, "TOTAL AFP"]); h.font = BLANCO; h.fill = AZUL;
  const porAfp = (k: "afiliados" | "remuneracion" | "aporte" | "prima" | "comision" | "total") => [...AFPS.map((a) => r.afp[a][k]), r.afp.total[k]];
  rs.addRow(["Nro. de afiliados declarados", ...porAfp("afiliados")]);
  dinero(rs.addRow(["Remuneración asegurable (S/.)", ...porAfp("remuneracion")]));
  dinero(rs.addRow(["Aporte obligatorio al fondo (S/.)", ...porAfp("aporte")]));
  dinero(rs.addRow(["Prima de seguro previsional (S/.)", ...porAfp("prima")]));
  dinero(rs.addRow(["Comisión AFP (S/.)", ...porAfp("comision")]));
  const ta = dinero(rs.addRow(["TOTAL A PAGAR A LA AFP, sin intereses moratorios (S/.)", ...porAfp("total")])); ta.font = { bold: true }; ta.fill = GRIS;
  rs.addRow(["Los aportes complementarios (trabajo de riesgo) y voluntarios no están en esta planilla. Los intereses moratorios los calcula AFPnet según la fecha de pago."]).font = { italic: true, color: { argb: "FF64748B" } };
  rs.addRow([]);

  sec("2. Sistema Nacional de Pensiones — ONP (se declara y paga en PLAME / SUNAT)");
  rs.addRow(["Nro. de afiliados ONP", r.onp.afiliados]);
  dinero(rs.addRow(["Remuneración afecta (S/.)", r.onp.remuneracion]));
  dinero(rs.addRow([`Aporte ONP ${(tasas.regimenes.ONP.aporte * 100).toFixed(0)} % retenido al trabajador (S/.)`, r.onp.aporte]));
  rs.addRow([]);

  sec("3. EsSalud — aporte del empleador (se declara y paga en PLAME / SUNAT)");
  rs.addRow(["Nro. de trabajadores en planilla", r.essalud.trabajadores]);
  dinero(rs.addRow(["Total ingresos afectos (S/.)", r.essalud.ingresos]));
  dinero(rs.addRow([`Aporte EsSalud ${(tasas.essalud * 100).toFixed(0)} % (S/.)`, r.essalud.aporte]));
  rs.addRow([]);

  sec("4. Totales de la planilla");
  dinero(rs.addRow(["Total ingresos afectos (S/.)", T.ingresos]));
  dinero(rs.addRow(["Total descuentos al trabajador: AFP + ONP (S/.)", T.descuento]));
  dinero(rs.addRow(["Total neto a pagar a los trabajadores (S/.)", T.neto]));
  dinero(rs.addRow(["Total EsSalud empleador (S/.)", T.essalud]));
  const ct = dinero(rs.addRow(["COSTO TOTAL DE LA PLANILLA (S/.)", T.costo])); ct.font = { bold: true }; ct.fill = GRIS;
  if (r.avisos.length) {
    rs.addRow([]);
    sec("5. Por revisar antes de cargar");
    for (const a of r.avisos) rs.addRow([a]).font = { color: { argb: "FFB45309" } };
  }

  // ---------- AFPnet (con encabezado, para revisar; el archivo de carga va aparte) ----------
  const an = wb.addWorksheet("AFPnet");
  an.columns = [10, 15, 10, 13, 18, 18, 24, 9, 9, 9, 10, 14, 12, 12, 12, 9, 8].map((width) => ({ width }));
  const ha = an.addRow(["Número de secuencia", "CUSPP", "Tipo de documento de identidad", "Número de documento de identidad", "Apellido paterno", "Apellido materno", "Nombres", "Relación Laboral", "Inicio de RL", "Cese de RL", "Excepción de Aportar", "Remuneración asegurable", "Aporte voluntario del afiliado con fin previsional", "Aporte voluntario del afiliado sin fin previsional", "Aporte voluntario del empleador", "Tipo de trabajo o Rubro", "AFP (conviene dejar en blanco)"]);
  ha.font = BLANCO; ha.fill = AZUL; ha.alignment = { wrapText: true, vertical: "middle" }; ha.height = 58;
  for (const f of r.afpnet) {
    const row = an.addRow([f.secuencia, f.cuspp, f.tipoDoc, f.numDoc, f.apPaterno, f.apMaterno, f.nombres, f.rlVigente, f.inicioRl, f.ceseRl, f.excepcion || null, f.remuneracion, f.volConFin, f.volSinFin, f.volEmpleador, f.tipoTrabajo, null]);
    row.getCell(2).numFmt = "@"; row.getCell(4).numFmt = "@";
  }
  an.addRow([]);
  an.addRow(["Esta hoja es para revisar. El archivo que se sube a AFPnet se descarga aparte (botón «Archivo para AFPnet»): mismas filas, sin encabezado."]).font = { italic: true, color: { argb: "FF64748B" } };

  // ---------- Tasas ----------
  const tz = wb.addWorksheet("Tasas");
  tz.columns = [44, 18, 16, 20, 22, 24].map((width) => ({ width }));
  tz.addRow([`TASAS USADAS — devengue ${nombrePeriodo(d.periodo)}`]).font = { bold: true, size: 13, color: { argb: "FF1D4ED8" } };
  if (d.notaTasas) tz.addRow([d.notaTasas]).font = { color: { argb: "FF64748B" } };
  tz.addRow([]);
  const ht = tz.addRow(["Régimen", "Aporte obligatorio", "Prima de seguro", "Comisión sobre flujo", "Comisión mixta (sobre flujo)", "Comisión anual sobre saldo (inf.)"]); ht.font = BLANCO; ht.fill = AZUL;
  for (const reg of REGIMENES) {
    const x = tasas.regimenes[reg];
    const row = tz.addRow([reg, x.aporte, x.prima, x.flujo, x.mixta, x.saldo]);
    for (let k = 2; k <= 6; k++) row.getCell(k).numFmt = PCT;
  }
  tz.addRow([]);
  tz.addRow(["Remuneración Máxima Asegurable — RMA (tope de la prima) S/.", tasas.rma]).getCell(2).numFmt = NUM;
  tz.addRow(["EsSalud — aporte del empleador", tasas.essalud]).getCell(2).numFmt = PCT;
  tz.addRow(["Remuneración Mínima Vital — RMV S/.", tasas.rmv]).getCell(2).numFmt = NUM;
  tz.addRow(["Asignación familiar (10 % de la RMV) S/.", Math.round(tasas.rmv * 10) / 100]).getCell(2).numFmt = NUM;
  tz.addRow(["¿Base mínima (RMV) para EsSalud?", tasas.essaludBaseMinima ? "Sí" : "No"]);
  tz.addRow([]);
  tz.addRow(["Códigos AFPnet"]).font = { bold: true };
  tz.addRow(["Tipo de documento", TIPOS_DOC.map((t) => `${t.codigo} = ${t.nombre}`).join(" · ")]);
  tz.addRow(["Excepción de aportar", EXCEPCIONES.filter((e) => e.codigo).map((e) => e.nombre).join(" · ")]);
  tz.addRow(["Tipo de trabajo", TIPOS_TRABAJO.map((t) => t.nombre).join(" · ")]);

  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---- Lectura -------------------------------------------------------------------

const plano = (s: unknown) => String(s ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();

/** Valor "a la vista" de una celda (resultado de la fórmula, texto enriquecido, hipervínculo…). */
function valor(c: ExcelJS.Cell): unknown {
  const v: any = c.value;
  if (v == null) return "";
  if (v instanceof Date) return v;
  if (typeof v === "object") {
    if ("result" in v) return v.result instanceof Date ? v.result : v.result ?? "";
    if (Array.isArray(v.richText)) return v.richText.map((x: any) => x.text).join("");
    if ("text" in v) return v.text;
    if ("error" in v) return "";
    return "";
  }
  return v;
}

async function abrir(buf: Buffer | ArrayBuffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as any);
  return wb;
}

/** Trabajadores desde el Excel de planilla del estudio (hoja con "Apellido paterno … Régimen pensionario"). */
export async function leerPlanillaExcel(buf: Buffer | ArrayBuffer): Promise<{ trabajadores: Trabajador[]; hoja: string; avisos: string[] }> {
  const wb = await abrir(buf);
  const avisos: string[] = [];
  for (const ws of wb.worksheets) {
    let filaCab = 0;
    const col: Record<string, number> = {};
    for (let i = 1; i <= Math.min(ws.rowCount, 25) && !filaCab; i++) {
      const row = ws.getRow(i);
      const cabs: [number, string][] = [];
      row.eachCell({ includeEmpty: false }, (c, j) => cabs.push([j, plano(valor(c))]));
      if (!cabs.some(([, t]) => t.includes("apellido paterno")) || !cabs.some(([, t]) => t.includes("regimen"))) continue;
      filaCab = i;
      const buscar = (k: string, ...claves: string[]) => { const x = cabs.find(([, t]) => claves.some((q) => t.startsWith(q) || t.includes(q))); if (x && !col[k]) col[k] = x[0]; };
      buscar("apPaterno", "apellido paterno"); buscar("apMaterno", "apellido materno"); buscar("nombres", "nombres");
      buscar("tipoDoc", "tipo de documento", "tipo doc"); buscar("numDoc", "n° de documento", "nro de documento", "numero de documento", "n° documento");
      buscar("cuspp", "cuspp"); buscar("sueldo", "sueldo"); buscar("asig", "asig"); buscar("otros", "otros ingresos");
      buscar("dias", "dias trabajados"); buscar("he25", "horas extras 25"); buscar("he35", "horas extras 35");
      buscar("regimen", "regimen"); buscar("comision", "tipo comision", "tipo de comision");
      buscar("rl", "relacion laboral"); buscar("inicio", "inicio rl", "inicio de rl"); buscar("cese", "ceso rl", "cese rl", "cese de rl");
      buscar("excepcion", "excepcion"); buscar("tipoTrabajo", "tipo de trabajo");
    }
    if (!filaCab) continue;
    const trabajadores: Trabajador[] = [];
    const leer = (row: ExcelJS.Row, k: string) => (col[k] ? valor(row.getCell(col[k])) : "");
    for (let i = filaCab + 1; i <= ws.rowCount && trabajadores.length < MAX_TRABAJADORES; i++) {
      const row = ws.getRow(i);
      const apP = String(leer(row, "apPaterno")).trim();
      const nom = String(leer(row, "nombres")).trim();
      const reg = String(leer(row, "regimen")).trim();
      if (/^totales?$/i.test(apP)) break;
      if (!apP && !nom) continue;
      if (/^ej\.?$/i.test(String(valor(row.getCell(1))).trim())) continue;
      const numDoc = leer(row, "numDoc");
      trabajadores.push(limpiarTrabajador({
        id: `t${trabajadores.length + 1}`, apPaterno: apP, apMaterno: leer(row, "apMaterno"), nombres: nom,
        tipoDoc: leer(row, "tipoDoc"), numDoc: typeof numDoc === "number" ? String(Math.round(numDoc)) : numDoc,
        cuspp: leer(row, "cuspp"), sueldo: leer(row, "sueldo"), asigFamiliar: String(leer(row, "asig")), otros: leer(row, "otros"),
        dias: leer(row, "dias"), he25: leer(row, "he25"), he35: leer(row, "he35"),
        regimen: reg, comision: leer(row, "comision"), rlVigente: leer(row, "rl"), inicioRl: leer(row, "inicio"), ceseRl: leer(row, "cese"),
        excepcion: leer(row, "excepcion"), tipoTrabajo: leer(row, "tipoTrabajo"),
      }));
      if (!reg) avisos.push(`${apP} ${nom}: sin régimen pensionario en el Excel; quedó como ONP, corríjalo.`);
    }
    if (trabajadores.length) return { trabajadores, hoja: ws.name, avisos };
  }
  return { trabajadores: [], hoja: "", avisos: ["No se encontró una hoja de planilla: debe tener los encabezados «Apellido paterno», «Nombres», «Sueldo básico» y «Régimen pensionario» (como la hoja «Planilla» que descarga este módulo)."] };
}

/** Recibos por honorarios desde el "Detalle en Excel" del módulo de honorarios (o la hoja "Reporte SUNAT"). */
export async function leerDetalleRecibos(buf: Buffer | ArrayBuffer): Promise<{ recibos: ReciboEntrada[]; hoja: string }> {
  const wb = await abrir(buf);
  const orden = [...wb.worksheets].sort((a, b) => Number(/reporte|detalle/i.test(b.name)) - Number(/reporte|detalle/i.test(a.name)));
  for (const ws of orden) {
    for (let i = 1; i <= Math.min(ws.rowCount, 15); i++) {
      const cabs: [number, string][] = [];
      ws.getRow(i).eachCell({ includeEmpty: false }, (c, j) => cabs.push([j, plano(valor(c))]));
      const de = (...q: string[]) => cabs.find(([, t]) => q.some((x) => t === x || t.startsWith(x)))?.[0] ?? 0;
      const cNro = de("serie-numero", "serie - numero", "nro. doc. emitido", "nro doc emitido");
      const cDoc = de("n° doc. emisor", "nro. doc. emisor", "n° doc emisor", "nro doc emisor", "numero doc. emisor");
      if (!cNro || !cDoc) continue;
      const c = {
        fecha: de("fecha emision", "fecha de emision"), td: de("tipo doc.", "tipo doc emitido", "tipo doc"), estado: de("estado"),
        tipoDocEmisor: de("tipo doc. emisor", "tipo de doc. emisor"), nombre: de("emisor", "apellidos y nombres"), moneda: de("moneda"),
        bruta: de("renta bruta"), ret: de("retencion", "impuesto a la renta"), pend: de("pendiente"), brutaS: de("renta bruta s/"), pago: de("fecha de pago", "fecha pago"),
      };
      // "Renta bruta" y "Renta bruta S/" empiezan igual: la primera es la que NO termina en "s/".
      const cBruta = cabs.find(([, t]) => t === "renta bruta")?.[0] ?? c.bruta;
      const cTd = cabs.find(([, t]) => t === "tipo doc." || t === "tipo doc" || t === "tipo doc. emitido")?.[0] ?? c.td;
      const recibos: ReciboEntrada[] = [];
      for (let k = i + 1; k <= ws.rowCount && recibos.length < 5000; k++) {
        const row = ws.getRow(k);
        const nro = String(valor(row.getCell(cNro))).trim();
        const doc = String(valor(row.getCell(cDoc))).replace(/\D/g, "");
        if (!nro || !doc) continue;
        const v = (j: number) => (j ? valor(row.getCell(j)) : "");
        const brutaS = v(c.brutaS);
        recibos.push({
          fecha: v(c.fecha) as any, td: String(v(cTd)), nro, estado: String(v(c.estado)), tipoDocEmisor: String(v(c.tipoDocEmisor)), nroDocEmisor: doc,
          nombre: String(v(c.nombre)), moneda: String(v(c.moneda)), rentaBruta: v(cBruta) as any, impRenta: v(c.ret) as any, pendiente: v(c.pend) as any,
          rentaBrutaSoles: typeof brutaS === "number" ? brutaS : null, fechaPago: v(c.pago) as any,
        });
      }
      if (recibos.length) return { recibos, hoja: ws.name };
    }
  }
  return { recibos: [], hoja: "" };
}

/** Trabajadores desde un archivo de carga de AFPnet (17 columnas; con o sin encabezado): nombres, documento, CUSPP y
 *  remuneración asegurable. El archivo no dice cuál AFP es. */
export async function leerAfpnetExcel(buf: Buffer | ArrayBuffer): Promise<import("./plameLectura").DatoTrabajador[]> {
  const wb = await abrir(buf);
  for (const ws of wb.worksheets) {
    const out: import("./plameLectura").DatoTrabajador[] = [];
    for (let i = 1; i <= Math.min(ws.rowCount, MAX_TRABAJADORES + 5); i++) {
      const row = ws.getRow(i);
      const cuspp = String(valor(row.getCell(2))).trim().toUpperCase();
      const doc = valor(row.getCell(4));
      const numDoc = (typeof doc === "number" ? String(Math.round(doc)) : String(doc)).trim();
      const rem = valor(row.getCell(12));
      if (!/^\d{6}[A-Z]{5}\d$/.test(cuspp) || !/^[0-9A-Za-z]{6,15}$/.test(numDoc) || typeof rem !== "number") continue;
      const tipo = Number(valor(row.getCell(3)));
      out.push({
        numDoc, tipoDoc: Number.isInteger(tipo) && tipo >= 0 && tipo <= 10 ? tipo : 0, cuspp,
        apPaterno: String(valor(row.getCell(5))).trim(), apMaterno: String(valor(row.getCell(6))).trim(), nombres: String(valor(row.getCell(7))).trim(),
        ...(rem > 0 ? { sueldo: rem } : {}), afpSinNombre: true, baja: String(valor(row.getCell(8))).trim().toUpperCase() === "N" ? true : undefined,
      });
    }
    if (out.length) return out;
  }
  return [];
}
