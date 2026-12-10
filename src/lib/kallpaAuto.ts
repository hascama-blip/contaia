// ============================================================
//  Kallpa Green Manager — agentes AUTÓNOMOS (pedido del dueño)
// ============================================================
// Lo que los agentes hacen SOLOS, sin que nadie escriba la Clave SOL, en las empresas marcadas
// "Gestionar con los agentes" (`kallpa.activo`):
//   · desde el día 25  → PROYECCIÓN: extrae el SIRE del mes, aplica los créditos del PDT 621
//                        anterior y avisa cuánto sale a pagar y cómo pagarlo (Excel adjunto).
//   · del 1 al 5       → PLANILLA del mes que cerró: la calcula y avisa "lista para validar"
//                        (planilla en Excel + archivo de AFPnet adjuntos). No necesita SUNAT.
//   · del 1 al 5       → CIERRE del mes que cerró: vuelve a extraer el SIRE (mes completo), arma el
//                        borrador del PDT 621 y extrae los recibos por honorarios → .ps4 y .4ta.
// Accesos: la Clave SOL CIFRADA que la empresa guardó al activar la vigilancia del buzón
// (`vigilancia.claveEnc`, vence a los 30 días) con SU usuario SOL, y el client_id / client_secret
// del SIRE guardados en la ficha. Si falta algo, el agente NO adivina: avisa qué falta.
// Cada paso contra SUNAT se intenta una vez por noche, máximo 3 noches; un rechazo de accesos no
// se reintenta (para no insistir con una clave mala). Lo ya hecho no se repite.

import { zipSync } from "fflate";
import type { Cliente, Usuario } from "./types";
import { descifrar } from "./cifrado";
import { consultarResumenSire } from "./sire";
import { extraerHonorarios } from "./honorarios";
import { enviarAlerta, type AdjuntoAlerta } from "./alertas";
import { alertaYaEnviada, getCliente, getUserById, listClientesKallpa, marcarAlertaEnviada, patchKallpa, setPlaneamiento, setSireResumen } from "./db";
import { armarProyeccion } from "./proyeccion";
import {
  MAX_INTENTOS_AUTO, PASOS_DE_FASE, autonomiaDe, claveAuto, creditosDe621, estadoKallpa, fasesDeHoy, mesDe, periodoAnterior, textoAvisoKallpa, variablesDePlanilla,
  type FaseAuto, type PasoAuto, type ReciboGuardado, type RegistroAuto,
} from "./kallpa";
import { excelPdt621 } from "./kallpaExcel";
import { calcularPlanilla, estadoAfp, fechaCorta, nombrePeriodo, tasasDelPeriodo, tasasIguales } from "./planilla";
import { excelAfpnet, excelPlanilla } from "./planillaExcel";
import { armarPlame, prepararPlame, type ReciboEntrada } from "./plameHonorarios";
import { aSoles, archivosPlame } from "./plameArchivos";
import { grupoDeRuc, vencimientoPeriodo } from "./cronogramaSunat";

/** Las dos consultas a SUNAT, inyectables para probar la orquestación sin red. */
export interface DepsAuto {
  sire: typeof consultarResumenSire;
  honorarios: (p: { ruc: string; solUser: string; solPass: string; desde: string; hasta: string }) => Promise<{ ok: boolean; loginError?: boolean; error?: string; recibos?: ReciboEntrada[] }>;
}
const DEPS: DepsAuto = { sire: consultarResumenSire, honorarios: (p) => extraerHonorarios(p) as ReturnType<DepsAuto["honorarios"]> };

const S = (n: number) => `S/ ${(Math.round((Number(n) || 0) * 100) / 100).toLocaleString("es-PE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const MAX_RH = 1500;
const texto = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 300);
/** SUNAT rechazó los accesos: reintentar solo no lo arregla. */
const esRechazo = (m: string) => /rechaz[oó]|access_denied|autenticaci[oó]n|inicio de sesi[oó]n|credencial/i.test(m);

async function anotar(clienteId: string, clave: string, reg: RegistroAuto): Promise<void> {
  await patchKallpa(clienteId, (k) => {
    const todo = { ...(k.auto ?? {}), [clave]: reg };
    k.auto = Object.fromEntries(Object.entries(todo).sort((a, b) => b[1].at.localeCompare(a[1].at)).slice(0, 30));
  });
}

/** Un paso contra SUNAT con la clave guardada. No lanza: deja el resultado en el registro de la empresa. */
export async function correrPaso(
  c: Cliente, paso: PasoAuto, fase: FaseAuto | "manual", periodo: string, opc: { forzar?: boolean; deps?: Partial<DepsAuto> } = {},
): Promise<RegistroAuto> {
  const deps = { ...DEPS, ...(opc.deps ?? {}) };
  const clave = claveAuto(paso, fase, periodo);
  const previo = c.kallpa?.auto?.[clave];
  if (!opc.forzar && previo && (previo.ok || previo.definitivo || previo.intentos >= MAX_INTENTOS_AUTO)) return previo;
  const intentos = (opc.forzar ? 0 : previo?.intentos ?? 0) + 1;
  const fin = async (ok: boolean, nota: string, definitivo = false): Promise<RegistroAuto> => {
    const reg: RegistroAuto = { at: new Date().toISOString(), ok, intentos, nota, ...(definitivo && !ok ? { definitivo: true } : {}) };
    await anotar(c.id, clave, reg);
    return reg;
  };

  const au = autonomiaDe(c, new Date().toISOString());
  if (c.demo) return fin(false, "Empresa de simulación: no se consulta SUNAT.", true);
  if (paso === "sire" ? !au.sire : !au.rh) return fin(false, `No pudo hacerlo solo. Falta: ${au.falta.join("; ")}.`, true);
  let solPass = "";
  try { solPass = descifrar(c.vigilancia!.claveEnc); } catch { return fin(false, "No se pudo leer la Clave SOL guardada: vuelve a activar la vigilancia del buzón.", true); }
  const solUser = c.vigilancia!.solUser;

  if (paso === "sire") {
    try {
      const r = await deps.sire({ ruc: c.ruc, periodo, solUser, solPass, clientId: c.credSire!.clientId, clientSecret: c.credSire!.clientSecret, real: true });
      if (!r.resumen) return fin(false, "SUNAT no devolvió el resumen del SIRE.");
      await setSireResumen(c.id, r.resumen);
      // Créditos del PDT 621 anterior: solo si nadie guardó a mano los datos de este periodo.
      let extra = "";
      const cr = creditosDe621((c.declaraciones ?? []).find((d) => d.periodo === periodoAnterior(periodo) && !d.noPresento));
      if (cr?.hay && !c.planeamiento?.[periodo]) {
        const act = await getCliente(c.id);
        if (act) {
          const p = armarProyeccion(act, periodo, new Date().toISOString().slice(0, 10));
          await setPlaneamiento(c.id, periodo, { ...p.entradas, saldoFavorIgv: cr.saldoFavorIgv, percepciones: cr.percepciones, retenciones: cr.retenciones, saldoFavorRenta: cr.saldoFavorRenta, at: new Date().toISOString() });
          extra = ` Aplicó los créditos del PDT 621 de ${mesDe(periodoAnterior(periodo))}: ${cr.detalle.join(" · ")}.`;
        }
      }
      return fin(true, `SIRE de ${mesDe(periodo)} extraído: ventas ${S(r.resumen.ventas.baseImponible)} (${r.resumen.ventas.comprobantes} cpe), compras ${S(r.resumen.compras.baseImponible)} (${r.resumen.compras.comprobantes} cpe).${extra}`);
    } catch (e) {
      const m = texto(e);
      return fin(false, `No se pudo extraer el SIRE: ${m}`, esRechazo(m));
    }
  }

  try {
    const r = await deps.honorarios({ ruc: c.ruc, solUser, solPass, desde: periodo, hasta: periodo });
    if (!r.ok) return fin(false, `No se pudieron extraer los recibos por honorarios: ${texto(r.error ?? "SUNAT no respondió")}`, r.loginError === true);
    const recibos = (r.recibos ?? []).slice(0, MAX_RH);
    await aSoles(recibos).catch(() => []);
    const guardar: ReciboGuardado[] = recibos.map((x) => ({
      fecha: String(x.fecha ?? ""), td: String(x.td ?? ""), nro: String(x.nro ?? ""), estado: String(x.estado ?? ""), nroDocEmisor: String(x.nroDocEmisor ?? ""),
      nombre: String(x.nombre ?? "").slice(0, 80), moneda: String(x.moneda ?? ""), rentaBruta: String(x.rentaBruta ?? ""), impRenta: String(x.impRenta ?? ""), pendiente: String(x.pendiente ?? ""),
      ...(x.rentaBrutaSoles != null ? { rentaBrutaSoles: x.rentaBrutaSoles } : {}),
    }));
    await patchKallpa(c.id, (k) => {
      const todo = { ...(k.rh ?? {}), [periodo]: { at: new Date().toISOString(), recibos: guardar } };
      k.rh = Object.fromEntries(Object.entries(todo).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 3));
    });
    return fin(true, recibos.length ? `${recibos.length} recibo(s) por honorarios de ${mesDe(periodo)} extraídos.` : `Sin recibos por honorarios en ${mesDe(periodo)}.`);
  } catch (e) {
    const m = texto(e);
    return fin(false, `No se pudieron extraer los recibos por honorarios: ${m}`, esRechazo(m));
  }
}

/** PLAME (.ps4 / .4ta) con los recibos que el agente guardó de ese periodo. null = no hay recibos válidos. */
export function plameGuardado(c: Cliente, periodo: string) {
  const g = c.kallpa?.rh?.[periodo];
  if (!g?.recibos.length) return null;
  const r = armarPlame(prepararPlame(g.recibos), c.ruc, periodo);
  return r.totales.lineas4ta ? r : null;
}

export interface SalidaFase {
  /** La fase terminó (bien, o ya no va a reintentar): se puede avisar. */
  final: boolean;
  /** No hay nada que avisar (p. ej. empresa sin planilla). */
  omitir?: boolean;
  titulo: string;
  texto: string;
  adjunto: AdjuntoAlerta | null;
  notas: string[];
}

const terminado = (r: RegistroAuto) => r.ok || r.definitivo === true || r.intentos >= MAX_INTENTOS_AUTO;

/** Planilla del mes que cerró: calculada con los trabajadores guardados, lista para validar. */
async function fasePlanilla(c: Cliente, periodo: string, hoy: string): Promise<SalidaFase> {
  const pl = c.planilla;
  if (!pl?.trabajadores?.length) return { final: true, omitir: true, titulo: "", texto: "", adjunto: null, notas: [] };
  const sug = tasasDelPeriodo(periodo);
  const tasas = pl.tasas?.[periodo] ?? sug.tasas;
  const r = calcularPlanilla(pl.trabajadores, tasas);
  const vence = estadoAfp(periodo, hoy);
  const vencePlame = /^\d{11}$/.test(c.ruc) ? vencimientoPeriodo(`${periodo.slice(0, 4)}-${periodo.slice(4)}`, grupoDeRuc(c.ruc)) : null;
  const base = `${c.ruc}-${periodo}`;
  const archivos: Record<string, Uint8Array> = {
    [`Planilla-${base}.xlsx`]: new Uint8Array(await excelPlanilla({
      razonSocial: c.razonSocial, ruc: c.ruc, periodo, tasas, resultado: r, vence, vencePlame,
      notaTasas: `${sug.nota}${tasasIguales(tasas, sug.tasas) ? "" : " (Con tasas corregidas a mano.)"}`,
    })),
  };
  if (r.afpnet.length) archivos[`AFPnet-${base}.xlsx`] = new Uint8Array(await excelAfpnet(r.afpnet));
  const variables = variablesDePlanilla(pl.trabajadores);
  const notas = [
    `${r.totales.trabajadores} trabajador(es) · neto a pagar ${S(r.totales.neto)} · costo total ${S(r.totales.costo)}.`,
    r.afpnet.length ? `AFP: ${r.afp.total.afiliados} afiliado(s), a pagar ${S(r.afp.total.total)}${vence ? ` (AFPnet vence el ${fechaCorta(vence.fecha)})` : ""}.` : "Sin afiliados a AFP.",
    `ONP ${S(r.onp.aporte)} · EsSalud ${S(r.essalud.aporte)}${vencePlame ? ` (PLAME vence el ${fechaCorta(vencePlame.fecha)})` : ""}.`,
    variables.length ? `Valida antes de pagar (vienen del mes anterior): ${variables.slice(0, 8).join("; ")}${variables.length > 8 ? ` y ${variables.length - 8} más` : ""}.` : "Sin días faltantes, horas extras ni otros ingresos registrados: valida que no haya novedades del mes.",
    ...(sug.verificadas || pl.tasas?.[periodo] ? [] : ["Las tasas de AFP de este periodo son referenciales: verifícalas en la SBS."]),
    ...(r.avisos.length ? [`${r.avisos.length} dato(s) por corregir antes de cargar en AFPnet.`] : []),
  ];
  return {
    final: true, titulo: `${c.razonSocial} · planilla de ${nombrePeriodo(periodo)} lista para validar`,
    texto: `${notas.join(" ")} Adjunto: planilla en Excel${r.afpnet.length ? " y archivo de carga de AFPnet" : ""}. Si algo cambia, corrígelo en Planilla y vuelve a descargar.`,
    adjunto: { nombre: `Planilla-${base}.zip`, pdf: Buffer.from(zipSync(archivos, { level: 6 })) }, notas,
  };
}

/** Ejecuta lo que toca de una fase y arma el aviso. `forzar` repite los pasos aunque ya estén hechos. */
export async function correrFase(c: Cliente, fase: FaseAuto, periodo: string, hoy: string, opc: { forzar?: boolean; deps?: Partial<DepsAuto> } = {}): Promise<SalidaFase> {
  if (fase === "planilla") return fasePlanilla(c, periodo, hoy);
  const regs: Partial<Record<PasoAuto, RegistroAuto>> = {};
  for (const paso of PASOS_DE_FASE[fase]) {
    const actual = (await getCliente(c.id)) ?? c; // el paso anterior pudo cambiar la empresa
    regs[paso] = await correrPaso(actual, paso, fase, periodo, opc);
  }
  const final = Object.values(regs).every((r) => terminado(r!));
  const cli = (await getCliente(c.id)) ?? c;
  const e = estadoKallpa(cli, periodo, hoy, armarProyeccion(cli, periodo, hoy));
  const notas = Object.values(regs).map((r) => r!.nota);
  const fallas = Object.values(regs).filter((r) => !r!.ok).map((r) => r!.nota);
  const base = `${c.ruc}-${periodo}`;

  if (fase === "proyeccion") {
    const a = textoAvisoKallpa("proyeccion", e);
    return {
      final, titulo: a.titulo, texto: `${a.texto}${fallas.length ? ` ⚠ ${fallas.join(" ")}` : ""}`, notas,
      adjunto: e.pdt.filas.length ? { nombre: `Proyeccion-${base}.xlsx`, pdf: await excelPdt621(e, hoy) } : null,
    };
  }
  // Cierre: borrador del PDT 621 + PLAME de honorarios, en un solo ZIP.
  const a = textoAvisoKallpa("pdt621", e);
  const archivos: Record<string, Uint8Array> = {};
  if (e.pdt.filas.length) archivos[`PDT621-borrador-${base}.xlsx`] = new Uint8Array(await excelPdt621(e, hoy));
  const plame = plameGuardado(cli, periodo);
  let rh = "";
  if (plame) {
    const f = archivosPlame(plame);
    archivos[plame.nombrePs4] = new Uint8Array(f.ps4); archivos[plame.nombre4ta] = new Uint8Array(f.cuarta); archivos["PLAME-LEEME.txt"] = new Uint8Array(Buffer.from(f.leeme, "utf8"));
    rh = ` Honorarios: ${plame.totales.lineas4ta} recibo(s) por ${S(plame.totales.monto)} listos para el PLAME (.ps4 y .4ta adjuntos)${plame.totales.excluidos ? `; ${plame.totales.excluidos} excluido(s) por anulado, revertido o pendiente de pago` : ""}.`;
  } else if (regs.rh?.ok) rh = ` ${regs.rh.nota}`;
  const n = Object.keys(archivos).length;
  return {
    final, titulo: a.titulo, texto: `${a.texto}${rh}${fallas.length ? ` ⚠ ${fallas.join(" ")}` : ""}`, notas,
    adjunto: n ? { nombre: `Cierre-${base}.zip`, pdf: Buffer.from(zipSync(archivos, { level: 6 })) } : null,
  };
}

const puedeRecibir = (u: Usuario) => Boolean(u.alertas?.telegramChatId) || u.alertas?.email !== false;

/** Tarea nocturna: corre las fases del día en cada empresa gestionada y avisa a su estudio. */
export async function ejecutarAgentesKallpa(hoy: string, opc: { deps?: Partial<DepsAuto> } = {}): Promise<{ avisos: number; errores: string[] }> {
  const out = { avisos: 0, errores: [] as string[] };
  const fases = fasesDeHoy(hoy);
  if (!fases.length) return out;
  for (const c of await listClientesKallpa()) {
    const dueno = c.ownerId ? await getUserById(c.ownerId) : null;
    if (!dueno || (dueno.estado && dueno.estado !== "aprobado")) continue;
    for (const { fase, periodo } of fases) {
      const clave = `kallpa|${fase}|${c.id}|${periodo}`;
      try {
        if (await alertaYaEnviada(clave)) continue;
        const s = await correrFase((await getCliente(c.id)) ?? c, fase, periodo, hoy, opc);
        if (s.omitir || !s.final || !puedeRecibir(dueno)) continue;
        const env = await enviarAlerta(dueno, { tipo: "cronograma", titulo: s.titulo, texto: s.texto, href: `/kallpagreenmanager?cliente=${c.id}&periodo=${periodo}` }, s.adjunto);
        if (env.telegram || env.email) { out.avisos++; await marcarAlertaEnviada(clave); }
        if (env.errores.length) out.errores.push(`Kallpa ${c.razonSocial}: ${env.errores.join(" · ")}`);
      } catch (e) { out.errores.push(`Kallpa ${c.razonSocial} (${fase}): ${texto(e)}`); }
    }
  }
  return out;
}
