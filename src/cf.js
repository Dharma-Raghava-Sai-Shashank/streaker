// Codeforces side: which problem is next (public API), and getting a problem ready on disk for the CLAUDE.md workflow.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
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
        handle: b.handle, fetched: b.fetched, contests: b.contests.length,
        left: b.contests.reduce((s, c) => s + c.problems.filter(p => open(cfg, c, p, sk)).length, 0),
        contestsLeft: b.contests.filter(c => c.problems.some(p => open(cfg, c, p, sk))).length,
        next: n && { contest: { id: n.contest.id, name: n.contest.name, problems: flag(n.contest) }, index: n.problem.index },
    };
}

export function markSolved(cid, index) {
    const b = readJson(cacheFile, null);
    const p = b?.contests.find(c => c.id === cid)?.problems.find(x => x.index === index);
    if (p) { p.solved = true; writeFileSync(cacheFile, JSON.stringify(b)); }
}

const verdicts = { OK: 'Accepted', WRONG_ANSWER: 'Wrong answer', TIME_LIMIT_EXCEEDED: 'Time limit exceeded', MEMORY_LIMIT_EXCEEDED: 'Memory limit exceeded', RUNTIME_ERROR: 'Runtime error', COMPILATION_ERROR: 'Compilation error' };
// newest judged submission of this problem made after `since`
export async function verdict(cfg, cid, index, since) {
    const subs = await api('user.status', { handle: cfg.cf.handle, from: 1, count: 15 });
    const s = subs.find(x => x.problem.contestId === cid && x.problem.index === index && x.creationTimeSeconds * 1000 > since && x.verdict && x.verdict !== 'TESTING');
    return s && { id: s.id, ok: s.verdict === 'OK', msg: verdicts[s.verdict] || s.verdict, test: s.passedTestCount + (s.verdict === 'OK' ? 0 : 1), time: s.timeConsumedMillis, memory: Math.round(s.memoryConsumedBytes / 1024) };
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
