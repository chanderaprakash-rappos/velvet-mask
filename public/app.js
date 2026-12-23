const params = new URLSearchParams(window.location.search);
const urlToken = params.get('token') || '';
const isMobileDevice = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
if (urlToken && isMobileDevice) {
  localStorage.setItem('vm_saved_token', urlToken);
}
const token = urlToken || (isMobileDevice ? localStorage.getItem('vm_saved_token') || '' : '');
if (token) {
  const mLink = document.getElementById('manifestLink');
  if (mLink) mLink.href = `/manifest.json?token=${encodeURIComponent(token)}`;
}
let appState = null;
let composerMode = 'task'; // 'task' | 'chat'
let selectedTargetId = '';
let activeFilter = 'all';
let deferredInstallPrompt = null;
let lastKnownFeedIds = new Set();
let isInitialLoad = true;
let alertsEnabled = typeof Notification !== 'undefined' && Notification.permission === 'granted';

// Register PWA Service Worker
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  const btn = document.getElementById('installBtn');
  btn.href = window.location.origin;
  btn.title = `Install App (${window.location.origin})`;
  btn.style.display = 'inline-flex';
});

document.getElementById('installBtn').addEventListener('click', async (e) => {
  e.preventDefault();
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  document.getElementById('installBtn').style.display = 'none';
});

function headers() {
  const h = { 'Content-Type': 'application/json' };
  if (token) h['x-member-token'] = token;
  return h;
}

function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2300);
}

function formatTime(iso) {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatRemaining(deadlineIso) {
  if (!deadlineIso) return null;
  const diff = new Date(deadlineIso).getTime() - Date.now();
  if (diff <= 0) return { text: 'Time up', expired: true };
  const mins = Math.floor(diff / 60000);
  const secs = Math.floor((diff % 60000) / 1000);
  return { text: `${mins}m ${String(secs).padStart(2, '0')}s left`, expired: false };
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function updateNotifyBtn() {
  const btn = document.getElementById('notifyBtn');
  if (!btn) return;
  if (typeof Notification === 'undefined') {
    btn.style.display = 'none';
    return;
  }
  if (Notification.permission === 'granted') {
    btn.textContent = '🔔 On';
    btn.classList.add('primary-outline');
    alertsEnabled = true;
  } else {
    btn.textContent = '🔔 Alerts';
    btn.classList.remove('primary-outline');
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  return Uint8Array.from([...rawData].map(c => c.charCodeAt(0)));
}

async function subscribeWebPush() {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    if (Notification.permission !== 'granted') return;
    const reg = await navigator.serviceWorker.ready;
    const keyUrl = token ? `/api/push/key?token=${encodeURIComponent(token)}` : '/api/push/key';
    const keyRes = await fetch(keyUrl);
    if (!keyRes.ok) return;
    const { publicKey } = await keyRes.json();
    if (!publicKey) return;

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey)
      });
    }
    await fetch('/api/push/subscribe', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ subscription: sub })
    });
  } catch (_) {}
}

document.getElementById('notifyBtn').addEventListener('click', async () => {
  if (typeof Notification === 'undefined') {
    showToast('Pop-up notifications not supported on this browser');
    return;
  }
  const perm = await Notification.requestPermission();
  updateNotifyBtn();
  if (perm === 'granted') {
    await subscribeWebPush();
    showToast('🔔 Mobile & Web pop-up alerts enabled!');
    sendOsNotification('Secret Santa · Velvet Mask', 'You will now get pop-up alerts even when the app is closed!');
  } else {
    showToast('Notifications blocked in browser settings');
  }
});

function playPing() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.19);
  } catch (_) {}
}

function secretStorageKey() {
  return `vm_delete_secrets_${appState?.currentMember?.id || token || 'host'}`;
}
function hiddenStorageKey() {
  return `vm_hidden_ids_${appState?.currentMember?.id || token || 'host'}`;
}
function getDeleteSecrets() {
  try { return JSON.parse(localStorage.getItem(secretStorageKey()) || '{}'); } catch (_) { return {}; }
}
function saveDeleteSecret(id, secret) {
  const map = getDeleteSecrets();
  map[id] = secret;
  localStorage.setItem(secretStorageKey(), JSON.stringify(map));
}
function getHiddenIds() {
  try { return new Set(JSON.parse(localStorage.getItem(hiddenStorageKey()) || '[]')); } catch (_) { return new Set(); }
}
function hideMessageForMe(id) {
  const set = getHiddenIds();
  set.add(id);
  localStorage.setItem(hiddenStorageKey(), JSON.stringify([...set]));
}

async function sendOsNotification(title, body) {
  if (!alertsEnabled || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      if (reg && reg.showNotification) {
        await reg.showNotification(title, {
          body,
          icon: '/icon.svg',
          badge: '/icon.svg',
          tag: 'velvet-mask-' + Date.now(),
          renotify: true,
          vibrate: [150, 80, 150]
        });
        return;
      }
    }
    new Notification(title, { body, icon: '/icon.svg' });
  } catch (_) {}
}

function notifyNewItems(newState) {
  const incoming = (newState.feed || []).filter(item => !lastKnownFeedIds.has(item.id));
  if (!isInitialLoad && incoming.length > 0) {
    const latest = incoming[incoming.length - 1];
    const myId = newState.currentMember?.id;
    const isForMe = latest.type === 'task' && (latest.targetId === myId || latest.targetId === 'all');
    const title = latest.type === 'task'
      ? (isForMe ? '🎯 Secret Santa task for YOU!' : `🎯 New task for ${latest.targetName}`)
      : '💬 New anonymous message';
    showToast(title);
    playPing();
    sendOsNotification(title, latest.text);
  }
  lastKnownFeedIds = new Set((newState.feed || []).map(f => f.id));
  isInitialLoad = false;
}

async function fetchState() {
  try {
    const url = token ? `/api/state?token=${encodeURIComponent(token)}` : '/api/state';
    const res = await fetch(url);
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      document.getElementById('subInfo').textContent = 'Invite link expired or invalid';
      document.getElementById('chatStream').innerHTML = `
        <div class="bubble" style="align-self:center; text-align:center; max-width:420px; margin-top:24px;">
          <div style="font-weight:700; margin-bottom:6px; color:#b91c1c;">⚠️ Invite Link Expired or Invalid</div>
          <div style="font-size:13px; color:#54656f; margin-bottom:12px;">
            ${escapeHtml(err.error || 'Ask the group Host to send you a fresh invite link from "+ Invite / Manage Players".')}
          </div>
          <a href="/" class="status-btn" style="text-decoration:none; display:inline-block;">Open as Host / Retry</a>
        </div>
      `;
      return;
    }
    const nextState = await res.json();
    notifyNewItems(nextState);
    appState = nextState;
    if (!selectedTargetId && appState.members.length > 0) {
      const other = appState.members.find(m => m.id !== appState.currentMember?.id);
      selectedTargetId = other ? other.id : appState.members[0].id;
    }
    render();
  } catch (_) {
    document.getElementById('subInfo').textContent = 'Connection error — retrying...';
  }
}

function render() {
  if (!appState) return;
  const isAdmin = appState.currentMember?.role === 'admin';
  const meName = appState.currentMember?.name || 'Player';

  document.getElementById('subInfo').textContent = `Signed in as ${meName} · ${appState.members.length}/${appState.maxMembers} members`;
  document.getElementById('playerCountBtn').textContent = `${appState.members.length}/${appState.maxMembers}`;
  document.getElementById('sidebarCount').textContent = `${appState.members.length} / ${appState.maxMembers}`;
  document.getElementById('viewerRoleText').textContent = isAdmin
    ? 'You are Host (senders remain hidden to you)'
    : `Playing as ${meName}`;

  document.getElementById('sidebarPlayers').innerHTML = appState.members.map(m => `
    <div class="sp-row">
      <div class="sp-left">
        <div class="sp-avatar">${escapeHtml(m.name.charAt(0).toUpperCase())}</div>
        <span class="sp-name">${escapeHtml(m.name)}${m.id === appState.currentMember?.id ? ' (You)' : ''}</span>
      </div>
      ${m.role === 'admin' ? '<span class="sp-badge">Host</span>' : ''}
    </div>
  `).join('');

  // Squad Scoreboard stats
  const allTasks = appState.feed.filter(f => f.type === 'task');
  const doneCount = allTasks.filter(t => t.status === 'Done').length;
  const pendingCount = allTasks.length - doneCount;
  const pct = allTasks.length ? Math.round((doneCount / allTasks.length) * 100) : 0;
  document.getElementById('statTotal').textContent = allTasks.length;
  document.getElementById('statPending').textContent = pendingCount;
  document.getElementById('statDone').textContent = doneCount;
  document.getElementById('completionPct').textContent = `${pct}%`;
  document.getElementById('progressFill').style.width = `${pct}%`;

  document.getElementById('lanUrlCode').textContent = appState.lanUrl || window.location.origin;
  document.getElementById('addPlayerForm').style.display = isAdmin ? 'grid' : 'none';
  document.getElementById('adminRoundControls').style.display = isAdmin ? 'flex' : 'none';
  document.getElementById('addPlayerBtn').disabled = appState.members.length >= appState.maxMembers;

  // Render target player pills for Give Task mode
  const targetStrip = document.getElementById('targetStrip');
  targetStrip.style.display = composerMode === 'task' ? 'flex' : 'none';
  document.getElementById('vibeSelect').style.display = composerMode === 'task' ? 'inline-block' : 'none';
  document.getElementById('timerSelect').style.display = composerMode === 'task' ? 'inline-block' : 'none';
  document.getElementById('composerInput').placeholder = composerMode === 'task'
    ? 'Assign an anonymous task to the selected player...'
    : 'Send an anonymous whisper to the group...';

  const targets = [
    ...appState.members.map(m => ({
      id: m.id,
      label: m.id === appState.currentMember?.id ? `@${m.name} (You)` : `@${m.name}`
    })),
    { id: 'all', label: '@Everyone' }
  ];
  targetStrip.innerHTML = `
    <button type="button" class="target-chip random-btn" onclick="pickRandomTarget()">🎲 Random</button>
    ${targets.map(t => `
      <button type="button" class="target-chip ${selectedTargetId === t.id ? 'selected' : ''}" onclick="selectTarget('${t.id}')">
        ${escapeHtml(t.label)}
      </button>
    `).join('')}
  `;

  // Render chat & task feed
  const stream = document.getElementById('chatStream');
  const shouldScroll = stream.scrollTop + stream.clientHeight >= stream.scrollHeight - 50;
  const hiddenIds = getHiddenIds();
  const deleteSecrets = getDeleteSecrets();
  const filtered = appState.feed.filter(item => {
    if (hiddenIds.has(item.id)) return false;
    if (activeFilter === 'tasks') return item.type === 'task';
    if (activeFilter === 'pending') return item.type === 'task' && item.status !== 'Done';
    if (activeFilter === 'done') return item.type === 'task' && item.status === 'Done';
    return true;
  });

  stream.innerHTML = filtered.map(item => {
    if (item.type === 'task') {
      const canUpdateStatus = item.targetId === 'all' || item.targetId === appState.currentMember?.id;
      const canDeleteTask = Boolean(deleteSecrets[item.id]);
      const nextStatus = item.status === 'Pending' ? 'Accepted' : item.status === 'Accepted' ? 'Done' : 'Pending';
      const btnLabel = item.status === 'Pending' ? 'Mark Accepted' : item.status === 'Accepted' ? 'Mark Completed' : 'Completed ✓';
      const readonlyLabel = item.status === 'Pending' ? '⏳ Pending' : item.status === 'Accepted' ? '⚡ Accepted' : '✅ Completed';
      const rem = item.status !== 'Done' ? formatRemaining(item.deadline) : null;
      return `
        <article class="bubble task ${item.status === 'Done' ? 'done' : ''}">
          <div class="bubble-top">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="sender-mask">Secret Santa</span>
              <span style="color:#94a3b8;">→</span>
              <span class="target-pill">For: ${escapeHtml(item.targetName)}</span>
              <span class="vibe-pill">${escapeHtml(item.vibe)}</span>
              ${rem ? `<span class="timer-pill ${rem.expired ? 'expired' : ''}">⏱ ${rem.text}</span>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
              <span class="time-txt">${formatTime(item.createdAt)}</span>
              ${canDeleteTask ? `<button type="button" class="del-btn" title="Remove task" onclick="deleteFeedItem('${item.id}')">✕</button>` : ''}
            </div>
          </div>
          <div class="bubble-text">${escapeHtml(item.text)}</div>
          <div class="bubble-actions">
            <div class="react-group">
              <button class="react-btn ${item.myReaction === 'fire' ? 'active' : ''}" onclick="reactItem('${item.id}', 'fire')">🔥 ${item.reactions?.fire || 0}</button>
              <button class="react-btn ${item.myReaction === 'laugh' ? 'active' : ''}" onclick="reactItem('${item.id}', 'laugh')">😂 ${item.reactions?.laugh || 0}</button>
              <button class="react-btn ${item.myReaction === 'clap' ? 'active' : ''}" onclick="reactItem('${item.id}', 'clap')">👏 ${item.reactions?.clap || 0}</button>
            </div>
            ${canUpdateStatus
              ? `<button class="status-btn ${item.status === 'Done' ? 'done-state' : ''}" onclick="updateTaskStatus('${item.id}', '${nextStatus}')">${btnLabel}</button>`
              : `<span class="status-readonly ${item.status === 'Done' ? 'done-state' : ''}">${readonlyLabel}</span>`
            }
          </div>
          <div class="replies-box">
            ${(item.replies || []).map(r => `<div class="reply-item">${escapeHtml(r)}</div>`).join('')}
            <form class="reply-form" onsubmit="sendReply(event, '${item.id}')">
              <input type="text" placeholder="Reply anonymously..." required />
              <button type="submit">Reply</button>
            </form>
          </div>
        </article>
      `;
    }

    return `
      <article class="bubble chat" data-chat-id="${item.id}" oncontextmenu="openChatMenu(event, '${item.id}')" ontouchstart="startLongPress('${item.id}')" ontouchend="cancelLongPress()" ontouchmove="cancelLongPress()">
        <div class="bubble-top">
          <span class="sender-mask">${escapeHtml(item.mask)}</span>
          <div style="display:flex;align-items:center;gap:4px;">
            <span class="time-txt">${formatTime(item.createdAt)}</span>
            <button type="button" class="chat-more-btn" title="Message options" onclick="openChatMenu(event, '${item.id}')">⋮</button>
          </div>
        </div>
        <div class="bubble-text">${escapeHtml(item.text)}</div>
        <div class="bubble-actions">
          <div class="react-group">
            <button class="react-btn ${item.myReaction === 'fire' ? 'active' : ''}" onclick="reactItem('${item.id}', 'fire')">🔥 ${item.reactions?.fire || 0}</button>
            <button class="react-btn ${item.myReaction === 'laugh' ? 'active' : ''}" onclick="reactItem('${item.id}', 'laugh')">😂 ${item.reactions?.laugh || 0}</button>
            <button class="react-btn ${item.myReaction === 'clap' ? 'active' : ''}" onclick="reactItem('${item.id}', 'clap')">👏 ${item.reactions?.clap || 0}</button>
          </div>
        </div>
      </article>
    `;
  }).join('');

  if (shouldScroll) stream.scrollTop = stream.scrollHeight;

  // Render players modal list
  document.getElementById('playersList').innerHTML = appState.members.map(m => `
    <div class="player-row">
      <div>
        <strong>#${m.slot} ${escapeHtml(m.name)}</strong>
        <div style="color:#a69db8;font-size:11px;">${escapeHtml(m.contact)}</div>
      </div>
      <div style="display:flex;gap:6px;align-items:center;">
        ${m.invitePath ? `<button class="mini-btn" type="button" onclick="openInviteCard('${m.id}')">📲 Invite</button>` : ''}
        ${m.invitePath ? `<a class="mini-btn" href="${m.invitePath}" target="_blank">Open ↗</a>` : ''}
        ${isAdmin && m.role !== 'admin' ? `<button class="mini-btn danger" type="button" onclick="removePlayer('${m.id}')">✕</button>` : ''}
      </div>
    </div>
  `).join('');
}

window.selectTarget = (id) => {
  selectedTargetId = id;
  render();
};

window.pickRandomTarget = () => {
  if (!appState?.members?.length) return;
  const pool = appState.members.filter(m => m.id !== appState.currentMember?.id);
  const list = pool.length ? pool : appState.members;
  const pick = list[Math.floor(Math.random() * list.length)];
  selectedTargetId = pick.id;
  render();
  showToast(`🎲 Randomly picked @${pick.name}!`);
};

window.deleteFeedItem = async (id) => {
  const secrets = getDeleteSecrets();
  const h = headers();
  if (secrets[id]) h['x-delete-secret'] = secrets[id];
  const res = await fetch(`/api/feed/${id}`, { method: 'DELETE', headers: h });
  if (res.ok) {
    appState = await res.json();
    render();
  } else {
    const err = await res.json().catch(() => ({}));
    showToast(err.error || 'Only the sender can remove this');
  }
};

function showInviteCard(member) {
  if (!member || !member.invitePath) return;
  const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  const baseUrl = isLocal ? (appState?.lanUrl || window.location.origin) : window.location.origin;
  const fullUrl = `${baseUrl}${member.invitePath}`;
  const isEmail = member.contact.includes('@');
  const digits = member.contact.replace(/\D/g, '');
  const waNumber = digits.length === 10 ? `91${digits}` : digits;
  const msg = `🎭 Hey ${member.name}! You're invited to our Velvet Mask anonymous task game. Join with your private link: ${fullUrl}`;
  const encodedMsg = encodeURIComponent(msg);

  const waHref = !isEmail && waNumber
    ? `https://wa.me/${waNumber}?text=${encodedMsg}`
    : `https://wa.me/?text=${encodedMsg}`;

  const smsOrMailBtn = isEmail
    ? `<a class="invite-btn mail" href="mailto:${encodeURIComponent(member.contact)}?subject=${encodeURIComponent('🎭 Velvet Mask Game Invite')}&body=${encodedMsg}">📧 Send Email</a>`
    : `<a class="invite-btn sms" href="sms:${encodeURIComponent(member.contact)}?body=${encodedMsg}">💬 Send SMS</a>`;

  document.getElementById('inviteCardTitle').textContent = `🎉 Invite Ready for ${member.name}`;
  document.getElementById('inviteCardUrl').textContent = fullUrl;
  document.getElementById('inviteActions').innerHTML = `
    <a class="invite-btn wa" href="${waHref}" target="_blank" rel="noopener">📲 Send on WhatsApp</a>
    ${smsOrMailBtn}
    <button type="button" class="invite-btn copy" onclick="copyInvite('${member.invitePath}')">📋 Copy Invite Link</button>
  `;
  document.getElementById('inviteCard').style.display = 'flex';
}

window.openInviteCard = (id) => {
  const m = appState?.members?.find(x => x.id === id);
  if (m) showInviteCard(m);
};

document.getElementById('closeInviteCardBtn').addEventListener('click', () => {
  document.getElementById('inviteCard').style.display = 'none';
});

window.copyInvite = async (path) => {
  const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
  const baseUrl = isLocal ? (appState?.lanUrl || window.location.origin) : window.location.origin;
  const full = `${baseUrl}${path}`;
  await navigator.clipboard.writeText(full).catch(() => {});
  showToast('Private player link copied!');
};

document.getElementById('copyLanBtn').addEventListener('click', async () => {
  const url = appState?.lanUrl || window.location.origin;
  await navigator.clipboard.writeText(url).catch(() => {});
  showToast('Mobile Wi-Fi URL copied!');
});

document.getElementById('modeTaskBtn').addEventListener('click', () => {
  composerMode = 'task';
  document.getElementById('modeTaskBtn').classList.add('active');
  document.getElementById('modeChatBtn').classList.remove('active');
  render();
});

document.getElementById('modeChatBtn').addEventListener('click', () => {
  composerMode = 'chat';
  document.getElementById('modeChatBtn').classList.add('active');
  document.getElementById('modeTaskBtn').classList.remove('active');
  render();
});

document.getElementById('filterBar').addEventListener('click', (e) => {
  if (!e.target.classList.contains('f-pill')) return;
  document.querySelectorAll('.f-pill').forEach(b => b.classList.remove('active'));
  e.target.classList.add('active');
  activeFilter = e.target.dataset.filter;
  render();
});

document.getElementById('openPlayersBtn').addEventListener('click', () => {
  document.getElementById('playersModal').classList.add('open');
});
document.getElementById('sidebarManageBtn').addEventListener('click', () => {
  document.getElementById('playersModal').classList.add('open');
});
document.getElementById('closePlayersBtn').addEventListener('click', () => {
  document.getElementById('playersModal').classList.remove('open');
});

document.getElementById('addPlayerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const nameInput = document.getElementById('playerNameInput');
  const contactInput = document.getElementById('playerContactInput');
  const addedContact = contactInput.value.trim();
  const res = await fetch('/api/members', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ name: nameInput.value.trim(), contact: addedContact })
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Could not add player');
  nameInput.value = '';
  contactInput.value = '';
  appState = data;
  render();
  const newest = [...appState.members].reverse().find(m => m.contact === addedContact) || appState.members[appState.members.length - 1];
  showInviteCard(newest);
  showToast('Player added! Tap WhatsApp / SMS / Copy below.');
});

window.removePlayer = async (id) => {
  const res = await fetch(`/api/members/${id}`, { method: 'DELETE', headers: headers() });
  if (res.ok) { appState = await res.json(); render(); }
};

document.getElementById('clearFeedBtn').addEventListener('click', async () => {
  const res = await fetch('/api/feed/clear', { method: 'POST', headers: headers() });
  if (res.ok) {
    appState = await res.json();
    render();
    showToast('🧹 Feed cleared for a fresh round!');
  }
});

document.getElementById('composerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = document.getElementById('composerInput');
  const text = input.value.trim();
  if (!text) return;
  const payload = composerMode === 'task'
    ? {
        type: 'task',
        targetId: selectedTargetId,
        vibe: document.getElementById('vibeSelect').value,
        durationMinutes: document.getElementById('timerSelect').value,
        text
      }
    : { type: 'chat', text };

  const res = await fetch('/api/feed', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(payload)
  });
  if (res.ok) {
    input.value = '';
    const data = await res.json();
    if (data.createdId && data.deleteSecret) {
      saveDeleteSecret(data.createdId, data.deleteSecret);
    }
    lastKnownFeedIds = new Set((data.feed || []).map(f => f.id));
    appState = data;
    render();
    if (composerMode === 'task') showToast('🎭 Task dropped anonymously!');
  }
});

window.updateTaskStatus = async (id, status) => {
  const res = await fetch(`/api/feed/${id}`, {
    method: 'PATCH',
    headers: headers(),
    body: JSON.stringify({ status })
  });
  if (res.ok) {
    appState = await res.json();
    render();
    if (status === 'Done') showToast('🎉 Task marked Done!');
  }
};

window.sendReply = async (e, id) => {
  e.preventDefault();
  const input = e.target.querySelector('input');
  const reply = input.value.trim();
  if (!reply) return;
  const res = await fetch(`/api/feed/${id}`, {
    method: 'PATCH',
    headers: headers(),
    body: JSON.stringify({ reply })
  });
  if (res.ok) {
    input.value = '';
    appState = await res.json();
    render();
  }
};

window.reactItem = async (id, reaction) => {
  const res = await fetch(`/api/feed/${id}/react`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ reaction })
  });
  if (res.ok) { appState = await res.json(); render(); }
};

let longPressTimer = null;
window.startLongPress = (id) => {
  cancelLongPress();
  longPressTimer = setTimeout(() => openChatMenu(null, id), 480);
};
window.cancelLongPress = () => {
  if (longPressTimer) {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  }
};
window.openChatMenu = (e, id) => {
  if (e) e.preventDefault();
  const item = appState?.feed?.find(f => f.id === id);
  if (!item) return;
  const secrets = getDeleteSecrets();
  const canDeleteEveryone = Boolean(secrets[id]);
  document.getElementById('msgActionPreview').textContent = item.text;
  document.getElementById('msgActionButtons').innerHTML = `
    <button type="button" class="sheet-btn" onclick="doDeleteForMe('${id}')">🗑️ Delete for Me</button>
    ${canDeleteEveryone ? `<button type="button" class="sheet-btn danger" onclick="doDeleteForEveryone('${id}')">⚠️ Delete for Everyone</button>` : ''}
  `;
  document.getElementById('msgActionModal').classList.add('open');
};
document.getElementById('closeMsgActionBtn').addEventListener('click', () => {
  document.getElementById('msgActionModal').classList.remove('open');
});
window.doDeleteForMe = (id) => {
  hideMessageForMe(id);
  document.getElementById('msgActionModal').classList.remove('open');
  render();
  showToast('Hidden for you');
};
window.doDeleteForEveryone = async (id) => {
  const secrets = getDeleteSecrets();
  const h = headers();
  if (secrets[id]) h['x-delete-secret'] = secrets[id];
  const res = await fetch(`/api/feed/${id}`, { method: 'DELETE', headers: h });
  document.getElementById('msgActionModal').classList.remove('open');
  if (res.ok) {
    appState = await res.json();
    render();
    showToast('Deleted for everyone');
  } else {
    const err = await res.json().catch(() => ({}));
    showToast(err.error || 'Only sender can delete for everyone');
  }
};

const evtSource = new EventSource('/api/events');
evtSource.onmessage = (e) => {
  try {
    const payload = JSON.parse(e.data);
    if (payload.type === 'sync') fetchState();
  } catch (_) {}
};

// Re-sync when mobile app wakes up from background + 8s fallback poll
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') fetchState();
});
setInterval(() => {
  if (document.visibilityState === 'visible') fetchState();
}, 8000);

updateNotifyBtn();
if (alertsEnabled) subscribeWebPush();
fetchState();
