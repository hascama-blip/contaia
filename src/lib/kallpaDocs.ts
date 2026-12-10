// ============================================================
//  Kallpa Green Manager — Agente Documentos: recibe, reconoce y reparte
// ============================================================
// Agente "libre" (pedido del dueño): recibe CUALQUIER archivo de la empresa elegida —PDF, Excel, Word,
// texto o un ZIP con carpetas—, reconoce por su CONTENIDO qué es cada uno y alimenta al módulo que lo
// necesita. Lo que no sabe leer no se rechaza: queda registrado en la bandeja.
//   · Constancia NPS                → lo que hay que pagar, cuánto y hasta cuándo (Agente PDT 621)
//   · Constancia Formulario 0621/0601 → lo que consta declarado; el tributo de renta da el régimen
//   · Detalle de casillas del PDT 621 → Declaraciones + créditos + datos del periodo para la proyección
//   · SIRE: registro de ventas/compras en TXT o en una hoja de Excel → Detalle SIRE del periodo;
//           constancia de recepción → SIRE del mes (resumen) como presentado
//   · Excel del estudio con reportes del PLAME (R01, R04, R12) → trabajadores y recibos de 4ta
// Además de lo anterior:
//   · PDT 621 (PDF)            → Declaraciones de la ficha + créditos (saldo a favor, percepciones) para la proyección
//   · DJ anual 710 (PDF)       → DJ anual de la ficha (comparativo año vs año)
//   · Constancia de pago / NPS → bandeja (NPS, tributo, periodo, importe)
//   · PLAME (PDF R08/R01, .rem), T-Registro (.ide .tra .per), Excel de AFPnet, Excel de planilla
//                              → TRABAJADORES para la planilla fija (plameLectura.ts)
//   · Detalle de recibos por honorarios (Excel) → recibos del periodo para el PLAME (.ps4 / .4ta)
// Trabajadores: si la empresa NO tiene planilla, se crea con lo detectado; si ya tiene, queda una
// PROPUESTA (`kallpa.propuesta`) con lo que cambiaría y se aplica con un botón (no pisa nada sola).

import type { Cliente } from "./types";
import { addDeclaracion, addDeclaracionAnual, getCliente, newId, patchKallpa, setPlaneamiento, setPlanilla, setSireDetalleCache, setSireResumen } from "./db";
import { detalleCompras, detalleVentas, extraerTextoPdf, parseDeclaracion } from "./declaracion";
import { textoLayoutPdf } from "./pdfLayout";
import { cabecera621, casillasDeLayout, claseSunat, leerConstanciaFormulario, leerNps, leerRecepcion, regimenDeTributo, type ConstanciaLeida, type NpsLeido, type RecepcionLeida } from "./docLectura";
import { calculoDelEstudio, matricesDeExcel, recibosDeR12, tablaSire, trabajadoresDeReportes, type Celda, type HojaMatriz } from "./docExcel";
import { sireDesdeDetalle } from "./conciliacionSire";
import { leerDocx } from "./conciliacionEntradas";
import { armarProyeccion } from "./proyeccion";
import { hoyLima } from "./fechas";
import type { DeclaracionMensual, SireBloque, SireResumen } from "./types";
import { extraerFilasPdf, parseAnual } from "./declaracionAnual";
import { clasificarDocumento, creditosDe621, leerPago, mesDe, MAX_DOCUMENTOS, type DocumentoKallpa, type ReciboGuardado, type TipoDocumento } from "./kallpa";
import { compararTrabajadores, datosDeNombre, esPdfPlame, leerIde, leerPer, leerPlamePdf, leerRem, leerTra, unirTrabajadores, type DatoTrabajador } from "./plameLectura";
import { leerAfpnetExcel, leerDetalleRecibos, leerPlanillaExcel } from "./planillaExcel";
import { periodoDeRecibos, prepararPlame, type ReciboEntrada } from "./plameHonorarios";
import { descomprimirSeguro, esZip } from "./zip";

export interface ArchivoEntrada { nombre: string; data: Buffer }
export interface ResultadoDoc { archivo: string; ok: boolean; tipo?: TipoDocumento; mensaje: string }

const MAX_PDF = 15 * 1024 * 1024;
const MAX_OTRO = 8 * 1024 * 1024;
export const MAX_ARCHIVOS_LOTE = 150;
const limpio = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const soles = (n: number) => `S/ ${n.toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Ruta dentro del ZIP, acortada por la izquierda si es muy larga. */
const rutaCorta = (s: string) => { const t = limpio(s.replace(/\\/g, "/"), 400); return t.length > 120 ? `…${t.slice(-119)}` : t; };
const ext = (n: string) => (/\.([A-Za-z0-9]{2,4})$/.exec(n)?.[1] ?? "").toLowerCase();
const ignorar = (ruta: string) => /(^|\/)(__MACOSX|\.DS_Store|Thumbs\.db|desktop\.ini)|(^|\/)\.[^/]+$|(^|\/)~\$/i.test(ruta);

/** Abre los ZIP (y los ZIP que traigan dentro, un nivel) y devuelve la lista plana de archivos. */
export function expandir(entradas: ArchivoEntrada[]): { archivos: ArchivoEntrada[]; avisos: string[] } {
  const archivos: ArchivoEntrada[] = [], avisos: string[] = [];
  const abrir = (e: ArchivoEntrada, nivel: number) => {
    if (ext(e.nombre) === "zip" && esZip(e.data)) {
      if (nivel > 1) { avisos.push(`${rutaCorta(e.nombre)}: ZIP dentro de otro ZIP, no se abrió.`); return; }
      try {
        const z = descomprimirSeguro(e.data);
        const carpeta = e.nombre.replace(/\.zip$/i, "");
        for (const [ruta, data] of Object.entries(z).sort((a, b) => a[0].localeCompare(b[0]))) {
          if (ruta.endsWith("/") || !data.length || ignorar(ruta)) continue;
          // Si el ZIP ya trae una carpeta con su mismo nombre, no se repite.
          abrir({ nombre: ruta.startsWith(`${carpeta.split("/").pop()}/`) ? `${carpeta.split("/").slice(0, -1).concat(ruta).join("/")}` : `${carpeta}/${ruta}`, data: Buffer.from(data) }, nivel + 1);
        }
      } catch (x) {
        const m = x instanceof Error ? x.message : "";
        avisos.push(`${rutaCorta(e.nombre)}: ${/demasiado|demasiados/.test(m) ? m : "no se pudo abrir el ZIP (archivo dañado o con contraseña)."}`);
      }
      return;
    }
    if (archivos.length < MAX_ARCHIVOS_LOTE) archivos.push(e);
    else if (archivos.length === MAX_ARCHIVOS_LOTE && !avisos.some((a) => a.startsWith("Solo se"))) avisos.push(`Solo se procesaron los primeros ${MAX_ARCHIVOS_LOTE} archivos: sube el resto en otro envío.`);
  };
  for (const e of entradas) abrir(e, 0);
  return { archivos, avisos };
}

export interface ResumenLote {
  resultados: ResultadoDoc[];
  avisos: string[];
  /** Lo que pasó con los trabajadores detectados. */
  planilla: string | null;
  /** Lo que se cargó al SIRE del periodo. */
  sire: string | null;
}

/** Hallazgos de las hojas de un libro (Excel o lo que se pudo leer de un .xls): cada hoja puede ser otra cosa. */
interface Hallazgos {
  sire: { columnas: string[]; filas: string[][]; hoja: string }[];
  trabajadores: { datos: DatoTrabajador[]; periodo: string; ruc: string }[];
  recibos: { recibos: ReciboEntrada[]; periodo: string }[];
  calculos: { periodo: string; datos: Record<string, number>; hoja: string }[];
}
function hallazgosDe(hojas: HojaMatriz[]): Hallazgos {
  const h: Hallazgos = { sire: [], trabajadores: [], recibos: [], calculos: [] };
  for (const { hoja, filas } of hojas) {
    const s = tablaSire(filas); if (s?.filas.length) h.sire.push({ ...s, hoja });
    const w = trabajadoresDeReportes(filas); if (w?.datos.length) h.trabajadores.push(w);
    const r = recibosDeR12(filas); if (r) h.recibos.push(r);
    const c = calculoDelEstudio(filas); if (c) h.calculos.push({ ...c, hoja });
  }
  return h;
}

/** Hojas de un Excel antiguo (.xls) con la librería `xlsx`. */
async function matricesDeXls(buf: Buffer): Promise<HojaMatriz[]> {
  const XLSX = await import("xlsx");
  const wb = XLSX.read(buf, { type: "buffer", cellDates: true });
  return wb.SheetNames.slice(0, 40).map((n) => ({ hoja: n, filas: (XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null }) as Celda[][]).slice(0, 20000) }));
}

const guardarRecibo = (x: ReciboEntrada): ReciboGuardado => ({
  fecha: x.fecha instanceof Date ? x.fecha.toISOString().slice(0, 10).split("-").reverse().join("/") : String(x.fecha ?? ""), td: String(x.td ?? ""), nro: String(x.nro ?? ""), estado: String(x.estado ?? ""),
  nroDocEmisor: String(x.nroDocEmisor ?? ""), nombre: String(x.nombre ?? "").slice(0, 80), moneda: String(x.moneda ?? ""), rentaBruta: String(x.rentaBruta ?? ""), impRenta: String(x.impRenta ?? ""), pendiente: String(x.pendiente ?? ""),
  ...(x.rentaBrutaSoles != null ? { rentaBrutaSoles: x.rentaBrutaSoles } : {}),
});
const r2 = (x: number) => Math.round((x + 1e-9) * 100) / 100;
const VACIO: SireBloque = { comprobantes: 0, baseImponible: 0, igv: 0, inafectoExonerado: 0, importeTotal: 0 };

/** Procesa un lote de archivos de UNA empresa (la elegida en pantalla). */
export async function procesarDocumentos(
  cliente: Cliente, entradas: ArchivoEntrada[], opc: { permiteOtroRuc: boolean; por?: string },
): Promise<ResumenLote> {
  const { archivos, avisos } = expandir(entradas);
  const resultados: ResultadoDoc[] = [];
  const nuevos: DocumentoKallpa[] = [];
  // Trabajadores: cada fuente en su nivel de prioridad (la planilla en Excel manda; AFPnet al final).
  const fuentes: { planilla: DatoTrabajador[][]; per: DatoTrabajador[][]; ide: DatoTrabajador[][]; tra: DatoTrabajador[][]; afpnet: DatoTrabajador[][] } = { planilla: [], per: [], ide: [], tra: [], afpnet: [] };
  // Lo que trae sueldos por mes (PLAME en PDF, .rem, reportes del PLAME): manda el mes más reciente.
  const porMes: { periodo: string; datos: DatoTrabajador[] }[] = [];
  const origenes = new Set<string>();
  let periodoPlanilla = "";
  const rh: Record<string, ReciboGuardado[]> = {};
  // SIRE: detalle por "tipo-periodo" (el TXT del registro manda sobre una hoja de Excel) y constancias de recepción.
  const sire = new Map<string, { tipo: "ventas" | "compras"; periodo: string; columnas: string[]; filas: string[][]; bloque: SireBloque; prioridad: number }>();
  const recepciones: RecepcionLeida[] = [];
  const npsLeidos: NpsLeido[] = [];
  const constancias: ConstanciaLeida[] = [];
  const declaradas: DeclaracionMensual[] = [];
  const otroRuc = (ruc?: string, texto = "") => !opc.permiteOtroRuc && Boolean(ruc) && ruc !== cliente.ruc && !texto.replace(/\s/g, "").includes(cliente.ruc);
  const deOtro = (ruc?: string) => `Es de otro RUC (${ruc}); esta empresa es ${cliente.ruc}. No se cargó.`;

  /** Una tabla del SIRE (TXT u hoja): la valida y la deja como candidata. Devuelve qué encontró. */
  const tomarSire = (t: { columnas: string[]; filas: string[][] }, origen: string, prioridad: number, periodoNombre = ""): string | null => {
    const s = sireDesdeDetalle(t, "doc", origen);
    if (typeof s === "string") return null;
    if (otroRuc(s.ruc)) return `registro de ${s.libro} de otro RUC (${s.ruc}): no se cargó`;
    const periodo = /^\d{6}$/.test(s.periodo) ? s.periodo : periodoNombre;
    if (!/^\d{6}$/.test(periodo)) return `registro de ${s.libro} sin periodo reconocible: no se cargó`;
    const bloque: SireBloque = {
      comprobantes: s.comprobantes.length, baseImponible: r2(s.comprobantes.reduce((a, c) => a + c.baseGravada, 0)), igv: r2(s.comprobantes.reduce((a, c) => a + c.igv, 0)),
      inafectoExonerado: r2(s.comprobantes.reduce((a, c) => a + c.noGravado, 0)), importeTotal: r2(s.comprobantes.reduce((a, c) => a + c.total, 0)),
    };
    const k = `${s.libro}-${periodo}`;
    if ((sire.get(k)?.prioridad ?? -1) < prioridad) sire.set(k, { tipo: s.libro, periodo, columnas: t.columnas, filas: t.filas, bloque, prioridad });
    return `registro de ${s.libro} de ${mesDe(periodo)}: ${bloque.comprobantes} comprobantes, base ${soles(bloque.baseImponible)}, IGV ${soles(bloque.igv)}`;
  };

  /** Hojas de un libro: SIRE, reportes del PLAME, recibos de 4ta y cálculo del estudio. */
  const tomarHojas = (h: Hallazgos, hallado: string[], tipos: TipoDocumento[]): string | null => {
    for (const w of h.trabajadores) {
      if (otroRuc(w.ruc)) return deOtro(w.ruc);
      porMes.push({ periodo: w.periodo, datos: w.datos }); origenes.add(`reportes del PLAME${w.periodo ? ` de ${mesDe(w.periodo)}` : ""}`); if (w.periodo > periodoPlanilla) periodoPlanilla = w.periodo;
      hallado.push(`reportes del PLAME${w.periodo ? ` de ${mesDe(w.periodo)}` : ""} con ${w.datos.length} trabajador(es) → Planilla`); tipos.push("plame");
    }
    for (const s of h.sire) { const m = tomarSire(s, `hoja ${s.hoja}`, 1); if (m) { hallado.push(`${m} → SIRE`); tipos.push("sire"); } }
    for (const r of h.recibos) if (/^\d{6}$/.test(r.periodo) && !rh[r.periodo]) { rh[r.periodo] = r.recibos.slice(0, 1500).map(guardarRecibo); hallado.push(`${r.recibos.length} recibo(s) por honorarios de ${mesDe(r.periodo)} → PLAME`); tipos.push("honorarios"); }
    for (const c of h.calculos) { hallado.push(`cálculo del estudio${c.periodo ? ` de ${mesDe(c.periodo)}` : ""} (${Object.entries(c.datos).map(([k, v]) => `${k} ${soles(v)}`).join(" · ")})`); tipos.push("calculo"); }
    return null;
  };

  for (const a of archivos) {
    const nombre = rutaCorta(a.nombre) || "documento";
    const e = ext(a.nombre);
    const base = { id: newId(), nombre, at: new Date().toISOString(), por: opc.por };
    const ok = (tipo: TipoDocumento, mensaje: string, doc?: Partial<DocumentoKallpa>) => { resultados.push({ archivo: nombre, ok: true, tipo, mensaje }); nuevos.push({ ...base, tipo, nota: mensaje.slice(0, 600), ...(doc ?? {}) }); };
    const no = (mensaje: string) => resultados.push({ archivo: nombre, ok: false, mensaje });

    /** Documento del que se tiene el TEXTO (PDF o Word). `layout` = texto en columnas, si se pudo. */
    const tratarTexto = async (texto: string, layout: string, pdf: Buffer | null): Promise<void> => {
      const cls = claseSunat(texto);
      if (cls === "nps") {
        const n = leerNps(texto);
        if (!n) { ok("nps", "Constancia NPS registrada (no se pudo leer el número de pago)."); return; }
        if (otroRuc(n.ruc, texto)) { no(deOtro(n.ruc)); return; }
        npsLeidos.push(n);
        ok("nps", `NPS ${n.nps}: ${soles(n.total)} (${n.tributos.map((t) => `${t.nombre} ${soles(t.monto)}`).join(" + ")})${n.hasta ? ` · pagar hasta el ${n.hasta.split("-").reverse().join("/")}` : ""}. No es constancia de pago: es lo que falta pagar. Alimenta: Agente PDT 621.`,
          { periodo: n.periodo, datos: { NPS: n.nps, Total: n.total, ...(n.hasta ? { "Pagar hasta": n.hasta.split("-").reverse().join("/") } : {}) } });
        return;
      }
      if (cls === "constancia621" || cls === "constancia601") {
        const c = leerConstanciaFormulario(texto);
        if (!c || !/^\d{6}$/.test(c.periodo)) { ok("constancia", "Constancia de presentación registrada (no se pudo leer su periodo)."); return; }
        if (otroRuc(c.ruc, texto)) { no(deOtro(c.ruc)); return; }
        constancias.push(c);
        const lista = c.tributos.map((t) => `${t.nombre} ${soles(t.monto)}`).join(" · ");
        ok("constancia", c.formulario === "0621"
          ? `Constancia del PDT 621 de ${mesDe(c.periodo)} · N° de orden ${c.orden}: ${lista} · total ${soles(c.total)}. Alimenta: Agente PDT 621 y régimen de renta.`
          : `Constancia del PLAME (0601) de ${mesDe(c.periodo)} · N° de orden ${c.orden}: ${c.trabajadores ?? "?"} trabajador(es), ${c.cuarta ?? 0} de 4ta · ${lista} · total ${soles(c.total)}. Alimenta: Agente Planilla.`,
          { periodo: c.periodo, datos: { "N° de orden": c.orden, Total: c.total } });
        return;
      }
      if (cls === "recepcionVentas" || cls === "recepcionCompras") {
        const r = leerRecepcion(texto);
        if (r && otroRuc(r.ruc, texto)) { no(deOtro(r.ruc)); return; }
        if (!r || !r.bloque || !/^\d{6}$/.test(r.periodo)) { ok("sire", "Constancia de recepción del SIRE registrada (no se pudieron leer sus totales)."); return; }
        if (!recepciones.some((x) => x.libro === r.libro && x.periodo === r.periodo)) recepciones.push(r);
        ok("sire", `Constancia de recepción del registro de ${r.libro} de ${mesDe(r.periodo)}: ${r.registros} comprobantes, base ${soles(r.bloque.baseImponible)}, IGV ${soles(r.bloque.igv)}, total ${soles(r.bloque.importeTotal)}${r.anotacion ? ` · ${r.anotacion}` : ""}. Alimenta: SIRE del mes.`, { periodo: r.periodo });
        return;
      }
      if (cls === "propuestaCasillas") { ok("sire", "Propuesta de casillas del SIRE (vista comparada): registrada."); return; }
      if (cls !== "casillas621" && esPdfPlame(texto)) {
        const l = leerPlamePdf(texto);
        if (otroRuc(l.ruc, texto)) { no(deOtro(l.ruc)); return; }
        if (l.datos.length) { porMes.push({ periodo: l.periodo ?? "", datos: l.datos }); origenes.add(`PLAME en PDF${l.periodo ? ` de ${mesDe(l.periodo)}` : ""}`); if (l.periodo && l.periodo > periodoPlanilla) periodoPlanilla = l.periodo; }
        ok("plame", l.datos.length ? `PLAME: ${l.datos.length} trabajador(es) leídos. Alimenta: Planilla.` : `PLAME registrado. ${l.nota ?? ""}`, { periodo: l.periodo });
        return;
      }
      const clase = cls === "casillas621" ? "pdt621" : clasificarDocumento(texto, a.nombre);
      if (clase === "pdt621") {
        // Casillas: las del texto en columnas (más completas y con signo) o, si no hay, las del lector de siempre.
        const d = parseDeclaracion(texto);
        const cab = cabecera621(texto);
        const cas = layout ? casillasDeLayout(layout) : [];
        const casillas = cas.length > d.casillas.length ? cas : d.casillas;
        const ruc = cab.ruc ?? d.ruc, periodo = /^\d{6}$/.test(cab.periodo) ? cab.periodo : d.periodo;
        if (otroRuc(ruc, texto)) { no(deOtro(ruc)); return; }
        if (!/^\d{6}$/.test(periodo)) { ok("pdt621", "PDT 621 sin periodo detectado: registrado; cárgalo en Declaraciones de la ficha para indicar el mes."); return; }
        const pos = casillas.map((c) => ({ ...c, monto: Math.abs(c.monto) }));
        const vd = detalleVentas(pos), cd = detalleCompras(pos);
        const decl: DeclaracionMensual = {
          id: newId(), periodo, ruc, formulario: "621", ventasBase: r2(vd.reduce((s, c) => s + c.base, 0)), ventasIgv: pos.find((c) => c.codigo === "131")?.monto ?? r2(vd.reduce((s, c) => s + c.igv, 0)), ventasDetalle: vd,
          comprasBase: r2(cd.reduce((s, c) => s + c.base, 0)), comprasIgv: r2(cd.reduce((s, c) => s + c.igv, 0)), comprasDetalle: cd, casillas, fuente: "pdf", archivoNombre: nombre, cargadoAt: base.at,
        };
        await addDeclaracion(cliente.id, decl);
        declaradas.push(decl);
        const cr = creditosDe621(decl);
        const sig = periodo.endsWith("12") ? `${Number(periodo.slice(0, 4)) + 1}01` : String(Number(periodo) + 1);
        ok("pdt621", `PDT 621 de ${mesDe(periodo)} (${casillas.length} casillas): ventas ${soles(decl.ventasBase)} · compras ${soles(decl.comprasBase)}. ${cr?.hay ? `Deja para ${mesDe(sig)}: ${cr.detalle.join(" · ")}.` : "No deja saldo a favor ni percepciones."} Alimenta: Proyección y Declaración vs SIRE.`,
          { periodo, datos: { "Ventas (base)": decl.ventasBase, "IGV ventas": decl.ventasIgv, "Compras (base)": decl.comprasBase, "IGV compras": decl.comprasIgv, Casillas: casillas.length } });
      } else if (clase === "dj-anual" && pdf) {
        const an = parseAnual(await extraerFilasPdf(pdf));
        if (otroRuc(an.ruc, texto)) { no(deOtro(an.ruc)); return; }
        if (!/^\d{4}$/.test(an.ejercicio ?? "")) { ok("dj-anual", "DJ anual sin ejercicio detectado: registrada; cárgala en la ficha (DJ anual)."); return; }
        await addDeclaracionAnual(cliente.id, { ...an, id: newId(), fuente: "pdf", archivoNombre: nombre, cargadoAt: base.at });
        ok("dj-anual", `DJ anual ${an.ejercicio}: ${Object.keys(an.valores).length} casillas leídas. Alimenta: comparativo año vs año e informe de gerencia.`, { periodo: an.ejercicio, datos: { Casillas: Object.keys(an.valores).length } });
      } else if (clase === "pago") {
        const pg = leerPago(texto);
        ok("pago", Object.keys(pg.datos).length ? `Constancia de pago · ${Object.entries(pg.datos).map(([k, v]) => `${k}: ${typeof v === "number" ? soles(v) : v}`).join(" · ")}` : "Constancia de pago registrada (no se reconocieron sus datos).", { periodo: pg.periodo, datos: pg.datos });
      } else ok("otro", `Documento registrado; no es de un tipo que alimente a otro agente. Empieza: «${limpio(texto, 90)}…»`);
    };

    try {
      if (e === "pdf") {
        if (a.data.length > MAX_PDF) { no("Supera los 15 MB."); continue; }
        const layout = await textoLayoutPdf(a.data);
        const texto = layout.trim() ? layout : await extraerTextoPdf(a.data);
        if (!texto.trim()) { ok("otro", "PDF sin texto (escaneo): quedó registrado, pero no se pudo leer."); continue; }
        await tratarTexto(texto, layout.trim() ? layout : "", a.data);
        continue;
      }
      if (a.data.length > MAX_OTRO) { no("Supera los 8 MB."); continue; }
      if (e === "docx") {
        const d = leerDocx(a.data, nombre);
        const texto = [...d.lineas, ...d.hojas.flatMap((h) => h.rows.map((r) => r.map((c) => String(c ?? "")).join("   ")))].join("\n");
        if (!texto.trim()) { ok("otro", "Word sin texto (solo imágenes): quedó registrado, pero no se pudo leer."); continue; }
        await tratarTexto(texto, "", null);
        continue;
      }
      if (e === "xlsx" || e === "xlsm" || e === "xls") {
        const hallado: string[] = [], tipos: TipoDocumento[] = [];
        if (e !== "xls") {
          const pl = await leerPlanillaExcel(a.data).catch(() => null);
          if (pl?.trabajadores.length) { fuentes.planilla.push(pl.trabajadores); origenes.add("planilla en Excel"); hallado.push(`planilla con ${pl.trabajadores.length} trabajador(es) (hoja «${pl.hoja}») → Planilla`); tipos.push("planilla"); }
          else {
            const af = await leerAfpnetExcel(a.data).catch(() => []);
            if (af.length) { fuentes.afpnet.push(af); origenes.add("archivo de AFPnet"); hallado.push(`archivo de AFPnet con ${af.length} afiliado(s) → Planilla`); tipos.push("afpnet"); }
          }
          const det = await leerDetalleRecibos(a.data).catch(() => null);
          if (det?.recibos.length) {
            const p = periodoDeRecibos(prepararPlame(det.recibos).recibos);
            if (p) { rh[p] = det.recibos.slice(0, 1500).map(guardarRecibo); hallado.push(`${det.recibos.length} recibo(s) por honorarios de ${mesDe(p)} → PLAME (.ps4 y .4ta)`); tipos.push("honorarios"); }
          }
        }
        const hojas = await (e === "xls" ? matricesDeXls(a.data) : matricesDeExcel(a.data)).catch(() => [] as HojaMatriz[]);
        const rechazo = tomarHojas(hallazgosDe(hojas), hallado, tipos);
        if (rechazo) { no(rechazo); continue; }
        if (hallado.length) ok(tipos[0], `Excel con ${hojas.length || 1} hoja(s): ${hallado.join("; ")}.`);
        else ok("otro", `Excel registrado (${hojas.length} hoja(s): ${hojas.map((h) => h.hoja).slice(0, 8).join(", ")}); no se reconoció nada que alimente a otro agente.`);
        continue;
      }
      if (["rem", "ide", "tra", "per", "jor", "snl", "ps4", "4ta"].includes(e)) {
        const dn = datosDeNombre(a.nombre);
        if (otroRuc(dn.ruc)) { no(deOtro(dn.ruc)); continue; }
        const texto = a.data.toString("latin1");
        if (e === "rem") {
          const d = leerRem(texto, dn.periodo);
          if (!d.length) { ok("plame", "Archivo .rem del PLAME registrado (no se reconocieron remuneraciones)."); continue; }
          porMes.push({ periodo: dn.periodo ?? "", datos: d }); origenes.add(`PLAME .rem${dn.periodo ? ` de ${mesDe(dn.periodo)}` : ""}`); if (dn.periodo && dn.periodo > periodoPlanilla) periodoPlanilla = dn.periodo;
          ok("plame", `PLAME (remuneraciones): ${d.length} trabajador(es) con su básico y régimen. Alimenta: Planilla.`, { periodo: dn.periodo });
        } else if (e === "ide" || e === "tra" || e === "per") {
          const d = e === "ide" ? leerIde(texto) : e === "tra" ? leerTra(texto) : leerPer(texto);
          if (!d.length) { ok("tregistro", `Archivo .${e} del T-Registro registrado (no se reconocieron datos).`); continue; }
          fuentes[e].push(d); origenes.add("T-Registro");
          ok("tregistro", `T-Registro (.${e}): ${d.length} registro(s) — ${e === "ide" ? "apellidos y nombres" : e === "tra" ? "CUSPP y remuneración básica" : "régimen pensionario y bajas"}. Alimenta: Planilla.`);
        } else ok("plame", `Archivo de PLAME (.${e}) registrado${dn.periodo ? `, ${mesDe(dn.periodo)}` : ""}: ${texto.split(/\r?\n/).filter((l) => l.trim()).length} línea(s).`, { periodo: dn.periodo });
        continue;
      }
      if (e === "txt" || e === "csv" || e === "") {
        const texto = a.data.toString("utf8").includes("�") ? a.data.toString("latin1") : a.data.toString("utf8");
        const lineas = texto.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
        const sep = lineas[0]?.includes("|") ? "|" : lineas[0]?.includes(";") ? ";" : lineas[0]?.includes("\t") ? "\t" : ",";
        const tabla = tablaSire(lineas.slice(0, 20001).map((l) => l.split(sep).map((c) => c.trim())));
        // Nombre del registro: LE<RUC><AAAAMM>00<libro>… (080400 compras, 140400 ventas).
        const le = /LE(\d{11})(\d{6})/i.exec(a.nombre.split("/").pop() ?? "");
        if (le && otroRuc(le[1])) { no(deOtro(le[1])); continue; }
        if (tabla?.filas.length) {
          const m = tomarSire(tabla, nombre, 2, le?.[2] ?? "");
          if (m) { if (/no se cargó/.test(m)) no(m[0].toUpperCase() + m.slice(1) + "."); else ok("sire", `SIRE · ${m}. Alimenta: Detalle SIRE y proyección.`, { periodo: le?.[2] }); continue; }
        }
        if (tabla) { ok("sire", `Registro del SIRE sin comprobantes${le ? ` (${mesDe(le[2])})` : ""}: registrado.`, { periodo: le?.[2] }); continue; }
        if (/^REPORTE DE /i.test(lineas[0] ?? "")) { ok("sire", `${limpio(lineas[0], 80)}${le ? ` · ${mesDe(le[2])}` : ""}: registrado.`, { periodo: le?.[2] }); continue; }
        ok("otro", `Texto registrado (${lineas.length} línea(s)). Empieza: «${limpio(lineas[0] ?? "", 90)}»`);
        continue;
      }
      ok("otro", `Archivo guardado en la bandeja. El formato .${e || "?"} no se lee${e === "doc" ? ": guárdalo como .docx" : /^(jpe?g|png|heic|webp|gif|bmp|tiff?)$/.test(e) ? " (imagen): si es un documento, súbelo en PDF con texto" : ""}.`);
    } catch { no("No se pudo leer el archivo (puede estar dañado o protegido)."); }
  }

  // ---- SIRE: detalle del periodo y resumen (constancia de recepción o suma del detalle) ----
  for (const s of sire.values()) await setSireDetalleCache(cliente.id, s.tipo, s.periodo, { columnas: s.columnas, filas: s.filas, comprobantes: s.bloque.comprobantes });
  const periodosSire = new Set<string>([...Array.from(sire.values()).map((s) => s.periodo), ...recepciones.map((r) => r.periodo)]);
  for (const p of periodosSire) {
    const act = (await getCliente(cliente.id)) ?? cliente;
    const previo = (act.sire ?? []).find((x) => x.periodo === p);
    const rv = recepciones.find((r) => r.periodo === p && r.libro === "ventas"), rc = recepciones.find((r) => r.periodo === p && r.libro === "compras");
    // Manda la constancia de recepción; sin ella, lo que ya había; y si no había nada, la suma del detalle.
    const ventas = rv?.bloque ?? previo?.ventas ?? sire.get(`ventas-${p}`)?.bloque, compras = rc?.bloque ?? previo?.compras ?? sire.get(`compras-${p}`)?.bloque;
    if (!ventas && !compras) continue;
    const resumen: SireResumen = {
      periodo: p, ventas: ventas ?? VACIO, compras: compras ?? VACIO,
      presentadoVentas: rv ? rv.aceptada : previo?.presentadoVentas ?? false, presentadoCompras: rc ? rc.aceptada : previo?.presentadoCompras ?? false,
      fuente: "oficial", consultadoAt: new Date().toISOString(),
    };
    if (rv || rc || !previo) await setSireResumen(cliente.id, resumen);
  }

  // ---- NPS y constancias: lo que falta pagar y lo que consta declarado ----
  if (npsLeidos.length || constancias.length) {
    await patchKallpa(cliente.id, (k) => {
      if (npsLeidos.length) {
        const todos = new Map((k.nps ?? []).map((n) => [n.nps, n]));
        for (const n of npsLeidos) todos.set(n.nps, { nps: n.nps, periodo: n.periodo, hasta: n.hasta, total: n.total, tributos: n.tributos.map(({ codigo, nombre, monto }) => ({ codigo, nombre, monto })), at: new Date().toISOString() });
        k.nps = Array.from(todos.values()).sort((x, y) => y.at.localeCompare(x.at)).slice(0, 24);
      }
      if (constancias.length) {
        const d = { ...(k.declarado ?? {}) };
        for (const c of constancias) {
          const g = { orden: c.orden, fecha: c.fecha, total: c.total, tributos: c.tributos.map(({ codigo, nombre, monto }) => ({ codigo, nombre, monto })), at: new Date().toISOString(), ...(c.formulario === "0601" ? { trabajadores: c.trabajadores, cuarta: c.cuarta } : {}) };
          d[c.periodo] = { ...(d[c.periodo] ?? {}), [c.formulario === "0621" ? "f621" : "f601"]: g };
        }
        k.declarado = Object.fromEntries(Object.entries(d).sort((x, y) => y[0].localeCompare(x[0])).slice(0, 24));
      }
    });
  }

  // ---- Datos del periodo declarado → proyección (solo si nadie los guardó a mano) ----
  // Régimen de renta por el código de tributo (3121 = MYPE, 3111 = General, 3311 = RER) y, del detalle de
  // casillas, el coeficiente (380), el saldo a favor anterior (145), percepciones (171 + 168) y retenciones (179 + 176).
  const regimenes = new Map<string, NonNullable<ReturnType<typeof regimenDeTributo>>>();
  for (const t of [...constancias.flatMap((c) => c.tributos), ...npsLeidos.flatMap((n) => n.tributos)]) { const r = regimenDeTributo(t.codigo); if (r && /^\d{6}$/.test(t.periodo)) regimenes.set(t.periodo, r); }
  for (const p of new Set<string>([...regimenes.keys(), ...declaradas.map((d) => d.periodo)])) {
    const act = (await getCliente(cliente.id)) ?? cliente;
    if (act.planeamiento?.[p]) continue;
    const d = declaradas.find((x) => x.periodo === p);
    const cas = (cod: string) => Math.abs(d?.casillas.find((c) => c.codigo === cod)?.monto ?? 0);
    const e = armarProyeccion(act, p, hoyLima()).entradas;
    const coef = cas("380") > 0 && cas("380") < 1 ? r2(cas("380") * 100) : null;
    await setPlaneamiento(cliente.id, p, {
      ...e, regimen: regimenes.get(p) ?? e.regimen, ...(d ? { coeficiente: coef, saldoFavorIgv: cas("145"), percepciones: r2(cas("171") + cas("168")), retenciones: r2(cas("179") + cas("176")), saldoFavorRenta: cas("303") } : {}),
      at: new Date().toISOString(),
    });
  }

  // ---- Trabajadores detectados → planilla ----
  let planilla: string | null = null;
  const mensuales = porMes.sort((x, y) => y.periodo.localeCompare(x.periodo)).map((x) => x.datos);
  const orden = [...fuentes.planilla, ...mensuales, ...fuentes.per, ...fuentes.ide, ...fuentes.tra, ...fuentes.afpnet];
  if (orden.length) {
    const det = unirTrabajadores(orden);
    const origen = Array.from(origenes).join(" + ");
    const act = (await getCliente(cliente.id)) ?? cliente;
    const extra = `${det.bajas.length ? ` De baja (no se cargan): ${det.bajas.slice(0, 6).join(", ")}.` : ""}${det.variables.length ? ` Ingresos variables del mes que NO se cargan a la planilla fija: ${det.variables.slice(0, 6).join("; ")}.` : ""}`;
    const porConfirmar = det.trabajadores.filter((t) => t.porConfirmar).length;
    if (!det.trabajadores.length) planilla = `No se pudo armar ningún trabajador con ${origen}.${extra}`;
    else if (!act.planilla?.trabajadores?.length) {
      await setPlanilla(cliente.id, { ...(act.planilla ?? {}), trabajadores: det.trabajadores, at: new Date().toISOString() });
      planilla = `Planilla fija creada con ${det.trabajadores.length} trabajador(es) desde ${origen}.${porConfirmar ? ` ${porConfirmar} con datos por confirmar (salen marcados en Planilla).` : ""}${extra}`;
    } else {
      const c = compararTrabajadores(act.planilla.trabajadores, det.trabajadores);
      if (!c.nuevos.length && !c.cambios.length) {
        planilla = `Los ${det.trabajadores.length} trabajador(es) de ${origen} coinciden con la planilla guardada.${c.ausentes.length ? ` En la planilla hay ${c.ausentes.length} que no figuran en los documentos: ${c.ausentes.slice(0, 6).join(", ")}.` : ""}${extra}`;
        await patchKallpa(cliente.id, (k) => { delete k.propuesta; });
      } else {
        await patchKallpa(cliente.id, (k) => { k.propuesta = { at: new Date().toISOString(), origen, ...(periodoPlanilla ? { periodo: periodoPlanilla } : {}), trabajadores: det.trabajadores, bajas: det.bajas.slice(0, 50) }; });
        planilla = `${origen}: ${c.nuevos.length} trabajador(es) nuevo(s) y ${c.cambios.length} con cambios frente a la planilla guardada. Revísalo en el Agente Planilla y pulsa «Actualizar la planilla».${extra}`;
      }
    }
  }
  if (Object.keys(rh).length) {
    await patchKallpa(cliente.id, (k) => {
      const todo = { ...(k.rh ?? {}) };
      for (const [p, recibos] of Object.entries(rh)) todo[p] = { at: new Date().toISOString(), recibos };
      k.rh = Object.fromEntries(Object.entries(todo).sort((x, y) => y[0].localeCompare(x[0])).slice(0, 3));
    });
  }
  if (nuevos.length) await patchKallpa(cliente.id, (k) => { k.documentos = [...nuevos, ...(k.documentos ?? [])].slice(0, MAX_DOCUMENTOS); });
  // Lo que se cargó al SIRE, en una línea para la pantalla.
  const sireNota = sire.size || recepciones.length
    ? `SIRE de ${Array.from(periodosSire).sort().map(mesDe).join(", ")}: ${[...Array.from(sire.values()).map((s) => `detalle de ${s.tipo} (${s.bloque.comprobantes})`), ...recepciones.map((r) => `constancia de ${r.libro}`)].join(" · ")} cargado: la proyección y el borrador del PDT 621 de ese mes ya tienen datos.`
    : null;
  return { resultados, avisos, planilla, sire: sireNota };
}
