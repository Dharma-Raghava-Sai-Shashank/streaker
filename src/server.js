// Local-only server: static UI, a small JSON API, and one SSE stream that carries run state + model tokens.
import http from 'node:http';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { readFileSync, writeFileSync, existsSync, openSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as lc from './lc.js';
import * as ollama from './ollama.js';
import * as store from './store.js';
import * as pipe from './pipeline.js';
import * as cfrun from './cfrun.js';
import * as cf from './cf.js';
import * as voice from './voice.js';
import { langs } from './prompts.js';
import { load } from './config.js';

const here = dirname(fileURLToPath(import.meta.url));
const cfg = load();
const files = { '/': ['index.html', 'text/html'], '/app.css': ['app.css', 'text/css'], '/app.js': ['app.js', 'text/javascript'] };
const origins = [`http://127.0.0.1:${cfg.port}`, `http://localhost:${cfg.port}`];
voice.setup(cfg.voice);

const subs = new Set();
const send = (type, data) => { const m = `data: ${JSON.stringify({ type, data })}\n\n`; for (const r of subs) r.write(m); };
// whichever kind of run started last is "the" run
let active = pipe;
const ev = mod => ({ state: run => { if (active === mod) send('state', run); }, tok: t => { if (active === mod) send('tok', t); } });
pipe.onEvents(ev(pipe)); cfrun.onEvents(ev(cfrun));
const current = () => active.current();
const busy = () => pipe.busy() || cfrun.busy();

const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const body = req => new Promise((res, rej) => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 4e5) req.destroy(); });
    req.on('end', () => { try { res(s ? JSON.parse(s) : {}); } catch (e) { rej(e); } });
});

// a run left as "running" on disk by a killed server is really an interrupted one
const live = ['picking', 'running'];
const settle = r => live.includes(r.status) && r.id !== current()?.id ? { ...r, status: 'stopped' } : r;

// the local model is only brought up when someone actually picks it
async function localUp(wait) {
    let o = await ollama.up(cfg);
    if (!o.up) {
        if (spawnSync('which', ['ollama']).status) throw new Error('Ollama is not installed. Run: brew install ollama');
        const fd = openSync(join(here, '..', '.state', 'ollama.log'), 'a');
        const p = spawn('ollama', ['serve'], { detached: true, stdio: ['ignore', fd, fd] });
        p.unref();
        const pf = join(here, '..', '.state', 'pids.json'), pids = existsSync(pf) ? JSON.parse(readFileSync(pf, 'utf8')) : {};
        writeFileSync(pf, JSON.stringify({ ...pids, ollama: p.pid }));
        for (let i = 0; i < 60 && !(o = await ollama.up(cfg)).up; i++) await new Promise(r => setTimeout(r, 250));
        if (!o.up) throw new Error('Ollama did not come up, see .state/ollama.log');
    }
    if (!o.hasModel) throw new Error(`Model ${cfg.model} is not pulled yet. Run: ollama pull ${cfg.model}`);
    // loading the weights takes a while; the Start button waits for it, a run does not need to
    const warm = fetch(`${cfg.ollama}/api/generate`, { method: 'POST', body: JSON.stringify({ model: cfg.model, keep_alive: '10m' }) }).catch(() => {});
    if (wait) await warm;
    return ollama.up(cfg);
}

// the recorded question: 16 kHz mono WAV from the page, transcribed locally by whisper.cpp
const sttModel = join(homedir(), '.streaker', 'ggml-base.en.bin');
function stt(req) {
    return new Promise((res, rej) => {
        const parts = []; let n = 0;
        req.on('data', c => { n += c.length; if (n > 30e6) req.destroy(); else parts.push(c); });
        req.on('end', () => {
            if (!existsSync(sttModel) || spawnSync('which', ['whisper-cli']).status) return rej(new Error('Speech recognition is not set up: brew install whisper-cpp, and put ggml-base.en.bin in ~/.streaker'));
            const f = join(tmpdir(), `streaker-${Date.now()}.wav`);
            writeFileSync(f, Buffer.concat(parts));
            execFile('whisper-cli', ['-m', sttModel, '-f', f, '-nt', '-np', '-l', 'en'], { timeout: 60000 }, (err, out) => {
                try { unlinkSync(f); } catch {}
                if (err) return rej(new Error(`Could not transcribe: ${err.message.slice(0, 160)}`));
                res({ text: out.replace(/\[[A-Z_ ]+\]|\([a-z ]+\)/g, ' ').replace(/\s+/g, ' ').trim() });
            });
        });
    });
}

// unload the model and, if Streaker started Ollama itself, stop that too; the server keeps running
async function localDown() {
    if (pipe.busy() && pipe.current()?.engine === 'local') throw new Error('A run is using the local model, stop the run first.');
    if ((await ollama.up(cfg)).up) spawnSync('ollama', ['stop', cfg.model]);
    const pf = join(here, '..', '.state', 'pids.json'), pids = existsSync(pf) ? JSON.parse(readFileSync(pf, 'utf8')) : {};
    if (pids.ollama) { try { process.kill(pids.ollama); } catch {} delete pids.ollama; writeFileSync(pf, JSON.stringify(pids)); await new Promise(r => setTimeout(r, 600)); }
    return ollama.up(cfg);
}

const routes = {
    'POST /api/local': async b => ({ ollama: b.on ? await localUp(true) : await localDown() }),
    'GET /api/state': async () => ({
        cfg: { model: cfg.model, lang: cfg.lang, mix: cfg.mix, engine: cfg.engine, source: cfg.source, claudeModels: { lc: cfg.claude.lcModel || 'sonnet', cf: cfg.claude.cfModel || 'opus' }, handle: cfg.cf.handle, maxRating: cfg.cf.maxRating },
        langs, ollama: await ollama.up(cfg), claude: !spawnSync('which', ['claude']).status, stt: existsSync(sttModel) && !spawnSync('which', ['whisper-cli']).status, voice: voice.enabled(), browser: lc.getBrowser(), busy: busy(), run: current(),
    }),
    'GET /api/lc': async () => { try { return { ok: true, ...(await lc.me()), browser: lc.getBrowser() }; } catch (e) { return { ok: false, error: e.message, browser: lc.getBrowser() }; } },
    'GET /api/runs': async () => store.list().map(settle),
    'GET /api/cf': async (_, url) => cf.summary(cfg, await cf.board(cfg, url.searchParams.has('force'))),
    'GET /api/cf/all': async () => ({ contests: cf.all(cfg, await cf.board(cfg)) }),
    'POST /api/browser': async b => { lc.setBrowser(b.browser); return { browser: lc.getBrowser() }; },
    'POST /api/engine': async b => (b.engine === 'local' ? { ollama: await localUp() } : { ok: true }),
    'POST /api/run': async b => {
        if (busy()) throw new Error('A run is already going.');
        const claudeModel = ['sonnet', 'opus'].includes(b.claudeModel) ? b.claudeModel : undefined;
        if (b.source === 'cf') { active = cfrun; return { id: await cfrun.start(cfg, { mode: b.mode, claudeModel, pick: b.pick ? { cid: +b.pick.cid, index: String(b.pick.index) } : null }) }; }
        const engine = b.engine === 'claude' ? 'claude' : 'local';
        if (engine === 'local') await localUp();
        active = pipe;
        return { id: pipe.start(cfg, { lang: b.lang || cfg.lang, mix: b.mix || cfg.mix, noSubmit: b.noSubmit, surge: b.surge, engine, claudeModel }) };
    },
    'POST /api/resume': async b => {
        if (busy()) throw new Error('A run is already going. Stop it first.');
        const r = store.load(String(b.id || ''));
        if (!r) throw new Error('No such run.');
        voice.stop();
        if (r.source === 'cf') { active = cfrun; return { id: cfrun.resume(cfg, r.id, ['sonnet', 'opus'].includes(b.claudeModel) ? b.claudeModel : undefined) }; }
        if (r.engine !== 'claude') await localUp();
        active = pipe;
        return { id: pipe.resume(cfg, r.id) };
    },
    'POST /api/code': async b => {
        const has = typeof b.code === 'string', code = String(b.code ?? '').replace(/\r\n/g, '\n');
        if (!current()) throw new Error('No run is open. Resume the run first.');
        if (active === cfrun) {
            // Codeforces: an edit is only a copy for submitting. run = samples on it, submit = send it, reset = drop it
            if (has && !code.trim()) throw new Error('The code is empty.');
            if (b.action === 'run') await cfrun.samples(cfg, has ? code : undefined);
            else if (b.action === 'submit') await cfrun.submit(cfg);
            else cfrun.draft(cfg, b.action === 'reset' ? null : code);
            return { ok: true };
        }
        if (!code.trim()) throw new Error('The code is empty.');
        pipe.manual(cfg, +b.qi || 0, code.trim(), ['run', 'submit'].includes(b.action) ? b.action : 'save');
        return { ok: true };
    },
    'POST /api/stop': async () => { pipe.stop(); cfrun.stop(); voice.stop(); return { ok: true }; },
    'POST /api/chat': async b => {
        const text = String(b.text || '').trim().slice(0, 4000);
        if (!text) throw new Error('Say something first.');
        voice.stop();
        if (active === cfrun) cfrun.say(cfg, text); else pipe.say(cfg, +b.qi || 0, text);
        return { ok: true };
    },
    'POST /api/voice': async b => { if (b.stop) voice.stop(); else voice.set(b.on); return { voice: voice.enabled() }; },
    'POST /api/cf/check': async () => ({ verdict: await cfrun.check(cfg) }),
    // no pid: skip the open problem. With a pid: mark any problem skipped (it is never the default again) or bring it back.
    'POST /api/cf/skip': async b => {
        const pid = String(b.pid || '');
        if (!pid) { cfrun.skip(); return { ok: true }; }
        if (!/^\d{1,6}[A-Za-z]\d?$/.test(pid)) throw new Error('That is not a problem id.');
        if (b.on === false) cf.unskip(pid);
        else if (active === cfrun && cfrun.current()?.questions[0]?.slug === pid && cfrun.current().questions[0].status !== 'accepted') cfrun.skip();
        else cf.skip(pid);
        return { ok: true };
    },
};

http.createServer(async (req, res) => {
    const url = new URL(req.url, origins[0]);
    try {
        if (req.method === 'GET' && files[url.pathname]) {
            const [f, type] = files[url.pathname];
            res.writeHead(200, { 'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store' });
            return res.end(readFileSync(join(here, '..', 'ui', f)));
        }
        if (req.method === 'GET' && url.pathname === '/api/events') {
            res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
            res.write(`data: ${JSON.stringify({ type: 'state', data: current() })}\n\n`);
            subs.add(res);
            return req.on('close', () => subs.delete(res));
        }
        // other sites must not be able to trigger runs or submissions through the user's browser
        if (req.method === 'POST' && !origins.includes(req.headers.origin)) return json(res, 403, { error: 'forbidden' });
        const m = url.pathname.match(/^\/api\/runs\/([\w-]+)$/);
        if (req.method === 'GET' && m) {
            const r = current()?.id === m[1] ? current() : store.load(m[1]);
            return r ? json(res, 200, settle(r)) : json(res, 404, { error: 'no such run' });
        }
        if (req.method === 'POST' && url.pathname === '/api/stt') return json(res, 200, await stt(req));
        const h = routes[`${req.method} ${url.pathname}`];
        if (!h) return json(res, 404, { error: 'not found' });
        json(res, 200, await h(req.method === 'POST' ? await body(req) : {}, url));
    } catch (e) {
        json(res, 400, { error: e.message });
    }
}).listen(cfg.port, '127.0.0.1', () => console.log(`streaker ui on ${origins[0]}`));

// streaker stop sends SIGTERM: stop talking and any run in flight before leaving
process.on('SIGTERM', () => { voice.stop(); pipe.stop(); cfrun.stop(); process.exit(0); });
