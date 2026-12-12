// Hasta cuándo se guarda la Clave SOL de la vigilancia del buzón (puro).
//   · Regla general: 30 días desde que se guardó; luego se borra y hay que volver a escribirla.
//   · Cuentas "todo el año" (`Usuario.vigilanciaAnual`, las marca el supremo; p. ej. ASENCO): la clave
//     se conserva hasta el 31 de diciembre (hora de Lima). El 1 de enero la tarea nocturna las borra
//     todas y la cuenta debe registrarlas de nuevo.

export const DIAS_VIGENCIA = 30;

/** Año en curso en Lima. */
const anioLima = (d: Date) => Number(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima", year: "numeric" }).format(d));

/** Último instante del año en Lima (UTC−5, sin horario de verano), en ISO. */
export function finDeAnioLima(ahora = new Date()): string {
  return new Date(`${anioLima(ahora)}-12-31T23:59:59-05:00`).toISOString();
}

/** Fecha (ISO) en que vence una clave guardada `ahora`. */
export function venceVigilancia(anual: boolean, ahora = new Date()): string {
  return anual ? finDeAnioLima(ahora) : new Date(ahora.getTime() + DIAS_VIGENCIA * 86400000).toISOString();
}

/** Texto para el usuario: "30 días" o "hasta el 31 de diciembre de 2026". */
export function textoVigencia(anual: boolean, ahora = new Date()): string {
  return anual ? `hasta el 31 de diciembre de ${anioLima(ahora)}` : `${DIAS_VIGENCIA} días`;
}
