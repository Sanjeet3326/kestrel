/* Answers-only overlay. One answer at a time; each new answer drops down from the top and streams in.
 * Movable (grip or arrange mode), resizable (corner in arrange mode), compact mode; position is saved per monitor. */
(() => {
  const ov = window.kestrel.ov;
  const $ = (s) => document.querySelector(s);
  const stage = $('#stage');
  const notice = $('#notice');
  const body = document.body;
  mermaid.initialize({ startOnLoad: false, theme: 'default', securityLevel: 'strict' });

  const answers = []; // { reqId, label, text, done, error, meta, prepared }
  let index = -1; // which answer is on screen
  let panel = null;
  let placeholder = false;
  let keys = {};
  let noticeTimer;
  body.classList.add('empty');

  function showNotice(text, isError, ms = 3500) {
    notice.textContent = text;
    notice.className = 'show' + (isError ? ' error' : '');
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { notice.className = ''; }, ms);
  }

  function newPanel(animate = true) {
    if (panel) {
      const old = panel;
      if (animate) { old.classList.add('leaving'); setTimeout(() => old.remove(), 240); } else old.remove();
    }
    panel = document.createElement('div');
    panel.className = 'panel';
    panel.innerHTML = '<div class="q"></div><div class="scroller"><div class="body"></div></div><div class="foot"><span class="meta"></span><span class="pos"></span></div>';
    stage.appendChild(panel);
    body.classList.remove('empty');
    return panel;
  }

  function dropIn(a) { placeholder = false; newPanel(); paint(a, true); }

  function paint(a, full) {
    if (!panel || answers[index] !== a) return;
    panel.querySelector('.q').textContent = a.label === 'Screen' ? 'Screen analysis' : a.label || '';
    panel.classList.toggle('streaming', !a.done);
    const el = panel.querySelector('.body');
    el.innerHTML = a.error ? `<p class="err">${Md.esc(a.error)}</p>` : Md.render(a.text || '');
    const meta = panel.querySelector('.meta');
    meta.textContent = a.prepared ? '✓ Your prepared answer' : a.meta || '';
    meta.className = 'meta' + (a.prepared ? ' tag-prepared' : '');
    updatePos();
    if (full && a.done) renderMermaid(el);
  }

  function updatePos() {
    if (!panel) return;
    const sc = panel.querySelector('.scroller');
    const more = sc.scrollHeight - sc.scrollTop - sc.clientHeight > 4;
    panel.querySelector('.pos').textContent = (answers.length > 1 ? `${index + 1}/${answers.length}   ` : '') + (more ? `${keys['scroll-down'] || ''} more` : '');
  }

  let raf = 0;
  const schedule = (a) => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(a); }); };

  async function renderMermaid(root) {
    for (const el of root.querySelectorAll('.mermaid-src')) {
      try { el.innerHTML = (await mermaid.render('m' + Math.random().toString(36).slice(2), el.dataset.src)).svg; } catch { /* keep source */ }
    }
    updatePos();
  }

  const find = (reqId) => answers.find((a) => a.reqId === reqId);

  // ---------- events from the main process ----------
  ov.onConfig(({ fontSize, compact, keys: k, greet }) => {
    keys = k || {};
    document.documentElement.style.setProperty('--base-fs', fontSize + 'px');
    document.documentElement.style.setProperty('--fs', fontSize + 'px');
    setCompact(compact);
    if (greet) {
      showNotice(`● Listening  ·  ${keys.answer} answer  ·  ${keys.screenshot} screen  ·  ${keys.arrange} move panel  ·  ${keys.end} end`, false, 7000);
    }
  });

  ov.onStart(({ reqId, label }) => {
    const a = { reqId, label: label || '', text: '', done: false };
    answers.push(a);
    if (answers.length > 50) answers.shift();
    index = answers.length - 1;
    dropIn(a);
  });

  ov.onDelta(({ reqId, text }) => { const a = find(reqId); if (!a) return; a.text += text; schedule(a); });

  ov.onDone(({ reqId, text, aborted, prepared, firstTokenMs }) => {
    const a = find(reqId); if (!a) return;
    a.done = true;
    a.prepared = !!prepared;
    if (prepared && text) a.text = text;
    if (aborted && !a.text) a.text = '_Stopped._';
    a.meta = aborted ? 'stopped' : `${((firstTokenMs || 0) / 1000).toFixed(1)}s`;
    paint(a, true);
  });

  ov.onError(({ reqId, message }) => { const a = find(reqId); if (!a) return; a.done = true; a.error = message; paint(a, true); });
  ov.onNotice(({ text, isError }) => showNotice(text, isError));

  ov.onKey((action) => {
    if (!panel) return;
    const sc = panel.querySelector('.scroller');
    const step = Math.round(sc.clientHeight * 0.6);
    if (action === 'scroll-down') sc.scrollBy({ top: step, behavior: 'smooth' });
    if (action === 'scroll-up') sc.scrollBy({ top: -step, behavior: 'smooth' });
    if ((action === 'prev' && index > 0) || (action === 'next' && index < answers.length - 1)) {
      index += action === 'prev' ? -1 : 1;
      dropIn(answers[index]);
    }
    setTimeout(updatePos, 350);
  });

  // ---------- arrange mode / compact ----------
  function setCompact(on) {
    body.classList.toggle('compact', !!on);
    $('#bCompact').classList.toggle('on', !!on);
    setTimeout(updatePos, 50);
  }
  ov.onCompact(setCompact);

  ov.onArrange((on) => {
    body.classList.toggle('arranging', on);
    if (on && !panel) {
      // Nothing answered yet: show a sample so the size is visible while arranging.
      placeholder = true;
      newPanel(false);
      panel.querySelector('.q').textContent = 'Example question: Tell me about yourself';
      panel.querySelector('.body').innerHTML = Md.render('**Answers appear here.**\n- Drag anywhere to move this panel\n- Drag the blue corner to resize it\n- Press Done when it looks right');
    }
    if (!on && placeholder) { panel?.remove(); panel = null; placeholder = false; body.classList.add('empty'); }
    if (!on) showNotice('Panel position saved for this screen', false, 2000);
  });

  $('#bDone').addEventListener('click', () => ov.arrange(false));
  $('#bCompact').addEventListener('click', () => ov.compact(!body.classList.contains('compact')));
  ['#bDone', '#bCompact'].forEach((s) => $(s).addEventListener('pointerdown', (e) => e.stopPropagation()));

  // ---------- drag to move / resize ----------
  let dragging = false;
  function startDrag(e, mode) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    dragging = true;
    const sx = e.screenX;
    const sy = e.screenY;
    let start = null;
    let pending = null;
    let frame = 0;
    ov.getBounds().then((b) => { start = b; });
    const move = (ev) => {
      if (!start) return;
      const dx = ev.screenX - sx;
      const dy = ev.screenY - sy;
      pending = mode === 'move'
        ? { x: start.x + dx, y: start.y + dy, width: start.width, height: start.height }
        : { x: start.x, y: start.y, width: start.width + dx, height: start.height + dy };
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; ov.setBounds(pending); });
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      dragging = false;
      ov.commit();
      if (!body.classList.contains('arranging') && !el.matches(':hover')) ov.interactive(false);
      setTimeout(updatePos, 50);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  }

  const grip = $('#grip');
  grip.addEventListener('mouseenter', () => ov.interactive(true));
  grip.addEventListener('mouseleave', () => { if (!dragging) ov.interactive(false); });
  grip.addEventListener('pointerdown', (e) => startDrag(e, 'move'));
  $('#resize').addEventListener('pointerdown', (e) => startDrag(e, 'resize'));
  $('#frame').addEventListener('pointerdown', (e) => { if (body.classList.contains('arranging')) startDrag(e, 'move'); });
})();
