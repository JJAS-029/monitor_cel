'use strict';
// Voz desde el reloj (JJAS Tools para Wear OS): preguntarle a Claude, encargarle una tarea o anotar una idea.
// Y «avisa»: vibrar el reloj cuando termina un comando largo de la terminal.
//
// - pregunta: `claude -p` en el repo elegido, solo con herramientas de lectura (Read, Grep, Glob). Respuesta corta.
// - tarea:    `claude -p` en el repo elegido con las herramientas normales. Lo que necesite permiso pasa por el hook
//             PermissionRequest → te llega al reloj (Fase 2). Al terminar resume en dos frases.
// - idea:     se agrega a <repo>/docs/ideas.md (sin commit: lo revisas tú).
// El texto que dictas viaja por stdin, nunca dentro del comando: no hay forma de inyectar nada en la terminal.
// Solo hay un trabajo a la vez. El reloj lo pide con su token (ver permisos.js).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const LIMITE_MS = { pregunta: 3 * 60000, tarea: 20 * 60000 };
const PROMPT = {
  pregunta: 'Respondes a una pregunta dictada desde un reloj inteligente. Contesta en español, en máximo tres ' +
    'frases cortas, sin markdown, sin tablas y sin bloques de código. Si hace falta, revisa el código del repo.',
  tarea: 'Te encargan una tarea dictada desde un reloj inteligente. Hazla en este repo. Al terminar, tu último ' +
    'mensaje debe ser un resumen en español de máximo dos frases cortas, sin markdown, de lo que hiciste.',
};

function hoy() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function crearVoz({ repos, dirKoala, alCambiar = () => {} }) {
  // Las instrucciones van en archivos: con shell: true un argumento con espacios se partiría.
  const archivoPrompt = {};
  for (const modo of Object.keys(PROMPT)) {
    archivoPrompt[modo] = path.join(dirKoala, `voz-${modo}.txt`);
    try { fs.mkdirSync(dirKoala, { recursive: true }); fs.writeFileSync(archivoPrompt[modo], PROMPT[modo]); } catch (e) { /* */ }
  }

  let trabajo = null; // { id, modo, texto, repo, estado: 'trabajando'|'listo'|'error', respuesta, inicio, fin }
  let aviso = null; // { id, titulo, ok, detalle, ts }

  function nuevo(modo, texto, repo) {
    trabajo = {
      id: crypto.randomBytes(5).toString('hex'), modo, texto, repo,
      estado: 'trabajando', respuesta: '', inicio: Date.now(), fin: null,
    };
    alCambiar();
    return trabajo;
  }

  function terminar(estado, respuesta) {
    if (!trabajo) return;
    trabajo.estado = estado;
    trabajo.respuesta = String(respuesta || '').trim().slice(0, 1200);
    trabajo.fin = Date.now();
    alCambiar();
  }

  function correrClaude(t, dir) {
    const args = ['-p', '--output-format', 'json', '--append-system-prompt-file', `"${archivoPrompt[t.modo]}"`];
    if (t.modo === 'pregunta') args.push('--tools', 'Read,Grep,Glob');
    // shell: true para encontrar claude.cmd en Windows. Los argumentos son fijos; lo dictado va por stdin.
    const hijo = spawn('claude', args, { cwd: dir, shell: true, windowsHide: true });
    let salida = '';
    let errores = '';
    hijo.stdout.on('data', (c) => { if (salida.length < 200000) salida += c; });
    hijo.stderr.on('data', (c) => { if (errores.length < 4000) errores += c; });
    const reloj = setTimeout(() => { hijo.kill(); terminar('error', 'Tardó demasiado y lo detuve.'); },
      LIMITE_MS[t.modo]);
    hijo.on('error', (e) => { clearTimeout(reloj); terminar('error', 'No pude abrir Claude: ' + e.message); });
    hijo.on('close', (codigo) => {
      clearTimeout(reloj);
      if (!trabajo || trabajo.id !== t.id || trabajo.estado !== 'trabajando') return;
      try {
        const r = JSON.parse(salida);
        if (r.is_error) terminar('error', r.result || 'Claude no pudo terminar.');
        else terminar('listo', r.result || '(sin respuesta)');
      } catch (e) {
        terminar(codigo === 0 ? 'listo' : 'error', salida || errores || `Claude salió con código ${codigo}`);
      }
    });
    hijo.stdin.end(t.texto);
  }

  function anotarIdea(t, dir) {
    try {
      const docs = path.join(dir, 'docs');
      fs.mkdirSync(docs, { recursive: true });
      const ruta = path.join(docs, 'ideas.md');
      if (!fs.existsSync(ruta)) fs.writeFileSync(ruta, '# Ideas\n\nDictadas desde el reloj. Revísalas y muévelas al plan.\n\n');
      fs.appendFileSync(ruta, `- ${hoy()} · ${t.texto.replace(/\s+/g, ' ').trim()}\n`);
      terminar('listo', `Anotada en ${t.repo}/docs/ideas.md`);
    } catch (e) {
      terminar('error', 'No pude guardarla: ' + e.message);
    }
  }

  /** POST /api/voz (el servidor ya revisó el token). */
  function pedir(body) {
    const modo = ['pregunta', 'tarea', 'idea'].includes(body.modo) ? body.modo : null;
    const texto = String(body.texto || '').trim().slice(0, 2000);
    if (!modo || !texto) return { ok: false, error: 'falta_texto' };
    if (trabajo && trabajo.estado === 'trabajando') return { ok: false, error: 'ocupado' };
    const lista = repos();
    const r = lista.find((x) => x.nombre === body.repo) || lista.find((x) => x.nombre === 'tools') || lista[0];
    if (!r) return { ok: false, error: 'sin_repos' };
    const t = nuevo(modo, texto, r.nombre);
    if (modo === 'idea') anotarIdea(t, r.dir);
    else correrClaude(t, r.dir);
    return { ok: true, id: t.id };
  }

  /** POST /api/aviso (solo localhost): lo manda `avisa` al terminar un comando. */
  function avisar(body) {
    aviso = {
      id: crypto.randomBytes(5).toString('hex'),
      titulo: String(body.titulo || 'Listo').slice(0, 120),
      ok: body.ok !== false,
      detalle: String(body.detalle || '').slice(0, 200),
      ts: Date.now(),
    };
    alCambiar();
    return { ok: true };
  }

  function estado() {
    return { trabajo: trabajo ? { ...trabajo } : null, aviso, repos: repos().map((r) => r.nombre) };
  }

  return { pedir, avisar, estado };
}

module.exports = { crearVoz };
