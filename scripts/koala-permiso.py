#!/usr/bin/env python3
"""Hook PermissionRequest de Claude Code: aprobar o negar desde el reloj (JJAS Tools para Wear OS).

Claude Code lo llama justo cuando va a pedirte permiso. Si el reloj está escuchando (con «Avisarme» y su token),
deja la petición en Koala Desk Monitor (http://127.0.0.1:4747) y espera tu respuesta hasta ESPERA_S segundos.
- Respondiste en el reloj → le dice a Claude «allow» o «deny».
- No respondiste, el reloj no escucha o el servidor no está → no imprime nada y Claude pregunta en la PC como siempre.
Nunca bloquea más de ESPERA_S segundos ni rompe a Claude: cualquier error = flujo normal.

Instalar: copiar a ~/.claude/koala/koala-permiso.py y registrar en ~/.claude/settings.json:
  "PermissionRequest": [{"matcher": "", "hooks": [{"type": "command",
      "command": "python \"C:/Users/<usuario>/.claude/koala/koala-permiso.py\"", "timeout": 45}]}]
"""
import json
import os
import sys
import time
import urllib.request

URL = os.environ.get("KOALA_URL", "http://127.0.0.1:4747")
ESPERA_S = 30


def llamar(metodo, ruta, datos=None, espera=2):
    cuerpo = json.dumps(datos).encode() if datos is not None else None
    req = urllib.request.Request(URL + ruta, data=cuerpo, method=metodo,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=espera) as r:
        return json.loads(r.read() or b"{}")


def resumen(herramienta, entrada):
    """Lo que se ve en el reloj: el comando, el archivo o la dirección."""
    if herramienta == "Bash":
        return entrada.get("command", "")
    for clave in ("file_path", "notebook_path", "path", "url", "pattern", "query", "description"):
        if entrada.get(clave):
            return str(entrada[clave])
    return json.dumps(entrada, ensure_ascii=False)


def responder(decision):
    d = {"behavior": decision}
    if decision == "deny":
        d["message"] = "Denegado desde el reloj."
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": d}}))


def main():
    try:
        entrada = json.loads(sys.stdin.read() or "{}")
    except ValueError:
        return
    herramienta = entrada.get("tool_name", "")
    pedido = llamar("POST", "/api/permiso", {
        "herramienta": herramienta,
        "resumen": resumen(herramienta, entrada.get("tool_input") or {})[:300],
        "proyecto": os.path.basename(entrada.get("cwd") or ""),
    })
    if not pedido.get("esperar"):
        return  # el reloj no está escuchando: Claude pregunta en la PC
    pid = pedido["id"]
    fin = time.time() + ESPERA_S
    try:
        while time.time() < fin:
            time.sleep(0.5)
            decision = llamar("GET", "/api/permiso/" + pid).get("decision")
            if decision in ("allow", "deny"):
                responder(decision)
                return
    finally:
        try:
            llamar("POST", "/api/permiso/cancelar", {"id": pid})
        except Exception:
            pass


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass  # sin servidor o sin red: flujo normal
    sys.exit(0)
