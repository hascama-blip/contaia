import Link from "next/link";
import { redirect } from "next/navigation";
import { listClientes } from "@/lib/db";
import { requireUser, esSupremo, modulosDelEstudio, studioId } from "@/lib/auth";
import PlanillaPanel from "@/components/PlanillaPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Planilla · AFP / ONP — Radar Tributario" };

export default async function Page({ searchParams }: { searchParams: Promise<{ cliente?: string }> }) {
  const sp = await searchParams;
  const user = await requireUser();
  const mods = await modulosDelEstudio(user);
  if (!esSupremo(user) && !mods.has("planilla")) redirect("/"); // utilitario: supremo o habilitado
  const clientes = (await listClientes(studioId(user))).map((c) => ({ id: c.id, razonSocial: c.razonSocial, ruc: c.ruc }));

  return (
    <div className="space-y-4">
      <div>
        <Link href="/" className="text-sm text-brand-600 hover:underline">← Menú</Link>
        <h1 className="mt-1 text-2xl font-bold text-slate-800">Planilla · AFP / ONP y honorarios</h1>
        <p className="text-sm text-slate-500">
          Calcula los descuentos de planilla (<b>AFP, ONP y EsSalud</b>) y descarga el <b>archivo de carga masiva de AFPnet</b>. Con los
          recibos por honorarios arma los archivos <b>.ps4</b> y <b>.4ta</b> para importar en el <b>PDT PLAME</b>. Avisa cuándo vence cada declaración.
        </p>
      </div>
      <PlanillaPanel clientes={clientes} inicialId={clientes.some((c) => c.id === sp.cliente) ? sp.cliente : undefined} />
    </div>
  );
}
