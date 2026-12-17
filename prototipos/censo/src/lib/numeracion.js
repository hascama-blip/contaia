// Numeración de los asociados que no tienen N° de padrón. Lógica pura: arma el plan (a quién, en
// qué orden y con qué N°) para revisarlo en pantalla; src/api/numeracion.js lo guarda.
//
// Reglas:
//  - Se listan los asociados sin N° de verdad (vacío o «S/N-…» del libro), menos los
//    «Transferido» (cedieron su N° al vender: quedan como «ex N°»).
//  - Vienen marcados para numerar los vigentes que hoy tienen al menos un stand a su nombre. Los
//    demás (sin stands, fallecidos, inactivos) salen sin marcar y con el motivo: se pueden marcar.
//  - Orden: por la fecha en que cada uno entró al padrón: su fecha de ingreso; si no la tiene,
//    la fecha desde la que es suyo su stand más antiguo; si tampoco, el día en que se agregó su
//    ficha al portal. A igual fecha: «S/N-1» antes que «S/N-2», luego el alta y los apellidos.
//  - Números: consecutivos desde el siguiente al mayor N° usado alguna vez (vigente o cedido).
//    Los que ya están en uso se saltan: nunca se repite uno.
import { tieneNumero, nombreCompleto, standsPorAsociado } from "./padron.js";

const esFecha = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));

/** "226", "0226" o "226-A" → 226; "S/N-3" o "" → null. */
export function enteroDeNumero(v) {
  const m = /^\s*(\d{1,7})/.exec(String(v ?? ""));
  return m ? Number(m[1]) : null;
}

export const ORDENES = {
  ingreso: "Por fecha de ingreso al padrón (si falta, la fecha en que se agregó)",
  alta: "Por el orden en que se agregó la ficha al portal",
  apellidos: "Por apellidos y nombres",
};

export const ORIGEN_FECHA = { ingreso: "Fecha de ingreso", stand: "Dueño del stand desde", alta: "Ficha agregada el" };

/** N° usados alguna vez: los vigentes y los que alguien cedió al vender. */
export function numerosUsados(asociados) {
  const usados = new Set();
  const sumar = (v) => { const n = enteroDeNumero(v); if (n !== null) usados.add(n); };
  for (const a of asociados) {
    if (tieneNumero(a)) sumar(a.numero);
    for (const h of a.numeroHistorial || []) sumar(h.numero);
  }
  return usados;
}

/** El siguiente al mayor N° usado (1 si el padrón aún no tiene números). */
export function siguienteNumero(asociados) {
  let mayor = 0;
  for (const n of numerosUsados(asociados)) if (n > mayor) mayor = n;
  return mayor + 1;
}

/** Día (hora de Lima) de una marca de tiempo ISO, o "". */
function diaDe(marca) {
  const ms = Date.parse(marca || "");
  return Number.isFinite(ms) ? new Date(ms - 5 * 3600e3).toISOString().slice(0, 10) : "";
}

/** Cuándo entró al padrón y de dónde sale ese dato. */
export function fechaReferencia(a, suyos) {
  if (esFecha(a.fechaIngreso)) return { fecha: a.fechaIngreso, origen: "ingreso" };
  const desde = (suyos || []).map((s) => s.propietarioDesde).filter(esFecha).sort()[0];
  if (desde) return { fecha: desde, origen: "stand" };
  const alta = diaDe(a.creadoAt);
  return alta ? { fecha: alta, origen: "alta" } : { fecha: "", origen: "" };
}

function motivoSinMarcar(a, suyos) {
  if (a.estado === "fallecido") return "Figura como fallecido";
  if (a.estado === "inactivo") return "Figura como inactivo";
  if (!suyos.length) return "No tiene stands a su nombre";
  return "";
}

const apellidosNombres = (a) => `${a.apellidoPaterno || ""} ${a.apellidoMaterno || ""} ${a.nombres || ""}`.trim();
const indiceSN = (a) => { const m = /^\s*s\/n\D*(\d+)/i.exec(String(a.numero || "")); return m ? Number(m[1]) : Infinity; };

function comparar(orden) {
  const porNombre = (x, y) => apellidosNombres(x.a).localeCompare(apellidosNombres(y.a), "es", { sensitivity: "base" });
  const porAlta = (x, y) => String(x.a.creadoAt || "9").localeCompare(String(y.a.creadoAt || "9"));
  if (orden === "apellidos") return porNombre;
  if (orden === "alta") return (x, y) => porAlta(x, y) || porNombre(x, y);
  return (x, y) => (x.ref.fecha || "9999").localeCompare(y.ref.fecha || "9999") || indiceSN(x.a) - indiceSN(y.a) || porAlta(x, y) || porNombre(x, y);
}

/**
 * Plan de numeración.
 * @param {object[]} asociados
 * @param {object[]} stands
 * @param {{ orden?: "ingreso"|"alta"|"apellidos", desde?: number|null, marcas?: Record<string, boolean> }} op
 *   `marcas` cambia a mano lo que viene marcado (id → sí/no).
 * @returns {{ filas: object[], desde: number, siguiente: number, marcados: number, transferidos: number, primero: number|null, ultimo: number|null }}
 *   fila: { id, a, nombre, antes, stands: string[], ref: {fecha, origen}, motivo, marcado, numero: number|null }
 */
export function planNumeracion(asociados, stands, { orden = "ingreso", desde = null, marcas = {} } = {}) {
  const mapa = standsPorAsociado(stands);
  const usados = numerosUsados(asociados);
  const siguiente = siguienteNumero(asociados);
  const inicio = Number.isInteger(desde) && desde >= 1 ? desde : siguiente;
  let transferidos = 0;
  const filas = [];
  for (const a of asociados) {
    if (tieneNumero(a)) continue;
    if (a.estado === "transferido") { transferidos++; continue; }
    const suyos = mapa.get(a.id) || [];
    const motivo = motivoSinMarcar(a, suyos);
    filas.push({
      id: a.id, a, nombre: nombreCompleto(a), antes: String(a.numero || "").trim(),
      stands: suyos.map((s) => s.codigo), ref: fechaReferencia(a, suyos), motivo,
      marcado: a.id in marcas ? Boolean(marcas[a.id]) : !motivo, numero: null,
    });
  }
  filas.sort(comparar(orden));
  let n = inicio, primero = null, ultimo = null, marcados = 0;
  for (const f of filas) {
    if (!f.marcado) continue;
    while (usados.has(n)) n++;
    f.numero = n;
    if (primero === null) primero = n;
    ultimo = n;
    marcados++;
    n++;
  }
  return { filas, desde: inicio, siguiente, marcados, transferidos, primero, ultimo };
}

/**
 * La última numeración aplicada que aún se puede deshacer: los asociados que conservan el N° que
 * recibieron en ese lote. null si no hay ninguna.
 * @returns {{ lote:string, fecha:string, filas: object[] }|null}
 */
export function ultimaNumeracion(asociados) {
  let lote = "";
  for (const a of asociados) if (a.numeroAsignado?.lote && a.numeroAsignado.lote > lote) lote = a.numeroAsignado.lote;
  if (!lote) return null;
  const filas = asociados
    .filter((a) => a.numeroAsignado?.lote === lote && tieneNumero(a) && String(a.numero) === String(a.numeroAsignado.numero))
    .sort((x, y) => enteroDeNumero(x.numero) - enteroDeNumero(y.numero));
  return filas.length ? { lote, fecha: filas[0].numeroAsignado.fecha || diaDe(lote), filas } : null;
}
