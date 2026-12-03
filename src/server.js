'use strict';
// Koala Desk Monitor — Servidor local para celular Android (Moto G06)
// Corre independiente de VS Code y sincroniza estado con ~/.claude/koala/compartido.json

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const { crearCompartido, crearLider } = require('./koala-core/compartido');
const { crearConsumo, ventanaVigente, HORA } = require('./koala-core/consumo');
const anthropic = require('./koala-core/anthropic');
const { crearPomodoro } = require('./koala-core/pomodoro');
const { crearAlarmas } = require('./koala-core/alarmas');
const { crearRutina } = require('./koala-core/rutina');
const idioma = require('./koala-core/idioma');
const sistemaMod = require('./sistema');
const antigravityMod = require('./antigravity');
const controlesMod = require('./controles');
const notificacionesMod = require('./notificaciones');
const { crearPermisos } = require('./permisos');
const { crearVoz } = require('./voz');
const { crearGym } = require('./gym');

const PORT = Number(process.env.PORT || 4747);
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const CONFIG_LOCAL_PATH = path.join(__dirname, '..', 'config.json');

const DIR_CLAUDE = path.join(os.homedir(), '.claude');
const RUTA_ESTADO_CLAUDE = path.join(DIR_CLAUDE, 'koala-estado.json');
const RUTA_ESTADO_AGY = path.join(DIR_CLAUDE, 'koala-estado-antigravity.json');
const RUTA_USO = path.join(DIR_CLAUDE, 'koala-uso.json');
const DIR_PROYECTOS = path.join(DIR_CLAUDE, 'projects');
const RUTA_COMPARTIDO = path.join(DIR_CLAUDE, 'koala', 'compartido.json');
// Lecturas de este equipo compartidas con VS Code y Antigravity (no van a la nube). Quien consulta guarda el resultado
// con su hora (ts) y los demás lo toman mientras sea reciente: así nadie repite consultas. Igual que koala_monitor.
const CLAVES_LOCALES = ['koala.clima', 'koala.servicios', 'koala.musica'];
const reciente = (c, ms) => !!(c && c.ts && Date.now() - c.ts < ms);
const RUTA_LIDER = path.join(DIR_CLAUDE, 'koala', 'lider.json');
// Aprobar permisos de Claude Code desde el reloj (ver src/permisos.js y scripts/koala-permiso.py).
const permisos = crearPermisos({ dirKoala: path.join(DIR_CLAUDE, 'koala'), alCambiar: () => enviarEstado() });
// Gym en el reloj: rutina de hoy de KeepStrong (la llave se queda en el .env del repo gym, carpeta hermana).
const gym = crearGym({ dirGym: path.join(path.dirname(path.join(__dirname, '..')), 'gym') });
// Voz desde el reloj (preguntas, tareas e ideas para Claude) y «avisa» (ver src/voz.js y scripts/avisa.py).
const voz = crearVoz({
  repos: () => descubrirReposGit(),
  dirKoala: path.join(DIR_CLAUDE, 'koala'),
  // % libre de las ventanas de 5 h, para elegir agente en modo «auto».
  cuotas: () => {
    const c = resumenUso().cinco;
    const g = (antigravityData.modelos || []).find((m) => /gemini/i.test(m.grupo || m.nombre) && m.ventana === '5h');
    return {
      claude: c && typeof c.pct === 'number' ? 100 - c.pct : null,
      gemini: g && typeof g.restantePct === 'number' ? g.restantePct : null,
    };
  },
  alCambiar: () => enviarEstado(),
});
const TURNO_MAXIMO_MS = 15 * 60 * 1000;

const CLAVE_ESTADO = 'koala.estado';
const CLAVES_RUTINA = ['koala.dia', 'koala.logros', 'koala.contadores', 'koala.ultimoError'];
const CLAVES_COMPARTIDAS = [
  CLAVE_ESTADO, 'koala.pomodoro', 'koala.alarmas', 'koala.carruseles', 'koala.lugarClima',
  'koala.ajustes', 'koala.monitorAceptado', 'koala.usoApi', 'koala.antigravity', ...CLAVES_RUTINA,
];

// ---------- Configuración local persistente ----------
const CONFIG_DEFECTO = {
  idioma: 'es',
  avisarEnPorcentaje: 90,
  usoDesdeAnthropic: false,
  minutosEntreConsultas: 5,
  minutosEntreConsultasAgy: 5,
  aguaMlPorWh: 2,
  costoPlanMensualUSD: 0,
  temporada: 'auto',
  cumpleanos: '',
  'clima.ciudad': '',
  metaAgua: 8,
  minutosParaSiesta: 20,
  minutosParaTreparse: 120,
  minutosPausaActiva: 90,
  visitantes: true,
  sonidos: true,
  'pomodoro.minutosEnfoque': 25,
  'pomodoro.minutosDescanso': 5,
  'pomodoro.minutosDescansoLargo': 15,
  'pomodoro.antesDeDescansoLargo': 4,
  servicios: [],
};

let cfgLocal = { ...CONFIG_DEFECTO };
function cargarConfigLocal() {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_LOCAL_PATH, 'utf8'));
    cfgLocal = { ...CONFIG_DEFECTO, ...raw };
  } catch (e) { /* primera vez */ }
}
function guardarConfigLocal() {
  try { fs.writeFileSync(CONFIG_LOCAL_PATH, JSON.stringify(cfgLocal, null, 2)); } catch (e) { /* */ }
}
cargarConfigLocal();

let compartido = null;
const config = () => ({
  get: (k, d) => {
    const compAj = compartido ? (compartido.get('koala.ajustes') || {}) : {};
    if (k in cfgLocal && cfgLocal[k] !== CONFIG_DEFECTO[k]) return cfgLocal[k];
    if (k in compAj) return compAj[k];
    return k in cfgLocal ? cfgLocal[k] : d;
  },
});

idioma.configurarIdioma(config().get('idioma', 'es'), 'es');

// ---------- GlobalState en memoria + compartido.json ----------
const mem = new Map();
const globalStateBase = {
  get: (k, d) => (mem.has(k) ? mem.get(k) : d),
  update: async (k, v) => { if (v === undefined) mem.delete(k); else mem.set(k, v); },
  keys: () => [...mem.keys()],
  setKeysForSync() {},
};

const clientesSSE = new Set();
function emitir(payload) {
  const linea = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of clientesSSE) {
    try { res.write(linea); } catch (e) { clientesSSE.delete(res); }
  }
}
function animar(accion, datos) {
  emitir({ tipo: 'accion', accion, datos });
}
function notificar(texto) {
  emitir({ tipo: 'notificacion', texto, ts: Date.now() });
}

compartido = crearCompartido({
  ruta: RUTA_COMPARTIDO,
  globalState: globalStateBase,
  claves: CLAVES_COMPARTIDAS,
  locales: CLAVES_LOCALES,
  alCambiar(claves) {
    if (claves.includes(CLAVE_ESTADO)) recargarEstado();
    if (claves.includes('koala.pomodoro') && pomodoro) pomodoro.recargar();
    if (claves.includes('koala.alarmas') && alarmas) alarmas.recargar();
    if (claves.some((k) => CLAVES_RUTINA.includes(k)) && rutina) rutina.recargar();
    if (claves.includes('koala.lugarClima')) medirClima().then(enviarEstado);
    // El uso de Anthropic que consultó VS Code (o este servidor, si es el líder): una sola consulta para todos.
    if (claves.includes('koala.usoApi') && adoptarUsoApi(compartido.get('koala.usoApi'))) actualizarConsumo();
    enviarEstado();
  },
});

// En el servidor de escritorio nunca robamos liderazgo a VS Code si VS Code está abierto y enfocado,
// pero si VS Code está cerrado (>12 s sin latido) asumimos el liderazgo automáticamente.
const lider = crearLider({
  ruta: RUTA_LIDER,
  id: `desk-${process.pid}`,
  enfocado: () => false,
});

const contexto = { globalState: compartido };

// ---------- Estado del Koala ----------
const limitar = (v) => Math.max(0, Math.min(100, v));
let necesidades = { saciedad: 80, animo: 80, energia: 80 };
let durmiendo = false;
let ultimoTick = Date.now();
let claudeTrabajando = false;
let antigravityTrabajando = false;
let claudeNecesita = null;
let ultimoTsClaude = 0;
let ultimoTsAgy = 0;
let temporizadorClaude = null;
let temporizadorAgy = null;

const alguienTrabajando = () => claudeTrabajando || antigravityTrabajando;

let usoOficial = null;
let usoApi = null;
let estadoApi = { activo: false, error: null, ultima: null };
let proximaConsultaApi = 0;

let antigravityData = { estado: 'cargando', modelos: [], error: null, actualizado: null };
let proximaConsultaAgy = 0;

let sistema = null;
let mediaActual = null;
let notificacionesLista = [];
let notificacionesDisponibles = false;
const notifsVistas = new Set();
const notifsDescartadas = new Set();
let notifsInicializadas = false;
let servicios = [];
let serviciosCaidos = new Set();
let climaActual = null;
const inicioServidor = Date.now();

const consumo = crearConsumo({
  dirProyectos: DIR_PROYECTOS,
  oficial: () => oficial(),
  alActualizar: () => actualizarConsumo(),
});

function oficial() {
  // La status line solo sirve mientras es reciente: con más de 5 h su ventana de 5 h ya no dice nada de hoy
  // (antes se tomaba como «reiniciada», o sea Claude al 100 % libre). Igual que koala_monitor 1.13.2.
  const fresco = usoOficial && usoOficial.actualizado && Date.now() / 1000 - usoOficial.actualizado < 5 * 3600;
  const base = fresco ? usoOficial : {};
  if (usoApi && (!base.actualizado || usoApi.actualizado >= base.actualizado)) {
    return { ...base, five_hour: usoApi.five_hour, seven_day: usoApi.seven_day, actualizado: usoApi.actualizado, fuente: 'anthropic' };
  }
  return base.actualizado ? { ...base, fuente: 'statusline' } : base;
}

function cuotaDisponibleIA() {
  const valores = [];
  const vClaude = ventanaVigente(oficial().five_hour);
  if (vClaude) valores.push(vClaude.reiniciada ? 100 : limitar(100 - vClaude.pct));

  const modelosAgy = (antigravityData && Array.isArray(antigravityData.modelos)) ? antigravityData.modelos : [];
  const gem5h = modelosAgy.find((m) => m.ventana === '5h' && /gemini/i.test(m.grupo || m.nombre || ''));
  if (gem5h && gem5h.restantePct != null) {
    valores.push(limitar(gem5h.restantePct));
  } else if (modelosAgy.length) {
    const validos = modelosAgy.map((m) => m.restantePct).filter((v) => v != null);
    if (validos.length) valores.push(limitar(validos.reduce((a, b) => a + b, 0) / validos.length));
  }

  if (!valores.length) return null;
  return Math.round(valores.reduce((a, b) => a + b, 0) / valores.length);
}

function energiaDeSesion() {
  return cuotaDisponibleIA();
}

function sincronizarEnergiaYAnimo() {
  const disp = cuotaDisponibleIA();
  if (disp === null) return false;
  necesidades.energia = disp;
  // El ánimo acompaña la cuota disponible: contento cuando hay margen, baja cuando escasean los tokens.
  if (disp >= 65 && necesidades.animo < disp) {
    necesidades.animo = limitar(Math.round(necesidades.animo + (disp - necesidades.animo) * 0.35));
  } else if (disp <= 35 && necesidades.animo > disp) {
    const piso = Math.max(15, disp);
    necesidades.animo = limitar(Math.round(necesidades.animo - (necesidades.animo - piso) * 0.35));
  }
  return true;
}
function sincronizarEnergia() {
  return sincronizarEnergiaYAnimo();
}

function cargarEstado() {
  const g = contexto.globalState.get(CLAVE_ESTADO);
  if (g) {
    necesidades = Object.assign(necesidades, g.necesidades || {});
    durmiendo = !!g.durmiendo;
  }
  ultimoTick = Date.now();
}
function recargarEstado() {
  const g = contexto.globalState.get(CLAVE_ESTADO);
  if (!g) return;
  necesidades = Object.assign(necesidades, g.necesidades || {});
  durmiendo = !!g.durmiendo;
  ultimoTick = g.ts || Date.now();
}
function guardarEstado() {
  contexto.globalState.update(CLAVE_ESTADO, { necesidades, durmiendo, ts: Date.now() });
}

function tick() {
  if (!lider.esLider()) { enviarEstado(); return; }
  const ahora = Date.now();
  const horas = (ahora - ultimoTick) / HORA;
  ultimoTick = ahora;
  necesidades.saciedad = limitar(necesidades.saciedad - 10 * horas);
  const hambre = necesidades.saciedad < 30;
  necesidades.animo = limitar(necesidades.animo - (hambre ? 10 : 7) * horas);
  if (!sincronizarEnergia()) {
    if (durmiendo) necesidades.energia = limitar(necesidades.energia + 600 * horas);
    else necesidades.energia = limitar(necesidades.energia - (alguienTrabajando() ? 12 : 6) * horas);
  }
  const ligada = energiaDeSesion() !== null;
  const despierta = ligada
    ? necesidades.energia >= 60 || alguienTrabajando() || pomodoro.fase() === 'enfoque'
    : necesidades.energia >= 100 || (alguienTrabajando() && necesidades.energia >= 50);
  if (durmiendo && despierta) durmiendo = false;
  else if (!durmiendo && necesidades.energia < 22 && !alguienTrabajando() && !pomodoro.fase()) durmiendo = true;
  guardarEstado();
  enviarEstado();
}

// ---------- Pomodoro, Alarmas y Rutina ----------
function minutosDe(fase) {
  const c = config();
  if (fase === 'enfoque') return c.get('pomodoro.minutosEnfoque', 25);
  if (fase === 'descansoLargo') return c.get('pomodoro.minutosDescansoLargo', 15);
  return c.get('pomodoro.minutosDescanso', 5);
}

const pomodoro = crearPomodoro({
  contexto,
  minutos: minutosDe,
  antesDeLargo: () => config().get('pomodoro.antesDeDescansoLargo', 4),
  alCambiar: () => enviarEstado(),
  alTerminarEnfoque: (hoy, descanso) => {
    rutina.alPomodoro(hoy);
    necesidades.animo = limitar(necesidades.animo + 10);
    guardarEstado();
    animar('festejarPomodoro');
    notificar(`🧪 ¡Experimento terminado! Llevas ${hoy} hoy. Descansa ${descanso} min.`);
  },
  alTerminarDescanso: () => {
    notificar('☕ Se acabó el descanso. ¿Otro experimento?');
  },
});

const alarmas = crearAlarmas({
  contexto,
  alSonar: (a) => {
    animar('alarma', { hora: a.hora, mensaje: a.mensaje });
    notificar(`⏰ ${a.hora} — ${a.mensaje}`);
    enviarEstado();
  },
});

const rutina = crearRutina({
  contexto,
  animar,
  notificar,
  config,
});

// ---------- Lectura de Claude Code y Antigravity (independientes) ----------
function leerEstadoClaude() {
  let datos = null;
  try { datos = JSON.parse(fs.readFileSync(RUTA_ESTADO_CLAUDE, 'utf8')); } catch (e) { return; }
  // Ignorar si fue un espejo escrito por Antigravity (lo leemos directo de RUTA_ESTADO_AGY)
  if (datos.fuente === 'antigravity') return;

  const nuevo = datos.ts && datos.ts !== ultimoTsClaude;
  const primera = ultimoTsClaude === 0;
  ultimoTsClaude = datos.ts || ultimoTsClaude;
  const fresco = Date.now() - (datos.ts || 0) < TURNO_MAXIMO_MS;

  const necesita = datos.estado === 'necesita' && fresco ? { mensaje: datos.mensaje || '', ts: datos.ts, quien: 'Claude' } : null;
  if (necesita && nuevo && !primera) {
    animar('pedirAtencion', necesita);
    notificar(`🐨✋ Claude te necesita${necesita.mensaje ? ': ' + necesita.mensaje : ''}`);
  }
  if (!!necesita !== !!claudeNecesita) { claudeNecesita = necesita; enviarEstado(); }

  if (datos.estado === 'descanso' && nuevo && !primera && datos.duracion >= 45000) {
    const seg = Math.round(datos.duracion / 1000);
    const durTxt = seg >= 60 ? `${Math.floor(seg / 60)} min ${seg % 60} s` : `${seg} s`;
    animar('claudeListo', { duracion: datos.duracion, quien: 'Claude' });
    notificar(`🐨📜 Claude terminó (${durTxt})`);
  }

  clearTimeout(temporizadorClaude);
  const vigente = (datos.estado === 'trabajando' || datos.estado === 'necesita') && fresco;
  if (vigente) {
    temporizadorClaude = setTimeout(() => { claudeTrabajando = false; enviarEstado(); }, TURNO_MAXIMO_MS - (Date.now() - datos.ts));
  }
  if (vigente !== claudeTrabajando) { claudeTrabajando = vigente; enviarEstado(); }
}

function leerEstadoAntigravity() {
  let datos = null;
  try { datos = JSON.parse(fs.readFileSync(RUTA_ESTADO_AGY, 'utf8')); } catch (e) { return; }
  const nuevo = datos.ts && datos.ts !== ultimoTsAgy;
  const primera = ultimoTsAgy === 0;
  ultimoTsAgy = datos.ts || ultimoTsAgy;
  const fresco = Date.now() - (datos.ts || 0) < TURNO_MAXIMO_MS;

  if (datos.estado === 'descanso' && nuevo && !primera && datos.duracion >= 45000) {
    const seg = Math.round(datos.duracion / 1000);
    const durTxt = seg >= 60 ? `${Math.floor(seg / 60)} min ${seg % 60} s` : `${seg} s`;
    animar('claudeListo', { duracion: datos.duracion, quien: 'Antigravity' });
    notificar(`🐨📜 Antigravity terminó (${durTxt})`);
  }

  clearTimeout(temporizadorAgy);
  const vigente = (datos.estado === 'trabajando' || datos.estado === 'necesita') && fresco;
  if (vigente) {
    temporizadorAgy = setTimeout(() => { antigravityTrabajando = false; enviarEstado(); }, TURNO_MAXIMO_MS - (Date.now() - datos.ts));
  }
  if (vigente !== antigravityTrabajando) { antigravityTrabajando = vigente; enviarEstado(); }
}

function leerUsoOficial() {
  try { usoOficial = JSON.parse(fs.readFileSync(RUTA_USO, 'utf8')); } catch (e) { usoOficial = null; }
  actualizarConsumo();
}

function datosSesion() {
  const s = usoOficial && usoOficial.sesion;
  if (!s || !s.ts || Date.now() - s.ts * 1000 > 6 * HORA) return null;
  return { ...s, ts: s.ts * 1000 };
}

function resumenUso() {
  const of = oficial();
  return {
    cinco: ventanaVigente(of.five_hour),
    semana: ventanaVigente(of.seven_day),
    modelo: of.model || '',
    actualizado: of.actualizado ? of.actualizado * 1000 : null,
    local: consumo.usoLocal(),
    ritmo: consumo.calcularRitmo(ventanaVigente(of.five_hour)),
    sesion: datosSesion(),
    fuente: of.fuente || null,
    extras: usoApi && of.fuente === 'anthropic' ? usoApi.extras : [],
    api: estadoApi,
  };
}

function actualizarConsumo() {
  consumo.calcularUsoLocal();
  sincronizarEnergia();
  enviarEstado();
}

// Toma el uso de Anthropic que dejó quien consultó (VS Code o este servidor), si es más nuevo que el de aquí.
function adoptarUsoApi(c) {
  if (!c) return false;
  if (c.uso && (!usoApi || (c.uso.actualizado || 0) >= (usoApi.actualizado || 0))) usoApi = c.uso;
  estadoApi.error = c.error || null;
  estadoApi.ultima = c.ultima || estadoApi.ultima;
  return true;
}
// Solo el líder le pregunta a Anthropic (con VS Code abierto, lo hace VS Code) y comparte la respuesta en
// compartido.json: varias consultas con el mismo token hacen que Anthropic conteste 429. Igual que koala_monitor.
async function consultarAnthropic(forzar) {
  estadoApi.activo = !!config().get('usoDesdeAnthropic', false);
  if (!estadoApi.activo) return;
  // Si el dato compartido es viejo (la líder corre una versión anterior o dejó de consultar), pregunta esta misma.
  const c = contexto.globalState.get('koala.usoApi');
  const intervalo = Math.max(2, config().get('minutosEntreConsultas', 5)) * 60000;
  // Sin ningún dato todavía, primero se le da tiempo a la líder (al arrancar, todas las ventanas a la vez).
  const desde = c && c.ultima ? c.ultima : (Date.now() - process.uptime() * 1000);
  const viejo = Date.now() - desde > 2 * intervalo + 60000;
  if (!forzar && ((!lider.esLider() && !viejo) || Date.now() < proximaConsultaApi)) return;
  proximaConsultaApi = Date.now() + intervalo;
  const r = await anthropic.consultarUso(DIR_CLAUDE);
  if (r.uso) {
    usoApi = r.uso;
    estadoApi.error = null;
    estadoApi.ultima = Date.now();
  } else {
    estadoApi.error = r.error;
    if (r.esperarMin) proximaConsultaApi = Date.now() + r.esperarMin * 60000;
  }
  compartido.update('koala.usoApi', { uso: usoApi, error: estadoApi.error, ultima: estadoApi.ultima });
  actualizarConsumo();
}

// ---------- Consulta de Antigravity (CLI oficial `agy`) ----------
let consultandoAgy = false;
// El dato compartido usa el formato de koala_monitor ({ grupos: [{ nombre, modelos, limites: [{ ventana: '5h' |
// 'semana', restantePct, reinicio }] }] }); este panel usa una lista de «modelos». Se traduce en los dos sentidos.
const ESTADO_AGY = { sin_agy: 'no_instalado', no_instalado: 'sin_agy' };
function agyDesdeCompartido(c) {
  const modelos = [];
  for (const g of c.grupos || []) {
    const corto = String(g.nombre || 'Antigravity').replace(/\s+models$/i, '');
    const limites = (g.limites || []).slice().sort((a, b) => (a.ventana === '5h' ? -1 : b.ventana === '5h' ? 1 : 0));
    for (const l of limites) {
      const vent = l.ventana === '5h' ? '5 h' : l.ventana === 'semana' ? 'Semana' : l.nombre;
      modelos.push({ nombre: `${corto} · ${vent}`, grupo: g.nombre, ventana: l.ventana === 'semana' ? 'weekly' : l.ventana,
        restantePct: l.restantePct, usadoPct: 100 - l.restantePct, reinicio: l.reinicio, estado: null });
    }
  }
  return { estado: ESTADO_AGY[c.estado] || c.estado, plan: null, modelos, error: c.error || null, actualizado: c.actualizado };
}
function agyACompartido(d) {
  const grupos = [];
  for (const m of d.modelos || []) {
    const nombre = m.grupo || m.nombre;
    let g = grupos.find((x) => x.nombre === nombre);
    if (!g) grupos.push(g = { nombre, modelos: '', limites: [] });
    g.limites.push({ id: '', nombre: m.nombre, ventana: m.ventana === 'weekly' ? 'semana' : m.ventana === '5h' ? '5h' : String(m.ventana || ''),
      restantePct: m.restantePct, reinicio: typeof m.reinicio === 'number' ? m.reinicio : null });
  }
  return { estado: ESTADO_AGY[d.estado] || d.estado, grupos, error: d.error || null, actualizado: d.actualizado };
}
async function consultarAntigravity(forzar) {
  if (consultandoAgy) return;
  const intervalo = Math.max(2, config().get('minutosEntreConsultasAgy', 5)) * 60000;
  // Si VS Code la consultó hace poco, se usa su dato y no se vuelve a correr agy.
  const c = compartido.get('koala.antigravity');
  if (!forzar && c && c.actualizado && Date.now() - c.actualizado < intervalo + 60000) {
    antigravityData = agyDesdeCompartido(c);
    sincronizarEnergiaYAnimo();
    if (lider.esLider()) guardarEstado();
    enviarEstado();
    return;
  }
  if (!forzar && Date.now() < proximaConsultaAgy) return;
  consultandoAgy = true;
  proximaConsultaAgy = Date.now() + intervalo;
  try {
    antigravityData = await antigravityMod.consultarAntigravity();
    if (antigravityData.estado === 'ok') compartido.update('koala.antigravity', agyACompartido(antigravityData));
    sincronizarEnergiaYAnimo();
    if (lider.esLider()) guardarEstado(); // con VS Code abierto, la energía la guarda VS Code (si no, se pisan)
  } finally {
    consultandoAgy = false;
  }
  enviarEstado();
}

// ---------- Saciedad autosuficiente: el Koala come con cada commit ----------
const ultimoCommitRepo = new Map();
let commitsInicializados = false;

function descubrirReposGit() {
  const raiz = path.dirname(path.join(__dirname, '..'));
  const repos = [];
  try {
    for (const ent of fs.readdirSync(raiz, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
      const dir = path.join(raiz, ent.name);
      if (fs.existsSync(path.join(dir, '.git'))) repos.push({ nombre: ent.name, dir });
      if (repos.length >= 16) break;
    }
  } catch (e) { /* */ }
  return repos;
}

function leerHeadGit(dir) {
  return new Promise((resolver) => {
    execFile(
      'git',
      ['-C', dir, 'log', '-1', '--format=%H%x09%ct%x09%s'],
      { timeout: 3000, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) return resolver(null);
        const [hash, tsSec, ...msg] = stdout.trim().split('\t');
        if (!hash) return resolver(null);
        resolver({ hash, ts: Number(tsSec || 0) * 1000, mensaje: msg.join(' ').trim() });
      }
    );
  });
}

async function vigilarCommits() {
  const repos = descubrirReposGit();
  for (const r of repos) {
    const head = await leerHeadGit(r.dir);
    if (!head) continue;
    const previo = ultimoCommitRepo.get(r.dir);
    ultimoCommitRepo.set(r.dir, head.hash);
    // Commit nuevo y reciente (menos de 5 min): el koala come y festeja automáticamente
    if (commitsInicializados && previo && previo !== head.hash && (Date.now() - head.ts < 5 * 60000)) {
      if (!lider.esLider()) continue; // VS Code (líder) ya lo festejó y el estado llega por compartido.json
      necesidades.saciedad = limitar(necesidades.saciedad + 30);
      necesidades.animo = limitar(necesidades.animo + 10);
      if (durmiendo) durmiendo = false;
      rutina.alCommit();
      guardarEstado();
      animar('festejarCommit', { repo: r.nombre, mensaje: head.mensaje.slice(0, 60) });
      notificar(`🌿 Commit en ${r.nombre}: el koala comió y festejó`);
      enviarEstado();
    }
  }
  commitsInicializados = true;
}

// ---------- Sistema, Clima y Servicios ----------
async function medirSistema() {
  sistema = await sistemaMod.leerSistema();
  enviarEstado();
}

async function medirMedia() {
  // Si VS Code la leyó hace menos de 3.5 s, se usa esa; si no, se lee aquí y se comparte.
  const c = compartido.get('koala.musica');
  let m;
  if (reciente(c, 3500)) {
    const x = c.musica;
    m = x ? { titulo: x.titulo, artista: x.artista || '', album: x.album || '', estado: x.sonando ? 'Playing' : 'Paused', app: x.app || '' } : null;
  } else {
    m = await controlesMod.leerMediaActual();
    if (m === undefined) return;
    compartido.update('koala.musica', {
      musica: m ? { titulo: m.titulo, artista: m.artista, album: m.album, app: m.app, sonando: m.estado === 'Playing' } : null,
      ts: Date.now(),
    });
  }
  if (JSON.stringify(m) !== JSON.stringify(mediaActual)) {
    mediaActual = m;
    enviarEstado();
  }
}

function medirNotificaciones() {
  const r = notificacionesMod.leerNotificaciones(15);
  notificacionesDisponibles = !!r.disponible;
  const filtradas = (r.lista || []).filter((n) => !notifsDescartadas.has(n.id));

  if (notifsInicializadas) {
    for (const n of filtradas) {
      if (!notifsVistas.has(n.id)) {
        notifsVistas.add(n.id);
        const resumen = n.cuerpo ? `${n.titulo} — ${n.cuerpo}` : n.titulo;
        notificar(`${n.icono} ${n.app}: ${resumen.slice(0, 95)}`);
      }
    }
  } else {
    for (const n of filtradas) notifsVistas.add(n.id);
    notifsInicializadas = true;
  }

  if (JSON.stringify(filtradas) !== JSON.stringify(notificacionesLista)) {
    notificacionesLista = filtradas;
    enviarEstado();
  }
}

async function medirServicios() {
  const lista = config().get('servicios', []);
  const firma = JSON.stringify(lista.map((s) => s.url));
  // Si VS Code los revisó hace menos de 55 s, se toma su resultado (sus avisos ya salieron allá).
  const c = compartido.get('koala.servicios');
  if (reciente(c, 55000) && c.firma === firma) {
    servicios = c.lista;
    serviciosCaidos = new Set(servicios.filter((s) => !s.ok).map((s) => s.url));
    enviarEstado();
    return;
  }
  servicios = await sistemaMod.revisarServicios(lista);
  compartido.update('koala.servicios', { firma, lista: servicios, ts: Date.now() });
  const caidos = new Set(servicios.filter((s) => !s.ok).map((s) => s.url));
  for (const s of servicios) {
    if (!s.ok && !serviciosCaidos.has(s.url)) {
      notificar(`🚨 ${s.nombre} no responde (${s.detalle})`);
      animar('servicioCaido', { nombre: s.nombre, detalle: s.detalle });
    }
    if (s.ok && serviciosCaidos.has(s.url)) {
      notificar(`✅ ${s.nombre} volvió a responder`);
      animar('servicioVuelve', { nombre: s.nombre });
    }
  }
  serviciosCaidos = caidos;
  enviarEstado();
}

async function medirClima() {
  const ciudad = String(config().get('clima.ciudad', '') || '').trim();
  const elegido = contexto.globalState.get('koala.lugarClima');
  if (!ciudad && !elegido) { climaActual = null; return; }
  const c = compartido.get('koala.clima');
  if (reciente(c, 14 * 60000) && c.ciudad === ciudad && c.clima && !c.clima.error) { climaActual = c.clima; return; }
  climaActual = await sistemaMod.clima(elegido && (!ciudad || elegido.etiqueta === ciudad) ? elegido : ciudad);
  if (climaActual && !climaActual.error) compartido.update('koala.clima', { ciudad, clima: climaActual, ts: Date.now() });
}

// ---------- Temporada ----------
function temporada() {
  const t = config().get('temporada', 'auto');
  if (t !== 'auto') return t;
  const d = new Date();
  const mes = d.getMonth() + 1, dia = d.getDate();
  const diaDelAnio = Math.round((new Date(d.getFullYear(), mes - 1, dia) - new Date(d.getFullYear(), 0, 0)) / 86400000);
  const cumple = /^(\d{1,2})[/-](\d{1,2})$/.exec(String(config().get('cumpleanos', '')).trim());
  if (cumple && Number(cumple[1]) === dia && Number(cumple[2]) === mes) return 'cumple';
  if ((mes === 12 && dia === 31) || (mes === 1 && dia === 1)) return 'anionuevo';
  if (mes === 1 && dia === 6) return 'reyes';
  if (mes === 2 && dia === 2) return 'marmota';
  if (mes === 2 && dia === 14) return 'sanvalentin';
  if (mes === 3 && dia === 14) return 'pi';
  if (mes === 3 && (dia === 20 || dia === 21)) return 'primavera';
  if (mes === 4 && dia === 30) return 'nino';
  if (mes === 5 && dia === 10) return 'madres';
  if (diaDelAnio === 256) return 'programador';
  if (mes === 10 && dia === 12) return 'pluricultural';
  if ((mes === 10 && dia >= 28) || (mes === 11 && dia <= 2)) return 'muertos';
  if (mes === 12 || (mes === 1 && dia <= 6)) return 'navidad';
  if (mes === 9 && dia >= 13 && dia <= 16) return 'patrias';
  return 'ninguna';
}

function calcularAlertas(u) {
  const a = [];
  const umbral = config().get('avisarEnPorcentaje', 90);
  const max = Math.max(u.cinco && !u.cinco.reiniciada ? u.cinco.pct : 0, u.semana && !u.semana.reiniciada ? u.semana.pct : 0);
  if (max >= umbral) a.push({ nivel: 3, texto: `¡Claude Code al ${Math.round(max)} %!` });
  for (const m of antigravityData.modelos || []) {
    if (m.restantePct != null && m.restantePct <= 15) {
      a.push({ nivel: 3, texto: `Antigravity ${m.nombre}: solo ${m.restantePct} % restante` });
    }
  }
  for (const s of servicios) if (!s.ok) a.push({ nivel: 3, texto: `${s.nombre} no responde (${s.detalle})` });
  if (sistema) {
    if (sistema.gpu && sistema.gpu.temperatura >= 83) a.push({ nivel: 3, texto: `GPU a ${sistema.gpu.temperatura} °C` });
    if (sistema.memoria && sistema.memoria.pct >= 90) a.push({ nivel: 2, texto: `RAM al ${Math.round(sistema.memoria.pct)} %` });
  }
  return a.sort((x, y) => y.nivel - x.nivel);
}

function construirEstado() {
  const uso = resumenUso();
  return {
    tipo: 'estado',
    necesidades,
    durmiendo,
    trabajando: alguienTrabajando(),
    claude: claudeTrabajando,
    antigravityActivo: antigravityTrabajando,
    uso,
    antigravity: {
      estado: antigravityData.estado,
      plan: antigravityData.plan || null,
      modelos: antigravityData.modelos || [],
      error: antigravityData.error || null,
      actualizado: antigravityData.actualizado || null,
    },
    umbral: config().get('avisarEnPorcentaje', 90),
    energiaLigada: energiaDeSesion() !== null,
    pomodoro: pomodoro.estado(),
    hoy: consumo.resumenHoy(),
    sistema,
    media: mediaActual,
    musica: mediaActual && mediaActual.titulo
      ? { titulo: mediaActual.titulo, artista: mediaActual.artista || '', app: mediaActual.app || '', sonando: mediaActual.estado === 'Playing' }
      : null,
    notificaciones: { disponible: notificacionesDisponibles, lista: notificacionesLista },
    servicios,
    alertas: calcularAlertas(uso),
    costos: consumo.resumenCostos({
      aguaMlPorWh: config().get('aguaMlPorWh', 2),
      planUsd: config().get('costoPlanMensualUSD', 0),
    }),
    claudeNecesita,
    permiso: permisos.estado(),
    voz: voz.estado(),
    inactivoMin: alguienTrabajando() ? 0 : Math.floor((Date.now() - inicioServidor) / 60000),
    minutosSiesta: config().get('minutosParaSiesta', 20),
    minutosTreparse: config().get('minutosParaTreparse', 120),
    temporada: temporada(),
    clima: climaActual,
    rutina: rutina.estado(),
    alarmas: alarmas.lista(),
    sonidos: config().get('sonidos', true),
    visitantes: config().get('visitantes', true),
    lider: lider.esLider(),
  };
}

function enviarEstado() {
  avisarReloj();
  if (!clientesSSE.size) return;
  emitir(construirEstado());
}

// ---------- Canal en vivo ligero para el reloj (JJAS Tools, Wear OS) ----------
// /events manda el estado completo (~15 KB) en cada cambio, incluido el CPU cada 3 s: caro para un reloj.
// /events/reloj manda solo los campos que usa el reloj, redondeados, y solo cuando cambian; más un latido
// cada 25 s que mantiene viva la conexión y, con el token, le dice al hook de permisos que el reloj escucha.
const clientesReloj = new Set();
let ultimoReloj = '';

function estadoReloj() {
  const e = construirEstado();
  const r = (x) => Math.round(x || 0);
  const n = e.necesidades || {};
  return {
    necesidades: { saciedad: r(n.saciedad), animo: r(n.animo), energia: r(n.energia) },
    claude: e.claude,
    antigravityActivo: e.antigravityActivo,
    claudeNecesita: e.claudeNecesita,
    permiso: e.permiso,
    uso: { cinco: e.uso && e.uso.cinco, semana: e.uso && e.uso.semana, modelo: e.uso && e.uso.modelo },
    antigravity: { modelos: ((e.antigravity && e.antigravity.modelos) || []).filter((m) => /gemini/i.test(m.grupo || m.nombre)) },
    hoy: { tokens: Math.round(((e.hoy && e.hoy.tokens) || 0) / 10000) * 10000 }, // sin cambios por cada token
    rutina: { agua: e.rutina && e.rutina.agua, metaAgua: e.rutina && e.rutina.metaAgua },
    voz: e.voz,
    sistema: { host: e.sistema && e.sistema.host },
  };
}

function avisarReloj() {
  if (!clientesReloj.size) return;
  const txt = JSON.stringify(estadoReloj());
  if (txt === ultimoReloj) return;
  ultimoReloj = txt;
  for (const res of clientesReloj) res.write(`data: ${txt}\n\n`);
}

setInterval(() => {
  for (const res of clientesReloj) {
    res.write(': latido\n\n');
    if (res.relojConToken) permisos.visto();
  }
}, 25000);

// ---------- Acciones desde el celular ----------
const EFECTOS = { comer: ['saciedad', 35], jugar: ['animo', 25], mimar: ['animo', 10] };

async function manejarMensaje(msg) {
  if (!msg || typeof msg !== 'object') return { ok: true };
  if (msg.tipo === 'accion') {
    if (msg.accion === 'dormir') {
      durmiendo = !durmiendo;
      guardarEstado();
      enviarEstado();
    } else {
      if (durmiendo && msg.accion !== 'mimar') { durmiendo = false; guardarEstado(); }
      enviarEstado();
      animar(msg.accion);
    }
  } else if (msg.tipo === 'efecto') {
    const ef = EFECTOS[msg.accion];
    if (ef) {
      necesidades[ef[0]] = limitar(necesidades[ef[0]] + ef[1]);
      guardarEstado();
      enviarEstado();
    }
  } else if (msg.tipo === 'pomodoro') {
    if (msg.op === 'detener') pomodoro.detener();
    else pomodoro.alternar();
  } else if (msg.tipo === 'agua') {
    rutina.agua();
    enviarEstado();
  } else if (msg.tipo === 'visita') {
    rutina.alVisita();
  } else if (msg.tipo === 'crearAlarma') {
    try { alarmas.crear(msg); } catch (e) { return { ok: false, error: e.message }; }
    enviarEstado();
  } else if (msg.tipo === 'alternarAlarma') {
    alarmas.alternar(msg.id);
    enviarEstado();
  } else if (msg.tipo === 'borrarAlarma') {
    alarmas.borrar(msg.id);
    enviarEstado();
  } else if (msg.tipo === 'consultarApi') {
    consultarAnthropic(true);
  } else if (msg.tipo === 'activarApi') {
    cfgLocal.usoDesdeAnthropic = !cfgLocal.usoDesdeAnthropic;
    guardarConfigLocal();
    if (cfgLocal.usoDesdeAnthropic) consultarAnthropic(true);
    else { estadoApi.activo = false; enviarEstado(); }
  } else if (msg.tipo === 'consultarAntigravity') {
    consultarAntigravity(true);
  } else if (msg.tipo === 'media') {
    const r = await controlesMod.enviarTecla(msg.accion);
    setTimeout(medirMedia, 500);
    return r;
  } else if (msg.tipo === 'bloquear') {
    return controlesMod.bloquearPC();
  } else if (msg.tipo === 'limpiarNotifs') {
    for (const n of notificacionesLista) notifsDescartadas.add(n.id);
    notificacionesLista = [];
    enviarEstado();
  } else if (msg.tipo === 'descartarNotif' && msg.id) {
    notifsDescartadas.add(String(msg.id));
    notificacionesLista = notificacionesLista.filter((n) => n.id !== String(msg.id));
    enviarEstado();
  } else if (msg.tipo === 'setCiudad') {
    cfgLocal['clima.ciudad'] = String(msg.ciudad || '').trim();
    guardarConfigLocal();
    await medirClima();
    enviarEstado();
  } else if (msg.tipo === 'agregarServicio' && msg.url) {
    const lista = (config().get('servicios', []) || []).filter((s) => s.url !== msg.url);
    lista.push({ nombre: msg.nombre || msg.url, url: msg.url });
    cfgLocal.servicios = lista;
    guardarConfigLocal();
    await medirServicios();
  } else if (msg.tipo === 'quitarServicio' && msg.url) {
    cfgLocal.servicios = (config().get('servicios', []) || []).filter((s) => s.url !== msg.url);
    guardarConfigLocal();
    await medirServicios();
  }
  return { ok: true };
}

// ---------- Servidor HTTP + SSE ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function leerCuerpo(req) {
  return new Promise((resolver) => {
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { if (data.length < 64000) data += c; });
    req.on('end', () => {
      try { resolver(data ? JSON.parse(data) : {}); } catch (e) { resolver({}); }
    });
  });
}

// ---------- Seguridad (auditoría 2026-12-02) ----------
// Solo hablamos con quien nos llama por un nombre nuestro (bloquea DNS rebinding desde una web) y todo POST debe
// ser JSON (una web ajena no puede mandarlo sin preflight CORS, que no contestamos): adiós CSRF.
function hostPermitido(req) {
  const h = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const nombre = os.hostname().toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === nombre || h === `${nombre}.local` ||
    obtenerIpsLocales().includes(h);
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const ruta = urlObj.pathname;

  if ((ruta.startsWith('/api') || ruta.startsWith('/events')) && !hostPermitido(req)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('host');
    return;
  }
  if (req.method === 'POST' && !/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) {
    res.writeHead(415, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('json');
    return;
  }

  if (ruta === '/events/reloj') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.relojConToken = !!req.headers['x-koala-token'] && permisos.tokenValido(req);
    if (res.relojConToken) permisos.visto();
    const txt = JSON.stringify(estadoReloj());
    ultimoReloj = txt;
    res.write(`data: ${txt}\n\n`); // estado inicial al conectar
    clientesReloj.add(res);
    req.on('close', () => clientesReloj.delete(res));
    return;
  }

  if (ruta === '/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify(construirEstado())}\n\n`);
    clientesSSE.add(res);
    req.on('close', () => clientesSSE.delete(res));
    return;
  }

  if (ruta === '/api/state' && req.method === 'GET') {
    permisos.visita(req);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(construirEstado()));
    return;
  }

  if (ruta === '/api/antigravity/raw' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(antigravityData, null, 2));
    return;
  }

  // ---------- Voz desde el reloj (token) y avisos de la terminal (solo esta PC) ----------
  if (ruta === '/api/voz' && req.method === 'POST') {
    const out = permisos.tokenValido(req) ? voz.pedir(await leerCuerpo(req)) : { ok: false, error: 'token' };
    res.writeHead(out.error === 'token' ? 403 : 200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(out));
    return;
  }
  // ---------- Gym (reloj, con token) ----------
  if (ruta === '/api/gym/hoy' && req.method === 'GET') {
    let out;
    if (!permisos.tokenValido(req)) out = { ok: false, error: 'token' };
    else out = await gym.hoy(urlObj.searchParams.get('fresca') === '1').catch((e) => ({ ok: false, error: String(e.message || e) }));
    res.writeHead(out.error === 'token' ? 403 : 200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(out));
    return;
  }
  if (ruta === '/api/gym/sesion' && req.method === 'POST') {
    const out = permisos.tokenValido(req) ? gym.guardar(await leerCuerpo(req)) : { ok: false, error: 'token' };
    res.writeHead(out.error === 'token' ? 403 : 200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(out));
    return;
  }

  if (ruta === '/api/aviso' && req.method === 'POST') {
    const out = permisos.esLocal(req) ? voz.avisar(await leerCuerpo(req)) : { ok: false, error: 'solo_local' };
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(out));
    return;
  }

  // ---------- Permisos de Claude Code desde el reloj ----------
  if (ruta.startsWith('/api/permiso')) {
    let out;
    if (ruta === '/api/permiso/responder' && req.method === 'POST') {
      out = permisos.responder(req, await leerCuerpo(req));
    } else if (!permisos.esLocal(req)) {
      out = { ok: false, error: 'solo_local' }; // pedir, consultar y cancelar: solo el hook de esta PC
    } else if (ruta === '/api/permiso' && req.method === 'POST') {
      out = permisos.pedir(await leerCuerpo(req));
    } else if (ruta === '/api/permiso/cancelar' && req.method === 'POST') {
      out = permisos.cancelar(String((await leerCuerpo(req)).id || ''));
    } else if (req.method === 'GET') {
      out = permisos.consultar(ruta.slice('/api/permiso/'.length));
    } else {
      out = { ok: false };
    }
    res.writeHead(out.error === 'token' ? 403 : 200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(out));
    return;
  }

  if (ruta === '/api/action' && req.method === 'POST') {
    // Bloquear la PC, música, servicios, alarmas…: solo con el token (reloj o panel que ya lo tiene).
    if (!permisos.tokenValido(req)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'token' }));
      return;
    }
    const body = await leerCuerpo(req);
    const out = await manejarMensaje(body);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(out));
    return;
  }


  // Archivos estáticos en public/
  const archivo = ruta === '/' ? 'index.html' : ruta.replace(/^\/+/, '');
  const full = path.normalize(path.join(PUBLIC_DIR, archivo));
  if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(full).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
});

function obtenerIpsLocales() {
  const res = [];
  const ifaces = os.networkInterfaces();
  for (const lista of Object.values(ifaces)) {
    for (const i of lista || []) {
      if (i.family === 'IPv4' && !i.internal) res.push(i.address);
    }
  }
  return res;
}

// ---------- Arranque ----------
cargarEstado();
leerUsoOficial();
leerEstadoClaude();
leerEstadoAntigravity();
consumo.escanearTranscripciones();
medirSistema();
medirMedia();
medirNotificaciones();
medirClima().then(enviarEstado);
medirServicios();
adoptarUsoApi(compartido.get('koala.usoApi')); // el último dato de Anthropic, aunque este servidor no consulte
consultarAnthropic(false);
consultarAntigravity(true);
vigilarCommits();

fs.watchFile(RUTA_USO, { interval: 2000 }, leerUsoOficial);
fs.watchFile(RUTA_ESTADO_CLAUDE, { interval: 1000 }, leerEstadoClaude);
fs.watchFile(RUTA_ESTADO_AGY, { interval: 1000 }, leerEstadoAntigravity);

setInterval(tick, 60000);
setInterval(() => pomodoro.revisar(Date.now(), lider.esLider()), 1000);
setInterval(() => alarmas.revisar(new Date(), lider.esLider()), 15000);
setInterval(medirSistema, 3000);
setInterval(medirMedia, 4000);
setInterval(medirNotificaciones, 4000);
setInterval(vigilarCommits, 15000);
setInterval(() => { consumo.escanearTranscripciones(); }, 30000);
setInterval(medirServicios, 60000);
setInterval(() => medirClima().then(enviarEstado), 15 * 60000);
setInterval(() => consultarAnthropic(false), 60000);
setInterval(() => consultarAntigravity(false), 60000);

function imprimirDirecciones(titulo) {
  console.log(`\n${titulo}`);
  console.log(`   Local:   http://localhost:${PORT}`);
  console.log(`   Nombre:  http://${os.hostname()}.local:${PORT}`);
  for (const ip of obtenerIpsLocales()) {
    console.log(`   Celular: http://${ip}:${PORT}`);
  }
  console.log('\nAbre "Nombre" (no cambia al reiniciar) o "Celular" en Chrome de tu Moto G06 en horizontal.\n');
}

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    imprimirDirecciones(`🐨 Koala Desk Monitor ya estaba corriendo en segundo plano (puerto ${PORT})`);
    process.exit(0);
  }
  console.error('Error al iniciar Koala Desk Monitor:', err);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  imprimirDirecciones(`🐨 Koala Desk Monitor activo en puerto ${PORT}`);
});
