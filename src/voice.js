// Speaks through macOS `say`, one sentence group at a time, in order. Same voice as the terminal voice kit.
import { spawn } from 'node:child_process';

let queue = [], cur = null, on = true, cfg = { name: 'Samantha', rate: 165 };
export const setup = v => { cfg = v; on = v.on; };
export const enabled = () => on;
export const set = v => { on = !!v; if (!on) stop(); };

// markdown -> something a voice can read: code is skipped, symbols dropped
export const clean = t => t
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`([^`]*)`/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '').replace(/[*_#|>•]/g, ' ').replace(/[—–]/g, ', ')
    .replace(/\s+/g, ' ').trim();

function next() {
    if (cur || !queue.length) return;
    cur = spawn('say', ['-v', cfg.name, '-r', String(cfg.rate), queue.shift()]);
    cur.on('close', () => { cur = null; next(); });
    cur.on('error', () => { cur = null; });
}

export function speak(text) {
    if (!on) return;
    const t = clean(text);
    if (!t) return;
    // a short silence after each sentence, so it does not rush
    queue.push(t.replace(/([.!?])\s+/g, '$1 [[slnc 350]] ').slice(0, 1800));
    next();
}

export function stop() { queue = []; cur?.kill(); }
