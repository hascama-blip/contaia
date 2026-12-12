import { NextRequest, NextResponse } from "next/server";
import { bloqueoSupremo } from "@/lib/acceso";
import { getUserById, listAdmins, listClientes, setVigilanciaAnual } from "@/lib/db";
import { estadoRevisionForzada, revisarBuzonesDeCuenta } from "@/lib/nocturna";
import { finDeAnioLima, venceVigilancia } from "@/lib/vigilanciaVence";
import { logAccion } from "@/lib/auditoria";
import { getCurrentUser } from "@/lib/auth";
import { cargarClaves, leerExcelClaves, plantillaClaves } from "@/lib/vigilanciaMasiva";

export const runtime = "nodejs";
export const maxDuration = 300;

// Vigilancia del buzón, vista del supremo (pedido del dueño):
//   GET  → cuentas con sus empresas vigiladas, cuáles guardan la clave todo el año y la revisión en curso.
//   POST { accion: "revisar", cuentaId } → lanza AHORA la revisión automática del buzón de esa cuenta
//        (en segundo plano; mismas reglas y avisos que la de cada noche).
//   POST { accion: "anual", cuentaId, valor } → la cuenta guarda la Clave SOL hasta el 31 de diciembre
//        (en vez de 30 días); el 1 de enero se borran y debe registrarlas de nuevo.
//   GET  ?plantilla=1 → Excel en blanco para la carga masiva de claves.
//   POST formulario { cuentaId, archivo, crear, autorizado } → carga MASIVA: activa la vigilancia del buzón de
//        cada empresa del Excel (RUC · Usuario SOL · Clave SOL) en esa cuenta. Nunca devuelve ni guarda claves en claro.

async function cuentas() {
  const out = [];
  for (const u of await listAdmins()) {
    if (u.estado && u.estado !== "aprobado") continue;
    const cs = (await listClientes(u.id, { todos: true })).filter((c) => !c.demo);
    if (!cs.length) continue;
    const vig = cs.filter((c) => c.vigilancia?.activo);
    out.push({
      id: u.id, nombre: u.nombre, email: u.email, anual: u.vigilanciaAnual === true, empresas: cs.length, vigiladas: vig.length,
      ultimoChequeo: vig.map((c) => c.vigilancia!.ultimoChequeo ?? "").sort().pop() || null,
      proximoVence: vig.map((c) => c.vigilancia!.venceAt).filter(Boolean).sort()[0] ?? null,
      conError: vig.filter((c) => c.vigilancia!.ultimoError).length,
    });
  }
  return out.sort((a, b) => b.vigiladas - a.vigiladas || a.nombre.localeCompare(b.nombre));
}

export async function GET(req: NextRequest) {
  const _b = await bloqueoSupremo(); if (_b) return _b;
  if (req.nextUrl.searchParams.get("plantilla")) {
    return new NextResponse(await plantillaClaves() as unknown as BodyInit, {
      headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": 'attachment; filename="plantilla-claves-buzon.xlsx"', "Cache-Control": "no-store" },
    });
  }
  return NextResponse.json({ cuentas: await cuentas(), revision: estadoRevisionForzada() });
}

export async function POST(req: NextRequest) {
  const _b = await bloqueoSupremo(); if (_b) return _b;
  if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    const cuenta = await getUserById(String(form?.get("cuentaId") ?? ""));
    if (!cuenta || cuenta.parentId || cuenta.rol === "supremo") return NextResponse.json({ error: "Cuenta no encontrada." }, { status: 404 });
    if (form?.get("autorizado") !== "1") return NextResponse.json({ error: "Confirma que la cuenta autorizó guardar las claves de sus empresas." }, { status: 400 });
    const f = form?.get("archivo");
    if (!(f instanceof File) || !f.size) return NextResponse.json({ error: "Sube el Excel con las claves (.xlsx)." }, { status: 400 });
    if (f.size > 5 * 1024 * 1024) return NextResponse.json({ error: "El archivo supera los 5 MB." }, { status: 400 });
    if (!/\.xlsx$/i.test(f.name)) return NextResponse.json({ error: "El archivo debe ser Excel .xlsx (usa la plantilla)." }, { status: 400 });
    let leido;
    try { leido = await leerExcelClaves(Buffer.from(await f.arrayBuffer())); }
    catch { return NextResponse.json({ error: "No se pudo leer el Excel. Guárdalo como .xlsx y vuelve a subirlo." }, { status: 400 }); }
    if (!leido.filas.length) return NextResponse.json({ error: leido.avisos[0] ?? "El Excel no tiene filas." }, { status: 400 });
    const supremo = await getCurrentUser();
    const r = await cargarClaves(cuenta, leido.filas, supremo?.id ?? "supremo", { crear: form?.get("crear") === "1" });
    if ("error" in r) return NextResponse.json({ error: r.error }, { status: 409 });
    await logAccion({ area: "vigilancia", accion: "El supremo cargó claves del buzón por Excel", detalle: `Cuenta ${cuenta.email} · ${r.activadas} activada(s), ${r.actualizadas} actualizada(s), ${r.creadas} empresa(s) creada(s), ${r.errores} con error` }).catch(() => {});
    return NextResponse.json({ ok: true, ...r, avisos: leido.avisos, cuentas: await cuentas() });
  }
  const body = await req.json().catch(() => ({}));
  const cuenta = await getUserById(String(body?.cuentaId ?? ""));
  if (!cuenta || cuenta.parentId || cuenta.rol === "supremo") return NextResponse.json({ error: "Cuenta no encontrada." }, { status: 404 });

  if (body?.accion === "revisar") {
    const r = await revisarBuzonesDeCuenta(cuenta.id, cuenta.nombre || cuenta.email);
    if ("error" in r) return NextResponse.json({ error: r.error }, { status: 409 });
    await logAccion({ area: "vigilancia", accion: "El supremo lanzó la revisión forzada del buzón", detalle: `Cuenta ${cuenta.email} · ${r.total} empresa(s)` }).catch(() => {});
    return NextResponse.json({ ok: true, revision: r }, { status: 202 });
  }
  if (body?.accion === "anual") {
    const valor = body?.valor === true;
    const r = await setVigilanciaAnual(cuenta.id, valor, finDeAnioLima(), venceVigilancia(false));
    if (!r) return NextResponse.json({ error: "No se pudo cambiar." }, { status: 500 });
    await logAccion({ area: "vigilancia", accion: valor ? "El supremo activó la Clave SOL todo el año para una cuenta" : "El supremo volvió una cuenta a la vigencia de 30 días", detalle: `Cuenta ${cuenta.email} · ${r.ajustadas} clave(s) ajustada(s)` }).catch(() => {});
    return NextResponse.json({ ok: true, ajustadas: r.ajustadas, cuentas: await cuentas() });
  }
  return NextResponse.json({ error: "Acción no reconocida." }, { status: 400 });
}
