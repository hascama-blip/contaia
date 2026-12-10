"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AFPS, EXCEPCIONES, REGIMENES, TIPOS_DOC, TIPOS_TRABAJO, calcularPlanilla, fechaCorta, fraseVence, nombrePeriodo, tasasIguales, trabajadorVacio,
  type Regimen, type Tasas, type Trabajador, type VenceAfp,
} from "@/lib/planilla";
import PlamePanel from "./PlamePanel";

interface ClienteMin { id: string; razonSocial: string; ruc: string }
interface Contexto {
  tasas: Tasas; tasasSugeridas: Tasas; tasasPropias: boolean; verificadas: boolean; notaTasas: string;
  vence: VenceAfp | null; vencePlame: { fecha: string; oficial: boolean } | null; hoy: string;
}

const soles = (n: number) => Number(n || 0).toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Mes anterior a hoy en Lima (el devengue que toca declarar), "AAAA-MM". */
function mesPorDeclarar(): string {
  const hoy = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima", year: "numeric", month: "2-digit" }).format(new Date());
  const [y, m] = hoy.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}
const nuevoId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function bajar(res: Response, porDefecto: string) {
  const blob = await res.blob();
  const nombre = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? porDefecto;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = nombre;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}

const COLOR_VENCE: Record<string, string> = {
  "en-plazo": "border-emerald-200 bg-emerald-50 text-emerald-800",
  urgente: "border-amber-300 bg-amber-50 text-amber-900",
  "vence-hoy": "border-red-300 bg-red-50 text-red-800",
  vencido: "border-red-300 bg-red-50 text-red-800",
};

// Utilitario "Planilla · AFP / ONP": calcula los descuentos como el Excel del
// estudio (en vivo, sin consultar SUNAT ni AFPnet), guarda los trabajadores por
// empresa y entrega la planilla en Excel y el archivo de carga masiva de AFPnet.
// 2.ª pestaña: honorarios → archivos .ps4 / .4ta para el PDT PLAME.
export default function PlanillaPanel({ clientes, inicialId }: { clientes: ClienteMin[]; inicialId?: string }) {
  const [tab, setTab] = useState<"planilla" | "plame">("planilla");
  const [id, setId] = useState(inicialId ?? "");
  const [otra, setOtra] = useState({ razonSocial: "", ruc: "" });
  const [mes, setMes] = useState(mesPorDeclarar());
  const periodo = mes.replace("-", "");
  const sel = clientes.find((c) => c.id === id) ?? null;
  const ruc = sel?.ruc ?? otra.ruc.replace(/\D/g, "");
  const razonSocial = sel?.razonSocial ?? otra.razonSocial;

  const [trab, setTrab] = useState<Trabajador[]>([]);
  const [ctx, setCtx] = useState<Contexto | null>(null);
  const [tasas, setTasas] = useState<Tasas | null>(null);
  const [aviso, setAviso] = useState(false);
  const [sucio, setSucio] = useState(false);
  const [guardadoAt, setGuardadoAt] = useState<string | null>(null);
  const [abiertos, setAbiertos] = useState<Set<string>>(new Set());
  const [cargando, setCargando] = useState(false);
  const [busy, setBusy] = useState<"" | "guardar" | "excel" | "afpnet" | "subir">("");
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Al cambiar de empresa se carga SU planilla; al cambiar solo el devengue se
  // conservan los trabajadores en pantalla y se actualizan tasas y vencimientos.
  const cargar = useCallback(async (deEmpresa: boolean) => {
    if (!/^\d{6}$/.test(periodo)) return;
    setCargando(true); setError(null);
    try {
      const q = new URLSearchParams({ periodo, ...(id ? { cliente: id } : { ruc: otra.ruc.replace(/\D/g, "") }) });
      const res = await fetch(`/api/planilla?${q}`, { cache: "no-store" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "No se pudo cargar.");
      setCtx(j); setTasas(j.tasas);
      if (deEmpresa) { setTrab(j.trabajadores ?? []); setAviso(j.avisoAfp === true); setGuardadoAt(j.guardadoAt ?? null); setSucio(false); setAbiertos(new Set()); setMsg(null); }
    } catch (e) { setError(e instanceof Error ? e.message : "Error de red."); }
    finally { setCargando(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, periodo]);
  const idPrevio = useRef<string | null>(null);
  useEffect(() => { const deEmpresa = idPrevio.current !== id; idPrevio.current = id; void cargar(deEmpresa); }, [cargar, id]);

  const r = useMemo(() => (tasas ? calcularPlanilla(trab, tasas) : null), [trab, tasas]);
  const editar = (tid: string, cambio: Partial<Trabajador>) => { setTrab((prev) => prev.map((t) => (t.id === tid ? { ...t, ...cambio } : t))); setSucio(true); };
  const agregar = () => { const nuevo = trabajadorVacio(nuevoId()); setTrab((prev) => [...prev, nuevo]); setAbiertos((prev) => new Set(prev).add(nuevo.id)); setSucio(true); };
  const quitar = (tid: string) => { setTrab((prev) => prev.filter((t) => t.id !== tid)); setSucio(true); };
  const alternar = (tid: string) => setAbiertos((prev) => { const s = new Set(prev); if (s.has(tid)) s.delete(tid); else s.add(tid); return s; });
  const editarTasa = (reg: Regimen, k: "aporte" | "prima" | "flujo" | "mixta", pct: string) => {
    setTasas((t) => (t ? { ...t, regimenes: { ...t.regimenes, [reg]: { ...t.regimenes[reg], [k]: Math.max(0, Number(pct) || 0) / 100 } } } : t)); setSucio(true);
  };
  const tasasCambiadas = Boolean(tasas && ctx && !tasasIguales(tasas, ctx.tasasSugeridas));

  const cuerpo = (accion: string) => JSON.stringify({ accion, cliente: id || undefined, periodo, trabajadores: trab, tasas, avisoAfp: aviso, razonSocial, ruc });

  async function guardar(avisoNuevo = aviso) {
    if (!id) { setError("Elige una empresa de tu lista para guardar su planilla."); return; }
    setBusy("guardar"); setError(null); setMsg(null);
    try {
      const res = await fetch("/api/planilla", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...JSON.parse(cuerpo("guardar")), avisoAfp: avisoNuevo }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "No se pudo guardar.");
      setCtx(j); setGuardadoAt(j.guardadoAt ?? null); setSucio(false); setMsg("✅ Planilla guardada.");
    } catch (e) { setError(e instanceof Error ? e.message : "Error de red."); }
    finally { setBusy(""); }
  }

  async function descargar(accion: "excel" | "afpnet") {
    setBusy(accion); setError(null); setMsg(null);
    try {
      const res = await fetch("/api/planilla", { method: "POST", headers: { "Content-Type": "application/json" }, body: cuerpo(accion) });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || "No se pudo generar el archivo."); }
      await bajar(res, accion === "afpnet" ? "AFPnet.xlsx" : "Planilla.xlsx");
    } catch (e) { setError(e instanceof Error ? e.message : "Error de red."); }
    finally { setBusy(""); }
  }

  async function subir(f: File | undefined) {
    if (!f) return;
    if (trab.length && !window.confirm("Los trabajadores del Excel reemplazarán a los que están en pantalla. ¿Continuar?")) { if (inputRef.current) inputRef.current.value = ""; return; }
    setBusy("subir"); setError(null); setMsg(null);
    try {
      const fd = new FormData(); fd.append("archivo", f);
      const res = await fetch("/api/planilla", { method: "POST", body: fd });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "No se pudo leer el Excel.");
      setTrab(j.trabajadores ?? []); setSucio(true);
      setMsg(`✅ ${j.trabajadores.length} trabajador(es) leídos de la hoja «${j.hoja}». Revisa y pulsa Guardar.${j.avisos?.length ? " ⚠ " + j.avisos.join(" ") : ""}`);
    } catch (e) { setError(e instanceof Error ? e.message : "Error de red."); }
    finally { setBusy(""); if (inputRef.current) inputRef.current.value = ""; }
  }

  const celda = "rounded border border-slate-200 px-1.5 py-1 text-[12px] outline-none focus:border-brand-500";
  const numero = "w-20 text-right tabular-nums";
  const v = ctx?.vence ?? null;

  return (
    <div className="space-y-4">
      <div className="card p-5">
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-[260px] flex-1">
            <label className="label">Empresa</label>
            <select className="input" value={id} onChange={(e) => { if (sucio && !window.confirm("Hay cambios sin guardar en esta planilla. ¿Cambiar de empresa igual?")) return; setId(e.target.value); }}>
              <option value="">— Otra empresa (sin guardar) —</option>
              {clientes.map((c) => <option key={c.id} value={c.id}>{c.razonSocial} · {c.ruc}</option>)}
            </select>
          </div>
          {!sel && (
            <>
              <div className="min-w-[200px] flex-1"><label className="label">Razón social</label><input className="input" value={otra.razonSocial} onChange={(e) => setOtra((o) => ({ ...o, razonSocial: e.target.value }))} /></div>
              <div><label className="label">RUC</label><input className="input w-36" inputMode="numeric" maxLength={11} value={otra.ruc} onChange={(e) => setOtra((o) => ({ ...o, ruc: e.target.value.replace(/\D/g, "") }))} onBlur={() => void cargar(false)} /></div>
            </>
          )}
          <div>
            <label className="label">Devengue (mes de la planilla)</label>
            <input type="month" className="input w-44" value={mes} onChange={(e) => setMes(e.target.value)} />
          </div>
        </div>

        {v && (
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <div className={`rounded-lg border px-3 py-2 text-sm ${COLOR_VENCE[v.estado]}`}>
              <div className="text-[11px] font-semibold uppercase tracking-wide opacity-80">AFPnet · devengue {nombrePeriodo(periodo)}</div>
              <div className="font-semibold">{v.estado === "vencido" ? "⛔" : v.estado === "en-plazo" ? "🗓️" : "⚠️"} La declaración y el pago {fraseVence(v)}</div>
              <div className="text-[11px] opacity-80">{v.oficial ? "Cronograma de las AFP para empleadores." : "Fecha referencial: 5.º día útil del mes siguiente (verifique feriados)."}{v.estado === "vencido" ? " Fuera de plazo AFPnet cobra intereses moratorios." : ""}</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">PLAME · ONP y EsSalud</div>
              {ctx?.vencePlame
                ? <><div className="font-semibold">Vence el {fechaCorta(ctx.vencePlame.fecha)}{ctx.vencePlame.oficial ? "" : " (referencial)"}</div><div className="text-[11px] text-slate-500">Cronograma SUNAT por el último dígito del RUC ({ruc.slice(-1)}).</div></>
                : <div className="text-slate-500">Indica el RUC para ver el vencimiento según su último dígito.</div>}
            </div>
          </div>
        )}

        <div className="mt-4 flex gap-1 border-b border-slate-200">
          {([["planilla", "Planilla · AFP / ONP / EsSalud"], ["plame", "Honorarios · PLAME (.ps4 y .4ta)"]] as const).map(([k, t]) => (
            <button key={k} onClick={() => setTab(k)} className={`-mb-px rounded-t-lg border px-4 py-2 text-sm font-medium ${tab === k ? "border-slate-200 border-b-white bg-white text-brand-700" : "border-transparent text-slate-500 hover:text-slate-700"}`}>{t}</button>
          ))}
        </div>
      </div>

      {tab === "plame" && <PlamePanel key={id || "otra"} ruc={ruc} razonSocial={razonSocial} />}

      {tab === "planilla" && (
        <>
          <div className="card p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-semibold text-slate-800">Trabajadores ({trab.length}){cargando ? " · cargando…" : ""}</h3>
                <p className="text-[11px] text-slate-500">
                  {sel ? (guardadoAt ? `Guardada el ${fechaCorta(guardadoAt.slice(0, 10))}.` : "Aún no hay planilla guardada de esta empresa.") : "Sin empresa elegida: se calcula y se descarga, pero no se guarda."}
                  {sucio && <span className="ml-1 font-semibold text-amber-700">Hay cambios sin guardar.</span>}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button className="btn-ghost" onClick={agregar}>＋ Trabajador</button>
                <label className={`btn-ghost cursor-pointer ${busy ? "pointer-events-none opacity-50" : ""}`}>
                  {busy === "subir" ? "Leyendo…" : "⬆ Subir Excel de planilla"}
                  <input ref={inputRef} type="file" accept=".xlsx" className="hidden" onChange={(e) => subir(e.target.files?.[0])} />
                </label>
                {sel && <button className="btn-primary" onClick={() => guardar()} disabled={busy !== ""}>{busy === "guardar" ? "Guardando…" : "Guardar"}</button>}
                <button className="btn-accent" onClick={() => descargar("excel")} disabled={busy !== "" || !trab.length}>{busy === "excel" ? "Generando…" : "⬇ Planilla en Excel"}</button>
                <button className="btn-accent" onClick={() => descargar("afpnet")} disabled={busy !== "" || !r?.afpnet.length} title="Excel de 17 columnas sin encabezado, solo afiliados a AFP: es el archivo que se sube en AFPnet (Declarar aportes → carga de archivo).">{busy === "afpnet" ? "Generando…" : "⬇ Archivo para AFPnet"}</button>
              </div>
            </div>
            {error && <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</div>}
            {msg && <div className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{msg}</div>}

            {sel && (
              <label className="mt-3 flex items-start gap-2 text-sm text-slate-700">
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={aviso} disabled={busy !== ""} onChange={(e) => { setAviso(e.target.checked); void guardar(e.target.checked); }} />
                <span>Avisarme el <b>vencimiento de AFPnet</b> de esta empresa por Telegram / correo (3 días antes, 1 día antes y el mismo día). <Link href="/alertas" className="text-brand-600 hover:underline">Configurar alertas</Link></span>
              </label>
            )}

            {!trab.length ? (
              <div className="mt-4 rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
                Agrega los trabajadores con <b>＋ Trabajador</b> o sube el Excel de planilla (hoja «Planilla» con Apellido paterno, Nombres, Sueldo básico y Régimen pensionario).
              </div>
            ) : (
              <div className="sin-barra mt-3 overflow-auto rounded-lg border border-slate-200">
                <table className="min-w-full text-[12px]">
                  <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-2 py-1.5 text-left">N°</th>
                      <th className="px-2 py-1.5 text-left">Trabajador</th>
                      <th className="px-2 py-1.5 text-right">Sueldo</th>
                      <th className="px-1 py-1.5" title="Asignación familiar (10 % de la RMV)">A. fam.</th>
                      <th className="px-2 py-1.5 text-right" title="Otros ingresos afectos del mes: bonos, comisiones…">Otros</th>
                      <th className="px-2 py-1.5 text-left">Régimen</th>
                      <th className="px-2 py-1.5 text-left">Comisión</th>
                      <th className="px-2 py-1.5 text-right">Ingresos</th>
                      <th className="px-2 py-1.5 text-right" title="Aporte al fondo + prima de seguro + comisión">Descuento</th>
                      <th className="px-2 py-1.5 text-right">Neto</th>
                      <th className="px-2 py-1.5 text-right">EsSalud</th>
                      <th className="px-2 py-1.5"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {r?.filas.map(({ t, c, observaciones }, i) => {
                      const afp = t.regimen !== "ONP";
                      const abierto = abiertos.has(t.id);
                      return [
                        <tr key={t.id} className="align-top">
                          <td className="px-2 py-1.5 text-slate-400">{i + 1}</td>
                          <td className="max-w-[13rem] px-2 py-1.5">
                            <button className="block w-full truncate text-left font-medium text-slate-800 hover:text-brand-700" title="Editar datos del trabajador" onClick={() => alternar(t.id)}>
                              {[t.apPaterno, t.apMaterno].filter(Boolean).join(" ") || <span className="font-normal italic text-slate-400">(sin nombre: completar)</span>}{t.nombres ? `, ${t.nombres}` : ""}
                            </button>
                            <div className="truncate text-[10px] text-slate-400">{t.numDoc ? `${TIPOS_DOC.find((d) => d.codigo === t.tipoDoc)?.nombre ?? "Doc."} ${t.numDoc}` : "sin documento"}{afp && t.cuspp ? ` · CUSPP ${t.cuspp}` : ""}</div>
                          </td>
                          <td className="px-1 py-1 text-right"><input className={`${celda} ${numero}`} type="number" step="0.01" min="0" value={t.sueldo || ""} onChange={(e) => editar(t.id, { sueldo: Math.max(0, Number(e.target.value) || 0) })} /></td>
                          <td className="px-2 py-1.5 text-center"><input type="checkbox" checked={t.asigFamiliar} onChange={(e) => editar(t.id, { asigFamiliar: e.target.checked })} /></td>
                          <td className="px-1 py-1 text-right"><input className={`${celda} ${numero}`} type="number" step="0.01" min="0" value={t.otros || ""} onChange={(e) => editar(t.id, { otros: Math.max(0, Number(e.target.value) || 0) })} /></td>
                          <td className="px-1 py-1">
                            <select className={celda} value={t.regimen} onChange={(e) => editar(t.id, { regimen: e.target.value as Regimen, porConfirmar: undefined })}>{REGIMENES.map((x) => <option key={x}>{x}</option>)}</select>
                          </td>
                          <td className="px-1 py-1">
                            {afp
                              ? <select className={celda} value={t.comision} onChange={(e) => editar(t.id, { comision: e.target.value === "Mixta" ? "Mixta" : "Flujo", porConfirmar: undefined })}><option>Flujo</option><option>Mixta</option></select>
                              : <span className="px-1 text-slate-300">—</span>}
                          </td>
                          <td className="px-2 py-1.5 text-right font-medium tabular-nums">{soles(c.ingresos)}</td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-red-700">
                            {soles(c.descuento)}
                            <div className="text-[10px] font-normal text-slate-400">{afp ? `${soles(c.aporte)} + ${soles(c.prima)} + ${soles(c.comision)}` : `ONP ${(c.tasaAporte * 100).toFixed(0)} %`}</div>
                          </td>
                          <td className="px-2 py-1.5 text-right font-semibold tabular-nums text-emerald-700">{soles(c.neto)}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{soles(c.essalud)}</td>
                          <td className="whitespace-nowrap py-1.5 pl-1 pr-2 text-right">
                            <button className={`mr-1.5 text-[11px] font-semibold hover:underline ${observaciones.length ? "text-amber-700" : "text-brand-700"}`} title="Datos del trabajador, días trabajados, horas extras y datos para AFPnet" onClick={() => alternar(t.id)}>{abierto ? "▾" : "▸"} Datos{observaciones.length ? " ⚠" : ""}{t.dias < 30 || t.he25 > 0 || t.he35 > 0 ? " •" : ""}</button>
                            <button className="text-slate-400 hover:text-red-600" title="Quitar trabajador" onClick={() => { if (window.confirm(`¿Quitar a ${t.apPaterno || "este trabajador"} de la planilla?`)) quitar(t.id); }}>✕</button>
                          </td>
                        </tr>,
                        abierto && (
                          <tr key={`${t.id}-afp`} className="bg-slate-50/70">
                            <td></td>
                            <td colSpan={11} className="px-2 py-2">
                              <div className="mb-2 flex flex-wrap items-end gap-3 text-[11px] text-slate-600">
                                <label>Apellido paterno<br /><input className={`${celda} w-36`} value={t.apPaterno} onChange={(e) => editar(t.id, { apPaterno: e.target.value })} /></label>
                                <label>Apellido materno<br /><input className={`${celda} w-36`} value={t.apMaterno} onChange={(e) => editar(t.id, { apMaterno: e.target.value })} /></label>
                                <label>Nombres<br /><input className={`${celda} w-44`} value={t.nombres} onChange={(e) => editar(t.id, { nombres: e.target.value })} /></label>
                                <label>Tipo de documento<br /><select className={`${celda} max-w-[11rem]`} value={t.tipoDoc} onChange={(e) => editar(t.id, { tipoDoc: Number(e.target.value) })}>{TIPOS_DOC.map((d) => <option key={d.codigo} value={d.codigo}>{d.codigo} · {d.nombre}</option>)}</select></label>
                                <label>N° de documento<br /><input className={`${celda} w-28`} value={t.numDoc} onChange={(e) => editar(t.id, { numDoc: e.target.value.replace(/[^0-9A-Za-z]/g, "") })} /></label>
                              </div>
                              <div className="mb-2 flex flex-wrap items-end gap-3 text-[11px] text-slate-600">
                                <label>Días trabajados (de 30)<br /><input className={`${celda} w-20 text-right`} type="number" step="0.5" min="0" max="30" value={t.dias} onChange={(e) => editar(t.id, { dias: Math.min(30, Math.max(0, e.target.value === "" ? 30 : Number(e.target.value) || 0)) })} /></label>
                                <label>Horas extras 25 %<br /><input className={`${celda} w-20 text-right`} type="number" step="0.5" min="0" value={t.he25 || ""} onChange={(e) => editar(t.id, { he25: Math.max(0, Number(e.target.value) || 0) })} /></label>
                                <label>Horas extras 35 %<br /><input className={`${celda} w-20 text-right`} type="number" step="0.5" min="0" value={t.he35 || ""} onChange={(e) => editar(t.id, { he35: Math.max(0, Number(e.target.value) || 0) })} /></label>
                                <span className="pb-1 text-slate-500">Básico del mes <b className="tabular-nums text-slate-700">S/ {soles(c.basico)}</b>{c.asigFamiliar > 0 && <> · asig. familiar <b className="tabular-nums text-slate-700">S/ {soles(c.asigFamiliar)}</b></>} · horas extras <b className="tabular-nums text-slate-700">S/ {soles(c.horasExtras)}</b> <span className="text-slate-400">(valor hora = (sueldo + asig. familiar) / 240)</span></span>
                              </div>
                              {afp && (
                                <div className="flex flex-wrap items-end gap-3 text-[11px] text-slate-600">
                                  <label>CUSPP<br /><input className={`${celda} w-32 font-mono uppercase`} maxLength={12} value={t.cuspp} onChange={(e) => editar(t.id, { cuspp: e.target.value.toUpperCase().replace(/[^0-9A-Z]/g, "") })} /></label>
                                  <label>Relación laboral vigente<br /><select className={celda} value={t.rlVigente} onChange={(e) => editar(t.id, { rlVigente: e.target.value === "N" ? "N" : "S" })}><option value="S">S · Sí</option><option value="N">N · No</option></select></label>
                                  <label>Inició RL en el mes<br /><select className={celda} value={t.inicioRl} onChange={(e) => editar(t.id, { inicioRl: e.target.value === "S" ? "S" : "N" })}><option value="N">N · No</option><option value="S">S · Sí</option></select></label>
                                  <label>Cesó RL en el mes<br /><select className={celda} value={t.ceseRl} onChange={(e) => editar(t.id, { ceseRl: e.target.value === "S" ? "S" : "N" })}><option value="N">N · No</option><option value="S">S · Sí</option></select></label>
                                  <label>Excepción de aportar<br /><select className={`${celda} max-w-[14rem]`} value={t.excepcion} onChange={(e) => editar(t.id, { excepcion: e.target.value })}>{EXCEPCIONES.map((x) => <option key={x.codigo} value={x.codigo}>{x.nombre}</option>)}</select></label>
                                  <label>Tipo de trabajo<br /><select className={celda} value={t.tipoTrabajo} onChange={(e) => editar(t.id, { tipoTrabajo: e.target.value })}>{TIPOS_TRABAJO.map((x) => <option key={x.codigo} value={x.codigo}>{x.nombre}</option>)}</select></label>
                                </div>
                              )}
                              {observaciones.map((o) => <div key={o} className="mt-1 text-[11px] font-medium text-amber-700">⚠ {o}</div>)}
                              {t.porConfirmar && <button className="mt-1 rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-100" onClick={() => editar(t.id, { porConfirmar: undefined })}>✓ Ya lo revisé, está correcto</button>}
                            </td>
                          </tr>
                        ),
                      ];
                    })}
                  </tbody>
                  {r && (
                    <tfoot className="bg-slate-100 text-[12px] font-bold text-slate-800">
                      <tr>
                        <td></td><td className="px-2 py-2">TOTALES</td>
                        <td className="px-2 py-2 text-right tabular-nums">{soles(r.totales.sueldo)}</td><td></td>
                        <td className="px-2 py-2 text-right tabular-nums">{soles(r.totales.otros)}</td><td colSpan={2}></td>
                        <td className="px-2 py-2 text-right tabular-nums">{soles(r.totales.ingresos)}</td>
                        <td className="px-2 py-2 text-right tabular-nums text-red-700">{soles(r.totales.descuento)}</td>
                        <td className="px-2 py-2 text-right tabular-nums text-emerald-700">{soles(r.totales.neto)}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{soles(r.totales.essalud)}</td><td></td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            )}
          </div>

          {r && trab.length > 0 && (
            <div className="grid gap-4 lg:grid-cols-3">
              <div className="card p-5 lg:col-span-2">
                <h3 className="font-semibold text-slate-800">1 · AFP — una planilla por AFP (se declara y paga en AFPnet)</h3>
                <div className="sin-barra mt-2 overflow-auto">
                  <table className="min-w-full text-[12px]">
                    <thead className="text-[11px] uppercase tracking-wide text-slate-500">
                      <tr><th className="py-1 text-left">Concepto</th>{AFPS.map((a) => <th key={a} className="px-2 py-1 text-right">{a.replace("AFP ", "")}</th>)}<th className="px-2 py-1 text-right">Total AFP</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {([["Afiliados declarados", "afiliados"], ["Remuneración asegurable", "remuneracion"], ["Aporte obligatorio al fondo", "aporte"], ["Prima de seguro", "prima"], ["Comisión AFP", "comision"], ["TOTAL A PAGAR A LA AFP", "total"]] as const).map(([et, k]) => (
                        <tr key={k} className={k === "total" ? "bg-slate-50 font-bold" : ""}>
                          <td className="py-1.5">{et}</td>
                          {[...AFPS.map((a) => r.afp[a][k]), r.afp.total[k]].map((x, j) => <td key={j} className="px-2 py-1.5 text-right tabular-nums">{k === "afiliados" ? x : soles(x)}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-[11px] text-slate-500">Compara este cuadro con la «Planilla de Declaración y Pago de Aportes Previsionales» que muestra AFPnet antes de pagar. No incluye aportes voluntarios, complementarios ni intereses moratorios.</p>
              </div>
              <div className="card space-y-3 p-5 text-sm">
                <div>
                  <h3 className="font-semibold text-slate-800">2 · ONP (PLAME)</h3>
                  <div className="mt-1 flex justify-between"><span className="text-slate-500">Afiliados</span><b>{r.onp.afiliados}</b></div>
                  <div className="flex justify-between"><span className="text-slate-500">Remuneración afecta</span><b className="tabular-nums">S/ {soles(r.onp.remuneracion)}</b></div>
                  <div className="flex justify-between"><span className="text-slate-500">Aporte ONP {((tasas?.regimenes.ONP.aporte ?? 0) * 100).toFixed(0)} %</span><b className="tabular-nums">S/ {soles(r.onp.aporte)}</b></div>
                </div>
                <div className="border-t border-slate-100 pt-3">
                  <h3 className="font-semibold text-slate-800">3 · EsSalud (PLAME)</h3>
                  <div className="mt-1 flex justify-between"><span className="text-slate-500">Trabajadores</span><b>{r.essalud.trabajadores}</b></div>
                  <div className="flex justify-between"><span className="text-slate-500">Aporte {((tasas?.essalud ?? 0) * 100).toFixed(0)} % del empleador</span><b className="tabular-nums">S/ {soles(r.essalud.aporte)}</b></div>
                </div>
                <div className="border-t border-slate-100 pt-3">
                  <h3 className="font-semibold text-slate-800">4 · Totales</h3>
                  <div className="mt-1 flex justify-between"><span className="text-slate-500">Neto a pagar a trabajadores</span><b className="tabular-nums text-emerald-700">S/ {soles(r.totales.neto)}</b></div>
                  <div className="flex justify-between"><span className="text-slate-500">Costo total de la planilla</span><b className="tabular-nums">S/ {soles(r.totales.costo)}</b></div>
                </div>
              </div>
            </div>
          )}

          {r && r.avisos.length > 0 && (
            <div className="card border-amber-200 bg-amber-50 p-4">
              <h3 className="text-sm font-semibold text-amber-900">Por revisar antes de cargar ({r.avisos.length})</h3>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[12px] text-amber-900">{r.avisos.slice(0, 30).map((a) => <li key={a}>{a}</li>)}</ul>
            </div>
          )}

          {tasas && ctx && (
            <details className="card p-5" open={!ctx.verificadas}>
              <summary className="cursor-pointer font-semibold text-slate-800">
                Tasas del devengue {nombrePeriodo(periodo)}
                {tasasCambiadas ? <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">corregidas a mano</span>
                  : !ctx.verificadas ? <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">referenciales: verificar en la SBS</span>
                  : <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">vigentes</span>}
              </summary>
              <p className="mt-2 text-[12px] text-slate-500">{ctx.notaTasas} Los valores se pueden corregir; se guardan con la planilla de la empresa para este devengue.</p>
              <div className="sin-barra mt-2 overflow-auto">
                <table className="text-[12px]">
                  <thead className="text-[11px] uppercase tracking-wide text-slate-500">
                    <tr><th className="py-1 pr-4 text-left">Régimen</th><th className="px-2 text-right">Aporte %</th><th className="px-2 text-right">Prima de seguro %</th><th className="px-2 text-right">Comisión flujo %</th><th className="px-2 text-right">Mixta (sobre flujo) %</th></tr>
                  </thead>
                  <tbody>
                    {REGIMENES.map((reg) => (
                      <tr key={reg}>
                        <td className="py-1 pr-4 font-medium text-slate-700">{reg}</td>
                        {(["aporte", "prima", "flujo", "mixta"] as const).map((k) => (
                          <td key={k} className="px-2 py-0.5 text-right">
                            {reg === "ONP" && k !== "aporte" ? <span className="text-slate-300">—</span>
                              : <input className={`${celda} w-20 text-right tabular-nums`} type="number" step="0.01" min="0" max="50" value={Number((tasas.regimenes[reg][k] * 100).toFixed(4))} onChange={(e) => editarTasa(reg, k, e.target.value)} />}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="mt-3 flex flex-wrap items-end gap-4 text-[12px] text-slate-600">
                <label>RMA (tope de la prima) S/<br /><input className={`${celda} w-28 text-right`} type="number" step="0.01" min="0" value={tasas.rma} onChange={(e) => { setTasas({ ...tasas, rma: Math.max(0, Number(e.target.value) || 0) }); setSucio(true); }} /></label>
                <label>RMV S/ (asig. familiar = 10 %)<br /><input className={`${celda} w-28 text-right`} type="number" step="0.01" min="0" value={tasas.rmv} onChange={(e) => { setTasas({ ...tasas, rmv: Math.max(0, Number(e.target.value) || 0) }); setSucio(true); }} /></label>
                <label>EsSalud %<br /><input className={`${celda} w-20 text-right`} type="number" step="0.01" min="0" max="50" value={Number((tasas.essalud * 100).toFixed(4))} onChange={(e) => { setTasas({ ...tasas, essalud: Math.max(0, Number(e.target.value) || 0) / 100 }); setSucio(true); }} /></label>
                <label className="flex items-center gap-2 pb-1"><input type="checkbox" checked={tasas.essaludBaseMinima} onChange={(e) => { setTasas({ ...tasas, essaludBaseMinima: e.target.checked }); setSucio(true); }} /> EsSalud con base mínima RMV (si gana menos que la RMV)</label>
                {tasasCambiadas && <button className="btn-ghost" onClick={() => { setTasas(ctx.tasasSugeridas); setSucio(true); }}>Restaurar tasas sugeridas</button>}
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}
