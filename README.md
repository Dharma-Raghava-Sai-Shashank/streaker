# Streaker

A local practice companion for LeetCode and Codeforces. One command starts it, and it runs in your browser at
`http://127.0.0.1:4747`.

- **LeetCode**: picks today's daily plus unsolved questions (1 easy + 2 medium, or 1 medium + 1 hard), walks through
  each one step by step (problem, breakdown, examples, thinking, approach, code), runs the samples and submits.
  **Surge** goes straight to code, samples, submit.
- **Codeforces**: one problem per run from your last 300 Div. 2 / Div. 3 / Educational contests, oldest unfinished
  first, rated 2300 or below. Claude explains, you talk it through, it codes and stress-tests. You submit yourself.
- **Two engines**: a local model (Ollama, free, offline) or Claude (your Claude Code login, Sonnet or Opus).
  Codeforces always uses Claude.
- **Talk to it**: press Space to ask by voice, replies are read aloud.

## Prerequisites

| You need | Why |
|---|---|
| A Mac (Apple Silicon, 8 GB or more) | It drives the browser with AppleScript and speaks with `say` |
| [Homebrew](https://brew.sh) | Installs everything else |
| Brave or Chrome, signed in to leetcode.com (and codeforces.com) | Streaker works through your own logged-in tab |
| [Claude Code](https://claude.com/claude-code), logged in | Only for the Claude engine and Codeforces mode |

Everything else (Node 22, Ollama, the model, whisper) is installed by `setup.sh`.

## Setup

**1. Clone and run setup** (about 5 GB of downloads; add `--no-local` to skip the local model)

    git clone https://github.com/Dharma-Raghava-Sai-Shashank/streaker.git
    cd streaker
    ./setup.sh

**2. Let Streaker talk to your browser.** In Brave or Chrome: menu bar > View > Developer > **Allow JavaScript from
Apple Events**. Sign in to leetcode.com in that browser.

**3. (Codeforces only) Set your handle.** In `config.json`, set `"cf": { "handle": "your_handle" }`.

**4. Start**

    streaker start

The first time, macOS asks to let your terminal control the browser, and the page asks for the microphone. Allow both.

### Setting up with Claude Code

Open Claude Code in the cloned folder and say: *"Set up Streaker by following the README."* The steps for it:

1. Run `./setup.sh` (or `./setup.sh --no-local` if the person only wants the Claude engine). It is safe to re-run.
2. Check: `streaker status` runs, `config.json` exists, `~/.streaker/ggml-base.en.bin` exists, `which claude` works.
3. Ask the person for their Codeforces handle and write it to `cf.handle` in `config.json` (skip if LeetCode only).
4. Tell the person to do the two things only they can do: sign in to leetcode.com / codeforces.com in Brave or
   Chrome, and turn on View > Developer > Allow JavaScript from Apple Events.
5. Run `streaker start` and confirm `curl -s http://127.0.0.1:4747/api/state` answers.

## Using it

    streaker start [brave|chrome] [--local]   start and open the UI (--local also loads the local model now)
    streaker stop                             stop everything Streaker started
    streaker status

In the header:

- **LeetCode | Codeforces** picks the source.
- **Local | Claude** picks the engine. On Local, the **Start model / Stop model** button loads or unloads the local
  model without stopping Streaker. On Claude, pick **Sonnet** or **Opus** (remembered per source).
- Language, question mix, Surge and Dry run (no submit) for LeetCode; Autopilot for Codeforces.

Keys: **Space** opens the conversation, Space again records, Space again sends. **Esc** closes. **/** to type.
**← →** move between steps, **F** follows the live step.

## Codeforces mode

Claude runs as a real Claude Code session inside your CP folder (`cf.root`, default `~/Coding`) and follows the
`CLAUDE.md` there. `setup.sh` copies a starter `CLAUDE.md` and the `cf-connector` statement reader from `cf-kit/` if
you don't have them. Edit that `CLAUDE.md` to your own template and style; keep the `## Template` section with one
`cpp` code block, new solution files start from it.

Streaker creates `<Index>_<Name>.cpp` plus a CPH `.prob` file, so the
[CPH](https://github.com/agrawal-d/cph) extension in VS Code shows the samples. Submit with CPH; Streaker reads the
verdict from the public API. It never submits to Codeforces itself.

## Config (`config.json`, yours, not in git)

| Key | Meaning |
|---|---|
| `engine`, `source` | Defaults: `local` or `claude`; `lc` or `cf` |
| `model`, `ctx` | Ollama model and context size (4096 keeps a 7B model on the GPU with 8 GB) |
| `claude.lcModel`, `claude.cfModel` | `sonnet` or `opus` |
| `lang`, `mix` | LeetCode language and mix (`e2m` or `mh`) |
| `maxRepairs`, `maxSubmits`, `maxSwaps`, `submitGapMs`, `dailySubmitCap` | LeetCode limits |
| `cf.handle`, `cf.categories`, `cf.maxRating`, `cf.contests`, `cf.root` | Codeforces picker and folder |
| `voice` | Read-aloud on/off, macOS voice name, rate |

## How it works

- No npm dependencies: Node's built-in HTTP server, plain JS and CSS in `ui/`.
- LeetCode: `src/lc.js` runs `fetch()` inside your leetcode.com tab through AppleScript, so your session never leaves
  the browser. These are unofficial endpoints and can change.
- Codeforces: public API for contests, ratings and your solved set (`src/cf.js`); the statement is read from a
  background tab.
- Claude: the `claude` CLI in headless mode (`src/claude.js`). It uses your plan's usage.
- Voice: `say` for speaking, whisper.cpp for listening, both on your machine.
- Every run is saved under `runs/<date>_<time>/` with each step, attempt, verdict and the conversation.

## Limits

- The 7B local model solves easies reliably, mediums sometimes, hards rarely.
- A Codeforces problem on Claude is a long session and uses real plan usage.
- Automated submitting is against LeetCode's terms of service, so using it is at your own account's risk. It is for
  practice questions only; do not use it in contests.
- Tested in Brave. Chrome uses the same path but is less tested.
