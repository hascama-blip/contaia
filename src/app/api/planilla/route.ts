import { NextRequest, NextResponse } from "next/server";
import { bloqueoModulo } from "@/lib/acceso";
import { getClienteAutorizado } from "@/lib/auth";
import { setPlanilla } from "@/lib/db";
import { hoyLima } from "@/lib/fechas";
import { grupoDeRuc, vencimientoPeriodo } from "@/lib/cronogramaSunat";
import {
  calcularPlanilla, estadoAfp, limpiarTasas, limpiarTrabajadores, periodoLimpio, tasasDelPeriodo, tasasIguales, nombrePeriodo,
  type PlanillaEmpresa,
} from "@/lib/planilla";
import { excelAfpnet, excelPlanilla, leerPlanillaExcel } from "@/lib/planillaExcel";

export const runtime = "nodejs";
export const maxDuration = 60;

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const slug = (s: string) => String(s || "empresa").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30) || "empresa";
const plano = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Vencimiento de PLAME (ONP y EsSalud) de ese devengue según el último dígito del RUC. */
function vencePlame(ruc: string, periodo: string) {
  if (!/^\d{11}$/.test(ruc) || !periodo) return null;
  return vencimientoPeriodo(`${periodo.slice(0, 4)}-${periodo.slice(4)}`, grupoDeRuc(ruc));
}

function contexto(periodo: string, ruc: string, guardada?: PlanillaEmpresa) {
  const sug = tasasDelPeriodo(periodo);
  const propias = guardada?.tasas?.[periodo];
  return {
    periodo,
    tasas: propias ?? sug.tasas, tasasSugeridas: sug.tasas, tasasPropias: Boolean(propias), verificadas: sug.verificadas, notaTasas: sug.nota,
    vence: estadoAfp(periodo, hoyLima()), vencePlame: vencePlame(ruc, periodo), hoy: hoyLima(),
  };
}

// Utilitario "Planilla · AFP / ONP": NO consulta SUNAT ni AFPnet. Calcula los
// descuentos como el Excel del estudio y entrega el archivo de carga masiva.
// GET ?cliente=&periodo=AAAAMM → planilla guardada de la empresa + tasas del devengue + vencimientos.
export async function GET(req: NextRequest) {
  const _b = await bloqueoModulo("planilla"); if (_b) return _b;
  const sp = req.nextUrl.searchParams;
  const periodo = periodoLimpio(sp.get("periodo") ?? "");
  if (!periodo) return NextResponse.json({ error: "Periodo inválido (AAAAMM)." }, { status: 400 });
  const id = sp.get("cliente") ?? "";
  const cliente = id ? await getClienteAutorizado(id) : null;
  if (id && !cliente) return NextResponse.json({ error: "Empresa no encontrada." }, { status: 404 });
  return NextResponse.json({
    ...contexto(periodo, cliente?.ruc ?? plano(sp.get("ruc"), 11), cliente?.planilla),
    trabajadores: cliente?.planilla?.trabajadores ?? [], avisoAfp: cliente?.planilla?.avisoAfp === true, guardadoAt: cliente?.planilla?.at ?? null,
  });
}

// POST formulario { archivo }            → trabajadores leídos del Excel de planilla (no guarda).
// POST JSON { accion: "guardar" | "excel" | "afpnet", cliente?, periodo, trabajadores, tasas, avisoAfp, razonSocial?, ruc? }
export async function POST(req: NextRequest) {
  const _b = await bloqueoModulo("planilla"); if (_b) return _b;
  const tipo = req.headers.get("content-type") ?? "";

  if (tipo.includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    const f = form?.get("archivo");
    if (!(f instanceof File) || !f.size) return NextResponse.json({ error: "Sube el Excel de la planilla (.xlsx)." }, { status: 400 });
    if (f.size > 8 * 1024 * 1024) return NextResponse.json({ error: "El archivo supera los 8 MB." }, { status: 400 });
    if (!/\.xlsx$/i.test(f.name)) return NextResponse.json({ error: "El archivo debe ser Excel .xlsx." }, { status: 400 });
    try {
      const r = await leerPlanillaExcel(Buffer.from(await f.arrayBuffer()));
      if (!r.trabajadores.length) return NextResponse.json({ error: r.avisos[0] ?? "No se encontraron trabajadores." }, { status: 400 });
      return NextResponse.json({ trabajadores: r.trabajadores, hoja: r.hoja, avisos: r.avisos });
    } catch {
      return NextResponse.json({ error: "No se pudo leer el Excel. Guárdalo como .xlsx y vuelve a subirlo." }, { status: 400 });
    }
  }

  const body = await req.json().catch(() => ({}));
  const periodo = periodoLimpio(body?.periodo);
  if (!periodo) return NextResponse.json({ error: "Periodo inválido (AAAAMM)." }, { status: 400 });
  const id = String(body?.cliente ?? "");
  const cliente = id ? await getClienteAutorizado(id) : null;
  if (id && !cliente) return NextResponse.json({ error: "Empresa no encontrada." }, { status: 404 });
  const trabajadores = limpiarTrabajadores(body?.trabajadores);
  const tasas = limpiarTasas(body?.tasas, periodo);
  const accion = String(body?.accion ?? "");

  if (accion === "guardar") {
    if (!cliente) return NextResponse.json({ error: "Elige una empresa de tu lista para guardar su planilla." }, { status: 400 });
    const previas = { ...(cliente.planilla?.tasas ?? {}) };
    if (tasasIguales(tasas, tasasDelPeriodo(periodo).tasas)) delete previas[periodo]; else previas[periodo] = tasas;
    // Solo se conservan las tasas corregidas de los últimos 24 devengues.
    const tasasGuardar = Object.fromEntries(Object.entries(previas).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 24));
    const act = await setPlanilla(cliente.id, {
      trabajadores,
      ...(Object.keys(tasasGuardar).length ? { tasas: tasasGuardar } : {}),
      ...(body?.avisoAfp === true ? { avisoAfp: true } : {}),
      at: new Date().toISOString(),
    });
    if (!act) return NextResponse.json({ error: "No se pudo guardar." }, { status: 500 });
    return NextResponse.json({ ok: true, guardadoAt: act.planilla?.at ?? null, ...contexto(periodo, act.ruc, act.planilla) });
  }

  if (accion === "excel" || accion === "afpnet") {
    if (!trabajadores.length) return NextResponse.json({ error: "No hay trabajadores en la planilla." }, { status: 400 });
    const razonSocial = cliente?.razonSocial ?? plano(body?.razonSocial, 120);
    const ruc = cliente?.ruc ?? plano(body?.ruc, 11).replace(/\D/g, "");
    const resultado = calcularPlanilla(trabajadores, tasas);
    const base = `${slug(razonSocial)}_${periodo.slice(0, 4)}-${periodo.slice(4)}`;
    let buf: Buffer, nombre: string;
    if (accion === "afpnet") {
      if (!resultado.afpnet.length) return NextResponse.json({ error: "Ningún trabajador está afiliado a una AFP: no hay nada que cargar en AFPnet (la ONP se declara en PLAME)." }, { status: 400 });
      buf = await excelAfpnet(resultado.afpnet);
      nombre = `AFPnet_${base}.xlsx`;
    } else {
      buf = await excelPlanilla({
        razonSocial, ruc, periodo, tasas, resultado, vence: estadoAfp(periodo, hoyLima()), vencePlame: vencePlame(ruc, periodo),
        notaTasas: `${tasasDelPeriodo(periodo).nota}${tasasIguales(tasas, tasasDelPeriodo(periodo).tasas) ? "" : " (Con tasas corregidas a mano.)"}`,
      });
      nombre = `PLANILLA_${nombrePeriodo(periodo).slice(0, 3).toUpperCase()}_${base}.xlsx`;
    }
    return new NextResponse(buf as unknown as BodyInit, {
      headers: { "Content-Type": XLSX_MIME, "Content-Disposition": `attachment; filename="${nombre}"`, "Cache-Control": "no-store" },
    });
  }
  return NextResponse.json({ error: "Acción no reconocida." }, { status: 400 });
}
