// One run = pick the set, then for each question: brief -> examples -> thinking -> approach -> code -> samples -> submit.
import * as lc from './lc.js';
import { ask as engineAsk } from './engine.js';
import * as store from './store.js';
import * as P from './prompts.js';
import * as voice from './voice.js';

let run = null, ctl = null, lastSubmit = 0;
let hooks = { state() {}, tok() {} };
export const current = () => run;
export const busy = () => !!ctl;
export const onEvents = h => { hooks = h; };
export const stop = () => ctl?.abort();

const push = () => { store.save(run); hooks.state(run); };
const alive = () => { if (ctl.signal.aborted) throw new Error('stopped'); };
const sleep = ms => new Promise((res, rej) => {
    const t = setTimeout(res, ms);
    ctl.signal.addEventListener('abort', () => { clearTimeout(t); rej(new Error('stopped')); }, { once: true });
});

const ents = { nbsp: ' ', lt: '<', gt: '>', amp: '&', quot: '"', '#39': "'", le: '<=', ge: '>=', ne: '!=', times: 'x', minus: '-', rarr: '->', hellip: '...' };
// LeetCode statements are HTML; the model and the UI both want plain text
export const text = html => html
    .replace(/<sup>(.*?)<\/sup>/g, '^$1').replace(/<sub>(.*?)<\/sub>/g, '_$1')
    .replace(/<li>/g, '- ').replace(/<\/(p|li|pre|ul|ol|div)>|<br\s*\/?>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#?\w+);/g, (m, k) => ents[k] ?? (k[0] === '#' ? String.fromCodePoint(+k.slice(1) || 32) : m))
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// the last fenced block is the answer; no fence at all means the whole reply is code
export function extract(reply) {
    const all = [...reply.matchAll(/```[\w+#]*\n([\s\S]*?)```/g)];
    if (all.length) return all[all.length - 1][1].trim();
    return reply.replace(/^```[\w+#]*\n?/, '').replace(/```\s*$/, '').trim();
}

function normRun(r, q) {
    const error = r.full_compile_error || r.compile_error || r.full_runtime_error || r.runtime_error || '';
    const out = r.code_answer || [], exp = r.expected_code_answer || [], cmp = r.compare_result || '';
    const cases = q.exampleTestcaseList.map((input, i) => ({
        input, out: out[i] ?? '', exp: exp[i] ?? '', ok: cmp ? cmp[i] === '1' : (out[i] ?? '') === (exp[i] ?? '') && !error,
    }));
    const pass = typeof r.correct_answer === 'boolean' ? r.correct_answer : cases.every(c => c.ok);
    const ok = r.run_success === true && !error && pass;
    return { ok, msg: ok ? 'Samples passed' : error ? (r.status_msg || 'Error') : 'Wrong Answer', error, cases, runtime: r.status_runtime || '' };
}

const normSubmit = r => ({
    id: r.id, ok: r.status_code === 10 || r.status_msg === 'Accepted', msg: r.status_msg || 'Unknown',
    runtime: r.status_runtime || '', memory: r.status_memory || '', rtPct: r.runtime_percentile ?? null, memPct: r.memory_percentile ?? null,
    passed: r.total_correct ?? null, total: r.total_testcases ?? null,
    lastInput: r.last_testcase || r.input_formatted || '', expected: r.expected_output || '', got: r.code_output || '',
    error: r.full_compile_error || r.full_runtime_error || '',
});

const card = (pick, diff, daily = false) => ({
    slug: pick.titleSlug, title: pick.title, frontendId: pick.questionFrontendId, diff, daily,
    url: `https://leetcode.com/problems/${pick.titleSlug}/`, status: 'queued', steps: {}, attempts: [], chat: [],
});

export function start(cfg, { lang, mix, noSubmit, surge, engine, claudeModel }) {
    if (ctl) throw new Error('A run is already going.');
    if (!P.langs[lang]) throw new Error(`Unknown language ${lang}`);
    ctl = new AbortController();
    run = {
        id: store.newId(), started: Date.now(), source: 'lc', engine: engine === 'claude' ? 'claude' : 'local', lang, mix: mix === 'mh' ? 'mh' : 'e2m', claudeModel: claudeModel || cfg.claude.lcModel, model: engine === 'claude' ? `Claude ${claudeModel || cfg.claude.lcModel}` : cfg.model, noSubmit: !!noSubmit, surge: !!surge,
        status: 'picking', note: 'Checking your LeetCode sign-in', cur: null, questions: [],
    };
    push();
    launch(go(cfg));
    return run.id;
}

// Picks a saved run up where it stopped: finished steps are kept, unfinished and failed questions are worked again.
export function resume(cfg, id) {
    if (ctl) throw new Error('A run is already going. Stop it first.');
    const r = store.load(id);
    if (!r) throw new Error('No such run.');
    run = r;
    const todo = run.questions.filter(q => !['accepted', 'verified'].includes(q.status) && !(q.status === 'skipped' && q.note));
    delete run.error;
    if (!todo.length) { run.status = 'done'; push(); return run.id; }
    ctl = new AbortController();
    for (const q of todo) { q.status = 'queued'; delete q.note; }
    delete run.ended;
    run.status = 'running'; run.note = ''; push();
    launch((async () => {
        if (!(await lc.me()).isSignedIn) throw new Error(`You are not signed in to LeetCode in ${lc.getBrowser()}. Sign in there and resume again.`);
        for (const q of todo) {
            alive();
            try { await solve(cfg, q); }
            catch (e) { if (ctl.signal.aborted) throw e; q.status = 'failed'; q.note = e.message; push(); }
        }
    })());
    return run.id;
}

function launch(work) {
    work.then(() => { run.status = 'done'; }, e => {
        run.status = ctl.signal.aborted ? 'stopped' : 'error';
        if (run.status === 'error') run.error = e.message;
    }).finally(() => {
        run.ended = Date.now(); run.cur = null; run.note = '';
        for (const q of run.questions) if (q.status === 'queued' || q.status === 'solving') q.status = 'skipped';
        ctl = null;
        push();
    });
}

async function go(cfg) {
    const who = await lc.me();
    if (!who.isSignedIn) throw new Error(`You are not signed in to LeetCode in ${lc.getBrowser()}. Sign in there and start again.`);
    run.user = who.username;

    // today's daily always goes in (unless it is already solved); it takes the slot of its own difficulty if the mix has one
    run.note = "Fetching today's daily question"; push();
    const slots = run.mix === 'mh' ? ['MEDIUM', 'HARD'] : ['EASY', 'MEDIUM', 'MEDIUM'];
    const dq = (await lc.daily()).question, plan = [];
    if (dq.status !== 'ac' && !dq.paidOnly) {
        const diff = dq.difficulty.toUpperCase(), i = slots.indexOf(diff);
        if (i >= 0) slots.splice(i, 1);
        plan.push(card(dq, diff, true));
    } else run.dailyDone = true;

    // a 7B model needs the odds on its side: from a random page of unsolved questions, prefer the more-accepted ones
    const pools = {};
    for (const diff of new Set(['EASY', 'MEDIUM', 'HARD'].filter(d => slots.includes(d) || plan.some(p => p.diff === d)))) {
        run.note = `Looking for unsolved ${diff.toLowerCase()} questions`; push();
        const top = (await lc.unsolved(diff)).filter(x => x.titleSlug !== dq.titleSlug).sort((a, b) => b.acRate - a.acRate).slice(0, 20);
        pools[diff] = top.sort(() => Math.random() - 0.5);
    }
    for (const diff of slots) if (pools[diff].length) plan.push(card(pools[diff].shift(), diff));

    run.note = 'Picking the set';
    for (const q of plan) { run.questions.push(q); push(); await sleep(200); }
    run.status = 'running'; run.note = ''; push();

    for (let q of plan) {
        for (let swaps = 0; ; swaps++) {
            alive();
            let solved = false;
            try { solved = await solve(cfg, q); }
            catch (e) { if (ctl.signal.aborted) throw e; q.status = 'failed'; q.note = e.message; push(); break; }
            if (solved || swaps >= cfg.maxSwaps || !pools[q.diff].length) break;
            const nq = card(pools[q.diff].shift(), q.diff);
            nq.swapFor = q.title;
            run.questions.splice(run.questions.indexOf(q) + 1, 0, nq);
            q = nq; push();
        }
    }
}

async function solve(cfg, q) {
    const qi = () => run.questions.indexOf(q);
    const at = step => { run.cur = { qi: qi(), step }; };
    const ask = (msgs, sink, opt) => engineAsk(cfg, run.engine, msgs, t => { sink.text += t; hooks.tok({ qi: qi(), ...sink.tag, text: t }); }, { signal: ctl.signal, model: run.claudeModel, ...opt });

    q.status = 'solving'; at('question'); push();
    q.attempts = q.attempts.filter(a => a.done);       // a resumed question drops the attempt that was cut off
    const full = await lc.question(q.slug);
    const snippet = full.codeSnippets?.find(s => s.langSlug === run.lang)?.code;
    if (!full.content || !snippet) { q.status = 'skipped'; q.note = `No free statement or no ${P.langs[run.lang][0]} starter for this one.`; push(); return false; }
    Object.assign(q, { statement: text(full.content), difficulty: full.difficulty, examples: full.exampleTestcaseList, tags: full.topicTags.map(t => t.name), snippet });
    push(); await sleep(400);

    const msgs = [{ role: 'system', content: P.system }, { role: 'user', content: P.problem(q) }];
    // surge mode skips the explaining steps and goes straight to code
    for (const [key, prompt, max] of run.surge ? [] : P.stages) {
        // on resume, a step that was already finished is kept as it is
        if (q.steps[key]?.done) { msgs.push({ role: 'user', content: prompt }, { role: 'assistant', content: q.steps[key].text }); continue; }
        const s = q.steps[key] = { text: '', done: false, tag: { step: key } };
        at(key); push();
        msgs.push({ role: 'user', content: prompt });
        msgs.push({ role: 'assistant', content: await ask(msgs, s, { max, temp: key === 'thinking' ? 0.5 : 0.3 }) });
        s.done = true; push();
    }

    let fb = null, repairs = 0, submits = 0, last = '';
    for (;;) {
        alive();
        const att = { n: q.attempts.length + 1, why: fb ? fb.why : 'first', text: '', code: '', done: false, tag: { att: q.attempts.length } };
        q.attempts.push(att); at('code'); push();
        // the code call sees only the problem and the settled approach: a short prompt is faster and stays inside the context
        const m = fb ? P.repair(q, run.lang, snippet, last, fb, run.surge)
            : run.surge ? [msgs[0], msgs[1], { role: 'user', content: P.code(run.lang, snippet, true) }]
            : [msgs[0], msgs[1], { role: 'assistant', content: `My approach:\n${q.steps.approach.text}` }, { role: 'user', content: P.code(run.lang, snippet) }];
        last = att.code = extract(await ask(m, att, { max: run.surge ? 600 : 900, temp: fb ? 0.45 : 0.2 }));
        att.done = true; at('run'); push();

        att.run = normRun(await lc.runSamples(full, run.lang, att.code), full); push();
        if (!att.run.ok) {
            if (repairs++ >= cfg.maxRepairs) break;
            fb = { why: 'samples', ...att.run }; continue;
        }
        if (run.noSubmit) { q.status = 'verified'; push(); return true; }

        if (store.submitsToday() >= cfg.dailySubmitCap) throw new Error(`Daily cap of ${cfg.dailySubmitCap} submissions reached, stopping here.`);
        at('submit'); att.submit = { pending: true }; push();
        // only wait if the previous submit was moments ago, LeetCode throttles back-to-back submits
        await sleep(Math.max(0, cfg.submitGapMs - (Date.now() - lastSubmit)));
        lastSubmit = Date.now();
        att.submit = normSubmit(await lc.submit(full, run.lang, att.code)); push();
        if (att.submit.ok) { q.status = 'accepted'; push(); return true; }
        if (++submits >= cfg.maxSubmits) break;
        fb = { why: 'submit', ...att.submit };
    }
    q.status = 'failed'; push();
    return false;
}

// The user's own edit of a solution: kept as a new attempt, and on request run on the samples and submitted.
export function manual(cfg, qi, code, action) {
    if (ctl) throw new Error('A run is going. Wait for it or press Stop.');
    const q = run?.questions[qi];
    if (!q?.statement) throw new Error('That question has not been opened yet.');
    let att = q.attempts[q.attempts.length - 1];
    // the latest attempt as it stands, samples already passed, never submitted: that one is submitted, no copy needed
    const asIs = action === 'submit' && att?.done && att.code.trim() === code && att.run?.ok && !att.submit;
    // an edit that was only saved so far is updated in place, anything already judged stays as history
    if (asIs) {}
    else if (att?.why === 'edit' && !att.run && !att.submit) att.code = code;
    else { att = { n: q.attempts.length + 1, why: 'edit', text: '', code, done: true, tag: { att: q.attempts.length } }; q.attempts.push(att); }
    if (action === 'save') return push();
    ctl = new AbortController();
    delete run.error; delete run.ended;
    run.status = 'running'; run.cur = { qi, step: asIs ? 'submit' : 'run' }; push();
    (async () => {
        const full = await lc.question(q.slug);
        if (!asIs) {
            att.run = normRun(await lc.runSamples(full, run.lang, code), full); push();
            // samples only, or samples failed: a passing edit waits for the user's Submit like any other attempt
            if (att.run.ok && q.status !== 'accepted') q.status = 'verified';
            if (action !== 'submit' || !att.run.ok) return;
        }
        if (store.submitsToday() >= cfg.dailySubmitCap) throw new Error(`Daily cap of ${cfg.dailySubmitCap} submissions reached.`);
        run.cur = { qi, step: 'submit' }; att.submit = { pending: true }; push();
        await sleep(Math.max(0, cfg.submitGapMs - (Date.now() - lastSubmit)));
        lastSubmit = Date.now();
        att.submit = normSubmit(await lc.submit(full, run.lang, code));
        if (att.submit.ok) q.status = 'accepted';
    })().catch(e => { if (att.submit?.pending) delete att.submit; if (!ctl.signal.aborted) run.error = e.message; }).finally(() => {
        run.status = ctl.signal.aborted ? 'stopped' : run.error ? 'error' : 'done';
        run.cur = null; run.ended = Date.now(); ctl = null; push();
    });
}

// A question about one of the run's problems, answered by the run's engine with the work so far as context.
let chatting = false;
export async function say(cfg, qi, text) {
    const q = run?.questions[qi];
    if (!q?.statement) throw new Error('That question has not been opened yet.');
    if (chatting) throw new Error('Still answering the previous message.');
    chatting = true;
    q.chat ||= [];
    const history = q.chat.map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text }));
    q.chat.push({ role: 'user', text });
    const bubble = { role: 'claude', text: '', live: true };
    q.chat.push(bubble);
    const ci = q.chat.length - 1, code = q.attempts[q.attempts.length - 1]?.code;
    hooks.state(run);
    const msgs = [
        { role: 'system', content: `${P.system}\nYou are talking with the user about this problem. Answer what they ask, short and conversational. A hint is a nudge, not the full solution.` },
        { role: 'user', content: P.problem(q) },
        { role: 'assistant', content: `${q.steps.approach ? `My approach:\n${q.steps.approach.text}\n\n` : ''}${code ? `My code:\n\`\`\`\n${code}\n\`\`\`` : 'I have not written code yet.'}` },
        ...history, { role: 'user', content: text },
    ];
    try { await engineAsk(cfg, run.engine, msgs, t => { bubble.text += t; hooks.tok({ qi, chat: ci, text: t }); }, { max: 400, temp: 0.4, model: run.claudeModel }); }
    catch (e) { bubble.text += `\n(${e.message})`; }
    bubble.live = false; chatting = false;
    voice.speak(bubble.text.split(/(?<=[.!?])\s+/).slice(0, 4).join(' '));
    push();
}
