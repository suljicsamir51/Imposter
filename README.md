# Faker Among Fans

A multiplayer anime social deduction game for 3 to 15 players. Node.js, Express and Socket.IO on the server, plain HTML, CSS and JavaScript in the browser. Anime search uses the Tenrai API (MyAnimeList data, same format as Jikan, whose public server closed on 1 October 2026).

## Run it locally

    npm install
    npm start

Open http://localhost:3000 in three or more tabs.

## Put it online

1. Create a new GitHub repository and upload everything in this folder (not `node_modules`).
2. In Render, choose New, then Web Service, and connect the repository.
3. Build command: `npm install --omit=dev`. Start command: `npm start`. Pick the Free plan.
4. Open the address Render gives you, create a room and share the invite link.

On the free plan the service sleeps when idle, so the first visit can take about a minute. Rooms live in memory and disappear when the server restarts.

## Rules as built

* Round order: Detective check (15s), Hunter (15s, 7+ players), answer (30s), view answers (15s), vote (30s), verdict, Faker's kill (15s).
* The Faker wins when living Fakers equal living Good players (Fans, Detective and Hunter). The Troll counts for neither side.
* The Hunter (7+ players) has one bullet per match. Shooting the Faker or Troll kills them; shooting anyone else (Fan or Detective) kills the Hunter instead. A shot Troll does not win.
* A voted out Troll wins alone and the match ends.
* A missed vote becomes a random vote. A missed kill picks a random victim. A missed investigation picks random players.
* Ties eliminate nobody.
* A dropped connection has 25 seconds to come back during a match (120 in the lobby) before the player counts as gone.
* With 3 players, the first round without a Faker vote ends the match, because one kill leaves 1 against 1.

## Where to change things

* `questions.js`: 208 question pairs (416 unique prompts)
* `game.js`: timers, roles, colors and win rules
* `public/`: everything the player sees

## Test

    npm test

Plays 78 matches with simulated players, with and without people leaving.
