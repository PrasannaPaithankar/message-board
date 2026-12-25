import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { DatabaseSync } from 'node:sqlite';

const digest = key => createHash('sha256').update(key).digest('hex');

export function openBoard(path) {
  const db = new DatabaseSync(path, { timeout: 3000 });
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (name TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY, author TEXT NOT NULL, text TEXT NOT NULL,
      created TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    );
  `);
  return db;
}

export function issue(db, name) {
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name)) throw Error('Invalid account name');
  const key = randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO accounts VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET digest = excluded.digest')
    .run(name, digest(key));
  return key;
}

export function boardServer(db, proxy = false, now = Date.now) {
  const assets = new Map([
    ['/', ['text/html', readFileSync(new URL('index.html', import.meta.url))]],
    ['/board.js', ['text/javascript', readFileSync(new URL('board.js', import.meta.url))]],
  ]);
  const failures = new Map();
  const windowMs = 60_000;
  const cleanup = setInterval(() => {
    for (const [ip, times] of failures) {
      if (times.at(-1) <= now() - windowMs) failures.delete(ip);
    }
  }, windowMs).unref();

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    function send(status, data) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(typeof data === 'string' ? { error: data } : data));
    }

    try {
      const asset = assets.get(req.url);
      if (asset && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': `${asset[0]}; charset=utf-8` });
        return res.end(asset[1]);
      }
      const [path, query] = req.url.split('?');
      if (path !== '/messages') return send(404, 'Not found');
      const ip = proxy ? req.headers['x-real-ip'] : req.socket.remoteAddress;
      if (!isIP(ip)) return send(400, 'Missing or invalid proxy address');
      const time = now();
      const recent = (failures.get(ip) ?? []).filter(t => t > time - windowMs);
      if (recent.length >= 5) {
        res.setHeader('Retry-After', Math.ceil((recent[0] + windowMs - time) / 1000));
        return send(429, 'Too many failed attempts. Try again in one minute.');
      }
      const key = /^Bearer ([\w-]{43})$/i.exec(req.headers.authorization)?.[1];
      const account = key && db.prepare('SELECT name FROM accounts WHERE digest = ?').get(digest(key));
      if (!account) {
        recent.push(time);
        failures.set(ip, recent);
        return send(401, 'Invalid or revoked key');
      }
      const author = account.name;
      if (req.method === 'GET') {
        const params = new URLSearchParams(query);
        const after = params.get('after');
        const before = params.get('before');
        const cursor = after ?? before;
        if ((after !== null && before !== null) ||
            (cursor !== null && (!/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor))))) {
          return send(400, 'Expected a single non-negative integer cursor');
        }
        const messages = after !== null
          ? db.prepare('SELECT * FROM messages WHERE id > ? ORDER BY id LIMIT 100').all(Number(after))
          : db.prepare('SELECT * FROM messages WHERE id < ? ORDER BY id DESC LIMIT 100')
              .all(Number(before ?? Number.MAX_SAFE_INTEGER)).reverse();
        return send(200, { account: author, messages });
      }
      if (req.method !== 'POST') return send(405, 'Use GET or POST');
      if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
        return send(415, 'Expected application/json');
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 32768) return send(413, 'Request exceeds 32 KiB');
        chunks.push(chunk);
      }
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString());
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        return send(400, 'Invalid JSON');
      }
      if (typeof body?.text !== 'string' || !body.text.trim() || body.text.length > 4000) {
        return send(400, 'Enter 1 to 4000 characters');
      }
      const message = db.prepare('INSERT INTO messages (author, text) VALUES (?, ?) RETURNING *')
        .get(author, body.text.trim());
      send(201, message);
    } catch (error) {
      console.error(error);
      if (!res.headersSent) send(500, 'Board request failed');
    }
  });
  server.on('close', () => clearInterval(cleanup));
  return server;
}

if (import.meta.main) {
  const [command, name] = process.argv.slice(2);
  const db = openBoard(new URL('board.sqlite', import.meta.url));
  if (command === 'issue' && name) {
    console.log(issue(db, name));
  } else if (command === 'revoke' && name) {
    if (!db.prepare('DELETE FROM accounts WHERE name = ?').run(name).changes) throw Error('Unknown account');
    console.log(`Revoked ${name}`);
  } else if (command === 'serve' && (!name || name === '--proxy')) {
    boardServer(db, name === '--proxy').listen(8787, '127.0.0.1', () => {
      console.log('Board listening on 127.0.0.1:8787');
    });
  } else {
    throw Error('Usage: node board.mjs issue NAME | revoke NAME | serve [--proxy]');
  }
}
