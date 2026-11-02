/* Kestrel renderer: views, live session pipeline, and tools. Uses window.kestrel (preload bridge). */
(() => {
  const K = window.kestrel;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = Md.esc;
  const view = $('#view');
  const isMac = K.platform === 'darwin';
  $$('kbd.mod').forEach((k) => { k.textContent = isMac ? '⌘' : 'Ctrl'; });

  mermaid.initialize({ startOnLoad: false, theme: 'default', securityLevel: 'strict' });

  const LANGUAGES = [
    ['auto', 'Auto-detect'], ['en', 'English'], ['hi', 'Hindi'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'],
    ['pt', 'Portuguese'], ['it', 'Italian'], ['nl', 'Dutch'], ['sv', 'Swedish'], ['no', 'Norwegian'], ['da', 'Danish'],
    ['fi', 'Finnish'], ['pl', 'Polish'], ['cs', 'Czech'], ['sk', 'Slovak'], ['sl', 'Slovenian'], ['hr', 'Croatian'],
    ['sr', 'Serbian'], ['bs', 'Bosnian'], ['bg', 'Bulgarian'], ['ro', 'Romanian'], ['hu', 'Hungarian'], ['el', 'Greek'],
    ['tr', 'Turkish'], ['ru', 'Russian'], ['uk', 'Ukrainian'], ['be', 'Belarusian'], ['lt', 'Lithuanian'], ['lv', 'Latvian'],
    ['et', 'Estonian'], ['ar', 'Arabic'], ['he', 'Hebrew'], ['fa', 'Persian'], ['ur', 'Urdu'], ['bn', 'Bengali'],
    ['ta', 'Tamil'], ['te', 'Telugu'], ['mr', 'Marathi'], ['gu', 'Gujarati'], ['kn', 'Kannada'], ['ml', 'Malayalam'],
    ['pa', 'Punjabi'], ['ne', 'Nepali'], ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean'], ['vi', 'Vietnamese'],
    ['th', 'Thai'], ['id', 'Indonesian'], ['ms', 'Malay'], ['tl', 'Tagalog'], ['sw', 'Swahili'], ['af', 'Afrikaans'],
    ['ca', 'Catalan'], ['gl', 'Galician'], ['is', 'Icelandic'], ['mk', 'Macedonian'], ['cy', 'Welsh'],
  ];
  const langName = (code) => (LANGUAGES.find(([c]) => c === code) || [, code])[1];

  // ---------- utilities ----------
  let toastTimer;
  function toast(msg, isErr) {
    if (live) K.overlayNotice(msg, !!isErr); // the app window is hidden during a session
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'show' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = ''; }, isErr ? 6000 : 2500);
  }
  const fmtTime = (ms) => { const s = Math.floor(ms / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  const fmtDate = (t) => (t ? new Date(t).toLocaleString() : '');
  const uid = () => crypto.randomUUID();
  const options = (pairs, sel) => pairs.map(([v, l]) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const errMsg = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

  // LLM stream routing: reqId -> { onDelta, onDone, onError }
  const streams = new Map();
  K.onDelta(({ reqId, text }) => streams.get(reqId)?.onDelta(text));
  K.onDone((d) => { streams.get(d.reqId)?.onDone(d); streams.delete(d.reqId); });
  K.onError((d) => { streams.get(d.reqId)?.onError(d.message); streams.delete(d.reqId); });

  async function renderMermaid(root) {
    for (const el of $$('.mermaid-src', root)) {
      try {
        const { svg } = await mermaid.render('m' + uid().replace(/-/g, ''), el.dataset.src);
        el.innerHTML = svg;
      } catch { /* leave the source visible if it does not parse */ }
    }
  }

  let settings = null;
  async function loadSettings() { settings = await K.getSettings(); }

  // ---------- navigation ----------
  const routes = {};
  function go(name, arg) {
    if (live && name !== 'live') return toast('End the live session first.');
    stopAudioTest();
    document.body.classList.toggle('wizard', name === 'welcome');
    $$('.nav').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
    view.scrollTop = 0;
    routes[name](arg);
  }
  $$('.nav').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));

  // ---------- hotkey labels (user-configurable) ----------
  function hotkeyLabels() {
    const keys = Hotkeys.resolve(settings?.hotkeys);
    return Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, Hotkeys.format(v, isMac)]));
  }
  function renderSidebarHotkeys() {
    const k = hotkeyLabels();
    const kb = (label) => label.split(isMac ? '' : '+').map((x) => `<kbd>${esc(x)}</kbd>`).join('');
    $('#sideHotkeys').innerHTML = `<div class="muted" style="font-size:11px">During a session</div>
      ${[['answer', 'Answer'], ['screenshot', 'Analyze screen'], ['toggle-visibility', 'Show / hide'], ['arrange', 'Move panel'], ['end', 'End session']]
        .map(([id, l]) => `<div>${kb(k[id])} ${l}</div>`).join('')}`;
  }

  // ---------- Home: new session ----------
  routes.home = async () => {
    const [profile, inputs, conn, packs, sessions] = await Promise.all([
      K.getProfile(), audioInputs(), K.describeConnection(), K.listPrep(), K.listSessions(),
    ]);
    const last = JSON.parse(localStorage.getItem('lastSession') || '{}');
    const interrupted = sessions.filter((x) => x.status === 'live');
    const src = sourceOptions(inputs, last.themSource, last.micSource);
    const hk = hotkeyLabels();
    view.innerHTML = `
      <h1>New session</h1>
      <p class="sub">Kestrel listens to both sides of the call, detects questions, and suggests answers grounded in your resume, stories and notes.</p>
      ${interrupted.map((x) => `
        <div class="card recover" data-id="${esc(x.id)}">
          <div><b>Interrupted session:</b> ${esc(x.title || 'Untitled')} · ${x.lines} transcript lines · last saved ${esc(fmtDate(x.savedAt))}</div>
          <p class="muted" style="font-size:12px;margin:4px 0 8px">Kestrel closed before this session ended. Nothing was lost up to the last autosave.</p>
          <div class="row"><button class="btn small primary" data-act="resume">Resume session</button>
            <button class="btn small" data-act="finish">Save &amp; write notes</button>
            <button class="btn small danger" data-act="discard">Discard</button></div>
        </div>`).join('')}
      <div class="card row" style="justify-content:space-between;margin-bottom:14px">
        <div><div class="muted" style="font-size:12px">AI for answers</div>${conn.ai.ok ? `<b>${esc(conn.ai.label)}</b> · ${esc(conn.ai.model)}` : `<span style="color:var(--bad)">${esc(conn.ai.error)}</span>`}</div>
        <div><div class="muted" style="font-size:12px">Transcription</div>${conn.stt.ok ? `<b>${esc(conn.stt.label)}</b> · ${esc(conn.stt.model)}` : `<span style="color:var(--bad)">${esc(conn.stt.error)}</span>`}</div>
        <button class="btn small" id="toSettings">Change in Settings</button>
      </div>
      ${!profile.resume ? '<div class="notice">No resume saved yet. Add one under <b>Profile &amp; resume</b> for personalised answers.</div>' : ''}
      <div class="grid">
        <label>Prep pack<select id="prepId"><option value="">None</option>
          ${packs.map((x) => `<option value="${esc(x.id)}" ${x.id === last.prepId ? 'selected' : ''}>${esc([x.company, x.role].filter(Boolean).join(' · ') || 'Untitled')} (${x.approved}/${x.total} approved)</option>`).join('')}
        </select></label>
        <label>Session type<select id="mode">${options([['interview', 'Job interview'], ['sales', 'Sales call'], ['client', 'Client call'], ['meeting', 'Meeting']], last.mode || 'interview')}</select></label>
        <label>Company<input id="company" value="${esc(last.company || '')}" placeholder="Acme Corp" /></label>
        <label>Position / topic<input id="role" value="${esc(last.role || '')}" placeholder="Senior Backend Engineer" /></label>
        <label>Language<select id="language">${options(LANGUAGES, last.language || 'en')}</select></label>
        <label>Answer style<select id="style">${options([['concise', 'Concise'], ['detailed', 'Detailed']], last.style || 'concise')}</select></label>
        <label>Their audio<select id="themSource">${src.them}</select></label>
        <label>My microphone<select id="micSource">${src.mic}</select></label>
      </div>
      <h2>Instructions &amp; job description</h2>
      <textarea id="instructions" maxlength="20000" rows="7" placeholder="Paste the job description, call agenda, product notes, or guidance like: “Emphasise my AWS and Kafka experience. Keep answers under 30 seconds.”">${esc(last.instructions || '')}</textarea>
      <div class="counter"><span id="instrCount">0</span> / 20,000</div>
      <div class="row" style="margin:10px 0 18px">
        <label class="check"><input type="checkbox" id="useResume" ${last.useResume === false ? '' : 'checked'} /> Use my resume</label>
        <label class="check"><input type="checkbox" id="autoAnswer" ${last.autoAnswer === false ? '' : 'checked'} /> Auto-answer detected questions</label>
        <label class="check"><input type="checkbox" id="transcribeMe" ${last.transcribeMe === false ? '' : 'checked'} /> Transcribe my side</label>
      </div>
      <div id="audioCheck" style="margin-bottom:16px"></div>
      <div class="row"><button class="btn primary" id="start">Start session</button><span class="muted" id="startMsg"></span></div>
      <div class="notice">When the session starts this window hides and only answers appear at the top of your screen.
        <b>${esc(hk.answer)}</b> answer now · <b>${esc(hk.screenshot)}</b> analyze screen · <b>${esc(hk['scroll-down'])}</b> scroll ·
        <b>${esc(hk.prev)}</b>/<b>${esc(hk.next)}</b> previous/next answer · <b>${esc(hk['toggle-visibility'])}</b> hide/show ·
        <b>${esc(hk.arrange)}</b> move/resize panel · <b>${esc(hk.compact)}</b> compact · <b>${esc(hk.end)}</b> end session. Change them in Settings.</div>
      <div class="notice">Let the other participants know when you are transcribing a call, and follow the rules of the interview, exam or meeting you are in. The answer panel is a normal window and appears in screen shares.</div>`;
    $('#toSettings').addEventListener('click', () => go('settings'));
    mountAudioCheck($('#audioCheck'), () => ({ themSource: $('#themSource').value, micSource: $('#micSource').value, language: $('#language').value }));
    const cnt = () => { $('#instrCount').textContent = $('#instructions').value.length.toLocaleString(); };
    $('#instructions').addEventListener('input', cnt); cnt();
    $('#prepId').addEventListener('change', async (e) => {
      if (!e.target.value) return;
      const pack = await K.getPrep(e.target.value);
      if (!pack) return;
      $('#company').value = pack.company || $('#company').value;
      $('#role').value = pack.role || $('#role').value;
      if (pack.jd && !$('#instructions').value.trim()) { $('#instructions').value = pack.jd.slice(0, 20000); cnt(); }
      $('#mode').value = 'interview';
    });
    $$('.recover').forEach((card) => card.addEventListener('click', (e) => onRecover(card.dataset.id, e.target.dataset.act, e.target)));
    $('#start').addEventListener('click', async () => {
      const ctx = {
        prepId: $('#prepId').value, mode: $('#mode').value, company: $('#company').value.trim(), role: $('#role').value.trim(),
        language: $('#language').value, style: $('#style').value, instructions: $('#instructions').value,
        useResume: $('#useResume').checked, autoAnswer: $('#autoAnswer').checked, transcribeMe: $('#transcribeMe').checked,
        themSource: $('#themSource').value, micSource: $('#micSource').value,
      };
      localStorage.setItem('lastSession', JSON.stringify(ctx));
      if (!conn.ai.ok || !conn.stt.ok) return toast('Finish the API setup in Settings first.', true);
      $('#start').disabled = true;
      $('#startMsg').innerHTML = '<span class="spinner"></span> Connecting audio…';
      try { await startLive(ctx); } catch (e) {
        $('#start').disabled = false; $('#startMsg').textContent = '';
        toast(errMsg(e), true);
      }
    });
  };

  // Interrupted (crashed / force-quit) sessions: resume recording, or close them out with notes.
  async function onRecover(id, act, btn) {
    if (!act) return;
    const s = await K.getSession(id);
    if (!s) return routes.home();
    if (act === 'discard') {
      if (!confirm('Delete this interrupted session and its transcript?')) return;
      await K.deleteSession(id);
      return routes.home();
    }
    if (act === 'resume') {
      if (!s.ctx) return toast('This session cannot be resumed; use "Save & write notes".', true);
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> Reconnecting…';
      try { await startLive(s.ctx, s); } catch (e) { btn.disabled = false; btn.textContent = 'Resume session'; toast(errMsg(e), true); }
      return;
    }
    if (act === 'finish') {
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> Writing notes…';
      s.status = 'done';
      s.endedAt = s.savedAt || Date.now();
      if (s.transcript?.length) { try { s.summary = await K.summarize(s); } catch (e) { toast('Could not generate notes: ' + errMsg(e), true); } }
      await K.saveSession(s);
      go('session', id);
    }
  }

  // ---------- Audio check component (New session page + setup wizard) ----------
  let activeCheck = null;
  function stopAudioTest() { activeCheck?.stop(); }

  /** Renders a self-contained audio check into `root`. get() -> { themSource, micSource, language }. */
  function mountAudioCheck(root, get) {
    root.innerHTML = `
      <div class="card">
        <div class="row" style="justify-content:space-between"><b>Check your audio</b><button class="btn small ac-btn" type="button">Start audio test</button></div>
        <p class="muted" style="font-size:12px;margin:4px 0 10px">Play any video with talking (that's "Them"), then say a sentence yourself ("Me"). The bars should cross the white line while someone talks, and the words should appear below.</p>
        <div class="grid">
          ${['them', 'me'].map((who) => `<div><div class="meter-label">${who === 'me' ? 'Me' : 'Them'}</div>
            <span class="meter big" data-who="${who}"><i></i><b class="thr"></b></span>
            <span class="muted ac-status" data-who="${who}" style="font-size:12px">not started</span></div>`).join('')}
        </div>
        <div class="ac-lines" style="margin-top:8px"></div>
      </div>`;
    const q = (sel) => root.querySelector(sel);
    const state = { recs: null, heard: { them: false, me: false } };
    const status = (who, t) => { const el = q(`.ac-status[data-who="${who}"]`); if (el) el.textContent = t; };
    const line = (who, html) => {
      const p = document.createElement('p');
      p.className = 'utt ' + who;
      p.innerHTML = `<b>${who === 'me' ? 'Me' : 'Them'}</b>${html}`;
      q('.ac-lines')?.prepend(p);
      return p;
    };
    const api = {
      heard: state.heard,
      stop() {
        if (!state.recs) return;
        state.recs.forEach((r) => r.stop());
        state.recs = null;
        if (activeCheck === api) activeCheck = null;
        const b = q('.ac-btn'); if (b) b.textContent = 'Start audio test';
      },
      async start() {
        stopAudioTest();
        activeCheck = api;
        const { themSource, micSource, language } = get();
        const recs = [];
        state.recs = recs;
        q('.ac-btn').textContent = 'Stop test';
        q('.ac-lines').innerHTML = '';
        const make = (stream, who) => new KAudio.SegmentRecorder(stream, {
          label: who,
          onLevel: (v, info) => {
            const m = q(`.meter[data-who="${who}"]`); if (!m) return;
            m.querySelector('i').style.width = Math.round(v * 100) + '%';
            m.querySelector('i').style.background = info.voiced ? 'var(--good)' : 'var(--muted)';
            m.querySelector('.thr').style.left = Math.min(100, info.threshold * 1200) + '%';
            status(who, info.voiced ? 'hearing speech' : v > 0.01 ? 'background sound' : 'silent');
          },
          onEnded: () => status(who, 'stopped'),
          onSegment: async (blob) => {
            const el = line(who, '<span class="muted">transcribing…</span>');
            const label = `<b>${who === 'me' ? 'Me' : 'Them'}</b>`;
            try {
              const t0 = performance.now();
              const text = await K.transcribe({ audio: await blob.arrayBuffer(), mimeType: blob.type, language });
              if (text) state.heard[who] = true;
              el.innerHTML = `${label}${esc(text || '(nothing recognised)')} <span class="muted" style="font-size:11px">${((performance.now() - t0) / 1000).toFixed(1)}s</span>`;
              root.dispatchEvent(new CustomEvent('heard', { detail: { who, text } }));
            } catch (e) { el.innerHTML = `${label}<span style="color:var(--bad)">${esc(errMsg(e))}</span>`; }
          },
        });
        try { recs.push(make(await KAudio.getThemStream(themSource), 'them')); } catch (e) { status('them', errMsg(e)); }
        try { recs.push(make(await KAudio.getMicStream(micSource), 'me')); } catch (e) { status('me', errMsg(e)); }
        if (state.recs !== recs) { recs.forEach((r) => r.stop()); return; } // stopped while starting
        await Promise.all(recs.map((r) => r.start()));
      },
    };
    q('.ac-btn').addEventListener('click', () => (state.recs ? api.stop() : api.start()));
    return api;
  }

  async function audioInputs() { return KAudio.listInputs().catch(() => []); }
  function sourceOptions(inputs, selThem, selMic) {
    return {
      them: `<option value="system">System audio${isMac ? ' (macOS picker)' : ''}</option>
        ${inputs.map((d) => `<option value="${esc(d.id)}" ${d.id === selThem ? 'selected' : ''}>Input: ${esc(d.label)}</option>`).join('')}`,
      mic: `<option value="">Default microphone</option>
        ${inputs.map((d) => `<option value="${esc(d.id)}" ${d.id === selMic ? 'selected' : ''}>${esc(d.label)}</option>`).join('')}`,
    };
  }

  // ---------- Live session ----------
  let live = null;

  async function startLive(ctx, resume = null) {
    stopAudioTest();
    await K.checkPermissions();
    const recorders = [];
    const themStream = await KAudio.getThemStream(ctx.themSource);
    let micStream = null;
    try { micStream = await KAudio.getMicStream(ctx.micSource); } catch (e) {
      if (ctx.transcribeMe) toast('Microphone unavailable: ' + errMsg(e), true);
    }
    live = {
      id: resume?.id || uid(), ctx, startedAt: resume?.startedAt || Date.now(),
      transcript: (resume?.transcript || []).map((e) => ({ ...e, id: uid() })), answers: resume?.answers || [], recorders,
      pendingJobs: new Set(), inflight: new Set(), latestReq: null, echoWarned: false, autoTimer: null, dirty: true,
    };
    if (resume) markAnswered(); // don't auto-answer something from before the interruption

    // Prep pack: approved prepared answers can be shown instantly when the question matches.
    const pack = ctx.prepId ? await K.getPrep(ctx.prepId).catch(() => null) : null;
    live.prepared = (pack?.questions || []).filter((x) => x.approved && x.answer);

    const themRec = new KAudio.SegmentRecorder(themStream, { label: 'them', onSegment, onEnded, onLevel: (v) => meter('them', v) });
    recorders.push(themRec);
    live.themRec = themRec;
    if (micStream && ctx.transcribeMe) {
      live.micRec = new KAudio.SegmentRecorder(micStream, { label: 'me', onSegment, onEnded, onLevel: (v) => meter('me', v) });
      recorders.push(live.micRec);
    } else micStream?.getTracks().forEach((t) => t.stop());
    renderLive();
    await Promise.all(recorders.map((r) => r.start()));
    document.body.classList.add('live');
    live.conn = conn0(await K.describeConnection());
    const mode = await K.setWindowMode('live');
    if (mode?.failedHotkeys?.length) {
      toast(`Some shortcuts are used by another app: ${mode.failedHotkeys.map((f) => `${f.accel} (${f.label})`).join(', ')}. Change them in Settings.`, true);
    } else if (resume) toast('Session resumed. Recording again.');
    live.clock = setInterval(() => { const el = $('#clock'); if (el) el.textContent = fmtTime(Date.now() - live.startedAt); }, 500);
    // Crash safety: write the session to disk every few seconds while anything changed.
    autosave();
    live.autosaver = setInterval(autosave, 4000);
    // Watchdog: warn if nothing at all has been heard from the other side.
    live.watchdog = setInterval(() => {
      if (!live) return;
      if (live.themRec.totalSpeechMs() > 0) { clearInterval(live.watchdog); return; }
      toast(`No sound from the other person yet. Check "Their audio" (${ctx.themSource === 'system' ? 'system audio' : 'selected input'}) and your call's speaker output.`, true);
    }, 45000);
  }

  function snapshot(l) {
    return {
      id: l.id, title: [l.ctx.company, l.ctx.role].filter(Boolean).join(' · ') || 'Untitled session',
      company: l.ctx.company, role: l.ctx.role, mode: l.ctx.mode, language: l.ctx.language, prepId: l.ctx.prepId || '',
      provider: l.conn?.provider, model: l.conn?.model, startedAt: l.startedAt, ctx: l.ctx,
      transcript: l.transcript.filter((e) => e.text).map(({ speaker, text, t }) => ({ speaker, text, t })),
      answers: l.answers,
    };
  }

  async function autosave() {
    if (!live || !live.dirty) return;
    live.dirty = false;
    try { await K.autosaveSession(snapshot(live)); } catch { live && (live.dirty = true); }
  }

  // Audio dropped (headset unplugged, Bluetooth hiccup, sharing stopped): reconnect automatically with backoff.
  function onEnded(who, why) {
    if (!live) return;
    if (why === 'muted') { toast(who === 'them' ? 'Their audio went silent (muted at the source).' : 'Your microphone was muted.', true); return; }
    reconnect(who);
  }

  async function reconnect(who) {
    const rec = who === 'them' ? live?.themRec : live?.micRec;
    if (!rec || rec.reconnecting) return;
    rec.reconnecting = true;
    const what = who === 'them' ? 'Their audio' : 'Your microphone';
    const { themSource, micSource } = live.ctx;
    if (who === 'them' && themSource === 'system' && isMac) {
      // macOS would need the screen-share picker again, which can't be shown silently.
      toast(`${what} stopped. Press ${hotkeyLabels().end} to end, then use "Resume session" to reconnect. Nothing is lost.`, true);
      rec.reconnecting = false;
      return;
    }
    toast(`${what} dropped. Reconnecting…`, true);
    for (let attempt = 0; live && attempt < 15; attempt++) {
      try {
        const stream = who === 'them'
          ? await KAudio.getThemStream(themSource)
          : await KAudio.getMicStream(micSource).catch(() => KAudio.getMicStream('')); // device gone -> default mic
        if (!live) { stream.getTracks().forEach((t) => t.stop()); break; }
        await rec.swap(stream);
        toast(`${what} reconnected.`);
        rec.reconnecting = false;
        return;
      } catch { /* not back yet */ }
      // Wait for a device change or the backoff delay, whichever comes first.
      await new Promise((resolve) => {
        const t = setTimeout(done, Math.min(1000 * 2 ** attempt, 15000));
        function done() { clearTimeout(t); navigator.mediaDevices.removeEventListener('devicechange', done); resolve(); }
        navigator.mediaDevices.addEventListener('devicechange', done);
      });
    }
    rec.reconnecting = false;
    if (live) toast(`Could not reconnect ${what.toLowerCase()}. End with ${hotkeyLabels().end} and resume the session after fixing it.`, true);
  }

  const conn0 = (c) => ({ provider: c.ai.label, model: c.ai.model });

  function meter(who, v) { const el = $(`#meter-${who} > i`); if (el) el.style.width = Math.round(v * 100) + '%'; }

  function renderLive() {
    const c = live.ctx;
    view.innerHTML = `
      <div class="live">
        <div class="live-bar">
          <span class="rec"></span><span id="clock" class="muted">00:00</span>
          <span class="title">${esc(c.company || 'Session')}${c.role ? ' · ' + esc(c.role) : ''}</span>
          <span class="meter-label">Them</span><span class="meter" id="meter-them"><i></i></span>
          ${live.recorders.length > 1 ? '<span class="meter-label">Me</span><span class="meter" id="meter-me"><i></i></span>' : ''}
          <label class="check" title="Generate answers automatically when a question is detected"><input type="checkbox" id="auto" ${c.autoAnswer ? 'checked' : ''}/> Auto</label>
          <button class="btn small" id="bAnswer" title="${isMac ? '⌘' : 'Ctrl+'}G">Answer</button>
          <button class="btn small" id="bScreen" title="${isMac ? '⌘' : 'Ctrl+'}K">Analyze screen</button>
          <button class="btn small danger" id="bEnd">End</button>
        </div>
        <div class="live-body">
          <section class="pane">
            <div class="pane-head"><span>Live transcript</span><span class="pill">${esc(langName(c.language))}</span></div>
            <div class="scroll" id="transcript"><p class="muted">Listening… speech appears here a moment after each sentence.</p></div>
          </section>
          <section class="pane">
            <div class="pane-head"><span>Suggestions</span><button class="btn small" id="bClear">Clear</button></div>
            <div class="scroll" id="answers"></div>
            <form class="ask" id="askForm"><input id="askInput" placeholder="Type a question or note and press Enter…" /><button class="btn small">Ask</button></form>
          </section>
        </div>
      </div>`;
    $('#auto').addEventListener('change', (e) => { live.ctx.autoAnswer = e.target.checked; });
    $('#bAnswer').addEventListener('click', () => manualAnswer());
    $('#bScreen').addEventListener('click', () => analyzeScreen());
    $('#bEnd').addEventListener('click', () => endLive());
    $('#bClear').addEventListener('click', () => { $('#answers').innerHTML = ''; });
    $('#askForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = $('#askInput').value.trim();
      if (!q) return;
      $('#askInput').value = '';
      answer(q, 'typed');
    });
  }

  function transcriptPrompt() {
    const tail = live.transcript.filter((e) => e.text).slice(-6).map((e) => e.text).join(' ');
    return [live.ctx.company, live.ctx.role].filter(Boolean).join(', ') + (tail ? '. ' + tail : '');
  }

  function onSegment(blob, speaker, info) {
    if (!live) return;
    const entry = { id: uid(), speaker, text: '', t: Date.now() - live.startedAt, pending: true, start: info?.start, end: info?.end };
    live.transcript.push(entry);
    renderTranscript();
    const job = (async () => {
      try {
        const audio = await blob.arrayBuffer();
        const text = await K.transcribe({ audio, mimeType: blob.type, language: live?.ctx.language, prompt: live ? transcriptPrompt() : '' });
        if (!live) return;
        entry.pending = false;
        if (QuestionDetector.isLikelyHallucination(text)) remove(entry);
        else { entry.text = text; onUtterance(entry); }
        live.dirty = true;
      } catch (e) {
        if (!live) return;
        remove(entry);
        toast('Transcription failed: ' + errMsg(e), true);
      }
      renderTranscript();
    })();
    live.pendingJobs.add(job);
    job.finally(() => live?.pendingJobs.delete(job));
  }

  function remove(entry) { const i = live.transcript.indexOf(entry); if (i >= 0) live.transcript.splice(i, 1); }

  // Echo: with speakers instead of headphones, your mic also hears the other person. Those "Me" lines are
  // copies of "Them" lines; drop them so they don't pollute the transcript or cancel a pending question.
  function dropEcho(entry) {
    const other = entry.speaker === 'me' ? 'them' : 'me';
    const match = live.transcript.find((e) => e !== entry && e.speaker === other && (e.text || e.pending) && Math.abs(e.t - entry.t) < 15000
      && (entry.speaker === 'me' ? QuestionDetector.isEcho(entry, e) : QuestionDetector.isEcho(e, entry)));
    if (!match) return false;
    const echo = entry.speaker === 'me' ? entry : match; // the copy is always on the mic side
    remove(echo);
    if (!live.echoWarned) { live.echoWarned = true; toast('Your mic is picking up the other person (echo). Use headphones for cleaner results.', true); }
    return echo === entry;
  }

  // What the other person has said in their current turn: since the last answer, since you last spoke (3+ words),
  // and without lines from long before (an 8 s+ gap starts a new turn).
  function pendingThemText() {
    const out = [];
    let newer = null;
    for (let i = live.transcript.length - 1; i >= 0; i--) {
      const e = live.transcript[i];
      if (!e.text) continue;
      if (e.answered) break;
      if (e.speaker === 'me') { if (QuestionDetector.wordCount(e.text) >= 3) break; continue; }
      if (newer && newer.t - e.t > 8000) break;
      out.unshift(e.text);
      newer = e;
    }
    return out.join(' ').slice(-1500);
  }

  function markAnswered() {
    const last = [...live.transcript].reverse().find((e) => e.text && e.speaker === 'them');
    if (last) last.answered = true;
  }

  function onUtterance(entry) {
    if (dropEcho(entry)) return;
    if (entry.speaker === 'me') return;
    const det = QuestionDetector.detectQuestion(pendingThemText());
    if (det.isQuestion) {
      entry.q = true;
      if (live.ctx.autoAnswer) scheduleAutoAnswer();
    }
  }

  // End-of-turn check: people pause mid-question ("So... tell me about... your Kafka work"). Before answering,
  // wait until they have actually stopped talking and every utterance in flight is transcribed, then answer
  // the whole combined question once.
  function scheduleAutoAnswer() {
    if (live.autoTimer) return;
    const since = Date.now();
    const check = () => {
      if (!live) return;
      const text = pendingThemText();
      // Trailing off ("tell me about...") -> give them up to 2.5 s of silence to finish the sentence.
      const unfinished = QuestionDetector.looksIncomplete(text) && live.themRec.quietMs() < 2500;
      const busy = live.themRec.isSpeaking() || live.pendingJobs.size > 0 || unfinished;
      if (busy && Date.now() - since < 8000) { live.autoTimer = setTimeout(check, 200); return; }
      live.autoTimer = null;
      const det = QuestionDetector.detectQuestion(text);
      if (!det.isQuestion) return; // you already started answering yourself
      markAnswered();
      const hit = live.prepared.length ? QuestionDetector.matchPrepared(det.question, live.prepared) : null;
      if (hit) showPrepared(det.question, hit.item);
      else answer(det.question, 'auto');
    };
    live.autoTimer = setTimeout(check, 300);
  }

  function renderTranscript() {
    const el = $('#transcript');
    if (!el || !live) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    el.innerHTML = live.transcript.map((e) => e.pending
      ? `<p class="utt ${e.speaker} pending"><b>${e.speaker === 'me' ? 'Me' : 'Them'}</b>transcribing…</p>`
      : `<p class="utt ${e.speaker}${e.q ? ' q' : ''}"><b>${e.speaker === 'me' ? 'Me' : 'Them'}</b>${esc(e.text)}</p>`).join('')
      || '<p class="muted">Listening…</p>';
    if (atBottom) el.scrollTop = el.scrollHeight;
  }

  const plainTranscript = () => live.transcript.filter((e) => e.text).map(({ speaker, text }) => ({ speaker, text }));

  function answerCard(label) {
    $$('.answer.latest').forEach((x) => x.classList.remove('latest'));
    const card = document.createElement('div');
    card.className = 'answer latest';
    card.innerHTML = `<div class="q">${esc(label)}</div><div class="body cursor"></div>
      <div class="meta"><span class="status"><span class="spinner"></span></span><button class="btn small stop">Stop</button></div>`;
    $('#answers').prepend(card);
    return card;
  }

  function runStream(reqId, card, record) {
    let text = '';
    const body = $('.body', card);
    let raf = 0;
    const paint = () => { raf = 0; body.innerHTML = Md.render(text); };
    $('.stop', card).addEventListener('click', () => K.cancel(reqId));
    live.inflight.add(reqId);
    live.latestReq = reqId;
    streams.set(reqId, {
      onDelta: (d) => { text += d; if (!raf) raf = requestAnimationFrame(paint); },
      onDone: (d) => {
        live?.inflight.delete(reqId);
        body.classList.remove('cursor');
        body.innerHTML = Md.render(text || (d.aborted ? '_Stopped._' : ''));
        renderMermaid(body);
        $('.status', card).textContent = d.aborted ? 'stopped' : `first words ${((d.firstTokenMs || 0) / 1000).toFixed(1)}s · done ${(d.totalMs / 1000).toFixed(1)}s`;
        $('.stop', card).remove();
        record.answer = text;
        record.latencyMs = d.firstTokenMs;
        if (live) live.dirty = true;
      },
      onError: (m) => {
        live?.inflight.delete(reqId);
        body.classList.remove('cursor');
        body.innerHTML = `<p style="color:var(--bad)">${esc(m)}</p>`;
        $('.status', card).textContent = 'error';
        $('.stop', card)?.remove();
        record.answer = '(error) ' + m;
      },
    });
  }

  async function answer(question, source) {
    if (!live) return;
    const reqId = uid();
    const card = answerCard(source === 'typed' ? 'You asked: ' + question : question);
    const record = { question, source, t: Date.now() - live.startedAt, answer: '' };
    live.answers.push(record);
    runStream(reqId, card, record);
    try {
      await K.startAnswer({ reqId, ctx: live.ctx, question, transcript: plainTranscript(), label: source === 'typed' ? 'You asked: ' + question : question });
    } catch (e) { streams.get(reqId)?.onError(errMsg(e)); streams.delete(reqId); }
  }

  // The question matches one you prepared and approved: show your own answer instantly (no AI call).
  // Pressing the answer hotkey afterwards still generates a fresh AI answer.
  function showPrepared(question, item) {
    const reqId = uid();
    const card = answerCard(question);
    $('.body', card).classList.remove('cursor');
    $('.body', card).innerHTML = Md.render(item.answer);
    $('.status', card).textContent = 'your prepared answer';
    $('.stop', card).remove();
    live.answers.push({ question, source: 'prepared', preparedId: item.id, t: Date.now() - live.startedAt, answer: item.answer });
    live.dirty = true;
    K.showPrepared({ reqId, label: question, text: item.answer });
  }

  async function manualAnswer() {
    if (!live) return toast('Start a session first.');
    live.recorders.forEach((r) => r.flush()); // close any utterance in progress
    await new Promise((r) => setTimeout(r, 60));
    await Promise.race([Promise.all([...live.pendingJobs]), new Promise((r) => setTimeout(r, 5000))]);
    clearTimeout(live.autoTimer); live.autoTimer = null;
    let q = pendingThemText();
    if (!q) q = [...live.transcript].reverse().find((e) => e.speaker === 'them' && e.text)?.text || '';
    markAnswered();
    answer(q, 'manual');
  }

  async function analyzeScreen() {
    if (!live) return toast('Start a session first.');
    const reqId = uid();
    const card = answerCard('Screen analysis');
    const record = { question: '[screenshot]', source: 'screen', t: Date.now() - live.startedAt, answer: '' };
    live.answers.push(record);
    runStream(reqId, card, record);
    try {
      await K.analyzeScreen({ reqId, ctx: live.ctx, transcript: plainTranscript(), note: $('#askInput')?.value.trim() || '' });
    } catch (e) { streams.get(reqId)?.onError(errMsg(e)); streams.delete(reqId); }
  }

  K.onHotkey((action) => {
    if (action === 'answer') manualAnswer();
    else if (action === 'screenshot') analyzeScreen();
    else if (action === 'stop-answer' && live?.latestReq) K.cancel(live.latestReq);
    else if (action === 'end') endLive();
  });

  async function endLive() {
    if (!live) return;
    const s = live;
    clearInterval(s.clock);
    clearInterval(s.watchdog);
    clearInterval(s.autosaver);
    clearTimeout(s.autoTimer);
    s.recorders.forEach((r) => r.stop());
    view.innerHTML = '<div style="padding:28px"><h1>Wrapping up</h1><p class="sub"><span class="spinner"></span> Finishing transcription and writing your notes…</p></div>';
    await new Promise((r) => setTimeout(r, 120));
    await Promise.race([Promise.all([...s.pendingJobs]), new Promise((r) => setTimeout(r, 15000))]);
    s.inflight.forEach((id) => K.cancel(id));
    live = null;
    document.body.classList.remove('live');
    await K.setWindowMode('normal');
    const session = { ...snapshot(s), status: 'done', endedAt: Date.now(), summary: null };
    await K.saveSession(session); // saved before the (slow) notes step, so nothing depends on it finishing
    if (session.transcript.length) {
      try { session.summary = await K.summarize(session); } catch (e) { toast('Could not generate notes: ' + errMsg(e), true); }
    }
    await K.saveSession(session);
    go('session', session.id);
  }

  // ---------- Past sessions ----------
  routes.sessions = async () => {
    const list = await K.listSessions();
    view.innerHTML = `<h1>Past sessions</h1><p class="sub">Transcripts, AI notes and action items from your calls.</p>
      <div class="list">${list.map((s) => `
        <div class="card" data-id="${esc(s.id)}">
          <div class="row" style="justify-content:space-between"><b>${esc(s.title)}</b><span>${s.status === 'live' ? '<span class="pill" style="color:var(--warn)">interrupted</span> ' : ''}<span class="pill">${esc(s.mode || '')}</span></span></div>
          <div class="muted" style="font-size:12px">${fmtDate(s.startedAt)} · ${fmtTime((s.endedAt || s.savedAt || s.startedAt) - s.startedAt)}</div>
          ${s.summary ? `<div style="margin-top:6px">${esc(s.summary.slice(0, 220))}${s.summary.length > 220 ? '…' : ''}</div>` : ''}
        </div>`).join('') || '<p class="muted">No sessions yet.</p>'}</div>`;
    $$('.list .card').forEach((c) => c.addEventListener('click', () => go('session', c.dataset.id)));
  };

  function sessionMarkdown(s) {
    const sm = s.summary || {};
    const li = (a) => (a || []).map((x) => `- ${x}`).join('\n') || '- (none)';
    return `# ${s.title}\n\n${fmtDate(s.startedAt)} · ${s.mode} · ${fmtTime((s.endedAt || s.savedAt || s.startedAt) - s.startedAt)}\n\n## Summary\n${sm.summary || '(none)'}\n\n## Key points\n${li(sm.keyPoints)}\n\n## Action items\n${li(sm.actionItems)}\n\n${sm.feedback ? `## Feedback\n${sm.feedback}\n\n` : ''}## Transcript\n${s.transcript.map((e) => `**[${fmtTime(e.t)}] ${e.speaker === 'me' ? 'Me' : 'Them'}:** ${e.text}`).join('\n\n')}\n\n## AI suggestions\n${s.answers.map((a) => `### ${a.question}\n${a.answer}`).join('\n\n')}\n`;
  }

  routes.session = async (id) => {
    $$('.nav').forEach((b) => b.classList.toggle('active', b.dataset.view === 'sessions'));
    const s = await K.getSession(id);
    if (!s) return go('sessions');
    const sm = s.summary || {};
    const ul = (a) => (a && a.length ? `<ul>${a.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p class="muted">None.</p>');
    view.innerHTML = `
      <div class="row" style="justify-content:space-between"><h1>${esc(s.title)}</h1>
        <div class="row"><button class="btn small" id="resum">Regenerate notes</button><button class="btn small" id="exp">Export .md</button><button class="btn small danger" id="del">Delete</button></div></div>
      <p class="sub">${fmtDate(s.startedAt)} · ${esc(s.mode)} · ${fmtTime((s.endedAt || s.savedAt || s.startedAt) - s.startedAt)} · ${esc(s.model || '')}</p>
      <div class="card"><h2 style="margin-top:0">Summary</h2><p>${esc(sm.summary || 'No notes generated.')}</p>
        <h2>Key points</h2>${ul(sm.keyPoints)}<h2>Action items</h2>${ul(sm.actionItems)}
        ${sm.questionsAsked?.length ? `<h2>Questions asked</h2>${ul(sm.questionsAsked)}` : ''}
        ${sm.feedback ? `<h2>Feedback</h2><p>${esc(sm.feedback)}</p>` : ''}</div>
      <h2>Transcript</h2><div class="card">${s.transcript.map((e) => `<p class="utt ${e.speaker}"><b>${e.speaker === 'me' ? 'Me' : 'Them'}</b><span class="muted">${fmtTime(e.t)}</span> ${esc(e.text)}</p>`).join('') || '<p class="muted">Empty.</p>'}</div>
      <h2>AI suggestions (${s.answers.length})</h2>
      ${s.answers.map((a) => `<div class="answer"><div class="q">${esc(a.question)}</div><div class="body">${Md.render(a.answer)}</div></div>`).join('')}`;
    renderMermaid(view);
    $('#exp').addEventListener('click', async () => { const p = await K.exportSession({ name: s.title, markdown: sessionMarkdown(s) }); if (p) toast('Saved to ' + p); });
    $('#del').addEventListener('click', async () => { if (confirm('Delete this session permanently?')) { await K.deleteSession(s.id); go('sessions'); } });
    $('#resum').addEventListener('click', async (e) => {
      e.target.disabled = true; e.target.textContent = 'Working…';
      try { s.summary = await K.summarize(s); await K.saveSession(s); routes.session(s.id); } catch (err) { toast(errMsg(err), true); e.target.disabled = false; e.target.textContent = 'Regenerate notes'; }
    });
  };

  // ---------- Mock interview ----------
  routes.mock = () => {
    const last = JSON.parse(localStorage.getItem('lastSession') || '{}');
    view.innerHTML = `<h1>Mock interview</h1><p class="sub">Practise with AI-generated questions for the role, answer by voice or text, and get scored feedback.</p>
      <div class="grid">
        <label>Position<input id="mRole" value="${esc(last.role || '')}" /></label>
        <label>Company<input id="mCompany" value="${esc(last.company || '')}" /></label>
        <label>Focus<select id="mKind">${options([['mixed behavioral and technical', 'Mixed'], ['behavioral', 'Behavioral'], ['technical', 'Technical'], ['system design', 'System design']], 'mixed behavioral and technical')}</select></label>
        <label>Questions<select id="mCount">${options([['3', '3'], ['5', '5'], ['8', '8']], '5')}</select></label>
      </div>
      <h2>Job description</h2><textarea id="mJd" rows="6" maxlength="20000">${esc(last.instructions || '')}</textarea>
      <div class="row" style="margin-top:12px"><button class="btn primary" id="mStart">Generate questions</button></div>
      <div id="mock" style="margin-top:18px"></div>`;
    $('#mStart').addEventListener('click', async (e) => {
      const args = { role: $('#mRole').value, company: $('#mCompany').value, jd: $('#mJd').value, count: Number($('#mCount').value), kind: $('#mKind').value };
      e.target.disabled = true; e.target.innerHTML = '<span class="spinner"></span> Generating…';
      try {
        const { questions } = await K.mockQuestions(args);
        runMock(args, (questions || []).slice(0, args.count));
      } catch (err) { toast(errMsg(err), true); }
      e.target.disabled = false; e.target.textContent = 'Regenerate questions';
    });
  };

  function runMock(args, questions) {
    const box = $('#mock');
    const results = [];
    let i = 0;
    const show = () => {
      if (i >= questions.length) {
        const avg = results.reduce((a, r) => a + (Number(r.score) || 0), 0) / (results.length || 1);
        box.innerHTML = `<div class="card"><div class="score">${avg.toFixed(1)} / 10</div><p class="muted">Average across ${results.length} answers.</p>
          ${results.map((r, n) => `<p><b>Q${n + 1}.</b> ${esc(r.question)} — <b>${esc(r.score)}</b>/10</p>`).join('')}</div>`;
        return;
      }
      box.innerHTML = `<div class="card"><div class="muted">Question ${i + 1} of ${questions.length}</div><h2 style="margin-top:4px">${esc(questions[i])}</h2>
        <textarea id="mAns" rows="6" placeholder="Type your answer, or record it."></textarea>
        <div class="row" style="margin-top:8px"><button class="btn" id="mRec">● Record answer</button><button class="btn primary" id="mSubmit">Get feedback</button><button class="btn" id="mSkip">Skip</button></div>
        <div id="mFb" style="margin-top:12px"></div></div>`;
      let recording = null;
      $('#mRec').addEventListener('click', async (e) => {
        try {
          if (!recording) { recording = await KAudio.recordOnce(); e.target.textContent = '■ Stop & transcribe'; return; }
          e.target.disabled = true; e.target.innerHTML = '<span class="spinner"></span> Transcribing…';
          const blob = await recording.stop(); recording = null;
          const text = await K.transcribe({ audio: await blob.arrayBuffer(), mimeType: blob.type, language: 'auto' });
          $('#mAns').value = ($('#mAns').value + ' ' + text).trim();
        } catch (err) { toast(errMsg(err), true); recording = null; }
        e.target.disabled = false; e.target.textContent = '● Record answer';
      });
      $('#mSkip').addEventListener('click', () => { i++; show(); });
      $('#mSubmit').addEventListener('click', async (e) => {
        const ans = $('#mAns').value.trim();
        if (!ans) return toast('Answer first.');
        e.target.disabled = true; e.target.innerHTML = '<span class="spinner"></span> Scoring…';
        try {
          const fb = await K.mockFeedback({ role: args.role, question: questions[i], answer: ans });
          results.push({ question: questions[i], ...fb });
          $('#mFb').innerHTML = `<div class="score">${esc(fb.score)}/10</div>
            <h2>Strengths</h2><ul>${(fb.strengths || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
            <h2>Improve</h2><ul>${(fb.improvements || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
            <h2>Stronger answer</h2><div class="answer"><div class="body">${Md.render(fb.betterAnswer || '')}</div></div>
            <button class="btn primary" id="mNext">${i + 1 < questions.length ? 'Next question' : 'See results'}</button>`;
          $('#mNext').addEventListener('click', () => { i++; show(); });
          e.target.remove();
        } catch (err) { toast(errMsg(err), true); e.target.disabled = false; e.target.textContent = 'Get feedback'; }
      });
    };
    show();
  }

  // ---------- ATS check ----------
  routes.ats = () => {
    view.innerHTML = `<h1>Resume ATS check</h1><p class="sub">Compares your saved resume to a job description: keyword coverage plus AI review and fixes.</p>
      <textarea id="aJd" rows="10" maxlength="20000" placeholder="Paste the job description"></textarea>
      <div class="row" style="margin-top:10px"><button class="btn primary" id="aGo">Score my resume</button></div><div id="aOut" style="margin-top:18px"></div>`;
    $('#aGo').addEventListener('click', async (e) => {
      const jd = $('#aJd').value.trim();
      if (!jd) return toast('Paste a job description.');
      e.target.disabled = true; e.target.innerHTML = '<span class="spinner"></span> Scoring…';
      try {
        const { keywordReport: k, review: r } = await K.atsScore({ jd });
        $('#aOut').innerHTML = `<div class="grid">
            <div class="card"><div class="muted">Keyword match</div><div class="score">${k.score}%</div></div>
            ${r && !r.error ? `<div class="card"><div class="muted">AI overall</div><div class="score">${esc(r.overall)}</div><div>${esc(r.verdict || '')}</div></div>` : ''}
          </div>
          <h2>Matched</h2><div>${k.matched.map((x) => `<span class="tag ok">${esc(x)}</span>`).join('') || '<span class="muted">none</span>'}</div>
          <h2>Missing</h2><div>${k.missing.map((x) => `<span class="tag miss">${esc(x)}</span>`).join('') || '<span class="muted">none</span>'}</div>
          ${r?.error ? `<div class="notice">AI review unavailable: ${esc(r.error)}</div>` : ''}
          ${r?.fixes ? `<h2>Suggested fixes</h2><ol>${r.fixes.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}
          ${r?.rewrittenSummary ? `<h2>Tailored summary</h2><div class="card">${esc(r.rewrittenSummary)}</div>` : ''}`;
      } catch (err) { toast(errMsg(err), true); }
      e.target.disabled = false; e.target.textContent = 'Score my resume';
    });
  };

  // ---------- Profile ----------
  routes.profile = async () => {
    const p = await K.getProfile();
    view.innerHTML = `<h1>Profile &amp; resume</h1><p class="sub">Used to personalise every answer. Stored locally on this computer.</p>
      <div class="grid"><label>Name<input id="pName" value="${esc(p.name)}" /></label><label>Headline<input id="pHead" value="${esc(p.headline)}" placeholder="Backend engineer, 6 yrs, fintech" /></label></div>
      <h2>Key skills</h2><textarea id="pSkills" rows="3" placeholder="Go, Kafka, PostgreSQL, AWS, system design…">${esc(p.skills)}</textarea>
      <div class="row" style="justify-content:space-between"><h2>Resume</h2><button class="btn small" id="pImport">Import PDF / TXT</button></div>
      <textarea id="pResume" rows="18" placeholder="Paste your resume, or import a file.">${esc(p.resume)}</textarea>
      <div class="row" style="margin-top:12px"><button class="btn primary" id="pSave">Save profile</button></div>`;
    $('#pImport').addEventListener('click', async () => {
      try { const t = await K.importResume(); if (t != null) { $('#pResume').value = t; toast('Resume imported. Review it, then save.'); } } catch (e) { toast(errMsg(e), true); }
    });
    $('#pSave').addEventListener('click', async () => {
      await K.saveProfile({ name: $('#pName').value, headline: $('#pHead').value, skills: $('#pSkills').value, resume: $('#pResume').value });
      toast('Profile saved.');
    });
  };

  // ---------- Settings ----------
  routes.settings = () => {
    const s = settings;
    view.innerHTML = `<h1>Settings</h1><p class="sub">Type any AI service: its name, your API key and the model. Keys are encrypted with your OS keychain.</p>
      <h2>AI for answers</h2>
      <div class="grid">
        <label>API name<input id="aName" value="${esc(s.aiName)}" placeholder="e.g. openai, claude, gemini, groq, deepseek, openrouter, ollama" /></label>
        <label>API key<input type="password" id="aKey" value="${esc(s.aiKey)}" placeholder="paste your key" autocomplete="off" /></label>
        <label>Model<input id="aModel" value="${esc(s.aiModel)}" placeholder="e.g. gpt-5, claude-opus-5-5, gemini-2.5-flash" /></label>
        <label>Base URL <span class="muted">(custom APIs only)</span><input id="aUrl" value="${esc(s.aiBaseUrl)}" placeholder="https://api.example.com/v1" /></label>
      </div>
      <div class="row" style="margin-top:10px"><button class="btn" id="aTest">Test connection</button><span id="aTestMsg" class="muted"></span></div>
      <p class="muted" style="font-size:12px">Known names fill in the URL for you: openai, anthropic/claude, google/gemini, groq, deepseek, openrouter, mistral, together, xai/grok, perplexity, fireworks, ollama, lm studio.
        Any other service that offers an OpenAI-compatible API works too: just add its base URL.</p>

      <h2>Transcription (speech to text)</h2>
      <label class="check"><input type="checkbox" id="tSame" ${s.sttSameAsAi ? 'checked' : ''}/> Use the same API as above (works for OpenAI and Groq)</label>
      <div class="grid" id="tFields" style="margin-top:10px">
        <label>API name<input id="tName" value="${esc(s.sttName)}" placeholder="e.g. openai, groq" /></label>
        <label>API key<input type="password" id="tKey" value="${esc(s.sttKey)}" autocomplete="off" /></label>
        <label>Model <span class="muted">(blank = default)</span><input id="tModel" value="${esc(s.sttModel)}" placeholder="e.g. gpt-4o-transcribe, whisper-large-v3-turbo" /></label>
        <label>Base URL <span class="muted">(optional)</span><input id="tUrl" value="${esc(s.sttBaseUrl)}" placeholder="https://api.example.com/v1" /></label>
      </div>
      <p class="muted" id="connInfo" style="font-size:12px"></p>

      <h2>Answer panel</h2><div class="grid">
        <label>Text size <input type="range" id="sFs" min="13" max="30" step="1" value="${esc(s.overlayFontSize)}" /></label>
        <label>Opacity <input type="range" id="sOp" min="0.4" max="1" step="0.02" value="${esc(s.overlayOpacity)}" /></label>
        <label>Speed vs. depth (Claude models)<select id="sEffort">${options([['low', 'Fastest'], ['medium', 'Balanced'], ['high', 'Most thorough']], s.effort)}</select></label>
      </div>
      <h2>Keyboard shortcuts</h2>
      <p class="muted" style="font-size:12px;margin-top:0">Active only during a live session, so they never interfere with other apps otherwise. Click a shortcut, then press the new key combination (Esc cancels).</p>
      <div class="hk-table">${Hotkeys.ACTIONS.map((a) => `
        <div class="hk-row"><span>${esc(a.label)}</span>
          <button type="button" class="btn small hk" data-id="${a.id}" data-accel="${esc(Hotkeys.resolve(s.hotkeys)[a.id])}"></button>
          <span class="hk-err" data-id="${a.id}"></span></div>`).join('')}
      </div>
      <div class="row" style="margin-top:8px"><button class="btn small" id="hkReset" type="button">Reset shortcuts to defaults</button></div>

      <h2>General</h2>
      <div class="row">
        <button class="btn small" id="resetPanel" type="button">Reset answer panel position</button>
        <button class="btn small" id="rerunWizard" type="button">Run the setup wizard again</button>
      </div>
      <div class="row" style="margin-top:16px"><button class="btn primary" id="sSave">Save settings</button></div>`;
    // ---- hotkey editor ----
    const hkButtons = $$('.hk');
    const paintHk = (b) => { b.textContent = Hotkeys.format(b.dataset.accel, isMac); };
    hkButtons.forEach(paintHk);
    const hkMap = () => Object.fromEntries(hkButtons.map((b) => [b.dataset.id, b.dataset.accel]));
    async function checkHk() {
      const errors = Hotkeys.validate(hkMap());
      let taken = {};
      try { taken = await K.checkHotkeys(hkMap()); } catch {}
      $$('.hk-err').forEach((el) => {
        const id = el.dataset.id;
        el.textContent = errors[id] || taken[id] || '';
        el.className = 'hk-err' + (errors[id] ? ' bad' : taken[id] ? ' warn' : '');
      });
      return errors;
    }
    let capturing = null;
    function stopCapture() {
      if (!capturing) return;
      capturing.classList.remove('capturing');
      paintHk(capturing);
      capturing = null;
      window.removeEventListener('keydown', onKey, true);
    }
    function onKey(e) {
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) return stopCapture();
      const accel = Hotkeys.fromKeyEvent(e, isMac);
      if (!accel) { // only modifiers so far: show them
        capturing.textContent = [isMac ? (e.metaKey ? '⌘' : '') : (e.ctrlKey ? 'Ctrl+' : ''), e.altKey ? (isMac ? '⌥' : 'Alt+') : '', e.shiftKey ? (isMac ? '⇧' : 'Shift+') : ''].join('') + '…';
        return;
      }
      capturing.dataset.accel = accel;
      stopCapture();
      checkHk();
    }
    hkButtons.forEach((b) => b.addEventListener('click', () => {
      stopCapture();
      capturing = b;
      b.classList.add('capturing');
      b.textContent = 'Press keys…';
      window.addEventListener('keydown', onKey, true);
    }));
    $('#hkReset').addEventListener('click', () => { hkButtons.forEach((b) => { b.dataset.accel = Hotkeys.DEFAULTS[b.dataset.id]; paintHk(b); }); checkHk(); });
    checkHk();
    $('#resetPanel').addEventListener('click', async () => { await K.resetOverlayLayouts(); toast('The answer panel will start at the top centre again.'); });
    $('#rerunWizard').addEventListener('click', () => go('welcome'));
    const syncSame = () => { $('#tFields').style.display = $('#tSame').checked ? 'none' : ''; };
    $('#tSame').addEventListener('change', syncSame); syncSame();
    const collect = () => ({
      aiName: $('#aName').value.trim(), aiKey: $('#aKey').value.trim(), aiModel: $('#aModel').value.trim(), aiBaseUrl: $('#aUrl').value.trim(),
      sttSameAsAi: $('#tSame').checked, sttName: $('#tName').value.trim(), sttKey: $('#tKey').value.trim(),
      sttModel: $('#tModel').value.trim(), sttBaseUrl: $('#tUrl').value.trim(),
      overlayFontSize: Number($('#sFs').value), overlayOpacity: Number($('#sOp').value), effort: $('#sEffort').value,
    });
    const showInfo = async () => {
      const c = await K.describeConnection();
      $('#connInfo').innerHTML = `Answers: ${c.ai.ok ? `${esc(c.ai.label)} · ${esc(c.ai.model)}${c.ai.baseUrl ? ' · ' + esc(c.ai.baseUrl) : ''}` : `<span style="color:var(--bad)">${esc(c.ai.error)}</span>`}<br/>
        Transcription: ${c.stt.ok ? `${esc(c.stt.label)} · ${esc(c.stt.model)} · ${esc(c.stt.baseUrl)}` : `<span style="color:var(--bad)">${esc(c.stt.error)}</span>`}`;
    };
    showInfo();
    const save = async () => { settings = await K.saveSettings(collect()); await showInfo(); };
    $('#sSave').addEventListener('click', async () => {
      const errors = await checkHk();
      if (Object.keys(errors).length) return toast('Fix the highlighted shortcuts first.', true);
      await save();
      settings = await K.saveSettings({ hotkeys: hkMap() });
      renderSidebarHotkeys();
      toast('Settings saved.');
    });
    $('#aTest').addEventListener('click', async (e) => {
      e.target.disabled = true; $('#aTestMsg').innerHTML = '<span class="spinner"></span> Testing…';
      try {
        await save();
        const r = await K.testConnection();
        $('#aTestMsg').innerHTML = `<span style="color:var(--good)">Connected to ${esc(r.label)} · ${esc(r.model)} in ${(r.ms / 1000).toFixed(1)}s</span>`;
      } catch (err) { $('#aTestMsg').innerHTML = `<span style="color:var(--bad)">${esc(errMsg(err))}</span>`; }
      e.target.disabled = false;
    });
  };

  // ---------- shared API for prep.js / wizard.js, then boot ----------
  window.App = {
    K, $, $$, esc, toast, go, routes, options, errMsg, fmtDate, uid, isMac, LANGUAGES,
    mountAudioCheck, audioInputs, sourceOptions, renderSidebarHotkeys, stopAudioTest,
    settings: () => settings,
    reloadSettings: loadSettings,
  };
  window.addEventListener('DOMContentLoaded', async () => {
    await loadSettings();
    renderSidebarHotkeys();
    go(settings.onboarded ? 'home' : 'welcome');
  });
})();
