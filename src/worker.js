import HTML_PAGE from './client.html';

const INITIAL_ASSETS = [
  { id: 'NVDA', name: 'NVIDIA Corp', cat: 'TECH', price: 135.0, vol: 0.032, yieldRate: 0.002 },
  { id: 'BTC', name: 'Bitcoin', cat: 'CRYPTO', price: 68500.0, vol: 0.055, yieldRate: 0.0 },
  { id: 'SOL', name: 'Solana', cat: 'CRYPTO', price: 165.0, vol: 0.075, yieldRate: 0.004 },
  { id: 'IMMO', name: 'Studio Paris 11e', cat: 'IMMO', price: 420.0, vol: 0.009, yieldRate: 0.018 },
  { id: 'POTE', name: 'Startup IA d\'un Pote', cat: 'PRIVÉ', price: 45.0, vol: 0.095, yieldRate: 0.012 },
  { id: 'GOLD', name: 'Lingot d\'Or', cat: 'MATIÈRES', price: 2450.0, vol: 0.012, yieldRate: 0.0 },
  { id: 'OIL', name: 'Pétrole Brent', cat: 'MATIÈRES', price: 78.0, vol: 0.028, yieldRate: 0.005 },
  { id: 'LVMH', name: 'LVMH Luxe', cat: 'TECH', price: 690.0, vol: 0.020, yieldRate: 0.008 }
];

const NEWS_POOL = [
  { text: "🚨 LE CEO DE NVIDIA SE FAIT RENVOYER ! Panique totale sur les semi-conducteurs.", target: 'NVDA', impact: -0.28, rumor: false },
  { text: "🚀 NVIDIA dévoile une puce quantique révolutionnaire ! Les marchés explosent.", target: 'NVDA', impact: 0.30, rumor: false },
  { text: "💬 RUMEUR : Un fonds souverain préparerait un rachat massif de Bitcoin...", target: 'BTC', impact: 0.18, rumor: true },
  { text: "⚠️ Panne majeure sur le réseau Solana, les transactions sont gelées.", target: 'SOL', impact: -0.26, rumor: false },
  { text: "🔥 La startup IA de ton pote signe un contrat avec le gouvernement !", target: 'POTE', impact: 0.45, rumor: false },
  { text: "💀 Le cofondateur de la startup de ton pote est parti avec la caisse !", target: 'POTE', impact: -0.42, rumor: false },
  { text: "🏛️ Baisse surprise des taux directeurs : l'immobilier s'envole.", target: 'IMMO', impact: 0.14, rumor: false },
  { text: "🛢️ Tensions au Moyen-Orient : flambée immédiate du baril de pétrole.", target: 'OIL', impact: 0.24, rumor: false },
  { text: "✨ Ruée vers les valeurs refuges : l'Or bat un record historique.", target: 'GOLD', impact: 0.15, rumor: false },
  { text: "👜 Boycott international sur le luxe : chute brutale de LVMH.", target: 'LVMH', impact: -0.20, rumor: false }
];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Route WebSocket vers le Durable Object du salon
    if (url.pathname.startsWith('/ws/')) {
      const roomCode = url.pathname.split('/')[2]?.toUpperCase();
      if (!roomCode || roomCode.length < 4) {
        return new Response('Code de salle invalide', { status: 400 });
      }
      const id = env.TRADE_ROOM.idFromName(roomCode);
      const stub = env.TRADE_ROOM.get(id);
      return stub.fetch(request);
    }

    // Servir l'interface web
    return new Response(HTML_PAGE, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    });
  }
};

export class TradeRoom {
  constructor(state, env) {
    this.state = state;
    this.sessions = new Map(); // ws -> playerId
    this.gameState = null;
    this.interval = null;
  }

  initMatch(durationSec = 180) {
    const startCash = Math.floor((Math.random() * 8 + 2)) * 100; // 200€ à 1000€ identique pour les 2 joueurs
    this.gameState = {
      status: 'WAITING', // WAITING | PLAYING | FINISHED
      durationSec,
      timeLeft: durationSec,
      startCash,
      day: 1,
      tickCount: 0,
      assets: INITIAL_ASSETS.map(a => ({
        ...a,
        history: Array.from({ length: 25 }, () => a.price),
        changePct: 0
      })),
      news: [],
      players: {}
    };
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('WebSocket attendu', { status: 426 });
    }

    const url = new URL(request.url);
    const playerName = (url.searchParams.get('name') || 'Trader').slice(0, 16);
    const duration = parseInt(url.searchParams.get('duration') || '180', 10);

    if (!this.gameState || this.gameState.status === 'FINISHED') {
      this.initMatch([120, 180, 300].includes(duration) ? duration : 180);
    }

    if (this.sessions.size >= 2) {
      return new Response('Salon complet (2/2)', { status: 403 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    const playerId = 'P' + (this.sessions.size + 1) + '_' + Math.random().toString(36).slice(2, 6);
    this.sessions.set(server, playerId);

    this.gameState.players[playerId] = {
      id: playerId,
      name: playerName,
      cash: this.gameState.startCash,
      positions: {}, // { NVDA: { qty, avgPrice, leverage, isShort } }
      netWorth: this.gameState.startCash,
      tradesCount: 0,
      lastFreelance: 0
    };

    server.send(JSON.stringify({
      type: 'WELCOME',
      playerId,
      state: this.getPublicState()
    }));

    // Démarrer le duel dès que 2 joueurs sont connectés
    if (this.sessions.size === 2 && this.gameState.status === 'WAITING') {
      this.startLoop();
    } else {
      this.broadcast({ type: 'STATE', state: this.getPublicState() });
    }

    server.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(event.data);
        this.handleAction(playerId, msg);
      } catch (e) {}
    });

    server.addEventListener('close', () => {
      this.sessions.delete(server);
      delete this.gameState.players[playerId];
      if (this.sessions.size === 0 && this.interval) {
        clearInterval(this.interval);
        this.interval = null;
        this.gameState = null;
      } else {
        this.broadcast({ type: 'PLAYER_LEFT', state: this.getPublicState() });
      }
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  startLoop() {
    this.gameState.status = 'PLAYING';
    this.broadcast({
      type: 'MATCH_START',
      state: this.getPublicState()
    });

    this.interval = setInterval(() => {
      if (!this.gameState || this.gameState.status !== 'PLAYING') return;

      this.gameState.tickCount++;
      this.gameState.timeLeft--;

      // 1 jour virtuel toutes les 10 secondes
      const isNewDay = this.gameState.tickCount % 10 === 0;
      if (isNewDay) this.gameState.day++;

      // Mise à jour des prix
      for (const asset of this.gameState.assets) {
        const prevPrice = asset.price;
        const delta = (Math.random() - 0.492) * asset.vol;
        asset.price = Math.max(0.5, Number((asset.price * (1 + delta)).toFixed(2)));
        asset.changePct = Number((((asset.price - prevPrice) / prevPrice) * 100).toFixed(2));
        asset.history.push(asset.price);
        if (asset.history.length > 40) asset.history.shift();
      }

      // Déclenchement d'une news aléatoire toutes les ~9 secondes
      if (this.gameState.tickCount % 9 === 0) {
        const rawNews = NEWS_POOL[Math.floor(Math.random() * NEWS_POOL.length)];
        const targetAsset = this.gameState.assets.find(a => a.id === rawNews.target);
        if (targetAsset) {
          targetAsset.price = Math.max(0.5, Number((targetAsset.price * (1 + rawNews.impact)).toFixed(2)));
          targetAsset.history[targetAsset.history.length - 1] = targetAsset.price;
        }
        const newsItem = {
          id: Date.now(),
          text: rawNews.text,
          target: rawNews.target,
          impact: rawNews.impact,
          rumor: rawNews.rumor,
          timeLeft: this.gameState.timeLeft
        };
        this.gameState.news.unshift(newsItem);
        if (this.gameState.news.length > 8) this.gameState.news.pop();
        this.broadcast({ type: 'NEWS', news: newsItem });
      }

      // Calcul NetWorth + Dividendes/Loyers quotidiens + Liquidation Levier
      for (const pid of Object.keys(this.gameState.players)) {
        const p = this.gameState.players[pid];
        let equity = p.cash;

        for (const [assetId, pos] of Object.entries(p.positions)) {
          const asset = this.gameState.assets.find(a => a.id === assetId);
          if (!asset) continue;

          // Revenus passifs chaque jour virtuel (uniquement en Long)
          if (isNewDay && !pos.isShort && asset.yieldRate > 0) {
            const passiveIncome = pos.qty * asset.price * asset.yieldRate;
            p.cash += passiveIncome;
            equity += passiveIncome;
          }

          const pnl = pos.isShort
            ? (pos.avgPrice - asset.price) * pos.qty * pos.leverage
            : (asset.price - pos.avgPrice) * pos.qty * pos.leverage;

          const posValue = pos.margin + pnl;

          // Liquidation si perte >= 90% de la marge avec levier
          if (pos.leverage > 1 && posValue <= pos.margin * 0.1) {
            delete p.positions[assetId];
          } else {
            equity += posValue;
          }
        }
        p.netWorth = Number(equity.toFixed(2));
      }

      if (this.gameState.timeLeft <= 0) {
        this.gameState.status = 'FINISHED';
        clearInterval(this.interval);
        this.interval = null;
        this.broadcast({ type: 'MATCH_END', state: this.getPublicState() });
      } else {
        this.broadcast({ type: 'TICK', state: this.getPublicState() });
      }
    }, 1000);
  }

  handleAction(playerId, msg) {
    if (!this.gameState || this.gameState.status !== 'PLAYING') return;
    const player = this.gameState.players[playerId];
    if (!player) return;

    if (msg.type === 'FREELANCE') {
      const now = Date.now();
      if (now - player.lastFreelance >= 15000) {
        const bonus = Math.floor(Math.random() * 40) + 35; // +35€ à +75€
        player.cash = Number((player.cash + bonus).toFixed(2));
        player.lastFreelance = now;
        this.broadcast({ type: 'TICK', state: this.getPublicState() });
      }
      return;
    }

    const asset = this.gameState.assets.find(a => a.id === msg.assetId);
    if (!asset) return;

    if (msg.type === 'OPEN_POS') {
      const amount = Number(msg.amount);
      const leverage = [1, 2, 5].includes(msg.leverage) ? msg.leverage : 1;
      const isShort = Boolean(msg.isShort);

      if (isNaN(amount) || amount < 10 || amount > player.cash) return;
      if (player.positions[asset.id]) return; // 1 position active par actif pour la clarté en duel

      player.cash = Number((player.cash - amount).toFixed(2));
      const qty = amount / asset.price;
      player.positions[asset.id] = {
        qty,
        avgPrice: asset.price,
        margin: amount,
        leverage,
        isShort
      };
      player.tradesCount++;
      this.broadcast({ type: 'TICK', state: this.getPublicState() });
    }

    if (msg.type === 'CLOSE_POS') {
      const pos = player.positions[asset.id];
      if (!pos) return;

      const pnl = pos.isShort
        ? (pos.avgPrice - asset.price) * pos.qty * pos.leverage
        : (asset.price - pos.avgPrice) * pos.qty * pos.leverage;

      const payout = Math.max(0, pos.margin + pnl);
      player.cash = Number((player.cash + payout).toFixed(2));
      delete player.positions[asset.id];
      player.tradesCount++;
      this.broadcast({ type: 'TICK', state: this.getPublicState() });
    }
  }

  getPublicState() {
    return this.gameState;
  }

  broadcast(payload) {
    const str = JSON.stringify(payload);
    for (const ws of this.sessions.keys()) {
      try {
        ws.send(str);
      } catch (e) {}
    }
  }
}
