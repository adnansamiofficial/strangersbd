const byId = id => document.getElementById(id);
const chat = byId('conversation');
const friendsDialog = byId('friends-dialog');
const restrictionDialog = byId('restriction-dialog');
const chatMessages = byId('messages');
const messageInput = byId('message');
const inlinePanel = byId('chat-inline');
const topics = [...document.querySelectorAll('.topic')];

const state = {
  socket: null,
  connection: null,
  initialized: false,
  guest: null,
  friends: [],
  unread: new Set(),
  restriction: null,
  mode: 'idle',
  revision: 0,
  partner: null,
  dmMessages: new Map(),
  verification: null,
  turnstile: null,
  hiddenTimer: null,
  idleTimer: null,
};

function feedback(id, text = '') {
  const element = byId(id);
  element.textContent = text;
  element.hidden = !text;
}

function setOnline(count) {
  if (Number.isInteger(count)) {
    byId('online-count').textContent = `${count} online`;
  }
}

async function refreshPresence() {
  if (state.socket?.connected) return;
  try {
    const response = await fetch('/api/presence');
    if (response.ok) setOnline((await response.json()).online);
  } catch {
    // The live count updates independently when a guest connects.
  }
}

function showDialog(dialog) {
  if (!dialog.open) dialog.showModal();
}

function textElement(tag, text, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

function renderFriends() {
  byId('guest-name').textContent = state.guest ? `You’re ${state.guest}` : '';
  const list = byId('friends-list');
  list.replaceChildren();
  byId('friends-status').textContent = state.friends.length ? '' : 'Your friends appear here after you both agree to connect.';
  for (const friend of state.friends) {
    const row = document.createElement('li');
    const button = textElement('button', friend.name);
    button.type = 'button';
    button.append(textElement('small', state.unread.has(friend.id) ? 'New message' : friend.online ? 'Online' : 'Offline'));
    button.addEventListener('click', () => openDirectChat(friend));
    row.append(button);
    list.append(row);
  }
}

function updateFriends(friends) {
  state.friends = friends;
  if (friendsDialog.open) renderFriends();
}

function setInline(message, actions = []) {
  inlinePanel.hidden = !message;
  inlinePanel.replaceChildren();
  if (!message) return;
  inlinePanel.append(textElement('p', message));
  if (!actions.length) return;
  const controls = document.createElement('div');
  controls.className = 'inline-actions';
  for (const [label, action] of actions) {
    const button = textElement('button', label, 'button button-plain');
    button.type = 'button';
    button.addEventListener('click', action);
    controls.append(button);
  }
  inlinePanel.append(controls);
}

function stopIdleTimer() {
  clearTimeout(state.idleTimer);
}

function idleDisconnect() {
  stopIdleTimer();
  if (!chat.open && !friendsDialog.open && !restrictionDialog.open) {
    state.idleTimer = setTimeout(() => state.socket?.disconnect(), 45_000);
  }
}

function request(event, ...args) {
  if (!state.socket?.connected) return Promise.reject(new Error('Reconnect to continue.'));
  return state.socket.timeout(9_000).emitWithAck(event, ...args).then(result => {
    if (result?.error) throw Object.assign(new Error(result.error), { verify: result.verify });
    return result ?? {};
  }, () => {
    throw new Error('The connection timed out. Try again.');
  });
}

function chatAction(event, args = [], onSuccess = null) {
  feedback('chat-feedback');
  return request(event, ...args).then(result => onSuccess?.(result)).catch(error => {
    if (chat.open) feedback('chat-feedback', error.message);
  });
}

function installSocket(socket) {
  socket.on('connect', () => {
    request('hello').catch(error => {
      state.onHelloError?.(error);
    });
  });
  socket.on('online', setOnline);
  socket.on('ready', data => {
    state.initialized = true;
    state.guest = data.name;
    state.restriction = null;
    restrictionDialog.close();
    updateFriends(data.friends);
  });
  socket.on('searching', () => {
    if (chat.open && state.mode === 'waiting') {
      waiting('Looking for a stranger', 'Keep this tab open while we find someone.', true);
    }
  });
  socket.on('matched', data => {
    if (!chat.open || state.mode !== 'waiting') {
      socket.emit('stop');
      return;
    }
    state.mode = 'match';
    state.revision += 1;
    state.partner = data.name;
    const subtitle = data.common.length ? `Shared interests · ${data.common.join(', ')}` : 'Anonymous chat';
    showMessages(data.name, subtitle, true);
    addMessage('You’re connected. Say hello!', false, true);
    byId('add-friend').disabled = false;
    byId('add-friend').lastChild.textContent = ' Add friend';
    byId('report-chat').disabled = false;
    messageInput.focus();
  });
  socket.on('partner_left', () => {
    if (state.mode !== 'match' || !chat.open) return;
    state.mode = 'stopped';
    state.revision += 1;
    byId('chat-subtitle').textContent = 'This chat has ended';
    byId('message-form').hidden = true;
    byId('typing').textContent = '';
    byId('add-friend').hidden = true;
    byId('report-chat').hidden = true;
    byId('open-games').hidden = true;
    setInline();
    addMessage('The other person left the chat.', false, true);
  });
  socket.on('msg', ({ text }) => {
    if (chat.open && state.mode === 'match') addMessage(text);
  });
  socket.on('typing', value => {
    if (state.mode === 'match') byId('typing').textContent = value ? 'Typing…' : '';
  });
  socket.on('notice', text => {
    if (chat.open) feedback('chat-feedback', text);
  });
  socket.on('warning', ({ count, max }) => {
    if (chat.open) feedback('chat-feedback', `Chat rule warning ${count} of ${max}.`);
  });
  socket.on('banned', data => {
    state.initialized = true;
    state.restriction = data;
    showRestriction(data);
  });
  socket.on('add_request', () => {
    if (state.mode !== 'match') return;
    setInline('They sent you a friend request.', [
      ['Accept', () => chatAction('add')],
      ['Decline', () => chatAction('add_decline', [], () => setInline())],
    ]);
  });
  socket.on('friend_added', data => {
    updateFriends(data.friends);
    if (data.inMatch && state.mode === 'match') {
      setInline('You’re friends now. Find this chat in Friends.');
      byId('add-friend').disabled = true;
      byId('add-friend').lastChild.textContent = ' Friends';
    }
  });
  socket.on('add_declined', () => {
    if (state.mode === 'match') {
      byId('add-friend').disabled = false;
      byId('add-friend').lastChild.textContent = ' Add friend';
      setInline('The friend request was declined.');
    }
  });
  socket.on('dm', ({ contact, message }) => {
    if (state.mode === 'dm' && state.partner?.id === contact) {
      renderDirectMessages([message]);
    } else if (!message.mine) {
      state.unread.add(contact);
      if (friendsDialog.open) renderFriends();
    }
  });
  socket.on('game_invite', type => {
    if (state.mode !== 'match') return;
    setInline(`They invited you to play ${gameName(type)}.`, [
      ['Play', () => chatAction('game_accept', [type])],
      ['Decline', () => chatAction('game_decline', [], () => setInline())],
    ]);
  });
  socket.on('game_declined', () => {
    if (state.mode === 'match') setInline('They passed on the game.');
  });
  socket.on('game_card', ({ type, card }) => {
    if (state.mode !== 'match') return;
    if (type === 'tod') {
      setInline(`${card.kind} · ${card.text}`, [['Next card', () => chatAction('game_next')]]);
      return;
    }
    state.gameOptions = card.options;
    setInline('Would you rather…', card.options.map((option, index) => [
      option, () => {
        setInline('Waiting for their pick…');
        chatAction('game_pick', [index]);
      },
    ]));
  });
  socket.on('game_reveal', ({ mine, theirs }) => {
    if (state.mode === 'match' && state.gameOptions) {
      setInline(`You chose ${state.gameOptions[mine]}. They chose ${state.gameOptions[theirs]}.`, [
        ['Next card', () => chatAction('game_next')],
      ]);
    }
  });
  socket.on('disconnect', () => {
    state.initialized = false;
    if (!chat.open || state.mode === 'idle') return;
    state.mode = 'stopped';
    state.revision += 1;
    waiting('Chat disconnected', 'Reconnect to continue chatting.', false);
    byId('try-again').textContent = state.partner?.id ? 'Reconnect' : 'Find another match';
    byId('try-again').hidden = false;
  });
}

function waitForGuest(socket) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => fail(new Error('The chat server took too long to respond. Try again.')), 13_000);
    function cleanup() {
      clearTimeout(timer);
      socket.off('ready', finish);
      socket.off('banned', finish);
      socket.off('connect_error', fail);
      state.onHelloError = null;
    }
    function finish() {
      cleanup();
      resolve();
    }
    function fail(error) {
      cleanup();
      reject(error);
    }
    socket.once('ready', finish);
    socket.once('banned', finish);
    socket.once('connect_error', fail);
    state.onHelloError = fail;
    if (socket.connected) request('hello').catch(fail);
    else socket.connect();
  });
}

async function connectGuest() {
  stopIdleTimer();
  if (state.socket?.connected && state.initialized) return;
  if (!state.connection) state.connection = (async () => {
    const response = await fetch('/api/session', { method: 'POST' });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error ?? 'The chat server is unavailable. Try again.');
    }
    if (!state.socket) {
      const { io } = await import('/vendor/socket.io.esm.min.js');
      state.socket = io({ autoConnect: false, transports: ['websocket'], reconnectionAttempts: 4 });
      installSocket(state.socket);
    }
    await waitForGuest(state.socket);
  })().finally(() => {
    state.connection = null;
    idleDisconnect();
  });
  await state.connection;
}

function waiting(title, description, searching) {
  byId('chat-heading').textContent = 'Stranger chat';
  byId('chat-subtitle').textContent = '';
  byId('active-chat').hidden = true;
  byId('chat-waiting').hidden = false;
  byId('waiting-title').textContent = title;
  byId('waiting-text').textContent = description;
  byId('try-again').hidden = true;
  byId('chat-waiting').classList.toggle('is-searching', searching);
  feedback('chat-feedback');
}

function showMessages(title, subtitle, stranger) {
  byId('chat-heading').textContent = title;
  byId('chat-subtitle').textContent = subtitle;
  byId('chat-waiting').hidden = true;
  byId('active-chat').hidden = false;
  byId('chat-tools').hidden = !stranger;
  for (const id of ['add-friend', 'open-games', 'report-chat', 'message-form']) byId(id).hidden = false;
  chatMessages.replaceChildren();
  messageInput.value = '';
  byId('typing').textContent = '';
  setInline();
  feedback('chat-feedback');
}

function addMessage(text, mine = false, notice = false) {
  const style = notice ? 'bubble-note' : mine ? 'bubble bubble-mine' : 'bubble';
  chatMessages.append(textElement('p', text, style));
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function renderDirectMessages(messages) {
  for (const message of messages) state.dmMessages.set(message.id, message);
  const sorted = [...state.dmMessages.values()].sort((a, b) => a.id - b.id);
  const recent = sorted.slice(-50);
  state.dmMessages = new Map(recent.map(message => [message.id, message]));
  chatMessages.replaceChildren();
  if (!recent.length) addMessage('Say hello. Your messages with this friend stay here.', false, true);
  for (const message of recent) addMessage(message.text, message.mine);
}

function showRestriction(data) {
  if (chat.open) chat.close();
  if (friendsDialog.open) friendsDialog.close();
  const end = data.until ? new Date(data.until).toLocaleString() : '';
  byId('restriction-text').textContent = data.permanent
    ? 'This guest has a permanent chat restriction.'
    : `This guest is restricted until ${end}.`;
  byId('appeal-form').hidden = data.appealed;
  feedback('appeal-feedback', data.appealed ? 'Your appeal is waiting for review.' : '');
  showDialog(restrictionDialog);
}

async function getVerificationToken() {
  if (state.verification === null) {
    const response = await fetch('/api/config');
    if (!response.ok) throw new Error('Unable to check matchmaking. Try again shortly.');
    state.verification = (await response.json()).turnstile || false;
  }
  if (!state.verification) return '';
  if (!state.turnstile) {
    if (!window.turnstile) {
      await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.onload = resolve;
        script.onerror = () => {
          script.remove();
          reject(new Error('The security check could not load. Try again.'));
        };
        document.head.append(script);
      });
    }
    state.turnstile = { token: '' };
    byId('verification').hidden = false;
    window.turnstile.ready(() => {
      state.turnstile.id = window.turnstile.render('#verification', {
        sitekey: state.verification,
        callback: token => {
          state.turnstile.token = token;
          feedback('match-feedback', 'Security check complete. You can start chatting.');
        },
        'expired-callback': () => { state.turnstile.token = ''; },
      });
    });
  }
  if (!state.turnstile.token) throw new Error('Complete the security check to find a match.');
  return state.turnstile.token;
}

async function findMatch() {
  const start = byId('start-chat');
  if (start.disabled) return;
  start.disabled = true;
  feedback('match-feedback');
  const revision = ++state.revision;
  try {
    const token = await getVerificationToken();
    await connectGuest();
    if (state.restriction && (state.restriction.permanent || new Date(state.restriction.until).getTime() > Date.now())) {
      showRestriction(state.restriction);
      return;
    }
    if (state.restriction) await request('hello');
    if (revision !== state.revision) return;
    const interests = topics.filter(topic => topic.getAttribute('aria-pressed') === 'true')
      .map(topic => topic.lastChild.textContent.trim());
    state.mode = 'waiting';
    state.partner = null;
    waiting('Finding a stranger', 'Matching you with someone available.', true);
    showDialog(chat);
    stopIdleTimer();
    await request('find', {
      interests, region: byId('region').value, token,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  } catch (error) {
    if (revision !== state.revision) return;
    if (chat.open) chat.close();
    feedback('match-feedback', error.message);
    if (error.verify && state.turnstile) {
      state.turnstile.token = '';
      if (state.turnstile.id) window.turnstile.reset(state.turnstile.id);
    }
  } finally {
    start.disabled = false;
    idleDisconnect();
  }
}

async function openFriends() {
  if (chat.open) chat.close();
  showDialog(friendsDialog);
  stopIdleTimer();
  byId('friends-status').textContent = 'Loading friends…';
  try {
    await connectGuest();
    if (state.restriction) return showRestriction(state.restriction);
    updateFriends((await request('friends')).friends);
  } catch (error) {
    byId('friends-status').textContent = error.message;
  }
}

async function openDirectChat(friend) {
  if (friendsDialog.open) friendsDialog.close();
  const revision = ++state.revision;
  state.mode = 'dm';
  state.partner = friend;
  state.dmMessages.clear();
  state.unread.delete(friend.id);
  showMessages(friend.name, 'Friend message', false);
  addMessage('Loading conversation…', false, true);
  showDialog(chat);
  stopIdleTimer();
  try {
    await connectGuest();
    if (state.restriction) return showRestriction(state.restriction);
    if (revision !== state.revision) return;
    const { messages } = await request('dm_history', friend.id);
    if (revision === state.revision) {
      renderDirectMessages(messages);
      messageInput.focus();
    }
  } catch (error) {
    if (revision === state.revision) feedback('chat-feedback', error.message);
  }
}

function gameName(type) {
  return type === 'wyr' ? 'Would You Rather' : 'Truth or Dare';
}

for (const button of topics) {
  button.addEventListener('click', () => button.setAttribute('aria-pressed', button.getAttribute('aria-pressed') !== 'true'));
}
byId('match-form').addEventListener('submit', event => {
  event.preventDefault();
  findMatch();
});
for (const trigger of [byId('open-friends'), ...document.querySelectorAll('[data-friends]')]) {
  trigger.addEventListener('click', event => {
    event.preventDefault();
    openFriends();
  });
}
for (const trigger of document.querySelectorAll('[data-rules]')) {
  trigger.addEventListener('click', () => showDialog(byId('rules-dialog')));
}
byId('close-chat').addEventListener('click', () => chat.close());
chat.addEventListener('close', () => {
  state.revision += 1;
  if (state.mode === 'match' || state.mode === 'waiting') {
    if (state.socket?.connected) state.socket.emit('stop');
  }
  state.mode = 'idle';
  state.partner = null;
  idleDisconnect();
});
friendsDialog.addEventListener('close', idleDisconnect);
restrictionDialog.addEventListener('close', idleDisconnect);
byId('try-again').addEventListener('click', () => {
  if (state.partner?.id) openDirectChat(state.partner);
  else findMatch();
});
byId('next-chat').addEventListener('click', findMatch);

byId('add-friend').addEventListener('click', () => {
  chatAction('add', [], result => {
    if (result.pending && state.mode === 'match') setInline('Friend request sent.');
  });
});
byId('report-chat').addEventListener('click', () => {
  setInline('Report this stranger for breaking the chat rules?', [
    ['Send report', () => chatAction('report', [], result => {
      if (state.mode === 'match') {
        setInline(result.alreadyReported ? 'You’ve already reported this guest.' : 'Report sent.');
        byId('report-chat').disabled = true;
      }
    })],
    ['Cancel', () => setInline()],
  ]);
});
byId('open-games').addEventListener('click', () => {
  setInline('Invite them to a game', ['wyr', 'tod'].map(type => [
    gameName(type), () => chatAction('game_start', [type], () => setInline('Game invitation sent.')),
  ]));
});

let typingTimer;
let typingNow = false;
messageInput.addEventListener('input', () => {
  if (state.mode !== 'match' || !state.socket?.connected) return;
  if (!typingNow) state.socket.emit('typing', true);
  typingNow = true;
  const revision = state.revision;
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    typingNow = false;
    if (state.mode === 'match' && revision === state.revision && state.socket.connected) state.socket.emit('typing', false);
  }, 900);
});

byId('message-form').addEventListener('submit', async event => {
  event.preventDefault();
  const text = messageInput.value.trim();
  if (!text) return;
  const send = event.currentTarget.querySelector('button');
  const revision = state.revision;
  const dm = state.mode === 'dm';
  send.disabled = true;
  feedback('chat-feedback');
  try {
    const result = dm
      ? await request('dm', { to: state.partner.id, text })
      : await request('msg', text);
    if (revision !== state.revision) return;
    if (dm) renderDirectMessages([result.message]);
    else addMessage(text, true);
    if (messageInput.value.trim() === text) messageInput.value = '';
    messageInput.focus();
  } catch (error) {
    if (revision === state.revision) feedback('chat-feedback', error.message);
  } finally {
    send.disabled = false;
  }
});

byId('appeal-form').addEventListener('submit', async event => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('button');
  submit.disabled = true;
  try {
    await connectGuest();
    const result = await request('appeal', byId('appeal').value);
    if (result.appealed) {
      state.restriction.appealed = true;
      byId('appeal-form').hidden = true;
      byId('appeal').value = '';
      feedback('appeal-feedback', 'Your appeal is waiting for review.');
    }
  } catch (error) {
    feedback('appeal-feedback', error.message);
  } finally {
    submit.disabled = false;
  }
});

document.addEventListener('visibilitychange', () => {
  clearTimeout(state.hiddenTimer);
  if (document.hidden) {
    state.hiddenTimer = setTimeout(() => state.socket?.disconnect(), 90_000);
  } else {
    refreshPresence();
  }
});
window.addEventListener('pagehide', () => state.socket?.disconnect());
const hero = byId('hero-image');
function useOriginalImage() {
  hero.removeAttribute('srcset');
  hero.src = '/img/chat-bubbles.webp';
}
hero.addEventListener('error', useOriginalImage, { once: true });
if (hero.complete && !hero.naturalWidth) useOriginalImage();
refreshPresence();
