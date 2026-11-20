(() => {
  'use strict';

  /* ---------- Settings ---------- */
  const DEFAULTS = { rounds: 12, roundSec: 180, restSec: 60, prepSec: 10, warnSec: 10, theme: 'dark', sound: true };
  const PRESETS = [
    { name: 'Pro 12×3',      rounds: 12, roundSec: 180, restSec: 60 },
    { name: 'Amateur 3×3',   rounds: 3,  roundSec: 180, restSec: 60 },
    { name: 'Training 6×3',  rounds: 6,  roundSec: 180, restSec: 30 },
    { name: 'Sparring 8×2',  rounds: 8,  roundSec: 120, restSec: 30 },
    { name: 'HIIT 10×0:30',  rounds: 10, roundSec: 30,  restSec: 15 },
  ];
  const STEPPERS = [
    { key: 'rounds',   label: 'Rounds',   min: 1, max: 99,  step: 1,  fmt: v => String(v) },
    { key: 'roundSec', label: 'Round',    min: 10, max: 900, step: 10, fmt: mmss },
    { key: 'restSec',  label: 'Rest',     min: 0, max: 600, step: 5,  fmt: mmss },
    { key: 'prepSec',  label: 'Get ready', min: 0, max: 60, step: 5,  fmt: mmss },
    { key: 'warnSec',  label: 'Warning',  min: 0, max: 60,  step: 5,  fmt: v => (v ? mmss(v) : 'Off') },
  ];

  let cfg = { ...DEFAULTS };
  try { cfg = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('boxingTimer.cfg') || '{}') }; } catch (_) {}
  const save = () => { try { localStorage.setItem('boxingTimer.cfg', JSON.stringify(cfg)); } catch (_) {} };

  /* ---------- Helpers ---------- */
  const $ = id => document.getElementById(id);
  function mmss(total) {
    total = Math.max(0, Math.ceil(total));
    const m = Math.floor(total / 60), s = total % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  const el = {
    root: document.documentElement,
    timer: $('timer'), phase: $('phaseLabel'), round: $('roundLabel'),
    bar: $('progressBar'), next: $('nextUp'),
    start: $('startBtn'), startText: $('startText'), startIcon: $('startIcon'),
    skip: $('skipBtn'), reset: $('resetBtn'), sound: $('soundBtn'),
    settings: $('settings'), steppers: $('steppers'), presets: $('presets'),
  };

  const ICON_PLAY = 'M8 5v14l11-7z';
  const ICON_PAUSE = 'M6 19h4V5H6v14zm8-14v14h4V5h-4z';
  const ICON_SOUND_ON = 'M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z';
  const ICON_SOUND_OFF = 'M16.5 12A4.5 4.5 0 0 0 14 7.97v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.796 8.796 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z';

  /* ---------- Audio (synthesised, no asset files) ---------- */
  let audioCtx = null;
  function ctx() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  }
  function tone(freq, start, dur, gain = 0.3, type = 'sine') {
    const c = ctx();
    const o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, c.currentTime + start);
    g.gain.exponentialRampToValueAtTime(gain, c.currentTime + start + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + start + dur);
    o.connect(g).connect(c.destination);
    o.start(c.currentTime + start);
    o.stop(c.currentTime + start + dur + 0.05);
  }
  // Boxing-bell: a few inharmonic partials with a long decay
  function bell(count = 1) {
    if (!cfg.sound) return;
    for (let i = 0; i < count; i++) {
      const t = i * 0.42;
      [[880, 0.35], [1318, 0.2], [2093, 0.12], [2790, 0.07]].forEach(([f, g]) => tone(f, t, 1.3, g, 'sine'));
    }
  }
  function clapper() { if (cfg.sound) { tone(1000, 0, 0.12, 0.25, 'square'); tone(1000, 0.18, 0.12, 0.25, 'square'); } }
  function tick() { if (cfg.sound) tone(700, 0, 0.08, 0.2, 'square'); }

  /* ---------- Timer state ---------- */
  const S = {
    phase: 'idle',      // idle | prepare | round | rest | done
    round: 1,
    running: false,
    remainingMs: cfg.roundSec * 1000,
    totalMs: cfg.roundSec * 1000,
    endAt: 0,
    lastWholeSec: null,
    warned: false,
  };
  let interval = null;

  const PHASE_TEXT = { idle: 'Ready', prepare: 'Get Ready', round: 'Fight!', rest: 'Rest', done: 'Finished' };

  function setPhase(phase, ms) {
    S.phase = phase;
    S.totalMs = ms;
    S.remainingMs = ms;
    S.lastWholeSec = null;
    S.warned = false;
    if (S.running) S.endAt = performance.now() + ms;
  }

  function beginRound() {
    setPhase('round', cfg.roundSec * 1000);
    bell(1);
  }

  function advance() {
    switch (S.phase) {
      case 'prepare':
        beginRound();
        break;
      case 'round':
        if (S.round >= cfg.rounds) {
          S.running = false;
          stopLoop();
          setPhase('done', 0);
          bell(3);
        } else if (cfg.restSec > 0) {
          setPhase('rest', cfg.restSec * 1000);
          bell(2);
        } else {
          S.round++;
          beginRound();
        }
        break;
      case 'rest':
        S.round++;
        beginRound();
        break;
      default: break;
    }
    render();
  }

  function startLoop() { stopLoop(); interval = setInterval(tickLoop, 40); }
  function stopLoop() { if (interval) { clearInterval(interval); interval = null; } }

  function tickLoop() {
    if (!S.running) return;
    S.remainingMs = S.endAt - performance.now();

    const whole = Math.ceil(Math.max(0, S.remainingMs) / 1000);
    if (whole !== S.lastWholeSec) {
      S.lastWholeSec = whole;
      // Warning clapper near the end of a round
      if (S.phase === 'round' && cfg.warnSec > 0 && whole === cfg.warnSec && !S.warned && cfg.roundSec > cfg.warnSec) {
        S.warned = true;
        clapper();
      }
      // Countdown ticks in last 3 seconds of rest / prepare
      if ((S.phase === 'rest' || S.phase === 'prepare') && whole > 0 && whole <= 3) tick();
    }

    if (S.remainingMs <= 0) { advance(); return; }
    render();
  }

  /* ---------- Controls ---------- */
  function toggle() {
    if (S.phase === 'done') { reset(); }
    if (!S.running) {
      ctx(); // unlock audio on user gesture
      if (S.phase === 'idle') {
        S.round = 1;
        S.running = true;
        if (cfg.prepSec > 0) setPhase('prepare', cfg.prepSec * 1000);
        else beginRound();
      } else {
        S.running = true;
        S.endAt = performance.now() + S.remainingMs;
      }
      startLoop();
    } else {
      S.running = false;
      S.remainingMs = Math.max(0, S.endAt - performance.now());
      stopLoop();
    }
    render();
  }

  function skip() {
    if (S.phase === 'idle' || S.phase === 'done') return;
    advance();
  }

  function reset() {
    S.running = false;
    stopLoop();
    S.round = 1;
    setPhase('idle', cfg.roundSec * 1000);
    render();
  }

  /* ---------- Rendering ---------- */
  function render() {
    el.root.dataset.phase = S.phase;
    el.timer.textContent = S.phase === 'done' ? '00:00' : mmss(S.remainingMs / 1000);
    el.phase.textContent = PHASE_TEXT[S.phase] + (S.running || S.phase === 'idle' || S.phase === 'done' ? '' : ' · Paused');
    el.round.textContent = `Round ${Math.min(S.round, cfg.rounds)} / ${cfg.rounds}`;

    const frac = S.totalMs > 0 ? Math.max(0, Math.min(1, S.remainingMs / S.totalMs)) : 0;
    el.bar.style.transform = `scaleX(${S.phase === 'idle' ? 1 : frac})`;

    const warn = S.running && S.phase === 'round' && cfg.warnSec > 0 && S.remainingMs <= cfg.warnSec * 1000;
    el.timer.classList.toggle('warn', warn);

    // Next-up line
    let next = '';
    if (S.phase === 'idle') next = cfg.prepSec > 0 ? `Starts with a ${cfg.prepSec}s countdown` : 'Press start when ready';
    else if (S.phase === 'prepare') next = 'Next: Round 1';
    else if (S.phase === 'round') next = S.round >= cfg.rounds ? 'Final round!' : (cfg.restSec > 0 ? `Next: ${mmss(cfg.restSec)} rest` : `Next: Round ${S.round + 1}`);
    else if (S.phase === 'rest') next = `Next: Round ${S.round + 1}`;
    else if (S.phase === 'done') next = 'Great work! Press start for another go.';
    el.next.textContent = next;

    // Start button
    el.startText.textContent = S.running ? 'Pause' : (S.phase === 'idle' ? 'Start' : (S.phase === 'done' ? 'Restart' : 'Resume'));
    el.startIcon.firstElementChild.setAttribute('d', S.running ? ICON_PAUSE : ICON_PLAY);

    // Lock settings once a session has begun
    el.settings.classList.toggle('locked', S.phase !== 'idle');

    document.title = S.phase === 'idle' ? 'Boxing Timer' : `${mmss(S.remainingMs / 1000)} · ${PHASE_TEXT[S.phase]} · Boxing Timer`;
  }

  /* ---------- Settings UI ---------- */
  function buildSteppers() {
    el.steppers.innerHTML = '';
    STEPPERS.forEach(s => {
      const wrap = document.createElement('div');
      wrap.className = 'stepper';
      wrap.innerHTML = `<label>${s.label}</label>
        <div class="row">
          <button class="step-btn" data-dir="-1" aria-label="Decrease ${s.label}">−</button>
          <div class="val" id="val-${s.key}"></div>
          <button class="step-btn" data-dir="1" aria-label="Increase ${s.label}">+</button>
        </div>`;
      wrap.querySelectorAll('.step-btn').forEach(b => {
        b.addEventListener('click', () => {
          if (S.phase !== 'idle') return;
          const next = cfg[s.key] + s.step * Number(b.dataset.dir);
          cfg[s.key] = Math.min(s.max, Math.max(s.min, next));
          onConfigChanged();
        });
      });
      el.steppers.appendChild(wrap);
    });
  }

  function buildPresets() {
    el.presets.innerHTML = '';
    PRESETS.forEach((p, i) => {
      const b = document.createElement('button');
      b.className = 'preset';
      b.textContent = p.name;
      b.dataset.index = i;
      b.addEventListener('click', () => {
        if (S.phase !== 'idle') return;
        cfg.rounds = p.rounds; cfg.roundSec = p.roundSec; cfg.restSec = p.restSec;
        onConfigChanged();
      });
      el.presets.appendChild(b);
    });
  }

  function refreshSettingsUI() {
    STEPPERS.forEach(s => { $('val-' + s.key).textContent = s.fmt(cfg[s.key]); });
    el.presets.querySelectorAll('.preset').forEach(b => {
      const p = PRESETS[b.dataset.index];
      b.classList.toggle('selected', p.rounds === cfg.rounds && p.roundSec === cfg.roundSec && p.restSec === cfg.restSec);
    });
  }

  function onConfigChanged() {
    save();
    if (S.phase === 'idle') { S.totalMs = S.remainingMs = cfg.roundSec * 1000; }
    refreshSettingsUI();
    render();
  }

  /* ---------- Theme & sound ---------- */
  const THEMES = ['light', 'dark', 'amoled'];
  function applyTheme(t) {
    if (!THEMES.includes(t)) t = 'dark';
    cfg.theme = t;
    el.root.dataset.theme = t;
    document.querySelectorAll('[data-theme-btn]').forEach(b => {
      const on = b.dataset.themeBtn === t;
      b.classList.toggle('selected', on);
      b.setAttribute('aria-checked', String(on));
    });
    save();
  }
  function applySound(on) {
    cfg.sound = on;
    el.sound.setAttribute('aria-pressed', String(on));
    $('soundIcon').firstElementChild.setAttribute('d', on ? ICON_SOUND_ON : ICON_SOUND_OFF);
    save();
  }

  /* ---------- Wire up ---------- */
  el.start.addEventListener('click', toggle);
  el.skip.addEventListener('click', skip);
  el.reset.addEventListener('click', reset);
  el.sound.addEventListener('click', () => applySound(!cfg.sound));
  document.querySelectorAll('[data-theme-btn]').forEach(b =>
    b.addEventListener('click', () => applyTheme(b.dataset.themeBtn)));

  window.addEventListener('keydown', e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    switch (e.key.toLowerCase()) {
      case ' ': e.preventDefault(); toggle(); break;
      case 'n': skip(); break;
      case 'r': reset(); break;
      case 't': applyTheme(THEMES[(THEMES.indexOf(cfg.theme) + 1) % THEMES.length]); break;
      case 'm': applySound(!cfg.sound); break;
    }
  });

  // Space on a focused button would also "click" it – avoid double toggling
  window.addEventListener('keyup', e => { if (e.key === ' ') e.preventDefault(); });

  buildSteppers();
  buildPresets();
  applyTheme(cfg.theme);
  applySound(cfg.sound);
  reset();
  refreshSettingsUI();
})();