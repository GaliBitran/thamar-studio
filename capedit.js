// capedit.js (16.12.2026) - caption editor tab of Thamar Studio. ES module, loaded on demand by index.html (dynamic import).
// Split / merge / delete / add a line, edit text, then "save and re-render": the worker on the Mac saves the project, re-exports through the
// heavy queue and swaps the preview. The editor keeps its own state and DOM (the page re-renders itself often): index.html caches the controller.
// ctx = { id, sb, role, canEdit, info() -> {key,rev,src,job}|null, video() -> HTMLVideoElement|null, send(cap) -> Promise<{ok,result}>, refresh() -> Promise }
const CSS = `
.cap{direction:rtl;font-family:inherit}
.cap-top{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:0 0 8px}
.cap-top .btn{min-height:40px}
.cap-top .cnt{font-size:13px;color:var(--ink2,#5d6779);margin-inline-start:auto}
.cap-top input[type=search]{flex:1;min-width:120px;min-height:40px;border:1px solid var(--line,#e8e3d2);border-radius:10px;padding:6px 10px;font:inherit}
.cap-b{border:1px solid var(--line,#e8e3d2);background:#fff;border-radius:10px;padding:5px 10px;min-height:38px;cursor:pointer;font:inherit;font-weight:700;color:var(--ink,#16233b)}
.cap-b:disabled{opacity:.4;cursor:not-allowed}
.cap-b.pri{background:var(--lemon,#FFF176);border-color:var(--lemon3,#e6d23a)}
.cap-b.bad{color:var(--bad,#b3261e)}
.cap-st{border-radius:12px;padding:9px 12px;margin:0 0 8px;font-size:14px;background:var(--bluebg,#e6f0fb);color:var(--blue,#1d5fa8);line-height:1.6}
.cap-st.ok{background:var(--okbg,#e2f4ea);color:var(--ok,#1d7a4f)}
.cap-st.bad{background:var(--badbg,#fbe4e1);color:var(--bad,#b3261e);white-space:pre-line}
.cap-st.warn{background:var(--warnbg,#fdf0d5);color:var(--warn,#8a5200)}
.cap-list{max-height:62vh;overflow-y:auto;overscroll-behavior:contain;border:1px solid var(--line,#e8e3d2);border-radius:12px;background:#fff}
.cap-r{display:flex;gap:8px;padding:8px;border-bottom:1px solid var(--line2,#f1eee2);align-items:flex-start;content-visibility:auto;contain-intrinsic-size:auto 96px}
.cap-r.act{background:var(--lemon2,#fffbd6)}
.cap-r.chg{box-shadow:inset -4px 0 0 var(--lemon3,#e6d23a)}
.cap-r.hit{outline:2px solid #f0a030}
.cap-t{flex:none;min-width:58px;text-align:center}
.cap-t button{border:none;background:none;color:var(--blue,#1d5fa8);font-weight:700;cursor:pointer;direction:ltr;font-variant-numeric:tabular-nums;padding:4px 0;font-size:13px}
.cap-t small{display:block;color:var(--ink3,#8a93a3);font-size:11px}
.cap-m{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.cap-m textarea{width:100%;box-sizing:border-box;border:1px solid var(--line,#e8e3d2);border-radius:8px;padding:5px 8px;font:inherit;font-size:15px;line-height:1.5;resize:none;overflow:hidden;background:#fff;color:var(--ink,#16233b);direction:rtl}
.cap-m textarea:focus{outline:2px solid var(--blue,#1d5fa8);border-color:transparent}
.cap-m textarea.ar{font-size:14px;color:var(--ink2,#5d6779)}
.cap-a{flex:none;display:flex;flex-direction:column;gap:4px}
.cap-a .cap-b{min-height:32px;padding:2px 8px;font-size:13px;white-space:nowrap}
.cap-ro textarea{background:var(--bg,#faf8f1)}
.cap-hint{font-size:12.5px;color:var(--ink2,#5d6779);margin:6px 0 0;line-height:1.6}
`;
const fmt = (s) => { s = Math.max(0, s || 0); const m = Math.floor(s / 60), x = s - m * 60; return m + ':' + (x < 10 ? '0' : '') + x.toFixed(1); };
const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
const toks = (t) => (t || '').split(/\s+/).filter(Boolean);
const clone = (x) => JSON.parse(JSON.stringify(x));

export function mountCap(ctx) {
  if (!document.getElementById('capCss')) { const st = document.createElement('style'); st.id = 'capCss'; st.textContent = CSS; document.head.appendChild(st); }
  const root = el('div', 'cap');
  let data = null, lines = [], orig = new Map(), hist = [], redo = [], vid = null, loading = false, loadErr = '', sending = false, msg = null, lastRev = null;
  let follow = true, active = -1, query = '', seq = 0, focusIdx = -1, raf = 0;
  const jobOf = () => (ctx.info() || {}).job || null;
  const running = () => { const j = jobOf(); return !!j && j.state === 'running'; };
  const editable = () => !!ctx.canEdit && !!data && !!data.src && !running();
  const isDirty = () => !same(lines, data ? data.lines : []);
  const same = (a, b) => a.length === b.length && a.every((x, i) => x.id === b[i].id && x.t === b[i].t && (x.ar || '') === (b[i].ar || '') && x.s === b[i].s && x.e === b[i].e);
  const changedLine = (l) => { const o = orig.get(l.id); return !o || o.t !== l.t || (o.ar || '') !== (l.ar || '') || o.s !== l.s || o.e !== l.e; };

  // ---------- skeleton ----------
  const top = el('div', 'cap-top'), stat = el('div'), listEl = el('div', 'cap-list'), hint = el('div', 'cap-hint');
  const bSave = el('button', 'cap-b pri', 'שמרי ורנדרי מחדש'), bUndo = el('button', 'cap-b', 'ביטול פעולה'), bRedo = el('button', 'cap-b', 'חזרה'), bReset = el('button', 'cap-b', 'בטלי את כל השינויים');
  const q = el('input'); q.type = 'search'; q.placeholder = 'חיפוש בכתוביות'; q.setAttribute('aria-label', 'חיפוש בכתוביות');
  const cnt = el('span', 'cnt');
  const fl = el('label'); const fc = document.createElement('input'); fc.type = 'checkbox'; fc.checked = true; fc.onchange = () => { follow = fc.checked; }; fl.append(fc, ' עקוב אחרי הניגון'); fl.style.cssText = 'font-size:13px;display:flex;gap:4px;align-items:center';
  top.append(bSave, bUndo, bRedo, bReset, q, fl, cnt);
  hint.textContent = 'לחיצה על שעה קופצת לרגע בסרטון. "פיצול" מפצל את השורה במקום הסמן (או באמצע), "איחוד" מחבר עם השורה הבאה. שורה כותבים עם ירידת שורה אחת לכל היותר (שתי שורות בכתובית). אחרי השמירה הסרטון מתרנדר מחדש במחשב של גלי (כמה דקות).';
  root.append(stat, top, listEl, hint);

  function setStat(text, kind) { stat.className = text ? 'cap-st ' + (kind || '') : ''; stat.textContent = text || ''; if (!text) stat.removeAttribute('class'); }
  function refreshStat() {
    const j = jobOf(), info = ctx.info();
    if (loadErr) return setStat(loadErr, 'bad');
    if (!info) return setStat('אין עורך כתוביות לסרטון הזה (אין לו פרויקט עריכה במחשב).', 'warn');
    if (data && !data.src) return setStat('מקור העריכה של הסרטון הזה כבר לא במחשב (ארכיון), אפשר לראות את הכתוביות אבל לא לרנדר מחדש.', 'warn');
    if (j && j.state === 'running') return setStat('הסרטון מתרנדר מחדש: ' + (j.msg || '') + '. אפשר לסגור את הדף; התצוגה תתעדכן בעצמה. עריכה תיפתח שוב בסיום.', '');
    if (j && j.state === 'failed') return setStat(j.msg + ' הכתוביות כבר נשמרו; אפשר ללחוץ "רנדרי שוב".', 'bad');
    if (msg) return setStat(msg.text, msg.kind);
    if (j && j.state === 'done' && !isDirty()) return setStat('הרינדור האחרון הסתיים. אם הסרטון בצד עוד לא התעדכן - רעננו את הדף בעוד דקה.', 'ok');
    setStat('');
  }
  function updTop() {
    const n = lines.filter(changedLine).length + Math.abs((data ? data.lines.length : 0) - lines.length) * 0;
    const dirty = isDirty(), can = editable();
    bSave.disabled = !can || sending || (!dirty && !(jobOf() && jobOf().state === 'failed'));
    bSave.textContent = !dirty && jobOf() && jobOf().state === 'failed' ? 'רנדרי שוב' : 'שמרי ורנדרי מחדש';
    bUndo.disabled = !can || !hist.length; bRedo.disabled = !can || !redo.length; bReset.disabled = !can || !dirty;
    for (const b of [bSave, bUndo, bRedo, bReset]) b.style.display = ctx.canEdit ? '' : 'none';
    fl.style.display = '';
    cnt.textContent = data ? (lines.length + ' שורות' + (dirty ? ' · ' + n + ' שונו' : '')) : '';
  }

  // ---------- data ----------
  async function load(force) {
    const info = ctx.info();
    if (!info || loading) return;
    if (data && !force && data.rev === info.rev) return;
    loading = true; loadErr = ''; refreshStat();
    try {
      const { data: s, error } = await ctx.sb.storage.from('media').createSignedUrl(info.key, 300);
      if (error || !s) throw new Error('לא נמצא קובץ כתוביות');
      const r = await fetch(s.signedUrl, { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      data = await r.json(); lastRev = data.rev;
      lines = clone(data.lines); orig = new Map(data.lines.map((l) => [l.id, l])); hist = []; redo = []; msg = null; active = -1;
    } catch (e) { loadErr = 'טעינת הכתוביות נכשלה: ' + (e.message || e) + '. אולי הסרטון עוד לא הוכן לעריכה; נסי שוב בעוד דקה.'; }
    loading = false; build(); refreshStat();
  }

  // ---------- operations (all on `lines`, every one undoable) ----------
  const push = () => { hist.push(clone(lines)); if (hist.length > 60) hist.shift(); redo = []; };
  const undo = () => { if (!hist.length) return; redo.push(clone(lines)); lines = hist.pop(); build(); };
  const redoF = () => { if (!redo.length) return; hist.push(clone(lines)); lines = redo.pop(); build(); };
  const nid = () => 'n' + Date.now().toString(36) + (seq++);

  function split(i) {
    const c = lines[i], ta = listEl.querySelector(`.cap-r[data-i="${i}"] textarea:not(.ar)`);
    let text = c.t.replace(/\s*\n\s*/g, ' '), pos = ta && ta === document.activeElement && ta.selectionStart > 0 && ta.selectionStart < ta.value.length ? ta.selectionStart : -1;
    if (pos >= 0) { pos = ta.value.slice(0, pos).replace(/\s*\n\s*/g, ' ').length; }
    const words = toks(text);
    if (words.length < 2) return flash('אין מה לפצל בשורה של מילה אחת.', 'warn');
    let k = 1;                                                      // number of words on the left
    const bounds = []; { let acc = 0; words.forEach((w, n) => { acc += w.length; bounds.push(acc + n); }); }   // char position after each word (single spaces)
    const target = pos >= 0 ? pos : text.length / 2;
    let bd = 1e9; for (let n = 0; n < words.length - 1; n++) { const d = Math.abs(bounds[n] - target); if (d < bd) { bd = d; k = n + 1; } }
    k = Math.max(1, Math.min(words.length - 1, k));
    push();
    let ts = null, lw = [], rw = [];
    if (c.w && c.w.length === words.length) { lw = c.w.slice(0, k); rw = c.w.slice(k); ts = rw[0][1]; if (!(ts > c.s && ts < c.e)) ts = null; }
    if (ts == null) { const L = words.slice(0, k).join(' ').length, R = words.slice(k).join(' ').length; ts = c.s + (c.e - c.s) * L / (L + R); }
    ts = Math.round(ts * 1000) / 1000;
    const a = { ...c, e: ts, t: words.slice(0, k).join(' '), w: lw }, b = { id: nid(), from: c.from || c.id, s: ts, e: c.e, t: words.slice(k).join(' '), ar: '', w: rw };
    lines.splice(i, 1, a, b); build(i + 1);
  }
  function merge(i) {
    if (i >= lines.length - 1) return flash('אין שורה הבאה לאיחוד.', 'warn');
    push();
    const a = lines[i], b = lines[i + 1];
    const parts = [...a.t.split('\n'), ...b.t.split('\n')].map((x) => x.trim()).filter(Boolean);
    const t = parts.length <= 2 ? parts.join('\n') : parts.join(' ');
    const m = { ...a, e: b.e, t, ar: [a.ar, b.ar].filter(Boolean).join(' '), w: a.w && b.w && a.w.length && b.w.length ? a.w.concat(b.w) : [] };
    lines.splice(i, 2, m); build(i);
  }
  function del(i) { push(); lines.splice(i, 1); build(Math.min(i, lines.length - 1)); }
  function addAfter(i) {
    const c = lines[i], nx = lines[i + 1], end = Math.min(c.e + 1.5, nx ? nx.s : (data.dur || c.e + 1.5));
    if (end - c.e < 0.3) return flash('אין כאן רווח פנוי. אפשר לפצל שורה קיימת.', 'warn');
    push(); lines.splice(i + 1, 0, { id: nid(), s: Math.round(c.e * 1000) / 1000, e: Math.round(end * 1000) / 1000, t: '', ar: '', w: [] }); build(i + 1, true);
  }
  function flash(text, kind) { msg = { text, kind }; refreshStat(); setTimeout(() => { if (msg && msg.text === text) { msg = null; refreshStat(); } }, 6000); }

  // ---------- rows ----------
  const grow = (ta) => { ta.style.height = 'auto'; ta.style.height = (ta.scrollHeight + 2) + 'px'; };
  function row(i) {
    const c = lines[i], ed = editable();
    const r = el('div', 'cap-r' + (changedLine(c) ? ' chg' : '')); r.dataset.i = i;
    const t = el('div', 'cap-t'), tb = el('button', '', fmt(c.s)); tb.type = 'button'; tb.title = 'קפיצה לרגע הזה';
    tb.onclick = () => { const v = vid; if (v) { v.currentTime = c.s + 0.02; v.play().catch(() => { }); } };
    t.append(tb, el('small', '', '#' + (i + 1) + ' · ' + (c.e - c.s).toFixed(1) + 'ש'));
    const m = el('div', 'cap-m'), ta = document.createElement('textarea'); ta.value = c.t; ta.rows = 1; ta.readOnly = !ed; ta.dir = 'rtl'; ta.setAttribute('aria-label', 'כתובית ' + (i + 1));
    ta.addEventListener('input', () => { c.t = ta.value.replace(/[ \t]*\n[ \t]*/g, '\n'); if (c.w && c.w.length && toks(c.t).length !== c.w.length) c.w = []; grow(ta); r.classList.toggle('chg', changedLine(c)); updTop(); });
    ta.addEventListener('focus', () => { focusIdx = i; if (follow) { fc.checked = false; follow = false; } });
    ta.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); save(); } if (e.key === 'Enter' && !e.shiftKey && c.t.split('\n').length >= 2) e.preventDefault(); });
    m.append(ta);
    if (data.lines.some((l) => l.ar) || c.ar) {
      const ar = document.createElement('textarea'); ar.className = 'ar'; ar.value = c.ar || ''; ar.rows = 1; ar.readOnly = !ed; ar.dir = 'rtl'; ar.placeholder = 'תרגום / ערבית';
      ar.addEventListener('input', () => { c.ar = ar.value; grow(ar); r.classList.toggle('chg', changedLine(c)); updTop(); }); m.append(ar);
    }
    r.append(t, m);
    if (ed) {
      const a = el('div', 'cap-a'), mk = (txt, tip, fn, cls) => { const b = el('button', 'cap-b ' + (cls || ''), txt); b.type = 'button'; b.title = tip; b.onmousedown = (e) => e.preventDefault(); b.onclick = fn; return b; };
      a.append(mk('פיצול', 'פיצול השורה במקום הסמן', () => split(i)), mk('איחוד', 'איחוד עם השורה הבאה', () => merge(i)), mk('+ שורה', 'הוספת שורה ריקה אחרי', () => addAfter(i)), mk('מחיקה', 'מחיקת השורה מהכתוביות (לא חותכת את הסרטון)', () => del(i), 'bad'));
      r.append(a);
    }
    return r;
  }
  function build(focus, edit) {
    const sy = listEl.scrollTop; listEl.replaceChildren();
    if (!data) { listEl.append(el('div', 'cap-hint', loading ? 'טוענת כתוביות...' : '')); updTop(); return; }
    const fr = document.createDocumentFragment();
    lines.forEach((_, i) => fr.append(row(i)));
    if (!lines.length) fr.append(el('div', 'cap-hint', 'אין כתוביות בסרטון הזה.'));
    listEl.append(fr);
    listEl.querySelectorAll('textarea').forEach(grow);
    listEl.scrollTop = sy; updTop(); doSearch();
    if (focus != null && lines[focus]) { const r = listEl.querySelector(`.cap-r[data-i="${focus}"]`); if (r) { r.scrollIntoView({ block: 'nearest' }); if (edit) { const t = r.querySelector('textarea'); if (t) t.focus(); } } }
    mark();
  }
  function doSearch() {
    const s = query.trim().toLowerCase(); let n = 0;
    listEl.querySelectorAll('.cap-r').forEach((r) => { const l = lines[+r.dataset.i], hit = !!s && ((l.t + ' ' + (l.ar || '')).toLowerCase().includes(s)); r.classList.toggle('hit', hit); if (hit) n++; });
    if (s) cnt.textContent = n ? n + ' תוצאות' : 'אין תוצאות'; else updTop();
  }
  q.addEventListener('input', () => { query = q.value; doSearch(); const f = listEl.querySelector('.cap-r.hit'); if (f) f.scrollIntoView({ block: 'center' }); });

  // ---------- player sync ----------
  function mark() {
    if (!vid || !lines.length) return;
    const t = vid.currentTime; let a = -1;
    for (let i = 0; i < lines.length; i++) { if (lines[i].s <= t + 0.03) a = i; else break; }
    if (a === active) return;
    const rows = listEl.children; if (rows[active] && rows[active].classList) rows[active].classList.remove('act');
    active = a; const r = rows[a]; if (r && r.classList) { r.classList.add('act'); if (follow && !listEl.contains(document.activeElement)) { const lr = listEl.getBoundingClientRect(), rr = r.getBoundingClientRect(); if (rr.top < lr.top || rr.bottom > lr.bottom) listEl.scrollTop += rr.top - lr.top - lr.height * 0.3; } }
  }
  const onTime = () => mark();
  function setVideo(v) {
    if (vid === v) return;
    if (vid) { vid.removeEventListener('timeupdate', onTime); vid.removeEventListener('seeked', onTime); }
    vid = v && v.addEventListener ? v : null; active = -1;
    if (vid) { vid.addEventListener('timeupdate', onTime); vid.addEventListener('seeked', onTime); }
  }

  // ---------- save ----------
  async function save() {
    if (sending || !editable()) return;
    const failed = jobOf() && jobOf().state === 'failed' && !isDirty();
    if (!failed) {
      if (!isDirty()) return;
      const bad = []; lines.forEach((l, i) => { if (!l.t.trim()) bad.push(`שורה ${i + 1} ריקה (למחוק או למלא)`); else if (l.t.split('\n').filter((x) => x.trim()).length > 2) bad.push(`בשורה ${i + 1} יש יותר משתי שורות`); });
      if (bad.length) { msg = { text: bad.join('\n'), kind: 'bad' }; refreshStat(); return; }
      if (!confirm('לשמור את התיקונים ולרנדר את הסרטון מחדש? זה לוקח כמה דקות והסרטון הנוכחי יוחלף.')) return;
    }
    sending = true; bSave.disabled = true; msg = { text: 'שולחת למחשב... (עד דקה)', kind: '' }; refreshStat();
    const r = await ctx.send(failed ? { op: 'render' } : { op: 'save', base_rev: data.rev, lines: lines.map((l) => ({ id: l.id, from: l.from, s: l.s, e: l.e, t: l.t, ar: l.ar || '', w: l.w || [] })) });
    sending = false;
    if (r && r.ok) { msg = { text: r.result || 'נשמר.', kind: 'ok' }; if (!failed) { data = { ...data, lines: clone(lines) }; } }
    else msg = { text: (r && r.result) || 'השמירה נכשלה.', kind: 'bad' };
    build(); refreshStat(); ctx.refresh && ctx.refresh();
  }
  bSave.onclick = save; bUndo.onclick = undo; bRedo.onclick = redoF;
  bReset.onclick = () => { if (isDirty() && confirm('לבטל את כל השינויים שלא נשמרו?')) { push(); lines = clone(data.lines); build(); } };
  root.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !/TEXTAREA|INPUT/.test((e.target.tagName || ''))) { e.preventDefault(); e.shiftKey ? redoF() : undo(); } });

  // ---------- page-facing API ----------
  const ctl = {
    el: root, id: ctx.id,
    update(v) {
      setVideo(v);
      const info = ctx.info();
      if (info && (!data || (data.rev !== info.rev && !isDirty() && !sending))) load(true);
      else { build_if_needed(); refreshStat(); updTop(); }
      clearTimeout(raf);
      if (running()) raf = setTimeout(() => ctx.refresh && ctx.refresh(), 20000);       // poll while rendering
    },
    destroy() { setVideo(null); clearTimeout(raf); },
  };
  let lastEd = null;
  function build_if_needed() { const e = editable(); if (data && e !== lastEd) { lastEd = e; build(); } }
  build();
  return ctl;
}
