// Informe en Excel del cruce Registro de Compras (contabilidad) vs Detalle SIRE de compras.
// Formato pedido por el dueño (el de su «Cruce SIRE vs Ventas»): hoja «Resumen» (cuadro por mes con fórmulas,
// lo que no figura en el SIRE, cuadre con el total del registro y notas) + hoja «Faltan en contabilidad»
// (A. falta registrar · B. en contabilidad y no en el SIRE · C. diferencias de monto · D. con otro número)
// + hoja «Todos los comprobantes» con filtros.
import ExcelJS from "exceljs";
import { ETIQUETA_COMPRA, MESES_LARGO, TOLERANCIA_COMPRA, nombrePeriodo, nombreTipoCompra, type ConciliacionCompras, type FilaCompra } from "./comprasSire";
import { sireMasAntiguoCompras, type ResultadoCompras } from "./comprasSireAnalisis";

const AZUL = "FF1F3864", GRIS = "FF595959", LINEA = "FFD0D5DD", TOTAL = "FFE7EBF3", ROJO = "FFF8D7DA", AMARILLO = "FFFFF2CC", VIOLETA = "FFE9E3F5";
const NUM = "#,##0.00;[Red]-#,##0.00;0.00", FECHA = "dd/mm/yyyy";
const F = (o: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> => ({ name: "Arial", size: 10, ...o });
const borde: Partial<ExcelJS.Borders> = { bottom: { style: "thin", color: { argb: LINEA } } };
const fondo = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const fecha = (iso: string): Date | string => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))) : "");
const numero = (n: string): number | string => (/^\d{1,15}$/.test(n) ? Number(n) : n);
const L = (n: number) => { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const fechaHoraLima = (iso: string) => { try { return new Date(iso).toLocaleString("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }); } catch { return iso; } };
/** "enero a noviembre 2026" a partir de los periodos del cruce. */
function rango(c: ConciliacionCompras): string {
  const p = c.porMes.filter((m) => m.hayRegistro).map((m) => m.periodo);
  if (!p.length) return c.anio ? String(c.anio) : "";
  const a = p[0], b = p[p.length - 1], mes = (x: string) => (MESES_LARGO[Number(x.slice(4)) - 1] ?? "").toLowerCase();
  if (a === b) return `${mes(a)} ${a.slice(0, 4)}`;
  return a.slice(0, 4) === b.slice(0, 4) ? `${mes(a)} a ${mes(b)} ${a.slice(0, 4)}` : `${mes(a)} ${a.slice(0, 4)} a ${mes(b)} ${b.slice(0, 4)}`;
}

type Celda = { v: ExcelJS.CellValue; fmt?: string; al?: Partial<ExcelJS.Alignment>; font?: Partial<ExcelJS.Font>; fill?: string };
function fila(ws: ExcelJS.Worksheet, n: number, celdas: (Celda | null)[], base: { fill?: string; font?: Partial<ExcelJS.Font>; alto?: number } = {}) {
  const row = ws.getRow(n);
  celdas.forEach((c, i) => {
    if (!c) return;
    const cell = row.getCell(i + 1);
    cell.value = c.v; cell.font = c.font ?? base.font ?? F(); cell.border = borde;
    cell.alignment = { vertical: "top", ...(c.al ?? {}) };
    if (c.fmt) cell.numFmt = c.fmt;
    const f = c.fill ?? base.fill; if (f) cell.fill = fondo(f);
  });
  if (base.alto) row.height = base.alto;
}
function titulos(ws: ExcelJS.Worksheet, n: number, t: string[], alto = 32) {
  const row = ws.getRow(n);
  t.forEach((x, i) => { const c = row.getCell(i + 1); c.value = x; c.font = F({ bold: true, color: { argb: "FFFFFFFF" } }); c.fill = fondo(AZUL); c.alignment = { horizontal: "center", vertical: "middle", wrapText: true }; });
  row.height = alto;
}
const seccion = (ws: ExcelJS.Worksheet, n: number, t: string) => { const c = ws.getCell(n, 1); c.value = t; c.font = F({ bold: true, size: 11, color: { argb: AZUL } }); };
const txt = (v: ExcelJS.CellValue, extra: Partial<Celda> = {}): Celda => ({ v, al: { horizontal: "left", indent: 1 }, ...extra });
const imp = (v: ExcelJS.CellValue, extra: Partial<Celda> = {}): Celda => ({ v, fmt: NUM, ...extra });
const ent = (v: ExcelJS.CellValue, extra: Partial<Celda> = {}): Celda => ({ v, ...extra });
const f = (formula: string, result: number | string) => ({ formula, result });

/** Excel de UNA empresa, en el formato «Resumen + Faltan en contabilidad». */
export async function excelCompras(e: ResultadoCompras): Promise<Buffer> {
  const c = e.conc, r = c.resumen;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Radar Tributar IA"; wb.created = new Date();
  wb.calcProperties.fullCalcOnLoad = true; // Excel vuelve a calcular las fórmulas al abrir
  const de = (...x: FilaCompra["estado"][]) => c.filas.filter((q) => x.includes(q.estado));
  const faltan = de("falta-registrar"), soloC = de("solo-contable", "sin-sire"), difs = de("dif-monto"), otros = de("num-distinto");

  // ---------------- Resumen ----------------
  const ws = wb.addWorksheet("Resumen", { views: [{ showGridLines: false }], pageSetup: { fitToPage: true, fitToWidth: 1, fitToHeight: 0, orientation: "landscape" } });
  ws.columns = [12, 11, 11, 14, 14, 15, 15, 13, 14, 13, 34].map((width) => ({ width }));
  ws.getCell("A1").value = `Cruce SIRE compras contra registro de compras${c.anio ? ` ${c.anio}` : ""}`; ws.getCell("A1").font = F({ bold: true, size: 14, color: { argb: AZUL } });
  ws.getCell("A2").value = [e.empresa, e.ruc ? `RUC ${e.ruc}` : "", rango(c), "importe total del comprobante (con IGV), en soles"].filter(Boolean).join(" · "); ws.getCell("A2").font = F({ color: { argb: GRIS } });
  seccion(ws, 4, "1. Comprobantes de compra por mes");
  titulos(ws, 5, ["Mes", "Periodo", "Comprob. en SIRE", "Están en contabilidad", "Faltan en contabilidad", "Total SIRE", "Total contable", "Diferencia", "Total que falta", "IGV que falta", "Resultado"]);
  let n = 6; const ini = n;
  for (const m of c.porMes) {
    const hay = m.sire === "ok";
    const resultado = hay
      ? f(`IF(C${n}=0,"Sin comprobantes en el SIRE",IF(E${n}=0,IF(ABS(H${n})<0.005,"Completo","Completo, con diferencia de monto"),IF(E${n}=1,"Falta 1","Faltan "&E${n})))`, m.faltan === 0 ? (Math.abs(m.totalSire - m.totalContab) < 0.005 ? "Completo" : "Completo, con diferencia de monto") : m.faltan === 1 ? "Falta 1" : `Faltan ${m.faltan}`)
      : m.dudoso ? `SIRE sin movimiento y ${m.nRegistro} en el registro: volver a extraerlo` : m.sire === "sin-movimiento" ? "SIRE sin movimiento" : m.sire === "incompleto" ? "SIRE incompleto: volver a extraerlo" : m.sire === "ilegible" ? "SIRE ilegible: volver a extraerlo" : "Falta el Detalle SIRE";
    fila(ws, n, [txt(MESES_LARGO[Number(m.periodo.slice(4)) - 1] ?? m.mes, { al: { horizontal: "left" } }), txt(m.periodo), ent(m.nSire), ent(m.enContab), ent(m.faltan), imp(m.totalSire), imp(m.totalContab),
      imp(f(`F${n}-G${n}`, r2(m.totalSire - m.totalContab))), imp(m.totalFalta), imp(m.igvFalta), txt(resultado, hay || (m.sire === "sin-movimiento" && !m.dudoso) ? {} : { font: F({ bold: true, color: { argb: "FFB91C1C" } }) })]);
    n++;
  }
  if (c.anteriores.n) {
    fila(ws, n, [txt("Anteriores", { al: { horizontal: "left" } }), txt("—"), ent(c.anteriores.n), ent(c.anteriores.n), ent(0), imp(c.anteriores.totalSire), imp(c.anteriores.totalContab),
      imp(f(`F${n}-G${n}`, r2(c.anteriores.totalSire - c.anteriores.totalContab))), imp(0), imp(0), txt("Emitidos en meses anteriores y registrados en este periodo")]);
    n++;
  }
  const fin = n - 1, tot1 = n;
  const suma = (col: string, v: number) => f(`SUM(${col}${ini}:${col}${fin})`, v);
  const sum = (k: (m: ConciliacionCompras["porMes"][number]) => number) => r2(c.porMes.reduce((a, m) => a + k(m), 0));
  const B = { fill: TOTAL, font: F({ bold: true }) };
  fila(ws, tot1, [txt("Total", { al: { horizontal: "left" } }), ent(""), ent(suma("C", sum((m) => m.nSire) + c.anteriores.n)), ent(suma("D", sum((m) => m.enContab) + c.anteriores.n)), ent(suma("E", sum((m) => m.faltan))),
    imp(suma("F", r2(sum((m) => m.totalSire) + c.anteriores.totalSire))), imp(suma("G", r2(sum((m) => m.totalContab) + c.anteriores.totalContab))),
    imp(suma("H", r2(sum((m) => m.totalSire) + c.anteriores.totalSire - sum((m) => m.totalContab) - c.anteriores.totalContab))), imp(suma("I", sum((m) => m.totalFalta))), imp(suma("J", sum((m) => m.igvFalta))), ent("")], B);
  n += 2;

  seccion(ws, n, "2. Compras en contabilidad que no figuran en el SIRE"); n++;
  for (const [a, b, t, al] of [[1, 3, "Situación", "left"], [4, 5, "Tipo de documento", "left"], [6, 6, "Comprobantes", "center"], [7, 7, "Total", "center"]] as [number, number, string, "left" | "center"][]) {
    if (b > a) ws.mergeCells(n, a, n, b);
    const cell = ws.getCell(n, a); cell.value = t; cell.font = F({ bold: true, color: { argb: "FFFFFFFF" } }); cell.alignment = { horizontal: al, vertical: "middle", indent: al === "left" ? 1 : 0 };
    for (let k = a; k <= b; k++) ws.getCell(n, k).fill = fondo(AZUL);
  }
  ws.getRow(n).height = 20; n++;
  const ini2 = n;
  const une = (k2: number) => { ws.mergeCells(k2, 1, k2, 3); ws.mergeCells(k2, 4, k2, 5); }; // Situación y Tipo ocupan varias columnas: sin unir, el texto se corta
  if (!c.noEnSire.length) { fila(ws, n, [txt("Ninguna.", { al: { horizontal: "left" }, font: F({ italic: true, color: { argb: "FF7F7F7F" } }) }), ent(""), ent(""), txt(""), ent(""), ent(0), imp(0)]); une(n); n++; }
  for (const g of c.noEnSire) { fila(ws, n, [txt(g.situacion, { al: { horizontal: "left" } }), ent(""), ent(""), txt(g.tipo), ent(""), ent(g.n), imp(g.total)]); une(n); n++; }
  const tot2 = n;
  fila(ws, tot2, [txt("Total", { al: { horizontal: "left" } }), ent(""), ent(""), ent(""), ent(""), ent(f(`SUM(F${ini2}:F${tot2 - 1})`, c.noEnSire.reduce((a, g) => a + g.n, 0))), imp(f(`SUM(G${ini2}:G${tot2 - 1})`, r.totalNoSire))], B);
  une(tot2);
  n += 2;

  seccion(ws, n, "3. Cuadre con el total del Registro de Compras"); n++;
  const enSire = r2(sum((m) => m.totalContab) + c.anteriores.totalContab), totalReg = r.pieTotal ?? r.totalContable;
  const linea = (t: string, v: ExcelJS.CellValue, negrita = false, azul = false) => {
    fila(ws, n, [txt(t, { al: { horizontal: "left" }, font: F({ bold: negrita }) }), ent(""), ent(""), ent(""), ent(""), ent(""), imp(v, { font: F({ bold: negrita, ...(azul ? { color: { argb: "FF0000FF" } } : {}) }) })]); ws.mergeCells(n, 1, n, 6); n++;
  };
  const a1 = n; linea("Total contable de los comprobantes que están en el SIRE (cuadro 1)", f(`G${tot1}`, enSire));
  linea("Compras en contabilidad que no figuran en el SIRE (cuadro 2)", f(`G${tot2}`, r.totalNoSire));
  linea("Suma", f(`G${a1}+G${a1 + 1}`, r2(enSire + r.totalNoSire)), true);
  linea(r.pieTotal != null ? "Total del Registro de Compras (fila de totales de las hojas subidas)" : "Total del Registro de Compras (suma de los comprobantes leídos)", totalReg, false, true);
  linea("Diferencia", f(`ROUND(G${a1 + 2}-G${a1 + 3},2)`, r2(enSire + r.totalNoSire - totalReg)), true);
  n++;

  const cp = (k2: number) => `${k2.toLocaleString("es-PE")} comprobante${k2 === 1 ? "" : "s"}`;
  seccion(ws, n, "Notas"); n++;
  const notas: string[] = [
    `El cruce es por tipo, serie, número y RUC del proveedor, contra el SIRE de todos los meses a la vez. Importes con IGV; notas de crédito en negativo. Se aceptan diferencias de hasta S/ ${TOLERANCIA_COMPRA.toFixed(2)} por comprobante.`,
    r.faltaRegistrar ? `${r.faltaRegistrar === 1 ? "Falta" : "Faltan"} registrar ${cp(r.faltaRegistrar)} del SIRE por S/ ${r.totalFalta.toLocaleString("es-PE", { minimumFractionDigits: 2 })} (base S/ ${r.baseFalta.toLocaleString("es-PE", { minimumFractionDigits: 2 })}, IGV S/ ${r.igvFalta.toLocaleString("es-PE", { minimumFractionDigits: 2 })}). Detalle en la hoja «Faltan en contabilidad», sección A.` : "No falta registrar ningún comprobante del SIRE de los meses revisados.",
  ];
  if (soloC.length) notas.push(`${cp(soloC.length)} de contabilidad no ${soloC.length === 1 ? "figura" : "figuran"} en el SIRE (S/ ${r.totalNoSire.toLocaleString("es-PE", { minimumFractionDigits: 2 })})${r.sinSire ? `; de ellos, ${r.sinSire} no se pueden verificar porque falta el Detalle SIRE de su mes` : ""}. Sección B.`);
  if (difs.length) notas.push(`${cp(difs.length)} ${difs.length === 1 ? "está" : "están"} en los dos lados con importe distinto. Sección C.`);
  if (otros.length) notas.push(`${cp(otros.length)} ${otros.length === 1 ? "figura" : "figuran"} en contabilidad con otra serie o número que en el SIRE (mismo proveedor e importe): verificar la digitación. Sección D.`);
  notas.push(r.lecturaCuadra ? (r.pieTotal != null ? `Lectura comprobada: lo leído de ${r.hojas === 1 ? "la hoja" : `las ${r.hojas} hojas`} del registro coincide con su fila de totales.` : `Se leyeron ${r.hojas} hoja(s) del registro (no traen fila de totales para comprobar la lectura).`) : "ATENCIÓN: lo leído NO coincide con la fila de totales de alguna hoja del registro (ver los avisos).");
  const viejo = sireMasAntiguoCompras(c);
  if (viejo) notas.push(`El Detalle SIRE de algunos meses se guardó antes (el más antiguo, ${fechaHoraLima(viejo).slice(0, 10)}). Si hubo cambios en SUNAT después, no están en este cruce.`);
  for (const a of c.avisos) notas.push(a);
  for (const t of notas) {
    ws.mergeCells(n, 1, n, 11);
    const cell = ws.getCell(n, 1); cell.value = `• ${t}`; cell.font = F(); cell.alignment = { vertical: "top", wrapText: true };
    ws.getRow(n).height = 14 * Math.max(1, Math.ceil(t.length / 165)) + 1; n++;
  }

  // ---------------- Faltan en contabilidad ----------------
  const w2 = wb.addWorksheet("Faltan en contabilidad", { views: [{ showGridLines: false, state: "frozen", ySplit: 5 }], pageSetup: { fitToPage: true, fitToWidth: 1, fitToHeight: 0, orientation: "landscape" } });
  w2.columns = [15, 12, 18, 8, 12, 16, 48, 13, 13, 13, 60].map((width) => ({ width }));
  w2.getCell("A1").value = "Diferencias entre el SIRE y el registro de compras"; w2.getCell("A1").font = F({ bold: true, size: 14, color: { argb: AZUL } });
  w2.getCell("A2").value = "A = está en el SIRE y falta en contabilidad · B = está en contabilidad y no en el SIRE · C y D = está en los dos con algo distinto. Importes en soles; el asiento es el «Comp. Con» del registro."; w2.getCell("A2").font = F({ color: { argb: GRIS } });
  w2.getCell("A3").value = "RAZÓN SOCIAL:"; w2.getCell("A3").font = F({ bold: true, size: 11 }); w2.getCell("C3").value = e.empresa; w2.getCell("C3").font = F({ bold: true, size: 11 });
  w2.getCell("A4").value = "RUC:"; w2.getCell("A4").font = F({ bold: true, size: 11 }); w2.getCell("C4").value = e.ruc; w2.getCell("C4").font = F({ bold: true, size: 11 }); w2.getCell("C4").alignment = { horizontal: "left" };
  let k = 6;
  const vacio = (t: string) => { const cell = w2.getCell(k, 1); cell.value = t; cell.font = F({ italic: true, color: { argb: "FF7F7F7F" } }); k++; };
  const total = (cuantos: number, cols: string[], desde: number, valores: number[]) => {
    const g = w2.getCell(k, 7); g.value = `Total: ${cuantos} comprobante${cuantos === 1 ? "" : "s"}`; g.font = F({ bold: true }); g.fill = fondo(TOTAL); g.border = borde; g.alignment = { horizontal: "right" };
    cols.forEach((col, i) => { const cell = w2.getCell(`${col}${k}`); cell.value = f(`SUM(${col}${desde}:${col}${k - 1})`, valores[i]); cell.numFmt = NUM; cell.font = F({ bold: true }); cell.fill = fondo(TOTAL); cell.border = borde; });
    k++;
  };
  const comunes = (q: FilaCompra, primera: string, fec: string): Celda[] => [txt(primera, { al: { horizontal: "left" } }), { v: fecha(fec), fmt: FECHA }, txt(nombreTipoCompra(q.tipo)), txt(q.serie), { v: numero(q.numero), fmt: "0" }, txt(q.ruc || "Sin dato"), txt(q.proveedor || "Sin dato", { al: { horizontal: "left", indent: 1, wrapText: true } })];
  const coment = (t: string): Celda => ({ v: t, al: { wrapText: true } });
  const alto = (t: string) => (t.length > 62 ? 15 * Math.ceil(t.length / 62) : undefined);

  seccion(w2, k, "A. En el SIRE y no en contabilidad: falta registrar"); k++;
  titulos(w2, k, ["Periodo", "Fecha emisión", "Tipo", "Serie", "Número", "RUC proveedor", "Proveedor", "Base imponible", "IGV", "Total", "Comentario"]); k++;
  if (!faltan.length) vacio("Ninguno.");
  else {
    const d = k;
    for (const q of faltan) { fila(w2, k, [...comunes(q, nombrePeriodo(q.periodoSire), q.fechaSire), imp(q.baseSire), imp(q.igvSire), imp(q.totalSire), coment(q.obs)], { fill: ROJO, alto: alto(q.obs) }); k++; }
    total(faltan.length, ["H", "I", "J"], d, [r.baseFalta, r.igvFalta, r.totalFalta]);
  }
  k++;
  seccion(w2, k, "B. En contabilidad y no en el SIRE"); k++;
  titulos(w2, k, ["Mes del registro", "Fecha emisión", "Tipo", "Serie", "Número", "RUC proveedor", "Proveedor", "Total", "Asiento contable", "", "Comentario"]); w2.mergeCells(k, 9, k, 10); k++;
  if (!soloC.length) vacio("Ninguno.");
  else {
    const d = k;
    for (const q of soloC) { fila(w2, k, [...comunes(q, nombrePeriodo(q.periodoRegistro), q.fechaContable), imp(q.totalContable), txt(q.asiento), ent(""), coment(q.obs)], { fill: AMARILLO, alto: alto(q.obs) }); w2.mergeCells(k, 9, k, 10); k++; }
    total(soloC.length, ["H"], d, [r.totalNoSire]);
  }
  k++;
  seccion(w2, k, "C. Diferencias de monto (mismo comprobante, importe distinto)"); k++;
  titulos(w2, k, ["Periodo", "Fecha emisión", "Tipo", "Serie", "Número", "RUC proveedor", "Proveedor", "Total contable", "Total SIRE", "Diferencia", "Comentario"]); k++;
  if (!difs.length) vacio("Ninguna.");
  else {
    const d = k;
    for (const q of difs) { const t = `${q.asiento ? `Asiento ${q.asiento}. ` : ""}${q.obs}`; fila(w2, k, [...comunes(q, nombrePeriodo(q.periodoSire), q.fechaSire || q.fechaContable), imp(q.totalContable), imp(q.totalSire), imp(f(`H${k}-I${k}`, q.diferencia ?? 0)), coment(t)], { alto: alto(t) }); k++; }
    total(difs.length, ["H", "I", "J"], d, [r2(difs.reduce((a, q) => a + (q.totalContable ?? 0), 0)), r2(difs.reduce((a, q) => a + (q.totalSire ?? 0), 0)), r2(difs.reduce((a, q) => a + (q.diferencia ?? 0), 0))]);
  }
  k++;
  seccion(w2, k, "D. Registrados en contabilidad con otra serie o número (verificar)"); k++;
  titulos(w2, k, ["Periodo", "Fecha emisión", "Tipo", "Serie (SIRE)", "Número (SIRE)", "RUC proveedor", "Proveedor", "Total", "En contabilidad figura como", "", "Comentario"]); w2.mergeCells(k, 9, k, 10); k++;
  if (!otros.length) vacio("Ninguno.");
  else {
    const d = k;
    for (const q of otros) { const t = `${q.asiento ? `Asiento ${q.asiento}. ` : ""}${q.obs}`; fila(w2, k, [...comunes(q, nombrePeriodo(q.periodoSire), q.fechaSire), imp(q.totalSire), txt(q.numeroContable), ent(""), coment(t)], { fill: VIOLETA, alto: alto(t) }); w2.mergeCells(k, 9, k, 10); k++; }
    total(otros.length, ["H"], d, [r2(otros.reduce((a, q) => a + (q.totalSire ?? 0), 0))]);
  }

  // ---------------- Todos los comprobantes ----------------
  const w3 = wb.addWorksheet("Todos los comprobantes", { views: [{ state: "frozen", ySplit: 1, showGridLines: false }] });
  const cols: [string, number][] = [["Situación", 30], ["Periodo SIRE", 15], ["Mes del registro", 15], ["Fecha emisión", 12], ["Tipo", 18], ["Serie", 8], ["Número", 12], ["RUC proveedor", 14], ["Proveedor", 44],
    ["Base contable", 13], ["IGV contable", 12], ["Total contable", 13], ["Base SIRE", 13], ["IGV SIRE", 12], ["Total SIRE", 13], ["Diferencia", 12], ["Asiento contable", 14], ["Comprobante en contabilidad", 20], ["Comentario", 70]];
  w3.columns = cols.map(([, width]) => ({ width }));
  titulos(w3, 1, cols.map(([t]) => t));
  const color: Partial<Record<FilaCompra["estado"], string>> = { "falta-registrar": ROJO, "solo-contable": AMARILLO, "sin-sire": AMARILLO, "num-distinto": VIOLETA };
  let j = 2;
  for (const q of c.filas) {
    fila(w3, j, [txt(ETIQUETA_COMPRA[q.estado], { al: { horizontal: "left" } }), txt(q.periodoSire ? nombrePeriodo(q.periodoSire) : ""), txt(q.periodoRegistro ? nombrePeriodo(q.periodoRegistro) : ""), { v: fecha(q.fechaSire || q.fechaContable), fmt: FECHA },
      txt(nombreTipoCompra(q.tipo)), txt(q.serie), { v: numero(q.numero), fmt: "0" }, txt(q.ruc), txt(q.proveedor), imp(q.baseContable), imp(q.igvContable), imp(q.totalContable), imp(q.baseSire), imp(q.igvSire), imp(q.totalSire),
      imp(q.totalContable != null && q.totalSire != null ? q.diferencia : null), txt(q.asiento), txt(q.comprob), ent(q.obs)], { fill: color[q.estado] });
    j++;
  }
  if (c.filas.length) w3.autoFilter = { from: { row: 1, column: 1 }, to: { row: j - 1, column: cols.length } };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Resumen de varias empresas (va como 00-RESUMEN.xlsx en el ZIP). */
export async function excelResumenCompras(empresas: ResultadoCompras[], avisos: string[], nombres?: Record<string, string>): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Resumen", { views: [{ showGridLines: false, state: "frozen", ySplit: 4 }] });
  const cols: [string, number][] = [["Empresa", 42], ["RUC", 14], ["Periodo", 24], ["Comprob. en contabilidad", 14], ["Total contabilidad", 16], ["Comprob. en SIRE", 13], ["Total SIRE", 16], ["Conciliados", 12], ["Dif. de monto", 11],
    ["Con otro número", 11], ["Solo contabilidad", 12], ["Sin SIRE del mes", 11], ["FALTAN REGISTRAR", 12], ["Total por registrar", 16], ["IGV por registrar", 14], ["Meses sin SIRE", 28], ["Lectura", 13], ["SIRE más antiguo guardado el", 20], ["Archivo", 44]];
  ws.columns = cols.map(([, width]) => ({ width }));
  ws.getCell("A1").value = "Cruce SIRE compras contra registro de compras — resumen por empresa"; ws.getCell("A1").font = F({ bold: true, size: 14, color: { argb: AZUL } });
  ws.getCell("A2").value = "Importes en soles (total del comprobante, con IGV). Cada empresa tiene su Excel con el detalle."; ws.getCell("A2").font = F({ color: { argb: GRIS } });
  titulos(ws, 4, cols.map(([t]) => t));
  let n = 5;
  for (const e of empresas) {
    const r = e.conc.resumen, sin = e.conc.porMes.filter((m) => m.sire !== "ok" && m.sire !== "sin-movimiento").map((m) => m.mes.split(" ")[0]);
    const viejo = sireMasAntiguoCompras(e.conc);
    fila(ws, n, [txt(e.empresa, { al: { horizontal: "left" } }), txt(e.ruc), txt(rango(e.conc)), ent(r.comprobantesContable), imp(r.totalContable), ent(r.comprobantesSire), imp(r.totalSire), ent(r.ok), ent(r.difMonto), ent(r.numDistinto), ent(r.soloContable), ent(r.sinSire),
      ent(r.faltaRegistrar, r.faltaRegistrar ? { font: F({ bold: true, color: { argb: "FFB91C1C" } }) } : {}), imp(r.totalFalta), imp(r.igvFalta), txt(sin.join(", ")), txt(r.lecturaCuadra ? "Comprobada" : "REVISAR"), txt(viejo ? fechaHoraLima(viejo) : ""), txt(nombres?.[e.clave] ?? "")]);
    n++;
  }
  if (avisos.length) { n++; seccion(ws, n, "Avisos"); n++; for (const a of avisos) { ws.getCell(n, 1).value = `• ${a}`; ws.getCell(n, 1).font = F(); n++; } }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
