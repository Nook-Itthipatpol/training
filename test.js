/* ===========================================================================
   test.js — regression suite for Training Week
   ===========================================================================
   Run by Claude, not by the user:   npm i jsdom && TZ=Asia/Bangkok node test.js
   Optionally against another build: node test.js "training v61.html"

   Every test named FIX-x pins a bug that was live in v61. Point this file at
   v61 and those tests fail; point it at v62 and they pass. That is the whole
   contract — a fix with no failing-before test is not a fix, it is a hope.
   =========================================================================== */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const FILE = path.resolve(process.argv[2] || path.join(__dirname, 'training v62.html'));

/* ---------------- runner ---------------- */
let pass = 0, fail = 0;
const failures = [];
async function test(name, fn) {
  try { await fn(); pass++; console.log('  ok   ' + name); }
  catch (e) { fail++; failures.push([name, e.message]); console.log('  FAIL ' + name + '\n         ' + e.message); }
}
function eq(got, want, what) {
  const a = JSON.stringify(got), b = JSON.stringify(want);
  if (a !== b) throw new Error((what || 'value') + ': got ' + a + ', want ' + b);
}
function ok(cond, what) { if (!cond) throw new Error(what || 'expected truthy'); }
const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));

/* ---------------- harness ----------------
   A fake window.storage that behaves like the real bridge: string values in,
   {key,value} out, null for a miss. The app's localStorage fallback is never
   exercised here on purpose — it is the path that is hardest to break. */
function makeStore(seed) {
  const mem = new Map(Object.entries(seed || {}));
  return {
    mem,
    api: {
      async get(k) { return mem.has(k) ? { key: k, value: mem.get(k), shared: false } : null; },
      async set(k, v) { mem.set(k, v); return { key: k, value: v, shared: false }; },
      async delete(k) { mem.delete(k); return { key: k, deleted: true }; },
      async list(p) { return { keys: [...mem.keys()].filter(k => !p || k.startsWith(p)) }; }
    }
  };
}

const html = fs.readFileSync(FILE, 'utf8');

async function boot(opts = {}) {
  const errors = [];
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    url: 'https://example.test/',
    beforeParse(win) {
      const s = makeStore(opts.seed);
      win.storage = s.api;
      win.__mem = s.mem;
      for (const [k, v] of Object.entries(opts.local || {})) win.localStorage.setItem(k, v);
      /* freeze the clock. `new Date()` with no args is the app's only reading of
         "now"; every other construction (weekStart+'T12:00:00') must keep
         working, so only the zero-arg form is pinned. */
      if (opts.now) {
        const Real = win.Date;
        const fixed = new Real(opts.now).getTime();
        class FakeDate extends Real {
          constructor(...a) { if (a.length === 0) super(fixed); else super(...a); }
          static now() { return fixed; }
        }
        win.Date = FakeDate;
      }
      win.addEventListener('error', e => errors.push(String((e.error && e.error.stack) || e.message)));
      win.console.error = (...a) => errors.push('console.error: ' + a.join(' '));
    }
  });
  const win = dom.window;
  win.onunhandledrejection = e => errors.push('unhandled rejection: ' + e.reason);
  for (let i = 0; i < 300 && win.document.body.dataset.ready !== '1'; i++) await tick(10);
  return { win, doc: win.document, errors, mem: win.__mem, close: () => dom.window.close() };
}

const STATE = o => JSON.stringify(Object.assign(
  { weekStart: '2026-08-31', checks: {}, weights: {}, metrics: {}, aero: [], bw: '', deload: false }, o));

const input = (win, el, v) => { el.value = v; el.dispatchEvent(new win.Event('input', { bubbles: true })); };

/* =========================================================================
   1 · boot
   ========================================================================= */
async function suiteBoot() {
  console.log('\n[boot]');

  await test('boots clean, paints both tabs, no errors', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    eq(t.doc.body.dataset.ready, '1', 'ready flag');
    eq(t.doc.querySelectorAll('[data-day]').length, 4, 'day cards: Fitness, Home, Home 2, Home 3');
    eq(t.doc.querySelectorAll('[data-item]').length, 19, 'exercise rows');
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(200);
    /* v67/v68: body weight and waist are .hab cards too, after the habits */
    eq(t.doc.querySelectorAll('.hab:not([data-metric])').length, 2, 'habit cards');
    eq([...t.doc.querySelectorAll('.hab[data-metric]')].map(e => e.dataset.metric), ['bw', 'waist'], 'metric cards');
    eq(t.errors, [], 'errors');
    t.close();
  });

  await test('every getElementById target exists on some tab', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const ids = [...new Set([...html.matchAll(/getElementById\('([^']+)'\)/g)].map(m => m[1]))];
    /* some ids are rendered on mount, so the check has to visit every tab
       before deciding an id is dangling. */
    const found = new Set();
    for (const tab of ['week', 'daily']) {
      t.doc.querySelector('[data-tab="' + tab + '"]').click();
      await tick(tab === 'daily' ? 200 : 40);
      ids.forEach(i => { if (t.doc.getElementById(i)) found.add(i); });
    }
    eq(ids.filter(i => !found.has(i)), [], 'missing ids');
    t.close();
  });
}

/* =========================================================================
   2 · pure date maths
   ========================================================================= */
async function suiteDates() {
  console.log('\n[dates]');
  const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
  const win = t.win;

  await test('weekKeyOf matches ISO-8601 over 12 years', async () => {
    const ref = d => {
      const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
      x.setUTCDate(x.getUTCDate() + 4 - (x.getUTCDay() || 7));
      const y0 = new Date(Date.UTC(x.getUTCFullYear(), 0, 1));
      const wk = Math.ceil(((x - y0) / 864e5 + 1) / 7);
      return x.getUTCFullYear() + '-W' + String(wk).padStart(2, '0');
    };
    let bad = 0, n = 0, first = null;
    for (let ms = Date.UTC(2019, 0, 1); ms < Date.UTC(2031, 0, 1); ms += 864e5) {
      const d = new Date(ms + 12 * 3600e3);   /* noon, clear of the 4h roll shift */
      n++;
      if (win.weekKeyOf(d) !== ref(d)) { bad++; first = first || [d.toISOString().slice(0, 10), win.weekKeyOf(d), ref(d)]; }
    }
    ok(n > 4000, 'sample size');
    eq(bad, 0, 'mismatches (first: ' + JSON.stringify(first) + ')');
  });

  await test('the 4am roll hour keeps 00:00–03:59 on the previous day', async () => {
    eq(win.dayKeyOf(new Date('2026-08-31T03:59:00+07:00')), '2026-08-30', 'before roll');
    eq(win.dayKeyOf(new Date('2026-08-31T04:01:00+07:00')), '2026-08-31', 'after roll');
  });

  await test('weekStartOf returns the Monday', async () => {
    eq(win.weekStartOf(new Date('2026-08-31T12:00:00+07:00')), '2026-08-31', 'Monday itself');
    eq(win.weekStartOf(new Date('2026-09-06T12:00:00+07:00')), '2026-08-31', 'Sunday');
  });

  await test('FIX-A · monthKeyBack does not clamp on a 31-day month', async () => {
    ok(typeof win.monthKeyBack === 'function', 'monthKeyBack exists (v62)');
    const d = new Date('2026-03-31T12:00:00+07:00');
    eq(win.monthKeyBack(d, 1), '2026-02', 'Mar 31 minus one month');
    eq(win.monthKeyBack(new Date('2026-05-31T12:00:00+07:00'), 1), '2026-04', 'May 31');
    /* 24 distinct keys, which is what buildDump walks */
    const base = new Date('2026-08-31T12:00:00+07:00');
    const keys = Array.from({ length: 24 }, (_, i) => win.monthKeyBack(base, i));
    eq(new Set(keys).size, 24, 'distinct months in a 24-step walk');
  });

  await test('num() rejects half-typed values', async () => {
    eq(win.num(''), null, 'empty'); eq(win.num(null), null, 'null');
    eq(win.num('abc'), null, 'text'); eq(win.num('5.'), 5, 'trailing dot'); eq(win.num('0'), 0, 'zero');
  });

  t.close();
}

/* =========================================================================
   3 · archive / rollover
   ========================================================================= */
async function suiteRollover() {
  console.log('\n[rollover]');

  await test('a stale week is archived and the new week starts clean', async () => {
    const t = await boot({
      now: '2026-08-31T09:00:00+07:00',
      seed: { 'trainweek:v11': STATE({ weekStart: '2026-08-24', checks: { h2: true }, weights: { h2: '40' }, aero: [{ s: 'a1', d: 1, t: 'run', min: '30', km: '5' }], bw: '70' }) }
    });
    const shard = JSON.parse(t.mem.get('trainweek:hist:2026'));
    const wk = Object.keys(shard.weeks)[0];
    eq(shard.weeks[wk].items, { h2: { done: 1, w: 40 } }, 'archived items');
    eq(shard.weeks[wk].aero, [{ t: 'run', d: 1, min: 30, km: 5 }], 'archived aero');
    /* v67: body weight lives on the daily log, not the week — a leftover
       state.bw from an older build is not carried into the archive */
    eq(shard.weeks[wk].bw, undefined, 'no weekly body weight archived');
    eq(JSON.parse(t.mem.get('trainweek:v11')).weekStart, '2026-08-31', 'new week start');
    eq(JSON.parse(t.mem.get('trainweek:hist:index')).years, [2026], 'year index');
    eq(t.errors, [], 'errors');
    t.close();
  });

  await test('a week with nothing in it is not archived', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00', seed: { 'trainweek:v11': STATE({ weekStart: '2026-08-24' }) } });
    ok(!t.mem.get('trainweek:hist:2026'), 'no shard written');
    t.close();
  });

  await test('an already-archived week is never overwritten', async () => {
    const t = await boot({
      now: '2026-08-31T09:00:00+07:00',
      seed: {
        'trainweek:v11': STATE({ weekStart: '2026-08-24', checks: { h2: true }, weights: { h2: '99' } }),
        'trainweek:hist:index': JSON.stringify({ years: [2026] }),
        'trainweek:hist:2026': JSON.stringify({ v: 1, weeks: { '2026-W35': { week: '2026-W35', items: { h2: { done: 1, w: 40 } } } } })
      }
    });
    const shard = JSON.parse(t.mem.get('trainweek:hist:2026'));
    eq(shard.weeks['2026-W35'].items.h2.w, 40, 'existing week untouched');
    t.close();
  });

  await test('a current week is left alone', async () => {
    const t = await boot({ now: '2026-09-02T09:00:00+07:00', seed: { 'trainweek:v11': STATE({ weekStart: '2026-08-31', checks: { h2: true } }) } });
    eq(t.win.eval('JSON.stringify(state.checks)'), '{"h2":true}', 'checks survive');
    ok(!t.mem.get('trainweek:hist:2026'), 'nothing archived');
    t.close();
  });
}

/* =========================================================================
   4 · resistance tab
   ========================================================================= */
async function suiteWeek() {
  console.log('\n[resistance]');

  await test('a checkbox writes state', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const cb = t.doc.querySelector('[data-check]');
    cb.click(); await tick(20);
    eq(t.win.eval('state.checks["' + cb.dataset.check + '"]'), true, 'checked');
    eq(cb.getAttribute('aria-pressed'), 'true', 'aria');
    ok(!t.doc.querySelector('.prog'), 'no per-card progress bar is rendered');
    t.close();
  });

  await test('"Finish the day" dims the header without ticking any exercise', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const day = t.doc.querySelector('[data-day="0"]');
    const cb = day.querySelector('[data-check]');
    const sd = day.querySelector('[data-stopday]');
    ok(sd.closest('.grp') === day.querySelector('.grp:last-of-type'), 'sits in its own group at the bottom');
    ok(!day.classList.contains('done'), 'not done at start');
    sd.click(); await tick(400);
    ok(day.classList.contains('done'), 'dimmed once finished');
    ok(sd.classList.contains('on'), 'box lit');
    eq(sd.getAttribute('aria-pressed'), 'true', 'aria');
    eq(t.win.eval('state.checks["' + cb.dataset.check + '"]'), undefined, 'no exercise was ticked');
    eq(JSON.parse(t.mem.get('trainweek:v11')).stopped, { '0': true }, 'persisted');
    sd.click(); await tick(20);
    ok(!day.classList.contains('done'), 'un-dimmed once reopened');
    ok(!sd.classList.contains('on'), 'box cleared');
    eq(sd.getAttribute('aria-pressed'), 'false', 'aria cleared');
    t.close();
  });

  await test('one superset box ticks every exercise in the pair, and untick clears it', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const g = t.doc.querySelector('[data-gcheck]');
    const ids = g.dataset.gcheck.split(',');
    eq(ids, ['v74curl','v90dboverhead'], 'the Home 2 curl + overhead extension pair');
    g.click(); await tick(20);
    for (const id of ids) eq(t.win.eval('state.checks["' + id + '"]'), true, 'ticked ' + id);
    eq(t.doc.querySelector('[data-gcheck]').getAttribute('aria-pressed'), 'true', 'group aria');
    t.doc.querySelector('[data-gcheck]').click(); await tick(20);
    for (const id of ids) eq(t.win.eval('state.checks["' + id + '"]'), false, 'cleared ' + id);
    t.close();
  });

  await test('a half-done superset completes rather than clears', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const g = t.doc.querySelector('[data-gcheck]');
    const ids = g.dataset.gcheck.split(',');
    t.win.eval('state.checks["' + ids[0] + '"]=true');
    g.click(); await tick(20);
    for (const id of ids) eq(t.win.eval('state.checks["' + id + '"]'), true, 'completed ' + id);
    t.close();
  });

  await test('typing a weight ticks the exercise and persists it', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const w = t.doc.querySelector('[data-wt]');
    input(t.win, w, '42.5'); await tick(400);
    eq(t.win.eval('state.weights["' + w.dataset.wt + '"]'), '42.5', 'in memory');
    eq(JSON.parse(t.mem.get('trainweek:v11')).weights[w.dataset.wt], '42.5', 'on disk');
    eq(t.win.eval('state.checks["' + w.dataset.wt + '"]'), true, 'auto-ticked');
    t.close();
  });

  await test('clearing a mistyped weight does not untick', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const w = t.doc.querySelector('[data-wt]');
    input(t.win, w, '40'); await tick(20);
    input(t.win, w, ''); await tick(20);
    eq(t.win.eval('state.checks["' + w.dataset.wt + '"]'), true, 'still ticked');
    t.close();
  });

  await test('deload applies the remaining rules and removes every weight field', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    t.doc.getElementById('dltoggle').click(); await tick(40);
    eq(t.win.eval('state.deload'), true, 'flag');
    eq(t.doc.querySelectorAll('.item.cut').length, 0, 'deferred exercises have no cut rows');
    eq(t.doc.querySelectorAll('[data-wt]').length, 0, 'no weight inputs');
    eq(t.doc.getElementById('weekbar').hidden, false, 'deload banner');
    t.close();
  });

  await test('FIX-G · no group checkbox is rendered with nothing behind it', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    t.doc.getElementById('dltoggle').click(); await tick(40);
    const empties = [...t.doc.querySelectorAll('[data-gcheck]')].filter(b => !b.dataset.gcheck);
    eq(empties.length, 0, 'dead group boxes');
    t.close();
  });
}

/* =========================================================================
   5 · aerobic tab removed (v82) + resistance extras
   ========================================================================= */
async function suiteAero() {
  console.log('\n[aerobic removed · resistance extras]');

  await test('v82 · only Resistance and Routines tabs remain', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    eq([...t.doc.querySelectorAll('[role="tab"]')].map(b => b.textContent), ['Resistance', 'Routines'], 'tabs');
    ok(!t.doc.getElementById('pane-aero'), 'no aerobic pane');
    eq(t.win.eval('typeof buildAero'), 'undefined', 'no aerobic builder');
    eq(t.errors, [], 'errors');
    t.close();
  });

  await test('v82 · a device last left on the Aerobic tab opens Resistance', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00', local: { 'ui:tab': JSON.stringify({ id: 'aero' }) } });
    eq(t.doc.querySelector('[aria-selected="true"]').dataset.tab, 'week', 'falls back to the first tab');
    ok(t.doc.getElementById('pane-week').classList.contains('on'), 'resistance pane shown');
    eq(t.errors, [], 'errors');
    t.close();
  });

  await test('v82 · logged aerobic sessions are kept, not deleted', async () => {
    const aero = [{ s: 'a1', d: 1, t: 'run', min: '30', km: '5' }];
    const t = await boot({ now: '2026-08-31T09:00:00+07:00', seed: { 'trainweek:v11': STATE({ aero }) } });
    input(t.win, t.doc.querySelector('[data-wt]'), '40'); await tick(400);
    eq(JSON.parse(t.mem.get('trainweek:v11')).aero, aero, 'state.aero survives a save');
    eq(t.errors, [], 'errors');
    t.close();
  });

  await test('v83 routine has the requested names, order, doses, and stable IDs', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const txt = t.win.eval('planListText()');
    eq(t.win.eval('PLAN.map(d=>d.title)'), ['Fitness','Home','Home 2','Home 3'], 'card titles');
    ok(t.win.eval('PLAN.every(d=>!("dow" in d))'), 'cards carry no weekday');
    eq(t.win.eval('PLAN.map(d=>d.items.map(it=>it.name))'), [
      ['Incline Bench Press','Cable Crossover','Face Pull','Lat Pulldown','Cable Y-Raise'],
      ['Incline DB Press','Prone Y-Raise','DB Lateral Raise','Standing Calf Raise','Single-Leg Step-Down'],
      ['1-Arm DB Row','Incline DB Curl','DB Overhead Extension','Wrist Roller'],
      ['Reverse Curl → Hammer-Curl','Suitcase Carry','Neck Flexion','Neck Lateral Flexion','Side-Lying Hip Abduction']
    ], 'card order');
    eq(t.win.eval('PLAN.map(d=>d.items.map(it=>it.dose))'), [
      ['2 × 6–10','2 × 8–12','3 × 12–20','3 × 8–12','3 × 12–20'],
      ['3 × 8–12','2 × 12–20','3 × 12–20','3 × 10–15','3 × 10–15'],
      ['3 × 8–12','3 × 8–15','3 × 10–15','3 × 2–3'],
      ['3 × 8–15','2 × 30–60 sec','2 × 12–20','2 × 12–20','2 × 12–20 /side']
    ], 'doses');
    eq(t.win.eval('PLAN.map(d=>d.items.map(it=>it.ss||null))'), [
      [null,null,null,null,null],
      [null,null,null,null,null],
      [null,'A','A',null],
      [null,null,null,null,null]
    ], 'one superset: Incline DB Curl + DB Overhead Extension');
    eq(t.win.eval('PLAN.map(d=>d.items.map(it=>it.id))'), [
      ['v83inclinebench','v78crossover','v83facepull','h34','v81cabley'],
      ['e14','v83pronery','h3','v83calf','v78stepdown'],
      ['h36','v74curl','v90dboverhead','v89wristroller'],
      ['h32','h5','n2','v83necklat','v91sidelyingabd']
    ], 'kept exercises keep their IDs; new movements use new IDs');
    ok(t.win.eval("PLAN.flatMap(d=>d.items).filter(it=>it.id==='h34').every(it=>it.note.includes('โดยไม่พัก'))"), 'retained movements keep their technique cues');
    eq([...t.doc.querySelectorAll('[data-gcheck]')].length, 1, 'one superset box renders');
    ok(!txt.includes('DB RDL') && !txt.includes('Single-Arm Seated Cable Fly') && !txt.includes('Smith Squat'), 'deferred exercises are absent from the plan');
    t.close();
  });

  await test('v83 · cards are headed by title only and none is marked as today', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    eq([...t.doc.querySelectorAll('.day .title')].map(x => x.textContent), ['Fitness','Home','Home 2','Home 3'], 'card headers');
    eq(t.doc.querySelectorAll('.day.today').length, 0, 'no card is highlighted for the weekday');
    eq(t.errors, [], 'errors');
    t.close();
  });

  await test('v78 · moved exercises keep logs and new movements cannot inherit retired records', async () => {
    const weights = { e14: '30', h32: '15', v79wrist: '8', h36: '25', v74curl: '12', t1: '70', h26: '25', h35: '40', e4: '20' };
    const reps = { e14: '11', h36: '10', h32: '12', v79wrist: '15', v74curl: '10', t1: '8', h35: '9' };
    const history = JSON.stringify({ v: 1, weeks: {
      '2026-W34': { week: '2026-W34', items: { e14: { done: 1, w: 28, r: 10 }, t1: { done: 1, w: 65 }, h26: { done: 1, w: 25 } } }
    } });
    const t = await boot({ now: '2026-08-31T09:00:00+07:00', seed: {
      'trainweek:v11': STATE({ weights, reps }),
      'trainweek:hist:index': JSON.stringify({ years: [2026] }),
      'trainweek:hist:2026': history
    } });
    for (const [id, day] of [['e14','1'],['h36','2'],['h32','3']]) {
      const field = t.doc.querySelector('[data-wt="'+id+'"]');
      eq(field.closest('[data-day]').dataset.day, day, 'moved to requested day: '+id);
      eq(field.value, weights[id], 'weight retained: '+id);
      eq(t.doc.querySelector('[data-rp="'+id+'"]').value, reps[id], 'reps retained: '+id);
    }
    ok(t.doc.querySelector('[data-item="e14"]').nextElementSibling.textContent.includes('28 kg · 10 reps'), 'row history follows its move');
    for (const id of ['t1','h26','h35','e4','h28','v74cablelat','v79wrist','n1','n3','v79cablelat']) {
      ok(!t.doc.querySelector('[data-item="'+id+'"]'), 'retired slot absent: '+id);
    }
    for (const id of ['v83inclinebench','v83facepull','v83calf','v83pronery','v83necklat','v89wristroller','v90dboverhead','v78stepdown']) {
      eq(t.doc.querySelector('[data-wt="'+id+'"]').value, '', 'new weight starts empty: '+id);
      eq(t.doc.querySelector('[data-rp="'+id+'"]').value, '', 'new reps start empty: '+id);
    }
    eq(t.win.eval('JSON.stringify(state.weights)'), JSON.stringify(weights), 'retired and moved weights remain stored');
    eq(t.mem.get('trainweek:hist:2026'), history, 'historical records remain unchanged');
    t.close();
  });

  await test('the copied exercise list suffixes each resistance name with its dose', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const txt = t.win.eval('planListText()');
    ok(txt.includes('- Incline Bench Press — 2 × 6–10'), 'name first, sets × reps suffixed, bulleted');
    ok(!txt.includes('Warm-up —'), 'Warm-up is absent from the plan');
    eq(t.win.eval(`PLAN.map(d=>d.items.some(it=>it.name==='Warm-up'))`), [false,false,false,false],
      'no resistance day contains a Warm-up item');
    t.close();
  });

  await test('the copied exercise list writes each superset as one bulleted line', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const txt = t.win.eval('planListText()');
    ok(txt.startsWith('# Fitness\n- Incline Bench Press — 2 × 6–10\n- Cable Crossover — 2 × 8–12\n- Face Pull — 3 × 12–20\n- Lat Pulldown — 3 × 8–12\n- Cable Y-Raise — 3 × 12–20\n\n# Home'), 'Fitness order and doses');
    ok(txt.includes('\n\n# Home\n- Incline DB Press — 3 × 8–12\n- Prone Y-Raise — 2 × 12–20\n- DB Lateral Raise — 3 × 12–20\n- Standing Calf Raise — 3 × 10–15\n- Single-Leg Step-Down — 3 × 10–15\n\n# Home 2'), 'Home order and doses');
    ok(txt.includes('\n\n# Home 2\n- 1-Arm DB Row — 3 × 8–12\n- Superset A: Incline DB Curl — 3 × 8–15 + DB Overhead Extension — 3 × 10–15\n- Wrist Roller — 3 × 2–3\n\n# Home 3'), 'Home 2 order, doses and the one superset');
    ok(txt.endsWith('\n\n# Home 3\n- Reverse Curl → Hammer-Curl — 3 × 8–15\n- Suitcase Carry — 2 × 30–60\n- Neck Flexion — 2 × 12–20\n- Neck Lateral Flexion — 2 × 12–20\n- Side-Lying Hip Abduction — 2 × 12–20'), 'Home 3 order and doses');
    t.win.eval("PLAN[3].items[2].ss='A'; PLAN[3].items[3].ss='A'");
    ok(t.win.eval('planListText()').includes('- Superset A: Neck Flexion — 2 × 12–20 + Neck Lateral Flexion — 2 × 12–20'), 'a superset still collapses to one line');
    t.win.eval("PLAN[3].items[2].ss=null; PLAN[3].items[3].ss=null");
    eq((txt.match(/Superset /g)||[]).length, 1, 'exactly one superset in the copied list');
    t.close();
  });

  await test('the what-to-add panel opens, lists both queues, and toggles shut', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const btn = t.doc.getElementById('addlist');
    ok(btn, 'the footer carries a what-to-add link');
    eq(btn.getAttribute('aria-expanded'), 'false', 'starts collapsed');
    btn.click(); await tick(10);
    const io = t.doc.getElementById('io');
    ok(!io.hidden, 'the io panel is shown');
    eq(btn.getAttribute('aria-expanded'), 'true', 'the link reports itself open');
    const heads = [...io.querySelectorAll('.addh')].map(x => x.textContent);
    eq(heads, ['Add when ready to add volume', 'Add when its problem arise'], 'both queues, in order');
    const names = [...io.querySelectorAll('.addul li')].map(x => x.textContent);
    eq(names, ['DB Fly','Single-Arm Seated Cable Fly','Copenhagen Plank',
      'Hammer Curl','Lying Leg Raises → Tuck Dragon Flag → Dragon Flag',
      'Sliding Hamstring Curl','Cable Leg Extension',
      'Seated Cable Leg Curl','Single-Arm Cable Row','DB RDL',
      'Reverse Pec Deck Machine','Roman Chair Hold','Chest-Supported Row',
      'Reverse Cable Crossover','Flat Barbell Press','Overhead Cable Triceps Extension',
      'Cable Crunch','Roman Chair Back Extension','Wrist Extension',
      'Neck Extension','Smith Squat','Push-Up Plus','External Rotation'], 'both queues contain the updated exercises');
    ok(!io.querySelector('.addul input, .addul button'), 'nothing in the list is tickable');
    btn.click(); await tick(10);
    ok(io.hidden, 'a second press closes it');
    eq(btn.getAttribute('aria-expanded'), 'false', 'and the link says so');
    eq(t.errors, [], 'errors');
    t.close();
  });

  await test('what-to-add and export share one panel, so opening one closes the other', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    t.doc.getElementById('addlist').click(); await tick(10);
    t.doc.getElementById('export').click(); await tick(50);
    eq(t.doc.getElementById('addlist').getAttribute('aria-expanded'), 'false', 'what-to-add reports closed');
    eq(t.doc.getElementById('export').getAttribute('aria-expanded'), 'true', 'export reports open');
    ok(!t.doc.getElementById('io').querySelector('.addh'), 'the add lists are gone from the panel');
    t.close();
  });

  await test('only one resistance day or What to add is open', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const heads = [...t.doc.querySelectorAll('[data-toggle]')];
    const add = t.doc.getElementById('addlist');
    const open = () => heads.map(h => h.getAttribute('aria-expanded'));
    heads[0].click(); eq(open(), ['true','false','false','false'], 'Fitness opens');
    heads[1].click(); eq(open(), ['false','true','false','false'], 'Home closes Fitness');
    heads[2].click(); eq(open(), ['false','false','true','false'], 'Home 2 closes Home');
    heads[3].click(); eq(open(), ['false','false','false','true'], 'Home 3 closes Home 2');
    add.click(); eq(open(), ['false','false','false','false'], 'What to add closes Home 3');
    eq(add.getAttribute('aria-expanded'), 'true', 'What to add opens');
    heads[0].click(); eq(open(), ['true','false','false','false'], 'Fitness reopens');
    eq(add.getAttribute('aria-expanded'), 'false', 'Fitness closes What to add');
    ok(t.doc.getElementById('io').hidden, 'the add panel is hidden');
    heads[0].click(); eq(open(), ['false','false','false','false'], 'pressing an open day closes it');
    t.close();
  });

  await test('the copied exercise list uses markdown headers and bullets, and excludes cardio', async () => {
    const t = await boot({
      now: '2026-08-31T09:00:00+07:00',
      seed: { 'trainweek:v11': STATE({ aero: [{ s: 'a1', d: 1, t: 'incline', min: '45', kmh: '5.5', grade: '10' }] }) }
    });
    const txt = t.win.eval('planListText()');
    ok(/^# Fitness\n/.test(txt), 'card title is an h1 header');
    ok(!/Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday/.test(txt), 'no weekday appears in the list');
    ok(!txt.includes('Incline walk'), 'aerobic/cardio sessions are excluded from the list');
    eq((txt.match(/^# /gm)||[]).length, 4, 'one header per card');
    t.close();
  });

}

/* =========================================================================
   6 · routines tab
   ========================================================================= */
async function suiteDaily() {
  console.log('\n[routines]');

  await test('tapping a cell writes the day shard', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(200);
    const b = t.doc.querySelector('[data-hab]');
    const id = b.dataset.hab, day = b.dataset.day;
    b.click(); await tick(300);
    eq(JSON.parse(t.mem.get('daily:log:' + day.slice(0, 7))).days[day][id], 1, 'stored');
    t.close();
  });

  await test('two taps inside one round trip do not erase each other', async () => {
    /* mid-month, so every cell in the visible week lives in the same shard —
       this is the coalescing bug v50 fixed, and the regression guard for it. */
    const t = await boot({ now: '2026-08-12T09:00:00+07:00', seed: { 'trainweek:v11': STATE({ weekStart: '2026-08-10' }) } });
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(200);
    const pick = i => [...t.doc.querySelectorAll('[data-hab]')].filter(b => b.dataset.day.startsWith('2026-08'))[i];
    const a = pick(0), b = pick(1);
    const keyA = [a.dataset.hab, a.dataset.day], keyB = [b.dataset.hab, b.dataset.day];
    a.click();                                   /* second tap lands inside the first write */
    pick(1).click();
    await tick(500);
    const days = JSON.parse(t.mem.get('daily:log:2026-08')).days;
    eq(days[keyA[1]][keyA[0]], 1, 'first tap survived');
    eq(days[keyB[1]][keyB[0]], 1, 'second tap survived');
    t.close();
  });

  await test('a quality score writes, and tapping the lit number clears it', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(200);
    const s = t.doc.querySelector('[data-score][data-v="4"]');
    s.click(); await tick(300);
    eq(t.win.eval('dayLog[dayKeyOf(now())]["' + s.dataset.score + '"].score'), 4, 'set');
    t.doc.querySelector('[data-score][data-v="4"]').click(); await tick(300);
    eq(t.win.eval('typeof (dayLog[dayKeyOf(now())]["' + s.dataset.score + '"]||{}).score'), 'undefined', 'cleared');
    t.close();
  });

  await test('FIX-A · the previous month is loaded on the 29th-31st', async () => {
    /* 29 Mar 2026: setMonth(-1) asks for 29 Feb, which does not exist in a
       non-leap year, so the old code overflowed forward to 1 Mar and read the
       CURRENT month twice. The 30-day density window reaches back to 27 Feb, so
       the miss is visible in the number on the card as well as in dayLog. */
    const t = await boot({
      now: '2026-03-29T09:00:00+07:00',
      seed: {
        'trainweek:v11': STATE({ weekStart: '2026-03-23' }),
        'daily:log:2026-02': JSON.stringify({ v: 1, days: { '2026-02-27': { x3: 1 }, '2026-02-28': { x3: 1 } } }),
        'daily:log:2026-03': JSON.stringify({ v: 1, days: { '2026-03-28': { x3: 1 } } })
      }
    });
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(300);
    eq(JSON.parse(t.win.eval('JSON.stringify(Object.keys(dayLog).sort())')),
       ['2026-02-27', '2026-02-28', '2026-03-28'], 'February is present');
    /* the window is the 30 days ending today: 28 Feb – 29 Mar. 27 Feb is loaded
       into dayLog but sits one day outside it, which is why this is 2 and not 3. */
    eq(t.doc.querySelector('.density').textContent.trim(), '2 / 30', '30-day density');
    t.close();
  });

  await test('FIX-A · the same miss on the 31st, where the window shows only dayLog', async () => {
    const t = await boot({
      now: '2026-03-31T09:00:00+07:00',
      seed: {
        'trainweek:v11': STATE({ weekStart: '2026-03-30' }),
        'daily:log:2026-02': JSON.stringify({ v: 1, days: { '2026-02-25': { x3: 1 } } }),
        'daily:log:2026-03': JSON.stringify({ v: 1, days: { '2026-03-30': { x3: 1 } } })
      }
    });
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(300);
    eq(JSON.parse(t.win.eval('JSON.stringify(Object.keys(dayLog).sort())')),
       ['2026-02-25', '2026-03-30'], 'February is present');
    t.close();
  });
}

/* =========================================================================
   7 · export / import
   ========================================================================= */
async function suiteTransfer() {
  console.log('\n[transfer]');

  await test('FIX-B · an export on the 31st covers 24 distinct months', async () => {
    const seed = { 'trainweek:v11': STATE({}) };
    for (let m = 1; m <= 12; m++) seed['daily:log:2026-' + String(m).padStart(2, '0')] = JSON.stringify({ v: 1, days: { ['2026-' + String(m).padStart(2, '0') + '-10']: { x1: 1 } } });
    const t = await boot({ now: '2026-08-31T09:00:00+07:00', seed });
    t.doc.getElementById('export').click(); await tick(400);
    const dump = JSON.parse(t.doc.getElementById('ioout').value);
    const months = Object.keys(dump.daily).sort();
    eq(months, ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08'], 'every stored month present');
    eq(t.errors, [], 'errors');
    t.close();
  });

  await test('export then import round-trips history and daily log', async () => {
    const dump = {
      exported: '2026-08-01T00:00:00Z', app: 'training-week-v52',
      current: { weekStart: '2026-08-31', checks: { h2: true }, weights: { h2: '55' }, metrics: {}, aero: [], bw: '71', deload: false },
      history: { 2026: { v: 1, weeks: { '2026-W20': { week: '2026-W20', items: { h2: { done: 1, w: 50 } } } } } },
      daily: { '2026-08': { v: 1, days: { '2026-08-05': { x3: 1 } } } }
    };
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    t.doc.getElementById('import').click(); await tick(40);
    t.doc.getElementById('ioin').value = JSON.stringify(dump);
    t.doc.querySelector('[data-iocheck]').click(); await tick(40);
    t.doc.querySelector('[data-iogo]').click(); await tick(600);
    eq(t.win.eval('state.weights.h2'), '55', 'current week');
    eq(t.win.eval('state.checks.h2'), true, 'current week ticks');
    eq(JSON.parse(t.mem.get('daily:log:2026-08')).days['2026-08-05'], { x3: 1 }, 'daily log');
    eq(t.win.eval('histRecs.length'), 1, 'history');
    eq(t.errors, [], 'errors');
    t.close();
  });

  await test('import refuses foreign and malformed JSON', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    t.doc.getElementById('import').click(); await tick(40);
    t.doc.getElementById('ioin').value = '{not json';
    t.doc.querySelector('[data-iocheck]').click(); await tick(40);
    ok(/not readable/i.test(t.doc.querySelector('[data-iomsg]').textContent), 'malformed rejected');
    t.doc.getElementById('ioin').value = '{"app":"something-else"}';
    t.doc.querySelector('[data-iocheck]').click(); await tick(40);
    ok(/not an export/i.test(t.doc.querySelector('[data-iomsg]').textContent), 'foreign rejected');
    t.close();
  });

  await test('FIX-E · import writes a numeric, deduped year index', async () => {
    const t = await boot({
      now: '2026-08-31T09:00:00+07:00',
      seed: { 'trainweek:v11': STATE({}), 'trainweek:hist:index': JSON.stringify({ years: ['2026'] }) }
    });
    t.doc.getElementById('import').click(); await tick(40);
    t.doc.getElementById('ioin').value = JSON.stringify({
      app: 'training-week-v62', exported: '2026-08-01',
      history: { 2026: { v: 1, weeks: { '2026-W21': { week: '2026-W21', items: {} } } } }, daily: {}
    });
    t.doc.querySelector('[data-iocheck]').click(); await tick(40);
    t.doc.querySelector('[data-iogo]').click(); await tick(600);
    eq(JSON.parse(t.mem.get('trainweek:hist:index')).years, [2026], 'one numeric year');
    t.close();
  });
}

/* =========================================================================
   8 · durability — the bugs that lose data quietly
   ========================================================================= */
async function suiteDurability() {
  console.log('\n[durability]');

  await test('FIX-C · backgrounding flushes a weight typed 100ms ago', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const w = t.doc.querySelector('[data-wt]');
    input(t.win, w, '42');
    await tick(100);                                  /* inside the 300ms debounce */
    Object.defineProperty(t.doc, 'hidden', { value: true, configurable: true });
    t.doc.dispatchEvent(new t.win.Event('visibilitychange'));
    await tick(20);                                   /* iOS would suspend timers here */
    const stored = JSON.parse(t.mem.get('trainweek:v11') || '{}').weights || {};
    eq(stored[w.dataset.wt], '42', 'written before the timer could have fired');
    t.close();
  });

  await test('FIX-C · pagehide flushes too', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const w = t.doc.querySelector('[data-wt]');
    input(t.win, w, '37');
    await tick(50);
    t.win.dispatchEvent(new t.win.Event('pagehide'));
    await tick(20);
    eq((JSON.parse(t.mem.get('trainweek:v11') || '{}').weights || {})[w.dataset.wt], '37', 'stored');
    t.close();
  });

  await test('FIX-C · backgrounding flushes a habit field too', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(200);
    const f = t.doc.querySelector('[data-hf]');
    input(t.win, f, '15');
    await tick(100);
    Object.defineProperty(t.doc, 'hidden', { value: true, configurable: true });
    t.doc.dispatchEvent(new t.win.Event('visibilitychange'));
    await tick(60);
    const day = t.win.eval('dayKeyOf(now())');
    const sh = JSON.parse(t.mem.get('daily:log:' + day.slice(0, 7)) || '{}');
    eq(((sh.days || {})[day] || {})[f.dataset.hf].min, 15, 'habit field written');
    t.close();
  });

  await test('FIX-D · a corrupt dump does not crash the app or silence writes', async () => {
    const t = await boot({
      now: '2026-08-31T09:00:00+07:00',
      seed: {
        'trainweek:v11': JSON.stringify({ weekStart: '2026-08-31', checks: null, weights: 'oops', metrics: 0, aero: [null, { s: 'a1', d: 1, t: 'run', min: '20' }, 'junk'], bw: {}, deload: 1 })
      }
    });
    eq(t.doc.body.dataset.ready, '1', 'still booted');
    eq(t.win.eval('typeof state.weights'), 'object', 'weights coerced to an object');
    eq(t.win.eval('state.aero.length'), 1, 'junk aero entries dropped');
    eq(t.win.eval("'bw' in state"), false, 'retired body-weight field dropped');
    eq(t.errors, [], 'no errors');
    /* and a weight typed after loading a corrupt blob must actually stick */
    t.doc.querySelector('[data-tab="week"]').click(); await tick(40);
    const w = t.doc.querySelector('[data-wt]');
    if (w) { input(t.win, w, '33'); await tick(400); eq(t.win.eval('state.weights["' + w.dataset.wt + '"]'), '33', 'weight written'); }
    t.close();
  });

  await test('FIX-E · a duplicated year in the index does not duplicate history', async () => {
    const t = await boot({
      now: '2026-08-31T09:00:00+07:00',
      seed: {
        'trainweek:v11': STATE({}),
        'trainweek:hist:index': JSON.stringify({ years: ['2026', 2026] }),
        'trainweek:hist:2026': JSON.stringify({ v: 1, weeks: { '2026-W30': { week: '2026-W30', items: { h2: { done: 1, w: 40 } }, aero: [{ t: 'incline', min: 50 }] } } })
      }
    });
    eq(t.win.eval('histRecs.length'), 1, 'one record');
    eq(t.win.eval('histRecs.map(r=>r.week).join(",")'), '2026-W30', 'one week');
    t.close();
  });

  await test('an unreadable shard for the current year freezes the rollover and says so', async () => {
    const t = await boot({
      now: '2026-08-31T09:00:00+07:00',
      seed: {
        'trainweek:v11': STATE({ weekStart: '2026-08-24', checks: { h2: true } }),
        'trainweek:hist:index': JSON.stringify({ years: [2026] })
        /* the 2026 shard the index promises is missing */
      }
    });
    eq(t.win.eval('histOK'), false, 'failed closed');
    eq(t.win.eval('state.weekStart'), '2026-08-24', 'week stays open');
    ok(/History incomplete/.test(t.doc.getElementById('dlintro').textContent), 'warning shown');
    t.close();
  });

  await test('an unreadable OLD shard does not freeze the rollover', async () => {
    const t = await boot({
      now: '2026-08-31T09:00:00+07:00',
      seed: {
        'trainweek:v11': STATE({ weekStart: '2026-08-24', checks: { h2: true } }),
        'trainweek:hist:index': JSON.stringify({ years: [2024, 2026] }),
        'trainweek:hist:2026': JSON.stringify({ v: 1, weeks: {} })
      }
    });
    eq(t.win.eval('histOK'), true, 'not frozen');
    eq(t.win.eval('state.weekStart'), '2026-08-31', 'rolled over');
    t.close();
  });
}

/* =========================================================================
   9 · markup contracts
   ========================================================================= */
async function suiteMarkup() {
  console.log('\n[markup]');

  await test('no duplicate element ids anywhere', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const check = where => {
      const seen = new Set(), dup = [];
      t.doc.querySelectorAll('[id]').forEach(el => { if (seen.has(el.id)) dup.push(el.id); seen.add(el.id); });
      eq(dup, [], 'duplicates on ' + where);
    };
    check('week');
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(200); check('daily');
    t.close();
  });

  await test('every plan id has a deload rule or falls through to the default', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const bad = t.win.eval(`(()=>{const out=[];for(const d of PLAN)for(const it of d.items){const r=deloadOf(it);if(!r||(!r.dose&&!r.skip))out.push(it.id);}return JSON.stringify(out);})()`);
    eq(JSON.parse(bad), [], 'items with no deload outcome');
    t.close();
  });

  await test('no deload rule points at an id that left the plan', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const orphans = t.win.eval(`(()=>{const ids=new Set();for(const d of PLAN)for(const it of d.items)ids.add(it.id);return JSON.stringify(Object.keys(DELOAD_RULES).filter(k=>!ids.has(k)));})()`);
    eq(JSON.parse(orphans), [], 'dead deload rules');
    t.close();
  });

  await test('plan ids are unique', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const dup = t.win.eval(`(()=>{const s=new Set(),d=[];for(const x of PLAN)for(const it of x.items){if(s.has(it.id))d.push(it.id);s.add(it.id);}return JSON.stringify(d);})()`);
    eq(JSON.parse(dup), [], 'duplicate exercise ids');
    t.close();
  });

  await test('the tabs are wired to their panels both ways', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    for (const b of t.doc.querySelectorAll('[role="tab"]')) {
      const pane = t.doc.getElementById(b.getAttribute('aria-controls'));
      ok(pane, 'panel exists for ' + b.dataset.tab);
      eq(pane.getAttribute('role'), 'tabpanel', 'role on ' + b.dataset.tab);
      eq(t.doc.getElementById(pane.getAttribute('aria-labelledby')), b, 'labelled by its tab');
    }
    t.close();
  });

  await test('no <label> wraps a button', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(200);
    eq(t.doc.querySelectorAll('label button').length, 0, 'labels wrapping buttons');
    t.close();
  });

  await test('the working-rules comment is present', async () => {
    ok(/WORKING RULES/.test(html), 'rules comment');
    ok(/VERSION EVERY FILE/.test(html), 'versioning rule');
  });
}

/* =========================================================================
   v76 · backward-compatible weight and reps logging
   ========================================================================= */
async function suiteReps() {
  console.log('\n[weight and reps]');

  await test('v76 · old current weights and archived records survive adding reps', async () => {
    const oldWeek = { week: '2026-W34', items: { h34: { done: 1, w: 37.5 }, retired: { done: 1, w: 90 } } };
    const seed = {
      'trainweek:v11': STATE({ weights: { h34: '42.5', retired: '90' } }),
      'trainweek:hist:index': JSON.stringify({ years: [2026] }),
      'trainweek:hist:2026': JSON.stringify({ v: 1, weeks: { '2026-W34': oldWeek } })
    };
    const t = await boot({ now: '2026-08-31T09:00:00+07:00', seed });
    const w = t.doc.querySelector('[data-wt="h34"]');
    const r = t.doc.querySelector('[data-rp="h34"]');
    eq(w.value, '42.5', 'existing weight rendered');
    eq(r.value, '', 'old record has no invented reps');
    input(t.win, r, '10');
    t.win.dispatchEvent(new t.win.Event('pagehide')); await tick(20);
    const saved = JSON.parse(t.mem.get('trainweek:v11'));
    eq(saved.weights, { h34: '42.5', retired: '90' }, 'live and retired weights intact');
    eq(saved.reps.h34, '10', 'reps added');
    eq(t.mem.get('trainweek:hist:2026'), seed['trainweek:hist:2026'], 'archive never rewritten');
    const restored = await boot({ now: '2026-08-31T09:00:00+07:00', seed: Object.fromEntries(t.mem) });
    eq(restored.doc.querySelector('[data-wt="h34"]').value, '42.5', 'weight survives reload');
    eq(restored.doc.querySelector('[data-rp="h34"]').value, '10', 'reps survive reload');
    restored.close(); t.close();
  });

  await test('v76 · previous weights and reps are placeholders, not new records', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00', seed: {
      'trainweek:hist:index': JSON.stringify({ years: [2026] }),
      'trainweek:hist:2026': JSON.stringify({ v: 1, weeks: {
        '2026-W34': { week: '2026-W34', items: { h34: { done: 1, w: 40, r: 12 } } }
      } })
    } });
    const w = t.doc.querySelector('[data-wt="h34"]'), r = t.doc.querySelector('[data-rp="h34"]');
    eq([w.value, w.placeholder, r.value, r.placeholder], ['', '40', '', '12'], 'reference values only');
    ok(!w.closest('.logfield').classList.contains('recorded'), 'reference weight stays pale');
    eq(t.win.eval('JSON.stringify(state.weights)'), '{}', 'weight not auto-filled');
    eq(t.win.eval('JSON.stringify(state.reps)'), '{}', 'reps not auto-filled');
    w.closest('.item').querySelector('[data-check]').click();
    eq(JSON.parse(t.win.eval('JSON.stringify(makeRecord(state,"2026-W35","2026-09-06"))')).items.h34,
      { done: 1 }, 'checking without entry cannot archive reference values');
    eq(t.errors, [], 'boot clean'); t.close();
  });

  await test('v76 · one reps field per repetition exercise; none on holds or carries', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const ids = JSON.parse(t.win.eval('JSON.stringify(PLAN.flatMap(d=>d.items).filter(it=>!it.noWeight&&!/\\bsec\\b/.test(it.dose)).map(it=>it.id))'));
    eq(t.doc.querySelectorAll('[data-rp]').length, ids.length, 'exactly one reps input per eligible exercise');
    for (const id of ids) eq(t.doc.querySelectorAll('[data-rp="'+id+'"]').length, 1, 'one for '+id);
    eq(t.doc.querySelectorAll('[data-rp="h5"]').length, 0, 'timed carry does not count reps');
    t.close();
  });

  await test('v76 · Enter in kg focuses and selects reps for the same exercise', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const w = t.doc.querySelector('[data-wt]'), r = w.closest('.item').querySelector('[data-rp]');
    w.closest('[data-day]').querySelector('[data-toggle]').click();
    w.focus(); input(t.win, w, '50');
    const event = new t.win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    w.dispatchEvent(event);
    eq(t.doc.activeElement, r, 'focus moved directly to reps');
    ok(event.defaultPrevented, 'Enter handled');
    eq(w.getAttribute('enterkeyhint'), 'next', 'mobile next hint');
    const composing = new t.win.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
    w.focus(); w.dispatchEvent(composing);
    eq(t.doc.activeElement, w, 'IME confirmation does not move focus');
    t.close();
  });

  await test('v76 · entered and cleared values update color and compact width', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
    const r = t.doc.querySelector('[data-rp]');
    input(t.win, r, '12');
    ok(r.closest('.logfield').classList.contains('recorded'), 'entered reps brass');
    const wider = parseFloat(r.style.width);
    input(t.win, r, '8');
    ok(parseFloat(r.style.width) < wider, 'unit follows a shorter number');
    input(t.win, r, '');
    ok(!r.closest('.logfield').classList.contains('recorded'), 'cleared reps return to pale');
    eq(t.win.eval('state.checks["'+r.dataset.rp+'"]'), true, 'clearing does not untick exercise');
    t.close();
  });

  await test('v76 · reps alone auto-tick and survive immediate iPhone backgrounding', async () => {
    for (const event of ['pagehide', 'visibilitychange']) {
      const t = await boot({ now: '2026-08-31T09:00:00+07:00' });
      const r = t.doc.querySelector('[data-rp]');
      input(t.win, r, '9');
      if (event==='pagehide') t.win.dispatchEvent(new t.win.Event(event));
      else {
        Object.defineProperty(t.doc, 'hidden', { value: true, configurable: true });
        t.doc.dispatchEvent(new t.win.Event(event));
      }
      await tick(20);
      const saved = JSON.parse(t.mem.get('trainweek:v11'));
      eq(saved.reps[r.dataset.rp], '9', event+' flushes reps before debounce');
      eq(saved.checks[r.dataset.rp], true, 'auto-ticked');
      eq(saved.weights, {}, 'no invented weight'); t.close();
    }
  });

  await test('v76 · rollover archives weight and reps together and resets only the new week', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00', seed: {
      'trainweek:v11': STATE({ weekStart: '2026-08-24', checks: { h34: true, e19: true }, weights: { h34: '40' }, reps: { h34: '12', e19: '9' } })
    } });
    const record = Object.values(JSON.parse(t.mem.get('trainweek:hist:2026')).weeks)[0];
    eq(record.items, { h34: { done: 1, w: 40, r: 12 }, e19: { done: 1, r: 9 } }, 'archive includes reps-only and weight+reps');
    const current = JSON.parse(t.mem.get('trainweek:v11'));
    eq(current.weights, {}, 'new week weight empty'); eq(current.reps, {}, 'new week reps empty');
    eq(t.doc.querySelector('[data-rp="h34"]').placeholder, '12', 'previous week rep reference');
    t.close();
  });

  await test('v76 · history shows weight+reps, reps-only and old weight-only records', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00', seed: {
      'trainweek:hist:index': JSON.stringify({ years: [2026] }),
      'trainweek:hist:2026': JSON.stringify({ v: 1, weeks: {
        '2026-W34': { week: '2026-W34', items: { h34: { done: 1, w: 40, r: 12 } } },
        '2026-W33': { week: '2026-W33', items: { h34: { done: 1, r: 10 } } },
        '2026-W32': { week: '2026-W32', items: { h34: { done: 1, w: 35 } } }
      } })
    } });
    const rows = [...t.doc.querySelector('[data-item="h34"]').nextElementSibling.querySelectorAll('tr')];
    ok(rows[0].textContent.includes('40 kg · 12 reps'), 'combined measurement visible');
    ok(rows[1].textContent.includes('10 reps'), 'reps without kg visible');
    ok(rows[2].textContent.includes('35 kg'), 'old weight visible');
    ok(!rows[2].textContent.includes('reps'), 'old reps not invented');
    ok(rows[0].textContent.includes('+5'), 'weight delta still uses previous measured weight');
    t.close();
  });

  await test('v76 · exports and imports round-trip current reps and history without changing weights', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00', seed: {
      'trainweek:v11': STATE({ weights: { h34: '45' }, reps: { h34: '11' } }),
      'trainweek:hist:index': JSON.stringify({ years: [2026] }),
      'trainweek:hist:2026': JSON.stringify({ v: 1, weeks: { '2026-W34': { week: '2026-W34', items: { h34: { done: 1, w: 40, r: 12 } } } } })
    } });
    const dump = await t.win.eval('buildDump()');
    const restored = await boot({ now: '2026-08-31T09:00:00+07:00' });
    restored.win.__incoming = JSON.parse(JSON.stringify(dump));
    await restored.win.eval('runImport(window.__incoming)');
    const saved = JSON.parse(restored.mem.get('trainweek:v11'));
    eq(saved.weights, { h34: '45' }, 'current weight retained');
    eq(saved.reps, { h34: '11' }, 'current reps retained');
    eq(JSON.parse(restored.mem.get('trainweek:hist:2026')).weeks['2026-W34'].items.h34,
      { done: 1, w: 40, r: 12 }, 'history retained');
    const oldDump = { app: 'training-week-v52', current: { ...dump.current }, history: {}, daily: {} };
    delete oldDump.current.reps;
    restored.win.__incoming = JSON.parse(JSON.stringify(oldDump));
    await restored.win.eval('runImport(window.__incoming)');
    eq(restored.doc.querySelector('[data-wt="h34"]').value, '45', 'old import still reads weights');
    eq(restored.doc.querySelector('[data-rp="h34"]').value, '', 'old import defaults only missing reps');
    restored.close(); t.close();
  });

  await test('v76 · malformed reps cannot stop weight saves or archive fractional counts', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00', seed: {
      'trainweek:v11': STATE({ weights: { h34: '40' }, reps: 'broken' })
    } });
    const r = t.doc.querySelector('[data-rp="h34"]');
    input(t.win, r, '12'); input(t.win, r, '1.5');
    eq(t.win.eval('state.reps.h34'), '12', 'fractional count cannot replace valid reps');
    input(t.win, r, '0');
    t.win.dispatchEvent(new t.win.Event('pagehide')); await tick(20);
    const saved = JSON.parse(t.mem.get('trainweek:v11'));
    eq(saved.weights.h34, '40', 'weight unaffected by corrupt reps map');
    eq(saved.reps.h34, '0', 'zero reps is a real count');
    const items = JSON.parse(t.win.eval('JSON.stringify(makeRecord({checks:{a:true,b:true,c:true}, reps:{a:"1.5",b:"-2",c:"0"}},"2026-W35","2026-09-06").items)'));
    eq(items, { a: { done: 1 }, b: { done: 1 }, c: { done: 1, r: 0 } }, 'archive only whole nonnegative counts');
    eq(t.errors, [], 'no errors'); t.close();
  });

  await test('v76 · deload hides reps without erasing existing measurements', async () => {
    const t = await boot({ now: '2026-08-31T09:00:00+07:00', seed: {
      'trainweek:v11': STATE({ weights: { h34: '45' }, reps: { h34: '11' } })
    } });
    t.doc.getElementById('dltoggle').click(); await tick(40);
    eq(t.doc.querySelectorAll('[data-rp]').length, 0, 'no rep entry in deload');
    eq(t.win.eval('state.reps.h34'), '11', 'stored reps retained');
    eq(t.win.eval('state.weights.h34'), '45', 'stored weight retained');
    t.doc.getElementById('dltoggle').click(); await tick(40);
    eq(t.doc.querySelector('[data-rp="h34"]').value, '11', 'returning to normal restores reps');
    t.close();
  });
}

/* =========================================================================
   v84 · full-history body-metric charts
   ========================================================================= */
async function suiteCharts() {
  console.log('\n[charts]');
  const seed = () => ({
    'trainweek:v11': STATE({ weekStart: '2026-12-07' }),
    'trainweek:hist:index': JSON.stringify({ years: [2026] }),
    'trainweek:hist:2026': JSON.stringify({ v: 1, weeks: { '2026-W37': { week: '2026-W37', ended: '2026-09-14', items: {}, bw: 65 } } }),
    'daily:log:2026-09': JSON.stringify({ v: 1, days: { '2026-09-28': { bw: 67.5, waist: 30.5 } } }),
    'daily:log:2026-10': JSON.stringify({ v: 1, days: { '2026-10-19': { bw: 67.1, waist: 72.5 } } }),
    'daily:log:2026-12': JSON.stringify({ v: 1, days: { '2026-12-03': { bw: 68, waist: 75 } } })
  });

  await test('v84 · charts plot every month on record, not just the loaded two', async () => {
    const t = await boot({ now: '2026-12-11T09:00:00+07:00', seed: seed() });
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(250);
    const bw = t.doc.querySelector('[data-chart="bw"]'), wa = t.doc.querySelector('[data-chart="waist"]');
    eq(bw.querySelectorAll('circle.pt').length, 4, 'bw: weekly W37 + Sep + Oct + Dec');
    eq(bw.querySelectorAll('circle.pt.wk').length, 1, 'archived weekly bw is a hollow point');
    eq(wa.querySelectorAll('circle.pt').length, 3, 'waist: Sep + Oct + Dec');
    eq(wa.querySelectorAll('circle.pt.cv').length, 1, 'inches reading flagged');
    eq(JSON.parse(t.mem.get('daily:log:2026-09')).days['2026-09-28'].waist, 30.5, 'stored waist untouched');
    eq(t.errors, [], 'no errors'); t.close();
  });

  await test('v84 · a typed reading redraws the chart immediately', async () => {
    const t = await boot({ now: '2026-12-11T09:00:00+07:00', seed: seed() });
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(250);
    input(t.win, t.doc.querySelector('[data-mday="bw:2026-12-11"]'), '69.2'); await tick(400);
    const bw = t.doc.querySelector('[data-chart="bw"]');
    eq(bw.querySelectorAll('circle.pt').length, 5, 'new point drawn');
    ok(/69\.2 kg/.test(bw.querySelector('.mhead').textContent), 'header shows latest');
    eq(t.errors, [], 'no errors'); t.close();
  });

  await test('v85 · range chips filter points and are remembered', async () => {
    const t = await boot({ now: '2026-12-11T09:00:00+07:00', seed: seed() });
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(250);
    t.doc.querySelector('[data-chart="bw"] [data-mrange="1m"]').click(); await tick(20);
    const bw = t.doc.querySelector('[data-chart="bw"]');
    eq(bw.querySelectorAll('circle.pt').length, 1, '1M: only 3 Dec');
    eq(bw.querySelector('[data-mrange="1m"]').getAttribute('aria-pressed'), 'true', 'chip pressed');
    eq(t.doc.querySelectorAll('[data-chart="waist"] circle.pt').length, 3, 'waist chart unaffected');
    eq(JSON.parse(t.win.localStorage.getItem('ui:mrange')).bw, '1m', 'saved');
    eq(t.errors, [], 'no errors'); t.close();
  });

  await test('v85 · weight band starts at a pinned reading and is stored', async () => {
    const t = await boot({ now: '2026-12-11T09:00:00+07:00', seed: seed() });
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(250);
    ok(t.doc.querySelector('[data-chart="bw"] path.mband'), 'band drawn');
    ok(!t.doc.querySelector('[data-chart="waist"] path.mband'), 'no band on waist');
    ok(/from 28 Sep \(auto\)/.test(t.doc.querySelector('[data-chart="bw"] .mfoot').textContent), 'auto anchor = first daily reading');
    t.win.eval("chartSel.bw=2; refreshMetric(METRICS[0])");
    t.doc.querySelector('[data-chart="bw"] [data-band]').click(); await tick(40);
    eq(JSON.parse(t.mem.get('ui:band:bw')).k, '2026-10-19', 'anchor stored');
    ok(/from 19 Oct(?! \(auto)/.test(t.doc.querySelector('[data-chart="bw"] .mfoot').textContent), 'pinned anchor shown');
    eq(t.errors, [], 'no errors'); t.close();
  });

  const importDump = async (t, dump) => {
    t.doc.getElementById('import').click(); await tick(40);
    t.doc.getElementById('ioin').value = JSON.stringify(dump);
    t.doc.querySelector('[data-iocheck]').click(); await tick(40);
    t.doc.querySelector('[data-iogo]').click(); await tick(600);
  };
  const bandDump = k => ({ exported: '2026-12-11T00:00:00Z', app: 'training-week-v52',
    current: JSON.parse(STATE({ weekStart: '2026-12-07' })), history: {},
    daily: { '2026-10': { v: 1, days: { '2026-10-19': { bw: 67.1 } } } }, settings: { band: { bw: k } } });

  await test('v86 · export carries the pinned band anchor', async () => {
    const s = seed(); s['ui:band:bw'] = JSON.stringify({ k: '2026-10-19' });
    const t = await boot({ now: '2026-12-11T09:00:00+07:00', seed: s });
    eq((await t.win.eval('buildDump()')).settings, { band: { bw: '2026-10-19' } }, 'settings.band');
    const t2 = await boot({ now: '2026-12-11T09:00:00+07:00', seed: seed() });
    eq((await t2.win.eval('buildDump()')).settings, undefined, 'nothing pinned → no settings');
    t.close(); t2.close();
  });

  await test('v86 · import sets the anchor and redraws, but never overwrites a pin', async () => {
    const t = await boot({ now: '2026-12-11T09:00:00+07:00', seed: seed() });
    t.doc.querySelector('[data-tab="daily"]').click(); await tick(250);
    await importDump(t, bandDump('2026-10-19'));
    eq(JSON.parse(t.mem.get('ui:band:bw')).k, '2026-10-19', 'stored');
    ok(/from 19 Oct(?! \(auto)/.test(t.doc.querySelector('[data-chart="bw"] .mfoot').textContent), 'chart uses it without reload');
    eq(t.errors, [], 'no errors'); t.close();

    const s = seed(); s['ui:band:bw'] = JSON.stringify({ k: '2026-12-03' });
    const t2 = await boot({ now: '2026-12-11T09:00:00+07:00', seed: s });
    await importDump(t2, bandDump('2026-10-19'));
    eq(JSON.parse(t2.mem.get('ui:band:bw')).k, '2026-12-03', 'local pin kept');
    await importDump(t2, bandDump('junk'));
    eq(JSON.parse(t2.mem.get('ui:band:bw')).k, '2026-12-03', 'malformed ignored');
    eq(t2.errors, [], 'no errors'); t2.close();
  });
}

/* =========================================================================
   run
   ========================================================================= */
(async () => {
  console.log('testing: ' + FILE);
  console.log('tz: ' + (process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone));
  await suiteBoot();
  await suiteDates();
  await suiteRollover();
  await suiteWeek();
  await suiteAero();
  await suiteDaily();
  await suiteTransfer();
  await suiteDurability();
  await suiteMarkup();
  await suiteReps();
  await suiteCharts();
  console.log('\n' + '='.repeat(58));
  console.log(pass + ' passed, ' + fail + ' failed');
  if (fail) { console.log('\nfailures:'); failures.forEach(([n, m]) => console.log('  · ' + n + '\n      ' + m)); }
  console.log('='.repeat(58));
  process.exit(fail ? 1 : 0);
})();
