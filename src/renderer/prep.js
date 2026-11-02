/* Interview prep packs + the personal story bank. Registers routes on window.App. */
(() => {
  const { K, $, $$, esc, toast, go, routes, errMsg, fmtDate, uid } = window.App;

  const CATEGORIES = ['intro', 'behavioral', 'technical', 'role', 'company', 'situational', 'closing'];
  const CAT_LABEL = { intro: 'Intro', behavioral: 'Behavioral', technical: 'Technical', role: 'Role', company: 'Company & motivation', situational: 'Situational', closing: 'Questions to ask them' };
  const hasPlaceholder = (t) => /\[add:[^\]]*\]/i.test(t || '');

  function debounce(fn, ms) {
    let t;
    const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
    d.flush = (...a) => { clearTimeout(t); return fn(...a); };
    return d;
  }

  function savedFlash(el) {
    if (!el) return;
    el.textContent = 'Saved';
    el.classList.add('on');
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('on'), 1200);
  }

  // ---------- list of prep packs ----------
  routes.prep = async () => {
    const [packs, stories, profile] = await Promise.all([K.listPrep(), K.getStories(), K.getProfile()]);
    const approvedStories = stories.filter((x) => x.approved).length;
    $('#view').innerHTML = `
      <h1>Interview prep</h1>
      <p class="sub">Predict the questions for a specific interview, draft your answers from your real experience, and approve them.
        During the interview, an approved answer appears <b>instantly</b> when its question comes up.</p>
      ${!profile.resume ? '<div class="notice">Add your resume under <b>Profile &amp; resume</b> first: everything here is built from it.</div>' : ''}
      <div class="row" style="margin-bottom:16px">
        <button class="btn primary" id="newPack" ${profile.resume ? '' : 'disabled'}>New prep pack</button>
        <button class="btn" id="toStories">Story bank · ${stories.length} stories, ${approvedStories} approved</button>
      </div>
      <div class="list">${packs.map((p) => `
        <div class="card" data-id="${esc(p.id)}">
          <div class="row" style="justify-content:space-between"><b>${esc([p.company, p.role].filter(Boolean).join(' · ') || 'Untitled')}</b>
            <span class="muted" style="font-size:12px">${esc(fmtDate(p.updatedAt))}</span></div>
          <div class="progress"><i style="width:${p.total ? Math.round((p.approved / p.total) * 100) : 0}%"></i></div>
          <div class="muted" style="font-size:12px">${p.approved} of ${p.total} answers approved</div>
        </div>`).join('') || '<p class="muted">No prep packs yet. Create one for your next interview.</p>'}</div>`;
    $('#newPack').addEventListener('click', () => go('prep-new'));
    $('#toStories').addEventListener('click', () => go('stories'));
    $$('.list .card').forEach((c) => c.addEventListener('click', () => go('prep-pack', c.dataset.id)));
  };

  // ---------- create a pack ----------
  routes['prep-new'] = async () => {
    const [stories, profile] = await Promise.all([K.getStories(), K.getProfile()]);
    const last = JSON.parse(localStorage.getItem('lastSession') || '{}');
    $$('.nav').forEach((b) => b.classList.toggle('active', b.dataset.view === 'prep'));
    $('#view').innerHTML = `
      <h1>New prep pack</h1>
      <p class="sub">Kestrel reads your resume and the job description, predicts the most likely questions, and drafts an answer for each from your real experience. You review and approve them next.</p>
      <div class="grid">
        <label>Company<input id="pCompany" value="${esc(last.company || '')}" placeholder="Acme Corp" /></label>
        <label>Position<input id="pRole" value="${esc(last.role || '')}" placeholder="Senior Backend Engineer" /></label>
        <label>How many questions<select id="pCount"><option>20</option><option selected>25</option><option>30</option></select></label>
      </div>
      <h2>Job description</h2>
      <textarea id="pJd" rows="10" maxlength="20000" placeholder="Paste the full job description. The more detail, the better the predictions.">${esc(last.instructions || '')}</textarea>
      <label class="check" style="margin:10px 0"><input type="checkbox" id="pStories" ${stories.length ? '' : 'checked'} />
        ${stories.length ? `Also add new stories from my resume to my story bank (you have ${stories.length})` : 'Build my story bank from my resume first (recommended)'}</label>
      <div class="row"><button class="btn primary" id="pGo" ${profile.resume ? '' : 'disabled'}>Generate prep pack</button><button class="btn" id="pCancel">Cancel</button></div>
      <div id="pSteps" class="steps"></div>`;
    $('#pCancel').addEventListener('click', () => go('prep'));
    $('#pGo').addEventListener('click', async (e) => {
      const args = { company: $('#pCompany').value.trim(), role: $('#pRole').value.trim(), jd: $('#pJd').value, count: Number($('#pCount').value) };
      if (!args.role && !args.jd.trim()) return toast('Add at least the position or the job description.', true);
      e.target.disabled = true;
      const steps = $('#pSteps');
      const step = (text) => {
        const el = document.createElement('div');
        el.className = 'step';
        el.innerHTML = `<span class="spinner"></span> ${esc(text)}`;
        steps.appendChild(el);
        return { done: (t) => { el.innerHTML = `<span class="ok">✓</span> ${esc(t || text)}`; }, fail: (t) => { el.innerHTML = `<span class="bad">✕</span> ${esc(t)}`; } };
      };
      try {
        if ($('#pStories').checked) {
          const s1 = step('Reading your resume and drafting STAR stories…');
          const before = (await K.getStories()).length;
          const after = (await K.storiesFromResume()).length;
          s1.done(`Story bank: ${after - before} new stories drafted (${after} total)`);
        }
        const s2 = step(`Predicting ${args.count} likely questions and drafting your answers… (about a minute)`);
        const pack = await K.generatePrep(args);
        s2.done(`${pack.questions.length} questions ready for review`);
        go('prep-pack', pack.id);
      } catch (err) {
        step('').fail(errMsg(err));
        e.target.disabled = false;
      }
    });
  };

  // ---------- review a pack ----------
  routes['prep-pack'] = async (id) => {
    const [pack, stories] = await Promise.all([K.getPrep(id), K.getStories()]);
    if (!pack) return go('prep');
    $$('.nav').forEach((b) => b.classList.toggle('active', b.dataset.view === 'prep'));
    let filter = 'all';
    const view = $('#view');
    const persist = debounce(async () => { await K.savePrep(pack); savedFlash($('#savedFlag')); renderStats(); }, 500);

    function renderStats() {
      const ok = pack.questions.filter((q) => q.approved).length;
      $('#stats').textContent = `${ok} of ${pack.questions.length} approved`;
      $('#bar').style.width = (pack.questions.length ? Math.round((ok / pack.questions.length) * 100) : 0) + '%';
    }

    function card(q) {
      const placeholder = hasPlaceholder(q.answer);
      return `<div class="card qa ${q.approved ? 'approved' : ''}" data-id="${esc(q.id)}">
        <div class="row" style="justify-content:space-between;flex-wrap:nowrap;gap:10px">
          <input class="qa-q" value="${esc(q.question)}" placeholder="Question" />
          <select class="qa-cat">${CATEGORIES.map((c) => `<option value="${c}" ${c === q.category ? 'selected' : ''}>${esc(CAT_LABEL[c])}</option>`).join('')}</select>
        </div>
        ${q.why ? `<div class="muted" style="font-size:12px;margin:4px 0">Why it's likely: ${esc(q.why)}</div>` : ''}
        <label style="margin:6px 0">Story used<select class="qa-story"><option value="">None</option>
          ${stories.map((st) => `<option value="${esc(st.id)}" ${st.id === q.storyId ? 'selected' : ''}>${esc(st.title)}${st.approved ? '' : ' (not approved yet)'}</option>`).join('')}</select></label>
        <textarea class="qa-a" rows="5" placeholder="Your answer, in your own words">${esc(q.answer)}</textarea>
        <div class="row" style="justify-content:space-between;margin-top:6px">
          <label class="check"><input type="checkbox" class="qa-ok" ${q.approved ? 'checked' : ''}/> Approved: show this live when the question comes up</label>
          <span class="row">${placeholder ? '<span class="warn-tag">Fill in the [add: …] parts</span>' : ''}<button class="btn small danger qa-del" type="button">Remove</button></span>
        </div>
      </div>`;
    }

    function renderList() {
      const shown = pack.questions.filter((q) => filter === 'all' || q.category === filter);
      $('#qaList').innerHTML = shown.map(card).join('') || '<p class="muted">No questions in this category.</p>';
    }

    view.innerHTML = `
      <div class="row" style="justify-content:space-between">
        <div><h1>${esc([pack.company, pack.role].filter(Boolean).join(' · ') || 'Prep pack')}</h1>
          <div class="row"><div class="progress" style="width:200px"><i id="bar"></i></div><span class="muted" id="stats"></span><span class="saved" id="savedFlag"></span></div></div>
        <div class="row">
          <button class="btn primary" id="useIt">Use in a session</button>
          <button class="btn" id="approveAll">Approve all</button>
          <button class="btn" id="addQ">Add question</button>
          <button class="btn danger" id="delPack">Delete</button>
        </div>
      </div>
      <p class="sub" style="margin-top:10px">Edit each answer until it sounds like you, then tick <b>Approved</b>. Only approved answers are used live, and an approved answer appears instantly when its question is asked.</p>
      <div class="chips" id="chips">${['all', ...CATEGORIES].map((c) => {
        const n = c === 'all' ? pack.questions.length : pack.questions.filter((q) => q.category === c).length;
        return n ? `<button class="chip ${c === filter ? 'on' : ''}" data-cat="${c}">${esc(c === 'all' ? 'All' : CAT_LABEL[c])} · ${n}</button>` : '';
      }).join('')}</div>
      <div id="qaList" class="list"></div>`;
    renderStats();
    renderList();

    $('#chips').addEventListener('click', (e) => {
      const c = e.target.dataset.cat; if (!c) return;
      filter = c;
      $$('.chip').forEach((b) => b.classList.toggle('on', b.dataset.cat === c));
      renderList();
    });
    const qOf = (el) => pack.questions.find((q) => q.id === el.closest('.qa')?.dataset.id);
    $('#qaList').addEventListener('input', (e) => {
      const q = qOf(e.target); if (!q) return;
      if (e.target.matches('.qa-q')) q.question = e.target.value;
      if (e.target.matches('.qa-a')) q.answer = e.target.value;
      persist();
    });
    $('#qaList').addEventListener('change', (e) => {
      const q = qOf(e.target); if (!q) return;
      if (e.target.matches('.qa-cat')) q.category = e.target.value;
      if (e.target.matches('.qa-story')) q.storyId = e.target.value;
      if (e.target.matches('.qa-ok')) {
        if (e.target.checked && !q.answer.trim()) { e.target.checked = false; return toast('Write an answer before approving it.', true); }
        if (e.target.checked && hasPlaceholder(q.answer) && !confirm('This answer still has [add: …] placeholders. Approve it anyway?')) { e.target.checked = false; return; }
        q.approved = e.target.checked;
        e.target.closest('.qa').classList.toggle('approved', q.approved);
      }
      persist();
    });
    $('#qaList').addEventListener('click', (e) => {
      if (!e.target.matches('.qa-del')) return;
      const q = qOf(e.target);
      if (!q || !confirm('Remove this question?')) return;
      pack.questions = pack.questions.filter((x) => x !== q);
      persist.flush();
      renderList();
    });
    $('#approveAll').addEventListener('click', () => {
      const ready = pack.questions.filter((q) => q.answer.trim() && !hasPlaceholder(q.answer));
      const skipped = pack.questions.filter((q) => !q.approved).length - ready.filter((q) => !q.approved).length;
      ready.forEach((q) => { q.approved = true; });
      persist.flush();
      renderList();
      toast(skipped ? `Approved ${ready.length}. ${skipped} still need your input ([add: …] or empty).` : 'All answers approved.');
    });
    $('#addQ').addEventListener('click', () => {
      pack.questions.unshift({ id: uid(), question: '', category: filter === 'all' ? 'role' : filter, why: '', storyId: '', answer: '', approved: false });
      persist();
      renderList();
      $('.qa-q')?.focus();
    });
    $('#delPack').addEventListener('click', async () => {
      if (!confirm('Delete this prep pack?')) return;
      await K.deletePrep(pack.id);
      go('prep');
    });
    $('#useIt').addEventListener('click', async () => {
      await persist.flush();
      const last = JSON.parse(localStorage.getItem('lastSession') || '{}');
      Object.assign(last, { prepId: pack.id, company: pack.company, role: pack.role, mode: 'interview' });
      if (pack.jd) last.instructions = pack.jd.slice(0, 20000);
      localStorage.setItem('lastSession', JSON.stringify(last));
      go('home');
    });
  };

  // ---------- story bank ----------
  routes.stories = async () => {
    let stories = await K.getStories();
    const profile = await K.getProfile();
    const persist = debounce(async () => { await K.saveStories(stories); savedFlash($('#savedFlag')); }, 500);

    function card(st) {
      const placeholder = ['situation', 'task', 'action', 'result'].some((f) => hasPlaceholder(st[f]));
      return `<div class="card story ${st.approved ? 'approved' : ''}" data-id="${esc(st.id)}">
        <div class="row" style="flex-wrap:nowrap;gap:10px">
          <input class="st-title" value="${esc(st.title)}" placeholder="Short memorable title, e.g. 'Payments outage at Foo'" />
          <input class="st-skills" value="${esc((st.skills || []).join(', '))}" placeholder="Skills shown: leadership, Kafka…" />
        </div>
        <div class="star">
          ${[['situation', 'Situation', 'Where and when; what was going on?'], ['task', 'Task', 'What were you responsible for?'],
            ['action', 'Action', 'What did YOU do, step by step?'], ['result', 'Result', 'What changed? Numbers if you have them.']]
            .map(([f, l, ph]) => `<label>${l}<textarea class="st-f" data-f="${f}" rows="3" placeholder="${esc(ph)}">${esc(st[f] || '')}</textarea></label>`).join('')}
        </div>
        <div class="row" style="justify-content:space-between;margin-top:6px">
          <label class="check"><input type="checkbox" class="st-ok" ${st.approved ? 'checked' : ''}/> Approved: use this story in live answers</label>
          <span class="row">${placeholder ? '<span class="warn-tag">Fill in the [add: …] parts</span>' : ''}<button class="btn small danger st-del" type="button">Delete</button></span>
        </div>
      </div>`;
    }

    function render() {
      const ok = stories.filter((x) => x.approved).length;
      $('#view').innerHTML = `
        <div class="row" style="justify-content:space-between">
          <div><h1>Story bank</h1><span class="muted">${stories.length} stories · ${ok} approved</span> <span class="saved" id="savedFlag"></span></div>
          <div class="row">
            <button class="btn primary" id="fromResume" ${profile.resume ? '' : 'disabled'}>Draft stories from my resume</button>
            <button class="btn" id="addStory">Add a story</button>
          </div>
        </div>
        <p class="sub" style="margin-top:10px">Your real experiences in STAR form (Situation, Task, Action, Result). Kestrel uses <b>approved</b> stories for behavioral questions, keeping your facts and wording. Drafts never invent facts; they leave <code>[add: …]</code> where your input is needed.</p>
        <div class="list" id="stList">${stories.map(card).join('') || '<p class="muted">No stories yet. Draft them from your resume, or add your own.</p>'}</div>`;
      bind();
    }

    function bind() {
      const sOf = (el) => stories.find((x) => x.id === el.closest('.story')?.dataset.id);
      $('#stList').addEventListener('input', (e) => {
        const st = sOf(e.target); if (!st) return;
        if (e.target.matches('.st-title')) st.title = e.target.value;
        if (e.target.matches('.st-skills')) st.skills = e.target.value.split(',').map((x) => x.trim()).filter(Boolean);
        if (e.target.matches('.st-f')) st[e.target.dataset.f] = e.target.value;
        persist();
      });
      $('#stList').addEventListener('change', (e) => {
        if (!e.target.matches('.st-ok')) return;
        const st = sOf(e.target);
        const ph = ['situation', 'task', 'action', 'result'].some((f) => hasPlaceholder(st[f]));
        if (e.target.checked && ph && !confirm('This story still has [add: …] placeholders. Approve it anyway?')) { e.target.checked = false; return; }
        st.approved = e.target.checked;
        e.target.closest('.story').classList.toggle('approved', st.approved);
        persist();
      });
      $('#stList').addEventListener('click', (e) => {
        if (!e.target.matches('.st-del')) return;
        const st = sOf(e.target);
        if (!st || !confirm(`Delete "${st.title}"?`)) return;
        stories = stories.filter((x) => x !== st);
        persist.flush();
        render();
      });
      $('#addStory').addEventListener('click', () => {
        stories.unshift({ id: uid(), title: '', situation: '', task: '', action: '', result: '', skills: [], approved: false, source: 'manual', createdAt: Date.now() });
        persist();
        render();
        $('.st-title')?.focus();
      });
      $('#fromResume').addEventListener('click', async (e) => {
        e.target.disabled = true;
        e.target.innerHTML = '<span class="spinner"></span> Drafting from your resume…';
        try {
          await persist.flush();
          const before = stories.length;
          stories = await K.storiesFromResume();
          render();
          toast(`${stories.length - before} new stories drafted. Review and approve them.`);
        } catch (err) {
          toast(errMsg(err), true);
          e.target.disabled = false;
          e.target.textContent = 'Draft stories from my resume';
        }
      });
    }

    render();
  };
})();
