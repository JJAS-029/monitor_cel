# Koala Desk Monitor 🐨📱

Panel de escritorio independiente para celular Android (diseñado para **Moto G06** en horizontal con estética **Material 3 Expressive**: líneas senoidales animadas, formas orgánicas, grupos de botones conectados y física de resorte), basado en tu **Koala científico**.

| Vista principal (Cuotas IA + PC & GPU) | Música & Control + Pomodoro |
|---|---|
| ![Vista principal](docs/capturas/panel-ia-pc.png) | ![Música y Pomodoro](docs/capturas/panel-musica-pomodoro.png) |

## Qué incluye

- **Koala vivo y autosuficiente:**
  - **Energía y Ánimo ligados a tus cuotas de IA:** mientras más cuota disponible tengas en **Antigravity (Gemini)** y **Claude Code**, el Koala está más contento y activo; si escasean los tokens, su ánimo y energía bajan para avisarte.
  - **Saciedad automática con commits:** cada vez que haces un `git commit` en tus proyectos locales, el Koala come y festeja automáticamente para mantenerse vivo mientras programas.
  - **Reacciona en vivo a Antigravity y Claude Code:** rastrea ambos agentes por separado sin pisarse y te dice exactamente quién está trabajando o quién terminó.
  - Sincronizado con VS Code / Antigravity vía `~/.claude/koala/compartido.json` (sigue funcionando aunque cierres el editor para jugar).
- **Tarjeta unificada `✨ Cuotas IA`:** cuotas restantes y reinicio de **Antigravity** (Gemini 5 h / Semana, Argon, Claude & GPT) en azul/celeste y **Claude Code** (5 h, Semana, ritmo y API directa) en terracota.
- **Monitor de PC & GPU:** CPU, RAM, disco y **NVIDIA GPU** (`nvidia-smi`: uso %, temperatura °C y VRAM).
- **Música & Control Deck:** lee la canción actual en Windows (**GSMTC**: Spotify, YouTube, Chrome, VLC) con forma *Cookie* giratoria, onda senoidal viva, controles multimedia directos y volumen maestro vía **Core Audio (`IAudioEndpointVolume`)**.
- **Notificaciones en vivo (`🔔 Avisos`):** lee las notificaciones del navegador (Edge, Chrome, Firefox, Brave) y de Windows desde `wpndatabase.db` con `node:sqlite`, mostrando avisos emergentes y un historial filtrable.
- **Bloqueo rápido de PC (`🔒`):** botón con doble toque de seguridad junto al reloj para bloquear Windows al instante (`LockWorkStation`).
- **Carruseles deslizables** (hasta 4 paneles configurables), **Reloj**, **Clima**, **Pomodoro**, **Alarmas** y **☀️ Pantalla fija** (compatible incluso en HTTP local).

## Uso rápido

1. Inicia el servidor en tu PC:
   ```powershell
   npm start
   ```
2. En tu **Moto G06** (en la misma red Wi-Fi), abre Chrome y entra a la dirección `Nombre` (por ejemplo `http://iMaps.local:4747`, que no cambia aunque el router renueve la IP) o a `Celular` (`http://192.168.1.X:4747`).
3. Pon el celular en **horizontal**, toca el menú `⋮` de Chrome → **Agregar a pantalla principal** para abrirlo a pantalla completa como app.
4. *(Tip Moto G06)* Activa **Configuración → Batería → Protección contra sobrecarga** (limita la carga al 80 %).

## Inicio automático en Windows (sin ventana negra)

- **Activar inicio automático:** dale doble clic una sola vez a `instalar-inicio-windows.bat`. Crea un acceso directo en la carpeta `Startup` de Windows para que el servidor arranque solo y en segundo plano cada vez que prendas la PC (y lo inicia al momento).
- **Desactivar inicio automático:** dale doble clic a `quitar-inicio-windows.bat`.
- **Iniciar manualmente sin ventana:** doble clic a `iniciar-koala.vbs` (guarda los logs en `koala-desk.log`).
- **Iniciar manualmente con consola visible:** doble clic a `iniciar-koala.bat` (útil para ver la IP local o depurar).

## Activar hooks de trabajo para Antigravity (animación del Koala)

Para que el Koala saque su laptop, teclee mientras Antigravity trabaja y te avise cuando termine un turno largo, ejecuta una sola vez:

```powershell
node scripts/instalar-hooks-antigravity.js
```
*(O dale doble clic a `instalar-hooks-antigravity.bat`).* Registra el hook `koala-monitor` en `~/.gemini/config/hooks.json`.

## Activar cuotas de Antigravity (modelos restantes)

El panel consulta el CLI oficial de Antigravity (`agy -p /usage --output-format json`). Para activarlo en Windows:

```powershell
irm https://antigravity.google/cli/install.ps1 | iex
```

Después abre una terminal nueva, ejecuta `agy` una sola vez para iniciar sesión con tu cuenta de Google, y toca **↻** en la tarjeta de **Cuotas IA**.

> Puedes inspeccionar la respuesta cruda en `http://localhost:4747/api/antigravity/raw`.

## Aprobar permisos de Claude Code desde el reloj (Wear OS)

Con la app **JJAS Tools** del Galaxy Watch puedes responder «Permitir / Denegar» cuando Claude Code te pide permiso.

1. Copia `scripts/koala-permiso.py` a `~/.claude/koala/` y regístralo en `~/.claude/settings.json`:
   ```json
   "PermissionRequest": [{ "matcher": "", "hooks": [{ "type": "command",
     "command": "python \"C:/Users/<usuario>/.claude/koala/koala-permiso.py\"", "timeout": 45 }] }]
   ```
2. Al arrancar, el servidor crea un token de 8 letras en `~/.claude/koala/reloj-token` (no se sube a ningún lado).
   Escríbelo en el reloj: **Agentes → Token del reloj**.
3. En el reloj enciende **Avisarme**. Cuando Claude pida permiso, el reloj vibra con «Claude pide: Bash · npm test»
   y los botones **Permitir / Denegar**.

Cómo funciona y por qué es seguro:
- El hook deja la petición en `POST /api/permiso` (solo acepta llamadas de esta misma PC) y espera hasta 30 s.
- El reloj la ve en `/api/state` (campo `permiso`) y responde en `POST /api/permiso/responder` con el token en
  la cabecera `X-Koala-Token`. Cinco tokens equivocados bloquean esa dirección 10 minutos.
- Si el reloj no está escuchando (no ha leído el estado con su token en los últimos 45 s), el hook no espera nada.
  Si no respondes a tiempo, o el servidor no está, Claude te pregunta en la PC como siempre.

## Canal en vivo para el reloj (`/events/reloj`)

`/events` manda el estado completo (varios KB) en cada cambio, incluido el uso de CPU cada 3 s. Para el reloj hay un
canal ligero: `/events/reloj` (SSE) manda solo los campos que usa el reloj, redondeados (~0.5 KB), **solo cuando
cambian**, y un latido cada 25 s. Con el token del reloj (`X-Koala-Token`), el latido cuenta como «el reloj escucha»
para el hook de permisos. El reloj lo usa mientras un agente trabaja; el resto del tiempo consulta cada minuto.

## Voz desde el reloj y `avisa`

En el reloj (**Agentes → Voz**) puedes dictar o escribir:
- **Pregúntale a Claude**: corre `claude -p` en el repo elegido, solo con herramientas de lectura, y te contesta en
  máximo tres frases (notificación y pantalla).
- **Encárgale una tarea**: `claude -p` con las herramientas normales en el repo elegido. Lo que pida permiso te llega
  al reloj (ver arriba). Al terminar, te resume lo que hizo.
- **Anota una idea**: se agrega a `<repo>/docs/ideas.md` con fecha (sin commit).

**Agente** (en el reloj, «Agente: …»): **Auto** usa Claude, salvo que le quede 25 % o menos de su ventana de 5 h y
Gemini tenga más; **Claude** o **Gemini** fijos (Gemini corre con `agy -p` de Antigravity: modo `plan` para preguntas y
`accept-edits` para tareas). **Seguir** continúa la última conversación (`claude --resume` / `agy --conversation`) con
el mismo agente y repo.

Los repos son las carpetas con `.git` junto a este proyecto. Lo dictado viaja por stdin a `claude`, nunca dentro del
comando. Un trabajo a la vez; pide el mismo token del reloj.

**`avisa`**: vibra el reloj cuando termina un comando largo.
```powershell
python scripts/avisa.py npm test     # corre el comando y avisa ✅/❌ con su duración
python scripts/avisa.py              # solo «Listo» (para ponerlo al final de otra cosa)
```

## Si el celular no carga la página por Wi-Fi

Permite el puerto `4747` en PowerShell (como administrador):

```powershell
New-NetFirewallRule -DisplayName "Koala Desk Monitor" -Direction Inbound -Protocol TCP -LocalPort 4747 -Action Allow
```

---

## 🎙️ Escucha nuestros podcasts

Si te gustó este proyecto, pásate a escuchar nuestros podcasts sobre ciencia, inteligencia artificial y ciencia ficción:

- **[CiencIA](https://creators.spotify.com/pod/profile/jjas/)** — en Spotify for Creators
- **[CiencIAficción](https://creators.spotify.com/pod/profile/jjas1/)** — en Spotify for Creators
