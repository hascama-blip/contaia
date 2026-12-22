"use client";

import { useRef, useState } from "react";
import { usePuedeDiag } from "./SupremoContext";
import { getSolPass, getSolUser } from "@/lib/solSession";
import TiempoAprox, { TIEMPOS } from "./TiempoAprox";

const MESES = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Setiembre", "Octubre", "Noviembre", "Diciembre"];

// Extrae el DETALLE SIRE (propuesta comprobante por comprobante) de un periodo
// desde la API oficial de SUNAT y lo muestra en tabla + Excel. `tipo` fija si
// es Ventas (RVIE) o Compras (RCE) — cada módulo trabaja uno solo.
//  · Los excluidos / no incluidos son una consulta APARTE y OPCIONAL (botón): SUNAT la demora
//    varios minutos, así que ya no bloquea la extracción ni la descarga del Excel.
//  · "Por rango de meses": extrae mes por mes (lo ya guardado no se vuelve a pedir) y baja un
//    ZIP con un Excel por mes + resumen.
type EstadoMes = { periodo: string; estado: "pendiente" | "extrayendo" | "ok" | "error"; nota?: string };
export default function DetalleSirePanel({ clienteId, tipo, periodoInicial }: { clienteId: string; tipo: "ventas" | "compras"; periodoInicial?: string }) {
  const esVentas = tipo === "ventas";
  const libro = esVentas ? "RVIE (ventas)" : "RCE (compras)";
  const hoy = new Date();
  const [mes, setMes] = useState(periodoInicial ? Number(periodoInicial.slice(4, 6)) : hoy.getMonth() + 1);
  const [anio, setAnio] = useState(periodoInicial ? Number(periodoInicial.slice(0, 4)) : hoy.getFullYear());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [diagModo, setDiagModo] = useState(false);
  const puedeDiag = usePuedeDiag(); // el Modo diagnóstico solo lo ve el supremo
  const [refrescar, setRefrescar] = useState(false);
  // Aviso de detalle incompleto (guardado antes del cierre del mes) o de mes en curso.
  const [parcial, setParcial] = useState<string | null>(null);
  const [diag, setDiag] = useState<string | null>(null);
  const [bloque, setBloque] = useState<any>(null);
  // Ventana de aviso cuando SUNAT demora: "esperando" = seguimos reintentando solos;
  // "sigue" = se agotaron los reintentos (el pedido queda en curso en SUNAT).
  const [demora, setDemora] = useState<null | "esperando" | "sigue">(null);
  // No incluidos (rechazados / excluidos): se consultan aparte, después del detalle.
  const [niNota, setNiNota] = useState<string | null>(null);
  const [niBusy, setNiBusy] = useState(false); // la consulta de excluidos corre en segundo plano
  const periodoVisto = useRef(""); // periodo del detalle en pantalla (por si cambian de mes mientras llegan los excluidos)
  // Rango de meses → ZIP
  const [modoRango, setModoRango] = useState(false);
  const [hMes, setHMes] = useState(mes);
  const [hAnio, setHAnio] = useState(anio);
  const [meses, setMeses] = useState<EstadoMes[]>([]);
  const [sunatAcepto, setSunatAcepto] = useState(false); // SUNAT ya recibió el pedido (respondió "en proceso")
  const avisoCerrado = useRef(false); // si la cerró con "Entendido", no se reabre en esta extracción
  const avisarDemora = (estado: "esperando" | "sigue") => {
    if (estado === "sigue") { avisoCerrado.current = false; setDemora("sigue"); return; }
    if (!avisoCerrado.current) setDemora("esperando");
  };

  async function extraer() {
    setError(null); setInfo(null); setDiag(null); setBloque(null); setParcial(null);
    setDemora(null); avisoCerrado.current = false; setSunatAcepto(false);
    setNiNota(null);
    const solPass = getSolPass(clienteId);
    const solUser = getSolUser(clienteId);
    // Con caché no hace falta la Clave SOL; sin caché (o refrescar) sí.
    const periodo = `${anio}${String(mes).padStart(2, "0")}`;
    periodoVisto.current = periodo;
    setBusy(true);
    // La propuesta SIRE es ASÍNCRONA: SUNAT genera el reporte en segundo plano
    // (ticket "En proceso"). Si aún no está, el backend responde { pendiente } y
    // acá reintentamos solo (cada intento reusa el mismo ticket vía 42209).
    // Cada intento ya espera ~95 s en el backend (poll del ticket); con esto
    // aguantamos hasta que SUNAT termine (en la práctica 1–3 intentos).
    const MAX_REINTENTOS = 8;
    const ESPERA_MS = 8000;
    // Cortes de conexión seguidos que se toleran (con SUNAT lento el pedido tarda y a
    // veces la conexión se corta): se reintenta solo; SUNAT retoma el mismo pedido.
    const MAX_CORTES = 3;
    const MSG_DEMORA = "Por demoras de carga de SUNAT, las descargas del SIRE se están demorando.";
    const esDemoraSunat = (t: string) => /fetch failed|timed? ?out|tiempo de espera|ETIMEDOUT|ECONNRESET|socket|HTTP 5\d\d|\b50[234]\b|\b429\b|Too Many Requests|limit[oó] las solicitudes/i.test(t);
    let cortes = 0;
    try {
      for (let intento = 0; intento <= MAX_REINTENTOS; intento++) {
        let res: Response;
        try {
          res = await fetch(`/api/clientes/${clienteId}/sire-detalle`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ solUser, solPass, periodo, incluirVentas: esVentas, incluirCompras: !esVentas, diagnostico: diagModo, refrescar }),
          });
        } catch {
          // Se cortó la conexión mientras SUNAT preparaba el archivo: avisar y reintentar.
          cortes++;
          if (cortes <= MAX_CORTES && intento < MAX_REINTENTOS) {
            avisarDemora("esperando");
            setInfo(`⏳ SUNAT está demorando la propuesta de ${libro}… reintentando automáticamente (${intento + 1}/${MAX_REINTENTOS}).`);
            await new Promise((r) => setTimeout(r, ESPERA_MS));
            continue;
          }
          avisarDemora("sigue");
          setInfo(null);
          setError(`${MSG_DEMORA} Vuelve a pulsar Extraer en unos minutos.`);
          return;
        }
        const data = await res.json().catch(() => ({}));
        if (diagModo && data.diag) setDiag(JSON.stringify(data.diag, null, 2));
        if (res.status === 400 && !solPass && !data.desdeCache) {
          setError("No hay datos guardados de este periodo. Carga tus accesos SOL (arriba) para extraerlo de SUNAT.");
          return;
        }
        if (!res.ok) {
          const msg = String(data.error ?? "");
          // Sin respuesta del servidor (502/504) o SUNAT lento/saturado: es demora, no un error de datos.
          if (res.status >= 502 || esDemoraSunat(msg)) {
            avisarDemora("sigue");
            setInfo(null);
            setError(`${MSG_DEMORA}${msg ? ` (${msg})` : ""} Vuelve a pulsar Extraer en unos minutos.`);
            return;
          }
          setError(msg || "No se pudo extraer el detalle.");
          return;
        }
        cortes = 0;
        // SUNAT aún genera el reporte → reintentar (reusa el ticket en curso).
        if (data.pendiente) {
          setSunatAcepto(true);
          if (intento < MAX_REINTENTOS) {
            if (intento >= 1) avisarDemora("esperando"); // ya van varios minutos esperando a SUNAT
            setInfo(`⏳ SUNAT está generando la propuesta de ${libro}… reintentando automáticamente (${intento + 1}/${MAX_REINTENTOS}).`);
            await new Promise((r) => setTimeout(r, ESPERA_MS));
            continue;
          }
          avisarDemora("sigue");
          setInfo(null);
          setError("SUNAT sigue generando el reporte tras varios minutos. Su ticket ya está en curso: espera un momento y vuelve a pulsar Extraer (lo retomará).");
          return;
        }
        setDemora(null);
        const b = esVentas ? data.ventas : data.compras;
        setBloque(b ?? null);
        if (diagModo) { setInfo("Diagnóstico listo (revisa la traza cruda abajo)."); await buscarNoIncluidos(periodo, solUser, solPass, true); return; }
        const desde = data.desdeCache
          ? ` · guardado (${new Date(data.cacheAt).toLocaleString("es-PE")}) — no se reconsultó SUNAT`
          : data.reemplazo
            ? ` · recién extraído de SUNAT. Reemplazó al guardado el ${new Date(data.reemplazo.guardado).toLocaleDateString("es-PE")}, que se había extraído antes del cierre del mes y solo tenía ${data.reemplazo.comprobantes} comprobante(s)`
            : " · recién extraído de SUNAT (guardado en caché)";
        // Lo que SUNAT informó en el ticket, cuando lo informa: sirve para ver si el archivo llegó completo.
        const inf = Number(b?.informados) || 0;
        setInfo(`${b?.comprobantes ?? 0} comprobante(s) de ${libro}${desde}.${inf && inf !== (b?.comprobantes ?? 0) ? ` SUNAT informó ${inf} en el ticket de la propuesta.` : ""}`);
        // Detalle guardado ANTES de que cerrara el mes: está incompleto y hay que decirlo con claridad.
        if (data.desdeCache && data.parcial) {
          setParcial(`${data.avisoParcial ?? "Este detalle se guardó antes del cierre del mes y puede estar incompleto."}${data.errorActualizar ? ` Se intentó actualizarlo y SUNAT respondió: ${data.errorActualizar}` : data.enCurso ? "" : " Carga tus accesos SOL (arriba) y pulsa Extraer: se actualiza solo."}`);
        } else if (data.enCurso) {
          setParcial(data.avisoParcial ?? null);
        }
        // Los excluidos / no incluidos NO se piden solos: SUNAT los demora varios minutos. Se consultan
        // con su botón (en segundo plano) y, si ya están guardados, salen directo.
        return;
      }
    } catch {
      avisarDemora("sigue");
      setError(`${MSG_DEMORA} Vuelve a pulsar Extraer en unos minutos.`);
    } finally {
      setBusy(false);
    }
  }

  // 2.ª consulta: comprobantes que SUNAT dejó FUERA de la propuesta (ventas: "no incluidos",
  // p. ej. rechazados; compras: excluidos). No detiene ni invalida el detalle si falla.
  async function buscarNoIncluidos(periodo: string, solUser: string, solPass: string, conDiag: boolean) {
    const que = esVentas ? "no incluidos (rechazados)" : "excluidos";
    if (!solPass) { setNiNota(`Para consultar los ${que} de este periodo, carga tus accesos SOL (arriba).`); return; }
    setNiBusy(true);
    try { await consultarNoIncluidos(periodo, solUser, solPass, conDiag, que); } finally { setNiBusy(false); }
  }
  async function consultarNoIncluidos(periodo: string, solUser: string, solPass: string, conDiag: boolean, que: string) {
    const vigente = () => periodoVisto.current === periodo; // si ya cambiaron de mes, no se pisa lo que está en pantalla
    for (let intento = 0; intento < 6; intento++) {
      if (!vigente()) return;
      setNiNota(`⏳ Consultando en SUNAT los comprobantes ${que}… (puede tardar varios minutos; mientras tanto puedes descargar el Excel o seguir trabajando)`);
      let res: Response;
      try {
        res = await fetch(`/api/clientes/${clienteId}/sire-detalle`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ solUser, solPass, periodo, incluirVentas: esVentas, incluirCompras: !esVentas, soloNoIncluidos: true, diagnostico: conDiag }),
        });
      } catch { if (vigente()) setNiNota(`No se pudo consultar los ${que} (se cortó la conexión). El detalle sí quedó extraído.`); return; }
      const data = await res.json().catch(() => ({}));
      if (!vigente()) return;
      if (conDiag) { if (data.diag) setDiag((d) => `${d ?? ""}\n\n// ---- ${que} ----\n${JSON.stringify(data.diag, null, 2)}`); setNiNota(null); return; }
      if (!res.ok) { setNiNota(`No se pudo consultar los ${que}: ${String(data.error ?? "error de SUNAT").replace(/\.+$/, "")}. El detalle sí quedó extraído.`); return; }
      if (data.pendiente) { await new Promise((r) => setTimeout(r, 8000)); continue; }
      const ni = data.noIncluidos ?? null;
      setBloque((b: any) => (b ? { ...b, noIncluidos: ni } : b));
      setNiNota(data.noDisponible ? `SUNAT no entregó la lista de ${que} de este periodo${ni?.nota ? ` (${ni.nota})` : ""}.` : null);
      return;
    }
    if (vigente()) setNiNota(`SUNAT sigue generando la lista de ${que}. Vuelve a consultarla en unos minutos.`);
  }

  // ---- Rango de meses → ZIP con un Excel por mes -------------------------------------------
  const periodosRango = (): string[] => {
    const out: string[] = [];
    let y = anio, m = mes;
    while ((y < hAnio || (y === hAnio && m <= hMes)) && out.length < 24) { out.push(`${y}${String(m).padStart(2, "0")}`); m++; if (m > 12) { m = 1; y++; } }
    return out;
  };
  /** Extrae UN periodo (de lo guardado o de SUNAT, esperando a que SUNAT termine). */
  async function pedirPeriodo(periodo: string, solUser: string, solPass: string, nota: (t: string) => void): Promise<{ ok: boolean; nota: string }> {
    let cortes = 0;
    for (let intento = 0; intento <= 8; intento++) {
      let res: Response;
      try {
        res = await fetch(`/api/clientes/${clienteId}/sire-detalle`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ solUser, solPass, periodo, incluirVentas: esVentas, incluirCompras: !esVentas, refrescar }),
        });
      } catch {
        if (++cortes > 3) return { ok: false, nota: "SUNAT está demorando (se cortó la conexión). Vuelve a intentarlo." };
        nota("SUNAT demora… reintentando"); await new Promise((r) => setTimeout(r, 8000)); continue;
      }
      const data = await res.json().catch(() => ({}));
      if (res.status === 400 && !solPass && !data.desdeCache) return { ok: false, nota: "No está guardado: carga tus accesos SOL (arriba) para extraerlo." };
      if (!res.ok) return { ok: false, nota: String(data.error ?? "No se pudo extraer.").slice(0, 160) };
      if (data.pendiente) { nota(`SUNAT está generando el archivo… (${intento + 1}/8)`); await new Promise((r) => setTimeout(r, 8000)); continue; }
      const b = esVentas ? data.ventas : data.compras;
      if (data.desdeCache && data.parcial && !data.enCurso) return { ok: true, nota: `⚠ ${b?.comprobantes ?? 0} comprobante(s) · INCOMPLETO: guardado el ${new Date(data.cacheAt).toLocaleDateString("es-PE")}, antes del cierre del mes${data.errorActualizar ? ` (no se pudo actualizar: ${String(data.errorActualizar).slice(0, 90)})` : ". Carga tus accesos SOL y repite"}` };
      return { ok: true, nota: `${b?.comprobantes ?? 0} comprobante(s)${data.desdeCache ? ` · ya guardado el ${new Date(data.cacheAt).toLocaleDateString("es-PE")} (no se reconsultó SUNAT; marca «Refrescar» para actualizarlo)` : data.reemplazo ? ` · actualizado desde SUNAT (el guardado tenía ${data.reemplazo.comprobantes})` : " · extraído de SUNAT"}${data.enCurso ? " · mes en curso" : ""}` };
    }
    return { ok: false, nota: "SUNAT sigue generando el archivo. Vuelve a pulsar el botón en unos minutos (lo retoma)." };
  }
  async function extraerRango() {
    const lista = periodosRango();
    setError(null); setInfo(null); setBloque(null); setNiNota(null); setDiag(null);
    if (!lista.length) { setError("El mes «Desde» no puede ser posterior al mes «Hasta»."); return; }
    const solPass = getSolPass(clienteId), solUser = getSolUser(clienteId);
    let est: EstadoMes[] = lista.map((periodo) => ({ periodo, estado: "pendiente" }));
    const pon = (periodo: string, c: Partial<EstadoMes>) => { est = est.map((x) => (x.periodo === periodo ? { ...x, ...c } : x)); setMeses(est); };
    setMeses(est); setBusy(true);
    try {
      for (const periodo of lista) {
        pon(periodo, { estado: "extrayendo", nota: "" });
        const r = await pedirPeriodo(periodo, solUser, solPass, (t) => pon(periodo, { nota: t }));
        pon(periodo, { estado: r.ok ? "ok" : "error", nota: r.nota });
      }
      const listos = est.filter((x) => x.estado === "ok").map((x) => x.periodo);
      if (!listos.length) { setError("No se pudo extraer ningún mes del rango."); return; }
      const res = await fetch("/api/sire-detalle/zip", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clienteId, tipo, periodos: listos }) });
      if (!res.ok) { const d = await res.json().catch(() => ({})); setError(d.error ?? "No se pudo armar el ZIP."); return; }
      const blob = await res.blob();
      const nombre = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") || "")?.[1] ?? `detalle-sire-${tipo}.zip`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = nombre;
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
      const faltan = est.length - listos.length;
      setInfo(`ZIP descargado con ${listos.length} mes(es)${faltan ? `. Faltaron ${faltan}: vuelve a pulsar el botón para reintentarlos (los ya extraídos no se vuelven a pedir).` : "."}`);
    } catch {
      setError("Error de red al extraer el rango. Vuelve a pulsar el botón: lo ya extraído queda guardado.");
    } finally {
      setBusy(false);
    }
  }

  async function descargar(endpoint: string, nombre: string, extra: any = {}) {
    const periodo = `${anio}${String(mes).padStart(2, "0")}`;
    setBusy(true);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ periodo, ...extra }),
      });
      if (!res.ok) { setError("No se pudo generar el archivo."); return; }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = nombre.replace("{periodo}", periodo);
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
    } finally {
      setBusy(false);
    }
  }

  const descargarExcel = () =>
    descargar("/api/sire-detalle/excel", `detalle-sire-${tipo}-{periodo}.xlsx`, {
      ventas: esVentas ? bloque : undefined, compras: esVentas ? undefined : bloque,
    });
  // Plantilla de relación (formato Comprobantes XML) para las compras.
  const descargarPlantilla = () =>
    descargar("/api/sire-detalle/plantilla", `relacion-comprobantes-{periodo}.xlsx`, { compras: bloque });

  const anios = [hoy.getFullYear(), hoy.getFullYear() - 1, hoy.getFullYear() - 2];
  const hayDatos = (bloque?.filas?.length ?? 0) > 0;
  const nNoIncl = bloque?.noIncluidos?.filas?.length ?? 0;

  return (
    <section className="card p-5">
      <div className="mb-1 flex items-center justify-between">
        <h2 className="font-semibold text-slate-800">Detalle SIRE — {esVentas ? "Ventas (RVIE)" : "Compras (RCE)"}</h2>
        <TiempoAprox tiempo={TIEMPOS.detalleSire} />
      </div>
      <p className="mb-4 text-xs text-slate-400">
        Extrae el <strong>detalle comprobante por comprobante</strong> de la propuesta SUNAT de
        <strong> {libro}</strong> vía la API oficial, y descárgalo en <strong>Excel</strong>.
        Requiere tus accesos SOL y las credenciales de la app SIRE ya guardadas. Lo extraído se
        <strong> guarda en caché</strong>: si vuelves a consultar el mismo periodo no se re-pregunta a
        SUNAT (marca <strong>🔄 Refrescar</strong> para forzar una nueva consulta).
      </p>

      <div className="mb-3 inline-flex rounded-lg border border-slate-200 bg-white p-1 text-sm">
        <button className={`rounded-md px-3 py-1.5 font-semibold transition ${!modoRango ? "bg-brand-600 text-white" : "text-slate-500 hover:text-brand-700"}`} onClick={() => { setModoRango(false); setMeses([]); }} disabled={busy}>Un mes</button>
        <button className={`rounded-md px-3 py-1.5 font-semibold transition ${modoRango ? "bg-brand-600 text-white" : "text-slate-500 hover:text-brand-700"}`} onClick={() => { setModoRango(true); setBloque(null); setInfo(null); setNiNota(null); setHMes(mes); setHAnio(anio); }} disabled={busy}>Rango de meses (ZIP)</button>
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="label">{modoRango ? "Desde · mes" : "Mes"}</label>
          <select className="input" value={mes} onChange={(e) => setMes(Number(e.target.value))}>
            {MESES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </select>
        </div>
        <div>
          <label className="label">Año</label>
          <select className="input" value={anio} onChange={(e) => setAnio(Number(e.target.value))}>
            {anios.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
        {modoRango && (
          <>
            <div>
              <label className="label">Hasta · mes</label>
              <select className="input" value={hMes} onChange={(e) => setHMes(Number(e.target.value))}>
                {MESES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Año</label>
              <select className="input" value={hAnio} onChange={(e) => setHAnio(Number(e.target.value))}>
                {anios.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </div>
            <button className="btn-primary" onClick={extraerRango} disabled={busy}>
              {busy ? "Extrayendo el rango…" : `⬇ Extraer ${periodosRango().length || ""} mes(es) y bajar ZIP`}
            </button>
          </>
        )}
        {!modoRango && (
        <button className="btn-primary" onClick={extraer} disabled={busy}>
          {busy ? "Extrayendo…" : `⬇ Extraer ${esVentas ? "ventas" : "compras"}`}
        </button>
        )}
        {!modoRango && (hayDatos || nNoIncl > 0) && (
          <button className="btn-ghost" onClick={descargarExcel} disabled={busy} title={bloque?.noIncluidos ? `El Excel trae una hoja aparte con los ${esVentas ? "no incluidos" : "excluidos"}` : undefined}>
            ⬇ Excel{nNoIncl > 0 ? ` (+${nNoIncl} ${esVentas ? "no incluidos" : "excluidos"})` : ""}
          </button>
        )}
        {!modoRango && !esVentas && hayDatos && (
          <button className="btn-ghost" onClick={descargarPlantilla} disabled={busy} title="Excel con el formato de la plantilla para subir al módulo de Descarga masiva de comprobantes">
            ⬇ Plantilla para XML
          </button>
        )}
        <label className="ml-auto flex items-center gap-2 text-xs text-slate-500" title="Vuelve a consultar SUNAT en vez de usar lo guardado">
          <input type="checkbox" checked={refrescar} onChange={(e) => setRefrescar(e.target.checked)} /> 🔄 Refrescar
        </label>
        {puedeDiag && (
          <label className="flex items-center gap-2 text-xs text-slate-500">
            <input type="checkbox" checked={diagModo} onChange={(e) => setDiagModo(e.target.checked)} /> Modo diagnóstico
          </label>
        )}
      </div>

      {modoRango && (
        <p className="mt-3 text-xs text-slate-500">
          Extrae mes por mes (máximo 24) y descarga un <strong>ZIP con un Excel por mes</strong> más un resumen. Los meses ya extraídos salen al instante de lo guardado;
          solo se pide a SUNAT lo que falta (30 s a 2 min por mes). Si alguno falla, vuelve a pulsar el botón y solo se reintenta ese.
        </p>
      )}
      {modoRango && meses.length > 0 && (
        <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200 text-sm">
          {meses.map((x) => (
            <li key={x.periodo} className="flex flex-wrap items-center gap-3 px-3 py-1.5">
              <span className="w-36 font-medium text-slate-700">{MESES[Number(x.periodo.slice(4)) - 1]} {x.periodo.slice(0, 4)}</span>
              <span className={`rounded px-2 py-0.5 text-[11px] font-bold ${x.estado === "ok" ? "bg-emerald-100 text-emerald-700" : x.estado === "error" ? "bg-red-100 text-red-700" : x.estado === "extrayendo" ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-500"}`}>
                {x.estado === "ok" ? "Listo" : x.estado === "error" ? "Falló" : x.estado === "extrayendo" ? "Extrayendo…" : "En cola"}
              </span>
              <span className="text-xs text-slate-500">{x.nota}</span>
            </li>
          ))}
        </ul>
      )}
      {info && <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700">{info}</div>}
      {parcial && <div className={`mt-3 rounded-lg border px-3 py-2 text-sm font-medium ${/INCOMPLETO/.test(parcial) ? "border-red-300 bg-red-50 text-red-800" : "border-amber-300 bg-amber-50 text-amber-900"}`}>⚠ {parcial}</div>}
      {!modoRango && !esVentas && hayDatos && (
        <div className="mt-2 rounded-lg border border-brand-200 bg-brand-50/50 px-3 py-2 text-xs text-brand-800">
          ➡ Esta relación queda guardada. Para bajar los <strong>XML con glosa</strong> de estas compras, ve a{" "}
          <a href="/herramientas/comprobantes-xml" className="font-semibold underline">Descarga masiva de comprobantes</a>,
          elige esta empresa y pulsa <strong>“📋 Cargar del SIRE”</strong> con este mismo periodo.
        </div>
      )}
      {error && <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</div>}
      {diag && <pre className="mt-3 max-h-96 overflow-auto rounded-lg bg-slate-900 p-3 text-[11px] text-slate-100">{diag}</pre>}

      <TablaDetalle titulo={esVentas ? "Ventas (RVIE)" : "Compras (RCE)"} bloque={bloque} />

      {/* No incluidos (rechazados / excluidos): aparte del detalle */}
      {!modoRango && bloque && !bloque.noIncluidos && !niBusy && !diagModo && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
          <span className="mr-auto min-w-[14rem] flex-1">
            <strong className="text-slate-800">Opcional:</strong> comprobantes que SUNAT dejó fuera de la propuesta ({esVentas ? "no incluidos, p. ej. rechazados" : "excluidos"}).
            SUNAT los entrega aparte y puede tardar varios minutos; se consultan en segundo plano y van en otra hoja del Excel.
          </span>
          <button className="btn-ghost py-1.5 text-xs" onClick={() => buscarNoIncluidos(`${anio}${String(mes).padStart(2, "0")}`, getSolUser(clienteId), getSolPass(clienteId), false)}>
            Consultar {esVentas ? "no incluidos" : "excluidos"}
          </button>
        </div>
      )}
      {niNota && <div className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{niNota}</div>}
      {bloque?.noIncluidos && !niNota && (
        nNoIncl > 0 ? (
          <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50/40 p-3">
            <p className="text-sm font-semibold text-amber-900">
              {esVentas ? "⚠ No incluidos en la propuesta de SUNAT (rechazados y otros que SUNAT dejó fuera)" : "⚠ Excluidos de la propuesta de compras"}
            </p>
            <p className="text-xs text-amber-800">No forman parte del detalle de arriba ni de los totales. Salen en una hoja aparte del mismo Excel.</p>
            <TablaDetalle titulo={esVentas ? "No incluidos" : "Excluidos"} bloque={bloque.noIncluidos} />
          </div>
        ) : (
          <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
            ✓ SUNAT no reporta comprobantes {esVentas ? "no incluidos (rechazados)" : "excluidos"} en este periodo.
          </p>
        )
      )}

      {/* Aviso de demora de SUNAT (ventana) */}
      {demora && (
        <div className="fixed inset-0 z-[90] grid place-items-center bg-slate-900/60 p-4 backdrop-blur-sm" role="alertdialog" aria-modal="true" aria-labelledby="demora-sunat-titulo">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-amber-100 text-xl">⏳</span>
              <h3 id="demora-sunat-titulo" className="text-lg font-bold text-slate-800">SUNAT está demorando</h3>
            </div>
            <p className="mt-3 text-sm text-slate-700">
              Por demoras de carga de SUNAT, las descargas del SIRE se están demorando.
            </p>
            <p className="mt-2 text-sm text-slate-500">
              {demora === "esperando"
                ? "Seguimos intentando automáticamente. No cierres esta pestaña: el pedido ya está en curso en SUNAT y la descarga continuará sola."
                : sunatAcepto
                  ? "SUNAT aún no entrega el archivo. Vuelve a pulsar «Extraer» en unos minutos: el pedido ya está en curso y se retomará donde quedó."
                  : "SUNAT no está respondiendo en este momento. Vuelve a pulsar «Extraer» en unos minutos."}
            </p>
            {sunatAcepto && <p className="mt-2 text-xs text-slate-400">SUNAT ya aceptó tus accesos y recibió el pedido; solo falta que entregue el archivo.</p>}
            <button className="btn-primary mt-4 w-full" onClick={() => { avisoCerrado.current = true; setDemora(null); }}>
              Entendido
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function TablaDetalle({ titulo, bloque }: { titulo: string; bloque: any }) {
  if (!bloque || !(bloque.columnas?.length)) return null;
  const filas = bloque.filas ?? [];
  return (
    <div className="mt-4">
      <p className="mb-1 text-sm font-semibold text-slate-700">{titulo} <span className="text-xs font-normal text-slate-400">· {filas.length} comprobante(s)</span></p>
      <div className="max-h-96 overflow-auto rounded-lg border border-slate-200">
        <table className="w-full text-[11px]">
          <thead className="sticky top-0 bg-slate-50">
            <tr className="text-left text-[10px] uppercase text-slate-400">
              {bloque.columnas.map((c: string, i: number) => <th key={i} className="whitespace-nowrap px-2 py-1">{c}</th>)}
            </tr>
          </thead>
          <tbody>
            {filas.slice(0, 300).map((f: string[], i: number) => (
              <tr key={i} className="border-t border-slate-100">
                {bloque.columnas.map((_: string, j: number) => (
                  <td key={j} className="whitespace-nowrap px-2 py-1 text-slate-600">{f[j] ?? ""}</td>
                ))}
              </tr>
            ))}
            {filas.length > 300 && (
              <tr><td className="px-2 py-1 text-slate-400" colSpan={bloque.columnas.length}>… y {filas.length - 300} más (descárgalos en Excel)</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
