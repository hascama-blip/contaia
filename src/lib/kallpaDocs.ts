// ============================================================
//  Kallpa Green Manager — Agente Documentos: recibe, reconoce y reparte
// ============================================================
// Recibe archivos sueltos o un ZIP con carpetas (pedido del dueño), reconoce qué es cada uno y
// alimenta al módulo que lo necesita:
//   · PDT 621 (PDF)            → Declaraciones de la ficha + créditos (saldo a favor, percepciones) para la proyección
//   · DJ anual 710 (PDF)       → DJ anual de la ficha (comparativo año vs año)
//   · Constancia de pago / NPS → bandeja (NPS, tributo, periodo, importe)
//   · PLAME (PDF R08/R01, .rem), T-Registro (.ide .tra .per), Excel de AFPnet, Excel de planilla
//                              → TRABAJADORES para la planilla fija (plameLectura.ts)
//   · Detalle de recibos por honorarios (Excel) → recibos del periodo para el PLAME (.ps4 / .4ta)
// Trabajadores: si la empresa NO tiene planilla, se crea con lo detectado; si ya tiene, queda una
// PROPUESTA (`kallpa.propuesta`) con lo que cambiaría y se aplica con un botón (no pisa nada sola).

import type { Cliente } from "./types";
import { addDeclaracion, addDeclaracionAnual, getCliente, newId, patchKallpa, setPlanilla } from "./db";
import { extraerTextoPdf, parseDeclaracion } from "./declaracion";
import { extraerFilasPdf, parseAnual } from "./declaracionAnual";
import { clasificarDocumento, creditosDe621, leerPago, mesDe, MAX_DOCUMENTOS, type DocumentoKallpa, type ReciboGuardado, type TipoDocumento } from "./kallpa";
import { compararTrabajadores, datosDeNombre, esPdfPlame, leerIde, leerPer, leerPlamePdf, leerRem, leerTra, unirTrabajadores, type DatoTrabajador } from "./plameLectura";
import { leerAfpnetExcel, leerDetalleRecibos, leerPlanillaExcel } from "./planillaExcel";
import { periodoDeRecibos, prepararPlame } from "./plameHonorarios";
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
}

/** Procesa un lote de archivos de UNA empresa. `periodo` = el mes que se está viendo (para ubicar sin fecha). */
export async function procesarDocumentos(
  cliente: Cliente, entradas: ArchivoEntrada[], opc: { permiteOtroRuc: boolean; por?: string },
): Promise<ResumenLote> {
  const { archivos, avisos } = expandir(entradas);
  const resultados: ResultadoDoc[] = [];
  const nuevos: DocumentoKallpa[] = [];
  // Trabajadores: cada fuente en su nivel de prioridad (la planilla en Excel manda; AFPnet al final).
  const fuentes: { planilla: DatoTrabajador[][]; per: DatoTrabajador[][]; ide: DatoTrabajador[][]; tra: DatoTrabajador[][]; afpnet: DatoTrabajador[][] } =
    { planilla: [], per: [], ide: [], tra: [], afpnet: [] };
  // Lo que trae sueldos por mes (PLAME en PDF y .rem): manda el mes más reciente.
  const porMes: { periodo: string; datos: DatoTrabajador[] }[] = [];
  const origenes = new Set<string>();
  let periodoPlanilla = "";
  const rh: Record<string, ReciboGuardado[]> = {};
  const otroRuc = (ruc?: string, texto = "") => !opc.permiteOtroRuc && Boolean(ruc) && ruc !== cliente.ruc && !texto.replace(/\s/g, "").includes(cliente.ruc);

  for (const a of archivos) {
    const nombre = rutaCorta(a.nombre) || "documento";
    const e = ext(a.nombre);
    const base = { id: newId(), nombre, at: new Date().toISOString(), por: opc.por };
    const ok = (tipo: TipoDocumento, mensaje: string, doc?: Partial<DocumentoKallpa>) => { resultados.push({ archivo: nombre, ok: true, tipo, mensaje }); nuevos.push({ ...base, tipo, nota: mensaje, ...(doc ?? {}) }); };
    const no = (mensaje: string) => resultados.push({ archivo: nombre, ok: false, mensaje });
    try {
      if (e === "pdf") {
        if (a.data.length > MAX_PDF) { no("Supera los 15 MB."); continue; }
        const texto = await extraerTextoPdf(a.data);
        if (!texto.trim()) { ok("otro", "PDF sin texto (escaneo): quedó registrado, pero no se pudo leer."); continue; }
        if (esPdfPlame(texto)) {
          const l = leerPlamePdf(texto);
          if (otroRuc(l.ruc, texto)) { no(`Es de otro RUC (${l.ruc}); esta empresa es ${cliente.ruc}. No se cargó.`); continue; }
          if (l.datos.length) { porMes.push({ periodo: l.periodo ?? "", datos: l.datos }); origenes.add(`PLAME en PDF${l.periodo ? ` de ${mesDe(l.periodo)}` : ""}`); if (l.periodo && l.periodo > periodoPlanilla) periodoPlanilla = l.periodo; }
          ok("plame", l.datos.length ? `PLAME: ${l.datos.length} trabajador(es) leídos. Alimenta: Planilla.` : `PLAME registrado. ${l.nota ?? ""}`, { periodo: l.periodo });
          continue;
        }
        const clase = clasificarDocumento(texto, a.nombre);
        if (clase === "pdt621") {
          const d = parseDeclaracion(texto);
          if (otroRuc(d.ruc, texto)) { no(`Es de otro RUC (${d.ruc}); esta empresa es ${cliente.ruc}. No se cargó.`); continue; }
          if (!/^\d{6}$/.test(d.periodo)) { ok("pdt621", "PDT 621 sin periodo detectado: registrado; cárgalo en Declaraciones de la ficha para indicar el mes."); continue; }
          await addDeclaracion(cliente.id, { ...d, id: newId(), fuente: "pdf", archivoNombre: nombre, cargadoAt: base.at });
          const cr = creditosDe621(d);
          const sig = d.periodo.endsWith("12") ? `${Number(d.periodo.slice(0, 4)) + 1}01` : String(Number(d.periodo) + 1);
          ok("pdt621", `PDT 621 de ${mesDe(d.periodo)}: ventas ${soles(d.ventasBase)} · compras ${soles(d.comprasBase)}. ${cr?.hay ? `Deja para ${mesDe(sig)}: ${cr.detalle.join(" · ")}.` : "No deja saldo a favor ni percepciones."} Alimenta: Proyección y Declaración vs SIRE.`,
            { periodo: d.periodo, datos: { "Ventas (base)": d.ventasBase, "IGV ventas": d.ventasIgv, "Compras (base)": d.comprasBase, "IGV compras": d.comprasIgv, Casillas: d.casillas.length } });
        } else if (clase === "dj-anual") {
          const an = parseAnual(await extraerFilasPdf(a.data));
          if (otroRuc(an.ruc, texto)) { no(`Es de otro RUC (${an.ruc}); esta empresa es ${cliente.ruc}. No se cargó.`); continue; }
          if (!/^\d{4}$/.test(an.ejercicio ?? "")) { ok("dj-anual", "DJ anual sin ejercicio detectado: registrada; cárgala en la ficha (DJ anual)."); continue; }
          await addDeclaracionAnual(cliente.id, { ...an, id: newId(), fuente: "pdf", archivoNombre: nombre, cargadoAt: base.at });
          ok("dj-anual", `DJ anual ${an.ejercicio}: ${Object.keys(an.valores).length} casillas leídas. Alimenta: comparativo año vs año e informe de gerencia.`, { periodo: an.ejercicio, datos: { Casillas: Object.keys(an.valores).length } });
        } else if (clase === "pago") {
          const pg = leerPago(texto);
          ok("pago", Object.keys(pg.datos).length ? `Constancia de pago · ${Object.entries(pg.datos).map(([k, v]) => `${k}: ${typeof v === "number" ? soles(v) : v}`).join(" · ")}` : "Constancia de pago registrada (no se reconocieron sus datos).", { periodo: pg.periodo, datos: pg.datos });
        } else ok("otro", "Documento registrado (no es PDT 621, DJ anual, PLAME ni constancia de pago).");
        continue;
      }
      if (a.data.length > MAX_OTRO) { no("Supera los 8 MB."); continue; }
      if (e === "xlsx") {
        const pl = await leerPlanillaExcel(a.data).catch(() => null);
        if (pl?.trabajadores.length) {
          fuentes.planilla.push(pl.trabajadores);
          origenes.add("planilla en Excel");
          ok("planilla", `Planilla en Excel: ${pl.trabajadores.length} trabajador(es) (hoja «${pl.hoja}»). Alimenta: Planilla.`); continue;
        }
        const af = await leerAfpnetExcel(a.data).catch(() => []);
        if (af.length) { fuentes.afpnet.push(af); origenes.add("archivo de AFPnet"); ok("afpnet", `Archivo de AFPnet: ${af.length} afiliado(s) con CUSPP y remuneración. Alimenta: Planilla.`); continue; }
        const det = await leerDetalleRecibos(a.data).catch(() => null);
        if (det?.recibos.length) {
          const p = periodoDeRecibos(prepararPlame(det.recibos).recibos);
          if (!p) { ok("honorarios", `Detalle de honorarios con ${det.recibos.length} recibo(s), sin fechas reconocibles: registrado.`); continue; }
          rh[p] = det.recibos.slice(0, 1500).map((x) => ({
            fecha: x.fecha instanceof Date ? x.fecha.toISOString().slice(0, 10).split("-").reverse().join("/") : String(x.fecha ?? ""), td: String(x.td ?? ""), nro: String(x.nro ?? ""), estado: String(x.estado ?? ""),
            nroDocEmisor: String(x.nroDocEmisor ?? ""), nombre: String(x.nombre ?? "").slice(0, 80), moneda: String(x.moneda ?? ""), rentaBruta: String(x.rentaBruta ?? ""), impRenta: String(x.impRenta ?? ""), pendiente: String(x.pendiente ?? ""),
            ...(x.rentaBrutaSoles != null ? { rentaBrutaSoles: x.rentaBrutaSoles } : {}),
          }));
          ok("honorarios", `Recibos por honorarios de ${mesDe(p)}: ${det.recibos.length}. Alimenta: PLAME (.ps4 y .4ta).`, { periodo: p }); continue;
        }
        ok("otro", "Excel registrado (no es planilla, archivo de AFPnet ni detalle de honorarios)."); continue;
      }
      if (["rem", "ide", "tra", "per", "jor", "snl", "ps4", "4ta"].includes(e)) {
        const dn = datosDeNombre(a.nombre);
        if (otroRuc(dn.ruc)) { no(`Es de otro RUC (${dn.ruc}); esta empresa es ${cliente.ruc}. No se cargó.`); continue; }
        const texto = a.data.toString("latin1");
        if (e === "rem") {
          const d = leerRem(texto, dn.periodo);
          if (!d.length) { no("No se reconocieron remuneraciones en el .rem."); continue; }
          porMes.push({ periodo: dn.periodo ?? "", datos: d }); origenes.add(`PLAME .rem${dn.periodo ? ` de ${mesDe(dn.periodo)}` : ""}`); if (dn.periodo && dn.periodo > periodoPlanilla) periodoPlanilla = dn.periodo;
          ok("plame", `PLAME (remuneraciones): ${d.length} trabajador(es) con su básico y régimen. Alimenta: Planilla.`, { periodo: dn.periodo });
        } else if (e === "ide" || e === "tra" || e === "per") {
          const d = e === "ide" ? leerIde(texto) : e === "tra" ? leerTra(texto) : leerPer(texto);
          if (!d.length) { no(`No se reconocieron datos en el .${e}.`); continue; }
          fuentes[e].push(d); origenes.add("T-Registro");
          ok("tregistro", `T-Registro (.${e}): ${d.length} registro(s) — ${e === "ide" ? "apellidos y nombres" : e === "tra" ? "CUSPP y remuneración básica" : "régimen pensionario y bajas"}. Alimenta: Planilla.`);
        } else ok("plame", `Archivo de PLAME (.${e}) registrado${dn.periodo ? `, ${mesDe(dn.periodo)}` : ""}: ${texto.split(/\r?\n/).filter((l) => l.trim()).length} línea(s).`, { periodo: dn.periodo });
        continue;
      }
      no("Tipo de archivo no reconocido (se reciben PDF, Excel .xlsx y archivos de PLAME / T-Registro).");
    } catch { no("No se pudo leer el archivo."); }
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
  return { resultados, avisos, planilla };
}
