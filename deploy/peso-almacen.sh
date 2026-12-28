#!/usr/bin/env bash
# Qué ocupa el almacén de Radar (solo tamaños y cantidades: no muestra ningún dato).
# Uso:  sudo /opt/radar/deploy/peso-almacen.sh        (opcional: la carpeta de datos, por defecto /var/data)
set -euo pipefail
DATOS="${1:-/var/data}"
echo "== Carpeta de datos: $DATOS"
du -sh "$DATOS"/store.json "$DATOS"/sire-detalle "$DATOS"/visor-capturas "$DATOS"/uploads "$DATOS"/backups "$DATOS"/accesos "$DATOS"/store-antes-de-separar-sire.json 2>/dev/null || true
echo
python3 - "$DATOS/store.json" <<'PY'
import json, sys
s = json.load(open(sys.argv[1], encoding="utf-8"))
t = lambda x: len(json.dumps(x, ensure_ascii=False, separators=(",", ":")))
tot = t(s)
print(f"== store.json por dentro: {tot/1048576:.2f} MB de datos")
for k, v in sorted(s.items(), key=lambda kv: -t(kv[1]))[:10]:
    n = f"{len(v):,} elementos" if isinstance(v, (list, dict)) else ""
    print(f"   {k:24s} {t(v)/1024:9.0f} KB {t(v)/tot*100:5.1f} %  {n}")
campos, con = {}, {}
for c in s.get("clientes", []):
    for k, v in c.items():
        campos[k] = campos.get(k, 0) + t(v)
        if v not in (None, [], {}, ""): con[k] = con.get(k, 0) + 1
print(f"== dentro de las {len(s.get('clientes', []))} empresas, por tipo de dato")
for k, v in sorted(campos.items(), key=lambda kv: -kv[1])[:12]:
    print(f"   {k:24s} {v/1024:9.0f} KB {v/tot*100:5.1f} %  en {con.get(k, 0)} empresas")
pesos = sorted((t(c) for c in s.get("clientes", [])), reverse=True)
if pesos: print(f"== la empresa más pesada ocupa {pesos[0]/1024:.0f} KB; la mediana, {pesos[len(pesos)//2]/1024:.1f} KB")
v = s.get("visor", {}) or {}
print(f"== capturas del Visor aún dentro del almacén: {len(v.get('capturas') or [])} · bitácora: {len(s.get('acciones') or [])} acciones · usuarios: {len(s.get('users') or [])}")
PY
