// A Codeforces run: one problem, one Claude Code session in the cf.root folder, where CLAUDE.md is the script it follows.
// Every reply is split by its step headings: step text goes to the stage, everything else is conversation.
import { readFileSync, existsSync } from 'node:fs';
import * as cf from './cf.js';
import * as claude from './claude.js';
import * as store from './store.js';
import * as voice from './voice.js';

let run = null, ctl = null, poll = null;
let hooks = { state() {}, tok() {} };
export const current = () => run;
export const busy = () => !!ctl;
export const onEvents = h => { hooks = h; };
export const stop = () => ctl?.abort();

const push = () => { store.save(run); hooks.state(run); };
// CLAUDE.md step number -> stage key (step 0, reading the problem, has nothing to show)
const KEYS = { 1: 'goal', 2: 'approach', 3: 'dry', 4: 'code', 5: 'samples', 6: 'stress', 7: 'done' };

const first = (q, mode) => `This is a Streaker run from a web UI. Problem file: ${q.file}
Codeforces ${q.frontendId} "${q.title}", rating ${q.diff}. ${q.fresh ? 'The file holds only my template.' : 'The file already exists with my earlier attempt, read it first.'}
The statement is already cached, so the step 0 cfq command prints it without opening the browser.

Follow the CLAUDE.md in this folder exactly: every step in order, code in my style in that file with the comment block at the
bottom, and step 6 (my own edge cases plus a stress test against a brute force) is mandatory. Do not submit anywhere,
I submit myself. Clean up temp files when done.

How to write for this UI:
- Open every reply with a short spoken part: 2 to 5 short, conversational sentences in plain words, with commas where
  a voice should pause. No markdown, no symbols, no code. It is read aloud to me.
- When you do a workflow step, start it with a heading line exactly like "## 1. Ultimate Goal" (two hashes, the step
  number, a dot, the step name). Steps are 1 to 7. Do not print a heading for step 0.
- When I ask something, want a hint, or float an idea, just talk: answer without step headings, short. A hint is a
  nudge, not the solution. If my idea is wrong, say where it breaks with a tiny example.

${mode === 'auto' ? 'Mode: autopilot. Do all steps 0 to 7 now.'
        : 'Mode: guided. Do step 0 and step 1 only, then stop and wait. We will talk it through, and when I say "code it" you continue with steps 2 to 7.'}`;

const tool = t => t.name === 'Bash' ? (t.input.description || String(t.input.command || '').slice(0, 90))
    : ['Write', 'Edit'].includes(t.name) ? `Writing ${String(t.input.file_path || '').split('/').pop()}`
    : t.name === 'Read' ? `Reading ${String(t.input.file_path || '').split('/').pop()}` : t.name;

export async function start(cfg, { mode, claudeModel }) {
    if (ctl) throw new Error('A run is already going.');
    clearInterval(poll);
    ctl = new AbortController();
    run = { id: store.newId(), started: Date.now(), source: 'cf', engine: 'claude', mode: mode === 'auto' ? 'auto' : 'guided', lang: 'cpp',
        claudeModel: claudeModel || cfg.claude.cfModel, model: `Claude ${claudeModel || cfg.claude.cfModel || 'default'}`, status: 'picking', note: 'Reading your Codeforces progress', cur: null, questions: [], activity: [], cost: 0 };
    push();
    try {
        const b = await cf.board(cfg), s = cf.summary(cfg, b);
        if (!s.next) throw new Error(`Nothing left: every problem at or below ${cfg.cf.maxRating} in the last ${cfg.cf.contests} contests is solved or skipped.`);
        const c = s.next.contest, p = c.problems.find(x => x.index === s.next.index);
        // an unfinished conversation about this same problem is picked up again instead of starting over
        const prev = store.list().find(r => r.source === 'cf' && r.sessionId && r.id !== run.id && r.questions[0]?.slug === `${c.id}${p.index}`);
        if (prev) {
            const mine = run.id;
            run = store.load(prev.id); run.status = 'waiting';
            // the model picked now applies to the rest of a resumed conversation too
            if (claudeModel) { run.claudeModel = claudeModel; run.model = `Claude ${claudeModel}`; } run.note = ''; run.cur = null; run.contest = c;
            for (const m of run.questions[0].chat) m.live = false;
            store.remove(mine); ctl = null; push();
            if (run.questions[0].status === 'ready') watch(cfg);
            return run.id;
        }
        run.contest = c; run.left = s.left;
        const q = { slug: `${c.id}${p.index}`, frontendId: `${c.id}${p.index}`, cid: c.id, index: p.index, title: p.name, diff: p.rating,
            url: `https://codeforces.com/contest/${c.id}/problem/${p.index}`, status: 'solving', steps: {}, attempts: [], chat: [] };
        run.questions.push(q); run.note = 'Fetching the statement'; run.cur = { qi: 0, step: 'question' }; push();
        Object.assign(q, await cf.prepare(cfg, c, p));
        run.status = 'running'; run.note = ''; push();
        ctl = null;
        turn(cfg, first(q, run.mode), true);
    } catch (e) {
        run.status = 'error'; run.error = e.message; run.ended = Date.now(); ctl = null; push();
    }
    return run.id;
}

export function say(cfg, text) {
    if (!run || run.source !== 'cf' || !run.questions[0]?.file) throw new Error('No Codeforces problem is open.');
    if (ctl) throw new Error('Claude is still answering, wait a moment or press Stop.');
    run.questions[0].chat.push({ role: 'user', text });
    turn(cfg, text);
}

async function turn(cfg, prompt, opening = false) {
    const q = run.questions[0];
    ctl = new AbortController();
    const bubble = { role: 'claude', text: '', live: true };
    q.chat.push(bubble);
    const ci = q.chat.length - 1;
    run.status = 'running'; push();

    let step = null, mid = false, pend = '', spoken = false;
    const emit = t => {
        if (step) { q.steps[step].text += t; hooks.tok({ qi: 0, step, text: t }); }
        else { bubble.text += t; hooks.tok({ qi: 0, chat: ci, text: t }); }
    };
    // the spoken part is whatever came before the first step heading (or the whole reply when it is just talk)
    const speakOnce = () => { if (!spoken && bubble.text.trim()) { spoken = true; voice.speak(bubble.text); } };
    const line = l => {
        const m = !mid && l.match(/^#{1,4}\s*(?:Step\s*)?([1-7])\s*[.:)—-]/i);
        if (!m) return emit(l);
        speakOnce();
        if (step) q.steps[step].done = true;
        step = KEYS[m[1]];
        q.steps[step] = { text: '', done: false };
        run.cur = { qi: 0, step }; push();
    };
    const feed = t => {
        pend += t;
        let i;
        while ((i = pend.indexOf('\n')) >= 0) { line(pend.slice(0, i + 1)); pend = pend.slice(i + 1); mid = false; }
        // a partial line can be shown right away unless it might still turn into a heading
        if (pend && (mid || !pend.startsWith('#'))) { emit(pend); pend = ''; mid = true; }
    };
    const code = () => { if (existsSync(q.file)) { const c = readFileSync(q.file, 'utf8'); if (c !== q.code) { q.code = c; return true; } } return false; };

    try {
        const r = await claude.run({ prompt, cwd: cfg.cf.root, sessionId: run.sessionId, model: run.claudeModel || undefined, permissionMode: 'auto', signal: ctl.signal }, {
            text: feed,
            tool: t => { run.activity.push({ at: Date.now(), text: tool(t) }); run.activity = run.activity.slice(-40); run.note = tool(t); push(); },
            toolDone: () => { if (code()) push(); },
        });
        if (pend) line(pend);
        run.sessionId = r.sessionId; run.cost += r.cost;
    } catch (e) {
        if (!ctl.signal.aborted) run.error = e.message;
        bubble.text += ctl.signal.aborted ? '\n(stopped)' : `\n(${e.message})`;
    }
    speakOnce();
    if (step) q.steps[step].done = true;
    bubble.live = false;
    if (!bubble.text.trim()) q.chat.splice(ci, 1);
    code();
    run.note = ''; run.cur = null; ctl = null;
    // step 7 printed = solution written and tested, now it is the user's turn to submit
    if (q.steps.done && q.status === 'solving') { q.status = 'ready'; watch(cfg); }
    run.status = q.status === 'accepted' ? 'done' : 'waiting';
    push();
}

export async function check(cfg) {
    const q = run?.questions[0];
    if (!q || run.source !== 'cf') return null;
    const v = await cf.verdict(cfg, q.cid, q.index, run.started - 60000);
    if (v && v.id !== q.verdict?.id) {
        q.verdict = v;
        if (v.ok) { q.status = 'accepted'; run.status = 'done'; run.ended = Date.now(); cf.markSolved(q.cid, q.index); clearInterval(poll); const p = run.contest.problems.find(x => x.index === q.index); if (p) p.solved = true; }
        push();
    }
    return q.verdict || null;
}

// after "ready", look for the user's own submission every 20s for 30 minutes
function watch(cfg) {
    clearInterval(poll);
    let n = 0;
    poll = setInterval(() => { if (++n > 90) return clearInterval(poll); check(cfg).catch(() => {}); }, 20000);
}

export function skip() {
    const q = run?.questions[0];
    if (q && run.source === 'cf' && q.status !== 'accepted') { cf.skip(q.slug); q.status = 'skipped'; run.status = 'done'; run.ended = Date.now(); ctl?.abort(); clearInterval(poll); push(); }
}
