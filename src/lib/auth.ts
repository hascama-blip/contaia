// Autenticación (lado servidor Node): hash de contraseña + usuario actual.
import { cookies, headers } from "next/headers";
import { anotarPeticion } from "./registroAccesos";
import { redirect } from "next/navigation";
import { scryptSync, randomBytes, timingSafeEqual } from "crypto";
import { getUserById, getClienteDeUsuario, getUserByEmail, createUser, updateUserById, eliminarTodosLosUsuarios } from "./db";
import { leerSessionToken, createSessionToken, SESSION_COOKIE, SESSION_COOKIE_OPTS } from "./authToken";
import { createHash } from "crypto";
import { TERMINOS_VERSION, textoLegalPlano } from "./legal";
import type { AceptacionLegal } from "./types";
import type { Usuario, Cliente } from "./types";
import { hoyLima } from "./fechas";

export { SESSION_COOKIE } from "./authToken";

/** Usuario sin el hash de contraseña (para mandar al cliente/UI). */
export type UsuarioPublico = Omit<Usuario, "passHash" | "codigoHash" | "codigoExp" | "codigoTipo" | "codigoIntentos" | "codigoEnviadoAt" | "resetTokenHash" | "resetTokenExp">;

export function hashPassword(pw: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(pw, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(pw: string, stored: string): boolean {
  const [salt, hash] = (stored || "").split(":");
  if (!salt || !hash) return false;
  const h = scryptSync(pw, salt, 64);
  const hb = Buffer.from(hash, "hex");
  return h.length === hb.length && timingSafeEqual(h, hb);
}

export function publicUser(u: Usuario): UsuarioPublico {
  // Fuera todo lo que sirve para entrar a la cuenta: hashes de contraseña, de códigos
  // y de recuperación, y el código para vincular Telegram.
  const { passHash, codigoHash, codigoExp, codigoTipo, codigoIntentos, codigoEnviadoAt, resetTokenHash, resetTokenExp, ...rest } = u;
  if (rest.alertas) {
    const { telegramCodigo, telegramCodigoAt, ...alertas } = rest.alertas;
    rest.alertas = alertas;
  }
  return rest;
}

// Credenciales del usuario supremo (dueño de la plataforma). Se pueden
// sobreescribir por entorno; si no, usa los valores iniciales acordados.
const SUPREMO_EMAIL = (process.env.SUPREMO_EMAIL ?? "supremo@radartributaria.com").trim().toLowerCase();
// Sin valor por defecto en el código: si falta SUPREMO_PASSWORD, la cuenta se
// crea con una clave aleatoria (se recupera con "Olvidé mi contraseña") y
// nunca se le cambia la clave existente.
const SUPREMO_PASSWORD = (process.env.SUPREMO_PASSWORD ?? "").trim();
// Nombre que se muestra en el perfil. Configurable por SUPREMO_NOMBRE; por
// defecto uno neutral (sin la palabra "supremo").
const SUPREMO_NOMBRE = process.env.SUPREMO_NOMBRE ?? "Administrador";

/** Garantiza la cuenta supremo (idempotente y AUTO-REPARADORA). Se llama al
 *  entrar a /login, /register y al panel del supremo. Si la cuenta no existe la
 *  crea; si existe pero no es supremo, no está aprobada o su contraseña no
 *  coincide con la configurada, la reconcilia (rol + estado + contraseña). */
export async function ensureSupremo(): Promise<void> {
  // Se llama en cada página: la conciliación (que incluye un hash costoso de la
  // contraseña) corre como mucho una vez cada 5 minutos por proceso.
  const g = globalThis as unknown as { __radarSupremoOk?: number };
  if (g.__radarSupremoOk && Date.now() - g.__radarSupremoOk < 5 * 60_000) return;
  const existente = await getUserByEmail(SUPREMO_EMAIL);
  if (!existente) {
    if (!SUPREMO_PASSWORD) console.error("[seguridad] Falta SUPREMO_PASSWORD: la cuenta supremo se crea con una clave aleatoria. Configúrala en el .env.");
    await createUser({
      nombre: SUPREMO_NOMBRE,
      email: SUPREMO_EMAIL,
      passHash: hashPassword(SUPREMO_PASSWORD || randomBytes(24).toString("hex")),
      rol: "supremo",
      estado: "aprobado",
    });
    g.__radarSupremoOk = Date.now();
    return;
  }
  const patch: Record<string, unknown> = {};
  if (existente.rol !== "supremo") patch.rol = "supremo";
  if (existente.estado !== "aprobado") patch.estado = "aprobado";
  if (existente.parentId) patch.parentId = undefined;
  // Nombre visible del perfil: se ajusta al configurado (SUPREMO_NOMBRE).
  if (existente.nombre !== SUPREMO_NOMBRE) patch.nombre = SUPREMO_NOMBRE;
  // Si la contraseña configurada no abre la cuenta, la reponemos.
  if (SUPREMO_PASSWORD && !verifyPassword(SUPREMO_PASSWORD, existente.passHash)) {
    patch.passHash = hashPassword(SUPREMO_PASSWORD);
  }
  if (Object.keys(patch).length > 0) await updateUserById(existente.id, patch);
  g.__radarSupremoOk = Date.now();
}

// Usuario RESTRINGIDO "solo RTP": se crea/reconcilia desde el entorno
// (RTP_USER_EMAIL / RTP_USER_PASSWORD / RTP_USER_NOMBRE). Solo ve /rtputilitarios.
const RTP_USER_EMAIL = (process.env.RTP_USER_EMAIL ?? "").trim().toLowerCase();
const RTP_USER_PASSWORD = process.env.RTP_USER_PASSWORD ?? "";
const RTP_USER_NOMBRE = process.env.RTP_USER_NOMBRE ?? "Utilitarios RTP";

/** Garantiza el usuario "solo RTP" si está configurado por entorno (idempotente y
 *  auto-reparador, igual que ensureSupremo). Sin las variables, no hace nada. */
export async function ensureRtpUser(): Promise<void> {
  if (!RTP_USER_EMAIL || !RTP_USER_PASSWORD) return;
  const existente = await getUserByEmail(RTP_USER_EMAIL);
  if (!existente) {
    await createUser({
      nombre: RTP_USER_NOMBRE,
      email: RTP_USER_EMAIL,
      passHash: hashPassword(RTP_USER_PASSWORD),
      rol: "admin",
      estado: "aprobado",
      soloRtp: true,
    });
    return;
  }
  const patch: Record<string, unknown> = {};
  if (existente.soloRtp !== true) patch.soloRtp = true;
  if (existente.estado !== "aprobado") patch.estado = "aprobado";
  if (existente.rol === "supremo") patch.rol = "admin"; // nunca supremo por accidente
  if (existente.nombre !== RTP_USER_NOMBRE) patch.nombre = RTP_USER_NOMBRE;
  if (!verifyPassword(RTP_USER_PASSWORD, existente.passHash)) patch.passHash = hashPassword(RTP_USER_PASSWORD);
  if (Object.keys(patch).length > 0) await updateUserById(existente.id, patch);
}

/** Borra TODAS las cuentas y recrea el usuario supremo desde cero. Devuelve
 *  cuántas cuentas se eliminaron. Acción destructiva (solo el supremo). */
export async function resetUsuarios(): Promise<number> {
  const n = await eliminarTodosLosUsuarios();
  (globalThis as unknown as { __radarSupremoOk?: number }).__radarSupremoOk = 0; // fuerza la recreación
  await ensureSupremo(); // recrea el supremo fresco
  return n;
}

/** Usuario de la sesión actual (o null si no hay sesión válida). */
export async function getCurrentUser(): Promise<Usuario | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const t = await leerSessionToken(token);
  if (!t) return null;
  const u = await getUserById(t.uid);
  if (!u) return null;
  // Sesión revocada (cambió la contraseña en otro lado).
  if ((u.sesionVersion ?? 0) !== t.v) return null;
  // Cuenta (o estudio) rechazada después de iniciar sesión: fuera.
  if (u.rol !== "supremo") {
    if (u.estado === "rechazado") return null;
    if (u.parentId) {
      const p = await getUserById(u.parentId);
      if (!p || p.estado === "rechazado") return null;
    }
  }
  // Registro de accesos (evidencia): una línea por petición con sesión.
  try { anotarPeticion(u.id, await headers()); } catch { /* fuera de una petición */ }
  return u;
}

/** Exige sesión: si no hay, redirige a /login. */
export async function requireUser(): Promise<Usuario> {
  const u = await getCurrentUser();
  if (!u) redirect("/login");
  return u;
}

/** ¿El usuario es admin (dueño del estudio)? Los que tienen parentId son operadores. */
export function esAdmin(u: Usuario | null | undefined): boolean {
  return Boolean(u) && !u!.parentId && u!.rol !== "operador";
}

/** Id del ESTUDIO al que pertenece el usuario (el admin). Define qué empresas ve. */
export function studioId(u: Usuario): string {
  return u.parentId ?? u.id;
}

/** ¿Es el usuario supremo (dueño de la plataforma)? */
export function esSupremo(u: Usuario | null | undefined): boolean {
  return Boolean(u) && u!.rol === "supremo";
}

/** Cuentas EXENTAS de la unicidad global de RUC: el supremo y la cuenta
 *  "Utilitarios RTP" (sus módulos son propios, no cruzan datos con otros). Pueden
 *  registrar un RUC tomado por otro estudio, pero sin adueñarse de él. */
export function exentoUnicidadRuc(u: Usuario | null | undefined): boolean {
  return esSupremo(u) || esSoloRtp(u);
}

/** ¿Usuario RESTRINGIDO a los Utilitarios RTP? (sin menús, solo /rtputilitarios). */
export function esSoloRtp(u: Usuario | null | undefined): boolean {
  return Boolean(u) && u!.soloRtp === true;
}

/** Los 4 módulos que ve un usuario "solo RTP". */
export const MODULOS_RTP = ["analisis-rtp", "banco-word", "honorarios", "conciliacion"];

/** Si el usuario es "solo RTP", lo saca de cualquier página que no sea su hub. */
export function bloquearSiSoloRtp(u: Usuario | null | undefined): void {
  if (esSoloRtp(u)) redirect("/rtputilitarios");
}

/** Plan del estudio al que pertenece el usuario. El supremo = "equipo" (todo).
 *  Los operadores heredan el plan de su admin. */
/** Plan EFECTIVO de un admin: el asignado, salvo que su vencimiento ya pasó
 *  (entonces vuelve al Básico). */
export function planEfectivo(admin: Usuario | null | undefined): import("./modulos").PlanId {
  const plan = (admin?.plan ?? "basico") as import("./modulos").PlanId;
  if (plan !== "basico" && admin?.planVence && admin.planVence < hoyLima()) return "basico";
  return plan;
}

/** Días que faltan para que venza el plan (null = sin vencimiento; negativo = vencido). */
export function diasParaVencerPlan(admin: Usuario | null | undefined): number | null {
  if (!admin?.planVence || (admin.plan ?? "basico") === "basico") return null;
  const hoy = Date.parse(`${hoyLima()}T00:00:00Z`);
  const v = Date.parse(`${admin.planVence}T00:00:00Z`);
  return Math.round((v - hoy) / 86400000);
}

export async function planDelEstudio(u: Usuario): Promise<import("./modulos").PlanId> {
  if (esSupremo(u)) return "equipo";
  const admin = u.parentId ? await getUserById(u.parentId) : u;
  return planEfectivo(admin);
}

/** Módulos habilitados para el estudio del usuario, según su PLAN. El supremo
 *  tiene TODOS (incluye utilitarios); el resto según el plan del admin. */
export async function modulosDelEstudio(u: Usuario): Promise<Set<string>> {
  const { TODOS_MODULO_KEYS, modulosDePlan, UTILITARIO_KEYS } = await import("./modulos");
  if (esSoloRtp(u)) return new Set(MODULOS_RTP); // usuario restringido: solo sus 4
  if (esSupremo(u)) return new Set(TODOS_MODULO_KEYS);
  const admin = u.parentId ? await getUserById(u.parentId) : u;
  const base = modulosDePlan(planEfectivo(admin));
  // Utilitarios habilitados por el supremo a esta cuenta (guardados en modulos).
  const utilGranted = (admin?.modulos ?? []).filter((k) => UTILITARIO_KEYS.includes(k));
  // Kallpa Green Manager reutiliza estos módulos: quien lo tiene, los tiene.
  const implicados = utilGranted.includes("kallpa") ? ["planilla", "proyeccion", "honorarios"] : [];
  return new Set([...base, ...utilGranted, ...implicados]);
}

/** ¿Puede ingresar a la plataforma? El supremo siempre; un operador si su
 *  estudio está aprobado; un admin si su estado es aprobado (o antiguo). */
export function puedeIngresar(u: Usuario, parent?: Usuario | null): boolean {
  if (esSupremo(u)) return true;
  const ok = (e?: Usuario["estado"]) => e === undefined || e === "aprobado";
  if (u.parentId) return ok(parent?.estado); // operador: depende de su admin
  return ok(u.estado); // admin/estudio
}

/** Exige sesión Y rol admin (para acciones reservadas al dueño del estudio). */
export async function requireAdmin(): Promise<Usuario | null> {
  const u = await getCurrentUser();
  if (!u) return null;
  return esAdmin(u) ? u : null;
}

/** Exige sesión Y rol supremo. Redirige a inicio si no lo es. */
export async function requireSupremo(): Promise<Usuario> {
  const u = await getCurrentUser();
  if (!u) redirect("/login");
  if (!esSupremo(u)) redirect("/");
  return u;
}

/**
 * Empresa por id SOLO si pertenece al ESTUDIO del usuario (admin u operador):
 * devuelve null si no hay sesión o la empresa no es del estudio.
 */
export async function getClienteAutorizado(id: string): Promise<Cliente | null> {
  const u = await getCurrentUser();
  if (!u) return null;
  return getClienteDeUsuario(id, studioId(u));
}

// ---- Políticas aceptadas -----------------------------------------------------

/** Versión de políticas que va en el token de sesión: la vigente si el usuario
 *  ya la aceptó (o está exento: supremo y el usuario interno "solo RTP"). */
export function versionTerminos(u: Usuario): string {
  if (esSupremo(u) || esSoloRtp(u)) return TERMINOS_VERSION;
  return (u.aceptaciones ?? []).some((a) => a.version === TERMINOS_VERSION) ? TERMINOS_VERSION : "";
}

/** Arma la constancia de aceptación con los datos de la petición. */
export function constanciaAceptacion(req: Request, ip: string, origen: AceptacionLegal["origen"]): AceptacionLegal {
  return {
    version: TERMINOS_VERSION,
    fecha: new Date().toISOString(),
    ip,
    userAgent: (req.headers.get("user-agent") || "").slice(0, 300),
    documentos: ["seguridad", "responsabilidad"],
    huella: createHash("sha256").update(textoLegalPlano()).digest("hex"),
    origen,
  };
}

/** Pone la cookie de sesión del usuario en la respuesta (con su versión de políticas). */
export async function ponerSesion(res: { cookies: { set: (n: string, v: string, o: typeof SESSION_COOKIE_OPTS) => unknown } }, u: Usuario): Promise<void> {
  const token = await createSessionToken(u.id, u.sesionVersion ?? 0, versionTerminos(u));
  res.cookies.set(SESSION_COOKIE, token, SESSION_COOKIE_OPTS);
}
