"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { armarPlame, type PrestadorPlame, type ReciboEntrada, type ReciboPlame } from "@/lib/plameHonorarios";

const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Setiembre", "Octubre", "Noviembre", "Diciembre"];
const soles = (n: number) => `S/ ${Number(n || 0).toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ESTADOS = ["NO ANULADO", "PENDIENTE DE PAGO", "ANULADO", "REVERTIDO"];

async function bajar(res: Response, porDefecto: string) {
  const blob = await res.blob();
  const nombre = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? porDefecto;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = nombre;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}

// Honorarios → archivos de importación del PDT PLAME (PS 4ta categoría):
// 0601AAAAMM<RUC>.ps4 (prestadores) y .4ta (comprobantes). No consulta SUNAT:
// parte de los recibos ya extraídos (`recibosIniciales`) o del "Detalle en Excel".
export default function PlamePanel({ ruc, razonSocial, recibosIniciales, permitirSubir = true }: {
  ruc: string; razonSocial?: string; recibosIniciales?: ReciboEntrada[]; permitirSubir?: boolean;
}) {
  const [prestadores, setPrestadores] = useState<PrestadorPlame[]>([]);
  const [recibos, setRecibos] = useState<ReciboPlame[]>([]);
  const [mes, setMes] = useState("");
  const [busy, setBusy] = useState<"" | "leer" | "zip" | "ps4" | "4ta">("");
  const [error, setError] = useState<string | null>(null);
  const [avisos, setAvisos] = useState<string[]>([]);
  const [origen, setOrigen] = useState("");
  const [verPrest, setVerPrest] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const periodo = mes.replace("-", "");

  function recibir(j: any, de: string) {
    setPrestadores(j.prestadores ?? []); setRecibos(j.recibos ?? []); setAvisos(j.avisos ?? []); setOrigen(de);
    if (/^\d{6}$/.test(j.periodo ?? "")) setMes(`${j.periodo.slice(0, 4)}-${j.periodo.slice(4)}`);
  }

  async function preparar(cuerpo: BodyInit, cabeceras: HeadersInit | undefined, de: string) {
    setBusy("leer"); setError(null);
    try {
      const res = await fetch("/api/planilla/plame", { method: "POST", body: cuerpo, headers: cabeceras });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "No se pudieron leer los recibos.");
      recibir(j, de);
    } catch (e) { setError(e instanceof Error ? e.message : "Error de red."); }
    finally { setBusy(""); }
  }

  // Recibos que ya tiene la pantalla de honorarios: se preparan solos.
  const firma = recibosIniciales?.length ? `${recibosIniciales.length}|${recibosIniciales[0]?.nro}|${recibosIniciales[recibosIniciales.length - 1]?.nro}` : "";
  useEffect(() => {
    if (!firma || !recibosIniciales) return;
    void preparar(JSON.stringify({ accion: "preparar", recibos: recibosIniciales }), { "Content-Type": "application/json" }, "los recibos leídos de SUNAT");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firma]);

  function subir(f: File | undefined) {
    if (!f) return;
    const fd = new FormData(); fd.append("archivo", f);
    void preparar(fd, undefined, f.name);
    if (inputRef.current) inputRef.current.value = "";
  }

  const r = useMemo(() => armarPlame({ prestadores, recibos }, ruc, periodo), [prestadores, recibos, ruc, periodo]);
  const editarRecibo = (id: string, cambio: Partial<ReciboPlame>) => setRecibos((prev) => prev.map((x) => (x.id === id ? { ...x, ...cambio } : x)));
  const editarPrestador = (numDoc: string, cambio: Partial<PrestadorPlame>) => setPrestadores((prev) => prev.map((x) => (x.numDoc === numDoc ? { ...x, ...cambio } : x)));
  const prestConError = r.prestadores.filter((p) => p.validacion !== "OK" && !p.validacion.startsWith("Sin recibos")).length;

  async function descargar(accion: "zip" | "ps4" | "4ta") {
    setBusy(accion); setError(null);
    try {
      const res = await fetch("/api/planilla/plame", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accion, ruc, periodo, prestadores, recibos }),
      });
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j.error || "No se pudo generar el archivo."); }
      await bajar(res, accion === "zip" ? "PLAME-4ta.zip" : accion === "ps4" ? r.nombrePs4 : r.nombre4ta);
    } catch (e) { setError(e instanceof Error ? e.message : "Error de red."); }
    finally { setBusy(""); }
  }

  const celda = "rounded border border-slate-200 px-1.5 py-1 text-[12px] outline-none focus:border-brand-500";
  const hay = recibos.length > 0;

  return (
    <div className="space-y-4">
      <div className="card p-5">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="label">Periodo a declarar (mes de PAGO)</label>
            <input type="month" className="input w-44" value={mes} onChange={(e) => setMes(e.target.value)} />
          </div>
          {permitirSubir && (
            <div>
              <label className="label">Detalle de recibos por honorarios (.xlsx)</label>
              <input ref={inputRef} type="file" accept=".xlsx" className="block text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-brand-50 file:px-3 file:py-2 file:text-sm file:font-medium file:text-brand-700 hover:file:bg-brand-100"
                onChange={(e) => subir(e.target.files?.[0])} disabled={busy !== ""} />
            </div>
          )}
          {busy === "leer" && <span className="pb-2 text-sm text-slate-500">Leyendo recibos…</span>}
        </div>
        <p className="mt-3 text-[12px] text-slate-500">
          Arma los dos archivos que importa el <b>PDT PLAME</b> en <i>PS 4ta Categoría → Importar archivo</i>: primero el <b>.ps4</b> (prestadores) y después
          el <b>.4ta</b> (recibos). {permitirSubir && <>Sube el <b>«Detalle en Excel»</b> que descarga el módulo de honorarios (Descarga masiva → Recibos por honorarios). </>}
          Los recibos <b>anulados, revertidos y pendientes de pago</b> no se declaran; uno pendiente va en el mes en que se pague.
          {!/^\d{11}$/.test(ruc) && <span className="font-semibold text-amber-700"> Falta el RUC de la empresa (va en el nombre de los archivos).</span>}
        </p>
        {error && <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</div>}
      </div>

      {hay && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {[
              ["Líneas .ps4 (prestadores)", String(r.totales.lineasPs4)],
              ["Líneas .4ta (recibos)", String(r.totales.lineas4ta)],
              ["Monto de los recibos", soles(r.totales.monto)],
              ["Con retención 8 %", `${r.totales.conRetencion} · ${soles(r.totales.retencionRef)}`],
              ["Excluidos / con error", `${r.totales.excluidos} / ${r.totales.conError}`],
            ].map(([k, v]) => (
              <div key={k} className="card p-3">
                <div className="text-[11px] uppercase tracking-wide text-slate-500">{k}</div>
                <div className="mt-0.5 text-lg font-bold text-slate-800">{v}</div>
              </div>
            ))}
          </div>

          <div className="card p-5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-semibold text-slate-800">Archivos PLAME{razonSocial ? ` · ${razonSocial}` : ""}{periodo ? ` · ${MESES[Number(periodo.slice(4)) - 1]} ${periodo.slice(0, 4)}` : ""}</h3>
                <p className="text-[11px] text-slate-500">Desde {origen || "los recibos"}. <span className="font-mono">{r.nombrePs4}</span> y <span className="font-mono">{r.nombre4ta}</span> · ANSI, una línea por registro terminada en «|».</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button className="btn-primary" onClick={() => descargar("zip")} disabled={busy !== "" || !r.totales.lineas4ta}>{busy === "zip" ? "Generando…" : "⬇ ZIP (.ps4 + .4ta)"}</button>
                <button className="btn-ghost" onClick={() => descargar("ps4")} disabled={busy !== "" || !r.totales.lineas4ta}>{busy === "ps4" ? "…" : "⬇ .ps4"}</button>
                <button className="btn-ghost" onClick={() => descargar("4ta")} disabled={busy !== "" || !r.totales.lineas4ta}>{busy === "4ta" ? "…" : "⬇ .4ta"}</button>
              </div>
            </div>
            {[...avisos, ...r.avisos].map((a) => <div key={a} className="mb-1 rounded-lg bg-amber-50 px-3 py-1.5 text-[12px] text-amber-800">⚠ {a}</div>)}

            <h4 className="mt-3 text-sm font-semibold text-slate-700">Recibos ({recibos.length})</h4>
            <div className="sin-barra mt-1 max-h-[28rem] overflow-auto rounded-lg border border-slate-200">
              <table className="min-w-full text-[12px]">
                <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th className="px-2 py-1.5">Incluir</th>
                    <th className="px-2 py-1.5 text-left">Prestador</th>
                    <th className="px-2 py-1.5 text-left">Estado</th>
                    <th className="px-2 py-1.5 text-left">Comprobante</th>
                    <th className="px-2 py-1.5 text-right">Monto S/</th>
                    <th className="px-2 py-1.5 text-left">Emisión</th>
                    <th className="px-2 py-1.5 text-left">Fecha de pago</th>
                    <th className="px-2 py-1.5">Retuvo 8 %</th>
                    <th className="px-2 py-1.5 text-left">Validación</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {r.recibos.map(({ r: x, validacion }) => {
                    const ok = validacion === "OK";
                    const fuera = validacion.startsWith("Excluido");
                    return (
                      <tr key={x.id} className={fuera ? "bg-slate-50 text-slate-400" : ok ? "" : "bg-red-50/60"}>
                        <td className="px-2 py-1 text-center"><input type="checkbox" checked={x.incluir} onChange={(e) => editarRecibo(x.id, { incluir: e.target.checked })} /></td>
                        <td className="px-2 py-1" title={x.nombre}>{x.numDoc}<div className="max-w-[200px] truncate text-[10px] text-slate-400">{x.nombre}</div></td>
                        <td className="px-2 py-1">
                          <select className={celda} value={ESTADOS.includes(x.estado) ? x.estado : "NO ANULADO"} onChange={(e) => editarRecibo(x.id, { estado: e.target.value })}>
                            {ESTADOS.map((s) => <option key={s}>{s}</option>)}
                          </select>
                        </td>
                        <td className="whitespace-nowrap px-2 py-1 font-medium">{x.tipo === "C" ? "NC" : "RH"} {x.serie}-{x.numero}</td>
                        <td className="px-2 py-1 text-right">
                          <input className={`${celda} w-24 text-right tabular-nums`} type="number" step="0.01" min="0" value={x.monto || ""} onChange={(e) => editarRecibo(x.id, { monto: Number(e.target.value) || 0 })} />
                        </td>
                        <td className="whitespace-nowrap px-2 py-1">{x.emision}</td>
                        <td className="px-2 py-1"><input className={`${celda} w-24`} placeholder="dd/mm/aaaa" value={x.pago} onChange={(e) => editarRecibo(x.id, { pago: e.target.value })} /></td>
                        <td className="px-2 py-1 text-center"><input type="checkbox" checked={x.retencion === "1"} onChange={(e) => editarRecibo(x.id, { retencion: e.target.checked ? "1" : "0" })} /></td>
                        <td className={`whitespace-nowrap px-2 py-1 font-medium ${ok ? "text-emerald-600" : fuera ? "text-slate-400" : "text-red-600"}`}>{validacion}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <button className="mt-4 text-sm font-semibold text-brand-700 hover:underline" onClick={() => setVerPrest((v) => !v)}>
              {verPrest ? "▾" : "▸"} Prestadores ({prestadores.length}){prestConError ? ` · ${prestConError} con error` : ""} — revisa cómo se separaron apellidos y nombres
            </button>
            {(verPrest || prestConError > 0) && (
              <div className="sin-barra mt-1 max-h-80 overflow-auto rounded-lg border border-slate-200">
                <table className="min-w-full text-[12px]">
                  <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-2 py-1.5 text-left">Documento</th>
                      <th className="px-2 py-1.5 text-left">Apellido paterno</th>
                      <th className="px-2 py-1.5 text-left">Apellido materno</th>
                      <th className="px-2 py-1.5 text-left">Nombres</th>
                      <th className="px-2 py-1.5 text-left">Domiciliado</th>
                      <th className="px-2 py-1.5 text-right">Recibos</th>
                      <th className="px-2 py-1.5 text-left">Validación</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {r.prestadores.map(({ p, validacion, recibos: n }) => (
                      <tr key={p.numDoc} className={validacion === "OK" ? "" : validacion.startsWith("Sin recibos") ? "text-slate-400" : "bg-red-50/60"}>
                        <td className="whitespace-nowrap px-2 py-1">{p.tipoDoc} · {p.numDoc}</td>
                        <td className="px-2 py-1"><input className={`${celda} w-36`} value={p.apPaterno} onChange={(e) => editarPrestador(p.numDoc, { apPaterno: e.target.value.toUpperCase() })} /></td>
                        <td className="px-2 py-1"><input className={`${celda} w-36`} value={p.apMaterno} onChange={(e) => editarPrestador(p.numDoc, { apMaterno: e.target.value.toUpperCase() })} /></td>
                        <td className="px-2 py-1"><input className={`${celda} w-44`} value={p.nombres} onChange={(e) => editarPrestador(p.numDoc, { nombres: e.target.value.toUpperCase() })} /></td>
                        <td className="px-2 py-1">
                          <select className={celda} value={p.domiciliado} onChange={(e) => editarPrestador(p.numDoc, { domiciliado: e.target.value === "2" ? "2" : "1" })}>
                            <option value="1">1 · Sí</option><option value="2">2 · No</option>
                          </select>
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">{n}</td>
                        <td className={`whitespace-nowrap px-2 py-1 font-medium ${validacion === "OK" ? "text-emerald-600" : validacion.startsWith("Sin recibos") ? "text-slate-400" : "text-red-600"}`}>{validacion}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {r.totales.lineas4ta > 0 && (
              <div className="mt-4 grid gap-3 md:grid-cols-2">
                {[[r.nombrePs4, r.ps4], [r.nombre4ta, r.cuarta]].map(([nombre, contenido]) => (
                  <div key={nombre}>
                    <div className="text-[11px] font-semibold text-slate-600">{nombre}</div>
                    <pre className="sin-barra mt-1 max-h-40 overflow-auto rounded-lg bg-slate-900 p-2 text-[11px] leading-relaxed text-slate-100">{contenido.trimEnd().split("\r\n").slice(0, 8).join("\n")}{contenido.trimEnd().split("\r\n").length > 8 ? "\n…" : ""}</pre>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
