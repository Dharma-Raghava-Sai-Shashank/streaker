// config.json is personal (handle, folders) and stays out of git; the first start makes it from the example.
import { readFileSync, existsSync, copyFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export function load() {
    const f = join(root, 'config.json');
    if (!existsSync(f)) copyFileSync(join(root, 'config.example.json'), f);
    const cfg = JSON.parse(readFileSync(f, 'utf8'));
    cfg.cf.root = cfg.cf.root.replace(/^~(?=\/|$)/, homedir());
    return cfg;
}
