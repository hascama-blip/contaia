// «Relación del padrón»: el listado con la estructura del Registro de Padrón de Asociados en
// hojas sueltas (encabezado de la Asociación y una fila por asociado, en orden alfabético).
// Sale en PDF cada vez que se extrae el padrón completo: junto con «Exportar a Excel (CSV)»,
// dentro del ZIP de fichas y con su propio botón.
//
// Columnas: N° ord. · N° cód. asoc. · N° folio · Fecha de ingreso · Cant. stand · N° stand y N°
// de cuenta bco. · Apellidos y nombres · Fecha de nac. · DNI · Dirección · Distrito · Celular.
//
// El folio no es un dato de la ficha: en el libro de hojas sueltas la relación va primero y
// después una ficha por folio, en el mismo orden. Por eso el folio de cada asociado es su N° de
// orden más los folios que ocupa la relación (o el «primer folio» que se indique a mano).
import { tieneNumero, compararCodigos } from "./padron.js";
import { fecha, hoy } from "./formato.js";

export const TITULOS_RELACION = {
  razonSocial: "ASOCIACIÓN DE PROPIETARIOS DEL CENTRO COMERCIAL INMACULADA CONCEPCIÓN",
  domicilio: "RUC 20386547565 JR. ANDAHUAYLAS N°158-164 CERCADO DE LIMA - LIMA",
};

export const COLUMNAS_RELACION = [
  { clave: "ord", titulo: "N° ORD.", ancho: 8, centro: true },
  { clave: "codigo", titulo: "N° CÓD. ASOC.", ancho: 10, centro: true },
  { clave: "folio", titulo: "N° FOLIO", ancho: 10, centro: true },
  { clave: "ingreso", titulo: "FECHA DE INGRESO", ancho: 17, centro: true },
  { clave: "cant", titulo: "CANT. STAND", ancho: 9, centro: true },
  { clave: "stands", titulo: "N° STAND Y NÚMERO DE CUENTA BCO.", ancho: 64, centro: true },
  { clave: "nombre", titulo: "APELLIDOS Y NOMBRES", ancho: 56 },
  { clave: "nacimiento", titulo: "FECHA DE NAC.", ancho: 17, centro: true },
  { clave: "dni", titulo: "DNI", ancho: 14, centro: true },
  { clave: "direccion", titulo: "DIRECCIÓN", ancho: 42 },
  { clave: "distrito", titulo: "DISTRITO", ancho: 21 },
  { clave: "celular", titulo: "CELULAR", ancho: 15, centro: true },
];
/** Cuántos stands van por renglón dentro de su columna (como en el libro). */
export const STANDS_POR_RENGLON = 4;

const t = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const mayus = (v) => t(v).toLocaleUpperCase("es");
const fechaTxt = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(String(iso || "")) ? fecha(iso) : "");

/** "5" → "005"; "1203" → "1203"; "S/N-2" o vacío → "". */
export function codigoAsociado(a) {
  if (!tieneNumero(a)) return "";
  const n = t(a.numero);
  return /^\d+$/.test(n) ? n.padStart(3, "0") : n;
}

/** "1375-6260" (stand y N° de cuenta) o "1375" si no tiene cuenta. */
export const standConCuenta = (s) => [t(s.codigo), t(s.cuenta)].filter(Boolean).join("-");

/**
 * Filas de la relación: los asociados vigentes (sin los «Transferido») en orden alfabético.
 * @param {object[]} asociados
 * @param {Map<string, object[]>} mapaStands
 * @returns {{ filas: object[], asociados: number, stands: number }}
 */
export function filasRelacion(asociados, mapaStands) {
  const vigentes = asociados.filter((a) => a.estado !== "transferido");
  const nombre = (a) => mayus(`${a.apellidoPaterno || ""} ${a.apellidoMaterno || ""} ${a.nombres || ""}`);
  const lista = vigentes.map((a) => ({ a, nombre: nombre(a) })).sort((x, y) => x.nombre.localeCompare(y.nombre, "es", { sensitivity: "base" }) || t(x.a.dni).localeCompare(t(y.a.dni)));
  let stands = 0;
  const filas = lista.map(({ a, nombre: nom }, i) => {
    const suyos = [...(mapaStands?.get(a.id) || [])].sort((x, y) => compararCodigos(x.codigo, y.codigo));
    stands += suyos.length;
    return {
      id: a.id, ord: i + 1, codigo: codigoAsociado(a), folio: "",
      ingreso: fechaTxt(a.fechaIngreso), cant: suyos.length, stands: suyos.map(standConCuenta),
      nombre: nom, nacimiento: fechaTxt(a.fechaNacimiento), dni: t(a.dni),
      direccion: mayus(a.direccion), distrito: mayus(a.distritoResidencia), celular: t(a.celular),
    };
  });
  return { filas, asociados: filas.length, stands };
}

/** Los cuatro renglones del encabezado («lo de arriba» de cada hoja). */
export function encabezadoRelacion({ asociados, stands, anio = hoy().anio, libro = "" }) {
  const n = t(libro);
  return [
    TITULOS_RELACION.razonSocial,
    TITULOS_RELACION.domicilio,
    `REGISTRO DE PADRÓN DE ASOCIADOS HOJAS SUELTAS${n ? `, N° ${n}` : ""}`,
    `RELACIÓN DEL PADRÓN ${anio}, SE HA REEMPADRONADO ${asociados} ASOCIADO${asociados === 1 ? "" : "S"} Y ${stands} STAND EN ORDEN ALFABÉTICO CON NÚMERO DE CÓDIGO`,
  ];
}

// ---- Medidas de la hoja (A4 horizontal, en mm) ----
export const HOJA = { ancho: 297, alto: 210, arriba: 9, abajo: 9, encabezado: 21, cabecera: 9, renglon: 6.5 };
const ANCHO_TABLA = COLUMNAS_RELACION.reduce((s, c) => s + c.ancho, 0);

/** Alto de una fila: un renglón por cada 4 stands. */
export const altoFila = (f) => HOJA.renglon * Math.max(1, Math.ceil(f.stands.length / STANDS_POR_RENGLON));

/** Reparte las filas en hojas según su alto. */
export function paginar(filas) {
  const util = HOJA.alto - HOJA.arriba - HOJA.abajo - HOJA.encabezado - HOJA.cabecera;
  const hojas = [];
  let actual = [], usado = 0;
  for (const f of filas) {
    const h = altoFila(f);
    if (actual.length && usado + h > util + 0.001) { hojas.push(actual); actual = []; usado = 0; }
    actual.push(f);
    usado += h;
  }
  if (actual.length || !hojas.length) hojas.push(actual);
  return hojas;
}

/**
 * Pone el N° de folio a cada fila: `primerFolio` si se indicó; si no, la relación ocupa los
 * primeros folios y las fichas siguen una por folio. `sinFolio` deja la columna en blanco.
 */
export function ponerFolios(filas, { primerFolio = null, sinFolio = false, hojas = 1 } = {}) {
  if (sinFolio) return null;
  const inicio = Number.isInteger(primerFolio) && primerFolio >= 1 ? primerFolio : hojas + 1;
  for (const f of filas) f.folio = String(inicio + f.ord - 1);
  return inicio;
}

// ---- Opciones que se recuerdan en este navegador (N° del libro y cómo van los folios) ----
const CLAVE_OPCIONES = "censo.relacionPadron";

/** @returns {{ libro: string, folio: "auto"|"desde"|"ninguno", desde: string }} */
export function leerOpcionesRelacion() {
  const base = { libro: "", folio: "auto", desde: "" };
  try {
    const o = JSON.parse(globalThis.localStorage?.getItem(CLAVE_OPCIONES) || "null");
    return o && typeof o === "object" ? { ...base, libro: t(o.libro), folio: ["auto", "desde", "ninguno"].includes(o.folio) ? o.folio : "auto", desde: t(o.desde) } : base;
  } catch { return base; }
}
export function guardarOpcionesRelacion(o) {
  try { globalThis.localStorage?.setItem(CLAVE_OPCIONES, JSON.stringify({ libro: t(o.libro), folio: o.folio, desde: t(o.desde) })); } catch { /* sin almacenamiento: vale solo esta vez */ }
}
/** Opciones de pantalla → parámetros de pdfRelacion(). */
export function opcionesPdf(o) {
  const desde = /^\d{1,6}$/.test(t(o.desde)) && Number(o.desde) >= 1 ? Number(o.desde) : null;
  return { libro: t(o.libro), sinFolio: o.folio === "ninguno", primerFolio: o.folio === "desde" ? desde : null };
}

/**
 * Genera el PDF de la relación del padrón.
 * @param {object[]} asociados
 * @param {{ mapaStands: Map, libro?: string, primerFolio?: number|null, sinFolio?: boolean, JsPDF: Function }} op
 * @returns {{ blob: Blob, asociados: number, stands: number, hojas: number, primerFolio: number|null }}
 */
export function pdfRelacion(asociados, { mapaStands, libro = "", primerFolio = null, sinFolio = false, JsPDF }) {
  const { filas, asociados: total, stands } = filasRelacion(asociados, mapaStands);
  const hojas = paginar(filas);
  const folioInicial = ponerFolios(filas, { primerFolio, sinFolio, hojas: hojas.length });
  const titulos = encabezadoRelacion({ asociados: total, stands, libro });
  const doc = new JsPDF({ unit: "mm", format: "a4", orientation: "landscape" });
  const X0 = (HOJA.ancho - ANCHO_TABLA) / 2;
  const NEGRO = [20, 20, 20], GRIS = [95, 95, 95], BORDE = [70, 70, 70], FONDO = [234, 239, 245];
  doc.setDrawColor(...BORDE);
  doc.setLineWidth(0.2);

  /** Texto en una caja: baja la letra hasta que quepa; si aun así no cabe, parte en dos renglones. */
  const texto = (valor, x, y, w, h, { centro = false, bold = false, size = 7 } = {}) => {
    const v = t(valor);
    if (!v) return;
    doc.setFont("helvetica", bold ? "bold" : "normal");
    doc.setTextColor(...NEGRO);
    const util = w - 1.6;
    let s = size;
    doc.setFontSize(s);
    while (s > 5.2 && doc.getTextWidth(v) > util) { s -= 0.3; doc.setFontSize(s); }
    let lineas = [v];
    if (doc.getTextWidth(v) > util) {
      lineas = doc.splitTextToSize(v, util);
      const caben = Math.max(1, Math.floor((h - 0.6) / (s * 0.4)));
      if (lineas.length > caben) { lineas = lineas.slice(0, caben); lineas[caben - 1] = lineas[caben - 1].replace(/.{2}$/, "…"); }
    }
    const alto = lineas.length * s * 0.4;
    const y0 = y + (h - alto) / 2 + s * 0.3;
    doc.text(lineas, centro ? x + w / 2 : x + 0.8, y0, { align: centro ? "center" : "left", lineHeightFactor: 1.13 });
  };

  hojas.forEach((filasHoja, p) => {
    if (p) doc.addPage("a4", "landscape");
    // Encabezado («lo de arriba»), en todas las hojas
    let y = HOJA.arriba;
    const centro = HOJA.ancho / 2;
    doc.setTextColor(...NEGRO);
    doc.setFont("helvetica", "bold"); doc.setFontSize(11); doc.text(titulos[0], centro, y + 3.6, { align: "center" });
    doc.setFont("helvetica", "normal"); doc.setFontSize(7.5); doc.text(titulos[1], centro, y + 7.6, { align: "center" });
    doc.setFont("helvetica", "bold"); doc.setFontSize(10); doc.text(titulos[2], centro, y + 12.4, { align: "center" });
    doc.setFontSize(9); doc.text(titulos[3], centro, y + 17.2, { align: "center" });
    y += HOJA.encabezado;

    // Cabecera de columnas
    let x = X0;
    for (const c of COLUMNAS_RELACION) {
      doc.setFillColor(...FONDO);
      doc.rect(x, y, c.ancho, HOJA.cabecera, "FD");
      texto(c.titulo, x, y, c.ancho, HOJA.cabecera, { centro: true, bold: true, size: 6 });
      x += c.ancho;
    }
    y += HOJA.cabecera;

    // Filas
    for (const f of filasHoja) {
      const h = altoFila(f);
      x = X0;
      for (const c of COLUMNAS_RELACION) {
        if (c.clave === "stands") {
          const w = c.ancho / STANDS_POR_RENGLON, renglones = h / HOJA.renglon;
          for (let r = 0; r < renglones; r++) {
            for (let k = 0; k < STANDS_POR_RENGLON; k++) {
              doc.rect(x + k * w, y + r * HOJA.renglon, w, HOJA.renglon);
              texto(f.stands[r * STANDS_POR_RENGLON + k], x + k * w, y + r * HOJA.renglon, w, HOJA.renglon, { centro: true, size: 6.8 });
            }
          }
        } else {
          doc.rect(x, y, c.ancho, h);
          texto(c.clave === "cant" ? String(f.cant) : f[c.clave], x, y, c.ancho, h, { centro: c.centro, bold: c.clave === "ord", size: c.clave === "nombre" ? 7.2 : 7 });
        }
        x += c.ancho;
      }
      y += h;
    }

    // Pie
    doc.setFont("helvetica", "normal"); doc.setFontSize(6.5); doc.setTextColor(...GRIS);
    doc.text(`Relación del padrón · emitida el ${fecha(hoy().iso)} · ccinmaculadaconcepcion.com`, X0, HOJA.alto - 4.5);
    doc.text(`Hoja ${p + 1} de ${hojas.length}`, X0 + ANCHO_TABLA, HOJA.alto - 4.5, { align: "right" });
  });

  return { blob: doc.output("blob"), asociados: total, stands, hojas: hojas.length, primerFolio: folioInicial };
}
