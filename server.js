const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { Room, cleanName } = require('./game');

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 10_000 });

const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newCode() {
  let code;
  do {
    code = Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

io.on('connection', (socket) => {
  let room = null;
  let player = null;

  // Every client message gets a reply, so the UI can show errors.
  const on = (event, handler) => {
    socket.on(event, (data, reply) => {
      const respond = typeof reply === 'function' ? reply : () => {};
      try {
        respond(handler(data || {}) || { ok: true });
      } catch (err) {
        respond({ error: err.message });
      }
    });
  };

  const enter = (target, name) => {
    player = target.addPlayer(name, socket);
    room = target;
    room.broadcast();
    return { ok: true, token: player.token, code: room.code };
  };

  const leave = () => {
    if (room) room.remove(player);
    room = player = null;
  };

  const requireRoom = () => {
    // A kicked player no longer has a seat.
    if (room && !room.players.includes(player)) room = player = null;
    if (!room) throw new Error('You are not in a room.');
  };

  on('create', ({ name }) => {
    const clean = cleanName(name);
    leave();
    const code = newCode();
    const created = new Room(code, () => rooms.delete(code));
    rooms.set(code, created);
    return enter(created, clean);
  });

  on('join', ({ name, code }) => {
    const target = rooms.get(String(code || '').trim().toUpperCase());
    if (!target) throw new Error('No room with that code.');
    const clean = cleanName(name);
    // A double tap on Join must not report the player's own name as taken.
    if (target === room && target.players.includes(player)) return { ok: true, token: player.token, code: target.code };
    target.checkCanJoin(clean);
    leave();
    return enter(target, clean);
  });

  on('resume', ({ code, token }) => {
    const target = rooms.get(code);
    const found = target && target.resume(token, socket);
    if (!found) throw new Error('That seat is gone.');
    room = target;
    player = found;
    room.broadcast();
  });

  on('start', () => { requireRoom(); room.start(player); });
  on('investigate', ({ targets }) => { requireRoom(); room.investigate(player, targets); });
  on('shoot', ({ target }) => { requireRoom(); room.shoot(player, target); });
  on('answer', ({ anime }) => { requireRoom(); room.answer(player, anime); });
  on('vote', ({ target }) => { requireRoom(); room.vote(player, target); });
  on('kill', ({ target }) => { requireRoom(); room.kill(player, target); });
  on('kick', ({ target }) => { requireRoom(); room.kick(player, target); });
  on('again', () => { requireRoom(); room.backToLobby(player); });
  on('leave', () => leave());

  socket.on('disconnect', () => {
    if (room) room.disconnected(player, socket);
  });
});

const port = process.env.PORT || 3000;
server.listen(port, () => console.log(`Listening on port ${port}`));
