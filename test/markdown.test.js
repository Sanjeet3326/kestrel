const test = require('node:test');
const assert = require('node:assert');
const { render } = require('../src/shared/markdown');

test('escapes html and renders basics', () => {
  const h = render('**Lead** with <script>x</script>\n- one\n- `two`\n\n```python\nprint("<b>")\n```');
  assert.ok(!h.includes('<script>'));
  assert.match(h, /<strong>Lead<\/strong>/);
  assert.match(h, /<ul><li>one<\/li><li><code>two<\/code><\/li><\/ul>/);
  assert.match(h, /<pre class="code"><code data-lang="python">print\(&quot;&lt;b&gt;&quot;\)<\/code><\/pre>/);
});

test('mermaid blocks become placeholders and unterminated fences still render', () => {
  assert.match(render('```mermaid\ngraph TD; A-->B\n```'), /class="mermaid-src" data-src="graph TD; A--&gt;B"/);
  assert.match(render('```js\nconst a = 1'), /<pre class="code">/);
});
