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
const WHY = { first: 'first try', samples: 'fix after samples', submit: 'fix after submit' };
const STATUS = { queued: 'queued', solving: 'solving', accepted: 'accepted', verified: 'samples pass', failed: 'failed', skipped: 'skipped', ready: 'ready to submit' };
const ls = localStorage;

const S = {
    sys: null, lc: null, cf: null,
    live: null,          // the run the server is working on (or last worked on)
    old: null,           // a past run opened from history
    view: { qi: 0, step: 'question', att: 0 },
    follow: true, hist: [], wide: ls.wide !== '0', prob: ls.prob === '1', dlg: false, draft: '', rec: 'idle', err: '',
    src: ls.src, eng: ls.eng, cm: { lc: ls.cm_lc, cf: ls.cm_cf }, lang: ls.lang, mix: ls.mix, dry: ls.dry === '1', surge: ls.surge === '1', auto: ls.auto === '1',
};
const run = () => S.old || S.live;
const going = r => !!r && (r.status === 'picking' || r.status === 'running');
const srcOf = r => r?.source || 'lc';
const isCf = () => S.src === 'cf';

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
        if (key === 'done') st = q.verdict ? (q.verdict.ok ? 'good' : 'bad') : q.steps.done?.done ? 'done' : 'todo';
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
    $('#dry').checked = S.dry; $('#surge').checked = S.surge; $('#auto').checked = S.auto; $('#voice').checked = !!sys?.voice;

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
    b.textContent = busy ? 'Stop' : cf ? (S.cf?.next ? `Solve ${S.cf.next.contest.id}${S.cf.next.index}` : 'Start') : 'Start';
    b.className = `go${busy ? ' stop' : ''}`;
    b.disabled = !busy && !(cf ? sys?.claude && S.cf?.next : S.lc?.isSignedIn && (eng === 'local' || sys?.claude));

    const msg = S.err || (!cf && S.lc && !S.lc.ok ? S.lc.error : !cf && S.lc && !S.lc.isSignedIn ? `Sign in to leetcode.com in ${S.lc.browser}, then reload this page.` : S.live?.status === 'error' ? S.live.error : '');
    $('#banner').hidden = !msg;
    $('#banner').textContent = msg || '';
}

/* ---------- history ---------- */

function renderHist() {
    const cur = run()?.id;
    $('#hist').innerHTML = S.hist.length ? S.hist.map(r => {
        const [d, t] = r.id.split('_'), cf = srcOf(r) === 'cf', q0 = r.questions[0];
        const ok = r.questions.filter(q => q.status === 'accepted' || q.status === 'verified').length;
        const line = cf ? `CF ${q0 ? esc(q0.frontendId || q0.slug) : ''} · ${q0 ? STATUS[q0.status] : r.status}` : `LC · ${esc(r.lang)}${r.surge ? ' · surge' : ''} · ${ok}/${r.questions.length} ${r.noSubmit ? 'verified' : 'accepted'}`;
        return `<div class="hrow${r.id === cur ? ' on' : ''}" data-id="${r.id}">
            <b>${d}</b><small>${t.slice(0, 2)}:${t.slice(2, 4)} · ${line}${going(r) ? ' · live' : ''}</small>
            <div class="dots">${r.questions.map(q => `<i class="${q.status}"></i>`).join('')}</div></div>`;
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
    $('#side').classList.toggle('on', !S.wide);
    $('#probbtn').classList.toggle('on', S.prob);
}

/* ---------- stage ---------- */

function lcPane(r, q, qi, live) {
    const { step, att } = S.view;
    const a = q.attempts[Math.min(att, q.attempts.length - 1)];
    if (!a) return `<div class="wait">${live ? '<i class="spin"></i>Working' : 'Nothing here yet.'}</div>`;
    const tabs = `<div class="tabs">${q.attempts.map((x, i) => `<button class="tab${x === a ? ' on' : ''}" data-att="${i}">Attempt ${x.n} · ${WHY[x.why]}</button>`).join('')}${step === 'code' && a.done ? '<button class="tab r" id="copy">Copy</button>' : ''}</div>`;
    if (step === 'code') {
        const typing = live && !a.done;
        return `${tabs}<pre class="code num${typing ? ' caret' : ''}" id="live">${hl(a.done ? a.code : (liveCode(a.text) || a.text), r.lang)}</pre>`;
    }
    if (step === 'run') {
        if (!a.run) return `${tabs}<div class="wait">${live ? '<i class="spin"></i>Running the samples on LeetCode' : 'Samples were not run for this attempt.'}</div>`;
        if (a.run.error) return `${tabs}<h4>${esc(a.run.msg)}</h4><pre class="err">${esc(a.run.error)}</pre>`;
        return `${tabs}<div class="cases">${a.run.cases.map((c, i) => `<div class="case ${c.ok ? 'ok' : 'no'}" style="animation-delay:${i * 90}ms">
            <div class="hd"><span>Sample ${i + 1}</span><span class="st ${c.ok ? 'accepted' : 'failed'}">${c.ok ? 'pass' : 'mismatch'}</span></div>
            <div class="kv"><span>input</span><div>${esc(c.input)}</div><span>output</span><div>${esc(c.out)}</div><span>expected</span><div>${esc(c.exp)}</div></div></div>`).join('')}</div>`;
    }
    const s = a.submit;
    if (!s) return `${tabs}<div class="wait">${r.noSubmit && a.run?.ok ? 'Dry run: samples passed, submit was skipped on purpose.' : live ? '<i class="spin"></i>Getting ready to submit' : 'This attempt was not submitted.'}</div>`;
    if (s.pending) return `${tabs}<div class="wait"><i class="spin"></i>Submitted, waiting for the judge</div>`;
    return `${tabs}<div class="verdict ${s.ok ? 'ok' : 'no'}"><div class="big">${esc(s.msg)}</div>
        <small>${s.total != null ? `${s.passed} / ${s.total} test cases passed` : ''}</small>
        ${s.ok ? `<div class="stats"><div class="stat"><b>${esc(s.runtime)}</b><small>runtime${s.rtPct != null ? ` · beats ${(+s.rtPct).toFixed(1)}%` : ''}</small></div>
            <div class="stat"><b>${esc(s.memory)}</b><small>memory${s.memPct != null ? ` · beats ${(+s.memPct).toFixed(1)}%` : ''}</small></div></div>` : ''}</div>
        ${s.error ? `<pre class="err">${esc(s.error)}</pre>` : !s.ok && s.lastInput ? `<div class="case no"><div class="hd"><span>Failing test</span></div>
            <div class="kv"><span>input</span><div>${esc(s.lastInput)}</div><span>output</span><div>${esc(s.got)}</div><span>expected</span><div>${esc(s.expected)}</div></div></div>` : ''}`;
}

function cfPane(r, q, live) {
    const { step } = S.view, s = q.steps[step];
    if (step === 'code') return `<div class="tabs"><span class="file">${esc(q.base || '')}</span>${q.code ? '<button class="tab r" id="copy">Copy</button>' : ''}</div>
        ${q.code ? `<pre class="code num" id="code">${hl(q.code, 'cpp')}</pre>` : `<div class="wait">${live ? '<i class="spin"></i>Writing the solution' : 'No code yet. Say "code it" when you are ready.'}</div>`}`;
    if (step === 'done') {
        const v = q.verdict;
        const card = v ? `<div class="verdict ${v.ok ? 'ok' : 'no'}"><div class="big">${esc(v.msg)}</div><small>${v.ok ? '' : `on test ${v.test}`}</small>
                ${v.ok ? `<div class="stats"><div class="stat"><b>${v.time} ms</b><small>time</small></div><div class="stat"><b>${v.memory} KB</b><small>memory</small></div></div>` : ''}</div>`
            : q.status === 'ready' ? `<div class="verdict wait"><div class="big">Ready to submit</div><small>Submit <b>${esc(q.base)}</b> with CPH. Streaker checks Codeforces every 20 seconds and shows the verdict here.</small><button class="btn" id="check">Check verdict now</button></div>` : '';
        return `${card}${s ? `<div class="prose">${md(s.text)}</div>` : ''}`;
    }
    return `<div class="prose${live ? ' caret' : ''}" id="live">${md(s?.text)}</div>`;
}

function samples(q) {
    const t = q.tests?.length ? q.tests.map(x => [x.input, x.output]) : (q.examples || []).map(x => [x, null]);
    return t.length ? `<h4>Samples</h4><div class="cases">${t.map(([i, o], k) => `<div class="case" style="animation-delay:${k * 70}ms"><div class="hd"><span>Sample ${k + 1}</span></div>
        <div class="kv"><span>input</span><div>${esc(i.trim())}</div>${o == null ? '' : `<span>output</span><div>${esc(o.trim())}</div>`}</div></div>`).join('')}</div>` : '';
}
const statement = q => `${q.tags?.length ? `<div class="tags">${q.tags.map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}<div class="prose">${md(q.statement)}</div>`;

function paneHtml(r, q, qi) {
    const { step } = S.view, live = stepState(r, q, qi, step).st === 'live';
    if (step === 'question') return q.statement
        ? `<div class="sect">${statement(q)}</div>${samples(q)}`
        : `<div class="wait">${q.note ? esc(q.note) : going(r) ? `<i class="spin"></i>${esc(r.note || 'Opening the question')}` : 'Not started yet.'}</div>`;
    if (srcOf(r) === 'cf') return cfPane(r, q, live);
    if (q.steps[step]) return `<div class="prose${step === 'thinking' ? ' think' : ''}${live ? ' caret' : ''}" id="live">${md(q.steps[step].text)}</div>`;
    return lcPane(r, q, qi, live);
}

function hello() {
    const keys = '<div class="kbd"><kbd>←</kbd> <kbd>→</kbd> steps · <kbd>Space</kbd> talk · <kbd>/</kbd> type · <kbd>F</kbd> follow live · <kbd>Esc</kbd> close, stop voice</div>';
    if (isCf()) {
        const n = S.cf?.next;
        return `<div class="hello"><h2>${n ? 'Next up on Codeforces' : S.cf ? 'Nothing left to solve' : 'Reading your Codeforces progress'}</h2>
            <p>One problem per run, oldest unfinished contest first, rated ${S.sys?.cfg.maxRating || 2300} or below. Claude explains it, you talk it through, then it codes in your style and stress-tests it. You submit.</p>
            ${n ? `<div class="next"><b>${esc(n.contest.name)}</b><div class="set">${n.contest.problems.map(p => cfChip(n.contest, p, n.index)).join('')}</div>
                <small>${S.cf.left} problems left in ${S.cf.contestsLeft} of the last ${S.cf.contests} contests</small></div>` : ''}${keys}</div>`;
    }
    return `<div class="hello"><h2>Ready when you are</h2><p>Start a run and Streaker picks today's daily question plus a few unsolved ones, then solves each in front of you: brief, examples, thinking, approach, code, samples, submit. Ask anything in the chat as it goes.</p>${keys}</div>`;
}

const ABOUT = {
    lc: { question: 'as LeetCode states it', brief: 'what is being asked', examples: 'why the samples give those answers', thinking: 'scratchpad, out loud', approach: 'the plan and its cost', code: 'the solution', run: 'the samples, run on LeetCode', submit: 'the verdict' },
    cf: { question: 'statement and samples', goal: 'what is asked, in plain words', approach: 'the idea that cracks it', dry: 'the idea, run by hand', code: 'your file, in your style', samples: 'the provided samples', stress: 'edge cases and brute-force stress', done: 'wrap-up and verdict' },
};

function renderStage() {
    const r = run(), steps = $('#steps'), pane = $('#pane');
    if (!r || !r.questions.length) {
        steps.innerHTML = '';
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
        q.statement ? 1 : 0, q.note || '', q.status, q.verdict?.id, (q.code || '').length, liveStep ? 0 : (q.steps[S.view.step]?.text || '').length].join('|');
    if (pane.dataset.sig === sig) return;
    pane.dataset.sig = sig;
    const list = stepsFor(r), si = list.findIndex(x => x[0] === S.view.step), name = (list[si] || [])[1] || '';
    const wide = ['code', 'run', 'question'].includes(S.view.step);
    pane.innerHTML = `<div class="col${wide ? ' widecol' : ''}"><div class="phead"><h2>${name}</h2><small>${ABOUT[srcOf(r)][S.view.step] || ''}</small><span class="n">${si + 1} / ${list.length}</span></div>${paneHtml(r, q, qi)}</div>`;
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

function renderTalk() {
    const r = run(), q = curQ(), chat = q?.chat || [], cf = srcOf(r) === 'cf';
    const idle = mine() && q?.statement && !(cf && going(r));
    const quick = !idle ? [] : cf
        ? [...(q.status === 'solving' && !q.steps.approach ? [['Code it', 'Code it.', 1]] : []), ['Hint', 'Give me just a small hint to start.'], ['Explain again', 'Explain the problem again, more simply.'], ['Bigger example', 'Walk me through a bigger example.'], ['Check my idea', ''],
            ...(q.status !== 'accepted' && q.status !== 'skipped' ? [['Skip problem', '!skip']] : [])]
        : [['Why this approach?', 'Why does this approach work? Explain simply.'], ['Explain the code', 'Walk me through the code, block by block.'], ['Edge cases', 'Which edge cases matter here?'], ['Another way?', 'Is there another way to solve it? Compare briefly.']];
    const qh = quick.map(([name, text, main]) => `<button data-say="${esc(text)}"${main ? ' class="main"' : ''}>${name}</button>`).join('');
    if ($('#quick').dataset.sig !== qh) { $('#quick').dataset.sig = qh; $('#quick').innerHTML = qh; }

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
    el.innerHTML = m ? `${you ? `<div class="you">You: ${esc(you)}</div>` : ''}<div class="prose${m.live ? ' caret' : ''}" id="lastp" data-ci="${ci}">${md(m.text)}</div>`
        : `<div class="hint">${q?.statement ? 'Press Space to talk it through, or / to type. Ask for a hint, float an idea, or say code it.' : 'The conversation about each problem happens here.'}</div>`;
    el.scrollTop = el.scrollHeight;
}

function renderDialog() {
    const veil = $('#veil');
    if (veil.hidden === S.dlg) { veil.hidden = !S.dlg; $('#msgs').dataset.sig = ''; }
    if (!S.dlg) return;
    const r = run(), q = curQ(), chat = q?.chat || [], el = $('#msgs');
    const st = $('#dstate');
    st.textContent = S.rec === 'rec' ? 'Listening, press Space to send' : S.rec === 'busy' ? 'Writing down what you said' : 'Space to talk · Enter to send · Esc to close';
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
        : `<div class="bub claude"><div class="prose${m.live ? ' caret' : ''}" id="bub${i}">${md(m.text)}</div></div>`).join('')
        : `<div class="empty">${q?.statement ? 'Nothing said yet. Press Space and talk, or type below.' : 'Open a problem first, then talk about it here.'}</div>`) + draft + act;
    el.scrollTop = el.scrollHeight;
}

function render() {
    document.body.classList.toggle('wide', S.wide);
    renderTop(); renderHist(); renderRail(); renderProb(); renderStage(); renderTalk(); renderDialog();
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
        if (lp && +lp.dataset.ci === t.chat) { lp.innerHTML = md(m.text); last.scrollTop = last.scrollHeight; }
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
    let last = '';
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
    if (e.target.id === 'veil') return closeDlg();
    if (S.pop && !e.target.closest('#pick,.pop')) { S.pop = false; render(); }
    const t = e.target.closest('[data-step],[data-qi],[data-att],[data-id],[data-say],#pick,#lm,#go,#follow,#copy,#side,#probbtn,#check,#talk,#mic,.seg button');
    if (!t) return;
    S.err = '';
    if (t.id === 'go') {
        try {
            if (going(S.live)) await api('/api/stop', {});
            else {
                S.old = null; S.follow = true; S.wide = true; S.view = { qi: 0, step: 'question', att: 0 };
                await api('/api/run', isCf() ? { source: 'cf', mode: S.auto ? 'auto' : 'guided', claudeModel: S.cm.cf } : { source: 'lc', engine: S.eng, claudeModel: S.cm.lc, lang: S.lang, mix: S.mix, noSubmit: S.dry, surge: S.surge });
            }
        } catch (x) { S.err = x.message; }
    } else if (t.id === 'pick') { S.pop = !S.pop; }
    else if (t.id === 'lm') {
        const on = !(S.sys.ollama.up && S.sys.ollama.loaded);
        S.lmBusy = true; render();
        try { S.sys.ollama = (await api('/api/local', { on })).ollama; } catch (x) { S.err = x.message; }
        S.lmBusy = false;
    }
    else if (t.id === 'side') { S.wide = !S.wide; ls.wide = S.wide ? '1' : '0'; }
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
$('#dry').onchange = e => { S.dry = e.target.checked; ls.dry = S.dry ? '1' : '0'; };
$('#surge').onchange = e => { S.surge = e.target.checked; ls.surge = S.surge ? '1' : '0'; };
$('#auto').onchange = e => { S.auto = e.target.checked; ls.auto = S.auto ? '1' : '0'; };
$('#voice').onchange = async e => { S.sys.voice = (await api('/api/voice', { on: e.target.checked })).voice; };

const box = $('#box');
box.addEventListener('input', () => { box.style.height = 'auto'; box.style.height = `${Math.min(box.scrollHeight, 120)}px`; });
box.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#say').requestSubmit(); } });
$('#say').addEventListener('submit', e => { e.preventDefault(); const v = box.value; box.value = ''; box.style.height = 'auto'; send(v); });

document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { api('/api/voice', { stop: true }); document.activeElement.blur(); if (S.dlg) closeDlg(); return; }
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
    S.lang ||= S.sys.cfg.lang; S.mix ||= S.sys.cfg.mix; S.eng ||= S.sys.cfg.engine; S.src ||= S.sys.cfg.source;
    S.cm.lc ||= S.sys.cfg.claudeModels.lc; S.cm.cf ||= S.sys.cfg.claudeModels.cf;
    if (S.sys.run && going(S.sys.run)) S.src = S.sys.run.source || 'lc';
    // deep links: ?src=cf, ?run=<id>&step=goal&dlg=1 open a saved run at a step; ?peek leaves the server's browser choice alone
    const qp = new URLSearchParams(location.search);
    if (qp.get('src')) S.src = qp.get('src');
    $('#lang').innerHTML = Object.entries(S.sys.langs).map(([k, v]) => `<option value="${k}"${k === S.lang ? ' selected' : ''}>${v[0]}</option>`).join('');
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
