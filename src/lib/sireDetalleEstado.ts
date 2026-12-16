// ============================================================
//  ¿El Detalle SIRE guardado está COMPLETO?
// ============================================================
// El detalle (propuesta de SUNAT) se guarda la primera vez que se extrae y después se sirve de lo guardado
// para no reconsultar SUNAT. Problema real (RTP San Cristóbal, nov-2026): se extrajo el 23/11, con el mes
// ABIERTO, y semanas después Radar seguía entregando esos 3,244 comprobantes cuando la propuesta de SUNAT ya
// tenía 4,515. Un detalle guardado antes de que cierre su periodo es PARCIAL: no se da por bueno.
//   · SUNAT incorpora los comprobantes a la propuesta al día siguiente de emitidos; por eso el corte es el
//     fin del mes (hora de Lima) + 1 día.

const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "setiembre", "octubre", "noviembre", "diciembre"];

/** Momento desde el cual la propuesta del periodo AAAAMM ya trae el mes completo (ISO). */
export function cierreDePeriodo(periodo: string): string {
  const y = Number(periodo.slice(0, 4)), m = Number(periodo.slice(4, 6));
  const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
  // Día 2 del mes siguiente, 00:00 de Lima (UTC−5).
  return new Date(`${ny}-${String(nm).padStart(2, "0")}-02T00:00:00-05:00`).toISOString();
}

const diaLima = (iso: string) => { try { return new Date(iso).toLocaleDateString("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "2-digit", year: "numeric" }); } catch { return iso.slice(0, 10); } };

export interface EstadoDetalle {
  /** Se guardó antes de que cerrara el periodo: le faltan los comprobantes posteriores. */
  parcial: boolean;
  /** El periodo todavía no cierra (mes en curso): cualquier extracción es parcial por naturaleza. */
  enCurso: boolean;
  /** Día en que se guardó (dd/mm/aaaa, Lima). */
  guardado: string;
  /** Frase lista para mostrar cuando es parcial. */
  aviso: string;
}

/** Estado de un detalle guardado el `at` para el periodo AAAAMM. Sin fecha de guardado no se puede saber: no es parcial. */
export function estadoDetalle(periodo: string, at: string | undefined | null, ahora = new Date()): EstadoDetalle {
  if (!/^\d{6}$/.test(periodo) || !at) return { parcial: false, enCurso: false, guardado: "", aviso: "" };
  const cierre = cierreDePeriodo(periodo);
  const parcial = at < cierre;
  const enCurso = ahora.toISOString() < cierre;
  const guardado = diaLima(at);
  const mes = `${MESES[Number(periodo.slice(4, 6)) - 1] ?? periodo} ${periodo.slice(0, 4)}`;
  const aviso = !parcial ? "" : enCurso
    ? `Detalle guardado el ${guardado}, con ${mes} aún abierto: trae lo emitido hasta el día anterior.`
    : `Detalle INCOMPLETO: se guardó el ${guardado}, antes de que cerrara ${mes}, y le faltan los comprobantes emitidos después. Hay que volver a extraerlo de SUNAT.`;
  return { parcial, enCurso, guardado, aviso };
}
