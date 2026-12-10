// PLAME · PS 4ta categoría: recibos en dólares → soles y ZIP con los dos archivos.
// (Aparte de plameHonorarios.ts, que es puro: aquí sí hay red —tipo de cambio— y fflate.)
import { zipSync, strToU8 } from "fflate";
import { fechaPlame, type ReciboEntrada, type ResultadoPlame } from "./plameHonorarios";
import { tiposCambioSunat } from "./tipoCambio";

const esDolares = (m: unknown) => /d[oó]lar|usd|us\$/i.test(String(m ?? ""));
const numero = (v: unknown) => { const x = typeof v === "number" ? v : Number(String(v ?? "").replace(/[^\d.-]/g, "")); return Number.isFinite(x) ? x : 0; };

/** Recibos en dólares → soles con el T.C. SUNAT (venta) de su fecha de emisión. Devuelve los avisos. */
export async function aSoles(recibos: ReciboEntrada[]): Promise<string[]> {
  const usd = recibos.filter((r) => esDolares(r.moneda) && r.rentaBrutaSoles == null);
  if (!usd.length) return [];
  const iso = (r: ReciboEntrada) => { const f = fechaPlame(r.fecha); return f ? `${f.slice(6)}-${f.slice(3, 5)}-${f.slice(0, 2)}` : ""; };
  const tc = await tiposCambioSunat(usd.map(iso).filter(Boolean)).catch(() => ({} as Record<string, number | null>));
  let sinTc = 0;
  for (const r of usd) {
    const t = tc[iso(r)];
    if (t) r.rentaBrutaSoles = Math.round(numero(r.rentaBruta) * t * 100) / 100; else { r.rentaBrutaSoles = 0; sinTc++; }
  }
  return [
    `${usd.length} recibo(s) en dólares se convirtieron a soles con el T.C. SUNAT (venta) de su fecha de emisión: verifique el monto.`,
    ...(sinTc ? [`${sinTc} recibo(s) en dólares quedaron sin tipo de cambio (monto 0): complete el monto en soles en la tabla.`] : []),
  ];
}

/** Los dos archivos en ANSI (latin1) con CRLF, como los importa el PDT PLAME. */
export function archivosPlame(r: ResultadoPlame): { ps4: Buffer; cuarta: Buffer; leeme: string } {
  const leeme = [
    `PLAME · PS 4ta Categoría — periodo ${r.periodo.slice(4)}/${r.periodo.slice(0, 4)} — RUC ${r.ruc}`,
    "",
    `1. ${r.nombrePs4}  (prestadores: ${r.totales.lineasPs4} líneas)  → importar PRIMERO`,
    `2. ${r.nombre4ta}  (comprobantes: ${r.totales.lineas4ta} líneas) → importar DESPUÉS`,
    "",
    "En el PDT PLAME: Detalle de declaración → PS 4ta Categoría → Importar archivo.",
    "No cambie el nombre de los archivos ni los abra con Excel (se dañan los ceros y el formato).",
    "",
    `Monto total de los recibos: S/ ${r.totales.monto.toFixed(2)}`,
    `Recibos con retención de 4ta: ${r.totales.conRetencion} (retención referencial 8 %: S/ ${r.totales.retencionRef.toFixed(2)})`,
    `Recibos excluidos (anulados, revertidos, pendientes de pago o quitados): ${r.totales.excluidos}`,
    ...(r.totales.conError ? [`Recibos con error que NO entraron: ${r.totales.conError}`] : []),
    ...r.recibos.filter((f) => f.validacion !== "OK").map((f) => `   · ${f.r.serie}-${f.r.numero} ${f.r.nombre}: ${f.validacion}`),
  ].join("\r\n");
  return { ps4: Buffer.from(r.ps4, "latin1"), cuarta: Buffer.from(r.cuarta, "latin1"), leeme };
}

export function zipPlame(r: ResultadoPlame): Uint8Array {
  const a = archivosPlame(r);
  return zipSync({ [r.nombrePs4]: new Uint8Array(a.ps4), [r.nombre4ta]: new Uint8Array(a.cuarta), "LEEME.txt": strToU8(a.leeme) }, { level: 6 });
}
