// Streaker UI. State arrives as whole-run snapshots over SSE; model tokens arrive in between and are patched in place.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const api = async (path, body) => {
    const r = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || r.statusText);
    return j;
};

const STEPS = {
    lc: [['question', 'Question'], ['brief', 'Brief'], ['examples', 'Examples'], ['thinking', 'Thinking'], ['approach', 'Approach'], ['code', 'Code'], ['run', 'Samples'], ['submit', 'Submit']],
    cf: [['question', 'Problem'], ['goal', 'Goal'], ['approach', 'Approach'], ['dry', 'Dry run'], ['code', 'Code'], ['samples', 'Samples'], ['stress', 'Stress'], ['done', 'Verdict']],
};
const EXPLAIN = ['brief', 'examples', 'thinking', 'approach'];
const WHY = { first: 'first try', samples: 'fix after samples', submit: 'fix after submit', edit: 'your edit' };
const STATUS = { queued: 'queued', solving: 'solving', accepted: 'accepted', verified: 'ready to submit', failed: 'failed', skipped: 'skipped', ready: 'ready to submit' };
const ls = localStorage;

const S = {
    sys: null, lc: null, cf: null,
    live: null,          // the run the server is working on (or last worked on)
    old: null,           // a past run opened from history
    view: { qi: 0, step: 'question', att: 0 },
    follow: true, edit: null, act: '', pick: null, all: null, chooser: false, cleft: true, cnew: false, cskip: false, hist: [], wide: true, prob: ls.prob === '1', dlg: false, draft: '', rec: 'idle', err: '',
    src: ls.src, eng: ls.eng, cm: { lc: ls.cm_lc, cf: ls.cm_cf }, lang: ls.lang, mix: ls.mix, surge: ls.surge === '1', auto: ls.auto === '1',
};
// "home" (a click on the Streaker name) puts the open run aside and shows the start screen with the recent work
const run = () => { const r = S.home && !going(S.live) ? null : S.old || S.live; return r && !going(r) && (r.source || 'lc') !== S.src ? null : r; };
const going = r => !!r && (r.status === 'picking' || r.status === 'running');
const srcOf = r => r?.source || 'lc';
const isCf = () => S.src === 'cf';
const isCfRun = () => srcOf(run()) === 'cf';
// a skipped Codeforces problem is treated as put away: not the default, not in History, not in the recent list
const gone = r => srcOf(r) === 'cf' && !!r.questions[0] && (S.cf?.skipped ? S.cf.skipped.includes(r.questions[0].slug) : r.questions[0].status === 'skipped');
const hist = () => S.hist.filter(r => srcOf(r) === S.src && !gone(r));

/* ---------- text rendering ---------- */

const KW = new Set(('if else for while do return break continue switch case default class struct public private protected static const auto new delete ' +
    'using namespace template typename def import from as in not and or is None True False lambda pass try except finally raise with yield define include ' +
    'function let var of this null undefined true false nullptr func package type interface extends implements final void fn mut impl pub use match val fun when').split(' '));
const TY = new Set('int long double float char bool string vector map unordered_map set unordered_set pair queue stack deque priority_queue size_t String Integer List Map Set HashMap ArrayList boolean number str list dict tuple vi vc pii int32_t'.split(' '));

function hl(code, lang, num = true) {
    const hash = lang === 'python3' ? '|#[^\\n]*' : '';
    const re = new RegExp(`(\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)${hash})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*')|\\b(\\d[\\w.]*)\\b|\\b([A-Za-z_]\\w*)\\b`, 'g');
    let out = '', at = 0, m;
    while ((m = re.exec(code))) {
        out += esc(code.slice(at, m.index));
        const cls = m[1] ? 'c' : m[2] ? 's' : m[3] ? 'n' : KW.has(m[4]) ? 'k' : TY.has(m[4]) ? 't' : '';
        // a multi-line comment must not swallow the line spans, so colour it line by line
        out += cls ? m[0].split('\n').map(l => `<span class="${cls}">${esc(l)}</span>`).join('\n') : esc(m[0]);
        at = re.lastIndex;
    }
    out += esc(code.slice(at));
    return num ? out.split('\n').map(l => `<span class="ln">${l || ' '}</span>`).join('') : out;
}

const inline = s => esc(s)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    .replace(/\$([^$\n]{1,80})\$/g, '<span class="mth">$1</span>')
    .replace(/^([A-Z][A-Za-z /]{2,30}:)(?=\s|$)/, '<span class="lbl">$1</span>');

// small markdown: headings, lists, tables, fenced code, and "Worked Example" blocks as cards
function md(src) {
    src = String(src || '').replace(/\\[()[\]]/g, '');
    let html = '', at = 0, m;
    const fence = /```([\w+#-]*)\n?([\s\S]*?)(?:```|$)/g;
    while ((m = fence.exec(src))) {
        html += blocks(src.slice(at, m.index)) + `<pre class="code">${hl(m[2].replace(/\n$/, ''), m[1], false)}</pre>`;
        at = fence.lastIndex;
    }
    return html + blocks(src.slice(at));
}

function blocks(text) {
    const lines = text.split('\n');
    let out = '', para = [], list = null, card = false;
    const flushP = () => { if (para.length) { out += `<p>${para.map(inline).join('<br>')}</p>`; para = []; } };
    const flushL = () => { if (list) { out += `<${list.t}>${list.items.map(i => `<li>${inline(i)}</li>`).join('')}</${list.t}>`; list = null; } };
    const flush = () => { flushP(); flushL(); };
    const endCard = () => { flush(); if (card) { out += '</div>'; card = false; } };
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i], t = l.trim();
        let m;
        if (!t) { flush(); continue; }
        if ((m = t.match(/^#{1,5}\s+(.*)$/))) { endCard(); out += `<h5>${inline(m[1])}</h5>`; continue; }
        if (/^(Worked )?Example\s*\w*\s*[—:-]|^Approach on Example/i.test(t)) { endCard(); card = true; const k = t.search(/[—:]| - /); out += `<div class="ex"><b>${inline(k > 0 ? t.slice(0, k).trim() : t)}</b>`; if (k > 0 && t.slice(k + 1).replace(/^[\s—:-]+/, '')) para.push(t.slice(k + 1).replace(/^[\s—:-]+/, '')); continue; }
        if (t.startsWith('|') && /^\|[\s:|-]+\|$/.test((lines[i + 1] || '').trim())) {
            flush();
            const row = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
            let tb = `<table><tr>${row(t).map(c => `<th>${inline(c)}</th>`).join('')}</tr>`;
            for (i += 2; i < lines.length && lines[i].trim().startsWith('|'); i++) tb += `<tr>${row(lines[i]).map(c => `<td>${inline(c)}</td>`).join('')}</tr>`;
            i--; out += tb + '</table>'; continue;
        }
        if ((m = t.match(/^([-*•]|\d+[.)])\s+(.*)$/))) {
            flushP();
            const type = /\d/.test(m[1]) ? 'ol' : 'ul';
            if (list && list.t !== type) flushL();
            (list ||= { t: type, items: [] }).items.push(m[2]);
            continue;
        }
        if (list && /^\s{2,}/.test(l)) { list.items[list.items.length - 1] += ' ' + t; continue; }
        flushL(); para.push(t);
    }
    endCard();
    return out;
}

// while the local model is still typing, the reply is prose + an open fence; show only what is inside the fence
const liveCode = t => { const i = t.indexOf('```'); return i < 0 ? '' : t.slice(i).replace(/^```[\w+#]*\n?/, '').replace(/```[\s\S]*$/, ''); };

/* ---------- step state ---------- */

function stepState(r, q, qi, key) {
    const live = going(r) && r.cur && r.cur.qi === qi && r.cur.step === key;
    const a = q.attempts[q.attempts.length - 1];
    let st = 'todo';
    if (key === 'question') st = q.statement ? 'done' : 'todo';
    else if (srcOf(r) === 'cf') {
        if (key === 'done') st = q.verdict && !q.verdict.pending ? (q.verdict.ok ? 'good' : 'bad') : q.steps.done?.done ? 'done' : 'todo';
        else if (q.steps[key]) st = q.steps[key].done ? 'done' : 'todo';
        else if (key === 'code' && q.steps.samples) st = 'done';
    }
    else if (q.steps[key]) st = q.steps[key].done ? 'done' : 'todo';
    else if (key === 'code' && a) st = a.done ? 'done' : 'todo';
    else if (key === 'run' && a?.run) st = a.run.ok ? 'good' : 'bad';
    else if (key === 'submit' && a?.submit && !a.submit.pending) st = a.submit.ok ? 'good' : 'bad';
    else if (key === 'submit' && q.status === 'verified') st = 'done';
    const has = st !== 'todo' || live || !!q.steps[key] || (key === 'code' && (a || q.steps.code)) || (key === 'run' && q.attempts.some(x => x.run)) || (key === 'submit' && q.attempts.some(x => x.submit)) || (key === 'done' && q.status === 'ready');
    return { st: live ? 'live' : st, has: !!has };
}
const stepsFor = r => STEPS[srcOf(r)].filter(([k]) => !r.surge || !EXPLAIN.includes(k));

/* ---------- header ---------- */

function renderTop() {
    const sys = S.sys, o = sys?.ollama, cf = isCf(), eng = cf ? 'claude' : S.eng;
    for (const x of $('#src').children) x.classList.toggle('on', x.dataset.v === S.src);
    for (const x of $('#eng').children) x.classList.toggle('on', x.dataset.v === eng);
    for (const x of $('#mix').children) x.classList.toggle('on', x.dataset.v === S.mix);
    for (const x of $('#cm').children) x.classList.toggle('on', x.dataset.v === S.cm[S.src]);
    $('#cm').hidden = eng !== 'claude';
    $('#eng').classList.toggle('off', cf);
    $('#eng').title = cf ? 'Codeforces always uses Claude, it has to follow your CLAUDE.md workflow' : 'Who solves them';
    document.querySelectorAll('[data-for]').forEach(e => { e.hidden = e.dataset.for !== S.src; });
    $('#surge').checked = S.surge; $('#auto').checked = S.auto; $('#voice').checked = !!sys?.voice;

    const pm = $('#p-model'), pa = $('#p-acct');
    const engOk = eng === 'claude' ? sys?.claude : o?.up && o.hasModel;
    const lm = $('#lm'), running = !!(o?.up && o.loaded);
    lm.hidden = !sys || eng !== 'local';
    lm.textContent = S.lmBusy ? (running ? 'Stopping' : 'Starting') : running ? 'Stop model' : 'Start model';
    lm.disabled = !!S.lmBusy;
    pm.className = `pill ${!sys ? '' : eng === 'claude' ? (engOk ? 'on' : 'off') : running ? 'on' : ''}`;
    pm.lastElementChild.textContent = !sys ? '' : eng === 'claude' ? (sys.claude ? 'Claude Code' : 'Claude CLI not found')
        : o.up && !o.hasModel ? `${sys.cfg.model} not pulled` : `${sys.cfg.model} · ${running ? 'running' : 'off'}`;
    if (cf) {
        pa.className = `pill ${S.cf ? 'on' : ''}`;
        pa.lastElementChild.textContent = S.cf ? `${S.cf.handle} · ${S.cf.left} left in ${S.cf.contestsLeft} contests` : `${sys?.cfg.handle || ''} · loading`;
    } else {
        pa.className = `pill ${S.lc?.isSignedIn ? 'on' : S.lc ? 'off' : ''}`;
        pa.lastElementChild.textContent = !S.lc ? 'checking LeetCode' : S.lc.isSignedIn ? S.lc.username : 'LeetCode: not ready';
    }

    const b = $('#go'), busy = going(S.live);
    b.textContent = busy ? 'Stop' : cf ? (pickId() ? `Solve ${pickId()}` : 'Start') : 'Start';
    b.className = `go${busy ? ' stop' : ''}`;
    b.disabled = !busy && !(cf ? sys?.claude && pickId() : S.lc?.isSignedIn && (eng === 'local' || sys?.claude));

    const msg = S.err || (!cf && S.lc && !S.lc.ok ? S.lc.error : !cf && S.lc && !S.lc.isSignedIn ? `Sign in to leetcode.com in ${S.lc.browser}, then reload this page.` : S.live?.status === 'error' ? S.live.error : '');
    $('#banner').hidden = !msg;
    $('#banner').textContent = msg || '';
}

/* ---------- history ---------- */

function renderHist() {
    const cur = run()?.id;
    const shown = hist();
    $('#hcount').textContent = shown.length ? `${shown.length} run${shown.length === 1 ? '' : 's'}` : '';
    let day = '';
    $('#hist').innerHTML = shown.length ? shown.map(r => {
        const [d, t] = r.id.split('_'), cf = srcOf(r) === 'cf', q0 = r.questions[0];
        const ok = r.questions.filter(q => q.status === 'accepted' || q.status === 'verified').length;
        const open = !going(r) && (cf ? q0 && !['accepted', 'skipped'].includes(q0.status) : r.questions.some(q => !['accepted', 'verified'].includes(q.status) && !(q.status === 'skipped' && q.note)));
        const st = going(r) ? 'solving' : cf ? (q0?.status || 'failed') : !r.questions.length ? 'failed' : ok === r.questions.length ? 'accepted' : ok ? 'solving' : 'failed';
        // one row per run under a date heading: what it was, how it ended, and a way to carry on
        const head = d !== day ? `<div class="hday">${new Date(`${d}T00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</div>` : '';
        day = d;
        const name = cf ? (q0 ? `${esc(q0.title || q0.slug)}` : 'Codeforces') : r.questions.length ? r.questions.map(q => esc(q.title)).join(', ') : 'LeetCode run';
        const tag = cf ? (q0 ? `${esc(q0.frontendId || q0.slug)}${q0.diff ? ` · ${q0.diff}` : ''}` : 'CF') : `LeetCode${r.surge ? ' · surge' : ''}`;
        const line = cf ? (going(r) ? 'in progress' : q0 ? STATUS[q0.status] : r.status) : `${r.questions.filter(q => q.status === 'accepted').length} of ${r.questions.length} accepted${r.questions.some(q => q.status === 'verified') ? ` · ${r.questions.filter(q => q.status === 'verified').length} to submit` : ''}${going(r) ? ' · in progress' : ''}`;
        return `${head}<div class="hrow ${st}${r.id === cur ? ' on' : ''}" data-id="${r.id}" title="Open it and read every step">
            <i class="hdot"></i><div class="hmain"><b>${name}</b><small><span class="htag">${tag}</span>${line} · ${t.slice(0, 2)}:${t.slice(2, 4)}</small></div>
            ${open ? `<button class="rs" data-resume="${r.id}" title="Carry on with this run">Resume</button>` : ''}</div>`;
    }).join('') : '<div class="empty">No runs yet.</div>';
}

/* ---------- rail ---------- */

const cfChip = (c, p, cur) => `<div class="qcard static ${p.solved ? 'solved' : p.skipped ? 'skipped' : p.over ? 'over' : ''}${p.index === cur ? ' on' : ''}"
    title="${esc(p.name)} · ${p.rating || 'unrated'}${p.solved ? ' · already solved' : p.over ? ' · above your rating cap' : p.skipped ? ' · skipped' : ''}"><i class="dot"></i><b>${esc(p.index)}</b><span>${p.rating || '?'}</span>${p.solved ? '<em>solved</em>' : ''}</div>`;

function renderRail() {
    const r = run(), el = $('#set'), qs = r?.questions || [];
    if (r && srcOf(r) === 'cf') {
        const q = qs[0];
        // one button for the whole contest; the per-problem row opens in a small card under it
        const c = r.contest, done = c ? c.problems.filter(p => p.solved).length : 0;
        el.innerHTML = !c || !q ? '' : `<button class="qcard static pick ${q.status}${S.pop ? ' on' : ''}" id="pick" title="${esc(c.name)}"><i class="dot"></i><b>${esc(q.frontendId)}</b><span>${q.diff || '?'}</span><em>${done}/${c.problems.length} solved</em></button>
            ${S.pop ? `<div class="card pop"><b>${esc(c.name)}</b><div class="set">${c.problems.map(p => cfChip(c, p, q.index)).join('')}</div></div>` : ''}`;
    } else {
        if (el.querySelector('.static')) el.innerHTML = '';
        // keep existing chips (so only new ones animate in), just refresh their contents
        while (el.children.length > qs.length) el.lastChild.remove();
        qs.forEach((q, i) => {
            let c = el.children[i];
            if (!c || c.dataset.slug !== q.slug) { const nc = document.createElement('div'); nc.dataset.slug = q.slug; c ? el.replaceChild(nc, c) : el.appendChild(nc); c = nc; }
            c.dataset.qi = i;
            c.className = `qcard ${q.status}${i === S.view.qi ? ' on' : ''}`;
            c.title = `${q.title} · ${STATUS[q.status]}${q.daily ? ' · daily' : ''}${q.swapFor ? ` · swapped in for ${q.swapFor}` : ''}`;
            c.innerHTML = `<i class="dot"></i><b>${esc(q.frontendId)}</b><span class="${q.diff}">${String(q.diff)[0]}</span>${q.daily ? '<em>daily</em>' : ''}`;
        });
    }
    const q = qs[Math.min(S.view.qi, qs.length - 1)];
    $('#qt').innerHTML = q ? `<b>${esc(q.title)}</b><a href="${esc(q.url)}" target="_blank" rel="noopener">open ↗</a>` : '';
    const n = $('#note'), busy = going(r);
    n.textContent = !r ? '' : busy ? (r.note || (r.cur ? '' : 'Working')) : r.status === 'waiting' ? (q?.status === 'ready' ? 'Ready: submit it with CPH' : 'Your turn') : r.status === 'done' ? 'Finished' : r.status === 'stopped' ? 'Stopped' : r.status === 'error' ? 'Hit an error' : '';
    n.classList.toggle('busy', busy && !!n.textContent);
    $('#follow').hidden = !(going(S.live) && (!S.follow || S.old));
    // Resume sits on the open question too, whenever it was left in the middle; a finished one does not need it
    const left = r && (srcOf(r) === 'cf' ? !!qs[0] && !['accepted', 'skipped'].includes(qs[0].status) && !!qs[0].statement
        : qs.some(x => !['accepted', 'verified'].includes(x.status) && !(x.status === 'skipped' && x.note)));
    $('#resume').hidden = !left || going(S.live) || (!S.old && srcOf(r) === 'cf' && qs[0].status === 'ready');
    $('#choose').hidden = !isCf() || going(S.live);
    $('#choose').classList.toggle('on', !!S.pick);
    $('#choose').textContent = S.pick ? `Picked ${pickId()}` : 'Pick problem';
    $('#side').classList.toggle('on', !S.wide);
    $('#probbtn').classList.toggle('on', S.prob);
}

/* ---------- editor: a textarea typed over a highlighted copy, so it edits like an editor and looks like the code view ---------- */

const edKey = (r, qi, att) => `${r.id}|${qi}|${srcOf(r) === 'cf' ? 'file' : att}`;
const canEdit = r => !!r && r === S.live && !S.old && !going(r);

function stripComments(code, lang) {
    const py = lang === 'python3', X = '\u0000';
    let out = '', i = 0;
    const toEol = () => { while (i < code.length && code[i] !== '\n') i++; out += X; };
    while (i < code.length) {
        const c = code[i], d = code[i + 1];
        if (c === '"' || c === "'") {
            // strings are copied whole, a // or # inside one is not a comment
            const q = py && code.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
            let j = i + q.length;
            while (j < code.length && !code.startsWith(q, j) && (q.length === 3 || code[j] !== '\n')) j += code[j] === '\\' ? 2 : 1;
            j = Math.min(code.length, j + q.length);
            out += code.slice(i, j); i = j;
        }
        else if (py ? c === '#' : c === '/' && d === '/') toEol();
        else if (!py && c === '/' && d === '*') {
            const j = code.indexOf('*/', i + 2), end = j < 0 ? code.length : j + 2;
            out += code.slice(i, end).split('\n').map(() => X).join('\n'); i = end;
        }
        else { out += c; i++; }
    }
    // a line that held nothing but a comment goes away completely
    return out.split('\n').filter(l => !(l.includes(X) && !l.replaceAll(X, '').trim()))
        .map(l => l.replaceAll(X, '').replace(/\s+$/, '')).join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
}

function edHtml(r, q) {
    const cf = srcOf(r) === 'cf';
    return `<div class="tabs edbar"><span class="file">${esc(cf ? q.base : q.slug)}</span><span class="edst" id="edst"></span>
        <button class="tab r" id="edstrip" title="Delete every comment">Remove comments</button>
        <button class="tab" id="edrevert" title="${cf ? 'Throw the edits away and go back to the code in your file' : 'Back to the last saved version'}">Revert</button>
        ${cf ? '<button class="tab go2" id="edrun" title="Go back to the Verdict page and run this copy on the samples">Run samples</button>'
            : '<button class="tab" id="edrun" title="Run this code on the LeetCode samples">Run samples</button><button class="tab go2" id="edsubmit" title="Run the samples, then submit this code to LeetCode">Submit</button>'}
        <button class="tab" id="edclose">Close</button></div>
        <div class="ed"><div class="gut" id="gut"></div><div class="edscroll"><div class="edin"><pre class="code" id="edhl"></pre><textarea id="edta" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" wrap="off"></textarea></div></div></div>
        <div class="edhint"><kbd>Tab</kbd> indent · <kbd>⇧Tab</kbd> outdent · <kbd>⌘/</kbd> comment · <kbd>⌘Z</kbd> undo · <kbd>Esc</kbd> leave the editor</div>`;
}

// what a sample run found, as cards (compile error, or each sample with its output against the expected one)
const sampleHtml = (sr, only) => !sr ? '' : sr.error ? `<pre class="err">${esc(sr.error)}</pre>`
    : `<div class="cases">${sr.cases.filter(c => !only || !c.ok).map((c, i) => `<div class="case ${c.ok ? 'ok' : 'no'}"><div class="hd"><span>Sample ${sr.cases.indexOf(c) + 1}</span><span class="st ${c.ok ? 'accepted' : 'failed'}">${c.ok ? 'pass' : 'mismatch'}</span></div>
        <div class="kv"><span>input</span><div>${esc(c.input)}</div><span>output</span><div>${esc(c.out)}</div><span>expected</span><div>${esc(c.exp)}</div></div></div>`).join('')}</div>`;

function edStatus(msg, bad) {
    const el = $('#edst'), e = S.edit;
    if (!el || !e) return;
    if (msg !== undefined) { e.msg = msg; e.bad = !!bad; }
    const dirty = e.text !== e.orig;
    el.textContent = e.msg || (isCfRun() ? (dirty ? 'Edited copy, only for the submit. Your file stays as it is.' : 'Same as your file') : dirty ? 'Unsaved changes' : 'Saved');
    el.className = `edst${e.bad ? ' bad' : dirty && !e.msg ? ' dirty' : ''}`;
}

function edPaint() {
    const e = S.edit, n = e.text.split('\n').length, g = $('#gut');
    $('#edhl').innerHTML = `${hl(e.text, e.lang, false)}\n`;
    if (+g.dataset.n !== n) { g.dataset.n = n; g.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n'); }
    edStatus();
}

function edMount() {
    const ta = $('#edta'), e = S.edit;
    ta.value = e.text;
    edPaint();
    ta.oninput = () => { e.text = ta.value; e.msg = ''; e.bad = false; edPaint(); };
    ta.onkeydown = edKeys;
    if (e.focus) { ta.focus({ preventScroll: true }); ta.setSelectionRange(e.sel[0], e.sel[1]); }
}

const PAIRS = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'" };
// every change goes through insertText, so Cmd Z walks back through them like any other typing
const edPut = (ta, from, to, text, a, b) => {
    ta.setSelectionRange(from, to);
    document.execCommand(text ? 'insertText' : 'delete', false, text);
    ta.setSelectionRange(a, b ?? a);
};

function edKeys(e) {
    const ta = e.target, v = ta.value, a = ta.selectionStart, b = ta.selectionEnd, mod = e.metaKey || e.ctrlKey, k = e.key;
    const ls = v.lastIndexOf('\n', a - 1) + 1;
    // the whole lines touched by the selection
    const block = () => { let le = v.indexOf('\n', b > a && v[b - 1] === '\n' ? b - 1 : b); if (le < 0) le = v.length; return [le, v.slice(ls, le).split('\n')]; };
    const lines = fn => { const [le, l] = block(), t = fn(l).join('\n'); if (t !== v.slice(ls, le)) edPut(ta, ls, le, t, ls, ls + t.length); };
    const stop = () => e.preventDefault();

    if (mod && k === 's') { stop(); edSend(isCfRun() ? 'run' : 'save'); }
    else if (mod && k === '/') {
        stop();
        const tok = S.edit.lang === 'python3' ? '#' : '//', re = new RegExp(`^(\\s*)${tok} ?`);
        lines(l => {
            const real = l.filter(x => x.trim());
            if (real.length && real.every(x => re.test(x))) return l.map(x => x.replace(re, '$1'));
            const ind = Math.min(...real.map(x => x.match(/^\s*/)[0].length));
            return l.map(x => x.trim() ? `${x.slice(0, ind)}${tok} ${x.slice(ind)}` : x);
        });
    }
    else if (mod || e.altKey) return;
    else if (k === 'Tab') {
        stop();
        if (a === b && !e.shiftKey) return edPut(ta, a, a, ' '.repeat(4 - (a - ls) % 4), a + 4 - (a - ls) % 4);
        lines(l => l.map(x => e.shiftKey ? x.replace(/^( {1,4}|\t)/, '') : x ? `    ${x}` : x));
    }
    else if (k === 'Enter') {
        stop();
        const ind = v.slice(ls, a).match(/^[ \t]*/)[0], prev = v[a - 1];
        const deeper = '{(['.includes(prev || ' ') || (S.edit.lang === 'python3' && prev === ':');
        // Enter between a fresh pair of braces opens a block
        if (a === b && deeper && PAIRS[prev] === v[a]) edPut(ta, a, a, `\n${ind}    \n${ind}`, a + 5 + ind.length);
        else { const t = `\n${ind}${deeper ? '    ' : ''}`; edPut(ta, a, b, t, a + t.length); }
    }
    else if (a === b && ')]}"\''.includes(k) && v[a] === k) { stop(); ta.setSelectionRange(a + 1, a + 1); }          // type over the closer that is already there
    else if (PAIRS[k] && a !== b) { stop(); edPut(ta, a, b, k + v.slice(a, b) + PAIRS[k], a + 1, b + 1); }                // wrap the selection
    else if (PAIRS[k] && (!v[a] || /[\s)\]};,]/.test(v[a])) && !((k === '"' || k === "'") && /[\w\\]/.test(v[a - 1] || ''))) { stop(); edPut(ta, a, a, k + PAIRS[k], a + 1); }
    else if (k === 'Backspace' && a === b && a > 0) {
        if (PAIRS[v[a - 1]] && PAIRS[v[a - 1]] === v[a]) { stop(); edPut(ta, a - 1, a + 1, '', a - 1); }
        // inside the indentation, backspace goes back one indent stop
        else if (a > ls && /^ +$/.test(v.slice(ls, a))) { stop(); const n = (a - ls - 1) % 4 + 1; edPut(ta, a - n, a, '', a - n); }
    }
}

async function edSend(action) {
    const e = S.edit, r = run(), qi = S.view.qi;
    if (srcOf(r) === 'cf') {
        // Codeforces: leave the editor, and the Verdict page runs this copy on the samples
        S.edit = null; S.view.step = 'done'; S.follow = false;
        return cfAct('run', e.text);
    }
    if (e.busy) return;
    e.busy = true;
    edStatus(action === 'save' ? 'Saving' : 'Sending to LeetCode');
    try {
        const text = e.text;
        await api('/api/code', { qi, code: text, action });
        e.orig = text;
        if (action !== 'save') { S.edit = null; S.follow = true; }
        else {
            // on LeetCode an edit is kept as its own attempt
            S.live = await api(`/api/runs/${r.id}`);
            S.view.att = S.live.questions[qi].attempts.length - 1;
            e.key = edKey(S.live, qi, S.view.att);
            edStatus('Saved as your own attempt');
        }
    } catch (x) { edStatus(x.message, true); }
    e.busy = false;
    render();
}

// Run samples / Submit / Discard on the Verdict page. With code: that edited copy becomes what gets run and submitted.
async function cfAct(action, code) {
    S.act = action; S.err = ''; S.caseOpen = undefined; render();
    try { await api('/api/code', code === undefined ? { action } : { code, action }); } catch (x) { S.err = x.message; }
    S.act = ''; render();
}

// step 7 as the page shows it: the approach and the complexity, without the housekeeping lines
const wrapUp = t => String(t || '').split('\n').filter(l => !/^\s*(?:[-*]\s*)?\**\s*(files?|clean-?up|temp files?)\b/i.test(l)).join('\n');

/* ---------- choosing a contest and a problem yourself ---------- */

const pickId = () => S.pick ? `${S.pick.cid}${S.pick.index}` : S.cf?.next ? `${S.cf.next.contest.id}${S.cf.next.index}` : '';

async function openChooser() {
    S.chooser = true; render();
    if (!S.all) { try { S.all = (await api('/api/cf/all')).contests; } catch (e) { S.err = e.message; S.chooser = false; } render(); }
    $('#cq')?.focus();
}

function renderChooser() {
    const el = $('#chooser');
    el.hidden = !S.chooser;
    if (!S.chooser) return;
    $('#cleft').classList.toggle('on', S.cleft);
    $('#cnew').textContent = S.cnew ? 'Newest first' : 'Oldest first';
    $('#cskip').classList.toggle('on', S.cskip);
    el.classList.toggle('skipping', S.cskip);
    const list = $('#clist');
    if (!S.all) { list.innerHTML = '<div class="wait"><i class="spin"></i>Reading the contests</div>'; return; }
    const words = $('#cq').value.toLowerCase().split(/\s+/).filter(Boolean), nx = S.cf?.next;
    // a search matches the contest (number or name) or any of its problems (index, id like 1822G2, name)
    let rows = S.all.filter(c => (!S.cleft || c.left) && words.every(w => `${c.id} ${c.name}`.toLowerCase().includes(w) || c.problems.some(p => `${c.id}${p.index} ${p.name}`.toLowerCase().includes(w))));
    if (S.cnew) rows = rows.slice().reverse();
    const cur = pickId();
    $('#ccount').textContent = `${rows.length} contest${rows.length === 1 ? '' : 's'}${rows.length > 60 ? ' · showing the first 60, search to narrow it down' : ''}${S.cskip ? ' · click a problem to skip it or bring it back' : ''}`;
    const kind = p => p.solved ? 'solved' : p.skipped ? 'skipped' : p.over ? 'over' : 'todo';
    // newest saved run per problem, so a solved one can be opened to see how it went
    const saved = {};
    for (const r of S.hist) if (srcOf(r) === 'cf' && r.questions[0] && !saved[r.questions[0].slug]) saved[r.questions[0].slug] = r.id;
    const tip = S.cskip ? { solved: 'already solved', skipped: 'skipped, click to bring it back', over: 'click to mark it skipped', todo: 'click to mark it skipped' }
        : { solved: 'solved, click to solve it again', skipped: 'skipped earlier, click to solve it anyway', over: 'above your rating cap or unrated', todo: 'not solved yet' };
    list.innerHTML = rows.slice(0, 60).map(c => {
        const done = c.problems.filter(p => p.solved).length, isNext = nx?.contest.id === c.id;
        return `<div class="crow${isNext ? ' nx' : ''}${c.left ? '' : ' full'}">
            <div class="cinfo"><div class="cn">${esc(c.name)}</div>
                <div class="cm"><span>#${c.id}</span><span class="bar2"><i style="width:${Math.round(100 * done / c.problems.length)}%"></i></span><span>${done} of ${c.problems.length} solved</span>${c.left ? `<span class="left">${c.left} to solve</span>` : ''}${isNext ? '<span class="tag">default</span>' : ''}</div></div>
            <div class="cps">${c.problems.map(p => `<button class="pc ${kind(p)}${`${c.id}${p.index}` === cur ? ' cur' : ''}" data-pick="${c.id}|${esc(p.index)}" ${p.solved && saved[`${c.id}${p.index}`] ? `data-run="${saved[`${c.id}${p.index}`]}"` : ''} title="${esc(p.name)} · ${p.rating || 'unrated'} · ${p.solved && saved[`${c.id}${p.index}`] ? 'solved here, click to see every step' : tip[kind(p)]}"><b>${esc(p.index)}</b><span>${p.rating || '–'}</span>${p.solved && saved[`${c.id}${p.index}`] ? '<u></u>' : ''}</button>`).join('')}</div></div>`;
    }).join('') || '<div class="empty">No contest matches that.</div>';
}

/* ---------- stage ---------- */

// LeetCode, normal mode: once the samples pass it is the user's call, same as on Codeforces
const lcActs = (r, a, busy) => canEdit(r) && a.done && a.run?.ok && !a.submit ? `<div class="row lcacts"><button class="btn" id="edit3">Edit code</button><button class="btn pri glow" id="lcsubmit" ${busy ? 'disabled' : ''}>Submit</button></div>` : '';

function lcPane(r, q, qi, live) {
    const { step, att } = S.view;
    const a = q.attempts[Math.min(att, q.attempts.length - 1)];
    if (!a) return `<div class="wait">${live ? '<i class="spin"></i>Working' : 'Nothing here yet.'}</div>`;
    const tabs = `<div class="tabs">${q.attempts.map((x, i) => `<button class="tab${x === a ? ' on' : ''}" data-att="${i}">Attempt ${x.n} · ${WHY[x.why]}</button>`).join('')}${step === 'code' && a.done ? `${canEdit(r) ? '<button class="tab r" id="edit" title="Change the code yourself, then run or submit it">Edit</button>' : ''}<button class="tab${canEdit(r) ? '' : ' r'}" id="copy">Copy</button>` : ''}</div>`;
    if (step === 'code' && S.edit?.key === edKey(r, qi, S.view.att)) return edHtml(r, q);
    if (step === 'code') {
        const typing = live && !a.done;
        return `${tabs}<pre class="code num${typing ? ' caret' : ''}" id="live">${hl(a.done ? a.code : (liveCode(a.text) || a.text), r.lang)}</pre>`;
    }
    if (step === 'run') {
        if (!a.run) return `${tabs}<div class="wait">${live ? '<i class="spin"></i>Running the samples on LeetCode' : 'Samples were not run for this attempt.'}</div>`;
        if (a.run.error) return `${tabs}<h4>${esc(a.run.msg)}</h4><pre class="err">${esc(a.run.error)}</pre>`;
        return `${tabs}<div class="cases">${a.run.cases.map((c, i) => `<div class="case ${c.ok ? 'ok' : 'no'}" style="animation-delay:${i * 90}ms">
            <div class="hd"><span>Sample ${i + 1}</span><span class="st ${c.ok ? 'accepted' : 'failed'}">${c.ok ? 'pass' : 'mismatch'}</span></div>
            <div class="kv"><span>input</span><div>${esc(c.input)}</div><span>output</span><div>${esc(c.out)}</div><span>expected</span><div>${esc(c.exp)}</div></div></div>`).join('')}</div>${lcActs(r, a)}`;
    }
    const s = a.submit;
    if (!s && a.run?.ok && canEdit(r)) return `${tabs}<div class="vd go"><div class="vring">${VI.go}</div><div class="vh">Samples passed</div><div class="vs">Change anything you like, then submit it to LeetCode</div>${lcActs(r, a)}</div>`;
    if (!s) return `${tabs}<div class="wait">${live ? '<i class="spin"></i>Getting ready to submit' : a.run?.ok ? 'Samples passed. This attempt was not submitted.' : 'This attempt was not submitted.'}</div>`;
    if (s.pending) return `${tabs}<div class="wait"><i class="spin"></i>Submitted, waiting for the judge</div>`;
    return `${tabs}<div class="verdict ${s.ok ? 'ok' : 'no'}"><div class="big">${esc(s.msg)}</div>
        <small>${s.total != null ? `${s.passed} / ${s.total} test cases passed` : ''}</small>
        ${s.ok ? `<div class="stats"><div class="stat"><b>${esc(s.runtime)}</b><small>runtime${s.rtPct != null ? ` · beats ${(+s.rtPct).toFixed(1)}%` : ''}</small></div>
            <div class="stat"><b>${esc(s.memory)}</b><small>memory${s.memPct != null ? ` · beats ${(+s.memPct).toFixed(1)}%` : ''}</small></div></div>` : ''}</div>
        ${s.error ? `<pre class="err">${esc(s.error)}</pre>` : !s.ok && s.lastInput ? `<div class="case no"><div class="hd"><span>Failing test</span></div>
            <div class="kv"><span>input</span><div>${esc(s.lastInput)}</div><span>output</span><div>${esc(s.got)}</div><span>expected</span><div>${esc(s.expected)}</div></div></div>` : ''}`;
}

const VI = {
    ok: '<svg viewBox="0 0 24 24" class="draw"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    no: '<svg viewBox="0 0 24 24" class="draw"><path d="M7 7l10 10M17 7L7 17"/></svg>',
    go: '<svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>',
    idle: '<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z"/></svg>',
    wait: '<svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="18" cy="12" r="1.4"/></svg>',
};

// The Verdict step: one status card (samples -> submit -> verdict), the sample results to click through, the wrap-up.
function verdictHtml(r, q, s) {
    const v = q.verdict, can = canEdit(r) && !!q.code, busy = S.act, running = busy === 'run' || !!q.sampleRun?.pending, sr = running ? null : q.sampleRun;
    // a sample run made after the last submit is the news; otherwise the judge's word is
    const judged = (v || q.submitted) && !running && !(sr && sr.at > (q.submitted || 0));
    const [state, icon, title, sub] = running ? ['work', 'wait', 'Running the samples', 'Compiling your code and checking each sample']
        : busy === 'submit' ? ['work', 'go', 'Submitting', 'Sending it to Codeforces through your browser']
        : judged && (!v || v.pending) ? ['work', 'wait', v?.msg || 'Submitted', 'Codeforces is judging it']
        : judged && v.ok ? ['ok', 'ok', 'Accepted', `All ${v.test} tests passed`]
        : judged ? ['no', 'no', v.msg, `on test ${v.test}`]
        : sr?.error ? ['no', 'no', 'Compilation error', 'Fix it in the editor and run the samples again']
        : sr && !sr.ok ? ['no', 'no', 'A sample does not match', 'Compare the output below, or submit if any valid answer is accepted']
        : sr ? ['go', 'go', 'Samples passed', `${sr.cases.length} of ${sr.cases.length}. Ready to submit`]
        : q.code ? ['idle', 'idle', 'Ready to submit', 'Run the samples first, then submit'] : ['idle', 'wait', 'Not there yet', 'The solution has not been written'];
    const n1 = running ? 'on' : sr ? (sr.ok ? 'done' : 'bad') : judged ? 'done' : 'todo';
    const n2 = busy === 'submit' ? 'on' : judged ? 'done' : 'todo';
    const n3 = !judged ? 'todo' : !v || v.pending ? 'on' : v.ok ? 'done' : 'bad';
    const track = `<div class="vtrack"><span class="vn ${n1}"><i></i>Samples</span><u class="${n1 === 'done' ? 'f' : ''}"></u><span class="vn ${n2}"><i></i>Submit</span><u class="${n2 === 'done' ? 'f' : ''}"></u><span class="vn ${n3}"><i></i>Verdict</span></div>`;
    const stats = state === 'ok' ? `<div class="stats"><div class="stat"><b>${v.time} ms</b><small>time</small></div><div class="stat"><b>${v.memory} KB</b><small>memory</small></div><div class="stat"><b>${v.test}</b><small>tests</small></div></div>` : '';
    const acts = !can ? '' : `<div class="row"><button class="btn" id="edit2" ${busy ? 'disabled' : ''}>Edit code${q.draft ? '<em title="You are working on an edited copy"></em>' : ''}</button>
        <button class="btn" id="cfrun" ${busy || running ? 'disabled' : ''}>Run samples</button>
        ${sr && !sr.error ? `<button class="btn${sr.ok ? ' pri glow' : ''}" id="cfsubmit" ${busy ? 'disabled' : ''}>Submit</button>` : ''}</div>`;
    // each sample is a chip; clicking one opens its input, output and expected output
    const open = sr?.cases.length ? (S.caseOpen ?? sr.cases.findIndex(c => !c.ok)) : -1, c = sr?.cases[open];
    const cases = !sr ? '' : sr.error ? `<pre class="err vcerr">${esc(sr.error)}</pre>` : `<div class="vcs">${sr.cases.map((x, i) => `<button class="vc ${x.ok ? 'ok' : 'no'}${i === open ? ' on' : ''}" data-case="${i}">Sample ${i + 1}<b>${x.ok ? '✓' : '✕'}</b></button>`).join('')}</div>
        ${c ? `<div class="case ${c.ok ? 'ok' : 'no'} vcd"><div class="kv"><span>input</span><div>${esc(c.input)}</div><span>output</span><div>${esc(c.out)}</div><span>expected</span><div>${esc(c.exp)}</div></div></div>` : ''}`;
    // step 7's bullets ("Approach: ...", "Complexity: ...") become cards
    const text = wrapUp(s?.text), bits = [...text.matchAll(/^\s*[-*]\s*\*\*(.+?):?\*\*:?\s*(.+)$/gm)];
    const wrap = !s ? '' : bits.length ? `<div class="vwrap">${bits.map(m => `<div class="vw"><h4>${esc(m[1])}</h4><div class="prose">${md(m[2])}</div></div>`).join('')}</div>` : `<div class="prose wrap">${md(text)}</div>`;
    return `<div class="vd ${state}"><div class="vring">${VI[icon]}</div><div class="vh">${esc(title)}</div><div class="vs">${esc(sub)}</div>${stats}${track}${acts}</div>${cases}${wrap}`;
}

function cfPane(r, q, live) {
    const { step } = S.view, s = q.steps[step];
    if (step === 'code' && q.code && S.edit?.key === edKey(r, 0, 0)) return edHtml(r, q);
    if (step === 'code') return `<div class="tabs"><span class="file">${esc(q.base || '')}</span>${q.code ? `${canEdit(r) ? '<button class="tab r" id="edit" title="Change the code yourself before you submit">Edit</button>' : ''}<button class="tab${canEdit(r) ? '' : ' r'}" id="copy">Copy</button>` : ''}</div>
        ${q.code ? `<pre class="code num" id="code">${hl(q.code, 'cpp')}</pre>` : `<div class="wait">${live ? '<i class="spin"></i>Writing the solution' : 'No code yet. Say "code it" when you are ready.'}</div>`}`;
    if (step === 'done') return verdictHtml(r, q, s);
    return `<div class="prose${live ? ' caret' : ''}" id="live">${md(s?.text)}</div>`;
}

function samples(q) {
    const t = q.tests?.length ? q.tests.map(x => [x.input, x.output]) : (q.examples || []).map(x => [x, null]);
    return t.length ? `<h4>Samples</h4><div class="cases">${t.map(([i, o], k) => `<div class="case" style="animation-delay:${k * 70}ms"><div class="hd"><span>Sample ${k + 1}</span></div>
        <div class="kv"><span>input</span><div>${esc(i.trim())}</div>${o == null ? '' : `<span>output</span><div>${esc(o.trim())}</div>`}</div></div>`).join('')}</div>` : '';
}
// Codeforces statements open with four boilerplate lines: the limits become two small tags, plain stdin/stdout is dropped
function limits(text) {
    const tags = [];
    const body = String(text || '').replace(/^(time limit per test|memory limit per test|input|output): *(.*)\n/gim, (m, k, v) => {
        k = k.toLowerCase();
        if (k.startsWith('time')) tags.push(v.replace(/ seconds?/, ' s'));
        else if (k.startsWith('memory')) tags.push(v.replace(/ megabytes?/, ' MB'));
        else if (!/^standard (input|output)$/i.test(v.trim())) tags.push(`${k}: ${v.trim()}`);
        return '';
    });
    return { tags, body };
}
const statement = q => {
    const l = limits(q.statement), tags = [...(q.tags || []), ...l.tags];
    return `${tags.length ? `<div class="tags">${tags.map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}<div class="prose">${md(l.body)}</div>`;
};

function paneHtml(r, q, qi) {
    const { step } = S.view, live = stepState(r, q, qi, step).st === 'live';
    if (step === 'question') return q.statement
        ? `<div class="sect">${statement(q)}</div>${samples(q)}`
        : `<div class="wait">${q.note ? esc(q.note) : going(r) ? `<i class="spin"></i>${esc(r.note || 'Opening the question')}` : 'Not started yet.'}</div>`;
    if (srcOf(r) === 'cf') return cfPane(r, q, live);
    if (q.steps[step]) return `<div class="prose${step === 'thinking' ? ' think' : ''}${live ? ' caret' : ''}" id="live">${md(q.steps[step].text)}</div>`;
    return lcPane(r, q, qi, live);
}

// what was worked on lately, newest first, one card per problem (Codeforces) or per run (LeetCode)
function recent() {
    const cf = isCf(), seen = new Set();
    // a problem tried more than once shows as its furthest run, at the place of its latest one
    const rank = r => ['accepted', 'ready', 'solving'].indexOf(r.questions[0].status), best = {};
    for (const r of hist()) if (cf && srcOf(r) === 'cf' && r.questions.length) { const k = r.questions[0].slug, b = best[k]; if (!b || (rank(r) >= 0 && (rank(b) < 0 || rank(r) < rank(b)))) best[k] = r; }
    const rows = hist().filter(r => (srcOf(r) === 'cf') === cf && r.questions.length && !going(r) && (!cf || (!seen.has(r.questions[0].slug) && seen.add(r.questions[0].slug)))).map(r => cf ? best[r.questions[0].slug] : r).slice(0, 6);
    if (!rows.length) return '';
    return `<div class="recent"><h4>Recently worked on</h4><div class="rcs">${rows.map(r => {
        const [d, t] = r.id.split('_'), q = r.questions[0], when = `${d.slice(5)} ${t.slice(0, 2)}:${t.slice(2, 4)}`;
        const ok = r.questions.filter(x => x.status === 'accepted' || x.status === 'verified').length;
        const open = cf ? !['accepted', 'skipped'].includes(q.status) : r.questions.some(x => !['accepted', 'verified'].includes(x.status) && !(x.status === 'skipped' && x.note));
        const st = cf ? q.status : ok === r.questions.length ? 'accepted' : ok ? 'solving' : 'failed';
        return `<div class="rc ${st}" data-id="${r.id}" title="Open it and read every step"><i class="dot"></i>
            <div class="rct"><b>${cf ? `${esc(q.frontendId)} · ${esc(q.title)}` : r.questions.map(x => esc(x.frontendId)).join(', ')}</b>
            <small>${cf ? STATUS[q.status] : `${r.questions.filter(x => x.status === 'accepted').length}/${r.questions.length} accepted`} · ${when}</small></div>
            ${open ? `<button class="rs" data-resume="${r.id}">Resume</button>` : ''}</div>`;
    }).join('')}</div></div>`;
}

function hello() {
    const keys = '<div class="kbd"><kbd>←</kbd><kbd>→</kbd> steps<i></i><kbd>Space</kbd> talk<i></i><kbd>/</kbd> type<i></i><kbd>Esc</kbd> close</div>';
    if (isCf()) {
        const n = S.cf?.next, c = n?.contest, p = c?.problems.find(x => x.index === n.index);
        if (!n) return `<div class="hello"><span class="eyebrow">Codeforces</span><h2>${S.cf ? 'Nothing left to solve' : 'Reading your progress'}</h2>${S.cf ? '<div class="hrow2"><button class="btn" id="choose2">Pick a problem</button></div>' : '<div class="wait" style="justify-content:center"><i class="spin"></i></div>'}${recent()}${keys}</div>`;
        const saved = {};
        for (const r of S.hist) if (srcOf(r) === 'cf' && r.questions[0] && !saved[r.questions[0].slug]) saved[r.questions[0].slug] = r.id;
        // the contest as tiles: an open problem starts on click, one solved here opens its saved run
        const tile = x => {
            const id = `${c.id}${x.index}`, kind = x.solved ? 'solved' : x.skipped ? 'skipped' : x.over ? 'over' : 'todo', cur = x.index === n.index ? ' cur' : '';
            const body = `<b>${esc(x.index)}</b><span>${x.rating || '–'}</span>`;
            if (x.solved && saved[id]) return `<button class="pc ${kind}" data-pick="${c.id}|${esc(x.index)}" data-run="${saved[id]}" title="${esc(x.name)} · solved here, click to see every step">${body}<u></u></button>`;
            if (kind === 'todo') return `<button class="pc ${kind}${cur}" data-pick="${c.id}|${esc(x.index)}" title="${esc(x.name)} · click to solve it">${body}</button>`;
            return `<span class="pc ${kind}" title="${esc(x.name)}${x.solved ? ' · solved' : ''}">${body}</span>`;
        };
        return `<div class="hello"><span class="eyebrow">Next up · ${esc(c.name)}</span>
            <h2>${esc(p.name)}</h2>
            <div class="hmeta"><span>${c.id}${esc(p.index)}</span><span>rated ${p.rating}</span><span>${S.cf.left} left in ${S.cf.contestsLeft} contests</span></div>
            <div class="htiles">${c.problems.map(tile).join('')}</div>
            <div class="hrow2"><button class="btn pri glow big" id="go2" ${S.sys?.claude ? '' : 'disabled'}>Solve ${c.id}${esc(p.index)}</button><button class="btn big" id="choose2">Pick another</button><button class="btn big ghost" id="skipnext" title="Mark this problem skipped: it will not come up as the default again and stays out of History. You can bring it back from Pick another.">Skip it</button></div>
            ${recent()}${keys}</div>`;
    }
    return `<div class="hello"><span class="eyebrow">LeetCode</span><h2>Ready when you are</h2>
        <div class="hmeta"><span>today's daily</span><span>plus unsolved picks</span><span>solved step by step</span></div>
        <div class="hrow2"><button class="btn pri glow big" id="go2">Start</button></div>${recent()}${keys}</div>`;
}

const ABOUT = {
    lc: { question: 'as LeetCode states it', brief: 'what is being asked', examples: 'why the samples give those answers', thinking: 'scratchpad, out loud', approach: 'the plan and its cost', code: 'the solution', run: 'the samples, run on LeetCode', submit: 'the verdict' },
    cf: { question: 'statement and samples', goal: 'what is asked, in plain words', approach: 'the idea that cracks it', dry: 'the idea, run by hand', code: 'your file, in your style', samples: 'the provided samples', stress: 'edge cases and brute-force stress', done: 'wrap-up and verdict' },
};

function renderStage() {
    const r = run(), steps = $('#steps'), pane = $('#pane');
    if (!r || !r.questions.length) {
        // cleared together with its marker, or the bar would stay empty when the same run is opened again
        steps.innerHTML = ''; steps.dataset.sig = '';
        const h = going(r) ? `<div class="hello"><h2>${srcOf(r) === 'cf' ? 'Finding your next problem' : 'Picking your questions'}</h2><p>${esc(r.note || '')}</p></div>` : hello();
        if (pane.dataset.sig !== h) { pane.dataset.sig = h; pane.innerHTML = h; }
        return;
    }
    const qi = Math.min(S.view.qi, r.questions.length - 1), q = r.questions[qi];
    const bits = stepsFor(r).map(([k, name], i) => {
        const { st, has } = stepState(r, q, qi, k);
        return `${i ? `<span class="bar${st !== 'todo' ? ' done' : ''}"></span>` : ''}<button class="step ${st}${k === S.view.step ? ' on' : ''}" data-step="${k}" ${has ? '' : 'disabled'}><i></i>${name}</button>`;
    }).join('');
    if (steps.dataset.sig !== bits) { steps.dataset.sig = bits; steps.innerHTML = bits; }
    // only rebuild the pane when its shape changes, so a token patch never restarts animations
    const liveStep = stepState(r, q, qi, S.view.step).st === 'live';
    const sig = [r.id, qi, S.view.step, S.view.att, liveStep, q.attempts.length, JSON.stringify(q.attempts.map(a => [a.done, a.run?.msg, a.submit?.msg, a.submit?.pending])),
        q.statement ? 1 : 0, q.note || '', q.status, q.verdict?.id, q.verdict?.msg, q.submitted, q.sampleRun?.at, q.sampleRun?.pending, (q.draft || '').length, S.act, S.caseOpen, S.edit?.key === edKey(r, qi, S.view.att) ? 'E' : (q.code || '').length, canEdit(r), liveStep ? 0 : (q.steps[S.view.step]?.text || '').length].join('|');
    // an open editor is not rebuilt by news from the server: that would cost it the cursor and its undo history
    if (S.edit?.key === edKey(r, qi, S.view.att) && S.view.step === 'code' && $('#edta') && pane.dataset.ed === S.edit.key) return;
    pane.dataset.ed = S.edit && S.view.step === 'code' ? S.edit.key : '';
    if (pane.dataset.sig === sig && !(pane.dataset.ed && !$('#edta'))) return;
    pane.dataset.sig = sig;
    // a rebuild must not cost the editor its cursor
    const ta = $('#edta');
    if (ta && S.edit) { S.edit.focus = document.activeElement === ta; S.edit.sel = [ta.selectionStart, ta.selectionEnd]; }
    const list = stepsFor(r), si = list.findIndex(x => x[0] === S.view.step), name = (list[si] || [])[1] || '';
    const wide = ['code', 'run', 'question'].includes(S.view.step);
    pane.innerHTML = `<div class="col${wide ? ' widecol' : ''}"><div class="phead"><h2>${name}</h2><small>${ABOUT[srcOf(r)][S.view.step] || ''}</small><span class="n">${si + 1} / ${list.length}</span></div>${paneHtml(r, q, qi)}</div>`;
    if ($('#edta')) edMount();
    // the editor gets the whole stage to itself
    document.body.classList.toggle('editing', !!$('#edta'));
    if (liveStep) pane.scrollTop = pane.scrollHeight; else if (pane.dataset.at !== `${r.id}${qi}${S.view.step}`) pane.scrollTop = 0;
    pane.dataset.at = `${r.id}${qi}${S.view.step}`;
}

// the statement stays beside the steps, so an explanation can be read against the problem itself
function renderProb() {
    const r = run(), q = r?.questions[Math.min(S.view.qi, (r?.questions.length || 1) - 1)], el = $('#prob');
    document.body.classList.toggle('split-on', S.prob && !!q?.statement && S.view.step !== 'question');
    const sig = q?.statement ? `${r.id}${q.slug}` : '';
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    el.innerHTML = q?.statement ? `<h4>Problem</h4>${statement(q)}${samples(q)}` : '';
    el.scrollTop = 0;
}

/* ---------- conversation: a talk bar in the flow, and the full dialog on Space ---------- */

const curQ = () => { const r = run(); return r?.questions[Math.min(S.view.qi, (r?.questions.length || 1) - 1)]; };
const mine = () => !S.old && run() === S.live;

// a reply as one plain line: while it is being written the newest words, afterwards how it starts
const flat = t => String(t || '').replace(/```[\s\S]*?(```|$)/g, ' (code) ').replace(/[`*#>_]/g, '').replace(/\s+/g, ' ').trim();
const peek = m => { const t = flat(m.text); return m.live ? (t.length > 150 ? `… ${t.slice(-150)}` : t) : t.slice(0, 240); };

function renderTalk() {
    const r = run(), q = curQ(), chat = q?.chat || [], cf = srcOf(r) === 'cf';
    const idle = mine() && q?.statement && !(cf && going(r));
    const quick = !idle ? [] : cf
        ? [...(q.status === 'solving' && !q.steps.approach ? [['Code it', 'Code it.', 1]] : []), ['Hint', 'Give me just a small hint to start.'], ['Explain again', 'Explain the problem again, more simply.'], ['Bigger example', 'Walk me through a bigger example.'], ['Check my idea', ''],
            ...(q.status !== 'accepted' && q.status !== 'skipped' ? [['Skip problem', '!skip']] : [])]
        : [['Why this approach?', 'Why does this approach work? Explain simply.'], ['Explain the code', 'Walk me through the code, block by block.'], ['Edge cases', 'Which edge cases matter here?'], ['Another way?', 'Is there another way to solve it? Compare briefly.']];
    const qh = quick.map(([name, text, main]) => `<button data-say="${esc(text)}"${main ? ' class="main"' : ''}>${name}</button>`).join('');
    // the bar keeps only the main action; the full set of quick replies sits in the dialog
    if ($('#quick').dataset.sig !== qh) { $('#quick').dataset.sig = qh; $('#quick').innerHTML = quick.filter(x => x[2]).map(([name, text]) => `<button data-say="${esc(text)}" class="main">${name}</button>`).join(''); $('#dquick').innerHTML = qh; }

    // the latest exchange lives here, so the answer shows up in the flow once the dialog is gone
    let ci = -1;
    for (let i = chat.length - 1; i >= 0; i--) if (chat[i].role === 'claude') { ci = i; break; }
    const m = chat[ci], you = ci > 0 && chat[ci - 1].role === 'user' ? chat[ci - 1].text : '';
    const busy = mine() && going(r);
    $('#orb').className = `orb${S.rec === 'rec' ? ' rec' : busy || m?.live ? ' busy' : ''}`;
    const sig = `${r?.id}|${q?.slug}|${ci}|${m?.live ? 'L' : m?.text.length}|${!!q?.statement}`;
    const el = $('#last');
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    // one quiet line: the full exchange opens in the dialog
    el.innerHTML = m ? `${you ? `<span class="you">You: ${esc(flat(you).slice(0, 60))}</span>` : ''}<span class="ans" id="lastp" data-ci="${ci}">${esc(peek(m))}</span>`
        : `<div class="hint">${q?.statement ? 'Press Space to talk it through, or / to type.' : 'The conversation about each problem happens here.'}</div>`;
}

function renderDialog() {
    const veil = $('#veil');
    if (veil.hidden === S.dlg) { veil.hidden = !S.dlg; $('#msgs').dataset.sig = ''; }
    if (!S.dlg) return;
    const r = run(), q = curQ(), chat = q?.chat || [], el = $('#msgs');
    $('#dtitle').textContent = q?.title ? `${q.frontendId} · ${q.title}` : '';
    const st = $('#dstate');
    st.textContent = S.rec === 'rec' ? 'Listening, press Space to send' : S.rec === 'busy' ? 'Writing down what you said' : 'Space to talk · Enter to send';
    st.className = S.rec === 'rec' ? 'rec' : '';
    $('#mic').className = `orb big${S.rec === 'rec' ? ' rec' : S.rec === 'busy' ? ' busy' : ''}`;
    $('#box').disabled = !mine() || !q?.statement;
    const act = mine() && going(r) && r.note && srcOf(r) === 'cf' ? `<div class="act"><i class="spin"></i>${esc(r.note)}</div>` : '';
    const talking = S.rec !== 'idle' || S.draft;
    const draft = talking ? `<div class="bub user draft${S.rec === 'rec' ? ' caret' : ''}"><span>${esc(S.draft) || '<i>Listening</i>'}</span></div>` : '';
    const sig = `${r?.id}|${q?.slug}|${chat.map(m => `${m.role}${m.live ? 'L' : m.text.length}`).join(',')}|${act}|${draft}`;
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    el.innerHTML = (chat.length || talking ? chat.map((m, i) => m.role === 'user' ? `<div class="bub user">${esc(m.text)}</div>`
        : `<div class="bub claude"><span class="who">Claude</span><div class="prose${m.live ? ' caret' : ''}" id="bub${i}">${md(m.text)}</div></div>`).join('')
        : `<div class="empty">${q?.statement ? 'Nothing said yet. Press Space and talk, or type below.' : 'Open a problem first, then talk about it here.'}</div>`) + draft + act;
    el.scrollTop = el.scrollHeight;
}

function render() {
    document.body.classList.toggle('wide', S.wide);
    renderTop(); renderHist(); renderRail(); renderProb(); renderStage(); renderTalk(); renderDialog(); renderChooser();
    // remembered per tab, so a refresh comes back to the same run and the same step
    if (S.booted) try { sessionStorage.at = JSON.stringify({ id: run()?.id || '', old: S.old?.id || '', home: !!S.home, follow: S.follow, view: S.view }); } catch {}
}

/* ---------- live updates ---------- */

function followLive() {
    const r = S.live;
    if (!S.follow || S.old || !r?.cur) return;
    const q = r.questions[r.cur.qi];
    S.view = { qi: r.cur.qi, step: r.cur.step, att: Math.max(0, q.attempts.length - 1) };
}

function onTok(t) {
    const r = S.live, q = r?.questions[t.qi];
    if (!q) return;
    const v = S.view, shown = !S.old && v.qi === t.qi;
    if (t.chat !== undefined) {
        const m = q.chat?.[t.chat];
        if (!m) return;
        m.text += t.text;
        if (!shown) return;
        const el = $(`#bub${t.chat}`), box = $('#msgs'), lp = $('#lastp'), last = $('#last');
        if (el) { el.innerHTML = md(m.text); if (box.scrollHeight - box.scrollTop - box.clientHeight < 160) box.scrollTop = box.scrollHeight; }
        if (lp && +lp.dataset.ci === t.chat) lp.textContent = peek(m);
        return;
    }
    const sink = t.step ? q.steps[t.step] : q.attempts[t.att];
    if (!sink) return;
    sink.text += t.text;
    const el = $('#live');
    if (!shown || !el) return;
    if (t.step && v.step === t.step) el.innerHTML = md(sink.text);
    else if (!t.step && v.step === 'code' && v.att === t.att) el.innerHTML = hl(liveCode(sink.text) || sink.text, r.lang);
    else return;
    const p = $('#pane');
    if (p.scrollHeight - p.scrollTop - p.clientHeight < 160) p.scrollTop = p.scrollHeight;
}

const loadHist = async () => { S.hist = await api('/api/runs'); renderHist(); };
const loadCf = async force => { try { S.cf = await api(`/api/cf${force ? '?force' : ''}`); } catch (e) { S.err = e.message; } render(); };

function listen() {
    const es = new EventSource('/api/events');
    let last = null;
    es.onmessage = e => {
        const m = JSON.parse(e.data);
        if (m.type === 'tok') return onTok(m.data);
        S.live = m.data;
        followLive();
        const sig = m.data ? `${m.data.id}${m.data.status}${m.data.questions.map(q => q.status)}` : '';
        if (sig !== last) { last = sig; loadHist(); if (m.data?.source === 'cf' && /accepted|skipped/.test(sig)) loadCf(); }
        render();
    };
}

/* ---------- controls ---------- */

async function send(text, stay) {
    text = text.trim();
    if (!text) return;
    S.err = '';
    // once the prompt is on its way the dialog steps aside: the answer arrives in the talk bar and on the stage
    if (!stay) S.dlg = false;
    try {
        if (text === '!skip') { await api('/api/cf/skip', {}); await loadCf(); }
        else { S.follow = true; await api('/api/chat', { text, qi: S.view.qi }); }
    } catch (x) { S.err = x.message; }
    render();
}

/* recording: raw microphone samples -> 16 kHz WAV -> local whisper on the server */
let mic = null;
const dmsg = t => { S.dmsg = t || ''; const el = $('#dmsg'); el.hidden = !t; el.textContent = t || ''; };
async function recStart() {
    dmsg('');
    if (!S.sys?.stt) return dmsg('Speech recognition is not set up (whisper-cpp). You can type instead.');
    if (mic) return;
    try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const ctx = new AudioContext();
        // created after an await, so the browser may hand it over suspended: nothing would be recorded
        if (ctx.state !== 'running') await ctx.resume();
        const node = ctx.createScriptProcessor(4096, 1, 1), chunks = [], bar = $('#meter i');
        node.onaudioprocess = e => {
            const d = e.inputBuffer.getChannelData(0);
            chunks.push(new Float32Array(d));
            let pk = 0; for (let i = 0; i < d.length; i += 16) pk = Math.max(pk, Math.abs(d[i]));
            bar.style.width = `${Math.min(100, pk * 260)}%`;
        };
        ctx.createMediaStreamSource(stream).connect(node); node.connect(ctx.destination);
        mic = { stream, ctx, node, chunks };
        S.rec = 'rec'; S.draft = ''; $('#meter').hidden = false;
        // whisper is not a streaming recogniser, so the words so far are re-read every couple of seconds
        let flying = false;
        mic.timer = setInterval(async () => {
            if (flying || !mic || chunks.length < 6) return;
            flying = true;
            const t = await hear({ chunks: chunks.slice(), rate: ctx.sampleRate }).catch(() => '');
            flying = false;
            if (mic && S.rec === 'rec' && t) { S.draft = t; renderDialog(); }
        }, 1800);
        api('/api/voice', { stop: true });
    } catch (x) { dmsg(`Microphone problem: ${x.message}. Allow the microphone for this page, then press Space again.`); }
    render();
}

async function hear(data) {
    const r = await fetch('/api/stt', { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav(data) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    return j.text;
}

function recClose() {
    if (!mic) return null;
    const { stream, ctx, node, chunks } = mic;
    clearInterval(mic.timer);
    mic = null;
    node.disconnect(); stream.getTracks().forEach(t => t.stop()); $('#meter').hidden = true;
    const rate = ctx.sampleRate; ctx.close();
    return { chunks, rate };
}

function wav({ chunks, rate }) {
    const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
    let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
    const step = rate / 16000, n = Math.floor(all.length / step), buf = new DataView(new ArrayBuffer(44 + n * 2));
    const str = (at, s) => [...s].forEach((ch, i) => buf.setUint8(at + i, ch.charCodeAt(0)));
    str(0, 'RIFF'); buf.setUint32(4, 36 + n * 2, true); str(8, 'WAVEfmt '); buf.setUint32(16, 16, true); buf.setUint16(20, 1, true); buf.setUint16(22, 1, true);
    buf.setUint32(24, 16000, true); buf.setUint32(28, 32000, true); buf.setUint16(32, 2, true); buf.setUint16(34, 16, true); str(36, 'data'); buf.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
        // average each window of source samples down to one 16 kHz sample
        const a = Math.floor(i * step), b = Math.max(a + 1, Math.floor((i + 1) * step));
        let v = 0; for (let j = a; j < b; j++) v += all[j];
        buf.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v / (b - a))) * 32767, true);
    }
    return buf.buffer;
}

async function recSend() {
    const data = recClose();
    if (!data) { S.rec = 'idle'; return render(); }
    const secs = data.chunks.reduce((n, c) => n + c.length, 0) / data.rate;
    if (secs < 0.4) { S.rec = 'idle'; dmsg('No sound was recorded. Press Space, talk, then press Space again.'); return render(); }
    S.rec = 'busy'; render();
    try {
        const text = await hear(data);
        S.rec = 'idle';
        if (text) {
            // show the final wording for a moment, send it, then let the dialog step aside
            S.draft = text; render();
            await send(text, true);
            S.draft = ''; render();
            return setTimeout(() => { if (S.rec === 'idle') { S.dlg = false; render(); } }, 900);
        }
        dmsg('I could not make out any words, try again a little louder.');
    } catch (x) { dmsg(x.message); }
    S.rec = 'idle'; S.draft = ''; render();
}

// Space: open the conversation -> start talking -> send
function space() {
    if (!S.dlg) { S.dlg = true; dmsg(''); return render(); }
    if (S.rec === 'idle') return recStart();
    if (S.rec === 'rec') return recSend();
}
function closeDlg() { recClose(); S.rec = 'idle'; S.draft = ''; S.dlg = false; dmsg(''); render(); }

const setSeg = (key, v) => { S[key] = ls[key] = v; };

document.addEventListener('click', async e => {
    if (e.target.closest('.brand')) { S.home = true; S.old = null; S.edit = null; if (isCf() && !S.cf) loadCf(); return render(); }
    if (e.target.id === 'hveil') { S.wide = true; return render(); }
    if (e.target.id === 'veil') return closeDlg();
    if (e.target.id === 'chooser') { S.chooser = false; return render(); }
    if (S.pop && !e.target.closest('#pick,.pop')) { S.pop = false; render(); }
    const t = e.target.closest('[data-step],[data-qi],[data-att],[data-pick],[data-resume],[data-id],[data-say],#choose,#choose2,#cleft,#cnew,#cskip,#skipnext,#cdef,#cdef2,#resume,[data-case],#go2,#lcsubmit,#edit3,#hclose,#dclose,#edit,#edit2,#cfrun,#cfsubmit,#edrun,#edsubmit,#edstrip,#edrevert,#edclose,#pick,#lm,#go,#follow,#copy,#side,#probbtn,#check,#talk,#mic,.seg button');
    if (!t) return;
    S.err = '';
    if (t.matches('#go,#go2,[data-id],[data-resume],#resume,[data-run],[data-pick],#follow')) S.home = false;
    if (t.id === 'go' || t.id === 'go2') {
        try {
            if (going(S.live)) await api('/api/stop', {});
            else {
                S.old = null; S.follow = true; S.wide = true; S.view = { qi: 0, step: 'question', att: 0 };
                const pick = isCf() && S.pick ? { cid: S.pick.cid, index: S.pick.index } : null;
                S.pick = null;
                await api('/api/run', isCf() ? { source: 'cf', mode: S.auto ? 'auto' : 'guided', claudeModel: S.cm.cf, pick } : { source: 'lc', engine: S.eng, claudeModel: S.cm.lc, lang: S.lang, mix: S.mix, noSubmit: !S.surge, surge: S.surge });
            }
        } catch (x) { S.err = x.message; }
    } else if (t.id === 'resume' || t.dataset.resume) {
        // a saved run becomes the open one again: Codeforces continues its conversation, LeetCode its unfinished questions
        // the open Codeforces question is already the live conversation: resuming it means telling Claude to carry on
        if (t.id === 'resume' && !S.old && isCfRun()) return send('Continue from where we stopped.');
        const id = t.dataset.resume || run().id, r = S.hist.find(x => x.id === id) || run();
        try {
            if (going(S.live)) throw new Error('A run is going. Stop it first, then resume this one.');
            setSeg('src', srcOf(r));
            await api('/api/resume', { id, claudeModel: srcOf(r) === 'cf' ? S.cm.cf : undefined });
            S.live = await api(`/api/runs/${id}`);
            S.old = null; S.follow = true; S.wide = true;
            const q = S.live.questions[0], last = stepsFor(S.live).map(s => s[0]).filter(k => stepState(S.live, q, 0, k).has).pop();
            S.view = { qi: 0, step: last || 'question', att: Math.max(0, q.attempts.length - 1) };
            loadHist();
        } catch (x) { S.err = x.message; }
    } else if (t.id === 'pick') { S.pop = !S.pop; }
    else if (t.id === 'lm') {
        const on = !(S.sys.ollama.up && S.sys.ollama.loaded);
        S.lmBusy = true; render();
        try { S.sys.ollama = (await api('/api/local', { on })).ollama; } catch (x) { S.err = x.message; }
        S.lmBusy = false;
    }
    else if (t.id === 'choose' || t.id === 'choose2') return openChooser();
    else if (t.id === 'cleft') { S.cleft = !S.cleft; }
    else if (t.id === 'cnew') { S.cnew = !S.cnew; }
    else if (t.id === 'cskip') { S.cskip = !S.cskip; }
    else if (t.id === 'skipnext' || (t.dataset.pick && S.chooser && S.cskip)) {
        // mark a problem skipped (or bring it back): it stops being the default and leaves History
        const pid = t.id === 'skipnext' ? pickId() : t.dataset.pick.replace('|', '');
        const p = t.id === 'skipnext' ? null : S.all.find(c => c.id === +t.dataset.pick.split('|')[0])?.problems.find(x => x.index === t.dataset.pick.split('|')[1]);
        if (p?.solved) return;
        try {
            await api('/api/cf/skip', { pid, on: !p?.skipped });
            if (S.old && S.old.questions[0]?.slug === pid) S.old = null;
            [S.cf, S.all] = await Promise.all([api('/api/cf'), S.all ? api('/api/cf/all').then(x => x.contests) : null]);
            loadHist();
        } catch (x) { S.err = x.message; }
    }
    else if (t.id === 'cdef' || t.id === 'cdef2') { S.pick = null; S.chooser = false; }
    else if (t.dataset.run) {
        // a problem solved in Streaker: open its saved run, every step is there to read
        S.old = t.dataset.run === S.live?.id ? null : await api(`/api/runs/${t.dataset.run}`);
        S.chooser = false; S.pick = null; S.follow = false; S.wide = true;
        S.view = { qi: 0, step: 'question', att: 0 };
    }
    else if (t.dataset.pick) {
        // picking a problem opens it right away: no second screen, no extra Start press
        const [cid, index] = t.dataset.pick.split('|');
        S.chooser = false; S.pick = null;
        if (going(S.live)) S.err = 'A run is going. Stop it first, then pick the problem.';
        else {
            setSeg('src', 'cf');
            S.old = null; S.follow = true; S.wide = true; S.view = { qi: 0, step: 'question', att: 0 };
            render();
            try { await api('/api/run', { source: 'cf', mode: S.auto ? 'auto' : 'guided', claudeModel: S.cm.cf, pick: { cid: +cid, index } }); } catch (x) { S.err = x.message; }
        }
    }
    else if (t.id === 'dclose') return closeDlg();
    else if (t.dataset.case !== undefined) { S.caseOpen = S.caseOpen === +t.dataset.case ? -1 : +t.dataset.case; }
    else if (t.id === 'cfrun') return cfAct('run');
    else if (t.id === 'cfsubmit') return cfAct('submit');
    else if (t.id === 'lcsubmit') {
        const r = run(), qi = Math.min(S.view.qi, r.questions.length - 1), q = r.questions[qi], a = q.attempts[Math.min(S.view.att, q.attempts.length - 1)];
        S.follow = true;
        try { await api('/api/code', { qi, code: a.code, action: 'submit' }); } catch (x) { S.err = x.message; }
    }
    else if (t.id === 'edit' || t.id === 'edit2' || t.id === 'edit3') {
        S.view.step = 'code';
        const r = run(), qi = Math.min(S.view.qi, r.questions.length - 1), q = r.questions[qi], cf = srcOf(r) === 'cf';
        const att = Math.min(S.view.att, q.attempts.length - 1), file = (cf ? q.code : q.attempts[att].code).replace(/\s+$/, ''), code = cf && q.draft ? q.draft.replace(/\s+$/, '') : file;
        S.view.att = Math.max(0, att); S.follow = false;
        S.edit = { key: edKey(r, qi, S.view.att), text: code, orig: file, lang: cf ? 'cpp' : r.lang, focus: true, sel: [0, 0], msg: '' };
    }
    else if (t.id === 'edclose') {
        // Codeforces: closing keeps the edit as the copy for submitting (it still has to pass Run samples)
        const e = S.edit, wasCf = isCfRun();
        if (!wasCf && e.text !== e.orig && !confirm('Close the editor and lose the unsaved changes?')) return;
        S.edit = null;
        if (wasCf) { S.view.step = 'done'; return cfAct('draft', e.text); }
    }
    else if (t.id === 'edstrip' || t.id === 'edrevert') {
        // replaced through the textarea itself, so Cmd Z brings the old text back
        const ta = $('#edta'), text = t.id === 'edstrip' ? stripComments(ta.value, S.edit.lang) : S.edit.orig;
        ta.focus({ preventScroll: true });
        if (text !== ta.value) edPut(ta, 0, ta.value.length, text, 0);
        return;
    }
    else if (t.id === 'edrun') return edSend('run');
    else if (t.id === 'edsubmit') return edSend('submit');
    else if (t.id === 'side') { S.wide = !S.wide; }
    else if (t.id === 'hclose') { S.wide = true; }
    else if (t.id === 'probbtn') { S.prob = !S.prob; ls.prob = S.prob ? '1' : '0'; }
    else if (t.id === 'talk') { S.dlg = true; }
    else if (t.id === 'mic') { return space(); }
    else if (t.id === 'follow') { S.old = null; S.follow = true; followLive(); }
    else if (t.id === 'check') { t.textContent = 'Checking'; try { const r = await api('/api/cf/check', {}); if (!r.verdict) S.err = 'No judged submission for this problem yet.'; } catch (x) { S.err = x.message; } }
    else if (t.id === 'copy') { const q = run().questions[S.view.qi]; navigator.clipboard.writeText(q.code || q.attempts[S.view.att].code); t.textContent = 'Copied'; return; }
    else if (t.dataset.say !== undefined) { if (!t.dataset.say) { S.dlg = true; render(); $('#box').value = 'My idea: '; $('#box').focus(); return; } return send(t.dataset.say); }
    else if (t.parentElement.id === 'src') { setSeg('src', t.dataset.v); if (isCf() && !S.cf) loadCf(); }
    else if (t.parentElement.id === 'eng') { setSeg('eng', t.dataset.v); }
    else if (t.parentElement.id === 'mix') { setSeg('mix', t.dataset.v); }
    else if (t.parentElement.id === 'cm') { S.cm[S.src] = ls[`cm_${S.src}`] = t.dataset.v; }
    else if (t.dataset.id) {
        if (t.dataset.id === S.live?.id) S.old = null; else S.old = await api(`/api/runs/${t.dataset.id}`);
        S.follow = !S.old && going(S.live);
        S.pick = null;
        S.wide = true;
        S.view = { qi: 0, step: 'question', att: 0 };
        followLive();
    } else {
        S.follow = false;
        if (t.dataset.qi) { const q = run().questions[+t.dataset.qi]; S.view = { qi: +t.dataset.qi, step: 'question', att: Math.max(0, q.attempts.length - 1) }; }
        if (t.dataset.step) S.view.step = t.dataset.step;
        if (t.dataset.att) S.view.att = +t.dataset.att;
    }
    render();
});
$('#lang').onchange = e => { S.lang = ls.lang = e.target.value; };
$('#surge').onchange = e => { S.surge = e.target.checked; ls.surge = S.surge ? '1' : '0'; };
$('#auto').onchange = e => { S.auto = e.target.checked; ls.auto = S.auto ? '1' : '0'; };
$('#voice').onchange = async e => { S.sys.voice = (await api('/api/voice', { on: e.target.checked })).voice; };

const box = $('#box');
box.addEventListener('input', () => { box.style.height = 'auto'; box.style.height = `${Math.min(box.scrollHeight, 120)}px`; });
box.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#say').requestSubmit(); } });
$('#say').addEventListener('submit', e => { e.preventDefault(); const v = box.value; box.value = ''; box.style.height = 'auto'; send(v); });

document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { api('/api/voice', { stop: true }); document.activeElement.blur(); if (S.chooser) { S.chooser = false; render(); } if (!S.wide) { S.wide = true; render(); } if (S.dlg) closeDlg(); return; }
    const ae = document.activeElement;
    if (ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || (ae.tagName === 'INPUT' && ae.type !== 'checkbox') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (ae !== document.body) ae.blur();
    const r = run();
    if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) space(); }
    else if (e.key === '/') { e.preventDefault(); S.dlg = true; render(); box.focus(); }
    else if (S.dlg) return;
    else if (e.key === 'f' || e.key === 'F') { S.old = null; S.follow = true; followLive(); render(); }
    else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && r?.questions.length) {
        const qi = Math.min(S.view.qi, r.questions.length - 1), q = r.questions[qi];
        const open = stepsFor(r).map(s => s[0]).filter(k => stepState(r, q, qi, k).has), i = open.indexOf(S.view.step);
        const k = open[i + (e.key === 'ArrowRight' ? 1 : -1)];
        if (k) { S.follow = false; S.view.step = k; render(); }
    }
});

async function boot() {
    S.sys = await api('/api/state');
    S.lang ||= S.sys.cfg.lang; S.mix ||= S.sys.cfg.mix; S.eng ||= S.sys.cfg.engine; S.src ||= S.sys.cfg.source || 'cf';
    S.cm.lc ||= S.sys.cfg.claudeModels.lc; S.cm.cf ||= S.sys.cfg.claudeModels.cf;
    if (S.sys.run && going(S.sys.run)) S.src = S.sys.run.source || 'lc';
    // deep links: ?src=cf, ?run=<id>&step=goal&dlg=1 open a saved run at a step; ?peek leaves the server's browser choice alone
    const qp = new URLSearchParams(location.search);
    if (qp.get('src')) S.src = qp.get('src');
    $('#lang').innerHTML = Object.entries(S.sys.langs).map(([k, v]) => `<option value="${k}"${k === S.lang ? ' selected' : ''}>${v[0]}</option>`).join('');
    // where this tab was before the refresh
    let at = null;
    try { at = JSON.parse(sessionStorage.at || 'null'); } catch {}
    if (at && !qp.get('run')) {
        if (at.old) S.old = await api(`/api/runs/${at.old}`).catch(() => null);
        const shown = S.old || S.sys.run;
        S.home = at.home;
        if (shown && shown.id === at.id && at.view && shown.questions[at.view.qi]) { S.view = at.view; S.follow = !S.old && at.follow && going(S.sys.run); }
    }
    S.booted = true;
    render();
    listen();
    if (isCf()) loadCf();
    if (qp.get('run')) { S.old = await api(`/api/runs/${qp.get('run')}`).catch(() => null); S.follow = false; S.view.step = qp.get('step') || 'question'; S.dlg = qp.has('dlg'); render(); }
    if (qp.has('peek')) return;
    // LeetCode and Codeforces pages are reached through the browser this page is open in
    const ua = navigator.userAgent, b = navigator.brave ? 'brave' : /Chrome\//.test(ua) && !/Edg\/|OPR\//.test(ua) ? 'chrome' : '';
    if (!b) { S.lc = { ok: false, error: 'Open this page in Brave or Chrome. Streaker talks to LeetCode and Codeforces through the browser it is open in.', browser: '' }; return render(); }
    await api('/api/browser', { browser: b });
    S.lc = await api('/api/lc');
    render();
    setInterval(async () => { const s = await api('/api/state').catch(() => null); if (s) { S.sys = s; renderTop(); } }, 8000);
}
boot();

$('#cq').addEventListener('input', renderChooser);
