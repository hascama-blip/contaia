// Ingresos contables vs Detalle SIRE: arma, por empresa, el SIRE de cada mes (lo subido + lo guardado en el
// módulo Detalle SIRE) y corre la conciliación. No consulta SUNAT.
import type { Cliente } from "./types";
import type { CompNorm } from "./cruceSire";
import { claveEmpresa } from "./analisisCompras";
import { sireDesdeDetalle } from "./conciliacionSire";
import { estadoDetalle } from "./sireDetalleEstado";
import { conciliarIngresos, unirLecturas, type ConciliacionIngresos, type SireMes } from "./ingresosPdf";
import type { EntradasIngresos, SireSubido } from "./ingresosEntrada";

export interface ResultadoEmpresa {
  clave: string; empresa: string; ruc: string; clienteId?: string;
  archivos: string[];
  /** Meses del SIRE tomados de lo subido / de lo guardado en Detalle SIRE. */
  sireSubido: number; sireGuardado: number;
  conc: ConciliacionIngresos;
}

type ClienteSire = Pick<Cliente, "id" | "ruc" | "razonSocial" | "sireDetalle">;

export function analizarIngresos(ent: EntradasIngresos, clientes: ClienteSire[]): { empresas: ResultadoEmpresa[]; avisos: string[] } {
  const avisos = [...ent.avisos];
  // Contabilidad por empresa (varios archivos o partes de la misma empresa se juntan).
  const grupos = new Map<string, typeof ent.contables>();
  for (const c of ent.contables) { const k = claveEmpresa(c.empresa) || c.archivo; const g = grupos.get(k); if (g) g.push(c); else grupos.set(k, [c]); }
  const usados = new Set<SireSubido>();
  const empresas: ResultadoEmpresa[] = [];
  for (const [k, partes] of grupos) {
    const lect = unirLecturas(partes);
    let cli = clientes.find((c) => claveEmpresa(c.razonSocial) === k);
    // SIRE subido de esta empresa: por razón social o por el RUC del cliente; con una sola empresa y un solo RUC, se asume.
    let subidos = ent.sires.filter((s) => (s.razonSocial && claveEmpresa(s.razonSocial) === k) || (cli && s.ruc && s.ruc === cli.ruc));
    if (!subidos.length && grupos.size === 1) {
      const rucs = new Set(ent.sires.map((s) => s.ruc || s.razonSocial));
      if (ent.sires.length && rucs.size === 1) { subidos = [...ent.sires]; avisos.push(`El SIRE subido figura a nombre de «${ent.sires[0].razonSocial || ent.sires[0].ruc}» y el reporte contable a nombre de «${lect.empresa}»: se cruzaron por ser la única empresa del envío. Verifica que sea la misma.`); }
    }
    subidos.forEach((s) => usados.add(s));
    const ruc = cli?.ruc ?? subidos.find((s) => s.ruc)?.ruc ?? "";
    if (!cli && ruc) cli = clientes.find((c) => c.ruc === ruc);

    // Meses a revisar: el rango del título del reporte + los meses con movimiento + los del SIRE subido.
    const periodos = new Set<string>();
    const p = (anio: number, mes: number) => `${anio}${String(mes).padStart(2, "0")}`;
    if (lect.anio && lect.mesIni) for (let m = lect.mesIni; m <= Math.max(lect.mesFin, lect.mesIni); m++) periodos.add(p(lect.anio, m));
    for (const m of lect.movimientos) if (m.mes && lect.anio) periodos.add(p(lect.anio, m.mes));
    const porPeriodo = new Map<string, CompNorm[]>();
    for (const s of subidos) {
      // El periodo sale de la columna "Periodo" del SIRE; si no, del mes de sus comprobantes.
      const per = /^\d{6}$/.test(s.periodo) ? s.periodo : (s.comprobantes.find((c) => /^\d{4}-\d{2}/.test(c.fecha))?.fecha ?? "").slice(0, 7).replace("-", "");
      if (!/^\d{6}$/.test(per)) { avisos.push(`"${s.archivo}": no se pudo saber de qué mes es ese SIRE; no se usó.`); continue; }
      periodos.add(per);
      porPeriodo.set(per, [...(porPeriodo.get(per) ?? []), ...s.comprobantes]);
    }
    let sireSubido = 0, sireGuardado = 0;
    const sire: SireMes[] = Array.from(periodos).sort().map((periodo) => {
      const sub = porPeriodo.get(periodo);
      if (sub) { sireSubido++; return { periodo, estado: "ok", nota: "SIRE subido en este envío", comprobantes: sub }; }
      if (!cli) return { periodo, estado: "falta", nota: "La empresa no está en Clientes y no se subió su SIRE", comprobantes: [] };
      const cache = cli.sireDetalle?.[`ventas-${periodo}`];
      if (!cache || !Array.isArray(cache.filas)) return { periodo, estado: "falta", nota: "Falta extraer el Detalle SIRE de ventas", comprobantes: [] };
      const est = estadoDetalle(periodo, cache.at);
      if (est.parcial && !est.enCurso) return { periodo, estado: "incompleto", nota: `Detalle SIRE guardado el ${est.guardado}, antes del cierre del mes: volver a extraerlo`, comprobantes: [] };
      const r = sireDesdeDetalle(cache, `detalle:${cli.id}:${periodo}`, `Detalle SIRE ventas ${periodo}`, "ventas");
      if (typeof r === "string") return { periodo, estado: "ilegible", nota: "No se pudo leer el Detalle SIRE guardado: volver a extraerlo", comprobantes: [] };
      sireGuardado++;
      if (!r.comprobantes.length) return { periodo, estado: "sin-movimiento", nota: "SIRE sin movimiento", comprobantes: [] };
      return { periodo, estado: "ok", nota: `Detalle SIRE guardado el ${est.guardado || (cache.at ?? "").slice(0, 10)}${est.enCurso ? " (mes en curso)" : ""}`, comprobantes: r.comprobantes };
    });
    const conc = conciliarIngresos(lect, sire);
    if (!cli) conc.avisos.unshift(`«${lect.empresa}» no está en Clientes${subidos.length ? "" : " y no se subió su SIRE"}: ${subidos.length ? "se usó solo el SIRE subido." : "no hay con qué cruzarla."}`);
    empresas.push({ clave: k, empresa: cli?.razonSocial || lect.empresa, ruc, clienteId: cli?.id, archivos: partes.map((x) => x.archivo), sireSubido, sireGuardado, conc });
  }
  const sueltos = ent.sires.filter((s) => !usados.has(s));
  if (sueltos.length) {
    const nombres = Array.from(new Set(sueltos.map((s) => s.razonSocial || s.ruc || s.archivo)));
    avisos.push(`SIRE subido sin reporte contable de su empresa (${nombres.slice(0, 6).join(", ")}${nombres.length > 6 ? "…" : ""}): no se usó.`);
  }
  empresas.sort((a, b) => a.empresa.localeCompare(b.empresa));
  return { empresas, avisos };
}
