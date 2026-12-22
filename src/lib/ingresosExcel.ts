// Informe en Excel de "Ingresos contables (cuenta 70) vs Detalle SIRE". La ÚLTIMA hoja es la de los comprobantes
// que FALTAN REGISTRAR (pedido del dueño).
import ExcelJS from "exceljs";
import { PassThrough } from "stream";
import { ETIQUETA_ESTADO, MESES_ES, nombreTipo, type ConciliacionIngresos, type FilaIngreso } from "./ingresosPdf";
import type { ResultadoEmpresa } from "./ingresosAnalisis";

const AZUL = "FF102B4D";
const dmy = (f: string) => (/^\d{4}-\d{2}-\d{2}/.test(f) ? `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}` : f);
const per = (p: string) => (/^\d{6}$/.test(p) ? `${MESES_ES[Number(p.slice(4)) - 1] ?? p} ${p.slice(0, 4)}` : "");
/** Fecha y hora de Lima en que se guardó el Detalle SIRE ("" si no hay). */
export const fechaHora = (iso: string) => { if (!iso) return ""; try { return new Date(iso).toLocaleString("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }); } catch { return iso; } };
/** El Detalle SIRE guardado más antiguo de los meses usados (el análisis NO consulta SUNAT: usa lo guardado). */
export const sireMasAntiguo = (c: ConciliacionIngresos) => c.porMes.filter((m) => m.origen === "guardado" && m.guardado).map((m) => m.guardado).sort()[0] ?? "";
const SITUACION: Record<string, string> = { ok: "SIRE disponible", "sin-movimiento": "SIRE sin movimiento", falta: "FALTA EL SIRE", incompleto: "SIRE INCOMPLETO", ilegible: "SIRE ILEGIBLE" };

// El informe puede tener más de 100 mil filas (un PDF de mil hojas): se escribe POR FLUJO, fila a fila, para
// no cargar el libro entero en memoria.
type WS = ExcelJS.Worksheet;
const NUM = "#,##0.00";
function titulos(ws: WS, t: string[]) {
  const r = ws.addRow(t);
  r.eachCell((c) => { c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: AZUL } }; c.alignment = { vertical: "middle", wrapText: true }; });
  r.commit();
}

function hojaFilas(wb: ExcelJS.stream.xlsx.WorkbookWriter, nombre: string, filas: FilaIngreso[], vacio: string, color?: string) {
  const ws = wb.addWorksheet(nombre, { views: [{ state: "frozen", ySplit: 1 }], properties: color ? { tabColor: { argb: color } } : {} }) as unknown as WS;
  const cols: [string, number, boolean?][] = [["Estado", 24], ["Tipo", 15], ["Serie", 8], ["Número", 11], ["Documento contable", 19], ["Fecha contable", 13], ["Mes de registro", 15], ["Valor de venta contable", 16, true],
    ["Periodo SIRE", 16], ["Fecha SIRE", 12], ["RUC / doc. cliente", 15], ["Cliente (SIRE)", 38], ["Valor de venta SIRE", 16, true], ["IGV SIRE", 12, true], ["Total SIRE", 13, true], ["Diferencia", 12, true], ["Observación", 60], ["Asiento contable (Sub.-Comp.)", 18], ["N° con que figura en contabilidad", 18]];
  ws.columns = cols.map(([, width, n]) => (n ? { width, style: { numFmt: NUM } } : { width }));
  titulos(ws, cols.map(([t]) => t));
  if (!filas.length) { ws.addRow([vacio]).commit(); ws.commit(); return; }
  let bc = 0, bs = 0, ig = 0, to = 0, di = 0;
  for (const f of filas) {
    bc += f.baseContable ?? 0; bs += f.baseSire ?? 0; ig += f.igvSire ?? 0; to += f.totalSire ?? 0; di += f.diferencia ?? 0;
    ws.addRow([ETIQUETA_ESTADO[f.estado], nombreTipo(f.tipo), f.serie, Number(f.numero) || f.numero, f.documento, dmy(f.fechaContable), f.mesRegistro ? MESES_ES[f.mesRegistro - 1] ?? f.mesRegistro : "", f.baseContable,
      per(f.periodoSire), dmy(f.fechaSire), f.rucCliente, f.cliente, f.baseSire, f.igvSire, f.totalSire, f.diferencia, f.obs, f.asiento, f.numeroContable]).commit();
  }
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const t = ws.addRow(["TOTAL", "", "", filas.length, "", "", "", r2(bc), "", "", "", "", r2(bs), r2(ig), r2(to), r2(di)]);
  t.font = { bold: true }; t.commit();
  ws.commit();
}

/** Excel de UNA empresa: Resumen · Conciliación · Diferencias · Solo contabilidad · Sin SIRE · Otros movimientos · FALTAN REGISTRAR (última). */
export async function excelIngresos(e: ResultadoEmpresa): Promise<Buffer> {
  const c: ConciliacionIngresos = e.conc, r = c.resumen;
  const salida = new PassThrough(); const trozos: Buffer[] = [];
  salida.on("data", (d: Buffer) => trozos.push(d));
  const fin = new Promise<void>((ok, mal) => { salida.on("end", () => ok()); salida.on("error", mal); });
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: salida, useStyles: true, useSharedStrings: false });

  const ws = wb.addWorksheet("Resumen") as unknown as WS;
  ws.columns = [{ width: 34 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 14 }, { width: 12 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 16 }, { width: 16 }, { width: 46 }, { width: 26 }, { width: 16 }, { width: 16 }, { width: 20 }, { width: 14 }];
  const linea = (v: (string | number)[], estilo?: Partial<ExcelJS.Font>, numeros: number[] = []) => { const row = ws.addRow(v); if (estilo) row.font = estilo; for (const k of numeros) row.getCell(k).numFmt = NUM; row.commit(); };
  const ROJO = { bold: true, color: { argb: "FFB91C1C" } };
  linea([`Ingresos contables (cuenta 70) vs Detalle SIRE — ${e.empresa}`], { bold: true, size: 14 });
  linea([`${e.ruc ? `RUC ${e.ruc} · ` : ""}${c.titulo || `Año ${c.anio}`} · ${r.paginas ? `${r.paginas} página(s) leída(s) · ` : ""}cuenta(s) ${c.cuentas.join(", ") || "—"}`]);
  linea([r.lecturaCuadra ? "Lectura comprobada: lo leído coincide con cada «Total del Mes» del reporte." : "ATENCIÓN: la lectura NO coincide con todos los «Total del Mes» del reporte (ver avisos)."], { bold: true, color: { argb: r.lecturaCuadra ? "FF047857" : "FFB91C1C" } });
  linea([]);
  linea(["Comprobantes en contabilidad", r.comprobantesContable]); linea(["Valor de venta en contabilidad", r.baseContable], undefined, [2]);
  linea(["Comprobantes en el SIRE", r.comprobantesSire]); linea(["Valor de venta en el SIRE", r.baseSire], undefined, [2]);
  linea(["Conciliados", r.ok]); linea(["Con diferencia de monto", r.difMonto]); linea(["Registrados con otro número (verificar digitación)", r.numDistinto]); linea(["Solo en contabilidad", r.soloContable]); linea(["Sin SIRE del mes (no verificables)", r.sinSire]);
  linea(["FALTAN REGISTRAR (en el SIRE y no en contabilidad)", r.faltaRegistrar], ROJO);
  linea(["Valor de venta que falta registrar", r.baseFaltaRegistrar], ROJO, [2]);
  linea(["IGV de lo que falta registrar", r.igvFaltaRegistrar], undefined, [2]); linea(["Total de lo que falta registrar", r.totalFaltaRegistrar], undefined, [2]);
  if (r.otros) { linea(["Otros movimientos de la cuenta (no son comprobantes)", r.otros]); linea(["Importe de esos movimientos (Haber − Debe)", r.baseOtros], undefined, [2]); }
  linea([]);
  titulos(ws, ["Mes", "Comprob. contabilidad", "Valor venta de los comprobantes leídos", "Comprob. SIRE", "Valor venta SIRE", "Diferencia (total del mes − SIRE)", "Conciliados", "Dif. de monto", "Solo contabilidad", "Sin SIRE", "FALTAN REGISTRAR", "Valor venta por registrar", "Situación del SIRE", "SIRE guardado el (hora de Lima)", "Total del Mes · Debe (reporte)", "Total del Mes · Haber (reporte)", "Total del mes en el sistema contable (Haber − Debe)", "Con otro número (verificar)"]);
  const T = { nC: 0, bC: 0, nS: 0, bS: 0, dif: 0, ok: 0, dm: 0, sc: 0, ss: 0, fr: 0, bf: 0, debe: 0, haber: 0, neto: 0 };
  for (const m of c.porMes) {
    const hay = m.sire === "ok" || m.sire === "sin-movimiento";
    const row = ws.addRow([m.mes, m.nContable, m.baseContable, hay ? m.nSire : "", hay ? m.baseSire : "", m.difTotal ?? "", m.ok, m.difMonto, m.soloContable, m.sinSire, m.faltaRegistrar, m.baseFalta, `${SITUACION[m.sire] ?? m.sire}${m.nota ? ` · ${m.nota}` : ""}`, m.origen === "subido" ? "Subido en este envío" : fechaHora(m.guardado), m.debePdf ?? "", m.haberPdf ?? "", m.netoPdf ?? "", m.numDistinto]);
    for (const k of [3, 5, 6, 12, 15, 16, 17]) row.getCell(k).numFmt = NUM;
    if (!hay) row.getCell(13).font = ROJO;
    if (m.faltaRegistrar) row.getCell(11).font = ROJO;
    if (m.difTotal != null && Math.abs(m.difTotal) > 1) row.getCell(6).font = ROJO;
    row.commit();
    T.nC += m.nContable; T.bC += m.baseContable; T.ok += m.ok; T.dm += m.difMonto; T.sc += m.soloContable; T.ss += m.sinSire; T.fr += m.faltaRegistrar; T.bf += m.baseFalta;
    T.debe += m.debePdf ?? 0; T.haber += m.haberPdf ?? 0; T.neto += m.netoPdf ?? m.baseContable;
    if (hay) { T.nS += m.nSire; T.bS += m.baseSire; T.dif += m.difTotal ?? 0; }
  }
  const p2 = (n: number) => Math.round(n * 100) / 100;
  const tot = ws.addRow(["TOTAL", T.nC, p2(T.bC), T.nS, p2(T.bS), p2(T.dif), T.ok, T.dm, T.sc, T.ss, T.fr, p2(T.bf), "", "", p2(T.debe), p2(T.haber), p2(T.neto), c.resumen.numDistinto]);
  for (const k of [3, 5, 6, 12, 15, 16, 17]) tot.getCell(k).numFmt = NUM;
  tot.font = { bold: true }; tot.commit();
  if (c.avisos.length) { linea([]); linea(["Avisos"], { bold: true }); for (const a of c.avisos) linea([a]); }
  linea([]); linea(["Este análisis no consulta SUNAT: usa el Detalle SIRE guardado en la fecha que indica cada mes. Para actualizar un mes: Detalle SIRE → marcar «Refrescar» → Extraer, y volver a analizar."], { italic: true, color: { argb: "FF64748B" } });
  linea([`Archivos: ${e.archivos.join(" · ")}`.slice(0, 2000)]);
  linea(["El valor de venta es sin IGV. Notas de crédito en negativo. Se da por igual una diferencia de hasta S/ 0.10 por comprobante."], { italic: true, color: { argb: "FF64748B" } });
  ws.commit();

  const de = (...e2: FilaIngreso["estado"][]) => c.filas.filter((f) => e2.includes(f.estado));
  hojaFilas(wb, "Conciliación", c.filas, "Sin comprobantes.");
  hojaFilas(wb, "Diferencias de monto", de("dif-monto"), "Ningún comprobante con diferencia de monto.", "FFF59E0B");
  if (r.numDistinto) hojaFilas(wb, "Con otro número", de("num-distinto"), "", "FF7C3AED");
  hojaFilas(wb, "Solo contabilidad", de("solo-contable"), "Todo lo de contabilidad está en el SIRE.", "FF2563EB");
  if (r.sinSire) hojaFilas(wb, "Sin SIRE del mes", de("sin-sire"), "", "FF94A3B8");
  if (c.otros.length) {
    const wo = wb.addWorksheet("Otros movimientos", { views: [{ state: "frozen", ySplit: 1 }] }) as unknown as WS;
    wo.columns = [{ width: 9 }, { width: 12 }, { width: 6 }, { width: 8 }, { width: 12 }, { width: 50 }, { width: 14 }, { width: 20 }, { width: 12 }, { width: 13, style: { numFmt: NUM } }, { width: 13, style: { numFmt: NUM } }];
    titulos(wo, ["Cuenta", "Mes", "Sub.", "Comp.", "Fec. Reg.", "Glosa", "Anexo", "Documento", "Fec. Doc.", "Debe", "Haber"]);
    for (const m of c.otros) wo.addRow([m.cuenta, MESES_ES[m.mes - 1] ?? m.mes, m.sub, m.comp, dmy(m.fecReg), m.glosa, m.anexo, m.documento, dmy(m.fecDoc), m.debe || null, m.haber || null]).commit();
    wo.commit();
  }
  // SIEMPRE la última hoja: lo que está en el SIRE y no en contabilidad.
  hojaFilas(wb, "FALTAN REGISTRAR", de("falta-registrar"), "No falta registrar ningún comprobante: todo lo del SIRE está en contabilidad.", "FFDC2626");
  await wb.commit();
  await fin;
  return Buffer.concat(trozos);
}

function cabecera(ws: ExcelJS.Worksheet, tits: [string, number][], fila = 1) {
  ws.columns = tits.map(([, w]) => ({ width: w }));
  const r = ws.getRow(fila);
  tits.forEach(([t], i) => { const c = r.getCell(i + 1); c.value = t; c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: AZUL } }; c.alignment = { vertical: "middle", wrapText: true }; });
  ws.views = [{ state: "frozen", ySplit: fila }];
}

/** Resumen de varias empresas (va como 00-RESUMEN.xlsx en el ZIP). */
export async function excelResumenIngresos(empresas: ResultadoEmpresa[], avisos: string[], nombres?: Record<string, string>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Resumen");
  cabecera(ws, [["Empresa", 42], ["RUC", 14], ["Periodo del reporte", 26], ["Comprob. contabilidad", 14], ["Valor venta contabilidad", 17], ["Comprob. SIRE", 13], ["Valor venta SIRE", 17], ["Conciliados", 12], ["Dif. de monto", 12], ["Solo contabilidad", 13], ["Sin SIRE", 10], ["FALTAN REGISTRAR", 13], ["Valor venta por registrar", 17], ["Meses sin SIRE", 30], ["Lectura", 14], ["SIRE más antiguo guardado el", 22], ["Excel de la empresa", 46], ["Con otro número (verificar)", 14]]);
  for (const e of empresas) {
    const r = e.conc.resumen;
    const sin = e.conc.porMes.filter((m) => m.sire !== "ok" && m.sire !== "sin-movimiento").map((m) => m.mes.split(" ")[0]);
    const row = ws.addRow([e.empresa, e.ruc, e.conc.titulo || String(e.conc.anio), r.comprobantesContable, r.baseContable, r.comprobantesSire, r.baseSire, r.ok, r.difMonto, r.soloContable, r.sinSire, r.faltaRegistrar, r.baseFaltaRegistrar, sin.join(", "), r.lecturaCuadra ? "Comprobada" : "REVISAR", fechaHora(sireMasAntiguo(e.conc)), nombres?.[e.clave] ?? "", r.numDistinto]);
    for (const k of [5, 7, 13]) row.getCell(k).numFmt = "#,##0.00";
    if (r.faltaRegistrar) row.getCell(12).font = { bold: true, color: { argb: "FFB91C1C" } };
  }
  if (avisos.length) { ws.addRow([]); ws.addRow(["Avisos"]).font = { bold: true }; for (const a of avisos) ws.addRow([a]); }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
