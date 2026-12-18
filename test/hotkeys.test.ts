import { test } from 'vitest';
import assert from 'node:assert';
import * as H from '../src/shared/hotkeys';
test('defaults are valid and unique', () => {
  assert.deepStrictEqual(H.validate(H.DEFAULTS), {});
});

test('captures key events into accelerators', () => {
  assert.strictEqual(H.fromKeyEvent({ code: 'KeyG', ctrlKey: true }, false), 'CommandOrControl+G');
  assert.strictEqual(H.fromKeyEvent({ code: 'KeyG', metaKey: true, shiftKey: true }, true), 'CommandOrControl+Shift+G');
  assert.strictEqual(H.fromKeyEvent({ code: 'ArrowDown', altKey: true }, false), 'Alt+Down');
  assert.strictEqual(H.fromKeyEvent({ code: 'F9' }, false), 'F9');
  assert.strictEqual(H.fromKeyEvent({ code: 'Period', ctrlKey: true, altKey: true }, false), 'CommandOrControl+Alt+.');
  assert.strictEqual(H.fromKeyEvent({ code: 'ShiftLeft', shiftKey: true }, false), null); // modifier alone
});

test('validation catches unsafe and duplicate shortcuts', () => {
  const e = H.validate({ answer: 'G', screenshot: 'Shift+K', end: 'CommandOrControl+G', compact: 'F8', next: 'Ctrl+Shift+G+H' });
  assert.match(e.answer, /Ctrl/);
  assert.match(e.screenshot, /Shift alone/);
  assert.strictEqual(e.end, undefined);
  assert.strictEqual(e.compact, undefined); // function keys are fine alone
  assert.match(e.next, /one key/);
  assert.match(H.validate({ answer: 'CmdOrCtrl+G', end: 'Shift+CommandOrControl+g'.replace('Shift+', '') }).end, /Same as "Answer now"/);
});

test('formats for each platform; resolve keeps new defaults', () => {
  assert.strictEqual(H.format('CommandOrControl+Shift+Up', true), '⌘⇧↑');
  assert.strictEqual(H.format('CommandOrControl+Shift+Up', false), 'Ctrl+Shift+↑');
  const r = H.resolve({ answer: 'Alt+A', bogus: 'X' });
  assert.strictEqual(r.answer, 'Alt+A');
  assert.strictEqual(r.end, H.DEFAULTS.end);
  assert.ok(!('bogus' in r));
});

test('hide / show Kestrel is always on and has a valid default', () => {
  assert.ok(H.ALWAYS_ON.includes('toggle-app'));
  assert.strictEqual(H.DEFAULTS['toggle-app'], 'CommandOrControl+Shift+H');
  assert.strictEqual(H.resolve({})['toggle-app'], 'CommandOrControl+Shift+H'); // older saved settings pick it up
});
