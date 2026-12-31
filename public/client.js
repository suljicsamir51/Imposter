const socket = io();
const $ = (selector) => document.querySelector(selector);

const ROLES = {
  fan: { name: 'Real Anime Fan', goal: 'Find the Faker and stay alive.' },
  faker: { name: 'Faker', goal: 'Your question is a little different. Blend in and remove one player each round.' },
  troll: { name: 'Troll', goal: 'Get yourself voted out and you win alone.' },
  sheriff: { name: 'Hunter', goal: 'You have one bullet. Take down the Faker or the Troll. Target anyone else and you are eliminated.' },
  detective: { name: 'Detective', goal: 'Check two players each round. Keep what you learn to yourself.' },
};

const PHASES = {
  lobby: 'Lobby',
  roles: 'Your role',
  detective: 'Lights out',
  sheriff: "Hunter's turn",
  question: 'Answer',
  reveal: 'Answers',
  vote: 'Vote',
  verdict: 'Verdict',
  kill: 'Night',
  death: 'Aftermath',
  over: 'Game over',
};

let state = null;
let drawnKey = '';
let deadline = 0;
let picked = [];

// ---------- small DOM helpers ----------

// Text always goes in as text nodes, so names and titles can never inject HTML.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'style') node.style.cssText = value;
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== false && c !== undefined));
  return node;
}

const playerById = (id) => state.players.find((p) => p.id === id);
const colorVar = (p) => `--c:${p.color}`;
const avatar = (p) => el('span', { className: 'avatar', style: colorVar(p) }, [...p.name][0]);
const panel = (...children) => el('section', { className: 'panel stack center' }, ...children);
const roleTag = (role) => el('span', { className: `tag ${role}` }, ROLES[role].name);

const broken = new Set();
function poster(anime) {
  if (!anime.image || broken.has(anime.image)) return el('div', { className: 'missing' }, 'Poster unavailable');
  return el('img', { className: 'poster', src: anime.image, alt: `${anime.title} poster`,
    loading: 'lazy', decoding: 'async',
    onerror: (e) => {
      broken.add(anime.image);
      e.target.replaceWith(el('div', { className: 'missing' }, 'Poster unavailable'));
    } });
}

let toastTimer;
function toast(message) {
  const box = $('#toast');
  box.textContent = message;
  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), 2600);
}

function send(event, data, done) {
  socket.emit(event, data, (res) => {
    if (res.error) toast(res.error);
    else if (done) done(res);
  });
}

// ---------- session ----------

function remember(res) {
  try { sessionStorage.setItem('seat', JSON.stringify({ code: res.code, token: res.token })); } catch {}
}

function forget() {
  try { sessionStorage.removeItem('seat'); } catch {}
  state = null;
  drawnKey = '';
  render();
}

socket.on('connect', () => {
  let seat = null;
  try { seat = JSON.parse(sessionStorage.getItem('seat')); } catch {}
  if (!seat) return;
  socket.emit('resume', seat, (res) => {
    if (res.error) forget();
  });
});

socket.on('disconnect', () => toast('Connection lost. Reconnecting...'));

socket.on('kicked', () => {
  forget();
  toast('The admin removed you from the room.');
});

socket.on('state', (next) => {
  const phaseChanged = !state || state.phase !== next.phase || state.round !== next.round;
  if (phaseChanged) picked = [];
  state = next;
  deadline = performance.now() + next.msLeft;
  render();
});

$('#leave').onclick = () => {
  const running = state && !['lobby', 'over'].includes(state.phase) && state.me.alive;
  if (running && !confirm('Leaving counts as dying. Leave the match?')) return;
  send('leave', {}, forget);
};

// ---------- rendering ----------

function render() {
  const inRoom = Boolean(state);
  document.body.dataset.phase = inRoom ? state.phase : 'home';
  $('#bar').hidden = !inRoom;
  $('#roster').hidden = !inRoom;

  if (!inRoom) {
    if (drawnKey !== 'home') {
      drawnKey = 'home';
      enterScreen();
      $('#screen').replaceChildren(homeScreen());
    }
    return;
  }

  $('#room-code').textContent = state.code;
  $('#phase-name').textContent = state.round ? `Round ${state.round}: ${PHASES[state.phase]}` : PHASES[state.phase];
  $('#clock').hidden = !state.msTotal;
  renderRoster();

  // The answer screen holds a text field, so it is built once and then left alone.
  if (state.phase === 'question' && state.me.alive) {
    const key = `question-${state.round}`;
    if (drawnKey !== key) {
      drawnKey = key;
      enterScreen();
      $('#screen').replaceChildren(searchScreen());
    }
    updateSearchStatus();
    $('#live-notices').textContent = state.notices.join(' ');
    return;
  }

  const phaseChangedUi = drawnKey !== state.phase;
  drawnKey = state.phase;
  if (phaseChangedUi) {
    window.scrollTo(0, 0);
    enterScreen();
  }
  const notices = state.notices.map((n) => el('p', { className: 'panel center' }, n));
  const view = el('div', { className: 'stack' }, notices, screens[state.phase]());
  if (phaseChangedUi) $('#screen').replaceChildren(view);
  else morphChildren($('#screen'), [view]);
}

// Updates the page in place, so posters don't flicker and focus isn't lost.
function morph(a, b) {
  if (a.nodeName !== b.nodeName) return a.replaceWith(b);
  if (a.nodeType === 3) { if (a.data !== b.data) a.data = b.data; return; }
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of b.attributes) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  a.onclick = b.onclick;
  a.onerror = b.onerror;
  morphChildren(a, [...b.childNodes]);
}
function morphChildren(parent, next) {
  const old = [...parent.childNodes];
  next.forEach((node, i) => (old[i] ? morph(old[i], node) : parent.append(node)));
  old.slice(next.length).forEach((node) => node.remove());
}

// Restarts the page-turn animation.
function enterScreen() {
  const screen = $('#screen');
  screen.classList.remove('enter');
  void screen.offsetWidth;
  screen.classList.add('enter');
}

function renderRoster() {
  const seats = state.players.map((p) => {
    const notes = [];
    if (p.id === state.me.id) notes.push('You');
    if (p.id === state.adminId) notes.push('Admin');
    else if (p.id === state.hostId) notes.push('Host');
    const canKick = state.phase === 'lobby' && state.me.id === state.adminId && p.id !== state.me.id;
    if (p.left) notes.push('Left');
    else if (!p.online) notes.push('Reconnecting');
    else if (!p.alive) notes.push('Dead');
    const done = p.alive && ((state.phase === 'question' && state.answered?.includes(p.id))
      || (state.phase === 'vote' && state.voted?.includes(p.id)));
    return el('div', { className: `seat ${p.alive ? '' : 'out'} ${done ? 'done' : ''}`, style: colorVar(p) },
      avatar(p),
      el('div', {},
        el('b', {}, p.name),
        el('small', {}, p.role ? roleTag(p.role) : notes.join(', '),
          !p.role && p.id === state.me.id && state.me.role ? [': ', roleTag(state.me.role)] : null)),
      canKick ? el('button', {
        className: 'kick', title: `Kick ${p.name}`, 'aria-label': `Kick ${p.name}`,
        onclick: () => { if (confirm(`Remove ${p.name} from the room?`)) send('kick', { target: p.id }); },
      }, '✕') : null);
  });
  morphChildren($('#roster'), seats);
}

function homeScreen() {
  const name = el('input', { placeholder: 'Username (max 10)', maxLength: 10, autocomplete: 'off' });
  const code = el('input', { placeholder: 'CODE', maxLength: 5, autocomplete: 'off', 'aria-label': 'Room code' });
  const link = new URLSearchParams(location.search).get('room');
  if (link) code.value = link.slice(0, 5);

  try { name.value = localStorage.getItem('name') || ''; } catch {}
  name.oninput = () => { try { localStorage.setItem('name', name.value); } catch {} };
  name.onkeydown = (e) => { if (e.key === 'Enter') (code.value ? join() : send('create', { name: name.value }, remember)); };
  const join = () => send('join', { name: name.value, code: code.value }, remember);
  code.onkeydown = (e) => { if (e.key === 'Enter') join(); };

  const steps = ['Everyone gets an anime question.', 'The Faker gets a slightly different one.', 'Compare answers and vote them out.'];
  return el('div', { className: 'home stack' },
    el('h1', {}, 'Faker', el('em', {}, 'Among Fans')),
    el('p', { className: 'dim' }, 'Everyone answers an anime question. One of you got a different one.'),
    el('section', { className: 'panel stack' },
      name,
      el('button', { onclick: () => send('create', { name: name.value }, remember) }, 'Create private room'),
      el('div', { className: 'row' },
        code,
        el('button', { className: 'ghost', onclick: join }, 'Join room'))),
    el('ol', { className: 'steps' }, steps.map((s) => el('li', {}, s))));
}

function searchScreen() {
  const results = el('div', { className: 'results' });
  const status = el('p', { className: 'dim', id: 'search-note' });
  const input = el('input', { placeholder: 'Search MyAnimeList (2+ letters)', autocomplete: 'off', maxLength: 60 });
  let debounce;
  let request;

  input.oninput = () => {
    clearTimeout(debounce);
    if (request) request.abort();
    const query = input.value.trim();
    if (query.length < 2) {
      results.replaceChildren();
      status.textContent = query ? 'Type at least 2 letters.' : '';
      return;
    }
    debounce = setTimeout(async () => {
      request = new AbortController();
      status.textContent = 'Searching...';
      results.replaceChildren(...Array.from({ length: 5 }, () => el('div', { className: 'skeleton' })));
      try {
        const found = await searchAnime(query, request.signal);
        status.textContent = found.length ? 'Tap a poster to lock it in.' : 'Nothing found.';
        results.replaceChildren(...found.map((anime) => resultCard(anime)));
      } catch (err) {
        if (err.name !== 'AbortError') results.replaceChildren();
        if (err.name !== 'AbortError') status.textContent = 'MyAnimeList search is busy. Type one more letter to retry.';
      }
    }, 400);
  };

  return el('section', { className: 'stack' },
    el('div', { className: 'panel stack center' },
      el('p', { className: `tag ${state.me.role}` }, ROLES[state.me.role].name),
      el('h2', {}, state.question),
      el('p', { id: 'live-notices', className: 'dim' }),
      input,
      el('p', { id: 'locked' }),
      el('p', { className: 'dim', id: 'count' })),
    status,
    results);
}

function resultCard(anime) {
  const card = el('button', { className: 'result' }, poster(anime), el('span', { className: 'title' }, anime.title), el('small', { className: 'dim' }, anime.info));
  card.setAttribute('aria-pressed', String(state.myAnswer?.id === anime.id));
  card.onclick = () => send('answer', { anime }, () => {
    for (const other of card.parentNode?.children || []) other.setAttribute('aria-pressed', 'false');
    card.setAttribute('aria-pressed', 'true');
  });
  return card;
}

function updateSearchStatus() {
  $('#locked').textContent = state.myAnswer ? `Locked in: ${state.myAnswer.title}` : 'No answer yet.';
  const alive = state.players.filter((p) => p.alive).length;
  $('#count').textContent = `${state.answered.length} of ${alive} answered`;
}

// The public Jikan API was shut down on 1 October 2026. Tenrai serves the same
// MyAnimeList data in the same format.
const ANIME_API = 'https://api.tenrai.org/v1';
const cache = new Map();

async function searchAnime(query, signal) {
  const key = query.toLowerCase();
  if (cache.has(key)) return cache.get(key);
  const url = `${ANIME_API}/anime?q=${encodeURIComponent(query)}&limit=10&sfw=true`;

  let response = await fetch(url, { signal });
  if (response.status === 429 || response.status >= 500) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(5, Number(response.headers.get('Retry-After')) || 1.2) * 1000));
    response = await fetch(url, { signal });
  }
  if (!response.ok) throw new Error('search failed');

  const payload = await response.json();
  const data = Array.isArray(payload?.data) ? payload.data : [];
  const seen = new Set();
  const list = data
    .filter((a) => Number.isInteger(Number(a?.mal_id)) && !seen.has(Number(a.mal_id)) && seen.add(Number(a.mal_id)))
    .map((a) => ({
      id: Number(a.mal_id),
      title: a.title_english || a.title,
      image: a.images?.jpg?.large_image_url || a.images?.jpg?.image_url || '',
      info: [a.year, a.type, a.score && `★ ${a.score}`].filter(Boolean).join(', '),
    }));
  cache.set(key, list);
  return list;
}

// Consistent player picker used by the Detective, Hunter and Faker.
function playerButtons(candidates, limit, onChange) {
  picked = picked.filter((id) => candidates.some((p) => p.id === id));
  return el('div', { className: 'choices' }, candidates.map((p) => {
    const selected = picked.includes(p.id);
    const button = el('button', { className: `choice${selected ? ' selected' : ''}`, type: 'button' },
      avatar(p), el('span', { className: 'choice-name' }, p.name),
      el('span', { className: 'choice-mark', 'aria-hidden': 'true' }, selected ? '✓' : '+'));
    button.setAttribute('aria-pressed', String(selected));
    button.setAttribute('aria-label', `${p.name}${selected ? ', selected' : ', not selected'}`);
    button.onclick = () => {
      if (picked.includes(p.id)) picked = picked.filter((id) => id !== p.id);
      else picked = [...picked, p.id].slice(-limit);
      onChange();
    };
    return button;
  }));
}

function findingsList() {
  if (!state.me.findings.length) return null;
  return panel(
    el('h3', {}, 'Your case notes'),
    state.me.findings.map((f) =>
      el('p', {}, `R${f.round}, `, el('b', {}, playerById(f.id).name), ': ', roleTag(f.role))));
}

function answerCards(votable) {
  return el('div', { className: 'answers' }, state.answers.map(({ id, anime }) => {
    const p = playerById(id);
    const canPick = votable && id !== state.me.id && !state.myVote;
    const card = el(votable ? 'button' : 'div', { className: 'answer', style: colorVar(p) },
      el('span', { className: 'who' }, avatar(p), p.name),
      anime
        ? [poster(anime), el('span', {}, anime.title)]
        : el('div', { className: 'missing' }, `${p.name} did not submit an answer.`));
    if (votable) {
      card.disabled = !canPick;
      card.setAttribute('aria-pressed', String(state.myVote === id));
      card.onclick = () => send('vote', { target: id });
    }
    return card;
  }));
}

const screens = {
  lobby() {
    const isHost = state.me.id === state.hostId;
    const need = 3 - state.players.filter((p) => p.online).length;
    const invite = `${location.origin}/?room=${state.code}`;
    return panel(
      el('p', { className: 'dim' }, 'Room code'),
      el('div', { className: 'code-big' }, state.code),
      el('button', {
        className: 'ghost',
        onclick: () => navigator.clipboard
          ? navigator.clipboard.writeText(invite).then(() => toast('Invite link copied'), () => toast(invite))
          : toast(invite),
      }, 'Copy invite link'),
      el('p', {}, `${state.players.length} of 15 players`),
      isHost
        ? el('button', { disabled: need > 0, onclick: () => send('start', {}) }, need > 0 ? `Need ${need} more` : 'Start game')
        : el('p', { className: 'dim' }, 'Waiting for the host to start.'));
  },

  roles() {
    const role = ROLES[state.me.role];
    return el('section', { className: `panel stack center role-card ${state.me.role}` },
      el('p', { className: 'dim' }, 'You are'),
      el('h1', {}, role.name),
      el('p', {}, role.goal));
  },

  detective() {
    const me = state.me;
    if (me.role !== 'detective' || !me.alive) {
      return panel(el('h2', {}, 'Someone is investigating'), el('p', { className: 'dim' }, 'The next question is coming.'));
    }
    if (me.checked) {
      return el('div', { className: 'stack' },
        me.foundFaker && panel(el('h2', {}, 'You found the Faker'), el('p', { className: 'dim' }, 'Your ability is used up.')),
        findingsList());
    }
    const others = state.players.filter((p) => p.alive && p.id !== me.id);
    const needed = Math.min(2, others.length);
    return el('div', { className: 'stack' },
      panel(
        el('h2', {}, `Investigate ${needed} players`),
        playerButtons(others, needed, render),
        el('button', { disabled: picked.length !== needed, onclick: () => send('investigate', { targets: picked }) }, 'Reveal roles')),
      findingsList());
  },

  sheriff() {
    const me = state.me;
    if (me.role !== 'sheriff' || !me.alive) {
      return panel(el('h2', {}, 'The Hunter is on patrol'), el('p', { className: 'dim' }, 'Stay sharp.'));
    }
    if (me.shot) return panel(el('span', { className: 'action-kicker' }, 'TARGET LOCKED'), el('h2', {}, `You aimed at ${playerById(me.shot).name}`), el('p', { className: 'dim' }, 'The shot will resolve when the timer ends.'));
    if (!me.bullet) return panel(el('h2', {}, 'Your shot has been used'));
    const others = state.players.filter((p) => p.alive && p.id !== me.id);
    return panel(
      el('span', { className: 'action-kicker' }, 'ONE SHOT. ONE CHOICE.'),
      el('h2', {}, 'Choose your target'),
      el('p', { className: 'dim' }, 'Select one player. Hitting the Faker or Troll takes them out. A wrong shot eliminates you.'),
      playerButtons(others, 1, render),
      el('button', { className: 'action-confirm', disabled: !picked.length, onclick: () => {
        const target = picked[0];
        send('shoot', { target });
      } }, picked.length ? `Confirm shot · ${playerById(picked[0]).name}` : 'Select a target'),
      el('p', { className: 'dim' }, 'You can also hold your fire.'));
  },

  question() {
    return panel(el('h2', {}, state.question), el('p', { className: 'dim' }, 'You are spectating. The living are picking answers.'));
  },

  reveal() {
    return el('div', { className: 'stack' }, panel(el('h2', {}, state.question)), answerCards(false),
      state.me.role === 'detective' && state.me.alive && findingsList());
  },

  vote() {
    const alive = state.players.filter((p) => p.alive).length;
    const hint = !state.me.alive ? 'You are spectating.'
      : state.myVote ? 'Vote locked in.'
      : 'Tap a card to vote. No skipping: miss the timer and your vote is random.';
    return el('div', { className: 'stack' },
      panel(el('h2', {}, state.question), el('p', {}, hint), el('p', { className: 'dim' }, `${state.voted.length} of ${alive} voted`)),
      answerCards(state.me.alive),
      state.me.role === 'detective' && state.me.alive && findingsList());
  },

  verdict() {
    const { out, ballots } = state.verdict;
    return panel(
      out
        ? [el('h2', {}, `${playerById(out.id).name} was voted out`), el('p', {}, 'They were ', roleTag(out.role))]
        : el('h2', {}, 'Tie vote. Nobody leaves.'),
      el('div', { className: 'ballots' }, ballots.map((b) => {
        const from = playerById(b.voter);
        const to = playerById(b.target);
        return el('div', { className: 'ballot' }, avatar(from), from.name,
          el('span', { className: 'dim' }, b.random ? 'randomly voted' : 'voted'), avatar(to), to.name);
      })));
  },

  kill() {
    const me = state.me;
    if (me.role !== 'faker' || !me.alive) {
      return panel(el('h2', {}, 'The Faker is choosing'), el('p', { className: 'dim' }, 'Hope it is not you.'));
    }
    const others = state.players.filter((p) => p.alive && p.id !== me.id);
    return panel(
      el('h2', {}, 'Choose your victim'),
      playerButtons(others, 1, render),
      el('button', { disabled: !picked.length, onclick: () => send('kill', { target: picked[0] }) }, 'Eliminate'),
      el('p', { className: 'dim' }, 'No choice before the timer means a random victim.'));
  },

  death() {
    const victim = playerById(state.death.id);
    const { shot } = state.death;
    const you = state.death.id === state.me.id;
    const title = shot === 'hit' ? (you ? 'The Hunter shot you' : `The Hunter shot ${victim.name}`)
      : shot === 'miss' ? (you ? 'You missed and died' : `${victim.name} missed the shot and died`)
      : you ? 'You were killed' : `${victim.name} was killed`;
    return panel(
      el('h2', {}, title),
      el('p', {}, 'They were ', roleTag(state.death.role)));
  },

  over() {
    const titles = { fans: 'Real Anime Fans win', faker: 'The Faker wins', troll: 'The Troll wins' };
    const roleOf = { fans: 'fan', faker: 'faker', troll: 'troll' }[state.winner.side];
    return el('section', { className: `panel stack center role-card ${roleOf}` },
      el('h1', {}, titles[state.winner.side]),
      el('p', {}, state.winner.reason),
      state.me.id === state.hostId
        ? el('button', { onclick: () => send('again', {}) }, 'Back to lobby')
        : el('p', { className: 'dim' }, 'Waiting for the host.'));
  },
};

function tick() {
  if (state && state.msTotal) {
    const left = Math.max(0, deadline - performance.now());
    $('#clock-fill').style.transform = `scaleX(${left / state.msTotal})`;
  }
  requestAnimationFrame(tick);
}

render();
tick();
