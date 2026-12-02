// The participant page and the admin page are separate: participants never receive the admin screens.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const read = (f) => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');
const imports = (src) => [...src.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);

test('the participant page loads only participant code', () => {
  assert.match(read('index.html'), /src="js\/main\.js"/);
  assert.doesNotMatch(read('index.html'), /admin/i);
  assert.deepEqual(imports(read('js/main.js')).sort(), ['./bind.js', './participant.js']);
  for (const f of ['js/main.js', 'js/participant.js', 'js/bind.js', 'js/api.js', 'js/util.js']) {
    assert.doesNotMatch(read(f).replace(/location\.replace\(new URL\('admin\/'[^\n]*\n/, ''), /admin\.js|admin-main|\/api\/admin/, f);
  }
});

test('the landing page for participants has no admin button or link', () => {
  const landing = read('js/main.js').match(/function landing\(\) \{[^]*?\n\}/)[0];
  assert.doesNotMatch(landing, /href=|<button|<a |Admin login|#\/admin/i);
});

test('the admin page is its own page at /admin/', () => {
  assert.ok(existsSync(new URL('../public/admin/index.html', import.meta.url)));
  const html = read('admin/index.html');
  assert.match(html, /src="\.\.\/js\/admin-main\.js"/);
  assert.match(html, /href="\.\.\/css\/app\.css"/);
  assert.deepEqual(imports(read('js/admin-main.js')).sort(), ['./admin.js', './bind.js']);
});

test('old admin links (#/admin...) on the main page are sent to the admin page', () => {
  assert.match(read('js/main.js'), /parts\[0\] === 'admin'[^\n]*location\.replace\(new URL\('admin\/' \+ location\.hash/);
});

test("the admin page still gives participants the main-page invitation link", () => {
  const line = read('js/admin.js').split('\n').find((l) => l.startsWith('const inviteUrl ='));
  const fn = new Function('location', 'e', 'return ' + line.slice(line.indexOf('=>') + 2).trim().replace(/;$/, ''));
  const link = (path) => fn({ origin: 'https://x.dev', pathname: path }, { code: 'abc-1234' });
  assert.equal(link('/admin/'), 'https://x.dev/#/join/abc-1234');
  assert.equal(link('/admin'), 'https://x.dev/#/join/abc-1234');
  assert.equal(link('/admin/index.html'), 'https://x.dev/#/join/abc-1234');
  assert.equal(link('/'), 'https://x.dev/#/join/abc-1234');
  assert.equal(link('/sub/admin/'), 'https://x.dev/sub/#/join/abc-1234');
});
