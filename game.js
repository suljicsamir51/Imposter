const crypto = require('crypto');
const QUESTIONS = require('./questions');

const MAX_PLAYERS = 15;
const MIN_PLAYERS = 3;
const NAME_LIMIT = 10;

const COLORS = [
  '#ff4d5e', '#4d8dff', '#3ddc84', '#ffd23f', '#b26bff',
  '#ff8a3d', '#2ee6d6', '#ff6ec7', '#a8e63d', '#f4f1ff',
  '#a9744f', '#8c9bb5', '#c2185b', '#00897b', '#6c63d8',
];

// Seconds. TIME_SCALE shortens everything for the automated tests.
const SCALE = Number(process.env.TIME_SCALE) || 1;
const TIMES = {
  roles: 7,
  detective: 15,
  sheriff: 15,
  question: 30,
  reveal: 15,
  vote: 30,
  verdict: 7,
  kill: 15,
  death: 7,
};
// Phones drop the connection when you switch apps (e.g. to send the room code),
// so the lobby waits much longer than a running match does.
const LOBBY_GRACE = 120;
const MATCH_GRACE = 25;

const pick = (list) => list[crypto.randomInt(list.length)];

function shuffle(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function cleanName(raw) {
  const name = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!name) throw new Error('Enter a username.');
  if ([...name].length > NAME_LIMIT) throw new Error(`Usernames can be ${NAME_LIMIT} characters at most.`);
  return name;
}

function rolesFor(count) {
  const roles = ['faker'];
  if (count >= 4) roles.push('detective');
  if (count >= 7) roles.push('troll');
  if (count >= 7) roles.push('sheriff');
  while (roles.length < count) roles.push('fan');
  return roles;
}

function cleanAnime(anime) {
  const id = Number(anime && anime.id);
  const title = String((anime && anime.title) || '').slice(0, 150).trim();
  const image = String((anime && anime.image) || '');
  if (!Number.isInteger(id) || id <= 0 || !title) throw new Error('Pick an anime from the list.');
  const safeImage = /^https:\/\/([a-z0-9-]+\.)*(myanimelist\.net|tenrai\.org)\//i.test(image) && image.length < 300;
  return { id, title, image: safeImage ? image : '' };
}

class Room {
  constructor(code, onEmpty) {
    this.code = code;
    this.onEmpty = onEmpty;
    this.players = [];
    this.timer = null;
    this.deck = [];
    this.resetMatch();
  }

  resetMatch() {
    clearTimeout(this.timer);
    this.phase = 'lobby';
    this.endsAt = 0;
    this.round = 0;
    this.pair = null;
    this.answers = new Map();
    this.votes = new Map();
    this.verdict = null;
    this.death = null;
    this.killTarget = null;
    this.winner = null;
    this.notices = [];
  }

  // ---------- seats ----------

  checkCanJoin(name) {
    if (this.phase !== 'lobby') throw new Error('That match has already started.');
    // Someone who lost their tab can come back under the same name.
    const ghost = this.players.find((p) => !p.online && p.name.toLowerCase() === name.toLowerCase());
    if (ghost) {
      clearTimeout(ghost.dropTimer);
      this.players = this.players.filter((p) => p !== ghost);
    }
    if (this.players.length >= MAX_PLAYERS) throw new Error('That room is full.');
    if (this.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      throw new Error('Someone in that room already uses this name.');
    }
  }

  addPlayer(name, socket) {
    const returningAdmin = this.players.some((p) => p.creator && !p.online && p.name.toLowerCase() === name.toLowerCase());
    this.checkCanJoin(name);
    const used = new Set(this.players.map((p) => p.color));
    const player = {
      id: crypto.randomUUID().slice(0, 8),
      token: crypto.randomUUID(),
      name,
      color: COLORS.find((c) => !used.has(c)),
      socket,
      online: true,
    };
    this.resetPlayer(player);
    player.creator = returningAdmin || !this.players.some((p) => p.creator);
    this.players.push(player);
    return player;
  }

  resetPlayer(player) {
    player.role = null;
    player.alive = true;
    player.left = false;
    player.findings = [];
    player.foundFaker = false;
    player.checked = false;
    player.bullet = true;
    player.shot = null;
  }

  resume(token, socket) {
    const player = this.players.find((p) => p.token === token && !p.left);
    if (!player) return null;
    clearTimeout(player.dropTimer);
    player.socket = socket;
    player.online = true;
    return player;
  }

  disconnected(player, socket) {
    if (player.socket !== socket) return;
    player.online = false;
    player.dropTimer = setTimeout(() => this.remove(player), ((['lobby', 'over'].includes(this.phase) ? LOBBY_GRACE : MATCH_GRACE) * 1000) / SCALE);
    this.broadcast();
  }

  remove(player) {
    if (!this.players.includes(player) || player.left) return;
    clearTimeout(player.dropTimer);
    player.online = false;
    player.socket = null;

    if (this.phase === 'lobby') {
      this.players = this.players.filter((p) => p !== player);
    } else {
      player.left = true;
      if (player.alive && this.phase !== 'over') {
        player.alive = false;
        this.answers.delete(player.id);
        this.votes.delete(player.id);
        for (const [voter, target] of this.votes) {
          if (target === player.id) this.votes.delete(voter);
        }
        if (this.killTarget === player.id) this.killTarget = null;
        this.notices.push(`${player.name} left the match. They were ${label(player.role)}.`);
        // A Troll who was just voted out has already won, whoever leaves next.
        const trollWon = this.phase === 'verdict' && this.verdict.out && this.verdict.out.role === 'troll';
        if (!trollWon && !this.checkWin()) {
          this.hurry();
          this.skipIfDone();
        }
      }
    }

    if (!this.players.some((p) => !p.left)) {
      clearTimeout(this.timer);
      this.onEmpty();
      return;
    }
    this.broadcast();
  }

  get host() {
    // An online player goes first, so a sleeping phone cannot block the Start button.
    return this.players.find((p) => !p.left && p.online) || this.players.find((p) => !p.left);
  }

  // The creator is the admin; if they are gone, the host takes over.
  get admin() {
    return this.players.find((p) => p.creator && !p.left) || this.host;
  }

  kick(player, targetId) {
    if (player !== this.admin) throw new Error('Only the room admin can kick.');
    if (this.phase !== 'lobby') throw new Error('You can only kick in the lobby.');
    const target = this.find(targetId);
    if (!target || target === player) throw new Error('Pick another player.');
    if (target.socket) target.socket.emit('kicked');
    this.remove(target);
  }

  living() {
    return this.players.filter((p) => p.alive);
  }

  find(id) {
    return this.players.find((p) => p.id === id);
  }

  withRole(role) {
    return this.players.find((p) => p.role === role);
  }

  // ---------- match flow ----------

  start(player) {
    if (player !== this.host) throw new Error('Only the host can start.');
    if (this.phase !== 'lobby') throw new Error('The match is already running.');
    const online = this.players.filter((p) => p.online);
    if (online.length < MIN_PLAYERS) throw new Error(`You need at least ${MIN_PLAYERS} players.`);
    // Disconnected players are not dealt into the match.
    this.players.forEach((p) => clearTimeout(p.dropTimer));
    this.players = online;
    const roles = shuffle(rolesFor(this.players.length));
    this.players.forEach((p, i) => {
      this.resetPlayer(p);
      p.role = roles[i];
    });
    this.enter('roles', () => this.startRound());
  }

  enter(phase, next) {
    clearTimeout(this.timer);
    this.phase = phase;
    this.next = next;
    const ms = (TIMES[phase] * 1000) / SCALE;
    this.endsAt = Date.now() + ms;
    this.timer = setTimeout(() => this.advance(), ms);
    this.broadcast();
  }

  advance() {
    clearTimeout(this.timer);
    this.next();
  }

  startRound() {
    this.round += 1;
    this.answers.clear();
    this.votes.clear();
    this.verdict = null;
    this.death = null;
    this.killTarget = null;
    this.notices = [];
    if (!this.deck.length) this.deck = shuffle(QUESTIONS);
    const [main, alt] = shuffle(this.deck.pop());
    this.pair = { main, alt };

    const detective = this.withRole('detective');
    if (!detective || !detective.alive) return this.startSheriff();
    // This phase always runs its full length, so nobody can tell from the
    // timing whether the Detective still has the ability.
    detective.checked = detective.foundFaker;
    this.enter('detective', () => {
      this.autoInvestigate(detective);
      this.startSheriff();
    });
  }

  startSheriff() {
    const sheriff = this.withRole('sheriff');
    if (!sheriff || !sheriff.alive) return this.startQuestion();
    // Full length even without a bullet, so timing gives nothing away.
    sheriff.shot = null;
    this.enter('sheriff', () => this.resolveShot(sheriff));
  }

  // A Faker or Troll dies; hitting anyone on the good side kills the Sheriff instead.
  resolveShot(sheriff) {
    const target = sheriff.alive && this.find(sheriff.shot);
    if (!target || !target.alive) return this.startQuestion();
    sheriff.bullet = false;
    const hit = target.role === 'faker' || target.role === 'troll';
    const victim = hit ? target : sheriff;
    victim.alive = false;
    // On a miss the target's role stays secret.
    this.death = { id: victim.id, role: victim.role, shot: hit ? 'hit' : 'miss' };
    this.enter('death', () => {
      this.death = null;
      if (!this.checkWin()) this.startQuestion();
    });
  }

  shoot(player, targetId) {
    this.requireAct(player, 'sheriff');
    if (player.role !== 'sheriff') throw new Error('You are not the Sheriff.');
    if (!player.bullet || player.shot) throw new Error('You have no bullet left.');
    const target = this.find(targetId);
    if (!target || !target.alive || target === player) throw new Error('Pick another living player.');
    player.shot = target.id;
    this.broadcast();
  }

  startQuestion() {
    this.enter('question', () => this.enter('reveal', () => this.startVote()));
  }

  startVote() {
    this.enter('vote', () => this.countVotes());
  }

  countVotes() {
    const living = this.living();
    for (const voter of living) {
      if (this.votes.has(voter.id)) continue;
      // Voting is mandatory: a player who runs out of time gets a random vote.
      this.votes.set(voter.id, pick(living.filter((p) => p !== voter)).id);
      voter.randomVote = true;
    }

    const tally = new Map();
    for (const target of this.votes.values()) tally.set(target, (tally.get(target) || 0) + 1);
    const top = Math.max(0, ...tally.values());
    const leaders = [...tally.keys()].filter((id) => tally.get(id) === top);
    const out = leaders.length === 1 ? this.find(leaders[0]) : null;

    this.verdict = {
      out: out && { id: out.id, role: out.role },
      ballots: [...this.votes].map(([voter, target]) => ({
        voter,
        target,
        random: Boolean(this.find(voter).randomVote),
      })),
    };
    living.forEach((p) => { p.randomVote = false; });
    if (out) out.alive = false;

    this.enter('verdict', () => this.afterVerdict());
  }

  afterVerdict() {
    const out = this.verdict.out;
    if (out && out.role === 'troll') return this.finish('troll', 'The Troll got voted out, exactly as planned.');
    if (this.checkWin()) return;
    this.enter('kill', () => this.resolveKill());
  }

  resolveKill() {
    const faker = this.withRole('faker');
    let victim = this.find(this.killTarget);
    if (!victim || !victim.alive) victim = pick(this.living().filter((p) => p !== faker));
    victim.alive = false;
    this.death = { id: victim.id, role: victim.role };
    this.enter('death', () => {
      if (!this.checkWin()) this.startRound();
    });
  }

  checkWin() {
    if (this.phase === 'lobby' || this.phase === 'over') return true;
    const living = this.living();
    const evil = living.filter((p) => p.role === 'faker').length;
    // The Troll is neutral and counts for neither side.
    const good = living.filter((p) => ['fan', 'detective', 'sheriff'].includes(p.role)).length;
    if (evil === 0) {
      this.finish('fans', 'The Faker is gone.');
      return true;
    }
    if (evil >= good) {
      this.finish('faker', 'The Faker can no longer be outnumbered.');
      return true;
    }
    return false;
  }

  finish(winner, reason) {
    clearTimeout(this.timer);
    this.phase = 'over';
    this.endsAt = 0;
    this.winner = { side: winner, reason };
    this.broadcast();
  }

  backToLobby(player) {
    if (player !== this.host) throw new Error('Only the host can do that.');
    if (this.phase !== 'over') throw new Error('The match is still running.');
    this.players = this.players.filter((p) => !p.left);
    this.players.forEach((p) => this.resetPlayer(p));
    this.resetMatch();
    // Offline players get the longer lobby grace again.
    for (const p of this.players.filter((x) => !x.online)) {
      clearTimeout(p.dropTimer);
      p.dropTimer = setTimeout(() => this.remove(p), (LOBBY_GRACE * 1000) / SCALE);
    }
    this.broadcast();
  }

  // Ends voting and killing early once everyone who must act has acted.
  skipIfDone() {
    if (this.phase === 'vote' && this.living().every((p) => this.votes.has(p.id))) this.advance();
    else if (this.phase === 'kill' && this.killTarget) this.advance();
  }

  // ---------- player actions ----------

  requireAct(player, phase) {
    if (this.phase !== phase) throw new Error('Too late for that.');
    if (!player.alive) throw new Error('Spectators cannot act.');
  }

  investigate(player, targets) {
    this.requireAct(player, 'detective');
    if (player.role !== 'detective') throw new Error('You are not the Detective.');
    if (player.checked) throw new Error('No investigation left this round.');
    const others = this.living().filter((p) => p !== player);
    const needed = Math.min(2, others.length);
    const ids = Array.isArray(targets) ? [...new Set(targets)] : [];
    const chosen = others.filter((p) => ids.includes(p.id));
    if (chosen.length !== needed) throw new Error(`Choose ${needed} players.`);
    this.record(player, chosen);
    this.broadcast();
  }

  autoInvestigate(detective) {
    if (detective.checked || !detective.alive) return;
    const known = new Set(detective.findings.map((f) => f.id));
    const others = shuffle(this.living().filter((p) => p !== detective));
    others.sort((a, b) => known.has(a.id) - known.has(b.id));
    this.record(detective, others.slice(0, 2));
  }

  record(detective, chosen) {
    detective.checked = true;
    for (const target of chosen) {
      detective.findings.push({ round: this.round, id: target.id, role: target.role });
      if (target.role === 'faker') detective.foundFaker = true;
    }
  }

  answer(player, anime) {
    this.requireAct(player, 'question');
    this.answers.set(player.id, cleanAnime(anime));
    this.hurry();
    this.broadcast();
  }

  // Once everyone has answered, leave a few seconds to change your mind.
  hurry() {
    if (this.phase !== 'question' || !this.living().every((p) => this.answers.has(p.id))) return;
    const ms = 4000 / SCALE;
    if (this.endsAt - Date.now() <= ms) return;
    clearTimeout(this.timer);
    this.endsAt = Date.now() + ms;
    this.timer = setTimeout(() => this.advance(), ms);
  }

  vote(player, targetId) {
    this.requireAct(player, 'vote');
    const target = this.find(targetId);
    if (!target || !target.alive || target === player) throw new Error('Pick another living player.');
    if (this.votes.has(player.id)) throw new Error('Your vote is locked in.');
    this.votes.set(player.id, target.id);
    this.broadcast();
    this.skipIfDone();
  }

  kill(player, targetId) {
    this.requireAct(player, 'kill');
    if (player.role !== 'faker') throw new Error('You are not the Faker.');
    const target = this.find(targetId);
    if (!target || !target.alive || target === player) throw new Error('Pick another living player.');
    this.killTarget = target.id;
    this.advance();
  }

  // ---------- what each player is allowed to see ----------

  viewFor(me) {
    const over = this.phase === 'over';
    const showAnswers = ['reveal', 'vote', 'verdict'].includes(this.phase);
    const view = {
      code: this.code,
      phase: this.phase,
      round: this.round,
      msLeft: this.endsAt ? Math.max(0, this.endsAt - Date.now()) : 0,
      msTotal: TIMES[this.phase] ? (TIMES[this.phase] * 1000) / SCALE : 0,
      hostId: this.host && this.host.id,
      adminId: this.admin && this.admin.id,
      notices: this.notices,
      me: {
        id: me.id,
        role: me.role,
        alive: me.alive,
        findings: me.findings,
        foundFaker: me.foundFaker,
        checked: me.checked,
        bullet: me.bullet,
        shot: me.shot,
      },
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        alive: p.alive,
        online: p.online,
        left: p.left,
        // Roles are public only once a player is out or the match ends.
        role: over || (!p.alive && this.phase !== 'lobby') ? p.role : null,
      })),
    };

    if (this.phase === 'question') {
      view.question = me.role === 'faker' ? this.pair.alt : this.pair.main;
      view.myAnswer = this.answers.get(me.id) || null;
      view.answered = [...this.answers.keys()];
    }
    if (showAnswers) {
      view.question = this.pair.main;
      view.answers = this.players
        .filter((p) => !p.left && (p.alive || (this.verdict && this.verdict.out && this.verdict.out.id === p.id)))
        .map((p) => ({ id: p.id, anime: this.answers.get(p.id) || null }));
    }
    if (this.phase === 'vote') {
      view.voted = [...this.votes.keys()];
      view.myVote = this.votes.get(me.id) || null;
    }
    if (this.phase === 'verdict') view.verdict = this.verdict;
    if (this.phase === 'death') view.death = this.death;
    if (over) view.winner = this.winner;
    return view;
  }

  broadcast() {
    for (const p of this.players) {
      if (p.socket) p.socket.emit('state', this.viewFor(p));
    }
  }
}

function label(role) {
  return { fan: 'a Real Anime Fan', faker: 'the Faker', troll: 'the Troll', detective: 'the Detective', sheriff: 'the Hunter' }[role];
}

module.exports = { Room, cleanName, rolesFor, COLORS };
