import { NextRequest, NextResponse } from "next/server";
import { bloqueoModulo } from "@/lib/acceso";
import { getClienteAutorizado, getCurrentUser, esSupremo } from "@/lib/auth";
import { addDeclaracion, addDeclaracionAnual, newId, patchKallpa, setPlaneamiento } from "@/lib/db";
import { esClienteDemo } from "@/lib/demoRutas";
import { hoyLima } from "@/lib/fechas";
import { logAccion } from "@/lib/auditoria";
import { armarProyeccion } from "@/lib/proyeccion";
import { extraerTextoPdf, parseDeclaracion } from "@/lib/declaracion";
import { extraerFilasPdf, parseAnual } from "@/lib/declaracionAnual";
import { clasificarDocumento, creditosDe621, estadoKallpa, leerPago, mesDe, periodoAnterior, MAX_DOCUMENTOS, type DocumentoKallpa } from "@/lib/kallpa";
import { excelPdt621 } from "@/lib/kallpaExcel";
import { correrPaso, plameGuardado } from "@/lib/kallpaAuto";
import { zipPlame } from "@/lib/plameArchivos";
import { limitar, MIN } from "@/lib/limite";
import type { Cliente } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 300;

const PERIODO = /^\d{4}(0[1-9]|1[0-2])$/;
const MAX_PDF = 15 * 1024 * 1024;
const MAX_ARCHIVOS = 12;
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

// POST formulario { cliente, periodo, file… }  → Agente 5: recibe PDF (PDT 621, DJ anual, constancias de pago).
// POST JSON { accion, cliente, periodo, … }:
//   activar { valor }        → la empresa entra/sale de la gestión de los agentes (avisos del 25 y fin de mes)
//   saldoBn { monto | null } → saldo de la cuenta de detracciones del periodo
//   aplicarCreditos          → lleva a la proyección los créditos del PDT 621 del mes anterior
//   pdt621                   → Agente 4: borrador del PDT 621 en Excel
//   quitarDoc { docId }      → saca un documento de la bandeja (no borra la declaración ya cargada)
//   ejecutar { que: "sire" | "rh" } → el agente lo hace AHORA con la Clave SOL guardada (sin escribirla)
//   plame                    → .ps4 y .4ta con los recibos por honorarios que el agente extrajo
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
    if (!files.length) return NextResponse.json({ error: "Adjunta al menos un PDF." }, { status: 400 });
    const usuario = await getCurrentUser();
    // PDF de OTRO contribuyente: solo el supremo y las empresas de simulación (igual que en Declaraciones).
    const permiteOtroRuc = esSupremo(usuario) || esClienteDemo(cliente);
    const deOtroRuc = (texto: string, ruc?: string) => !permiteOtroRuc && Boolean(ruc) && ruc !== cliente.ruc && !texto.replace(/\s/g, "").includes(cliente.ruc);

    const resultados: { archivo: string; ok: boolean; tipo?: string; mensaje: string }[] = [];
    const nuevos: DocumentoKallpa[] = [];
    for (const file of files) {
      const nombre = limpio(file.name, 120) || "documento.pdf";
      if (!/\.pdf$/i.test(nombre)) { resultados.push({ archivo: nombre, ok: false, mensaje: "Solo se reciben PDF." }); continue; }
      if (file.size > MAX_PDF) { resultados.push({ archivo: nombre, ok: false, mensaje: "Supera los 15 MB." }); continue; }
      try {
        const buf = Buffer.from(await file.arrayBuffer());
        const texto = await extraerTextoPdf(buf);
        const base = { id: newId(), nombre, at: new Date().toISOString(), por: usuario?.nombre ? limpio(usuario.nombre, 60) : undefined };
        if (!texto.trim()) {
          nuevos.push({ ...base, tipo: "otro", nota: "PDF sin texto (escaneo): quedó registrado, pero no se pudo leer. Ingresa sus datos a mano en Declaraciones." });
          resultados.push({ archivo: nombre, ok: true, tipo: "otro", mensaje: "Escaneo sin texto: registrado, no se pudo leer." });
          continue;
        }
        const clase = clasificarDocumento(texto, nombre);
        if (clase === "pdt621") {
          const d = parseDeclaracion(texto);
          if (deOtroRuc(texto, d.ruc)) { resultados.push({ archivo: nombre, ok: false, mensaje: `Es de otro RUC (${d.ruc}); esta empresa es ${cliente.ruc}. No se cargó.` }); continue; }
          if (!/^\d{6}$/.test(d.periodo)) {
            nuevos.push({ ...base, tipo: "pdt621", nota: "No se detectó el periodo: cárgala en Declaraciones de la ficha para indicar el mes." });
            resultados.push({ archivo: nombre, ok: true, tipo: clase, mensaje: "PDT 621 sin periodo detectado: registrado, complétalo en la ficha." });
            continue;
          }
          await addDeclaracion(cliente.id, { ...d, id: newId(), fuente: "pdf", archivoNombre: nombre, cargadoAt: base.at });
          const cr = creditosDe621(d);
          const sig = d.periodo.endsWith("12") ? `${Number(d.periodo.slice(0, 4)) + 1}01` : String(Number(d.periodo) + 1);
          const nota = `Ventas ${soles(d.ventasBase)} · compras ${soles(d.comprasBase)}. ${cr?.hay ? `Deja para ${mesDe(sig)}: ${cr.detalle.join(" · ")}.` : "No deja saldo a favor ni percepciones."} Alimenta: Proyección y Declaración vs SIRE.`;
          nuevos.push({ ...base, tipo: "pdt621", periodo: d.periodo, nota, datos: { "Ventas (base)": d.ventasBase, "IGV ventas": d.ventasIgv, "Compras (base)": d.comprasBase, "IGV compras": d.comprasIgv, Casillas: d.casillas.length } });
          resultados.push({ archivo: nombre, ok: true, tipo: clase, mensaje: `PDT 621 de ${mesDe(d.periodo)} cargado (${d.casillas.length} casillas).` });
        } else if (clase === "dj-anual") {
          const filas = await extraerFilasPdf(buf);
          const a = parseAnual(filas);
          if (deOtroRuc(texto, a.ruc)) { resultados.push({ archivo: nombre, ok: false, mensaje: `Es de otro RUC (${a.ruc}); esta empresa es ${cliente.ruc}. No se cargó.` }); continue; }
          if (!/^\d{4}$/.test(a.ejercicio ?? "")) {
            nuevos.push({ ...base, tipo: "dj-anual", nota: "No se detectó el ejercicio: cárgala en la ficha (DJ anual)." });
            resultados.push({ archivo: nombre, ok: true, tipo: clase, mensaje: "DJ anual sin ejercicio detectado: registrada." });
            continue;
          }
          await addDeclaracionAnual(cliente.id, { ...a, id: newId(), fuente: "pdf", archivoNombre: nombre, cargadoAt: base.at });
          nuevos.push({ ...base, tipo: "dj-anual", periodo: a.ejercicio, nota: `${Object.keys(a.valores).length} casillas leídas. Alimenta: comparativo año vs año e informe de gerencia.`, datos: { Casillas: Object.keys(a.valores).length } });
          resultados.push({ archivo: nombre, ok: true, tipo: clase, mensaje: `DJ anual ${a.ejercicio} cargada.` });
        } else if (clase === "pago") {
          const pg = leerPago(texto);
          nuevos.push({ ...base, tipo: "pago", periodo: pg.periodo, datos: pg.datos, nota: Object.keys(pg.datos).length ? Object.entries(pg.datos).map(([k, v]) => `${k}: ${typeof v === "number" ? soles(v) : v}`).join(" · ") : "Constancia registrada (no se reconocieron sus datos)." });
          resultados.push({ archivo: nombre, ok: true, tipo: clase, mensaje: "Constancia de pago registrada." });
        } else {
          nuevos.push({ ...base, tipo: "otro", nota: "Documento registrado (no es PDT 621, DJ anual ni constancia de pago)." });
          resultados.push({ archivo: nombre, ok: true, tipo: clase, mensaje: "Registrado como otro documento." });
        }
      } catch {
        resultados.push({ archivo: nombre, ok: false, mensaje: "No se pudo leer el PDF." });
      }
    }
    if (nuevos.length) {
      await patchKallpa(cliente.id, (k) => { k.documentos = [...nuevos, ...(k.documentos ?? [])].slice(0, MAX_DOCUMENTOS); });
      await logAccion({ area: "Kallpa Green Manager", accion: "Recibió documentos", clienteId: cliente.id, clienteNombre: cliente.razonSocial, detalle: nuevos.map((d) => `${d.tipo}${d.periodo ? " " + d.periodo : ""}`).join(", ").slice(0, 200) });
    }
    const act = await getClienteAutorizado(cliente.id);
    return NextResponse.json({ resultados, estado: act ? estado(act, periodo) : null });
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
