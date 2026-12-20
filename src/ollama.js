// Thin client for the local Ollama server.
export async function up(cfg) {
    try {
        const r = await fetch(`${cfg.ollama}/api/tags`, { signal: AbortSignal.timeout(1500) });
        const j = await r.json();
        // loaded = sitting in memory right now, which is what makes an 8 GB machine crawl
        const ps = await (await fetch(`${cfg.ollama}/api/ps`, { signal: AbortSignal.timeout(1500) })).json().catch(() => ({ models: [] }));
        return { up: true, hasModel: j.models.some(m => m.name === cfg.model || m.name === `${cfg.model}:latest`), loaded: ps.models.some(m => m.name === cfg.model) };
    } catch {
        return { up: false, hasModel: false, loaded: false };
    }
}

// streams a chat reply, calling onTok for each piece; resolves with the whole text
export async function chat(cfg, messages, onTok, { signal, max = 600, temp = 0.3 } = {}) {
    const r = await fetch(`${cfg.ollama}/api/chat`, {
        method: 'POST',
        signal,
        body: JSON.stringify({
            model: cfg.model, messages, stream: true, keep_alive: '10m',
            options: { temperature: temp, num_predict: max, num_ctx: cfg.ctx },
        }),
    });
    if (!r.ok) throw new Error(`Ollama ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const dec = new TextDecoder();
    let buf = '', out = '';
    for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line) continue;
            const j = JSON.parse(line);
            if (j.error) throw new Error(`Ollama: ${j.error}`);
            const t = j.message?.content || '';
            if (t) { out += t; onTok(t); }
        }
    }
    return out;
}
