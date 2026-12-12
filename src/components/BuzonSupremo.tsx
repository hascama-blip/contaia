"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface Cuenta { id: string; nombre: string; email: string; anual: boolean; empresas: number; vigiladas: number; ultimoChequeo: string | null; proximoVence: string | null; conError: number }
interface Revision {
  cuentaId: string; cuenta: string; enCurso: boolean; iniciadaAt: string; terminadaAt?: string; total: number; hechas: number; actual?: string;
  empresas: { razonSocial: string; ruc: string; resultado: string }[]; resumen?: string;
}
const fmt = (iso?: string | null) => { if (!iso) return "—"; try { return new Date(iso).toLocaleString("es-PE", { dateStyle: "short", timeStyle: "short" }); } catch { return iso; } };
interface Carga { activadas: number; actualizadas: number; creadas: number; errores: number; vence: string; avisos: string[]; filas: { fila: number; ruc: string; razonSocial: string; ok: boolean; resultado: string }[] }
const dia = (iso?: string | null) => { if (!iso) return "—"; try { return new Date(iso).toLocaleDateString("es-PE", { timeZone: "America/Lima" }); } catch { return iso; } };

// Panel del supremo: lanza AHORA la revisión automática del buzón de una cuenta (todas sus empresas
// vigiladas) y decide qué cuentas guardan la Clave SOL todo el año en vez de 30 días.
export default function BuzonSupremo() {
  const [cuentas, setCuentas] = useState<Cuenta[] | null>(null);
  const [rev, setRev] = useState<Revision | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [buscar, setBuscar] = useState("");
  // Carga masiva de claves (Excel) para una cuenta.
  const [masiva, setMasiva] = useState<Cuenta | null>(null);
  const [crear, setCrear] = useState(false);
  const [autorizado, setAutorizado] = useState(false);
  const [carga, setCarga] = useState<Carga | null>(null);
  const archivoRef = useRef<HTMLInputElement>(null);

  async function subirClaves() {
    const f = archivoRef.current?.files?.[0];
    if (!masiva) return;
    if (!f) { setError("Elige el Excel con las claves."); return; }
    if (!autorizado) { setError("Marca la casilla: la cuenta debe haber autorizado guardar las claves."); return; }
    setBusy("masiva"); setError(null); setMsg(null); setCarga(null);
    try {
      const fd = new FormData(); fd.append("cuentaId", masiva.id); fd.append("archivo", f); fd.append("crear", crear ? "1" : "0"); fd.append("autorizado", "1");
      const r = await fetch("/api/supremo/buzon", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setError(j.error ?? "No se pudo cargar el Excel."); return; }
      setCarga(j); if (j.cuentas) setCuentas(j.cuentas);
      if (archivoRef.current) archivoRef.current.value = "";
    } catch { setError("Error de red."); }
    finally { setBusy(""); }
  }

  const cargar = useCallback(async () => {
    try {
      const r = await fetch("/api/supremo/buzon", { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setError(j.error ?? "No se pudo cargar."); return; }
      setCuentas(j.cuentas ?? []); setRev(j.revision ?? null);
    } catch { setError("Error de red."); }
  }, []);
  useEffect(() => { void cargar(); }, [cargar]);
  // Mientras corre una revisión, se consulta el avance cada 4 segundos.
  useEffect(() => { if (!rev?.enCurso) return; const t = setInterval(cargar, 4000); return () => clearInterval(t); }, [rev?.enCurso, cargar]);

  async function enviar(accion: "revisar" | "anual", c: Cuenta, valor?: boolean) {
    if (accion === "revisar" && !confirm(`¿Revisar AHORA el buzón de las ${c.vigiladas} empresa(s) vigiladas de ${c.nombre || c.email}?\n\nEntra a SUNAT con la clave guardada de cada empresa y avisa a la cuenta lo que llegó DESDE AYER hasta este momento. Tarda cerca de un minuto por empresa.`)) return;
    if (accion === "anual" && valor && !confirm(`¿Guardar la Clave SOL de las empresas de ${c.nombre || c.email} hasta el 31 de diciembre?\n\nLas claves ya guardadas pasan a vencer el 31 de diciembre (hoy vencen a los 30 días). El 1 de enero se borran todas y la cuenta debe registrarlas otra vez.`)) return;
    setBusy(`${accion}-${c.id}`); setError(null); setMsg(null);
    try {
      const r = await fetch("/api/supremo/buzon", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion, cuentaId: c.id, valor }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setError(j.error ?? "No se pudo completar."); return; }
      if (j.revision) setRev(j.revision);
      if (j.cuentas) setCuentas(j.cuentas);
      if (accion === "anual") setMsg(valor ? `✓ ${c.nombre || c.email} guarda la clave todo el año (${j.ajustadas} clave(s) ya guardada(s) pasan a vencer el 31 de diciembre).` : `✓ ${c.nombre || c.email} vuelve a la vigencia de 30 días (${j.ajustadas} clave(s) ajustada(s)).`);
    } catch { setError("Error de red."); }
    finally { setBusy(""); }
  }

  const q = buscar.trim().toLowerCase();
  const lista = (cuentas ?? []).filter((c) => !q || c.nombre.toLowerCase().includes(q) || c.email.toLowerCase().includes(q));

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold text-slate-800">📨 Vigilancia del buzón por cuenta</h2>
          <p className="text-xs text-slate-500">Lanza ahora la revisión automática del buzón de una cuenta (todas sus empresas vigiladas) y elige qué cuentas guardan la Clave SOL todo el año.</p>
        </div>
        <input className="input w-56" placeholder="Buscar cuenta…" value={buscar} onChange={(e) => setBuscar(e.target.value)} />
      </div>
      {error && <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</div>}
      {msg && <div className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{msg}</div>}

      {rev && (
        <div className={`mt-3 rounded-lg border p-3 text-sm ${rev.enCurso ? "border-amber-300 bg-amber-50" : "border-slate-200 bg-slate-50"}`}>
          <div className="font-semibold text-slate-800">
            {rev.enCurso ? `Revisando ${rev.cuenta}: ${rev.hechas} de ${rev.total}${rev.actual ? ` · ahora ${rev.actual}` : ""}…` : `Última revisión forzada: ${rev.cuenta} · ${fmt(rev.terminadaAt)}`}
          </div>
          {rev.enCurso && <div className="mt-2 h-2 overflow-hidden rounded bg-amber-200"><div className="h-full bg-amber-500 transition-all" style={{ width: `${rev.total ? Math.round((rev.hechas / rev.total) * 100) : 0}%` }} /></div>}
          {rev.resumen && <div className="mt-1 text-xs text-slate-600">{rev.resumen}</div>}
          {rev.empresas.length > 0 && (
            <ul className="sin-barra mt-2 max-h-48 space-y-0.5 overflow-auto text-[12px]">
              {rev.empresas.map((e) => (
                <li key={e.ruc} className={/error|rechaz|borr|desactiv/i.test(e.resultado) ? "text-red-700" : /nueva|nuevo|aviso/i.test(e.resultado) ? "font-medium text-emerald-700" : "text-slate-600"}>
                  <b>{e.razonSocial}</b> ({e.ruc}): {e.resultado}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {cuentas === null ? <p className="mt-3 text-sm text-slate-400">Cargando…</p> : !lista.length ? <p className="mt-3 text-sm text-slate-500">No hay cuentas con empresas.</p> : (
        <div className="sin-barra mt-3 max-h-96 overflow-auto rounded-lg border border-slate-200">
          <table className="min-w-full text-sm">
            <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 text-left">Cuenta</th>
                <th className="px-3 py-2 text-right">Vigiladas</th>
                <th className="px-3 py-2 text-left">Última revisión</th>
                <th className="px-3 py-2 text-left">Primera clave que vence</th>
                <th className="px-3 py-2 text-left">Clave todo el año</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lista.map((c) => (
                <tr key={c.id}>
                  <td className="px-3 py-2"><div className="font-medium text-slate-800">{c.nombre || "(sin nombre)"}</div><div className="text-[11px] text-slate-400">{c.email}</div></td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.vigiladas} <span className="text-slate-400">de {c.empresas}</span>{c.conError > 0 && <div className="text-[11px] text-red-600">{c.conError} con error</div>}</td>
                  <td className="px-3 py-2 text-slate-600">{fmt(c.ultimoChequeo)}</td>
                  <td className="px-3 py-2 text-slate-600">{dia(c.proximoVence)}</td>
                  <td className="px-3 py-2">
                    <label className="flex items-center gap-2 text-xs text-slate-600">
                      <input type="checkbox" checked={c.anual} disabled={busy !== ""} onChange={(e) => enviar("anual", c, e.target.checked)} />
                      {c.anual ? <span className="font-semibold text-brand-700">Hasta el 31 de diciembre</span> : "30 días"}
                    </label>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    <button className="btn-ghost mr-2 px-3 py-1.5 text-xs" disabled={busy !== ""} onClick={() => { setMasiva(c); setCarga(null); setCrear(false); setAutorizado(false); setError(null); setMsg(null); }}>Cargar claves (Excel)</button>
                    <button className="btn-primary px-3 py-1.5 text-xs" disabled={busy !== "" || Boolean(rev?.enCurso) || !c.vigiladas} title={c.vigiladas ? "" : "Ninguna empresa de esta cuenta tiene la vigilancia activa"} onClick={() => enviar("revisar", c)}>
                      {busy === `revisar-${c.id}` ? "Lanzando…" : "Revisar buzones ahora"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {masiva && (
        <div className="mt-4 rounded-lg border border-brand-200 bg-brand-50/40 p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="font-semibold text-slate-800">Cargar claves por Excel · {masiva.nombre || masiva.email}</h3>
              <p className="text-xs text-slate-500">
                Una fila por empresa: <b>RUC · Usuario SOL · Clave SOL</b> (y la razón social si aún no está en la cuenta). A cada una se le activa la vigilancia del buzón;
                la clave se guarda cifrada {masiva.anual ? "hasta el 31 de diciembre" : "por 30 días"}. El Excel no se guarda.
              </p>
            </div>
            <button className="text-slate-400 hover:text-slate-700" onClick={() => setMasiva(null)} title="Cerrar">✕</button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <a className="btn-ghost px-3 py-1.5 text-xs" href="/api/supremo/buzon?plantilla=1">⬇ Plantilla</a>
            <input ref={archivoRef} type="file" accept=".xlsx" className="block text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-white file:px-3 file:py-2 file:text-sm file:font-medium file:text-brand-700" disabled={busy !== ""} />
          </div>
          <label className="mt-3 flex items-start gap-2 text-xs text-slate-700">
            <input type="checkbox" className="mt-0.5" checked={crear} onChange={(e) => setCrear(e.target.checked)} />
            <span>Crear en la cuenta las empresas que aún no estén registradas (con la razón social del Excel o la de SUNAT).</span>
          </label>
          <label className="mt-2 flex items-start gap-2 text-xs text-slate-700">
            <input type="checkbox" className="mt-0.5" checked={autorizado} onChange={(e) => setAutorizado(e.target.checked)} />
            <span><b>Confirmo</b> que {masiva.nombre || "la cuenta"} autorizó guardar cifradas las Claves SOL de estas empresas para vigilar su buzón.</span>
          </label>
          <button className="btn-primary mt-3 text-sm" disabled={busy !== "" || !autorizado} onClick={subirClaves}>{busy === "masiva" ? "Cargando claves…" : "Cargar y activar la vigilancia"}</button>
          {carga && (
            <div className="mt-3">
              <div className="rounded-lg bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800">
                ✓ {carga.activadas} activada(s) · {carga.actualizadas} actualizada(s){carga.creadas ? ` · ${carga.creadas} empresa(s) creada(s)` : ""}{carga.errores ? ` · ${carga.errores} con error` : ""}. Las claves vencen el {dia(carga.vence)}.
                Las claves no se comprobaron contra SUNAT: pulsa «Revisar buzones ahora» para verificarlas.
              </div>
              {carga.avisos?.map((a) => <div key={a} className="mt-1 text-xs text-amber-700">⚠ {a}</div>)}
              <div className="sin-barra mt-2 max-h-64 overflow-auto rounded-lg border border-slate-200 bg-white">
                <table className="min-w-full text-[12px]">
                  <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500"><tr><th className="px-2 py-1.5 text-left">Fila</th><th className="px-2 py-1.5 text-left">RUC</th><th className="px-2 py-1.5 text-left">Empresa</th><th className="px-2 py-1.5 text-left">Resultado</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {[...carga.filas].sort((a, b) => Number(a.ok) - Number(b.ok) || a.fila - b.fila).map((f) => (
                      <tr key={f.fila} className={f.ok ? "" : "bg-red-50/60"}>
                        <td className="px-2 py-1 text-slate-400">{f.fila}</td><td className="px-2 py-1 tabular-nums">{f.ruc || "—"}</td><td className="px-2 py-1">{f.razonSocial || "—"}</td>
                        <td className={`px-2 py-1 font-medium ${f.ok ? "text-emerald-700" : "text-red-700"}`}>{f.resultado}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
      <p className="mt-2 text-[11px] text-slate-400">Solo se pueden revisar las empresas con la vigilancia activa (tienen la Clave SOL guardada). La revisión forzada avisa a la cuenta lo que llegó desde ayer hasta el momento en que se lanza; lo anterior queda para la revisión de cada noche. Un rechazo de SUNAT cuenta para las 3 veces que borran la clave.</p>
    </div>
  );
}
