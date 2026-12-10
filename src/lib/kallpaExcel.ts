// Kallpa Green Manager · Agente 4: borrador del PDT 621 en Excel (exceljs).
import ExcelJS from "exceljs";
import type { EstadoKallpa } from "./kallpa";
import { mesDe, periodoAnterior } from "./kallpa";

const NUM = "#,##0.00";
const VERDE: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF166534" } };
const CLARO: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF0FDF4" } };
const fecha = (iso?: string | null) => { if (!iso) return ""; const [y, m, d] = iso.slice(0, 10).split("-"); return `${d}/${m}/${y}`; };

/** Hojas: "PDT 621" (casilla · concepto · monto), "Cómo pagar" y "Fuentes". */
export async function excelPdt621(e: EstadoKallpa, hoy: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Kallpa Green Manager · Radar Tributario";
  const mes = mesDe(e.periodo);

  const ws = wb.addWorksheet("PDT 621");
  ws.columns = [10, 12, 64, 18, 44].map((width) => ({ width }));
  ws.addRow([`BORRADOR DEL PDT 621 — ${e.empresa.razonSocial} · RUC ${e.empresa.ruc}`]).font = { bold: true, size: 13, color: { argb: "FF166534" } };
  ws.addRow([`Periodo ${mes} · generado el ${fecha(hoy)} · base del cálculo: ${e.proyeccion.base === "detalle" ? "Detalle SIRE" : "resumen del SIRE"}`]).font = { color: { argb: "FF64748B" } };
  ws.addRow(["Es un borrador para llenar el formulario: verifique cada casilla contra el SIRE y sus registros antes de presentar."]).font = { italic: true, color: { argb: "FF64748B" } };
  ws.addRow([]);
  const cab = ws.addRow(["Sección", "Casilla", "Concepto", "Monto (S/)", "Nota"]);
  cab.font = { bold: true, color: { argb: "FFFFFFFF" } }; cab.fill = VERDE;
  for (const f of e.pdt.filas) {
    const esTasa = f.casilla.startsWith("380");
    const row = ws.addRow([f.seccion, f.casilla, f.concepto, esTasa ? `${f.monto}%` : f.monto, f.nota ?? ""]);
    if (!esTasa) row.getCell(4).numFmt = NUM;
    row.getCell(4).alignment = { horizontal: "right" };
    if (f.seccion === "Total" || f.casilla === "189" || f.casilla === "307") { row.font = { bold: true }; row.fill = CLARO; }
  }
  if (e.pdt.cierre) { ws.addRow([]); ws.addRow(["", "", `Vencimiento de la declaración: ${fecha(e.pdt.cierre.vence)}${e.pdt.cierre.oficial ? "" : " (referencial)"} · RUC termina en ${e.pdt.cierre.ultimoDigito}`]).font = { bold: true }; }

  const cp = wb.addWorksheet("Cómo pagar");
  cp.columns = [46, 22].map((width) => ({ width }));
  cp.addRow([`CÓMO PAGAR — ${mes}`]).font = { bold: true, size: 13, color: { argb: "FF166534" } };
  cp.addRow([e.proyeccion.consejo.titulo]).font = { bold: true };
  cp.addRow([]);
  const r = e.proyeccion.resultado;
  const dinero = (k: string, v: number | null) => { const row = cp.addRow([k, v ?? "no informado"]); if (typeof v === "number") row.getCell(2).numFmt = NUM; };
  if (r) { dinero("IGV a pagar", r.igvAPagar); dinero("Renta a pagar (pago a cuenta)", r.rentaAPagar); dinero("TOTAL A PAGAR", r.totalAPagar); }
  dinero("Saldo en la cuenta de detracciones (Banco de la Nación)", e.proyeccion.saldoBn);
  if (r) { dinero("Falta cubrir con fondos propios", e.proyeccion.consejo.falta); dinero("Saldo a favor de IGV para el mes siguiente", r.saldoFavorSiguiente); }
  cp.addRow([]);
  for (const p of e.proyeccion.consejo.puntos) { const row = cp.addRow([`• ${p}`]); row.getCell(1).alignment = { wrapText: true, vertical: "top" }; }
  cp.getColumn(1).width = 110;

  const fu = wb.addWorksheet("Fuentes");
  fu.columns = [44, 70].map((width) => ({ width }));
  fu.addRow(["DE DÓNDE SALE CADA DATO"]).font = { bold: true, size: 13, color: { argb: "FF166534" } };
  const f = e.proyeccion.fuentes;
  fu.addRow(["SIRE del mes (resumen)", f.resumen ? `extraído el ${fecha(f.resumen.at)}` : "no extraído"]);
  fu.addRow(["Detalle SIRE de ventas", f.detalleVentas ? `${f.detalleVentas.comprobantes} comprobantes · ${fecha(f.detalleVentas.at)}` : "no extraído"]);
  fu.addRow(["Detalle SIRE de compras", f.detalleCompras ? `${f.detalleCompras.comprobantes} comprobantes · ${fecha(f.detalleCompras.at)}` : "no extraído"]);
  const c = e.proyeccion.creditos;
  fu.addRow([`PDT 621 de ${mesDe(periodoAnterior(e.periodo))} (créditos que arrastra)`, c ? (c.hay ? `${c.detalle.join(" · ")}${e.proyeccion.creditosAplicados ? " — aplicados" : " — AÚN NO aplicados a la proyección"}` : "recibido: no deja saldo a favor ni percepciones") : "no recibido"]);
  fu.addRow(["Saldo de detracciones (BN)", e.proyeccion.saldoBn == null ? "no informado" : "informado a mano en Kallpa Green Manager"]);
  fu.eachRow((row) => { row.getCell(2).alignment = { wrapText: true, vertical: "top" }; });

  return Buffer.from(await wb.xlsx.writeBuffer());
}
