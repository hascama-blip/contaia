"use client";

import { useState } from "react";
import { unzipSync } from "fflate";

// Ingresos contables (reporte "Movimientos acumulado por cuentas", cuenta 70 · Ventas) vs Detalle SIRE de ventas
// de TODOS los meses. Se sube un ZIP con todo o varios archivos; cada empresa se reconoce por su nombre.
// El informe termina con los comprobantes que FALTAN REGISTRAR (están en el SIRE y no en contabilidad).

interface Fila { estado: string; tipo: string; serie: string; numero: string; documento: string; fechaContable: string; mesRegistro: number; baseContable: number | null; periodoSire: string; fechaSire: string; rucCliente: string; cliente: string; baseSire: number | null; igvSire: number | null; totalSire: number | null; diferencia: number | null; obs: string; asiento?: string; numeroContable?: string }
interface Lista { total: number; filas: Fila[] }
interface Mes { periodo: string; mes: string; sire: string; nota: string; origen: string; guardado: string; debePdf: number | null; haberPdf: number | null; netoPdf: number | null; difTotal: number | null; nContable: number; baseContable: number; nSire: number; baseSire: number; diferencia: number; ok: number; difMonto: number; numDistinto: number; soloContable: number; sinSire: number; faltaRegistrar: number; baseFalta: number }
interface Empresa {
  libro: "ventas" | "compras"; otrosGrupos?: { grupo: string; n: number; importe: number }[];
  /** De dónde sale la diferencia de cada mes (solo los meses con diferencia). */
  desglose?: { periodo: string; mes: string; diferencia: number; suma: number; items: { concepto: string; comprobante: string; documento: string; asiento: string; fecha: string; contable: number | null; sire: number | null; importe: number; detalle: string }[] }[];
  clave: string; empresa: string; ruc: string; clienteId: string | null; excel: string; sireMasAntiguo: string; archivos: string[]; sireSubido: number; sireGuardado: number; titulo: string; anio: number; cuentas: string[]; avisos: string[]; otros: number;
  resumen: { comprobantesContable: number; baseContable: number; comprobantesSire: number; baseSire: number; ok: number; difMonto: number; numDistinto: number; soloContable: number; sinSire: number; faltaRegistrar: number; baseFaltaRegistrar: number; igvFaltaRegistrar: number; totalFaltaRegistrar: number; otros: number; baseOtros: number; lecturaCuadra: boolean; paginas: number };
  porMes: Mes[]; diferencias: Lista; soloContable: Lista; faltan: Lista; otroNumero?: Lista;
}
interface Resultado { archivos: number; avisos: string[]; empresas: Empresa[]; descarga: { nombre: string; tipo: string; b64: string } }

const S = (n: number | null | undefined) => (n == null ? "—" : n.toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const N = (n: number) => n.toLocaleString("es-PE");
const dmy = (f: string) => (/^\d{4}-\d{2}-\d{2}/.test(f) ? `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(0, 4)}` : f || "—");
const TIPO: Record<string, string> = { "1": "Factura", "3": "Boleta", "7": "N. crédito", "8": "N. débito", "12": "Ticket", "14": "Recibo serv." };
const MESES = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Set", "Oct", "Nov", "Dic"];
const per = (p: string) => (/^\d{6}$/.test(p) ? `${MESES[Number(p.slice(4)) - 1]} ${p.slice(0, 4)}` : "—");
const DIA = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Lima" });
/** Hace cuántos días (calendario de Lima) se guardó ese Detalle SIRE. */
const diasDesde = (iso: string) => Math.max(0, Math.round((new Date(DIA(new Date().toISOString())).getTime() - new Date(DIA(iso)).getTime()) / 86400000));
const cuando = (iso: string) => { try { return new Date(iso).toLocaleString("es-PE", { timeZone: "America/Lima", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }); } catch { return iso; } };
const hace = (iso: string) => { const d = diasDesde(iso); return d === 0 ? "hoy" : d === 1 ? "ayer" : `hace ${d} días`; };
const SIT: Record<string, { t: string; c: string }> = {
  ok: { t: "SIRE disponible", c: "bg-emerald-100 text-emerald-800" }, "sin-movimiento": { t: "SIRE sin movimiento", c: "bg-slate-100 text-slate-600" },
  falta: { t: "Falta el SIRE", c: "bg-red-100 text-red-700" }, incompleto: { t: "SIRE incompleto", c: "bg-red-100 text-red-700" }, ilegible: { t: "SIRE ilegible", c: "bg-red-100 text-red-700" },
};

function Tabla({ lista, modo }: { lista: Lista; modo: "faltan" | "contable" | "dif" | "otro" }) {
  if (!lista.total) return null;
  return (
    <>
      <div className="sin-barra max-h-80 overflow-auto rounded-lg border border-slate-200">
        <table className="min-w-full text-[12px]">
          <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-2 py-1.5 text-left">{modo === "otro" ? "Comprobante en el SIRE" : "Comprobante"}</th>
              {modo === "otro" && <th className="px-2 py-1.5 text-left">En contabilidad figura como</th>}
              {modo !== "faltan" && <><th className="px-2 py-1.5 text-left" title="Sub.-Comp. del sistema contable">Asiento</th><th className="px-2 py-1.5 text-left">Fecha contable</th><th className="px-2 py-1.5 text-right">Valor contable (sin IGV)</th></>}
              {modo !== "contable" && <><th className="px-2 py-1.5 text-left">SIRE</th><th className="px-2 py-1.5 text-left">Cliente / proveedor</th><th className="px-2 py-1.5 text-right">Valor SIRE (sin IGV)</th></>}
              {modo === "faltan" && <><th className="px-2 py-1.5 text-right">IGV</th><th className="px-2 py-1.5 text-right">Total</th></>}
              {modo === "dif" && <th className="px-2 py-1.5 text-right">Diferencia</th>}
              <th className="px-2 py-1.5 text-left">Observación</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lista.filas.map((f, i) => (
              <tr key={i}>
                <td className="whitespace-nowrap px-2 py-1 font-medium text-slate-800">{TIPO[f.tipo] ?? (f.tipo && f.tipo !== "0" ? `Tipo ${f.tipo}` : "Tipo 00")} {f.serie}-{f.numero}{modo !== "otro" && f.documento && <span className="ml-1 font-normal text-slate-400" title="Como figura en el reporte contable">{f.documento}</span>}</td>
                {modo === "otro" && <td className="whitespace-nowrap px-2 py-1 font-semibold text-violet-700">{f.numeroContable} <span className="font-normal text-slate-400">{f.documento}</span></td>}
                {modo !== "faltan" && <><td className="whitespace-nowrap px-2 py-1 text-slate-600">{f.asiento || "—"}</td><td className="px-2 py-1 text-slate-600">{dmy(f.fechaContable)}</td><td className="px-2 py-1 text-right tabular-nums">{S(f.baseContable)}</td></>}
                {modo !== "contable" && <><td className="whitespace-nowrap px-2 py-1 text-slate-600">{dmy(f.fechaSire)} · {per(f.periodoSire)}</td><td className="px-2 py-1 text-slate-600">{f.rucCliente ? `${f.rucCliente} · ` : ""}{f.cliente || "—"}</td><td className="px-2 py-1 text-right tabular-nums">{S(f.baseSire)}</td></>}
                {modo === "faltan" && <><td className="px-2 py-1 text-right tabular-nums">{S(f.igvSire)}</td><td className="px-2 py-1 text-right tabular-nums">{S(f.totalSire)}</td></>}
                {modo === "dif" && <td className="px-2 py-1 text-right font-semibold tabular-nums text-amber-700">{S(f.diferencia)}</td>}
                <td className="px-2 py-1 text-slate-500">{modo === "faltan" && !/otra cuenta|cuenta \d/.test(f.obs) ? "" : f.obs}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {lista.total > lista.filas.length && <p className="mt-1 text-[11px] text-slate-500">Se muestran los primeros {N(lista.filas.length)} de {N(lista.total)}. La lista completa está en el Excel.</p>}
    </>
  );
}

export default function IngresosSireRtp() {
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
      const r = await fetch("/api/analisis-compras/ingresos", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setError(d.error ?? `No se pudo analizar (respuesta ${r.status}). Si el archivo es muy grande, súbelo por partes.`); setAvisosError(d.avisos ?? []); return; }
      setRes(d); setSel(0);
    } catch { setError("Se cortó la conexión mientras se analizaba. Vuelve a intentarlo; si el PDF es muy grande, súbelo en un ZIP."); }
    finally { setBusy(false); }
  }

  const bytes = () => { const bin = atob(res!.descarga.b64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; };
  const bajar = (u8: Uint8Array, nombre: string, tipo: string) => {
    const url = URL.createObjectURL(new Blob([u8 as BlobPart], { type: tipo }));
    const a = document.createElement("a"); a.href = url; a.download = nombre; a.click(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  };
  /** Todos los informes: un Excel si es una empresa; un ZIP con un Excel por empresa si son varias. */
  function descargar() { if (res?.descarga) bajar(bytes(), res.descarga.nombre, res.descarga.tipo); }
  /** El Excel de UNA empresa (se saca del ZIP que ya vino en la respuesta). */
  function descargarEmpresa(x: Empresa) {
    if (!res?.descarga) return;
    const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    if (res.descarga.tipo !== "application/zip") { bajar(bytes(), res.descarga.nombre, XLSX); return; }
    try { const z = unzipSync(bytes(), { filter: (f) => f.name === x.excel }); if (z[x.excel]) bajar(z[x.excel], x.excel, XLSX); else setError(`No se encontró el Excel de ${x.empresa} en la descarga.`); }
    catch { setError("No se pudo abrir la descarga. Usa «Informes (ZIP)»."); }
  }

  const e = res?.empresas?.[sel];
  const compras = e?.libro === "compras";
  const mesesSin = e ? e.porMes.filter((m) => m.sire !== "ok" && m.sire !== "sin-movimiento") : [];
  const pesoMb = archivos.reduce((a, f) => a + f.size, 0) / 1024 / 1024;

  return (
    <div className="card space-y-4 p-5">
      <div className="flex flex-wrap items-start gap-3">
        <div className="mr-auto min-w-[16rem] flex-1">
          <h2 className="font-semibold text-slate-800">Ventas y compras contables (reporte por cuentas) vs Detalle SIRE</h2>
          <p className="mt-1 text-xs text-slate-500">
            Sube el reporte <strong>«Movimientos acumulado por cuentas»</strong> que imprime el sistema contable (PDF, aunque tenga más de mil hojas, o su Excel):
            el de la <strong>cuenta 70 · Ventas</strong> y/o el de las <strong>cuentas de compras y gastos</strong> (92, 94, 95, 97…). Se reconoce solo cuál es cuál.
            Puedes subir <strong>varios archivos a la vez o un ZIP con todo</strong>, de una o varias empresas: cada uno se reconoce por el nombre de la empresa que trae.
            Cada comprobante se busca por <strong>factura, fecha y monto</strong> en el <strong>Detalle SIRE de todos los meses</strong> del reporte (ventas o compras): el que ya extrajiste en{" "}
            <a href="/herramientas/detalle-sire" target="_blank" rel="noopener" className="font-semibold text-brand-600 hover:underline">Detalle SIRE</a>{" "}
            (usa «Rango de meses») o los Excel del SIRE que subas en el mismo envío. Se compara el <strong>valor sin IGV</strong> y el informe termina con los comprobantes que <strong>faltan registrar</strong>.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <label className={`cursor-pointer text-sm ${archivos.length ? "btn-ghost" : "btn-primary"} ${busy ? "pointer-events-none opacity-50" : ""}`}>
            {busy ? "Analizando…" : archivos.length ? "Cambiar archivos" : "⬆ Subir PDF, Excel o ZIP"}
            <input type="file" multiple accept=".pdf,.xlsx,.xlsm,.zip,.txt,.csv" className="hidden"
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
      {busy && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">Leyendo los archivos y cruzando con el SIRE… Un PDF de mil hojas puede tardar uno o dos minutos; no cierres la página.</p>}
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
                    const sin = x.porMes.filter((m) => m.sire !== "ok" && m.sire !== "sin-movimiento").length;
                    return (
                      <tr key={x.clave} className={`cursor-pointer ${i === sel ? "bg-brand-50" : "hover:bg-slate-50"}`} onClick={() => setSel(i)}>
                        <td className="px-2 py-1.5 font-medium text-slate-800"><span className={`mr-2 rounded px-1.5 py-0.5 text-[10px] font-bold ${x.libro === "compras" ? "bg-indigo-100 text-indigo-800" : "bg-sky-100 text-sky-800"}`}>{x.libro === "compras" ? "COMPRAS" : "VENTAS"}</span>{x.empresa}{x.ruc && <span className="ml-1 font-normal text-slate-400">{x.ruc}</span>}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{N(x.resumen.comprobantesContable)}</td><td className="px-2 py-1.5 text-right tabular-nums">{N(x.resumen.comprobantesSire)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums text-emerald-700">{N(x.resumen.ok)}</td><td className="px-2 py-1.5 text-right tabular-nums">{N(x.resumen.difMonto)}</td><td className="px-2 py-1.5 text-right tabular-nums">{N(x.resumen.soloContable)}</td>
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
                  <h3 className="text-base font-semibold text-slate-800"><span className={`mr-2 rounded px-2 py-0.5 align-middle text-[11px] font-bold ${compras ? "bg-indigo-100 text-indigo-800" : "bg-sky-100 text-sky-800"}`}>{compras ? "COMPRAS Y GASTOS" : "VENTAS"}</span>{e.empresa}{e.ruc && <span className="ml-2 text-sm font-normal text-slate-400">RUC {e.ruc}</span>}</h3>
                  <button className="btn-ghost px-3 py-1 text-xs" onClick={() => descargarEmpresa(e)}>⬇ Excel de esta empresa</button>
                </div>
                <p className="text-xs text-slate-500">
                  {e.titulo || `Año ${e.anio}`}{e.resumen.paginas ? ` · ${N(e.resumen.paginas)} página(s)` : ""} · cuenta(s) {e.cuentas.join(", ") || "70"} ·{" "}
                  <span className={e.resumen.lecturaCuadra ? "font-semibold text-emerald-700" : "font-semibold text-red-700"}>{e.resumen.lecturaCuadra ? "lectura comprobada con los «Total del Mes» del reporte" : "la lectura NO coincide con todos los totales del reporte (ver avisos)"}</span>
                  {" · SIRE: "}{e.sireGuardado} mes(es) de Detalle SIRE{e.sireSubido ? ` y ${e.sireSubido} subido(s)` : ""}
                  {!e.clienteId && <span className="font-semibold text-amber-700"> · no se halló en Clientes con ese nombre</span>}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                {[
                  { t: "Comprobantes en contabilidad", v: N(e.resumen.comprobantesContable), s: `S/ ${S(e.resumen.baseContable)}`, c: "text-slate-800" },
                  { t: "Comprobantes en el SIRE", v: N(e.resumen.comprobantesSire), s: `S/ ${S(e.resumen.baseSire)}`, c: "text-slate-800" },
                  { t: "Conciliados", v: N(e.resumen.ok), s: `${N(e.resumen.difMonto)} con diferencia de monto${e.resumen.numDistinto ? ` · ${N(e.resumen.numDistinto)} con otro número` : ""}`, c: "text-emerald-700" },
                  { t: "Solo en contabilidad", v: N(e.resumen.soloContable), s: e.resumen.sinSire ? `${N(e.resumen.sinSire)} sin SIRE del mes` : "no están en el SIRE", c: "text-blue-700" },
                  { t: "Faltan registrar", v: N(e.resumen.faltaRegistrar), s: `S/ ${S(e.resumen.baseFaltaRegistrar)} sin IGV`, c: e.resumen.faltaRegistrar ? "text-red-700" : "text-emerald-700" },
                ].map((k) => (
                  <div key={k.t} className="rounded-lg border border-slate-200 p-3">
                    <div className="text-[11px] uppercase tracking-wide text-slate-500">{k.t}</div>
                    <div className={`text-xl font-bold tabular-nums ${k.c}`}>{k.v}</div>
                    <div className="text-[11px] text-slate-500">{k.s}</div>
                  </div>
                ))}
              </div>

              {e.avisos.length > 0 && <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800"><ul className="list-disc pl-4">{e.avisos.map((a) => <li key={a}>{a}</li>)}</ul></div>}
              <p className="text-xs text-slate-500">
                Este análisis <strong>no consulta SUNAT</strong>: usa el Detalle SIRE guardado en la fecha que indica cada mes (columna «SIRE guardado el»). Para actualizar un mes ya guardado,{" "}
                {e.clienteId ? <a className="font-semibold text-brand-600 hover:underline" target="_blank" rel="noopener" href={`/herramientas/detalle-sire?cliente=${e.clienteId}&tab=${e.libro}`}>ábrelo en Detalle SIRE</a> : "ábrelo en Detalle SIRE"}, marca <strong>«Refrescar»</strong>, extrae (también sirve con «Rango de meses») y pulsa «Volver a analizar».
              </p>
              {mesesSin.length > 0 && e.clienteId && (
                <p className="text-xs text-slate-600">
                  Para completar: <a className="font-semibold text-brand-600 hover:underline" target="_blank" rel="noopener" href={`/herramientas/detalle-sire?cliente=${e.clienteId}&tab=${e.libro}&periodo=${mesesSin[0].periodo}`}>extrae en Detalle SIRE ({e.libro}) los meses que faltan →</a> y pulsa «Volver a analizar».
                </p>
              )}

              <div className="sin-barra overflow-auto rounded-lg border border-slate-200">
                <table className="min-w-full text-[12px]">
                  <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-2 py-1.5 text-left">Mes</th><th className="px-2 py-1.5 text-right">Comprob. contab.</th>
                      <th className="px-2 py-1.5 text-right" title="«Total del Mes» que imprime el reporte del sistema contable">Debe (reporte)</th><th className="px-2 py-1.5 text-right">Haber (reporte)</th>
                      <th className="px-2 py-1.5 text-right" title="Haber − Debe del «Total del Mes» del reporte">Total sistema contable</th>
                      <th className="px-2 py-1.5 text-right">Comprob. SIRE</th><th className="px-2 py-1.5 text-right">Total SIRE (sin IGV)</th><th className="px-2 py-1.5 text-right">Diferencia</th>
                      <th className="px-2 py-1.5 text-right">Concil.</th><th className="px-2 py-1.5 text-right">Dif.</th><th className="px-2 py-1.5 text-right">Solo contab.</th><th className="px-2 py-1.5 text-right">Faltan registrar</th>
                      <th className="px-2 py-1.5 text-left">SIRE del mes</th><th className="px-2 py-1.5 text-left">SIRE guardado el</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {e.porMes.map((m) => {
                      const hay = m.sire === "ok" || m.sire === "sin-movimiento";
                      return (
                        <tr key={m.periodo}>
                          <td className="whitespace-nowrap px-2 py-1 font-medium text-slate-800">{m.mes}</td>
                          <td className="px-2 py-1 text-right tabular-nums">{N(m.nContable)}</td>
                          <td className="px-2 py-1 text-right tabular-nums text-slate-500">{S(m.debePdf)}</td><td className="px-2 py-1 text-right tabular-nums text-slate-500">{S(m.haberPdf)}</td>
                          <td className="px-2 py-1 text-right font-semibold tabular-nums">{S(m.netoPdf ?? m.baseContable)}</td>
                          <td className="px-2 py-1 text-right tabular-nums">{hay ? N(m.nSire) : "—"}</td><td className="px-2 py-1 text-right font-semibold tabular-nums">{hay ? S(m.baseSire) : "—"}</td>
                          <td className={`px-2 py-1 text-right tabular-nums ${m.difTotal != null && Math.abs(m.difTotal) > 1 ? "font-semibold text-amber-700" : "text-emerald-700"}`}>{S(m.difTotal)}</td>
                          <td className="px-2 py-1 text-right tabular-nums text-emerald-700">{N(m.ok)}</td><td className="px-2 py-1 text-right tabular-nums">{N(m.difMonto)}</td><td className="px-2 py-1 text-right tabular-nums">{N(m.soloContable + m.sinSire)}</td>
                          <td className={`px-2 py-1 text-right font-semibold tabular-nums ${m.faltaRegistrar ? "text-red-700" : "text-slate-400"}`}>{N(m.faltaRegistrar)}</td>
                          <td className="px-2 py-1"><span className={`whitespace-nowrap rounded px-2 py-0.5 text-[10px] font-bold ${SIT[m.sire]?.c ?? ""}`}>{SIT[m.sire]?.t ?? m.sire}</span>{m.nota && !hay && <span className="ml-1 text-[11px] text-slate-400">{m.nota}</span>}</td>
                          <td className="whitespace-nowrap px-2 py-1 text-[11px]">
                            {m.origen === "subido" ? <span className="text-slate-500">Subido en este envío</span>
                              : m.guardado ? <><span className="text-slate-600">{cuando(m.guardado)}</span> <span className={diasDesde(m.guardado) === 0 ? "font-semibold text-emerald-700" : "font-semibold text-amber-700"}>· {hace(m.guardado)}</span></>
                              : <span className="text-slate-400">—</span>}
                          </td>
                        </tr>
                      );
                    })}
                    {(() => {
                      const con = e.porMes.filter((m) => m.sire === "ok" || m.sire === "sin-movimiento");
                      const sum = (f: (m: Mes) => number) => e.porMes.reduce((a, m) => a + f(m), 0);
                      return (
                        <tr className="bg-slate-50 font-semibold">
                          <td className="px-2 py-1.5 text-slate-800">Total</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{N(sum((m) => m.nContable))}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{S(sum((m) => m.debePdf ?? 0))}</td><td className="px-2 py-1.5 text-right tabular-nums">{S(sum((m) => m.haberPdf ?? 0))}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{S(sum((m) => m.netoPdf ?? m.baseContable))}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{N(con.reduce((a, m) => a + m.nSire, 0))}</td><td className="px-2 py-1.5 text-right tabular-nums">{S(con.reduce((a, m) => a + m.baseSire, 0))}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{S(con.reduce((a, m) => a + (m.difTotal ?? 0), 0))}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{N(sum((m) => m.ok))}</td><td className="px-2 py-1.5 text-right tabular-nums">{N(sum((m) => m.difMonto))}</td><td className="px-2 py-1.5 text-right tabular-nums">{N(sum((m) => m.soloContable + m.sinSire))}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{N(sum((m) => m.faltaRegistrar))}</td><td colSpan={2}></td>
                        </tr>
                      );
                    })()}
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-slate-500">
                {compras
                  ? <>«Total sistema contable» es el <strong>Total del Mes</strong> que imprime el reporte (Debe − Haber) e incluye recibos por honorarios, vouchers de banco y ajustes, que no van en el SIRE; por eso la «Diferencia» compara solo los comprobantes (facturas, boletas, recibos de servicios y notas) con el SIRE. El cruce es por factura, fecha y monto.</>
                  : <>«Total sistema contable» es el <strong>Total del Mes</strong> que imprime el reporte (Haber − Debe); «Total SIRE» es el valor de venta (sin IGV) de los comprobantes del SIRE de ese mes. Para el cruce solo se usan las columnas Documento, fecha del documento, Debe y Haber del reporte.</>}
              </p>

              {(e.desglose?.length ?? 0) > 0 && (
                <details className="rounded-lg border border-slate-200 bg-white">
                  <summary className="cursor-pointer px-3 py-2 text-sm font-semibold text-slate-800">Desglose de la diferencia de cada mes: de dónde sale <span className="font-normal text-slate-500">({e.desglose!.length} mes(es) con diferencia)</span></summary>
                  <div className="space-y-3 border-t border-slate-200 p-3">
                    <p className="text-[11px] text-slate-500">Importe positivo: contabilidad tiene más que el SIRE; negativo: el SIRE tiene más. Cada mes cierra con la suma, que es la «Diferencia» del cuadro de arriba. También va en la hoja Resumen del Excel.</p>
                    {e.desglose!.map((m) => (
                      <div key={m.periodo} className="sin-barra overflow-auto rounded-lg border border-slate-200">
                        <table className="min-w-full text-[12px]">
                          <thead>
                            <tr className="bg-sky-50 text-slate-800"><th colSpan={5} className="px-2 py-1.5 text-left font-semibold">{m.mes} — diferencia del mes</th><th className="px-2 py-1.5 text-right font-semibold tabular-nums">{S(m.diferencia)}</th><th colSpan={2} /></tr>
                            <tr className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500"><th className="px-2 py-1 text-left">De dónde sale</th><th className="px-2 py-1 text-left">Comprobante</th><th className="px-2 py-1 text-left">Fecha</th><th className="px-2 py-1 text-right">Valor contab.</th><th className="px-2 py-1 text-right">Valor SIRE</th><th className="px-2 py-1 text-right">Explica (S/)</th><th className="px-2 py-1 text-left">Asiento</th><th className="px-2 py-1 text-left">Detalle</th></tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {m.items.map((i, k) => (
                              <tr key={k}>
                                <td className="min-w-[17rem] px-2 py-1 text-slate-700">{i.concepto}</td><td className="whitespace-nowrap px-2 py-1 font-medium text-slate-800">{i.comprobante || i.documento}</td><td className="whitespace-nowrap px-2 py-1 text-slate-600">{i.fecha ? dmy(i.fecha) : ""}</td>
                                <td className="px-2 py-1 text-right tabular-nums">{i.contable == null ? "" : S(i.contable)}</td><td className="px-2 py-1 text-right tabular-nums">{i.sire == null ? "" : S(i.sire)}</td>
                                <td className={`px-2 py-1 text-right font-semibold tabular-nums ${Math.abs(i.importe) > 1 ? "text-red-700" : "text-slate-800"}`}>{S(i.importe)}</td><td className="whitespace-nowrap px-2 py-1 text-slate-600">{i.asiento}</td><td className="px-2 py-1 text-slate-500">{i.detalle}</td>
                              </tr>
                            ))}
                            <tr className="bg-slate-50 font-semibold"><td colSpan={5} className="px-2 py-1.5">Suma del desglose de {m.mes}</td><td className="px-2 py-1.5 text-right tabular-nums">{S(m.suma)}</td><td colSpan={2} className="px-2 py-1.5 text-[11px] font-normal text-slate-500">{Math.abs(m.suma - m.diferencia) < 0.005 ? "= diferencia del mes" : "no coincide con la diferencia del mes"}</td></tr>
                          </tbody>
                        </table>
                      </div>
                    ))}
                  </div>
                </details>
              )}

              {e.diferencias.total > 0 && <div><h4 className="mb-1 text-sm font-semibold text-amber-700">Con diferencia de monto ({N(e.diferencias.total)})</h4><Tabla lista={e.diferencias} modo="dif" /></div>}
              {(e.otroNumero?.total ?? 0) > 0 && <div className="rounded-lg border border-violet-200 bg-violet-50/40 p-3">
                <h4 className="text-sm font-semibold text-violet-800">Registrados con otro número: verificar digitación ({N(e.otroNumero!.total)})</h4>
                <p className="mb-2 text-xs text-slate-600">Están en el SIRE y contabilidad tiene un asiento del mismo tipo y serie, el mismo importe y fecha cercana, pero con otro número. No se cuentan como faltantes: revisa en el sistema contable el asiento indicado.</p>
                <Tabla lista={e.otroNumero!} modo="otro" />
              </div>}
              {e.soloContable.total > 0 && <div><h4 className="mb-1 text-sm font-semibold text-blue-700">Solo en contabilidad, no están en el SIRE ({N(e.soloContable.total)})</h4><Tabla lista={e.soloContable} modo="contable" /></div>}
              {e.otros > 0 && (
                <div className="rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-2 text-xs text-slate-600">
                  <p>{N(e.otros)} movimiento(s) {compras ? "no son comprobantes del Registro de Compras y no se cruzan" : "de la cuenta no son comprobantes de venta (ajustes u otros)"}: están en la hoja «Otros movimientos» del Excel.</p>
                  {(e.otrosGrupos?.length ?? 0) > 0 && <ul className="mt-1 list-disc pl-4">{e.otrosGrupos!.map((g) => <li key={g.grupo}>{g.grupo}: <strong>{N(g.n)}</strong> · S/ {S(g.importe)}</li>)}</ul>}
                </div>
              )}

              {/* Al final: lo que falta registrar en contabilidad */}
              <div className={`rounded-lg border p-3 ${e.faltan.total ? "border-red-200 bg-red-50/40" : "border-emerald-200 bg-emerald-50/50"}`}>
                <h4 className={`text-sm font-semibold ${e.faltan.total ? "text-red-700" : "text-emerald-800"}`}>
                  {e.faltan.total ? `Comprobantes que FALTAN REGISTRAR en contabilidad (${N(e.faltan.total)})` : "No falta registrar ningún comprobante"}
                </h4>
                <p className="mb-2 text-xs text-slate-600">
                  {e.faltan.total
                    ? <>Están en el SIRE y no en {compras ? "las cuentas de gasto del reporte (una compra llevada a un activo o a existencias no aparece en este reporte)" : "la cuenta 70 del reporte"}: valor sin IGV S/ {S(e.resumen.baseFaltaRegistrar)} · IGV S/ {S(e.resumen.igvFaltaRegistrar)} · total S/ {S(e.resumen.totalFaltaRegistrar)}.</>
                    : mesesSin.length ? "Todo lo del SIRE disponible está en contabilidad, pero faltan meses del SIRE por revisar." : compras ? "Todo lo que figura en el SIRE de esos meses está en las cuentas del reporte." : "Todo lo que figura en el SIRE de esos meses está en la cuenta 70."}
                </p>
                <Tabla lista={e.faltan} modo="faltan" />
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
