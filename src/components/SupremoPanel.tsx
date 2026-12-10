"use client";

import { useEffect, useState, useCallback, Fragment } from "react";
import EvidenciasSupremo from "@/components/EvidenciasSupremo";
import DemoSupremo from "@/components/DemoSupremo";

interface Solicitud {
  id: string;
  nombre: string;
  email: string;
  createdAt: string;
  estado?: "pendiente" | "aprobado" | "rechazado";
  decididoAt?: string;
  modulos?: string[];
  plan?: "basico" | "regular" | "premium" | "equipo";
  /** Vencimiento del plan de paga (YYYY-MM-DD); vacío = sin vencimiento. */
  planVence?: string;
  operadores?: number;
}

// Planes que el supremo asigna (cada uno desbloquea sus módulos).
const PLANES_OPC: { key: "basico" | "regular" | "premium" | "equipo"; label: string; desc: string }[] = [
  { key: "basico", label: "Básico (gratis)", desc: "Reporte analítico + Consultas tributarias · 3 generaciones por paso" },
  { key: "regular", label: "Regular", desc: "5 generaciones + Detalle SIRE y Visor Tributario" },
  { key: "premium", label: "Premium", desc: "+ RTT, Descarga masiva (500/mes) y seguimiento 24 h del buzón" },
  { key: "equipo", label: "Plan Empresas", desc: "A cotizar: todo Premium + operadores y límites a medida" },
];

// Utilitarios que el supremo puede habilitar por cuenta.
const UTILITARIOS_OPC: { key: string; label: string }[] = [
  { key: "conciliacion", label: "Conciliación bancaria" },
  { key: "ventas-caja", label: "Ventas vs Caja Virtual" },
  { key: "banco-word", label: "Estado de cuenta → Excel" },
  { key: "analisis-rtp", label: "Análisis para RTP" },
  { key: "proyeccion", label: "Proyección tributaria" },
  { key: "caja-virtual", label: "Caja virtual · reportes por sede" },
  { key: "planilla", label: "Planilla · AFP / ONP y honorarios (PLAME)" },
  { key: "kallpa", label: "Kallpa Green Manager (5 agentes; incluye planilla, proyección y honorarios)" },
  { key: "honorarios", label: "Solo honorarios (RxH) — pantalla aparte" },
];

interface Aviso { id: string; titulo: string; texto: string; at: string; hasta?: string }

// Fecha (YYYY-MM-DD) a N días de hoy, para el vencimiento por defecto del plan.
function enDias(n: number): string {
  const d = new Date(); d.setDate(d.getDate() + n);
  return d.toISOString().slice(0, 10);
}

type Filtro = "pendiente" | "aprobado" | "rechazado" | "todas";

const BADGE: Record<string, { txt: string; cls: string }> = {
  pendiente: { txt: "⏳ Pendiente", cls: "bg-amber-100 text-amber-700" },
  aprobado: { txt: "✅ Aprobado", cls: "bg-emerald-100 text-emerald-700" },
  rechazado: { txt: "⛔ Rechazado", cls: "bg-red-100 text-red-700" },
};

function fmt(iso?: string) {
  if (!iso) return "";
  try { return new Date(iso).toLocaleString("es-PE", { dateStyle: "short", timeStyle: "short" }); } catch { return iso; }
}

export default function SupremoPanel() {
  // Si se entró por /supremo?u=<id> (link de un solicitante), mostrar TODAS y resaltarlo.
  const destacadoId = typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("u")
    : null;
  const [filtro, setFiltro] = useState<Filtro>(destacadoId ? "todas" : "pendiente");
  const [lista, setLista] = useState<Solicitud[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reseteando, setReseteando] = useState(false);
  // Detalle de operadores por cuenta (expandible).
  const [expandido, setExpandido] = useState<string | null>(null);
  const [opsDetalle, setOpsDetalle] = useState<Record<string, { id: string; nombre: string; email: string; createdAt: string }[]>>({});
  // Diagnóstico del navegador (Browserless).
  const [diag, setDiag] = useState<any>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [wsUrl, setWsUrl] = useState("");
  // URL de Browserless guardada en la app (alternativa a la variable de Render).
  const [urlGuardada, setUrlGuardada] = useState<{ configurada: boolean; preview: string } | null>(null);
  const [guardarBusy, setGuardarBusy] = useState(false);
  const [guardarMsg, setGuardarMsg] = useState<string | null>(null);
  // Copia de seguridad (backup/restauración de la base de datos).
  const [bkBusy, setBkBusy] = useState<string | null>(null);
  const [bkMsg, setBkMsg] = useState<string | null>(null);
  // Integraciones antibloqueo (captcha + proxy).
  const [integ, setInteg] = useState<any>(null);
  const [capKey, setCapKey] = useState("");
  const [pxServer, setPxServer] = useState("");
  const [pxUser, setPxUser] = useState("");
  const [pxPass, setPxPass] = useState("");
  const [integBusy, setIntegBusy] = useState<string | null>(null);
  const [integMsg, setIntegMsg] = useState<string | null>(null);
  const [proxyTest, setProxyTest] = useState<string | null>(null);
  const [proxyBusy, setProxyBusy] = useState(false);
  const [proxySesion, setProxySesion] = useState("");

  async function probarProxyUI() {
    setProxyBusy(true);
    const conSes = proxySesion.trim() ? ` (sesión ${proxySesion.trim()})` : "";
    setProxyTest(`Probando${conSes}… (abre un navegador con el proxy y toca SUNAT, ~30–50s)`);
    try {
      const res = await fetch("/api/supremo/probar-proxy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sesion: proxySesion.trim() || undefined }),
      });
      const d = await res.json().catch(() => ({}));
      // Desglose por paso: si HTTP/IP sale bien pero HTTPS o SUNAT fallan, el
      // proxy no tuneliza HTTPS (CONNECT) → el bot da chrome-error en el login.
      const icono = (v?: string) => (v === "ok" ? "✓" : v ? `✗ ${v}` : "—");
      const desglose =
        d.http !== undefined
          ? `\n  • IP (HTTP): ${d.ip ? `${icono(d.http)} ${d.ip}` : icono(d.http)}` +
            `\n  • HTTPS (ipify): ${icono(d.https)}` +
            `\n  • SUNAT (e-menu, HTTPS): ${icono(d.sunat)}` +
            (d.usuario ? `\n  • Peer: ${d.usuario}` : "")
          : "";
      if (d.ok) {
        setProxyTest(`✓ Proxy OK — llega a SUNAT por HTTPS. IP de salida: ${d.ip ?? "?"} (${d.ms} ms). Sirve para la Opción A (RTT).${desglose}`);
      } else if (d.ip && (d.https !== "ok" || d.sunat !== "ok")) {
        setProxyTest(`⚠️ El proxy da IP (${d.ip}) pero NO llega a SUNAT por HTTPS → el bot dará chrome-error en el login. El proxy debe permitir CONNECT/HTTPS.${desglose}`);
      } else {
        setProxyTest(`✗ Falló: ${d.error ?? "sin respuesta"}. Revisa que el proxy autentique por usuario/clave desde cualquier IP (no whitelist).${desglose}`);
      }
    } catch {
      setProxyTest("✗ Error de red al probar el proxy.");
    } finally {
      setProxyBusy(false);
    }
  }

  async function toggleOperadores(s: Solicitud) {
    if (expandido === s.id) { setExpandido(null); return; }
    setExpandido(s.id);
    if (!opsDetalle[s.id]) {
      try {
        const res = await fetch(`/api/supremo/operadores?adminId=${encodeURIComponent(s.id)}`);
        const data = await res.json().catch(() => ({}));
        if (res.ok) setOpsDetalle((p) => ({ ...p, [s.id]: data.operadores ?? [] }));
      } catch { /* */ }
    }
  }

  const cargar = useCallback(async () => {
    setCargando(true); setError(null);
    try {
      const qs = filtro === "todas" ? "" : `?estado=${filtro}`;
      const res = await fetch(`/api/supremo/solicitudes${qs}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error ?? "No se pudo cargar."); return; }
      setLista(data.solicitudes ?? []);
    } catch {
      setError("Se cortó la conexión.");
    } finally { setCargando(false); }
  }, [filtro]);

  useEffect(() => { cargar(); }, [cargar]);

  // Carga si ya hay una URL de Browserless guardada en la app.
  useEffect(() => {
    fetch("/api/supremo/navegador-url")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setUrlGuardada({ configurada: d.configurada, preview: d.preview }))
      .catch(() => {});
  }, []);

  const cargarInteg = useCallback(() => {
    fetch("/api/supremo/integraciones")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        setInteg(d);
        setPxServer(d.proxy?.server ?? "");
      })
      .catch(() => {});
  }, []);
  useEffect(() => { cargarInteg(); }, [cargarInteg]);

  async function guardarInteg(patch: Record<string, string>, etiqueta: string) {
    setIntegBusy(etiqueta); setIntegMsg(null);
    try {
      const res = await fetch("/api/supremo/integraciones", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setIntegMsg(d.error ?? "No se pudo guardar."); return; }
      setIntegMsg("✅ Guardado.");
      setCapKey(""); setPxUser(""); setPxPass("");
      cargarInteg();
    } catch {
      setIntegMsg("Error de red al guardar.");
    } finally { setIntegBusy(null); }
  }

  async function guardarUrl(valor?: string) {
    setGuardarBusy(true);
    setGuardarMsg(null);
    try {
      const res = await fetch("/api/supremo/navegador-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws: valor !== undefined ? valor : wsUrl.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setGuardarMsg(data.error ?? "No se pudo guardar."); return; }
      setUrlGuardada({ configurada: data.configurada, preview: data.preview });
      setGuardarMsg(
        data.configurada
          ? "✅ URL guardada. Ahora prueba la conexión."
          : "🗑️ URL borrada: el buzón/F36 volverán a usar el navegador local (Render), que sí entra a SUNAT."
      );
      if (!data.configurada) setWsUrl("");
    } catch {
      setGuardarMsg("Error de red al guardar.");
    } finally {
      setGuardarBusy(false);
    }
  }

  async function decidir(s: Solicitud, estado: "aprobado" | "rechazado") {
    setBusy(s.id); setError(null);
    try {
      const res = await fetch("/api/supremo/solicitudes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: s.id, estado }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error ?? "No se pudo actualizar."); return; }
      await cargar();
    } finally { setBusy(null); }
  }

  // Asigna el plan. Un plan de paga sin vencimiento previo vence a los 30 días
  // (editable abajo); el básico no vence.
  async function cambiarPlan(s: Solicitud, plan: string) {
    setBusy(s.id); setError(null);
    try {
      const planVence = plan === "basico" ? "" : (s.planVence || enDias(30));
      const res = await fetch("/api/supremo/solicitudes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: s.id, plan, planVence }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error ?? "No se pudo asignar el plan."); return; }
      await cargar();
    } finally { setBusy(null); }
  }

  async function cambiarVence(s: Solicitud, planVence: string) {
    setBusy(s.id); setError(null);
    try {
      const res = await fetch("/api/supremo/solicitudes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: s.id, planVence }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error ?? "No se pudo guardar el vencimiento."); return; }
      await cargar();
    } finally { setBusy(null); }
  }

  // Migración desde la web vieja (Postgres en AWS/RDS) → store.json.
  const [pgUrl, setPgUrl] = useState("");
  const [pgModo, setPgModo] = useState<"fusionar" | "reemplazar">("fusionar");
  const [pgBusy, setPgBusy] = useState<string | null>(null);
  const [pgOut, setPgOut] = useState<string | null>(null);
  async function pgAccion(accion: "probar" | "previsualizar" | "importar") {
    if (!pgUrl.trim()) { setPgOut("Pega la URL de conexión de la base vieja."); return; }
    if (accion === "importar") {
      const ok = window.prompt(`Vas a ${pgModo === "reemplazar" ? "REEMPLAZAR la base actual por" : "FUSIONAR la base actual con"} los datos de la web vieja. Se guarda una copia del estado actual antes. Escribe IMPORTAR para continuar:`);
      if (ok !== "IMPORTAR") return;
    }
    setPgBusy(accion); setPgOut(null);
    try {
      const res = await fetch("/api/supremo/importar-postgres", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: pgUrl.trim(), accion, modo: pgModo, confirmar: accion === "importar" ? "IMPORTAR" : undefined }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setPgOut(`❌ ${d.error ?? "No se pudo conectar."}`); return; }
      if (accion === "probar") {
        const lineas = (d.tablas ?? []).map((t: any) => `• ${t.tabla}: ${t.filas} fila(s) · ${t.columnas.join(", ")}`);
        setPgOut(`${d.aviso ? `⚠ ${d.aviso}\n` : "✅ Conectado"} (${d.version})\nBases en el servidor: ${(d.bases ?? []).join(", ") || "(ninguna)"}\nBase conectada: ${d.baseConectada} · ${lineas.length} tabla(s):\n${lineas.join("\n") || "(ninguna)"}`);
      } else {
        const r = d.resumen ?? {};
        const base = `Usuarios ${r.usuarios} · Empresas ${r.clientes} · Mensajes buzón ${r.mensajesBuzon} · Seguimientos ${r.seguimientos} · Declaraciones ${r.declaraciones} (+${r.declaracionesAnuales} anuales) · Deudas ${r.deudas} · Auditoría ${r.acciones}\nTablas leídas: ${(r.tablasLeidas ?? []).join(", ") || "ninguna"}${r.tablasAusentes?.length ? `\nNo existen en la base vieja: ${r.tablasAusentes.join(", ")}` : ""}${r.avisos?.length ? `\nAvisos: ${r.avisos.join(" · ")}` : ""}`;
        setPgOut(accion === "importar"
          ? `✅ Importado (${d.modo}): ${d.usuariosNuevos} usuario(s) y ${d.clientesNuevos} empresa(s) nuevas. Copia previa: backups/${d.respaldo}.\n${base}\nAhora sube el ZIP con la carpeta uploads/ en “Restaurar desde archivo” para traer los PDF.`
          : `Vista previa (no se escribió nada):\n${base}`);
      }
    } catch { setPgOut("❌ Error de red."); }
    finally { setPgBusy(null); }
  }

  // Avisos informativos (se muestran a todas las cuentas en el panel de notificaciones).
  const [avisos, setAvisos] = useState<Aviso[]>([]);
  const [avTitulo, setAvTitulo] = useState("");
  const [avTexto, setAvTexto] = useState("");
  const [avHasta, setAvHasta] = useState("");
  const [avBusy, setAvBusy] = useState(false);
  const cargarAvisos = useCallback(async () => {
    try {
      const res = await fetch("/api/supremo/avisos", { cache: "no-store" });
      const d = await res.json().catch(() => ({}));
      if (res.ok) setAvisos(d.avisos ?? []);
    } catch { /* */ }
  }, []);
  useEffect(() => { cargarAvisos(); }, [cargarAvisos]);
  async function publicarAviso() {
    if (!avTitulo.trim()) { setError("Escribe el título del aviso."); return; }
    setAvBusy(true); setError(null);
    try {
      const res = await fetch("/api/supremo/avisos", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ titulo: avTitulo, texto: avTexto, hasta: avHasta || undefined }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setError(d.error ?? "No se pudo publicar el aviso."); return; }
      setAvTitulo(""); setAvTexto(""); setAvHasta("");
      await cargarAvisos();
    } finally { setAvBusy(false); }
  }
  async function borrarAviso(id: string) {
    setAvBusy(true);
    try { await fetch(`/api/supremo/avisos?id=${encodeURIComponent(id)}`, { method: "DELETE" }); await cargarAvisos(); }
    finally { setAvBusy(false); }
  }

  async function toggleUtilitario(s: Solicitud, key: string) {
    const actuales = new Set(s.modulos ?? []);
    if (actuales.has(key)) actuales.delete(key); else actuales.add(key);
    setBusy(s.id); setError(null);
    try {
      const res = await fetch("/api/supremo/solicitudes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: s.id, modulos: Array.from(actuales) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error ?? "No se pudo actualizar los utilitarios."); return; }
      await cargar();
    } finally { setBusy(null); }
  }

  async function cambiarPassword(s: Solicitud) {
    const nueva = window.prompt(`Nueva contraseña para ${s.nombre} (${s.email}):`);
    if (nueva == null) return;
    if (nueva.length < 8) { setError("La contraseña debe tener al menos 8 caracteres."); return; }
    setBusy(s.id); setError(null);
    try {
      const res = await fetch("/api/supremo/solicitudes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: s.id, password: nueva }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error ?? "No se pudo cambiar la contraseña."); return; }
      window.alert("Contraseña actualizada.");
    } finally { setBusy(null); }
  }

  async function probarNavegador(n: number) {
    setDiagBusy(true);
    setDiag(null);
    try {
      const res = await fetch(`/api/diagnostico/navegador?n=${n}`);
      const data = await res.json().catch(() => ({}));
      setDiag(res.ok ? data : { error: data.error ?? "No se pudo ejecutar la prueba." });
    } catch {
      setDiag({ error: "Error de red al ejecutar la prueba." });
    } finally {
      setDiagBusy(false);
    }
  }

  // Prueba una URL de Browserless pegada a mano (aísla si el problema es Render o Browserless).
  async function probarUrl() {
    if (!wsUrl.trim()) return;
    setDiagBusy(true);
    setDiag(null);
    try {
      const res = await fetch(`/api/diagnostico/navegador`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ws: wsUrl.trim(), n: 1 }),
      });
      const data = await res.json().catch(() => ({}));
      setDiag(res.ok ? data : { error: data.error ?? "No se pudo ejecutar la prueba." });
    } catch {
      setDiag({ error: "Error de red al ejecutar la prueba." });
    } finally {
      setDiagBusy(false);
    }
  }

  async function descargarBackup(soloDatos: boolean) {
    setBkBusy(soloDatos ? "datos" : "zip");
    setBkMsg(null);
    try {
      const res = await fetch(`/api/supremo/backup${soloDatos ? "?solo=datos" : ""}`);
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setBkMsg(d.error ?? "No se pudo generar el backup.");
        return;
      }
      const blob = await res.blob();
      const cd = res.headers.get("content-disposition") ?? "";
      const nombre = /filename="([^"]+)"/.exec(cd)?.[1] ?? (soloDatos ? "radar-datos.json" : "radar-backup.zip");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = nombre;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setBkMsg(`✅ Backup descargado (${nombre}). Guárdalo en un lugar seguro.`);
    } catch {
      setBkMsg("Error de red al descargar el backup.");
    } finally {
      setBkBusy(null);
    }
  }

  async function restaurarBackup(file: File) {
    const txt = window.prompt(
      `Vas a RESTAURAR la base de datos desde "${file.name}". Esto REEMPLAZA los datos actuales (se guarda una copia del estado actual antes). Escribe RESTAURAR para confirmar:`
    );
    if (txt !== "RESTAURAR") {
      setBkMsg("Restauración cancelada.");
      return;
    }
    setBkBusy("restaurar");
    setBkMsg(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("confirmar", "RESTAURAR");
      const res = await fetch("/api/supremo/backup", { method: "POST", body: fd });
      const d = await res.json().catch(() => ({}));
      setBkMsg(res.ok ? `✅ ${d.mensaje}` : (d.error ?? "No se pudo restaurar."));
      if (res.ok) cargar();
    } catch {
      setBkMsg("Error de red al restaurar.");
    } finally {
      setBkBusy(null);
    }
  }

  async function resetTodo() {
    if (!window.confirm("¿Eliminar TODAS las cuentas registradas? Esta acción no se puede deshacer. El usuario supremo se recreará y tendrás que iniciar sesión de nuevo.")) return;
    const txt = window.prompt('Para confirmar, escribe ELIMINAR (en mayúsculas):');
    if (txt !== "ELIMINAR") { setError("Confirmación incorrecta. No se eliminó nada."); return; }
    setReseteando(true); setError(null);
    try {
      const res = await fetch("/api/supremo/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirmar: "ELIMINAR" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(data.error ?? "No se pudo reiniciar."); return; }
      // La sesión se cerró en el servidor: volvemos al login.
      window.location.href = "/login";
    } finally { setReseteando(false); }
  }

  const FILTROS: { k: Filtro; t: string }[] = [
    { k: "pendiente", t: "Pendientes" },
    { k: "aprobado", t: "Aprobados" },
    { k: "rechazado", t: "Rechazados" },
    { k: "todas", t: "Todas" },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {FILTROS.map((f) => (
          <button
            key={f.k}
            onClick={() => setFiltro(f.k)}
            className={`rounded-lg px-3 py-1.5 text-sm ${filtro === f.k ? "bg-brand-600 text-white" : "border border-slate-200 text-slate-600 hover:bg-slate-50"}`}
          >
            {f.t}
          </button>
        ))}
        <button onClick={cargar} className="ml-auto text-xs text-brand-600 hover:underline" disabled={cargando}>
          {cargando ? "Actualizando…" : "↻ Actualizar"}
        </button>
      </div>

      {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{error}</div>}

      {/* Avisos informativos para todas las cuentas (panel Notificaciones del Inicio) */}
      <details className="card p-4">
        <summary className="cursor-pointer text-sm font-semibold text-slate-700">
          📣 Avisos informativos ({avisos.length}) — se muestran en el Inicio de todas las cuentas
        </summary>
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_2fr_auto_auto]">
          <input className="input" placeholder="Título del aviso" value={avTitulo} onChange={(e) => setAvTitulo(e.target.value)} />
          <input className="input" placeholder="Texto (opcional)" value={avTexto} onChange={(e) => setAvTexto(e.target.value)} />
          <input type="date" className="input" title="Mostrar hasta (opcional)" value={avHasta} onChange={(e) => setAvHasta(e.target.value)} />
          <button className="btn-primary" onClick={publicarAviso} disabled={avBusy}>{avBusy ? "…" : "Publicar"}</button>
        </div>
        {avisos.length > 0 && (
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {avisos.map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-3 py-2">
                <div>
                  <p className="font-medium text-slate-700">{a.titulo}</p>
                  {a.texto && <p className="text-xs text-slate-500">{a.texto}</p>}
                  <p className="text-[10px] text-slate-400">{fmt(a.at)}{a.hasta ? ` · hasta ${a.hasta}` : ""}</p>
                </div>
                <button onClick={() => borrarAviso(a.id)} disabled={avBusy} className="text-xs text-red-500 hover:underline">Quitar</button>
              </li>
            ))}
          </ul>
        )}
      </details>

      {lista.length === 0 ? (
        <div className="card p-6 text-sm text-slate-500">
          {cargando ? "Cargando…" : "No hay solicitudes en esta vista."}
        </div>
      ) : (
        <div className="card overflow-hidden p-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-left text-xs uppercase text-slate-400">
                <tr>
                  <th className="px-4 py-2">Solicitante</th>
                  <th className="px-4 py-2">Correo</th>
                  <th className="px-4 py-2">Estado</th>
                  <th className="px-4 py-2">Plan</th>
                  <th className="px-4 py-2 text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lista.map((s) => {
                  const est = s.estado ?? "aprobado";
                  const b = BADGE[est] ?? BADGE.aprobado;
                  return (
                    <Fragment key={s.id}>
                    <tr className={destacadoId === s.id ? "bg-amber-50 ring-2 ring-amber-300" : ""}>
                      <td className="px-4 py-2 font-medium text-slate-700">
                        {s.nombre}
                        <p className="text-[11px] font-normal text-slate-400">{fmt(s.createdAt)}</p>
                        <button
                          onClick={() => toggleOperadores(s)}
                          className="mt-0.5 text-[11px] font-normal text-brand-600 hover:underline"
                          title="Ver operadores"
                        >
                          {expandido === s.id ? "▼" : "▶"} 👥 {s.operadores ?? 0} operador{(s.operadores ?? 0) === 1 ? "" : "es"}
                        </button>
                      </td>
                      <td className="px-4 py-2 text-slate-600">{s.email}</td>
                      <td className="px-4 py-2">
                        <span className={`badge ${b.cls}`}>{b.txt}</span>
                        {s.decididoAt && <span className="ml-1 text-[10px] text-slate-400">{fmt(s.decididoAt)}</span>}
                      </td>
                      <td className="px-4 py-2">
                        <div className="flex flex-col gap-1">
                          {PLANES_OPC.map((pl) => {
                            const on = (s.plan ?? "basico") === pl.key;
                            return (
                              <label key={pl.key} className="flex items-center gap-1.5 text-xs text-slate-600" title={pl.desc}>
                                <input
                                  type="checkbox"
                                  checked={on}
                                  disabled={busy !== null}
                                  onChange={() => cambiarPlan(s, pl.key)}
                                />
                                <span className={on ? "font-semibold text-emerald-700" : ""}>{pl.label}</span>
                              </label>
                            );
                          })}
                          {(s.plan ?? "basico") !== "basico" && (
                            <label className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-500" title="Fecha en que vence el plan de paga. Al vencer, la cuenta vuelve al plan Básico.">
                              Vence
                              <input
                                type="date"
                                className="rounded border border-slate-300 px-1 py-0.5 text-[11px]"
                                value={s.planVence ?? ""}
                                disabled={busy !== null}
                                onChange={(e) => cambiarVence(s, e.target.value)}
                              />
                            </label>
                          )}
                          <div className="mt-1 border-t border-slate-100 pt-1">
                            <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Utilitarios</p>
                            {UTILITARIOS_OPC.map((u) => {
                              const on = (s.modulos ?? []).includes(u.key);
                              return (
                                <label key={u.key} className="flex items-center gap-1.5 text-xs text-slate-600">
                                  <input
                                    type="checkbox"
                                    checked={on}
                                    disabled={busy !== null}
                                    onChange={() => toggleUtilitario(s, u.key)}
                                  />
                                  <span className={on ? "font-semibold text-brand-700" : ""}>{u.label}</span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-2">
                        <div className="flex justify-end gap-2">
                          {est !== "aprobado" && (
                            <button
                              onClick={() => decidir(s, "aprobado")}
                              disabled={busy !== null}
                              className="rounded-lg border border-emerald-200 px-2.5 py-1 text-xs text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                            >
                              {busy === s.id ? "…" : "Aprobar"}
                            </button>
                          )}
                          {est !== "rechazado" && (
                            <button
                              onClick={() => decidir(s, "rechazado")}
                              disabled={busy !== null}
                              className="rounded-lg border border-red-200 px-2.5 py-1 text-xs text-red-600 hover:bg-red-50 disabled:opacity-50"
                            >
                              {busy === s.id ? "…" : "Rechazar"}
                            </button>
                          )}
                          <button
                            onClick={() => cambiarPassword(s)}
                            disabled={busy !== null}
                            className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                            title="Cambiar la contraseña de esta cuenta"
                          >
                            🔑 Contraseña
                          </button>
                        </div>
                      </td>
                    </tr>
                    {expandido === s.id && (
                      <tr className="bg-slate-50">
                        <td colSpan={5} className="px-6 py-3">
                          {!opsDetalle[s.id] ? (
                            <p className="text-xs text-slate-400">Cargando operadores…</p>
                          ) : opsDetalle[s.id].length === 0 ? (
                            <p className="text-xs text-slate-500">Esta cuenta no tiene operadores.</p>
                          ) : (
                            <ul className="space-y-1">
                              {opsDetalle[s.id].map((o) => (
                                <li key={o.id} className="flex flex-wrap items-center gap-x-3 text-xs text-slate-600">
                                  <span className="font-medium text-slate-700">{o.nombre}</span>
                                  <span className="text-slate-500">{o.email}</span>
                                  <span className="text-slate-400">· desde {fmt(o.createdAt)}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Diagnóstico del navegador remoto (Browserless) */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="text-sm font-semibold text-slate-800">Prueba de navegador (Browserless)</h3>
        <p className="mt-1 text-xs text-slate-500">
          Abre varios navegadores a la vez para verificar la conexión y la concurrencia. Consume
          unidades de Browserless.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            onClick={() => probarNavegador(1)}
            disabled={diagBusy}
            className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {diagBusy ? "Probando…" : "Probar conexión (1)"}
          </button>
          <button
            onClick={() => probarNavegador(2)}
            disabled={diagBusy}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Probar multiuso (2)
          </button>
          <button
            onClick={() => probarNavegador(5)}
            disabled={diagBusy}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Probar multiuso (5)
          </button>
        </div>

        {/* Configurar la URL de Browserless DENTRO de la app (sin depender de Render) */}
        <div className="mt-3 rounded-lg border border-brand-200 bg-brand-50/40 p-3">
          <p className="mb-1 text-xs font-semibold text-brand-800">
            URL de Browserless (guardada en la app)
          </p>
          <p className="mb-2 text-[11px] text-slate-500">
            Pega tu URL de Browserless. Se guarda aquí y se usa aunque el hosting no cargue la variable
            de entorno. {urlGuardada?.configurada && (
              <span className="font-semibold text-emerald-700">Actual: {urlGuardada.preview}</span>
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            <input
              value={wsUrl}
              onChange={(e) => setWsUrl(e.target.value)}
              placeholder="wss://production-sfo.browserless.io?token=..."
              className="min-w-[260px] flex-1 rounded-md border border-slate-300 px-2 py-1.5 text-xs outline-none focus:border-brand-500"
            />
            <button
              onClick={() => guardarUrl()}
              disabled={guardarBusy || !wsUrl.trim()}
              className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {guardarBusy ? "Guardando…" : "💾 Guardar URL"}
            </button>
            <button
              onClick={probarUrl}
              disabled={diagBusy || !wsUrl.trim()}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              title="Prueba la URL sin guardarla"
            >
              Solo probar
            </button>
            {urlGuardada?.configurada && (
              <button
                onClick={() => guardarUrl("")}
                disabled={guardarBusy}
                className="rounded-lg border border-red-300 px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50"
                title="Quita la URL guardada y vuelve al navegador local (Render), que sí entra a SUNAT"
              >
                🗑️ Quitar URL (usar local)
              </button>
            )}
          </div>
          {guardarMsg && <p className="mt-1 text-[11px] text-slate-600">{guardarMsg}</p>}
          <p className="mt-1 text-[10px] text-slate-400">
            Nota: en el plan Free (sin disco) esto puede borrarse al redesplegar; si pasa, vuelve a
            guardarla aquí. Tras confirmar, conviene rotar el token en Browserless.
          </p>
        </div>

        {diag && (
          <div className="mt-3 space-y-2 text-sm">
            {diag.error ? (
              <div className="rounded-lg bg-red-50 px-3 py-2 text-red-600">{diag.error}</div>
            ) : (
              <>
                <div
                  className={`rounded-lg px-3 py-2 font-semibold ${
                    diag.destinoReal?.includes("remoto")
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-amber-50 text-amber-700"
                  }`}
                >
                  {diag.destinoReal}
                </div>
                <p className="text-xs text-slate-600">{diag.aviso}</p>
                {diag.envDebug && (
                  <div className="rounded-md bg-slate-50 px-3 py-2 text-[11px] text-slate-600">
                    {diag.fuente && diag.fuente !== "—" && (
                      <p>Fuente de la conexión: <b className="text-emerald-700">{diag.fuente}</b></p>
                    )}
                    <p>Variable de entorno (Render): <b>{diag.envDebug.variableEntorno}</b></p>
                    <p>URL guardada en la app: <b>{diag.envDebug.urlGuardadaEnApp}</b></p>
                  </div>
                )}
                <div className="flex flex-wrap gap-4 text-xs text-slate-600">
                  <span>Solicitadas: <b>{diag.solicitadas}</b></span>
                  <span className="text-emerald-600">Exitosas: <b>{diag.exitosas}</b></span>
                  <span className="text-red-600">Fallidas: <b>{diag.fallidas}</b></span>
                  <span>Tiempo: <b>{diag.msTotal} ms</b></span>
                  <span>
                    Concurrencia:{" "}
                    <b className={diag.concurrenciaOk ? "text-emerald-600" : "text-red-600"}>
                      {diag.concurrenciaOk ? "OK ✅" : "con fallos ⚠️"}
                    </b>
                  </span>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Integraciones antibloqueo SUNAT (captcha + proxy) */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="text-sm font-semibold text-slate-800">🛡️ Antibloqueo SUNAT (captcha + proxy)</h3>
        <p className="mt-1 text-xs text-slate-500">
          Para que las extracciones funcionen aunque SUNAT muestre captcha (Cloudflare Turnstile) o
          bloquee la IP del servidor. Se guardan aquí (cifrado en la base) o por variables de entorno
          (estas tienen prioridad). Los secretos no se muestran completos.
        </p>

        {/* CapSolver (captcha) */}
        <div className="mt-3 rounded-lg border border-slate-200 p-3">
          <div className="mb-1 flex items-center justify-between">
            <p className="text-xs font-semibold text-slate-700">CapSolver — resolución de captcha</p>
            {integ?.capsolver && (
              <span className={`text-[11px] ${integ.capsolver.configurada ? "text-emerald-600" : "text-slate-400"}`}>
                {integ.capsolver.configurada
                  ? `✓ configurada (${integ.capsolver.fuente}) ${integ.capsolver.preview}`
                  : "no configurada"}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              value={capKey}
              onChange={(e) => setCapKey(e.target.value)}
              placeholder="CAPSOLVER_KEY (clientKey de capsolver.com)"
              className="min-w-[260px] flex-1 rounded-md border border-slate-300 px-2 py-1.5 text-xs outline-none focus:border-brand-500"
              type="password"
              autoComplete="off"
            />
            <button
              onClick={() => guardarInteg({ capsolverKey: capKey.trim() }, "cap")}
              disabled={integBusy !== null || !capKey.trim()}
              className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {integBusy === "cap" ? "Guardando…" : "💾 Guardar key"}
            </button>
            {integ?.capsolver?.configurada && integ.capsolver.fuente === "app" && (
              <button
                onClick={() => guardarInteg({ capsolverKey: "" }, "cap")}
                disabled={integBusy !== null}
                className="rounded-lg border border-red-300 px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                🗑️ Quitar
              </button>
            )}
          </div>
        </div>

        {/* Proxy residencial */}
        <div className="mt-3 rounded-lg border border-slate-200 p-3">
          <div className="mb-1 flex items-center justify-between">
            <p className="text-xs font-semibold text-slate-700">Proxy residencial — evita bloqueo por IP</p>
            {integ?.proxy && (
              <span className={`text-[11px] ${integ.proxy.configurado ? "text-emerald-600" : "text-slate-400"}`}>
                {integ.proxy.configurado ? `✓ activo (${integ.proxy.fuente})` : "no configurado"}
              </span>
            )}
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <input
              value={pxServer}
              onChange={(e) => setPxServer(e.target.value)}
              placeholder="http://host:puerto (o socks5://)"
              className="rounded-md border border-slate-300 px-2 py-1.5 text-xs outline-none focus:border-brand-500 sm:col-span-3"
              autoComplete="off"
            />
            <input
              value={pxUser}
              onChange={(e) => setPxUser(e.target.value)}
              placeholder="usuario del proxy"
              className="rounded-md border border-slate-300 px-2 py-1.5 text-xs outline-none focus:border-brand-500"
              autoComplete="off"
            />
            <input
              value={pxPass}
              onChange={(e) => setPxPass(e.target.value)}
              placeholder="clave del proxy"
              type="password"
              className="rounded-md border border-slate-300 px-2 py-1.5 text-xs outline-none focus:border-brand-500"
              autoComplete="new-password"
            />
            <button
              onClick={() => guardarInteg({ proxyServer: pxServer.trim(), proxyUser: pxUser.trim(), proxyPass: pxPass.trim() }, "px")}
              disabled={integBusy !== null}
              className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {integBusy === "px" ? "Guardando…" : "💾 Guardar proxy"}
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              onClick={probarProxyUI}
              disabled={proxyBusy}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {proxyBusy ? "Probando…" : "🔌 Probar proxy (HTTP/HTTPS/SUNAT)"}
            </button>
            <input
              value={proxySesion}
              onChange={(e) => setProxySesion(e.target.value)}
              placeholder="sesión (ej. 55001) — opcional"
              className="w-44 rounded-md border border-slate-300 px-2 py-1.5 text-xs outline-none focus:border-brand-500"
              title="Prueba OTRO peer sticky sin redesplegar: reemplaza los dígitos finales del usuario del proxy por esta sesión."
            />
            {integ?.proxy?.configurado && integ.proxy.fuente === "app" && (
              <button
                onClick={() => guardarInteg({ proxyServer: "", proxyUser: "", proxyPass: "" }, "px")}
                disabled={integBusy !== null}
                className="rounded-lg border border-red-300 px-3 py-1.5 text-xs text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                🗑️ Quitar proxy
              </button>
            )}
          </div>
          {proxyTest && <p className="mt-2 whitespace-pre-line rounded-md bg-slate-50 px-3 py-2 text-[11px] text-slate-600">{proxyTest}</p>}
        </div>
        {integMsg && <p className="mt-2 text-xs text-slate-600">{integMsg}</p>}
      </div>

      <DemoSupremo />

      <EvidenciasSupremo />

      {/* Copia de seguridad (backup / restauración) */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="text-sm font-semibold text-slate-800">💾 Copia de seguridad</h3>
        <p className="mt-1 text-xs text-slate-500">
          La base de datos es <b>store.json</b> (clientes, usuarios, configuración) + los archivos
          subidos. Además, el sistema guarda solo un <b>snapshot automático diario</b> (últimos 14) en el
          disco. Descarga una copia periódicamente y guárdala fuera del servidor.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            onClick={() => descargarBackup(false)}
            disabled={bkBusy !== null}
            className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
          >
            {bkBusy === "zip" ? "Generando…" : "⬇ Backup completo (ZIP)"}
          </button>
          <button
            onClick={() => descargarBackup(true)}
            disabled={bkBusy !== null}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {bkBusy === "datos" ? "Generando…" : "⬇ Solo datos (JSON)"}
          </button>
          <label className={`rounded-lg border border-amber-300 px-3 py-1.5 text-sm text-amber-800 hover:bg-amber-50 ${bkBusy ? "pointer-events-none opacity-50" : "cursor-pointer"}`}>
            {bkBusy === "restaurar" ? "Restaurando…" : "⟲ Restaurar desde archivo"}
            <input
              type="file"
              accept=".zip,.json,application/zip,application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) restaurarBackup(f);
                e.currentTarget.value = "";
              }}
            />
          </label>
        </div>
        {bkMsg && <p className="mt-2 text-xs text-slate-600">{bkMsg}</p>}
      </div>

      {/* Migración desde la web vieja (Postgres en AWS/RDS) */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="text-sm font-semibold text-slate-800">🚚 Migrar datos desde la web vieja (Postgres)</h3>
        <p className="mt-1 text-xs text-slate-500">
          Pega la URL de conexión de la base de la versión anterior (la de RDS en AWS). Primero <b>Probar</b> para
          ver sus tablas, luego <b>Vista previa</b> para contar lo que se traería y al final <b>Importar</b>.
          Los PDF no viven en la base: tráelos aparte con el ZIP de la carpeta <b>uploads/</b> en “Restaurar desde archivo”.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <input
            className="input min-w-[280px] flex-1"
            placeholder="postgresql://usuario:clave@host-rds.amazonaws.com:5432/radar"
            value={pgUrl}
            onChange={(e) => setPgUrl(e.target.value)}
            autoComplete="off"
          />
          <select className="input w-auto" value={pgModo} onChange={(e) => setPgModo(e.target.value as any)} title="Fusionar agrega lo que no exista (por correo y RUC). Reemplazar deja la base vieja como la actual.">
            <option value="fusionar">Fusionar con lo actual</option>
            <option value="reemplazar">Reemplazar lo actual</option>
          </select>
          <button className="btn-ghost text-sm" onClick={() => pgAccion("probar")} disabled={pgBusy !== null}>{pgBusy === "probar" ? "…" : "🔌 Probar"}</button>
          <button className="btn-ghost text-sm" onClick={() => pgAccion("previsualizar")} disabled={pgBusy !== null}>{pgBusy === "previsualizar" ? "…" : "👁 Vista previa"}</button>
          <button className="btn-primary text-sm" onClick={() => pgAccion("importar")} disabled={pgBusy !== null}>{pgBusy === "importar" ? "Importando…" : "⬆ Importar"}</button>
        </div>
        {pgOut && <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-md bg-slate-50 px-3 py-2 text-[11px] text-slate-700">{pgOut}</pre>}
      </div>

      <div className="rounded-xl border border-red-200 bg-red-50 p-4">
        <h3 className="text-sm font-semibold text-red-700">Zona de peligro</h3>
        <p className="mt-1 text-xs text-red-600">
          Elimina <b>todas las cuentas registradas</b> (estudios y operadores) y recrea el
          usuario supremo desde cero. No se puede deshacer.
        </p>
        <button
          onClick={resetTodo}
          disabled={reseteando}
          className="mt-3 rounded-lg bg-red-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
        >
          {reseteando ? "Eliminando…" : "Eliminar todas las cuentas y recrear supremo"}
        </button>
      </div>
    </div>
  );
}
