(() => {
    const s = document.querySelector('.problem-statement');
    if (!s) return '';
    const c = s.cloneNode(true);
    c.querySelectorAll('.MathJax, .MathJax_Preview, .MathJax_Display, .mjx-chtml').forEach(e => e.remove());
    c.querySelectorAll('script[type^="math/tex"]').forEach(e => e.replaceWith('$' + e.textContent + '$'));
    c.querySelectorAll('.section-title, .title').forEach(e => { e.before('\n\n## '); e.after('\n'); });
    c.querySelectorAll('.header > div').forEach(e => e.after('\n'));
    c.querySelectorAll('.property-title').forEach(e => e.after(': '));
    c.querySelectorAll('.input-output-copier').forEach(e => e.remove());
    c.querySelectorAll('p, li, .test-example-line, br').forEach(e => e.after('\n'));
    c.querySelectorAll('li').forEach(e => e.before('- '));
    c.querySelectorAll('pre').forEach(e => { e.before('\n```\n'); e.after('\n```\n'); });
    return c.textContent.replace(/\$\$\$/g, '$').replace(/\n{3,}/g, '\n\n');
})();
