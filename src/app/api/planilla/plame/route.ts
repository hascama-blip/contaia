import { NextRequest, NextResponse } from "next/server";
import { bloqueoModulo } from "@/lib/acceso";
import { armarPlame, limpiarPlame, periodoDeRecibos, prepararPlame, type ReciboEntrada } from "@/lib/plameHonorarios";
import { aSoles, archivosPlame, zipPlame } from "@/lib/plameArchivos";
import { leerDetalleRecibos } from "@/lib/planillaExcel";
import { periodoLimpio } from "@/lib/planilla";

export const runtime = "nodejs";
export const maxDuration = 60;

const GUARDA = ["planilla", "comprobantes-xml", "honorarios"] as const;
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
    const a = archivosPlame(r);
    const bajar = (buf: Uint8Array, nombre: string, mime: string) =>
      new NextResponse(buf as unknown as BodyInit, { headers: { "Content-Type": mime, "Content-Disposition": `attachment; filename="${nombre}"`, "Cache-Control": "no-store" } });
    if (accion === "ps4") return bajar(a.ps4, r.nombrePs4, "text/plain");
    if (accion === "4ta") return bajar(a.cuarta, r.nombre4ta, "text/plain");
    return bajar(zipPlame(r), `PLAME-4ta-${ruc}-${periodo}.zip`, "application/zip");
  }
  return NextResponse.json({ error: "Acción no reconocida." }, { status: 400 });
}
