// Every prompt the model sees lives here, so tone and style are tuned in one place.
export const langs = {
    cpp: ['C++', 'cpp'], java: ['Java', 'java'], python3: ['Python 3', 'py'], javascript: ['JavaScript', 'js'],
    typescript: ['TypeScript', 'ts'], golang: ['Go', 'go'], rust: ['Rust', 'rs'], kotlin: ['Kotlin', 'kt'],
    csharp: ['C#', 'cs'], swift: ['Swift', 'swift'],
};

export const system = `You are a strong competitive programmer explaining your work to a friend who is learning.
You write plainly and briefly. You never pad, never repeat the question back at length, and never apologise.
Plain text only: no markdown headings, no LaTeX, write maths like O(n log n) and 10^5. Short bullets with "- " are fine.`;

export const problem = q => `Problem: ${q.title} (${q.difficulty})

${q.statement.slice(0, 3800)}`;

// [step key, instruction, token budget]
export const stages = [
    ['brief', `Brief of this problem in your own words, at most 5 short lines: what is asked in 1 or 2 sentences, then
the constraints that matter and the time complexity they allow. No solution yet.`, 130],
    ['examples', `Walk through the first two examples, at most 4 short lines each: the input, then how the expected
output comes out. No algorithm yet.`, 220],
    ['thinking', `Compare the candidate solutions for this problem, at most 8 short lines: the brute force and whether
it is fast enough, the better idea and the pattern or data structure behind it, edge cases that could bite. Last line
starts "Going with:" and names the idea to use.`, 240],
    ['approach', `Final approach, at most 7 short lines: the key idea in one sentence, numbered steps (max 5), then time
and space complexity on the last line.`, 170],
];

// surge mode: no comments at all, the shortest correct code
const bare = lang => `${lang} only. Keep the starter's class and method signature exactly as given. No comments, no main function,
no input reading, no debug prints. Reply with exactly one fenced code block and nothing else.`;

const style = lang => `Style rules:
- ${lang} only. Keep the starter's class and method signature exactly as given, LeetCode calls it.
- Descriptive variable names, small logical blocks separated by blank lines.
- A short comment block at the top with the idea and the complexity.
- A few comments only where the reasoning is not obvious, explaining why. Never number them as steps and never
  comment a line that already says what it does (sorting, initialising, returning).
- No main function, no input reading, no debug prints.
Reply with exactly one fenced code block and nothing else.`;

export const code = (lang, snippet, surge) => `Write the full solution in ${langs[lang][0]} by completing this starter:

\`\`\`
${snippet}
\`\`\`

${(surge ? bare : style)(langs[lang][0])}`;

const clip = (s, n = 700) => { s = String(s ?? ''); return s.length > n ? `${s.slice(0, n)} ...` : s; };

// what went wrong, phrased for the model
export function failure(fb) {
    if (fb.error) return `${fb.msg}:\n${clip(fb.error, 900)}`;
    if (fb.why === 'samples') return `Wrong answer on the sample tests:\n` + fb.cases.filter(c => !c.ok).slice(0, 3)
        .map(c => `Input:\n${clip(c.input, 300)}\nYour output: ${clip(c.out, 200)}\nExpected: ${clip(c.exp, 200)}`).join('\n\n');
    if (/time limit/i.test(fb.msg)) return `Time Limit Exceeded on a large hidden test (${fb.passed}/${fb.total} passed). The algorithm is too slow, a faster one is needed.`;
    return `${fb.msg} on a hidden test (${fb.passed}/${fb.total} passed).\nInput:\n${clip(fb.lastInput, 400)}\nYour output: ${clip(fb.got, 200)}\nExpected: ${clip(fb.expected, 200)}`;
}

export const repair = (q, lang, snippet, prev, fb, surge) => [
    { role: 'system', content: system },
    { role: 'user', content: problem(q) },
    ...(q.steps.approach ? [{ role: 'assistant', content: `My approach:\n${q.steps.approach.text}` }] : []),
    { role: 'user', content: `This ${langs[lang][0]} solution was judged on LeetCode and failed.

\`\`\`
${prev}
\`\`\`

${failure(fb)}

Find the real cause. If the approach itself is wrong or too slow, change the approach, do not just patch the symptom.
Then write the complete corrected solution, starting from this starter signature:

\`\`\`
${snippet}
\`\`\`

${(surge ? bare : style)(langs[lang][0])}` },
];
