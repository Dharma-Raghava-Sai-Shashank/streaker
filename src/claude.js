// Claude engine: the Claude Code CLI in headless mode, one process per turn, streamed back as text + tool activity.
import { spawn } from 'node:child_process';

// opts: prompt, cwd, sessionId (resume), model, tools ('' = none), system, permissionMode, signal
// on:   text(t), tool({name, input}), toolDone()
export function run(opts, on = {}) {
    const args = ['-p', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', '--strict-mcp-config',
        // the voice-kit hooks would talk over Streaker's own voice
        '--settings', '{"disableAllHooks":true}'];
    if (opts.model) args.push('--model', opts.model);
    if (opts.sessionId) args.push('--resume', opts.sessionId);
    if (opts.tools !== undefined) args.push('--tools', opts.tools);
    if (opts.system) args.push('--system-prompt', opts.system);
    if (opts.permissionMode) args.push('--permission-mode', opts.permissionMode);

    return new Promise((res, rej) => {
        const p = spawn('claude', args, { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
        let buf = '', err = '', out = '', wrote = false, done = null;
        opts.signal?.addEventListener('abort', () => p.kill(), { once: true });
        p.stdin.end(opts.prompt);
        p.stderr.on('data', d => { err += d; });
        p.stdout.on('data', d => {
            buf += d;
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, i); buf = buf.slice(i + 1);
                if (!line.trim()) continue;
                let j; try { j = JSON.parse(line); } catch { continue; }
                if (j.parent_tool_use_id) continue;                   // subagent chatter
                const e = j.event;
                if (j.type === 'stream_event' && e.type === 'content_block_start' && e.content_block.type === 'text' && wrote) { out += '\n\n'; on.text?.('\n\n'); }
                else if (j.type === 'stream_event' && e.type === 'content_block_delta' && e.delta.type === 'text_delta') { wrote = true; out += e.delta.text; on.text?.(e.delta.text); }
                else if (j.type === 'assistant') for (const b of j.message.content) { if (b.type === 'tool_use') on.tool?.({ name: b.name, input: b.input || {} }); }
                else if (j.type === 'user') on.toolDone?.();
                else if (j.type === 'result') done = j;
            }
        });
        p.on('error', e => rej(new Error(`Could not start the Claude CLI: ${e.message}`)));
        p.on('close', code => {
            if (opts.signal?.aborted) return rej(new Error('stopped'));
            if (!done) return rej(new Error(`Claude CLI exited (${code}): ${err.trim().slice(0, 300) || 'no result'}`));
            if (done.is_error) return rej(new Error(`Claude: ${String(done.result || err.trim() || done.subtype).slice(0, 300)}`));
            res({ text: out || done.result || '', sessionId: done.session_id, cost: done.total_cost_usd || 0 });
        });
    });
}
