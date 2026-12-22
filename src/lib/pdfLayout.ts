// Texto de un PDF CONSERVANDO las columnas (`pdftotext -layout`, de poppler-utils: está en el
// Dockerfile). Los formularios de SUNAT (PDT 621, constancias, NPS) son tablas: con unpdf el texto
// sale en otro orden y la casilla queda lejos de su monto. Si poppler no está, devuelve "" y quien
// llama usa el texto de unpdf.
import { execFile } from "child_process";
import { promises as fs } from "fs";
import os from "os";
import path from "path";

export async function textoLayoutPdf(buf: Buffer, maxPaginas = 40): Promise<string> {
  let dir = "";
  try {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pdftxt-"));
    const pdf = path.join(dir, "in.pdf");
    await fs.writeFile(pdf, buf, { mode: 0o600 });
    return await new Promise<string>((ok) => {
      execFile("pdftotext", ["-layout", "-l", String(maxPaginas), "-enc", "UTF-8", pdf, "-"], { timeout: 30000, maxBuffer: 20 * 1024 * 1024 },
        (err, stdout) => ok(err ? "" : String(stdout ?? "")));
    });
  } catch { return ""; }
  finally { if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => null); }
}

/** Igual que `textoLayoutPdf` pero para reportes MUY largos (cientos o miles de páginas, p. ej. el mayor de la
 *  cuenta 70): escribe la salida a un archivo en vez de pasarla por memoria intermedia. "" si no hay poppler o falla. */
export async function textoLayoutPdfGrande(buf: Buffer, timeoutMs = 240000): Promise<string> {
  let dir = "";
  try {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pdftxt-"));
    const pdf = path.join(dir, "in.pdf"), txt = path.join(dir, "out.txt");
    await fs.writeFile(pdf, buf, { mode: 0o600 });
    const ok = await new Promise<boolean>((fin) => {
      execFile("pdftotext", ["-layout", "-enc", "UTF-8", pdf, txt], { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err) => fin(!err));
    });
    return ok ? await fs.readFile(txt, "utf-8") : "";
  } catch { return ""; }
  finally { if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => null); }
}

/** Una palabra del PDF con su caja en la página (puntos; origen arriba a la izquierda). */
export interface PalabraPdf { x0: number; y0: number; x1: number; y1: number; t: string }

const ENT: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'" };

/**
 * Palabras del PDF CON SU POSICIÓN, página por página (`pdftotext -bbox`). Sirve para los reportes en columnas donde
 * un texto recortado en pantalla sigue en el archivo y se monta sobre la columna vecina: con el texto en líneas el dato
 * queda revuelto; con la posición de cada palabra se sabe a qué columna pertenece. Se lee por flujo (un PDF de mil
 * páginas da ~60 MB de salida). No entrega nada si poppler no está o falla.
 */
export async function* paginasBBox(buf: Buffer, timeoutMs = 240000): AsyncGenerator<PalabraPdf[]> {
  let dir = "";
  try {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "pdfbbox-"));
    const pdf = path.join(dir, "in.pdf"), html = path.join(dir, "out.html");
    await fs.writeFile(pdf, buf, { mode: 0o600 });
    const ok = await new Promise<boolean>((fin) => {
      execFile("pdftotext", ["-bbox", "-enc", "UTF-8", pdf, html], { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err) => fin(!err));
    });
    if (!ok) return;
    const { createReadStream } = await import("fs");
    const { createInterface } = await import("readline");
    const rl = createInterface({ input: createReadStream(html, { encoding: "utf-8" }), crlfDelay: Infinity });
    const re = /<word xMin="([\d.-]+)" yMin="([\d.-]+)" xMax="([\d.-]+)" yMax="([\d.-]+)">([^<]*)<\/word>/;
    let pagina: PalabraPdf[] | null = null;
    for await (const l of rl) {
      if (l.includes("<page")) { pagina = []; continue; }
      if (l.includes("</page")) { if (pagina) yield pagina; pagina = null; continue; }
      if (!pagina) continue;
      const m = re.exec(l);
      if (m) pagina.push({ x0: Number(m[1]), y0: Number(m[2]), x1: Number(m[3]), y1: Number(m[4]), t: m[5].replace(/&(amp|lt|gt|quot|#39|apos);/g, (e) => ENT[e] ?? e) });
    }
  } finally { if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => null); }
}
