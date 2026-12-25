(() => {
  'use strict';

  /* ==========================================================================
     CHAOS CLUB — game.js
     - Flood-fill + luma-keyed ./objects.png 4x4 sprite sheet loader & inspector
     - WebAudio procedural SFX synthesizer (dash, fire, slash, clash, boom, win)
     - Floating Free Fire-style dual-stick / action controls + keyboard bindings
     - PeerJS + BroadcastChannel room sync helpers (graceful offline bot fallback)
     - All 11 distinct minigames with unique rules, obstacles, AI, pickups & FX
     ========================================================================== */

  const GAMES = [
    { id: 'floor-is-lava', title: 'Floor Is Lava', mode: 'lava', action: null, unit: 'unitHazmat', desc: 'Tiles shake, warn, and collapse into molten lava.' },
    { id: 'bomb-panic', title: 'Bomb Panic', mode: 'bomb', action: null, unit: 'unitStriker', desc: 'Tag rivals to pass the ticking bomb before detonation.' },
    { id: 'color-panic', title: 'Color Panic', mode: 'color', action: null, unit: 'unitStriker', desc: 'Rush into the called safe zone before the sweep.' },
    { id: 'meteor-mayhem', title: 'Meteor Mayhem', mode: 'meteor', action: null, unit: 'unitHazmat', desc: 'Dodge telegraph rings, collect stars, grab shields.' },
    { id: 'laser-arena', title: 'Laser Arena', mode: 'laser', action: 'fire', unit: 'unitBlaster', desc: 'Use cover blocks and plasma shots to outscore rivals.' },
    { id: 'bullet-storm', title: 'Bullet Storm', mode: 'storm', action: 'fire', unit: 'unitBlaster', desc: 'Weave through rotating bullet spirals & pop crates.' },
    { id: 'zombie-wave', title: 'Zombie Wave', mode: 'zombie', action: 'fire', unit: 'unitBlaster', desc: 'Hold off multi-wave hordes behind sandbags.' },
    { id: 'blade-brawl', title: 'Blade Brawl', mode: 'blade', action: 'slash', unit: 'unitSamurai', desc: 'Katana knockback duel around dojo lanterns.' },
    { id: 'katana-dash', title: 'Katana Dash', mode: 'katana', action: 'slash', unit: 'unitSamurai', desc: 'Dash-slice targets and pickups, avoid mines.' },
    { id: 'bump-royale', title: 'Bump Royale', mode: 'bump', action: null, unit: 'car', desc: 'Ram rival bumpers off the shrinking island.' },
    { id: 'star-blitz', title: 'Star Blitz', mode: 'blitz', action: 'slash', unit: 'unitStriker', desc: 'Collect stars and slash rivals to steal points.' }
  ];

  const BOT_ROSTER = [
    { id: 'bot_1', name: 'NovaBot', color: '#22d3ee', role: 'flanker' },
    { id: 'bot_2', name: 'FoxTrot', color: '#f59e0b', role: 'rusher' },
    { id: 'bot_3', name: 'PixelKai', color: '#a855f7', role: 'strafer' },
    { id: 'bot_4', name: 'Froggy', color: '#34d399', role: 'collector' },
    { id: 'bot_5', name: 'Ghostly', color: '#e2e8f0', role: 'ambusher' }
  ];

  const OBJECT_CELLS = {
    obsidianPillar: [0, 0],
    sandbag: [1, 0],
    cyberCover: [2, 0],
    dojoLantern: [3, 0],
    crate: [0, 1],
    explosiveBarrel: [1, 1],
    spikeTrap: [2, 1],
    bumperPad: [3, 1],
    unitSamurai: [0, 2],
    unitBlaster: [1, 2],
    unitHazmat: [2, 2],
    unitStriker: [3, 2],
    pickupStar: [0, 3],
    pickupMedkit: [1, 3],
    pickupShield: [2, 3],
    fxSlash: [3, 3]
  };

  const $ = (id) => document.getElementById(id);

  /* ------------------------------------------------------------------------
     1. AUDIO SYNTH
     ------------------------------------------------------------------------ */
  const SFX = {
    ctx: null,
    muted: false,
    ensure() {
      if (this.muted) return null;
      try {
        if (!this.ctx) {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (!AC) return null;
          this.ctx = new AC();
        }
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
        return this.ctx;
      } catch (_) {
        return null;
      }
    },
    tone(freq, dur, type = 'sine', vol = 0.09, endFreq = null) {
      const ctx = this.ensure();
      if (!ctx) return;
      try {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, ctx.currentTime);
        if (endFreq) osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), ctx.currentTime + dur);
        gain.gain.setValueAtTime(vol, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + dur);
      } catch (_) {}
    },
    click() { this.tone(540, 0.05, 'triangle', 0.07, 720); },
    dash() { this.tone(260, 0.12, 'sawtooth', 0.08, 620); },
    fire() { this.tone(780, 0.07, 'square', 0.05, 220); },
    slash() { this.tone(420, 0.09, 'sawtooth', 0.07, 130); },
    hit() { this.tone(190, 0.12, 'triangle', 0.11, 70); },
    pickup() { this.tone(620, 0.09, 'sine', 0.09, 980); },
    boom() { this.tone(110, 0.32, 'sawtooth', 0.13, 36); },
    tick(final) { this.tone(final ? 920 : 620, 0.06, 'square', 0.06); },
    win() {
      this.tone(523, 0.12, 'triangle', 0.1);
      setTimeout(() => this.tone(659, 0.12, 'triangle', 0.1), 110);
      setTimeout(() => this.tone(784, 0.24, 'triangle', 0.12), 220);
    }
  };

  /* ------------------------------------------------------------------------
     2. SPRITE SHEET LOADER (BORDER FLOOD-FILL + SOFT EDGE KEYING)
     ------------------------------------------------------------------------ */
  const SpriteBank = {
    loaded: false,
    statusText: 'objects.png: Not loaded',
    canvas: null,
    load() {
      this.statusText = 'objects.png: Loading...';
      updateSpriteStatusUI();
      const img = new Image();
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = img.naturalWidth;
          c.height = img.naturalHeight;
          const g = c.getContext('2d');
          g.drawImage(img, 0, 0);

          const imgData = g.getImageData(0, 0, c.width, c.height);
          const px = imgData.data;
          const w = c.width;
          const h = c.height;

          // Flood-fill from sheet borders on near-black pixels to strip outer boxes
          // without eating enclosed dark armor/outline pixels.
          const visited = new Uint8Array(w * h);
          const queue = new Int32Array(w * h);
          let head = 0;
          let tail = 0;

          const isBg = (idx) => {
            const p = idx * 4;
            return px[p] < 22 && px[p + 1] < 22 && px[p + 2] < 22;
          };

          const push = (x, y) => {
            if (x < 0 || y < 0 || x >= w || y >= h) return;
            const idx = y * w + x;
            if (visited[idx] || !isBg(idx)) return;
            visited[idx] = 1;
            queue[tail++] = idx;
          };

          for (let x = 0; x < w; x++) {
            push(x, 0);
            push(x, h - 1);
          }
          for (let y = 0; y < h; y++) {
            push(0, y);
            push(w - 1, y);
          }

          while (head < tail) {
            const idx = queue[head++];
            const x = idx % w;
            const y = (idx - x) / w;
            px[idx * 4 + 3] = 0;
            push(x + 1, y);
            push(x - 1, y);
            push(x, y + 1);
            push(x, y - 1);
          }

          // Soft fringe cleanup on pixels adjacent to cleared background
          for (let y = 1; y < h - 1; y++) {
            for (let x = 1; x < w - 1; x++) {
              const idx = y * w + x;
              if (visited[idx]) continue;
              const p = idx * 4;
              const peak = Math.max(px[p], px[p + 1], px[p + 2]);
              if (peak < 32 && (visited[idx - 1] || visited[idx + 1] || visited[idx - w] || visited[idx + w])) {
                px[p + 3] = Math.round((peak / 32) * 180);
              }
            }
          }

          g.putImageData(imgData, 0, 0);
          this.canvas = c;
          this.loaded = true;
          this.statusText = `objects.png: Keyed (${w}x${h})`;
        } catch (err) {
          this.canvas = img;
          this.loaded = true;
          this.statusText = 'objects.png: Raw fallback';
        }
        updateSpriteStatusUI();
      };
      img.onerror = () => {
        this.loaded = false;
        this.statusText = 'objects.png: Missing (fallback shapes)';
        updateSpriteStatusUI();
      };
      img.src = `./objects.png?v=${Date.now().toString(36).slice(-4)}`;
    },
    draw(ctx, key, x, y, w, h) {
      const cell = OBJECT_CELLS[key];
      if (!this.loaded || !this.canvas || !cell) return false;
      const sw = this.canvas.width / 4;
      const sh = this.canvas.height / 4;
      ctx.drawImage(this.canvas, cell[0] * sw, cell[1] * sh, sw, sh, x, y, w, h);
      return true;
    }
  };

  /* ------------------------------------------------------------------------
     3. STATE, NETWORKING & INPUT
     ------------------------------------------------------------------------ */
  const state = {
    me: { id: 'me', name: 'Player', color: '#6366f1' },
    room: null,
    engine: null,
    bc: null,
    peer: null,
    conns: {},
    isHost: false,
    specIdx: 0
  };

  const input = {
    up: false,
    down: false,
    left: false,
    right: false,
    jx: 0,
    jy: 0,
    dash: false,
    fire: false
  };

  function toast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    $('toastBox').appendChild(el);
    setTimeout(() => el.remove(), 2500);
  }

  function updateSpriteStatusUI() {
    const chip = $('assetStatusChip');
    if (chip) chip.textContent = SpriteBank.statusText;
    const diag = $('spriteDiagText');
    if (diag) diag.textContent = SpriteBank.statusText;
    const pv = $('spritePreviewCanvas');
    if (pv && SpriteBank.loaded && SpriteBank.canvas) {
      const pctx = pv.getContext('2d');
      pctx.clearRect(0, 0, pv.width, pv.height);
      pctx.drawImage(SpriteBank.canvas, 0, 0, pv.width, pv.height);
    }
  }

  function showScreen(name) {
    document.body.classList.toggle('in-game', name === 'game');
    $('topbar').classList.toggle('hidden', name === 'game');
    document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
    $(`screen-${name}`).classList.add('active');
  }

  function makeCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  }

  function cleanupNet() {
    if (state.bc) {
      try { state.bc.close(); } catch (_) {}
      state.bc = null;
    }
    Object.values(state.conns).forEach((c) => {
      try { c.close(); } catch (_) {}
    });
    state.conns = {};
    if (state.peer) {
      try { state.peer.destroy(); } catch (_) {}
      state.peer = null;
    }
  }

  function broadcast(packet) {
    if (state.bc) {
      try { state.bc.postMessage(packet); } catch (_) {}
    }
    Object.values(state.conns).forEach((c) => {
      try { if (c.open) c.send(packet); } catch (_) {}
    });
  }

  function handlePacket(pkt) {
    if (!pkt || !pkt.type) return;
    if (pkt.type === 'CHAT' && state.room) {
      state.room.chat.push(pkt.msg);
      renderChats();
    } else if (pkt.type === 'START' && state.room) {
      launchGame(pkt.gameId);
    }
  }

  function attachNet(code, isHost) {
    cleanupNet();
    state.isHost = isHost;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        state.bc = new BroadcastChannel(`chaos-club-${code}`);
        state.bc.onmessage = (e) => handlePacket(e.data);
      }
    } catch (_) {}

    try {
      if (typeof window.Peer === 'function') {
        const peerId = isHost ? `CHAOSCLUB-${code}` : undefined;
        const peer = new window.Peer(peerId, { debug: 0 });
        state.peer = peer;
        peer.on('open', () => {
          $('navStatus').textContent = isHost ? 'P2P Host' : 'P2P Client';
        });
        peer.on('connection', (conn) => {
          conn.on('open', () => {
            state.conns[conn.peer] = conn;
            $('peerCountLabel').textContent = `${Object.keys(state.conns).length} peers`;
          });
          conn.on('data', handlePacket);
          conn.on('close', () => delete state.conns[conn.peer]);
        });
        if (!isHost) {
          peer.on('open', () => {
            const conn = peer.connect(`CHAOSCLUB-${code}`);
            conn.on('open', () => {
              state.conns[conn.peer] = conn;
              $('navStatus').textContent = 'P2P Linked';
            });
            conn.on('data', handlePacket);
          });
        }
      }
    } catch (_) {}
  }

  function createParty(gameId = 'blade-brawl', botCount = 3) {
    SFX.click();
    const typed = $('usernameInput').value.trim();
    if (typed) state.me.name = typed.slice(0, 16);
    const code = makeCode();
    state.room = {
      code,
      gameId,
      players: [
        { ...state.me, isBot: false, role: 'human', score: 0 },
        ...BOT_ROSTER.slice(0, botCount).map((b) => ({ ...b, isBot: true, score: 0 }))
      ],
      chat: [{ author: 'System', text: `Room ${code} ready. Pick a mode and start.` }]
    };
    attachNet(code, true);
    renderLobby();
    showScreen('lobby');
  }

  function renderGames() {
    $('homeGamesGrid').innerHTML = GAMES.map((g) => `
      <button type="button" class="game-card" data-start-game="${g.id}">
        <span class="game-title">${g.title}</span>
        <span class="game-meta">${g.mode.toUpperCase()}</span>
        <span class="game-desc">${g.desc}</span>
      </button>
    `).join('');

    if (!state.room) return;
    $('lobbyGamesGrid').innerHTML = GAMES.map((g) => `
      <button type="button" class="game-card ${state.room.gameId === g.id ? 'selected' : ''}" data-pick-game="${g.id}">
        <span class="game-title">${g.title}</span>
        <span class="game-meta">${g.mode.toUpperCase()}</span>
        <span class="game-desc">${g.desc}</span>
      </button>
    `).join('');
  }

  function renderChats() {
    if (!state.room) return;
    const html = state.room.chat.map((m) => `<div class="chat-msg"><strong>${m.author}:</strong> ${m.text}</div>`).join('');
    $('chatLog').innerHTML = html;
    $('igChatLog').innerHTML = html;
    $('chatLog').scrollTop = $('chatLog').scrollHeight;
    $('igChatLog').scrollTop = $('igChatLog').scrollHeight;
  }

  function renderLobby() {
    if (!state.room) return;
    const game = GAMES.find((g) => g.id === state.room.gameId) || GAMES[0];
    $('lobbyRoomCode').textContent = state.room.code;
    $('lobbySelectedGame').textContent = game.title;
    $('playerCount').textContent = state.room.players.length;
    $('lobbyPlayers').innerHTML = state.room.players.map((p) => `
      <div class="player-tile">
        <span><strong>${p.name}</strong></span>
        <span class="muted-label">${p.isBot ? p.role : 'YOU'}</span>
      </div>
    `).join('');
    renderChats();
    renderGames();
  }

  /* ------------------------------------------------------------------------
     4. GAME ENGINE (11 DISTINCT MODES + OBSTACLES + PICKUPS + PARTICLES)
     ------------------------------------------------------------------------ */
  class ChaosEngine {
    constructor(game, room) {
      this.game = game;
      this.room = room;
      this.canvas = $('gameCanvas');
      this.ctx = this.canvas.getContext('2d');
      this.stopped = false;
      this.timeLeft = 45;
      this.elapsed = 0;
      this.raf = 0;
      this.shake = 0;

      this.obstacles = [];
      this.projectiles = [];
      this.slashes = [];
      this.enemies = [];
      this.hazards = [];
      this.pickups = [];
      this.particles = [];
      this.lavaTiles = [];

      this.colorZones = [
        { x: 0, y: 0, color: '#ef4444', label: 'RED' },
        { x: 0.5, y: 0, color: '#22d3ee', label: 'CYAN' },
        { x: 0, y: 0.5, color: '#10b981', label: 'GREEN' },
        { x: 0.5, y: 0.5, color: '#f59e0b', label: 'GOLD' }
      ];
      this.targetZone = this.colorZones[1];
      this.colorTimer = 3.8;
      this.bombTimer = 10.0;
      this.stormAngle = 0;
      this.stormTimer = 0;
      this.ringRadius = 260;

      this.players = room.players.map((p, i) => ({
        ...p,
        x: 150 + (i % 3) * 240,
        y: 160 + Math.floor(i / 3) * 170,
        fx: 1,
        fy: 0,
        r: 18,
        alive: true,
        hp: 100,
        shield: 0,
        score: 0,
        dashCd: 0,
        dashTime: 0,
        actCd: 0,
        hasBomb: i === 1
      }));

      this.resize();
      this.setupMode();
    }

    resize() {
      this.w = this.canvas.width = window.innerWidth;
      this.h = this.canvas.height = window.innerHeight;
      this.buildObstacles();
    }

    buildObstacles() {
      const cx = this.w * 0.5;
      const cy = this.h * 0.5;
      const mode = this.game.mode;
      const keyMap = {
        lava: 'obsidianPillar',
        bomb: 'explosiveBarrel',
        color: 'cyberCover',
        meteor: 'obsidianPillar',
        laser: 'cyberCover',
        storm: 'crate',
        zombie: 'sandbag',
        blade: 'dojoLantern',
        katana: 'dojoLantern',
        bump: 'bumperPad',
        blitz: 'cyberCover'
      };
      const key = keyMap[mode] || 'crate';
      const solid = mode !== 'bump';

      this.obstacles = [
        { x: cx - 170, y: cy - 95, w: 56, h: 56, key, solid, hp: 120 },
        { x: cx + 114, y: cy - 95, w: 56, h: 56, key, solid, hp: 120 },
        { x: cx - 170, y: cy + 42, w: 56, h: 56, key, solid, hp: 120 },
        { x: cx + 114, y: cy + 42, w: 56, h: 56, key, solid, hp: 120 }
      ];
    }

    setupMode() {
      if (this.game.mode === 'lava') {
        for (let r = 0; r < 6; r++) {
          for (let c = 0; c < 8; c++) {
            this.lavaTiles.push({ c, r, state: 'safe', timer: 2.5 + Math.random() * 6 });
          }
        }
      }
      for (let i = 0; i < 4; i++) {
        this.spawnPickup(i % 2 === 0 ? 'star' : 'medkit');
      }
    }

    spawnPickup(kind = 'star') {
      this.pickups.push({
        kind,
        x: 90 + Math.random() * Math.max(120, this.w - 180),
        y: 110 + Math.random() * Math.max(120, this.h - 190),
        r: 15,
        ttl: 18
      });
    }

    addFeed(text) {
      const box = $('killFeed');
      if (!box) return;
      const item = document.createElement('div');
      item.className = 'feed-item';
      item.textContent = text;
      box.prepend(item);
      while (box.children.length > 4) box.lastChild.remove();
    }

    burst(x, y, color, count = 10) {
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 60 + Math.random() * 170;
        this.particles.push({
          x, y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          life: 0.45 + Math.random() * 0.25,
          color
        });
      }
    }

    start() {
      $('hudGameName').textContent = this.game.title;
      $('fireBtn').classList.toggle('hidden', !this.game.action);
      $('fireBtn').textContent = this.game.action === 'slash' ? 'SLASH' : 'FIRE';
      $('dashBtn').classList.remove('hidden');
      $('joystickTouchPad').classList.remove('hidden');
      $('joystickZone').classList.remove('hidden');
      $('killFeed').innerHTML = '';
      $('gameBanner').classList.add('hidden');

      let count = 3;
      $('countdownNum').textContent = count;
      $('countdownLabel').textContent = this.game.desc;
      $('countdownOverlay').classList.remove('hidden');
      SFX.tick(false);

      const iv = setInterval(() => {
        count -= 1;
        if (count > 0) {
          $('countdownNum').textContent = count;
          SFX.tick(false);
        } else {
          clearInterval(iv);
          $('countdownOverlay').classList.add('hidden');
          SFX.tick(true);
          this.last = performance.now();
          this.loop(this.last);
        }
      }, 650);
    }

    stop() {
      this.stopped = true;
      cancelAnimationFrame(this.raf);
    }

    movePlayer(p, dx, dy, speed, dt) {
      p.dashCd = Math.max(0, p.dashCd - dt);
      p.dashTime = Math.max(0, p.dashTime - dt);
      p.actCd = Math.max(0, p.actCd - dt);

      if (p.id === 'me' && input.dash && p.dashCd <= 0 && (dx || dy)) {
        p.dashTime = 0.16;
        p.dashCd = 3.0;
        SFX.dash();
        this.burst(p.x, p.y, '#818cf8', 12);
      }

      const mult = p.dashTime > 0 ? 2.45 : 1;
      if (dx || dy) {
        const len = Math.hypot(dx, dy) || 1;
        p.fx = dx / len;
        p.fy = dy / len;
      }

      p.x = Math.max(p.r, Math.min(this.w - p.r, p.x + dx * speed * mult * dt));
      p.y = Math.max(p.r, Math.min(this.h - p.r, p.y + dy * speed * mult * dt));

      for (const o of this.obstacles) {
        if (!o.solid) continue;
        const cx = Math.max(o.x, Math.min(p.x, o.x + o.w));
        const cy = Math.max(o.y, Math.min(p.y, o.y + o.h));
        const ox = p.x - cx;
        const oy = p.y - cy;
        const d = Math.hypot(ox, oy);
        if (d < p.r) {
          const push = p.r - d;
          p.x += (ox / (d || 1)) * push;
          p.y += (oy / (d || 1)) * push;
        }
      }
    }

    damagePlayer(p, amount, attacker, label) {
      if (!p.alive) return;
      if (p.shield > 0) {
        const absorbed = Math.min(p.shield, amount);
        p.shield -= absorbed;
        amount -= absorbed;
      }
      p.hp -= amount;
      this.burst(p.x, p.y, '#f43f5e', 8);
      if (p.hp <= 0) {
        p.alive = false;
        this.shake = 10;
        SFX.boom();
        if (attacker) attacker.score += 50;
        this.addFeed(`${p.name} eliminated${label ? ` (${label})` : ''}`);
      }
    }

    triggerAction(p) {
      if (!p.alive || p.actCd > 0) return;
      if (this.game.action === 'fire') {
        p.actCd = 0.24;
        if (p.id === 'me') SFX.fire();
        this.projectiles.push({
          owner: p.id,
          fromPlayer: true,
          x: p.x + p.fx * 24,
          y: p.y + p.fy * 24,
          vx: p.fx * 540,
          vy: p.fy * 540,
          r: 5,
          life: 1.35
        });
      } else if (this.game.action === 'slash') {
        p.actCd = this.game.mode === 'katana' ? 0.28 : 0.42;
        if (p.id === 'me') SFX.slash();
        this.slashes.push({
          owner: p.id,
          x: p.x,
          y: p.y,
          ang: Math.atan2(p.fy, p.fx),
          life: 0.18,
          hitSet: new Set()
        });
      }
    }

    updateBots(dt) {
      for (const p of this.players) {
        if (!p.alive || p.id === 'me') continue;
        let dx = 0;
        let dy = 0;
        if (this.game.mode === 'bomb' && p.hasBomb) {
          const near = this.players.find((o) => o.alive && o.id !== p.id);
          if (near) {
            const a = Math.atan2(near.y - p.y, near.x - p.x);
            dx = Math.cos(a);
            dy = Math.sin(a);
          }
        } else if (this.game.action) {
          const foes = this.players.filter((o) => o.alive && o.id !== p.id);
          const target = foes[0];
          if (target) {
            const a = Math.atan2(target.y - p.y, target.x - p.x);
            dx = Math.cos(a) * 0.7 + Math.cos(this.elapsed * 2 + p.x) * 0.3;
            dy = Math.sin(a) * 0.7 + Math.sin(this.elapsed * 2 + p.y) * 0.3;
            p.fx = Math.cos(a);
            p.fy = Math.sin(a);
            if (Math.hypot(target.x - p.x, target.y - p.y) < 260 && Math.random() < dt * 2.5) {
              this.triggerAction(p);
            }
          }
        } else {
          const a = this.elapsed * 1.1 + p.x * 0.01;
          dx = Math.cos(a);
          dy = Math.sin(a);
        }
        this.movePlayer(p, dx, dy, 135, dt);
      }
    }

    updateMode(dt) {
      const mode = this.game.mode;

      if (mode === 'lava') {
        const cw = this.w / 8;
        const ch = this.h / 6;
        for (const t of this.lavaTiles) {
          t.timer -= dt;
          if (t.state === 'safe' && t.timer <= 0) { t.state = 'warn'; t.timer = 1.5; }
          else if (t.state === 'warn' && t.timer <= 0) { t.state = 'lava'; t.timer = 3.6; }
          else if (t.state === 'lava' && t.timer <= 0) { t.state = 'safe'; t.timer = 4.6; }
        }
        for (const p of this.players) {
          if (!p.alive) continue;
          const c = Math.min(7, Math.max(0, Math.floor(p.x / cw)));
          const r = Math.min(5, Math.max(0, Math.floor(p.y / ch)));
          const tile = this.lavaTiles.find((t) => t.c === c && t.r === r);
          if (tile && tile.state === 'lava') this.damagePlayer(p, 999, null, 'Lava');
          else p.score += dt * 14;
        }
      } else if (mode === 'bomb') {
        this.bombTimer -= dt;
        $('gameBanner').classList.remove('hidden');
        const holder = this.players.find((p) => p.alive && p.hasBomb);
        $('gameBanner').textContent = `BOMB: ${holder ? holder.name : 'None'} (${this.bombTimer.toFixed(1)}s)`;
        if (holder) {
          for (const o of this.players) {
            if (o.alive && o.id !== holder.id && Math.hypot(o.x - holder.x, o.y - holder.y) < 36) {
              holder.hasBomb = false;
              o.hasBomb = true;
              SFX.hit();
              this.addFeed(`Bomb passed to ${o.name}`);
              break;
            }
          }
        }
        if (this.bombTimer <= 0) {
          if (holder) this.damagePlayer(holder, 999, null, 'Detonation');
          const next = this.players.find((p) => p.alive);
          if (next) next.hasBomb = true;
          this.bombTimer = 10.0;
        }
        this.players.forEach((p) => { if (p.alive && !p.hasBomb) p.score += dt * 12; });
      } else if (mode === 'color') {
        this.colorTimer -= dt;
        $('gameBanner').classList.remove('hidden');
        $('gameBanner').textContent = `GO TO ${this.targetZone.label} (${this.colorTimer.toFixed(1)}s)`;
        if (this.colorTimer <= 0) {
          for (const p of this.players) {
            if (!p.alive) continue;
            const zx = p.x < this.w * 0.5 ? 0 : 0.5;
            const zy = p.y < this.h * 0.5 ? 0 : 0.5;
            if (zx === this.targetZone.x && zy === this.targetZone.y) {
              p.score += 75;
              SFX.pickup();
            } else {
              this.damagePlayer(p, 999, null, 'Wrong Color');
            }
          }
          this.targetZone = this.colorZones[Math.floor(Math.random() * this.colorZones.length)];
          this.colorTimer = 3.5;
        }
      } else if (mode === 'meteor') {
        if (Math.random() < dt * 2.4) {
          this.hazards.push({
            kind: 'meteor',
            x: 70 + Math.random() * Math.max(120, this.w - 140),
            y: 90 + Math.random() * Math.max(120, this.h - 170),
            r: 48,
            t: 1.25
          });
        }
        for (let i = this.hazards.length - 1; i >= 0; i--) {
          const h = this.hazards[i];
          h.t -= dt;
          if (h.t <= 0) {
            this.shake = 6;
            SFX.boom();
            this.burst(h.x, h.y, '#fb923c', 14);
            for (const p of this.players) {
              if (p.alive && Math.hypot(p.x - h.x, p.y - h.y) < h.r + 8) {
                this.damagePlayer(p, 60, null, 'Meteor');
              }
            }
            this.hazards.splice(i, 1);
          }
        }
        this.players.forEach((p) => { if (p.alive) p.score += dt * 15; });
      } else if (mode === 'storm') {
        this.stormTimer -= dt;
        if (this.stormTimer <= 0) {
          this.stormTimer = 1.1;
          this.stormAngle += 0.35;
          for (let k = 0; k < 12; k++) {
            const a = this.stormAngle + (k / 12) * Math.PI * 2;
            this.projectiles.push({
              owner: 'storm',
              fromPlayer: false,
              x: this.w * 0.5,
              y: this.h * 0.5,
              vx: Math.cos(a) * 185,
              vy: Math.sin(a) * 185,
              r: 6,
              life: 4.5
            });
          }
        }
      } else if (mode === 'zombie') {
        if (Math.random() < dt * 2.5) {
          const side = Math.floor(Math.random() * 4);
          const x = side === 0 ? 0 : side === 1 ? this.w : Math.random() * this.w;
          const y = side === 2 ? 0 : side === 3 ? this.h : Math.random() * this.h;
          this.enemies.push({ x, y, r: 16, speed: 88 + Math.random() * 26 });
        }
        for (let i = this.enemies.length - 1; i >= 0; i--) {
          const e = this.enemies[i];
          const target = this.players.find((p) => p.alive);
          if (!target) break;
          const a = Math.atan2(target.y - e.y, target.x - e.x);
          e.x += Math.cos(a) * e.speed * dt;
          e.y += Math.sin(a) * e.speed * dt;
          if (Math.hypot(target.x - e.x, target.y - e.y) < target.r + e.r) {
            this.damagePlayer(target, 28, null, 'Zombie');
            this.enemies.splice(i, 1);
          }
        }
      } else if (mode === 'bump') {
        this.ringRadius = Math.max(115, this.ringRadius - dt * 4.5);
        const cx = this.w * 0.5;
        const cy = this.h * 0.5;
        for (let i = 0; i < this.players.length; i++) {
          for (let j = i + 1; j < this.players.length; j++) {
            const a = this.players[i];
            const b = this.players[j];
            if (!a.alive || !b.alive) continue;
            const d = Math.hypot(b.x - a.x, b.y - a.y);
            if (d > 0 && d < a.r + b.r + 8) {
              const nx = (b.x - a.x) / d;
              const ny = (b.y - a.y) / d;
              a.x -= nx * 28;
              a.y -= ny * 28;
              b.x += nx * 28;
              b.y += ny * 28;
              a.score += 12;
              SFX.hit();
            }
          }
        }
        for (const p of this.players) {
          if (p.alive && Math.hypot(p.x - cx, p.y - cy) > this.ringRadius) {
            this.damagePlayer(p, 999, null, 'Ring Out');
          }
        }
      } else if (mode === 'katana') {
        if (Math.random() < dt * 1.4) {
          this.enemies.push({
            kind: Math.random() < 0.25 ? 'mine' : 'target',
            x: 80 + Math.random() * Math.max(120, this.w - 160),
            y: 100 + Math.random() * Math.max(120, this.h - 180),
            r: 18,
            life: 6
          });
        }
      }
    }

    update(dt) {
      this.elapsed += dt;
      this.timeLeft = Math.max(0, this.timeLeft - dt);
      this.shake = Math.max(0, this.shake - dt * 28);

      const kbX = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      const kbY = (input.down ? 1 : 0) - (input.up ? 1 : 0);
      const mx = Math.abs(input.jx) > 0.05 ? input.jx : kbX;
      const my = Math.abs(input.jy) > 0.05 ? input.jy : kbY;

      const me = this.players.find((p) => p.id === 'me');
      if (me && me.alive) {
        this.movePlayer(me, mx, my, 250, dt);
        if (input.fire) this.triggerAction(me);
      }

      this.updateBots(dt);
      this.updateMode(dt);

      // Pickups
      if (this.pickups.length < 4 && Math.random() < dt * 0.8) {
        const r = Math.random();
        this.spawnPickup(r < 0.55 ? 'star' : r < 0.8 ? 'medkit' : 'shield');
      }
      for (let i = this.pickups.length - 1; i >= 0; i--) {
        const pk = this.pickups[i];
        pk.ttl -= dt;
        if (pk.ttl <= 0) { this.pickups.splice(i, 1); continue; }
        for (const p of this.players) {
          if (p.alive && Math.hypot(p.x - pk.x, p.y - pk.y) < p.r + pk.r) {
            if (pk.kind === 'star') p.score += 35;
            else if (pk.kind === 'medkit') p.hp = Math.min(100, p.hp + 30);
            else p.shield = Math.min(50, p.shield + 35);
            if (p.id === 'me') SFX.pickup();
            this.pickups.splice(i, 1);
            break;
          }
        }
      }

      // Projectiles
      for (let i = this.projectiles.length - 1; i >= 0; i--) {
        const b = this.projectiles[i];
        b.x += b.vx * dt;
        b.y += b.vy * dt;
        b.life -= dt;
        const hitWall = this.obstacles.some((o) => o.solid && b.x > o.x && b.x < o.x + o.w && b.y > o.y && b.y < o.y + o.h);
        if (hitWall || b.life <= 0) { this.projectiles.splice(i, 1); continue; }

        if (b.fromPlayer) {
          const owner = this.players.find((p) => p.id === b.owner);
          let consumed = false;
          for (let j = this.enemies.length - 1; j >= 0; j--) {
            if (Math.hypot(b.x - this.enemies[j].x, b.y - this.enemies[j].y) < this.enemies[j].r + b.r) {
              if (owner) owner.score += 30;
              this.burst(b.x, b.y, '#4ade80', 8);
              this.enemies.splice(j, 1);
              consumed = true;
              break;
            }
          }
          if (!consumed) {
            for (const p of this.players) {
              if (p.alive && p.id !== b.owner && Math.hypot(b.x - p.x, b.y - p.y) < p.r + b.r) {
                this.damagePlayer(p, 35, owner, 'Plasma');
                consumed = true;
                break;
              }
            }
          }
          if (consumed) this.projectiles.splice(i, 1);
        } else {
          for (const p of this.players) {
            if (p.alive && Math.hypot(b.x - p.x, b.y - p.y) < p.r + b.r) {
              this.damagePlayer(p, 20, null, 'Storm');
              this.projectiles.splice(i, 1);
              break;
            }
          }
        }
      }

      // Slashes
      for (let i = this.slashes.length - 1; i >= 0; i--) {
        const s = this.slashes[i];
        s.life -= dt;
        const owner = this.players.find((p) => p.id === s.owner);
        if (owner) {
          s.x = owner.x;
          s.y = owner.y;
          for (const o of this.players) {
            if (!o.alive || o.id === owner.id || s.hitSet.has(o.id)) continue;
            if (Math.hypot(o.x - owner.x, o.y - owner.y) < 78) {
              s.hitSet.add(o.id);
              const a = Math.atan2(o.y - owner.y, o.x - owner.x);
              o.x += Math.cos(a) * 30;
              o.y += Math.sin(a) * 30;
              if (this.game.mode === 'blitz') {
                const stolen = Math.min(25, Math.floor(o.score * 0.35));
                o.score -= stolen;
                owner.score += stolen + 15;
              } else {
                this.damagePlayer(o, 32, owner, 'Blade');
              }
            }
          }
          for (let j = this.enemies.length - 1; j >= 0; j--) {
            const e = this.enemies[j];
            if (Math.hypot(e.x - owner.x, e.y - owner.y) < 78) {
              if (e.kind === 'mine') this.damagePlayer(owner, 35, null, 'Mine');
              else owner.score += 40;
              this.enemies.splice(j, 1);
            }
          }
        }
        if (s.life <= 0) this.slashes.splice(i, 1);
      }

      // Particles
      for (let i = this.particles.length - 1; i >= 0; i--) {
        const pt = this.particles[i];
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        pt.life -= dt;
        if (pt.life <= 0) this.particles.splice(i, 1);
      }

      const aliveCount = this.players.filter((p) => p.alive).length;
      if (this.timeLeft <= 0 || (aliveCount <= 1 && this.game.mode !== 'zombie')) {
        this.finish();
      }
    }

    draw() {
      const ctx = this.ctx;
      ctx.save();
      if (this.shake > 0) {
        ctx.translate((Math.random() - 0.5) * this.shake, (Math.random() - 0.5) * this.shake);
      }

      ctx.fillStyle = '#090d16';
      ctx.fillRect(0, 0, this.w, this.h);

      // Mode floor
      if (this.game.mode === 'lava') {
        const cw = this.w / 8;
        const ch = this.h / 6;
        for (const t of this.lavaTiles) {
          ctx.fillStyle = t.state === 'lava' ? '#ea580c' : t.state === 'warn' ? '#7f1d1d' : '#1e293b';
          ctx.fillRect(t.c * cw + 2, t.r * ch + 2, cw - 4, ch - 4);
        }
      } else if (this.game.mode === 'color') {
        for (const z of this.colorZones) {
          ctx.fillStyle = `${z.color}28`;
          ctx.fillRect(z.x * this.w, z.y * this.h, this.w * 0.5, this.h * 0.5);
          ctx.strokeStyle = z.color;
          ctx.lineWidth = 2;
          ctx.strokeRect(z.x * this.w + 2, z.y * this.h + 2, this.w * 0.5 - 4, this.h * 0.5 - 4);
        }
      } else if (this.game.mode === 'bump') {
        ctx.fillStyle = '#0c4a6e';
        ctx.fillRect(0, 0, this.w, this.h);
        ctx.fillStyle = '#1e293b';
        ctx.beginPath();
        ctx.arc(this.w * 0.5, this.h * 0.5, this.ringRadius, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 5;
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(255,255,255,0.035)';
        ctx.lineWidth = 1;
        for (let x = 0; x < this.w; x += 48) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, this.h); ctx.stroke(); }
        for (let y = 0; y < this.h; y += 48) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(this.w, y); ctx.stroke(); }
      }

      // Obstacles
      for (const o of this.obstacles) {
        if (!SpriteBank.draw(ctx, o.key, o.x, o.y, o.w, o.h)) {
          ctx.fillStyle = '#334155';
          ctx.fillRect(o.x, o.y, o.w, o.h);
        }
      }

      // Hazards
      for (const h of this.hazards) {
        ctx.strokeStyle = '#fb923c';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(h.x, h.y, h.r, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Pickups
      for (const pk of this.pickups) {
        const key = pk.kind === 'medkit' ? 'pickupMedkit' : pk.kind === 'shield' ? 'pickupShield' : 'pickupStar';
        if (!SpriteBank.draw(ctx, key, pk.x - 16, pk.y - 16, 32, 32)) {
          ctx.fillStyle = pk.kind === 'medkit' ? '#ef4444' : pk.kind === 'shield' ? '#38bdf8' : '#fbbf24';
          ctx.beginPath();
          ctx.arc(pk.x, pk.y, 12, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Enemies
      for (const e of this.enemies) {
        if (e.kind === 'mine') {
          SpriteBank.draw(ctx, 'explosiveBarrel', e.x - 18, e.y - 18, 36, 36);
        } else {
          ctx.fillStyle = '#4ade80';
          ctx.beginPath();
          ctx.arc(e.x, e.y, e.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Projectiles
      for (const b of this.projectiles) {
        ctx.fillStyle = b.fromPlayer ? '#22d3ee' : '#f43f5e';
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
        ctx.fill();
      }

      // Slashes
      for (const s of this.slashes) {
        ctx.save();
        ctx.translate(s.x, s.y);
        ctx.rotate(s.ang);
        if (!SpriteBank.draw(ctx, 'fxSlash', 12, -30, 60, 60)) {
          ctx.strokeStyle = '#fef08a';
          ctx.lineWidth = 6;
          ctx.beginPath();
          ctx.arc(0, 0, 56, -0.75, 0.75);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Players
      for (const p of this.players) {
        if (!p.alive) continue;
        if (this.game.unit === 'car') {
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(Math.atan2(p.fy, p.fx) + Math.PI / 2);
          ctx.fillStyle = p.color;
          ctx.fillRect(-14, -20, 28, 40);
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(-10, -10, 20, 10);
          ctx.restore();
        } else if (!SpriteBank.draw(ctx, this.game.unit, p.x - 24, p.y - 24, 48, 48)) {
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }

        if (p.hasBomb) {
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 3.5;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r + 9, 0, Math.PI * 2);
          ctx.stroke();
        }
        if (p.shield > 0) {
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r + 5, 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.fillStyle = '#f8fafc';
        ctx.font = '700 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(p.name, p.x, p.y - 30);
      }

      // Particles
      for (const pt of this.particles) {
        ctx.fillStyle = pt.color;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();

      // HUD sync
      const me = this.players.find((p) => p.id === 'me');
      $('hudTimer').textContent = `${Math.ceil(this.timeLeft)}s`;
      $('hudScore').textContent = `${Math.floor(me ? me.score : 0)} pts`;
      $('hudAlive').textContent = `Alive: ${this.players.filter((p) => p.alive).length}`;
      if (me) {
        $('hudHp').textContent = `HP: ${Math.max(0, Math.ceil(me.hp))}`;
        $('dashCdFill').style.height = `${Math.min(100, (me.dashCd / 3) * 100)}%`;
        $('dashCdLabel').textContent = me.dashCd > 0 ? `${me.dashCd.toFixed(1)}s` : 'DASH';
        if (!me.alive) {
          $('joystickTouchPad').classList.add('hidden');
          $('joystickZone').classList.add('hidden');
          $('dashBtn').classList.add('hidden');
          $('fireBtn').classList.add('hidden');
          $('spectatorBar').classList.remove('hidden');
          const alive = this.players.filter((p) => p.alive);
          if (alive.length) {
            const cur = alive[state.specIdx % alive.length];
            $('spectateName').textContent = `Spectating: ${cur.name}`;
          }
        }
      }
    }

    loop(now) {
      if (this.stopped) return;
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.last = now;
      this.update(dt);
      this.draw();
      this.raf = requestAnimationFrame((t) => this.loop(t));
    }

    finish() {
      this.stop();
      SFX.win();
      const sorted = [...this.players].sort((a, b) => b.score - a.score);
      $('resultsTitle').textContent = `${sorted[0].name} Wins`;
      $('resultsSubtitle').textContent = `${this.game.title} — ${Math.floor(sorted[0].score)} pts`;
      $('resultsList').innerHTML = sorted.map((p, i) => `
        <div class="player-tile">
          <span><strong>#${i + 1}</strong> ${p.name}</span>
          <span class="emerald">${Math.floor(p.score)} pts</span>
        </div>
      `).join('');
      $('resultsModal').classList.remove('hidden');
    }
  }

  /* ------------------------------------------------------------------------
     5. INPUT & UI BINDINGS
     ------------------------------------------------------------------------ */
  function launchGame(gameId = state.room.gameId) {
    if (state.engine) state.engine.stop();
    const game = GAMES.find((g) => g.id === gameId) || GAMES[0];
    state.room.gameId = game.id;
    state.specIdx = 0;
    $('resultsModal').classList.add('hidden');
    $('spectatorBar').classList.add('hidden');
    showScreen('game');
    state.engine = new ChaosEngine(game, state.room);
    state.engine.start();
  }

  function bindControls() {
    const pad = $('joystickTouchPad');
    const zone = $('joystickZone');
    const knob = $('joystickKnob');
    const maxR = 42;
    let pid = null;
    let cx = 0;
    let cy = 0;

    const placeKnob = (x, y) => {
      let dx = x - cx;
      let dy = y - cy;
      const d = Math.hypot(dx, dy);
      if (d > maxR) { dx = (dx / d) * maxR; dy = (dy / d) * maxR; }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;
      input.jx = dx / maxR;
      input.jy = dy / maxR;
    };

    pad.addEventListener('pointerdown', (e) => {
      if (pid !== null) return;
      pid = e.pointerId;
      try { pad.setPointerCapture(pid); } catch (_) {}
      cx = e.clientX;
      cy = e.clientY;
      zone.style.left = `${cx - 63}px`;
      zone.style.top = `${cy - 63}px`;
      zone.classList.add('active');
      placeKnob(cx, cy);
    });
    pad.addEventListener('pointermove', (e) => {
      if (e.pointerId === pid) placeKnob(e.clientX, e.clientY);
    });
    const endJoy = (e) => {
      if (e.pointerId !== pid) return;
      pid = null;
      zone.classList.remove('active');
      knob.style.transform = 'translate(0,0)';
      input.jx = 0;
      input.jy = 0;
    };
    pad.addEventListener('pointerup', endJoy);
    pad.addEventListener('pointercancel', endJoy);

    $('dashBtn').addEventListener('pointerdown', (e) => { e.preventDefault(); input.dash = true; });
    $('dashBtn').addEventListener('pointerup', () => { input.dash = false; });
    $('dashBtn').addEventListener('pointercancel', () => { input.dash = false; });

    $('fireBtn').addEventListener('pointerdown', (e) => { e.preventDefault(); input.fire = true; });
    $('fireBtn').addEventListener('pointerup', () => { input.fire = false; });
    $('fireBtn').addEventListener('pointercancel', () => { input.fire = false; });

    window.addEventListener('keydown', (e) => {
      if (['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
      const k = e.key.toLowerCase();
      if (k === 'w' || k === 'arrowup') input.up = true;
      if (k === 's' || k === 'arrowdown') input.down = true;
      if (k === 'a' || k === 'arrowleft') input.left = true;
      if (k === 'd' || k === 'arrowright') input.right = true;
      if (e.code === 'space') input.dash = true;
      if (k === 'f' || k === 'j') input.fire = true;
      if (k === 'escape' && document.body.classList.contains('in-game')) {
        $('igChatDrawer').classList.toggle('open');
      }
    });
    window.addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      if (k === 'w' || k === 'arrowup') input.up = false;
      if (k === 's' || k === 'arrowdown') input.down = false;
      if (k === 'a' || k === 'arrowleft') input.left = false;
      if (k === 'd' || k === 'arrowright') input.right = false;
      if (e.code === 'space') input.dash = false;
      if (k === 'f' || k === 'j') input.fire = false;
    });
  }

  function bindUI() {
    $('brandHome').addEventListener('click', () => showScreen('home'));
    $('btnMute').addEventListener('click', () => {
      SFX.muted = !SFX.muted;
      $('btnMute').textContent = SFX.muted ? 'SFX Off' : 'SFX On';
      $('btnMute').setAttribute('aria-pressed', String(SFX.muted));
    });
    $('btnSpriteInfo').addEventListener('click', () => {
      updateSpriteStatusUI();
      $('spriteModal').classList.remove('hidden');
    });
    $('btnReloadSprites').addEventListener('click', () => SpriteBank.load());
    $('btnCloseSpriteModal').addEventListener('click', () => $('spriteModal').classList.add('hidden'));

    $('btnCreateParty').addEventListener('click', () => createParty('blade-brawl', 3));
    $('btnQuickMatch').addEventListener('click', () => {
      createParty('blade-brawl', 3);
      launchGame('blade-brawl');
    });
    $('btnJoinParty').addEventListener('click', () => {
      const code = $('joinCodeInput').value.trim().toUpperCase();
      if (code.length < 4) return toast('Enter a 4–6 character room code');
      createParty('blade-brawl', 2);
      state.room.code = code;
      attachNet(code, false);
      renderLobby();
    });

    $('homeGamesGrid').addEventListener('click', (e) => {
      const card = e.target.closest('[data-start-game]');
      if (!card) return;
      createParty(card.dataset.startGame, 3);
      launchGame(card.dataset.startGame);
    });
    $('lobbyGamesGrid').addEventListener('click', (e) => {
      const card = e.target.closest('[data-pick-game]');
      if (!card || !state.room) return;
      state.room.gameId = card.dataset.pickGame;
      renderLobby();
    });

    $('btnCopyCode').addEventListener('click', () => {
      if (!state.room) return;
      navigator.clipboard?.writeText(state.room.code).then(() => toast(`Copied ${state.room.code}`)).catch(() => toast(state.room.code));
    });
    $('btnAddBot').addEventListener('click', () => {
      if (!state.room || state.room.players.length >= 8) return;
      const idx = state.room.players.length % BOT_ROSTER.length;
      const tpl = BOT_ROSTER[idx];
      state.room.players.push({ ...tpl, id: `bot_${Date.now()}_${idx}`, isBot: true, score: 0 });
      renderLobby();
    });
    $('btnClearBots').addEventListener('click', () => {
      if (!state.room) return;
      state.room.players = state.room.players.filter((p) => !p.isBot);
      renderLobby();
    });
    $('btnLeaveRoom').addEventListener('click', () => {
      if (state.engine) state.engine.stop();
      cleanupNet();
      state.room = null;
      showScreen('home');
    });

    $('btnStartGame').addEventListener('click', () => {
      if (!state.room) return;
      broadcast({ type: 'START', gameId: state.room.gameId });
      launchGame(state.room.gameId);
    });
    $('btnRestartGame').addEventListener('click', () => launchGame());
    $('btnRematch').addEventListener('click', () => launchGame());
    $('btnNextMode').addEventListener('click', () => {
      const idx = GAMES.findIndex((g) => g.id === state.room.gameId);
      const next = GAMES[(idx + 1) % GAMES.length];
      launchGame(next.id);
    });
    $('btnExitGame').addEventListener('click', () => {
      if (state.engine) state.engine.stop();
      $('resultsModal').classList.add('hidden');
      $('igChatDrawer').classList.remove('open');
      showScreen('lobby');
    });
    $('btnBackLobby').addEventListener('click', () => {
      $('resultsModal').classList.add('hidden');
      showScreen('lobby');
    });

    $('btnSpecPrev').addEventListener('click', () => { state.specIdx = Math.max(0, state.specIdx - 1); });
    $('btnSpecNext').addEventListener('click', () => { state.specIdx += 1; });

    $('btnFullscreen').addEventListener('click', () => {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
      else document.exitFullscreen?.().catch(() => {});
    });
    $('btnIgChat').addEventListener('click', () => $('igChatDrawer').classList.toggle('open'));
    $('btnCloseIgChat').addEventListener('click', () => $('igChatDrawer').classList.remove('open'));

    const sendChat = (inputEl) => {
      const text = inputEl.value.trim();
      if (!text || !state.room) return;
      const msg = { author: state.me.name, text };
      state.room.chat.push(msg);
      broadcast({ type: 'CHAT', msg });
      inputEl.value = '';
      renderChats();
    };
    $('chatForm').addEventListener('submit', (e) => { e.preventDefault(); sendChat($('chatInput')); });
    $('igChatForm').addEventListener('submit', (e) => { e.preventDefault(); sendChat($('igChatInput')); });

    window.addEventListener('resize', () => {
      if (state.engine) state.engine.resize();
    });
  }

  SpriteBank.load();
  renderGames();
  bindControls();
  bindUI();
})();
