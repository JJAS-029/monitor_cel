'use strict';
// Aprobar permisos de Claude Code desde el reloj (JJAS Tools para Wear OS).
//
// Flujo: Claude Code va a pedir permiso → el hook PermissionRequest (scripts/koala-permiso.py) lo deja aquí con
// POST /api/permiso → el reloj lo ve en /api/state (campo `permiso`) → respondes en el reloj con
// POST /api/permiso/responder → el hook lo lee con GET /api/permiso/<id> y se lo devuelve a Claude.
//
// Seguridad:
// - El hook solo puede hablar desde esta misma computadora (localhost).
// - Responder exige el token de ~/.claude/koala/reloj-token (nunca va a compartido.json ni a GitHub).
//   Cinco intentos con token equivocado bloquean esa dirección 10 minutos.
// - Si el reloj no está escuchando (no ha pasado con su token en los últimos 45 s), el hook no espera nada y
//   Claude pregunta en la PC como siempre.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LETRAS = 'abcdefghjkmnpqrstuvwxyz23456789'; // sin 0/o, 1/l/i: fácil de escribir en el reloj
const RELOJ_ESCUCHA_MS = 45000;
const PENDIENTE_MAX_MS = 120000;
const FALLOS_MAX = 5;
const BLOQUEO_MS = 10 * 60000;

function esLocal(req) {
  const ip = (req.socket && req.socket.remoteAddress) || '';
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function crearPermisos({ dirKoala, alCambiar = () => {} }) {
  const RUTA_TOKEN = path.join(dirKoala, 'reloj-token');
  let pendiente = null; // { id, herramienta, resumen, proyecto, ts }
  const decisiones = new Map(); // id → 'allow' | 'deny'
  const fallos = new Map(); // ip → { n, hasta }
  let relojVisto = 0;

  function token() {
    try {
      const t = fs.readFileSync(RUTA_TOKEN, 'utf8').trim();
      if (t.length >= 8) return t;
    } catch (e) { /* todavía no existe */ }
    let t = '';
    for (const b of crypto.randomBytes(8)) t += LETRAS[b % LETRAS.length];
    fs.mkdirSync(dirKoala, { recursive: true });
    fs.writeFileSync(RUTA_TOKEN, t, { mode: 0o600 });
    return t;
  }
  const TOKEN = token();

  function iguales(a, b) {
    const x = Buffer.from(String(a || ''));
    const y = Buffer.from(String(b));
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  }

  /** true si la petición trae el token bueno; cuenta los fallos por dirección. */
  function tokenValido(req) {
    const ip = (req.socket && req.socket.remoteAddress) || '?';
    const f = fallos.get(ip);
    if (f && f.hasta > Date.now()) return false;
    const dado = req.headers['x-koala-token'];
    if (!dado) return false;
    if (iguales(dado, TOKEN)) { fallos.delete(ip); return true; }
    const n = (f ? f.n : 0) + 1;
    fallos.set(ip, { n, hasta: n >= FALLOS_MAX ? Date.now() + BLOQUEO_MS : 0 });
    return false;
  }

  /** Cada lectura de /api/state del reloj (con su token) cuenta como «estoy escuchando». */
  function visita(req) {
    if (req.headers['x-koala-token'] && tokenValido(req)) relojVisto = Date.now();
  }

  function limpiar() {
    if (pendiente && Date.now() - pendiente.ts > PENDIENTE_MAX_MS) { pendiente = null; alCambiar(); }
  }

  // ---------- Lo que llama el hook (solo localhost) ----------
  function pedir(body) {
    limpiar();
    if (Date.now() - relojVisto > RELOJ_ESCUCHA_MS) return { esperar: false };
    const id = crypto.randomBytes(6).toString('hex');
    pendiente = {
      id,
      herramienta: String(body.herramienta || '').slice(0, 60),
      resumen: String(body.resumen || '').slice(0, 300),
      proyecto: String(body.proyecto || '').slice(0, 60),
      ts: Date.now(),
    };
    alCambiar();
    return { esperar: true, id };
  }

  function consultar(id) {
    const decision = decisiones.get(id) || null;
    if (decision) decisiones.delete(id);
    return { decision };
  }

  function cancelar(id) {
    if (pendiente && pendiente.id === id) { pendiente = null; alCambiar(); }
    decisiones.delete(id);
    return { ok: true };
  }

  // ---------- Lo que llama el reloj (con token) ----------
  function responder(req, body) {
    if (!tokenValido(req)) return { ok: false, error: 'token' };
    const id = String(body.id || '');
    const decision = body.decision === 'allow' ? 'allow' : body.decision === 'deny' ? 'deny' : null;
    if (!pendiente || pendiente.id !== id || !decision) return { ok: false, error: 'sin_pendiente' };
    decisiones.set(id, decision);
    pendiente = null;
    relojVisto = Date.now();
    alCambiar();
    return { ok: true };
  }

  /** Lo que se publica en /api/state (sin el token, claro). */
  function estado() {
    limpiar();
    return pendiente ? { ...pendiente } : null;
  }

  /** El reloj sigue conectado al canal en vivo con su token: cuenta como «escuchando». */
  function visto() { relojVisto = Date.now(); }

  return { esLocal, visita, visto, tokenValido, pedir, consultar, cancelar, responder, estado, token: () => TOKEN };
}

module.exports = { crearPermisos, esLocal };
