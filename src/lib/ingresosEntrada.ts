// ============================================================
//  Ingresos contables vs Detalle SIRE — lectura de lo que se sube
// ============================================================
// Pedido del dueño: subir un ZIP con todo, o varios archivos a la vez, de una o varias empresas. Cada archivo
// se reconoce por su CONTENIDO:
//   · PDF  → reporte "Movimientos acumulado por cuentas" (cuenta 70) de una empresa (nombre en el encabezado).
//   · Excel → el mismo reporte exportado a Excel, o un Detalle SIRE de ventas (hoja con "Serie del CDP":
//             el de Radar o la propuesta bajada de SUNAT; trae RUC, razón social y periodo en cada fila).
//   · TXT/CSV → SIRE de ventas de SUNAT.
//   · ZIP  → cualquiera de los anteriores, con carpetas (un nivel de ZIP dentro de ZIP).
// Luego cada empresa se cruza con SU Detalle SIRE: el subido en este envío y, para los meses que falten, el
// guardado en el módulo Detalle SIRE del cliente con la misma razón social.

import { leerMovimientosCuenta, leerMovimientosMatriz, type LecturaMovimientos } from "./ingresosPdf";
import { sireDesdeDetalle, type SireLeido } from "./conciliacionSire";
import { textoLayoutPdfGrande } from "./pdfLayout";
import { cargarLibro, matrizDeHoja } from "./xlsxIO";
import { descomprimirSeguro } from "./zip";

export interface ArchivoEntrada { nombre: string; data: Buffer }
export interface ContableLeido extends LecturaMovimientos { archivo: string }
export interface SireSubido extends SireLeido { archivo: string }
export interface EntradasIngresos { contables: ContableLeido[]; sires: SireSubido[]; avisos: string[]; archivos: number }

export const MAX_ARCHIVOS_INGRESOS = 400;
const base = (n: string) => n.split(/[\\/]/).pop() ?? n;
const oculto = (n: string) => /(^|\/)(__MACOSX|\.[^/]*)(\/|$)/.test(n) || base(n).startsWith("~$");

/** Abre los ZIP (un nivel de ZIP dentro de ZIP) y devuelve la lista plana de archivos. */
function expandir(archivos: ArchivoEntrada[], avisos: string[]): ArchivoEntrada[] {
  const out: ArchivoEntrada[] = [];
  const abrir = (a: ArchivoEntrada, nivel: number) => {
    if (!/\.zip$/i.test(a.nombre)) { out.push(a); return; }
    if (nivel > 1) { avisos.push(`"${base(a.nombre)}": ZIP dentro de otro ZIP dentro de otro; no se abrió.`); return; }
    let dentro: Record<string, Uint8Array>;
    try { dentro = descomprimirSeguro(a.data); } catch (e) { avisos.push(`"${base(a.nombre)}": ${e instanceof Error ? e.message : "no se pudo abrir el ZIP"}`); return; }
    for (const [n, d] of Object.entries(dentro)) { if (n.endsWith("/") || oculto(n) || !d.length) continue; abrir({ nombre: `${base(a.nombre)} › ${n}`, data: Buffer.from(d) }, nivel + 1); }
  };
  for (const a of archivos) abrir(a, 0);
  return out;
}

const esSire = (rows: unknown[][]) => rows.slice(0, 30).some((r) => r.some((c) => String(c ?? "").toLowerCase().includes("serie del cdp")));

/** Lee todos los archivos subidos y separa la contabilidad (cuenta 70) del SIRE de ventas. */
export async function leerEntradasIngresos(subidos: ArchivoEntrada[]): Promise<EntradasIngresos> {
  const avisos: string[] = [];
  const archivos = expandir(subidos, avisos);
  const out: EntradasIngresos = { contables: [], sires: [], avisos, archivos: archivos.length };
  if (archivos.length > MAX_ARCHIVOS_INGRESOS) { avisos.push(`Se leyeron los primeros ${MAX_ARCHIVOS_INGRESOS} archivos de ${archivos.length}.`); archivos.length = MAX_ARCHIVOS_INGRESOS; }
  let n = 0;
  const sire = (rows: unknown[][], nombre: string) => {
    const r = sireDesdeDetalle({ columnas: (rows[0] ?? []) as string[], filas: rows.slice(1) as string[][] }, `sub:${n++}`, nombre);
    if (typeof r === "string") { if (!/sin comprobantes/.test(r)) avisos.push(r); return; }
    if (r.libro !== "ventas") { avisos.push(`"${nombre}": es un SIRE de COMPRAS; aquí solo se usa el de ventas.`); return; }
    out.sires.push({ ...r, archivo: nombre });
  };
  for (const a of archivos) {
    const nombre = base(a.nombre), ruta = a.nombre;
    try {
      if (/\.pdf$/i.test(nombre)) {
        const texto = await textoLayoutPdfGrande(a.data);
        if (!texto.trim()) { avisos.push(`"${ruta}": no se pudo leer el texto del PDF (¿es una imagen escaneada?).`); continue; }
        const l = leerMovimientosCuenta(texto);
        if (!l.movimientos.length) { avisos.push(`"${ruta}": no es un reporte de movimientos por cuenta (no se encontraron líneas con Documento y Debe/Haber).`); continue; }
        out.contables.push({ ...l, empresa: l.empresa || nombre.replace(/\.[^.]+$/, ""), archivo: ruta });
      } else if (/\.xls[xm]$/i.test(nombre)) {
        const wb = await cargarLibro(a.data);
        let algo = false;
        for (const ws of wb.worksheets) {
          if (ws.state && ws.state !== "visible") continue;
          if (/no incluid|excluid/i.test(ws.name)) continue; // rechazados: no son parte del SIRE
          const rows = matrizDeHoja(ws);
          if (!rows.length) continue;
          const etiqueta = wb.worksheets.length > 1 ? `${ruta} · ${ws.name}` : ruta;
          if (esSire(rows)) { const antes = out.sires.length; sire(rows, etiqueta); algo = algo || out.sires.length > antes; continue; }
          const l = leerMovimientosMatriz(rows);
          if (l.movimientos.length) { out.contables.push({ ...l, empresa: l.empresa || nombre.replace(/\.[^.]+$/, ""), archivo: etiqueta }); algo = true; }
        }
        if (!algo && !/00-RESUMEN/i.test(nombre)) avisos.push(`"${ruta}": no se reconoció (no es el reporte de la cuenta 70 ni un Detalle SIRE de ventas).`);
      } else if (/\.(txt|csv)$/i.test(nombre)) {
        const lineas = a.data.toString("utf8").replace(/^\uFEFF/, "").split(/\r?\n/).filter((l) => l.trim());
        const sep = lineas[0]?.includes("|") ? "|" : lineas[0]?.includes(";") ? ";" : lineas[0]?.includes("\t") ? "\t" : ",";
        const rows = lineas.map((l) => l.split(sep).map((c) => c.trim().replace(/^"|"$/g, "")));
        if (esSire(rows)) sire(rows, ruta); else avisos.push(`"${ruta}": no es un SIRE de ventas.`);
      } else if (/\.xls$/i.test(nombre)) {
        avisos.push(`"${ruta}": es Excel antiguo (.xls). Ábrelo y guárdalo como .xlsx.`);
      } else {
        avisos.push(`"${ruta}": tipo de archivo no usado (se aceptan PDF, Excel .xlsx, TXT del SIRE y ZIP).`);
      }
    } catch (e) {
      avisos.push(`"${ruta}": no se pudo leer (${e instanceof Error ? e.message.slice(0, 120) : "error"}).`);
    }
  }
  return out;
}
