// Ingresos contables vs Detalle SIRE: arma, por empresa, el SIRE de cada mes (lo subido + lo guardado en el
// módulo Detalle SIRE) y corre la conciliación. No consulta SUNAT.
import type { Cliente } from "./types";
import type { CompNorm } from "./cruceSire";
import { buscarEmpresa, claveEmpresa } from "./analisisCompras";
import { sireDesdeDetalle } from "./conciliacionSire";
import { estadoDetalle } from "./sireDetalleEstado";
import { conciliarIngresos, unirLecturas, type ConciliacionIngresos, type LibroCuenta, type SireMes } from "./ingresosPdf";
import type { EntradasIngresos, SireSubido } from "./ingresosEntrada";

export interface ResultadoEmpresa {
  clave: string; empresa: string; ruc: string; clienteId?: string;
  /** ventas (cuenta 70 vs RVIE) o compras (cuentas de gasto vs RCE). */
  libro: LibroCuenta;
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
  for (const c of ent.contables) { const k = `${claveEmpresa(c.empresa) || c.archivo}|${c.libro}`; const g = grupos.get(k); if (g) g.push(c); else grupos.set(k, [c]); }
  const nEmpresas = new Set(Array.from(grupos.keys()).map((k) => k.slice(0, k.lastIndexOf("|")))).size;
  const usados = new Set<SireSubido>();
  const empresas: ResultadoEmpresa[] = [];
  for (const [k, partes] of grupos) {
    const libro = partes[0].libro, ke = k.slice(0, k.lastIndexOf("|"));
    const lect = unirLecturas(partes);
    const hallado = buscarEmpresa(lect.empresa, clientes.map((c) => c.razonSocial));
    let cli = hallado.i >= 0 ? clientes[hallado.i] : undefined;
    if (cli && hallado.aproximado) avisos.push(`«${lect.empresa}» se tomó como la empresa «${cli.razonSocial}» (RUC ${cli.ruc}) de Clientes por el parecido del nombre. Verifica que sea la misma.`);
    // SIRE subido de esta empresa: por razón social o por el RUC del cliente; con una sola empresa y un solo RUC, se asume.
    const delLibro = ent.sires.filter((s) => s.libro === libro);
    let subidos = delLibro.filter((s) => (s.razonSocial && claveEmpresa(s.razonSocial) === ke) || (cli && s.ruc && s.ruc === cli.ruc));
    if (!subidos.length && nEmpresas === 1) {
      const rucs = new Set(delLibro.map((s) => s.ruc || s.razonSocial));
      if (delLibro.length && rucs.size === 1) { subidos = [...delLibro]; avisos.push(`El SIRE subido figura a nombre de «${ent.sires[0].razonSocial || ent.sires[0].ruc}» y el reporte contable a nombre de «${lect.empresa}»: se cruzaron por ser la única empresa del envío. Verifica que sea la misma.`); }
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
      if (sub) { sireSubido++; return { periodo, estado: "ok", nota: "SIRE subido en este envío", origen: "subido", comprobantes: sub }; }
      if (!cli) return { periodo, estado: "falta", nota: "La empresa no está en Clientes y no se subió su SIRE", comprobantes: [] };
      const cache = cli.sireDetalle?.[`${libro}-${periodo}`];
      if (!cache || !Array.isArray(cache.filas)) return { periodo, estado: "falta", nota: `Falta extraer el Detalle SIRE de ${libro}`, comprobantes: [] };
      const est = estadoDetalle(periodo, cache.at);
      const base = { periodo, origen: "guardado" as const, guardado: cache.at ?? "" };
      if (est.parcial && !est.enCurso) return { ...base, estado: "incompleto", nota: `Detalle SIRE guardado el ${est.guardado}, antes del cierre del mes: volver a extraerlo`, comprobantes: [] };
      const r = sireDesdeDetalle(cache, `detalle:${cli.id}:${periodo}`, `Detalle SIRE ${libro} ${periodo}`, libro);
      if (typeof r === "string") return { ...base, estado: "ilegible", nota: "No se pudo leer el Detalle SIRE guardado: volver a extraerlo", comprobantes: [] };
      sireGuardado++;
      if (!r.comprobantes.length) return { ...base, estado: "sin-movimiento", nota: "SIRE sin movimiento", comprobantes: [] };
      return { ...base, estado: "ok", nota: `Detalle SIRE guardado el ${est.guardado || (cache.at ?? "").slice(0, 10)}${est.enCurso ? " (mes en curso)" : ""}`, comprobantes: r.comprobantes };
    });
    const conc = conciliarIngresos(lect, sire, libro);
    if (!cli) conc.avisos.unshift(`No se encontró en Clientes una empresa llamada «${lect.empresa}»${subidos.length ? ": se usó solo el SIRE subido." : " y no se subió su SIRE: no hay con qué cruzarla. Revisa que esté registrada con esa razón social, o sube junto al reporte los Excel de su Detalle SIRE."}`);
    empresas.push({ clave: k, libro, empresa: cli?.razonSocial || lect.empresa, ruc, clienteId: cli?.id, archivos: partes.map((x) => x.archivo), sireSubido, sireGuardado, conc });
  }
  const sueltos = ent.sires.filter((s) => !usados.has(s));
  if (sueltos.length) {
    const nombres = Array.from(new Set(sueltos.map((s) => s.razonSocial || s.ruc || s.archivo)));
    avisos.push(`SIRE subido sin reporte contable de su empresa (${nombres.slice(0, 6).join(", ")}${nombres.length > 6 ? "…" : ""}): no se usó.`);
  }
  empresas.sort((a, b) => a.empresa.localeCompare(b.empresa) || (a.libro === b.libro ? 0 : a.libro === "ventas" ? -1 : 1));
  return { empresas, avisos };
}
