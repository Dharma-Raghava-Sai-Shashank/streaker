// One question-answering interface over both engines, used by the LeetCode pipeline and its chat.
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chat } from './ollama.js';
import * as claude from './claude.js';

// outside ~/Coding on purpose: the competitive-programming CLAUDE.md must not shape LeetCode answers
const lcDir = join(homedir(), '.streaker', 'lc');

export async function ask(cfg, engine, messages, onTok, opt = {}) {
    if (engine !== 'claude') return chat(cfg, messages, onTok, opt);
    mkdirSync(lcDir, { recursive: true });
    const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
    const turns = messages.filter(m => m.role !== 'system');
    // a stateless call: the earlier turns go in as a transcript, the last user turn is the actual ask
    const prompt = turns.length === 1 ? turns[0].content
        : `Conversation so far:\n\n${turns.slice(0, -1).map(m => `[${m.role === 'user' ? 'Me' : 'You'}]\n${m.content}`).join('\n\n')}\n\nNow answer this:\n\n${turns[turns.length - 1].content}`;
    const r = await claude.run({ prompt, cwd: lcDir, model: opt.model || cfg.claude.lcModel, tools: '', system: `${sys}\nAnswer directly with the content asked for, no preamble.`, signal: opt.signal }, { text: onTok });
    return r.text;
}
