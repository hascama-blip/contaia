// ============================================================
//  Carga MASIVA de claves para la vigilancia del buzón (solo supremo)
// ============================================================
// Pedido del dueño: una cuenta con más de 70 empresas no puede registrar la Clave SOL una por una.
// El supremo sube un Excel de esa cuenta con RUC · Usuario SOL · Clave SOL (· Razón social) y a cada
// empresa se le activa la vigilancia del buzón, igual que si la cuenta la activara en su ficha:
// la clave se guarda CIFRADA y vence a los 30 días, o el 31 de diciembre si la cuenta es "todo el año".
//   · Las claves NO se validan contra SUNAT al cargar (serían 70 ingresos seguidos): se comprueban en la
//     primera revisión; una clave mal escrita se rechaza y a la tercera vez se borra, como siempre.
//   · El Excel se procesa en memoria: no se guarda ni se devuelve ninguna clave.
//   · Empresas que aún no están en la cuenta: se crean solo si se pide, con las mismas reglas del alta
//     (un RUC por cuenta; un RUC que ya es de otra cuenta no se puede tomar).

import ExcelJS from "exceljs";
import type { Usuario } from "./types";
import { cifrar } from "./cifrado";
import { planEfectivo } from "./auth";
import { planIncluye } from "./modulos";
import { createCliente, duenoDeRuc, getClienteByRuc, registrarRucGlobal, setCredSire, setVigilancia } from "./db";
import { esRucDemo } from "./demo";
import { consultarSunat } from "./sunat";
import { venceVigilancia } from "./vigilanciaVence";

export const MAX_FILAS_CLAVES = 500;

export interface FilaClave { fila: number; ruc: string; usuario: string; clave: string; razonSocial: string }
export interface ResultadoFila { fila: number; ruc: string; razonSocial: string; ok: boolean; resultado: string }
export interface ResumenCarga { activadas: number; actualizadas: number; creadas: number; errores: number; vence: string; filas: ResultadoFila[] }

const plano = (v: unknown) => String(v ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim();

function texto(c: ExcelJS.Cell): string {
  const v: any = c.value;
  if (v == null) return "";
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(v);
  if (v instanceof Date) return "";
  if (typeof v === "object") {
    if ("result" in v) return v.result == null ? "" : String(v.result);
    if (Array.isArray(v.richText)) return v.richText.map((x: any) => x.text).join("");
    if ("text" in v) return String(v.text);
    return "";
  }
  return String(v);
}

/** Lee el Excel: columnas por su título (RUC · Usuario · Clave/Contraseña · Razón social) o, sin títulos, A · B · C · D. */
export async function leerExcelClaves(buf: Buffer | ArrayBuffer): Promise<{ filas: FilaClave[]; avisos: string[] }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as any);
  const avisos: string[] = [];
  for (const ws of wb.worksheets) {
    let cab = 0;
    let col = { ruc: 1, usuario: 2, clave: 3, razon: 4 };
    for (let i = 1; i <= Math.min(ws.rowCount, 15) && !cab; i++) {
      const t: [number, string][] = [];
      ws.getRow(i).eachCell({ includeEmpty: false }, (c, j) => t.push([j, plano(texto(c))]));
      const de = (re: RegExp) => t.find(([, x]) => re.test(x))?.[0] ?? 0;
      const cRuc = de(/^ruc\b|n[°º.]* ?ruc|numero de ruc/), cClave = de(/clave|contrasen|password/);
      if (!cRuc || !cClave) continue;
      // "Usuario SOL" (no la columna de la clave, que también puede decir SOL).
      const cUsuario = t.find(([j, x]) => j !== cClave && /usuario/.test(x))?.[0] ?? 0;
      cab = i; col = { ruc: cRuc, usuario: cUsuario, clave: cClave, razon: t.find(([j, x]) => j !== cRuc && /razon|empresa|nombre|cliente|contribuyente/.test(x))?.[0] ?? 0 };
      if (!cUsuario) avisos.push("No se encontró la columna «Usuario SOL»: agrégala al Excel.");
    }
    const filas: FilaClave[] = [];
    for (let i = cab + 1; i <= ws.rowCount && filas.length < MAX_FILAS_CLAVES; i++) {
      const row = ws.getRow(i);
      const ruc = texto(row.getCell(col.ruc)).replace(/\D/g, "");
      const usuario = col.usuario ? texto(row.getCell(col.usuario)).replace(/\s+/g, "").toUpperCase() : "";
      const clave = texto(row.getCell(col.clave)).trim();
      if (!ruc && !usuario && !clave) continue;
      filas.push({ fila: i, ruc, usuario, clave, razonSocial: col.razon ? texto(row.getCell(col.razon)).replace(/\s+/g, " ").trim().slice(0, 160) : "" });
    }
    if (filas.length) { if (ws.rowCount - cab > MAX_FILAS_CLAVES) avisos.push(`Solo se leyeron las primeras ${MAX_FILAS_CLAVES} filas.`); return { filas, avisos }; }
  }
  return { filas: [], avisos: ["No se encontraron filas. El Excel debe tener las columnas RUC, Usuario SOL y Clave SOL."] };
}

/** Plantilla para llenar: columnas como texto, para que Excel no quite ceros ni cambie las claves. */
export async function plantillaClaves(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Claves");
  ws.columns = [{ header: "RUC", width: 16 }, { header: "Usuario SOL", width: 18 }, { header: "Clave SOL", width: 20 }, { header: "Razón social (solo si la empresa aún no está en la cuenta)", width: 58 }];
  ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF102B4D" } };
  for (let i = 1; i <= 4; i++) ws.getColumn(i).numFmt = "@";
  ws.views = [{ state: "frozen", ySplit: 1 }];
  const ay = wb.addWorksheet("Cómo llenarla");
  ay.columns = [{ width: 110 }];
  for (const l of [
    "Una fila por empresa: RUC (11 dígitos), Usuario SOL y Clave SOL tal como se escriben en SUNAT.",
    "Las tres columnas están en formato TEXTO para que Excel no cambie nada: no les quites ese formato (una clave solo de números perdería sus ceros).",
    "La clave distingue mayúsculas de minúsculas: cópiala exacta, sin espacios al inicio ni al final.",
    "La razón social solo hace falta si la empresa todavía no está registrada en la cuenta.",
    "Al subirla, cada clave se guarda cifrada para vigilar el buzón de esa empresa. Este archivo no se guarda en la plataforma: bórralo de tu equipo después de usarlo.",
  ]) ay.addRow([l]).alignment = { wrapText: true };
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Activa (o actualiza) la vigilancia del buzón de cada fila en la cuenta indicada. `supremoId` queda como quien lo cargó. */
export async function cargarClaves(cuenta: Usuario, filas: FilaClave[], supremoId: string, opc: { crear: boolean }): Promise<ResumenCarga | { error: string }> {
  if (!planIncluye(planEfectivo(cuenta), "premium")) {
    return { error: `La cuenta ${cuenta.nombre || cuenta.email} no tiene un plan con vigilancia del buzón (Premium o Empresas): si se cargan las claves, la revisión de la noche las borraría. Cámbiale el plan primero.` };
  }
  const ahora = new Date();
  const vence = venceVigilancia(cuenta.vigilanciaAnual === true, ahora);
  const out: ResumenCarga = { activadas: 0, actualizadas: 0, creadas: 0, errores: 0, vence, filas: [] };
  const vistos = new Set<string>();
  for (const f of filas) {
    const fin = (ok: boolean, resultado: string, razonSocial = f.razonSocial) => { out.filas.push({ fila: f.fila, ruc: f.ruc, razonSocial, ok, resultado }); if (!ok) out.errores++; };
    if (!/^\d{11}$/.test(f.ruc)) { fin(false, "El RUC debe tener 11 dígitos."); continue; }
    if (!f.usuario) { fin(false, "Falta el Usuario SOL."); continue; }
    if (!f.clave) { fin(false, "Falta la Clave SOL."); continue; }
    if (f.usuario.length > 30 || f.clave.length > 60) { fin(false, "Usuario o clave demasiado largos: revisa la fila."); continue; }
    if (vistos.has(f.ruc)) { fin(false, "RUC repetido en el archivo: se usó la primera fila."); continue; }
    vistos.add(f.ruc);
    if (esRucDemo(f.ruc)) { fin(false, "RUC de simulación: no se vigila."); continue; }
    try {
      let c = await getClienteByRuc(f.ruc, cuenta.id);
      let creada = false;
      if (!c) {
        if (!opc.crear) { fin(false, "La empresa no está en la cuenta. Marca «crear las que falten» o regístrala primero."); continue; }
        const dueno = await duenoDeRuc(f.ruc);
        if (dueno && dueno.studioId !== cuenta.id) { fin(false, `El RUC ya está registrado por otra cuenta${dueno.ownerNombre ? ` (${dueno.ownerNombre})` : ""}: no se puede agregar a esta.`); continue; }
        // Razón social: la del Excel o, si no viene, la de SUNAT.
        let razon = f.razonSocial, sunat = null;
        if (!razon) { try { sunat = await consultarSunat(f.ruc); razon = sunat?.razonSocial ?? ""; } catch { /* sin consulta: se pide en el Excel */ } }
        if (!razon) { fin(false, "La empresa no está en la cuenta y no se pudo obtener su razón social: escríbela en el Excel."); continue; }
        c = await createCliente({ razonSocial: razon, ruc: f.ruc, email: "", telefono: "", sunat, ownerId: cuenta.id });
        await registrarRucGlobal(c.ruc, cuenta.id, c.id, cuenta.nombre).catch(() => {});
        creada = true; out.creadas++;
      }
      const yaTenia = c.vigilancia?.activo === true;
      // Mensajes ya conocidos: no se vuelven a avisar (igual que al activar desde la ficha).
      const conocidos = Array.from(new Set([...(c.vigilancia?.vistos ?? []), ...((c.buzon?.mensajes ?? []).map((m) => m.id).filter(Boolean))]));
      await setVigilancia(c.id, { activo: true, solUser: f.usuario, claveEnc: cifrar(f.clave), guardadaAt: ahora.toISOString(), venceAt: vence, aceptadoPor: supremoId, vistos: conocidos, erroresSeguidos: 0 });
      // El Usuario SOL queda también en la ficha (sin la clave) para que los demás módulos lo propongan.
      if (!c.credSire?.solUser) await setCredSire(c.id, { solUser: f.usuario, clientId: c.credSire?.clientId ?? "", clientSecret: c.credSire?.clientSecret ?? "", guardadoAt: ahora.toISOString() }).catch(() => null);
      if (yaTenia) out.actualizadas++; else out.activadas++;
      fin(true, creada ? "Empresa creada y vigilancia activada." : yaTenia ? "Clave actualizada (ya tenía la vigilancia)." : "Vigilancia activada.", c.razonSocial);
    } catch (e) { fin(false, `No se pudo cargar: ${e instanceof Error ? e.message : "error"}`); }
  }
  return out;
}
