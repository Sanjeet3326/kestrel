/* Hotkey definitions, validation, display formatting and key-capture helpers. UMD (main, renderer, tests). */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.Hotkeys = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // All hotkeys are registered only while a session is live, so they never steal keys from other apps otherwise.
  const ACTIONS = [
    { id: 'answer', label: 'Answer now', def: 'CommandOrControl+G' },
    { id: 'screenshot', label: 'Analyze screen', def: 'CommandOrControl+K' },
    { id: 'toggle-visibility', label: 'Hide / show answers', def: 'CommandOrControl+E' },
    { id: 'stop-answer', label: 'Stop the current answer', def: 'CommandOrControl+Shift+X' },
    { id: 'scroll-down', label: 'Scroll answer down', def: 'CommandOrControl+Shift+Down' },
    { id: 'scroll-up', label: 'Scroll answer up', def: 'CommandOrControl+Shift+Up' },
    { id: 'prev', label: 'Previous answer', def: 'CommandOrControl+Shift+Left' },
    { id: 'next', label: 'Next answer', def: 'CommandOrControl+Shift+Right' },
    { id: 'arrange', label: 'Move / resize the answer panel', def: 'CommandOrControl+Shift+M' },
    { id: 'compact', label: 'Compact mode on / off', def: 'CommandOrControl+Shift+D' },
    { id: 'end', label: 'End session', def: 'CommandOrControl+Shift+Q' },
  ];
  const DEFAULTS = Object.fromEntries(ACTIONS.map((a) => [a.id, a.def]));
  const MODIFIERS = ['CommandOrControl', 'Command', 'Control', 'Super', 'Alt', 'Shift'];

  /** Merge saved hotkeys over the defaults (new actions get their default). */
  function resolve(saved) {
    const out = { ...DEFAULTS };
    for (const [k, v] of Object.entries(saved || {})) if (k in DEFAULTS && typeof v === 'string') out[k] = v;
    return out;
  }

  function parts(accel) { return String(accel || '').split('+').filter(Boolean); }

  /** Canonical form so "Shift+CmdOrCtrl+g" and "CommandOrControl+Shift+G" compare equal. */
  function normalize(accel) {
    const p = parts(accel).map((x) => (x === 'CmdOrCtrl' ? 'CommandOrControl' : x === 'Cmd' ? 'Command' : x === 'Ctrl' ? 'Control' : x));
    const mods = MODIFIERS.filter((m) => p.includes(m));
    const key = p.filter((x) => !MODIFIERS.includes(x)).map((k) => (k.length === 1 ? k.toUpperCase() : k));
    return [...mods, ...key].join('+');
  }

  /** @returns {Object<string,string>} action id -> problem, for every invalid entry */
  function validate(map) {
    const errors = {};
    const seen = new Map();
    for (const [id, accel] of Object.entries(map)) {
      const n = normalize(accel);
      const p = parts(n);
      const keys = p.filter((x) => !MODIFIERS.includes(x));
      const mods = p.filter((x) => MODIFIERS.includes(x));
      if (!n) { errors[id] = 'Set a shortcut'; continue; }
      if (keys.length !== 1) { errors[id] = 'Use one key plus modifiers'; continue; }
      const isFn = /^F([1-9]|1[0-9]|2[0-4])$/.test(keys[0]);
      if (!mods.length && !isFn) { errors[id] = 'Add Ctrl/⌘, Alt or Shift so normal typing is not affected'; continue; }
      if (mods.length === 1 && mods[0] === 'Shift' && !isFn) { errors[id] = 'Shift alone would block capital letters; add Ctrl/⌘ or Alt'; continue; }
      if (seen.has(n)) { errors[id] = `Same as "${label(seen.get(n))}"`; continue; }
      seen.set(n, id);
    }
    return errors;
  }

  const label = (id) => (ACTIONS.find((a) => a.id === id) || { label: id }).label;

  const KEY_SYMBOLS = { Up: '↑', Down: '↓', Left: '←', Right: '→', Return: '⏎', Enter: '⏎', Space: 'Space', Escape: 'Esc', Esc: 'Esc' };

  /** Human label: mac "⌘⇧G", others "Ctrl+Shift+G". */
  function format(accel, isMac) {
    const p = parts(normalize(accel));
    if (isMac) {
      const sym = { CommandOrControl: '⌘', Command: '⌘', Control: '⌃', Alt: '⌥', Shift: '⇧', Super: '⌘' };
      return p.map((x) => sym[x] || KEY_SYMBOLS[x] || x).join('');
    }
    const name = { CommandOrControl: 'Ctrl', Control: 'Ctrl', Command: 'Win', Super: 'Win', Alt: 'Alt', Shift: 'Shift' };
    return p.map((x) => name[x] || KEY_SYMBOLS[x] || x).join('+');
  }

  const CODE_KEYS = {
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
    Comma: ',', Period: '.', Slash: '/', Backquote: '`', Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace',
    Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Escape: 'Esc',
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  };

  /** Turn a KeyboardEvent-like object into an Electron accelerator, or null while only modifiers are held. */
  function fromKeyEvent(e, isMac) {
    const code = e.code || '';
    let key = null;
    if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
    else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
    else if (/^Numpad[0-9]$/.test(code)) key = 'num' + code.slice(6);
    else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key = code;
    else if (CODE_KEYS[code]) key = CODE_KEYS[code];
    if (!key) return null;
    const mods = [];
    if (isMac) { if (e.metaKey) mods.push('CommandOrControl'); if (e.ctrlKey) mods.push('Control'); } else {
      if (e.ctrlKey) mods.push('CommandOrControl'); if (e.metaKey) mods.push('Super');
    }
    if (e.altKey) mods.push('Alt');
    if (e.shiftKey) mods.push('Shift');
    return normalize([...mods, key].join('+'));
  }

  return { ACTIONS, DEFAULTS, resolve, normalize, validate, format, fromKeyEvent, label };
});
