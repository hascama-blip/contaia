import { bloqueoModulo } from "@/lib/acceso";
import { NextRequest, NextResponse } from "next/server";
import { zipSync } from "fflate";
import { requireUser, studioId } from "@/lib/auth";
import { listClientes } from "@/lib/db";
import { leerEntradasIngresos, type ArchivoEntrada } from "@/lib/ingresosEntrada";
import { analizarIngresos } from "@/lib/ingresosAnalisis";
import { excelIngresos, excelResumenIngresos, sireMasAntiguo } from "@/lib/ingresosExcel";
import type { FilaIngreso } from "@/lib/ingresosPdf";
import { desglosarDiferencias, recortarDesglose } from "@/lib/ingresosDesglose";

export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_TOTAL = 95 * 1024 * 1024; // el middleware admite hasta 100 MB por pedido
const MAX_ARCHIVOS = 60;
const MAX_EN_PANTALLA = 300;        // el detalle completo va en el Excel
const slug = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "empresa";

// Ingresos contables (reporte "Movimientos acumulado por cuentas", cuenta 70) vs Detalle SIRE de ventas.
// POST multipart: archivo = uno o varios PDF / Excel / TXT, o un ZIP con todo, de una o varias empresas.
//   · La empresa de cada archivo se reconoce por el nombre que trae en su encabezado (o por el RUC / razón
//     social del SIRE subido).
//   · El SIRE de cada mes es el subido en este envío o, si falta, el guardado en Detalle SIRE del cliente
//     con la misma razón social. NO consulta SUNAT.
// → por empresa: conciliación comprobante por comprobante y, al final, lo que FALTA REGISTRAR.
//   El detalle completo va en el Excel (un archivo por empresa; ZIP si son varias).
export async function POST(req: NextRequest) {
  const _bloqueo = await bloqueoModulo("analisis-rtp"); if (_bloqueo) return _bloqueo;
  const user = await requireUser();
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "No se recibieron los archivos (¿pesan más de 95 MB en total?). Súbelos por partes o en un ZIP." }, { status: 400 });
  const files = form.getAll("archivo").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) return NextResponse.json({ error: "Sube el PDF del reporte de movimientos por cuentas (o un ZIP con todo)." }, { status: 400 });
  if (files.length > MAX_ARCHIVOS) return NextResponse.json({ error: `Máximo ${MAX_ARCHIVOS} archivos por vez: júntalos en un ZIP.` }, { status: 400 });
  if (files.reduce((a, f) => a + f.size, 0) > MAX_TOTAL) return NextResponse.json({ error: "Los archivos superan 95 MB en total. Súbelos por partes." }, { status: 400 });

  try {
    const subidos: ArchivoEntrada[] = [];
    for (const f of files) subidos.push({ nombre: f.name, data: Buffer.from(await f.arrayBuffer()) });
    const ent = await leerEntradasIngresos(subidos);
    if (!ent.contables.length) {
      return NextResponse.json({ error: "No se encontró ningún reporte «Movimientos acumulado por cuentas» (PDF o Excel con las columnas Documento, Debe y Haber).", avisos: ent.avisos.slice(0, 30) }, { status: 422 });
    }
    const clientes = await listClientes(studioId(user));
    const { empresas, avisos } = analizarIngresos(ent, clientes);

    // Descarga: UN EXCEL POR EMPRESA; si son varias, van juntos en un ZIP con el resumen (la pantalla también
    // deja bajar el de cada empresa por separado: los saca de ese mismo ZIP).
    const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const nombres: Record<string, string> = {};
    const vistos = new Set<string>();
    for (const e of empresas) { let n = `${e.libro === "compras" ? "compras" : "ingresos"}-vs-sire-${slug(e.empresa)}${e.conc.anio ? `-${e.conc.anio}` : ""}`; while (vistos.has(n)) n += "-2"; vistos.add(n); nombres[e.clave] = `${n}.xlsx`; }
    let descarga: { nombre: string; tipo: string; b64: string };
    if (empresas.length === 1) {
      descarga = { nombre: nombres[empresas[0].clave], tipo: XLSX, b64: (await excelIngresos(empresas[0])).toString("base64") };
    } else {
      const z: Record<string, Uint8Array> = { "00-RESUMEN.xlsx": new Uint8Array(await excelResumenIngresos(empresas, avisos, nombres)) };
      for (const e of empresas) z[nombres[e.clave]] = new Uint8Array(await excelIngresos(e));
      descarga = { nombre: `contabilidad-vs-sire-${empresas.length}-informes.zip`, tipo: "application/zip", b64: Buffer.from(zipSync(z, { level: 6 })).toString("base64") };
    }

    const recorte = (filas: FilaIngreso[], estado: FilaIngreso["estado"]) => { const l = filas.filter((f) => f.estado === estado); return { total: l.length, filas: l.slice(0, MAX_EN_PANTALLA) }; };
    return NextResponse.json({
      archivos: ent.archivos,
      avisos: avisos.slice(0, 60),
      descarga,
      empresas: empresas.map((e) => ({
        clave: e.clave, libro: e.libro, otrosGrupos: e.conc.otrosGrupos, desglose: recortarDesglose(desglosarDiferencias(e.conc).filter((m) => m.items.length), 40), empresa: e.empresa, ruc: e.ruc, clienteId: e.clienteId ?? null, excel: nombres[e.clave], sireMasAntiguo: sireMasAntiguo(e.conc), archivos: e.archivos.slice(0, 20), sireSubido: e.sireSubido, sireGuardado: e.sireGuardado,
        titulo: e.conc.titulo, anio: e.conc.anio, cuentas: e.conc.cuentas, resumen: e.conc.resumen, porMes: e.conc.porMes, avisos: e.conc.avisos.slice(0, 40),
        diferencias: recorte(e.conc.filas, "dif-monto"), soloContable: recorte(e.conc.filas, "solo-contable"), faltan: recorte(e.conc.filas, "falta-registrar"), otroNumero: recorte(e.conc.filas, "num-distinto"),
        otros: e.conc.otros.length,
      })),
    });
  } catch (e: any) {
    console.error("[analisis-compras/ingresos]", e);
    return NextResponse.json({ error: e?.message ?? "No se pudieron leer los archivos." }, { status: 500 });
  }
}
