"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface Cuenta { id: string; nombre: string; email: string; anual: boolean; empresas: number; vigiladas: number; ultimoChequeo: string | null; proximoVence: string | null; conError: number; recientes?: number; errores?: { motivo: string; cuantas: number }[] }
interface VistaHoja { hoja: string; cabecera: number; columnas: { ruc: string; usuario: string; clave: string; razon: string }; filas: number; completas: number; incompletas: number; rucsCuenta: string[]; fuera: number; sugerida: boolean }
interface Vista { hojas: VistaHoja[]; empresas: { ruc: string; razonSocial: string; vigilada: boolean }[]; avisos?: string[] }
interface Revision {
  cuentaId: string; cuenta: string; enCurso: boolean; iniciadaAt: string; terminadaAt?: string; total: number; hechas: number; actual?: string;
  empresas: { razonSocial: string; ruc: string; resultado: string }[]; resumen?: string;
}
const fmt = (iso?: string | null) => { if (!iso) return "—"; try { return new Date(iso).toLocaleString("es-PE", { dateStyle: "short", timeStyle: "short" }); } catch { return iso; } };
interface Carga { activadas: number; actualizadas: number; creadas: number; errores: number; fuera?: number; vence: string; avisos: string[]; filas: { hoja?: string; fila: number; ruc: string; razonSocial: string; ok: boolean; fuera?: boolean; resultado: string }[] }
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
  const panelRef = useRef<HTMLDivElement>(null);
  const [archivo, setArchivo] = useState<File | null>(null);
  const [vista, setVista] = useState<Vista | null>(null);
  const [marcadas, setMarcadas] = useState<string[]>([]);
  const [errM, setErrM] = useState<string | null>(null); // los errores de la carga salen DENTRO del cuadro
  const [verError, setVerError] = useState("");

  function abrirMasiva(c: Cuenta) {
    setMasiva(c); setCarga(null); setCrear(false); setAutorizado(false); setError(null); setMsg(null); setErrM(null); setArchivo(null); setVista(null); setMarcadas([]);
    setTimeout(() => panelRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
  }

  // Al elegir el archivo se lee de inmediato: qué hojas traen RUC, usuario y clave y cuántas empresas son de la cuenta.
  async function analizar(f: File | null) {
    setArchivo(f); setVista(null); setMarcadas([]); setCarga(null); setErrM(null);
    if (!f || !masiva) return;
    setBusy("previa");
    try {
      const fd = new FormData(); fd.append("cuentaId", masiva.id); fd.append("archivo", f); fd.append("previa", "1");
      const r = await fetch("/api/supremo/buzon", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErrM(j.error ?? `No se pudo leer el Excel (respuesta ${r.status}).`); return; }
      setVista(j); setMarcadas((j.hojas as VistaHoja[]).filter((h) => h.sugerida).map((h) => h.hoja));
    } catch { setErrM("No se pudo enviar el archivo (error de red). Vuelve a elegirlo."); }
    finally { setBusy(""); }
  }

  async function subirClaves() {
    if (!masiva) return;
    if (!archivo) { setErrM("Elige primero el Excel con las claves."); return; }
    if (!vista) { setErrM("El Excel aún no se pudo leer: vuelve a elegirlo."); return; }
    if (!marcadas.length) { setErrM("Marca al menos una hoja."); return; }
    if (!autorizado) { setErrM("Falta marcar la casilla «Confirmo que la cuenta autorizó guardar las claves»."); return; }
    setBusy("masiva"); setErrM(null); setCarga(null);
    try {
      const fd = new FormData(); fd.append("cuentaId", masiva.id); fd.append("archivo", archivo); fd.append("hojas", JSON.stringify(marcadas)); fd.append("crear", crear ? "1" : "0"); fd.append("autorizado", "1");
      const r = await fetch("/api/supremo/buzon", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErrM(j.error ?? `No se pudo cargar el Excel (respuesta ${r.status}).`); return; }
      setCarga(j); if (j.cuentas) setCuentas(j.cuentas);
    } catch { setErrM("Error de red: no se sabe si la carga terminó. Vuelve a pulsar; lo ya cargado solo se actualiza."); }
    finally { setBusy(""); }
  }

  // Con las hojas marcadas: empresas de la cuenta que recibirán la clave y las que no figuran en ninguna.
  const enMarcadas = new Set((vista?.hojas ?? []).filter((h) => marcadas.includes(h.hoja)).flatMap((h) => h.rucsCuenta));
  const faltan = (vista?.empresas ?? []).filter((e) => !enMarcadas.has(e.ruc));
  const faltanSinClave = faltan.filter((e) => !e.vigilada);
  const nuevasAlCrear = (vista?.hojas ?? []).filter((h) => marcadas.includes(h.hoja)).reduce((a, h) => a + h.fuera, 0);

  const cargar = useCallback(async () => {
    try {
      const r = await fetch("/api/supremo/buzon", { cache: "no-store" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setError(j.error ?? "No se pudo cargar la lista de cuentas. Recarga la página."); return; }
      setError(null); setCuentas(j.cuentas ?? []); setRev(j.revision ?? null);
    } catch { setError("Error de red."); }
  }, []);
  useEffect(() => { void cargar(); }, [cargar]);

  // Mientras corre una revisión se consulta SOLO su avance (respuesta mínima), cada 5 segundos y sin encimar
  // consultas: la siguiente sale cuando la anterior terminó. Antes se pedía la lista completa de cuentas cada
  // 4 segundos sin esperar: con muchos datos las consultas se acumulaban y el servidor se quedaba sin memoria.
  const [sinRespuesta, setSinRespuesta] = useState(0);
  const [interrumpida, setInterrumpida] = useState<{ cuentaId: string; cuenta: string; hechas: number; total: number } | null>(null);
  const revRef = useRef<Revision | null>(null);
  useEffect(() => { revRef.current = rev; }, [rev]);
  const enCurso = rev?.enCurso === true;
  useEffect(() => {
    if (!enCurso) return;
    let vivo = true, t: ReturnType<typeof setTimeout>;
    const paso = async () => {
      try {
        const r = await fetch("/api/supremo/buzon?estado=1", { cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const j = await r.json();
        if (!vivo) return;
        setSinRespuesta(0);
        const antes = revRef.current, ahora: Revision | null = j.revision ?? null;
        if (antes?.enCurso && (!ahora || ahora.iniciadaAt !== antes.iniciadaAt)) {
          // El servidor ya no tiene esa revisión: se reinició a mitad de camino.
          setInterrumpida({ cuentaId: antes.cuentaId, cuenta: antes.cuenta, hechas: antes.hechas, total: antes.total });
          setRev(null); void cargar(); return;
        }
        setRev(ahora);
        if (ahora && !ahora.enCurso) { void cargar(); return; }
      } catch { if (vivo) setSinRespuesta((n) => n + 1); }
      if (vivo) t = setTimeout(paso, 5000);
    };
    t = setTimeout(paso, 5000);
    return () => { vivo = false; clearTimeout(t); };
  }, [enCurso, cargar]);

  async function enviar(accion: "revisar" | "anual", c: Cuenta, valor?: boolean, faltantes = false) {
    if (accion === "revisar" && !faltantes && !confirm(`¿Revisar AHORA el buzón de las ${c.vigiladas} empresa(s) vigiladas de ${c.nombre || c.email}?\n\nEntra a SUNAT con la clave guardada de cada empresa y avisa a la cuenta lo que llegó DESDE AYER hasta este momento. Tarda cerca de un minuto por empresa.`)) return;
    if (accion === "anual" && valor && !confirm(`¿Guardar la Clave SOL de las empresas de ${c.nombre || c.email} hasta el 31 de diciembre?\n\nLas claves ya guardadas pasan a vencer el 31 de diciembre (hoy vencen a los 30 días). El 1 de enero se borran todas y la cuenta debe registrarlas otra vez.`)) return;
    setBusy(`${accion}-${c.id}`); setError(null); setMsg(null);
    if (accion === "revisar") { setInterrumpida(null); setSinRespuesta(0); }
    try {
      const r = await fetch("/api/supremo/buzon", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accion, cuentaId: c.id, valor, faltantes }) });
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

      {interrumpida && !rev?.enCurso && (() => {
        const c = (cuentas ?? []).find((x) => x.id === interrumpida.cuentaId);
        return (
          <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <b>La revisión de {interrumpida.cuenta} se interrumpió</b> cuando iba en {interrumpida.hechas} de {interrumpida.total}: el servidor se reinició.
            Lo ya revisado quedó guardado y sus avisos se enviaron; falta el resto.
            {c && <button className="btn-primary ml-3 px-3 py-1.5 text-xs" disabled={busy !== ""} onClick={() => enviar("revisar", c, undefined, true)}>Continuar con las que faltan</button>}
          </div>
        );
      })()}
      {rev?.enCurso && sinRespuesta >= 3 && <div className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">El servidor no responde al consultar el avance (intento {sinRespuesta}). La revisión sigue en el servidor; se vuelve a consultar sola.</div>}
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
                  <td className="px-3 py-2 text-right tabular-nums">{c.vigiladas} <span className="text-slate-400">de {c.empresas}</span>{(c.recientes ?? 0) > 0 && <div className="text-[11px] text-emerald-700">{c.recientes} revisada(s) hace poco</div>}{c.conError > 0 && <button type="button" className="block w-full text-right text-[11px] text-red-600 underline decoration-dotted" onClick={() => setVerError(verError === c.id ? "" : c.id)} title="Ver el motivo">{c.conError} con error</button>}</td>
                  <td className="px-3 py-2 text-slate-600">{fmt(c.ultimoChequeo)}</td>
                  <td className="px-3 py-2 text-slate-600">{dia(c.proximoVence)}</td>
                  <td className="px-3 py-2">
                    <label className="flex items-center gap-2 text-xs text-slate-600">
                      <input type="checkbox" checked={c.anual} disabled={busy !== ""} onChange={(e) => enviar("anual", c, e.target.checked)} />
                      {c.anual ? <span className="font-semibold text-brand-700">Hasta el 31 de diciembre</span> : "30 días"}
                    </label>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    <button className="btn-ghost mr-2 px-3 py-1.5 text-xs" disabled={busy !== ""} onClick={() => abrirMasiva(c)}>Cargar claves (Excel)</button>
                    <button className="btn-primary px-3 py-1.5 text-xs" disabled={busy !== "" || Boolean(rev?.enCurso) || !c.vigiladas} title={c.vigiladas ? "" : "Ninguna empresa de esta cuenta tiene la vigilancia activa"} onClick={() => enviar("revisar", c)}>
                      {busy === `revisar-${c.id}` ? "Lanzando…" : "Revisar buzones ahora"}
                    </button>
                    {(c.recientes ?? 0) > 0 && (c.recientes ?? 0) < c.vigiladas && !rev?.enCurso && (
                      <button className="mt-1 block w-full text-right text-[11px] text-brand-700 underline decoration-dotted disabled:opacity-50" disabled={busy !== ""} onClick={() => enviar("revisar", c, undefined, true)} title="No repite las empresas que ya se revisaron bien en las últimas 3 horas">
                        Revisar solo las {c.vigiladas - (c.recientes ?? 0)} que faltan
                      </button>
                    )}
                  </td>
                </tr>
              )).flatMap((fila, i) => {
                const c = lista[i];
                return verError === c.id && c.errores?.length ? [fila, (
                  <tr key={`${c.id}-err`} className="bg-red-50/50">
                    <td colSpan={6} className="px-3 py-2 text-[12px] text-red-800">
                      <b>Último error de la revisión</b> (por empresa; se borra cuando la siguiente revisión sale bien):
                      <ul className="mt-1 list-disc pl-5">{c.errores.map((e) => <li key={e.motivo}><b>{e.cuantas}</b> empresa(s): {e.motivo}</li>)}</ul>
                    </td>
                  </tr>
                )] : [fila];
              })}
            </tbody>
          </table>
        </div>
      )}
      {masiva && (
        <div ref={panelRef} className="mt-4 rounded-lg border-2 border-brand-300 bg-brand-50/40 p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="font-semibold text-slate-800">Cargar claves por Excel · {masiva.nombre || masiva.email}</h3>
              <p className="text-xs text-slate-500">
                Sirve tu cuadro de clientes tal como lo tienes: se ubican solas las columnas del <b>RUC</b> (11 dígitos), el <b>Usuario SOL</b> y la <b>Clave SOL</b>, aunque haya varias hojas,
                el encabezado esté en dos filas o existan otras claves (AFP, detracciones…). A cada empresa se le activa la vigilancia del buzón; la clave se guarda cifrada {masiva.anual ? "hasta el 31 de diciembre" : "por 30 días"}. El Excel no se guarda.
              </p>
            </div>
            <button className="text-slate-400 hover:text-slate-700" onClick={() => setMasiva(null)} title="Cerrar">✕</button>
          </div>

          <div className="mt-3 text-xs font-semibold uppercase tracking-wide text-slate-500">1 · Elige el Excel</div>
          <div className="mt-1 flex flex-wrap items-center gap-3">
            <button type="button" className="btn-primary px-3 py-1.5 text-sm" disabled={busy !== ""} onClick={() => archivoRef.current?.click()}>{archivo ? "Elegir otro Excel" : "Elegir el Excel…"}</button>
            <input ref={archivoRef} type="file" accept=".xlsx,.xlsm" className="hidden" onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ""; void analizar(f); }} />
            {archivo && <span className="text-sm text-slate-700">📄 {archivo.name}</span>}
            <a className="text-xs text-brand-700 underline" href="/api/supremo/buzon?plantilla=1">o descarga una plantilla en blanco</a>
          </div>
          {busy === "previa" && <p className="mt-2 text-sm text-amber-700">Leyendo el Excel…</p>}
          {errM && <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-700">{errM}</div>}

          {vista && (
            <>
              <div className="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">2 · Hojas con RUC, usuario y clave</div>
              <div className="sin-barra mt-1 max-h-72 overflow-auto rounded-lg border border-slate-200 bg-white">
                <table className="min-w-full text-[12px]">
                  <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                    <tr><th className="px-2 py-1.5"></th><th className="px-2 py-1.5 text-left">Hoja</th><th className="px-2 py-1.5 text-right">Empresas con RUC, usuario y clave</th><th className="px-2 py-1.5 text-right">Son de la cuenta</th><th className="px-2 py-1.5 text-right">No están en la cuenta</th><th className="px-2 py-1.5 text-left">Columnas detectadas</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {vista.hojas.map((h) => (
                      <tr key={h.hoja} className={marcadas.includes(h.hoja) ? "bg-emerald-50/50" : ""}>
                        <td className="px-2 py-1"><input type="checkbox" checked={marcadas.includes(h.hoja)} disabled={busy !== ""} onChange={(e) => setMarcadas(e.target.checked ? vista.hojas.map((x) => x.hoja).filter((x) => x === h.hoja || marcadas.includes(x)) : marcadas.filter((x) => x !== h.hoja))} /></td>
                        <td className="px-2 py-1 font-medium text-slate-800">{h.hoja}</td>
                        <td className="px-2 py-1 text-right tabular-nums">{h.completas}{h.incompletas > 0 && <span className="text-amber-700" title="Filas con RUC pero sin usuario, sin clave o con el RUC mal escrito"> (+{h.incompletas} incompleta{h.incompletas === 1 ? "" : "s"})</span>}</td>
                        <td className="px-2 py-1 text-right font-semibold tabular-nums text-emerald-700">{h.rucsCuenta.length}</td>
                        <td className="px-2 py-1 text-right tabular-nums text-slate-500">{h.fuera}</td>
                        <td className="px-2 py-1 text-slate-500">RUC = {h.columnas.ruc} · Usuario = {h.columnas.usuario || "—"} · Clave = {h.columnas.clave} · títulos en la fila {h.cabecera || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {vista.avisos?.map((a) => <div key={a} className="mt-1 text-xs text-amber-700">⚠ {a}</div>)}
              <div className="mt-2 rounded-lg bg-white px-3 py-2 text-sm text-slate-700">
                Con las hojas marcadas: <b className="text-emerald-700">{enMarcadas.size} de las {vista.empresas.length} empresas de la cuenta</b> reciben su clave.
                {faltan.length > 0 && (
                  <details className="mt-1 text-xs text-slate-600">
                    <summary className="cursor-pointer">{faltan.length} empresa(s) de la cuenta no están en esas hojas{faltanSinClave.length ? ` (${faltanSinClave.length} sin vigilancia todavía)` : " (ya tienen la vigilancia activa)"}</summary>
                    <ul className="mt-1 columns-1 gap-6 sm:columns-2">{faltan.map((e) => <li key={e.ruc}>{e.ruc} · {e.razonSocial}{e.vigilada ? " · ya vigilada" : ""}</li>)}</ul>
                  </details>
                )}
                {vista.hojas.length > 1 && <div className="mt-1 text-xs text-slate-500">Si una empresa está en dos hojas marcadas con claves distintas, vale la de la hoja de más arriba y la otra sale avisada.</div>}
              </div>

              <div className="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">3 · Confirma y carga</div>
              <label className="mt-1 flex items-start gap-2 text-xs text-slate-700">
                <input type="checkbox" className="mt-0.5" checked={crear} onChange={(e) => setCrear(e.target.checked)} />
                <span>Crear en la cuenta las empresas que aún no estén registradas{nuevasAlCrear ? <> (hasta <b>{nuevasAlCrear}</b> con las hojas marcadas)</> : ""}, con el nombre que trae el Excel. Sin marcar, solo se cargan las que ya son de la cuenta.</span>
              </label>
              <label className="mt-2 flex items-start gap-2 text-xs text-slate-700">
                <input type="checkbox" className="mt-0.5" checked={autorizado} onChange={(e) => { setAutorizado(e.target.checked); setErrM(null); }} />
                <span><b>Confirmo</b> que {masiva.nombre || "la cuenta"} autorizó guardar cifradas las Claves SOL de estas empresas para vigilar su buzón.</span>
              </label>
              <button className="btn-primary mt-3 text-sm" disabled={busy !== ""} onClick={subirClaves}>{busy === "masiva" ? "Cargando claves…" : `Cargar las claves y activar la vigilancia`}</button>
            </>
          )}
          {carga && (() => {
            const tabla = (filas: Carga["filas"]) => (
              <div className="sin-barra mt-2 max-h-64 overflow-auto rounded-lg border border-slate-200 bg-white">
                <table className="min-w-full text-[12px]">
                  <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500"><tr><th className="px-2 py-1.5 text-left">Hoja · fila</th><th className="px-2 py-1.5 text-left">RUC</th><th className="px-2 py-1.5 text-left">Empresa</th><th className="px-2 py-1.5 text-left">Resultado</th></tr></thead>
                  <tbody className="divide-y divide-slate-100">
                    {filas.map((f, i) => (
                      <tr key={i} className={f.ok ? "" : f.fuera ? "" : "bg-red-50/60"}>
                        <td className="px-2 py-1 text-slate-400">{f.hoja ? `${f.hoja} · ` : ""}{f.fila}</td><td className="px-2 py-1 tabular-nums">{f.ruc || "—"}</td><td className="px-2 py-1">{f.razonSocial || "—"}</td>
                        <td className={`px-2 py-1 font-medium ${f.ok ? "text-emerald-700" : f.fuera ? "text-slate-500" : "text-red-700"}`}>{f.resultado}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
            const malas = carga.filas.filter((f) => !f.ok && !f.fuera), buenas = carga.filas.filter((f) => f.ok), fuera = carga.filas.filter((f) => f.fuera);
            return (
              <div className="mt-3">
                <div className="rounded-lg bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800">
                  ✓ {carga.activadas} vigilancia(s) activada(s) · {carga.actualizadas} clave(s) actualizada(s){carga.creadas ? ` · ${carga.creadas} empresa(s) creada(s)` : ""}. Las claves vencen el {dia(carga.vence)}.
                  Aún no se comprobaron contra SUNAT: pulsa «Revisar buzones ahora» para verificarlas.
                </div>
                {carga.avisos?.map((a) => <div key={a} className="mt-1 text-xs text-amber-700">⚠ {a}</div>)}
                {malas.length > 0 && <><div className="mt-3 text-sm font-semibold text-red-700">{malas.length} fila(s) por revisar</div>{tabla(malas)}</>}
                {buenas.length > 0 && <details className="mt-3" open={malas.length === 0}><summary className="cursor-pointer text-sm font-semibold text-emerald-800">{buenas.length} empresa(s) cargada(s)</summary>{tabla(buenas)}</details>}
                {fuera.length > 0 && <details className="mt-3"><summary className="cursor-pointer text-sm text-slate-600">{fuera.length} empresa(s) del Excel no son de esta cuenta y no se cargaron (marca «crear» si quieres agregarlas)</summary>{tabla(fuera)}</details>}
              </div>
            );
          })()}
        </div>
      )}
      <p className="mt-2 text-[11px] text-slate-400">Solo se pueden revisar las empresas con la vigilancia activa (tienen la Clave SOL guardada). La revisión forzada avisa a la cuenta lo que llegó desde ayer hasta el momento en que se lanza; lo anterior queda para la revisión de cada noche. Un rechazo de SUNAT cuenta para las 3 veces que borran la clave.</p>
    </div>
  );
}
