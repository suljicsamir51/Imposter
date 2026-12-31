// Plays full matches with simulated players against a real server.
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');
const { io } = require('socket.io-client');

const PORT = 3111;
const URL = `http://localhost:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (list) => list[Math.floor(Math.random() * list.length)];

function bot() {
  const socket = io(URL, { transports: ['websocket'], forceNew: true });
  const b = { socket, state: null, done: new Set() };
  b.send = (event, data) => new Promise((res) => socket.emit(event, data, res));
  return b;
}

function act(b, leaveChance) {
  const s = b.state;
  if (!s || s.phase === 'lobby' || s.phase === 'over') return;
  const key = `${s.phase}-${s.round}`;
  if (b.done.has(key)) return;
  b.done.add(key);
  if (Math.random() < leaveChance) {
    b.gone = true;
    b.send('leave', {});
    return;
  }
  if (!s.me.alive) return;
  const others = s.players.filter((p) => p.alive && p.id !== s.me.id);
  if (s.phase === 'detective' && s.me.role === 'detective' && !s.me.checked && Math.random() < 0.8) {
    b.send('investigate', { targets: others.sort(() => Math.random() - 0.5).slice(0, 2).map((p) => p.id) });
  }
  if (s.phase === 'sheriff' && s.me.role === 'sheriff' && s.me.bullet && Math.random() < 0.5) {
    b.send('shoot', { target: rand(others).id });
  }
  if (s.phase === 'question' && Math.random() < 0.8) {
    b.send('answer', { anime: { id: 1, title: 'Cowboy Bebop', image: '' } });
  }
  if (s.phase === 'vote' && Math.random() < 0.9 && others.length) b.send('vote', { target: rand(others).id });
  if (s.phase === 'kill' && s.me.role === 'faker' && Math.random() < 0.8) b.send('kill', { target: rand(others).id });
}

function checkSecrecy(s) {
  for (const p of s.players) {
    if (p.alive && s.phase !== 'over') assert.strictEqual(p.role, null, 'a living role leaked');
  }
  if (s.me.role !== 'detective') assert.strictEqual(s.me.findings.length, 0);
}

async function match(count, leaveChance) {
  const bots = Array.from({ length: count }, bot);
  let failure = null;
  for (const b of bots) {
    b.socket.on('state', (s) => {
      b.state = s;
      try {
        checkSecrecy(s);
        act(b, leaveChance);
      } catch (err) {
        failure = err;
      }
    });
  }
  const { code } = await bots[0].send('create', { name: 'p0' });
  for (let i = 1; i < count; i++) assert.ok((await bots[i].send('join', { name: `p${i}`, code })).ok);
  await sleep(50);
  assert.strictEqual(new Set(bots[0].state.players.map((p) => p.color)).size, count);
  assert.ok((await bots[1].send('start', {})).error, 'only the host starts');

  const roles = {};
  await bots[0].send('start', {});
  await sleep(50);
  bots.forEach((b) => { roles[b.state.me.role] = (roles[b.state.me.role] || 0) + 1; });
  assert.strictEqual(roles.faker, 1);
  assert.strictEqual(roles.detective || 0, count >= 4 ? 1 : 0);
  assert.strictEqual(roles.troll || 0, count >= 7 ? 1 : 0);

  assert.strictEqual(roles.sheriff || 0, count >= 7 ? 1 : 0); // Internal role key remains stable; the UI calls this role Hunter.

  const started = Date.now();
  const stillIn = () => bots.filter((b) => !b.gone);
  while (stillIn().length && !stillIn().every((b) => b.state.phase === 'over')) {
    if (failure) throw failure;
    assert.ok(Date.now() - started < 60000, `match of ${count} got stuck in ${stillIn()[0].state.phase}`);
    await sleep(50);
  }
  const end = stillIn()[0]?.state;
  bots.forEach((b) => b.socket.close());
  return end ? end.winner.side : 'abandoned';
}

(async () => {
  const server = spawn('node', [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT, TIME_SCALE: '100' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((r) => server.stdout.once('data', r));
  try {
    for (const leaveChance of [0, 0.04]) {
      const wins = {};
      for (let round = 0; round < 3; round++) {
        const sides = await Promise.all(Array.from({ length: 13 }, (_, i) => match(i + 3, leaveChance)));
        sides.forEach((s) => { wins[s] = (wins[s] || 0) + 1; });
      }
      console.log(`leave chance ${leaveChance}: 39 matches finished`, wins);
    }
    const extra = bot();
    assert.ok((await extra.send('create', { name: 'elevenchars' })).error, 'name limit');
    assert.ok((await extra.send('join', { name: 'x', code: 'NOPE0' })).error, 'bad code');
    extra.socket.close();
    console.log('All checks passed.');
  } finally {
    server.kill();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
