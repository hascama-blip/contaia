import Link from "next/link";
import { redirect } from "next/navigation";
import { listClientes } from "@/lib/db";
import { requireUser, esSupremo, modulosDelEstudio, studioId } from "@/lib/auth";
import KallpaPanel from "@/components/KallpaPanel";

export const dynamic = "force-dynamic";
export const metadata = { title: "Kallpa Green Manager — Radar Tributario" };

export default async function Page({ searchParams }: { searchParams: Promise<{ cliente?: string; periodo?: string }> }) {
  const sp = await searchParams;
  const user = await requireUser();
  const mods = await modulosDelEstudio(user);
  if (!esSupremo(user) && !mods.has("kallpa")) redirect("/"); // supremo o cuentas con Kallpa habilitado
  const clientes = (await listClientes(studioId(user))).map((c) => ({ id: c.id, razonSocial: c.razonSocial, ruc: c.ruc, gestionada: c.kallpa?.activo === true }));

  return (
    <div className="space-y-4">
      <Link href="/" className="text-sm text-brand-600 hover:underline">← Menú</Link>
      <KallpaPanel
        clientes={clientes}
        inicialId={clientes.some((c) => c.id === sp.cliente) ? sp.cliente : undefined}
        inicialPeriodo={/^\d{6}$/.test(sp.periodo ?? "") ? sp.periodo : undefined}
      />
    </div>
  );
}
