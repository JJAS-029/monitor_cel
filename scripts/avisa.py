#!/usr/bin/env python3
"""avisa: vibra el reloj (JJAS Tools para Wear OS) cuando termina un comando largo.

Uso:
  python avisa.py npm test            → corre el comando y avisa con ✅ o ❌ y cuánto tardó
  python avisa.py                     → solo avisa «Listo» (para ponerlo al final: `make && python avisa.py`)
  python avisa.py --texto "Deploy OK" → avisa con ese texto

Habla con Koala Desk Monitor en esta misma PC (http://127.0.0.1:4747/api/aviso). El reloj lo ve en su siguiente
lectura (con «Avisarme» encendido). Sale con el mismo código que el comando.
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

URL = os.environ.get("KOALA_URL", "http://127.0.0.1:4747")


def avisar(titulo, ok=True, detalle=""):
    datos = json.dumps({"titulo": titulo, "ok": ok, "detalle": detalle}).encode()
    req = urllib.request.Request(URL + "/api/aviso", data=datos, method="POST",
                                 headers={"Content-Type": "application/json"})
    try:
        urllib.request.urlopen(req, timeout=3).read()
    except Exception as e:  # sin servidor: no rompas el flujo de la terminal
        print(f"avisa: no pude avisar al reloj ({e})", file=sys.stderr)


def duracion(s):
    s = int(s)
    return f"{s} s" if s < 60 else f"{s // 60} min {s % 60:02d} s" if s < 3600 else f"{s // 3600} h {s % 3600 // 60:02d} min"


def main():
    args = sys.argv[1:]
    if not args:
        avisar("Listo")
        return 0
    if args[0] == "--texto":
        avisar(" ".join(args[1:]) or "Listo")
        return 0
    comando = " ".join(args)
    inicio = time.time()
    codigo = subprocess.call(args, shell=(os.name == "nt"))  # shell en Windows para npm.cmd, gradlew.bat…
    corto = comando if len(comando) <= 60 else comando[:57] + "…"
    avisar(corto, ok=(codigo == 0),
           detalle=f"{'Terminó' if codigo == 0 else f'Falló (código {codigo})'} en {duracion(time.time() - inicio)}")
    return codigo


if __name__ == "__main__":
    sys.exit(main())
