import { NextRequest, NextResponse } from "next/server";
import { zipSync, strToU8 } from "fflate";
import { bloqueoModulo } from "@/lib/acceso";
import { armarPlame, limpiarPlame, periodoDeRecibos, prepararPlame, fechaPlame, type ReciboEntrada } from "@/lib/plameHonorarios";
import { leerDetalleRecibos } from "@/lib/planillaExcel";
import { periodoLimpio } from "@/lib/planilla";
import { tiposCambioSunat } from "@/lib/tipoCambio";

export const runtime = "nodejs";
export const maxDuration = 60;

const GUARDA = ["planilla", "comprobantes-xml", "honorarios"] as const;
const esDolares = (m: unknown) => /d[oó]lar|usd|us\$/i.test(String(m ?? ""));
const numero = (v: unknown) => { const x = typeof v === "number" ? v : Number(String(v ?? "").replace(/[^\d.-]/g, "")); return Number.isFinite(x) ? x : 0; };

/** Recibos en dólares → soles con el T.C. SUNAT (venta) de su fecha de emisión. */
async function aSoles(recibos: ReciboEntrada[]): Promise<string[]> {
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

// Honorarios → archivos de importación del PDT PLAME (PS 4ta categoría). No consulta SUNAT.
// POST formulario { archivo }                    → recibos del "Detalle en Excel" de honorarios, listos para revisar.
// POST JSON { accion: "preparar", recibos }      → lo mismo, con los recibos que ya tiene la pantalla de honorarios.
// POST JSON { accion: "zip"|"ps4"|"4ta", ruc, periodo, prestadores, recibos } → el archivo (ANSI, CRLF).
export async function POST(req: NextRequest) {
  const _b = await bloqueoModulo(...GUARDA); if (_b) return _b;
  const tipo = req.headers.get("content-type") ?? "";

  let entradas: ReciboEntrada[] | null = null;
  let hoja = "";
  if (tipo.includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    const f = form?.get("archivo");
    if (!(f instanceof File) || !f.size) return NextResponse.json({ error: "Sube el Excel con el detalle de los recibos (.xlsx)." }, { status: 400 });
    if (f.size > 8 * 1024 * 1024) return NextResponse.json({ error: "El archivo supera los 8 MB." }, { status: 400 });
    if (!/\.xlsx$/i.test(f.name)) return NextResponse.json({ error: "El archivo debe ser Excel .xlsx." }, { status: 400 });
    try {
      const r = await leerDetalleRecibos(Buffer.from(await f.arrayBuffer()));
      entradas = r.recibos; hoja = r.hoja;
    } catch {
      return NextResponse.json({ error: "No se pudo leer el Excel. Guárdalo como .xlsx y vuelve a subirlo." }, { status: 400 });
    }
    if (!entradas.length) return NextResponse.json({ error: "No se encontraron recibos: la hoja debe tener las columnas «Serie-Número» y «N° doc. emisor» (es el «Detalle en Excel» que descarga el módulo de honorarios)." }, { status: 400 });
  }

  const body = entradas ? {} : await req.json().catch(() => ({}));
  const accion = entradas ? "preparar" : String(body?.accion ?? "");

  if (accion === "preparar") {
    const lista = (entradas ?? (Array.isArray(body?.recibos) ? (body.recibos as ReciboEntrada[]) : [])).slice(0, 5000);
    if (!lista.length) return NextResponse.json({ error: "No hay recibos." }, { status: 400 });
    const avisos = await aSoles(lista);
    const datos = prepararPlame(lista);
    return NextResponse.json({ ...datos, periodo: periodoDeRecibos(datos.recibos), hoja, avisos });
  }

  if (accion === "zip" || accion === "ps4" || accion === "4ta") {
    const periodo = periodoLimpio(body?.periodo);
    const ruc = String(body?.ruc ?? "").replace(/\D/g, "");
    if (!periodo) return NextResponse.json({ error: "Indica el periodo (mes de pago de los recibos)." }, { status: 400 });
    if (!/^\d{11}$/.test(ruc)) return NextResponse.json({ error: "El RUC del empleador debe tener 11 dígitos." }, { status: 400 });
    const r = armarPlame(limpiarPlame(body), ruc, periodo);
    if (!r.totales.lineas4ta) return NextResponse.json({ error: "Ningún recibo quedó válido para ese periodo. Revisa la columna «Validación»." }, { status: 400 });
    // ANSI (latin1) y CRLF en cada línea: así lo importa el PDT PLAME.
    const ps4 = Buffer.from(r.ps4, "latin1");
    const cuarta = Buffer.from(r.cuarta, "latin1");
    const bajar = (buf: Uint8Array, nombre: string, mime: string) =>
      new NextResponse(buf as unknown as BodyInit, { headers: { "Content-Type": mime, "Content-Disposition": `attachment; filename="${nombre}"`, "Cache-Control": "no-store" } });
    if (accion === "ps4") return bajar(ps4, r.nombrePs4, "text/plain");
    if (accion === "4ta") return bajar(cuarta, r.nombre4ta, "text/plain");
    const leeme = [
      `PLAME · PS 4ta Categoría — periodo ${periodo.slice(4)}/${periodo.slice(0, 4)} — RUC ${ruc}`,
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
    const zip = zipSync({ [r.nombrePs4]: new Uint8Array(ps4), [r.nombre4ta]: new Uint8Array(cuarta), "LEEME.txt": strToU8(leeme) }, { level: 6 });
    return bajar(zip, `PLAME-4ta-${ruc}-${periodo}.zip`, "application/zip");
  }
  return NextResponse.json({ error: "Acción no reconocida." }, { status: 400 });
}
