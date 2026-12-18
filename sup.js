/* Torre Amani · Bitácora · Módulo de supervisión (PM y administrador)
   Cumplimiento por norma y equipo (año de 52 semanas, mes, semana), cierre de correctivos,
   servicios de proveedor y reportes imprimibles. Se carga antes del script principal. */
'use strict';

const VISTAS_SUP = ['cumpl', 'correc', 'serv', 'repo'];
const SUBVISTAS_SUP = ['cierre', 'servNuevo', 'doc'];
const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const MESES_L = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS_C = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const TIPOS_SERVICIO = ['Mantenimiento preventivo', 'Mantenimiento correctivo', 'Recarga', 'Prueba de presión', 'Calibración', 'Dictamen o certificación', 'Inspección', 'Otro'];

const SUP = {
  datos: null, rango: null, cargando: false, error: '',
  modo: 'anio', anio: null, mes: null, lunesSem: null, grupo: 'Todas',
  hall: null, filtroHall: 'Abiertos', serv: null,
  rep: { tipo: 'bitacora', reg: 'R-01', eq: '', grupo: 'Todas', desde: '', hasta: '' },
  doc: null
};

function esSupervisor() { return !!S.persona && (S.persona.rol === 'PM' || S.persona.rol === 'Admin'); }

/* ---------- Fechas ---------- */
const isoDe = ms => { const d = new Date(ms); return d.getUTCFullYear() + '-' + p2(d.getUTCMonth() + 1) + '-' + p2(d.getUTCDate()); };
const sumaDias = (iso, n) => isoDe(isoAUtc(iso) + n * 86400000);
const diaSem = iso => (new Date(isoAUtc(iso)).getUTCDay() + 6) % 7; // 0 = lunes
const lunesDe = iso => sumaDias(iso, -diaSem(iso));
function lunesSemana1(anio) { const e4 = anio + '-01-04'; return lunesDe(e4); }
function semanaISO(iso) {
  const jueves = sumaDias(iso, 3 - diaSem(iso));
  const anio = Number(jueves.slice(0, 4));
  return { anio, sem: Math.floor((isoAUtc(jueves) - isoAUtc(lunesSemana1(anio))) / (7 * 86400000)) + 1 };
}
const fmtF = iso => iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4) : '';
const fmtC = iso => iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : '';
function diasEntre(desde, hasta) { const out = []; for (let d = desde; d <= hasta; d = sumaDias(d, 1)) out.push(d); return out; }
function finDeMes(anio, mes) { return isoDe(Date.UTC(anio, mes + 1, 0)); }

/* ---------- Catálogos ---------- */
function equiposPorGrupo() {
  const grupos = (S.cfg.grupos || []).map(g => ({ nombre: g.nombre, norma: g.norma, eqs: [] }));
  (S.cfg.equipos || []).forEach(e => {
    let g = grupos.find(x => x.nombre === e.grupo);
    if (!g) { g = { nombre: e.grupo || 'Sin grupo', norma: e.norma, eqs: [] }; grupos.push(g); }
    g.eqs.push(e);
  });
  return grupos;
}
const equipoPorId = id => (S.cfg.equipos || []).find(e => e.id === id);
let _mapaPE = null;
function puntoEq() {
  if (_mapaPE && _mapaPE.cfg === S.cfg) return _mapaPE.m;
  const m = {}; S.cfg.puntos.forEach(p => { m[p.id] = p.eq || []; });
  _mapaPE = { cfg: S.cfg, m }; return m;
}
function eqsDeTarea(t) {
  const s = new Set(t.eqs || []);
  puntosDe(t.forms).forEach(p => (p.eq || []).forEach(e => s.add(e)));
  return [...s];
}
const tareasDeEquipo = eq => S.cfg.tareas.filter(t => eqsDeTarea(t).indexOf(eq) >= 0);

/* ---------- Datos del servidor ---------- */
async function consultar(obj) {
  const r = await pedir(S.api, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ accion: 'consulta', persona: S.persona.nombre, h: S.persona.h }, obj)) }, 60000);
  if (!r || !r.ok) throw new Error((r && r.error) || 'Sin respuesta');
  return r;
}
async function asegurarDatos(desde, hasta) {
  if (SUP.rango && SUP.rango.desde <= desde && SUP.rango.hasta >= hasta && SUP.datos) return SUP.datos;
  const d = SUP.rango ? (desde < SUP.rango.desde ? desde : SUP.rango.desde) : desde;
  const h = SUP.rango ? (hasta > SUP.rango.hasta ? hasta : SUP.rango.hasta) : hasta;
  const r = await consultar({ tipo: 'cumplimiento', desde: d, hasta: h });
  SUP.datos = r; SUP.rango = { desde: d, hasta: h };
  return r;
}
function indexar(datos) {
  if (datos._ix) return datos._ix;
  const E = {}, F = {};
  datos.ejec.forEach(x => { (E[x.f + '|' + x.t] = E[x.f + '|' + x.t] || []).push(x); });
  datos.fuera.forEach(x => { (F[x.e] = F[x.e] || new Set()).add(x.id); });
  datos._ix = { E, F };
  return datos._ix;
}

/* ---------- Motor de cumplimiento ----------
   Una actividad programada cuenta como cumplida solo si se realizó sin falla para ese equipo.
   Estados: ok, falla, no (no realizada o sin registro), pendiente (hoy sin registro), futuro. */
function estadoOcurrencia(ix, t, f, eq) {
  if (f < S.cfg.lunes1) return null;
  const hoy = hoyISO();
  if (f > hoy) return { st: 'futuro' };
  const lista = ix.E[f + '|' + t.id];
  if (!lista || !lista.length) return { st: f === hoy ? 'pendiente' : 'no' };
  let mejor = null;
  for (const x of lista) {
    if (x.r === 'No realizada') { if (!mejor) mejor = { st: 'no', x }; continue; }
    let falla;
    if (t.forms.length) {
      const set = ix.F[x.e];
      falla = !!set && [...set].some(id => eq ? (puntoEq()[id] || []).indexOf(eq) >= 0 : true);
    } else falla = x.r === 'Con falla';
    if (!falla) return { st: 'ok', x };
    mejor = { st: 'falla', x };
  }
  return mejor;
}
function vacioAcc() { return { ok: 0, falla: 0, no: 0, pend: 0, fut: 0, prog: 0, occ: [] }; }
function sumar(a, b) { ['ok', 'falla', 'no', 'pend', 'fut', 'prog'].forEach(k => { a[k] += b[k]; }); return a; }
function acumular(acc, st, occ) {
  acc.prog++;
  if (st === 'ok') acc.ok++; else if (st === 'falla') acc.falla++; else if (st === 'no') acc.no++;
  else if (st === 'pendiente') acc.pend++; else acc.fut++;
  if (occ) acc.occ.push(occ);
}
// Calcula por equipo y por "cubeta" (semana o día) en un rango de fechas.
function calcular(datos, desde, hasta, cubeta) {
  const ix = indexar(datos);
  const porEq = {};
  diasEntre(desde, hasta).forEach(f => {
    const k = cubeta(f);
    tareasDelDia(f, S.cfg.tareas, S.cfg.lunes1).forEach(t => {
      eqsDeTarea(t).forEach(eq => {
        const e = estadoOcurrencia(ix, t, f, eq);
        if (!e) return;
        const pe = porEq[eq] = porEq[eq] || { total: vacioAcc(), k: {} };
        const c = pe.k[k] = pe.k[k] || vacioAcc();
        const occ = { f, t, st: e.st, x: e.x };
        acumular(c, e.st, occ); acumular(pe.total, e.st, null);
      });
    });
  });
  return porEq;
}
function pct(a) { const n = a.ok + a.falla + a.no; return n ? Math.round(a.ok * 100 / n) : null; }
function claseCelda(a) {
  if (!a || !a.prog) return 'c-vacia';
  const n = a.ok + a.falla + a.no;
  if (!n) return 'c-fut';
  if (a.ok === n) return 'c-ok';
  if (a.ok === 0) return 'c-mal';
  return 'c-par';
}
function textoCelda(a, etiqueta) {
  if (!a || !a.prog) return etiqueta + ': sin actividades programadas';
  const n = a.ok + a.falla + a.no;
  let t = etiqueta + ': ' + a.ok + ' de ' + n + ' cumplidas';
  if (a.falla) t += ', ' + a.falla + ' con falla';
  if (a.no) t += ', ' + a.no + ' sin realizar';
  if (a.pend) t += ', ' + a.pend + ' pendientes hoy';
  if (a.fut) t += ', ' + a.fut + ' por venir';
  return t;
}
const ETQ_ST = { ok: '✓ Cumplida', falla: '⚠ Con falla', no: '✗ Sin realizar', pendiente: '· Pendiente hoy', futuro: 'Programada' };

/* ---------- Encabezado con navegación ---------- */
function navSup() {
  const items = [['hoy', 'Hoy'], ['cumpl', 'Cumplimiento'], ['correc', 'Correctivos'], ['serv', 'Servicios'], ['repo', 'Reportes']];
  return '<nav class="navsup">' + items.map(i => '<button class="' + (S.vista === i[0] ? 'on' : '') + '" data-a="ir" data-v="' + i[0] + '">' + i[1] + '</button>').join('') + '</nav>';
}
function cuerpoAncho(si) { document.body.classList.toggle('ancho', !!si); }

/* ---------- Vista: Cumplimiento ---------- */
function vistaCumpl() {
  cuerpoAncho(true);
  header(S.cfg.condominio + ' · Cumplimiento', S.persona.nombre, '<button class="linkbtn" data-a="salir">Salir</button>');
  pie('');
  const hoy = hoyISO();
  if (!SUP.anio) SUP.anio = semanaISO(hoy).anio;
  if (SUP.mes === null) SUP.mes = Number(hoy.slice(5, 7)) - 1;
  if (!SUP.lunesSem) SUP.lunesSem = lunesDe(hoy);
  let desde, hasta, titulo;
  if (SUP.modo === 'anio') { desde = lunesSemana1(SUP.anio); hasta = sumaDias(desde, 52 * 7 - 1); titulo = 'Año ' + SUP.anio + ' · 52 semanas'; }
  else if (SUP.modo === 'mes') { desde = SUP.anio + '-' + p2(SUP.mes + 1) + '-01'; hasta = finDeMes(SUP.anio, SUP.mes); titulo = MESES_L[SUP.mes] + ' ' + SUP.anio; }
  else { desde = SUP.lunesSem; hasta = sumaDias(desde, 6); const s = semanaISO(desde); titulo = 'Semana ' + s.sem + ' · ' + fmtC(desde) + ' al ' + fmtC(hasta); }
  const grupos = equiposPorGrupo();
  const anios = []; const a0 = Number(S.cfg.lunes1.slice(0, 4)) - 1; for (let a = Math.min(a0, SUP.anio); a <= Math.max(semanaISO(hoy).anio + 1, SUP.anio); a++) anios.push(a);
  let html = '<div class="ctlsup no-print">' +
    '<div class="seg3">' + [['anio', 'Año'], ['mes', 'Mes'], ['semana', 'Semana']].map(m => '<button class="' + (SUP.modo === m[0] ? 'on' : '') + '" data-a="modo" data-m="' + m[0] + '">' + m[1] + '</button>').join('') + '</div>' +
    '<div class="navper"><button class="seg" data-a="per" data-d="-1">◀</button><b>' + esc(titulo) + '</b><button class="seg" data-a="per" data-d="1">▶</button></div>' +
    '<select data-sup="grupo"><option value="Todas">Todas las normas</option>' + grupos.map(g => '<option' + (SUP.grupo === g.nombre ? ' selected' : '') + '>' + esc(g.nombre) + '</option>').join('') + '</select>' +
    (SUP.modo === 'anio' ? '<select data-sup="anio">' + anios.map(a => '<option' + (a === SUP.anio ? ' selected' : '') + '>' + a + '</option>').join('') + '</select>' : '') +
    '<button class="seg" data-a="recargar" title="Volver a descargar">⟳</button></div>';
  html += '<div class="leyenda"><span class="c c-ok"></span>Cumplida sin falla <span class="c c-par"></span>Parcial <span class="c c-mal"></span>Con falla o sin realizar <span class="c c-fut"></span>Por venir <span class="c c-vacia"></span>Sin actividades</div>';
  app.innerHTML = html + '<div id="cumplCuerpo"><div class="vacio">Cargando cumplimiento…</div></div>';
  asegurarDatos(desde, hasta).then(datos => {
    if (S.vista !== 'cumpl') return;
    $('#cumplCuerpo').innerHTML = SUP.modo === 'semana' ? htmlSemana(datos, desde, hasta, grupos) : htmlRejilla(datos, desde, hasta, grupos, SUP.modo, true);
    // Lleva la vista a la semana o el día actual (en celular el año no cabe completo).
    const rej = document.querySelector('#cumplCuerpo .rejilla'), th = rej && rej.querySelector('th.hoycol');
    if (rej && th) rej.scrollLeft = Math.max(0, th.offsetLeft - rej.clientWidth * 0.7);
  }).catch(e => {
    if (S.vista !== 'cumpl') return;
    $('#cumplCuerpo').innerHTML = '<div class="aviso r">No se pudo descargar el cumplimiento (' + esc(e.message) + '). Necesitas señal.</div>';
  });
}

function columnas(desde, hasta, modo) {
  if (modo === 'anio') {
    const cols = [];
    for (let i = 0; i < 52; i++) { const l = sumaDias(desde, i * 7); cols.push({ k: 'S' + (i + 1), label: String(i + 1), mes: Number(sumaDias(l, 3).slice(5, 7)) - 1, lunes: l }); }
    return { cols, cubeta: f => 'S' + (Math.floor((isoAUtc(f) - isoAUtc(desde)) / (7 * 86400000)) + 1) };
  }
  if (modo === 'periodo') {
    const cols = []; let l = lunesDe(desde);
    while (l <= hasta) { const s = semanaISO(l); cols.push({ k: l, label: String(s.sem), mes: Number(sumaDias(l, 3).slice(5, 7)) - 1, lunes: l }); l = sumaDias(l, 7); }
    return { cols, cubeta: f => lunesDe(f) };
  }
  return { cols: diasEntre(desde, hasta).map(f => ({ k: f, label: String(Number(f.slice(8))), dia: DIAS_C[diaSem(f)].charAt(0) })), cubeta: f => f };
}

function htmlRejilla(datos, desde, hasta, grupos, modo, interactiva, soloGrupo) {
  const { cols, cubeta } = columnas(desde, hasta, modo);
  const calc = calcular(datos, desde, hasta, cubeta);
  const gs = grupos.filter(g => (soloGrupo || SUP.grupo) === 'Todas' || g.nombre === (soloGrupo || SUP.grupo));
  let cab1 = '', cab2 = '';
  if (modo === 'anio' || modo === 'periodo') {
    let prev = -1, span = 0, celdas = [];
    cols.forEach((c, i) => { if (c.mes !== prev) { if (span) celdas.push([prev, span]); prev = c.mes; span = 1; } else span++; if (i === cols.length - 1) celdas.push([prev, span]); });
    cab1 = '<tr><th class="eqcol"></th><th class="pc"></th>' + celdas.map(c => '<th colspan="' + c[1] + '" class="mescab">' + MESES[c[0]] + '</th>').join('') + '</tr>';
    const hoy = hoyISO();
    cab2 = '<tr><th class="eqcol">Equipo</th><th class="pc">%</th>' + cols.map(c => '<th class="sc' + (c.lunes <= hoy && hoy <= sumaDias(c.lunes, 6) ? ' hoycol' : '') + '">' + c.label + '</th>').join('') + '</tr>';
  } else {
    cab2 = '<tr><th class="eqcol">Equipo</th><th class="pc">%</th>' + cols.map(c => '<th class="sc' + (c.k === hoyISO() ? ' hoycol' : '') + '">' + c.dia + '<br>' + c.label + '</th>').join('') + '</tr>';
  }
  const resumen = [];
  let filas = '';
  gs.forEach(g => {
    const totG = vacioAcc(); const porK = {};
    g.eqs.forEach(e => { const pe = calc[e.id]; if (!pe) return; sumar(totG, pe.total); Object.keys(pe.k).forEach(k => { porK[k] = sumar(porK[k] || vacioAcc(), pe.k[k]); }); });
    resumen.push({ g, tot: totG });
    filas += '<tr class="grp"><td class="eqcol"><b>' + esc(g.nombre) + '</b><div class="norma">' + esc(g.norma || '') + '</div></td><td class="pc"><b>' + (pct(totG) === null ? '–' : pct(totG) + '%') + '</b></td>' +
      cols.map(c => '<td class="' + claseCelda(porK[c.k]) + '" title="' + esc(textoCelda(porK[c.k], g.nombre + ' · ' + (modo === 'mes' ? fmtF(c.k) : 'semana ' + c.label))) + '"></td>').join('') + '</tr>';
    if (!g.eqs.length) filas += '<tr><td class="eqcol sin" colspan="2">Sin equipos registrados en este grupo</td><td colspan="' + cols.length + '"></td></tr>';
    g.eqs.forEach(e => {
      const pe = calc[e.id];
      const p = pe ? pct(pe.total) : null;
      filas += '<tr><td class="eqcol"><span class="eqid">' + esc(e.id) + '</span> ' + esc(e.nombre) + (pe ? '' : '<div class="sin">Sin actividades en el programa</div>') + '</td><td class="pc">' + (p === null ? '–' : p + '%') + '</td>' +
        cols.map(c => {
          const a = pe && pe.k[c.k];
          const t = textoCelda(a, e.id + ' · ' + (modo === 'mes' ? fmtF(c.k) : 'semana ' + c.label));
          return '<td class="' + claseCelda(a) + '" title="' + esc(t) + '"' + (interactiva && a && a.prog ? ' data-a="celda" data-eq="' + esc(e.id) + '" data-k="' + esc(c.k) + '"' : '') + '></td>';
        }).join('') + '</tr>';
    });
  });
  SUP.ultimoCalc = { calc, modo };
  const totalAll = resumen.reduce((a, r) => sumar(a, r.tot), vacioAcc());
  const chips = '<div class="chips"><span class="chipg"><b>' + (pct(totalAll) === null ? '–' : pct(totalAll) + '%') + '</b> cumplimiento del periodo</span>' +
    resumen.filter(r => r.tot.prog).map(r => '<span class="chipg">' + esc(r.g.nombre) + ': <b>' + (pct(r.tot) === null ? '–' : pct(r.tot) + '%') + '</b></span>').join('') + '</div>';
  return chips + '<div class="rejilla"><table class="grid ' + (modo === 'mes' ? 'mes' : '') + '">' + '<thead>' + cab1 + cab2 + '</thead><tbody>' + filas + '</tbody></table></div>' +
    (interactiva ? '<p class="peq no-print">Toca una celda para ver el detalle. Solo cuenta como cumplida la actividad realizada sin falla en ese equipo.</p>' : '');
}

function htmlSemana(datos, desde, hasta, grupos) {
  const ix = indexar(datos);
  const dias = diasEntre(desde, hasta);
  const eqsGrupo = SUP.grupo === 'Todas' ? null : new Set((grupos.find(g => g.nombre === SUP.grupo) || { eqs: [] }).eqs.map(e => e.id));
  const tareas = S.cfg.tareas.filter(t => dias.some(f => tareasDelDia(f, [t], S.cfg.lunes1).length) && (!eqsGrupo || eqsDeTarea(t).some(e => eqsGrupo.has(e))))
    .sort((a, b) => a.hora < b.hora ? -1 : 1);
  const sim = { ok: '✓', falla: '⚠', no: '✗', pendiente: '·', futuro: '' };
  let filas = tareas.map(t => '<tr><td class="eqcol"><span class="eqid">' + esc(t.id) + '</span> ' + esc(t.nombre) + '<div class="norma">' + esc(t.resp) + ' · ' + esc(t.hora) + '</div></td>' +
    dias.map(f => {
      if (!tareasDelDia(f, [t], S.cfg.lunes1).length) return '<td class="c-vacia"></td>';
      const e = estadoOcurrencia(ix, t, f, null);
      if (!e) return '<td class="c-vacia"></td>';
      const cls = { ok: 'c-ok', falla: 'c-mal', no: 'c-mal', pendiente: 'c-fut', futuro: 'c-fut' }[e.st];
      const tt = fmtF(f) + ' · ' + t.nombre + ': ' + ETQ_ST[e.st] + (e.x ? ' · ' + e.x.p + ' ' + e.x.h : '');
      return '<td class="' + cls + ' simb" title="' + esc(tt) + '" data-a="celdaT" data-t="' + esc(t.id) + '" data-f="' + f + '">' + sim[e.st] + '</td>';
    }).join('') + '</tr>').join('');
  if (!tareas.length) filas = '<tr><td class="eqcol sin" colspan="8">Sin actividades programadas esta semana para este grupo.</td></tr>';
  return '<div class="rejilla"><table class="grid sem"><thead><tr><th class="eqcol">Actividad</th>' + dias.map(f => '<th class="sc">' + DIAS_C[diaSem(f)] + '<br>' + fmtC(f) + '</th>').join('') + '</tr></thead><tbody>' + filas + '</tbody></table></div>' +
    '<p class="peq">✓ cumplida · ⚠ realizada con falla · ✗ sin realizar · · pendiente hoy. Toca una celda para ver el detalle.</p>';
}

function detalleCelda(eq, k) {
  const pe = SUP.ultimoCalc && SUP.ultimoCalc.calc[eq]; const a = pe && pe.k[k];
  if (!a) return;
  const e = equipoPorId(eq) || { id: eq, nombre: '' };
  const etiqueta = /^S\d+$/.test(k) ? 'Semana ' + k.slice(1) : (k.length === 10 && SUP.ultimoCalc.modo !== 'mes' ? 'Semana del ' + fmtF(k) : fmtF(k));
  modal('<h3>' + esc(e.id + ' · ' + e.nombre) + '</h3><p class="peq">' + esc(etiqueta) + ' · ' + esc(textoCelda(a, 'Resultado')) + '</p>' +
    '<table class="tdet"><tr><th>Fecha</th><th>Actividad</th><th>Resultado</th><th>Registró</th></tr>' +
    a.occ.sort((x, y) => x.f < y.f ? -1 : 1).map(o => '<tr class="st-' + o.st + '"><td>' + fmtC(o.f) + '</td><td>' + esc(o.t.nombre) + '</td><td>' + ETQ_ST[o.st] + (o.x && o.x.n ? '<div class="peq">' + esc(o.x.n) + '</div>' : '') + '</td><td>' + (o.x ? esc(o.x.p + ' ' + o.x.h) : '') + '</td></tr>').join('') + '</table>');
}
function detalleTarea(tid, f) {
  const t = S.cfg.tareas.find(x => x.id === tid); if (!t || !SUP.datos) return;
  const ix = indexar(SUP.datos); const e = estadoOcurrencia(ix, t, f, null);
  const fu = e && e.x && ix.F[e.x.e] ? [...ix.F[e.x.e]] : [];
  modal('<h3>' + esc(t.nombre) + '</h3><p class="peq">' + fmtF(f) + ' · ' + esc(t.resp) + ' · programada ' + esc(t.hora) + '</p>' +
    '<p><b>' + (e ? ETQ_ST[e.st] : '') + '</b>' + (e && e.x ? ' · ' + esc(e.x.p) + ' a las ' + esc(e.x.h) : '') + '</p>' +
    (e && e.x && e.x.n ? '<p>Nota: ' + esc(e.x.n) + '</p>' : '') +
    (fu.length ? '<p>Lecturas fuera de rango:</p><ul>' + fu.map(id => { const d = def(id); return '<li>' + esc(id + ' · ' + (d ? d.nombre : '')) + '</li>'; }).join('') + '</ul>' : '') +
    '<p class="peq">Equipos: ' + esc(eqsDeTarea(t).join(', ')) + '</p>');
}
function modal(html) {
  let m = document.getElementById('modal');
  if (!m) { m = document.createElement('div'); m.id = 'modal'; document.body.appendChild(m); }
  m.innerHTML = '<div class="mfondo" data-a="cerrarModal"></div><div class="mcaja">' + html + '<button class="btn s" data-a="cerrarModal">Cerrar</button></div>';
  m.style.display = 'block';
}

/* ---------- Vista: Correctivos ---------- */
function vistaCorrec() {
  cuerpoAncho(false);
  header(S.cfg.condominio + ' · Correctivos', 'Fallas y hallazgos', '<button class="linkbtn" data-a="salir">Salir</button>');
  pie('');
  app.innerHTML = '<div class="tabs2 no-print">' + ['Abiertos', 'Cerrados', 'Todos'].map(f => '<button class="' + (SUP.filtroHall === f ? 'on' : '') + '" data-a="filtroHall" data-f="' + f + '">' + f + '</button>').join('') + '<button class="seg" data-a="recargarHall">⟳</button></div><div id="hallLista"><div class="vacio">Cargando…</div></div>';
  const pintar = () => {
    const pend = SUP.cierresLocales || {};
    let l = (SUP.hall || []).slice().reverse();
    l = l.filter(h => SUP.filtroHall === 'Todos' || (SUP.filtroHall === 'Cerrados' ? (h.estado === 'Cerrado' || pend[h.folio]) : (h.estado !== 'Cerrado' && !pend[h.folio])));
    $('#hallLista').innerHTML = l.length ? l.map(h => {
      const cerrado = h.estado === 'Cerrado' || pend[h.folio];
      return '<div class="card hall ' + (h.prio === 'Riesgo inmediato' ? 'riesgo' : '') + '"><div class="fila"><b>' + esc(h.folio) + '</b><span class="chip ' + (cerrado ? 'v' : h.prio === 'Riesgo inmediato' ? 'r' : 'a') + '">' + esc(pend[h.folio] ? 'Cierre por enviar' : cerrado ? 'Cerrado' : h.prio) + '</span></div>' +
        '<div class="peq">' + fmtF(h.f) + ' ' + esc(h.h) + ' · ' + esc(h.rep) + ' · ' + esc(h.origen) + '</div>' +
        '<div><b>' + esc(h.eq || '') + '</b> ' + esc(h.equipo) + '</div><div>' + esc(h.desc) + '</div>' +
        (h.foto && /^https:/.test(h.foto) ? '<a href="' + esc(h.foto) + '" target="_blank" rel="noopener">Ver foto</a>' : '') +
        (h.estado === 'Cerrado' ? '<div class="peq">Cerrado el ' + fmtF(h.cierre) + ' por ' + esc(h.resp) + ' (' + esc(h.corrigio) + '): ' + esc(h.accion) + (h.costo ? ' · $' + esc(h.costo) : '') + '</div>' : '') +
        (!cerrado ? '<button class="btn s" data-a="cerrarHall" data-folio="' + esc(h.folio) + '">Registrar cierre</button>' : '') + '</div>';
    }).join('') : '<div class="vacio">Sin hallazgos ' + SUP.filtroHall.toLowerCase() + '.</div>';
  };
  if (SUP.hall) pintar();
  consultar({ tipo: 'hallazgos' }).then(r => { SUP.hall = r.hall; if (S.vista === 'correc') pintar(); })
    .catch(e => { if (S.vista === 'correc' && !SUP.hall) $('#hallLista').innerHTML = '<div class="aviso r">Necesitas señal para ver los hallazgos (' + esc(e.message) + ').</div>'; });
}
function vistaCierre() {
  cuerpoAncho(false);
  const b = S.bor; const h = (SUP.hall || []).find(x => x.folio === b.folio) || {};
  header('Cierre de ' + b.folio, h.equipo || '', '<button class="linkbtn" data-a="volver">Volver</button>');
  app.innerHTML = '<div class="card"><div class="peq">' + fmtF(h.f) + ' · ' + esc(h.rep) + '</div><div>' + esc(h.desc || '') + '</div></div>' +
    '<div class="card"><h3>¿Quién corrigió?</h3><div class="ctl">' + ['Personal interno', 'Proveedor'].map(o => '<button class="seg ' + (b.tipoC === o ? 'on' : '') + '" data-a="sSel" data-c="tipoC" data-o="' + o + '">' + o + '</button>').join('') + '</div>' +
    '<input type="text" style="width:100%;margin-top:8px" data-s="quien" value="' + esc(b.quien) + '" placeholder="Nombre de la persona o empresa"></div>' +
    '<div class="card"><h3>Fecha de la corrección</h3><input type="date" data-s="fecha" value="' + esc(b.fecha) + '"></div>' +
    '<div class="card"><h3>¿Qué se hizo?</h3><textarea data-s="accion" placeholder="Acción correctiva realizada">' + esc(b.accion) + '</textarea></div>' +
    '<div class="card"><h3>Foto del después</h3>' + htmlFoto('_c', b.foto) + '</div>' +
    '<div class="card"><h3>Costo (opcional)</h3><input type="text" inputmode="decimal" data-s="costo" value="' + esc(b.costo) + '" placeholder="$"></div>';
  pintarPieSup();
}

/* ---------- Vista: Servicios de proveedor ---------- */
function vistaServ() {
  cuerpoAncho(false);
  header(S.cfg.condominio + ' · Servicios', 'Servicios de proveedor', '<button class="linkbtn" data-a="salir">Salir</button>');
  pie('<button class="btn p" data-a="servNuevo">+ Registrar servicio de proveedor</button>');
  app.innerHTML = '<div id="servLista"><div class="vacio">Cargando…</div></div>';
  const pintar = () => {
    const l = (SUP.serv || []).concat(SUP.servPend || []).slice().reverse();
    $('#servLista').innerHTML = l.length ? l.map(v => '<div class="card"><div class="fila"><b>' + esc(v.folio) + ' · ' + esc(v.tipo) + '</b><span class="chip ' + (v.res === 'Conforme' ? 'v' : v.res === 'No conforme' ? 'r' : 'a') + '">' + esc(v.res) + '</span></div>' +
      '<div><b>' + esc(v.eq) + '</b> ' + esc(v.equipo) + '</div><div class="peq">' + fmtF(v.f) + ' · ' + esc(v.prov) + (v.prox ? ' · próximo: ' + fmtF(v.prox) : '') + '</div>' +
      (v.notas ? '<div>' + esc(v.notas) + '</div>' : '') + (v.evid && /^https:/.test(v.evid) ? '<a href="' + esc(v.evid) + '" target="_blank" rel="noopener">Ver evidencia</a>' : '') + '</div>').join('') : '<div class="vacio">Aún no hay servicios registrados.</div>';
  };
  if (SUP.serv) pintar();
  consultar({ tipo: 'servicios' }).then(async r => {
    SUP.serv = r.serv;
    const enCola = new Set((await db.all()).map(x => x.id)); // los ya enviados vienen en la lista del servidor
    SUP.servPend = (SUP.servPend || []).filter(x => enCola.has(x.id));
    if (S.vista === 'serv') pintar();
  })
    .catch(e => { if (S.vista === 'serv' && !SUP.serv) $('#servLista').innerHTML = '<div class="aviso">Sin señal: no se puede mostrar la lista, pero sí puedes registrar un servicio.</div>'; });
}
function selectEquipos(valor, attr) {
  return '<select ' + attr + ' style="width:100%"><option value="">Elige el equipo…</option>' + equiposPorGrupo().filter(g => g.eqs.length).map(g => '<optgroup label="' + esc(g.nombre) + '">' +
    g.eqs.map(e => '<option value="' + esc(e.id) + '"' + (valor === e.id ? ' selected' : '') + '>' + esc(e.id + ' · ' + e.nombre) + '</option>').join('') + '</optgroup>').join('') + '</select>';
}
function vistaServNuevo() {
  cuerpoAncho(false);
  const b = S.bor;
  header('Servicio de proveedor', fechaLarga(), '<button class="linkbtn" data-a="volver">Volver</button>');
  const evid = b.foto ? (b.foto.indexOf('data:application/pdf') === 0 ? '<div class="foto"><span class="chip">📄 ' + esc(b.evidNombre || 'documento.pdf') + '</span><button class="seg" data-a="quitarFoto" data-id="_s">Quitar</button></div>' : htmlFoto('_s', b.foto)) :
    htmlFoto('_s', '').replace('</div>', '<label class="fotobtn" style="display:flex;align-items:center">📄 PDF<input type="file" accept="application/pdf" data-pdf="1" style="display:none"></label></div>');
  app.innerHTML = '<div class="card"><h3>Equipo</h3>' + selectEquipos(b.eq, 'data-s="eq"') + '</div>' +
    '<div class="card"><h3>Proveedor</h3><input type="text" style="width:100%" data-s="proveedor" value="' + esc(b.proveedor) + '" placeholder="Empresa"></div>' +
    '<div class="card"><h3>Tipo de servicio</h3><select data-s="tipo" style="width:100%"><option value="">Elige…</option>' + TIPOS_SERVICIO.map(t => '<option' + (b.tipo === t ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></div>' +
    '<div class="card"><h3>Fecha del servicio</h3><input type="date" data-s="fecha" value="' + esc(b.fecha) + '"></div>' +
    '<div class="card"><h3>Resultado</h3><div class="ctl">' + ['Conforme', 'Con observaciones', 'No conforme'].map(o => '<button class="seg ' + (b.resultado === o ? 'on ' : '') + (o === 'No conforme' ? 'malo' : '') + '" data-a="sSel" data-c="resultado" data-o="' + o + '">' + o + '</button>').join('') + '</div></div>' +
    '<div class="card"><h3>Próximo servicio (opcional)</h3><input type="date" data-s="proxima" value="' + esc(b.proxima) + '"></div>' +
    '<div class="card"><h3>Notas</h3><textarea data-s="notas" placeholder="Observaciones del proveedor, número de dictamen…">' + esc(b.notas) + '</textarea></div>' +
    '<div class="card"><h3>Evidencia (constancia, dictamen o foto)</h3>' + evid + '</div>';
  pintarPieSup();
}
function faltaSup() {
  const b = S.bor;
  if (S.vista === 'cierre') return !b.tipoC ? 'Indica quién corrigió' : !String(b.quien).trim() ? 'Escribe el nombre de quien corrigió' : !b.fecha ? 'Falta la fecha' : !String(b.accion).trim() ? 'Describe qué se hizo' : '';
  if (S.vista === 'servNuevo') return !b.eq ? 'Elige el equipo' : !String(b.proveedor).trim() ? 'Escribe el proveedor' : !b.tipo ? 'Elige el tipo de servicio' : !b.fecha ? 'Falta la fecha' : !b.resultado ? 'Indica el resultado' : '';
  return '';
}
function pintarPieSup() {
  const f = faltaSup();
  pie((f ? '<div class="faltan">' + esc(f) + '</div>' : '') + '<button class="btn p' + (f ? ' bloq' : '') + '" data-a="guardarSup">' + (S.vista === 'cierre' ? 'Guardar cierre' : 'Guardar servicio') + '</button>');
}
async function guardarSup() {
  const f = faltaSup(); if (f) { toast(f); return; }
  const b = S.bor;
  const base = { id: uid(), persona: S.persona.nombre, h: S.persona.h, fecha: hoyISO(), hora: horaAhora(), app: VERSION };
  let envio;
  if (S.vista === 'cierre') {
    envio = Object.assign(base, { tipo: 'cierre', cierre: { folio: b.folio, tipo: b.tipoC, quien: b.quien.trim(), fecha: b.fecha, accion: b.accion.trim(), costo: String(b.costo || '').trim(), foto: b.foto || '' } });
    SUP.cierresLocales = SUP.cierresLocales || {}; SUP.cierresLocales[b.folio] = true;
  } else {
    const e = equipoPorId(b.eq) || {};
    envio = Object.assign(base, { tipo: 'servicio', servicio: { eq: b.eq, equipo: e.nombre || '', proveedor: b.proveedor.trim(), tipo: b.tipo, fecha: b.fecha, resultado: b.resultado, proxima: b.proxima || '', notas: (b.notas || '').trim(), evidencia: b.foto || '' } });
    SUP.servPend = (SUP.servPend || []).concat([{ id: envio.id, folio: 'Por enviar', f: b.fecha, eq: b.eq, equipo: e.nombre || '', prov: b.proveedor, tipo: b.tipo, res: b.resultado, prox: b.proxima, notas: b.notas, evid: '' }]);
  }
  await db.put({ id: envio.id, creado: Date.now(), envio });
  const destino = S.vista === 'cierre' ? 'correc' : 'serv';
  S.bor = null; await db.del('borrador'); S.vista = destino; S.padre = null; S.pend = await db.count();
  render(); if (history.state && history.state.v) history.back();
  toast(navigator.onLine ? 'Guardado. Enviando…' : 'Guardado en el teléfono. Se enviará al haber señal.');
  sincronizar();
}

/* ---------- Vista: Reportes ---------- */
function vistaRepo() {
  cuerpoAncho(false);
  header(S.cfg.condominio + ' · Reportes', 'Bitácoras y programas de mantenimiento', '<button class="linkbtn" data-a="salir">Salir</button>');
  const r = SUP.rep; const hoy = hoyISO();
  if (!r.desde) { r.desde = hoy.slice(0, 8) + '01'; r.hasta = hoy; }
  const regs = [...new Set(S.cfg.puntos.map(p => p.reg))];
  const grupos = equiposPorGrupo();
  let param = '';
  if (r.tipo === 'bitacora') param = '<h3>Registro</h3><select data-rep="reg" style="width:100%">' + regs.map(g => '<option value="' + g + '"' + (r.reg === g ? ' selected' : '') + '>' + esc(NOM_REG[g] || g) + '</option>').join('') + '</select>';
  if (r.tipo === 'historial') param = '<h3>Equipo</h3>' + selectEquipos(r.eq, 'data-rep="eq"');
  if (r.tipo === 'programa') param = '<h3>Norma</h3><select data-rep="grupo" style="width:100%"><option value="Todas">Todas las normas</option>' + grupos.map(g => '<option' + (r.grupo === g.nombre ? ' selected' : '') + ' value="' + esc(g.nombre) + '">' + esc(g.nombre + (g.norma ? ' · ' + g.norma : '')) + '</option>').join('') + '</select>';
  const tipos = [['bitacora', 'Bitácora por registro', 'Lecturas día por día, como el formato en papel'], ['historial', 'Historial por equipo', 'Actividades, lecturas, fallas, correctivos y servicios de un equipo'], ['programa', 'Programa y cumplimiento por norma', 'Semanas programadas contra realizadas (NOM-004 y NOM-002)']];
  app.innerHTML = '<div class="card"><h3>Tipo de reporte</h3>' + tipos.map(t => '<button class="btn ' + (r.tipo === t[0] ? 'p' : 's') + ' izq" data-a="repTipo" data-t="' + t[0] + '">' + t[1] + '<div class="peq" style="color:inherit;opacity:.85;font-weight:400">' + t[2] + '</div></button>').join('') + '</div>' +
    '<div class="card">' + param + '</div>' +
    '<div class="card"><h3>Periodo</h3><div class="ctl"><label>Del <input type="date" data-rep="desde" value="' + r.desde + '"></label><label>al <input type="date" data-rep="hasta" value="' + r.hasta + '"></label></div>' +
    '<div class="ctl" style="margin-top:8px">' + [['mes', 'Este mes'], ['mesAnt', 'Mes anterior'], ['quin', 'Esta quincena'], ['anio', 'Este año']].map(q => '<button class="seg" data-a="repRapido" data-q="' + q[0] + '">' + q[1] + '</button>').join('') + '</div></div>';
  pie('<button class="btn p" data-a="generar">Generar reporte</button>');
}
function periodoRapido(q) {
  const hoy = hoyISO(); const a = Number(hoy.slice(0, 4)), m = Number(hoy.slice(5, 7)) - 1;
  if (q === 'mes') return [hoy.slice(0, 8) + '01', finDeMes(a, m)];
  if (q === 'mesAnt') { const am = m === 0 ? a - 1 : a, mm = m === 0 ? 11 : m - 1; return [am + '-' + p2(mm + 1) + '-01', finDeMes(am, mm)]; }
  if (q === 'quin') return Number(hoy.slice(8)) <= 15 ? [hoy.slice(0, 8) + '01', hoy.slice(0, 8) + '15'] : [hoy.slice(0, 8) + '16', finDeMes(a, m)];
  return [a + '-01-01', a + '-12-31'];
}

async function generarReporte() {
  const r = SUP.rep;
  if (!r.desde || !r.hasta || r.desde > r.hasta) { toast('Revisa el periodo.'); return; }
  if (r.tipo === 'historial' && !r.eq) { toast('Elige el equipo.'); return; }
  toast('Generando reporte…');
  try {
    let doc;
    if (r.tipo === 'bitacora') {
      const d = await consultar({ tipo: 'bitacora', reg: r.reg, desde: r.desde, hasta: r.hasta });
      doc = docBitacora(r, d.lect);
    } else if (r.tipo === 'historial') {
      const [cum, his] = await Promise.all([
        consultar({ tipo: 'cumplimiento', desde: r.desde, hasta: r.hasta }),
        consultar({ tipo: 'historial', eq: r.eq, tareas: tareasDeEquipo(r.eq).map(t => t.id), desde: r.desde, hasta: r.hasta })]);
      doc = docHistorial(r, cum, his);
    } else {
      const [cum, sv] = await Promise.all([consultar({ tipo: 'cumplimiento', desde: r.desde, hasta: r.hasta }), consultar({ tipo: 'servicios' })]);
      doc = docPrograma(r, cum, sv.serv);
    }
    doc.revision = null; doc.generado = hoyISO() + ' ' + horaAhora();
    SUP.doc = doc; S.padre = 'repo'; S.vista = 'doc'; marcarHistoria(); render(); window.scrollTo(0, 0);
  } catch (e) { toast('No se pudo generar: ' + e.message + '. Necesitas señal.'); }
}

function encDoc(doc) {
  const rev = doc.revision ? 'Folio <b>' + esc(doc.revision.folio) + '</b> · Revisado por ' + esc(doc.revision.revisor) + ' (' + esc(doc.revision.rol) + ') el ' + esc(doc.revision.fecha) : '<span class="borr">Borrador: sin revisar</span>';
  return '<div class="doc-h"><div><div class="doc-org">' + esc(S.cfg.condominio) + ' · Bitácora de mantenimiento</div><h1>' + esc(doc.titulo) + '</h1><div>' + esc(doc.sub || '') + '</div></div>' +
    '<div class="doc-meta">Periodo: ' + fmtF(doc.desde) + ' al ' + fmtF(doc.hasta) + '<br>Generado: ' + esc(doc.generado) + ' por ' + esc(S.persona.nombre) + '<br>' + rev + '</div></div>';
}
function firmas(elaboro, doc) {
  return '<div class="firmas"><div><div class="linea"></div>Elaboró: ' + esc(elaboro || '') + '</div><div><div class="linea"></div>Revisó: ' + esc(doc.revision ? doc.revision.revisor : 'PM') + '</div></div>';
}
const rangoTxt = p => p.tipo === 'check' ? '✓' : [p.rango, (p.tipo === 'numero' || p.tipo === 'fases3') ? p.unidad : ''].filter(Boolean).join(' ');
const nombreCorto = n => String(n || '').split(' ')[0];
const enlaceFoto = u => u && /^https:/.test(u) ? '<a href="' + esc(u) + '" target="_blank" rel="noopener">foto</a>' : '';
const normasDeEquipos = ids => [...new Set(ids.map(id => (equipoPorId(id) || {}).norma).filter(Boolean))].join(' · ');

function docBitacora(r, lect) {
  const pts = S.cfg.puntos.filter(p => p.reg === r.reg);
  const secciones = [...new Set(pts.map(p => p.sec))];
  const ultimo = {}; lect.forEach(l => { const k = l.id + '|' + l.f; if (!ultimo[k] || ultimo[k].h <= l.h) ultimo[k] = l; });
  const personas = new Set(lect.map(l => l.p));
  let cuerpo = '';
  secciones.forEach(sec => {
    const ps = pts.filter(p => p.sec === sec);
    const fechas = [...new Set(lect.filter(l => ps.some(p => p.id === l.id)).map(l => l.f))].sort();
    cuerpo += '<h2>' + esc((NOM_REG[r.reg] || r.reg) + (NOM_SEC[r.reg + ':' + sec] ? ' · ' + NOM_SEC[r.reg + ':' + sec] : '')) + '</h2>';
    if (!fechas.length) { cuerpo += '<p class="peq">Sin lecturas en el periodo.</p>'; return; }
    for (let i = 0; i < fechas.length; i += 14) {
      const fs = fechas.slice(i, i + 14);
      cuerpo += '<table class="tdoc"><thead><tr><th>ID</th><th>Punto de control</th><th>Rango</th>' + fs.map(f => '<th>' + fmtC(f) + '</th>').join('') + '</tr></thead><tbody>' +
        ps.map(p => '<tr><td>' + esc(p.id) + '</td><td class="izq">' + esc(p.nombre) + '</td><td>' + esc(rangoTxt(p)) + '</td>' +
          fs.map(f => { const l = ultimo[p.id + '|' + f]; return '<td class="' + (l && l.s === 'FUERA DE RANGO' ? 'fuera' : '') + '">' + (l ? esc(l.s === 'N/A' ? 'N/A' : l.v) : '') + '</td>'; }).join('') + '</tr>').join('') +
        '<tr class="reg"><td colspan="3">Registró</td>' + fs.map(f => { const ls = lect.filter(l => l.f === f && ps.some(p => p.id === l.id)); const ps2 = [...new Set(ls.map(l => l.p))]; return '<td>' + esc(ps2.map(nombreCorto).join(', ')) + '<br>' + esc(ls.length ? ls[0].h : '') + '</td>'; }).join('') + '</tr>' +
        '</tbody></table>';
    }
  });
  const fuera = lect.filter(l => l.s === 'FUERA DE RANGO').sort((a, b) => a.f < b.f ? -1 : 1);
  cuerpo += '<h2>Lecturas fuera de rango y observaciones</h2>' + (fuera.length ? '<table class="tdoc"><thead><tr><th>Fecha</th><th>ID</th><th>Punto</th><th>Valor</th><th>Nota</th><th>Registró</th><th>Evidencia</th></tr></thead><tbody>' +
    fuera.map(l => { const d = def(l.id); return '<tr><td>' + fmtF(l.f) + ' ' + esc(l.h) + '</td><td>' + esc(l.id) + '</td><td class="izq">' + esc(d ? d.nombre : '') + '</td><td class="fuera">' + esc(l.v) + '</td><td class="izq">' + esc(l.n) + '</td><td>' + esc(l.p) + '</td><td>' + enlaceFoto(l.foto) + '</td></tr>'; }).join('') + '</tbody></table>' : '<p>Ninguna en el periodo.</p>');
  const leyenda = '<p class="peq">Celdas en rojo: lectura fuera de rango. "Registró" indica quién tomó las lecturas y a qué hora.</p>';
  const eqs = [...new Set(pts.flatMap(p => p.eq || []))];
  return { tipo: 'bitacora', titulo: 'Bitácora ' + (NOM_REG[r.reg] || r.reg), sub: normasDeEquipos(eqs), alcance: r.reg, desde: r.desde, hasta: r.hasta, orient: 'landscape',
    cuerpo: () => cuerpo + leyenda, elaboro: [...personas].join(', ') };
}

function docHistorial(r, cum, his) {
  const e = equipoPorId(r.eq) || { id: r.eq, nombre: '' };
  const calc = calcular(cum, r.desde, r.hasta, f => f)[r.eq];
  const occ = calc ? Object.values(calc.k).flatMap(a => a.occ).sort((a, b) => a.f < b.f ? -1 : 1) : [];
  const tot = calc ? calc.total : vacioAcc();
  let c = '<table class="tdoc ficha"><tr><th>ID</th><td>' + esc(e.id) + '</td><th>Equipo</th><td>' + esc(e.nombre) + '</td></tr>' +
    '<tr><th>Norma</th><td>' + esc(e.norma || '—') + '</td><th>Grupo</th><td>' + esc(e.grupo || '') + '</td></tr>' +
    '<tr><th>Sistema</th><td>' + esc(e.sistema || '') + '</td><th>Ubicación</th><td>' + esc(e.ubic || '') + '</td></tr>' +
    '<tr><th>Marca / modelo</th><td colspan="3">' + esc(e.marca || '') + '</td></tr></table>';
  const abiertos = his.hall.filter(h => h.estado !== 'Cerrado').length;
  c += '<h2>Resumen del periodo</h2><table class="tdoc"><tr><th>Actividades programadas a la fecha</th><th>Cumplidas sin falla</th><th>Con falla</th><th>Sin realizar</th><th>Cumplimiento</th><th>Hallazgos</th><th>Abiertos</th><th>Servicios de proveedor</th></tr>' +
    '<tr><td>' + (tot.ok + tot.falla + tot.no) + '</td><td>' + tot.ok + '</td><td>' + tot.falla + '</td><td>' + tot.no + '</td><td><b>' + (pct(tot) === null ? '–' : pct(tot) + '%') + '</b></td><td>' + his.hall.length + '</td><td>' + abiertos + '</td><td>' + his.serv.length + '</td></tr></table>';
  c += '<h2>Acciones preventivas: actividades del programa</h2>' + (occ.filter(o => o.st !== 'futuro').length ? '<table class="tdoc"><thead><tr><th>Fecha</th><th>Actividad</th><th>Resultado</th><th>Registró</th><th>Nota</th></tr></thead><tbody>' +
    occ.filter(o => o.st !== 'futuro').map(o => '<tr class="st-' + o.st + '"><td>' + fmtF(o.f) + '</td><td class="izq">' + esc(o.t.nombre) + '</td><td>' + ETQ_ST[o.st] + '</td><td>' + (o.x ? esc(o.x.p + ' ' + o.x.h) : '') + '</td><td class="izq">' + (o.x ? esc(o.x.n) : '') + '</td></tr>').join('') + '</tbody></table>' : '<p>Sin actividades programadas en el periodo.</p>');
  c += '<h2>Acciones correctivas: fallas y cierres</h2>' + (his.hall.length ? '<table class="tdoc"><thead><tr><th>Folio</th><th>Fecha</th><th>Descripción</th><th>Prioridad</th><th>Estado</th><th>Cierre</th><th>Costo</th><th>Evidencia</th></tr></thead><tbody>' +
    his.hall.map(h => '<tr><td>' + esc(h.folio) + '</td><td>' + fmtF(h.f) + '</td><td class="izq">' + esc(h.desc) + '</td><td>' + esc(h.prio) + '</td><td>' + esc(h.estado) + '</td><td class="izq">' + (h.estado === 'Cerrado' ? fmtF(h.cierre) + ' · ' + esc(h.resp) + ' (' + esc(h.corrigio) + '): ' + esc(h.accion) : '') + '</td><td>' + (h.costo ? '$' + esc(h.costo) : '') + '</td><td>' + enlaceFoto(h.foto) + (h.fotoDespues ? ' ' + enlaceFoto(h.fotoDespues).replace('>foto<', '>después<') : '') + '</td></tr>').join('') + '</tbody></table>' : '<p>Sin fallas en el periodo.</p>');
  c += '<h2>Servicios de proveedor</h2>' + (his.serv.length ? '<table class="tdoc"><thead><tr><th>Folio</th><th>Fecha</th><th>Proveedor</th><th>Tipo</th><th>Resultado</th><th>Próximo</th><th>Notas</th><th>Evidencia</th></tr></thead><tbody>' +
    his.serv.map(v => '<tr><td>' + esc(v.folio) + '</td><td>' + fmtF(v.f) + '</td><td>' + esc(v.prov) + '</td><td>' + esc(v.tipo) + '</td><td>' + esc(v.res) + '</td><td>' + fmtF(v.prox) + '</td><td class="izq">' + esc(v.notas) + '</td><td>' + (v.evid && /^https:/.test(v.evid) ? '<a href="' + esc(v.evid) + '" target="_blank" rel="noopener">documento</a>' : '') + '</td></tr>').join('') + '</tbody></table>' : '<p>Sin servicios en el periodo.</p>');
  c += '<h2>Lecturas registradas</h2>' + (his.lect.length ? '<table class="tdoc"><thead><tr><th>Fecha</th><th>ID</th><th>Punto</th><th>Valor</th><th>Estado</th><th>Nota</th><th>Registró</th></tr></thead><tbody>' +
    his.lect.sort((a, b) => (a.f + a.h) < (b.f + b.h) ? -1 : 1).map(l => { const d = def(l.id); return '<tr><td>' + fmtF(l.f) + ' ' + esc(l.h) + '</td><td>' + esc(l.id) + '</td><td class="izq">' + esc(d ? d.nombre : '') + '</td><td class="' + (l.s === 'FUERA DE RANGO' ? 'fuera' : '') + '">' + esc(l.s === 'N/A' ? 'N/A' : l.v) + '</td><td>' + esc(l.s) + '</td><td class="izq">' + esc(l.n) + '</td><td>' + esc(l.p) + '</td></tr>'; }).join('') + '</tbody></table>' : '<p>Este equipo no tiene lecturas en el periodo.</p>');
  const personas = [...new Set(occ.filter(o => o.x).map(o => o.x.p).concat(his.lect.map(l => l.p)))];
  return { tipo: 'historial', titulo: 'Historial de ' + e.id + ' · ' + e.nombre, sub: e.norma || '', alcance: e.id, desde: r.desde, hasta: r.hasta, orient: 'portrait', cuerpo: () => c, elaboro: personas.join(', ') };
}

function docPrograma(r, cum, serv) {
  const grupos = equiposPorGrupo();
  const g = r.grupo === 'Todas' ? null : grupos.find(x => x.nombre === r.grupo);
  const tabla = htmlRejilla(cum, r.desde, r.hasta, grupos, 'periodo', false, r.grupo);
  const ids = new Set((g ? [g] : grupos).flatMap(x => x.eqs.map(e => e.id)));
  const sv = (serv || []).filter(v => ids.has(v.eq) && v.f >= r.desde && v.f <= r.hasta);
  const c = tabla + '<h2>Servicios de proveedor en el periodo</h2>' + (sv.length ? '<table class="tdoc"><thead><tr><th>Folio</th><th>Fecha</th><th>Equipo</th><th>Proveedor</th><th>Tipo</th><th>Resultado</th><th>Próximo</th></tr></thead><tbody>' +
    sv.map(v => '<tr><td>' + esc(v.folio) + '</td><td>' + fmtF(v.f) + '</td><td class="izq">' + esc(v.eq + ' · ' + v.equipo) + '</td><td>' + esc(v.prov) + '</td><td>' + esc(v.tipo) + '</td><td>' + esc(v.res) + '</td><td>' + fmtF(v.prox) + '</td></tr>').join('') + '</tbody></table>' : '<p>Sin servicios registrados.</p>') +
    '<p class="peq">Cada columna es una semana (número de semana ISO). Verde: todas las actividades programadas se realizaron sin falla. Amarillo: parcial. Rojo: con falla o sin realizar. Gris: sin actividades programadas.</p>';
  return { tipo: 'programa', titulo: 'Programa y cumplimiento de mantenimiento', sub: g ? g.nombre + (g.norma ? ' · ' + g.norma : '') : 'Todas las normas', alcance: r.grupo, desde: r.desde, hasta: r.hasta, orient: 'landscape', cuerpo: () => c, elaboro: 'Personal de mantenimiento' };
}

function vistaDoc() {
  const doc = SUP.doc; if (!doc) { S.vista = 'repo'; return render(); }
  cuerpoAncho(true);
  header(doc.titulo, fmtF(doc.desde) + ' al ' + fmtF(doc.hasta), '<button class="linkbtn" data-a="volver">Volver</button>');
  let st = document.getElementById('pagina');
  if (!st) { st = document.createElement('style'); st.id = 'pagina'; document.head.appendChild(st); }
  st.textContent = '@page{size:A4 ' + doc.orient + ';margin:10mm}';
  app.innerHTML = '<div class="no-print ctlsup"><button class="btn ' + (doc.revision ? 's' : 'ok') + '" data-a="revisar"' + (doc.revision ? ' disabled' : '') + '>' + (doc.revision ? '✓ Revisado · ' + esc(doc.revision.folio) : 'Marcar como revisado') + '</button><button class="btn p" data-a="imprimir">Imprimir o guardar PDF</button></div>' +
    '<div class="doc">' + encDoc(doc) + doc.cuerpo() + firmas(doc.elaboro, doc) + '</div>';
  pie('');
}
async function revisarDoc() {
  const doc = SUP.doc;
  try {
    const r = await pedir(S.api, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ accion: 'revisar', persona: S.persona.nombre, h: S.persona.h, reporte: doc.titulo, alcance: doc.alcance, desde: doc.desde, hasta: doc.hasta }) }, 30000);
    if (!r || !r.ok) throw new Error((r && r.error) || 'Sin respuesta');
    doc.revision = r; render(); toast('Revisado con folio ' + r.folio);
  } catch (e) { toast('No se pudo registrar la revisión: ' + e.message); }
}

/* ---------- Acciones del módulo ---------- */
function abrirSub(vista, bor) { S.padre = S.vista; S.bor = bor; S.vista = vista; marcarHistoria(); render(); window.scrollTo(0, 0); }

async function accionSup(a, el) {
  if (a === 'ir') { S.vista = el.dataset.v; if (S.vista !== 'cumpl') cuerpoAncho(false); render(); window.scrollTo(0, 0); return true; }
  if (a === 'modo') { SUP.modo = el.dataset.m; render(); return true; }
  if (a === 'per') {
    const d = Number(el.dataset.d);
    if (SUP.modo === 'anio') SUP.anio += d;
    else if (SUP.modo === 'mes') { SUP.mes += d; if (SUP.mes < 0) { SUP.mes = 11; SUP.anio--; } if (SUP.mes > 11) { SUP.mes = 0; SUP.anio++; } }
    else SUP.lunesSem = sumaDias(SUP.lunesSem, 7 * d);
    render(); return true;
  }
  if (a === 'recargar') { SUP.datos = null; SUP.rango = null; render(); return true; }
  if (a === 'celda') { detalleCelda(el.dataset.eq, el.dataset.k); return true; }
  if (a === 'celdaT') { detalleTarea(el.dataset.t, el.dataset.f); return true; }
  if (a === 'cerrarModal') { const m = document.getElementById('modal'); if (m) m.style.display = 'none'; return true; }
  if (a === 'filtroHall') { SUP.filtroHall = el.dataset.f; render(); return true; }
  if (a === 'recargarHall') { SUP.hall = null; render(); return true; }
  if (a === 'cerrarHall') { abrirSub('cierre', { tipo: 'cierre', folio: el.dataset.folio, tipoC: '', quien: '', fecha: hoyISO(), accion: '', costo: '', foto: '' }); return true; }
  if (a === 'servNuevo') { abrirSub('servNuevo', { tipo: 'servicio', eq: '', proveedor: '', tipo: '', fecha: hoyISO(), resultado: '', proxima: '', notas: '', foto: '', evidNombre: '' }); return true; }
  if (a === 'sSel') { S.bor[el.dataset.c] = el.dataset.o; guardarBorrador(); render(); return true; }
  if (a === 'guardarSup') { await guardarSup(); return true; }
  if (a === 'repTipo') { SUP.rep.tipo = el.dataset.t; render(); return true; }
  if (a === 'repRapido') { const p = periodoRapido(el.dataset.q); SUP.rep.desde = p[0]; SUP.rep.hasta = p[1]; render(); return true; }
  if (a === 'generar') { el.disabled = true; await generarReporte(); el.disabled = false; return true; }
  if (a === 'revisar') { el.disabled = true; await revisarDoc(); return true; }
  if (a === 'imprimir') { window.print(); return true; }
  return false;
}
function entradaSup(el) {
  if (el.dataset.sup === 'grupo') { SUP.grupo = el.value; render(); return true; }
  if (el.dataset.sup === 'anio') { SUP.anio = Number(el.value); render(); return true; }
  if (el.dataset.rep) { SUP.rep[el.dataset.rep] = el.value; return true; }
  if (el.dataset.s && S.bor) {
    S.bor[el.dataset.s] = el.value; guardarBorrador(); pintarPieSup(); // el pie se redibuja aparte; no toca el campo
    return true;
  }
  return false;
}
async function pdfSup(el) {
  const file = el.files && el.files[0]; if (!file) return;
  if (file.size > 8 * 1024 * 1024) { toast('El PDF pesa más de 8 MB. Usa una foto o un PDF más ligero.'); el.value = ''; return; }
  const url = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(file); });
  S.bor.foto = url; S.bor.evidNombre = file.name; guardarBorrador(); render();
}
