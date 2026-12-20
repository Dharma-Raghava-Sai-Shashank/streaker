// Runs live on disk as runs/<id>/run.json (summary) + q<n>.json (everything) + the final solution files.
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { langs } from './prompts.js';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'runs');
const pad = n => String(n).padStart(2, '0');
const day = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function newId() {
    const d = new Date();
    return `${day(d)}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function save(run) {
    const dir = join(root, run.id);
    mkdirSync(dir, { recursive: true });
    const { questions, ...meta } = run;
    meta.questions = questions.map(q => ({ slug: q.slug, title: q.title, frontendId: q.frontendId, diff: q.diff, daily: q.daily, status: q.status }));
    writeFileSync(join(dir, 'run.json'), JSON.stringify(meta, null, 2));
    questions.forEach((q, i) => {
        writeFileSync(join(dir, `q${i + 1}.json`), JSON.stringify(q, null, 2));
        const last = q.attempts[q.attempts.length - 1];
        if (last?.code && (q.status === 'accepted' || q.status === 'verified'))
            writeFileSync(join(dir, `q${i + 1}_${q.slug}.${langs[run.lang][1]}`), last.code + '\n');
    });
}

export const remove = id => { if (/^[\w-]+$/.test(id)) rmSync(join(root, id), { recursive: true, force: true }); };

const ok = id => /^[\w-]+$/.test(id) && existsSync(join(root, id, 'run.json'));
const read = f => JSON.parse(readFileSync(f, 'utf8'));

export function list() {
    if (!existsSync(root)) return [];
    return readdirSync(root).filter(ok).sort().reverse().map(id => read(join(root, id, 'run.json')));
}

export function load(id) {
    if (!ok(id)) return null;
    const run = read(join(root, id, 'run.json'));
    run.questions = run.questions.map((_, i) => read(join(root, id, `q${i + 1}.json`)));
    return run;
}

// real submissions made today, across every run
export function submitsToday() {
    const today = day(new Date());
    return list().filter(r => r.id.startsWith(today))
        .reduce((n, r) => n + load(r.id).questions.reduce((m, q) => m + q.attempts.filter(a => a.submit?.msg).length, 0), 0);
}
