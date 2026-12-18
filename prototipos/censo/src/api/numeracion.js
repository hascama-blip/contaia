// Guardar la numeración de los asociados sin N° (el plan sale de src/lib/numeracion.js) y
// deshacerla. Cada ficha guarda en `numeroAsignado` cómo recibió su N°: fecha, lote, quién y lo
// que tenía antes («S/N-3» o vacío), para poder verlo en la ficha y revertirlo.
import * as db from "../lib/db.js";
import { tieneNumero } from "../lib/padron.js";
import { numerosUsados, enteroDeNumero } from "../lib/numeracion.js";
import { ahoraISO, hoy } from "../lib/formato.js";

/**
 * Asigna los N° del plan, en su orden. Antes de escribir cada ficha relee lo último guardado: si
 * ya tiene N° (se lo pusieron mientras tanto) se salta, y si el N° previsto ya está en uso toma
 * el siguiente libre.
 * @param {{ id:string, numero:number, ref?:{fecha:string, origen:string} }[]} filas  las marcadas del plan
 * @param {{ asociados: object[], por: string|null, orden?: string, modo?: "numeracion"|"fichas", onAvance?: Function }} op
 *   `modo`: "numeracion" (la herramienta) o "fichas" (N° automático al cargar fichas o expedientes).
 * @returns {Promise<{ lote:string, asignados:{id:string, numero:string}[], saltados:{id:string, motivo:string}[] }>}
 */
export async function aplicarNumeracion(filas, { asociados, por = null, orden = "ingreso", modo = "numeracion", onAvance } = {}) {
  const ahora = ahoraISO(), hoyIso = hoy().iso;
  const usados = numerosUsados(asociados);
  const asignados = [], saltados = [];
  for (const [i, f] of filas.entries()) {
    onAvance?.(i + 1, filas.length);
    const a = await db.leerAsociado(f.id);
    if (!a) { saltados.push({ id: f.id, motivo: "La ficha ya no existe." }); continue; }
    if (tieneNumero(a)) {
      const n = enteroDeNumero(a.numero);
      if (n !== null) usados.add(n);
      saltados.push({ id: f.id, motivo: `Ya tiene el N° ${a.numero}.` });
      continue;
    }
    let n = Number(f.numero);
    if (!Number.isInteger(n) || n < 1) { saltados.push({ id: f.id, motivo: "N° no válido." }); continue; }
    while (usados.has(n)) n++;
    usados.add(n);
    const numero = String(n);
    await db.actualizarAsociado(f.id, {
      numero, numeroDesde: hoyIso,
      numeroAsignado: { numero, fecha: hoyIso, modo, orden, antes: String(a.numero || "").trim(), referencia: f.ref?.fecha || "", origen: f.ref?.origen || "", lote: ahora, por: por || null },
      actualizadoAt: ahoraISO(), actualizadoPor: por || null,
    });
    asignados.push({ id: f.id, numero });
  }
  return { lote: ahora, asignados, saltados };
}

/**
 * Deshace un lote de numeración: cada asociado que conserva el N° que recibió ahí vuelve a lo
 * que tenía antes. Quien ya cambió de N° (o lo cedió al vender) no se toca.
 * @returns {Promise<{ revertidos:number, intactos:number }>}
 */
export async function deshacerNumeracion(lote, { asociados, por = null, onAvance } = {}) {
  const delLote = asociados.filter((a) => a.numeroAsignado?.lote === lote);
  let revertidos = 0, intactos = 0;
  for (const [i, x] of delLote.entries()) {
    onAvance?.(i + 1, delLote.length);
    const a = await db.leerAsociado(x.id);
    const marca = a?.numeroAsignado;
    if (!a || marca?.lote !== lote || String(a.numero) !== String(marca.numero)) { intactos++; continue; }
    await db.actualizarAsociado(x.id, { numero: marca.antes || "", numeroDesde: null, numeroAsignado: null, actualizadoAt: ahoraISO(), actualizadoPor: por || null });
    revertidos++;
  }
  return { revertidos, intactos };
}
