// LeetCode bridge: every request is a fetch() run inside a logged-in leetcode.com tab
// (Brave or Chrome, via AppleScript), so the session never leaves the browser.
import { execFile } from 'node:child_process';

const apps = { brave: 'Brave Browser', chrome: 'Google Chrome' };
let app = apps.brave;
export const setBrowser = b => { if (apps[b]) app = apps[b]; };
export const getBrowser = () => app;

const scpt = name => `on run argv
    set startJs to item 1 of argv
    set pollJs to item 2 of argv
    set r to ""
    tell application "${name}"
        set t to missing value
        repeat with w in windows
            repeat with x in tabs of w
                if URL of x starts with "https://leetcode.com/" then
                    set t to x
                    exit repeat
                end if
            end repeat
            if t is not missing value then exit repeat
        end repeat
        -- a tab the browser put to sleep never answers: swap it for a fresh one instead of hanging on it
        if t is not missing value then
            set ok to false
            try
                with timeout of 4 seconds
                    if (execute t javascript "1") is not missing value then set ok to true
                end timeout
            end try
            if not ok then
                try
                    close t
                end try
                set t to missing value
            end if
        end if
        if t is missing value then
            if (count windows) = 0 then make new window
            set w to front window
            set k to active tab index of w
            set t to make new tab at end of tabs of w with properties {URL:"https://leetcode.com/problemset/"}
            set active tab index of w to k
            repeat 60 times
                delay 0.5
                try
                    if (execute t javascript "document.readyState") is "complete" then exit repeat
                end try
            end repeat
        end if
        execute t javascript startJs
        repeat 300 times
            delay 0.2
            try
                set r to execute t javascript pollJs
            end try
            if r is not missing value and r is not "" then exit repeat
        end repeat
    end tell
    if r is missing value then return ""
    return r
end run`;

const sleep = ms => new Promise(r => setTimeout(r, ms));
let seq = 0;
// one request at a time: two osascripts poking the same tab just get in each other's way
let chain = Promise.resolve();

function raw(req) {
    const id = `r${Date.now()}_${seq++}`;
    const start = `(function(q){
        window.__stk = window.__stk || {};
        var csrf = (document.cookie.match(/csrftoken=([^;]+)/) || [])[1] || '';
        var h = { 'content-type': 'application/json', 'x-csrftoken': csrf };
        fetch(q.path, { method: q.method, headers: h, credentials: 'include', body: q.body })
            .then(function(r){ return r.text().then(function(t){ window.__stk[q.id] = JSON.stringify({ status: r.status, body: t }); }); })
            .catch(function(e){ window.__stk[q.id] = JSON.stringify({ status: 0, body: String(e) }); });
        return 'ok';
    })(${JSON.stringify({ ...req, id })})`;
    const poll = `(function(){ var v = (window.__stk || {})['${id}'] || ''; if (v) delete window.__stk['${id}']; return v; })()`;
    return new Promise((res, rej) => {
        execFile('osascript', ['-e', scpt(app), start, poll], { maxBuffer: 64 << 20 }, (err, out, serr) => {
            if (err) return rej(new Error(`browser bridge failed (${app}): ${(serr || err.message).trim()}`));
            if (!out.trim()) return rej(new Error(`no reply from the leetcode.com tab in ${app} within 60s`));
            res(JSON.parse(out));
        });
    });
}

async function call(path, method = 'GET', body) {
    const run = () => raw({ path, method, body: body === undefined ? undefined : JSON.stringify(body) });
    let r;
    // LeetCode answers 429 when the judge is hit too quickly; back off and try again
    for (let wait = 0; ; wait += 8000) {
        if (wait) await sleep(wait);
        const p = chain.then(run, run);
        chain = p.catch(() => {});
        r = await p;
        if (r.status !== 429 || wait >= 24000) break;
    }
    if (r.status < 200 || r.status >= 300) throw new Error(`LeetCode ${method} ${path} -> HTTP ${r.status}: ${r.body.slice(0, 200)}`);
    return JSON.parse(r.body);
}

async function gql(query, variables = {}) {
    const r = await call('/graphql/', 'POST', { query, variables });
    if (r.errors) throw new Error(`LeetCode graphql: ${JSON.stringify(r.errors).slice(0, 300)}`);
    return r.data;
}

export const me = async () => (await gql(`query { userStatus { isSignedIn username } }`)).userStatus;

export const daily = async () => (await gql(`query { activeDailyCodingChallengeQuestion {
    date question { titleSlug title difficulty questionFrontendId paidOnly: isPaidOnly status } } }`)).activeDailyCodingChallengeQuestion;

// unsolved, free questions of one difficulty (EASY | MEDIUM | HARD), random window of the list
export async function unsolved(difficulty, limit = 50) {
    const q = `query ($categorySlug: String, $limit: Int, $skip: Int, $filters: QuestionListFilterInput) {
        problemsetQuestionList: questionList(categorySlug: $categorySlug, limit: $limit, skip: $skip, filters: $filters) {
            total: totalNum
            questions: data { titleSlug title difficulty questionFrontendId paidOnly: isPaidOnly status acRate }
        } }`;
    const filters = { difficulty, status: 'NOT_STARTED' };
    const head = (await gql(q, { categorySlug: 'algorithms', limit: 1, skip: 0, filters })).problemsetQuestionList;
    const skip = Math.floor(Math.random() * Math.max(1, head.total - limit));
    const page = (await gql(q, { categorySlug: 'algorithms', limit, skip, filters })).problemsetQuestionList;
    return page.questions.filter(x => !x.paidOnly);
}

export const question = async slug => (await gql(`query ($titleSlug: String!) { question(titleSlug: $titleSlug) {
    questionId questionFrontendId title titleSlug difficulty content isPaidOnly
    exampleTestcaseList sampleTestCase metaData
    codeSnippets { langSlug code }
    topicTags { name } } }`, { titleSlug: slug })).question;

async function verdict(id) {
    for (let i = 0; i < 60; i++) {
        await sleep(1500);
        const r = await call(`/submissions/detail/${id}/check/`);
        if (r.state === 'SUCCESS') return r;
    }
    throw new Error('LeetCode judge did not answer within 90s');
}

// run against the sample inputs only, nothing is recorded on the account
export async function runSamples(q, lang, code) {
    const r = await call(`/problems/${q.titleSlug}/interpret_solution/`, 'POST', {
        lang, question_id: q.questionId, typed_code: code, data_input: q.exampleTestcaseList.join('\n'),
    });
    return verdict(r.interpret_id);
}

export async function submit(q, lang, code) {
    const r = await call(`/problems/${q.titleSlug}/submit/`, 'POST', { lang, question_id: q.questionId, typed_code: code });
    return { id: r.submission_id, ...(await verdict(r.submission_id)) };
}
