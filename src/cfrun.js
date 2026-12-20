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

const rules = q => `This is a Streaker run from a web UI. Problem file: ${q.file}
Codeforces ${q.frontendId} "${q.title}", rating ${q.diff}. ${q.fresh ? 'The file holds only my template.' : 'The file already exists with my earlier attempt, read it first.'}
The statement is already cached, so the step 0 cfq command prints it without opening the browser.

Follow the CLAUDE.md in this folder exactly: every step in order, code in my style in that file with the comment block at the
bottom, and step 6 (my own edge cases plus a stress test against a brute force) is mandatory.
My bits/stdc++.h is a local header in ${q.file.replace(/\/[^/]*$/, '')}, the compiler does not ship one. So compile every file, the
solution, the brute force and the generator alike, with: g++ -std=c++17 -O2 -I ${q.file.replace(/\/[^/]*$/, '')}
Without that -I a file outside this folder fails to compile, and that is not a wrong answer. Do not submit anywhere,
I submit myself. Clean up temp files when done. In step 7 give only the approach, the complexity, and that the samples
and the stress test pass: no notes about files or cleanup.

How to write for this UI:
- Open every reply with a short spoken part: 2 to 5 short, conversational sentences in plain words, with commas where
  a voice should pause. No markdown, no symbols, no code. It is read aloud to me.
- When you do a workflow step, start it with a heading line exactly like "## 1. Ultimate Goal" (two hashes, the step
  number, a dot, the step name). Steps are 1 to 7. Do not print a heading for step 0.
- When I ask something, want a hint, or float an idea, just talk: answer without step headings, short. A hint is a
  nudge, not the solution. If my idea is wrong, say where it breaks with a tiny example.`;

const first = (q, mode) => `${rules(q)}

${mode === 'auto' ? 'Mode: autopilot. Do all steps 0 to 7 now.'
        : 'Mode: guided. Do step 0 and step 1 only, then stop and wait. We will talk it through, and when I say "code it" you continue with steps 2 to 7.'}`;

// The saved Claude conversation is gone (they expire): a new one gets what was already written, then the new message.
const NAMES = { goal: '1. Ultimate Goal', approach: '2. Approach', dry: '3. Dry Run', code: '4. Write the Code', samples: '5. Run Samples', stress: '6. Edge Cases & Stress', done: '7. Done' };
const recap = (q, prompt) => `${rules(q)}

We already worked on this problem in an earlier conversation that is no longer available. Run the step 0 cfq command
and read the file to get back up to speed, but do not redo or reprint the steps below unless I ask.

Steps you already wrote:
${Object.keys(NAMES).filter(k => q.steps[k]?.text).map(k => `## ${NAMES[k]}\n${q.steps[k].text.trim()}`).join('\n\n') || '(none yet)'}

Our conversation so far:
${q.chat.filter(m => m.text?.trim() && !m.live).slice(-30).map(m => `[${m.role === 'user' ? 'Me' : 'You'}] ${m.text.trim()}`).join('\n') || '(nothing)'}

Now continue from there. My message: ${prompt}`;

const tool = t => t.name === 'Bash' ? (t.input.description || String(t.input.command || '').slice(0, 90))
    : ['Write', 'Edit'].includes(t.name) ? `Writing ${String(t.input.file_path || '').split('/').pop()}`
    : t.name === 'Read' ? `Reading ${String(t.input.file_path || '').split('/').pop()}` : t.name;

export async function start(cfg, { mode, claudeModel, pick }) {
    if (ctl) throw new Error('A run is already going.');
    clearInterval(poll);
    ctl = new AbortController();
    run = { id: store.newId(), started: Date.now(), source: 'cf', engine: 'claude', mode: mode === 'auto' ? 'auto' : 'guided', lang: 'cpp',
        claudeModel: claudeModel || cfg.claude.cfModel, model: `Claude ${claudeModel || cfg.claude.cfModel || 'default'}`, status: 'picking', note: 'Reading your Codeforces progress', cur: null, questions: [], activity: [], cost: 0 };
    push();
    try {
        const b = await cf.board(cfg), s = cf.summary(cfg, b);
        // a problem chosen by hand wins over the default (oldest contest with work left, its first open problem)
        const chosen = pick && cf.all(cfg, b).find(x => x.id === pick.cid);
        if (pick && !chosen?.problems.some(x => x.index === pick.index)) throw new Error(`Problem ${pick.cid}${pick.index} is not in your contest list.`);
        if (!pick && !s.next) throw new Error(`Nothing left: every problem at or below ${cfg.cf.maxRating} in the last ${cfg.cf.contests} contests is solved or skipped.`);
        const c = chosen || s.next.contest, p = c.problems.find(x => x.index === (pick ? pick.index : s.next.index));
        // an unfinished conversation about this same problem is picked up again instead of starting over
        const prev = store.list().find(r => r.source === 'cf' && r.sessionId && r.id !== run.id && r.questions[0]?.slug === `${c.id}${p.index}`);
        if (prev) {
            store.remove(run.id); ctl = null;
            const id = resume(cfg, prev.id, claudeModel);
            run.contest = c; push();
            return id;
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

// Any saved Codeforces run becomes the open one again; the next message continues its Claude conversation.
export function resume(cfg, id, claudeModel) {
    if (ctl) throw new Error('A run is already going. Stop it first.');
    const r = store.load(id);
    if (!r?.questions[0]?.file) throw new Error('That run stopped before the problem was set up, start it fresh instead.');
    clearInterval(poll);
    run = r;
    const q = run.questions[0];
    if (claudeModel) { run.claudeModel = claudeModel; run.model = `Claude ${claudeModel}`; }
    for (const m of q.chat) m.live = false;
    for (const k in q.steps) q.steps[k].done = true;
    // a problem that was skipped and then brought back is simply unfinished again
    if (q.status === 'skipped') { q.status = q.steps.done ? 'ready' : 'solving'; cf.unskip(q.slug); }
    delete run.error;
    run.note = ''; run.cur = null; run.status = q.status === 'accepted' ? 'done' : 'waiting';
    push();
    if (q.status === 'ready') watch(cfg);
    return run.id;
}

// The user's edit from the page is a copy made only for submitting: it lives in the run, the .cpp is never written.
const mine = () => {
    const q = run?.questions[0];
    if (!q?.file || run.source !== 'cf') throw new Error('No Codeforces problem is open.');
    return q;
};
function setDraft(q, code) {
    const text = code.endsWith('\n') ? code : `${code}\n`, before = q.draft ?? q.code;
    if (text === q.code) delete q.draft; else q.draft = text;
    // a sample run only speaks for the exact code it ran
    if (text !== before) delete q.sampleRun;
}
export function draft(cfg, code) { const q = mine(); if (code === null) { if (q.draft) delete q.sampleRun; delete q.draft; } else setDraft(q, code); push(); }

let acting = false;
const act = async fn => {
    if (acting) throw new Error('Still busy with the last request.');
    acting = true;
    try { return await fn(); } finally { acting = false; run.note = ''; push(); }
};

// "Run samples": the copy that would be submitted (the edit if there is one, otherwise the file) is compiled in a
// temp folder and run on the statement's samples.
export const samples = (cfg, code) => act(async () => {
    const q = mine();
    if (code !== undefined) setDraft(q, code);
    q.sampleRun = { pending: true }; run.note = 'Running the samples'; push();
    try { q.sampleRun = { ...(await cf.runSamples(cfg, q, q.draft ?? q.code)), at: Date.now() }; }
    catch (e) { delete q.sampleRun; throw e; }
});

// "Submit": that same copy goes to Codeforces through the user's own signed-in browser. One click, one submission.
export const submit = cfg => act(async () => {
    const q = mine(), code = q.draft ?? q.code;
    run.note = 'Submitting to Codeforces'; push();
    await cf.submit(cfg, q, code);
    q.submitted = Date.now(); q.submittedCode = code; delete q.verdict;
    if (q.status !== 'accepted') q.status = 'ready';
    run.status = 'waiting';
    watch(cfg, true);
});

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
    const code = () => { if (existsSync(q.file)) { const c = readFileSync(q.file, 'utf8'); if (c !== q.code) { q.code = c; delete q.sampleRun; delete q.draft; return true; } } return false; };

    try {
        const on = {
            text: feed,
            tool: t => { run.activity.push({ at: Date.now(), text: tool(t) }); run.activity = run.activity.slice(-40); run.note = tool(t); push(); },
            toolDone: () => { if (code()) push(); },
        };
        const call = (p, sessionId) => claude.run({ prompt: p, cwd: cfg.cf.root, sessionId, model: run.claudeModel || undefined, permissionMode: 'auto', signal: ctl.signal }, on);
        const r = await call(prompt, run.sessionId).catch(e => {
            if (!run.sessionId || ctl.signal.aborted || !/no conversation found/i.test(e.message)) throw e;
            run.note = 'Earlier conversation expired, catching Claude up'; push();
            // the bubble being written is not part of the recap
            const mine = q.chat.pop(); const p = recap(q, prompt); q.chat.push(mine);
            return call(p);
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
    const v = await cf.verdict(cfg, q.cid, q.index, (q.submitted || run.started) - 60000);
    if (v && (v.id !== q.verdict?.id || v.msg !== q.verdict.msg)) {
        q.verdict = v;
        // judged: the quick polling after a submit from the page can stop
        if (!v.pending && fast) watch(cfg);
        if (v.ok) { q.status = 'accepted'; run.status = 'done'; run.ended = Date.now(); cf.markSolved(q.cid, q.index); clearInterval(poll); const p = run.contest.problems.find(x => x.index === q.index); if (p) p.solved = true; }
        push();
    }
    return q.verdict || null;
}

// after "ready", look for the user's own submission every 20s for 30 minutes
// (every 4s for the first minutes right after a submit made from the page)
let fast = false;
function watch(cfg, quick = false) {
    clearInterval(poll);
    fast = quick;
    let n = 0;
    poll = setInterval(() => { if (++n > 90) return quick ? watch(cfg) : clearInterval(poll); check(cfg).catch(() => {}); }, quick ? 4000 : 20000);
}

export function skip() {
    const q = run?.questions[0];
    if (q && run.source === 'cf' && q.status !== 'accepted') { cf.skip(q.slug); q.status = 'skipped'; run.status = 'done'; run.ended = Date.now(); ctl?.abort(); clearInterval(poll); push(); }
}
