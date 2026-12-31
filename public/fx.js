// Sound, phase banner, countdown and confetti. Purely cosmetic: the game works without it.
(() => {
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let muted = false;
  try { muted = localStorage.getItem('muted') === '1'; } catch {}
  let audio;

  function beep(notes, type = 'triangle', gap = 0.09) {
    if (muted || !audio) return;
    notes.forEach((freq, i) => {
      const osc = audio.createOscillator();
      const vol = audio.createGain();
      const at = audio.currentTime + i * gap;
      osc.type = type;
      osc.frequency.value = freq;
      vol.gain.setValueAtTime(0.09, at);
      vol.gain.exponentialRampToValueAtTime(0.001, at + 0.18);
      osc.connect(vol).connect(audio.destination);
      osc.start(at);
      osc.stop(at + 0.2);
    });
  }

  // Browsers only allow sound after the first tap or key press.
  const unlock = () => {
    try { audio ||= new AudioContext(); audio.resume(); } catch {}
  };
  addEventListener('pointerdown', unlock);
  addEventListener('keydown', unlock);
  addEventListener('click', (e) => { if (e.target.closest('button:not(#mute)')) beep([520], 'square'); });

  const mute = $('#mute');
  const drawMute = () => { mute.textContent = muted ? '🔇' : '🔊'; };
  mute.onclick = () => {
    muted = !muted;
    try { localStorage.setItem('muted', muted ? '1' : '0'); } catch {}
    drawMute();
  };
  drawMute();

  const splash = el('div', { id: 'splash', 'aria-hidden': 'true' });
  document.body.append(splash);

  const SOUNDS = {
    roles: [392, 523, 659, 784], detective: [330, 262], sheriff: [262, 392], question: [523, 659],
    reveal: [440, 554, 659], vote: [659, 659], verdict: [392, 330, 262],
    kill: [196, 185], death: [220, 165, 110], over: [523, 659, 784, 1047],
  };

  function confetti() {
    if (calm) return;
    const colors = ['#ff2e63', '#ffd400', '#2fc8f5', '#93d51f'];
    for (let i = 0; i < 90; i++) {
      const bit = el('i', { className: 'confetti', style: `left:${Math.random() * 100}vw;background:${colors[i % 4]};animation-delay:${Math.random()}s;animation-duration:${2 + Math.random() * 2}s` });
      bit.onanimationend = () => bit.remove();
      document.body.append(bit);
    }
  }

  let last = '';
  socket.on('state', (next) => {
    const key = `${next.phase}-${next.round}`;
    if (key === last) return;
    const first = !last;
    last = key;
    if (first || next.phase === 'lobby') return;
    beep(SOUNDS[next.phase] || []);
    if (next.phase === 'over') confetti();
    if (next.phase === 'death' && next.death?.id === next.me.id) navigator.vibrate?.([200, 80, 300]);
    else if (next.phase === 'vote' || next.phase === 'question') navigator.vibrate?.(60);
    splash.textContent = PHASES[next.phase];
    splash.classList.remove('go');
    void splash.offsetWidth;
    splash.classList.add('go');
  });

  let shown = null;
  setInterval(() => {
    const left = state?.msTotal ? Math.max(0, Math.ceil((deadline - performance.now()) / 1000)) : null;
    if (left === shown) return;
    shown = left;
    $('#seconds').textContent = left === null ? '' : `${left}s`;
    const urgent = left !== null && left > 0 && left <= 10;
    $('#bar').classList.toggle('urgent', urgent);
    if (urgent && left <= 5) beep([880], 'sine');
  }, 200);
})();
