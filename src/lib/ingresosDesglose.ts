// Desglose de la DIFERENCIA de cada mes del cuadro «contabilidad vs SIRE» (pedido del dueño: «esa diferencia desglósala e
// indica de dónde sale»). Puro: trabaja sobre el resultado de `conciliarIngresos`.
//
// Diferencia del mes = total del mes en el sistema contable − valor (sin IGV) del SIRE de ese mes. Sale de:
//   · comprobantes con diferencia de monto (están en los dos lados, el mismo mes, con otro importe);
//   · comprobantes solo en contabilidad (suman en contabilidad y no en el SIRE);
//   · comprobantes registrados en un mes y declarados en el SIRE de OTRO mes (suman en un mes y restan en el otro);
//   · comprobantes que faltan registrar (restan: están en el SIRE y no en contabilidad);
//   · movimientos de la cuenta que no son comprobantes (ventas: van en el «Total del Mes» del reporte);
//   · céntimos de redondeo de los comprobantes conciliados (hasta S/ 0.10 por comprobante se da por igual).
// Lo que no se logra atribuir queda en «Sin identificar», de modo que el desglose SIEMPRE suma la diferencia del cuadro.
import { MESES_ES, TOLERANCIA_INGRESO, nombreTipo, type ConciliacionIngresos, type FilaIngreso } from "./ingresosPdf";

const r2 = (n: number) => Math.round(n * 100) / 100;

export interface ItemDesglose {
  /** De dónde sale (p. ej. «Solo en contabilidad (no está en el SIRE)»). */
  concepto: string;
  /** «Factura F001-232922» ("" en los renglones de resumen). */
  comprobante: string;
  documento: string; asiento: string; fecha: string;
  contable: number | null; sire: number | null;
  /** Lo que ese renglón explica de la diferencia del mes (con signo). */
  importe: number;
  detalle: string;
}
export interface DesgloseMes {
  periodo: string; mes: string;
  /** La diferencia del cuadro por mes (total del mes − SIRE). */
  diferencia: number;
  items: ItemDesglose[];
  /** Suma de los renglones: siempre igual a `diferencia`. */
  suma: number;
}

const mesDe = (periodo: string) => (/^\d{6}$/.test(periodo) ? `${MESES_ES[Number(periodo.slice(4)) - 1] ?? periodo}${""}` : periodo);
// Orden en que se listan los conceptos dentro del mes.
const ORDEN = ["Diferencia de monto", "Con otro número", "Gasto con el IGV", "Solo en contabilidad", "Sin SIRE", "Registrado en este mes", "En el SIRE de este mes", "Falta registrar", "Otro movimiento", "Céntimos", "Sin identificar"];
const orden = (c: string) => { const i = ORDEN.findIndex((o) => c.startsWith(o)); return i < 0 ? ORDEN.length : i; };

export function desglosarDiferencias(c: Pick<ConciliacionIngresos, "libro" | "anio" | "filas" | "porMes" | "otros">): DesgloseMes[] {
  const compras = c.libro === "compras";
  const per = (m: number) => `${c.anio}${String(m).padStart(2, "0")}`;
  const meses = new Map<string, { items: ItemDesglose[]; redN: number; red: number }>();
  const de = (p: string) => { let x = meses.get(p); if (!x) { x = { items: [], redN: 0, red: 0 }; meses.set(p, x); } return x; };
  const item = (f: FilaIngreso, concepto: string, importe: number, contable: number | null, sire: number | null, detalle: string): ItemDesglose => ({
    concepto, comprobante: `${nombreTipo(f.tipo)} ${f.serie}-${f.numero}`, documento: f.documento, asiento: f.asiento, fecha: f.fechaContable || f.fechaSire, contable, sire, importe: r2(importe), detalle,
  });

  for (const f of c.filas) {
    const pc = f.mesRegistro && f.baseContable != null ? per(f.mesRegistro) : "";
    const ps = f.baseSire != null && f.periodoSire ? f.periodoSire : "";
    // Compras con el IGV cargado al gasto: se concilió contra el total, pero el SIRE del mes suma el valor sin IGV.
    const conIgv = compras && f.estado === "ok" && /incluye el IGV/.test(f.obs);
    const vS = ps ? (conIgv ? r2((f.totalSire ?? 0) - (f.igvSire ?? 0)) : f.baseSire ?? 0) : 0;
    const vC = f.baseContable ?? 0;
    if (pc && ps && pc === ps) {
      const d = r2(vC - vS);
      if (!conIgv && (f.estado === "ok" || (f.estado === "num-distinto" && Math.abs(d) <= TOLERANCIA_INGRESO))) { if (d) { const m = de(pc); m.redN++; m.red += d; } continue; }
      if (!d) continue;
      de(pc).items.push(item(f, conIgv ? "Gasto con el IGV incluido (el SIRE va sin IGV)" : f.estado === "num-distinto" ? "Con otro número y otro monto" : "Diferencia de monto", d, vC, vS, f.obs));
      continue;
    }
    if (pc) de(pc).items.push(item(f, ps ? `Registrado en este mes; en el SIRE de ${mesDe(ps)}` : f.estado === "sin-sire" ? "Sin SIRE del mes (no verificable)" : "Solo en contabilidad (no está en el SIRE)", vC, vC, ps ? vS : null,
      ps ? `Suma en contabilidad de este mes y en el SIRE de ${mesDe(ps)}.` : f.obs));
    if (ps) de(ps).items.push(item(f, pc ? `En el SIRE de este mes; registrado en ${mesDe(pc)}` : "Falta registrar (está en el SIRE y no en contabilidad)", -vS, pc ? vC : null, vS,
      pc ? `Suma en el SIRE de este mes y en contabilidad de ${mesDe(pc)}.` : f.obs));
  }

  const out: DesgloseMes[] = [];
  for (const m of c.porMes) {
    if (m.difTotal == null) continue; // sin SIRE de ese mes no hay diferencia que explicar
    const x = de(m.periodo);
    const items = [...x.items];
    // Ventas: el «Total del Mes» del reporte incluye los movimientos que no son comprobantes.
    if (!compras && m.netoPdf != null) for (const o of c.otros) {
      if (per(o.mes) !== m.periodo) continue;
      const imp = r2(o.haber - o.debe);
      items.push({ concepto: "Otro movimiento de la cuenta (no es comprobante)", comprobante: "", documento: o.documento, asiento: o.sub || o.comp ? `${o.sub}-${o.comp}` : "", fecha: o.fecDoc || o.fecReg, contable: imp, sire: null, importe: imp, detalle: o.glosa });
    }
    if (x.redN && r2(x.red)) items.push({ concepto: `Céntimos de redondeo en ${x.redN} comprobante(s) conciliado(s)`, comprobante: "", documento: "", asiento: "", fecha: "", contable: null, sire: null, importe: r2(x.red), detalle: "Hasta S/ 0.10 por comprobante se da por igual." });
    const resto = r2(m.difTotal - r2(items.reduce((a, i) => a + i.importe, 0)));
    if (Math.abs(resto) >= 0.005) items.push({ concepto: "Sin identificar", comprobante: "", documento: "", asiento: "", fecha: "", contable: null, sire: null, importe: resto,
      detalle: "No se pudo atribuir a un comprobante: revisar si el «Total del Mes» del reporte coincide con lo leído, un comprobante con líneas en dos meses o uno repetido en el SIRE." });
    items.sort((a, b) => orden(a.concepto) - orden(b.concepto) || Math.abs(b.importe) - Math.abs(a.importe));
    out.push({ periodo: m.periodo, mes: m.mes, diferencia: m.difTotal, items, suma: r2(items.reduce((a, i) => a + i.importe, 0)) });
  }
  return out;
}

/** Para la pantalla o un Excel con tope: deja a lo más `max` renglones por mes y junta el resto en uno, sin cambiar la suma. */
export function recortarDesglose(d: DesgloseMes[], max: number): DesgloseMes[] {
  return d.map((m) => {
    if (m.items.length <= max) return m;
    const resto = m.items.slice(max);
    return { ...m, items: [...m.items.slice(0, max), { concepto: `… y ${resto.length} renglón(es) más (ver la hoja «Conciliación»)`, comprobante: "", documento: "", asiento: "", fecha: "", contable: null, sire: null, importe: r2(resto.reduce((a, i) => a + i.importe, 0)), detalle: "" }] };
  });
}
