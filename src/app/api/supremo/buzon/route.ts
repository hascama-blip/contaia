import { NextRequest, NextResponse } from "next/server";
import { bloqueoSupremo } from "@/lib/acceso";
import { getUserById, listAdmins, listClientes, setVigilanciaAnual } from "@/lib/db";
import { estadoRevisionForzada, revisarBuzonesDeCuenta } from "@/lib/nocturna";
import { finDeAnioLima, venceVigilancia } from "@/lib/vigilanciaVence";
import { logAccion } from "@/lib/auditoria";
import { getCurrentUser } from "@/lib/auth";
import { cargarClaves, leerExcelClaves, plantillaClaves, vistaPrevia } from "@/lib/vigilanciaMasiva";

export const runtime = "nodejs";
export const maxDuration = 300;

// Vigilancia del buzón, vista del supremo (pedido del dueño):
//   GET  → cuentas con sus empresas vigiladas, cuáles guardan la clave todo el año y la revisión en curso.
//   GET  ?estado=1 → solo el avance de la revisión en curso (liviano: es lo que la pantalla consulta mientras corre).
//   POST { accion: "revisar", cuentaId, faltantes? } → lanza AHORA la revisión automática del buzón de esa cuenta
//        (en segundo plano; mismas reglas y avisos que la de cada noche). `faltantes` = solo las que no se
//        revisaron bien en las últimas 3 horas (para continuar una revisión que se interrumpió).
//   POST { accion: "anual", cuentaId, valor } → la cuenta guarda la Clave SOL hasta el 31 de diciembre
//        (en vez de 30 días); el 1 de enero se borran y debe registrarlas de nuevo.
//   GET  ?plantilla=1 → Excel en blanco para la carga masiva de claves.
//   POST formulario { cuentaId, archivo, previa: "1" } → VISTA PREVIA: qué hojas del Excel traen RUC, usuario y
//        clave, en qué columnas, y cuántas de sus empresas son de la cuenta (no guarda nada ni devuelve claves).
//   POST formulario { cuentaId, archivo, hojas (JSON), crear, autorizado } → carga MASIVA: activa la vigilancia del
//        buzón de cada empresa de las hojas elegidas en esa cuenta. Nunca devuelve ni guarda claves en claro.

// Una revisión hecha hace menos de esto cuenta como "ya revisada" al continuar una revisión interrumpida.
const HORAS_RECIENTE = 3;
const desdeReciente = () => new Date(Date.now() - HORAS_RECIENTE * 3600_000).toISOString();

async function cuentas() {
  const out = [];
  // UNA sola lectura de las empresas (antes era una por cuenta: con muchos datos tardaba varios segundos).
  const porCuenta = new Map<string, Awaited<ReturnType<typeof listClientes>>>();
  for (const c of await listClientes()) { if (c.demo || !c.ownerId) continue; const l = porCuenta.get(c.ownerId); if (l) l.push(c); else porCuenta.set(c.ownerId, [c]); }
  const reciente = desdeReciente();
  for (const u of await listAdmins()) {
    if (u.estado && u.estado !== "aprobado") continue;
    const cs = porCuenta.get(u.id) ?? [];
    if (!cs.length) continue;
    const vig = cs.filter((c) => c.vigilancia?.activo);
    out.push({
      id: u.id, nombre: u.nombre, email: u.email, anual: u.vigilanciaAnual === true, empresas: cs.length, vigiladas: vig.length,
      ultimoChequeo: vig.map((c) => c.vigilancia!.ultimoChequeo ?? "").sort().pop() || null,
      proximoVence: vig.map((c) => c.vigilancia!.venceAt).filter(Boolean).sort()[0] ?? null,
      conError: vig.filter((c) => c.vigilancia!.ultimoError).length,
      // Revisadas bien hace poco: al continuar una revisión interrumpida no se repiten.
      recientes: vig.filter((c) => !c.vigilancia!.ultimoError && (c.vigilancia!.ultimoChequeo ?? "") >= reciente).length,
      // Motivos del último error, agrupados (para ver de un vistazo si es SUNAT, la clave o el servidor).
      errores: (() => {
        const n = new Map<string, number>();
        for (const c of vig) { const e = String(c.vigilancia!.ultimoError ?? "").replace(/\s+/g, " ").trim().slice(0, 220); if (e) n.set(e, (n.get(e) ?? 0) + 1); }
        return Array.from(n, ([motivo, cuantas]) => ({ motivo, cuantas })).sort((a, b) => b.cuantas - a.cuantas).slice(0, 4);
      })(),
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
  // Avance de la revisión en curso: respuesta mínima, sin leer las empresas (la pantalla la pide cada pocos segundos).
  if (req.nextUrl.searchParams.get("estado")) return NextResponse.json({ revision: estadoRevisionForzada() });
  return NextResponse.json({ cuentas: await cuentas(), revision: estadoRevisionForzada() });
}

export async function POST(req: NextRequest) {
  const _b = await bloqueoSupremo(); if (_b) return _b;
  if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    const cuenta = await getUserById(String(form?.get("cuentaId") ?? ""));
    if (!cuenta || cuenta.parentId || cuenta.rol === "supremo") return NextResponse.json({ error: "Cuenta no encontrada." }, { status: 404 });
    const previa = form?.get("previa") === "1";
    if (!previa && form?.get("autorizado") !== "1") return NextResponse.json({ error: "Confirma que la cuenta autorizó guardar las claves de sus empresas." }, { status: 400 });
    const f = form?.get("archivo");
    if (!(f instanceof File) || !f.size) return NextResponse.json({ error: "Sube el Excel con las claves (.xlsx)." }, { status: 400 });
    if (f.size > 5 * 1024 * 1024) return NextResponse.json({ error: "El archivo supera los 5 MB." }, { status: 400 });
    if (!/\.xls[xm]$/i.test(f.name)) return NextResponse.json({ error: "El archivo debe ser Excel .xlsx. Si es .xls (Excel antiguo), ábrelo y usa «Guardar como → Libro de Excel (.xlsx)»." }, { status: 400 });
    let leido;
    try { leido = await leerExcelClaves(Buffer.from(await f.arrayBuffer())); }
    catch { return NextResponse.json({ error: "No se pudo leer el Excel. Guárdalo como .xlsx (sin contraseña de apertura) y vuelve a subirlo." }, { status: 400 }); }
    if (!leido.hojas.length) return NextResponse.json({ error: leido.avisos[0] ?? "El Excel no tiene filas con RUC, usuario y clave." }, { status: 400 });
    if (previa) {
      const empresas = (await listClientes(cuenta.id, { todos: true })).filter((c) => !c.demo).map((c) => ({ ruc: c.ruc, razonSocial: c.razonSocial, vigilada: c.vigilancia?.activo === true }));
      return NextResponse.json({ ok: true, ...vistaPrevia(leido.hojas, empresas), avisos: leido.avisos });
    }
    // Hojas elegidas en la vista previa (por nombre); sin elección, todas las que tienen datos.
    let elegidas: string[] | null = null;
    try { const h = JSON.parse(String(form?.get("hojas") ?? "null")); if (Array.isArray(h)) elegidas = h.map(String); } catch { /* sin elección */ }
    const hojas = elegidas ? leido.hojas.filter((h) => elegidas!.includes(h.hoja)) : leido.hojas;
    const filas = hojas.flatMap((h) => h.filas);
    if (!filas.length) return NextResponse.json({ error: "Elige al menos una hoja con empresas." }, { status: 400 });
    const supremo = await getCurrentUser();
    const r = await cargarClaves(cuenta, filas, supremo?.id ?? "supremo", { crear: form?.get("crear") === "1" });
    if ("error" in r) return NextResponse.json({ error: r.error }, { status: 409 });
    await logAccion({ area: "vigilancia", accion: "El supremo cargó claves del buzón por Excel", detalle: `Cuenta ${cuenta.email} · ${hojas.length} hoja(s) · ${r.activadas} activada(s), ${r.actualizadas} actualizada(s), ${r.creadas} empresa(s) creada(s), ${r.errores} con error, ${r.fuera} fuera de la cuenta` }).catch(() => {});
    return NextResponse.json({ ok: true, ...r, avisos: leido.avisos, cuentas: await cuentas() });
  }
  const body = await req.json().catch(() => ({}));
  const cuenta = await getUserById(String(body?.cuentaId ?? ""));
  if (!cuenta || cuenta.parentId || cuenta.rol === "supremo") return NextResponse.json({ error: "Cuenta no encontrada." }, { status: 404 });

  if (body?.accion === "revisar") {
    // `faltantes`: continúa una revisión interrumpida (no repite las revisadas bien en las últimas horas).
    const faltantes = body?.faltantes === true;
    const r = await revisarBuzonesDeCuenta(cuenta.id, cuenta.nombre || cuenta.email, faltantes ? { omitirDesde: desdeReciente() } : {});
    if ("error" in r) return NextResponse.json({ error: r.error }, { status: 409 });
    await logAccion({ area: "vigilancia", accion: "El supremo lanzó la revisión forzada del buzón", detalle: `Cuenta ${cuenta.email} · ${r.total} empresa(s)${faltantes ? " (solo las que faltaban)" : ""}` }).catch(() => {});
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
