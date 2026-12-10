import { NextRequest, NextResponse } from "next/server";
import { bloqueoModulo } from "@/lib/acceso";
import { getClienteAutorizado, getCurrentUser, esSupremo } from "@/lib/auth";
import { patchKallpa, setPlaneamiento, setPlanilla } from "@/lib/db";
import { procesarDocumentos } from "@/lib/kallpaDocs";
import { fusionarTrabajadores } from "@/lib/plameLectura";
import { esClienteDemo } from "@/lib/demoRutas";
import { hoyLima } from "@/lib/fechas";
import { logAccion } from "@/lib/auditoria";
import { armarProyeccion } from "@/lib/proyeccion";
import { creditosDe621, estadoKallpa, mesDe, periodoAnterior } from "@/lib/kallpa";
import { excelPdt621 } from "@/lib/kallpaExcel";
import { correrPaso, plameGuardado } from "@/lib/kallpaAuto";
import { zipPlame } from "@/lib/plameArchivos";
import { limitar, MIN } from "@/lib/limite";
import type { Cliente } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

const PERIODO = /^\d{4}(0[1-9]|1[0-2])$/;
const MAX_ARCHIVOS = 40;
const MAX_LOTE = 80 * 1024 * 1024;
const limpio = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const soles = (n: number) => `S/ ${n.toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const estado = (c: Cliente, periodo: string) => { const hoy = hoyLima(); return estadoKallpa(c, periodo, hoy, armarProyeccion(c, periodo, hoy)); };

// Kallpa Green Manager: tablero de los 5 agentes de una empresa. NO consulta SUNAT:
// arma todo con lo que Radar ya tiene guardado (buzón, planilla, SIRE, declaraciones).
// GET ?cliente=&periodo=AAAAMM
export async function GET(req: NextRequest) {
  const _b = await bloqueoModulo("kallpa"); if (_b) return _b;
  const sp = req.nextUrl.searchParams;
  const cliente = await getClienteAutorizado(sp.get("cliente") ?? "");
  if (!cliente) return NextResponse.json({ error: "Empresa no encontrada." }, { status: 404 });
  const periodo = sp.get("periodo") ?? "";
  if (!PERIODO.test(periodo)) return NextResponse.json({ error: "Periodo inválido (AAAAMM)." }, { status: 400 });
  return NextResponse.json({ estado: estado(cliente, periodo), hoy: hoyLima() });
}

// POST formulario { cliente, periodo, file… }  → Agente 5: recibe PDF, Excel, archivos de PLAME / T-Registro o un ZIP con
//                                                carpetas; reconoce cada uno y alimenta a los demás (kallpaDocs.ts).
// POST JSON { accion, cliente, periodo, … }:
//   activar { valor }        → la empresa entra/sale de la gestión de los agentes (avisos del 25 y fin de mes)
//   saldoBn { monto | null } → saldo de la cuenta de detracciones del periodo
//   aplicarCreditos          → lleva a la proyección los créditos del PDT 621 del mes anterior
//   pdt621                   → Agente 4: borrador del PDT 621 en Excel
//   quitarDoc { docId }      → saca un documento de la bandeja (no borra la declaración ya cargada)
//   ejecutar { que: "sire" | "rh" } → el agente lo hace AHORA con la Clave SOL guardada (sin escribirla)
//   plame                    → .ps4 y .4ta con los recibos por honorarios que el agente extrajo
//   usarPropuesta / descartarPropuesta → aplica (o descarta) los trabajadores leídos de los documentos
export async function POST(req: NextRequest) {
  const _b = await bloqueoModulo("kallpa"); if (_b) return _b;
  const tipo = req.headers.get("content-type") ?? "";

  if (tipo.includes("multipart/form-data")) {
    const form = await req.formData().catch(() => null);
    if (!form) return NextResponse.json({ error: "Formulario inválido." }, { status: 400 });
    const cliente = await getClienteAutorizado(String(form.get("cliente") ?? ""));
    if (!cliente) return NextResponse.json({ error: "Empresa no encontrada." }, { status: 404 });
    const periodo = String(form.get("periodo") ?? "");
    if (!PERIODO.test(periodo)) return NextResponse.json({ error: "Periodo inválido (AAAAMM)." }, { status: 400 });
    const files = form.getAll("file").filter((f): f is File => f instanceof File && f.size > 0).slice(0, MAX_ARCHIVOS);
    if (!files.length) return NextResponse.json({ error: "Adjunta al menos un archivo (PDF, Excel, Word, texto o un ZIP con todo)." }, { status: 400 });
    if (files.reduce((n, f) => n + f.size, 0) > MAX_LOTE) return NextResponse.json({ error: "El envío supera los 80 MB: divídelo en dos." }, { status: 400 });
    const usuario = await getCurrentUser();
    const entradas = await Promise.all(files.map(async (f) => ({ nombre: limpio(f.name, 200) || "documento", data: Buffer.from(await f.arrayBuffer()) })));
    // Documento de OTRO contribuyente: solo el supremo y las empresas de simulación (igual que en Declaraciones).
    const r = await procesarDocumentos(cliente, entradas, { permiteOtroRuc: esSupremo(usuario) || esClienteDemo(cliente), por: usuario?.nombre ? limpio(usuario.nombre, 60) : undefined });
    const leidos = r.resultados.filter((x) => x.ok);
    if (leidos.length) await logAccion({ area: "Kallpa Green Manager", accion: "Recibió documentos", clienteId: cliente.id, clienteNombre: cliente.razonSocial, detalle: `${leidos.length} archivo(s): ${Array.from(new Set(leidos.map((x) => x.tipo))).join(", ")}`.slice(0, 200) });
    const act = await getClienteAutorizado(cliente.id);
    return NextResponse.json({ resultados: r.resultados, avisos: r.avisos, planilla: r.planilla, sire: r.sire, estado: act ? estado(act, periodo) : null });
  }

  const body = await req.json().catch(() => ({}));
  const cliente = await getClienteAutorizado(String(body?.cliente ?? ""));
  if (!cliente) return NextResponse.json({ error: "Empresa no encontrada." }, { status: 404 });
  const periodo = String(body?.periodo ?? "");
  if (!PERIODO.test(periodo)) return NextResponse.json({ error: "Periodo inválido (AAAAMM)." }, { status: 400 });
  const accion = String(body?.accion ?? "");
  const responder = async () => { const act = await getClienteAutorizado(cliente.id); return NextResponse.json({ ok: true, estado: estado(act ?? cliente, periodo) }); };

  if (accion === "activar") {
    await patchKallpa(cliente.id, (k) => { if (body?.valor === true) k.activo = true; else delete k.activo; });
    return responder();
  }
  if (accion === "saldoBn") {
    const vacio = body?.monto == null || body.monto === "";
    const monto = Math.round((Number(body?.monto) || 0) * 100) / 100;
    if (!vacio && (!Number.isFinite(monto) || monto < 0 || monto > 1e9)) return NextResponse.json({ error: "Saldo inválido." }, { status: 400 });
    await patchKallpa(cliente.id, (k) => {
      const s = { ...(k.saldoBn ?? {}) };
      if (vacio) delete s[periodo]; else s[periodo] = { monto, at: new Date().toISOString() };
      // Se conservan los últimos 24 periodos.
      k.saldoBn = Object.fromEntries(Object.entries(s).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 24));
    });
    return responder();
  }
  if (accion === "aplicarCreditos") {
    const ant = (cliente.declaraciones ?? []).find((d) => d.periodo === periodoAnterior(periodo) && !d.noPresento);
    const cr = creditosDe621(ant);
    if (!cr) return NextResponse.json({ error: `Falta el PDT 621 de ${mesDe(periodoAnterior(periodo))}: súbelo en Documentos.` }, { status: 400 });
    const p = armarProyeccion(cliente, periodo, hoyLima());
    await setPlaneamiento(cliente.id, periodo, {
      ...p.entradas, saldoFavorIgv: cr.saldoFavorIgv, percepciones: cr.percepciones, retenciones: cr.retenciones, saldoFavorRenta: cr.saldoFavorRenta, at: new Date().toISOString(),
    });
    return responder();
  }
  if (accion === "ejecutar") {
    const que = body?.que === "rh" ? "rh" : "sire";
    if (esClienteDemo(cliente)) return NextResponse.json({ error: "Empresa de simulación: los agentes no consultan SUNAT con datos ficticios." }, { status: 400 });
    const _lim = limitar([{ clave: `kallpa-auto:${cliente.id}`, max: 6, ventanaMs: 60 * MIN }], "Demasiadas extracciones seguidas de esta empresa.");
    if (_lim) return _lim;
    const reg = await correrPaso(cliente, que, "manual", periodo, { forzar: true });
    await logAccion({ area: "Kallpa Green Manager", accion: que === "sire" ? "Extrajo el SIRE con la clave guardada" : "Extrajo honorarios con la clave guardada", clienteId: cliente.id, clienteNombre: cliente.razonSocial, detalle: `Periodo ${periodo} · ${reg.ok ? "OK" : "falló"}` });
    const act = await getClienteAutorizado(cliente.id);
    return NextResponse.json({ ok: reg.ok, nota: reg.nota, estado: estado(act ?? cliente, periodo) }, { status: reg.ok ? 200 : 422 });
  }
  if (accion === "plame") {
    const r = plameGuardado(cliente, periodo);
    if (!r) return NextResponse.json({ error: `No hay recibos por honorarios válidos de ${mesDe(periodo)} extraídos por el agente.` }, { status: 400 });
    return new NextResponse(zipPlame(r) as unknown as BodyInit, {
      headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="PLAME-4ta-${cliente.ruc}-${periodo}.zip"`, "Cache-Control": "no-store" },
    });
  }
  if (accion === "usarPropuesta" || accion === "descartarPropuesta") {
    const pr = cliente.kallpa?.propuesta;
    if (!pr) return NextResponse.json({ error: "No hay trabajadores pendientes de aplicar." }, { status: 400 });
    if (accion === "usarPropuesta") {
      await setPlanilla(cliente.id, { ...(cliente.planilla ?? { trabajadores: [] }), trabajadores: fusionarTrabajadores(cliente.planilla?.trabajadores ?? [], pr.trabajadores), at: new Date().toISOString() });
      await logAccion({ area: "Kallpa Green Manager", accion: "Actualizó la planilla con los documentos", clienteId: cliente.id, clienteNombre: cliente.razonSocial, detalle: `${pr.trabajadores.length} trabajador(es) de ${pr.origen}`.slice(0, 200) });
    }
    await patchKallpa(cliente.id, (k) => { delete k.propuesta; });
    return responder();
  }
  if (accion === "quitarDoc") {
    const docId = String(body?.docId ?? "");
    await patchKallpa(cliente.id, (k) => { k.documentos = (k.documentos ?? []).filter((d) => d.id !== docId); });
    return responder();
  }
  if (accion === "pdt621") {
    const e = estado(cliente, periodo);
    if (!e.pdt.filas.length) return NextResponse.json({ error: `Falta el SIRE de ${mesDe(periodo)}: extráelo para armar el borrador.` }, { status: 400 });
    const buf = await excelPdt621(e, hoyLima());
    const nombre = `PDT621-borrador-${cliente.ruc}-${periodo}.xlsx`;
    return new NextResponse(buf as unknown as BodyInit, {
      headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="${nombre}"`, "Cache-Control": "no-store" },
    });
  }
  return NextResponse.json({ error: "Acción no reconocida." }, { status: 400 });
}
