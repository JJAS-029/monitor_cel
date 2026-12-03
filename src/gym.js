'use strict';
// Gym en el reloj (JJAS Tools): la rutina de hoy de KeepStrong y las sesiones hechas en el reloj.
//
// - La llave de la API de KeepStrong NO se copia aquí: se lee del .env del repo gym (carpeta hermana) o de la
//   variable de entorno KEEPSTRONG_TOKEN. Nunca se manda al reloj ni se escribe en logs.
// - La API no deja guardar entrenamientos de fuerza: el reloj registra la sesión y muestra un resumen para copiarlo
//   a mano en la app; aquí además se guarda en gym/stats/reloj_sesiones.json (stats/ no se sube al repo).
// - Nombres en español: se toman de los comentarios de los .py del repo gym ("act_x" … # Press hombro máquina (8-12)),
//   así una rutina nueva (entrena_v4.py, etc.) también sale en español.

const fs = require('fs');
const path = require('path');
const https = require('https');

const BASE = 'https://lianlian.gzyunke.cn';
const SKILL_VERSION = '1.29.0';
const CACHE_MS = 10 * 60000;

function crearGym({ dirGym }) {
  let cache = null; // { ts, datos }

  function llave() {
    if (process.env.KEEPSTRONG_TOKEN) return process.env.KEEPSTRONG_TOKEN.trim();
    try {
      const m = fs.readFileSync(path.join(dirGym, '.env'), 'utf8').match(/^KEEPSTRONG_TOKEN=(.+)$/m);
      return m ? m[1].trim().replace(/^["']|["']$/g, '') : '';
    } catch (e) { return ''; }
  }

  /** actionId → nombre en español, de los comentarios de los .py del repo gym (los más nuevos ganan). */
  function nombres() {
    const out = {};
    let archivos = [];
    try {
      archivos = fs.readdirSync(dirGym).filter((f) => f.endsWith('.py'))
        .map((f) => ({ f, t: fs.statSync(path.join(dirGym, f)).mtimeMs })).sort((a, b) => a.t - b.t);
    } catch (e) { /* sin repo gym: nombres originales */ }
    for (const { f } of archivos) {
      try {
        for (const linea of fs.readFileSync(path.join(dirGym, f), 'utf8').split('\n')) {
          const id = linea.match(/"actionId":\s*"(act_[a-z0-9]+)"/i);
          const nom = linea.match(/#\s*([^#(\n]+?)\s*(\(|$)/);
          if (id && nom) out[id[1]] = nom[1].trim();
        }
      } catch (e) { /* */ }
    }
    return out;
  }

  function pedir(ruta) {
    return new Promise((resolver, rechazar) => {
      const k = llave();
      if (!k) return rechazar(new Error('sin_llave'));
      const req = https.get(BASE + ruta, {
        headers: {
          Authorization: `Bearer ${k}`,
          'X-KeepStrong-Skill-Version': SKILL_VERSION,
          'X-KeepStrong-Agent-Name': 'JJAS Tools',
          'X-Timezone-Offset': String(-new Date().getTimezoneOffset()), // minutos al este de UTC
        },
        timeout: 15000,
      }, (res) => {
        let d = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { if (d.length < 2_000_000) d += c; });
        res.on('end', () => {
          if (res.statusCode !== 200) return rechazar(new Error('http_' + res.statusCode));
          try { resolver(JSON.parse(d)); } catch (e) { rechazar(e); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', rechazar);
    });
  }

  /** La rutina de hoy, compacta para el reloj. */
  async function hoy(fresca) {
    if (!fresca && cache && Date.now() - cache.ts < CACHE_MS) return cache.datos;
    const r = await pedir('/api/v1/ai/training/running-plans');
    // Siempre la rutina más reciente: el plan en curso que empezó al último y tiene entrenamiento hoy.
    const planes = (r.list || []).slice().sort((a, b) => (b.startTs || b.createTs || 0) - (a.startTs || a.createTs || 0));
    const plan = planes.find((p) => p.today && (p.today.actions || []).length) || planes[0];
    const t = plan && plan.today;
    const es = nombres();
    const ejercicio = (a) => ({
      id: a.actionId,
      nombre: es[a.actionId] || a.name,
      original: a.name, // tal como aparece en KeepStrong
      descanso: Number(a.restSeconds) || 90,
      unidad: a.weightUnit || 'kg',
      series: (a.groups || []).map((g) => ({ kg: Number(g.weight) || 0, reps: Number(g.reps) || 0 })),
    });
    const datos = !t ? { ok: true, hay: false, semana: [] } : {
      ok: true,
      hay: (t.actions || []).length > 0,
      dia: t.dayStr,
      plan: plan.name || '',
      nombre: String((t.schedule && t.schedule.name) || '').trim(),
      ejercicios: (t.actions || []).map(ejercicio),
      semana: semana(plan, t, ejercicio),
      ciclo: (plan.initSchedules || []).length || 7, // días que dura el ciclo: el reloj lo repite si no se conecta
    };
    cache = { ts: Date.now(), datos };
    return datos;
  }

  /**
   * Hoy y los 6 días siguientes, para entrenar sin conexión. KeepStrong da el calendario del ciclo (schedules,
   * con initSchedules como el ciclo que se repite) y las plantillas (templateDict); hoy usa sus pesos de hoy.
   */
  function semana(plan, t, ejercicio) {
    const cal = plan.schedules || [];
    const ciclo = plan.initSchedules || [];
    const base = Number(t.scheduleIndex) || 0;
    const y = Number(String(t.dayStr).slice(0, 4)), m = Number(String(t.dayStr).slice(4, 6)) - 1, d0 = Number(String(t.dayStr).slice(6, 8));
    const out = [];
    // Un ciclo completo (mín. 7 días): con eso el reloj puede repetirlo sin conexión el tiempo que haga falta.
    for (let d = 0; d < Math.max(7, ciclo.length); d++) {
      const f = new Date(Date.UTC(y, m, d0 + d));
      const dia = f.toISOString().slice(0, 10).replace(/-/g, '');
      const i = base + d;
      const s = cal[i] || (ciclo.length ? ciclo[i % ciclo.length] : null);
      const acciones = d === 0 ? (t.actions || []) : (s && s.tmpid && (plan.templateDict || {})[s.tmpid]) || [];
      out.push({
        dia,
        nombre: String((s && s.name) || '').trim(),
        ejercicios: acciones.map(ejercicio),
      });
    }
    return out;
  }

  /** Guarda una sesión hecha en el reloj (lista acotada a las últimas 200). */
  function guardar(sesion) {
    if (!sesion || typeof sesion !== 'object' || !Array.isArray(sesion.ejercicios)) return { ok: false, error: 'sesion' };
    const ruta = path.join(dirGym, 'stats', 'reloj_sesiones.json');
    let lista = [];
    try { lista = JSON.parse(fs.readFileSync(ruta, 'utf8')); } catch (e) { /* nuevo */ }
    if (!Array.isArray(lista)) lista = [];
    const limpia = JSON.parse(JSON.stringify(sesion)).ejercicios.slice(0, 30);
    lista.push({
      dia: String(sesion.dia || '').slice(0, 8),
      nombre: String(sesion.nombre || '').slice(0, 80),
      inicio: Number(sesion.inicio) || 0,
      fin: Number(sesion.fin) || 0,
      ejercicios: limpia.map((e) => ({
        id: String(e.id || '').slice(0, 40),
        nombre: String(e.nombre || '').slice(0, 80),
        series: (Array.isArray(e.series) ? e.series : []).slice(0, 20)
          .map((s) => Object.assign({ kg: Number(s.kg) || 0, reps: Number(s.reps) || 0 },
            Number.isFinite(Number(s.lb)) && s.lb !== null && s.lb !== undefined ? { lb: Number(s.lb) } : {})), // lb: anotado en libras
      })),
    });
    try {
      fs.mkdirSync(path.dirname(ruta), { recursive: true });
      fs.writeFileSync(ruta, JSON.stringify(lista.slice(-200), null, 1));
      return { ok: true };
    } catch (e) { return { ok: false, error: 'disco' }; }
  }

  return { hoy, guardar };
}

module.exports = { crearGym };
