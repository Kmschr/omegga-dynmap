const fs = require('fs');
const path = require('path');
const http = require('http');

const PUBLIC_DIR = path.join(__dirname, 'public');
const PLAYER_CACHE_MS = 500;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

module.exports = class Dynmap {
  constructor(omegga, config, store) {
    this.omegga = omegga;
    this.config = config;
    this.store = store;
    this.server = null;
    this.saveTimer = null;
    this.playerCache = { at: 0, promise: null };
  }

  async init() {
    const port = this.config.port || 8480;

    this.server = http.createServer((req, res) => {
      this.handleRequest(req, res).catch(err => {
        console.error('request error:', err);
        if (!res.headersSent) res.writeHead(500);
        res.end('internal server error');
      });
    });

    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(port, () => {
        this.server.removeListener('error', reject);
        resolve();
      });
    });
    console.log(`dynmap hosted on port ${port}`);

    const saveMinutes = this.config['save-interval'];
    if (saveMinutes > 0) {
      this.saveTimer = setInterval(() => {
        this.omegga.saveWorld().catch(err => console.error('autosave failed:', err));
      }, saveMinutes * 60 * 1000);
    }

    this.omegga.on('cmd:dynmap', speaker => {
      this.omegga.whisper(speaker, `Map hosted on port ${port}`);
    });

    return { registeredCommands: ['dynmap'] };
  }

  async stop() {
    if (this.saveTimer) clearInterval(this.saveTimer);
    if (this.server) {
      await new Promise(resolve => this.server.close(resolve));
    }
  }

  async handleRequest(req, res) {
    const url = new URL(req.url, 'http://localhost');

    if (url.pathname === '/api/world') return this.serveWorld(req, res);
    if (url.pathname === '/api/players') return this.servePlayers(req, res);
    if (url.pathname === '/api/info') return this.serveInfo(res);
    return this.serveStatic(url.pathname, res);
  }

  // active world file: configured name, else most recently modified .brdb
  findWorldFile() {
    if (this.config.world) {
      const file = this.omegga.getWorldPath(this.config.world);
      return file && fs.existsSync(file) ? file : null;
    }

    const worlds = this.omegga.getWorlds();
    let newest = null;
    let newestMtime = -1;
    for (const file of worlds) {
      const stat = fs.statSync(file, { throwIfNoEntry: false });
      if (stat && stat.mtimeMs > newestMtime) {
        newestMtime = stat.mtimeMs;
        newest = file;
      }
    }
    return newest;
  }

  serveWorld(req, res) {
    const file = this.findWorldFile();
    if (!file) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'no world found' }));
      return;
    }

    const stat = fs.statSync(file);
    const etag = `"${stat.size}-${Math.round(stat.mtimeMs)}"`;
    const headers = {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-cache',
      ETag: etag,
      'X-World-Name': encodeURIComponent(path.basename(file, '.brdb')),
    };

    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    if (req.method === 'HEAD') {
      res.writeHead(200, headers);
      res.end();
      return;
    }

    // read whole file rather than streaming so a mid-read world save
    // can't interleave old and new pages quite as easily
    const body = fs.readFileSync(file);
    headers['Content-Length'] = body.length;
    res.writeHead(200, headers);
    res.end(body);
  }

  // positions are fetched via console commands; cache briefly so many
  // browser tabs don't each trigger their own GetAll spam
  getPlayerPositions() {
    const now = Date.now();
    if (!this.playerCache.promise || now - this.playerCache.at > PLAYER_CACHE_MS) {
      this.playerCache = {
        at: now,
        promise: this.omegga.getAllPlayerPositions().catch(() => []),
      };
    }
    return this.playerCache.promise;
  }

  async servePlayers(req, res) {
    const positions = this.omegga.started ? await this.getPlayerPositions() : [];
    const players = positions.map(p => ({
      name: p.player.name,
      pos: p.pos,
      isDead: p.isDead,
    }));
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-cache',
    });
    res.end(JSON.stringify(players));
  }

  serveInfo(res) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      playerPollSeconds: this.config['player-poll-interval'] || 2,
    }));
  }

  serveStatic(pathname, res) {
    if (pathname === '/') pathname = '/index.html';

    const file = path.normalize(path.join(PUBLIC_DIR, pathname));
    if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }

    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  }
};
