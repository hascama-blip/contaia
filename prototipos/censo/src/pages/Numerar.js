// Numerar a los asociados que no tienen N° de padrón. Muestra el plan (quién, en qué orden y con
// qué N°) sin guardar nada; con «Asignar» se guarda. La última numeración se puede descargar y
// deshacer. Para administración (admin y administración general).
import { html, useState, useMemo } from "../components/html.js";
import { CabPagina, Badge, Barra, Vacio, mensajeError } from "../components/ui.js";
import { useApp } from "../components/contexto.js";
import { planNumeracion, ultimaNumeracion, ORDENES, ORIGEN_FECHA } from "../lib/numeracion.js";
import { aplicarNumeracion, deshacerNumeracion } from "../api/numeracion.js";
import { nombreCompleto } from "../lib/padron.js";
import { aCSV, descargar } from "../lib/exportar.js";
import { fecha, hoy } from "../lib/formato.js";

const referenciaTxt = (ref) => (ref?.fecha ? `${ORIGEN_FECHA[ref.origen] || "Fecha"} ${fecha(ref.fecha)}` : "Sin fecha");

export function Numerar() {
  const { datos, derivados, usuario, caps, avisar, puedeEscribir } = useApp();
  const [orden, setOrden] = useState("ingreso");
  const [desdeTxt, setDesdeTxt] = useState("");
  const [marcas, setMarcas] = useState({});
  const [avance, setAvance] = useState(null); // { hechos, total, texto }

  const desde = /^\d{1,7}$/.test(desdeTxt.trim()) && Number(desdeTxt) >= 1 ? Number(desdeTxt) : null;
  const desdeMal = desdeTxt.trim() !== "" && desde === null;
  const plan = useMemo(() => planNumeracion(datos.asociados, datos.stands, { orden, desde, marcas }), [datos.asociados, datos.stands, orden, desde, marcas]);
  const ultima = useMemo(() => ultimaNumeracion(datos.asociados), [datos.asociados]);

  if (!usuario?.esAdminGeneral || !puedeEscribir) {
    return html`<div className="pagina angosta"><div className="aviso aviso-alerta"><span>Esta herramienta es solo para la administración.</span></div></div>`;
  }

  const marcar = (id, valor) => setMarcas((m) => ({ ...m, [id]: valor }));
  const marcarTodos = (valor) => setMarcas(Object.fromEntries(plan.filas.map((f) => [f.id, valor])));
  const rango = plan.marcados === 1 ? `el N° ${plan.primero}` : `los N° ${plan.primero} al ${plan.ultimo}`;

  async function aplicar() {
    const filas = plan.filas.filter((f) => f.marcado && f.numero);
    if (!filas.length || desdeMal) return;
    if (!confirm(`Se asignará ${rango} a ${filas.length} asociado${filas.length === 1 ? "" : "s"}, en el orden de la lista. Después se puede deshacer desde esta misma pantalla. ¿Continuar?`)) return;
    setAvance({ hechos: 0, total: filas.length, texto: "Numerando" });
    try {
      const r = await aplicarNumeracion(filas, { asociados: datos.asociados, por: usuario.id, orden, onAvance: (hechos, total) => setAvance({ hechos, total, texto: "Numerando" }) });
      setMarcas({}); setDesdeTxt("");
      const n = r.asignados.length;
      avisar(`${n} asociado${n === 1 ? "" : "s"} numerado${n === 1 ? "" : "s"}${n ? ` (N° ${r.asignados[0].numero}${n > 1 ? ` al ${r.asignados[n - 1].numero}` : ""})` : ""}.${r.saltados.length ? ` ${r.saltados.length} no se tocaron: ${r.saltados[0].motivo}` : ""}`, r.saltados.length && !n ? "error" : "ok");
    } catch (e) {
      avisar(mensajeError(e), "error");
    } finally {
      setAvance(null);
    }
  }

  async function deshacer() {
    if (!ultima) return;
    const n = ultima.filas.length;
    if (!confirm(`Se quitará el N° a ${n === 1 ? "el asociado numerado" : `los ${n} asociados numerados`} el ${fecha(ultima.fecha)} (N° ${ultima.filas[0].numero}${n > 1 ? ` al ${ultima.filas[n - 1].numero}` : ""}): vuelven a quedar como estaban. ¿Continuar?`)) return;
    setAvance({ hechos: 0, total: n, texto: "Deshaciendo" });
    try {
      const r = await deshacerNumeracion(ultima.lote, { asociados: datos.asociados, por: usuario.id, onAvance: (hechos, total) => setAvance({ hechos, total, texto: "Deshaciendo" }) });
      avisar(`Numeración deshecha: ${r.revertidos} asociado${r.revertidos === 1 ? "" : "s"} sin N° otra vez.${r.intactos ? ` ${r.intactos} no se tocaron porque ya tenían otro N°.` : ""}`);
    } catch (e) {
      avisar(mensajeError(e), "error");
    } finally {
      setAvance(null);
    }
  }

  async function bajarUltima() {
    try {
      const stands = (a) => (derivados.mapaStands.get(a.id) || []).map((s) => s.codigo).join(" ");
      const csv = aCSV([
        { titulo: "N°", valor: (a) => a.numero },
        { titulo: "Apellidos y nombres", valor: (a) => nombreCompleto(a) },
        { titulo: "DNI", valor: (a) => a.dni },
        { titulo: "Stands", valor: stands },
        { titulo: "Antes figuraba", valor: (a) => a.numeroAsignado.antes || "sin N°" },
        { titulo: "Entró al padrón", valor: (a) => a.numeroAsignado.referencia || "" },
        { titulo: "Dato usado para el orden", valor: (a) => ORIGEN_FECHA[a.numeroAsignado.origen] || "" },
        { titulo: "N° asignado el", valor: (a) => a.numeroAsignado.fecha },
      ], ultima.filas);
      await descargar(`numeracion-${ultima.fecha || hoy().iso}.csv`, csv);
      avisar("Lista de la numeración descargada.");
    } catch (e) {
      if (e?.code !== "declined") avisar(mensajeError(e), "error");
    }
  }

  const sinMarcar = plan.filas.length - plan.marcados;
  return html`
    <div className="pagina">
      <${CabPagina} miga=${{ href: "#padron", texto: "Padrón" }} titulo="Numerar a los que no tienen N°"
        sub="Asigna el N° de asociado a quienes figuran sin número: primero se revisa la lista y luego se guarda." />

      <div className="card card-pad" style=${{ display: "grid", gap: 12 }}>
        <p className="ayuda" style=${{ margin: 0 }}>
          Entran los asociados que figuran <b>sin N°</b> (o como «S/N» del libro). Quienes vendieron y cedieron su N° («Transferido»)
          no entran. Cada uno recibe el número siguiente al mayor que ya existe, en el orden que elijas; los números en uso nunca se
          repiten. Vienen marcados los que hoy tienen un stand a su nombre: desmarca a quien no deba recibir N° todavía. En la ficha
          de cada uno queda anotado cuándo y cómo recibió su número.
        </p>
        <div className="fila-acciones" style=${{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "end" }}>
          <label className="campo" style=${{ margin: 0, minWidth: 320 }}>
            <span className="label">Orden de la numeración</span>
            <select id="num-orden" className="input" value=${orden} disabled=${!!avance} onChange=${(e) => setOrden(e.target.value)}>
              ${Object.entries(ORDENES).map(([k, v]) => html`<option key=${k} value=${k}>${v}</option>`)}
            </select>
          </label>
          <label className="campo" style=${{ margin: 0, width: 190 }}>
            <span className="label">Empezar desde el N°</span>
            <input id="num-desde" className="input" inputMode="numeric" placeholder=${String(plan.siguiente)} value=${desdeTxt} disabled=${!!avance}
              onChange=${(e) => setDesdeTxt(e.target.value)} aria-invalid=${desdeMal} />
          </label>
          <button id="num-aplicar" className="btn btn-primary" disabled=${!!avance || !plan.marcados || desdeMal} onClick=${aplicar}>
            ${plan.marcados ? `Asignar ${rango} (${plan.marcados})` : "Nada por numerar"}
          </button>
        </div>
        ${desdeMal && html`<div className="aviso aviso-peligro"><span>Escribe un número entero, por ejemplo ${plan.siguiente}. Si lo dejas vacío se empieza en el ${plan.siguiente}.</span></div>`}
        ${desde !== null && desde < plan.siguiente && html`<p className="ayuda" style=${{ margin: 0 }}>El mayor N° en uso es el ${plan.siguiente - 1}: al empezar antes se ocupan solo los números libres (los que ya tiene alguien se saltan).</p>`}
        ${avance && html`<div><div className="tabla-pie" style=${{ padding: "6px 0", border: 0 }}><span>${avance.texto} ${avance.hechos} de ${avance.total}…</span></div><${Barra} pct=${Math.round((avance.hechos / Math.max(1, avance.total)) * 100)} tono="ok" /></div>`}
      </div>

      ${ultima && html`
        <div id="num-ultima" className="card card-pad" style=${{ marginTop: 16, display: "grid", gap: 10 }}>
          <div style=${{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
            <span><b>Última numeración:</b> ${ultima.filas.length} asociado${ultima.filas.length === 1 ? "" : "s"} el ${fecha(ultima.fecha)}
              ${" "}(N° ${ultima.filas[0].numero}${ultima.filas.length > 1 ? ` al ${ultima.filas[ultima.filas.length - 1].numero}` : ""})${ultima.filas[0].numeroAsignado.modo === "fichas" ? ", al cargar fichas o expedientes" : ""}.</span>
            <span style=${{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              ${caps.descargas && html`<button className="btn btn-ghost" disabled=${!!avance} onClick=${bajarUltima}>Descargar la lista (CSV)</button>`}
              <button id="num-deshacer" className="btn btn-ghost" disabled=${!!avance} onClick=${deshacer}>Deshacer esta numeración</button>
            </span>
          </div>
          <details>
            <summary>Ver a quiénes se numeró</summary>
            <div className="tabla-caja" style=${{ marginTop: 8 }}>
              <table className="tabla">
                <thead><tr><th>N°</th><th>Asociado</th><th>DNI</th><th>Stands</th><th>Antes figuraba</th></tr></thead>
                <tbody>${ultima.filas.map((a) => html`
                  <tr key=${a.id}>
                    <td className="num fuerte">${a.numero}</td>
                    <td><a href=${`#ficha-${a.id}`}>${nombreCompleto(a)}</a></td>
                    <td className="num">${a.dni || "—"}</td>
                    <td className="num">${(derivados.mapaStands.get(a.id) || []).map((s) => s.codigo).join(", ") || "—"}</td>
                    <td className="muted">${a.numeroAsignado.antes || "sin N°"}</td>
                  </tr>`)}</tbody>
              </table>
            </div>
          </details>
        </div>`}

      ${plan.filas.length > 0 && html`
        <div className="aviso aviso-info" style=${{ marginTop: 16 }}>
          <span><b>Revisión (todavía no se guardó nada).</b> ${plan.filas.length} sin N° · ${plan.marcados ? `${plan.marcados} recibirán ${rango}` : "ninguno marcado"}
            ${sinMarcar ? ` · ${sinMarcar} sin marcar (no se numeran)` : ""}${plan.transferidos ? ` · ${plan.transferidos} «Transferido» que no entran` : ""}.</span>
        </div>
        <div className="card" style=${{ marginTop: 12 }}>
          <div className="tabla-caja">
            <table className="tabla" id="num-tabla">
              <thead><tr>
                <th><input type="checkbox" aria-label="Marcar o desmarcar todos" checked=${plan.marcados === plan.filas.length} disabled=${!!avance}
                  onChange=${(e) => marcarTodos(e.target.checked)} /></th>
                <th>N° nuevo</th><th>Asociado</th><th>DNI</th><th>Stands</th><th>Hoy figura</th><th>Entró al padrón</th><th>Nota</th>
              </tr></thead>
              <tbody>
                ${plan.filas.map((f) => html`
                  <tr key=${f.id}>
                    <td><input type="checkbox" aria-label=${`Numerar a ${f.nombre}`} checked=${f.marcado} disabled=${!!avance} onChange=${(e) => marcar(f.id, e.target.checked)} /></td>
                    <td className="num fuerte">${f.numero ?? html`<span className="muted">—</span>`}</td>
                    <td><a href=${`#ficha-${f.id}`}>${f.nombre}</a></td>
                    <td className="num">${f.a.dni || "—"}</td>
                    <td className="num">${f.stands.join(", ") || "—"}</td>
                    <td className="muted">${f.antes || "sin N°"}</td>
                    <td>${referenciaTxt(f.ref)}</td>
                    <td>${f.motivo ? html`<${Badge} tono="alerta">${f.motivo}<//>` : html`<span className="muted">—</span>`}</td>
                  </tr>`)}
              </tbody>
            </table>
          </div>
        </div>`}
      ${!plan.filas.length && html`<div className="card" style=${{ marginTop: 16 }}><${Vacio}>Ningún asociado vigente está sin N°.${plan.transferidos ? ` (${plan.transferidos} «Transferido» cedieron el suyo al vender.)` : ""}<//></div>`}
    </div>`;
}
