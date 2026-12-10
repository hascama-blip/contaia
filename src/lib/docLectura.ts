// ============================================================
//  Lectura de documentos de SUNAT por su TEXTO (puro, sin red ni disco)
// ============================================================
// Calibrado con documentos reales (CORPORACION LOOK PERU, oct-2026):
//   · "Constancia NPS"                         → N° de pago SUNAT, hasta cuándo se paga, tributos y total
//   · "Constancia Formulario - 0621 / 0601"    → N° de orden, periodo, tributos con su deuda, total;
//                                                 en el 0601 (PLAME) también N° de trabajadores y de 4ta
//   · "Constancia de Recepción del Registro de Ventas / Compras" (SIRE) → totales del periodo y anotación
//   · "PDT IGV - RENTA MENSUAL · DECLARACIÓN PAGO" (detalle de casillas del 621) → casillas con su monto
//   · "PROPUESTA DE CASILLAS - VISTA COMPARADA" (SIRE) → solo se reconoce
// Funcionan con el texto en columnas (`pdftotext -layout`) y, donde se puede, con el de unpdf.

import type { CasillaDeclaracion, SireBloque } from "./types";

export type ClaseSunat = "nps" | "constancia621" | "constancia601" | "recepcionVentas" | "recepcionCompras" | "casillas621" | "propuestaCasillas";

const plano = (t: string) => t.toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const junto = (t: string) => t.replace(/ /g, " ").replace(/\s+/g, " ").trim();
const num = (s: string | undefined | null): number => { const x = Number(String(s ?? "").replace(/[^\d.-]/g, "")); return Number.isFinite(x) ? x : 0; };
const r2 = (x: number) => Math.round((x + 1e-9) * 100) / 100;

export function claseSunat(texto: string): ClaseSunat | null {
  const t = plano(texto.slice(0, 6000));
  if (/CONSTANCIA NPS|NUMERO DE PAGO SUNAT/.test(t)) return "nps";
  if (/CONSTANCIA FORMULARIO\s*-\s*0?621\b/.test(t)) return "constancia621";
  if (/CONSTANCIA FORMULARIO\s*-\s*0?601\b/.test(t)) return "constancia601";
  if (/CONSTANCIA DE RECEPCION DEL REGISTRO DE VENTAS/.test(t)) return "recepcionVentas";
  if (/CONSTANCIA DE RECEPCION DEL REGISTRO DE COMPRAS/.test(t)) return "recepcionCompras";
  if (/PROPUESTA DE CASILLAS/.test(t)) return "propuestaCasillas";
  if (/PDT IGV\s*-\s*RENTA MENSUAL/.test(t) && /DECLARACION PAGO/.test(t)) return "casillas621";
  return null;
}

/** Nombres cortos de los tributos más usados (código de SUNAT). */
export const TRIBUTOS: Record<string, string> = {
  "1011": "IGV", "1012": "IGV · utilización de servicios", "3111": "Renta 3ra · Régimen General", "3121": "Renta · Régimen MYPE Tributario", "3311": "Renta · Régimen Especial",
  "3042": "Renta 4ta · retenciones", "3052": "Renta 5ta · retenciones", "5210": "EsSalud", "5310": "ONP (SNP)", "4131": "Nuevo RUS", "3038": "ITAN",
};
/** Régimen de renta que delata el código de tributo. */
export function regimenDeTributo(codigo: string): "general" | "mype" | "especial" | "rus" | null {
  return ({ "3111": "general", "3121": "mype", "3311": "especial", "4131": "rus" } as const)[codigo as "3111"] ?? null;
}

export interface TributoDoc { periodo: string; codigo: string; nombre: string; monto: number }
const rucDe = (t: string) => /\b((?:10|15|17|20)\d{9})\b/.exec(t)?.[1];
const periodoDe = (t: string): string => {
  const c = new Map<string, number>();
  for (const m of t.matchAll(/(?<!\d)(20\d{2}(?:0[1-9]|1[0-2]))(?!\d)/g)) c.set(m[1], (c.get(m[1]) ?? 0) + 1);
  const mas = Array.from(c.entries()).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (mas) return mas;
  // "Periodo tributario: 10/2026"
  const m = /per[ií]odo[^\d]{0,25}(0[1-9]|1[0-2])\s*[\/-]\s*(20\d{2})/i.exec(t);
  return m ? `${m[2]}${m[1]}` : "";
};
const isoDe = (f?: string) => (f && /^\d{2}\/\d{2}\/\d{4}$/.test(f) ? `${f.slice(6)}-${f.slice(3, 5)}-${f.slice(0, 2)}` : "");

export interface NpsLeido { nps: string; ruc?: string; periodo: string; hasta: string; total: number; tributos: TributoDoc[] }

/** Constancia NPS: lo que hay que pagar, con qué número y hasta cuándo. null si no trae el número. */
export function leerNps(texto: string): NpsLeido | null {
  const t = junto(texto);
  const nps = /N[uú]mero de Pago SUNAT[^\d]{0,20}(\d{10,16})/i.exec(t)?.[1] ?? /(?<!\d)(\d{13})(?!\d)/.exec(t)?.[1];
  if (!nps) return null;
  const hasta = isoDe(/pago hasta el\s*(\d{2}\/\d{2}\/\d{4})/i.exec(t)?.[1] ?? /(\d{2}\/\d{2}\/\d{4})\.\s*Se muestra/i.exec(t)?.[1]);
  const periodo = periodoDe(t);
  // Cada tributo "3121-RENTA…" va seguido (antes del siguiente tributo) de su importe "S/ 204".
  const marcas = Array.from(t.matchAll(/(?<!\d)(\d{4})-([A-ZÁÉÍÓÚÑ]{3}[A-ZÁÉÍÓÚÑ0-9 .]*)/g));
  const tributos: TributoDoc[] = marcas.map((m, i) => {
    const tramo = t.slice(m.index! + m[0].length, marcas[i + 1]?.index ?? t.length);
    return { periodo, codigo: m[1], nombre: TRIBUTOS[m[1]] ?? m[2].trim(), monto: num(/S\/\.?\s*([\d,]+(?:\.\d+)?)/.exec(tramo)?.[1]) };
  });
  const total = num(/Total\s+S\/\.?\s*([\d,]+(?:\.\d+)?)/i.exec(t)?.[1]) || r2(tributos.reduce((s, x) => s + x.monto, 0));
  return { nps, ruc: rucDe(t), periodo, hasta, total, tributos };
}

export interface ConstanciaLeida {
  formulario: "0621" | "0601";
  orden: string;
  ruc?: string;
  periodo: string;
  fecha: string;
  total: number;
  tributos: TributoDoc[];
  /** Solo 0601 (PLAME). */
  trabajadores?: number;
  cuarta?: number;
  pensionistas?: number;
}

/** Constancia de presentación del Formulario 0621 (IGV-Renta) o 0601 (PLAME). */
export function leerConstanciaFormulario(texto: string): ConstanciaLeida | null {
  const t = junto(texto);
  const f = /Constancia Formulario\s*-\s*0?(621|601)\b/i.exec(t)?.[1];
  if (!f) return null;
  const orden = /N[uú]mero de Orden\s*:\s*(\d{6,12})/i.exec(t)?.[1] ?? /(?<!\d)(\d{10})(?!\d)/.exec(t)?.[1] ?? "";
  const periodo = /Per[ií]odo\s*:\s*(20\d{4})/i.exec(t)?.[1] ?? periodoDe(t);
  // La lista del final viene limpia en las dos lecturas: "202610 1011 IGV - OPER. INT. - CTA. S/. 2,479".
  const tributos: TributoDoc[] = Array.from(t.matchAll(/(?<!\d)(20\d{4})\s+(\d{4})\s+([A-ZÁÉÍÓÚÑ0-9][A-ZÁÉÍÓÚÑ0-9 .\-]*?)\s+S\/\.?\s*([\d,]+(?:\.\d+)?)/g))
    .map((m) => ({ periodo: m[1], codigo: m[2], nombre: TRIBUTOS[m[2]] ?? m[3].trim(), monto: num(m[4]) }));
  const total = num(/Total a Pagar\s+S\/\.?\s*([\d,]+(?:\.\d+)?)/i.exec(t)?.[1]) || r2(tributos.reduce((s, x) => s + x.monto, 0));
  const cuenta = (re: RegExp) => { const m = re.exec(t); return m ? Math.round(num(m[1])) : undefined; };
  return {
    formulario: f === "621" ? "0621" : "0601", orden, ruc: rucDe(t), periodo, fecha: isoDe(/(\d{2}\/\d{2}\/\d{4})/.exec(t)?.[1]), total, tributos,
    ...(f === "601" ? { trabajadores: cuenta(/N[uú]mero de Trabajadores\s*:\s*([\d.]+)/i), cuarta: cuenta(/Personal Cuarta Categor[ií]a\s*:\s*([\d.]+)/i), pensionistas: cuenta(/N[uú]mero de Pensionistas\s*:\s*([\d.]+)/i) } : {}),
  };
}

export interface RecepcionLeida { libro: "ventas" | "compras"; ruc?: string; periodo: string; registros: number; aceptada: boolean; anotacion: string; bloque: SireBloque | null }

/** Constancia de recepción del RVIE / RCE (SIRE): totales del periodo. `bloque` = null si no se pudieron leer los montos. */
export function leerRecepcion(texto: string): RecepcionLeida | null {
  const t = junto(texto);
  const tp = plano(t);
  const libro = /CONSTANCIA DE RECEPCION DEL REGISTRO DE VENTAS/.test(tp) ? "ventas" : /CONSTANCIA DE RECEPCION DEL REGISTRO DE COMPRAS/.test(tp) ? "compras" : null;
  if (!libro) return null;
  const mp = /Periodo:?\s*(20\d{2})\s*\/\s*(\d{2})/i.exec(t);
  const periodo = mp ? `${mp[1]}${mp[2]}` : periodoDe(t);
  const registros = Math.round(num(/Cantidad de registros:?\s*([\d,]+)/i.exec(t)?.[1]));
  const anotacion = /Anotaci[oó]n:?\s*([A-Za-zÁÉÍÓÚáéíóúñÑ ]{3,40}?)\s+Cantidad/i.exec(t)?.[1]?.trim() ?? "";
  const M = "([\\d,]+\\.\\d{2})";
  const m = (re: string) => { const x = new RegExp(re, "i").exec(t); return x ? num(x[1]) : null; };
  let bloque: SireBloque | null = null;
  if (libro === "ventas") {
    const base = m(`base imponible de la operaci[oó]n gravada\\.?\\s*${M}`), igv = m(`Monto Total del IGV y\\/o IPM\\.?\\s*${M}`), total = m(`Total del comprobante de pago\\.?\\s*${M}`);
    if (base != null && igv != null && total != null) {
      const dB = m(`descuentos de base imponible\\.?\\s*(-?[\\d,]+\\.\\d{2})`) ?? 0, dI = m(`descuentos de IGV\\.?\\s*(-?[\\d,]+\\.\\d{2})`) ?? 0;
      const otros = (m(`operaci[oó]n exonerada\\.?\\s*${M}`) ?? 0) + (m(`operaci[oó]n inafecta\\.?\\s*${M}`) ?? 0) + (m(`facturado de la exportaci[oó]n\\.?\\s*${M}`) ?? 0);
      // Los descuentos (notas de crédito) restan, vengan con signo o sin él.
      bloque = { comprobantes: registros, baseImponible: r2(base - Math.abs(dB)), igv: r2(igv - Math.abs(dI)), inafectoExonerado: r2(otros), importeTotal: total };
    }
  } else {
    const bases = Array.from(t.matchAll(new RegExp(`gravadas y\\/o de\\s+${M}\\s+exportaci[oó]n`, "gi"))).map((x) => num(x[1]));
    const dgng = m(`y a\\s+${M}\\s+operaciones no gravadas`) ?? 0;
    const igvDg = m(`destinado a operac\\. Gravadas y\\/o Exp\\.\\s*${M}`), total = m(`seg[uú]n comprobante de pago\\.\\s*${M}`);
    if (bases.length && igvDg != null && total != null) {
      const igv = igvDg + (m(`Exp\\. y No Grav\\.\\s*${M}`) ?? 0) + (m(`que no dan derecho a cr[eé]dito fiscal\\.\\s*${M}`) ?? 0);
      bloque = { comprobantes: registros, baseImponible: r2(bases.reduce((s, x) => s + x, 0) + dgng), igv: r2(igv), inafectoExonerado: m(`adquisiciones no gravadas\\.\\s*${M}`) ?? 0, importeTotal: total };
    }
  }
  return { libro, ruc: rucDe(t), periodo, registros, aceptada: /aceptad/i.test(anotacion), anotacion, bloque };
}

/** Casillas del PDT 621 leídas del texto EN COLUMNAS: un código de 3 dígitos seguido de su monto en la misma línea.
 *  Conserva el signo (saldo a favor en negativo o entre paréntesis). */
export function casillasDeLayout(texto: string): CasillaDeclaracion[] {
  const mapa = new Map<string, number>();
  for (const linea of texto.split(/\r?\n/)) {
    for (const m of linea.matchAll(/(?<![\d.,])(\d{3})\s+(\(?-?\s?\d{1,3}(?:,\d{3})*\.\d{1,4}\)?|\(?-?\d+\.\d{1,4}\)?)(?![\d,])/g)) {
      const crudo = m[2];
      const v = num(crudo.replace(/[()\s]/g, "")) * (/^\(|^-/.test(crudo.trim()) && !crudo.includes("-") ? -1 : 1);
      if (!mapa.has(m[1])) mapa.set(m[1], v);
    }
  }
  return Array.from(mapa.entries()).map(([codigo, monto]) => ({ codigo, monto })).sort((a, b) => a.codigo.localeCompare(b.codigo));
}

/** Datos de cabecera del detalle de casillas: periodo, RUC y N° de orden. */
export function cabecera621(texto: string): { periodo: string; ruc?: string; orden: string } {
  const t = junto(texto);
  return { periodo: /Per[ií]odo\s*:?\s*(20\d{4})/i.exec(t)?.[1] ?? /(20\d{4})\s*Per[ií]odo/i.exec(t)?.[1] ?? "", ruc: /RUC\s*:?\s*((?:10|15|17|20)\d{9})/i.exec(t)?.[1] ?? rucDe(t), orden: /N[uú]mero de Orden\s*:?\s*(\d{6,12})/i.exec(t)?.[1] ?? "" };
}
