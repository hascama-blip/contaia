import { bloqueoModulo } from "@/lib/acceso";
import { NextRequest, NextResponse } from "next/server";
import { zipSync } from "fflate";
import { requireUser, studioId } from "@/lib/auth";
import { listClientes } from "@/lib/db";
import type { ArchivoEntrada } from "@/lib/ingresosEntrada";
import { analizarCompras, leerEntradasCompras, sireMasAntiguoCompras } from "@/lib/comprasSireAnalisis";
import { excelCompras, excelResumenCompras } from "@/lib/comprasSireExcel";
import type { FilaCompra } from "@/lib/comprasSire";

export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_TOTAL = 95 * 1024 * 1024; // el middleware admite hasta 100 MB por pedido
const MAX_ARCHIVOS = 60;
const MAX_EN_PANTALLA = 300;        // el detalle completo va en el Excel
const slug = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "empresa";

// Registro de Compras contable (StarSoft) vs Detalle SIRE de compras.
// POST multipart: archivo = uno o varios Excel del Registro de Compras (una pestaña por mes o por empresa), los
// Excel / TXT del SIRE de compras (opcionales) o un ZIP con todo, de una o varias empresas.
//   · La empresa de cada hoja se reconoce por el RUC y la razón social de su encabezado.
//   · El SIRE de cada mes es el subido en este envío o, si falta, el guardado en Detalle SIRE del cliente con
//     ese RUC. NO consulta SUNAT.
// → por empresa: cuadro por mes, lo que falta registrar, lo que no figura en el SIRE y las diferencias.
//   El Excel (uno por empresa; ZIP si son varias) lleva el detalle completo.
export async function POST(req: NextRequest) {
  const _bloqueo = await bloqueoModulo("analisis-rtp"); if (_bloqueo) return _bloqueo;
  const user = await requireUser();
  const form = await req.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "No se recibieron los archivos (¿pesan más de 95 MB en total?). Súbelos por partes o en un ZIP." }, { status: 400 });
  const files = form.getAll("archivo").filter((f): f is File => f instanceof File && f.size > 0);
  if (!files.length) return NextResponse.json({ error: "Sube el Excel del Registro de Compras (o un ZIP con todo)." }, { status: 400 });
  if (files.length > MAX_ARCHIVOS) return NextResponse.json({ error: `Máximo ${MAX_ARCHIVOS} archivos por vez: júntalos en un ZIP.` }, { status: 400 });
  if (files.reduce((a, f) => a + f.size, 0) > MAX_TOTAL) return NextResponse.json({ error: "Los archivos superan 95 MB en total. Súbelos por partes." }, { status: 400 });

  try {
    const subidos: ArchivoEntrada[] = [];
    for (const f of files) subidos.push({ nombre: f.name, data: Buffer.from(await f.arrayBuffer()) });
    const ent = await leerEntradasCompras(subidos);
    if (!ent.registros.length) {
      return NextResponse.json({ error: "No se encontró ningún Registro de Compras (Excel con las columnas Comprob., RUC, Proveedor y Total).", avisos: ent.avisos.slice(0, 30) }, { status: 422 });
    }
    const clientes = await listClientes(studioId(user));
    const { empresas, avisos } = analizarCompras(ent, clientes);

    // Descarga: UN EXCEL POR EMPRESA; si son varias, van en un ZIP con el resumen (la pantalla también deja bajar
    // el de cada empresa por separado: lo saca de ese mismo ZIP).
    const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    const nombres: Record<string, string> = {};
    const vistos = new Set<string>();
    for (const e of empresas) { let n = `cruce-sire-compras-${slug(e.empresa)}${e.conc.anio ? `-${e.conc.anio}` : ""}`; while (vistos.has(n)) n += "-2"; vistos.add(n); nombres[e.clave] = `${n}.xlsx`; }
    let descarga: { nombre: string; tipo: string; b64: string };
    if (empresas.length === 1) {
      descarga = { nombre: nombres[empresas[0].clave], tipo: XLSX, b64: (await excelCompras(empresas[0])).toString("base64") };
    } else {
      const z: Record<string, Uint8Array> = { "00-RESUMEN.xlsx": new Uint8Array(await excelResumenCompras(empresas, avisos, nombres)) };
      for (const e of empresas) z[nombres[e.clave]] = new Uint8Array(await excelCompras(e));
      descarga = { nombre: `cruce-sire-compras-${empresas.length}-empresas.zip`, tipo: "application/zip", b64: Buffer.from(zipSync(z, { level: 6 })).toString("base64") };
    }

    const recorte = (filas: FilaCompra[], ...estados: FilaCompra["estado"][]) => { const l = filas.filter((f) => estados.includes(f.estado)); return { total: l.length, filas: l.slice(0, MAX_EN_PANTALLA) }; };
    return NextResponse.json({
      archivos: ent.archivos,
      avisos: avisos.slice(0, 60),
      descarga,
      empresas: empresas.map((e) => ({
        clave: e.clave, empresa: e.empresa, ruc: e.ruc, clienteId: e.clienteId ?? null, excel: nombres[e.clave], sireMasAntiguo: sireMasAntiguoCompras(e.conc), archivos: e.archivos.slice(0, 20), sireSubido: e.sireSubido, sireGuardado: e.sireGuardado,
        anio: e.conc.anio, resumen: e.conc.resumen, porMes: e.conc.porMes, anteriores: e.conc.anteriores, noEnSire: e.conc.noEnSire, avisos: e.conc.avisos.slice(0, 40),
        faltan: recorte(e.conc.filas, "falta-registrar"), soloContable: recorte(e.conc.filas, "solo-contable", "sin-sire"), diferencias: recorte(e.conc.filas, "dif-monto"), otroNumero: recorte(e.conc.filas, "num-distinto"),
      })),
    });
  } catch (e: any) {
    console.error("[analisis-compras/compras-sire]", e);
    return NextResponse.json({ error: "No se pudo analizar. Revisa que los Excel sean el Registro de Compras del sistema contable." }, { status: 500 });
  }
}
