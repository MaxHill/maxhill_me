import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const directory = dirname(fileURLToPath(import.meta.url));
const root = resolve(directory, '../..');
const require = createRequire(import.meta.url);
const binary = join(dirname(require.resolve('oxlint/package.json')), 'bin/oxlint');
const temporary = mkdtempSync(join(tmpdir(), 'prefer-web-controls-'));
const config = join(temporary, 'oxlint.config.json');
writeFileSync(config, JSON.stringify({
  jsPlugins: [{ name: 'maxhill', specifier: join(directory, 'max-len-plugin.js') }],
  rules: { 'maxhill/prefer-web-controls': 'error' },
}));

let fixtureNumber = 0;
function lint(source, configuration = config, extra = []) {
  const filename = join(temporary, `fixture-${fixtureNumber++}.tsx`);
  writeFileSync(filename, source);
  const result = spawnSync(process.execPath, [binary, '--config', configuration,
    '--disable-nested-config', '--no-ignore', '--format', 'json',
    '-A', 'no-unused-expressions', '-A', 'no-unused-vars', ...extra, filename],
  { cwd: root, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.ok(result.status === 0 || result.status === 1, result.stderr || result.stdout);
  const output = JSON.parse(result.stdout);
  const diagnostics = output.diagnostics.filter((diagnostic) =>
    diagnostic.code?.includes('prefer-web-controls'));
  assert.equal(output.diagnostics.length, diagnostics.length,
    `Unexpected diagnostics: ${result.stdout}\n${result.stderr}`);
  return { diagnostics, filename, status: result.status };
}

function messages(source) {
  return lint(source).diagnostics.map((diagnostic) => diagnostic.message);
}

try {
  for (const type of ['text', 'search', 'tel', 'url', 'email', 'password']) {
    const reports = messages('html`<input type="' + type + '">`');
    assert.equal(reports.length, 1, type);
    assert.match(reports[0], /Use m-input/u);
  }
  for (const type of ['checkbox', 'button', 'submit', 'reset', 'file', 'hidden',
    'color', 'date', 'datetime-local', 'month', 'number', 'range', 'time', 'week', 'image']) {
    assert.deepEqual(messages('html`<input type="' + type + '">`'), [], type);
  }
  for (const source of [
    'html`<input type="radio" name="delivery" value="express">`',
    'lit.html`<input .type="radio">`',
    'const view = `<INPUT TYPE="RADIO">`;',
    'element.innerHTML = \'<input type="radio">\';',
    'element.insertAdjacentHTML("beforeend", `<input type="radio">`);',
    'const view = <input type="radio" />;',
  ]) {
    const reports = messages(source);
    assert.equal(reports.length, 1, source);
    assert.match(reports[0], /labeled m-listbox variant="simple" mode="single-select"/u);
    assert.match(reports[0], /m-option for the whole radio group/u);
    assert.doesNotMatch(reports[0], /m-input|m-combobox/u);
  }
  assert.match(messages('html`<input>`')[0], /Use m-input/u);
  for (const markup of ['<input type=${kind}>', '<input type="${kind}">',
    '<input .type=${kind}>', '<input ?type=${kind}>', '<input type="unknown">',
    '<input ${attributes}>', '<input type="text" ${attributes}>']) {
    assert.match(messages('html`' + markup + '`')[0], /Review native input type/u, markup);
  }
  assert.match(messages('html`<INPUT TYPE="EMAIL">`')[0], /Use m-input/u);
  assert.match(messages('html`<input .type="search">`')[0], /Use m-input/u);
  assert.match(messages('html`<textarea></textarea>`')[0], /Use m-textarea/u);
  assert.match(messages('html`<pre><code><input></code></pre>`')[0], /Use m-input/u);
  assert.match(messages('html`<select><option>One</option></select>`')[0],
    /m-listbox or m-combobox with m-option/u);
  assert.deepEqual(messages('html`<button>Save</button>`'), []);

  const nested = 'html`<section>${ready ? html`<input @input=${save}>` : ' +
    'html`<textarea .value=${value}></textarea>`}</section>`';
  assert.equal(messages(nested).length, 2);
  const multiline = 'html`\n  <input\n    .value=${value}\n    @input=${onInput}\n' +
    '    ?disabled=${disabled}\n    type="search"\n  >\n  <select></select>\n`';
  const locations = lint(multiline).diagnostics.map((diagnostic) => diagnostic.labels[0].span);
  assert.deepEqual(locations.map((span) => [span.line, span.column]), [[2, 3], [8, 3]]);
  assert.deepEqual(locations.map((span) => span.length), [6, 7]);
  assert.equal(messages('lit.html`<input .value=${value}>`').length, 1);
  assert.equal(messages('const view = `<textarea></textarea>`;').length, 1);
  assert.equal(messages('element.innerHTML = `<textarea>${value}</textarea>`;').length, 1);
  assert.equal(messages('element.innerHTML = "<select></select>";').length, 1);
  assert.equal(messages('element["innerHTML"] = "<input>";').length, 1);
  assert.equal(messages('element.insertAdjacentHTML("beforeend", "<input>");')
    .length, 1);
  assert.equal(messages('element.insertAdjacentHTML("beforeend", `<select></select>`);')
    .length, 1);
  const escaped = String.raw`element.innerHTML = "\n<div title=\"<input>\"></div><input>";`;
  const escapedReport = lint(escaped).diagnostics;
  assert.equal(escapedReport.length, 1);
  assert.equal(escapedReport[0].labels[0].span.column, escaped.lastIndexOf('<input>') + 1);
  const unicode = String.raw`html\`<div>\u{1f600}</div><inpu\u0074>\``.replaceAll('\\`', '`');
  const unicodeReport = lint(unicode).diagnostics[0].labels[0].span;
  assert.equal(unicodeReport.column, unicode.indexOf('<inpu') + 1);
  assert.equal(unicodeReport.length, String.raw`<inpu\u0074`.length);
  const afterExpression = 'html`<div>${someLongExpression}</div>\n <textarea></textarea>`';
  assert.equal(lint(afterExpression).diagnostics[0].labels[0].span.line, 2);
  const multilineExpression = 'html`<div>${\n  value\n}</div><input>`';
  const expressionSpan = lint(multilineExpression).diagnostics[0].labels[0].span;
  assert.deepEqual([expressionSpan.line, expressionSpan.column], [3, 8]);
  assert.equal(messages('html`<input .value=${"<select>"} @input=${() => value}>`').length, 1);

  assert.match(messages('document.createElement("select");')[0], /m-listbox/u);
  assert.match(messages('document.createElement("textarea");')[0], /m-textarea/u);
  assert.deepEqual(messages('document.createElement("button");'), []);
  assert.match(messages('document.createElement("input");')[0], /Review native input type/u);
  assert.deepEqual(messages('other.createElement("select");'), []);
  assert.equal(messages('const view = <input type="email" />;').length, 1);
  assert.match(messages('const view = <input type={kind} />;')[0], /Review/u);
  assert.match(messages('const view = <input type="text" {...attributes} />;')[0], /Review/u);
  assert.match(messages('const view = <input type="radio" {...attributes} />;')[0],
    /Review native input type.*radio groups.*mode="single-select"/u);
  assert.equal(messages('const view = <textarea />;').length, 1);

  const negative = [
    '// html`<input>`\n/* <button>Example</button> */',
    'const text = "<input>";',
    'const prose = `Use <select> to choose a value.`;',
    'const styles = css`button::after { content: "<input>"; }`;',
    'html`<!-- <input><button> --> <div title="<select>"></div>`;',
    'html`<style>button::after { content: "<input>"; }</style>`;',
    'html`<script>const example = "<select>";</script>`;',
    'html`<pre><code>&lt;input&gt;</code></pre>`;',
    'html`<code>&lt;input&gt;</code>`;',
    'html`<m-input .value=${value} @input=${onInput} ?disabled=${disabled}></m-input>`;',
    'html`<m-button>Save</m-button><m-textarea></m-textarea>`;',
    'html`<m-listbox><m-option>One</m-option></m-listbox><m-combobox></m-combobox>`;',
    'html`<m-listbox variant="simple" mode="single-select" name="delivery" ' +
      'label="Delivery" required><m-option value="express">Express</m-option></m-listbox>`;',
    'html`<button type="submit" @click=${save} ?disabled=${disabled}>Save</button>`;',
    'const nativeButton = `<button>Save</button>`;',
    'element.innerHTML = "<button>Save</button>";',
    'element.insertAdjacentHTML("beforeend", "<button>Save</button>");',
    'document.createElement("button");',
    'const buttonView = <button type="submit">Save</button>;',
    'document.createElement("m-input");',
    'const view = <MInput />;',
  ].join('\n');
  assert.deepEqual(messages(negative), []);

  // These invoke the installed CLI with the real configs, not a mock rule context.
  for (const app of ['admin', 'golf', 'projects', 'streaks', 'shared']) {
    assert.equal(lint('html`<input><input type="radio">`;',
      join(root, 'apps', app, 'oxlint.config.ts')).diagnostics.length, 2, app);
    assert.deepEqual(lint('html`<button>Save</button>`;',
      join(root, 'apps', app, 'oxlint.config.ts')).diagnostics, [], app);
  }
  for (const relative of ['packages/components', 'apps/auth', 'apps/site']) {
    assert.deepEqual(lint('html`<input><input type="radio">`;',
      join(root, relative, 'oxlint.config.ts')).diagnostics, [], relative);
  }
  assert.deepEqual(lint('html`<input>`;', join(directory, 'index.js')).diagnostics, []);
  assert.deepEqual(lint('html`<input>`;', join(root, 'oxlint.config.ts')).diagnostics, []);
  const original = 'html`<select></select><input><input type="radio">`;';
  const fixed = lint(original, config, ['--fix']);
  assert.equal(fixed.status, 1);
  assert.equal(fixed.diagnostics.length, 3);
  assert.equal(readFileSync(fixed.filename, 'utf8'), original);
  console.log('prefer-web-controls CLI tests ok');
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
