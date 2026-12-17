// Padrón de asociados: búsqueda, filtros y exportación. La pestaña «Inquilinos» lista a quienes
// ocupan un stand sin ser su dueño (los de stands de la Asociación figuran como "APCCIC-NOMBRE").
import { html, useState, useMemo, useRef, useCallback } from "../components/html.js";
import { CabPagina, BadgeCenso, BadgeAtraso, Vacio, mensajeError } from "../components/ui.js";
import { useApp } from "../components/contexto.js";
import { GALERIAS } from "../config.js";
import { ESTADOS_CENSO } from "../lib/types.js";
import { filtrarPadron, nombreCompleto, nombreGaleria, ordenarPorNumero, etiquetaNumero, tieneNumero, faltantes, observacionFaltantes, listaInquilinos } from "../lib/padron.js";
import { aCSV, descargar, COLUMNAS_PADRON, COLUMNAS_INQUILINOS, pdfTodasLasFichas } from "../lib/exportar.js";
import { Paginador, usePaginacion } from "../components/Paginador.js";
import { VerificacionMasiva } from "../components/VerificacionMasiva.js";
import { PanelCompletarDni } from "../components/CompletarDni.js";
import { TablaInquilinos } from "../components/Inquilinos.js";
import { PanelTraspaso } from "../components/Traspaso.js";
import { PanelStand } from "./Stands.js";
import { PanelRelacion, descargarRelacion } from "../components/RelacionPadron.js";
import { reniecActivo } from "../lib/reniec.js";
import { hoy } from "../lib/formato.js";

export function Padron() {
  const { datos, derivados, caps, ir, avisar, puedeEscribir, usuario } = useApp();
  const [filtro, setFiltro] = useState({ texto: "", galeria: "", censo: "" });
  const [verificando, setVerificando] = useState(false);
  const [completando, setCompletando] = useState(false);
  const [relacion, setRelacion] = useState(false);
  const sinNumero = useMemo(() => datos.asociados.filter((a) => !tieneNumero(a) && a.estado !== "transferido").length, [datos.asociados]);
  const [zipAvance, setZipAvance] = useState(null); // [hechos, total] mientras se generan las fichas
  const lista = useMemo(
    () => ordenarPorNumero(filtrarPadron(datos.asociados, derivados.mapaStands, filtro)),
    [datos.asociados, derivados.mapaStands, filtro],
  );
  const cambia = (k) => (e) => setFiltro((f) => ({ ...f, [k]: e.target.value }));
  const [vista, setVista] = useState("asociados"); // asociados | inquilinos
  const inquilinos = useMemo(() => listaInquilinos(datos.stands, derivados.indiceNombres), [datos.stands, derivados.indiceNombres]);
  const inquilinosVisibles = useRef(inquilinos); // lo que deja el filtro de la pestaña, para exportar lo que se ve
  const alFiltrarInquilinos = useCallback((filas) => { inquilinosVisibles.current = filas; }, []);
  const [standAbierto, setStandAbierto] = useState(null);
  const [traspaso, setTraspaso] = useState(null);

  const pag = usePaginacion(lista);
  async function exportar() {
    try {
      if (vista === "inquilinos") {
        await descargar(`inquilinos-${hoy().iso}.csv`, aCSV(COLUMNAS_INQUILINOS(derivados.porId), inquilinosVisibles.current));
        avisar("Lista de inquilinos exportada.");
        return;
      }
      const csv = aCSV(COLUMNAS_PADRON(derivados.mapaStands, derivados.atraso), lista);
      await descargar(`padron-asociados-${hoy().iso}.csv`, csv);
      // Toda extracción del padrón lleva también la relación en PDF (estructura del libro de hojas sueltas).
      try {
        const r = await descargarRelacion(lista, derivados.mapaStands);
        avisar(`Padrón exportado: Excel (CSV) y relación en PDF (${r.asociados} asociados, ${r.hojas} hoja${r.hojas === 1 ? "" : "s"}).`);
      } catch (e) {
        avisar(e?.code === "declined" ? "Padrón exportado en Excel (CSV); la relación en PDF no se descargó." : `Padrón exportado en Excel (CSV). La relación en PDF no se pudo generar: ${mensajeError(e)}`, e?.code === "declined" ? "ok" : "error");
      }
    } catch (e) {
      if (e?.code !== "declined") avisar(mensajeError(e), "error");
    }
  }

  /** Todas las fichas de la lista (según el filtro activo) en PDF, dentro de un ZIP. Solo administración. */
  async function descargarFichasZip() {
    if (zipAvance || !lista.length) return;
    if (!confirm(`Se generará la ficha PDF de ${lista.length} asociado${lista.length === 1 ? "" : "s"} (los de la lista actual), más la relación del padrón, y se descargarán en un ZIP. Puede tardar un par de minutos. ¿Continuar?`)) return;
    setZipAvance([0, lista.length]);
    try {
      const r = await pdfTodasLasFichas(lista, { mapaStands: derivados.mapaStands, onAvance: (hechos, total) => setZipAvance([hechos, total]) });
      await descargar(`fichas-padron-${hoy().iso}.zip`, r.zip);
      avisar(r.errores.length ? `${r.generadas} fichas en el ZIP; ${r.errores.length} no se pudieron generar: ${r.errores.slice(0, 3).join(" · ")}` : `${r.generadas} fichas y la relación del padrón descargadas en el ZIP.`, r.errores.length ? "error" : undefined);
    } catch (e) {
      if (e?.code !== "declined") avisar(mensajeError(e), "error");
    } finally {
      setZipAvance(null);
    }
  }

  return html`
    <div className="pagina">
      <${CabPagina} miga=${{ href: "#inicio", texto: "Inicio" }} titulo="Padrón de asociados"
        sub=${`${datos.asociados.length} asociados registrados${inquilinos.length ? ` · ${inquilinos.length} inquilinos` : ""}`}
        acciones=${html`
          ${caps.descargas && html`<button className="btn btn-ghost" onClick=${exportar}>Exportar a Excel (CSV)</button>`}
          ${caps.descargas && html`<button className="btn btn-ghost" onClick=${() => setCompletando(true)}>Completar DNI en un Excel…</button>`}
          ${caps.descargas && usuario?.esAdminGeneral && html`<button className="btn btn-ghost" disabled=${!!zipAvance} onClick=${descargarFichasZip}>${zipAvance ? `Generando ${zipAvance[0]} de ${zipAvance[1]}…` : "Descargar fichas en PDF (ZIP)"}</button>`}
          ${caps.descargas && html`<button className="btn btn-ghost" onClick=${() => setRelacion(true)}>Relación del padrón (PDF)</button>`}
          ${usuario?.esAdmin && html`<a className="btn btn-ghost" href="#actualizar">Actualizar con fichas del libro</a>`}
          ${usuario?.esAdminGeneral && puedeEscribir && html`<a className="btn btn-ghost" href="#numerar">Numerar a los sin N°${sinNumero ? ` (${sinNumero})` : ""}</a>`}
          ${puedeEscribir && reniecActivo() && html`<button className="btn btn-ghost" onClick=${() => setVerificando(true)}>Verificar DNI con RENIEC</button>`}
          ${puedeEscribir !== false && html`<a className="btn btn-primary" href="#nueva">+ Nueva ficha</a>`}`} />
      ${verificando && html`<${VerificacionMasiva} asociados=${lista} onCerrar=${() => setVerificando(false)} />`}
      ${completando && html`<${PanelCompletarDni} onCerrar=${() => setCompletando(false)} />`}
      ${relacion && html`<${PanelRelacion} asociados=${lista} onCerrar=${() => setRelacion(false)} />`}

      <div className="pestanas" role="tablist" aria-label="Qué ver del padrón">
        <button role="tab" id="pad-tab-asociados" aria-selected=${vista === "asociados"} onClick=${() => setVista("asociados")}>Asociados (${datos.asociados.length})</button>
        <button role="tab" id="pad-tab-inquilinos" aria-selected=${vista === "inquilinos"} onClick=${() => setVista("inquilinos")}>Inquilinos (${inquilinos.length})</button>
      </div>
      ${vista === "inquilinos" && html`<section className="card">
        <${TablaInquilinos} inquilinos=${inquilinos} onLista=${alFiltrarInquilinos} onAbrir=${puedeEscribir !== false ? setStandAbierto : null} />
      </section>`}
      ${standAbierto && html`<${PanelStand} stand=${standAbierto} onCerrar=${() => setStandAbierto(null)}
        onTraspaso=${() => { setTraspaso(standAbierto); setStandAbierto(null); }} />`}
      ${traspaso && html`<${PanelTraspaso} stand=${traspaso} onCerrar=${() => setTraspaso(null)} />`}

      ${vista === "asociados" && html`<section className="card">
        <div className="filtros">
          <label className="sr" htmlFor="pad-buscar">Buscar</label>
          <input id="pad-buscar" className="input buscar" type="search" placeholder="Buscar por DNI, nombre, N° de asociado o stand"
            value=${filtro.texto} onChange=${cambia("texto")} />
          <label className="sr" htmlFor="pad-galeria">Galería</label>
          <select id="pad-galeria" className="input" value=${filtro.galeria} onChange=${cambia("galeria")}>
            <option value="">Todas las galerías</option>
            ${GALERIAS.map((g) => html`<option key=${g.id} value=${g.id}>${g.nombre}</option>`)}
          </select>
          <label className="sr" htmlFor="pad-censo">Estado de la ficha</label>
          <select id="pad-censo" className="input" value=${filtro.censo} onChange=${cambia("censo")}>
            <option value="">Todo estado de ficha</option>
            ${Object.entries(ESTADOS_CENSO).map(([k, v]) => html`<option key=${k} value=${k}>${v.label}</option>`)}
            <option value="revisar">Por revisar (notas del libro) · ${datos.asociados.filter((a) => a.revisar).length}</option>
          </select>
        </div>
        <div className="tabla-caja">
          <table className="tabla">
            <thead><tr><th>N°</th><th>Asociado</th><th>DNI</th><th>Stands</th><th>Galería</th><th>Ficha</th><th>Pagos</th></tr></thead>
            <tbody>
              ${pag.porcion.map((a) => {
                const suyos = derivados.mapaStands.get(a.id) || [];
                const vendidos = derivados.anteriores.get(a.id) || [];
                const galerias = [...new Set(suyos.map((s) => nombreGaleria(s.galeria)))].join(", ");
                return html`
                  <tr key=${a.id} className="clic" onClick=${() => ir(`ficha-${a.id}`)}>
                    <td className="num muted">${tieneNumero(a) ? a.numero : html`<span title="Cedió su N° al vender">${etiquetaNumero(a)}</span>`}</td>
                    <td className="fuerte"><a href=${`#ficha-${a.id}`} onClick=${(e) => e.stopPropagation()} style=${{ color: "inherit" }}>${nombreCompleto(a)}</a></td>
                    <td className="num">${a.dni}${a.reniec?.verificadoAt ? html` <span className="muted" title="Verificado en RENIEC">✓</span>` : ""}</td>
                    <td className="num">${suyos.map((s) => s.codigo).join(", ") || (vendidos.length ? html`<span className="muted">Vendió ${vendidos.join(", ")}</span>` : "—")}</td>
                    <td>${galerias || "—"}</td>
                    <td><${BadgeCenso} estado=${a.censo?.estado || "pendiente"} />${(a.censo?.estado === "verificado" || a.censo?.estado === "actualizado") && faltantes(a).length ? html`<br /><span className="muted" style=${{ fontSize: "var(--t-xs)" }} title=${observacionFaltantes(a)}>falta: ${faltantes(a).slice(0, 3).join(", ")}${faltantes(a).length > 3 ? ` y ${faltantes(a).length - 3} más` : ""}</span>` : ""}</td>
                    <td><${BadgeAtraso} meses=${derivados.atraso(a).meses} /></td>
                  </tr>`;
              })}
            </tbody>
          </table>
          ${!lista.length && html`<${Vacio}>Ningún asociado coincide con la búsqueda.<//>`}
        </div>
        <div className="tabla-pie">
          <span>Mostrando ${pag.desde}–${pag.hasta} de ${lista.length} asociados${lista.length !== datos.asociados.length ? ` (${datos.asociados.length} en total)` : ""}</span>
          <${Paginador} pagina=${pag.pagina} total=${pag.total} onPagina=${pag.setPagina} />
        </div>
      </section>`}
    </div>`;
}
