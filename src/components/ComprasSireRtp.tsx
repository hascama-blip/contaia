"use client";

import { useState } from "react";
import { unzipSync } from "fflate";

// Registro de Compras contable (StarSoft, Excel) vs Detalle SIRE de compras, mes por mes.
// El informe en Excel sigue el formato «Resumen + Faltan en contabilidad».

interface Fila {
  estado: string; tipo: string; serie: string; numero: string; ruc: string; proveedor: string; comprob: string; fechaContable: string; periodoRegistro: string; asiento: string;
  baseContable: number | null; igvContable: number | null; totalContable: number | null; numeroContable: string;
  periodoSire: string; fechaSire: string; baseSire: number | null; igvSire: number | null; totalSire: number | null; diferencia: number | null; obs: string;
}
interface Lista { total: number; filas: Fila[] }
interface Mes {
  periodo: string; mes: string; sire: string; nota: string; origen: string; guardado: string; nSire: number; totalSire: number; igvSire: number; enContab: number; totalContab: number; difMonto: number; numDistinto: number;
  faltan: number; totalFalta: number; igvFalta: number; nRegistro: number; totalRegistro: number; pieRegistro: number | null; registroCuadra: boolean | null; hayRegistro: boolean; dudoso?: boolean;
}
interface Empresa {
  clave: string; empresa: string; ruc: string; clienteId: string | null; excel: string; sireMasAntiguo: string; archivos: string[]; sireSubido: number; sireGuardado: number; anio: number; avisos: string[];
  resumen: { comprobantesContable: number; totalContable: number; igvContable: number; comprobantesSire: number; totalSire: number; ok: number; difMonto: number; numDistinto: number; soloContable: number; sinSire: number; faltaRegistrar: number; totalFalta: number; igvFalta: number; baseFalta: number; totalNoSire: number; pieTotal: number | null; lecturaCuadra: boolean; hojas: number };
  porMes: Mes[]; anteriores: { n: number; totalSire: number; totalContab: number }; noEnSire: { situacion: string; tipo: string; n: number; total: number }[];
  faltan: Lista; soloContable: Lista; diferencias: Lista; otroNumero: Lista;
}
interface Resultado { archivos: number; avisos: string[]; empresas: Empresa[]; descarga: { nombre: string; tipo: string; b64: string } }

const S = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const N = (n: number) => n.toLocaleString("es-PE");
const dmy = (f: string) => (/^\d{4}-\d{2}-\d{2}/.test(f) ? `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}` : f || "—");
const TIPO: Record<string, string> = { "1": "Factura", "3": "Boleta", "5": "Boleto aéreo", "7": "N. crédito", "8": "N. débito", "12": "Ticket", "14": "Recibo serv.", "50": "DUA" };
const tipoDe = (t: string) => TIPO[t] ?? `Tipo ${t.padStart(2, "0")}`;
const MESES = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Set", "Oct", "Nov", "Dic"];
const per = (p: string) => (/^\d{6}$/.test(p) ? `${MESES[Number(p.slice(4)) - 1]} ${p.slice(0, 4)}` : "—");
const DIA = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Lima" });
const diasDesde = (iso: string) => Math.max(0, Math.round((new Date(DIA(new Date().toISOString())).getTime() - new Date(DIA(iso)).getTime()) / 86400000));
const cuando = (iso: string) => { try { return new Date(iso).toLocaleString("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }); } catch { return iso; } };
const hace = (iso: string) => { const d = diasDesde(iso); return d === 0 ? "hoy" : d === 1 ? "ayer" : `hace ${d} días`; };
const SIT: Record<string, { t: string; c: string }> = {
  ok: { t: "SIRE disponible", c: "bg-emerald-100 text-emerald-800" }, "sin-movimiento": { t: "SIRE sin movimiento", c: "bg-slate-100 text-slate-600" },
  falta: { t: "Falta el SIRE", c: "bg-red-100 text-red-700" }, incompleto: { t: "SIRE incompleto", c: "bg-red-100 text-red-700" }, ilegible: { t: "SIRE ilegible", c: "bg-red-100 text-red-700" },
};
const resultado = (m: Mes) => (m.dudoso ? "SIRE sin movimiento: volver a extraerlo" : m.sire === "sin-movimiento" ? "SIRE sin movimiento" : m.sire !== "ok" ? "Falta el Detalle SIRE" : m.faltan ? (m.faltan === 1 ? "Falta 1" : `Faltan ${N(m.faltan)}`) : Math.abs(m.totalSire - m.totalContab) < 0.005 ? "Completo" : "Completo, con diferencia de monto");

function Tabla({ lista, modo }: { lista: Lista; modo: "faltan" | "contable" | "dif" | "otro" }) {
  if (!lista.total) return null;
  return (
    <>
      <div className="sin-barra max-h-80 overflow-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full text-[12px]">
          <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-2 py-1.5 text-left">{modo === "contable" ? "Mes del registro" : "Periodo SIRE"}</th>
              <th className="px-2 py-1.5 text-left">Fecha</th>
              <th className="px-2 py-1.5 text-left">{modo === "otro" ? "Comprobante en el SIRE" : "Comprobante"}</th>
              {modo === "otro" && <th className="px-2 py-1.5 text-left">En contabilidad figura como</th>}
              <th className="px-2 py-1.5 text-left">Proveedor</th>
              {modo === "faltan" && <><th className="px-2 py-1.5 text-right">Base</th><th className="px-2 py-1.5 text-right">IGV</th><th className="px-2 py-1.5 text-right">Total</th></>}
              {modo === "contable" && <><th className="px-2 py-1.5 text-right">Total</th><th className="px-2 py-1.5 text-left" title="«Comp. Con» del registro">Asiento</th></>}
              {modo === "dif" && <><th className="px-2 py-1.5 text-right">Total contable</th><th className="px-2 py-1.5 text-right">Total SIRE</th><th className="px-2 py-1.5 text-right">Diferencia</th><th className="px-2 py-1.5 text-left">Asiento</th></>}
              {modo === "otro" && <><th className="px-2 py-1.5 text-right">Total</th><th className="px-2 py-1.5 text-left">Asiento</th></>}
              <th className="px-2 py-1.5 text-left">Comentario</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lista.filas.map((f, i) => (
              <tr key={i}>
                <td className="whitespace-nowrap px-2 py-1 text-slate-600">{per(modo === "contable" ? f.periodoRegistro : f.periodoSire)}</td>
                <td className="whitespace-nowrap px-2 py-1 text-slate-600">{dmy(modo === "contable" ? f.fechaContable : f.fechaSire || f.fechaContable)}</td>
                <td className="whitespace-nowrap px-2 py-1 font-medium text-slate-800">{tipoDe(f.tipo)} {f.serie}{f.serie ? "-" : ""}{f.numero}</td>
                {modo === "otro" && <td className="whitespace-nowrap px-2 py-1 font-semibold text-violet-700">{f.numeroContable}</td>}
                <td className="px-2 py-1 text-slate-600">{f.ruc ? `${f.ruc} · ` : ""}{f.proveedor || "—"}</td>
                {modo === "faltan" && <><td className="px-2 py-1 text-right tabular-nums">{S(f.baseSire)}</td><td className="px-2 py-1 text-right tabular-nums">{S(f.igvSire)}</td><td className="px-2 py-1 text-right font-semibold tabular-nums">{S(f.totalSire)}</td></>}
                {modo === "contable" && <><td className="px-2 py-1 text-right tabular-nums">{S(f.totalContable)}</td><td className="whitespace-nowrap px-2 py-1 text-slate-600">{f.asiento || "—"}</td></>}
                {modo === "dif" && <><td className="px-2 py-1 text-right tabular-nums">{S(f.totalContable)}</td><td className="px-2 py-1 text-right tabular-nums">{S(f.totalSire)}</td><td className="px-2 py-1 text-right font-semibold tabular-nums text-amber-700">{S(f.diferencia)}</td><td className="whitespace-nowrap px-2 py-1 text-slate-600">{f.asiento || "—"}</td></>}
                {modo === "otro" && <><td className="px-2 py-1 text-right tabular-nums">{S(f.totalSire)}</td><td className="whitespace-nowrap px-2 py-1 text-slate-600">{f.asiento || "—"}</td></>}
                <td className="px-2 py-1 text-slate-500">{f.obs}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {lista.total > lista.filas.length && <p className="mt-1 text-[11px] text-slate-500">Se muestran los primeros {N(lista.filas.length)} de {N(lista.total)}. La lista completa está en el Excel.</p>}
    </>
  );
}

export default function ComprasSireRtp() {
  const [archivos, setArchivos] = useState<File[]>([]);
  const [res, setRes] = useState<Resultado | null>(null);
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [avisosError, setAvisosError] = useState<string[]>([]);

  async function analizar(lista: File[]) {
    if (!lista.length) return;
    setBusy(true); setError(null); setAvisosError([]); setRes(null);
    try {
      const fd = new FormData();
      lista.forEach((f) => fd.append("archivo", f));
      const r = await fetch("/api/analisis-compras/compras-sire", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `No se pudo analizar (respuesta ${r.status}).`); setAvisosError(d.avisos ?? []); return; }
      setRes(d); setSel(0);
    } catch { setError("Se cortó la conexión mientras se analizaba. Vuelve a intentarlo."); }
    finally { setBusy(false); }
  }

  const bytes = () => { const bin = atob(res!.descarga.b64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; };
  const bajar = (u8: Uint8Array, nombre: string, tipo: string) => {
    const url = URL.createObjectURL(new Blob([u8 as BlobPart], { type: tipo }));
    const a = document.createElement("a"); a.href = url; a.download = nombre; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  function descargar() { if (res?.descarga) bajar(bytes(), res.descarga.nombre, res.descarga.tipo); }
  function descargarEmpresa(x: Empresa) {
    if (!res?.descarga) return;
    const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    if (res.descarga.tipo !== "application/zip") { bajar(bytes(), res.descarga.nombre, XLSX); return; }
    try { const z = unzipSync(bytes(), { filter: (f) => f.name === x.excel }); if (z[x.excel]) bajar(z[x.excel], x.excel, XLSX); else setError(`No se encontró el Excel de ${x.empresa} en la descarga.`); }
    catch { setError("No se pudo abrir la descarga. Usa «Informes (ZIP)»."); }
  }

  const e = res?.empresas?.[sel];
  const mesesSin = e ? e.porMes.filter((m) => (m.sire !== "ok" && m.sire !== "sin-movimiento") || m.dudoso) : [];
  const pesoMb = archivos.reduce((a, f) => a + f.size, 0) / 1024 / 1024;
  const sum = (f: (m: Mes) => number) => (e ? e.porMes.reduce((a, m) => a + f(m), 0) : 0);

  return (
    <div className="card space-y-4 p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="mr-auto min-w-[16rem] flex-1">
          <h2 className="font-semibold text-slate-800">Registro de Compras (StarSoft) vs Detalle SIRE</h2>
          <p className="mt-1 text-xs text-slate-500">
            Sube el <strong>Registro de Compras</strong> que exporta el sistema contable a Excel (una pestaña por mes: ENE, FEB… o una por empresa).
            Puedes subir <strong>varios Excel a la vez o un ZIP con todo</strong>, de una o varias empresas: cada hoja se reconoce por el RUC y la razón social que trae.
            Cada comprobante se busca en el <strong>Detalle SIRE de compras de todos los meses</strong>: el que ya extrajiste en{" "}
            <a href="/herramientas/detalle-sire" target="_blank" rel="noopener" className="font-semibold text-brand-600 hover:underline">Detalle SIRE</a>{" "}
            (pestaña Compras, «Rango de meses») o los Excel del SIRE que subas en el mismo envío. El informe sale en Excel con el <strong>resumen por mes</strong> y la hoja <strong>«Faltan en contabilidad»</strong>.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <label className={`cursor-pointer text-sm ${archivos.length ? "btn-ghost" : "btn-primary"} ${busy ? "pointer-events-none opacity-50" : ""}`}>
            {busy ? "Analizando…" : archivos.length ? "Cambiar archivos" : "⬆ Subir Excel o ZIP"}
            <input type="file" multiple accept=".xlsx,.xlsm,.zip,.txt,.csv" className="hidden"
              onChange={(ev) => { const f = ev.target.files; if (f && f.length) { const n = Array.from(f); setArchivos(n); void analizar(n); } ev.currentTarget.value = ""; }} />
          </label>
          {archivos.length > 0 && <button className="btn-ghost text-sm" disabled={busy} onClick={() => analizar(archivos)}>↻ Volver a analizar</button>}
          {res?.descarga && <button className="btn-primary text-sm" onClick={descargar}>⬇ {res.empresas.length > 1 ? "Informes (ZIP)" : "Informe en Excel"}</button>}
        </div>
      </div>

      {archivos.length > 0 && (
        <div className="flex flex-wrap gap-2 text-xs">
          {archivos.slice(0, 12).map((f) => <span key={f.name} className="rounded-full bg-slate-100 px-3 py-1 text-slate-600">{f.name}</span>)}
          {archivos.length > 12 && <span className="px-1 py-1 text-slate-400">y {archivos.length - 12} más</span>}
          <span className="px-1 py-1 text-slate-400">{pesoMb.toFixed(1)} MB</span>
        </div>
      )}
      {busy && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Leyendo los registros y cruzando con el SIRE de compras…</p>}
      {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}{avisosError.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs">{avisosError.map((a) => <li key={a}>{a}</li>)}</ul>}</div>}

      {res && (
        <>
          {res.avisos.length > 0 && <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800"><ul className="list-disc pl-4">{res.avisos.map((a) => <li key={a}>{a}</li>)}</ul></div>}

          {res.empresas.length > 1 && (
            <div className="sin-barra overflow-auto rounded-lg border border-slate-200">
              <table className="min-w-full text-[12px]">
                <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                  <tr><th className="px-2 py-1.5 text-left">Empresa</th><th className="px-2 py-1.5 text-right">Comprob. contables</th><th className="px-2 py-1.5 text-right">Comprob. SIRE</th><th className="px-2 py-1.5 text-right">Conciliados</th><th className="px-2 py-1.5 text-right">Dif. monto</th><th className="px-2 py-1.5 text-right">Solo contab.</th><th className="px-2 py-1.5 text-right">Faltan registrar</th><th className="px-2 py-1.5 text-left">SIRE</th><th className="px-2 py-1.5 text-left">SIRE más antiguo</th><th className="px-2 py-1.5"></th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {res.empresas.map((x, i) => {
                    const sin = x.porMes.filter((m) => (m.sire !== "ok" && m.sire !== "sin-movimiento") || m.dudoso).length;
                    return (
                      <tr key={x.clave} className={`cursor-pointer ${i === sel ? "bg-brand-50" : "hover:bg-slate-50"}`} onClick={() => setSel(i)}>
                        <td className="px-2 py-1.5 font-medium text-slate-800">{x.empresa}{x.ruc && <span className="ml-1 font-normal text-slate-400">{x.ruc}</span>}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{N(x.resumen.comprobantesContable)}</td><td className="px-2 py-1.5 text-right tabular-nums">{N(x.resumen.comprobantesSire)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-emerald-700">{N(x.resumen.ok)}</td><td className="px-2 py-1.5 text-right tabular-nums">{N(x.resumen.difMonto)}</td><td className="px-2 py-1.5 text-right tabular-nums">{N(x.resumen.soloContable + x.resumen.sinSire)}</td>
                        <td className={`px-2 py-1.5 text-right font-semibold tabular-nums ${x.resumen.faltaRegistrar ? "text-red-700" : "text-slate-400"}`}>{N(x.resumen.faltaRegistrar)}</td>
                        <td className="px-2 py-1.5">{!x.clienteId && !x.sireSubido ? <span className="rounded bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">No se halló en Clientes</span> : sin ? <span className="rounded bg-red-100 px-2 py-0.5 text-[10px] font-bold text-red-700">Falta en {sin} mes(es)</span> : <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">Completo</span>}</td>
                        <td className={`whitespace-nowrap px-2 py-1.5 text-[11px] ${x.sireMasAntiguo && diasDesde(x.sireMasAntiguo) > 0 ? "font-semibold text-amber-700" : "text-slate-500"}`}>{x.sireMasAntiguo ? `${cuando(x.sireMasAntiguo).slice(0, 10)} · ${hace(x.sireMasAntiguo)}` : "—"}</td>
                        <td className="px-2 py-1.5 text-right"><button className="whitespace-nowrap text-[11px] font-semibold text-brand-600 hover:underline" onClick={(ev) => { ev.stopPropagation(); descargarEmpresa(x); }}>⬇ Excel</button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {e && (
            <div className="space-y-4">
              <div>
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="text-base font-semibold text-slate-800">{e.empresa}{e.ruc && <span className="ml-2 text-sm font-normal text-slate-400">RUC {e.ruc}</span>}</h3>
                  <button className="btn-ghost px-3 py-1 text-xs" onClick={() => descargarEmpresa(e)}>⬇ Excel de esta empresa</button>
                </div>
                <p className="text-xs text-slate-500">
                  {N(e.resumen.hojas)} hoja(s) del registro ·{" "}
                  <span className={e.resumen.lecturaCuadra ? "font-semibold text-emerald-700" : "font-semibold text-red-700"}>{e.resumen.lecturaCuadra ? (e.resumen.pieTotal != null ? "lectura comprobada con la fila de totales de cada hoja" : "las hojas no traen fila de totales para comprobar la lectura") : "la lectura NO coincide con los totales de alguna hoja (ver avisos)"}</span>
                  {" · SIRE: "}{e.sireGuardado} mes(es) de Detalle SIRE{e.sireSubido ? ` y ${e.sireSubido} subido(s)` : ""}
                  {!e.clienteId && <span className="font-semibold text-amber-700"> · no se halló en Clientes</span>}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                {[
                  { t: "Comprobantes en contabilidad", v: N(e.resumen.comprobantesContable), s: `S/ ${S(e.resumen.totalContable)}`, c: "text-slate-800" },
                  { t: "Comprobantes en el SIRE", v: N(e.resumen.comprobantesSire), s: `S/ ${S(e.resumen.totalSire)}`, c: "text-slate-800" },
                  { t: "Conciliados", v: N(e.resumen.ok), s: `${N(e.resumen.difMonto)} con diferencia de monto${e.resumen.numDistinto ? ` · ${N(e.resumen.numDistinto)} con otro número` : ""}`, c: "text-emerald-700" },
                  { t: "Solo en contabilidad", v: N(e.resumen.soloContable + e.resumen.sinSire), s: e.resumen.sinSire ? `${N(e.resumen.sinSire)} sin SIRE del mes (no verificables)` : `S/ ${S(e.resumen.totalNoSire)}`, c: "text-blue-700" },
                  { t: "Faltan registrar", v: N(e.resumen.faltaRegistrar), s: `S/ ${S(e.resumen.totalFalta)} · IGV ${S(e.resumen.igvFalta)}`, c: e.resumen.faltaRegistrar ? "text-red-700" : "text-emerald-700" },
                ].map((k) => (
                  <div key={k.t} className="rounded-lg border border-slate-200 p-3">
                    <div className="text-[11px] uppercase tracking-wide text-slate-500">{k.t}</div>
                    <div className={`text-xl font-semibold tabular-nums ${k.c}`}>{k.v}</div>
                    <div className="text-[11px] text-slate-500">{k.s}</div>
                  </div>
                ))}
              </div>

              {e.avisos.length > 0 && <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800"><ul className="list-disc pl-4">{e.avisos.map((a) => <li key={a}>{a}</li>)}</ul></div>}
              {mesesSin.length > 0 && e.clienteId && (
                <p className="text-xs text-slate-600">
                  Para completar el cruce, extrae el SIRE de compras que falta en{" "}
                  <a className="font-semibold text-brand-600 hover:underline" target="_blank" rel="noopener" href={`/herramientas/detalle-sire?cliente=${e.clienteId}&tab=compras&periodo=${mesesSin[0].periodo}`}>Detalle SIRE</a>{" "}
                  y pulsa «Volver a analizar».
                </p>
              )}

              <div>
                <h4 className="mb-1 text-sm font-semibold text-slate-800">1. Comprobantes de compra por mes</h4>
                <div className="sin-barra overflow-auto rounded-lg border border-slate-200">
                  <table className="min-w-full text-[12px]">
                    <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-2 py-1.5 text-left">Mes</th><th className="px-2 py-1.5 text-right">Comprob. en SIRE</th><th className="px-2 py-1.5 text-right">Están en contabilidad</th><th className="px-2 py-1.5 text-right">Faltan en contabilidad</th>
                        <th className="px-2 py-1.5 text-right">Total SIRE</th><th className="px-2 py-1.5 text-right">Total contable</th><th className="px-2 py-1.5 text-right">Diferencia</th><th className="px-2 py-1.5 text-right">Total que falta</th><th className="px-2 py-1.5 text-right">IGV que falta</th>
                        <th className="px-2 py-1.5 text-left">Resultado</th><th className="px-2 py-1.5 text-right" title="Comprobantes anotados en la hoja de ese mes y su fila de totales">Registro del mes</th><th className="px-2 py-1.5 text-left">SIRE guardado el</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {e.porMes.map((m) => {
                        const hay = m.sire === "ok" || m.sire === "sin-movimiento";
                        return (
                          <tr key={m.periodo}>
                            <td className="whitespace-nowrap px-2 py-1 font-medium text-slate-800">{m.mes}</td>
                            <td className="px-2 py-1 text-right tabular-nums">{hay ? N(m.nSire) : "—"}</td><td className="px-2 py-1 text-right tabular-nums text-emerald-700">{hay ? N(m.enContab) : "—"}</td>
                            <td className={`px-2 py-1 text-right font-semibold tabular-nums ${m.faltan ? "text-red-700" : "text-slate-400"}`}>{hay ? N(m.faltan) : "—"}</td>
                            <td className="px-2 py-1 text-right tabular-nums">{hay ? S(m.totalSire) : "—"}</td><td className="px-2 py-1 text-right tabular-nums">{hay ? S(m.totalContab) : "—"}</td>
                            <td className={`px-2 py-1 text-right tabular-nums ${hay && Math.abs(m.totalSire - m.totalContab) > 0.005 ? "font-semibold text-amber-700" : "text-emerald-700"}`}>{hay ? S(m.totalSire - m.totalContab) : "—"}</td>
                            <td className="px-2 py-1 text-right tabular-nums">{hay ? S(m.totalFalta) : "—"}</td><td className="px-2 py-1 text-right tabular-nums">{hay ? S(m.igvFalta) : "—"}</td>
                            <td className="whitespace-nowrap px-2 py-1"><span className={`rounded px-2 py-0.5 text-[10px] font-bold ${!hay ? SIT[m.sire]?.c ?? "bg-red-100 text-red-700" : m.faltan || m.dudoso ? "bg-red-100 text-red-700" : resultado(m) === "Completo" || m.sire === "sin-movimiento" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>{hay ? resultado(m) : SIT[m.sire]?.t ?? "Falta el SIRE"}</span></td>
                            <td className="whitespace-nowrap px-2 py-1 text-right text-[11px] tabular-nums text-slate-500">{m.hayRegistro ? <>{N(m.nRegistro)} · {S(m.pieRegistro ?? m.totalRegistro)}{m.registroCuadra === false && <span className="ml-1 font-semibold text-red-700">no cuadra</span>}</> : <span className="font-semibold text-amber-700">no se subió</span>}</td>
                            <td className="whitespace-nowrap px-2 py-1 text-[11px]">
                              {m.origen === "subido" ? <span className="text-slate-500">Subido en este envío</span>
                                : m.guardado ? <><span className="text-slate-600">{cuando(m.guardado)}</span> <span className={diasDesde(m.guardado) === 0 ? "font-semibold text-emerald-700" : "font-semibold text-amber-700"}>· {hace(m.guardado)}</span></>
                                : <span className="text-slate-400">—</span>}
                            </td>
                          </tr>
                        );
                      })}
                      {e.anteriores.n > 0 && (
                        <tr className="text-slate-500">
                          <td className="px-2 py-1 font-medium">Meses anteriores</td><td className="px-2 py-1 text-right tabular-nums">{N(e.anteriores.n)}</td><td className="px-2 py-1 text-right tabular-nums">{N(e.anteriores.n)}</td><td className="px-2 py-1 text-right tabular-nums">0</td>
                          <td className="px-2 py-1 text-right tabular-nums">{S(e.anteriores.totalSire)}</td><td className="px-2 py-1 text-right tabular-nums">{S(e.anteriores.totalContab)}</td><td className="px-2 py-1 text-right tabular-nums">{S(e.anteriores.totalSire - e.anteriores.totalContab)}</td>
                          <td className="px-2 py-1 text-right">0.00</td><td className="px-2 py-1 text-right">0.00</td><td className="px-2 py-1 text-[11px]" colSpan={3}>Emitidos antes y registrados en este periodo</td>
                        </tr>
                      )}
                      <tr className="bg-slate-50 font-semibold">
                        <td className="px-2 py-1.5 text-slate-800">Total</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{N(sum((m) => m.nSire) + e.anteriores.n)}</td><td className="px-2 py-1.5 text-right tabular-nums">{N(sum((m) => m.enContab) + e.anteriores.n)}</td><td className="px-2 py-1.5 text-right tabular-nums">{N(sum((m) => m.faltan))}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{S(sum((m) => m.totalSire) + e.anteriores.totalSire)}</td><td className="px-2 py-1.5 text-right tabular-nums">{S(sum((m) => m.totalContab) + e.anteriores.totalContab)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{S(sum((m) => m.totalSire - m.totalContab) + e.anteriores.totalSire - e.anteriores.totalContab)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{S(sum((m) => m.totalFalta))}</td><td className="px-2 py-1.5 text-right tabular-nums">{S(sum((m) => m.igvFalta))}</td>
                        <td></td><td className="px-2 py-1.5 text-right text-[11px] tabular-nums">{N(e.resumen.comprobantesContable)} · {S(e.resumen.pieTotal ?? e.resumen.totalContable)}</td><td></td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p className="mt-1 text-[11px] text-slate-500">Importes con IGV, en soles. «Están en contabilidad» cuenta el comprobante aunque se haya registrado en otro mes. El cruce es por tipo, serie, número y RUC del proveedor.</p>
              </div>

              {/* Lo que falta registrar */}
              <div className={`rounded-lg border p-3 ${e.faltan.total ? "border-red-200 bg-red-50/40" : "border-emerald-200 bg-emerald-50/50"}`}>
                <h4 className={`text-sm font-semibold ${e.faltan.total ? "text-red-700" : "text-emerald-800"}`}>
                  {e.faltan.total ? `A. En el SIRE y no en contabilidad: falta registrar (${N(e.faltan.total)})` : "A. No falta registrar ningún comprobante del SIRE"}
                </h4>
                <p className="mb-2 text-xs text-slate-600">
                  {e.faltan.total
                    ? <>Base S/ {S(e.resumen.baseFalta)} · IGV S/ {S(e.resumen.igvFalta)} · total S/ {S(e.resumen.totalFalta)}.</>
                    : mesesSin.length ? "Todo lo del SIRE disponible está en contabilidad, pero faltan meses del SIRE por revisar." : "Todo lo que figura en el SIRE de esos meses está en el registro de compras."}
                </p>
                <Tabla lista={e.faltan} modo="faltan" />
              </div>

              {e.soloContable.total > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/40 p-3">
                  <h4 className="text-sm font-semibold text-amber-800">B. En contabilidad y no en el SIRE ({N(e.soloContable.total)})</h4>
                  <p className="mb-2 text-xs text-slate-600">
                    Total S/ {S(e.resumen.totalNoSire)}: {e.noEnSire.map((g) => `${g.tipo} ${N(g.n)}${g.situacion.startsWith("Sin") ? " (sin SIRE del mes)" : ""}`).join(" · ")}.
                  </p>
                  <Tabla lista={e.soloContable} modo="contable" />
                </div>
              )}
              {e.diferencias.total > 0 && <div><h4 className="mb-1 text-sm font-semibold text-amber-700">C. Diferencias de monto: mismo comprobante, importe distinto ({N(e.diferencias.total)})</h4><Tabla lista={e.diferencias} modo="dif" /></div>}
              {e.otroNumero.total > 0 && (
                <div className="rounded-lg border border-violet-200 bg-violet-50/40 p-3">
                  <h4 className="text-sm font-semibold text-violet-800">D. Registrados con otra serie o número: verificar digitación ({N(e.otroNumero.total)})</h4>
                  <p className="mb-2 text-xs text-slate-600">Mismo proveedor, mismo importe y fecha cercana, pero con otra serie o número. No se cuentan como faltantes.</p>
                  <Tabla lista={e.otroNumero} modo="otro" />
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
