// Registro de Compras (StarSoft) vs Detalle SIRE de compras: lee lo que se sube, arma por empresa el SIRE de
// cada mes (lo subido + lo guardado en el módulo Detalle SIRE) y corre la conciliación. No consulta SUNAT.
import type { Cliente } from "./types";
import type { CompNorm } from "./cruceSire";
import { buscarEmpresa, claveEmpresa } from "./analisisCompras";
import { sireDesdeDetalle, type SireLeido } from "./conciliacionSire";
import { estadoDetalle } from "./sireDetalleEstado";
import type { SireMes } from "./ingresosPdf";
import { expandir, type ArchivoEntrada } from "./ingresosEntrada";
import { cargarLibro, matrizDeHoja } from "./xlsxIO";
import { conciliarCompras, esRegistroCompras, leerRegistroCompras, type ConciliacionCompras, type RegistroMes } from "./comprasSire";

export interface SireCompraSubido extends SireLeido { archivo: string }
export interface EntradasCompras { registros: RegistroMes[]; sires: SireCompraSubido[]; avisos: string[]; archivos: number }
export const MAX_ARCHIVOS_COMPRAS = 400;
const base = (n: string) => n.split(/[\\/]/).pop() ?? n;
const esSire = (rows: unknown[][]) => rows.slice(0, 30).some((r) => (r ?? []).some((c) => String(c ?? "").toLowerCase().includes("serie del cdp")));

/**
 * Lee todo lo subido: uno o varios Excel del Registro de Compras (una pestaña por mes o por empresa), los Excel o
 * TXT del SIRE de compras (opcionales) o un ZIP con todo. Cada hoja se reconoce por su contenido.
 */
export async function leerEntradasCompras(subidos: ArchivoEntrada[]): Promise<EntradasCompras> {
  const avisos: string[] = [];
  const archivos = expandir(subidos, avisos);
  const out: EntradasCompras = { registros: [], sires: [], avisos, archivos: archivos.length };
  if (archivos.length > MAX_ARCHIVOS_COMPRAS) { avisos.push(`Se leyeron los primeros ${MAX_ARCHIVOS_COMPRAS} archivos de ${archivos.length}.`); archivos.length = MAX_ARCHIVOS_COMPRAS; }
  let n = 0;
  const sire = (rows: unknown[][], nombre: string) => {
    const i = rows.slice(0, 30).findIndex((r) => (r ?? []).some((c) => String(c ?? "").toLowerCase().includes("serie del cdp")));
    const r = sireDesdeDetalle({ columnas: (rows[i] ?? []) as string[], filas: rows.slice(i + 1).filter(Boolean) as string[][] }, `sub:${n++}`, nombre);
    if (typeof r === "string") { if (!/sin comprobantes/.test(r)) avisos.push(r); return; }
    if (r.libro !== "compras") { avisos.push(`"${nombre}": es un SIRE de VENTAS; aquí solo se usa el de compras.`); return; }
    out.sires.push({ ...r, archivo: nombre });
  };
  for (const a of archivos) {
    const nombre = base(a.nombre), ruta = a.nombre;
    try {
      if (/\.xls[xm]$/i.test(nombre)) {
        const wb = await cargarLibro(a.data);
        let algo = false;
        for (const ws of wb.worksheets) {
          if (ws.state && ws.state !== "visible") continue;
          if (/no incluid|excluid/i.test(ws.name)) continue; // excluidos del SIRE: no son parte del registro
          const rows = matrizDeHoja(ws);
          if (!rows.length) continue;
          const etiqueta = wb.worksheets.length > 1 ? `${ruta} · ${ws.name}` : ruta;
          if (esSire(rows)) { const antes = out.sires.length; sire(rows, etiqueta); algo = algo || out.sires.length > antes; continue; }
          if (!esRegistroCompras(rows)) continue;
          const r = leerRegistroCompras(rows, ws.name, ruta);
          if (!r) continue;
          algo = true;
          if (!r.empresa) r.empresa = nombre.replace(/\.[^.]+$/, "");
          if (!r.periodo) { avisos.push(`"${etiqueta}": no se pudo saber de qué mes es ese registro (no trae el título «REGISTRO DE COMPRAS <MES> DEL <AÑO>» ni fechas); no se usó.`); continue; }
          out.registros.push(r);
        }
        if (!algo && !/00-RESUMEN/i.test(nombre)) avisos.push(`"${ruta}": no se reconoció (no es un Registro de Compras ni un Detalle SIRE de compras).`);
      } else if (/\.(txt|csv)$/i.test(nombre)) {
        const lineas = a.data.toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
        const sep = lineas[0]?.includes("|") ? "|" : lineas[0]?.includes(";") ? ";" : lineas[0]?.includes("\t") ? "\t" : ",";
        const rows = lineas.map((l) => l.split(sep).map((c) => c.trim().replace(/^"|"$/g, "")));
        if (esSire(rows)) sire(rows, ruta); else avisos.push(`"${ruta}": no es un SIRE de compras.`);
      } else if (/\.xls$/i.test(nombre)) {
        avisos.push(`"${ruta}": es Excel antiguo (.xls). Ábrelo y guárdalo como .xlsx.`);
      } else {
        avisos.push(`"${ruta}": tipo de archivo no usado (se aceptan Excel .xlsx, TXT del SIRE y ZIP).`);
      }
    } catch (e) {
      avisos.push(`"${ruta}": no se pudo leer (${e instanceof Error ? e.message.slice(0, 120) : "error"}).`);
    }
  }
  return out;
}

export interface ResultadoCompras {
  clave: string; empresa: string; ruc: string; clienteId?: string;
  archivos: string[];
  /** Meses del SIRE tomados de lo subido / de lo guardado en Detalle SIRE. */
  sireSubido: number; sireGuardado: number;
  conc: ConciliacionCompras;
}
type ClienteSire = Pick<Cliente, "id" | "ruc" | "razonSocial" | "sireDetalle">;
const perDe = (f: string) => (/^\d{4}-\d{2}/.test(f) ? f.slice(0, 4) + f.slice(5, 7) : "");
const antes = (p: string, n: number) => { let a = Number(p.slice(0, 4)), m = Number(p.slice(4)) - n; while (m < 1) { m += 12; a--; } while (m > 12) { m -= 12; a++; } return `${a}${String(m).padStart(2, "0")}`; };

export function analizarCompras(ent: EntradasCompras, clientes: ClienteSire[]): { empresas: ResultadoCompras[]; avisos: string[] } {
  const avisos = [...ent.avisos];
  // Registros por empresa: por RUC (viene en la fila 2 de cada hoja) y, si no lo trae, por el nombre.
  const grupos = new Map<string, RegistroMes[]>();
  for (const r of ent.registros) { const k = r.ruc || claveEmpresa(r.empresa) || r.archivo; const g = grupos.get(k); if (g) g.push(r); else grupos.set(k, [r]); }
  const usados = new Set<SireCompraSubido>();
  const empresas: ResultadoCompras[] = [];
  for (const [k, regs] of grupos) {
    regs.sort((a, b) => a.periodo.localeCompare(b.periodo));
    const nombre = regs.find((r) => r.empresa)?.empresa ?? k, rucReg = regs.find((r) => r.ruc)?.ruc ?? "";
    let cli = rucReg ? clientes.find((c) => c.ruc === rucReg) : undefined;
    if (!cli) {
      const h = buscarEmpresa(nombre, clientes.map((c) => c.razonSocial));
      if (h.i >= 0 && (!rucReg || clientes[h.i].ruc === rucReg)) {
        cli = clientes[h.i];
        if (h.aproximado) avisos.push(`«${nombre}» se tomó como la empresa «${cli.razonSocial}» (RUC ${cli.ruc}) de Clientes por el parecido del nombre. Verifica que sea la misma.`);
      }
    }
    const ruc = rucReg || cli?.ruc || "";
    // SIRE subido de esta empresa: por RUC o por razón social; con una sola empresa y un solo RUC, se asume.
    let subidos = ent.sires.filter((s) => (ruc && s.ruc === ruc) || (s.razonSocial && claveEmpresa(s.razonSocial) === claveEmpresa(nombre)));
    if (!subidos.length && grupos.size === 1 && ent.sires.length && new Set(ent.sires.map((s) => s.ruc || s.razonSocial)).size === 1 && !ent.sires[0].ruc) subidos = [...ent.sires];
    subidos.forEach((s) => usados.add(s));

    const periodosReg = Array.from(new Set(regs.map((r) => r.periodo))).sort();
    const primero = periodosReg[0], ultimo = periodosReg[periodosReg.length - 1];
    // Meses a revisar: los de los registros (y los intermedios) + los del SIRE subido. Meses de APOYO: los
    // anteriores al primer registro en los que se emitió algún comprobante (hasta 12 meses atrás).
    const periodos = new Set<string>();
    for (let i = 0, p = primero; i < 36 && p <= ultimo; i++) { periodos.add(p); p = antes(p, -1); }
    const apoyo = new Set<string>(), limite = antes(primero, 12);
    for (const r of regs) for (const c of r.comprobantes) for (const p of [perDe(c.fecha), perDe(c.fechaVenc)]) if (p && p < primero && p >= limite) apoyo.add(p);
    const porPeriodo = new Map<string, CompNorm[]>();
    for (const s of subidos) {
      const per = /^\d{6}$/.test(s.periodo) ? s.periodo : (s.comprobantes.find((c) => /^\d{4}-\d{2}/.test(c.fecha))?.fecha ?? "").slice(0, 7).replace("-", "");
      if (!/^\d{6}$/.test(per)) { avisos.push(`"${s.archivo}": no se pudo saber de qué mes es ese SIRE; no se usó.`); continue; }
      if (per < primero) apoyo.add(per); else periodos.add(per);
      porPeriodo.set(per, [...(porPeriodo.get(per) ?? []), ...s.comprobantes]);
    }
    let sireSubido = 0, sireGuardado = 0;
    const mes = (periodo: string, esApoyo: boolean): SireMes => {
      const sub = porPeriodo.get(periodo);
      if (sub) { if (!esApoyo) sireSubido++; return { periodo, estado: "ok", nota: "SIRE subido en este envío", origen: "subido", comprobantes: sub }; }
      if (!cli) return { periodo, estado: "falta", nota: "La empresa no está en Clientes y no se subió su SIRE", comprobantes: [] };
      const cache = cli.sireDetalle?.[`compras-${periodo}`];
      if (!cache || !Array.isArray(cache.filas)) return { periodo, estado: "falta", nota: "Falta extraer el Detalle SIRE de compras", comprobantes: [] };
      const est = estadoDetalle(periodo, cache.at);
      const b = { periodo, origen: "guardado" as const, guardado: cache.at ?? "" };
      if (est.parcial && !est.enCurso) return { ...b, estado: "incompleto", nota: `Detalle SIRE guardado el ${est.guardado}, antes del cierre del mes: volver a extraerlo`, comprobantes: [] };
      const r = sireDesdeDetalle(cache, `detalle:${cli.id}:${periodo}`, `Detalle SIRE compras ${periodo}`, "compras");
      if (typeof r === "string") return { ...b, estado: "ilegible", nota: "No se pudo leer el Detalle SIRE guardado: volver a extraerlo", comprobantes: [] };
      if (!esApoyo) sireGuardado++;
      if (!r.comprobantes.length) return { ...b, estado: "sin-movimiento", nota: "SIRE sin movimiento", comprobantes: [] };
      return { ...b, estado: "ok", nota: `Detalle SIRE guardado el ${est.guardado || (cache.at ?? "").slice(0, 10)}${est.enCurso ? " (mes en curso)" : ""}`, comprobantes: r.comprobantes };
    };
    const sire: SireMes[] = [...Array.from(apoyo).sort().map((p) => mes(p, true)), ...Array.from(periodos).sort().map((p) => mes(p, false))];
    const conc = conciliarCompras(cli?.razonSocial || nombre, ruc, regs, sire, apoyo);
    if (!cli) conc.avisos.unshift(`No se encontró en Clientes la empresa «${nombre}»${ruc ? ` (RUC ${ruc})` : ""}${subidos.length ? ": se usó solo el SIRE subido." : " y no se subió su SIRE: no hay con qué cruzarla. Regístrala en Clientes y extrae su Detalle SIRE de compras, o sube junto al registro los Excel del SIRE."}`);
    empresas.push({ clave: k, empresa: cli?.razonSocial || nombre, ruc, clienteId: cli?.id, archivos: Array.from(new Set(regs.map((r) => r.archivo))), sireSubido, sireGuardado, conc });
  }
  const sueltos = ent.sires.filter((s) => !usados.has(s));
  if (sueltos.length) {
    const nombres = Array.from(new Set(sueltos.map((s) => s.razonSocial || s.ruc || s.archivo)));
    avisos.push(`SIRE subido sin registro de compras de su empresa (${nombres.slice(0, 6).join(", ")}${nombres.length > 6 ? "…" : ""}): no se usó.`);
  }
  empresas.sort((a, b) => a.empresa.localeCompare(b.empresa));
  return { empresas, avisos };
}

/** Fecha (ISO) del Detalle SIRE guardado más antiguo que se usó ("" si todo fue subido). */
export function sireMasAntiguoCompras(c: ConciliacionCompras): string {
  return c.porMes.filter((m) => m.origen === "guardado" && m.guardado).map((m) => m.guardado).sort()[0] ?? "";
}
