import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { boardServer, issue, openBoard } from './board.mjs';

async function start(t, db, ...options) {
  const server = boardServer(db, ...options).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test('shared feed persists, identifies senders by key and supports incremental reads', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-board-'));
  const file = join(dir, 'test.sqlite');
  const db = openBoard(file);
  t.after(() => {
    if (db.isOpen) db.close();
    rmSync(file);
    rmdirSync(dir);
  });
  const url = await start(t, db);
  assert.match(await (await fetch(url)).text(), /Owner key/);
  const owner = issue(db, 'owner');
  const agent = issue(db, 'lab');
  const headers = key => ({ Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' });
  const post = (key, text) => fetch(`${url}/messages`, {
    method: 'POST', headers: headers(key), body: JSON.stringify({ text, author: 'owner' }),
  });
  assert.equal((await post(agent, '  ')).status, 400);
  assert.equal((await post(agent, 'x'.repeat(4001))).status, 400);
  const prompt = await (await post(owner, 'Status?')).json();
  assert.equal(prompt.author, 'owner');
  const feed = await fetch(`${url}/messages?after=0`, { headers: headers(agent) });
  assert.deepEqual(await feed.json(), { account: 'lab', messages: [prompt] });
  const reply = await (await post(agent, 'Ready')).json();
  assert.equal(reply.author, 'lab');
  issue(db, 'lab');
  assert.equal((await post(agent, 'stale')).status, 401);
  db.close();
  const reopened = openBoard(file);
  try {
    const next = await start(t, reopened);
    const res = await fetch(`${next}/messages?after=${prompt.id}`, { headers: headers(owner) });
    assert.deepEqual((await res.json()).messages, [reply]);
  } finally {
    reopened.close();
  }
});

test('five failures across API methods lock only that proxy IP for a rolling minute', async t => {
  const db = openBoard(':memory:');
  t.after(() => db.close());
  let now = 0;
  const url = await start(t, db, true, () => now);
  const key = issue(db, 'owner');
  const attempt = (ip, token, method = 'GET') => fetch(`${url}/messages`, {
    method, headers: { 'X-Real-IP': ip, Authorization: `Bearer ${token}` },
  });
  assert.equal((await fetch(`${url}/messages`)).status, 400);
  for (let i = 0; i < 5; i++) {
    assert.equal((await attempt('192.0.2.1', 'bad', i % 2 ? 'GET' : 'POST')).status, 401);
  }
  const blocked = await attempt('192.0.2.1', key);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get('retry-after'), '60');
  assert.equal((await attempt('192.0.2.2', key)).status, 200);
  now = 60_000;
  assert.equal((await attempt('192.0.2.1', key)).status, 200);
});
