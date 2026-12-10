#!/usr/bin/env node
// Servidor del Portal Inmaculada Concepción — para AWS Lightsail (o cualquier
// máquina con Node 22). Sin dependencias. Reemplaza lo que en claude.ai daba
// el artifact: base de datos, archivos, usuario y avisos en vivo.
//
//   node servidor/servidor.js            (puerto 3000, datos en servidor/datos)
//   DATOS=/var/censo PUERTO=3000 node servidor/servidor.js
//
// Rutas:
//   GET  /                                             → /login o /portal (el dominio es solo el portal del padrón)
//   GET  /, /ofertas, /tiendas, /consulta, /tienda/:id, /sitio/*, /api/publico/*   web pública (sin sesión) · solo con WEB_PUBLICA=si
//   GET  /api/publico/asociado?dni=12345678          datos generales de la ficha (tope por IP)
//   GET  /api/publico/ficha?dni=12345678             la ficha como imagen SVG con datos confidenciales ocultos
//   GET  /portal, /src/*, /estilos/*, /img/*          el padrón (con sesión) · GET /editar-sitio (sesión con edición)
//   GET  /login, POST/GET/DELETE /api/sesion       entrar / quién soy / salir
//   GET  /api/db/:col · GET/PUT/PATCH/DELETE /api/db/:col/:id
//   GET  /api/eventos                                  SSE: {col} cuando algo cambia
//   POST /api/archivos · GET /_blob/:id · DELETE /api/archivos/:id
//   GET  /api/usuarios · POST · PATCH/DELETE /api/usuarios/:id   (admin y admingen; solo admin toca cuentas admin)
//   GET  /api/usuarios/perfiles?ids=a,b                nombres para "registrado por"
//   GET  /api/reniec/:dni                              consulta DNI (token en el servidor)
//   POST /api/instalacion                              primer admin (código CENSO_CODIGO_INSTALACION, solo sin usuarios)
//   GET  /administracion (admin y admingen) · GET /api/exportar · POST /api/importar · GET/POST /api/dominio   (admin)
//   POST /api/importar-expedientes                     ZIP con una carpeta por socio nuevo y sus documentos (admin)
//   GET/POST /api/verificacion · POST /api/verificacion/ejecutar · POST /api/verificacion/detener   (admin: DNI automático)
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Almacen, nuevoId, COLECCIONES, fusionar } from "./lib/almacen.js";
import { Usuarios, COOKIE, puedeEscribir, puedeIncidencias, esAdmin, esAdminGeneral, puedeWeb, puedeManejarRol } from "./lib/sesiones.js";
import { Reniec } from "./lib/reniec.js";
import { Verificacion } from "./lib/verificacion.js";
import { completarTodo } from "./lib/completar.js";
import { SitioPublico, validarPublico } from "./lib/sitio.js";
import { aplicarMigraciones } from "./lib/migraciones.js";
import { importarExpedientes } from "./lib/expedientes.js";
import { fichaSVG } from "./lib/fichaSvg.js";
import { PLANO } from "../src/plano.js";
import { json, cookies, leerCuerpo, leerJSON, servirArchivo, redirigir } from "./lib/http.js";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ_WEB = path.resolve(AQUI, "..");            // carpeta censo (index.html, src, estilos, img)
const PUBLICO = path.join(AQUI, "publico");           // login.html, adaptador.js
const SITIO = path.join(PUBLICO, "sitio");            // web pública del centro comercial + editor
const DATOS = path.resolve(process.env.DATOS || path.join(AQUI, "datos"));
const PUERTO = Number(process.env.PUERTO || 3000);
// La web pública del centro comercial (portada, ofertas, tiendas, consulta por DNI y su editor) está
// APAGADA: el dominio abre directo el portal del padrón. Se vuelve a encender con WEB_PUBLICA=si
// en /etc/censo.env; sus datos (tiendas, artículos, portada) no se borran.
const WEB_PUBLICA = /^(1|si|sí|true|on)$/i.test(String(process.env.WEB_PUBLICA || "").trim());
const MAX_ARCHIVO = 20 * 1048576;
const TRAS_PROXY = process.env.TRAS_PROXY !== "false"; // detrás de Caddy/nginx: cookies Secure

fs.mkdirSync(path.join(DATOS, "archivos"), { recursive: true });
const almacen = new Almacen(DATOS);
aplicarMigraciones(almacen);
const usuarios = new Usuarios(DATOS);
const reniec = new Reniec(DATOS);
const metaArchivos = (() => {
  const ruta = path.join(DATOS, "archivos.json");
  let m; try { m = JSON.parse(fs.readFileSync(ruta, "utf8")); } catch { m = {}; }
  return { get: (id) => m[id], set: (id, v) => { m[id] = v; fs.writeFileSync(ruta, JSON.stringify(m)); }, del: (id) => { delete m[id]; fs.writeFileSync(ruta, JSON.stringify(m)); } };
})();
/** Guarda un archivo en el almacén (lo usan la subida manual y la verificación automática). */
function guardarArchivo(buffer, tipo, nombre, por = null) {
  const id = nuevoId() + nuevoId();
  fs.writeFileSync(path.join(DATOS, "archivos", id), buffer);
  metaArchivos.set(id, { tipo, tamano: buffer.length, nombre, por, en: new Date().toISOString() });
  return id;
}
// Verificación automática de DNI (cada madrugada, solo los pendientes)
const verificacion = new Verificacion({ almacen, reniec, dir: DATOS, guardarArchivo: (b, t, n) => guardarArchivo(b, t, n, "automatico"),
  borrarArchivo: (id) => { try { fs.unlinkSync(path.join(DATOS, "archivos", id)); } catch { /* ya no estaba */ } metaArchivos.del(id); } });
verificacion.programar();
const sitio = new SitioPublico({ almacen, existeArchivo: (id) => !!metaArchivos.get(id) });
const GALERIAS = Object.fromEntries((PLANO.stands || []).map(([codigo, galeria]) => [String(codigo), galeria])); // stand → galería, para crear stands desde un expediente

// ---- Avisos en vivo (SSE) ----
const oyentes = new Set();
almacen.on("cambio", (col, id, data) => { const msj = `data: ${JSON.stringify(id ? { col, id, data } : { col })}\n\n`; for (const res of oyentes) res.write(msj); });
setInterval(() => { for (const res of oyentes) res.write(": latido\n\n"); }, 25_000).unref();

// ---- Tope de intentos de entrada (por IP) ----
const intentos = new Map();
function intentoPermitido(ip) {
  const ahora = Date.now();
  const v = intentos.get(ip);
  if (!v || v.hasta < ahora) { intentos.set(ip, { hasta: ahora + 15 * 60_000, n: 1 }); return true; }
  return ++v.n <= 10;
}

// Consulta pública por DNI: hasta 60 peticiones (30 consultas: datos + ficha) cada 10 minutos por IP.
const consultas = new Map();
function consultaPermitida(ip) {
  const ahora = Date.now();
  const v = consultas.get(ip);
  if (!v || v.hasta < ahora) { consultas.set(ip, { hasta: ahora + 10 * 60_000, n: 1 }); if (consultas.size > 5000) for (const [k, x] of consultas) if (x.hasta < ahora) consultas.delete(k); return true; }
  return ++v.n <= 60;
}
/** Ficha vigente con ese DNI (si hay dos, la que tiene N° y no está transferida). */
function asociadoPorDni(dni) {
  const candidatos = almacen.listar("asociados").filter((a) => String(a.data?.dni || "").replace(/\D/g, "") === dni);
  return candidatos.find((x) => x.data.estado !== "transferido" && String(x.data.numero || "").trim()) || candidatos[0] || null;
}
const standsDe = (id) => almacen.listar("stands").filter((s) => s.data?.propietarioId === id).map((s) => ({ codigo: s.data.codigo || s.id, galeria: s.data.galeria || "", cuenta: s.data.cuenta || "" })).sort((x, y) => String(x.codigo).localeCompare(String(y.codigo), "es", { numeric: true }));
const LOGO_DATA = (() => { try { return "data:image/jpeg;base64," + fs.readFileSync(path.join(RAIZ_WEB, "img", "logo.jpg")).toString("base64"); } catch { return null; } })();
/** Un archivo del almacén como data URL (para incrustar la foto en la ficha SVG), o null. */
function archivoDataURL(id) {
  const meta = id && metaArchivos.get(id); if (!meta || !/^image\//.test(meta.tipo)) return null;
  try { return `data:${meta.tipo};base64,${fs.readFileSync(path.join(DATOS, "archivos", id)).toString("base64")}`; } catch { return null; }
}

const codigoInstalacionValido = (c) => {
  const esperado = String(process.env.CENSO_CODIGO_INSTALACION || "").trim();
  const dado = String(c || "").trim();
  return esperado.length >= 8 && dado.length === esperado.length && crypto.timingSafeEqual(Buffer.from(dado), Buffer.from(esperado));
};
const leerDominio = () => { try { return fs.readFileSync(path.join(DATOS, "dominio.txt"), "utf8").trim().split(/\s+/)[0] || ""; } catch { return ""; } };
const ipDe = (req) => (TRAS_PROXY && req.headers["x-forwarded-for"]) ? String(req.headers["x-forwarded-for"]).split(",")[0].trim() : req.socket.remoteAddress;
const seguro = (req) => TRAS_PROXY ? req.headers["x-forwarded-proto"] === "https" : false;

// Lista de módulos de la web para que el navegador los pida todos a la vez (modulepreload)
// en vez de descubrirlos uno por uno siguiendo los import (cada nivel costaba un viaje al servidor).
let modulosCache = { en: 0, html: "" };
function modulosPreload() {
  if (Date.now() - modulosCache.en < 60_000) return modulosCache.html;
  const lista = [];
  const andar = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const r = path.join(dir, e.name); if (e.isDirectory()) andar(r); else if (e.name.endsWith(".js")) lista.push("/" + path.relative(RAIZ_WEB, r).split(path.sep).join("/")); } };
  try { andar(path.join(RAIZ_WEB, "src")); } catch { /* sin src */ }
  modulosCache = { en: Date.now(), html: lista.map((m) => `<link rel="modulepreload" href="${m}">`).join("\n") };
  return modulosCache.html;
}
function paqueteCompilado() {
  // dist/manifest.json lo genera servidor/compilar (esbuild): un solo archivo con la web y sus librerías.
  try { return JSON.parse(fs.readFileSync(path.join(RAIZ_WEB, "dist", "manifest.json"), "utf8")); } catch { return null; }
}
function inyectarAdaptador(html) {
  // La web carga el adaptador antes de su código: así window.claude existe.
  const previo = '<script>window.__CONSULTA_DNI__ = { url: "/api/reniec", clave: "sesion" };</script>\n<script src="/adaptador.js"></script>\n';
  const paquete = paqueteCompilado();
  if (paquete?.app) {
    // Paquete único: fuera los <script> de CDN (React, ReactDOM, htm van dentro) y los módulos sueltos.
    return html
      .replace(/<script src="https:\/\/(cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net)[^"]*"><\/script>\s*/g, "")
      .replace('<script type="module" src="src/main.js"></script>', `${previo}<script type="module" src="${paquete.app}"></script>`);
  }
  return html.replace('<script type="module" src="src/main.js"></script>',
    modulosPreload() + "\n" + previo + '<script type="module" src="src/main.js"></script>');
}

function servirBlob(res, id, cache) {
  const meta = metaArchivos.get(id);
  const abs = path.join(DATOS, "archivos", id);
  if (!meta || !fs.existsSync(abs)) return json(res, 404, { error: "Archivo no encontrado." });
  res.writeHead(200, { "Content-Type": meta.tipo, "Content-Length": meta.tamano, "Cache-Control": cache, "Content-Disposition": `inline; filename="${encodeURIComponent(meta.nombre || id)}"`, "X-Content-Type-Options": "nosniff" });
  return fs.createReadStream(abs).pipe(res);
}

async function manejar(req, res) {
  const url = new URL(req.url, "http://x");
  const ruta = url.pathname;
  const metodo = req.method;
  let m;
  const yo = usuarios.deCookie(cookies(req)[COOKIE]);

  // ---- Público: entrar ----
  if (ruta === "/login.html" || ruta === "/entrar") return redirigir(res, "/login" + (url.search || ""));
  if (ruta === "/login") { if (yo) return redirigir(res, "/portal"); return servirArchivo(res, PUBLICO, "/login.html"); }
  // ---- Web pública apagada (lo normal): el dominio es solo el portal del padrón ----
  // La portada, ofertas, tiendas, consulta por DNI y el editor llevan a entrar al portal; sus datos no se sirven.
  if (!WEB_PUBLICA) {
    if (ruta === "/" || ruta === "/ofertas" || ruta === "/tiendas" || ruta === "/consulta" || ruta.startsWith("/tienda/") || ruta === "/editar-sitio") return redirigir(res, yo ? "/portal" : "/login");
    if (ruta.startsWith("/sitio/") || ruta.startsWith("/api/publico/")) return json(res, 404, { error: "No existe." });
  }
  // ---- Público: web del centro comercial (sin sesión; solo con WEB_PUBLICA=si) ----
  if (ruta === "/") return servirArchivo(res, SITIO, "/index.html", { cache: "no-cache", req });
  if (ruta === "/ofertas" || ruta === "/tiendas" || ruta === "/consulta") return servirArchivo(res, SITIO, ruta + ".html", { cache: "no-cache", req });
  // Consulta pública de asociados por DNI: solo datos generales de la ficha, con tope por IP (evita barrer DNIs).
  if (ruta === "/api/publico/asociado" && metodo === "GET") {
    const dni = String(url.searchParams.get("dni") || "").replace(/\D/g, "");
    if (!/^\d{8}$/.test(dni)) return json(res, 400, { error: "El DNI debe tener 8 dígitos." });
    if (!consultaPermitida(ipDe(req))) return json(res, 429, { error: "Demasiadas consultas desde esta conexión. Espera unos minutos." });
    const a = asociadoPorDni(dni);
    if (!a) return json(res, 404, { error: "No figura en el padrón." });
    const d = a.data, stands = standsDe(a.id).map(({ codigo, galeria }) => ({ codigo, galeria }));
    return json(res, 200, { asociado: { numero: String(d.numero || "").trim(), nombres: d.nombres || "", apellidoPaterno: d.apellidoPaterno || "", apellidoMaterno: d.apellidoMaterno || "", dni, estado: d.estado || "activo", fechaIngreso: d.fechaIngreso || "", verificado: Boolean(d.reniec?.verificadoAt) || d.censo?.estado === "verificado", stands } });
  }
  // La misma ficha como imagen (SVG) con el diseño del Libro de Padrón; DNI, dirección, correo, celular, cónyuge, cuenta y observaciones salen como "CONFIDENCIAL".
  if (ruta === "/api/publico/ficha" && metodo === "GET") {
    const dni = String(url.searchParams.get("dni") || "").replace(/\D/g, "");
    if (!/^\d{8}$/.test(dni)) return json(res, 400, { error: "El DNI debe tener 8 dígitos." });
    if (!consultaPermitida(ipDe(req))) return json(res, 429, { error: "Demasiadas consultas desde esta conexión. Espera unos minutos." });
    const a = asociadoPorDni(dni);
    if (!a) return json(res, 404, { error: "No figura en el padrón." });
    const hoy = new Date(Date.now() - 5 * 3600e3), fechaConsulta = `${String(hoy.getUTCDate()).padStart(2, "0")}/${String(hoy.getUTCMonth() + 1).padStart(2, "0")}/${hoy.getUTCFullYear()}`;
    const svg = Buffer.from(fichaSVG(a.data, { stands: standsDe(a.id), logo: LOGO_DATA, foto: archivoDataURL(a.data.archivos?.foto), fechaConsulta }));
    res.writeHead(200, { "Content-Type": "image/svg+xml; charset=utf-8", "Content-Length": svg.length, "Cache-Control": "no-store", "Content-Disposition": "inline", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'", "X-Content-Type-Options": "nosniff" });
    return res.end(svg);
  }
  // Cada vista del perfil cuenta como visita (una por visitante y hora); también los clics al perfil digital externo (beacon).
  if ((m = ruta.match(/^\/api\/publico\/visita\/([A-Za-z0-9_.-]+)$/)) && metodo === "POST") { sitio.registrarVisita(m[1], ipDe(req), req.headers["user-agent"]); res.writeHead(204); return res.end(); }
  if ((m = ruta.match(/^\/tienda\/([A-Za-z0-9_.-]+)$/))) { if (sitio.tienda(m[1])) { if (metodo === "GET") sitio.registrarVisita(m[1], ipDe(req), req.headers["user-agent"]); return servirArchivo(res, SITIO, "/tienda.html", { cache: "no-cache", req }); } res.writeHead(404, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" }); return res.end(fs.readFileSync(path.join(SITIO, "no-existe.html"))); }
  if (ruta.startsWith("/sitio/")) return servirArchivo(res, SITIO, ruta.slice(6), { cache: "public, max-age=0, must-revalidate", req }) || json(res, 404, { error: "No existe." });
  if (ruta === "/api/publico/sitio" && metodo === "GET") return json(res, 200, sitio.portada(), { "Cache-Control": "public, max-age=30" });
  if ((m = ruta.match(/^\/api\/publico\/tienda\/([A-Za-z0-9_.-]+)$/)) && metodo === "GET") { const t = sitio.tienda(m[1]); return t ? json(res, 200, t, { "Cache-Control": "public, max-age=30" }) : json(res, 404, { error: "Tienda no encontrada." }); }
  if (WEB_PUBLICA && (m = ruta.match(/^\/_blob\/([A-Za-z0-9]+)$/)) && !yo && sitio.esArchivoPublico(m[1])) return servirBlob(res, m[1], "public, max-age=86400");
  if (ruta === "/adaptador.js") return servirArchivo(res, PUBLICO, ruta, { cache: "public, max-age=0, must-revalidate", req }) || json(res, 404, { error: "No existe." });
  if (ruta === "/api/instalacion" && metodo === "POST") {
    // Primera configuración: solo mientras no exista ningún usuario y con el código de instalación.
    if (usuarios.lista.length) return json(res, 409, { error: "El portal ya tiene usuarios. Entra con tu cuenta." });
    if (!intentoPermitido(ipDe(req))) return json(res, 429, { error: "Demasiados intentos. Espera 15 minutos." });
    const { codigo, usuario, nombre, clave } = await leerJSON(req, 4096);
    if (!codigoInstalacionValido(codigo)) return json(res, 401, { error: "Código de instalación incorrecto." });
    const creado = usuarios.crear({ usuario, nombre, clave, rol: "admin" });
    intentos.delete(ipDe(req));
    return json(res, 200, { usuario: creado }, { "Set-Cookie": usuarios.emitirCookie(usuarios.porId(creado.id), seguro(req)) });
  }
  if (ruta === "/api/sesion") {
    if (metodo === "POST") {
      if (!intentoPermitido(ipDe(req))) return json(res, 429, { error: "Demasiados intentos. Espera 15 minutos." });
      const { usuario, clave } = await leerJSON(req, 4096);
      const u = usuarios.verificar(usuario, clave);
      if (!u) return json(res, 401, { error: "Usuario o clave incorrectos." });
      intentos.delete(ipDe(req)); // entrar bien limpia el contador de intentos fallidos
      return json(res, 200, { usuario: usuarios.publico(u) }, { "Set-Cookie": usuarios.emitirCookie(u, seguro(req)) });
    }
    if (metodo === "DELETE") return json(res, 200, { ok: true }, { "Set-Cookie": usuarios.cookieSalida() });
    if (metodo === "GET") return json(res, yo ? 200 : 401, yo ? { usuario: usuarios.publico(yo), puedeEscribir: puedeEscribir(yo), puedeIncidencias: puedeIncidencias(yo), esAdmin: esAdmin(yo), esAdminGeneral: esAdminGeneral(yo), puedeWeb: WEB_PUBLICA && puedeWeb(yo), webPublica: WEB_PUBLICA } : { error: "No autenticado", instalar: usuarios.lista.length === 0 });
  }
  // Estáticos públicos que la página de entrada necesita (logo, estilos).
  if (ruta.startsWith("/estilos/") || ruta.startsWith("/img/") || ruta === "/manifest.webmanifest") {
    return servirArchivo(res, RAIZ_WEB, ruta, { cache: ruta.startsWith("/img/") ? "public, max-age=86400" : "public, max-age=0, must-revalidate", req }) || json(res, 404, { error: "No existe." });
  }

  // ---- Todo lo demás exige sesión ----
  if (!yo) {
    if (ruta.startsWith("/api/") || ruta.startsWith("/_blob/")) return json(res, 401, { error: "No autenticado", code: "revoked" });
    return redirigir(res, "/login");
  }
  const escribe = puedeEscribir(yo);
  const soloLectura = () => json(res, 403, { error: "Tu usuario es de solo lectura.", code: "invalid_argument" });

  // ---- Base de datos ----
  if ((m = ruta.match(/^\/api\/db\/([a-z]+)(?:\/([A-Za-z0-9_.-]+))?$/))) {
    const [, col, id] = m;
    if (!COLECCIONES.includes(col)) return json(res, 404, { error: "Colección desconocida." });
    if (metodo === "GET" && !id) return json(res, 200, { docs: almacen.listar(col) });
    if (metodo === "GET") { const d = almacen.obtener(col, id); return d ? json(res, 200, d) : json(res, 404, { error: "No existe.", code: "not_found" }); }
    if (col === "visitas") return json(res, 403, { error: "Las visitas las cuenta el servidor; no se editan.", code: "invalid_argument" });
    // Seguridad solo puede crear y actualizar incidencias (no borrarlas ni tocar otra colección).
    if (!escribe && !(col === "incidencias" && metodo !== "DELETE" && puedeIncidencias(yo))) return soloLectura();
    const PUBLICAS = ["tiendas", "articulos", "sitio"];
    // La web pública (tiendas, artículos, portada) la editan edición y admin; la administración general no.
    if (PUBLICAS.includes(col) && !WEB_PUBLICA) return json(res, 403, { error: "La web pública está apagada: no se puede modificar.", code: "invalid_argument" });
    if (PUBLICAS.includes(col) && !puedeWeb(yo)) return json(res, 403, { error: "Tu usuario no edita la web pública.", code: "invalid_argument" });
    const ctxPublico = { id, tamanoArchivo: (a) => metaArchivos.get(a)?.tamano, ofertasDeTienda: (tiendaId, excluir) => almacen.listar("articulos").filter((x) => x.id !== excluir && x.data?.tiendaId === tiendaId && x.data.visible !== false).length };
    if (metodo === "PUT") {
      const datos = await leerJSON(req);
      if (PUBLICAS.includes(col)) { const err = validarPublico(col, datos, ctxPublico); if (err) return json(res, 400, { error: err, code: "invalid" }); }
      almacen.establecer(col, id, datos); return json(res, 200, { ok: true });
    }
    if (metodo === "PATCH") {
      const parcial = await leerJSON(req);
      if (PUBLICAS.includes(col)) { const actual = almacen.obtener(col, id); const err = validarPublico(col, fusionar(actual?.data || {}, parcial), ctxPublico); if (err) return json(res, 400, { error: err, code: "invalid" }); }
      almacen.actualizar(col, id, parcial); return json(res, 200, { ok: true });
    }
    if (metodo === "DELETE") { almacen.borrar(col, id); return json(res, 200, { ok: true }); }
  }
  if (ruta === "/api/eventos" && metodo === "GET") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.write(": conectado\n\n");
    oyentes.add(res);
    req.on("close", () => oyentes.delete(res));
    return;
  }

  // ---- Archivos (fotos, firmas, documentos) ----
  if (ruta === "/api/archivos" && metodo === "POST") {
    if (!escribe) return soloLectura();
    const tipo = String(req.headers["content-type"] || "application/octet-stream").split(";")[0];
    if (!/^(image\/|application\/pdf|text\/|application\/json)/.test(tipo)) return json(res, 415, { error: "Tipo de archivo no permitido.", code: "unsupported_type" });
    const cuerpo = await leerCuerpo(req, MAX_ARCHIVO);
    const id = guardarArchivo(cuerpo, tipo, decodeURIComponent(String(req.headers["x-nombre"] || "")), yo.id);
    return json(res, 200, { id, url: `/_blob/${id}`, sizeBytes: cuerpo.length, contentType: tipo });
  }
  if ((m = ruta.match(/^\/api\/archivos\/([A-Za-z0-9]+)$/)) && metodo === "DELETE") {
    if (!escribe) return soloLectura();
    try { fs.unlinkSync(path.join(DATOS, "archivos", m[1])); } catch { /* ya no estaba */ }
    metaArchivos.del(m[1]);
    return json(res, 200, { deleted: true });
  }
  if ((m = ruta.match(/^\/_blob\/([A-Za-z0-9]+)$/))) return servirBlob(res, m[1], "private, max-age=86400");

  // ---- Usuarios ----
  if (ruta === "/api/usuarios/perfiles" && metodo === "GET") {
    const ids = String(url.searchParams.get("ids") || "").split(",").filter(Boolean);
    return json(res, 200, Object.fromEntries(ids.map((id) => [id, usuarios.porId(id) ? { id, name: usuarios.porId(id).nombre } : null])));
  }
  if (ruta === "/api/usuarios" || (m = ruta.match(/^\/api\/usuarios\/(u_[a-f0-9]+)$/))) {
    if (!esAdminGeneral(yo)) return json(res, 403, { error: "Solo un administrador maneja usuarios." });
    // La administración general crea y maneja edición, lectura, seguridad y otras cuentas de administración
    // general; las cuentas admin (programador) solo las toca un admin: evita que alguien se dé más permisos.
    const vetado = () => json(res, 403, { error: "Solo el administrador principal maneja cuentas de administrador." });
    const objetivo = m ? usuarios.porId(m[1]) : null;
    if (objetivo && !puedeManejarRol(yo, objetivo.rol)) return vetado();
    if (ruta === "/api/usuarios" && metodo === "GET") return json(res, 200, { usuarios: usuarios.lista.map((u) => usuarios.publico(u)) });
    if (ruta === "/api/usuarios" && metodo === "POST") {
      const c = await leerJSON(req, 4096);
      if (!puedeManejarRol(yo, c.rol || "edicion")) return vetado();
      return json(res, 200, { usuario: usuarios.crear(c) });
    }
    if (m && metodo === "PATCH") {
      const c = await leerJSON(req, 4096);
      if (c.rol && !puedeManejarRol(yo, c.rol)) return vetado();
      if (c.clave) usuarios.cambiarClave(m[1], c.clave);
      if (c.rol) usuarios.cambiarRol(m[1], c.rol);
      return json(res, 200, { ok: true });
    }
    if (m && metodo === "DELETE") { usuarios.borrar(m[1]); return json(res, 200, { ok: true }); }
  }

  // ---- Administración: la página la ven admin y administración general (ésta solo maneja usuarios);
  // respaldo, importación, expedientes, dominio, RENIEC y verificación automática son solo del admin ----
  if (ruta === "/admin.html") return redirigir(res, "/administracion");
  if (ruta === "/administracion") { if (!esAdminGeneral(yo)) return redirigir(res, "/portal"); return servirArchivo(res, PUBLICO, "/admin.html"); }
  if (ruta === "/api/exportar" || ruta === "/api/importar" || ruta === "/api/importar-expedientes" || ruta === "/api/dominio" || ruta === "/api/consulta-dni" || ruta.startsWith("/api/verificacion")) {
    if (!esAdmin(yo)) return json(res, 403, { error: "Solo el administrador principal." });
    if (ruta === "/api/exportar" && metodo === "GET") {
      const colecciones = Object.fromEntries(COLECCIONES.map((c) => [c, almacen.listar(c)]));
      return json(res, 200, { exportadoAt: new Date().toISOString(), colecciones }, { "Content-Disposition": `attachment; filename="censo-respaldo-${new Date().toISOString().slice(0, 10)}.json"` });
    }
    if (ruta === "/api/importar" && metodo === "POST") {
      const cuerpo = await leerJSON(req, 64 * 1048576);
      // Formatos: semilla.json ([{path,data}]), respaldo ({colecciones}) o {modo, docs|colecciones}.
      const modo = cuerpo && !Array.isArray(cuerpo) && cuerpo.modo === "completar" ? "completar" : "reemplazar";
      const fuente = Array.isArray(cuerpo) ? cuerpo : (cuerpo?.docs || cuerpo?.colecciones || null);
      if (!fuente) return json(res, 400, { error: "Formato no reconocido: se espera semilla.json o un respaldo del portal." });
      const porCol = Object.fromEntries(COLECCIONES.map((c) => [c, []]));
      if (Array.isArray(fuente)) { for (const { path: ruta2, data } of fuente) { const [col, id] = String(ruta2 || "").split("/"); if (COLECCIONES.includes(col) && id && data) porCol[col].push({ id, data }); } }
      else for (const col of COLECCIONES) porCol[col] = (fuente[col] || []).filter((d) => d && d.id && d.data).map((d) => ({ id: d.id, data: d.data }));
      if (modo === "completar") {
        const r = completarTodo(almacen, porCol);
        for (const col of ["tiendas", "articulos", "sitio"]) for (const d of porCol[col]) if (!almacen.obtener(col, d.id)) almacen.establecer(col, d.id, d.data); // la web pública: solo lo que no exista
        almacen.vaciar();
        return json(res, 200, { modo, completado: r });
      }
      const conteo = Object.fromEntries(COLECCIONES.map((c) => [c, porCol[c].length]));
      for (const col of COLECCIONES) almacen.establecerVarios(col, porCol[col].map((d) => [d.id, d.data]));
      almacen.vaciar();
      return json(res, 200, { modo, importado: conteo });
    }
    if (ruta === "/api/importar-expedientes" && metodo === "POST") {
      // Expedientes de socios nuevos: un ZIP con una carpeta por persona ("Nombres Apellidos - Puesto 1234") y sus PDF.
      const simular = url.searchParams.get("simular") === "1"; // ?simular=1: solo revisar quién ya está en el padrón, sin guardar nada
      const cuerpo = await leerCuerpo(req, 200 * 1048576);
      const informe = importarExpedientes(cuerpo, { almacen, guardarArchivo: (b, t, n) => guardarArchivo(b, t, n, yo.id), por: yo.id, galerias: GALERIAS, simular });
      if (!simular) almacen.vaciar();
      const t = informe.totales;
      console.log(`expedientes (${yo.usuario}${simular ? ", revisión" : ""}): ${t.personas} carpetas · ${t.fichasNuevas} fichas nuevas · ${t.fichasExistentes} existentes · ${t.documentosNuevos} documentos nuevos · ${t.documentosRepetidos} repetidos`);
      return json(res, 200, informe);
    }
    if (ruta === "/api/dominio" && metodo === "GET") return json(res, 200, { dominio: leerDominio() });
    const estadoDni = () => ({ configurado: reniec.real, url: reniec.url, pista: reniec.token ? reniec.token.slice(0, 3) + "…" + reniec.token.slice(-3) : "", consumo: reniec.resumenConsumo() });
    if (ruta === "/api/consulta-dni" && metodo === "GET") return json(res, 200, estadoDni());
    if (ruta === "/api/consulta-dni" && metodo === "POST") {
      const { token, url: urlServicio, probarDni } = await leerJSON(req, 8192);
      if (urlServicio !== undefined) { if (urlServicio && !/^https?:\/\/[^\s]+$/.test(String(urlServicio).trim())) return json(res, 400, { error: "La URL debe empezar con http:// o https://" }); reniec.establecerUrl(urlServicio); }
      if (token !== undefined) reniec.establecerToken(token);
      let prueba = null;
      if (probarDni) {
        try { prueba = { ok: true, persona: await reniec.consultar(String(probarDni)) }; }
        catch (e) { prueba = { ok: false, error: e.message || String(e) }; }
        if (reniec.ultimaCruda) prueba.cruda = reniec.ultimaCruda; // para calibrar si el proveedor responde distinto
      }
      return json(res, 200, { ...estadoDni(), prueba });
    }
    if (ruta === "/api/verificacion" && metodo === "GET") return json(res, 200, verificacion.estado());
    if (ruta === "/api/verificacion" && metodo === "POST") { verificacion.configurar(await leerJSON(req, 4096)); return json(res, 200, verificacion.estado()); }
    if (ruta === "/api/verificacion/ejecutar" && metodo === "POST") {
      if (verificacion.corriendo) return json(res, 409, { error: "Ya hay una verificación en curso." });
      const { maximo } = await leerJSON(req, 4096).catch(() => ({}));
      verificacion.ejecutar({ origen: `manual:${yo.usuario}`, maximo: Number(maximo) > 0 ? Number(maximo) : Infinity }).catch((e) => console.error("verificación:", e));
      return json(res, 202, { iniciada: true, ...verificacion.estado() });
    }
    if (ruta === "/api/verificacion/detener" && metodo === "POST") { verificacion.pedirDetener(); return json(res, 200, verificacion.estado()); }
    if (ruta === "/api/dominio" && metodo === "POST") {
      const { dominio, correo } = await leerJSON(req, 4096);
      const d = String(dominio || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      if (d && !/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(d)) return json(res, 400, { error: "Dominio inválido. Ejemplo: inmaculadaconcepcion.pe" });
      // Lo lee censo-dominio.path (systemd, root), que regenera el Caddyfile y recarga Caddy.
      fs.writeFileSync(path.join(DATOS, "dominio.txt"), d ? `${d} ${String(correo || "").trim()}\n` : "");
      return json(res, 200, { dominio: d, aviso: d ? "En 1 o 2 minutos el servidor pedirá el certificado HTTPS. Antes, los registros A de GoDaddy deben apuntar a esta IP." : "Dominio quitado; el portal queda solo por IP." });
    }
  }

  // ---- RENIEC ----
  if ((m = ruta.match(/^\/api\/reniec\/(\d+)$/)) && metodo === "GET") {
    if (!escribe) return soloLectura();
    const persona = await reniec.consultar(m[1], { forzar: url.searchParams.get("forzar") === "1" });
    return json(res, 200, { persona, simulado: !reniec.real });
  }

  // ---- Editor de la web pública (edición y admin; la administración general no) ----
  if (ruta === "/editar-sitio") { if (!puedeWeb(yo)) return redirigir(res, "/portal"); return servirArchivo(res, SITIO, "/editor.html", { cache: "no-cache", req }); }

  // ---- El padrón (la web privada) ----
  if (ruta === "/index.html" || ruta === "/portal/") return redirigir(res, "/portal");
  if (ruta === "/portal") return servirArchivo(res, RAIZ_WEB, "/index.html", { transformar: inyectarAdaptador, req, cache: "no-cache" });
  if (ruta.startsWith("/src/")) return servirArchivo(res, RAIZ_WEB, ruta, { cache: "public, max-age=0, must-revalidate", req }) || json(res, 404, { error: "No existe." });
  if (ruta.startsWith("/dist/")) return servirArchivo(res, RAIZ_WEB, ruta, { cache: "public, max-age=31536000, immutable", req }) || json(res, 404, { error: "No existe." });
  return json(res, 404, { error: "No existe." });
}

const servidor = http.createServer((req, res) => {
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  manejar(req, res).catch((e) => {
    if (res.headersSent) return res.end();
    json(res, e?.status || 500, { error: e?.message || "Error interno.", ...(e?.code ? { code: e.code } : {}) });
    if (!e?.status) console.error(e);
  });
});

servidor.listen(PUERTO, () => {
  console.log(`Portal en http://localhost:${PUERTO} · datos en ${DATOS} · usuarios: ${usuarios.lista.length}${usuarios.lista.length ? "" : "  ← crea uno: node servidor/usuarios.js crear"}`);
});
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => { almacen.vaciar(); process.exit(0); });
