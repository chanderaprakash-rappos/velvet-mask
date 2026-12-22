const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = process.env.PORT || 3000;
const HOST = '0.0.0.0';
const DATA_FILE = path.join(__dirname, 'data.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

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
      { id: 'm2', name: 'Priya', contact: '+91 98765 43210', role: 'member', token: makeToken() },
      { id: 'm3', name: 'Arun', contact: 'arun@mail.com', role: 'member', token: makeToken() },
      { id: 'm4', name: 'Karthik', contact: '+91 91234 56789', role: 'member', token: makeToken() }
    ],
    // IMPORTANT: Zero sender attribution! No senderId, senderName, or senderContact is EVER stored.
    feed: [
      {
        id: 'f1',
        type: 'chat',
        mask: MASKS[0],
        text: 'Welcome to the Velvet Mask Task Game! Invite up to 8 players. Give tasks to anyone — nobody (not even the Admin) will ever know who assigned it! 🎭',
        createdAt: new Date(Date.now() - 120000).toISOString(),
        reactions: { fire: 2, laugh: 1, clap: 3 },
        replies: []
      },
      {
        id: 'f2',
        type: 'task',
        mask: '🎭 Secret Challenger',
        targetId: 'm2',
        targetName: 'Priya',
        vibe: '🔥 Dare',
        text: 'Sing any Tamil/English chorus for 10 seconds in the next voice/group call!',
        status: 'Pending',
        createdAt: new Date(Date.now() - 60000).toISOString(),
        reactions: { fire: 3, laugh: 4, clap: 1 },
        replies: ['Haha good luck Priya! 😂']
      },
      {
        id: 'f3',
        type: 'task',
        mask: '🎭 Secret Challenger',
        targetId: 'm3',
        targetName: 'Arun',
        vibe: '☕ Treat',
        text: 'Sponsor evening tea/coffee for the squad this Friday!',
        status: 'Accepted',
        createdAt: new Date(Date.now() - 30000).toISOString(),
        reactions: { fire: 2, laugh: 1, clap: 5 },
        replies: []
      }
    ]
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
    feed: state.feed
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
        mask: '🎭 Secret Challenger',
        targetId: target ? target.id : 'all',
        targetName,
        vibe: vibe || 'Challenge',
        text: cleanText,
        status: 'Pending',
        deadline,
        createdAt: new Date().toISOString(),
        reactions: { fire: 0, laugh: 0, clap: 0 },
        replies: []
      });
    } else {
      const randomMask = MASKS[crypto.randomInt(0, MASKS.length)];
      state.feed.push({
        id: 'f_' + crypto.randomBytes(4).toString('hex'),
        type: 'chat',
        mask: randomMask,
        text: cleanText,
        createdAt: new Date().toISOString(),
        reactions: { fire: 0, laugh: 0, clap: 0 },
        replies: []
      });
    }

    saveData();
    broadcastUpdate();
    return sendJson(res, 201, sanitizeStateForMember(member));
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

  // React anonymously to any chat or task bubble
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
    item.reactions[reaction] = (item.reactions[reaction] || 0) + 1;
    saveData();
    broadcastUpdate();
    return sendJson(res, 200, sanitizeStateForMember(member));
  }

  // Delete a feed item (Host moderation)
  if (req.method === 'DELETE' && pathname.startsWith('/api/feed/')) {
    const member = getMemberByToken(token);
    if (!member || member.role !== 'admin') {
      return sendJson(res, 403, { error: 'Only the group host can remove items' });
    }
    const id = pathname.split('/').pop();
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
