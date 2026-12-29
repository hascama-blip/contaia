// Informe en Excel de "Ingresos contables (cuenta 70) vs Detalle SIRE". La ÚLTIMA hoja es la de los comprobantes
// que FALTAN REGISTRAR (pedido del dueño).
import ExcelJS from "exceljs";
import { PassThrough } from "stream";
import { ETIQUETA_ESTADO, MESES_ES, nombreTipo, type ConciliacionIngresos, type FilaIngreso } from "./ingresosPdf";
import type { ResultadoEmpresa } from "./ingresosAnalisis";
import { desglosarDiferencias, recortarDesglose, type DesgloseMes } from "./ingresosDesglose";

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

/** Palabras que cambian entre el cruce de ventas y el de compras. */
const palabras = (compras: boolean) => (compras
  ? { valor: "Valor de compra", valorCorto: "Valor compra", otro: "proveedor", Otro: "Proveedor", titulo: "Compras y gastos contables (cuentas de gasto) vs Detalle SIRE de compras", cuenta: "las cuentas de gasto" }
  : { valor: "Valor de venta", valorCorto: "Valor venta", otro: "cliente", Otro: "Cliente", titulo: "Ingresos contables (cuenta 70) vs Detalle SIRE", cuenta: "la cuenta 70" });

/**
 * Desglose de la diferencia de cada mes, debajo del cuadro del Resumen (pedido del dueño: «desglósala e indica de dónde
 * sale»). El importe que explica cada renglón va en la MISMA columna que la «Diferencia» del cuadro (F) y cada mes cierra
 * con su suma, que es esa diferencia. Sirve para una hoja escrita por flujo o una hoja normal.
 */
export function escribirDesglose(ws: WS, desglose: DesgloseMes[], compras: boolean) {
  const GRIS = "FFE7EBF3", CELESTE = "FFDCE6F1", ROJO = "FFB91C1C";
  const F = (o: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> => ({ name: "Calibri", size: 11, ...o });
  const fila = (v: (string | number | null)[], hecho?: (r: ExcelJS.Row) => void) => { const r = ws.addRow(v); for (const k of [4, 5, 6]) r.getCell(k).numFmt = NUM; r.getCell(7).alignment = { horizontal: "center" }; hecho?.(r); r.commit(); };
  const pintar = (r: ExcelJS.Row, argb: string) => { for (let k = 1; k <= 8; k++) r.getCell(k).fill = { type: "pattern", pattern: "solid", fgColor: { argb } }; };
  const con = desglose.filter((m) => m.items.length);
  fila([]);
  fila(["Desglose de la diferencia de cada mes: de dónde sale"], (r) => { r.font = F({ bold: true, size: 12 }); });
  fila([`Diferencia = ${compras ? "comprobantes de contabilidad" : "total del mes en el sistema contable"} − SIRE (sin IGV). Importe positivo: contabilidad tiene más que el SIRE; negativo: el SIRE tiene más. Cada mes cierra con la suma, que es la diferencia del cuadro de arriba.`], (r) => { r.font = F({ italic: true, color: { argb: "FF64748B" } }); });
  if (!con.length) { fila(["Ningún mes tiene diferencia que explicar."]); return; }
  const sin = desglose.filter((m) => !m.items.length).map((m) => m.mes);
  if (sin.length) fila([`Sin diferencia: ${sin.join(", ")}.`]);
  for (const m of recortarDesglose(con, 500)) {
    fila([]);
    fila([`${m.mes} — diferencia del mes`, "", "", "", "", m.diferencia], (r) => { r.font = F({ bold: true }); pintar(r, CELESTE); });
    fila(["De dónde sale", "Comprobante", "Fecha", "Valor contab.", "Valor SIRE", "Explica (S/)", "Asiento", "Detalle"], (r) => { r.font = F({ bold: true }); pintar(r, GRIS); for (const k of [4, 5, 6]) r.getCell(k).alignment = { horizontal: "right" }; });
    for (const i of m.items) fila([i.concepto, i.comprobante || i.documento, dmy(i.fecha), i.contable, i.sire, i.importe, i.asiento, i.detalle], (r) => { if (Math.abs(i.importe) > 1) r.getCell(6).font = F({ color: { argb: ROJO } }); if (i.concepto.startsWith("Sin identificar")) r.font = F({ italic: true }); });
    fila([`Suma del desglose de ${m.mes}`, "", "", "", "", m.suma, "", Math.abs(m.suma - m.diferencia) < 0.005 ? "= diferencia del mes" : "NO coincide con la diferencia del mes"], (r) => { r.font = F({ bold: true }); r.getCell(6).border = { top: { style: "thin" } }; });
  }
}

function hojaFilas(wb: ExcelJS.stream.xlsx.WorkbookWriter, nombre: string, filas: FilaIngreso[], vacio: string, color?: string, compras = false) {
  const W = palabras(compras);
  const ws = wb.addWorksheet(nombre, { views: [{ state: "frozen", ySplit: 1 }], properties: color ? { tabColor: { argb: color } } : {} }) as unknown as WS;
  const cols: [string, number, boolean?][] = [["Estado", 24], ["Tipo", 15], ["Serie", 8], ["Número", 11], ["Documento contable", 19], ["Fecha contable", 13], ["Mes de registro", 15], [`${W.valor} contable`, 16, true],
    ["Periodo SIRE", 16], ["Fecha SIRE", 12], [`RUC / doc. ${W.otro}`, 15], [`${W.Otro} (SIRE)`, 38], [`${W.valor} SIRE`, 16, true], ["IGV SIRE", 12, true], ["Total SIRE", 13, true], ["Diferencia", 12, true], ["Observación", 60], ["Asiento contable (Sub.-Comp.)", 18], ["N° con que figura en contabilidad", 18]];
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
  const compras = e.libro === "compras", W = palabras(compras);
  const salida = new PassThrough(); const trozos: Buffer[] = [];
  salida.on("data", (d: Buffer) => trozos.push(d));
  const fin = new Promise<void>((ok, mal) => { salida.on("end", () => ok()); salida.on("error", mal); });
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: salida, useStyles: true, useSharedStrings: false });

  const ws = wb.addWorksheet("Resumen") as unknown as WS;
  ws.columns = [{ width: 48 }, { width: 28 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 14 }, { width: 12 }, { width: 14 }, { width: 14 }, { width: 14 }, { width: 16 }, { width: 16 }, { width: 46 }, { width: 26 }, { width: 16 }, { width: 16 }, { width: 20 }, { width: 14 }];
  const linea = (v: (string | number)[], estilo?: Partial<ExcelJS.Font>, numeros: number[] = []) => { const row = ws.addRow(v); if (estilo) row.font = estilo; for (const k of numeros) row.getCell(k).numFmt = NUM; row.commit(); };
  const ROJO = { bold: true, color: { argb: "FFB91C1C" } };
  linea([`${W.titulo} — ${e.empresa}`], { bold: true, size: 14 });
  linea([`${e.ruc ? `RUC ${e.ruc} · ` : ""}${c.titulo || `Año ${c.anio}`} · ${r.paginas ? `${r.paginas} página(s) leída(s) · ` : ""}cuenta(s) ${c.cuentas.join(", ") || "—"}`]);
  linea([r.lecturaCuadra ? "Lectura comprobada: lo leído coincide con cada «Total del Mes» del reporte." : "ATENCIÓN: la lectura NO coincide con todos los «Total del Mes» del reporte (ver avisos)."], { bold: true, color: { argb: r.lecturaCuadra ? "FF047857" : "FFB91C1C" } });
  linea([]);
  linea(["Comprobantes en contabilidad", r.comprobantesContable]); linea([`${W.valor} en contabilidad (comprobantes)`, r.baseContable], undefined, [2]);
  linea(["Comprobantes en el SIRE", r.comprobantesSire]); linea([`${W.valor} en el SIRE`, r.baseSire], undefined, [2]);
  linea(["Conciliados", r.ok]); linea(["Con diferencia de monto", r.difMonto]); linea(["Registrados con otro número (verificar digitación)", r.numDistinto]); linea(["Solo en contabilidad", r.soloContable]); linea(["Sin SIRE del mes (no verificables)", r.sinSire]);
  linea(["FALTAN REGISTRAR (en el SIRE y no en contabilidad)", r.faltaRegistrar], ROJO);
  linea([`${W.valor} que falta registrar`, r.baseFaltaRegistrar], ROJO, [2]);
  linea(["IGV de lo que falta registrar", r.igvFaltaRegistrar], undefined, [2]); linea(["Total de lo que falta registrar", r.totalFaltaRegistrar], undefined, [2]);
  if (r.otros) {
    linea([compras ? "Otros movimientos (no son comprobantes del Registro de Compras)" : "Otros movimientos de la cuenta (no son comprobantes)", r.otros]); linea([`Importe de esos movimientos (${compras ? "Debe − Haber" : "Haber − Debe"})`, r.baseOtros], undefined, [2]);
    for (const g of c.otrosGrupos) linea([`   · ${g.grupo}`, g.n, g.importe], { color: { argb: "FF475569" } }, [3]);
  }
  linea([]);
  titulos(ws, ["Mes", "Comprob. contabilidad", `${W.valorCorto} de los comprobantes leídos`, "Comprob. SIRE", `${W.valorCorto} SIRE`, compras ? "Diferencia (comprobantes − SIRE)" : "Diferencia (total del mes − SIRE)", "Conciliados", "Dif. de monto", "Solo contabilidad", "Sin SIRE", "FALTAN REGISTRAR", `${W.valorCorto} por registrar`, "Situación del SIRE", "SIRE guardado el (hora de Lima)", "Total del Mes · Debe (reporte)", "Total del Mes · Haber (reporte)", compras ? "Total del mes en el sistema contable (Debe − Haber; incluye honorarios y bancos)" : "Total del mes en el sistema contable (Haber − Debe)", "Con otro número (verificar)"]);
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
  escribirDesglose(ws, desglosarDiferencias(c), compras);
  if (c.avisos.length) { linea([]); linea(["Avisos"], { bold: true }); for (const a of c.avisos) linea([a]); }
  linea([]); linea(["Este análisis no consulta SUNAT: usa el Detalle SIRE guardado en la fecha que indica cada mes. Para actualizar un mes: Detalle SIRE → marcar «Refrescar» → Extraer, y volver a analizar."], { italic: true, color: { argb: "FF64748B" } });
  linea([`Archivos: ${e.archivos.join(" · ")}`.slice(0, 2000)]);
  linea([compras ? "El cruce es por factura (tipo, serie y número), fecha y monto. El valor de compra es sin IGV (si el gasto se registró con el IGV, se compara con el total). Notas de crédito en negativo. Se da por igual una diferencia de hasta S/ 0.10 por comprobante. Solo se ven las cuentas que trae el reporte: una compra llevada a un activo o a existencias no aparece aquí."
    : "El valor de venta del SIRE es la suma de sus columnas de valor (BI Gravada, Dscto BI, exonerado, inafecto y exportación), sin IGV ni otros tributos: lo mismo que muestra SUNAT. Notas de crédito en negativo. Se da por igual una diferencia de hasta S/ 0.10 por comprobante."], { italic: true, color: { argb: "FF64748B" } });
  ws.commit();

  const de = (...e2: FilaIngreso["estado"][]) => c.filas.filter((f) => e2.includes(f.estado));
  hojaFilas(wb, "Conciliación", c.filas, "Sin comprobantes.", undefined, compras);
  hojaFilas(wb, "Diferencias de monto", de("dif-monto"), "Ningún comprobante con diferencia de monto.", "FFF59E0B", compras);
  if (r.numDistinto) hojaFilas(wb, "Con otro número", de("num-distinto"), "", "FF7C3AED", compras);
  hojaFilas(wb, "Solo contabilidad", de("solo-contable"), "Todo lo de contabilidad está en el SIRE.", "FF2563EB", compras);
  if (r.sinSire) hojaFilas(wb, "Sin SIRE del mes", de("sin-sire"), "", "FF94A3B8", compras);
  if (c.otros.length) {
    const wo = wb.addWorksheet("Otros movimientos", { views: [{ state: "frozen", ySplit: 1 }] }) as unknown as WS;
    wo.columns = [{ width: 9 }, { width: 12 }, { width: 6 }, { width: 8 }, { width: 12 }, { width: 50 }, { width: 14 }, { width: 20 }, { width: 12 }, { width: 13, style: { numFmt: NUM } }, { width: 13, style: { numFmt: NUM } }];
    titulos(wo, ["Cuenta", "Mes", "Sub.", "Comp.", "Fec. Reg.", "Glosa", "Anexo", "Documento", "Fec. Doc.", "Debe", "Haber"]);
    for (const m of c.otros) wo.addRow([m.cuenta, MESES_ES[m.mes - 1] ?? m.mes, m.sub, m.comp, dmy(m.fecReg), m.glosa, m.anexo, m.documento, dmy(m.fecDoc), m.debe || null, m.haber || null]).commit();
    wo.commit();
  }
  // SIEMPRE la última hoja: lo que está en el SIRE y no en contabilidad.
  hojaFilas(wb, "FALTAN REGISTRAR", de("falta-registrar"), "No falta registrar ningún comprobante: todo lo del SIRE está en contabilidad.", "FFDC2626", compras);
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
  cabecera(ws, [["Empresa", 42], ["Libro", 10], ["RUC", 14], ["Periodo del reporte", 26], ["Comprob. contabilidad", 14], ["Valor (sin IGV) contabilidad", 17], ["Comprob. SIRE", 13], ["Valor (sin IGV) SIRE", 17], ["Conciliados", 12], ["Dif. de monto", 12], ["Solo contabilidad", 13], ["Sin SIRE", 10], ["FALTAN REGISTRAR", 13], ["Valor venta por registrar", 17], ["Meses sin SIRE", 30], ["Lectura", 14], ["SIRE más antiguo guardado el", 22], ["Excel de la empresa", 46], ["Con otro número (verificar)", 14]]);
  for (const e of empresas) {
    const r = e.conc.resumen;
    const sin = e.conc.porMes.filter((m) => m.sire !== "ok" && m.sire !== "sin-movimiento").map((m) => m.mes.split(" ")[0]);
    const row = ws.addRow([e.empresa, e.libro === "compras" ? "Compras" : "Ventas", e.ruc, e.conc.titulo || String(e.conc.anio), r.comprobantesContable, r.baseContable, r.comprobantesSire, r.baseSire, r.ok, r.difMonto, r.soloContable, r.sinSire, r.faltaRegistrar, r.baseFaltaRegistrar, sin.join(", "), r.lecturaCuadra ? "Comprobada" : "REVISAR", fechaHora(sireMasAntiguo(e.conc)), nombres?.[e.clave] ?? "", r.numDistinto]);
    for (const k of [6, 8, 14]) row.getCell(k).numFmt = "#,##0.00";
    if (r.faltaRegistrar) row.getCell(13).font = { bold: true, color: { argb: "FFB91C1C" } };
  }
  if (avisos.length) { ws.addRow([]); ws.addRow(["Avisos"]).font = { bold: true }; for (const a of avisos) ws.addRow([a]); }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
