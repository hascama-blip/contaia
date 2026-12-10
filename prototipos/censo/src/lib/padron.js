// Reglas del padrón: nombres, stands por asociado, avance del censo y filtros.
// Funciones puras: reciben datos y devuelven resultados (no leen ni escriben la base).
import { GALERIAS } from "../config.js";
import { porcentaje } from "./formato.js";
import { PLANO } from "../plano.js";

export function normalizar(s) {
  return String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
}

export function apellidos(a) {
  return `${a.apellidoPaterno || ""} ${a.apellidoMaterno || ""}`.trim();
}

/** "Mendoza Ríos, Julio César" */
export function nombreCompleto(a) {
  if (!a) return "—";
  return `${apellidos(a)}, ${a.nombres || ""}`.trim();
}

/** Stand propio de la Asociación: lo marca `stand.deAsociacion` y no tiene un asociado como dueño. */
export const DUENO_ASOCIACION = "Asociación (stand propio)";
export const esDeAsociacion = (s) => Boolean(s && s.deAsociacion && !s.propietarioId);
/** Prefijo con que el libro anota los stands de la Asociación: "APCCIC-NOMBRES APELLIDOS". */
export const PREFIJO_ASOCIACION = "APCCIC-";
/** Clave de nombre: palabras sin tildes y ordenadas (no importa el orden nombres/apellidos). */
const claveNombre = (s) => normalizar(s).replace(/[^a-z0-9ñ ]/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");
const sinPrefijo = (s) => String(s || "").replace(/^\s*APCCIC\s*-?\s*/i, "").replace(/\s+/g, " ").trim();
const SIN_INQUILINO = /^(libre|vac[ií]o|desocupado|sin inquilino|ninguno|-+)$/i;
/**
 * Quien ocupa un stand de la Asociación es su inquilino y se anota con el prefijo:
 * "APCCIC- JUAN PEREZ" → "APCCIC-JUAN PEREZ". null si el libro dice que está libre o no hay nombre.
 */
export function inquilinoDeNota(nota) {
  const nombre = sinPrefijo(nota);
  return !nombre || SIN_INQUILINO.test(nombre) ? null : `${PREFIJO_ASOCIACION}${nombre}`;
}
/** ¿El libro anota el stand de la Asociación como libre ("APCCIC-LIBRE") y nadie lo ocupa? */
export const asociacionLibre = (stand) => SIN_INQUILINO.test(sinPrefijo(stand?.asociacionNota)) && !String(stand?.inquilino?.nombre || "").trim();
/** ¿Es la misma persona? No importan el prefijo APCCIC-, las tildes ni el orden de nombres y apellidos. */
export const mismoNombre = (a, b) => Boolean(sinPrefijo(a)) && claveNombre(sinPrefijo(a)) === claveNombre(sinPrefijo(b));
/** La ficha de una persona por su nombre (con o sin prefijo APCCIC-); null si no hay o hay dos iguales. */
export const fichaPorNombre = (nombre, indice) => (indice && sinPrefijo(nombre) ? indice.get(claveNombre(sinPrefijo(nombre))) || null : null);
/** Todos los inquilinos registrados en los stands: [{ stand, nombre, dni, celular, ficha }] por número de stand. */
export function listaInquilinos(stands, indice) {
  return stands.filter((s) => String(s.inquilino?.nombre || "").trim())
    .map((s) => ({ stand: s, nombre: s.inquilino.nombre.trim(), dni: s.inquilino.dni || "", celular: s.inquilino.celular || "", ficha: fichaPorNombre(s.inquilino.nombre, indice) }))
    .sort((a, b) => compararCodigos(a.stand.codigo, b.stand.codigo));
}
/** Índice nombre → ficha, para ubicar a una persona por cómo figura en el libro (null si hay dos iguales). */
export function indiceNombres(asociados) {
  const mapa = new Map();
  for (const a of asociados) {
    const k = claveNombre(`${a.nombres} ${a.apellidoPaterno} ${a.apellidoMaterno}`);
    if (k.split(" ").length >= 2) mapa.set(k, mapa.has(k) ? null : a);
  }
  return mapa;
}
/**
 * La ficha vinculada a un stand de la Asociación: la persona que el libro nombra tras "APCCIC-"
 * (si tiene ficha) o, si no, la última ficha que tuvo el stand (su historial). null si no hay
 * o si el libro lo anota como libre: un stand libre no figura a nombre de nadie.
 */
export function fichaDeAsociacion(stand, porId, indice) {
  if (!esDeAsociacion(stand) || asociacionLibre(stand)) return null;
  const nombre = sinPrefijo(stand.asociacionNota || stand.inquilino?.nombre);
  const porNombre = nombre && indice ? indice.get(claveNombre(nombre)) : null;
  if (porNombre) return porNombre;
  const tramo = [...(stand.historial || [])].reverse().find((t) => t.asociadoId && porId.get(t.asociadoId));
  return tramo ? porId.get(tramo.asociadoId) : null;
}
/** Cómo se muestra un stand de la Asociación: "APCCIC-NOMBRES APELLIDOS" ("" si no se sabe a nombre de quién figura). */
export function nombreEnAsociacion(stand, persona) {
  const nota = String(stand?.asociacionNota || stand?.inquilino?.nombre || "").trim();
  if (nota) return /^APCCIC/i.test(nota) ? nota : `${PREFIJO_ASOCIACION}${nota}`;
  if (!persona) return "";
  return `${PREFIJO_ASOCIACION}${[persona.nombres, persona.apellidoPaterno, persona.apellidoMaterno].filter(Boolean).join(" ").toUpperCase()}`;
}
/** Quién figura como dueño del stand, en texto: el asociado, la Asociación o "Sin propietario". */
export function propietarioTexto(stand, porId) {
  const a = stand?.propietarioId ? porId.get(stand.propietarioId) : null;
  return a ? nombreCompleto(a) : esDeAsociacion(stand) ? DUENO_ASOCIACION : "Sin propietario";
}

/** "Mendoza Ríos, J." */
export function nombreCorto(a) {
  if (!a) return "—";
  return `${apellidos(a)}, ${(a.nombres || "").charAt(0)}.`;
}

// Galería de cada stand según el plano real (código "1091" → "A").
const GALERIA_DE = new Map(PLANO.stands.map(([codigo, galeria]) => [codigo, galeria]));

export function galeriaDeCodigo(codigo) {
  return GALERIA_DE.get(String(codigo)) || "";
}

export function existeStand(codigo) {
  return GALERIA_DE.has(String(codigo));
}

export function nombreGaleria(id) {
  return GALERIAS.find((x) => x.id === id)?.nombre || id || "—";
}

/** Orden de inventario: por número de stand (1001, 1002…). */
export function compararCodigos(a, b) {
  return (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0) || String(a).localeCompare(String(b));
}

/** "1091, 1092; 1105" → ["1091", "1092", "1105"]. Solo números que existen en el plano. */
export function leerCodigos(texto) {
  const validos = [];
  const invalidos = [];
  for (const parte of String(texto || "").split(/[,;\s]+/).filter(Boolean)) {
    const codigo = parte.trim().replace(/^N?°?/i, "");
    if (/^\d{4}$/.test(codigo) && existeStand(codigo)) {
      if (!validos.includes(codigo)) validos.push(codigo);
    } else {
      invalidos.push(parte);
    }
  }
  return { validos: validos.sort(compararCodigos), invalidos };
}

/** Mapa asociadoId → stands (ordenados). La verdad está en la colección stands. */
export function standsPorAsociado(stands) {
  const mapa = new Map();
  for (const s of stands) {
    if (!s.propietarioId) continue;
    if (!mapa.has(s.propietarioId)) mapa.set(s.propietarioId, []);
    mapa.get(s.propietarioId).push(s);
  }
  for (const lista of mapa.values()) lista.sort((a, b) => compararCodigos(a.codigo, b.codigo));
  return mapa;
}

export function estadoCenso(a) {
  return a?.censo?.estado || "pendiente";
}

export function estaCensado(a) {
  const e = estadoCenso(a);
  return e === "actualizado" || e === "verificado";
}

/** Avance de fichas. Los que vendieron todo (estado "transferido") ya no cuentan: son historial. */
export function avanceCenso(todos) {
  const asociados = todos.filter((a) => a.estado !== "transferido");
  const r = { total: asociados.length, actualizados: 0, verificados: 0, pendientes: 0, sinUbicar: 0 };
  for (const a of asociados) {
    const e = estadoCenso(a);
    if (e === "actualizado") r.actualizados++;
    else if (e === "verificado") r.verificados++;
    else if (e === "sin_ubicar") r.sinUbicar++;
    else r.pendientes++;
  }
  r.censados = r.actualizados + r.verificados;
  r.pct = porcentaje(r.censados, r.total);
  return r;
}

/** Stands con ficha actualizada o verificada, por galería. */
export function avancePorGaleria(asociados, stands) {
  const porId = new Map(asociados.map((a) => [a.id, a]));
  return GALERIAS.map((g) => {
    const lista = stands.filter((s) => s.galeria === g.id);
    const censados = lista.filter((s) => estaCensado(porId.get(s.propietarioId))).length;
    return { ...g, total: lista.length, censados, pct: porcentaje(censados, lista.length) };
  });
}

/** Filtro del padrón por texto (N°, DNI, nombre o stand), galería y estado del censo. */
export function filtrarPadron(asociados, mapaStands, { texto = "", galeria = "", censo = "" }) {
  const q = normalizar(texto);
  return asociados.filter((a) => {
    const suyos = mapaStands.get(a.id) || [];
    if (galeria && !suyos.some((s) => s.galeria === galeria)) return false;
    if (censo === "revisar" ? !a.revisar : censo && estadoCenso(a) !== censo) return false;
    if (!q) return true;
    const pajar = normalizar([a.numero, a.dni, a.nombres, a.apellidoPaterno, a.apellidoMaterno, ...suyos.map((s) => s.codigo)].join(" "));
    return q.split(/\s+/).every((p) => pajar.includes(p));
  });
}

/**
 * Lo que aún falta completar en la ficha física/digital: foto, huella, firma, copia del
 * DNI, datos de contacto y la autorización de datos. Es la "observación" que acompaña
 * a una ficha verificada con RENIEC. Se calcula al vuelo, así desaparece al completarse.
 */
export function faltantes(a) {
  if (!a) return [];
  const f = [];
  if (!a.archivos?.foto) f.push("foto");
  if (!a.archivos?.huella) f.push("huella");
  if (!a.archivos?.firma) f.push("firma");
  if (!a.archivos?.dni) f.push("copia del DNI");
  if (!String(a.celular || a.telefono || "").trim()) f.push("celular");
  if (!String(a.direccion || "").trim()) f.push("dirección");
  if (!a.fechaNacimiento) f.push("fecha de nacimiento");
  if (!a.compromiso?.datos) f.push("autorización de datos (Ley 29733)");
  return f;
}

/** "Faltan: firma, huella." o "" si la ficha está completa. */
export function observacionFaltantes(a) {
  const f = faltantes(a);
  if (!f.length) return "";
  return `Falta${f.length === 1 ? "" : "n"}: ${f.join(", ")}.`;
}

/** ¿Es un N° de padrón de verdad? (los "S/N-1" del libro no cuentan). */
export function tieneNumero(a) {
  const n = String(a?.numero || "").trim();
  return !!n && !/^s\/n/i.test(n);
}

/** Último N° que tuvo un asociado que lo cedió al vender (o null). */
export function numeroCedido(a) {
  const h = a?.numeroHistorial;
  return h && h.length ? h[h.length - 1] : null;
}

/** "N° 226", "ex N° 226" (lo cedió al vender) o "sin N°". */
export function etiquetaNumero(a) {
  if (tieneNumero(a)) return `N° ${a.numero}`;
  const c = numeroCedido(a);
  return c ? `ex N° ${c.numero}` : "sin N°";
}

export function ordenarPorNumero(asociados) {
  // Primero los que tienen N°; los que lo cedieron al vender (ex N°) van al final, por su antiguo N°.
  const clave = (a) => (tieneNumero(a) ? `0${String(a.numero).padStart(6, "0")}` : `1${String(numeroCedido(a)?.numero || "").padStart(6, "0")}`);
  return [...asociados].sort((a, b) => clave(a).localeCompare(clave(b), "es", { numeric: true }));
}
