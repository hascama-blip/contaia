// ============================================================
//  Ingresos contables (PDF "Movimientos acumulado por cuentas", cuenta 70) vs Detalle SIRE
// ============================================================
// Pedido del dueño: el sistema contable imprime en PDF el detalle de la cuenta 70 (Ventas) de varios meses,
// una línea por comprobante con el VALOR DE VENTA (sin IGV). Ese PDF —puede tener más de 1,000 hojas— se cruza
// con el Detalle SIRE de ventas ya extraído de TODOS esos meses, comprobante por comprobante, y el informe
// termina con los comprobantes del SIRE que FALTAN REGISTRAR en contabilidad.
//
// Formato del PDF (texto con `pdftotext -layout`), por registro dos líneas:
//   " 1   03   0001 0000314/01/2026 EXAMEN     MEDICO"
//   "        12:00:00a.m.  [glosa] [anexo]  BVB0030008671   14/01/2026 12:00:00a.m.   [Debe]   Haber"
//   Mes · Subdiario · Comprobante · Sec.(5 dígitos, pegado a la fecha de registro) · Glosa · Anexo ·
//   Documento (BV boleta / FT factura / CC nota de crédito + serie de 4 + número) · Fec. Doc. · Debe / Haber.
//   Las ventas van al HABER; las notas de crédito (CC) al DEBE. Cada mes cierra con "Total del Mes <MES> debe haber",
//   que se usa para COMPROBAR que la lectura sea exacta.
// Todo es puro (sin disco ni red): recibe el texto del PDF y los comprobantes del SIRE.

import type { CompNorm } from "./cruceSire";
import { partirDocumento } from "./conciliacionSire";

const r2 = (n: number) => Math.round(n * 100) / 100;
export const MESES_ES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Setiembre", "Octubre", "Noviembre", "Diciembre"];
const mesDe = (t: string) => { const x = t.toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace("SEPTIEMBRE", "SETIEMBRE"); return MESES_ES.findIndex((m) => m.toUpperCase() === x) + 1; };
const num = (t: string) => Number(t.replace(/,/g, "")) || 0;
const iso = (dmy: string) => { const m = /(\d{2})\/(\d{2})\/(\d{4})/.exec(dmy); return m ? `${m[3]}-${m[2]}-${m[1]}` : ""; };
/** Tolerancia para dar por igual el valor de venta (redondeos): 10 céntimos por comprobante. */
export const TOLERANCIA_INGRESO = 0.1;

export interface MovCuenta {
  /** Centro de costo (columna «C. Cos.» del reporte de cuentas de gasto). */
  ccosto?: string;
  cuenta: string; mes: number; sub: string; comp: string; sec: string; fecReg: string;
  glosa: string; anexo: string; documento: string; fecDoc: string; debe: number; haber: number; pagina: number;
}
export interface TotalMes { cuenta: string; mes: number; debe: number; haber: number; debePdf: number; haberPdf: number; cuadra: boolean }
export interface LecturaMovimientos {
  empresa: string; titulo: string; anio: number; mesIni: number; mesFin: number; paginas: number;
  cuentas: { cuenta: string; nombre: string }[];
  movimientos: MovCuenta[];
  /** Comprobación contra los "Total del Mes" que imprime el propio PDF. */
  totales: TotalMes[];
  avisos: string[];
}

const RE_INICIO = /^\s*(\d{1,2})\s+(\d{2})\s+(\d{3,6})\s+(\d{3,6})(\d{2}\/\d{2}\/\d{4})\s*(.*)$/;
const RE_HORA = /\d{1,2}:\d{2}:\d{2}\s*[ap]\.?\s?m\.?/gi;
const RE_MONTO_FIN = /(?:(-?[\d,]*\d\.\d{2})\s+)?(-?[\d,]*\d\.\d{2})\s*$/;
// Código de comprobante del sistema contable: prefijo (BV boleta, FT factura, CC/NC nota de crédito, ND…) + serie de 4 + número.
const RE_DOC = /^(?:BV|FT|CC|NC|ND|FA|BO|TK)[A-Z0-9]{4}\d{1,8}$/;
const RE_DOC_FIN = /((?:BV|FT|CC|NC|ND|FA|BO|TK)[A-Z0-9]{4}\d{1,8})$/;

/** Lee el texto del PDF de movimientos por cuenta. */
export function leerMovimientosCuenta(texto: string): LecturaMovimientos {
  const out: LecturaMovimientos = { empresa: "", titulo: "", anio: 0, mesIni: 0, mesFin: 0, paginas: 0, cuentas: [], movimientos: [], totales: [], avisos: [] };
  let cuenta = "", mesSeccion = 0, pagina = 0, colDebe = -1, colHaber = -1;
  let abierto: { m: RegExpExecArray; lineas: { txt: string; colDebe: number; colHaber: number }[]; pagina: number } | null = null;
  const suma = new Map<string, { debe: number; haber: number }>();
  let sinMonto = 0;

  const cerrar = () => {
    const r = abierto; abierto = null;
    if (!r) return;
    const [, mes, sub, comp, sec, fecReg] = r.m;
    // Línea con el importe: la última del registro que termina en un número con 2 decimales.
    let debe = 0, haber = 0, hallado = false;
    const cuerpo: string[] = []; // el registro sin su cabecera (mes…fecha de registro), sin horas y sin el importe
    for (let i = r.lineas.length - 1; i >= 0; i--) {
      const l = r.lineas[i].txt;
      const desde = i === 0 ? l.indexOf(fecReg) + fecReg.length : 0;
      const mm = hallado ? null : RE_MONTO_FIN.exec(l);
      if (mm && mm.index >= desde) {
        hallado = true;
        if (mm[1] !== undefined && mm.index + l.slice(mm.index).indexOf(mm[1]) >= desde) { debe = num(mm[1]); haber = num(mm[2]); }
        else {
          const v = num(mm[2]), fin = l.trimEnd().length, cd = r.lineas[i].colDebe, ch = r.lineas[i].colHaber;
          // Debe u Haber según la columna donde termina el importe (los títulos están alineados a la derecha).
          if (cd > 0 && ch > 0 ? Math.abs(fin - cd) < Math.abs(fin - ch) : false) debe = v; else haber = v;
        }
        cuerpo.unshift(l.slice(desde, mm.index));
      } else cuerpo.unshift(l.slice(desde));
    }
    if (!hallado) { sinMonto++; return; }
    // Documento, fecha del documento, anexo y glosa: se buscan en TODO el registro, no en una posición fija (según
    // el ancho de las columnas el PDF reparte el registro en una o dos líneas, y la glosa puede quedar pegada al documento).
    const tk = cuerpo.join(" ").replace(RE_HORA, " ").split(/\s+/).filter(Boolean);
    const esFecha = (t: string) => /^\d{2}\/\d{2}\/\d{4}$/.test(t);
    let iF = -1; for (let i = tk.length - 1; i >= 0; i--) if (esFecha(tk[i])) { iF = i; break; }
    const fecDoc = iF >= 0 ? iso(tk[iF]) : "";
    let iD = -1, documento = "";
    if (iF > 0 && RE_DOC.test(tk[iF - 1].toUpperCase())) iD = iF - 1;                                  // lo normal: justo antes de su fecha
    if (iD < 0) iD = tk.findIndex((t) => RE_DOC.test(t.toUpperCase()));                               // en otra parte del registro
    if (iD >= 0) documento = tk[iD];
    else {
      const pegado = tk.findIndex((t) => RE_DOC_FIN.test(t.toUpperCase()));                           // glosa pegada al documento
      const partido = tk.findIndex((t, i) => i + 1 < tk.length && RE_DOC.test((t + tk[i + 1]).toUpperCase())); // documento en dos partes
      if (pegado >= 0) { const m2 = RE_DOC_FIN.exec(tk[pegado].toUpperCase())!; documento = m2[1]; tk[pegado] = tk[pegado].slice(0, tk[pegado].length - m2[1].length); }
      else if (partido >= 0) { documento = tk[partido] + tk[partido + 1]; tk.splice(partido, 2, ""); }
      else if (iF > 0 && !esFecha(tk[iF - 1])) { iD = iF - 1; documento = tk[iD]; }                   // otro tipo de documento: el que está antes de su fecha
    }
    if (iD >= 0) tk[iD] = "";
    const resto = tk.filter((t) => t && !esFecha(t));
    const iA = resto.findIndex((t) => /^\d{8,11}$/.test(t));
    const anexo = iA >= 0 ? resto.splice(iA, 1)[0] : "";
    // Sin títulos de columna (texto sin maquetar): la nota de crédito va al Debe.
    const sinColumnas = !(r.lineas[0].colDebe > 0 && r.lineas[0].colHaber > 0);
    if (sinColumnas && haber && !debe && /^(CC|NC)/i.test(documento)) { debe = haber; haber = 0; }
    const mov: MovCuenta = {
      cuenta, mes: Number(mes) || mesSeccion, sub, comp, sec, fecReg: iso(fecReg),
      glosa: resto.join(" ").replace(/\s+/g, " ").trim(), anexo, documento: documento.toUpperCase(), fecDoc: fecDoc || iso(fecReg), debe, haber, pagina: r.pagina,
    };
    out.movimientos.push(mov);
    const k = `${cuenta}|${mesSeccion || mov.mes}`;
    const s = suma.get(k) ?? { debe: 0, haber: 0 };
    s.debe += debe; s.haber += haber; suma.set(k, s);
  };

  for (const linea of texto.split(/\r?\n/)) {
    if (!linea.trim()) continue;
    const pag = /\bPag\.\s+(\d+)\s*$/.exec(linea);
    // Los encabezados de página NO cierran el registro abierto: si el salto de página cae en medio, sigue en la otra.
    if (pag) { pagina = Number(pag[1]); out.paginas++; if (!out.empresa) out.empresa = linea.slice(0, pag.index).trim(); continue; }
    if (/\bDebe\b/.test(linea) && /\bHaber\b/.test(linea) && /Documento|Glosa/.test(linea)) { colDebe = linea.indexOf("Debe") + 4; colHaber = linea.indexOf("Haber") + 5; continue; }
    if (/MOVIMIENTOS ACUMULADO|Moneda (Nacional|Extranjera)/i.test(linea) || /^\s*(Fecha|Hora)\s*:/.test(linea)) continue;
    const tit = /^\s*([A-ZÁÉÍÓÚ]+)(?:\s+A\s+([A-ZÁÉÍÓÚ]+))?\s+(20\d{2})\b/.exec(linea);
    if (tit && mesDe(tit[1])) { if (!out.anio) { out.titulo = linea.replace(/\s+(Fecha|Hora)\s*:.*$/, "").trim(); out.anio = Number(tit[3]); out.mesIni = mesDe(tit[1]); out.mesFin = mesDe(tit[2] ?? tit[1]) || out.mesIni; } continue; }
    const c = /^\s*CUENTA\s*:\s*(\d+)\s*-?\s*(.*)$/i.exec(linea);
    if (c) { cerrar(); cuenta = c[1]; mesSeccion = 0; if (!out.cuentas.some((x) => x.cuenta === cuenta)) out.cuentas.push({ cuenta, nombre: c[2].trim() }); continue; }
    const ms = /^\s*MES\s*:\s*([A-Za-zÁÉÍÓÚáéíóú]+)/.exec(linea);
    if (ms) { cerrar(); mesSeccion = mesDe(ms[1]); suma.set(`${cuenta}|${mesSeccion}`, { debe: 0, haber: 0 }); continue; } // cada sección de mes se comprueba con SU total
    const tm = /Total del Mes\s+([A-Za-zÁÉÍÓÚáéíóú]+)\s+(-?[\d,]*\d\.\d{2})\s+(-?[\d,]*\d\.\d{2})\s*$/i.exec(linea);
    if (tm) {
      cerrar();
      const mes = mesDe(tm[1]) || mesSeccion, s = suma.get(`${cuenta}|${mes}`) ?? { debe: 0, haber: 0 };
      const t: TotalMes = { cuenta, mes, debe: r2(s.debe), haber: r2(s.haber), debePdf: num(tm[2]), haberPdf: num(tm[3]), cuadra: false };
      t.cuadra = Math.abs(t.debe - t.debePdf) < 0.015 && Math.abs(t.haber - t.haberPdf) < 0.015;
      out.totales.push(t);
      continue;
    }
    if (/TOTAL (MOVIMIENTO CUENTA|GENERAL DE MOVIMIENTOS)|^\s*SALDO/i.test(linea)) { cerrar(); continue; }
    const ini = RE_INICIO.exec(linea);
    if (ini) { cerrar(); abierto = { m: ini, lineas: [{ txt: linea, colDebe, colHaber }], pagina }; continue; }
    if (abierto) (abierto as { lineas: { txt: string; colDebe: number; colHaber: number }[] }).lineas.push({ txt: linea, colDebe, colHaber });
  }
  cerrar();
  if (!out.anio) { const a = out.movimientos.find((m) => m.fecReg)?.fecReg.slice(0, 4); out.anio = Number(a) || 0; }
  const meses = out.movimientos.map((m) => m.mes).filter(Boolean);
  if (!out.mesIni && meses.length) { out.mesIni = Math.min(...meses); out.mesFin = Math.max(...meses); }
  if (sinMonto) out.avisos.push(`${sinMonto} línea(s) del PDF no traían importe y no se leyeron.`);
  const malos = out.totales.filter((t) => !t.cuadra);
  for (const t of malos.slice(0, 12)) out.avisos.push(`Cuenta ${t.cuenta}, ${MESES_ES[t.mes - 1] ?? t.mes}: lo leído suma Debe ${t.debe.toFixed(2)} / Haber ${t.haber.toFixed(2)} y el PDF dice ${t.debePdf.toFixed(2)} / ${t.haberPdf.toFixed(2)}. Revisar ese mes.`);
  return out;
}

// ---- Lectura por POSICIÓN de cada palabra (la principal para el PDF) -------------------------------------------
// En el PDF cada registro es UNA línea y cada dato está en su columna. La glosa se ve recortada en pantalla, pero su
// texto completo sigue en el archivo: si es larga («REVISION TECNICA VEHICULAR…», «ORDEN DE COMPRA N-…») se monta sobre
// las columnas Anexo y Documento. Al pasar el PDF a texto en líneas, el código del comprobante queda revuelto con esa
// glosa y se pierde (caso real RTP: en julio se reconocían 3,135 de 4,979 comprobantes). Leyendo cada palabra con su
// caja, el documento se toma por su COLUMNA (y por su letra, más pequeña que la de la glosa), sin importar qué tenga encima.

export interface Palabra { x0: number; y0: number; x1: number; y1: number; t: string }
const RE_IMPORTE = /^-?[\d,]*\d\.\d{2}$/, RE_FECHA = /^\d{2}\/\d{2}\/\d{4}$/, RE_HORA_P = /^(\d{1,2}:\d{2}(:\d{2})?([ap]\.?\s?m\.?)?|[ap]\.?m\.?)$/i;

/** Lee el reporte a partir de las palabras de cada página con su posición. */
export async function leerMovimientosPalabras(paginas: AsyncIterable<Palabra[]>): Promise<LecturaMovimientos> {
  const out: LecturaMovimientos = { empresa: "", titulo: "", anio: 0, mesIni: 0, mesFin: 0, paginas: 0, cuentas: [], movimientos: [], totales: [], avisos: [] };
  let cuenta = "", mesSeccion = 0, sinMonto = 0, sinColumnas = 0;
  // Columnas (se leen de los títulos de cada página): inicio de Documento, de su fecha, del Anexo y de Debe / Haber.
  let col: { anexo: number; doc: number; fecDoc: number; debe: number; haber: number; cos: number } | null = null;
  const suma = new Map<string, { debe: number; haber: number }>();
  for await (const palabras of paginas) {
    out.paginas++;
    // Filas: palabras con casi la misma altura en la página.
    const orden = [...palabras].sort((a, b) => (a.y0 + a.y1) - (b.y0 + b.y1));
    const filas: Palabra[][] = [];
    let yFila = -99;
    for (const w of orden) { const y = (w.y0 + w.y1) / 2; if (y - yFila > 3.2) { filas.push([w]); yFila = y; } else filas[filas.length - 1].push(w); }
    for (const fila of filas) {
      fila.sort((a, b) => a.x0 - b.x0);
      const txt = fila.map((w) => w.t).join(" ");
      const iPag = fila.findIndex((w) => /^Pag\.?$/i.test(w.t));
      if (iPag >= 0) { if (!out.empresa) out.empresa = fila.filter((w) => w.x1 < fila[iPag].x0 - 20 && w.x0 < 300).map((w) => w.t).join(" ").trim(); continue; }
      const hDebe = fila.find((w) => w.t === "Debe"), hHaber = fila.find((w) => w.t === "Haber"), hDoc = fila.find((w) => w.t === "Documento");
      if (hDebe && hHaber && hDoc) {
        const hFec = fila.find((w) => /^Fec\.?$/.test(w.t) && w.x0 > hDoc.x1 - 2), hAnexo = fila.find((w) => w.t === "Anexo");
        // «C. Cos.» (centro de costo) solo viene en el reporte de cuentas de gasto: va entre Fec. Doc. y Debe.
        const hCos = fila.find((w) => /^Cos\.?$/i.test(w.t) && w.x0 > hDoc.x1);
        col = { anexo: hAnexo?.x0 ?? hDoc.x0 - 42, doc: hDoc.x0, fecDoc: hFec?.x0 ?? hDoc.x1 + 8, debe: hDebe.x0, haber: hHaber.x0, cos: hCos ? hCos.x0 - 14 : 0 };
        continue;
      }
      if (/MOVIMIENTOS ACUMULADO|Moneda (Nacional|Extranjera)/i.test(txt) || /^(Fecha|Hora)\s*:/.test(txt)) continue;
      const tit = /^([A-ZÁÉÍÓÚ]+)(?:\s+A\s+([A-ZÁÉÍÓÚ]+))?\s+(20\d{2})\b/.exec(txt);
      if (tit && mesDe(tit[1])) { if (!out.anio) { out.titulo = `${tit[1]}${tit[2] ? ` A ${tit[2]}` : ""} ${tit[3]}`; out.anio = Number(tit[3]); out.mesIni = mesDe(tit[1]); out.mesFin = mesDe(tit[2] ?? tit[1]) || out.mesIni; } continue; }
      const c = /^CUENTA\s*:\s*(\d+)\s*-?\s*(.*)$/i.exec(txt);
      if (c) { cuenta = c[1]; mesSeccion = 0; if (!out.cuentas.some((x) => x.cuenta === cuenta)) out.cuentas.push({ cuenta, nombre: c[2].trim() }); continue; }
      const ms = /^MES\s*:\s*([A-Za-zÁÉÍÓÚáéíóú]+)/.exec(txt);
      if (ms) { mesSeccion = mesDe(ms[1]); suma.set(`${cuenta}|${mesSeccion}`, { debe: 0, haber: 0 }); continue; }
      const tm = /Total del Mes\s+([A-Za-zÁÉÍÓÚáéíóú]+)\s+(-?[\d,]*\d\.\d{2})\s+(-?[\d,]*\d\.\d{2})\s*$/i.exec(txt);
      if (tm) {
        const mes = mesDe(tm[1]) || mesSeccion, sm = suma.get(`${cuenta}|${mes}`) ?? { debe: 0, haber: 0 };
        const t: TotalMes = { cuenta, mes, debe: r2(sm.debe), haber: r2(sm.haber), debePdf: num(tm[2]), haberPdf: num(tm[3]), cuadra: false };
        t.cuadra = Math.abs(t.debe - t.debePdf) < 0.015 && Math.abs(t.haber - t.haberPdf) < 0.015;
        out.totales.push(t); continue;
      }
      if (/TOTAL (MOVIMIENTO CUENTA|GENERAL DE MOVIMIENTOS)/i.test(txt)) continue;
      // Registro: empieza con Mes · Sub. · Comp. · Sec. (cuatro números).
      if (fila.length < 6 || !/^\d{1,2}$/.test(fila[0].t) || !/^\d{2}$/.test(fila[1].t) || !/^\d+$/.test(fila[2].t) || !/^\d+$/.test(fila[3].t)) continue;
      if (!col) { sinColumnas++; continue; }
      const k = col, alto = fila[0].y1 - fila[0].y0, resto = fila.slice(4);
      const fechas = resto.filter((w) => RE_FECHA.test(w.t));
      const fReg = fechas.find((w) => w.x0 < k.anexo - 20) ?? fechas[0];
      const fDoc = fechas.filter((w) => w !== fReg && w.x0 >= k.doc + 20).pop();
      // Importe: el número con 2 decimales que termina más a la derecha, en la zona de Debe / Haber.
      const importes = resto.filter((w) => RE_IMPORTE.test(w.t) && w.x1 > k.debe && Math.abs((w.y1 - w.y0) - alto) < 1.2);
      const iHaber = importes.filter((w) => w.x1 >= k.haber).pop(), iDebe = importes.filter((w) => w.x1 < k.haber).pop();
      if (!iHaber && !iDebe) { sinMonto++; continue; }
      const debe = iDebe ? num(iDebe.t) : 0, haber = iHaber ? num(iHaber.t) : 0;
      // Documento: lo que está en SU columna. La glosa montada encima tiene la letra grande del registro; el documento, más chica.
      const enCol = resto.filter((w) => w.x0 >= k.doc - 10 && w.x0 < k.fecDoc - 3 && !RE_FECHA.test(w.t) && !RE_HORA_P.test(w.t));
      const chicas = enCol.filter((w) => (w.y1 - w.y0) < alto - 1);
      let docW = chicas.length ? chicas : enCol.filter((w) => RE_DOC.test(w.t.toUpperCase()));
      if (!docW.length) docW = enCol.filter((w) => RE_DOC_FIN.test(w.t.toUpperCase())).slice(0, 1);
      const documento = docW.map((w) => w.t).join("").toUpperCase();
      // Anexo (RUC o código): va alineado a la DERECHA de su columna y en letra más chica que la glosa.
      const anexoW = resto.find((w) => w.x0 >= k.anexo - 14 && w.x0 < k.doc - 10 && /^\d{8,11}$/.test(w.t))
        ?? resto.find((w) => /^\d{8,13}$/.test(w.t) && w.x0 >= k.anexo - 40 && w.x0 < k.doc && (w.y1 - w.y0) < alto - 0.5 && !docW.includes(w));
      const cosW = k.cos ? resto.filter((w) => w.x0 >= k.cos && w.x1 < k.debe && /^[A-Z0-9.-]{2,10}$/i.test(w.t) && !RE_HORA_P.test(w.t) && !RE_FECHA.test(w.t)) : [];
      const usados = new Set<Palabra>([...fechas, ...importes, ...docW, ...cosW, ...(anexoW ? [anexoW] : [])]);
      const glosa = resto.filter((w) => !usados.has(w) && !RE_HORA_P.test(w.t) && w.x0 < k.debe && Math.abs((w.y1 - w.y0) - alto) < 1.2).map((w) => w.t).join(" ").replace(/\s+/g, " ").trim();
      const fecReg = fReg ? iso(fReg.t) : "";
      const mov: MovCuenta = { cuenta, mes: Number(fila[0].t) || mesSeccion, sub: fila[1].t, comp: fila[2].t, sec: fila[3].t, fecReg, glosa, anexo: anexoW?.t ?? "", documento, fecDoc: (fDoc ? iso(fDoc.t) : "") || fecReg, debe, haber, pagina: out.paginas };
      if (cosW.length) mov.ccosto = cosW.map((w) => w.t).join(" ");
      out.movimientos.push(mov);
      const kk = `${cuenta}|${mesSeccion || mov.mes}`; const sm = suma.get(kk) ?? { debe: 0, haber: 0 }; sm.debe += debe; sm.haber += haber; suma.set(kk, sm);
    }
  }
  if (!out.anio) out.anio = Number(out.movimientos.find((m) => m.fecReg)?.fecReg.slice(0, 4)) || 0;
  const meses = out.movimientos.map((m) => m.mes).filter(Boolean);
  if (!out.mesIni && meses.length) { out.mesIni = Math.min(...meses); out.mesFin = Math.max(...meses); }
  if (sinMonto) out.avisos.push(`${sinMonto} línea(s) del PDF no traían importe y no se leyeron.`);
  if (sinColumnas) out.avisos.push(`${sinColumnas} línea(s) estaban antes de los títulos de columna y no se leyeron.`);
  for (const t of out.totales.filter((x) => !x.cuadra).slice(0, 12)) out.avisos.push(`Cuenta ${t.cuenta}, ${MESES_ES[t.mes - 1] ?? t.mes}: lo leído suma Debe ${t.debe.toFixed(2)} / Haber ${t.haber.toFixed(2)} y el PDF dice ${t.debePdf.toFixed(2)} / ${t.haberPdf.toFixed(2)}. Revisar ese mes.`);
  return out;
}

/** El mismo reporte exportado a EXCEL (una fila por movimiento, con los mismos títulos de columna).
 *  ⚠️ Sin muestra real todavía: se guía por los títulos (Documento, Debe, Haber, Fec. Doc.…). */
export function leerMovimientosMatriz(rows: unknown[][]): LecturaMovimientos {
  const out: LecturaMovimientos = { empresa: "", titulo: "", anio: 0, mesIni: 0, mesFin: 0, paginas: 0, cuentas: [], movimientos: [], totales: [], avisos: [] };
  const txt = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? "").trim());
  const plano = (v: unknown) => txt(v).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[.\s]+/g, " ").trim();
  const ih = rows.slice(0, 40).findIndex((r) => { const h = r.map(plano); return h.includes("documento") && h.includes("debe") && h.includes("haber"); });
  if (ih < 0) return out;
  const h = rows[ih].map(plano);
  const col = (...n: string[]) => h.findIndex((x) => n.includes(x));
  const cMes = col("mes"), cSub = col("sub", "subdiario"), cComp = col("comp", "comprobante"), cSec = col("sec"), cReg = col("fec reg", "fecha reg", "fecha registro");
  const cGlosa = col("glosa"), cAnexo = col("anexo"), cDoc = col("documento"), cFDoc = col("fec doc", "fecha doc", "fecha documento"), cDebe = col("debe"), cHaber = col("haber");
  const fecha = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : iso(txt(v)) || (/^\d{4}-\d{2}-\d{2}/.test(txt(v)) ? txt(v).slice(0, 10) : ""));
  const n = (v: unknown) => (typeof v === "number" ? v : num(txt(v)));
  for (const r of rows.slice(0, ih)) {
    const t = r.map(txt).filter(Boolean);
    if (!t.length) continue;
    if (!out.empresa && !/movimientos|moneda|fecha|hora|pag/i.test(t[0])) out.empresa = t[0];
    for (const c of t) { const m = /^([A-ZÁÉÍÓÚ]+)(?:\s+A\s+([A-ZÁÉÍÓÚ]+))?\s+(20\d{2})$/.exec(c.toUpperCase()); if (m && mesDe(m[1]) && !out.anio) { out.titulo = c; out.anio = Number(m[3]); out.mesIni = mesDe(m[1]); out.mesFin = mesDe(m[2] ?? m[1]) || out.mesIni; } }
  }
  let cuenta = "", mesSeccion = 0;
  const suma = new Map<string, { debe: number; haber: number }>();
  for (const r of rows.slice(ih + 1)) {
    const linea = r.map(txt).filter(Boolean).join(" ");
    if (!linea) continue;
    const c = /CUENTA\s*:\s*(\d+)\s*-?\s*(.*)$/i.exec(linea);
    if (c) { cuenta = c[1]; mesSeccion = 0; if (!out.cuentas.some((x) => x.cuenta === cuenta)) out.cuentas.push({ cuenta, nombre: c[2].trim() }); continue; }
    const ms = /MES\s*:\s*([A-Za-zÁÉÍÓÚáéíóú]+)/.exec(linea);
    if (ms && !/total/i.test(linea)) { mesSeccion = mesDe(ms[1]); continue; }
    const debe = cDebe >= 0 ? r2(n(r[cDebe])) : 0, haber = cHaber >= 0 ? r2(n(r[cHaber])) : 0;
    const tm = /Total del Mes\s+([A-Za-zÁÉÍÓÚáéíóú]+)/i.exec(linea);
    if (tm) {
      const mes = mesDe(tm[1]) || mesSeccion, s = suma.get(`${cuenta}|${mes}`) ?? { debe: 0, haber: 0 };
      const t: TotalMes = { cuenta, mes, debe: r2(s.debe), haber: r2(s.haber), debePdf: debe, haberPdf: haber, cuadra: false };
      t.cuadra = Math.abs(t.debe - t.debePdf) < 0.015 && Math.abs(t.haber - t.haberPdf) < 0.015;
      out.totales.push(t); continue;
    }
    if (/^total\b|saldo/i.test(linea) || /total (movimiento|general)/i.test(linea)) continue;
    const documento = cDoc >= 0 ? txt(r[cDoc]).toUpperCase().replace(/\s+/g, "") : "";
    if (!debe && !haber) continue;
    if (!documento && cGlosa >= 0 && !txt(r[cGlosa])) continue;
    const mes = (cMes >= 0 ? Number(txt(r[cMes])) : 0) || mesSeccion;
    const fecReg = cReg >= 0 ? fecha(r[cReg]) : "";
    out.movimientos.push({ cuenta, mes: mes || Number(fecReg.slice(5, 7)) || 0, sub: cSub >= 0 ? txt(r[cSub]) : "", comp: cComp >= 0 ? txt(r[cComp]) : "", sec: cSec >= 0 ? txt(r[cSec]) : "", fecReg,
      glosa: cGlosa >= 0 ? txt(r[cGlosa]) : "", anexo: cAnexo >= 0 ? txt(r[cAnexo]) : "", documento, fecDoc: (cFDoc >= 0 ? fecha(r[cFDoc]) : "") || fecReg, debe, haber, pagina: 0 });
    const k = `${cuenta}|${mesSeccion || mes}`; const s = suma.get(k) ?? { debe: 0, haber: 0 }; s.debe += debe; s.haber += haber; suma.set(k, s);
  }
  if (!out.anio) out.anio = Number(out.movimientos.find((m) => m.fecReg)?.fecReg.slice(0, 4)) || 0;
  const meses = out.movimientos.map((m) => m.mes).filter(Boolean);
  if (!out.mesIni && meses.length) { out.mesIni = Math.min(...meses); out.mesFin = Math.max(...meses); }
  // Sin la fila "CUENTA:" (algunas exportaciones no la traen): se asume que es la 70 si así lo dice el contenido.
  if (out.movimientos.length && !out.cuentas.length) { out.cuentas.push({ cuenta: "70", nombre: "Ventas (no indicada en el archivo)" }); for (const m of out.movimientos) m.cuenta = "70"; }
  for (const t of out.totales.filter((x) => !x.cuadra).slice(0, 12)) out.avisos.push(`Cuenta ${t.cuenta}, ${MESES_ES[t.mes - 1] ?? t.mes}: lo leído suma Debe ${t.debe.toFixed(2)} / Haber ${t.haber.toFixed(2)} y el archivo dice ${t.debePdf.toFixed(2)} / ${t.haberPdf.toFixed(2)}. Revisar ese mes.`);
  return out;
}

/** Junta varias lecturas (un reporte partido en varios PDF) de la misma empresa. */
export function unirLecturas(ls: LecturaMovimientos[]): LecturaMovimientos {
  const con = ls.filter((l) => l.movimientos.length);
  const base = con[0] ?? ls[0];
  if (con.length <= 1) return base;
  const out: LecturaMovimientos = { ...base, movimientos: [], totales: [], avisos: [], cuentas: [], paginas: 0 };
  for (const l of con) {
    out.movimientos.push(...l.movimientos); out.totales.push(...l.totales); out.avisos.push(...l.avisos); out.paginas += l.paginas;
    for (const c of l.cuentas) if (!out.cuentas.some((x) => x.cuenta === c.cuenta)) out.cuentas.push(c);
    if (l.anio === out.anio) { out.mesIni = Math.min(out.mesIni || l.mesIni, l.mesIni || out.mesIni); out.mesFin = Math.max(out.mesFin, l.mesFin); }
  }
  return out;
}

// ---- Conciliación -------------------------------------------------------------

export type EstadoIngreso = "ok" | "dif-monto" | "num-distinto" | "solo-contable" | "sin-sire" | "falta-registrar";
export const ETIQUETA_ESTADO: Record<EstadoIngreso, string> = {
  ok: "Conciliado", "dif-monto": "Diferencia de monto", "num-distinto": "Registrado con otro número (verificar)", "solo-contable": "Solo en contabilidad",
  "sin-sire": "Sin SIRE del mes (no verificable)", "falta-registrar": "FALTA REGISTRAR",
};
export interface FilaIngreso {
  estado: EstadoIngreso;
  tipo: string; serie: string; numero: string;
  /** Contabilidad (PDF). */
  documento: string; fechaContable: string; mesRegistro: number; baseContable: number | null; glosa: string; lineas: number;
  /** Asiento(s) del sistema contable donde está: "Sub.-Comp." (p. ej. "03-1352"), para ubicarlo en el sistema. */
  asiento: string;
  /** Cuando se registró con OTRO número: cómo figura en contabilidad (p. ej. "B002-9668"). */
  numeroContable: string;
  /** SIRE. */
  periodoSire: string; fechaSire: string; rucCliente: string; cliente: string; baseSire: number | null; igvSire: number | null; totalSire: number | null;
  diferencia: number | null; obs: string;
}
export interface SireMes {
  periodo: string; estado: "ok" | "sin-movimiento" | "falta" | "incompleto" | "ilegible"; nota?: string; comprobantes: CompNorm[];
  /** De dónde salió el SIRE de ese mes y cuándo se guardó (fecha ISO de la extracción en Detalle SIRE). */
  origen?: "subido" | "guardado"; guardado?: string;
}
export interface ResumenMes {
  periodo: string; mes: string; sire: SireMes["estado"]; nota: string; origen: "subido" | "guardado" | ""; guardado: string;
  nContable: number; baseContable: number; nSire: number; baseSire: number; diferencia: number;
  /** «Total del Mes» que imprime el propio reporte contable (cuenta 70): Debe, Haber y neto (Haber − Debe). null si el reporte no lo trae. */
  debePdf: number | null; haberPdf: number | null; netoPdf: number | null;
  /** Total del mes del sistema contable (el del reporte; si no lo trae, lo leído) menos el valor de venta del SIRE. */
  difTotal: number | null;
  ok: number; difMonto: number; numDistinto: number; soloContable: number; sinSire: number; faltaRegistrar: number; baseFalta: number;
}
/** Libro que se cruza: ventas (cuenta 70, contra el RVIE) o compras (cuentas de gasto y costo, contra el RCE). */
export type LibroCuenta = "ventas" | "compras";
/** Movimientos que no son comprobantes del SIRE, agrupados (compras: honorarios, vouchers de banco, ajustes…). */
export interface GrupoOtros { grupo: string; n: number; importe: number; ejemplo: string }
export interface ConciliacionIngresos {
  libro: LibroCuenta; otrosGrupos: GrupoOtros[];
  empresa: string; titulo: string; anio: number; cuentas: string[];
  filas: FilaIngreso[];
  porMes: ResumenMes[];
  /** Movimientos de la cuenta que no son comprobantes de venta (ajustes, cierre…): se listan aparte. */
  otros: MovCuenta[];
  resumen: {
    comprobantesContable: number; baseContable: number; comprobantesSire: number; baseSire: number;
    ok: number; difMonto: number; numDistinto: number; soloContable: number; sinSire: number; faltaRegistrar: number; baseFaltaRegistrar: number; igvFaltaRegistrar: number; totalFaltaRegistrar: number;
    otros: number; baseOtros: number; lecturaCuadra: boolean; paginas: number;
  };
  avisos: string[];
}

const NOMBRE_TIPO: Record<string, string> = { "1": "Factura", "3": "Boleta", "4": "Liquidación de compra", "5": "Boleto aéreo", "7": "Nota de crédito", "8": "Nota de débito", "12": "Ticket", "14": "Recibo de servicios", "50": "DUA / DAM" };
/** Libro de una lectura por sus cuentas: la 70 = ventas; cuentas de gasto, costo o activo (6x, 9x, 33…) = compras. */
export const esCuentaVentas = (c: string) => c.startsWith("70");
export const esCuentaCompras = (c: string) => /^(6|9|33|34|2[0-9])/.test(c) && !c.startsWith("69");
// En el reporte de COMPRAS (cuentas de gasto) el Documento lleva estos prefijos del sistema contable:
//   FT factura · BV boleta · RC recibo de servicios públicos (tipo 14) · CC/NC nota de crédito · ND nota de débito · TK ticket
//   HO recibo por honorarios (NO va en el RCE) · VR / TR voucher o transferencia de banco (ITF, comisiones) · sin documento = ajustes.
const PREFIJO_COMPRA: Record<string, string> = { FT: "1", FA: "1", BV: "3", BO: "3", LC: "4", CC: "7", NC: "7", ND: "8", TK: "12", RC: "14" };
const GRUPO_OTRO: Record<string, string> = { HO: "Recibos por honorarios (no van en el Registro de Compras del SIRE)", VR: "Vouchers de banco (ITF, comisiones, pagos)", TR: "Transferencias bancarias", PL: "Planilla", DP: "Depreciación" };
const sinCeros = (t: string) => t.replace(/^0+/, "") || "0";
/** Documento del reporte de compras → tipo, serie y número ("FTE0019654" = factura E001-9654; "RCS5AA76622435" = recibo S5AA-76622435). */
function partirDocCompra(doc: string): { tipo: string; serie: string; numero: string } | null {
  const d = doc.trim().toUpperCase();
  // Comprobante FÍSICO: todo dígitos, serie de 3 ("BV0042504" = boleta 004-2504).
  let m = /^([A-Z]{2})(\d{3})(\d{1,10})$/.exec(d);
  if (!m) m = /^([A-Z]{2})([A-Z0-9]{4})(\d{1,10})$/.exec(d);
  if (!m || !PREFIJO_COMPRA[m[1]]) return null;
  return { tipo: PREFIJO_COMPRA[m[1]], serie: sinCeros(m[2]), numero: sinCeros(m[3]) };
}
/** Voucher de banco (VR / TR) que paga un comprobante: la glosa empieza con él ("FT F001-280 / …", "BV 004-2544 / …"). */
function comprobanteEnGlosa(glosa: string): { tipo: string; serie: string; numero: string } | null {
  const m = /^\s*(FT|FA|BV|BO|RC|CC|NC|ND|TK|LC)\s+([A-Z0-9]{1,4})\s*-\s*(\d{1,10})\b/i.exec(glosa);
  if (!m) return null;
  return { tipo: PREFIJO_COMPRA[m[1].toUpperCase()], serie: sinCeros(m[2].toUpperCase()), numero: sinCeros(m[3]) };
}
export const nombreTipo = (t: string) => NOMBRE_TIPO[t] ?? (t && t !== "0" ? `Tipo ${t}` : "Tipo 00 (sin tipo en el SIRE)");
const claveDe = (tipo: string, serie: string, numero: string) => `${tipo}|${serie}|${numero}`;
/** Valor de venta del SIRE (sin IGV); las notas de crédito siempre en negativo. */
// Valor (sin IGV) del comprobante en el SIRE. Ventas: el que dan las columnas del propio SIRE (`CompNorm.valor` = BI
// Gravada + Dscto BI + exonerado + inafecto + exportación), que es lo que se ve en SUNAT; «Total CP − IGV» arrastraba el
// redondeo del total (caso real RTP mar-2026, F001-234134: BI 1,639.82 · IGV 295.18 · Total CP 1,934.90 → salía 1,639.72
// y una «diferencia de monto» de 0.11 que no existe). Si el SIRE no trae esas columnas, o vienen en cero con total
// distinto de cero, se usa Total CP − IGV. Compras: Total CP − IGV (el gasto incluye los cargos que no son IGV).
const valorSire = (c: CompNorm) => { const t = r2(c.total - c.igv); const v = c.valor !== undefined && (c.valor !== 0 || t === 0) ? r2(c.valor) : t; return c.tipoDoc === "7" && v > 0 ? -v : v; };
const firmado = (c: CompNorm, v: number) => (c.tipoDoc === "7" && v > 0 ? -v : v);

/**
 * Cruza el reporte «Movimientos acumulado por cuentas» con el Detalle SIRE de cada mes.
 *  · ventas: la cuenta 70 contra el RVIE (importe = Haber − Debe = valor de venta).
 *  · compras: las cuentas de gasto / costo (92, 94, 95, 97, 6x…) contra el RCE (importe = Debe − Haber = valor de compra
 *    sin IGV; un comprobante repartido en varias cuentas o centros de costo se SUMA). Los recibos por honorarios, los
 *    vouchers de banco y los ajustes no son comprobantes del RCE: van aparte, agrupados.
 */
export function conciliarIngresos(lect: LecturaMovimientos, sire: SireMes[], libro: LibroCuenta = "ventas"): ConciliacionIngresos {
  const avisos = [...lect.avisos];
  const compras = libro === "compras";
  const esCuenta = compras ? (c: string) => !esCuentaVentas(c) : esCuentaVentas;
  const importe = compras ? (m: MovCuenta) => m.debe - m.haber : (m: MovCuenta) => m.haber - m.debe;
  const partir = compras ? partirDocCompra : (doc: string) => { const p = partirDocumento(doc); return p && p.tipo && /^[A-Z]{2}/.test(doc) ? p : null; };
  const CTA = compras ? "las cuentas del reporte" : "la cuenta 70";
  const cuentasVenta = lect.cuentas.filter((c) => esCuenta(c.cuenta)).map((c) => c.cuenta);
  const otrasCuentas = lect.cuentas.filter((c) => !esCuenta(c.cuenta)).map((c) => c.cuenta);
  if (otrasCuentas.length) avisos.push(compras ? `El reporte trae también la(s) cuenta(s) ${otrasCuentas.join(", ")} (ventas): no se usan en el cruce de compras.` : `El PDF trae también la(s) cuenta(s) ${otrasCuentas.join(", ")}: no se usan (solo se cruza la cuenta 70 · Ventas).`);
  const movs = lect.movimientos.filter((m) => esCuenta(m.cuenta));

  // Contabilidad: un comprobante puede ocupar varias líneas (varios ítems o subcuentas): se suman.
  interface Parte { sub: string; comp: string; fecha: string; mes: number; base: number; lineas: number }
  interface Doc { tipo: string; serie: string; numero: string; documento: string; fecha: string; mes: number; base: number; glosa: string; lineas: number; partes: Parte[]; repetidoDe?: string; porGlosa?: string }
  const sumar = (d: Doc, m: MovCuenta) => {
    const imp = r2(importe(m));
    const pt = d.partes.find((x) => x.sub === m.sub && x.comp === m.comp);
    if (pt) { pt.base = r2(pt.base + imp); pt.lineas++; } else d.partes.push({ sub: m.sub, comp: m.comp, fecha: m.fecDoc || m.fecReg, mes: m.mes, base: imp, lineas: 1 });
  };
  const asientoDe = (d: Doc) => d.partes.map((x) => (x.sub || x.comp ? `${x.sub}-${x.comp}` : "")).filter(Boolean).slice(0, 4).join(", ");
  const docs = new Map<string, Doc>();
  const otros: MovCuenta[] = [];
  for (const m of movs) {
    const p = m.documento ? partir(m.documento) : null;
    // Para el cruce SOLO cuentan Documento, fecha del documento, Debe y Haber (pedido del dueño): la glosa no decide.
    if (!p || !p.tipo) { otros.push(m); continue; }
    // Compras: el reporte no trae el RUC del proveedor y dos proveedores pueden tener la misma serie y número
    // (F001-653 de uno y de otro): el comprobante se identifica por documento + FECHA del documento.
    const k = claveDe(p.tipo, p.serie, p.numero) + (compras ? `@${m.fecDoc || ""}` : "");
    const d = docs.get(k);
    if (d) { d.base = r2(d.base + importe(m)); d.lineas++; sumar(d, m); }
    else { const n: Doc = { tipo: p.tipo, serie: p.serie, numero: p.numero, documento: m.documento, fecha: m.fecDoc || m.fecReg, mes: m.mes, base: r2(importe(m)), glosa: m.glosa, lineas: 1, partes: [] }; sumar(n, m); docs.set(k, n); }
  }
  // COMPRAS — vouchers de banco (VR / TR, subdiario 08) que pagan un comprobante: el Documento es el voucher y la factura
  // va al inicio de la glosa ("FT F001-280 / …"). Si ese comprobante NO está ya con su propio documento, el voucher es
  // su único registro en el gasto: entra al cruce con la factura de la glosa. Si ya está registrado con su documento
  // (caso real BA 2026: 26 vouchers, con importes que no son los de la factura citada), va aparte para revisar.
  const complemento = new Set<MovCuenta>();
  if (compras) {
    const yaEsta = new Set(Array.from(docs.values()).map((d) => claveDe(d.tipo, d.serie, d.numero)));
    for (const m of [...otros]) {
      if (!GRUPO_OTRO[m.documento.slice(0, 2)] || !/^(VR|TR)/.test(m.documento)) continue;
      const p = comprobanteEnGlosa(m.glosa);
      if (!p) continue;
      if (yaEsta.has(claveDe(p.tipo, p.serie, p.numero))) { complemento.add(m); continue; }
      const k = `${claveDe(p.tipo, p.serie, p.numero)}@g${m.fecDoc || ""}`;
      const d = docs.get(k);
      if (d) { d.base = r2(d.base + importe(m)); d.lineas++; sumar(d, m); }
      else { const n: Doc = { tipo: p.tipo, serie: p.serie, numero: p.numero, documento: m.documento, fecha: m.fecDoc || m.fecReg, mes: m.mes, base: r2(importe(m)), glosa: m.glosa, lineas: 1, partes: [], porGlosa: m.documento }; sumar(n, m); docs.set(k, n); }
      otros.splice(otros.indexOf(m), 1);
    }
  }

  // SIRE: todos los meses disponibles, por tipo + serie + número.
  const anio = lect.anio;
  const estadoMes = new Map<string, SireMes>(sire.map((s) => [s.periodo, s]));
  const enSire = new Map<string, { c: CompNorm; periodo: string }>();
  /** Compras: comprobantes del SIRE con el mismo tipo, serie y número (uno por proveedor). */
  const candidatos = new Map<string, string[]>();
  let repetidos = 0;
  for (const s of sire) {
    if (s.estado !== "ok") continue;
    for (const c of s.comprobantes) {
      const kb = claveDe(c.tipoDoc, c.serie, c.numero);
      const k = compras ? `${kb}#${c.rucContraparte}` : kb; // en compras, cada proveedor es un comprobante distinto
      if (enSire.has(k)) { repetidos++; continue; }
      enSire.set(k, { c, periodo: s.periodo });
      if (compras) candidatos.set(kb, [...(candidatos.get(kb) ?? []), k]);
    }
  }
  if (repetidos) avisos.push(`${repetidos} comprobante(s) aparecen en el SIRE de más de un mes: se tomó el primero.`);
  // SUNAT a veces trae un comprobante con Tipo CP «00» (caso real: boletas B001 de San Cristóbal VIP). Sin tipo no
  // calza la llave tipo + serie + número y el mismo comprobante salía dos veces: «solo en contabilidad» y «falta
  // registrar». Esos se emparejan por SERIE + NÚMERO (solo los del SIRE sin tipo: una boleta y una nota de crédito
  // pueden compartir serie y número, así que con tipo conocido nunca se cruzan entre sí).
  const sinTipo = new Map<string, string[]>();
  for (const [k, s] of enSire) { if (s.c.tipoDoc && s.c.tipoDoc !== "0") continue; const sn = `${s.c.serie}|${s.c.numero}`; sinTipo.set(sn, [...(sinTipo.get(sn) ?? []), k]); }
  const porSerieNumero = (serie: string, numero: string, usados: Set<string>) => (sinTipo.get(`${serie}|${numero}`) ?? []).find((k) => !usados.has(k));

  const filas: FilaIngreso[] = [];
  const usados = new Set<string>();
  const perDe = (fecha: string, mes: number) => (/^\d{4}-\d{2}/.test(fecha) ? fecha.slice(0, 4) + fecha.slice(5, 7) : `${anio}${String(mes).padStart(2, "0")}`);
  // 1.º los que calzan con su tipo; después, lo que quedó suelto contra los del SIRE sin tipo.
  const sueltos = new Map<string, string>();
  for (const [k] of docs) if (enSire.has(k)) usados.add(k);
  // COMPRAS — el comprobante se ubica por FACTURA (tipo + serie + número), FECHA y MONTO (pedido del dueño). Entre los
  // del SIRE con ese número: 1.º misma fecha y mismo monto · 2.º mismo monto · 3.º misma fecha · 4.º el único que queda.
  const directos = new Set<string>();
  const mismoDia = (a: string, b: string) => /^\d{4}-\d{2}-\d{2}/.test(a) && a.slice(0, 10) === b.slice(0, 10);
  if (compras) {
    const baseDe = (k: string) => (k.includes("@") ? k.slice(0, k.indexOf("@")) : k);
    const libres = (k: string) => (candidatos.get(baseDe(k)) ?? []).filter((x) => !usados.has(x));
    const igualMonto = (d: Doc, c: CompNorm) => Math.abs(valorSire(c) - d.base) <= TOLERANCIA_INGRESO || Math.abs(firmado(c, c.total) - d.base) <= TOLERANCIA_INGRESO;
    const tomar = (k: string, ks: string | undefined) => { if (!ks) return; usados.add(ks); sueltos.set(k, ks); directos.add(k); };
    const pases: ((d: Doc, c: CompNorm) => boolean)[] = [(d, c) => mismoDia(d.fecha, c.fecha) && igualMonto(d, c), igualMonto, (d, c) => mismoDia(d.fecha, c.fecha)];
    for (const vale of pases) for (const [k, d] of docs) { if (sueltos.has(k)) continue; tomar(k, libres(k).find((x) => vale(d, enSire.get(x)!.c))); }
    for (const [k] of docs) { if (sueltos.has(k)) continue; const l = libres(k); if (l.length === 1) tomar(k, l[0]); }
  }
  for (const [k, d] of docs) { if (enSire.has(k)) continue; const alt = porSerieNumero(d.serie, d.numero, usados); if (alt) { usados.add(alt); sueltos.set(k, alt); } }

  // RESCATE: lo que sigue suelto en los dos lados se empareja cuando el documento contable TERMINA en la serie y el
  // número del comprobante del SIRE y el valor de venta es el mismo. Cubre un documento leído con otro formato
  // (prefijo distinto, texto pegado, número con otros ceros) sin arriesgar cruces falsos.
  const rescatados = new Set<string>();
  const libresPorNumero = new Map<string, string[]>();
  for (const [k, sx] of enSire) { if (usados.has(k) || !sx.c.numero) continue; libresPorNumero.set(sx.c.numero, [...(libresPorNumero.get(sx.c.numero) ?? []), k]); }
  const alnum = (t: string) => t.toUpperCase().replace(/[^A-Z0-9]/g, "");
  // Se mira el documento Y la glosa: en algunos reportes la glosa ya trae el comprobante ("FT F007-0013960 /VTA-1") y,
  // si una glosa larga se monta sobre la columna Documento, el código queda mezclado con otras letras.
  const rescatar = (documento: string, glosa: string, base: number): string | undefined => {
    const T = `${documento} ${glosa}`.toUpperCase();
    const vistos = new Set<string>();
    for (const run of T.match(/\d+/g) ?? []) {
      for (let i = 0; i < run.length; i++) {
        const numero = run.slice(i).replace(/^0+/, "");
        if (!numero || vistos.has(numero)) continue;
        vistos.add(numero);
        for (const k of libresPorNumero.get(numero) ?? []) {
          if (usados.has(k)) continue;
          const c = enSire.get(k)!.c, serie = alnum(c.serie);
          // La serie seguida (con o sin guion o espacio) de ceros y el número, sin más dígitos después.
          if (!serie || !new RegExp(`${serie}[\\s-]*0*${numero}(?!\\d)`).test(T)) continue;
          const v = valorSire(c), sinT = !c.tipoDoc || c.tipoDoc === "0";
          if (Math.abs(v - base) <= TOLERANCIA_INGRESO || (sinT && Math.abs(Math.abs(v) - Math.abs(base)) <= TOLERANCIA_INGRESO)) return k;
        }
      }
    }
    return undefined;
  };
  if (libresPorNumero.size) {
    for (const [k, d] of docs) { if (enSire.has(k) || sueltos.has(k)) continue; const alt = rescatar(d.documento, d.glosa, d.base); if (alt) { usados.add(alt); sueltos.set(k, alt); rescatados.add(k); } }
    // También los movimientos cuyo documento no se reconoció como comprobante (o que no traen documento).
    const crudos = new Map<string, MovCuenta[]>();
    otros.forEach((m, i) => { const kk = m.documento || `#${i}`; crudos.set(kk, [...(crudos.get(kk) ?? []), m]); });
    for (const [kk, ms] of crudos) {
      const doc = ms[0].documento;
      if (compras && GRUPO_OTRO[doc.slice(0, 2)]) continue; // honorarios y vouchers de banco: nunca son un comprobante del RCE
      const base = r2(ms.reduce((a, m) => a + importe(m), 0));
      const alt = rescatar(doc, ms.map((m) => m.glosa).join(" "), base);
      if (!alt) continue;
      const c = enSire.get(alt)!.c, k = `x|${kk}`;
      usados.add(alt); sueltos.set(k, alt); rescatados.add(k);
      const nd: Doc = { tipo: c.tipoDoc, serie: c.serie, numero: c.numero, documento: doc, fecha: ms[0].fecDoc || ms[0].fecReg, mes: ms[0].mes, base, glosa: ms[0].glosa, lineas: ms.length, partes: [] };
      for (const m of ms) sumar(nd, m);
      docs.set(k, nd);
      for (const m of ms) otros.splice(otros.indexOf(m), 1);
    }
  }
  // DOCUMENTO REPETIDO EN DOS ASIENTOS: si un comprobante figura en más de un asiento y la suma no es la del SIRE, pero
  // una parte de esos asientos SÍ lo es, el asiento que sobra es otro comprobante digitado con este mismo número. Se separa
  // para buscarle su comprobante real (paso siguiente).
  for (const [k, d] of Array.from(docs)) {
    const kS = enSire.has(k) ? k : sueltos.get(k);
    if (!kS || d.partes.length < 2 || d.partes.length > 8) continue;
    const v = valorSire(enSire.get(kS)!.c);
    if (Math.abs(d.base - v) <= TOLERANCIA_INGRESO) continue;
    const fS = enSire.get(kS)!.c.fecha, fSire = /^\d{4}-\d{2}-\d{2}/.test(fS) ? Date.parse(fS.slice(0, 10)) : 0;
    let mejor: number[] | null = null;
    for (let mask = 1; mask < (1 << d.partes.length) - 1; mask++) {
      const idx = d.partes.map((_, i) => i).filter((i) => mask & (1 << i));
      if (Math.abs(r2(idx.reduce((a, i) => a + d.partes[i].base, 0)) - v) > TOLERANCIA_INGRESO) continue;
      // Entre varias formas de cuadrar: la que conserva más asientos y, si empatan, los de fecha más cercana a la del SIRE.
      const lejos = (ii: number[]) => ii.reduce((a, i) => a + (/^\d{4}-\d{2}-\d{2}/.test(d.partes[i].fecha) && fSire ? Math.abs(Date.parse(d.partes[i].fecha.slice(0, 10)) - fSire) / 86400000 : 0), 0);
      if (!mejor || idx.length > mejor.length || (idx.length === mejor.length && lejos(idx) < lejos(mejor))) mejor = idx;
    }
    if (!mejor) continue;
    const quedan = mejor.map((i) => d.partes[i]), sobran = d.partes.filter((_, i) => !mejor!.includes(i));
    const ref = quedan.map((x) => `${x.sub}-${x.comp}`).join(", ");
    for (const x of sobran) {
      const kd = `dup|${k}|${x.sub}-${x.comp}`;
      docs.set(kd, { ...d, fecha: x.fecha, mes: x.mes, base: x.base, lineas: x.lineas, partes: [x], repetidoDe: ref });
      // El SIRE también puede traer ese comprobante DOS veces: una con su tipo y otra con tipo «00» (caso real San
      // Cristóbal VIP abr-2026, boleta B001-22327 en los asientos 03-1101 y 03-1102). El asiento que sobra se
      // empareja con esa segunda línea del SIRE si el importe es el mismo.
      const alt = (sinTipo.get(`${d.serie}|${d.numero}`) ?? []).find((ks) => !usados.has(ks) && Math.abs(Math.abs(valorSire(enSire.get(ks)!.c)) - Math.abs(x.base)) <= TOLERANCIA_INGRESO);
      if (alt) { usados.add(alt); sueltos.set(kd, alt); }
    }
    d.partes = quedan; d.base = r2(quedan.reduce((a, x) => a + x.base, 0)); d.lineas = quedan.reduce((a, x) => a + x.lineas, 0);
  }

  // NÚMERO MAL DIGITADO: lo que queda solo en contabilidad se empareja con lo que queda solo en el SIRE cuando es el mismo
  // tipo y serie, el mismo valor de venta y la fecha está a 5 días o menos; entre varios posibles, el número más parecido
  // (caso real RTV: el SIRE tiene la boleta B002-9662 y contabilidad la registró como B002-9668). También la serie mal
  // digitada (mismo número, otra serie). Queda como «Registrado con otro número (verificar)», no como faltante.
  const otroNumero = new Map<string, string>();
  {
    const dias = (a: string, b: string) => (/^\d{4}-\d{2}-\d{2}/.test(a) && /^\d{4}-\d{2}-\d{2}/.test(b) ? Math.abs(Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / 86400000 : 99);
    const distintos = (a: string, b: string) => { const n = Math.max(a.length, b.length), x = a.padStart(n, "0"), y = b.padStart(n, "0"); let c = 0; for (let i = 0; i < n; i++) if (x[i] !== y[i]) c++; return c; };
    const diaDe = (f: string) => (/^\d{4}-\d{2}-\d{2}/.test(f) ? Math.round(Date.parse(f.slice(0, 10)) / 86400000) : NaN);
    const libresC = Array.from(docs).filter(([k]) => !enSire.has(k) && !sueltos.has(k));
    if (libresC.length) {
      const porSerie = new Map<string, string[]>(), porNum = new Map<string, string[]>();
      for (const [k, sx] of enSire) {
        if (usados.has(k) || !sx.c.tipoDoc || sx.c.tipoDoc === "0") continue;
        // Por serie, importe redondeado al sol y día: con miles de comprobantes sueltos no se compara todo contra todo.
        const a = `${sx.c.tipoDoc}|${sx.c.serie}|${Math.round(valorSire(sx.c))}|${diaDe(sx.c.fecha)}`, b = `${sx.c.tipoDoc}|${sx.c.numero}`;
        porSerie.set(a, [...(porSerie.get(a) ?? []), k]); porNum.set(b, [...(porNum.get(b) ?? []), k]);
      }
      const pares: { kc: string; ks: string; p: number }[] = [];
      for (const [kc, d] of libresC) {
        const mios: { kc: string; ks: string; p: number }[] = [];
        const sol = Math.round(d.base), dia = diaDe(d.fecha);
        if (!Number.isNaN(dia)) for (let dd = 0; dd <= 5; dd++) for (const sg of dd ? [-1, 1] : [1]) for (const n of [sol - 1, sol, sol + 1]) {
          // De cada día se miran a lo más 60 (si hay más sueltos iguales ese día, no es un error de digitación aislado).
          for (const ks of (porSerie.get(`${d.tipo}|${d.serie}|${n}|${dia + sg * dd}`) ?? []).slice(0, 60)) {
            const c = enSire.get(ks)!.c; if (Math.abs(valorSire(c) - d.base) > TOLERANCIA_INGRESO) continue;
            mios.push({ kc, ks, p: distintos(d.numero, c.numero) * 10 + dd });
          }
        }
        mios.sort((x, y) => x.p - y.p); pares.push(...mios.slice(0, 6)); // a lo más los 6 más parecidos de cada uno
        for (const ks of porNum.get(`${d.tipo}|${d.numero}`) ?? []) {
          const c = enSire.get(ks)!.c; if (c.serie === d.serie || Math.abs(valorSire(c) - d.base) > TOLERANCIA_INGRESO) continue;
          const dd = dias(d.fecha, c.fecha); if (dd > 5) continue;
          pares.push({ kc, ks, p: 5 + dd });
        }
      }
      pares.sort((a, b) => a.p - b.p);
      for (const x of pares) { if (otroNumero.has(x.kc) || usados.has(x.ks)) continue; otroNumero.set(x.kc, x.ks); usados.add(x.ks); }
    }
  }

  for (const [k, d] of docs) {
    const kSire = enSire.has(k) ? k : sueltos.get(k) ?? otroNumero.get(k);
    const s = kSire ? enSire.get(kSire) : undefined;
    const porNumero = Boolean(s) && kSire !== k && !otroNumero.has(k) && !directos.has(k);
    const base: FilaIngreso = {
      estado: "ok", tipo: d.tipo, serie: d.serie, numero: d.numero, documento: d.documento, fechaContable: d.fecha, mesRegistro: d.mes, baseContable: d.base, glosa: d.glosa, lineas: d.lineas,
      periodoSire: "", fechaSire: "", rucCliente: "", cliente: "", baseSire: null, igvSire: null, totalSire: null, diferencia: null, obs: "",
      asiento: asientoDe(d), numeroContable: "",
    };
    if (s) {
      // Sin tipo en el SIRE no se sabe si es nota de crédito: toma el signo de contabilidad cuando el importe es el mismo.
      let v = valorSire(s.c), fl = 1;
      if (porNumero && Math.sign(v) !== Math.sign(d.base) && Math.abs(Math.abs(v) - Math.abs(d.base)) <= TOLERANCIA_INGRESO) { v = -v; fl = -1; }
      base.periodoSire = s.periodo; base.fechaSire = s.c.fecha; base.rucCliente = s.c.rucContraparte; base.cliente = s.c.razonSocial;
      base.baseSire = v; base.igvSire = fl * firmado(s.c, s.c.igv); base.totalSire = fl * firmado(s.c, s.c.total);
      base.diferencia = r2(d.base - v);
      base.estado = Math.abs(base.diferencia) <= TOLERANCIA_INGRESO ? "ok" : "dif-monto";
      // Compras sin derecho a crédito fiscal: el IGV se cargó al gasto, así que contabilidad = total del comprobante.
      let conIgv = false;
      if (compras && base.estado === "dif-monto" && Math.abs(d.base - (base.totalSire ?? 0)) <= TOLERANCIA_INGRESO) { conIgv = true; base.estado = "ok"; base.baseSire = base.totalSire; base.diferencia = 0; }
      if (otroNumero.has(k)) {
        // El comprobante real es el del SIRE; en contabilidad está con otro número (o serie).
        base.estado = "num-distinto"; base.numeroContable = `${d.serie}-${d.numero}`;
        base.tipo = s.c.tipoDoc; base.serie = s.c.serie; base.numero = s.c.numero;
      }
      const perReg = `${anio}${String(d.mes).padStart(2, "0")}`;
      const notas: string[] = [];
      if (conIgv) notas.push("El gasto incluye el IGV (se registró sin crédito fiscal): se comparó con el total del comprobante.");
      if (d.porGlosa) notas.push(`Registrado desde el voucher de banco ${d.porGlosa} (asiento ${base.asiento}): la factura figura en la glosa y la fecha es la del pago.`);
      if (compras && directos.has(k) && !d.porGlosa && d.fecha && s.c.fecha && !mismoDia(d.fecha, s.c.fecha)) notas.push(`Fecha del documento distinta: contabilidad ${d.fecha.slice(8, 10)}/${d.fecha.slice(5, 7)}/${d.fecha.slice(0, 4)} y SIRE ${s.c.fecha.slice(8, 10)}/${s.c.fecha.slice(5, 7)}/${s.c.fecha.slice(0, 4)}.`);
      if (base.estado === "num-distinto") notas.push(`Mismo importe y fecha cercana: en contabilidad figura como ${d.serie}-${d.numero}${base.asiento ? ` (asiento ${base.asiento})` : ""} y en el SIRE es ${s.c.serie}-${s.c.numero}. Posible número mal digitado.${d.repetidoDe ? ` El ${d.serie}-${d.numero} también está en el asiento ${d.repetidoDe}.` : ""}`);
      if (base.estado === "dif-monto") notas.push(Math.abs(Math.abs(d.base) - Math.abs(v)) <= TOLERANCIA_INGRESO ? "Mismo importe con signo contrario (revisar si es nota de crédito)." : `Contabilidad ${d.base.toFixed(2)} vs SIRE ${v.toFixed(2)}.`);
      if (d.repetidoDe && porNumero) notas.push(`El ${d.serie}-${d.numero} está dos veces en contabilidad (asientos ${d.repetidoDe} y ${base.asiento}) y también dos veces en el SIRE: revisar si es un duplicado.`);
      if (rescatados.has(k)) notas.push(`Emparejado por serie, número e importe: en el reporte contable figura como «${d.documento || d.glosa}».`);
      else if (porNumero) notas.push(`En el SIRE figura con tipo de comprobante «${(s.c.tipoDoc || "0").padStart(2, "0")}»: se emparejó por serie y número.`);
      if (d.mes && perReg !== s.periodo) notas.push(`Registrado en ${MESES_ES[d.mes - 1] ?? d.mes} y en el SIRE de ${MESES_ES[Number(s.periodo.slice(4)) - 1] ?? s.periodo}.`);
      if (d.lineas > 1) notas.push(compras ? `${d.lineas} líneas en las cuentas de gasto (sumadas).` : `${d.lineas} líneas en la cuenta 70 (sumadas).`);
      base.obs = notas.join(" ");
    } else {
      // ¿Hay SIRE del mes de ese comprobante? Si no, no se puede afirmar que falte en SUNAT.
      const p1 = perDe(d.fecha, d.mes), p2 = `${anio}${String(d.mes).padStart(2, "0")}`;
      const e1 = estadoMes.get(p1)?.estado, e2 = estadoMes.get(p2)?.estado;
      const verificable = (e1 === "ok" || e1 === "sin-movimiento") || (e2 === "ok" || e2 === "sin-movimiento");
      base.estado = verificable ? "solo-contable" : "sin-sire";
      base.obs = d.porGlosa ? `Voucher de banco ${d.porGlosa} (asiento ${base.asiento}) que cita este comprobante en la glosa: no está en el SIRE de los meses disponibles.` : d.repetidoDe ? `Documento repetido: el ${d.serie}-${d.numero} ya está en el asiento ${d.repetidoDe}; este asiento (${base.asiento}) no tiene comprobante en el SIRE.` : verificable ? "Está en contabilidad y no en el SIRE de ese mes." : `Falta el Detalle SIRE de ${MESES_ES[Number(p1.slice(4)) - 1] ?? p1} ${p1.slice(0, 4)}: no se pudo verificar.`;
    }
    filas.push(base);
  }
  // Comprobantes que el reporte trae en OTRA cuenta (no la 70): no se cruzan, pero si el SIRE los tiene se dice dónde están.
  const enOtraCuenta = new Map<string, string>();
  for (const m of lect.movimientos) {
    if (compras || esCuenta(m.cuenta) || !m.documento) continue;
    const p = partirDocumento(m.documento);
    if (p?.tipo) enOtraCuenta.set(claveDe(p.tipo, p.serie, p.numero), m.cuenta);
  }
  let enOtra = 0;
  // Lo que está en el SIRE y NO en contabilidad: falta registrar.
  for (const [k, s] of enSire) {
    if (usados.has(k)) continue;
    const v = valorSire(s.c);
    const otra = enOtraCuenta.get(k);
    if (otra) enOtra++;
    filas.push({
      estado: "falta-registrar", tipo: s.c.tipoDoc, serie: s.c.serie, numero: s.c.numero, documento: "", fechaContable: "", mesRegistro: 0, baseContable: null, glosa: "", lineas: 0,
      periodoSire: s.periodo, fechaSire: s.c.fecha, rucCliente: s.c.rucContraparte, cliente: s.c.razonSocial, baseSire: v, igvSire: firmado(s.c, s.c.igv), totalSire: firmado(s.c, s.c.total),
      asiento: "", numeroContable: "", diferencia: r2(-v), obs: otra ? `Está en el reporte contable, pero en la cuenta ${otra} (no en la 70).` : compras ? "Está en el SIRE y no en las cuentas de gasto del reporte (puede estar en una cuenta de activo o de existencias, que este reporte no trae)." : "Está en el SIRE y no en la cuenta 70 del PDF.",
    });
  }
  const orden = (f: FilaIngreso) => `${f.periodoSire || `${anio}${String(f.mesRegistro).padStart(2, "0")}`}|${f.tipo.padStart(2, "0")}|${f.serie}|${f.numero.padStart(10, "0")}`;
  filas.sort((a, b) => orden(a).localeCompare(orden(b)));

  // Resumen por mes (contabilidad por mes de registro; SIRE por su periodo).
  const periodos = new Set<string>(sire.map((s) => s.periodo));
  for (const d of docs.values()) if (d.mes) periodos.add(`${anio}${String(d.mes).padStart(2, "0")}`);
  const porMes: ResumenMes[] = Array.from(periodos).sort().map((periodo) => {
    const s = estadoMes.get(periodo);
    const m = Number(periodo.slice(4));
    const r: ResumenMes = { periodo, mes: `${MESES_ES[m - 1] ?? periodo} ${periodo.slice(0, 4)}`, sire: s?.estado ?? "falta", nota: s?.nota ?? "", origen: s?.origen ?? "", guardado: s?.guardado ?? "", debePdf: null, haberPdf: null, netoPdf: null, difTotal: null, nContable: 0, baseContable: 0, nSire: 0, baseSire: 0, diferencia: 0, ok: 0, difMonto: 0, numDistinto: 0, soloContable: 0, sinSire: 0, faltaRegistrar: 0, baseFalta: 0 };
    if (s?.estado === "ok") for (const c of s.comprobantes) { r.nSire++; r.baseSire += valorSire(c); }
    return r;
  });
  const idx = new Map(porMes.map((r) => [r.periodo, r]));
  for (const f of filas) {
    const pc = f.mesRegistro ? `${anio}${String(f.mesRegistro).padStart(2, "0")}` : "";
    const rc = pc ? idx.get(pc) : undefined;
    if (rc && f.baseContable != null) { rc.nContable++; rc.baseContable += f.baseContable; }
    const r = idx.get(f.estado === "falta-registrar" ? f.periodoSire : pc) ?? rc;
    if (!r) continue;
    if (f.estado === "ok") r.ok++; else if (f.estado === "dif-monto") r.difMonto++; else if (f.estado === "num-distinto") r.numDistinto++; else if (f.estado === "solo-contable") r.soloContable++; else if (f.estado === "sin-sire") r.sinSire++;
    else { r.faltaRegistrar++; r.baseFalta += f.baseSire ?? 0; }
  }
  // «Total del Mes» del reporte (suma de las cuentas 70…): es el total del sistema contable contra el que se compara el SIRE.
  for (const t of lect.totales) {
    if (!esCuenta(t.cuenta) || !t.mes) continue;
    const r = idx.get(`${anio}${String(t.mes).padStart(2, "0")}`);
    if (!r) continue;
    r.debePdf = r2((r.debePdf ?? 0) + t.debePdf); r.haberPdf = r2((r.haberPdf ?? 0) + t.haberPdf); r.netoPdf = compras ? r2(r.debePdf - r.haberPdf) : r2(r.haberPdf - r.debePdf);
  }
  for (const r of porMes) {
    r.baseContable = r2(r.baseContable); r.baseSire = r2(r.baseSire); r.baseFalta = r2(r.baseFalta); r.diferencia = r2(r.baseContable - r.baseSire);
    // Compras: el total del reporte incluye honorarios, vouchers de banco y ajustes, que no van en el SIRE; se compara
    // lo que sí es comprobante.
    r.difTotal = r.sire === "ok" || r.sire === "sin-movimiento" ? r2((compras ? r.baseContable : r.netoPdf ?? r.baseContable) - r.baseSire) : null;
  }

  const cuenta = (e: EstadoIngreso) => filas.filter((f) => f.estado === e);
  const falta = cuenta("falta-registrar");
  const sinDatos = sire.filter((s) => s.estado === "falta" || s.estado === "incompleto" || s.estado === "ilegible");
  if (sinDatos.length) avisos.unshift(`Falta el Detalle SIRE de ${libro} de ${sinDatos.length} mes(es): ${sinDatos.map((s) => MESES_ES[Number(s.periodo.slice(4)) - 1] ?? s.periodo).join(", ")}. Los comprobantes de esos meses no se pudieron verificar.`);
  if (!cuentasVenta.length) avisos.unshift(compras ? "El reporte no trae cuentas de gasto." : "El PDF no trae la cuenta 70 (Ventas).");
  if (enOtra) avisos.push(`${enOtra} de los comprobantes que «faltan registrar» SÍ están en el reporte, pero en otra cuenta que no es la 70 (ver la observación de cada uno).`);
  // Lo que no es comprobante del SIRE, agrupado (en compras: honorarios, vouchers de banco, ajustes sin documento…).
  const grupos = new Map<string, GrupoOtros>();
  for (const m of otros) {
    const pref = /^[A-Z]{2}/.exec(m.documento)?.[0] ?? "";
    const grupo = complemento.has(m) ? "Vouchers de banco cuya glosa cita un comprobante que YA está registrado con su propio documento (gasto cargado por banco: revisar)" : !m.documento ? "Sin documento (ajustes, diferencia de cambio, asientos de cierre)" : (compras ? GRUPO_OTRO[pref] : undefined) ?? `Documento con prefijo «${pref || m.documento.slice(0, 2)}» (no reconocido como comprobante)`;
    const g = grupos.get(grupo) ?? { grupo, n: 0, importe: 0, ejemplo: m.documento };
    g.n++; g.importe = r2(g.importe + importe(m)); grupos.set(grupo, g);
  }
  const otrosGrupos = Array.from(grupos.values()).sort((x, y) => y.n - x.n);
  // Señales de un problema de LECTURA del documento (no de contabilidad): se muestran con ejemplos para poder ubicarlo.
  const raros = otros.filter((m) => m.documento && !(compras && GRUPO_OTRO[m.documento.slice(0, 2)]));
  if (raros.length) avisos.push(`${raros.length} movimiento(s) de ${CTA} traen un documento que no se reconoció como comprobante (p. ej. ${Array.from(new Set(raros.map((m) => `«${m.documento}»`))).slice(0, 5).join(", ")}): están en «Otros movimientos».`);
  const sinDoc = otros.filter((m) => !m.documento).length;
  if (sinDoc > 0) avisos.push(`${sinDoc} movimiento(s) de ${CTA} no traen documento: están en «Otros movimientos».`);
  if (compras) { const ho = otrosGrupos.find((g) => g.grupo.startsWith("Recibos por honorarios")); if (ho) avisos.push(`${ho.n} movimiento(s) son recibos por honorarios (S/ ${ho.importe.toFixed(2)}): no se cruzan porque no van en el Registro de Compras del SIRE.`); }
  const nSolo = cuenta("solo-contable").length;
  if (nSolo >= 20 && falta.length >= 20 && Math.min(nSolo, falta.length) * 20 >= docs.size) avisos.push(`Hay muchos comprobantes sin emparejar en los DOS lados (${nSolo} solo en contabilidad y ${falta.length} solo en el SIRE): revisa si la serie o el número se escriben distinto en contabilidad. Ejemplos de contabilidad: ${cuenta("solo-contable").slice(0, 4).map((f) => `«${f.documento}»`).join(", ")}.`);
  return {
    libro, otrosGrupos,
    empresa: lect.empresa, titulo: lect.titulo, anio, cuentas: cuentasVenta, filas, porMes, otros,
    resumen: {
      comprobantesContable: docs.size, baseContable: r2(Array.from(docs.values()).reduce((a, d) => a + d.base, 0)),
      comprobantesSire: enSire.size, baseSire: r2(Array.from(enSire.values()).reduce((a, s) => a + valorSire(s.c), 0)),
      ok: cuenta("ok").length, difMonto: cuenta("dif-monto").length, numDistinto: cuenta("num-distinto").length, soloContable: cuenta("solo-contable").length, sinSire: cuenta("sin-sire").length,
      faltaRegistrar: falta.length, baseFaltaRegistrar: r2(falta.reduce((a, f) => a + (f.baseSire ?? 0), 0)), igvFaltaRegistrar: r2(falta.reduce((a, f) => a + (f.igvSire ?? 0), 0)), totalFaltaRegistrar: r2(falta.reduce((a, f) => a + (f.totalSire ?? 0), 0)),
      otros: otros.length, baseOtros: r2(otros.reduce((a, m) => a + importe(m), 0)),
      lecturaCuadra: lect.totales.length > 0 && lect.totales.every((t) => t.cuadra), paginas: lect.paginas,
    },
    avisos,
  };
}
