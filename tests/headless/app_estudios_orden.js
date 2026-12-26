// 🖼 Imagen y hallazgos con teclado y ratón reales: orden de la lista, foto en conversión, cursor y primer clic (22 dic 2026).
//   node tests/headless/app_estudios_orden.js   (ver run_all.sh). Paciente ficticio.
const fs = require('fs'), path = require('path');
const REPO = path.join(__dirname, '../..');
const { launch } = require(path.join(REPO, 'tests/headless/_browser.js'));
const MOCK = `(() => {
  try{ navigator.serviceWorker.register=function(){ return Promise.resolve({}); }; }catch(_){}
  const KEY='__mock_session';
  sessionStorage.setItem(KEY, JSON.stringify({ access_token:'mock-token-123', refresh_token:'r', user:{ email:'t@t.t' } }));
  localStorage.setItem('pl_user_name', 'Doctor Bravo');
  window.prompt=function(){ return 'Tester'; }; window.alert=function(){}; window.confirm=function(){ return true; };
  const ses=()=>({ data:{ session: JSON.parse(sessionStorage.getItem(KEY)) }, error:null });
  const auth={ getSession: async()=>ses(), onAuthStateChange: ()=>({ data:{ subscription:{ unsubscribe(){} } } }), refreshSession: async()=>ses(), signOut: async()=>({}) };
  const chan={ on(){ return chan; }, subscribe(){ return chan; }, unsubscribe(){ return Promise.resolve('ok'); }, send(){ return Promise.resolve('ok'); } };
  window.supabase={ createClient:()=>({ auth, channel:()=>chan, removeChannel:()=>Promise.resolve('ok'), removeAllChannels:()=>Promise.resolve([]), getChannels:()=>[], realtime:{ setAuth(){} }, storage:{ from:()=>({}) } }) };
  const f=window.fetch; window.fetch=(u,o)=>{ const s=String(u&&u.url||u), i=s.indexOf('/rest/v1/'); return f(i>0?location.origin+s.slice(i):u,o); };
})();`;
const ID = '7e100000-0000-4000-8000-000000000001', HOY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
const clon = (x) => JSON.parse(JSON.stringify(x));
const est = (d) => ({ link: '', tipo: 'RX', file: '', file_name: '', file_type: '', descripcion: d });
const FOTO = { name: 'uno.png', mimeType: 'image/png', buffer: Buffer.from('x') };
(async () => {
  const browser = await launch(), errors = []; let pass = 0, fail = 0, seq = 0;
  const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + ' :: ' + JSON.stringify(x).slice(0, 500)); } };
  const ts = () => new Date(Date.now() + (seq++)).toISOString();
  // Cada caso abre su página: tarjeta enfocada con los estudios `l` de hoy
  const caso = async (l, fn) => {
    const row = { patient_id: ID, app: '', pendientes: '', checklist: {}, lab_history: [], imagen_history: [{ fecha: HOY, estudios: l }], updated_at: ts() };
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, timezoneId: 'America/Mexico_City' }), pg = await ctx.newPage();
    pg.on('pageerror', e => errors.push(String((e && e.stack) || e).slice(0, 200)));
    await pg.route('**/*', async (r) => {
      const u = new URL(r.request().url()), m = r.request().method(), json = (s, o) => r.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(o) });
      if (u.hostname !== '127.0.0.1' || u.pathname.includes('vendor/supabase')) return r.abort();
      if (u.pathname.endsWith('/rest/v1/patients')) return json(200, [{ id: ID, cama: '3-401', exp: '26-97101', nombre: 'FICTICIO UNO', esp: 'CG', estado: 'ESTABLE', dx: 'DX', edad: '40', ingreso: '2026-12-01', seccion: 'PISO' }]);
      if (u.pathname.endsWith('/rest/v1/notes')) { if (m === 'GET') return json(200, [clon(row)]); [].concat(JSON.parse(r.request().postData() || '[]')).forEach(x => { if (x.checklist) x.checklist = Object.assign({}, row.checklist, x.checklist); Object.assign(row, clon(x), { updated_at: ts() }); }); return json(201, [clon(row)]); }
      if (u.pathname.includes('/rest/v1/')) return json(200, []);
      const f = u.pathname === '/index.html' ? path.join(REPO, 'index.html') : path.join(REPO, u.pathname);
      return fs.existsSync(f) && fs.statSync(f).isFile() ? r.fulfill({ path: f }) : r.fulfill({ status: 404, body: '' });
    });
    await pg.addInitScript(MOCK); await pg.goto('http://127.0.0.1:8771/index.html', { waitUntil: 'load', timeout: 90000 });
    await pg.waitForFunction(() => typeof patients !== 'undefined' && patients.length === 1 && Object.keys(noteData).length >= 1, null, { timeout: 60000 }); await pg.waitForTimeout(1200);
    await pg.evaluate((D) => { const k = pid(patients[0]); focusGoTo(k); activeImagenDate[k] = D; _refreshImgSec(k); [...document.querySelectorAll('.estudio-card')].find(c => c.offsetParent !== null).scrollIntoView({ block: 'center' });
      _fotoPrepare = async () => { await new Promise(r => setTimeout(r, window.__tarda || 2500)); return { b64: 'QUJD' }; }; }, HOY); await pg.waitForTimeout(2200);
    const q = async (i, s) => (await pg.evaluateHandle(([i, s]) => [...document.querySelectorAll('.estudio-card')].filter(c => c.offsetParent !== null)[i].querySelector(s), [i, s])).asElement();
    // Si la tarjeta se redibuja entre buscarla y medirla, no hay medida: se vuelve a medir. El clic se da una sola vez.
    const clic = async (i, s) => { let b = null; for (let n = 0; !b && n < 20; n++) { if (n) await pg.waitForTimeout(50); b = await (await q(i, s)).boundingBox(); } if (!b) throw new Error('sin medida: ' + s); await pg.mouse.click(b.x + 10, b.y + 10, { delay: 40 }); };
    const h = { pg, row, clic, espera: (ms) => pg.waitForTimeout(ms), fuera: () => pg.evaluate(() => document.activeElement.blur()),
      escribe: async (i, t, delay) => { await clic(i, '.estudio-desc'); await pg.keyboard.press('End'); await pg.keyboard.type(t, { delay: delay || 15 }); },
      adjunta: async (i) => (await q(i, 'input[type=file]')).setInputFiles(FOTO),
      vivo: async (e) => { if (e) row.imagen_history = [{ fecha: HOY, estudios: e }]; row.updated_at = ts(); await pg.evaluate((r) => { _suppressRealtimeKeys.clear(); handleNoteChange({ eventType: 'UPDATE', new: r }); }, clon(row)); },
      // lo guardado aquí; si la nube no quedó igual, lo dice
      queda: async () => { const f = (x) => x.flatMap(e => e.estudios.map(s => s.descripcion + (s.file ? '[foto]' : ''))).join(' | '), a = f(await pg.evaluate(() => getNote(pid(patients[0])).imagenHistory)), b = f(row.imagen_history); return a === b ? a : a + ' ≠ nube ' + b; } };
    try { await fn(h); } catch (e) { check('caso sin excepción', false, String(e).slice(0, 300)); }
    await ctx.close();
  };
  const igual = async (n, h, v) => { const x = await h.queda(); check(n, x === v, x); };

  await caso([est('PRIMERO'), est('SEGUNDO'), est('TERCERO')], async (h) => { await h.escribe(0, ' X'); await h.fuera(); await h.espera(4500);
    await igual('O1 el estudio editado conserva su lugar', h, 'PRIMERO X | SEGUNDO | TERCERO'); });
  await caso([est(''), est('')], async (h) => { await h.adjunta(1); await h.escribe(0, 'TAC DE TORAX'); await h.clic(1, '.estudio-del'); await h.espera(6000);
    await igual('O2 la foto de un estudio quitado no cae en otro', h, 'TAC DE TORAX'); });
  await caso([est(''), est('')], async (h) => { await h.pg.evaluate(() => { window.__tarda = 1500; }); await h.adjunta(0); await h.escribe(0, 'NEUMOTORAX DERECHO A TENSION', 80); await h.fuera(); await h.espera(3500);
    await igual('O3 la foto que llega mientras se escribe no corta el texto', h, 'NEUMOTORAX DERECHO A TENSION[foto] | '); });
  await caso([est(''), est('')], async (h) => { let n = 0; h.pg.on('filechooser', () => { n++; }); await h.escribe(0, 'TEXTO'); await h.clic(0, '.img-tool-btn'); await h.espera(1500);
    check('O4 después de escribir, el primer clic en Adjuntar abre el selector', n === 1, n); });
  await caso([est('A'), est('B')], async (h) => { await h.escribe(0, ' TEXTO'); await h.clic(1, '.estudio-del'); await h.espera(4000);
    await igual('O5 después de escribir, el primer clic en la X de otro lo quita', h, 'A TEXTO'); });

  await caso([est('')], async (h) => { await h.vivo([]); await h.pg.evaluate((D) => { const k = pid(patients[0]); activeImagenDate[k] = D; addEstudio(k, D); addEstudio(k, D); const c = [...document.querySelectorAll('.estudio-card')].find(c => c.offsetParent !== null); c.scrollIntoView({ block: 'center' }); c.querySelector('.estudio-desc').focus(); }, HOY);
    h.row.imagen_history = [{ fecha: HOY, estudios: [est('SUYO')] }]; h.row.updated_at = ts(); await h.pg.keyboard.type('TORAX MIO TORAX MIO', { delay: 95 }); await h.escribe(1, 'ABDOMEN'); await h.fuera(); await h.espera(5000);
    await igual('P1 describir dos estudios seguidos con uno del compañero en medio: quedan los dos textos', h, 'SUYO | TORAX MIO TORAX MIO | ABDOMEN'); });
  await caso([est(''), est(''), est('')], async (h) => { await h.pg.evaluate(() => { window.__tarda = 4000; }); await h.adjunta(2); await h.clic(0, '.estudio-del'); await h.espera(200); await h.escribe(1, 'TERCERO'); await h.fuera(); await h.espera(6500);
    await igual('P2 foto al tercero, quitar el primero y describir el tercero: la foto sigue en él', h, ' | TERCERO[foto]'); });
  await caso([est('A'), est('B')], async (h) => { await h.escribe(0, ' UNO'); await h.vivo([est('B')]); await h.clic(1, '.estudio-desc'); await h.espera(900); await h.escribe(0, ' DOS'); await h.fuera(); await h.espera(4000);
    await igual('P3 seguir escribiendo en el que el compañero quitó no lo duplica', h, 'B | A UNO DOS'); });
  await caso([est('MIO'), est('VIEJO')], async (h) => { await h.pg.evaluate(() => { window.__tarda = 4000; }); await h.adjunta(0); await h.clic(0, '.estudio-del'); await h.espera(500); await h.pg.evaluate(() => undoLast(pid(patients[0]))); await h.espera(6500);
    await igual('P4 quitar y Regresar mientras se convierte la foto: la foto queda', h, 'MIO[foto] | VIEJO'); });
  await caso([est(''), est('')], async (h) => { let fc = null; h.pg.on('filechooser', (x) => { fc = x; }); await h.escribe(0, 'TEXTO'); await h.clic(0, '.img-tool-btn'); await h.espera(2000);
    const viva = fc && await fc.element().evaluate(e => e.isConnected); if (fc) await fc.setFiles(FOTO); await h.espera(5000); const x = await h.queda();
    check('O6 con el selector abierto la tarjeta no se redibuja y la foto entra', viva && x === 'TEXTO[foto] | ', [viva, x]); });
  check('E1 sin errores de página', !errors.length, errors);
  console.log('\nRESULT APP-ESTUDIOS-ORDEN: ' + pass + ' passed, ' + fail + ' failed');
  await browser.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
