import { NextRequest, NextResponse } from "next/server";
import { bloqueoSupremo } from "@/lib/acceso";
import { getUserById, listAdmins, listClientes, setVigilanciaAnual } from "@/lib/db";
import { estadoRevisionForzada, revisarBuzonesDeCuenta } from "@/lib/nocturna";
import { finDeAnioLima, venceVigilancia } from "@/lib/vigilanciaVence";
import { logAccion } from "@/lib/auditoria";

export const runtime = "nodejs";

// Vigilancia del buzón, vista del supremo (pedido del dueño):
//   GET  → cuentas con sus empresas vigiladas, cuáles guardan la clave todo el año y la revisión en curso.
//   POST { accion: "revisar", cuentaId } → lanza AHORA la revisión automática del buzón de esa cuenta
//        (en segundo plano; mismas reglas y avisos que la de cada noche).
//   POST { accion: "anual", cuentaId, valor } → la cuenta guarda la Clave SOL hasta el 31 de diciembre
//        (en vez de 30 días); el 1 de enero se borran y debe registrarlas de nuevo.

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

export async function GET() {
  const _b = await bloqueoSupremo(); if (_b) return _b;
  return NextResponse.json({ cuentas: await cuentas(), revision: estadoRevisionForzada() });
}

export async function POST(req: NextRequest) {
  const _b = await bloqueoSupremo(); if (_b) return _b;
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
