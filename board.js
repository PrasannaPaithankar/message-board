const byId = id => document.getElementById(id);
let key = '';
let oldest;

async function request(query = '', text) {
  const response = await fetch(`/messages${query}`, {
    method: text === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: text === undefined ? undefined : JSON.stringify({ text }),
  });
  if (response.status === 401) signOut();
  const data = await response.json();
  if (!response.ok) throw Error(data.error || `Request failed (${response.status})`);
  return data;
}

function signOut() {
  key = '';
  byId('login').hidden = false;
  byId('board').hidden = byId('logout').hidden = true;
  byId('feed').replaceChildren();
  byId('compose').reset();
  byId('login').reset();
  byId('status').textContent = '';
}

async function load(older = false) {
  const { account, messages } = await request(older ? `?before=${oldest}` : '');
  if (account !== 'owner') {
    signOut();
    throw Error('Use the owner key to access this dashboard.');
  }
  byId('login').hidden = true;
  byId('board').hidden = byId('logout').hidden = false;
  const feed = byId('feed');
  if (!older) feed.textContent = messages.length ? '' : 'No messages yet.';
  oldest = messages[0]?.id;
  byId('older').hidden = messages.length < 100;
  for (const message of messages.reverse()) {
    const article = document.createElement('article');
    const header = document.createElement('header');
    const author = document.createElement('strong');
    const time = document.createElement('time');
    const body = document.createElement('p');
    const prompt = message.author === 'owner';
    if (prompt) article.className = 'prompt';
    author.textContent = prompt ? 'Your prompt' : message.author;
    time.textContent = new Date(message.created).toLocaleString();
    body.textContent = message.text;
    header.append(author, time);
    article.append(header, body);
    feed.append(article);
  }
}

async function run(action) {
  byId('status').textContent = '';
  const controls = document.querySelectorAll('button, textarea, input');
  controls.forEach(control => control.disabled = true);
  try {
    await action();
  } catch (error) {
    byId('status').textContent = error.message;
  } finally {
    controls.forEach(control => control.disabled = false);
  }
}

byId('login').onsubmit = event => {
  event.preventDefault();
  key = byId('key').value.trim();
  byId('login').reset();
  run(() => load());
};
byId('compose').onsubmit = event => {
  event.preventDefault();
  run(async () => {
    await request('', byId('text').value);
    byId('compose').reset();
    await load();
  });
};
byId('refresh').onclick = () => run(() => load());
byId('older').onclick = () => run(() => load(true));
byId('logout').onclick = signOut;
