#!/bin/bash
# One-time setup for Streaker on macOS. Safe to run again: it skips what is already there and never overwrites your files.
#   ./setup.sh             everything
#   ./setup.sh --no-local  skip Ollama and the local model (Claude engine only)
set -e
cd "$(dirname "$0")"
here="$(pwd)"
say_() { printf '\n== %s\n' "$1"; }

[ "$(uname)" = Darwin ] || { echo "Streaker needs macOS (it drives the browser with AppleScript and speaks with 'say')."; exit 1; }
command -v brew >/dev/null || { echo "Install Homebrew first: https://brew.sh"; exit 1; }

say_ "Node 22+"
command -v node >/dev/null || brew install node
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ] || { echo "Node 22 or newer is needed: brew upgrade node"; exit 1; }

if [ "$1" != "--no-local" ]; then
    say_ "Local model (Ollama + qwen2.5-coder:7b, about 4.7 GB)"
    command -v ollama >/dev/null || brew install ollama
    model="$(node -p 'JSON.parse(require("fs").readFileSync("config.example.json","utf8")).model')"
    if ! curl -s -m 2 http://127.0.0.1:11434/api/tags >/dev/null; then
        ollama serve >/dev/null 2>&1 & started=$!
        for i in $(seq 1 40); do curl -s -m 1 http://127.0.0.1:11434/api/tags >/dev/null && break; sleep 0.5; done
    fi
    ollama pull "$model"
    [ -n "$started" ] && kill "$started"
fi

say_ "Voice input (whisper.cpp + base English model, about 150 MB)"
command -v whisper-cli >/dev/null || brew install whisper-cpp
mkdir -p "$HOME/.streaker"
[ -f "$HOME/.streaker/ggml-base.en.bin" ] || curl -L --fail -o "$HOME/.streaker/ggml-base.en.bin" \
    https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin

say_ "Config"
[ -f config.json ] || cp config.example.json config.json

say_ "Codeforces workspace"
cfroot="$(node -e 'import("./src/config.js").then(m => console.log(m.load().cf.root))')"
mkdir -p "$cfroot/tools"
[ -f "$cfroot/CLAUDE.md" ] || { cp cf-kit/CLAUDE.md "$cfroot/CLAUDE.md"; echo "copied starter CLAUDE.md to $cfroot (edit the template and style to yours)"; }
[ -d "$cfroot/tools/cf-connector" ] || { cp -R cf-kit/cf-connector "$cfroot/tools/cf-connector"; chmod +x "$cfroot/tools/cf-connector/cfq"; }

say_ "The 'streaker' command"
chmod +x bin/streaker
ln -sf "$here/bin/streaker" "$(brew --prefix)/bin/streaker"

say_ "Claude Code"
command -v claude >/dev/null && echo "found" || echo "not found. For the Claude engine and Codeforces mode: npm install -g @anthropic-ai/claude-code, then run 'claude' once and log in."

printf '\nDone. Left for you (see README): sign in to the sites in Brave or Chrome, allow JavaScript from Apple Events,\nand put your Codeforces handle in config.json. Then: streaker start\n'
