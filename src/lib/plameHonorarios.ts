// ============================================================
//  PLAME · PS 4ta Categoría — archivos de importación de honorarios
// ============================================================
// A partir de los Recibos por Honorarios RECIBIDOS (los que ya extrae el módulo
// de honorarios, o su "Detalle en Excel") arma los dos archivos de texto que
// importa el PDT PLAME (Anexo 3 de la Planilla Electrónica, R.M. 121-2011-TR):
//   · Estructura 7  → 0601AAAAMM<RUC>.ps4  (prestadores; se importa PRIMERO)
//       06|10721242078|SANCHEZ|ROSARIO|MIGUEL ANGEL|1|0|
//   · Estructura 20 → 0601AAAAMM<RUC>.4ta  (comprobantes)
//       06|10721242078|R|E001|00000016|1500.00|01/11/2026|01/11/2026|0|||
// Reglas (iguales al generador en Excel del estudio, validado en PDT PLAME 4.7):
//   · cada línea termina en "|"; los campos 10 y 11 (régimen pensionario) van vacíos;
//   · ANSI (latin1) y saltos CRLF; cada línea (también la última) termina en CRLF, como
//     los archivos del estudio ya aceptados por el PLAME;
//   · los recibos ANULADOS, REVERTIDOS y PENDIENTES DE PAGO no se exportan (uno
//     pendiente se declara en el mes en que se pague: manda la fecha de PAGO);
//   · un prestador sin recibos válidos no va en el .ps4.
// Puro: sin red ni disco.

import { textoCarga, periodoLimpio, r2 } from "./planilla";

/** Recibo tal como lo entrega la Consulta Receptor de SUNAT (ver `Recibo` en honorarios.ts). */
export interface ReciboEntrada {
  fecha?: string | Date; // emisión dd/mm/aaaa
  td?: string;           // RH / NC
  nro?: string;          // E001-72
  estado?: string;       // NO ANULADO / ANULADO / REVERTIDO
  tipoDocEmisor?: string;
  nroDocEmisor?: string;
  nombre?: string;       // APELLIDOS Y NOMBRES en una sola cadena
  moneda?: string;
  rentaBruta?: string | number;
  impRenta?: string | number;
  pendiente?: string | number;
  /** Importes ya convertidos a soles (recibos en dólares), si se conocen. */
  rentaBrutaSoles?: number | null;
  /** Fecha de pago dd/mm/aaaa (si se deja vacía = la de emisión). */
  fechaPago?: string | Date;
}

export interface PrestadorPlame {
  tipoDoc: string;       // 06 = RUC
  numDoc: string;
  apPaterno: string;
  apMaterno: string;
  nombres: string;
  domiciliado: "1" | "2";
  convenio: string;      // 0 = sin convenio
}

export interface ReciboPlame {
  /** Llave estable para editar la fila en pantalla. */
  id: string;
  numDoc: string;
  nombre: string;
  tipo: "R" | "C";       // R = recibo por honorarios · C = nota de crédito
  serie: string;
  numero: string;
  monto: number;
  emision: string;       // dd/mm/aaaa
  pago: string;          // dd/mm/aaaa
  /** 1 = se retuvo 8 % · 0 = no. */
  retencion: "0" | "1";
  estado: string;
  /** El contador puede quitar una fila del archivo. */
  incluir: boolean;
}

export interface FilaPlame { r: ReciboPlame; validacion: string; linea: string }

export interface ResultadoPlame {
  periodo: string;
  ruc: string;
  nombrePs4: string;
  nombre4ta: string;
  prestadores: { p: PrestadorPlame; validacion: string; linea: string; recibos: number }[];
  recibos: FilaPlame[];
  /** Contenido listo para guardar (cada línea termina en CRLF). */
  ps4: string;
  cuarta: string;
  totales: { lineasPs4: number; lineas4ta: number; excluidos: number; conError: number; monto: number; conRetencion: number; retencionRef: number };
  avisos: string[];
}

const PARTICULAS = new Set(["DE", "DEL", "LA", "LAS", "LOS", "SAN", "SANTA", "VAN", "VON", "DA", "DI", "DOS", "Y"]);

/** "DE LA CRUZ QUISPE JUAN CARLOS" → paterno "DE LA CRUZ", materno "QUISPE", nombres "JUAN CARLOS".
 *  SUNAT entrega apellidos y nombres en una sola cadena: es una sugerencia que el contador puede corregir. */
export function partirNombre(completo: string): { apPaterno: string; apMaterno: string; nombres: string } {
  const pal = textoCarga(String(completo ?? "").replace(/,/g, " ")).split(" ").filter(Boolean);
  const tomar = (): string => {
    const out: string[] = [];
    while (pal.length > 1 && PARTICULAS.has(pal[0])) out.push(pal.shift()!);
    if (pal.length) out.push(pal.shift()!);
    return out.join(" ");
  };
  if (pal.length <= 1) return { apPaterno: pal[0] ?? "", apMaterno: "", nombres: "" };
  if (pal.length === 2) return { apPaterno: pal[0], apMaterno: "", nombres: pal[1] };
  const apPaterno = tomar();
  const apMaterno = pal.length > 1 ? tomar() : "";
  return { apPaterno, apMaterno, nombres: pal.join(" ") };
}

const monto = (v: unknown): number => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const s = String(v ?? "").replace(/[^\d.,-]/g, "");
  if (!s) return 0;
  // "1,500.00" y "1500,00": la última coma o punto es el separador decimal.
  const dec = Math.max(s.lastIndexOf("."), s.lastIndexOf(","));
  const x = dec >= 0 && s.length - dec - 1 <= 2 ? Number(s.slice(0, dec).replace(/[.,]/g, "") + "." + s.slice(dec + 1)) : Number(s.replace(/[.,]/g, ""));
  return Number.isFinite(x) ? x : 0;
};

/** dd/mm/aaaa a partir de dd/mm/aaaa, aaaa-mm-dd o una fecha de Excel. */
export function fechaPlame(v: unknown): string {
  if (v instanceof Date && !isNaN(v.getTime())) return `${String(v.getUTCDate()).padStart(2, "0")}/${String(v.getUTCMonth() + 1).padStart(2, "0")}/${v.getUTCFullYear()}`;
  const s = String(v ?? "").trim();
  let m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (m) return `${m[1].padStart(2, "0")}/${m[2].padStart(2, "0")}/${m[3]}`;
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}
const aIso = (f: string) => (/^\d{2}\/\d{2}\/\d{4}$/.test(f) ? `${f.slice(6)}-${f.slice(3, 5)}-${f.slice(0, 2)}` : "");
const fechaValida = (f: string) => { const i = aIso(f); if (!i) return false; const d = new Date(`${i}T00:00:00Z`); return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === i; };

const excluido = (estado: string) => /\bANULADO\b|REVERTIDO|PENDIENTE/.test(estado.toUpperCase()) && !/NO\s+ANULADO/.test(estado.toUpperCase());

/** Recibos de SUNAT → filas editables (una por recibo) + prestadores sugeridos (uno por documento). */
export function prepararPlame(entradas: ReciboEntrada[]): { prestadores: PrestadorPlame[]; recibos: ReciboPlame[] } {
  const prestadores = new Map<string, PrestadorPlame>();
  const recibos: ReciboPlame[] = [];
  const vistos = new Set<string>();
  for (const e of Array.isArray(entradas) ? entradas.slice(0, 5000) : []) {
    const numDoc = String(e?.nroDocEmisor ?? "").replace(/\D/g, "");
    const nro = String(e?.nro ?? "").trim().toUpperCase();
    const m = nro.match(/^([A-Z0-9]{1,4})\s*-\s*0*(\d{1,8})$/);
    if (!numDoc && !nro) continue;
    const td = String(e?.td ?? "").toUpperCase();
    const bruto = e?.rentaBrutaSoles != null && Number.isFinite(e.rentaBrutaSoles) ? Number(e.rentaBrutaSoles) : monto(e?.rentaBruta);
    const pend = monto(e?.pendiente);
    let estado = String(e?.estado ?? "").replace(/\s+/g, " ").trim().toUpperCase();
    if (!excluido(estado) && pend > 0) estado = "PENDIENTE DE PAGO";
    const emision = fechaPlame(e?.fecha);
    let id = `${numDoc}|${nro}|${td}`;
    while (vistos.has(id)) id += "'";
    vistos.add(id);
    recibos.push({
      id, numDoc, nombre: String(e?.nombre ?? "").replace(/\s+/g, " ").trim().slice(0, 80),
      tipo: /NC|CR[EÉ]DITO/.test(td) ? "C" : "R",
      serie: m ? m[1] : nro.split("-")[0] ?? "", numero: m ? m[2] : (nro.split("-")[1] ?? "").replace(/\D/g, ""),
      monto: r2(Math.abs(bruto)), emision, pago: fechaPlame(e?.fechaPago) || emision,
      retencion: monto(e?.impRenta) > 0 ? "1" : "0", estado: estado || "NO ANULADO", incluir: true,
    });
    if (numDoc && !prestadores.has(numDoc)) {
      prestadores.set(numDoc, { tipoDoc: numDoc.length === 11 ? "06" : numDoc.length === 8 ? "01" : "06", numDoc, ...partirNombre(String(e?.nombre ?? "")), domiciliado: "1", convenio: "0" });
    }
  }
  return { prestadores: Array.from(prestadores.values()), recibos };
}

const campo = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f|]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Datos editados en pantalla → mismos tipos, acotados (nunca confiar en lo que llega del navegador). */
export function limpiarPlame(v: any): { prestadores: PrestadorPlame[]; recibos: ReciboPlame[] } {
  const prestadores: PrestadorPlame[] = (Array.isArray(v?.prestadores) ? v.prestadores : []).slice(0, 2000).map((p: any) => ({
    tipoDoc: campo(p?.tipoDoc, 2).replace(/\D/g, "").padStart(2, "0"), numDoc: campo(p?.numDoc, 15).replace(/[^0-9A-Za-z]/g, ""),
    apPaterno: textoCarga(campo(p?.apPaterno, 40)), apMaterno: textoCarga(campo(p?.apMaterno, 40)), nombres: textoCarga(campo(p?.nombres, 40)),
    domiciliado: String(p?.domiciliado) === "2" ? "2" : "1", convenio: campo(p?.convenio, 2).replace(/\D/g, "") || "0",
  }));
  const recibos: ReciboPlame[] = (Array.isArray(v?.recibos) ? v.recibos : []).slice(0, 5000).map((r: any, i: number) => ({
    id: campo(r?.id, 60) || `r${i}`, numDoc: campo(r?.numDoc, 15).replace(/[^0-9A-Za-z]/g, ""), nombre: campo(r?.nombre, 80),
    tipo: String(r?.tipo).toUpperCase() === "C" ? "C" : "R", serie: campo(r?.serie, 4).toUpperCase().replace(/[^A-Z0-9]/g, ""),
    numero: campo(r?.numero, 8).replace(/\D/g, ""), monto: r2(Math.abs(monto(r?.monto))), emision: fechaPlame(r?.emision), pago: fechaPlame(r?.pago),
    retencion: String(r?.retencion) === "1" ? "1" : "0", estado: campo(r?.estado, 30).toUpperCase() || "NO ANULADO", incluir: r?.incluir !== false,
  }));
  return { prestadores, recibos };
}

const TASA_RETENCION = 0.08;

/** Valida y arma los dos archivos del periodo de PAGO (AAAAMM) para el RUC del empleador. */
export function armarPlame(datos: { prestadores: PrestadorPlame[]; recibos: ReciboPlame[] }, ruc: string, periodo: string): ResultadoPlame {
  const p = periodoLimpio(periodo);
  const rucE = String(ruc ?? "").replace(/\D/g, "");
  const porDoc = new Map<string, PrestadorPlame>();
  const repetidos = new Set<string>();
  for (const x of datos.prestadores) { if (porDoc.has(x.numDoc)) repetidos.add(x.numDoc); else porDoc.set(x.numDoc, x); }

  const validarPrestador = (x: PrestadorPlame | undefined): string => {
    if (!x) return "No está en prestadores";
    if (x.tipoDoc === "06" && !/^\d{11}$/.test(x.numDoc)) return "El RUC debe tener 11 dígitos";
    if (!x.numDoc) return "Falta el N° de documento";
    if (!x.apPaterno || !x.nombres) return "Falta apellido paterno o nombres";
    if (x.domiciliado === "1" && x.tipoDoc !== "06") return "Domiciliado: el tipo de documento debe ser 06 (RUC)";
    if (repetidos.has(x.numDoc)) return "Documento repetido en prestadores";
    return "OK";
  };

  const llaves = new Map<string, number>();
  for (const r of datos.recibos) if (r.incluir && !excluido(r.estado)) { const k = `${r.numDoc}|${r.tipo}|${r.serie}|${Number(r.numero)}`; llaves.set(k, (llaves.get(k) ?? 0) + 1); }

  const recibos: FilaPlame[] = datos.recibos.map((r) => {
    let v = "OK";
    const pr = porDoc.get(r.numDoc);
    if (!r.incluir) v = "Excluido: quitado a mano";
    else if (excluido(r.estado)) v = `Excluido: ${r.estado}`;
    else if (validarPrestador(pr) !== "OK") v = `Prestador: ${validarPrestador(pr)}`;
    else if (r.serie.length !== 4) v = "La serie debe tener 4 caracteres";
    else if (!r.numero || !Number(r.numero)) v = "Falta el número";
    else if (!(r.monto > 0)) v = "El monto debe ser mayor a 0";
    else if (!fechaValida(r.emision) || !fechaValida(r.pago)) v = "Fechas inválidas (dd/mm/aaaa)";
    else if (aIso(r.pago) < aIso(r.emision)) v = "Pago anterior a la emisión";
    else if (p && aIso(r.pago).slice(0, 7).replace("-", "") !== p) v = "Fecha de pago fuera del periodo";
    else if ((llaves.get(`${r.numDoc}|${r.tipo}|${r.serie}|${Number(r.numero)}`) ?? 0) > 1) v = "Recibo repetido";
    const linea = v === "OK"
      ? `${pr!.tipoDoc}|${r.numDoc}|${r.tipo}|${r.serie}|${r.numero.padStart(8, "0")}|${r.monto.toFixed(2)}|${r.emision}|${r.pago}|${r.retencion}|||`
      : "";
    return { r, validacion: v, linea };
  });

  const validos = new Map<string, number>();
  for (const f of recibos) if (f.linea) validos.set(f.r.numDoc, (validos.get(f.r.numDoc) ?? 0) + 1);
  const prestadores = datos.prestadores.map((x) => {
    const nRec = validos.get(x.numDoc) ?? 0;
    let v = validarPrestador(x);
    if (v === "OK" && !nRec) v = "Sin recibos válidos (no se exporta)";
    const linea = v === "OK" ? `${x.tipoDoc}|${x.numDoc}|${x.apPaterno}|${x.apMaterno}|${x.nombres}|${x.domiciliado}|${x.convenio || "0"}|` : "";
    return { p: x, validacion: v, linea, recibos: nRec };
  });

  const lin4 = recibos.filter((f) => f.linea);
  const linP = prestadores.filter((f) => f.linea);
  const avisos: string[] = [];
  if (!/^\d{11}$/.test(rucE)) avisos.push("El RUC del empleador debe tener 11 dígitos: va en el nombre de los archivos.");
  if (!p) avisos.push("Indique el periodo (mes de PAGO de los recibos).");
  const errores = recibos.filter((f) => f.validacion !== "OK" && !f.validacion.startsWith("Excluido"));
  if (errores.length) avisos.push(`${errores.length} recibo(s) con error no entran al archivo: corríjalos en la tabla.`);
  const fuera = errores.filter((f) => f.validacion === "Fecha de pago fuera del periodo").length;
  if (fuera) avisos.push(`${fuera} recibo(s) tienen fecha de pago de otro mes: se declaran en el periodo en que se pagaron.`);
  const pend = recibos.filter((f) => f.validacion === "Excluido: PENDIENTE DE PAGO").length;
  if (pend) avisos.push(`${pend} recibo(s) figuran pendientes de pago en SUNAT: no se declaran hasta el mes en que se paguen. Si ya se pagó, cambie su estado en la tabla.`);

  const conRet = lin4.filter((f) => f.r.retencion === "1");
  return {
    periodo: p, ruc: rucE,
    nombrePs4: `0601${p || "AAAAMM"}${rucE || "RUC"}.ps4`, nombre4ta: `0601${p || "AAAAMM"}${rucE || "RUC"}.4ta`,
    prestadores, recibos,
    ps4: linP.map((f) => f.linea + "\r\n").join(""), cuarta: lin4.map((f) => f.linea + "\r\n").join(""),
    totales: {
      lineasPs4: linP.length, lineas4ta: lin4.length,
      excluidos: recibos.filter((f) => f.validacion.startsWith("Excluido")).length, conError: errores.length,
      monto: r2(lin4.reduce((s, f) => s + (f.r.tipo === "C" ? -f.r.monto : f.r.monto), 0)),
      conRetencion: conRet.length, retencionRef: r2(conRet.reduce((s, f) => s + r2(f.r.monto * TASA_RETENCION), 0)),
    },
    avisos,
  };
}

/** Periodo (AAAAMM) más frecuente entre las fechas de pago de los recibos válidos. */
export function periodoDeRecibos(recibos: ReciboPlame[]): string {
  const c = new Map<string, number>();
  for (const r of recibos) { if (excluido(r.estado)) continue; const i = aIso(r.pago); if (i) { const k = i.slice(0, 7).replace("-", ""); c.set(k, (c.get(k) ?? 0) + 1); } }
  return Array.from(c.entries()).sort((a, b) => b[1] - a[1] || b[0].localeCompare(a[0]))[0]?.[0] ?? "";
}
