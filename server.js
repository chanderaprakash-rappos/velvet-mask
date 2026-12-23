const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
let webpush = null;
try { webpush = require('web-push'); } catch (_) {}

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

function resolveDataFile() {
  if (process.env.DATA_FILE) return process.env.DATA_FILE;
  if (process.platform !== 'win32') {
    const homeFile = path.join(os.homedir(), '.velvet-mask-data.json');
    try {
      fs.accessSync(os.homedir(), fs.constants.W_OK);
      return homeFile;
    } catch (_) {}
  }
  return path.join(__dirname, 'data.json');
}

const DATA_FILE = resolveDataFile();

const MASKS = [
  '🦉 Midnight Owl',
  '🦊 Velvet Fox',
  '🦢 Obsidian Swan',
  '🐺 Silver Wolf',
  '🦚 Royal Peacock',
  '🦋 Phantom Moth',
  '🐈‍⬛ Shadow Cat',
  '🦁 Golden Lion'
];

function makeToken() {
  return 'vm_' + crypto.randomBytes(8).toString('hex');
}

function sha256(val) {
  return crypto.createHash('sha256').update(String(val)).digest('hex');
}

function getLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return 'localhost';
}

function createInitialData() {
  return {
    groupName: 'Velvet Mask · Task Game',
    maxMembers: 8,
    members: [
      { id: 'm1', name: 'Host', contact: 'host@velvetmask.app', role: 'admin', token: makeToken() },
      { id: 'm2', name: 'Gokul', contact: 'gokul@velvetmask.app', role: 'member', token: makeToken() },
      { id: 'm3', name: 'Muruga', contact: 'muruga@velvetmask.app', role: 'member', token: makeToken() },
      { id: 'm4', name: 'Prakash', contact: 'prakash@velvetmask.app', role: 'member', token: makeToken() },
      { id: 'm5', name: 'Ramya MAM', contact: 'ramya@velvetmask.app', role: 'member', token: makeToken() },
      { id: 'm6', name: 'Sajeev SIR', contact: 'sajeev@velvetmask.app', role: 'member', token: makeToken() },
      { id: 'm7', name: 'Ajith', contact: 'ajith@velvetmask.app', role: 'member', token: makeToken() }
    ],
    // IMPORTANT: Zero sender attribution! No senderId, senderName, or senderContact is EVER stored.
    feed: []
  };
}

function loadData() {
  if (fs.existsSync(DATA_FILE)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (parsed && Array.isArray(parsed.feed) && Array.isArray(parsed.members)) {
        const host = parsed.members.find(m => m.id === 'm1');
        if (host && host.name === 'Admin (You)') {
          host.name = 'Host';
          fs.writeFileSync(DATA_FILE, JSON.stringify(parsed, null, 2));
        }
        return parsed;
      }
    } catch (_) {}
  }
  const initial = createInitialData();
  fs.writeFileSync(DATA_FILE, JSON.stringify(initial, null, 2));
  return initial;
}

let state = loadData();
const sseClients = new Set();

function ensurePushSetup() {
  if (!webpush) return;
  let changed = false;
  if (!state.vapidKeys || !state.vapidKeys.publicKey || !state.vapidKeys.privateKey) {
    state.vapidKeys = webpush.generateVAPIDKeys();
    changed = true;
  }
  if (!Array.isArray(state.pushSubscriptions)) {
    state.pushSubscriptions = [];
    changed = true;
  }
  if (changed) saveData();
  webpush.setVapidDetails('mailto:host@velvetmask.app', state.vapidKeys.publicKey, state.vapidKeys.privateKey);
}
ensurePushSetup();

async function sendWebPushForFeedItem(senderId, item) {
  if (!webpush || !state.pushSubscriptions?.length) return;
  const isEveryone = item.type === 'task' && item.targetId === 'all';
  const recipients = state.pushSubscriptions.filter(sub => {
    if (item.type === 'task') {
      return isEveryone ? sub.memberId !== senderId : sub.memberId === item.targetId;
    }
    return sub.memberId !== senderId;
  });
  if (!recipients.length) return;

  const title = item.type === 'task'
    ? (isEveryone ? '🎯 Secret Santa task for Everyone!' : `🎯 Secret Santa task for ${item.targetName}!`)
    : '💬 New Secret Santa message';
  const payload = JSON.stringify({ title, body: item.text, url: '/' });

  const deadEndpoints = new Set();
  await Promise.all(recipients.map(async (sub) => {
    try {
      await webpush.sendNotification(sub.subscription, payload);
    } catch (err) {
      if (err && (err.statusCode === 404 || err.statusCode === 410)) {
        deadEndpoints.add(sub.subscription.endpoint);
      }
    }
  }));
  if (deadEndpoints.size > 0) {
    state.pushSubscriptions = state.pushSubscriptions.filter(s => !deadEndpoints.has(s.subscription.endpoint));
    saveData();
  }
}

function saveData() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(state, null, 2));
}

function broadcastUpdate() {
  const payload = `data: ${JSON.stringify({ type: 'sync' })}\n\n`;
  for (const res of sseClients) {
    res.write(payload);
  }
}

function getMemberByToken(token) {
  if (!token) return state.members[0]; // default admin for initial local preview
  return state.members.find(m => m.token === token) || null;
}

function sanitizeStateForMember(member) {
  const isAdmin = member && member.role === 'admin';
  const lanIp = getLanIp();
  return {
    groupName: state.groupName,
    maxMembers: state.maxMembers,
    lanUrl: `http://${lanIp}:${PORT}`,
    currentMember: member
      ? { id: member.id, name: member.name, role: member.role }
      : null,
    // Players list shows names so anyone can target @Person for a task.
    // Contact details & invite links are only visible to Admin (and never linked to any task/message).
    members: state.members.map((m, idx) => ({
      slot: idx + 1,
      id: m.id,
      name: m.name,
      role: m.role,
      contact: isAdmin || m.id === member?.id ? m.contact : '🔒 Private',
      invitePath: isAdmin ? `/?token=${m.token}` : null
    })),
    feed: state.feed.map(item => {
      const { deleteHash, reactedBy, ...rest } = item;
      const rKey = member ? sha256(`${member.id}:${item.id}`) : null;
      return {
        ...rest,
        myReaction: (rKey && reactedBy && reactedBy[rKey]) || null
      };
    })
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml'
};

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = parsedUrl.pathname;
  const token = req.headers['x-member-token'] || parsedUrl.searchParams.get('token');

  if (req.method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive'
    });
    res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  if (req.method === 'GET' && pathname === '/api/push/key') {
    const member = getMemberByToken(token);
    if (!member) return sendJson(res, 403, { error: 'Unauthorized' });
    return sendJson(res, 200, { publicKey: state.vapidKeys?.publicKey || null });
  }

  if (req.method === 'POST' && pathname === '/api/push/subscribe') {
    const member = getMemberByToken(token);
    if (!member) return sendJson(res, 403, { error: 'Unauthorized' });
    const { subscription } = await readBody(req);
    if (!subscription || !subscription.endpoint) {
      return sendJson(res, 400, { error: 'Invalid push subscription' });
    }
    state.pushSubscriptions = (state.pushSubscriptions || []).filter(
      s => s.subscription?.endpoint !== subscription.endpoint
    );
    state.pushSubscriptions.push({ memberId: member.id, subscription });
    saveData();
    return sendJson(res, 201, { ok: true });
  }

  if (req.method === 'GET' && pathname === '/api/state') {
    const member = getMemberByToken(token);
    if (!member) return sendJson(res, 403, { error: 'Invalid invite link' });
    return sendJson(res, 200, sanitizeStateForMember(member));
  }

  // Add player (up to 8) with name + email/mobile
  if (req.method === 'POST' && pathname === '/api/members') {
    const member = getMemberByToken(token);
    if (!member || member.role !== 'admin') {
      return sendJson(res, 403, { error: 'Only the group admin can add players' });
    }
    const { name, contact } = await readBody(req);
    const cleanName = (name || '').trim();
    const cleanContact = (contact || '').trim();
    if (!cleanName || !cleanContact) {
      return sendJson(res, 400, { error: 'Player name and email/mobile are required' });
    }
    if (state.members.length >= state.maxMembers) {
      return sendJson(res, 400, { error: `Maximum ${state.maxMembers} players reached` });
    }
    state.members.push({
      id: 'm_' + crypto.randomBytes(4).toString('hex'),
      name: cleanName,
      contact: cleanContact,
      role: 'member',
      token: makeToken()
    });
    saveData();
    broadcastUpdate();
    return sendJson(res, 201, sanitizeStateForMember(member));
  }

  // Remove player (except admin)
  if (req.method === 'DELETE' && pathname.startsWith('/api/members/')) {
    const member = getMemberByToken(token);
    if (!member || member.role !== 'admin') {
      return sendJson(res, 403, { error: 'Only the group admin can remove players' });
    }
    const id = pathname.split('/').pop();
    state.members = state.members.filter(m => m.id !== id || m.role === 'admin');
    saveData();
    broadcastUpdate();
    return sendJson(res, 200, sanitizeStateForMember(member));
  }

  // Post an anonymous TASK (to a specific player) or anonymous CHAT message
  // Sender identity is verified ONLY for group membership, then immediately discarded!
  if (req.method === 'POST' && pathname === '/api/feed') {
    const member = getMemberByToken(token);
    if (!member) return sendJson(res, 403, { error: 'Unauthorized' });

    const { type, targetId, vibe, text, durationMinutes } = await readBody(req);
    const cleanText = (text || '').trim();
    if (!cleanText) return sendJson(res, 400, { error: 'Message cannot be empty' });

    let createdMeta = {};
    if (type === 'task') {
      const target = state.members.find(m => m.id === targetId);
      const targetName = target ? target.name : 'Everyone';
      const mins = Number(durationMinutes);
      const deadline = Number.isFinite(mins) && mins > 0
        ? new Date(Date.now() + mins * 60000).toISOString()
        : null;
      state.feed.push({
        id: 'f_' + crypto.randomBytes(4).toString('hex'),
        type: 'task',
        mask: '🎭 Secret Santa',
        targetId: target ? target.id : 'all',
        targetName,
        vibe: vibe || 'Challenge',
        text: cleanText,
        status: 'Pending',
        deadline,
        createdAt: new Date().toISOString(),
        reactions: { fire: 0, laugh: 0, clap: 0 },
        reactedBy: {},
        replies: []
      });
    } else {
      const randomMask = MASKS[crypto.randomInt(0, MASKS.length)];
      const id = 'f_' + crypto.randomBytes(4).toString('hex');
      const deleteSecret = crypto.randomBytes(12).toString('hex');
      state.feed.push({
        id,
        type: 'chat',
        mask: randomMask,
        text: cleanText,
        deleteHash: sha256(deleteSecret),
        createdAt: new Date().toISOString(),
        reactions: { fire: 0, laugh: 0, clap: 0 },
        reactedBy: {},
        replies: []
      });
      createdMeta = { createdId: id, deleteSecret };
    }

    saveData();
    broadcastUpdate();
    const latestItem = state.feed[state.feed.length - 1];
    if (latestItem) sendWebPushForFeedItem(member.id, latestItem).catch(() => {});
    return sendJson(res, 201, { ...sanitizeStateForMember(member), ...createdMeta });
  }

  // Update task status or add anonymous reply
  if (req.method === 'PATCH' && pathname.startsWith('/api/feed/')) {
    const member = getMemberByToken(token);
    if (!member) return sendJson(res, 403, { error: 'Unauthorized' });
    const id = pathname.split('/').pop();
    const item = state.feed.find(f => f.id === id);
    if (!item) return sendJson(res, 404, { error: 'Item not found' });

    const { status, reply } = await readBody(req);
    if (status && ['Pending', 'Accepted', 'Done'].includes(status)) {
      if (item.targetId && item.targetId !== 'all' && item.targetId !== member.id) {
        return sendJson(res, 403, { error: `Only ${item.targetName} can update this task's status` });
      }
      item.status = status;
    }
    if (reply && reply.trim()) {
      item.replies = item.replies || [];
      item.replies.push(reply.trim());
    }
    saveData();
    broadcastUpdate();
    return sendJson(res, 200, sanitizeStateForMember(member));
  }

  // React anonymously (1 reaction per person per item; click again to remove or switch)
  if (req.method === 'POST' && pathname.startsWith('/api/feed/') && pathname.endsWith('/react')) {
    const member = getMemberByToken(token);
    if (!member) return sendJson(res, 403, { error: 'Unauthorized' });
    const id = pathname.split('/')[3];
    const { reaction } = await readBody(req);
    const item = state.feed.find(f => f.id === id);
    if (!item || !['fire', 'laugh', 'clap'].includes(reaction)) {
      return sendJson(res, 400, { error: 'Invalid reaction' });
    }
    item.reactions = item.reactions || { fire: 0, laugh: 0, clap: 0 };
    item.reactedBy = item.reactedBy || {};
    const rKey = sha256(`${member.id}:${item.id}`);
    const prev = item.reactedBy[rKey];

    if (prev === reaction) {
      delete item.reactedBy[rKey];
      item.reactions[reaction] = Math.max(0, (item.reactions[reaction] || 0) - 1);
    } else {
      if (prev) {
        item.reactions[prev] = Math.max(0, (item.reactions[prev] || 0) - 1);
      }
      item.reactedBy[rKey] = reaction;
      item.reactions[reaction] = (item.reactions[reaction] || 0) + 1;
    }

    saveData();
    broadcastUpdate();
    return sendJson(res, 200, sanitizeStateForMember(member));
  }

  // Delete a feed item:
  // - Task: ONLY the assigned target player can remove it
  // - Chat: ONLY the sender (via secret receipt) can delete for everyone
  if (req.method === 'DELETE' && pathname.startsWith('/api/feed/')) {
    const member = getMemberByToken(token);
    if (!member) return sendJson(res, 403, { error: 'Unauthorized' });
    const id = pathname.split('/').pop();
    const item = state.feed.find(f => f.id === id);
    if (!item) return sendJson(res, 404, { error: 'Item not found' });

    if (item.type === 'task') {
      if (item.targetId && item.targetId !== 'all' && item.targetId !== member.id) {
        return sendJson(res, 403, { error: `Only ${item.targetName} can remove this task` });
      }
    } else {
      const secret = req.headers['x-delete-secret'] || '';
      if (!item.deleteHash || !secret || sha256(secret) !== item.deleteHash) {
        return sendJson(res, 403, { error: 'Only the sender can delete this message for everyone' });
      }
    }

    state.feed = state.feed.filter(f => f.id !== id);
    saveData();
    broadcastUpdate();
    return sendJson(res, 200, sanitizeStateForMember(member));
  }

  // Clear feed for a fresh game round (Admin only)
  if (req.method === 'POST' && pathname === '/api/feed/clear') {
    const member = getMemberByToken(token);
    if (!member || member.role !== 'admin') {
      return sendJson(res, 403, { error: 'Only the group admin can start a new round' });
    }
    state.feed = [];
    saveData();
    broadcastUpdate();
    return sendJson(res, 200, sanitizeStateForMember(member));
  }

  // Dynamic PWA manifest so installing from a player's invite link opens as THAT player
  if (req.method === 'GET' && pathname === '/manifest.json') {
    const manifestPath = path.join(PUBLIC_DIR, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (token) {
      manifest.start_url = `/?token=${encodeURIComponent(token)}`;
    }
    res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
    return res.end(JSON.stringify(manifest));
  }

  // Serve static files
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.join(PUBLIC_DIR, safePath);
  if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath)) {
    res.writeHead(404);
    return res.end('Not found');
  }
  const ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`Velvet Mask running at http://localhost:${PORT} and http://${getLanIp()}:${PORT}`);
});
