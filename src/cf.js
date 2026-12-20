// Codeforces side: which problem is next (public API), and getting a problem ready on disk for the CLAUDE.md workflow.
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getBrowser } from './lc.js';

const here = dirname(fileURLToPath(import.meta.url));
const stateDir = join(here, '..', '.state');
const cacheFile = join(stateDir, 'cf-cache.json'), skipFile = join(stateDir, 'cf-skip.json');
const readJson = (f, d) => existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : d;

async function api(method, params = {}) {
    const r = await fetch(`https://codeforces.com/api/${method}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(40000) });
    const j = await r.json();
    if (j.status !== 'OK') throw new Error(`Codeforces API ${method}: ${j.comment || r.status}`);
    return j.result;
}

const category = name => /Educational/.test(name) ? 'Educational' : /Div\. 3/.test(name) ? 'Div. 3' : /Div\. 4/.test(name) ? 'Div. 4'
    : /Div\. 1/.test(name) && /Div\. 2/.test(name) ? 'Global' : /Div\. 2/.test(name) ? 'Div. 2' : /Div\. 1/.test(name) ? 'Div. 1' : 'Others';

// the last N finished contests of the tracked categories, oldest first, each with its problems and solved flags
export async function board(cfg, force = false) {
    const c = readJson(cacheFile, null);
    if (!force && c && c.handle === cfg.cf.handle && Date.now() - c.fetched < 3 * 3600e3) return c;
    if (!cfg.cf.handle) throw new Error('Set your Codeforces handle: "cf.handle" in config.json, then restart Streaker.');
    const [list, set, subs] = await Promise.all([api('contest.list', { gym: false }), api('problemset.problems'), api('user.status', { handle: cfg.cf.handle })]);
    const mine = list.filter(x => x.phase === 'FINISHED' && cfg.cf.categories.includes(category(x.name)))
        .sort((a, b) => b.startTimeSeconds - a.startTimeSeconds).slice(0, cfg.cf.contests).reverse();
    const ok = new Set(), byName = new Map();
    for (const s of subs) if (s.verdict === 'OK') {
        ok.add(`${s.problem.contestId}${s.problem.index}`);
        byName.set(s.problem.name, [...(byName.get(s.problem.name) || []), s.problem.contestId]);
    }
    const probs = new Map();
    for (const p of set.problems) probs.set(p.contestId, [...(probs.get(p.contestId) || []), p]);
    const contests = mine.map(x => ({
        id: x.id, name: x.name,
        problems: (probs.get(x.id) || []).sort((a, b) => a.index.localeCompare(b.index)).map(p => ({
            index: p.index, name: p.name, rating: p.rating || 0,
            // a Div. 1 / Div. 2 pair shares problems under neighbouring contest ids
            solved: ok.has(`${x.id}${p.index}`) || (byName.get(p.name) || []).some(id => Math.abs(id - x.id) <= 1),
        })),
    }));
    const b = { handle: cfg.cf.handle, fetched: Date.now(), contests };
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(cacheFile, JSON.stringify(b));
    return b;
}

export const skips = () => readJson(skipFile, []);
export const skip = pid => writeFileSync(skipFile, JSON.stringify([...new Set([...skips(), pid])]));
export const unskip = pid => writeFileSync(skipFile, JSON.stringify(skips().filter(x => x !== pid)));
const open = (cfg, c, p, sk) => p.rating > 0 && p.rating <= cfg.cf.maxRating && !p.solved && !sk.includes(`${c.id}${p.index}`);

// oldest contest that still has an unsolved problem at or below the rating cap, and that problem
export function next(cfg, b) {
    const sk = skips();
    for (const c of b.contests) { const p = c.problems.find(x => open(cfg, c, x, sk)); if (p) return { contest: c, problem: p }; }
    return null;
}

export function summary(cfg, b) {
    const sk = skips(), n = next(cfg, b);
    const flag = c => c.problems.map(p => ({ ...p, skipped: sk.includes(`${c.id}${p.index}`), over: !p.rating || p.rating > cfg.cf.maxRating }));
    return {
        handle: b.handle, fetched: b.fetched, contests: b.contests.length, skipped: sk,
        left: b.contests.reduce((s, c) => s + c.problems.filter(p => open(cfg, c, p, sk)).length, 0),
        contestsLeft: b.contests.filter(c => c.problems.some(p => open(cfg, c, p, sk))).length,
        next: n && { contest: { id: n.contest.id, name: n.contest.name, problems: flag(n.contest) }, index: n.problem.index },
    };
}

// every contest in the window, for choosing a problem by hand
export function all(cfg, b) {
    const sk = skips();
    return b.contests.map(c => ({ id: c.id, name: c.name, left: c.problems.filter(p => open(cfg, c, p, sk)).length,
        problems: c.problems.map(p => ({ ...p, skipped: sk.includes(`${c.id}${p.index}`), over: !p.rating || p.rating > cfg.cf.maxRating })) }));
}

export function markSolved(cid, index) {
    const b = readJson(cacheFile, null);
    const p = b?.contests.find(c => c.id === cid)?.problems.find(x => x.index === index);
    if (p) { p.solved = true; writeFileSync(cacheFile, JSON.stringify(b)); }
}

const verdicts = { OK: 'Accepted', WRONG_ANSWER: 'Wrong answer', TIME_LIMIT_EXCEEDED: 'Time limit exceeded', MEMORY_LIMIT_EXCEEDED: 'Memory limit exceeded', RUNTIME_ERROR: 'Runtime error', COMPILATION_ERROR: 'Compilation error' };
// newest submission of this problem made after `since`; one still being judged comes back as pending
export async function verdict(cfg, cid, index, since) {
    const subs = await api('user.status', { handle: cfg.cf.handle, from: 1, count: 15 });
    const s = subs.find(x => x.problem.contestId === cid && x.problem.index === index && x.creationTimeSeconds * 1000 > since);
    if (!s) return null;
    if (!s.verdict || s.verdict === 'TESTING') return { id: s.id, pending: true, msg: s.verdict ? `Running on test ${s.passedTestCount + 1}` : 'In the queue' };
    return { id: s.id, ok: s.verdict === 'OK', msg: verdicts[s.verdict] || s.verdict, test: s.passedTestCount + (s.verdict === 'OK' ? 0 : 1), time: s.timeConsumedMillis, memory: Math.round(s.memoryConsumedBytes / 1024) };
}

/* ---------- getting one problem onto disk ---------- */

// same background-tab trick as cf-kit/cf-connector/cfq, returning the statement text plus the samples
function fetchPage(url) {
    const extract = readFileSync(join(here, '..', 'cf-kit', 'cf-connector', 'extract.js'), 'utf8').trim().replace(/;$/, '');
    const js = `(function(){ var s = document.querySelector('.problem-statement'); if (!s) return '';
        var lines = function(pre){ var d = pre.querySelectorAll('.test-example-line'); var t = d.length ? Array.prototype.map.call(d, function(x){ return x.textContent; }).join('\\n')
            : pre.innerHTML.replace(/<br\\s*\\/?>/g, '\\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
            return t.replace(/\\s+$/, '') + '\\n'; };
        var ins = s.querySelectorAll('.sample-test .input pre'), outs = s.querySelectorAll('.sample-test .output pre'), tests = [];
        for (var i = 0; i < ins.length; i++) tests.push({ input: lines(ins[i]), output: outs[i] ? lines(outs[i]) : '' });
        var num = function(sel){ var m = ((s.querySelector(sel) || {}).textContent || '').match(/[\\d.]+/); return m ? +m[0] : 0; };
        return JSON.stringify({ text: ${extract}, tests: tests, tl: num('.time-limit') * 1000, ml: num('.memory-limit') }); })()`;
    const scpt = `on run argv
    set prev to path to frontmost application as text
    tell application "${getBrowser()}"
        if (count windows) = 0 then make new window
        set w to front window
        set k to active tab index of w
        set t to make new tab at end of tabs of w with properties {URL:item 1 of argv}
        set active tab index of w to k
    end tell
    activate application prev
    tell application "${getBrowser()}"
        set r to ""
        repeat 60 times
            delay 0.5
            try
                set r to execute t javascript (item 2 of argv)
            end try
            if r is not missing value and r is not "" then exit repeat
        end repeat
        close t
    end tell
    if r is missing value then return ""
    return r
end run`;
    return new Promise((res, rej) => execFile('osascript', ['-e', scpt, url, js], { maxBuffer: 16 << 20 }, (err, out, serr) => {
        if (err) return rej(new Error(`Could not read the Codeforces page in ${getBrowser()}: ${(serr || err.message).trim().slice(0, 200)}`));
        if (!out.trim()) return rej(new Error('The Codeforces statement did not load within 30s.'));
        res(JSON.parse(out));
    }));
}

function template(root) {
    if (!existsSync(join(root, 'CLAUDE.md'))) throw new Error(`No CLAUDE.md in ${root}. Run ./setup.sh, it copies the starter one from cf-kit.`);
    const md = readFileSync(join(root, 'CLAUDE.md'), 'utf8');
    return md.slice(md.indexOf('## Template')).match(/```cpp\n([\s\S]*?)```/)[1];
}

// Creates <root>/<Index>_<Name>.cpp from the user's template, the CPH .prob beside it and the cfq statement cache,
// so `cfq <file>.cpp` prints the real statement without touching the browser again.
export async function prepare(cfg, contest, p) {
    const root = cfg.cf.root, pid = `${contest.id}${p.index}`;
    const url = `https://codeforces.com/contest/${contest.id}/problem/${p.index}`;
    const base = `${p.index}_${p.name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '')}.cpp`;
    const file = join(root, base), stFile = join(root, '.cph', 'statements', `${pid}.md`);
    const probFile = join(root, '.cph', `.${base}_${createHash('md5').update(file).digest('hex')}.prob`);
    let tests = existsSync(probFile) ? JSON.parse(readFileSync(probFile, 'utf8')).tests : null;
    if (!existsSync(stFile) || !tests) {
        const page = await fetchPage(url);
        mkdirSync(dirname(stFile), { recursive: true });
        writeFileSync(stFile, `<!-- ${url} -->\n${page.text.trim()}\n`);
        tests = page.tests.map((t, i) => ({ id: Date.now() + i, ...t }));
        if (!existsSync(probFile)) writeFileSync(probFile, JSON.stringify({
            name: `${p.index}. ${p.name}`, group: `Codeforces - ${contest.name}`, url, interactive: false,
            memoryLimit: page.ml || 256, timeLimit: page.tl || 1000, tests, testType: 'single',
            input: { type: 'stdin' }, output: { type: 'stdout' },
            languages: { java: { mainClass: 'Main', taskClass: base.replace(/\.cpp$/, '').replace(/_/g, '') } },
            batch: { id: randomUUID(), size: 1 }, srcPath: file,
        }));
    }
    const fresh = !existsSync(file);
    if (fresh) writeFileSync(file, template(root));
    return { file, base, url, pid, fresh, tests, statement: readFileSync(stFile, 'utf8').replace(/^<!--.*-->\n/, '') };
}

/* ---------- the user's own "run the samples" and "submit" from the page ---------- */

const sh = (cmd, args, { input = '', timeout = 10000 } = {}) => new Promise(res => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', late = false;
    const t = setTimeout(() => { late = true; p.kill('SIGKILL'); }, timeout);
    p.stdout.on('data', d => { if (out.length < 1 << 20) out += d; });
    p.stderr.on('data', d => { if (err.length < 1 << 16) err += d; });
    p.on('error', e => { clearTimeout(t); res({ code: 1, out, err: e.message, late }); });
    p.on('close', (code, sig) => { clearTimeout(t); res({ code: code ?? 1, sig, out, err, late }); });
    p.stdin.on('error', () => {});
    p.stdin.end(input);
});

// Compiles the code the way CLAUDE.md does and runs it on the statement's samples, on this machine.
export async function runSamples(cfg, q, code) {
    const dir = mkdtempSync(join(tmpdir(), 'streaker-'));
    try {
        writeFileSync(join(dir, 'main.cpp'), code);
        const cc = await sh('g++', ['-std=c++17', '-O2', '-I', cfg.cf.root, '-o', join(dir, 'sol'), join(dir, 'main.cpp')], { timeout: 90000 });
        if (cc.code) return { ok: false, msg: 'Compilation error', error: (cc.err || 'The compiler failed.').replaceAll(join(dir, 'main.cpp'), q.base).slice(0, 4000), cases: [] };
        const cases = [];
        for (const t of q.tests || []) {
            const r = await sh(join(dir, 'sol'), [], { input: t.input, timeout: 6000 });
            const same = !r.code && !r.late && r.out.trim().split(/\s+/).join(' ') === t.output.trim().split(/\s+/).join(' ');
            cases.push({ input: t.input.trim(), out: r.late ? '(no answer within 6 seconds)' : r.code ? `(crashed${r.sig ? `: ${r.sig}` : ''})` : r.out.trim().slice(0, 4000), exp: t.output.trim(), ok: same });
        }
        const ok = cases.length > 0 && cases.every(c => c.ok);
        return { ok, msg: ok ? 'Samples passed' : cases.length ? 'A sample does not match' : 'This problem has no samples saved', error: '', cases };
    } finally { rmSync(dir, { recursive: true, force: true }); }
}

// Runs inside the Codeforces submit page: picks the problem, fills in the code and presses the page's own Submit button.
const fillForm = (index, code, lang) => `(function () {
    var root = document.documentElement, f = document.querySelector('form.submit-form');
    try {
        var pick = f.querySelector('[name=submittedProblemIndex]');
        if (pick && pick.tagName === 'SELECT') {
            if (![].some.call(pick.options, function (o) { return o.value === ${JSON.stringify(index)}; })) { root.dataset.stk = 'err:Problem ${index} is not open for submitting in this contest.'; return; }
            pick.value = ${JSON.stringify(index)}; pick.dispatchEvent(new Event('change', { bubbles: true }));
        }
        var pl = f.querySelector('select[name=programTypeId]'), cur = pl.options[pl.selectedIndex];
        // the language Codeforces remembers for the user is kept when it is already a C++ one
        if (!cur || !/G\\+\\+|C\\+\\+/.test(cur.text)) {
            var want = [].filter.call(pl.options, function (o) { return o.text.indexOf(${JSON.stringify(lang)}) >= 0; })[0] || [].filter.call(pl.options, function (o) { return /G\\+\\+/.test(o.text); }).pop();
            if (want) { pl.value = want.value; pl.dispatchEvent(new Event('change', { bubbles: true })); }
        }
        var code = ${JSON.stringify(code)};
        f.querySelector('[name=source]').value = code;
        try { if (window.ace && document.getElementById('editor')) window.ace.edit('editor').setValue(code, -1); } catch (e) {}
        root.dataset.stk = 'sent';
        try { sessionStorage.setItem('stkSent', '1'); } catch (e) {}
        (f.querySelector('#singlePageSubmitButton') || f.querySelector('input[type=submit]')).click();
    } catch (e) { root.dataset.stk = 'err:' + e.message; }
})()`;

// One submission, asked for by the user with a click: made through the page's own form in their signed-in browser.
export function submit(cfg, q, code) {
    const body = fillForm(q.index, code, cfg.cf.lang || 'G++20');
    // step 1 says whether the form is there; step 2 runs the fill in the page's own world (its code editor lives there),
    // step 3 is the same fill from outside for a page that refuses injected scripts; step 4 reads how it went
    const look = `(function () { if (!/^https/.test(location.href) || document.readyState !== 'complete') return '';
        if (document.querySelector('form.submit-form')) return 'form';
        return document.querySelector('a[href*="/enter"]') ? 'signin' : 'noform'; })()`;
    const inject = `(function () { var s = document.createElement('script'); s.textContent = ${JSON.stringify(body)}; document.documentElement.appendChild(s); s.remove(); return 'x'; })()`;
    // only when the injected copy never ran: once the form has been sent the tab has moved on, and a second fill
    // there would either fail on the result page or send the code twice
    const direct = `(function () { var sent = false; try { sent = !!sessionStorage.getItem('stkSent'); } catch (e) {}
        if (sent || document.documentElement.dataset.stk || !document.querySelector('form.submit-form')) return 'x'; ${body}; return 'x'; })()`;
    const read = `(function () { var st = document.documentElement.dataset.stk || '';
        if (st.indexOf('err:') === 0) return st;
        if (/\\/(my|status)(\\/|$)/.test(location.pathname)) return 'ok';
        var f = document.querySelector('form.submit-form'); if (!f) return '';
        var e = [].map.call(f.querySelectorAll('.error'), function (x) { return x.textContent.trim(); }).filter(Boolean).join(' ');
        return st !== 'sent' && e ? 'err:' + e : ''; })()`;
    const scpt = `on run argv
    set prev to path to frontmost application as text
    tell application "${getBrowser()}"
        if (count windows) = 0 then make new window
        set w to front window
        set k to active tab index of w
        set t to make new tab at end of tabs of w with properties {URL:item 1 of argv}
        set active tab index of w to k
    end tell
    activate application prev
    tell application "${getBrowser()}"
        set r to ""
        repeat 60 times
            delay 0.5
            try
                set r to execute t javascript (item 2 of argv)
            end try
            if r is not missing value and r is not "" then exit repeat
        end repeat
        if r is "form" then
            execute t javascript (item 3 of argv)
            delay 1
            try
                execute t javascript (item 4 of argv)
            end try
            set r to ""
            repeat 60 times
                delay 0.5
                try
                    set r to execute t javascript (item 5 of argv)
                end try
                if r is not missing value and r is not "" then exit repeat
            end repeat
            if r is missing value or r is "" then set r to "unsure"
        end if
        close t
    end tell
    if r is missing value then return ""
    return r
end run`;
    return new Promise((res, rej) => execFile('osascript', ['-e', scpt, `https://codeforces.com/contest/${q.cid}/submit`, look, inject, direct, read], { maxBuffer: 1 << 20 }, (err, out, serr) => {
        const r = (out || '').trim(), b = getBrowser();
        if (err) return rej(new Error(`Could not reach Codeforces in ${b}: ${(serr || err.message).trim().slice(0, 200)}`));
        if (r === 'ok') return res();
        if (r === 'signin') return rej(new Error(`You are not signed in to Codeforces in ${b}. Sign in there, then press Submit again.`));
        if (r === 'noform') return rej(new Error('Codeforces did not show a submit form for this contest.'));
        if (r.startsWith('err:')) return rej(new Error(`Codeforces said: ${r.slice(4).slice(0, 300)}`));
        if (r === 'unsure') return rej(new Error('The form was sent but Codeforces did not confirm it. Check your submissions there before trying again.'));
        rej(new Error('The Codeforces submit page did not load within 30 seconds.'));
    }));
}
