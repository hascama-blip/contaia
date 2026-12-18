// Ficha del asociado: datos, familia, stands, pagos, incidencias y documentos.
import { html, useState, useEffect, useMemo } from "../components/html.js";
import { CabPagina, Tarjeta, BadgeAsociado, BadgeStand, BadgeGravedad, BadgeIncidencia, Vacio, mensajeError, Badge } from "../components/ui.js";
import { FichaForm } from "../components/FichaForm.js";
import { FotoCampo, ArchivoCampo, FirmaCampo } from "../components/Archivos.js";
import { CuadroAnual, Leyenda, PanelPago, PanelRevertirPago, ListaAnulaciones } from "../components/Pagos.js";
import { PanelIncidencia } from "../components/Incidencias.js";
import { Documentos } from "../components/Documentos.js";
import { PanelTraspaso, HistorialPropietarios } from "../components/Traspaso.js";
import { useApp } from "../components/contexto.js";
import { ESTADOS_CENSO } from "../lib/types.js";
import { nombreCompleto, nombreGaleria, etiquetaNumero, tieneNumero, numeroCedido, faltantes, observacionFaltantes, fichaDeAsociacion, nombreEnAsociacion, compararCodigos } from "../lib/padron.js";
import { registrosDe, anulacionesDe, deudaStand } from "../lib/pagos.js";
import { incidenciasDe } from "../lib/incidencias.js";
import { standsAnteriores } from "../lib/propietarios.js";
import { fecha, soles } from "../lib/formato.js";
import { nombresDe } from "../lib/usuario.js";
import { actualizarFicha, cambiarEstadoCenso, adjuntarArchivo, marcarRevisada, quitarArchivo } from "../api/asociados.js";
import { actualizarDesdeReniec } from "../api/reniec.js";
import { pdfFicha, descargar } from "../lib/exportar.js";

const PESTANAS = [
  ["datos", "Datos personales"],
  ["familia", "Familia"],
  ["stands", "Stands e historial"],
  ["pagos", "Pagos"],
  ["incidencias", "Incidencias"],
  ["huella", "Huella y firma"],
];

function fichaDesde(a, stands) {
  return {
    ...a,
    nacimiento: { departamento: "", provincia: "", distrito: "", ...(a.nacimiento || {}) },
    conyuge: { nombre: "", dni: "", celular: "", ...(a.conyuge || {}) },
    hijos: [...(a.hijos || [])],
    familiares: [...(a.familiares || [])],
    compromiso: { estatutos: false, datos: false, ...(a.compromiso || {}) },
    standsTexto: stands.map((s) => s.codigo).join(", "),
  };
}

export function Ficha({ id }) {
  const { datos, derivados, usuario, caps, avisar, puedeEscribir, puedeIncidencias } = useApp();
  const a = derivados.porId.get(id);
  const stands = derivados.mapaStands.get(id) || [];
  const [pestana, setPestana] = useState("datos");
  const [ficha, setFicha] = useState(() => (a ? fichaDesde(a, stands) : null));
  const [sucio, setSucio] = useState(false);
  const [errores, setErrores] = useState({});
  const [ocupado, setOcupado] = useState(false);
  const [panel, setPanel] = useState(null);
  const [nombrePor, setNombrePor] = useState("");
  const editable = puedeEscribir !== false;

  // Si otro usuario cambia la ficha y aquí no hay cambios sin guardar, se refresca.
  useEffect(() => {
    if (a && !sucio) setFicha(fichaDesde(a, stands));
  }, [a, stands.map((s) => s.codigo).join(",")]);

  useEffect(() => {
    const por = a?.censo?.por;
    if (por) nombresDe([por]).then((m) => setNombrePor(m[por] || ""));
  }, [a?.censo?.por]);

  const incidencias = useMemo(() => incidenciasDe(id, datos.incidencias), [id, datos.incidencias]);
  const anteriores = useMemo(() => standsAnteriores(id, datos.stands, derivados.porId), [id, datos.stands, derivados.porId]);
  // Stands de la Asociación que el libro anota como "APCCIC-<esta persona>" (no son suyos: son de la Asociación).
  const deAsociacion = useMemo(() => datos.stands.filter((s) => fichaDeAsociacion(s, derivados.porId, derivados.indiceNombres)?.id === id).sort((x, y) => compararCodigos(x.codigo, y.codigo)),
    [id, datos.stands, derivados.porId, derivados.indiceNombres]);

  if (!a || !ficha) {
    return html`<div className="pagina"><${CabPagina} miga=${{ href: "#padron", texto: "Padrón" }} titulo="Ficha no encontrada"
      sub="Puede que se haya vaciado o que el enlace esté incompleto." /></div>`;
  }

  const setFichaSucia = (actualizar) => { setSucio(true); setFicha(actualizar); };

  async function guardar() {
    setOcupado(true);
    try {
      await actualizarFicha(id, ficha, { asociados: datos.asociados, stands: datos.stands, standsActuales: stands, por: usuario?.id });
      setSucio(false);
      setErrores({});
      avisar("Ficha guardada.");
    } catch (e) {
      setErrores(e.errores || {});
      if (e.errores) setPestana(e.errores.conyugeDni && Object.keys(e.errores).length === 1 ? "familia" : "datos");
      avisar(mensajeError(e), "error");
    } finally {
      setOcupado(false);
    }
  }

  async function estadoCenso(estado) {
    try {
      await cambiarEstadoCenso(id, estado, { por: usuario?.id });
      avisar(`Ficha: ${ESTADOS_CENSO[estado].label}.`);
    } catch (e) {
      avisar(mensajeError(e), "error");
    }
  }

  async function bajarPDF() {
    try {
      avisar("Preparando el PDF…");
      const blob = await pdfFicha(a, { stands });
      await descargar(`ficha-${a.numero}-${a.apellidoPaterno}.pdf`, blob);
    } catch (e) {
      if (e?.code !== "declined") avisar(mensajeError(e), "error");
    }
  }

  const subir = (tipo) => (archivo) => adjuntarArchivo(id, tipo, archivo).then(() => avisar("Archivo guardado en la ficha."));
  const puedeSubir = caps.archivos && editable;
  async function actualizarReniec() {
    if (sucio && !confirm("Hay cambios sin guardar en la ficha. ¿Actualizar desde RENIEC igual? Se perderán esos cambios.")) return;
    const dni = String(ficha.dni || "").replace(/\D/g, "");
    try {
      const r = await actualizarDesdeReniec({ ...a, dni }, { por: usuario?.id, conFoto: puedeSubir });
      if (r.simulado) { avisar("El servidor no tiene token de RENIEC: no se cambió nada.", "error"); return; }
      setSucio(false);
      avisar(`Ficha actualizada con RENIEC: ${r.persona.apellidoPaterno} ${r.persona.apellidoMaterno}, ${r.persona.nombres}.${r.foto ? " Foto del DNI guardada." : r.persona.fotoGenerica ? " RENIEC no tiene foto de esta persona." : ""}`);
    } catch (e) { avisar(mensajeError(e), "error"); }
  }
  const estado = a.censo?.estado || "pendiente";
  const deudaTotal = stands.reduce((s, st) => s + deudaStand(registrosDe(derivados.indicePagos, st.codigo, derivados.h.anio), derivados.h.anio, derivados.h).monto, 0);

  const contenido = {
    datos: html`<${FichaForm} ficha=${ficha} setFicha=${setFichaSucia} errores=${errores} numerar=${false} onFotoReniec=${puedeSubir ? subir("foto") : null}
      onActualizarReniec=${editable ? actualizarReniec : null}
      bloqueado=${!editable} secciones=${["identificacion", "personales", "contacto", "vinculo", "compromiso"]} />`,
    familia: html`<${FichaForm} ficha=${ficha} setFicha=${setFichaSucia} errores=${errores} numerar=${false}
      bloqueado=${!editable} secciones=${["conyuge", "hijos", "familiares"]} />`,
    stands: html`
      ${deAsociacion.length > 0 && html`<div className="aviso aviso-info" style=${{ marginBottom: 12 }}><span>
        <strong>Stands de la asociación:</strong> ${deAsociacion.map((s) => s.codigo).join(", ")}. ${deAsociacion.every((s) => s.inquilino?.nombre) ? "Los ocupa como inquilino; figura" : "Figuran"} como <strong>${nombreEnAsociacion(deAsociacion[0], a)}</strong>: son propiedad de la Asociación, no de esta persona.</span></div>`}
      ${!stands.length && html`<${Vacio}>${anteriores.length ? "Hoy no tiene stands a su nombre." : "Sin stands asignados."}<//>`}
      ${stands.length > 0 && html`
        <div className="tabla-caja"><table className="tabla">
          <thead><tr><th>Stand</th><th>Galería</th><th>N° cuenta</th><th>Área</th><th>Giro</th><th>Inquilino actual</th><th>Estado</th>${editable && html`<th></th>`}</tr></thead>
          <tbody>${stands.map((s) => html`<tr key=${s.codigo}>
            <td className="fuerte num">${s.codigo}</td><td>${nombreGaleria(s.galeria)}</td><td className="num">${s.cuenta || "—"}</td>
            <td className="num">${s.area ? `${s.area} m²` : "—"}</td><td>${s.giro || "—"}</td>
            <td>${s.inquilino?.nombre || "—"}</td><td><${BadgeStand} estado=${s.estado} /></td>
            ${editable && html`<td><button className="btn btn-ghost btn-sm" onClick=${() => setPanel({ tipo: "traspaso", stand: s })}>Registrar venta</button></td>`}</tr>`)}</tbody>
        </table></div>
        <p className="ayuda" style=${{ marginTop: 10 }}>Si vendió o traspasó un stand, usa <strong>Registrar venta</strong>: el nuevo dueño queda como propietario y esta persona pasa al historial (no se borra). Giro e inquilino se cambian en <a href="#stands">Stands</a>.</p>
        <h3 className="subtitulo-ficha">Propietarios de cada stand</h3>
        ${stands.map((s) => html`<div key=${s.codigo} className="historial-stand">
          <div className="historial-cab"><h3>Stand ${s.codigo}</h3></div>
          <${HistorialPropietarios} stand=${s} compacto />
        </div>`)}`}
      ${anteriores.length > 0 && html`
        <h3 className="subtitulo-ficha">Stands que tuvo antes</h3>
        <div className="tabla-caja"><table className="tabla">
          <thead><tr><th>Stand</th><th>Fue propietario</th><th>Motivo</th><th>Pasó a</th></tr></thead>
          <tbody>${anteriores.map(({ stand: s, tramo, siguiente }) => html`<tr key=${`${s.codigo}-${tramo.hasta}`}>
            <td className="fuerte num">${s.codigo}</td>
            <td>${tramo.desde ? `${fecha(tramo.desde)} – ` : "Hasta "}${fecha(tramo.hasta)}</td>
            <td>${tramo.motivo}${tramo.documento ? html`<span className="celda-sub">${tramo.documento}</span>` : ""}</td>
            <td>${siguiente?.asociado ? html`<a href=${`#ficha-${siguiente.asociado.id}`}>${siguiente.nombre}</a>` : siguiente?.nombre || html`<span className="muted">Sin propietario</span>`}</td>
          </tr>`)}</tbody>
        </table></div>`}`,
    pagos: html`
      <div style=${{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", marginBottom: 12 }}>
        <${Leyenda} />
        ${editable && stands.length > 0 && html`<button className="btn btn-primary btn-sm" onClick=${() => setPanel({ tipo: "pago", stand: stands[0].codigo })}>Registrar pago</button>`}
      </div>
      ${stands.map((s) => html`<div key=${s.codigo} style=${{ marginBottom: 16 }}>
        <p className="label" style=${{ marginBottom: 6 }}>Stand ${s.codigo} · ${derivados.h.anio}</p>
        <${CuadroAnual} registros=${registrosDe(derivados.indicePagos, s.codigo, derivados.h.anio)} anio=${derivados.h.anio}
          onCelda=${editable ? (concepto, mes) => setPanel({ tipo: "pago", stand: s.codigo, concepto, mes }) : null}
          onPagado=${editable ? (concepto, mes, registro) => setPanel({ tipo: "revertir", stand: s.codigo, concepto, mes, registro }) : null} />
        <${ListaAnulaciones} anulaciones=${anulacionesDe(derivados.indicePagos, s.codigo, derivados.h.anio)} />
      </div>`)}
      ${editable && stands.length > 0 && html`<p className="ayuda">Toca una cuota pagada (✓) para ver el detalle o revertir el pago.</p>`}`,
    incidencias: html`
      <div style=${{ display: "flex", justifyContent: "flex-end", marginBottom: 10 }}>
        ${(editable || puedeIncidencias === true) && html`<button className="btn btn-primary btn-sm" onClick=${() => setPanel({ tipo: "incidencia" })}>Registrar incidencia</button>`}
      </div>
      ${!incidencias.length && html`<${Vacio}>Sin llamadas de atención registradas.<//>`}
      ${incidencias.length > 0 && html`<div className="tabla-caja"><table className="tabla">
        <thead><tr><th>Fecha</th><th>Tipo</th><th>Gravedad</th><th>Medida</th><th>Estado</th></tr></thead>
        <tbody>${incidencias.map((i) => html`<tr key=${i.id}><td className="num">${fecha(i.fecha)}</td><td>${i.tipo}</td>
          <td><${BadgeGravedad} estado=${i.gravedad} /></td><td>${i.medida}</td><td><${BadgeIncidencia} estado=${i.estado} /></td></tr>`)}</tbody>
      </table></div>`}`,
    huella: html`
      <div className="rejilla r-3">
        <${ArchivoCampo} id="doc-huella" etiqueta="Huella digital" valorId=${a.archivos?.huella} onArchivo=${subir("huella")} habilitado=${puedeSubir} textoBoton="Subir huella" />
        <${ArchivoCampo} id="doc-dni" etiqueta="Foto del DNI" valorId=${a.archivos?.dni} onArchivo=${subir("dni")} habilitado=${puedeSubir} textoBoton="Subir foto del DNI" />
        <${FirmaCampo} valorId=${a.archivos?.firma} onArchivo=${subir("firma")} habilitado=${puedeSubir} />
      </div>
      ${!caps.archivos && html`<p className="ayuda" style=${{ marginTop: 12 }}>Subir archivos requiere acceso de edición a esta página.</p>`}`,
  };

  const standsTxt = stands.map((s) => s.codigo).join(", ");
  return html`
    <div className="pagina">
      <${CabPagina} miga=${{ href: "#padron", texto: "Padrón" }} titulo=${nombreCompleto(a)}
        sub=${html`${etiquetaNumero(a)}${a.numeroHeredadoDe ? html` <span className="muted" title=${`Heredó el N° de ${a.numeroHeredadoDe.nombre} al comprar el stand ${a.numeroHeredadoDe.stand}`}>(antes de ${a.numeroHeredadoDe.nombre})</span>` : ""}${a.numeroAsignado && tieneNumero(a) && String(a.numero) === String(a.numeroAsignado.numero) ? html` <span className="muted" title=${`${a.numeroAsignado.modo === "fichas" ? "Recibió su N° al quedar registrado como titular (carga de fichas o expedientes)" : "Recibió su N° en la numeración de los que no tenían"}${a.numeroAsignado.antes ? ` (antes figuraba «${a.numeroAsignado.antes}»)` : ""}`}>(asignado el ${fecha(a.numeroAsignado.fecha)})</span>` : ""}${!tieneNumero(a) && numeroCedido(a) ? html` <span className="muted" title=${`Cedió su N° al vender el stand ${numeroCedido(a).stand}`}>(cedido a ${numeroCedido(a).cedidoANombre} el ${fecha(numeroCedido(a).hasta)})</span>` : ""} · DNI ${a.dni} · ${stands.length > 1 ? "Stands" : "Stand"} ${standsTxt || "—"} · Ingreso ${fecha(a.fechaIngreso)} <${BadgeAsociado} estado=${a.estado} />${a.reniec?.verificadoAt && html` <span title=${`Datos tomados de RENIEC el ${fecha(a.reniec.verificadoAt.slice(0, 10))}`}><${Badge} tono="ok" punto>RENIEC</${Badge}></span>`}`}
        acciones=${html`
          ${caps.descargas && html`<button className="btn btn-ghost" onClick=${bajarPDF}>Descargar ficha PDF</button>`}
          ${editable && html`<button className="btn btn-primary" disabled=${!sucio || ocupado} onClick=${guardar}>${ocupado ? "Guardando…" : sucio ? "Guardar cambios" : "Sin cambios"}</button>`}`} />

      ${a.revisar && html`
        <div className="aviso aviso-alerta" role="status" style=${{ alignItems: "center", flexWrap: "wrap" }}>
          <span style=${{ flex: "1 1 320px" }}><strong>Ficha por revisar.</strong> ${a.observaciones || "Revisa los datos con la ficha del libro."}</span>
          ${editable && html`<button className="btn btn-ghost btn-sm" onClick=${() => marcarRevisada(id, { por: usuario?.id }).then(() => avisar("Ficha marcada como revisada."), (e) => avisar(mensajeError(e), "error"))}>Ya la revisé</button>`}
        </div>`}

      <div className="rejilla r-8-4" style=${{ alignItems: "start" }}>
        <section className="card">
          <div className="pestanas" role="tablist" style=${{ padding: "0 12px" }}>
            ${PESTANAS.map(([k, t]) => html`<button key=${k} role="tab" aria-selected=${pestana === k} onClick=${() => setPestana(k)}>${t}</button>`)}
          </div>
          <div className="card-cuerpo" style=${{ paddingTop: 18 }}>${contenido[pestana]}</div>
        </section>

        <div style=${{ display: "flex", flexDirection: "column", gap: 16 }}>
          <${Tarjeta}>
            <${FotoCampo} id="foto-ficha" valorId=${a.archivos?.foto} onArchivo=${subir("foto")} habilitado=${puedeSubir}
              onQuitar=${puedeSubir ? () => quitarArchivo(id, "foto", a.archivos?.foto).then(() => avisar("Foto quitada."), (e) => avisar(mensajeError(e), "error")) : null} />
          <//>
          <${Tarjeta} titulo="Estado de la ficha">
            <div className="segmentos" role="group" aria-label="Estado de la ficha" style=${{ flexWrap: "wrap" }}>
              ${Object.entries(ESTADOS_CENSO).map(([k, v]) => html`<button key=${k} aria-pressed=${estado === k} disabled=${!editable}
                onClick=${() => estado !== k && estadoCenso(k)}>${v.label}</button>`)}
            </div>
            <p className="ayuda" style=${{ marginTop: 10 }}>
              ${a.censo?.fecha ? `Último cambio el ${fecha(a.censo.fecha)}${nombrePor ? ` por ${nombrePor}` : ""}.` : "Aún no se visita."}
              ${a.censo?.visita ? ` Segunda visita programada el ${fecha(a.censo.visita)}.` : ""}
            </p>
            ${(estado === "verificado" || estado === "actualizado") && html`<p className=${`ayuda ${faltantes(a).length ? "obs-faltan" : ""}`} style=${{ marginTop: 8 }}>
              ${faltantes(a).length ? html`<strong>Observación:</strong> ${observacionFaltantes(a)}` : html`<strong>Ficha completa:</strong> foto, huella, firma, copia del DNI, contacto y autorización de datos.`}
            </p>`}
            <p className="ayuda" style=${{ marginTop: 6 }}>Verificado = datos confirmados con RENIEC (se marca solo al actualizar desde RENIEC). La observación indica lo que falta completar en la ficha, por ejemplo firma o huella.</p>
          <//>
          <${Tarjeta} titulo=${`Cuenta corriente ${derivados.h.anio}`}>
            <ul className="lista">
              <li><span>Deuda vencida</span><span className="num" style=${{ color: deudaTotal ? "var(--peligro)" : "var(--ok)", fontWeight: 700 }}>${deudaTotal ? soles(deudaTotal) : "Al día"}</span></li>
              <li><span>Incidencias registradas</span><span className="num">${incidencias.length}</span></li>
            </ul>
          <//>
        </div>
      </div>

      <${Documentos} asociado=${a} />

      ${panel?.tipo === "pago" && html`<${PanelPago} inicial=${{ ...panel, anio: derivados.h.anio }} stands=${stands} onCerrar=${() => setPanel(null)} />`}
      ${panel?.tipo === "revertir" && html`<${PanelRevertirPago} ...${panel} anio=${derivados.h.anio} onCerrar=${() => setPanel(null)} />`}
      ${panel?.tipo === "traspaso" && html`<${PanelTraspaso} stand=${panel.stand} onCerrar=${() => setPanel(null)} />`}
      ${panel?.tipo === "incidencia" && html`<${PanelIncidencia} inicial=${{ asociadoId: id, stand: stands[0]?.codigo }} onCerrar=${() => setPanel(null)} />`}
    </div>`;
}
