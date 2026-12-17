// «Relación del padrón» en PDF: el listado con la estructura del libro de hojas sueltas.
// - descargarRelacion(): la genera y la descarga con las opciones guardadas (la usan las
//   exportaciones masivas, sin preguntar nada).
// - PanelRelacion: lo mismo, pero dejando elegir el N° del libro y cómo van los folios.
import { html, useState, useMemo } from "./html.js";
import { Panel } from "./ui.js";
import { useApp } from "./contexto.js";
import { descargar, pdfRelacionPadron, nombreRelacion } from "../lib/exportar.js";
import { filasRelacion, paginar, encabezadoRelacion, leerOpcionesRelacion, guardarOpcionesRelacion, opcionesPdf } from "../lib/relacionPadron.js";

/** Genera y descarga la relación de esos asociados. Devuelve { asociados, stands, hojas, primerFolio }. */
export async function descargarRelacion(asociados, mapaStands, opciones) {
  const r = await pdfRelacionPadron(asociados, { mapaStands, ...(opciones ? { opciones } : {}) });
  await descargar(nombreRelacion(), r.blob);
  return r;
}

export function PanelRelacion({ asociados, onCerrar }) {
  const { derivados, avisar } = useApp();
  const [op, setOp] = useState(leerOpcionesRelacion);
  const [ocupado, setOcupado] = useState(false);
  const previa = useMemo(() => {
    const r = filasRelacion(asociados, derivados.mapaStands);
    return { ...r, hojas: paginar(r.filas).length, sinCodigo: r.filas.filter((f) => !f.codigo).length };
  }, [asociados, derivados.mapaStands]);
  const pdf = opcionesPdf(op);
  const desdeMal = op.folio === "desde" && pdf.primerFolio === null;
  const titulos = encabezadoRelacion({ asociados: previa.asociados, stands: previa.stands, libro: op.libro });
  const cambia = (k) => (e) => setOp((o) => ({ ...o, [k]: e.target.value }));

  async function generar() {
    if (desdeMal || !previa.asociados) return;
    setOcupado(true);
    try {
      guardarOpcionesRelacion(op);
      const r = await descargarRelacion(asociados, derivados.mapaStands, op);
      avisar(`Relación del padrón descargada: ${r.asociados} asociados y ${r.stands} stands en ${r.hojas} hoja${r.hojas === 1 ? "" : "s"}.`);
      onCerrar();
    } catch (e) {
      if (e?.code !== "declined") avisar(e?.message || "No se pudo generar el PDF.", "error");
    } finally {
      setOcupado(false);
    }
  }

  return html`
    <${Panel} titulo="Relación del padrón (PDF)" onCerrar=${onCerrar}
      pie=${html`<button className="btn btn-ghost" onClick=${onCerrar}>Cerrar</button>
        <button id="rel-generar" className="btn btn-primary" disabled=${ocupado || desdeMal || !previa.asociados} onClick=${generar}>${ocupado ? "Generando…" : "Descargar PDF"}</button>`}>
      <p className="ayuda" style=${{ margin: 0 }}>
        Listado con la estructura del registro de padrón en hojas sueltas: una fila por asociado, en orden alfabético, con su código,
        folio, fecha de ingreso, stands con su N° de cuenta, fecha de nacimiento, DNI, dirección, distrito y celular. Toma los
        asociados de la lista que tienes en pantalla (sin los «Transferido»).
      </p>
      <div className="aviso aviso-info"><span><b>${previa.asociados}</b> asociados y <b>${previa.stands}</b> stands · ${previa.hojas} hoja${previa.hojas === 1 ? "" : "s"} A4 horizontal${previa.sinCodigo ? html` · <b>${previa.sinCodigo}</b> aún sin N°: salen con el código en blanco (usa «Numerar a los sin N°»)` : ""}.</span></div>
      <div style=${{ border: "1px solid var(--borde)", borderRadius: 8, padding: "10px 12px", textAlign: "center", fontSize: 11, lineHeight: 1.5 }} aria-label="Encabezado de cada hoja">
        <b>${titulos[0]}</b><br />${titulos[1]}<br /><b>${titulos[2]}</b><br /><b>${titulos[3]}</b>
      </div>
      <label className="campo" style=${{ margin: 0 }}>
        <span className="label">N° del libro de hojas sueltas (va en el encabezado)</span>
        <input id="rel-libro" className="input" placeholder="p. ej. 5" maxLength="6" value=${op.libro} onChange=${cambia("libro")} />
      </label>
      <label className="campo" style=${{ margin: 0 }}>
        <span className="label">N° de folio de cada asociado</span>
        <select id="rel-folio" className="input" value=${op.folio} onChange=${cambia("folio")}>
          <option value="auto">Automático: la relación primero y luego una ficha por folio (la primera, en el folio ${previa.hojas + 1})</option>
          <option value="desde">La primera ficha va en el folio que indico</option>
          <option value="ninguno">Dejar la columna en blanco</option>
        </select>
      </label>
      ${op.folio === "desde" && html`<label className="campo" style=${{ margin: 0 }}>
        <span className="label">Folio de la primera ficha</span>
        <input id="rel-desde" className="input" inputMode="numeric" placeholder=${String(previa.hojas + 1)} value=${op.desde} onChange=${cambia("desde")} aria-invalid=${desdeMal} />
        ${desdeMal && html`<span className="error-campo">Escribe un número, por ejemplo ${previa.hojas + 1}.</span>`}
      </label>`}
      <p className="ayuda" style=${{ margin: 0 }}>Estas dos opciones se recuerdan en este navegador: la relación que sale junto con «Exportar a Excel (CSV)» y dentro del ZIP de fichas usa las mismas.</p>
    <//>`;
}
