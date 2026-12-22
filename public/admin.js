const byId = id => document.getElementById(id);
const login = byId('moderator-login');
const status = byId('admin-status');
const dashboard = byId('moderation');
let password = '';
let busy = false;
let signInVersion = 0;

async function api(path, body) {
  const response = await fetch(`/api/admin/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-admin': password, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error ?? 'Moderation is unavailable. Try again.');
  return result;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function controls(id, permanent, appealId) {
  const group = element('div', '', 'inline-actions');
  const lift = element('button', appealId ? 'Approve appeal' : 'Lift restriction', 'button button-lime');
  lift.type = 'button';
  lift.addEventListener('click', () => applyAction({ id, action: 'unban', appealId }));
  group.append(lift);
  if (!permanent || appealId) {
    const ban = element('button', appealId ? 'Reject and restrict permanently' : 'Restrict permanently', 'button button-plain');
    ban.type = 'button';
    ban.addEventListener('click', () => {
      if (window.confirm('Permanently restrict this guest?')) applyAction({ id, action: 'perm', appealId });
    });
    group.append(ban);
  }
  return group;
}

function render(data) {
  byId('admin-online').textContent = `${data.online} currently online`;
  byId('admin-total').textContent = `${data.total} guest profiles`;
  const open = byId('admin-appeals');
  const bans = byId('admin-bans');
  open.replaceChildren();
  bans.replaceChildren();
  if (!data.appeals.length) open.append(element('p', 'No open appeals.'));
  if (!data.banned.length) bans.append(element('p', 'No active restrictions.'));
  for (const appeal of data.appeals) {
    const record = element('article', '', 'admin-record');
    record.append(element('strong', appeal.name), element('p', appeal.text),
      element('small', new Date(appeal.createdAt).toLocaleString()), controls(appeal.guestId, false, appeal.id));
    open.append(record);
  }
  for (const guest of data.banned) {
    const record = element('article', '', 'admin-record');
    const restriction = guest.permanent ? 'Permanent' : `Until ${new Date(guest.banUntil).toLocaleString()}`;
    record.append(element('strong', guest.name), element('small', `${restriction} · ${guest.reports} reports`),
      controls(guest.id, guest.permanent));
    bans.append(record);
  }
}

async function refresh(message = '') {
  const version = signInVersion;
  const data = await api('data');
  if (version !== signInVersion) return;
  render(data);
  status.textContent = message;
  dashboard.hidden = false;
  login.hidden = true;
}

async function applyAction(body) {
  if (busy) return;
  const version = signInVersion;
  busy = true;
  status.textContent = 'Saving moderation action…';
  try {
    await api('action', body);
    if (version === signInVersion) await refresh('Moderation action saved.');
  } catch (error) {
    if (version === signInVersion) status.textContent = error.message;
  } finally {
    if (version === signInVersion) busy = false;
  }
}

login.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  const input = byId('moderator-password');
  const submit = login.querySelector('button');
  password = input.value;
  input.value = '';
  busy = true;
  submit.disabled = true;
  status.textContent = 'Signing in…';
  try {
    await refresh();
  } catch (error) {
    password = '';
    status.textContent = error.message;
    input.focus();
  } finally {
    busy = false;
    submit.disabled = false;
  }
});

byId('refresh-admin').addEventListener('click', async () => {
  if (busy) return;
  const version = signInVersion;
  try {
    await refresh();
  } catch (error) {
    if (version === signInVersion) status.textContent = error.message;
  }
});

byId('sign-out').addEventListener('click', () => {
  signInVersion += 1;
  password = '';
  busy = false;
  dashboard.hidden = true;
  login.hidden = false;
  status.textContent = '';
  byId('admin-appeals').replaceChildren();
  byId('admin-bans').replaceChildren();
  byId('moderator-password').focus();
});
