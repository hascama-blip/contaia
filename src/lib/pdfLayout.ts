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
