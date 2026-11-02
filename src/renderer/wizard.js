/* First-run setup wizard: AI connection -> transcription -> audio check -> resume -> ready. */
(() => {
  const App = window.App;
  const { K, $, $$, esc, toast, go, routes, errMsg, LANGUAGES, options } = App;

  // Shortcuts that only fill the text fields; any other API can still be typed in.
  const QUICK = [
    ['OpenAI', 'openai', 'gpt-5'], ['Claude', 'claude', 'claude-opus-5-5'], ['Gemini', 'gemini', 'gemini-2.5-flash'],
    ['Groq', 'groq', 'llama-3.3-70b-versatile'], ['DeepSeek', 'deepseek', 'deepseek-chat'], ['OpenRouter', 'openrouter', 'anthropic/claude-opus-5-5'],
  ];
  const STEPS = ['Welcome', 'AI service', 'Transcription', 'Audio check', 'Your resume', 'Ready'];

  routes.welcome = async () => {
    const st = { step: 0, aiTested: false, heard: { them: false, me: false }, check: null };
    const view = $('#view');

    const frame = (inner, { back = true, next = 'Continue', nextId = 'wNext', skip = '' } = {}) => `
      <div class="wizard-wrap">
        <div class="wizard-head">
          <div class="brand"><span class="logo">◆</span> Kestrel setup</div>
          <div class="wsteps">${STEPS.slice(1).map((n, i) => `<span class="${i + 1 < st.step ? 'done' : i + 1 === st.step ? 'on' : ''}">${i + 1}. ${esc(n)}</span>`).join('')}</div>
        </div>
        <div class="wizard-body">${inner}</div>
        <div class="wizard-foot">
          ${back ? '<button class="btn" id="wBack" type="button">Back</button>' : '<span></span>'}
          <span class="row">${skip ? `<button class="btn link" id="wSkip" type="button">${esc(skip)}</button>` : ''}
            ${next ? `<button class="btn primary" id="${nextId}" type="button">${esc(next)}</button>` : ''}</span>
        </div>
      </div>`;

    function goStep(n) {
      st.check?.stop();
      st.check = null;
      st.step = n;
      render();
    }

    async function render() {
      const s = await K.getSettings();
      const profile = await K.getProfile();
      if (st.step === 0) {
        view.innerHTML = frame(`
          <h1 style="font-size:26px">Welcome to Kestrel</h1>
          <p class="sub" style="font-size:15px">Let's get you ready in about two minutes. You'll:</p>
          <ol class="wlist">
            <li><b>Connect an AI service</b>: type its name, your API key and a model.</li>
            <li><b>Set up transcription</b> so Kestrel can hear the call.</li>
            <li><b>Check your audio</b>: both sides of the call, live.</li>
            <li><b>Add your resume</b> so answers are about <i>you</i>.</li>
          </ol>`, { back: false, next: 'Get started', skip: 'Skip setup' });
      } else if (st.step === 1) {
        view.innerHTML = frame(`
          <h1>Which AI service should write your answers?</h1>
          <p class="sub">Type any service. These buttons just fill in the fields for popular ones.</p>
          <div class="chips">${QUICK.map(([l, n, m]) => `<button class="chip" type="button" data-n="${n}" data-m="${esc(m)}">${esc(l)}</button>`).join('')}</div>
          <div class="grid" style="margin-top:12px">
            <label>API name<input id="aName" value="${esc(s.aiName)}" placeholder="e.g. openai, claude, groq, my-company-llm" /></label>
            <label>API key<input id="aKey" type="password" value="${esc(s.aiKey)}" placeholder="paste your key" autocomplete="off" /></label>
            <label>Model<input id="aModel" value="${esc(s.aiModel)}" placeholder="e.g. gpt-5" /></label>
            <label>Base URL <span class="muted">(only for services not listed)</span><input id="aUrl" value="${esc(s.aiBaseUrl)}" placeholder="https://api.example.com/v1" /></label>
          </div>
          <div class="row" style="margin-top:12px"><button class="btn" id="aTest" type="button">Test connection</button><span id="aMsg" class="muted"></span></div>`,
        { next: 'Continue', skip: 'Continue without testing' });
        $$('.chip').forEach((b) => b.addEventListener('click', () => {
          $('#aName').value = b.dataset.n;
          if (!$('#aModel').value.trim() || QUICK.some((q) => q[2] === $('#aModel').value.trim())) $('#aModel').value = b.dataset.m;
          $('#aUrl').value = '';
          $('#aKey').focus();
        }));
        const saveAi = () => K.saveSettings({ aiName: $('#aName').value.trim(), aiKey: $('#aKey').value.trim(), aiModel: $('#aModel').value.trim(), aiBaseUrl: $('#aUrl').value.trim() });
        $('#aTest').addEventListener('click', async (e) => {
          e.target.disabled = true;
          $('#aMsg').innerHTML = '<span class="spinner"></span> Testing…';
          try {
            await saveAi();
            const r = await K.testConnection();
            st.aiTested = true;
            $('#aMsg').innerHTML = `<span style="color:var(--good)">✓ Connected to ${esc(r.label)} · ${esc(r.model)} in ${(r.ms / 1000).toFixed(1)}s</span>`;
          } catch (err) { $('#aMsg').innerHTML = `<span style="color:var(--bad)">${esc(errMsg(err))}</span>`; }
          e.target.disabled = false;
        });
        $('#wNext').addEventListener('click', async () => {
          await saveAi();
          const c = await K.describeConnection();
          if (!c.ai.ok) return toast(c.ai.error, true);
          if (!st.aiTested) {
            $('#aTest').click();
            return toast('Testing your connection first…');
          }
          goStep(2);
        });
        $('#wSkip').addEventListener('click', async () => { await saveAi(); goStep(2); });
      } else if (st.step === 2) {
        const c = await K.describeConnection();
        const separate = !s.sttSameAsAi || !c.stt.ok;
        view.innerHTML = frame(`
          <h1>Transcription: turning speech into text</h1>
          ${s.sttSameAsAi && c.stt.ok
            ? `<div class="okbox">✓ <b>${esc(c.stt.label)}</b> can also transcribe speech (model <code>${esc(c.stt.model)}</code>). Nothing else to do.</div>`
            : `<div class="notice">${esc(c.ai.label || 'Your AI service')} can't transcribe audio. Add a service that can, for example <b>OpenAI</b> (model <code>gpt-4o-transcribe</code>) or <b>Groq</b> (<code>whisper-large-v3-turbo</code>, fast and cheap).</div>`}
          <label class="check" style="margin:12px 0"><input type="checkbox" id="tSep" ${separate ? 'checked' : ''}/> Use a different service for transcription</label>
          <div class="grid" id="tFields" style="${separate ? '' : 'display:none'}">
            <label>API name<input id="tName" value="${esc(s.sttName)}" placeholder="openai or groq" /></label>
            <label>API key<input id="tKey" type="password" value="${esc(s.sttKey)}" autocomplete="off" /></label>
            <label>Model <span class="muted">(blank = default)</span><input id="tModel" value="${esc(s.sttModel)}" /></label>
            <label>Base URL <span class="muted">(optional)</span><input id="tUrl" value="${esc(s.sttBaseUrl)}" /></label>
          </div>
          <p class="muted" id="tInfo" style="font-size:12px"></p>`);
        $('#tSep').addEventListener('change', (e) => { $('#tFields').style.display = e.target.checked ? '' : 'none'; });
        $('#wNext').addEventListener('click', async () => {
          await K.saveSettings({
            sttSameAsAi: !$('#tSep').checked, sttName: $('#tName').value.trim(), sttKey: $('#tKey').value.trim(),
            sttModel: $('#tModel').value.trim(), sttBaseUrl: $('#tUrl').value.trim(),
          });
          const c2 = await K.describeConnection();
          if (!c2.stt.ok) { $('#tInfo').innerHTML = `<span style="color:var(--bad)">${esc(c2.stt.error)}</span>`; return; }
          goStep(3);
        });
      } else if (st.step === 3) {
        const inputs = await App.audioInputs();
        const last = JSON.parse(localStorage.getItem('lastSession') || '{}');
        const src = App.sourceOptions(inputs, last.themSource, last.micSource);
        view.innerHTML = frame(`
          <h1>Check your audio</h1>
          <p class="sub">Kestrel listens to two things: <b>them</b> (your computer's sound, i.e. the call) and <b>you</b> (your microphone).
            Wear headphones for the best results.</p>
          <div class="grid">
            <label>Their audio<select id="wThem">${src.them}</select></label>
            <label>My microphone<select id="wMic">${src.mic}</select></label>
            <label>Interview language<select id="wLang">${options(LANGUAGES, last.language || 'en')}</select></label>
          </div>
          <div id="wCheck" style="margin-top:14px"></div>
          <div id="wHeard" class="row" style="margin-top:10px"></div>`,
        { next: 'Continue', skip: 'Skip for now' });
        const heardRow = () => {
          const row = $('#wHeard');
          if (!row) return; // a late transcription can arrive after leaving this step
          row.innerHTML = ['them', 'me'].map((w) => `<span class="pill" style="${st.heard[w] ? 'color:var(--good)' : ''}">${st.heard[w] ? '✓' : '○'} ${w === 'me' ? 'Heard you' : 'Heard them'}</span>`).join(' ');
        };
        heardRow();
        st.check = App.mountAudioCheck($('#wCheck'), () => ({ themSource: $('#wThem').value, micSource: $('#wMic').value, language: $('#wLang').value }));
        $('#wCheck').addEventListener('heard', (e) => { if (e.detail.text) { st.heard[e.detail.who] = true; heardRow(); } });
        const remember = () => {
          const l = JSON.parse(localStorage.getItem('lastSession') || '{}');
          Object.assign(l, { themSource: $('#wThem').value, micSource: $('#wMic').value, language: $('#wLang').value });
          localStorage.setItem('lastSession', JSON.stringify(l));
        };
        $('#wNext').addEventListener('click', () => { remember(); goStep(4); });
        $('#wSkip').addEventListener('click', () => { remember(); goStep(4); });
      } else if (st.step === 4) {
        view.innerHTML = frame(`
          <h1>Add your resume</h1>
          <p class="sub">Answers are built from your real experience, so this matters most. Kestrel never invents jobs or numbers that aren't here.</p>
          <div class="grid">
            <label>Your name<input id="pName" value="${esc(profile.name)}" /></label>
            <label>Headline<input id="pHead" value="${esc(profile.headline)}" placeholder="Backend engineer, 6 years, fintech" /></label>
          </div>
          <label style="margin-top:10px">Key skills and terms <span class="muted">(also helps transcription spell them right)</span>
            <input id="pSkills" value="${esc(profile.skills)}" placeholder="Go, Kafka, PostgreSQL, AWS, system design" /></label>
          <div class="row" style="justify-content:space-between;margin-top:12px"><b>Resume</b><button class="btn small" id="pImport" type="button">Import PDF / TXT</button></div>
          <textarea id="pResume" rows="12" placeholder="Paste your resume, or import a file.">${esc(profile.resume)}</textarea>`,
        { next: 'Continue', skip: 'Skip for now' });
        $('#pImport').addEventListener('click', async () => {
          try { const t = await K.importResume(); if (t != null) { $('#pResume').value = t; toast('Resume imported.'); } } catch (e) { toast(errMsg(e), true); }
        });
        const saveProfile = () => K.saveProfile({ name: $('#pName').value, headline: $('#pHead').value, skills: $('#pSkills').value, resume: $('#pResume').value });
        $('#wNext').addEventListener('click', async () => { await saveProfile(); goStep(5); });
        $('#wSkip').addEventListener('click', () => goStep(5));
      } else {
        await K.saveSettings({ onboarded: true });
        await App.reloadSettings();
        const c = await K.describeConnection();
        const item = (ok, text) => `<li class="${ok ? 'ok' : 'todo'}">${ok ? '✓' : '○'} ${text}</li>`;
        view.innerHTML = frame(`
          <h1>You're ready</h1>
          <ul class="checklist">
            ${item(c.ai.ok, c.ai.ok ? `Answers by <b>${esc(c.ai.label)}</b> · ${esc(c.ai.model)}` : 'AI service not set (Settings)')}
            ${item(c.stt.ok, c.stt.ok ? `Transcription by <b>${esc(c.stt.label)}</b> · ${esc(c.stt.model)}` : 'Transcription not set (Settings)')}
            ${item(st.heard.them && st.heard.me, st.heard.them && st.heard.me ? 'Audio checked on both sides' : 'Audio not fully checked: run the audio check on the New session page before your call')}
            ${item(!!profile.resume.trim(), profile.resume.trim() ? 'Resume added' : 'No resume yet (Profile &amp; resume)')}
          </ul>
          <h2>Next: prepare for a specific interview</h2>
          <p class="muted">Paste a job description and Kestrel predicts the questions, drafts answers from your real stories, and shows your approved answers instantly during the call.</p>`,
        { back: true, next: 'Go to New session', nextId: 'wHome', skip: profile.resume.trim() ? 'Build an interview prep pack' : '' });
        $('#wHome').addEventListener('click', () => go('home'));
        $('#wSkip')?.addEventListener('click', () => go('prep-new'));
      }
      $('#wBack')?.addEventListener('click', () => goStep(Math.max(0, st.step - 1)));
      if (st.step === 0) {
        $('#wNext').addEventListener('click', () => goStep(1));
        $('#wSkip').addEventListener('click', async () => { await K.saveSettings({ onboarded: true }); await App.reloadSettings(); go('home'); });
      }
    }

    render();
  };
})();
