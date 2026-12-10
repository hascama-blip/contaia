"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { TIPO_DOC_LABEL, mesDe, periodoAnterior, type EstadoKallpa, type Semaforo } from "@/lib/kallpa";
import { fraseVence, nombrePeriodo } from "@/lib/planilla";

interface ClienteMin { id: string; razonSocial: string; ruc: string; gestionada: boolean }

const soles = (n: number) => `S/ ${Number(n || 0).toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fecha = (iso?: string | null) => { if (!iso) return "—"; const [y, m, d] = iso.slice(0, 10).split("-"); return `${d}/${m}/${y}`; };
/** Mes en curso en Lima, "AAAA-MM": la proyección es del mes que está corriendo. */
const mesActual = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima", year: "numeric", month: "2-digit" }).format(new Date());

const LUZ: Record<Semaforo, { punto: string; chip: string; texto: string }> = {
  ok: { punto: "bg-emerald-500", chip: "bg-emerald-100 text-emerald-800", texto: "Al día" },
  atencion: { punto: "bg-amber-500", chip: "bg-amber-100 text-amber-800", texto: "Por revisar" },
  alerta: { punto: "bg-red-500", chip: "bg-red-100 text-red-700", texto: "Requiere acción" },
  inactivo: { punto: "bg-slate-300", chip: "bg-slate-100 text-slate-500", texto: "Sin datos" },
};

async function bajar(res: Response, porDefecto: string) {
  const blob = await res.blob();
  const nombre = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? porDefecto;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = nombre;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}

function Agente({ n, nombre, que, semaforo, titulo, detalle, children }: {
  n: number; nombre: string; que: string; semaforo: Semaforo; titulo: string; detalle: string[]; children?: React.ReactNode;
}) {
  const l = LUZ[semaforo];
  return (
    <section className="card flex flex-col p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-emerald-700 text-base font-bold text-white">{n}</span>
          <div>
            <h3 className="font-semibold leading-tight text-slate-800">{nombre}</h3>
            <p className="text-[11px] text-slate-500">{que}</p>
          </div>
        </div>
        <span className={`flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${l.chip}`}><span className={`h-2 w-2 rounded-full ${l.punto}`} />{l.texto}</span>
      </div>
      <div className="mt-3 text-[15px] font-semibold text-slate-800">{titulo}</div>
      <ul className="mt-1 space-y-0.5 text-[12px] leading-relaxed text-slate-600">{detalle.map((d) => <li key={d}>· {d}</li>)}</ul>
      {children && <div className="mt-3 flex-1">{children}</div>}
    </section>
  );
}

// Kallpa Green Manager: tablero de 5 agentes por empresa. No consulta SUNAT por su
// cuenta: muestra y encadena lo que los módulos de Radar ya dejaron guardado.
export default function KallpaPanel({ clientes, inicialId, inicialPeriodo }: { clientes: ClienteMin[]; inicialId?: string; inicialPeriodo?: string }) {
  const [id, setId] = useState(inicialId ?? clientes.find((c) => c.gestionada)?.id ?? clientes[0]?.id ?? "");
  const [mes, setMes] = useState(inicialPeriodo ? `${inicialPeriodo.slice(0, 4)}-${inicialPeriodo.slice(4)}` : mesActual());
  const periodo = mes.replace("-", "");
  const [e, setE] = useState<EstadoKallpa | null>(null);
  const [cargando, setCargando] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [hecho, setHecho] = useState<string | null>(null);
  const [notaPlanilla, setNotaPlanilla] = useState<string | null>(null);
  const [notaSire, setNotaSire] = useState<string | null>(null);
  const [saldo, setSaldo] = useState("");
  const [subida, setSubida] = useState<{ archivo: string; ok: boolean; mensaje: string }[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  const recibir = (est: EstadoKallpa | null) => { setE(est); setSaldo(est?.proyeccion.saldoBn != null ? String(est.proyeccion.saldoBn) : ""); };

  const cargar = useCallback(async () => {
    if (!id || !/^\d{6}$/.test(periodo)) { setE(null); return; }
    setCargando(true); setError(null);
    try {
      const res = await fetch(`/api/kallpa?cliente=${encodeURIComponent(id)}&periodo=${periodo}`, { cache: "no-store" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "No se pudo cargar.");
      recibir(j.estado);
    } catch (x) { setError(x instanceof Error ? x.message : "Error de red."); setE(null); }
    finally { setCargando(false); }
  }, [id, periodo]);
  useEffect(() => { setSubida([]); setHecho(null); setNotaPlanilla(null); setNotaSire(null); void cargar(); }, [cargar]);
  // Al volver de otro módulo (extraer el SIRE, cargar la planilla…) se actualiza solo.
  useEffect(() => {
    const alVolver = () => { if (document.visibilityState === "visible") void cargar(); };
    document.addEventListener("visibilitychange", alVolver);
    return () => document.removeEventListener("visibilitychange", alVolver);
  }, [cargar]);

  async function accion(nombre: string, extra: Record<string, unknown> = {}) {
    const ocupado = nombre === "ejecutar" ? `ejecutar-${extra.que}` : nombre;
    setBusy(ocupado); setError(null); setHecho(null);
    try {
      const res = await fetch("/api/kallpa", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion: nombre, cliente: id, periodo, ...extra }) });
      if ((nombre === "pdt621" || nombre === "plame") && res.ok) { await bajar(res, nombre === "plame" ? "PLAME-4ta.zip" : "PDT621-borrador.xlsx"); return; }
      const j = await res.json().catch(() => ({}));
      if (j.estado) recibir(j.estado);
      if (!res.ok) throw new Error(j.error || j.nota || "No se pudo completar.");
      if (j.nota) setHecho(j.nota);
      if (nombre === "usarPropuesta" || nombre === "descartarPropuesta") { setNotaPlanilla(null); if (nombre === "usarPropuesta") setHecho("Planilla actualizada con los trabajadores de los documentos."); }
    } catch (x) { setError(x instanceof Error ? x.message : "Error de red."); }
    finally { setBusy(""); }
  }

  /** Descarga la planilla o el archivo de AFPnet con los trabajadores guardados de la empresa. */
  async function planilla(tipo: "excel" | "afpnet") {
    if (!e) return;
    setBusy(tipo); setError(null);
    try {
      const g = await (await fetch(`/api/planilla?cliente=${encodeURIComponent(id)}&periodo=${e.planilla.devengue}`, { cache: "no-store" })).json();
      const res = await fetch("/api/planilla", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion: tipo, cliente: id, periodo: e.planilla.devengue, trabajadores: g.trabajadores, tasas: g.tasas }) });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || "No se pudo generar el archivo."); }
      await bajar(res, tipo === "afpnet" ? "AFPnet.xlsx" : "Planilla.xlsx");
    } catch (x) { setError(x instanceof Error ? x.message : "Error de red."); }
    finally { setBusy(""); }
  }

  async function subir(files: FileList | null) {
    if (!files?.length) return;
    setBusy("subir"); setError(null); setSubida([]); setNotaPlanilla(null); setNotaSire(null);
    try {
      const fd = new FormData(); fd.append("cliente", id); fd.append("periodo", periodo);
      Array.from(files).slice(0, 40).forEach((f) => fd.append("file", f));
      const res = await fetch("/api/kallpa", { method: "POST", body: fd });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "No se pudieron recibir los documentos.");
      setSubida([...(j.avisos ?? []).map((m: string) => ({ archivo: "Aviso", ok: false, mensaje: m })), ...(j.resultados ?? [])]); setNotaPlanilla(j.planilla ?? null); setNotaSire(j.sire ?? null); if (j.estado) recibir(j.estado);
    } catch (x) { setError(x instanceof Error ? x.message : "Error de red."); }
    finally { setBusy(""); if (inputRef.current) inputRef.current.value = ""; }
  }

  const sel = clientes.find((c) => c.id === id) ?? null;
  const ant = periodoAnterior(periodo);
  const btn = "inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50";
  const btnVerde = "inline-flex items-center justify-center rounded-lg bg-emerald-700 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-emerald-800 disabled:opacity-50";
  const chip = (ok: boolean) => `rounded-full px-2 py-0.5 text-[11px] font-semibold ${ok ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-500"}`;

  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-2xl bg-gradient-to-br from-emerald-800 via-emerald-700 to-lime-600 p-6 text-white shadow-sm">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-emerald-100">Radar Tributar IA</div>
            <h1 className="mt-1 text-3xl font-bold">🌿 Kallpa Green Manager</h1>
            <p className="mt-1 max-w-2xl text-sm text-emerald-50">Cinco agentes que trabajan la empresa durante el mes: vigilan el buzón, calculan la planilla, proyectan los tributos el día 25, arman el PDT 621 a fin de mes y reciben los documentos que alimentan a los demás.</p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-[11px] font-semibold uppercase tracking-wide text-emerald-100">Empresa<br />
              <select className="mt-1 w-72 rounded-lg border-0 px-3 py-2 text-sm text-slate-800" value={id} onChange={(x) => setId(x.target.value)}>
                {!clientes.length && <option value="">— Sin empresas —</option>}
                {clientes.map((c) => <option key={c.id} value={c.id}>{c.gestionada ? "● " : ""}{c.razonSocial} · {c.ruc}</option>)}
              </select>
            </label>
            <label className="text-[11px] font-semibold uppercase tracking-wide text-emerald-100">Mes<br />
              <input type="month" className="mt-1 rounded-lg border-0 px-3 py-2 text-sm text-slate-800" value={mes} onChange={(x) => setMes(x.target.value)} />
            </label>
          </div>
        </div>
        {e && (
          <label className="mt-4 flex items-start gap-2 text-sm text-emerald-50">
            <input type="checkbox" className="mt-0.5 h-4 w-4" checked={e.activo} disabled={busy !== ""} onChange={(x) => accion("activar", { valor: x.target.checked })} />
            <span>
              Gestionar <b>{e.empresa.razonSocial}</b> con los agentes, <b>de forma autónoma</b>: el <b>día 25</b> extraen el SIRE y envían la proyección; el <b>día 1</b> envían la
              planilla lista para validar, el borrador del PDT 621 y los honorarios para el PLAME. Para eso usan la Clave SOL guardada (cifrada) al activar la vigilancia del buzón.
            </span>
          </label>
        )}
        {e && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
            <span className="font-semibold text-emerald-100">Autonomía:</span>
            <span className={`rounded-full px-2 py-0.5 font-semibold ${e.autonomia.claveSol ? "bg-white/20 text-white" : "bg-amber-300 text-amber-950"}`}>{e.autonomia.claveSol ? `✓ Clave SOL guardada${e.autonomia.venceClave ? ` (vence ${fecha(e.autonomia.venceClave)})` : ""}` : "✗ Sin Clave SOL guardada"}</span>
            <span className={`rounded-full px-2 py-0.5 font-semibold ${e.autonomia.apiSire ? "bg-white/20 text-white" : "bg-amber-300 text-amber-950"}`}>{e.autonomia.apiSire ? "✓ API SIRE guardada" : "✗ Sin API SIRE"}</span>
            {e.autonomia.falta.length > 0 && <span className="text-emerald-50">Para que trabajen solos falta: {e.autonomia.falta.join("; ")}. <Link href={`/clientes/${id}`} className="font-semibold underline">Ir a la ficha</Link></span>}
          </div>
        )}
      </div>

      {!clientes.length && <div className="card p-6 text-sm text-slate-600">Primero registra una empresa en <Link href="/clientes/nuevo" className="text-brand-600 hover:underline">Clientes</Link>.</div>}
      {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</div>}
      {hecho && <div className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">✓ {hecho}</div>}
      {cargando && !e && <div className="card p-6 text-sm text-slate-500">Consultando a los agentes…</div>}

      {e && sel && (
        <div className="grid gap-4 xl:grid-cols-2">
          {/* 1 · Buzón */}
          <Agente n={1} nombre="Agente Buzón SUNAT" que="Revisa el buzón electrónico cada noche y avisa lo nuevo" {...e.buzon}>
            {e.buzon.mensajes.length > 0 && (
              <ul className="sin-barra max-h-44 space-y-1 overflow-auto rounded-lg border border-slate-200 p-2 text-[12px]">
                {e.buzon.mensajes.map((m, i) => (
                  <li key={i} className="flex gap-2">
                    <span className={`mt-0.5 h-fit shrink-0 rounded px-1.5 text-[10px] font-bold ${m.nivel === "peligroso" ? "bg-red-100 text-red-700" : m.nivel === "urgente" ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-500"}`}>{m.nivel === "peligroso" ? "Riesgo" : m.nivel === "urgente" ? "Urgente" : "Info"}</span>
                    <span className="text-slate-700"><span className="text-slate-400">{m.fecha}</span> · {m.asunto}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <Link className={btnVerde} href={`/clientes/${id}`}>{e.buzon.vigilancia.activa ? "Ver buzón en la ficha" : "Activar la vigilancia del buzón"}</Link>
              <Link className={btn} href="/alertas">Telegram y correo</Link>
            </div>
          </Agente>

          {/* 2 · Planilla */}
          <Agente n={2} nombre="Agente Planilla y honorarios" que="El día 1 deja la planilla lista para validar, con el pago a la AFP y los archivos para AFPnet y PLAME" {...e.planilla}>
            {e.planilla.propuesta && (
              <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-[12px] text-amber-950">
                <div className="font-semibold">El Agente Documentos leyó {e.planilla.propuesta.total} trabajador(es) de {e.planilla.propuesta.origen}</div>
                {e.planilla.propuesta.nuevos.length > 0 && <div className="mt-1"><b>Nuevos ({e.planilla.propuesta.nuevos.length}):</b> {e.planilla.propuesta.nuevos.slice(0, 8).join(" · ")}{e.planilla.propuesta.nuevos.length > 8 ? " …" : ""}</div>}
                {e.planilla.propuesta.cambios.length > 0 && <div className="mt-1"><b>Con cambios ({e.planilla.propuesta.cambios.length}):</b> {e.planilla.propuesta.cambios.slice(0, 8).join(" · ")}{e.planilla.propuesta.cambios.length > 8 ? " …" : ""}</div>}
                {e.planilla.propuesta.ausentes.length > 0 && <div className="mt-1 text-amber-800">En la planilla pero no en los documentos (no se quitan): {e.planilla.propuesta.ausentes.slice(0, 8).join(", ")}</div>}
                {e.planilla.propuesta.bajas.length > 0 && <div className="mt-1 text-amber-800">De baja en los documentos: {e.planilla.propuesta.bajas.slice(0, 8).join(", ")}</div>}
                {e.planilla.propuesta.porConfirmar > 0 && <div className="mt-1 text-amber-800">{e.planilla.propuesta.porConfirmar} con datos deducidos: quedarán marcados «por confirmar» en Planilla.</div>}
                <div className="mt-2 flex flex-wrap gap-2">
                  <button className={btnVerde} disabled={busy !== ""} onClick={() => accion("usarPropuesta")}>{busy === "usarPropuesta" ? "Actualizando…" : "Actualizar la planilla"}</button>
                  <button className={btn} disabled={busy !== ""} onClick={() => accion("descartarPropuesta")}>Descartar</button>
                </div>
              </div>
            )}
            {e.planilla.plame && (
              <div className="mb-2 rounded-lg bg-slate-50 px-3 py-1.5 text-[12px] text-slate-700">
                Último PLAME presentado: <b>{mesDe(e.planilla.plame.periodo)}</b> · N° de orden {e.planilla.plame.orden} · {e.planilla.plame.trabajadores ?? "?"} trabajador(es){e.planilla.plame.cuarta ? `, ${e.planilla.plame.cuarta} de 4ta` : ""} · {e.planilla.plame.tributos.filter((t) => t.monto > 0).map((t) => `${t.nombre} ${soles(t.monto)}`).join(" · ") || "sin deuda"}
                {e.planilla.plame.trabajadores != null && e.planilla.trabajadores > 0 && e.planilla.plame.trabajadores !== e.planilla.trabajadores && <span className="font-semibold text-amber-700"> · la planilla guardada tiene {e.planilla.trabajadores}</span>}
              </div>
            )}
            {e.planilla.porConfirmar > 0 && <div className="mb-2 rounded-lg bg-amber-50 px-3 py-1.5 text-[12px] font-medium text-amber-900">{e.planilla.porConfirmar} trabajador(es) con datos por confirmar: ábrelos en Planilla.</div>}
            {e.planilla.vence && e.planilla.afp > 0 && (
              <div className={`rounded-lg px-3 py-1.5 text-[12px] font-medium ${e.planilla.vence.estado === "en-plazo" ? "bg-emerald-50 text-emerald-800" : e.planilla.vence.estado === "urgente" ? "bg-amber-50 text-amber-900" : "bg-red-50 text-red-700"}`}>
                AFPnet · devengue {nombrePeriodo(e.planilla.devengue)}: {fraseVence(e.planilla.vence)}
              </div>
            )}
            {e.planilla.porAfp.length > 0 && (
              <table className="mt-2 w-full text-[12px]">
                <tbody className="divide-y divide-slate-100">
                  {e.planilla.porAfp.map((a) => <tr key={a.afp}><td className="py-1 text-slate-600">{a.afp} · {a.afiliados} afiliado(s)</td><td className="py-1 text-right font-semibold tabular-nums">{soles(a.total)}</td></tr>)}
                  <tr><td className="py-1 text-slate-600">ONP (PLAME)</td><td className="py-1 text-right font-semibold tabular-nums">{soles(e.planilla.onpAporte)}</td></tr>
                  <tr><td className="py-1 text-slate-600">EsSalud (PLAME)</td><td className="py-1 text-right font-semibold tabular-nums">{soles(e.planilla.essalud)}</td></tr>
                  <tr><td className="py-1 font-semibold text-slate-700">Costo total de la planilla</td><td className="py-1 text-right font-bold tabular-nums">{soles(e.planilla.costo)}</td></tr>
                </tbody>
              </table>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <Link className={btnVerde} href={`/herramientas/planilla?cliente=${id}`}>{e.planilla.trabajadores ? "Abrir planilla (agregar trabajador, horas)" : "Registrar la planilla"}</Link>
              <button className={btn} disabled={busy !== "" || !e.planilla.trabajadores} onClick={() => planilla("excel")}>{busy === "excel" ? "Generando…" : "⬇ Planilla en Excel"}</button>
              <button className={btn} disabled={busy !== "" || !e.planilla.afp} onClick={() => planilla("afpnet")}>{busy === "afpnet" ? "Generando…" : "⬇ Archivo para AFPnet"}</button>
            </div>
            <div className="mt-3 rounded-lg border border-slate-200 p-3">
              <div className="text-[12px] font-semibold text-slate-700">Recibos por honorarios de {mesDe(periodo)} → PLAME</div>
              <div className="text-[11px] text-slate-500">{e.rh ? `${e.rh.recibos} recibo(s) extraídos por el agente el ${fecha(e.rh.at)}.` : "Aún no extraídos. El agente los saca solo el día 1 del mes siguiente."}</div>
              <div className="mt-2 flex flex-wrap gap-2">
                <button className={btnVerde} disabled={busy !== "" || !e.rh?.recibos} onClick={() => accion("plame")}>{busy === "plame" ? "Generando…" : "⬇ PLAME (.ps4 + .4ta)"}</button>
                <button className={btn} disabled={busy !== "" || !e.autonomia.rh} title={e.autonomia.rh ? "Usa la Clave SOL guardada; tarda 1 a 3 minutos" : "Falta la Clave SOL guardada (vigilancia del buzón)"} onClick={() => accion("ejecutar", { que: "rh" })}>{busy === "ejecutar-rh" ? "Extrayendo de SUNAT…" : "Extraer ahora"}</button>
                <Link className={btn} href="/herramientas/honorarios">Hacerlo a mano</Link>
              </div>
            </div>
          </Agente>

          {/* 3 · Proyección */}
          <Agente n={3} nombre="Agente Proyección tributaria" que={`Cada día 25 extrae el SIRE, proyecta el IGV y la renta de ${mesDe(periodo)} y dice cómo pagar`} {...e.proyeccion}>
            <div className="flex flex-wrap items-center gap-2 text-[12px]">
              <span className={chip(Boolean(e.proyeccion.fuentes.resumen))}>{e.proyeccion.fuentes.resumen ? "✓" : "✗"} SIRE del mes</span>
              <span className={chip(Boolean(e.proyeccion.fuentes.detalleVentas))}>{e.proyeccion.fuentes.detalleVentas ? "✓" : "✗"} Detalle ventas</span>
              <span className={chip(Boolean(e.proyeccion.fuentes.detalleCompras))}>{e.proyeccion.fuentes.detalleCompras ? "✓" : "✗"} Detalle compras</span>
              <span className={chip(Boolean(e.proyeccion.creditos))}>{e.proyeccion.creditos ? "✓" : "✗"} PDT 621 de {mesDe(ant)}</span>
            </div>
            {e.proyeccion.resultado && (
              <div className="mt-3 grid grid-cols-3 gap-2 text-center">
                {[["IGV a pagar", e.proyeccion.resultado.igvAPagar], ["Renta a pagar", e.proyeccion.resultado.rentaAPagar], ["Total", e.proyeccion.resultado.totalAPagar]].map(([k, v]) => (
                  <div key={k as string} className="rounded-lg bg-slate-50 px-2 py-2"><div className="text-[10px] uppercase tracking-wide text-slate-500">{k}</div><div className="text-sm font-bold tabular-nums text-slate-800">{soles(v as number)}</div></div>
                ))}
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="text-[11px] text-slate-600">Saldo en el Banco de la Nación (detracciones) S/<br />
                <input className="mt-0.5 w-36 rounded-lg border border-slate-300 px-2 py-1.5 text-right text-sm tabular-nums" type="number" step="0.01" min="0" placeholder="sin informar" value={saldo} onChange={(x) => setSaldo(x.target.value)} />
              </label>
              <button className={btn} disabled={busy !== "" || saldo === String(e.proyeccion.saldoBn ?? "")} onClick={() => accion("saldoBn", { monto: saldo === "" ? null : Number(saldo) })}>{busy === "saldoBn" ? "Guardando…" : "Guardar saldo"}</button>
              {e.proyeccion.creditos?.hay && !e.proyeccion.creditosAplicados && (
                <button className={btnVerde} disabled={busy !== ""} onClick={() => accion("aplicarCreditos")} title={e.proyeccion.creditos.detalle.join(" · ")}>{busy === "aplicarCreditos" ? "Aplicando…" : `Usar los créditos del PDT 621 de ${mesDe(ant)}`}</button>
              )}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {e.autonomia.sire
                ? <button className={btnVerde} disabled={busy !== ""} onClick={() => accion("ejecutar", { que: "sire" })}>{busy === "ejecutar-sire" ? "Extrayendo de SUNAT…" : e.proyeccion.fuentes.resumen ? "Actualizar el SIRE ahora" : "Extraer el SIRE ahora"}</button>
                : !e.proyeccion.fuentes.resumen && <Link className={btnVerde} href={`/clientes/${id}`}>Extraer el SIRE del mes</Link>}
              {!e.proyeccion.fuentes.detalleVentas && <Link className={btn} href={`/herramientas/detalle-sire?cliente=${id}&tab=ventas&periodo=${periodo}`}>Detalle de ventas</Link>}
              {!e.proyeccion.fuentes.detalleCompras && <Link className={btn} href={`/herramientas/detalle-sire?cliente=${id}&tab=compras&periodo=${periodo}`}>Detalle de compras</Link>}
              <Link className={btn} href={`/herramientas/proyeccion?cliente=${id}&periodo=${periodo}`}>Proyección completa (informe PDF)</Link>
            </div>
          </Agente>

          {/* 4 · PDT 621 */}
          <Agente n={4} nombre="Agente PDT 621" que="Al cerrar el mes (día 1) entrega en Excel lo que va en el formulario y cuánto se pagará" {...e.pdt}>
            {e.pdt.filas.length > 0 && (
              <div className="sin-barra max-h-56 overflow-auto rounded-lg border border-slate-200">
                <table className="w-full text-[12px]">
                  <tbody className="divide-y divide-slate-100">
                    {e.pdt.filas.map((f) => (
                      <tr key={f.casilla + f.concepto} className={f.seccion === "Total" || f.casilla === "189" || f.casilla === "307" ? "bg-emerald-50 font-semibold" : ""}>
                        <td className="whitespace-nowrap px-2 py-1 font-mono text-[11px] text-slate-400">{f.casilla}</td>
                        <td className="px-2 py-1 text-slate-700">{f.concepto}{f.nota ? <span className="text-slate-400"> · {f.nota}</span> : null}</td>
                        <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums">{f.casilla.startsWith("380") ? `${f.monto}%` : soles(f.monto)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <button className={btnVerde} disabled={busy !== "" || !e.pdt.filas.length} onClick={() => accion("pdt621")}>{busy === "pdt621" ? "Generando…" : "⬇ Borrador del PDT 621 en Excel"}</button>
            </div>
            {e.pdt.nps.length > 0 && (
              <div className="mt-3 space-y-1">
                {e.pdt.nps.map((n) => (
                  <div key={n.nps} className={`rounded-lg px-3 py-1.5 text-[12px] ${n.vencido ? "bg-slate-100 text-slate-600" : "bg-amber-50 text-amber-900"}`}>
                    <b>NPS {n.nps}</b> · {soles(n.total)} ({n.tributos.map((t) => `${t.nombre} ${soles(t.monto)}`).join(" + ")}) · {n.vencido ? "su vigencia terminó el" : "pagar hasta el"} <b>{fecha(n.hasta)}</b>{n.vencido ? " (si no se pagó, hay que generar otro)" : ""}
                  </div>
                ))}
              </div>
            )}
            <p className="mt-2 text-[11px] text-slate-400">Borrador para llenar el formulario: verifica cada casilla antes de presentar.</p>
          </Agente>

          {e.auto.length > 0 && (
            <section className="card p-4 xl:col-span-2">
              <h3 className="text-sm font-semibold text-slate-800">Lo que hicieron solos los agentes · {mesDe(periodo)}</h3>
              <ul className="mt-1 space-y-0.5 text-[12px]">
                {e.auto.map((a) => (
                  <li key={a.clave} className={a.reg.ok ? "text-slate-600" : "text-amber-800"}>
                    <span className="text-slate-400">{fecha(a.reg.at)}</span> · {a.reg.ok ? "✓" : "⚠"} <b>{a.paso === "sire" ? "SIRE" : "Honorarios"}</b> ({a.fase === "proyeccion" ? "día 25" : a.fase === "cierre" ? "cierre de mes" : "a pedido"}): {a.reg.nota}
                    {!a.reg.ok && !a.reg.definitivo && a.reg.intentos < 3 ? ` Reintentará la próxima noche (${a.reg.intentos}/3).` : ""}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* 5 · Documentos */}
          <div className="xl:col-span-2">
            <Agente n={5} nombre="Agente Documentos" que="Recibe cualquier archivo de la empresa (PDF, Excel, Word, texto o ZIP); reconoce qué es cada uno y alimenta a los demás agentes" {...e.documentos}>
              <div className="flex flex-wrap items-center gap-3">
                <label className={`${btnVerde} cursor-pointer ${busy ? "pointer-events-none opacity-50" : ""}`}>
                  {busy === "subir" ? "Leyendo documentos…" : "⬆ Entregar documentos o un ZIP"}
                  <input ref={inputRef} type="file" multiple className="hidden" onChange={(x) => subir(x.target.files)} />
                </label>
                <span className="text-[11px] text-slate-500">
                  <b>Cualquier archivo de {e.empresa.razonSocial}</b>: PDF, Excel, Word, texto o un <b>ZIP con carpetas</b>. Se reconoce por su contenido —PDT 621 y sus constancias, NPS, SIRE (registros y
                  constancias), PLAME, T-Registro, AFPnet, planillas, honorarios, DJ anual— y se reparte: SIRE y saldos a favor → proyección y PDT 621 · trabajadores → planilla · recibos → PLAME. Lo que no se sabe leer queda registrado.
                </span>
              </div>
              {notaSire && <div className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-[12px] font-medium text-emerald-900">📊 {notaSire}</div>}
              {notaPlanilla && <div className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-[12px] font-medium text-emerald-900">👥 {notaPlanilla}</div>}
              {subida.length > 0 && (
                <ul className="sin-barra mt-2 max-h-56 space-y-0.5 overflow-auto text-[12px]">{subida.map((s, i) => <li key={i} className={s.ok ? "text-emerald-700" : "text-red-600"}>{s.ok ? "✓" : "✗"} <b>{s.archivo}</b>: {s.mensaje}</li>)}</ul>
              )}
              <div className="mt-3 flex flex-wrap gap-1.5 text-[11px]">
                <span className="text-slate-500">PDT 621 recibidos:</span>
                {e.documentos.mensuales.length ? e.documentos.mensuales.slice(0, 14).map((p) => <span key={p} className={chip(true)}>{mesDe(p)}</span>) : <span className="text-slate-400">ninguno</span>}
                <span className="ml-3 text-slate-500">DJ anuales:</span>
                {e.documentos.anuales.length ? e.documentos.anuales.map((a) => <span key={a} className={chip(true)}>{a}</span>) : <span className="text-slate-400">ninguna</span>}
              </div>
              {e.documentos.lista.length > 0 && (
                <div className="sin-barra mt-3 max-h-64 overflow-auto rounded-lg border border-slate-200">
                  <table className="min-w-full text-[12px]">
                    <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                      <tr><th className="px-2 py-1.5 text-left">Recibido</th><th className="px-2 py-1.5 text-left">Documento</th><th className="px-2 py-1.5 text-left">Tipo</th><th className="px-2 py-1.5 text-left">Periodo</th><th className="px-2 py-1.5 text-left">Qué se leyó · a quién alimenta</th><th></th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {e.documentos.lista.map((d) => (
                        <tr key={d.id}>
                          <td className="whitespace-nowrap px-2 py-1 text-slate-500">{fecha(d.at)}</td>
                          <td className="max-w-[220px] truncate px-2 py-1 font-medium text-slate-700" title={d.nombre}>{d.nombre}</td>
                          <td className="whitespace-nowrap px-2 py-1">{TIPO_DOC_LABEL[d.tipo]}</td>
                          <td className="whitespace-nowrap px-2 py-1">{d.periodo ? (d.periodo.length === 6 ? mesDe(d.periodo) : d.periodo) : "—"}</td>
                          <td className="px-2 py-1 text-slate-600">{d.nota ?? ""}</td>
                          <td className="px-2 py-1 text-right"><button className="text-slate-400 hover:text-red-600" title="Quitar de la bandeja" disabled={busy !== ""} onClick={() => accion("quitarDoc", { docId: d.id })}>✕</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Agente>
          </div>
        </div>
      )}
    </div>
  );
}
