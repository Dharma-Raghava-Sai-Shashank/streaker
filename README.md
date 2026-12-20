# Streaker

A local practice companion for LeetCode and Codeforces. One command starts it, and it runs in your browser at
`http://127.0.0.1:4747`.

- **LeetCode**: picks today's daily plus unsolved questions (1 easy + 2 medium, or 1 medium + 1 hard), walks through
  each one step by step (problem, breakdown, examples, thinking, approach, code), runs the samples and submits.
  **Surge** goes straight to code, samples, submit.
- **Codeforces**: one problem per run from your last 300 Div. 2 / Div. 3 / Educational contests, oldest unfinished
  first (or any you pick), rated 2300 or below. Claude explains, you talk it through, it codes and stress-tests. You
  review, edit and press Submit.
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
- Language, question mix and Surge for LeetCode; Autopilot for Codeforces.
- LeetCode, normal mode: Streaker stops once the samples pass and you press Edit code or Submit. Surge submits by itself.
- LeetCode and Codeforces are kept apart: each side has its own start screen, runs and History. Codeforces is the default.

**Resume**: every run in History has a Resume button, and so does any old run you open. Codeforces continues the
same Claude conversation (if it has expired, Claude is caught up from the saved steps and chat). LeetCode keeps the
finished steps and works the unfinished or failed questions again.

**Edit, run, submit**: on the Verdict step press Edit code. The editor takes the whole page: Tab and Shift Tab indent,
Enter keeps the indent, brackets and quotes close themselves, Cmd / comments lines, Cmd Z undoes, and one button
removes every comment. On Codeforces the edit is only a copy for submitting, your `.cpp` file is never changed. Run
samples takes you back to the Verdict step, compiles that copy on your machine and runs the statement's samples; then
Submit sends exactly that copy and the verdict shows on the same page. On LeetCode an edit is kept as its own attempt
that you can run on the samples or submit.

**Pick any problem** (Codeforces): "Pick problem" lists every contest in your window with one tile per problem, green
for solved. Search by contest number, name or a problem id like `1822G2`. Clicking a problem opens it right away;
clicking one you already solved in Streaker opens that saved run with every step. Without a pick, Start takes the
oldest unfinished contest and its lowest unsolved problem.

**Skip** (Codeforces): "Skip it" on the start screen, or "Mark skipped" in the picker and then click any problems.
A skipped problem is never the default again and stays out of History. Click it again in that mode to bring it back.

**History**: a drawer that slides over the page, runs grouped by day. Click one to read all its steps again, or Resume
to carry on. A refresh keeps you on the same run and step.

Keys: **Space** opens the conversation, Space again records, Space again sends. **Esc** closes. **/** to type.
**← →** move between steps, **F** follows the live step.

## Codeforces mode

Claude runs as a real Claude Code session inside your CP folder (`cf.root`, default `~/Coding`) and follows the
`CLAUDE.md` there. `setup.sh` copies a starter `CLAUDE.md` and the `cf-connector` statement reader from `cf-kit/` if
you don't have them. Edit that `CLAUDE.md` to your own template and style; keep the `## Template` section with one
`cpp` code block, new solution files start from it.

Streaker creates `<Index>_<Name>.cpp` plus a CPH `.prob` file, so the
[CPH](https://github.com/agrawal-d/cph) extension in VS Code shows the samples.

Submitting is always your click, one submission per click: Submit on the page fills in the contest's own submit form
in your signed-in browser tab (you must be signed in to codeforces.com in that browser). CPH still works for the file.
Streaker never submits on its own, and the verdict is read from the public API. `cf.lang` in the config picks the
compiler when Codeforces has no C++ one remembered for you (default `G++20`).

## Config (`config.json`, yours, not in git)

| Key | Meaning |
|---|---|
| `engine`, `source` | Defaults: `local` or `claude`; `lc` or `cf` |
| `model`, `ctx` | Ollama model and context size (4096 keeps a 7B model on the GPU with 8 GB) |
| `claude.lcModel`, `claude.cfModel` | `sonnet` or `opus` |
| `lang`, `mix` | LeetCode language and mix (`e2m` or `mh`) |
| `maxRepairs`, `maxSubmits`, `maxSwaps`, `submitGapMs`, `dailySubmitCap` | LeetCode limits |
| `cf.handle`, `cf.categories`, `cf.maxRating`, `cf.contests`, `cf.root`, `cf.lang` | Codeforces picker, folder, compiler |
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
